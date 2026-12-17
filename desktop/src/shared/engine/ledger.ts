import type {
  AccountRecord,
  AssetRecord,
  CalibrationEntryRecord,
  CashAccountBalance,
  CashCheckpointRecord,
  CashEntryRecord,
  CurrencyCode,
  ExternalCashflowItem,
  LedgerEventRecord,
  LedgerEventSource,
  LedgerEventType,
  PositionEntryRecord,
  RecordTaxAdjustmentInput,
  TradeJournalRecord,
  ViewScope
} from '../types/domain'
import {
  ALL_GROUP_SCOPE_KEY,
  UNLINKED_BACKFILL_EVENT_TYPES,
  isNonInvestmentAssetClass
} from '../types/domain'
import type {
  ConfirmPendingFundInput,
  RecordCalibrationInput,
  RecordCashCheckpointInput,
  RecordTradeInput
} from '../types/ipc'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  assertNonNegativeQty,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  parseDecimalToScaledBigInt,
  toSafeNumber
} from './money'

/**
 * Computes exact deterministic fixed-scale `splitRatioMicros` (1.0x = FX_SCALE = 1_000_000)
 * for a stock split or reverse split (`ratioNumerator : ratioDenominator`).
 * Supports both positive integers (e.g. 2:1, 1:5, 10:1) and finite decimals (e.g. 1.5:1)
 * using exact BigInt Banker's rounding with zero floating-point drift.
 */
export function computeStockSplitRatioMicros(
  ratioNumerator: number,
  ratioDenominator: number
): number {
  if (
    !Number.isFinite(ratioNumerator) ||
    !Number.isFinite(ratioDenominator) ||
    ratioNumerator <= 0 ||
    ratioDenominator <= 0
  ) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'SPLIT requires positive splitRatioNumerator and splitRatioDenominator'
    )
  }
  const scaledNum = parseDecimalToScaledBigInt(ratioNumerator, 6)
  const scaledDen = parseDecimalToScaledBigInt(ratioDenominator, 6)
  if (scaledNum <= 0n || scaledDen <= 0n) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'SPLIT requires positive splitRatioNumerator and splitRatioDenominator'
    )
  }
  if (scaledNum === scaledDen) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'SPLIT ratioNumerator and ratioDenominator must not be equal'
    )
  }
  const splitRatioMicros = toSafeNumber(
    mulDivHalfEven(scaledNum, FX_SCALE_BIGINT, scaledDen),
    'splitRatioMicros'
  )
  if (splitRatioMicros <= 0) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'SPLIT ratio rounds to zero; provide a valid positive split ratio'
    )
  }
  if (splitRatioMicros === FX_SCALE) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'SPLIT ratio resolves to 1:1 no-op; provide a non-trivial split ratio'
    )
  }
  return splitRatioMicros
}

// ---------------------------------------------------------------------------
// Error & Shared Engine Types
// ---------------------------------------------------------------------------

export type LedgerEngineErrorCode = 'VALIDATION_ERROR' | 'CONFLICT' | 'NOT_FOUND'

export class LedgerEngineError extends Error {
  public readonly code: LedgerEngineErrorCode

  constructor(code: LedgerEngineErrorCode, message: string) {
    super(`[${code}] ${message}`)
    this.name = 'LedgerEngineError'
    this.code = code
  }
}

export interface ScopeFilter {
  scope: ViewScope
  groupScopeKey: string // 'ALL' or specific portfolio_groups.id
}

export interface LedgerWritePlan {
  events: LedgerEventRecord[]
  positionEntries: PositionEntryRecord[]
  cashEntries: CashEntryRecord[]
  cashCheckpoints: CashCheckpointRecord[]
  calibrationEntries: CalibrationEntryRecord[]
  journal: TradeJournalRecord | null
}

export type CashEntryWithEventMeta = CashEntryRecord & {
  eventDate: string
  seqInDay: number
  eventType?: LedgerEventType
  reversesEventId?: string | null
  createdAt?: string
}

export interface CashBalanceResult {
  totalMinor: number
  frozenMinor: number
  availableMinor: number
  reconciliationDiscrepancyMinor: number
  latestCheckpointDate: string | null
}

export interface ComputeCashBalanceOptions {
  events?: readonly LedgerEventRecord[]
  asOfDate?: string
  accountId?: string
  currency?: CurrencyCode
}

export interface BuildTradeEventPlanParams {
  input: RecordTradeInput
  sourceAccount: AccountRecord
  cashAccount?: AccountRecord | null
  targetAccount?: AccountRecord | null
  asset?: AssetRecord | null
  targetAsset?: AssetRecord | null
  baseCurrency: CurrencyCode
  seqInDay: number
  currentPositionQtyScaled?: number
  currentPositionCostBasisMinor?: number
  source?: LedgerEventSource
  institutionCode?: string | null
  externalAccountRef?: string | null
  externalTxId?: string | null
  idGenerator?: () => string
  nowIso?: string
}

export interface BuildCalibrationEventPlanParams {
  input: RecordCalibrationInput
  asset: AssetRecord
  assetAccount: AccountRecord
  linkedCashAccount?: AccountRecord | null
  baseCurrency: CurrencyCode
  seqInDay: number
  previousCalibration?: CalibrationEntryRecord | null
  source?: LedgerEventSource
  idGenerator?: () => string
  nowIso?: string
}

export interface BuildCashCheckpointPlanParams {
  input: RecordCashCheckpointInput
  account: AccountRecord
  seqInDay: number
  source?: LedgerEventSource
  idGenerator?: () => string
  nowIso?: string
}

export interface BuildConfirmPendingFundPlanParams {
  input: ConfirmPendingFundInput
  pendingEvent: LedgerEventRecord
  pendingPositionEntry: PositionEntryRecord
  pendingCashEntry?: CashEntryRecord | null
  baseCurrency: CurrencyCode
  seqInDay: number
  idGenerator?: () => string
  nowIso?: string
}

export interface BuildReversalPlanOptions {
  reversalDate?: string
  seqInDay?: number
  note?: string | null
  idGenerator?: () => string
  nowIso?: string
}

export interface BuildTaxAdjustmentPlanParams {
  input: RecordTaxAdjustmentInput
  originalEvent: LedgerEventRecord
  originalPositionEntry?: PositionEntryRecord | null
  linkedCashAccount: AccountRecord
  baseCurrency: CurrencyCode
  seqInDay: number
  source?: LedgerEventSource
  idGenerator?: () => string
  nowIso?: string
}

export interface ClassifyExternalCashflowContext {
  calibrationEntries?: readonly CalibrationEntryRecord[]
  previousCalibrationByAssetId?: ReadonlyMap<string, CalibrationEntryRecord>
  assetsById?: ReadonlyMap<string, AssetRecord>
  accountsById?: ReadonlyMap<string, AccountRecord>
  baseCurrency?: CurrencyCode
  fxRatesByPair?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
}

// ---------------------------------------------------------------------------
// Pure Deterministic Helpers (Zero Node / DOM dependencies)
// ---------------------------------------------------------------------------

let fallbackCounter = 0

function defaultIdGenerator(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.()
  if (randomUuid) {
    return randomUuid
  }
  fallbackCounter += 1
  return `fv-${Date.now().toString(36)}-${fallbackCounter.toString(36)}`
}

/**
 * Pure 64-bit FNV-1a hex fingerprint for ledger content deduplication hints.
 */
export function computeContentFingerprint(
  fields: Record<string, string | number | boolean | null | undefined>
): string {
  const keys = Object.keys(fields).sort()
  const canonical = keys
    .map((k) => `${k}=${fields[k] === undefined || fields[k] === null ? '' : String(fields[k])}`)
    .join('|')

  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= BigInt(canonical.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

export function compareChronological(
  dateA: string,
  seqA: number,
  idA: string,
  dateB: string,
  seqB: number,
  idB: string
): number {
  if (dateA !== dateB) return dateA < dateB ? -1 : 1
  if (seqA !== seqB) return seqA - seqB
  if (idA === idB) return 0
  return idA < idB ? -1 : 1
}

export function effectiveAssetGroupId(asset: AssetRecord, account?: AccountRecord | null): string {
  return asset.groupId ?? account?.groupId ?? ''
}

export function effectiveAssetIncludeInInvestment(asset: AssetRecord): boolean {
  if (isNonInvestmentAssetClass(asset.assetClass)) {
    return false
  }
  return asset.includeInInvestment
}

export function isInScope(
  includeInInvestment: boolean,
  groupId: string,
  filter: ScopeFilter
): boolean {
  if (filter.scope === 'investment' && !includeInInvestment) {
    return false
  }
  if (filter.groupScopeKey !== ALL_GROUP_SCOPE_KEY && groupId !== filter.groupScopeKey) {
    return false
  }
  return true
}

export function collectCancelledEventIds(
  events: readonly LedgerEventRecord[],
  asOfDate?: string
): { reversedEventIds: Set<string>; reversalEventIds: Set<string> } {
  const reversedEventIds = new Set<string>()
  const reversalEventIds = new Set<string>()
  for (const ev of events) {
    if (asOfDate && ev.eventDate > asOfDate) continue
    if (ev.eventType === 'REVERSAL' && ev.reversesEventId) {
      reversedEventIds.add(ev.reversesEventId)
      reversalEventIds.add(ev.id)
    }
  }
  return { reversedEventIds, reversalEventIds }
}

function resolveTxFxRate(
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  providedFxMicros?: number
): number {
  if (currency === baseCurrency) {
    return FX_SCALE
  }
  if (providedFxMicros === undefined || !Number.isSafeInteger(providedFxMicros) || providedFxMicros <= 0) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      `Transaction FX rate (txFxRateMicros) is required when currency (${currency}) differs from baseCurrency (${baseCurrency})`
    )
  }
  return providedFxMicros
}

function deriveUnitPriceScaled(
  grossMinor: number,
  qtyScaled: number,
  currency: CurrencyCode
): number {
  if (qtyScaled <= 0 || grossMinor <= 0) return 0
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const price = mulDivHalfEven(
    BigInt(grossMinor) * QTY_SCALE_BIGINT,
    PRICE_SCALE_BIGINT,
    BigInt(qtyScaled) * minorFactor
  )
  return toSafeNumber(price, 'derivedUnitPriceScaled')
}

function isUnlinkedBackfillType(eventType: LedgerEventType): boolean {
  return (UNLINKED_BACKFILL_EVENT_TYPES as readonly string[]).includes(eventType)
}

// ---------------------------------------------------------------------------
// 1. Unified Economic Event Plan Builders
// ---------------------------------------------------------------------------

/**
 * Builds the atomic ledger event(s) and corresponding position/cash/journal entries
 * for any trade, dividend, DRIP, split, internal transfer, cash deposit/withdraw,
 * unlinked backfill, or pending OTC fund subscription.
 */
export function buildTradeEventPlan(params: BuildTradeEventPlanParams): LedgerWritePlan {
  const {
    input,
    sourceAccount,
    targetAccount = null,
    asset = null,
    targetAsset = null,
    baseCurrency,
    seqInDay,
    currentPositionQtyScaled,
    currentPositionCostBasisMinor,
    source = 'manual',
    institutionCode = null,
    externalAccountRef = null,
    externalTxId = null,
    idGenerator = defaultIdGenerator,
    nowIso = new Date().toISOString()
  } = params

  const cashAccount = params.cashAccount ?? sourceAccount
  const feeMinor = input.feeMinor ?? 0
  const taxMinor = input.taxMinor ?? 0
  const currency = input.currency
  const txFxRateMicros = resolveTxFxRate(currency, baseCurrency, input.txFxRateMicros)

  const makeJournal = (eventId: string): TradeJournalRecord | null => {
    if (!input.journal) return null
    return {
      id: idGenerator(),
      eventId,
      thesis: input.journal.thesis,
      strategyTag: input.journal.strategyTag ?? null,
      emotionTag: input.journal.emotionTag ?? null,
      targetPriceScaled: input.journal.targetPriceScaled ?? null,
      stopLossPriceScaled: input.journal.stopLossPriceScaled ?? null,
      reviewNotes: null,
      reviewedAt: null
    }
  }

  const makeEvent = (
    eventType: LedgerEventType,
    eventSeq: number,
    transferPairId: string | null,
    note: string | null,
    fpExtra?: Record<string, string | number | null>
  ): LedgerEventRecord => {
    const id = idGenerator()
    return {
      id,
      eventType,
      eventDate: input.eventDate,
      seqInDay: eventSeq,
      reversesEventId: null,
      transferPairId,
      ...(input.relatedEventId !== undefined ? { relatedEventId: input.relatedEventId } : {}),
      ...(input.isSpecialDistribution !== undefined
        ? { isSpecialDistribution: input.isSpecialDistribution }
        : {}),
      ...(input.taxUnknown !== undefined ? { taxUnknown: input.taxUnknown } : {}),
      source,
      institutionCode,
      externalAccountRef,
      externalTxId,
      contentFingerprint: computeContentFingerprint({
        eventType,
        eventDate: input.eventDate,
        accountId: sourceAccount.id,
        assetId: asset?.id ?? null,
        quantityScaled: input.quantityScaled ?? 0,
        grossAmountMinor: input.grossAmountMinor,
        feeMinor,
        taxMinor,
        currency,
        ...fpExtra
      }),
      note,
      createdAt: nowIso
    }
  }

  // --- Spec §4.1 strict unlinked backfill classification enforcement ---
  if (input.eventType === 'BUY' && !input.pendingConfirmation && !input.linkCashAccount) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'Unlinked holding acquisition must use explicit OPENING_POSITION, LEGACY_MATCHED, or TRANSFER_EXTERNAL (BUY requires linkCashAccount = true)'
    )
  }
  if (input.eventType !== 'CALIBRATE_SHARES' && isUnlinkedBackfillType(input.eventType) && input.linkCashAccount) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      `${input.eventType} cannot deduct from current cash (linkCashAccount must be false)`
    )
  }

  // --- DEPOSIT / WITHDRAW ---
  if (input.eventType === 'DEPOSIT' || input.eventType === 'WITHDRAW') {
    if (input.grossAmountMinor < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', `${input.eventType} requires grossAmountMinor >= 0`)
    }
    const sign = input.eventType === 'DEPOSIT' ? 1 : -1
    const baseMinor = convertMinorCurrency(input.grossAmountMinor, currency, baseCurrency, txFxRateMicros)
    const event = makeEvent(input.eventType, seqInDay, null, input.note ?? null)
    const cashEntry: CashEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      accountId: cashAccount.id,
      groupIdSnapshot: cashAccount.groupId,
      includeInInvestmentSnapshot: cashAccount.includeInInvestment,
      currency,
      amountDeltaMinor: sign * input.grossAmountMinor,
      txFxRateMicros,
      baseAmountMinor: sign * baseMinor,
      settlementStatus: 'settled',
      entryRole: 'deposit_withdraw'
    }
    return {
      events: [event],
      positionEntries: [],
      cashEntries: [cashEntry],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- FEE (standalone account or asset fee) ---
  if (input.eventType === 'FEE') {
    const totalFeeMinor = feeMinor + taxMinor > 0 ? feeMinor + taxMinor : input.grossAmountMinor
    if (totalFeeMinor < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'FEE event requires non-negative fee or gross amount')
    }
    const totalFeeBaseMinor = convertMinorCurrency(totalFeeMinor, currency, baseCurrency, txFxRateMicros)
    // A broker can report a withholding before its dividend. Preserve the tax
    // identity in both the local posting and its operation even without a link.
    const withholding = !!institutionCode && source === 'csv' && taxMinor > 0 && feeMinor === 0 &&
      input.grossAmountMinor === 0
    const event = makeEvent(withholding ? 'DIVIDEND_TAX_ADJUSTMENT' : 'FEE', seqInDay, null, input.note ?? null)
    const positionEntries: PositionEntryRecord[] = []
    if (asset) {
      positionEntries.push({
        id: idGenerator(),
        eventId: event.id,
        assetId: asset.id,
        accountId: sourceAccount.id,
        groupIdSnapshot: effectiveAssetGroupId(asset, sourceAccount),
        includeInInvestmentSnapshot: effectiveAssetIncludeInInvestment(asset),
        quantityDeltaScaled: 0,
        unitPriceScaled: 0,
        grossAmountMinor: 0,
        feeMinor: withholding ? 0 : totalFeeMinor,
        taxMinor: withholding ? totalFeeMinor : 0,
        currency,
        txFxRateMicros,
        baseAmountMinor: withholding ? -totalFeeBaseMinor : totalFeeBaseMinor,
        costBasisOverrideMinor: null,
        pendingStatus: 'settled'
      })
    }
    const cashEntries: CashEntryRecord[] = []
    if (input.linkCashAccount) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: cashAccount.id,
        groupIdSnapshot: cashAccount.groupId,
        includeInInvestmentSnapshot: cashAccount.includeInInvestment,
        currency,
        amountDeltaMinor: -totalFeeMinor,
        txFxRateMicros,
        baseAmountMinor: -totalFeeBaseMinor,
        settlementStatus: 'settled',
        entryRole: 'fee_tax'
      })
    }
    return {
      events: [event],
      positionEntries,
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- INTEREST (supports asset-linked interest OR standalone cash-account interest) ---
  if (input.eventType === 'INTEREST') {
    if (input.grossAmountMinor < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'INTEREST requires grossAmountMinor >= 0')
    }
    const netIntMinor = input.grossAmountMinor - feeMinor - taxMinor
    if (netIntMinor < 0) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'INTEREST feeMinor + taxMinor cannot exceed grossAmountMinor'
      )
    }
    const netIntBaseMinor = convertMinorCurrency(netIntMinor, currency, baseCurrency, txFxRateMicros)
    const event = makeEvent('INTEREST', seqInDay, null, input.note ?? null)
    const positionEntries: PositionEntryRecord[] = []
    if (asset) {
      positionEntries.push({
        id: idGenerator(),
        eventId: event.id,
        assetId: asset.id,
        accountId: sourceAccount.id,
        groupIdSnapshot: effectiveAssetGroupId(asset, sourceAccount),
        includeInInvestmentSnapshot: effectiveAssetIncludeInInvestment(asset),
        quantityDeltaScaled: 0,
        unitPriceScaled: 0,
        grossAmountMinor: input.grossAmountMinor,
        feeMinor,
        taxMinor,
        currency,
        txFxRateMicros,
        baseAmountMinor: netIntBaseMinor,
        costBasisOverrideMinor: null,
        pendingStatus: 'settled',
        ...(input.isSpecialDistribution !== undefined
          ? { isSpecialDistribution: input.isSpecialDistribution }
          : {}),
        ...(input.taxUnknown !== undefined ? { taxUnknown: input.taxUnknown } : {})
      })
    }
    const cashEntries: CashEntryRecord[] = []
    if (input.linkCashAccount || !asset) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: cashAccount.id,
        groupIdSnapshot: cashAccount.groupId,
        includeInInvestmentSnapshot: cashAccount.includeInInvestment,
        currency,
        amountDeltaMinor: netIntMinor,
        txFxRateMicros,
        baseAmountMinor: netIntBaseMinor,
        settlementStatus: 'settled',
        entryRole: 'dividend'
      })
    }
    return {
      events: [event],
      positionEntries,
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- TRANSFER_INTERNAL (asset transfer OR cash-only transfer) ---
  if (input.eventType === 'TRANSFER_INTERNAL') {
    if (!targetAccount) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'TRANSFER_INTERNAL requires targetAccount')
    }
    const transferPairId = idGenerator()
    const event = makeEvent('TRANSFER_INTERNAL', seqInDay, transferPairId, input.note ?? null, {
      targetAccountId: targetAccount.id
    })

    if (!asset) {
      // Cash-only internal transfer between accounts/groups
      if (input.grossAmountMinor <= 0) {
        throw new LedgerEngineError('VALIDATION_ERROR', 'Cash TRANSFER_INTERNAL requires grossAmountMinor > 0')
      }
      const baseMinor = convertMinorCurrency(input.grossAmountMinor, currency, baseCurrency, txFxRateMicros)
      const outCash: CashEntryRecord = {
        id: idGenerator(),
        eventId: event.id,
        accountId: sourceAccount.id,
        groupIdSnapshot: sourceAccount.groupId,
        includeInInvestmentSnapshot: sourceAccount.includeInInvestment,
        currency,
        amountDeltaMinor: -input.grossAmountMinor,
        txFxRateMicros,
        baseAmountMinor: -baseMinor,
        settlementStatus: 'settled',
        entryRole: 'internal_transfer'
      }
      const inCash: CashEntryRecord = {
        id: idGenerator(),
        eventId: event.id,
        accountId: targetAccount.id,
        groupIdSnapshot: targetAccount.groupId,
        includeInInvestmentSnapshot: targetAccount.includeInInvestment,
        currency,
        amountDeltaMinor: input.grossAmountMinor,
        txFxRateMicros,
        baseAmountMinor: baseMinor,
        settlementStatus: 'settled',
        entryRole: 'internal_transfer'
      }
      return {
        events: [event],
        positionEntries: [],
        cashEntries: [outCash, inCash],
        cashCheckpoints: [],
        calibrationEntries: [],
        journal: makeJournal(event.id)
      }
    }

    // Asset TRANSFER_INTERNAL (carries cost basis, realizedPnL = 0, fair-value group CF)
    const qty = input.quantityScaled ?? 0
    if (qty <= 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'Asset TRANSFER_INTERNAL requires positive quantityScaled')
    }
    if (currentPositionQtyScaled !== undefined) {
      assertNonNegativeQty(currentPositionQtyScaled, -qty, asset.symbol)
    }
    const unitPriceScaled =
      input.unitPriceScaled && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : deriveUnitPriceScaled(input.grossAmountMinor, qty, currency)
    const fairValueMinor =
      input.grossAmountMinor > 0 ? input.grossAmountMinor : calcGrossMinor(qty, unitPriceScaled, currency)
    const fairValueBaseMinor = convertMinorCurrency(fairValueMinor, currency, baseCurrency, txFxRateMicros)

    let carriedCostMinor: number | null = input.costBasisOverrideMinor ?? null
    if (
      carriedCostMinor === null &&
      currentPositionCostBasisMinor !== undefined &&
      currentPositionQtyScaled !== undefined &&
      currentPositionQtyScaled > 0
    ) {
      carriedCostMinor =
        qty === currentPositionQtyScaled
          ? currentPositionCostBasisMinor
          : toSafeNumber(
              mulDivHalfEven(BigInt(currentPositionCostBasisMinor), BigInt(qty), BigInt(currentPositionQtyScaled)),
              'carriedCostBasisMinor'
            )
    }

    const destAsset = targetAsset ?? asset
    const outPos: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: effectiveAssetGroupId(asset, sourceAccount),
      includeInInvestmentSnapshot: effectiveAssetIncludeInInvestment(asset),
      quantityDeltaScaled: -qty,
      unitPriceScaled,
      grossAmountMinor: fairValueMinor,
      feeMinor: 0,
      taxMinor: 0,
      currency,
      txFxRateMicros,
      baseAmountMinor: fairValueBaseMinor,
      costBasisOverrideMinor: carriedCostMinor,
      pendingStatus: 'settled'
    }
    const inPos: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: destAsset.id,
      accountId: targetAccount.id,
      groupIdSnapshot: effectiveAssetGroupId(destAsset, targetAccount),
      includeInInvestmentSnapshot: effectiveAssetIncludeInInvestment(destAsset),
      quantityDeltaScaled: qty,
      unitPriceScaled,
      grossAmountMinor: fairValueMinor,
      feeMinor: 0,
      taxMinor: 0,
      currency,
      txFxRateMicros,
      baseAmountMinor: fairValueBaseMinor,
      costBasisOverrideMinor: carriedCostMinor,
      pendingStatus: 'settled'
    }

    return {
      events: [event],
      positionEntries: [outPos, inPos],
      cashEntries: [],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // All remaining trade event types require an asset
  if (!asset) {
    throw new LedgerEngineError('VALIDATION_ERROR', `${input.eventType} requires an asset`)
  }
  const posGroupId = effectiveAssetGroupId(asset, sourceAccount)
  const posIncludeInInv = effectiveAssetIncludeInInvestment(asset)

  // --- BUY with pendingConfirmation=true -> FUND_SUBSCRIBE_PENDING (A08) ---
  if (input.eventType === 'BUY' && input.pendingConfirmation === true) {
    if (input.grossAmountMinor <= 0) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'Pending fund BUY requires grossAmountMinor > 0'
      )
    }
    const totalOutlayMinor = input.grossAmountMinor + feeMinor + taxMinor
    const baseOutlayMinor = convertMinorCurrency(totalOutlayMinor, currency, baseCurrency, txFxRateMicros)
    const cutoffTag = input.cutoffWindow ? `[cutoff:${input.cutoffWindow}]` : null
    const mergedNote = cutoffTag
      ? input.note && !input.note.includes(cutoffTag)
        ? `${input.note} ${cutoffTag}`
        : input.note ?? cutoffTag
      : input.note ?? null

    const event = makeEvent('FUND_SUBSCRIBE_PENDING', seqInDay, null, mergedNote, {
      cutoffWindow: input.cutoffWindow ?? null
    })
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: input.grossAmountMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: baseOutlayMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'pending_confirm'
    }
    const cashEntries: CashEntryRecord[] = []
    if (input.linkCashAccount) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: cashAccount.id,
        groupIdSnapshot: cashAccount.groupId,
        includeInInvestmentSnapshot: cashAccount.includeInInvestment,
        currency,
        amountDeltaMinor: -totalOutlayMinor,
        txFxRateMicros,
        baseAmountMinor: -baseOutlayMinor,
        settlementStatus: 'settled',
        entryRole: 'trade_settlement'
      })
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- CALIBRATE_SHARES ("校准总份额", zero cash deduction, A08) ---
  if (input.eventType === 'CALIBRATE_SHARES') {
    if (input.linkCashAccount) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'CALIBRATE_SHARES cannot deduct from current cash (linkCashAccount must be false)'
      )
    }
    const targetQty = input.quantityScaled
    if (targetQty === undefined || !Number.isSafeInteger(targetQty) || targetQty < 0) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'CALIBRATE_SHARES requires a non-negative target quantityScaled'
      )
    }
    const priorQty = currentPositionQtyScaled ?? 0
    const deltaQty = targetQty - priorQty
    if (deltaQty === 0) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'CALIBRATE_SHARES target quantity matches current holding quantity'
      )
    }
    const absDeltaQty = Math.abs(deltaQty)
    const computedGross =
      input.grossAmountMinor > 0
        ? input.grossAmountMinor
        : input.unitPriceScaled && input.unitPriceScaled > 0
          ? calcGrossMinor(absDeltaQty, input.unitPriceScaled, currency)
          : 0
    const unitPriceScaled =
      input.unitPriceScaled && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : computedGross > 0
          ? deriveUnitPriceScaled(computedGross, absDeltaQty, currency)
          : 0
    const baseAmt =
      computedGross > 0
        ? convertMinorCurrency(computedGross, currency, baseCurrency, txFxRateMicros)
        : 0

    const event = makeEvent('CALIBRATION', seqInDay, null, input.note ?? 'CALIBRATE_SHARES', {
      calibrateSharesTargetQty: targetQty,
      calibrateSharesPriorQty: priorQty
    })
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: deltaQty,
      unitPriceScaled,
      grossAmountMinor: computedGross,
      feeMinor: 0,
      taxMinor: 0,
      currency,
      txFxRateMicros,
      baseAmountMinor: deltaQty >= 0 ? baseAmt : -baseAmt,
      costBasisOverrideMinor: input.costBasisOverrideMinor ?? null,
      pendingStatus: 'settled'
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries: [],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- BUY ---
  if (input.eventType === 'BUY') {
    const qty = input.quantityScaled ?? 0
    if (qty < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'BUY requires non-negative quantityScaled')
    }
    const grossMinor =
      input.grossAmountMinor > 0
        ? input.grossAmountMinor
        : calcGrossMinor(qty, input.unitPriceScaled ?? 0, currency)
    const unitPriceScaled =
      input.unitPriceScaled && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : deriveUnitPriceScaled(grossMinor, qty, currency)
    const totalOutlayMinor = grossMinor + feeMinor + taxMinor
    const totalOutlayBaseMinor = convertMinorCurrency(totalOutlayMinor, currency, baseCurrency, txFxRateMicros)

    const event = makeEvent('BUY', seqInDay, null, input.note ?? null)
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: qty,
      unitPriceScaled,
      grossAmountMinor: grossMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: totalOutlayBaseMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'settled'
    }
    const cashEntry: CashEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      accountId: cashAccount.id,
      groupIdSnapshot: cashAccount.groupId,
      includeInInvestmentSnapshot: cashAccount.includeInInvestment,
      currency,
      amountDeltaMinor: -totalOutlayMinor,
      txFxRateMicros,
      baseAmountMinor: -totalOutlayBaseMinor,
      settlementStatus: 'settled',
      entryRole: 'trade_settlement'
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries: [cashEntry],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- SELL ---
  if (input.eventType === 'SELL') {
    const qty = input.quantityScaled ?? 0
    if (qty < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'SELL requires non-negative quantityScaled')
    }
    if (!input.allowShortMargin && currentPositionQtyScaled !== undefined) {
      assertNonNegativeQty(currentPositionQtyScaled, -qty, asset.symbol)
    }
    const grossMinor =
      input.grossAmountMinor > 0
        ? input.grossAmountMinor
        : calcGrossMinor(qty, input.unitPriceScaled ?? 0, currency)
    const unitPriceScaled =
      input.unitPriceScaled && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : deriveUnitPriceScaled(grossMinor, qty, currency)
    const netProceedsMinor = grossMinor - feeMinor - taxMinor
    const grossBaseMinor = convertMinorCurrency(grossMinor, currency, baseCurrency, txFxRateMicros)
    const netProceedsBaseMinor = convertMinorCurrency(netProceedsMinor, currency, baseCurrency, txFxRateMicros)

    const event = makeEvent('SELL', seqInDay, null, input.note ?? null)
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: -qty,
      unitPriceScaled,
      grossAmountMinor: grossMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: grossBaseMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'settled'
    }
    const cashEntries: CashEntryRecord[] = []
    if (input.linkCashAccount) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: cashAccount.id,
        groupIdSnapshot: cashAccount.groupId,
        includeInInvestmentSnapshot: cashAccount.includeInInvestment,
        currency,
        amountDeltaMinor: netProceedsMinor,
        txFxRateMicros,
        baseAmountMinor: netProceedsBaseMinor,
        settlementStatus: 'settled',
        entryRole: 'trade_settlement'
      })
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- OPENING_POSITION | LEGACY_MATCHED | TRANSFER_EXTERNAL ---
  if (isUnlinkedBackfillType(input.eventType)) {
    const qty = input.quantityScaled ?? 0
    if (qty < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', `${input.eventType} requires non-negative quantityScaled`)
    }
    const computedGross =
      input.grossAmountMinor > 0
        ? input.grossAmountMinor
        : input.unitPriceScaled && input.unitPriceScaled > 0
          ? calcGrossMinor(qty, input.unitPriceScaled, currency)
          : 0
    const costBasisMinor =
      input.costBasisOverrideMinor != null
        ? input.costBasisOverrideMinor
        : computedGross + feeMinor + taxMinor
    if (
      input.costBasisOverrideMinor == null &&
      computedGross === 0 &&
      (input.unitPriceScaled ?? 0) === 0
    ) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        `${input.eventType} requires explicit costBasisOverrideMinor, grossAmountMinor, or unitPriceScaled`
      )
    }
    const unitPriceScaled =
      input.unitPriceScaled && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : deriveUnitPriceScaled(costBasisMinor, qty, currency)
    const baseCostMinor = convertMinorCurrency(costBasisMinor, currency, baseCurrency, txFxRateMicros)

    const event = makeEvent(input.eventType, seqInDay, null, input.note ?? null)
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: qty,
      unitPriceScaled,
      grossAmountMinor: computedGross > 0 ? computedGross : costBasisMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: baseCostMinor,
      costBasisOverrideMinor: costBasisMinor,
      pendingStatus: 'settled'
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries: [],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- DIVIDEND ---
  if (input.eventType === 'DIVIDEND') {
    if (input.grossAmountMinor < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'DIVIDEND requires grossAmountMinor >= 0')
    }
    const netDivMinor = input.grossAmountMinor - feeMinor - taxMinor
    const netDivBaseMinor = convertMinorCurrency(netDivMinor, currency, baseCurrency, txFxRateMicros)
    const event = makeEvent('DIVIDEND', seqInDay, null, input.note ?? null)
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: input.grossAmountMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: netDivBaseMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'settled',
      ...(input.isSpecialDistribution !== undefined
        ? { isSpecialDistribution: input.isSpecialDistribution }
        : {}),
      ...(input.taxUnknown !== undefined ? { taxUnknown: input.taxUnknown } : {})
    }
    const cashEntries: CashEntryRecord[] = []
    if (input.linkCashAccount) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: cashAccount.id,
        groupIdSnapshot: cashAccount.groupId,
        includeInInvestmentSnapshot: cashAccount.includeInInvestment,
        currency,
        amountDeltaMinor: netDivMinor,
        txFxRateMicros,
        baseAmountMinor: netDivBaseMinor,
        settlementStatus: 'settled',
        entryRole: 'dividend'
      })
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- DRIP: Atomic 2-event split (DIVIDEND + same-amount BUY, linked by transferPairId) ---
  if (input.eventType === 'DRIP') {
    const qty = input.quantityScaled ?? 0
    if (qty < 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'DRIP requires non-negative quantityScaled')
    }
    const grossDivMinor =
      input.grossAmountMinor > 0
        ? input.grossAmountMinor
        : calcGrossMinor(qty, input.unitPriceScaled ?? 0, currency) + feeMinor + taxMinor
    const netDivMinor = grossDivMinor - taxMinor
    if (netDivMinor < 0 || (grossDivMinor > 0 && netDivMinor <= 0)) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'DRIP net dividend amount must be positive')
    }
    const reinvestGrossMinor = netDivMinor - feeMinor
    if (reinvestGrossMinor < 0 || (grossDivMinor > 0 && reinvestGrossMinor <= 0)) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'DRIP net amount after tax and fee must be strictly positive'
      )
    }
    const unitPriceScaled =
      input.unitPriceScaled && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : deriveUnitPriceScaled(reinvestGrossMinor, qty, currency)
    const netDivBaseMinor = convertMinorCurrency(netDivMinor, currency, baseCurrency, txFxRateMicros)

    const dripPairId = idGenerator()
    const divEvent = makeEvent('DIVIDEND', seqInDay, dripPairId, input.note ?? 'DRIP dividend', {
      dripLeg: 'dividend'
    })
    const buyEvent = makeEvent('BUY', seqInDay + 1, dripPairId, input.note ?? 'DRIP reinvestment', {
      dripLeg: 'reinvest'
    })

    const divPosEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: divEvent.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: grossDivMinor,
      feeMinor: 0,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: netDivBaseMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'settled',
      ...(input.isSpecialDistribution !== undefined
        ? { isSpecialDistribution: input.isSpecialDistribution }
        : {}),
      ...(input.taxUnknown !== undefined ? { taxUnknown: input.taxUnknown } : {})
    }
    const divCashEntry: CashEntryRecord = {
      id: idGenerator(),
      eventId: divEvent.id,
      accountId: cashAccount.id,
      groupIdSnapshot: cashAccount.groupId,
      includeInInvestmentSnapshot: cashAccount.includeInInvestment,
      currency,
      amountDeltaMinor: netDivMinor,
      txFxRateMicros,
      baseAmountMinor: netDivBaseMinor,
      settlementStatus: 'settled',
      entryRole: 'dividend'
    }

    const buyPosEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: buyEvent.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: qty,
      unitPriceScaled,
      grossAmountMinor: reinvestGrossMinor,
      feeMinor,
      taxMinor: 0,
      currency,
      txFxRateMicros,
      baseAmountMinor: netDivBaseMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'settled'
    }
    const buyCashEntry: CashEntryRecord = {
      id: idGenerator(),
      eventId: buyEvent.id,
      accountId: cashAccount.id,
      groupIdSnapshot: cashAccount.groupId,
      includeInInvestmentSnapshot: cashAccount.includeInInvestment,
      currency,
      amountDeltaMinor: -netDivMinor,
      txFxRateMicros,
      baseAmountMinor: -netDivBaseMinor,
      settlementStatus: 'settled',
      entryRole: 'trade_settlement'
    }

    return {
      events: [divEvent, buyEvent],
      positionEntries: [divPosEntry, buyPosEntry],
      cashEntries: [divCashEntry, buyCashEntry],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(buyEvent.id)
    }
  }

  // --- SPLIT ---
  if (input.eventType === 'SPLIT') {
    const num = input.splitRatioNumerator
    const den = input.splitRatioDenominator
    if (num === undefined || den === undefined || num <= 0 || den <= 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'SPLIT requires positive splitRatioNumerator and splitRatioDenominator')
    }
    if (currentPositionQtyScaled === undefined) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'SPLIT requires currentPositionQtyScaled')
    }
    if (currentPositionQtyScaled <= 0) {
      throw new LedgerEngineError(
        'VALIDATION_ERROR',
        'Cannot record SPLIT when holding quantity prior to split event is zero'
      )
    }
    const splitRatioMicros = computeStockSplitRatioMicros(num, den)
    const newQty = mulDivHalfEven(BigInt(currentPositionQtyScaled), BigInt(splitRatioMicros), FX_SCALE_BIGINT)
    const deltaQty = toSafeNumber(newQty - BigInt(currentPositionQtyScaled), 'splitDeltaQty')
    assertNonNegativeQty(currentPositionQtyScaled, deltaQty, asset.symbol)

    const event = makeEvent('SPLIT', seqInDay, null, input.note ?? null, {
      splitRatio: `${num}:${den}`
    })
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: deltaQty,
      unitPriceScaled: 0,
      grossAmountMinor: 0,
      feeMinor: 0,
      taxMinor: 0,
      currency,
      txFxRateMicros,
      baseAmountMinor: 0,
      costBasisOverrideMinor: null,
      splitRatioMicros,
      pendingStatus: 'settled'
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries: [],
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  // --- FUND_SUBSCRIBE_PENDING ---
  if (input.eventType === 'FUND_SUBSCRIBE_PENDING') {
    if (input.grossAmountMinor <= 0) {
      throw new LedgerEngineError('VALIDATION_ERROR', 'FUND_SUBSCRIBE_PENDING requires grossAmountMinor > 0')
    }
    const totalOutlayMinor = input.grossAmountMinor + feeMinor + taxMinor
    const baseOutlayMinor = convertMinorCurrency(totalOutlayMinor, currency, baseCurrency, txFxRateMicros)

    const event = makeEvent('FUND_SUBSCRIBE_PENDING', seqInDay, null, input.note ?? null)
    const positionEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: asset.id,
      accountId: sourceAccount.id,
      groupIdSnapshot: posGroupId,
      includeInInvestmentSnapshot: posIncludeInInv,
      quantityDeltaScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: input.grossAmountMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      baseAmountMinor: baseOutlayMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'pending_confirm'
    }
    const cashEntries: CashEntryRecord[] = []
    if (input.linkCashAccount) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: cashAccount.id,
        groupIdSnapshot: cashAccount.groupId,
        includeInInvestmentSnapshot: cashAccount.includeInInvestment,
        currency,
        amountDeltaMinor: -totalOutlayMinor,
        txFxRateMicros,
        baseAmountMinor: -baseOutlayMinor,
        settlementStatus: 'settled',
        entryRole: 'trade_settlement'
      })
    }
    return {
      events: [event],
      positionEntries: [positionEntry],
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: makeJournal(event.id)
    }
  }

  throw new LedgerEngineError('VALIDATION_ERROR', `Unsupported trade event type: ${String(input.eventType)}`)
}

/**
 * Confirms or cancels a pending OTC mutual fund subscription (FUND_SUBSCRIBE_PENDING -> FUND_SUBSCRIBE_CONFIRM).
 */
export function buildConfirmPendingFundPlan(params: BuildConfirmPendingFundPlanParams): LedgerWritePlan {
  const {
    input,
    pendingEvent,
    pendingPositionEntry,
    pendingCashEntry = null,
    baseCurrency,
    seqInDay,
    idGenerator = defaultIdGenerator,
    nowIso = new Date().toISOString()
  } = params

  if (pendingEvent.eventType !== 'FUND_SUBSCRIBE_PENDING') {
    throw new LedgerEngineError('CONFLICT', 'Target event is not a FUND_SUBSCRIBE_PENDING event')
  }
  if (pendingPositionEntry.pendingStatus !== 'pending_confirm') {
    throw new LedgerEngineError('CONFLICT', 'Pending fund subscription has already been settled or cancelled')
  }
  if (input.confirmDate < pendingEvent.eventDate) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      `confirmDate (${input.confirmDate}) cannot precede subscription date (${pendingEvent.eventDate})`
    )
  }

  const pendingTotalOutlayMinor =
    pendingPositionEntry.grossAmountMinor +
    pendingPositionEntry.feeMinor +
    pendingPositionEntry.taxMinor
  const confirmFeeMinor = input.feeMinor ?? 0

  const event: LedgerEventRecord = {
    id: idGenerator(),
    eventType: 'FUND_SUBSCRIBE_CONFIRM',
    eventDate: input.confirmDate,
    seqInDay,
    reversesEventId: null,
    transferPairId: pendingEvent.id,
    source: 'manual',
    institutionCode: null,
    externalAccountRef: null,
    externalTxId: null,
    contentFingerprint: computeContentFingerprint({
      eventType: 'FUND_SUBSCRIBE_CONFIRM',
      pendingEventId: pendingEvent.id,
      confirmDate: input.confirmDate,
      status: input.status,
      officialNavScaled: input.officialNavScaled,
      confirmedUnitsScaled: input.confirmedUnitsScaled
    }),
    note: input.note ?? null,
    createdAt: nowIso
  }

  if (input.status === 'cancelled') {
    const cancelPosEntry: PositionEntryRecord = {
      id: idGenerator(),
      eventId: event.id,
      assetId: pendingPositionEntry.assetId,
      accountId: pendingPositionEntry.accountId,
      groupIdSnapshot: pendingPositionEntry.groupIdSnapshot,
      includeInInvestmentSnapshot: pendingPositionEntry.includeInInvestmentSnapshot,
      quantityDeltaScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: 0,
      feeMinor: 0,
      taxMinor: 0,
      currency: pendingPositionEntry.currency,
      txFxRateMicros: pendingPositionEntry.txFxRateMicros,
      baseAmountMinor: 0,
      costBasisOverrideMinor: null,
      pendingStatus: 'cancelled'
    }
    const cashEntries: CashEntryRecord[] = []
    if (pendingCashEntry) {
      cashEntries.push({
        id: idGenerator(),
        eventId: event.id,
        accountId: pendingCashEntry.accountId,
        groupIdSnapshot: pendingCashEntry.groupIdSnapshot,
        includeInInvestmentSnapshot: pendingCashEntry.includeInInvestmentSnapshot,
        currency: pendingCashEntry.currency,
        amountDeltaMinor: -pendingCashEntry.amountDeltaMinor,
        txFxRateMicros: pendingCashEntry.txFxRateMicros,
        baseAmountMinor: -pendingCashEntry.baseAmountMinor,
        settlementStatus: 'settled',
        entryRole: 'reversal'
      })
    }
    return {
      events: [event],
      positionEntries: [cancelPosEntry],
      cashEntries,
      cashCheckpoints: [],
      calibrationEntries: [],
      journal: null
    }
  }

  if (input.officialNavScaled <= 0 || input.confirmedUnitsScaled <= 0) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'Confirmed OTC fund subscription requires positive officialNavScaled and confirmedUnitsScaled'
    )
  }

  const confirmedGrossMinor = calcGrossMinor(
    input.confirmedUnitsScaled,
    input.officialNavScaled,
    pendingPositionEntry.currency
  )
  // Capitalized cost basis equals total cash paid on subscription
  const totalCostBaseMinor =
    pendingPositionEntry.baseAmountMinor > 0
      ? pendingPositionEntry.baseAmountMinor
      : convertMinorCurrency(
          pendingTotalOutlayMinor,
          pendingPositionEntry.currency,
          baseCurrency,
          pendingPositionEntry.txFxRateMicros
        )

  const confirmPosEntry: PositionEntryRecord = {
    id: idGenerator(),
    eventId: event.id,
    assetId: pendingPositionEntry.assetId,
    accountId: pendingPositionEntry.accountId,
    groupIdSnapshot: pendingPositionEntry.groupIdSnapshot,
    includeInInvestmentSnapshot: pendingPositionEntry.includeInInvestmentSnapshot,
    quantityDeltaScaled: input.confirmedUnitsScaled,
    unitPriceScaled: input.officialNavScaled,
    grossAmountMinor: confirmedGrossMinor,
    feeMinor: confirmFeeMinor,
    taxMinor: 0,
    currency: pendingPositionEntry.currency,
    txFxRateMicros: pendingPositionEntry.txFxRateMicros,
    baseAmountMinor: totalCostBaseMinor,
    costBasisOverrideMinor: pendingTotalOutlayMinor,
    pendingStatus: 'settled'
  }

  return {
    events: [event],
    positionEntries: [confirmPosEntry],
    cashEntries: [],
    cashCheckpoints: [],
    calibrationEntries: [],
    journal: null
  }
}

/**
 * Builds an atomic Track B calibration event plan (CONTRIBUTION, REDEMPTION, VALUATION, CALIBRATION),
 * optionally linked to a cash account (with zero external CF when both ends are in the same scope).
 */
export function buildCalibrationEventPlan(params: BuildCalibrationEventPlanParams): LedgerWritePlan {
  const {
    input,
    asset,
    assetAccount,
    linkedCashAccount = null,
    baseCurrency,
    seqInDay,
    previousCalibration = null,
    source = 'manual',
    idGenerator = defaultIdGenerator,
    nowIso = new Date().toISOString()
  } = params

  const txFxRateMicros = resolveTxFxRate(asset.currency, baseCurrency, input.txFxRateMicros)
  const event: LedgerEventRecord = {
    id: idGenerator(),
    eventType: input.entryKind,
    eventDate: input.observedDate,
    seqInDay,
    reversesEventId: null,
    transferPairId: null,
    source,
    institutionCode: null,
    externalAccountRef: null,
    externalTxId: null,
    contentFingerprint: computeContentFingerprint({
      eventType: input.entryKind,
      assetId: asset.id,
      observedDate: input.observedDate,
      observedBalanceMinor: input.observedBalanceMinor,
      principalCostMinor: input.principalCostMinor,
      flowAmountMinor: input.flowAmountMinor ?? null
    }),
    note: input.note ?? null,
    createdAt: nowIso
  }

  const calibrationEntry: CalibrationEntryRecord = {
    id: idGenerator(),
    eventId: event.id,
    assetId: asset.id,
    entryKind: input.entryKind,
    observedDate: input.observedDate,
    seqInDay,
    observedBalanceMinor: input.observedBalanceMinor,
    principalCostMinor: input.principalCostMinor,
    linkedCashAccountId: linkedCashAccount?.id ?? input.linkedCashAccountId ?? null,
    note: input.note ?? null
  }

  const positionEntries: PositionEntryRecord[] = []
  const cashEntries: CashEntryRecord[] = []
  if (input.entryKind === 'CONTRIBUTION' || input.entryKind === 'REDEMPTION') {
    let flowMinor = input.flowAmountMinor
    if (flowMinor === undefined) {
      if (input.entryKind === 'CONTRIBUTION') {
        flowMinor = previousCalibration
          ? Math.max(0, input.principalCostMinor - previousCalibration.principalCostMinor)
          : input.principalCostMinor
      } else {
        flowMinor = previousCalibration
          ? Math.max(0, previousCalibration.observedBalanceMinor - input.observedBalanceMinor)
          : 0
      }
    }
    if (flowMinor > 0) {
      const baseMinor = convertMinorCurrency(flowMinor, asset.currency, baseCurrency, txFxRateMicros)
      const assetSign = input.entryKind === 'CONTRIBUTION' ? 1 : -1
      // Freeze exact principal flow, native currency, FX rate, base amount, and group snapshot on
      // a zero-quantity position_entries record (Invariant: immune to later group moves, date-range
      // filtering, or missing linked cash accounts).
      positionEntries.push({
        id: idGenerator(),
        eventId: event.id,
        assetId: asset.id,
        accountId: assetAccount.id,
        groupIdSnapshot: effectiveAssetGroupId(asset, assetAccount),
        includeInInvestmentSnapshot: effectiveAssetIncludeInInvestment(asset),
        quantityDeltaScaled: 0,
        unitPriceScaled: 0,
        grossAmountMinor: flowMinor,
        feeMinor: 0,
        taxMinor: 0,
        currency: asset.currency,
        txFxRateMicros,
        baseAmountMinor: assetSign * baseMinor,
        costBasisOverrideMinor: null,
        pendingStatus: 'settled'
      })

      if (linkedCashAccount) {
        const cashSign = -assetSign
        cashEntries.push({
          id: idGenerator(),
          eventId: event.id,
          accountId: linkedCashAccount.id,
          groupIdSnapshot: linkedCashAccount.groupId,
          includeInInvestmentSnapshot: linkedCashAccount.includeInInvestment,
          currency: asset.currency,
          amountDeltaMinor: cashSign * flowMinor,
          txFxRateMicros,
          baseAmountMinor: cashSign * baseMinor,
          settlementStatus: 'settled',
          entryRole: 'contribution_redemption'
        })
      }
    }
  }

  return {
    events: [event],
    positionEntries,
    cashEntries,
    cashCheckpoints: [],
    calibrationEntries: [calibrationEntry],
    journal: null
  }
}

/**
 * Builds an atomic cash balance checkpoint plan recording observed total & frozen amounts.
 */
export function buildCashCheckpointPlan(params: BuildCashCheckpointPlanParams): LedgerWritePlan {
  const {
    input,
    account,
    seqInDay,
    source = 'manual',
    idGenerator = defaultIdGenerator,
    nowIso = new Date().toISOString()
  } = params

  if (input.frozenBalanceMinor < 0) {
    throw new LedgerEngineError('VALIDATION_ERROR', 'frozenBalanceMinor cannot be negative')
  }
  if (
    input.observedTotalBalanceMinor >= 0 &&
    input.frozenBalanceMinor > input.observedTotalBalanceMinor
  ) {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      'frozenBalanceMinor cannot exceed observedTotalBalanceMinor'
    )
  }

  const event: LedgerEventRecord = {
    id: idGenerator(),
    eventType: 'CALIBRATION',
    eventDate: input.observedDate,
    seqInDay,
    reversesEventId: null,
    transferPairId: null,
    source,
    institutionCode: null,
    externalAccountRef: null,
    externalTxId: null,
    contentFingerprint: computeContentFingerprint({
      eventType: 'CALIBRATION',
      accountId: account.id,
      currency: input.currency,
      observedDate: input.observedDate,
      observedTotalBalanceMinor: input.observedTotalBalanceMinor,
      frozenBalanceMinor: input.frozenBalanceMinor
    }),
    note: input.note ?? null,
    createdAt: nowIso
  }

  const checkpoint: CashCheckpointRecord = {
    id: idGenerator(),
    eventId: event.id,
    accountId: account.id,
    currency: input.currency,
    observedTotalBalanceMinor: input.observedTotalBalanceMinor,
    frozenBalanceMinor: input.frozenBalanceMinor,
    observedDate: input.observedDate,
    seqInDay,
    note: input.note ?? null
  }

  return {
    events: [event],
    positionEntries: [],
    cashEntries: [],
    cashCheckpoints: [checkpoint],
    calibrationEntries: [],
    journal: null
  }
}

/**
 * Builds an atomic REVERSAL plan offsetting an existing ledger event and all of its entries.
 */
export function buildReversalPlan(
  originalEvent: LedgerEventRecord,
  originalEntries: {
    positionEntries?: readonly PositionEntryRecord[]
    cashEntries?: readonly CashEntryRecord[]
    cashCheckpoints?: readonly CashCheckpointRecord[]
    calibrationEntries?: readonly CalibrationEntryRecord[]
  },
  options?: BuildReversalPlanOptions
): LedgerWritePlan {
  if (originalEvent.eventType === 'REVERSAL') {
    throw new LedgerEngineError('CONFLICT', 'Cannot reverse an event that is already a REVERSAL')
  }

  const idGenerator = options?.idGenerator ?? defaultIdGenerator
  const nowIso = options?.nowIso ?? new Date().toISOString()
  const reversalDate = options?.reversalDate ?? originalEvent.eventDate
  const seqInDay = options?.seqInDay ?? originalEvent.seqInDay + 1

  const event: LedgerEventRecord = {
    id: idGenerator(),
    eventType: 'REVERSAL',
    eventDate: reversalDate,
    seqInDay,
    reversesEventId: originalEvent.id,
    transferPairId: originalEvent.transferPairId,
    source: originalEvent.source,
    institutionCode: originalEvent.institutionCode,
    externalAccountRef: originalEvent.externalAccountRef,
    externalTxId: null,
    contentFingerprint: computeContentFingerprint({
      eventType: 'REVERSAL',
      reversesEventId: originalEvent.id,
      reversalDate
    }),
    note: options?.note ?? `Reversal of ${originalEvent.id}`,
    createdAt: nowIso
  }

  const positionEntries: PositionEntryRecord[] = (originalEntries.positionEntries ?? [])
    .filter((p) => p.eventId === originalEvent.id)
    .map((p) => ({
      ...p,
      id: idGenerator(),
      eventId: event.id,
      quantityDeltaScaled: -p.quantityDeltaScaled,
      grossAmountMinor: -p.grossAmountMinor,
      feeMinor: -p.feeMinor,
      taxMinor: -p.taxMinor,
      baseAmountMinor: -p.baseAmountMinor,
      splitRatioMicros: null
    }))

  const cashEntries: CashEntryRecord[] = (originalEntries.cashEntries ?? [])
    .filter((c) => c.eventId === originalEvent.id)
    .map((c) => ({
      ...c,
      id: idGenerator(),
      eventId: event.id,
      amountDeltaMinor: -c.amountDeltaMinor,
      baseAmountMinor: -c.baseAmountMinor,
      entryRole: 'reversal'
    }))

  return {
    events: [event],
    positionEntries,
    cashEntries,
    cashCheckpoints: [],
    calibrationEntries: [],
    journal: null
  }
}

/**
 * Builds an atomic DIVIDEND_TAX_ADJUSTMENT event plan linked to an existing DIVIDEND (or DRIP) event.
 * - `refund`: cash `+amount`, tax `-amount`, net PnL `+amount`
 * - `supplement`: cash `-amount`, tax `+amount`, net PnL `-amount`
 */
export function buildTaxAdjustmentPlan(params: BuildTaxAdjustmentPlanParams): LedgerWritePlan {
  const {
    input,
    originalEvent,
    originalPositionEntry = null,
    linkedCashAccount,
    baseCurrency,
    seqInDay,
    source = 'manual',
    idGenerator = defaultIdGenerator,
    nowIso = new Date().toISOString()
  } = params

  if (originalEvent.eventType !== 'DIVIDEND' && originalEvent.eventType !== 'DRIP') {
    throw new LedgerEngineError(
      'VALIDATION_ERROR',
      `DIVIDEND_TAX_ADJUSTMENT must link to a DIVIDEND or DRIP event, got ${originalEvent.eventType}`
    )
  }
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new LedgerEngineError('VALIDATION_ERROR', 'DIVIDEND_TAX_ADJUSTMENT requires positive amountMinor')
  }

  const txFxRateMicros = resolveTxFxRate(input.currency, baseCurrency, input.txFxRateMicros)
  const baseMagMinor = convertMinorCurrency(input.amountMinor, input.currency, baseCurrency, txFxRateMicros)
  const isRefund = input.adjustmentKind === 'refund'
  const signedCashDeltaMinor = isRefund ? input.amountMinor : -input.amountMinor
  const signedCashBaseMinor = isRefund ? baseMagMinor : -baseMagMinor
  const signedTaxDeltaMinor = isRefund ? -input.amountMinor : input.amountMinor

  const event: LedgerEventRecord = {
    id: idGenerator(),
    eventType: 'DIVIDEND_TAX_ADJUSTMENT',
    eventDate: input.eventDate,
    seqInDay,
    reversesEventId: null,
    transferPairId: null,
    relatedEventId: originalEvent.id,
    source,
    institutionCode: originalEvent.institutionCode,
    externalAccountRef: originalEvent.externalAccountRef,
    externalTxId: null,
    contentFingerprint: computeContentFingerprint({
      eventType: 'DIVIDEND_TAX_ADJUSTMENT',
      relatedEventId: originalEvent.id,
      eventDate: input.eventDate,
      adjustmentKind: input.adjustmentKind,
      amountMinor: input.amountMinor,
      currency: input.currency,
      linkedCashAccountId: linkedCashAccount.id
    }),
    note: input.note ?? null,
    createdAt: nowIso
  }

  const positionEntries: PositionEntryRecord[] = []
  if (originalPositionEntry) {
    positionEntries.push({
      id: idGenerator(),
      eventId: event.id,
      assetId: originalPositionEntry.assetId,
      accountId: originalPositionEntry.accountId,
      groupIdSnapshot: originalPositionEntry.groupIdSnapshot,
      includeInInvestmentSnapshot: originalPositionEntry.includeInInvestmentSnapshot,
      quantityDeltaScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: 0,
      feeMinor: 0,
      taxMinor: signedTaxDeltaMinor,
      currency: input.currency,
      txFxRateMicros,
      baseAmountMinor: signedCashBaseMinor,
      costBasisOverrideMinor: null,
      pendingStatus: 'settled'
    })
  }

  const cashEntry: CashEntryRecord = {
    id: idGenerator(),
    eventId: event.id,
    accountId: linkedCashAccount.id,
    groupIdSnapshot: linkedCashAccount.groupId,
    includeInInvestmentSnapshot: linkedCashAccount.includeInInvestment,
    currency: input.currency,
    amountDeltaMinor: signedCashDeltaMinor,
    txFxRateMicros,
    baseAmountMinor: signedCashBaseMinor,
    settlementStatus: 'settled',
    entryRole: 'fee_tax'
  }

  return {
    events: [event],
    positionEntries,
    cashEntries: [cashEntry],
    cashCheckpoints: [],
    calibrationEntries: [],
    journal: null
  }
}

// ---------------------------------------------------------------------------
// 2. Cash Account Balance + Checkpoint Incremental Reconciliation
// ---------------------------------------------------------------------------

export function attachEventMetaToCashEntries(
  cashEntries: readonly CashEntryRecord[],
  events: readonly LedgerEventRecord[]
): CashEntryWithEventMeta[] {
  const eventMap = new Map<string, LedgerEventRecord>()
  for (const ev of events) {
    eventMap.set(ev.id, ev)
  }
  const result: CashEntryWithEventMeta[] = []
  for (const entry of cashEntries) {
    const ev = eventMap.get(entry.eventId)
    if (!ev) continue
    result.push({
      ...entry,
      eventDate: ev.eventDate,
      seqInDay: ev.seqInDay,
      eventType: ev.eventType,
      reversesEventId: ev.reversesEventId,
      createdAt: ev.createdAt
    })
  }
  return result
}

function isDatedCashEntry(
  entry: CashEntryRecord | CashEntryWithEventMeta
): entry is CashEntryWithEventMeta {
  return 'eventDate' in entry && typeof entry.eventDate === 'string'
}

/**
 * Computes exact cash account balance using latest verified cash checkpoint + strictly later
 * effective cash_entries, explicitly separating frozen/unsettled balances and surfacing
 * reconciliationDiscrepancyMinor for backdated pre-checkpoint entries without altering
 * the current verified balance.
 */
export function computeCashAccountBalance(
  checkpoints: readonly CashCheckpointRecord[],
  cashEntries: readonly (CashEntryRecord | CashEntryWithEventMeta)[],
  optionsOrAsOfDate?: ComputeCashBalanceOptions | string
): CashBalanceResult {
  const options: ComputeCashBalanceOptions =
    typeof optionsOrAsOfDate === 'string'
      ? { asOfDate: optionsOrAsOfDate }
      : (optionsOrAsOfDate ?? {})

  const { events, asOfDate, accountId, currency } = options

  const eventMap = new Map<string, LedgerEventRecord>()
  if (events) {
    for (const ev of events) {
      eventMap.set(ev.id, ev)
    }
  }

  const { reversedEventIds, reversalEventIds } = events
    ? collectCancelledEventIds(events, asOfDate)
    : { reversedEventIds: new Set<string>(), reversalEventIds: new Set<string>() }

  // Also inspect inline event meta for reversals if events array wasn't supplied
  if (!events) {
    for (const entry of cashEntries) {
      if (isDatedCashEntry(entry) && entry.eventType === 'REVERSAL' && entry.reversesEventId) {
        if (!asOfDate || entry.eventDate <= asOfDate) {
          reversedEventIds.add(entry.reversesEventId)
          reversalEventIds.add(entry.eventId)
        }
      }
    }
  }

  const activeCheckpoints = checkpoints
    .filter((cp) => {
      if (accountId && cp.accountId !== accountId) return false
      if (currency && cp.currency !== currency) return false
      if (asOfDate && cp.observedDate > asOfDate) return false
      if (reversedEventIds.has(cp.eventId)) return false
      return true
    })
    .sort((a, b) =>
      compareChronological(a.observedDate, a.seqInDay, a.id, b.observedDate, b.seqInDay, b.id)
    )

  const activeEntries: CashEntryWithEventMeta[] = []
  for (const raw of cashEntries) {
    if (accountId && raw.accountId !== accountId) continue
    if (currency && raw.currency !== currency) continue
    if (reversedEventIds.has(raw.eventId) || reversalEventIds.has(raw.eventId)) continue

    let dated: CashEntryWithEventMeta
    if (isDatedCashEntry(raw)) {
      dated = raw
    } else {
      const ev = eventMap.get(raw.eventId)
      if (!ev) continue
      dated = {
        ...raw,
        eventDate: ev.eventDate,
        seqInDay: ev.seqInDay,
        eventType: ev.eventType,
        reversesEventId: ev.reversesEventId,
        createdAt: ev.createdAt
      }
    }

    if (asOfDate && dated.eventDate > asOfDate) continue
    activeEntries.push(dated)
  }

  activeEntries.sort((a, b) =>
    compareChronological(a.eventDate, a.seqInDay, a.id, b.eventDate, b.seqInDay, b.id)
  )

  // Case 1: No checkpoints yet — pure additive cash ledger
  if (activeCheckpoints.length === 0) {
    let total = 0n
    let frozen = 0n
    let unsettledInflow = 0n
    for (const entry of activeEntries) {
      const delta = BigInt(entry.amountDeltaMinor)
      total += delta
      if (entry.settlementStatus === 'frozen') {
        frozen += delta
      } else if (entry.settlementStatus === 'unsettled' && delta > 0n) {
        unsettledInflow += delta
      }
    }
    const clampedFrozen = frozen > 0n ? frozen : 0n
    const available = total - clampedFrozen - unsettledInflow
    return {
      totalMinor: toSafeNumber(total, 'cashTotalMinor'),
      frozenMinor: toSafeNumber(clampedFrozen, 'cashFrozenMinor'),
      availableMinor: toSafeNumber(available, 'cashAvailableMinor'),
      reconciliationDiscrepancyMinor: 0,
      latestCheckpointDate: null
    }
  }

  // Case 2: At least one verified checkpoint
  const latestCp = activeCheckpoints[activeCheckpoints.length - 1]
  const firstCp = activeCheckpoints[0]

  const isStrictlyAfter = (entry: CashEntryWithEventMeta, cp: CashCheckpointRecord): boolean => {
    if (entry.eventDate !== cp.observedDate) return entry.eventDate > cp.observedDate
    return entry.seqInDay > cp.seqInDay
  }

  const isAtOrBefore = (entry: CashEntryWithEventMeta, cp: CashCheckpointRecord): boolean => {
    return !isStrictlyAfter(entry, cp)
  }

  // Current verified balance = latest checkpoint total + strictly later entries
  let postTotalDelta = 0n
  let postFrozenDelta = 0n
  let postUnsettledInflow = 0n
  for (const entry of activeEntries) {
    if (isStrictlyAfter(entry, latestCp)) {
      const delta = BigInt(entry.amountDeltaMinor)
      postTotalDelta += delta
      if (entry.settlementStatus === 'frozen') {
        postFrozenDelta += delta
      } else if (entry.settlementStatus === 'unsettled' && delta > 0n) {
        postUnsettledInflow += delta
      }
    }
  }

  const total = BigInt(latestCp.observedTotalBalanceMinor) + postTotalDelta
  const rawFrozen = BigInt(latestCp.frozenBalanceMinor) + postFrozenDelta
  const frozen = rawFrozen > 0n ? rawFrozen : 0n
  const available = total - frozen - postUnsettledInflow

  // Compute reconciliation discrepancy across checkpoints (telescoping interval sum)
  let discrepancy = 0n

  // 1) Pre-first-checkpoint entries
  const preFirstEntries = activeEntries.filter((e) => isAtOrBefore(e, firstCp))
  if (preFirstEntries.length > 0) {
    let preSum = 0n
    for (const e of preFirstEntries) {
      preSum += BigInt(e.amountDeltaMinor)
    }
    const firstCpEvent = eventMap.get(firstCp.eventId)
    const allPreEntriesCreatedAfterFirstCp =
      firstCpEvent?.createdAt !== undefined &&
      preFirstEntries.every(
        (e) => e.createdAt !== undefined && e.createdAt > firstCpEvent.createdAt
      )

    if (allPreEntriesCreatedAfterFirstCp) {
      // firstCp was originally an opening balance checkpoint (0 prior entries),
      // and entries were later backdated before it -> discrepancy equals -preSum
      discrepancy += -preSum
    } else {
      discrepancy += BigInt(firstCp.observedTotalBalanceMinor) - preSum
    }
  }

  // 2) Consecutive checkpoint intervals (C_{i-1}, C_i]
  for (let i = 1; i < activeCheckpoints.length; i += 1) {
    const prevCp = activeCheckpoints[i - 1]
    const currCp = activeCheckpoints[i]
    let intervalSum = 0n
    for (const e of activeEntries) {
      if (isStrictlyAfter(e, prevCp) && isAtOrBefore(e, currCp)) {
        intervalSum += BigInt(e.amountDeltaMinor)
      }
    }
    const expectedAtCurr = BigInt(prevCp.observedTotalBalanceMinor) + intervalSum
    discrepancy += BigInt(currCp.observedTotalBalanceMinor) - expectedAtCurr
  }

  return {
    totalMinor: toSafeNumber(total, 'cashTotalMinor'),
    frozenMinor: toSafeNumber(frozen, 'cashFrozenMinor'),
    availableMinor: toSafeNumber(available, 'cashAvailableMinor'),
    reconciliationDiscrepancyMinor: toSafeNumber(discrepancy, 'reconciliationDiscrepancyMinor'),
    latestCheckpointDate: latestCp.observedDate
  }
}

/**
 * Computes multi-currency cash balances across all accounts that hold cash checkpoints or entries.
 */
export function computeAllCashAccountBalances(
  accounts: readonly AccountRecord[],
  events: readonly LedgerEventRecord[],
  checkpoints: readonly CashCheckpointRecord[],
  cashEntries: readonly CashEntryRecord[],
  asOfDate?: string
): CashAccountBalance[] {
  const accountMap = new Map<string, AccountRecord>()
  for (const acc of accounts) {
    accountMap.set(acc.id, acc)
  }

  const pairKeys = new Map<string, { accountId: string; currency: CurrencyCode }>()
  for (const cp of checkpoints) {
    if (asOfDate && cp.observedDate > asOfDate) continue
    const key = `${cp.accountId}:${cp.currency}`
    if (!pairKeys.has(key)) {
      pairKeys.set(key, { accountId: cp.accountId, currency: cp.currency })
    }
  }
  const eventMap = new Map<string, LedgerEventRecord>()
  for (const ev of events) {
    eventMap.set(ev.id, ev)
  }
  for (const ce of cashEntries) {
    const ev = eventMap.get(ce.eventId)
    if (asOfDate && ev && ev.eventDate > asOfDate) continue
    const key = `${ce.accountId}:${ce.currency}`
    if (!pairKeys.has(key)) {
      pairKeys.set(key, { accountId: ce.accountId, currency: ce.currency })
    }
  }

  const results: CashAccountBalance[] = []
  for (const { accountId, currency } of pairKeys.values()) {
    const account = accountMap.get(accountId)
    if (!account) continue
    const bal = computeCashAccountBalance(checkpoints, cashEntries, {
      events,
      asOfDate,
      accountId,
      currency
    })
    results.push({
      accountId,
      currency,
      groupId: account.groupId,
      includeInInvestment: account.includeInInvestment,
      isLiquidCash: account.isLiquidCash,
      totalMinor: bal.totalMinor,
      frozenMinor: bal.frozenMinor,
      availableMinor: bal.availableMinor,
      reconciliationDiscrepancyMinor: bal.reconciliationDiscrepancyMinor,
      latestCheckpointDate: bal.latestCheckpointDate
    })
  }

  results.sort((a, b) =>
    a.accountId === b.accountId
      ? a.currency.localeCompare(b.currency)
      : a.accountId.localeCompare(b.accountId)
  )
  return results
}

// ---------------------------------------------------------------------------
// 3. Portfolio Boundary External Cashflow Classification (Historical Snapshot Invariant)
// ---------------------------------------------------------------------------

/**
 * Classifies whether a single economic event crosses the boundary of `scopeFilter`,
 * strictly using frozen `groupIdSnapshot` / `includeInInvestmentSnapshot` / `baseAmountMinor`
 * on entries so historical replays never drift when accounts later change groups.
 *
 * Sign convention:
 * - positive `amountBaseMinor` => `'inflow'` into the selected scope (BOD TWR +CF)
 * - negative `amountBaseMinor` => `'outflow'` out of the selected scope (BOD TWR -CF)
 */
export function classifyExternalCashflow(
  event: LedgerEventRecord,
  positionEntries: readonly PositionEntryRecord[],
  cashEntries: readonly CashEntryRecord[],
  scopeFilter: ScopeFilter,
  context?: ClassifyExternalCashflowContext
): ExternalCashflowItem[] {
  const posList = positionEntries.filter((p) => p.eventId === event.id)
  const cashList = cashEntries.filter((c) => c.eventId === event.id)
  const calList = (context?.calibrationEntries ?? []).filter((c) => c.eventId === event.id)

  const emit = (amountBaseMinor: number, reason: string): ExternalCashflowItem[] => {
    if (amountBaseMinor === 0) return []
    return [
      {
        eventId: event.id,
        eventDate: event.eventDate,
        seqInDay: event.seqInDay,
        amountBaseMinor,
        direction: amountBaseMinor > 0 ? 'inflow' : 'outflow',
        reason
      }
    ]
  }

  switch (event.eventType) {
    case 'REVERSAL':
    case 'DRIP':
    case 'SPLIT':
    case 'FEE':
    case 'VALUATION':
    case 'CALIBRATION':
      return []

    case 'DEPOSIT':
    case 'WITHDRAW': {
      let net = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          net += BigInt(c.baseAmountMinor)
        }
      }
      return emit(
        toSafeNumber(net, 'depositWithdrawCf'),
        event.eventType === 'DEPOSIT' ? 'cash_deposit' : 'cash_withdraw'
      )
    }

    case 'REPAYMENT': {
      // Spec §4.2: In full personal net worth view, paying a credit card reduces cash & debt equally (CF = 0).
      // In investment view or a specific portfolio group, cash leaving an in-scope account is an external outflow.
      if (
        scopeFilter.scope === 'net_worth' &&
        scopeFilter.groupScopeKey === ALL_GROUP_SCOPE_KEY
      ) {
        return []
      }
      let net = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          net += BigInt(c.baseAmountMinor)
        }
      }
      return emit(toSafeNumber(net, 'repaymentCf'), 'repayment_outflow')
    }

    case 'OPENING_POSITION':
    case 'LEGACY_MATCHED':
    case 'TRANSFER_EXTERNAL': {
      let net = 0n
      for (const p of posList) {
        if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
          const absBase = BigInt(Math.abs(p.baseAmountMinor))
          net += p.quantityDeltaScaled >= 0 ? absBase : -absBase
        }
      }
      return emit(toSafeNumber(net, 'backfillCf'), `unlinked_${event.eventType.toLowerCase()}`)
    }

    case 'TRANSFER_INTERNAL': {
      let net = 0n
      if (posList.length > 0) {
        for (const p of posList) {
          if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
            const fairBase = BigInt(Math.abs(p.baseAmountMinor))
            net += p.quantityDeltaScaled >= 0 ? fairBase : -fairBase
          }
        }
      }
      if (cashList.length > 0) {
        for (const c of cashList) {
          if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
            net += BigInt(c.baseAmountMinor)
          }
        }
      }
      return emit(toSafeNumber(net, 'transferInternalCf'), 'internal_transfer_boundary')
    }

    case 'BUY':
    case 'FUND_SUBSCRIBE_PENDING': {
      let posInScopeBase = 0n
      for (const p of posList) {
        if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
          posInScopeBase += BigInt(Math.abs(p.baseAmountMinor))
        }
      }
      let cashInScopeBase = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashInScopeBase += BigInt(c.baseAmountMinor) // negative for BUY outflow
        }
      }
      // If both position (+X) and cash (-X) are in scope => net = 0!
      // If only position (+X) is in scope => external inflow +X.
      // If only cash (-X) is in scope => external outflow -X.
      const net = posInScopeBase + cashInScopeBase
      return emit(toSafeNumber(net, 'buyBoundaryCf'), 'trade_boundary_flow')
    }

    case 'FUND_SUBSCRIBE_CONFIRM': {
      // Cash already left on FUND_SUBSCRIBE_PENDING; only cancelled refund can cross boundary
      const isCancelled = posList.some((p) => p.pendingStatus === 'cancelled')
      if (!isCancelled) return []
      // For cancelled subscription, refund returns cash while clearing pending asset
      let posInScopeBase = 0n
      let cashInScopeBase = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashInScopeBase += BigInt(c.baseAmountMinor) // positive refund
        }
      }
      const totalRefundBase = cashList.reduce((acc, c) => acc + BigInt(c.baseAmountMinor), 0n)
      const anyPosInScope = posList.some((p) =>
        isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)
      )
      if (anyPosInScope) {
        posInScopeBase = -totalRefundBase
      }
      return emit(toSafeNumber(posInScopeBase + cashInScopeBase, 'fundCancelCf'), 'fund_cancel_boundary')
    }

    case 'SELL': {
      // Net proceeds in base currency = gross - fee - tax (matches linked cash entry if present)
      let posInScopeNetProceeds = 0n
      for (const p of posList) {
        if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
          let feeTaxBase = 0n
          if (p.feeMinor + p.taxMinor > 0) {
            if (context?.baseCurrency) {
              feeTaxBase = BigInt(
                convertMinorCurrency(
                  p.feeMinor + p.taxMinor,
                  p.currency,
                  context.baseCurrency,
                  p.txFxRateMicros
                )
              )
            } else if (p.txFxRateMicros === FX_SCALE) {
              feeTaxBase = BigInt(p.feeMinor + p.taxMinor)
            } else if (p.grossAmountMinor > 0 && p.baseAmountMinor !== 0) {
              feeTaxBase = mulDivHalfEven(
                BigInt(p.feeMinor + p.taxMinor),
                BigInt(Math.abs(p.baseAmountMinor)),
                BigInt(p.grossAmountMinor)
              )
            } else {
              feeTaxBase = BigInt(p.feeMinor + p.taxMinor)
            }
          }
          // If linked cash entry exists for the same currency, prefer its exact net base amount when single-leg
          const matchedNetBase =
            posList.length === 1 && cashList.length === 1
              ? BigInt(Math.abs(cashList[0].baseAmountMinor))
              : BigInt(Math.abs(p.baseAmountMinor)) - feeTaxBase
          posInScopeNetProceeds += matchedNetBase
        }
      }
      let cashInScopeBase = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashInScopeBase += BigInt(c.baseAmountMinor) // positive proceeds
        }
      }
      // If both position (-proceeds) and cash (+proceeds) in scope => net = 0!
      // If position in scope and cash OUT of scope => external outflow (-proceeds).
      // If position OUT of scope and cash in scope => external inflow (+proceeds).
      const net = cashInScopeBase - posInScopeNetProceeds
      return emit(toSafeNumber(net, 'sellBoundaryCf'), 'sell_boundary_flow')
    }

    case 'DIVIDEND': {
      // Spec §4.2 Acceptance #5:
      // Retained dividend (asset in scope & cash in scope) => internal (CF = 0)!
      // Asset in scope & cash OUT of scope (or unlinked) => external outflow (-netDividend).
      // Asset OUT of scope & cash in scope => external inflow (+netDividend).
      let posInScopeDiv = 0n
      for (const p of posList) {
        if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
          posInScopeDiv += BigInt(Math.abs(p.baseAmountMinor))
        }
      }
      let cashInScopeDiv = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashInScopeDiv += BigInt(c.baseAmountMinor)
        }
      }
      const net = cashInScopeDiv - posInScopeDiv
      return emit(toSafeNumber(net, 'dividendBoundaryCf'), 'dividend_boundary_flow')
    }

    case 'INTEREST': {
      // Cash-only interest (no position leg) is internal yield on cash -> CF = 0.
      if (posList.length === 0) return []
      let posInScopeInt = 0n
      for (const p of posList) {
        if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
          posInScopeInt += BigInt(Math.abs(p.baseAmountMinor))
        }
      }
      let cashInScopeInt = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashInScopeInt += BigInt(c.baseAmountMinor)
        }
      }
      const net = cashInScopeInt - posInScopeInt
      return emit(toSafeNumber(net, 'interestBoundaryCf'), 'interest_boundary_flow')
    }

    case 'DIVIDEND_TAX_ADJUSTMENT': {
      // Cash-only tax adjustment has no position boundary crossing -> internal CF = 0.
      if (posList.length === 0) return []
      let posInScopeAdj = 0n
      for (const p of posList) {
        if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
          posInScopeAdj += BigInt(p.baseAmountMinor)
        }
      }
      let cashInScopeAdj = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashInScopeAdj += BigInt(c.baseAmountMinor)
        }
      }
      const net = cashInScopeAdj - posInScopeAdj
      return emit(toSafeNumber(net, 'taxAdjustmentBoundaryCf'), 'tax_adjustment_boundary_flow')
    }

    case 'CONTRIBUTION':
    case 'REDEMPTION': {
      // Spec §4.1 Acceptance #4 & Invariant:
      // Prefer frozen position_entries flow snapshot (base_amount_minor, group_id_snapshot, tx_fx_rate_micros)
      // when present; fall back to linked cash leg or FX-converted incremental delta for legacy rows.
      let assetFlowInScope = 0n
      let cashFlowInScope = 0n
      for (const c of cashList) {
        if (isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) {
          cashFlowInScope += BigInt(c.baseAmountMinor)
        }
      }

      if (posList.length > 0) {
        for (const p of posList) {
          if (isInScope(p.includeInInvestmentSnapshot, p.groupIdSnapshot, scopeFilter)) {
            const absBase = BigInt(Math.abs(p.baseAmountMinor))
            assetFlowInScope += event.eventType === 'CONTRIBUTION' ? absBase : -absBase
          }
        }
      } else {
        for (const cal of calList) {
          const asset = context?.assetsById?.get(cal.assetId)
          const acc = asset ? context?.accountsById?.get(asset.accountId) : undefined
          const assetInclude = asset ? effectiveAssetIncludeInInvestment(asset) : true
          const assetGroup = asset ? effectiveAssetGroupId(asset, acc) : ''
          if (isInScope(assetInclude, assetGroup, scopeFilter)) {
            let flowBaseMag: bigint
            if (cashList.length > 0) {
              flowBaseMag = BigInt(Math.abs(cashList[0].baseAmountMinor))
            } else {
              const prevCal = context?.previousCalibrationByAssetId?.get(cal.assetId)
              const nativeInc =
                event.eventType === 'CONTRIBUTION'
                  ? prevCal
                    ? Math.max(0, cal.principalCostMinor - prevCal.principalCostMinor)
                    : Math.max(0, cal.principalCostMinor)
                  : prevCal
                    ? Math.max(0, prevCal.observedBalanceMinor - cal.observedBalanceMinor)
                    : 0
              const baseCurr = context?.baseCurrency
              if (asset && baseCurr && asset.currency !== baseCurr && nativeInc > 0) {
                const pair = `${asset.currency}/${baseCurr}`
                const rawFx =
                  context?.fxRatesByPair instanceof Map
                    ? context.fxRatesByPair.get(pair)
                    : (context?.fxRatesByPair as Readonly<Record<string, number>> | undefined)?.[pair]
                if (rawFx !== undefined && Number.isSafeInteger(rawFx) && rawFx > 0) {
                  flowBaseMag = BigInt(
                    convertMinorCurrency(nativeInc, asset.currency, baseCurr, rawFx)
                  )
                } else {
                  flowBaseMag = BigInt(nativeInc)
                }
              } else {
                flowBaseMag = BigInt(nativeInc)
              }
            }
            assetFlowInScope += event.eventType === 'CONTRIBUTION' ? flowBaseMag : -flowBaseMag
          }
        }
      }

      const net = assetFlowInScope + cashFlowInScope
      return emit(
        toSafeNumber(net, 'calibrationBoundaryCf'),
        event.eventType === 'CONTRIBUTION' ? 'contribution_boundary_flow' : 'redemption_boundary_flow'
      )
    }

    default:
      return []
  }
}

/**
 * Extracts all active (non-reversed) external cashflows across a chronological ledger history
 * for a given `ScopeFilter`, optionally bounded by `[fromDate, toDate]`.
 */
export function extractExternalCashflows(
  events: readonly LedgerEventRecord[],
  positionEntries: readonly PositionEntryRecord[],
  cashEntries: readonly CashEntryRecord[],
  scopeFilter: ScopeFilter,
  options?: ClassifyExternalCashflowContext & { fromDate?: string; toDate?: string }
): ExternalCashflowItem[] {
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, options?.toDate)

  const posByEvent = new Map<string, PositionEntryRecord[]>()
  for (const p of positionEntries) {
    const list = posByEvent.get(p.eventId)
    if (list) list.push(p)
    else posByEvent.set(p.eventId, [p])
  }

  const cashByEvent = new Map<string, CashEntryRecord[]>()
  for (const c of cashEntries) {
    const list = cashByEvent.get(c.eventId)
    if (list) list.push(c)
    else cashByEvent.set(c.eventId, [c])
  }

  const calByEvent = new Map<string, CalibrationEntryRecord[]>()
  for (const cal of options?.calibrationEntries ?? []) {
    const list = calByEvent.get(cal.eventId)
    if (list) list.push(cal)
    else calByEvent.set(cal.eventId, [cal])
  }

  // Sort ALL non-reversed events up to `toDate` FIRST so `previousCalibrationByAssetId`
  // warms up from history strictly prior to `fromDate` before emitting window cashflows (Invariant:).
  const chronologicalActive = events
    .filter((ev) => {
      if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) return false
      if (options?.toDate && ev.eventDate > options.toDate) return false
      return true
    })
    .sort((a, b) => compareChronological(a.eventDate, a.seqInDay, a.id, b.eventDate, b.seqInDay, b.id))

  const previousCalibrationByAssetId = new Map<string, CalibrationEntryRecord>()
  const items: ExternalCashflowItem[] = []
  for (const ev of chronologicalActive) {
    const evCals = calByEvent.get(ev.id) ?? []
    if (!options?.fromDate || ev.eventDate >= options.fromDate) {
      const evItems = classifyExternalCashflow(
        ev,
        posByEvent.get(ev.id) ?? [],
        cashByEvent.get(ev.id) ?? [],
        scopeFilter,
        {
          calibrationEntries: evCals,
          previousCalibrationByAssetId,
          assetsById: options?.assetsById,
          accountsById: options?.accountsById,
          baseCurrency: options?.baseCurrency,
          fxRatesByPair: options?.fxRatesByPair
        }
      )
      items.push(...evItems)
    }
    for (const cal of evCals) {
      previousCalibrationByAssetId.set(cal.assetId, cal)
    }
  }
  return items
}


// ---------------------------------------------------------------------------
// 4. Operation Log v1 Canonical Serialization & Immutable Builders (Task 4)
// ---------------------------------------------------------------------------

export function canonicalSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalSortValue)
  }
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    const keys = Object.keys(src).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const k of keys) {
      if (src[k] !== undefined) {
        out[k] = canonicalSortValue(src[k])
      }
    }
    return out
  }
  return value
}

/**
 * RFC 8785 / JCS-compatible recursive sorted-key JSON serialization with zero extra whitespace.
 * Guarantees byte-identical operationHash across Desktop TypeScript and Android Kotlin.
 */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalSortValue(value))
}

export interface ImmutableLedgerOperation {
  protocolVersion: 1
  ledgerId: string
  operationId: string
  keyEpoch: number
  actorId: string
  actorEpoch: number
  actorSequence: number
  dependencies: Record<string, number>
  hlc: string
  batchId: string | null
  batchSize?: number | null
  batchIndex?: number | null
  baseVersion: string | null
  businessDate: string
  intradaySequence: number | null
  rulesVersion: 1
  opType: string
  entityType: string
  entityId: string
  payload: Record<string, unknown>
  recordedAtUtc: string
  previousHash: string
  operationHash: string
  actorSignatureB64: string
}

export interface BuildImmutableOperationParams {
  ledgerId: string
  operationId: string
  keyEpoch?: number
  actorId: string
  actorEpoch: number
  actorSequence: number
  dependencies?: Record<string, number>
  hlc: string
  batchId?: string | null
  batchSize?: number | null
  batchIndex?: number | null
  baseVersion?: string | null
  businessDate: string
  intradaySequence?: number | null
  opType: string
  entityType: string
  entityId: string
  payload: Record<string, unknown>
  recordedAtUtc: string
  previousHash: string
  sha256Hex: (utf8String: string) => string
  signOperationHash?: (operationHashHex: string) => string
}

export function buildImmutableOperation(
  params: BuildImmutableOperationParams
): ImmutableLedgerOperation {
  const baseBody: Record<string, unknown> = {
    protocolVersion: 1,
    ledgerId: params.ledgerId,
    operationId: params.operationId,
    keyEpoch: params.keyEpoch ?? 1,
    actorId: params.actorId,
    actorEpoch: params.actorEpoch,
    actorSequence: params.actorSequence,
    dependencies: params.dependencies ?? {},
    hlc: params.hlc,
    batchId: params.batchId ?? null,
    baseVersion: params.baseVersion ?? null,
    businessDate: params.businessDate,
    intradaySequence: params.intradaySequence ?? null,
    rulesVersion: 1,
    opType: params.opType,
    entityType: params.entityType,
    entityId: params.entityId,
    payload: params.payload,
    recordedAtUtc: params.recordedAtUtc,
    previousHash: params.previousHash
  }
  if (params.batchSize !== undefined && params.batchSize !== null) {
    baseBody.batchSize = params.batchSize
  }
  if (params.batchIndex !== undefined && params.batchIndex !== null) {
    baseBody.batchIndex = params.batchIndex
  }

  const operationHash = params.sha256Hex(canonicalJsonStringify(baseBody))
  const actorSignatureB64 = params.signOperationHash ? params.signOperationHash(operationHash) : ''

  return {
    protocolVersion: 1,
    ledgerId: params.ledgerId,
    operationId: params.operationId,
    keyEpoch: params.keyEpoch ?? 1,
    actorId: params.actorId,
    actorEpoch: params.actorEpoch,
    actorSequence: params.actorSequence,
    dependencies: params.dependencies ?? {},
    hlc: params.hlc,
    batchId: params.batchId ?? null,
    ...(params.batchSize !== undefined && params.batchSize !== null ? { batchSize: params.batchSize } : {}),
    ...(params.batchIndex !== undefined && params.batchIndex !== null ? { batchIndex: params.batchIndex } : {}),
    baseVersion: params.baseVersion ?? null,
    businessDate: params.businessDate,
    intradaySequence: params.intradaySequence ?? null,
    rulesVersion: 1,
    opType: params.opType,
    entityType: params.entityType,
    entityId: params.entityId,
    payload: params.payload,
    recordedAtUtc: params.recordedAtUtc,
    previousHash: params.previousHash,
    operationHash,
    actorSignatureB64
  }
}
