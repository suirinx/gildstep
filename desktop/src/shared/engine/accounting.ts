import type {
  AccountRecord,
  AssetClass,
  AssetRecord,
  CalibrationEntryRecord,
  CashAccountBalance,
  CashEntryRecord,
  ComputedPosition,
  CurrencyCode,
  DisplayCurrencyCode,
  ExternalCashflowItem,
  FxRateRecord,
  InvestableCashBreakdown,
  LedgerEventRecord,
  PnlAttribution,
  PortfolioSnapshotRecord,
  PortfolioSummary,
  PositionEntryRecord,
  QuoteCacheRecord,
  TwrSeriesResult,
  ViewScope,
  XirrResult
} from '../types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../types/domain'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE,
  FX_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  assertNonNegativeQty,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import {
  collectCancelledEventIds,
  compareChronological,
  effectiveAssetGroupId,
  effectiveAssetIncludeInInvestment,
  isInScope,
  type ScopeFilter
} from './ledger'
import {
  computeForwardTwrSeries,
  computeXirr,
  externalCashflowsToXirrFlows
} from './returns'

// ---------------------------------------------------------------------------
// FX Map Helpers
// ---------------------------------------------------------------------------

export type FxRateMapInput =
  | ReadonlyMap<string, number | FxRateRecord>
  | Readonly<Record<string, number | FxRateRecord>>

function readRawFxMicros(fxMap: FxRateMapInput, pair: string): number | null {
  const entry =
    fxMap instanceof Map ? fxMap.get(pair) : (fxMap as Record<string, number | FxRateRecord>)[pair]
  if (entry === undefined) return null
  if (typeof entry === 'number') {
    return Number.isSafeInteger(entry) && entry > 0 ? entry : null
  }
  const effective = entry.manualOverrideMicros ?? entry.rateMicros
  return Number.isSafeInteger(effective) && effective > 0 ? effective : null
}

function resolveDirectOrInverseFx(
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxMap: FxRateMapInput
): number | null {
  if (fromCurrency === toCurrency) return FX_SCALE
  const direct = readRawFxMicros(fxMap, `${fromCurrency}/${toCurrency}`)
  if (direct !== null) return direct

  const inverse = readRawFxMicros(fxMap, `${toCurrency}/${fromCurrency}`)
  if (inverse !== null) {
    const inverted = mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(inverse))
    return inverted > 0n ? toSafeNumber(inverted, 'inverseFxMicros') : null
  }
  return null
}

/**
 * Resolves FX rate micros (`toCurrency` per 1 unit of `fromCurrency`, scaled 1e6).
 * Tries direct pair, inverse pair, then single-hop triangulation via CNY/USD.
 * Identity FX (FX_SCALE) is returned ONLY when `fromCurrency === toCurrency`.
 * Returns null if missing (explicitly flagging `missingFx`).
 */
export function resolveFxRateMicros(
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxMap: FxRateMapInput
): number | null {
  const direct = resolveDirectOrInverseFx(fromCurrency, toCurrency, fxMap)
  if (direct !== null) return direct

  const pivots: CurrencyCode[] = ['CNY', 'USD']
  for (const pivot of pivots) {
    if (pivot === fromCurrency || pivot === toCurrency) continue
    const leg1 = resolveDirectOrInverseFx(fromCurrency, pivot, fxMap)
    const leg2 = resolveDirectOrInverseFx(pivot, toCurrency, fxMap)
    if (leg1 !== null && leg2 !== null) {
      const cross = mulDivHalfEven(BigInt(leg1), BigInt(leg2), FX_SCALE_BIGINT)
      if (cross > 0n) {
        return toSafeNumber(cross, `crossFx(${fromCurrency}->${toCurrency})`)
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 1. Weighted-Average Cost & Attribution Engine (`computeAssetPositions`)
// ---------------------------------------------------------------------------

export interface ChronologicalCutoff {
  date: string // YYYY-MM-DD
  seqInDay: number
  /** When false, strictly excludes events at or after `(date, seqInDay)` (Invariant:). Default true. */
  inclusive?: boolean
}

export interface ComputeAssetPositionsOptions {
  accounts?: readonly AccountRecord[]
  cashEntries?: readonly CashEntryRecord[]
  asOfDate?: string
  asOfCutoff?: ChronologicalCutoff
  allowShortMargin?: boolean
}

interface InternalAssetState {
  qtyScaled: bigint
  costBasisMinor: bigint
  costBasisBaseMinor: bigint
  totalAcquiredCostBaseMinor: bigint
  pendingBuyAmountMinor: bigint
  pendingBuyBaseMinor: bigint
  realizedPricePnlBaseMinor: bigint
  realizedFxPnlBaseMinor: bigint
  dividendBaseMinor: bigint
  interestBaseMinor: bigint
  uncapitalizedFeeBaseMinor: bigint
}

function createEmptyAssetState(): InternalAssetState {
  return {
    qtyScaled: 0n,
    costBasisMinor: 0n,
    costBasisBaseMinor: 0n,
    totalAcquiredCostBaseMinor: 0n,
    pendingBuyAmountMinor: 0n,
    pendingBuyBaseMinor: 0n,
    realizedPricePnlBaseMinor: 0n,
    realizedFxPnlBaseMinor: 0n,
    dividendBaseMinor: 0n,
    interestBaseMinor: 0n,
    uncapitalizedFeeBaseMinor: 0n
  }
}

function toQuoteMap(
  quotes: ReadonlyMap<string, QuoteCacheRecord> | readonly QuoteCacheRecord[]
): ReadonlyMap<string, QuoteCacheRecord> {
  if (!Array.isArray(quotes)) return quotes as ReadonlyMap<string, QuoteCacheRecord>
  const map = new Map<string, QuoteCacheRecord>()
  for (const q of quotes) {
    map.set(q.assetId, q)
  }
  return map
}

function computeAvgCostUnitPriceScaled(
  costBasisMinor: bigint,
  qtyScaled: bigint,
  currency: CurrencyCode
): number {
  if (qtyScaled <= 0n || costBasisMinor <= 0n) return 0
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const avg = mulDivHalfEven(
    costBasisMinor * QTY_SCALE_BIGINT,
    PRICE_SCALE_BIGINT,
    qtyScaled * minorFactor
  )
  return toSafeNumber(avg, 'avgCostUnitPriceScaled')
}

/**
 * Deterministic intraday priority tie-breaker used ONLY when `eventDate` and `seqInDay` are equal
 * (e.g. same-day imported BUY + SELL with equal `seqInDay`), ensuring supply/credit events
 * (`OPENING_POSITION`, `BUY`, `DRIP`, `DEPOSIT`, `TRANSFER_INTERNAL`, `CALIBRATE_SHARES`, `SPLIT`)
 * deterministically replay before outflows (`SELL`, `WITHDRAW`) instead of depending on random UUID sort.
 */
const REPLAY_EVENT_PRIORITY_RANK: Readonly<Record<string, number>> = {
  OPENING_POSITION: 10,
  OPENING_SNAPSHOT: 10,
  LEGACY_MATCHED: 15,
  TRANSFER_EXTERNAL: 15,
  BUY: 20,
  DEPOSIT: 20,
  CONTRIBUTION: 20,
  FUND_SUBSCRIBE_PENDING: 20,
  FUND_SUBSCRIBE_CONFIRM: 20,
  TRANSFER_INTERNAL: 20,
  DIVIDEND: 25,
  INTEREST: 25,
  DRIP: 25,
  DIVIDEND_TAX_ADJUSTMENT: 25,
  CALIBRATE_SHARES: 28,
  CALIBRATION: 28,
  SPLIT: 30,
  CORPORATE_ACTION: 30,
  SELL: 40,
  WITHDRAW: 40,
  REDEMPTION: 40,
  REPAYMENT: 40,
  FEE: 50,
  VALUATION: 50,
  ADJUSTMENT: 50,
  REVERSAL: 50
}

export function getReplayEventPriorityRank(eventType: string): number {
  return REPLAY_EVENT_PRIORITY_RANK[eventType] ?? 99
}

export function compareChronologicalWithPriority(
  dateA: string,
  seqA: number,
  eventTypeA: string,
  idA: string,
  dateB: string,
  seqB: number,
  eventTypeB: string,
  idB: string
): number {
  if (dateA !== dateB) return dateA < dateB ? -1 : 1
  if (seqA !== seqB) return seqA - seqB
  const rankA = getReplayEventPriorityRank(eventTypeA)
  const rankB = getReplayEventPriorityRank(eventTypeB)
  if (rankA !== rankB) return rankA - rankB
  if (idA === idB) return 0
  return idA < idB ? -1 : 1
}

function isWithinCutoff(
  eventDate: string,
  seqInDay: number,
  asOfDate?: string,
  asOfCutoff?: ChronologicalCutoff
): boolean {
  if (asOfCutoff) {
    if (eventDate !== asOfCutoff.date) {
      return eventDate < asOfCutoff.date
    }
    const inclusive = asOfCutoff.inclusive ?? true
    return inclusive ? seqInDay <= asOfCutoff.seqInDay : seqInDay < asOfCutoff.seqInDay
  }
  if (asOfDate && eventDate > asOfDate) return false
  return true
}

/**
 * Replays active economic events chronologically to compute moving weighted-average cost basis,
 * pending OTC fund subscriptions, Track B calibration balances, and exact PnL attribution:
 *   pricePnlBaseMinor + fxPnlBaseMinor + dividendBaseMinor - uncapitalizedFeeBaseMinor === totalNetPnlBaseMinor
 *
 * Enforces explicit OVERSELL_ERROR (never clamps negative holdings) and clean tail allocation
 * when `remainingQty === 0`. Keeps intermediate PnL arithmetic in `bigint` (Invariant:).
 */
export function computeAssetPositions(
  assets: readonly AssetRecord[],
  events: readonly LedgerEventRecord[],
  positionEntries: readonly PositionEntryRecord[],
  calibrations: readonly CalibrationEntryRecord[],
  quotes: ReadonlyMap<string, QuoteCacheRecord> | readonly QuoteCacheRecord[],
  fxMap: FxRateMapInput,
  baseCurrency: CurrencyCode,
  options?: ComputeAssetPositionsOptions
): ComputedPosition[] {
  const asOfDate = options?.asOfDate
  const asOfCutoff = options?.asOfCutoff
  const effectiveCancelDate = asOfCutoff?.date ?? asOfDate

  const quoteMap = toQuoteMap(quotes)
  const accountMap = new Map<string, AccountRecord>()
  for (const acc of options?.accounts ?? []) {
    accountMap.set(acc.id, acc)
  }

  const assetMap = new Map<string, AssetRecord>()
  const stateByAsset = new Map<string, InternalAssetState>()
  for (const asset of assets) {
    assetMap.set(asset.id, asset)
    stateByAsset.set(asset.id, createEmptyAssetState())
  }

  // Collect cancellations up to the cutoff
  const reversedEventIds = new Set<string>()
  const reversalEventIds = new Set<string>()
  for (const ev of events) {
    if (!isWithinCutoff(ev.eventDate, ev.seqInDay, effectiveCancelDate, asOfCutoff)) continue
    if (ev.eventType === 'REVERSAL' && ev.reversesEventId) {
      reversedEventIds.add(ev.reversesEventId)
      reversalEventIds.add(ev.id)
    }
  }

  // Group position entries by eventId
  const entriesByEvent = new Map<string, PositionEntryRecord[]>()
  for (const pe of positionEntries) {
    const list = entriesByEvent.get(pe.eventId)
    if (list) list.push(pe)
    else entriesByEvent.set(pe.eventId, [pe])
  }

  // Sort active events chronologically within cutoff
  const activeEvents = events
    .filter((ev) => {
      if (!isWithinCutoff(ev.eventDate, ev.seqInDay, asOfDate, asOfCutoff)) return false
      if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) return false
      return true
    })
    .sort((a, b) =>
      compareChronologicalWithPriority(
        a.eventDate,
        a.seqInDay,
        a.eventType,
        a.id,
        b.eventDate,
        b.seqInDay,
        b.eventType,
        b.id
      )
    )

  // Track active pending fund subscriptions by pending eventId
  const pendingByEventId = new Map<string, { nativeMinor: bigint; baseMinor: bigint }>()
  // Track carried historical cost for TRANSFER_INTERNAL outgoing -> incoming legs
  const transferCarriedCost = new Map<string, { nativeMinor: bigint; baseMinor: bigint }>()

  for (const ev of activeEvents) {
    const evEntries = entriesByEvent.get(ev.id)
    if (!evEntries || evEntries.length === 0) continue

    // Process outgoing legs (qty < 0) before incoming legs (qty >= 0) so TRANSFER_INTERNAL
    // populates transferCarriedCost before the destination leg consumes it.
    const sortedEntries = [...evEntries].sort((a, b) => {
      const orderA = a.quantityDeltaScaled < 0 ? 0 : 1
      const orderB = b.quantityDeltaScaled < 0 ? 0 : 1
      if (orderA !== orderB) return orderA - orderB
      return a.id.localeCompare(b.id)
    })

    for (const entry of sortedEntries) {
      const asset = assetMap.get(entry.assetId)
      const state = stateByAsset.get(entry.assetId)
      if (!asset || !state || asset.trackingMode !== 'ledger') continue

      switch (ev.eventType) {
        case 'BUY':
        case 'OPENING_POSITION':
        case 'LEGACY_MATCHED':
        case 'TRANSFER_EXTERNAL': {
          if (entry.pendingStatus === 'cancelled') break
          if (ev.eventType === 'BUY' && entry.pendingStatus === 'pending_confirm') {
            const nativePending =
              BigInt(entry.grossAmountMinor) + BigInt(entry.feeMinor) + BigInt(entry.taxMinor)
            const isMissingFxUnresolved =
              entry.currency !== baseCurrency &&
              entry.baseAmountMinor === 0 &&
              entry.txFxRateMicros === FX_SCALE
            const basePending =
              entry.baseAmountMinor !== 0
                ? BigInt(entry.baseAmountMinor)
                : isMissingFxUnresolved
                  ? 0n
                  : BigInt(
                      convertMinorCurrency(
                        toSafeNumber(nativePending, 'pendingNative'),
                        entry.currency,
                        baseCurrency,
                        entry.txFxRateMicros
                      )
                    )
            pendingByEventId.set(ev.id, { nativeMinor: nativePending, baseMinor: basePending })
            state.pendingBuyAmountMinor += nativePending
            state.pendingBuyBaseMinor += basePending
            break
          }
          const deltaQty = BigInt(entry.quantityDeltaScaled)
          if (deltaQty <= 0n) break
          const addCostNative =
            entry.costBasisOverrideMinor !== null
              ? BigInt(entry.costBasisOverrideMinor)
              : BigInt(entry.grossAmountMinor) + BigInt(entry.feeMinor) + BigInt(entry.taxMinor)
          const isMissingFxUnresolved =
            entry.currency !== baseCurrency &&
            entry.baseAmountMinor === 0 &&
            entry.txFxRateMicros === FX_SCALE
          const addCostBase =
            entry.baseAmountMinor !== 0
              ? BigInt(entry.baseAmountMinor)
              : isMissingFxUnresolved
                ? 0n
                : BigInt(
                    convertMinorCurrency(
                      toSafeNumber(addCostNative, 'addCostNative'),
                      entry.currency,
                      baseCurrency,
                      entry.txFxRateMicros
                    )
                  )

          state.qtyScaled += deltaQty
          state.costBasisMinor += addCostNative
          state.costBasisBaseMinor += addCostBase
          state.totalAcquiredCostBaseMinor += addCostBase
          break
        }

        case 'DRIP': {
          const deltaQty = BigInt(entry.quantityDeltaScaled)
          if (deltaQty <= 0n) break
          // DRIP strictly reinvests net after tax & fee:
          // netAfterTax = gross - tax; reinvestSharePrincipal = gross - tax - fee;
          // capitalized cost basis = reinvestSharePrincipal + fee = gross - tax (unless overridden).
          const netAfterTaxNative = BigInt(entry.grossAmountMinor) - BigInt(entry.taxMinor)
          const addCostNative =
            entry.costBasisOverrideMinor !== null
              ? BigInt(entry.costBasisOverrideMinor)
              : netAfterTaxNative > 0n
                ? netAfterTaxNative
                : 0n
          const addCostBase =
            entry.baseAmountMinor !== 0
              ? BigInt(entry.baseAmountMinor)
              : BigInt(
                  convertMinorCurrency(
                    toSafeNumber(addCostNative, 'dripCostNative'),
                    entry.currency,
                    baseCurrency,
                    entry.txFxRateMicros
                  )
                )
          const taxBase =
            entry.taxMinor > 0
              ? BigInt(
                  convertMinorCurrency(entry.taxMinor, entry.currency, baseCurrency, entry.txFxRateMicros)
                )
              : 0n
          state.dividendBaseMinor += addCostBase + taxBase
          state.uncapitalizedFeeBaseMinor += taxBase
          state.qtyScaled += deltaQty
          state.costBasisMinor += addCostNative
          state.costBasisBaseMinor += addCostBase
          state.totalAcquiredCostBaseMinor += addCostBase
          break
        }

        case 'FUND_SUBSCRIBE_PENDING': {
          if (entry.pendingStatus === 'pending_confirm') {
            const nativePending =
              BigInt(entry.grossAmountMinor) + BigInt(entry.feeMinor) + BigInt(entry.taxMinor)
            const isMissingFxUnresolved =
              entry.currency !== baseCurrency &&
              entry.baseAmountMinor === 0 &&
              entry.txFxRateMicros === FX_SCALE
            const basePending =
              entry.baseAmountMinor !== 0
                ? BigInt(entry.baseAmountMinor)
                : isMissingFxUnresolved
                  ? 0n
                  : BigInt(
                      convertMinorCurrency(
                        toSafeNumber(nativePending, 'pendingNative'),
                        entry.currency,
                        baseCurrency,
                        entry.txFxRateMicros
                      )
                    )
            pendingByEventId.set(ev.id, { nativeMinor: nativePending, baseMinor: basePending })
            state.pendingBuyAmountMinor += nativePending
            state.pendingBuyBaseMinor += basePending
          }
          break
        }

        case 'FUND_SUBSCRIBE_CONFIRM': {
          const pendingKey = ev.transferPairId
          // Invariant:defensive guard: if parent pending event was reversed, never credit orphaned shares!
          if (pendingKey && reversedEventIds.has(pendingKey)) {
            break
          }
          const matchedPending = pendingKey ? pendingByEventId.get(pendingKey) : undefined
          if (matchedPending) {
            state.pendingBuyAmountMinor -= matchedPending.nativeMinor
            state.pendingBuyBaseMinor -= matchedPending.baseMinor
            pendingByEventId.delete(pendingKey!)
          }

          if (entry.pendingStatus === 'settled' && entry.quantityDeltaScaled > 0) {
            const deltaQty = BigInt(entry.quantityDeltaScaled)
            const addCostNative =
              entry.costBasisOverrideMinor !== null
                ? BigInt(entry.costBasisOverrideMinor)
                : matchedPending?.nativeMinor ??
                  BigInt(entry.grossAmountMinor) + BigInt(entry.feeMinor) + BigInt(entry.taxMinor)
            const addCostBase =
              entry.baseAmountMinor !== 0
                ? BigInt(entry.baseAmountMinor)
                : matchedPending?.baseMinor ??
                  BigInt(
                    convertMinorCurrency(
                      toSafeNumber(addCostNative, 'fundConfirmCost'),
                      entry.currency,
                      baseCurrency,
                      entry.txFxRateMicros
                    )
                  )
            state.qtyScaled += deltaQty
            state.costBasisMinor += addCostNative
            state.costBasisBaseMinor += addCostBase
            state.totalAcquiredCostBaseMinor += addCostBase
          }
          break
        }

        case 'SPLIT': {
          // Hardening: Replay SPLIT multiplicatively from persisted splitRatioMicros
          // so post-split reversals or backdated buys before a split never create phantom shares!
          if (entry.splitRatioMicros != null && entry.splitRatioMicros > 0) {
            state.qtyScaled = mulDivHalfEven(
              state.qtyScaled,
              BigInt(entry.splitRatioMicros),
              FX_SCALE_BIGINT
            )
          } else {
            const nextQtyNum = assertNonNegativeQty(
              toSafeNumber(state.qtyScaled, 'qtyScaled'),
              entry.quantityDeltaScaled,
              asset.symbol
            )
            state.qtyScaled = BigInt(nextQtyNum)
          }
          break
        }

        case 'DIVIDEND': {
          const netDivBase = BigInt(entry.baseAmountMinor)
          const feeTaxNative = entry.feeMinor + entry.taxMinor
          const feeTaxBase =
            feeTaxNative > 0
              ? BigInt(
                  convertMinorCurrency(feeTaxNative, entry.currency, baseCurrency, entry.txFxRateMicros)
                )
              : 0n
          state.dividendBaseMinor += netDivBase + feeTaxBase
          state.uncapitalizedFeeBaseMinor += feeTaxBase
          break
        }

        case 'INTEREST': {
          const netIntBase = BigInt(entry.baseAmountMinor)
          const feeTaxNative = entry.feeMinor + entry.taxMinor
          const feeTaxBase =
            feeTaxNative > 0
              ? BigInt(
                  convertMinorCurrency(feeTaxNative, entry.currency, baseCurrency, entry.txFxRateMicros)
                )
              : 0n
          state.interestBaseMinor += netIntBase + feeTaxBase
          state.uncapitalizedFeeBaseMinor += feeTaxBase
          break
        }

        case 'DIVIDEND_TAX_ADJUSTMENT': {
          // Refund: taxMinor < 0, baseAmountMinor > 0 => fee/tax decreases, net PnL increases.
          // Supplement: taxMinor > 0, baseAmountMinor < 0 => fee/tax increases, net PnL decreases.
          const taxDeltaNative = entry.taxMinor + entry.feeMinor
          const taxDeltaBase =
            entry.baseAmountMinor !== 0
              ? BigInt(-entry.baseAmountMinor)
              : BigInt(
                  convertMinorCurrency(taxDeltaNative, entry.currency, baseCurrency, entry.txFxRateMicros)
                )
          state.uncapitalizedFeeBaseMinor += taxDeltaBase
          break
        }

        case 'FEE': {
          const feeBase =
            entry.baseAmountMinor !== 0
              ? BigInt(Math.abs(entry.baseAmountMinor))
              : BigInt(
                  convertMinorCurrency(
                    entry.feeMinor + entry.taxMinor + entry.grossAmountMinor,
                    entry.currency,
                    baseCurrency,
                    entry.txFxRateMicros
                  )
                )
          state.uncapitalizedFeeBaseMinor += feeBase
          break
        }

        case 'CALIBRATION': {
          const deltaQty = BigInt(entry.quantityDeltaScaled)
          if (deltaQty === 0n) {
            if (entry.costBasisOverrideMinor !== null && state.qtyScaled > 0n) {
              const overrideNative = BigInt(entry.costBasisOverrideMinor)
              const overrideBase = BigInt(
                convertMinorCurrency(
                  entry.costBasisOverrideMinor,
                  entry.currency,
                  baseCurrency,
                  entry.txFxRateMicros
                )
              )
              state.costBasisMinor = overrideNative
              state.costBasisBaseMinor = overrideBase
            }
            break
          }
          if (deltaQty > 0n) {
            state.qtyScaled += deltaQty
            if (entry.costBasisOverrideMinor !== null) {
              const overrideNative = BigInt(entry.costBasisOverrideMinor)
              const overrideBase = BigInt(
                convertMinorCurrency(
                  entry.costBasisOverrideMinor,
                  entry.currency,
                  baseCurrency,
                  entry.txFxRateMicros
                )
              )
              state.costBasisMinor = overrideNative
              state.costBasisBaseMinor = overrideBase
            } else if (entry.grossAmountMinor > 0) {
              const addNative = BigInt(entry.grossAmountMinor)
              const addBase =
                entry.baseAmountMinor !== 0
                  ? BigInt(Math.abs(entry.baseAmountMinor))
                  : BigInt(
                      convertMinorCurrency(
                        entry.grossAmountMinor,
                        entry.currency,
                        baseCurrency,
                        entry.txFxRateMicros
                      )
                    )
              state.costBasisMinor += addNative
              state.costBasisBaseMinor += addBase
              state.totalAcquiredCostBaseMinor += addBase
            }
          } else {
            const currentQtyNum = toSafeNumber(state.qtyScaled, 'calibrationCurrentQty')
            const nextQtyNum = assertNonNegativeQty(currentQtyNum, entry.quantityDeltaScaled, asset.symbol)
            const remainingQty = BigInt(nextQtyNum)
            if (remainingQty === 0n) {
              state.qtyScaled = 0n
              state.costBasisMinor = 0n
              state.costBasisBaseMinor = 0n
            } else if (entry.costBasisOverrideMinor !== null) {
              state.qtyScaled = remainingQty
              state.costBasisMinor = BigInt(entry.costBasisOverrideMinor)
              state.costBasisBaseMinor = BigInt(
                convertMinorCurrency(
                  entry.costBasisOverrideMinor,
                  entry.currency,
                  baseCurrency,
                  entry.txFxRateMicros
                )
              )
            } else {
              const prevQty = state.qtyScaled
              state.qtyScaled = remainingQty
              if (prevQty > 0n) {
                state.costBasisMinor = mulDivHalfEven(state.costBasisMinor, remainingQty, prevQty)
                state.costBasisBaseMinor = mulDivHalfEven(state.costBasisBaseMinor, remainingQty, prevQty)
              }
            }
          }
          break
        }

        case 'SELL': {
          if (entry.pendingStatus === 'pending_confirm' || entry.pendingStatus === 'cancelled') {
            break
          }
          const currentQtyNum = toSafeNumber(state.qtyScaled, 'currentQtyScaled')
          const nextQtyNum = options?.allowShortMargin
            ? currentQtyNum + entry.quantityDeltaScaled
            : assertNonNegativeQty(currentQtyNum, entry.quantityDeltaScaled, asset.symbol)
          const sellQty = BigInt(-entry.quantityDeltaScaled)
          if (sellQty <= 0n) break
          const remainingQty = BigInt(nextQtyNum)

          let removedCostNative: bigint
          let removedCostBase: bigint
          if (remainingQty <= 0n || state.qtyScaled <= 0n) {
            removedCostNative = state.costBasisMinor
            removedCostBase = state.costBasisBaseMinor
          } else {
            removedCostNative = mulDivHalfEven(state.costBasisMinor, sellQty, state.qtyScaled)
            removedCostBase = mulDivHalfEven(state.costBasisBaseMinor, sellQty, state.qtyScaled)
          }

          state.qtyScaled = remainingQty
          state.costBasisMinor -= removedCostNative
          state.costBasisBaseMinor -= removedCostBase

          const grossProceedsNative = BigInt(entry.grossAmountMinor)
          const grossProceedsBase =
            entry.baseAmountMinor !== 0
              ? BigInt(entry.baseAmountMinor)
              : BigInt(
                  convertMinorCurrency(
                    entry.grossAmountMinor,
                    entry.currency,
                    baseCurrency,
                    entry.txFxRateMicros
                  )
                )

          const nativePriceDiff = toSafeNumber(
            grossProceedsNative - removedCostNative,
            'realizedNativePriceDiff'
          )
          const realizedPriceBase = BigInt(
            convertMinorCurrency(nativePriceDiff, entry.currency, baseCurrency, entry.txFxRateMicros)
          )
          const realizedTotalGrossBase = grossProceedsBase - removedCostBase
          const realizedFxBase = realizedTotalGrossBase - realizedPriceBase

          const sellFeeTaxNative = entry.feeMinor + entry.taxMinor
          const sellFeeTaxBase =
            sellFeeTaxNative > 0
              ? BigInt(
                  convertMinorCurrency(
                    sellFeeTaxNative,
                    entry.currency,
                    baseCurrency,
                    entry.txFxRateMicros
                  )
                )
              : 0n

          state.realizedPricePnlBaseMinor += realizedPriceBase
          state.realizedFxPnlBaseMinor += realizedFxBase
          state.uncapitalizedFeeBaseMinor += sellFeeTaxBase
          break
        }

        case 'TRANSFER_INTERNAL': {
          const pairKey = ev.transferPairId ?? ev.id
          if (entry.quantityDeltaScaled < 0) {
            const currentQtyNum = toSafeNumber(state.qtyScaled, 'transferCurrentQty')
            const nextQtyNum = assertNonNegativeQty(
              currentQtyNum,
              entry.quantityDeltaScaled,
              asset.symbol
            )
            const transferQty = BigInt(-entry.quantityDeltaScaled)
            const remainingQty = BigInt(nextQtyNum)

            let carriedNative: bigint
            let carriedBase: bigint
            if (remainingQty === 0n) {
              carriedNative = state.costBasisMinor
              carriedBase = state.costBasisBaseMinor
            } else {
              carriedNative = mulDivHalfEven(state.costBasisMinor, transferQty, state.qtyScaled)
              carriedBase = mulDivHalfEven(state.costBasisBaseMinor, transferQty, state.qtyScaled)
            }

            state.qtyScaled = remainingQty
            state.costBasisMinor -= carriedNative
            state.costBasisBaseMinor -= carriedBase
            transferCarriedCost.set(pairKey, {
              nativeMinor: carriedNative,
              baseMinor: carriedBase
            })
          } else if (entry.quantityDeltaScaled > 0) {
            const carried = transferCarriedCost.get(pairKey)
            let addCostNative: bigint
            let addCostBase: bigint
            if (carried) {
              addCostNative = carried.nativeMinor
              addCostBase = carried.baseMinor
            } else {
              addCostNative = BigInt(entry.costBasisOverrideMinor ?? entry.grossAmountMinor)
              addCostBase = BigInt(
                convertMinorCurrency(
                  toSafeNumber(addCostNative, 'incomingTransferCost'),
                  entry.currency,
                  baseCurrency,
                  entry.txFxRateMicros
                )
              )
            }
            state.qtyScaled += BigInt(entry.quantityDeltaScaled)
            state.costBasisMinor += addCostNative
            state.costBasisBaseMinor += addCostBase
            state.totalAcquiredCostBaseMinor += addCostBase
          }
          break
        }

        default:
          break
      }
    }
  }

  // Group optional cash entries by eventId (for historical FX principal on foreign-currency Track B assets)
  const cashByEvent = new Map<string, CashEntryRecord[]>()
  for (const ce of options?.cashEntries ?? []) {
    const list = cashByEvent.get(ce.eventId)
    if (list) list.push(ce)
    else cashByEvent.set(ce.eventId, [ce])
  }

  // Group active Track B calibrations by assetId within cutoff
  const calibrationsByAsset = new Map<string, CalibrationEntryRecord[]>()
  for (const cal of calibrations) {
    if (!isWithinCutoff(cal.observedDate, cal.seqInDay, asOfDate, asOfCutoff)) continue
    if (reversedEventIds.has(cal.eventId)) continue
    const list = calibrationsByAsset.get(cal.assetId)
    if (list) list.push(cal)
    else calibrationsByAsset.set(cal.assetId, [cal])
  }

  const results: ComputedPosition[] = []

  for (const asset of assets) {
    const account = accountMap.get(asset.accountId)
    const effectiveGroup = effectiveAssetGroupId(asset, account)
    const includeInInv = effectiveAssetIncludeInInvestment(asset)
    const fxRateToBaseMicros = resolveFxRateMicros(asset.currency, baseCurrency, fxMap)

    // --- Track B: Calibration Asset (Hardening: preserves realized PnL on partial/full redemption) ---
    if (asset.trackingMode === 'calibration') {
      const cals = (calibrationsByAsset.get(asset.id) ?? []).sort((a, b) =>
        compareChronological(a.observedDate, a.seqInDay, a.id, b.observedDate, b.seqInDay, b.id)
      )
      const latest = cals.length > 0 ? cals[cals.length - 1] : null
      const observedMinor = latest?.observedBalanceMinor ?? 0
      const principalMinor = latest?.principalCostMinor ?? 0

      let prevObservedNative = 0n
      let prevPrincipalNative = 0n
      let runningPrincipalBase = 0n
      let totalAcquiredBase = 0n
      let hasExactHistoricalBase = asset.currency === baseCurrency
      let realizedPricePnlBase = 0n
      let realizedFxPnlBase = 0n

      for (const cal of cals) {
        const frozenPos = entriesByEvent.get(cal.eventId)?.[0]
        const linkedCash = cashByEvent.get(cal.eventId)?.[0]
        const curObservedNative = BigInt(cal.observedBalanceMinor)
        const curPrincipalNative = BigInt(cal.principalCostMinor)

        if (cal.entryKind === 'CONTRIBUTION') {
          const addedNative =
            curPrincipalNative > prevPrincipalNative ? curPrincipalNative - prevPrincipalNative : 0n
          if (addedNative > 0n) {
            let addedBase = 0n
            if (asset.currency === baseCurrency) {
              addedBase = addedNative
            } else if (frozenPos && frozenPos.grossAmountMinor > 0) {
              addedBase =
                BigInt(frozenPos.grossAmountMinor) === addedNative
                  ? BigInt(Math.abs(frozenPos.baseAmountMinor))
                  : BigInt(
                      convertMinorCurrency(
                        toSafeNumber(addedNative, 'trackBAddedNative'),
                        asset.currency,
                        baseCurrency,
                        frozenPos.txFxRateMicros
                      )
                    )
              hasExactHistoricalBase = true
            } else if (linkedCash && linkedCash.amountDeltaMinor < 0) {
              addedBase =
                BigInt(-linkedCash.amountDeltaMinor) === addedNative
                  ? BigInt(Math.abs(linkedCash.baseAmountMinor))
                  : BigInt(
                      convertMinorCurrency(
                        toSafeNumber(addedNative, 'trackBAddedNative'),
                        asset.currency,
                        baseCurrency,
                        linkedCash.txFxRateMicros
                      )
                    )
              hasExactHistoricalBase = true
            } else if (fxRateToBaseMicros !== null) {
              addedBase = BigInt(
                convertMinorCurrency(
                  toSafeNumber(addedNative, 'trackBAddedNative'),
                  asset.currency,
                  baseCurrency,
                  fxRateToBaseMicros
                )
              )
            }
            runningPrincipalBase += addedBase
            totalAcquiredBase += addedBase
          }
        } else if (cal.entryKind === 'REDEMPTION') {
          const retiredPrincipalNative =
            prevPrincipalNative > curPrincipalNative ? prevPrincipalNative - curPrincipalNative : 0n
          const proceedsNative =
            frozenPos && frozenPos.grossAmountMinor > 0
              ? BigInt(frozenPos.grossAmountMinor)
              : linkedCash && linkedCash.amountDeltaMinor > 0
                ? BigInt(linkedCash.amountDeltaMinor)
                : prevObservedNative > curObservedNative
                  ? prevObservedNative - curObservedNative
                  : 0n

          let retiredPrincipalBase = 0n
          if (prevPrincipalNative > 0n && retiredPrincipalNative > 0n) {
            retiredPrincipalBase =
              curPrincipalNative === 0n
                ? runningPrincipalBase
                : mulDivHalfEven(runningPrincipalBase, retiredPrincipalNative, prevPrincipalNative)
            runningPrincipalBase -= retiredPrincipalBase
          }

          const redeemFxMicros =
            asset.currency === baseCurrency
              ? FX_SCALE
              : frozenPos && frozenPos.txFxRateMicros > 0
                ? frozenPos.txFxRateMicros
                : linkedCash && linkedCash.txFxRateMicros > 0
                  ? linkedCash.txFxRateMicros
                  : fxRateToBaseMicros

          if (proceedsNative > 0n && redeemFxMicros !== null) {
            let proceedsBase: bigint
            if (asset.currency === baseCurrency) {
              proceedsBase = proceedsNative
            } else if (frozenPos && frozenPos.grossAmountMinor > 0) {
              proceedsBase = BigInt(Math.abs(frozenPos.baseAmountMinor))
            } else if (linkedCash && linkedCash.amountDeltaMinor > 0) {
              proceedsBase = BigInt(Math.abs(linkedCash.baseAmountMinor))
            } else {
              proceedsBase = BigInt(
                convertMinorCurrency(
                  toSafeNumber(proceedsNative, 'trackBProceedsNative'),
                  asset.currency,
                  baseCurrency,
                  redeemFxMicros
                )
              )
            }

            const realizedPriceNative = proceedsNative - retiredPrincipalNative
            const realizedPriceBase = BigInt(
              convertMinorCurrency(
                toSafeNumber(realizedPriceNative, 'trackBRealizedPriceNative'),
                asset.currency,
                baseCurrency,
                redeemFxMicros
              )
            )
            const realizedTotalBase = proceedsBase - retiredPrincipalBase
            const realizedFxBase = realizedTotalBase - realizedPriceBase
            realizedPricePnlBase += realizedPriceBase
            realizedFxPnlBase += realizedFxBase
          }
        } else if (curPrincipalNative !== prevPrincipalNative) {
          // VALUATION / CALIBRATION establishing or adjusting principal without explicit flow leg
          if (asset.currency === baseCurrency) {
            if (curPrincipalNative > prevPrincipalNative) {
              totalAcquiredBase += curPrincipalNative - prevPrincipalNative
            }
            runningPrincipalBase = curPrincipalNative
          } else if (fxRateToBaseMicros !== null) {
            const newBase = BigInt(
              convertMinorCurrency(
                toSafeNumber(curPrincipalNative, 'trackBValPrincipalNative'),
                asset.currency,
                baseCurrency,
                fxRateToBaseMicros
              )
            )
            if (curPrincipalNative > prevPrincipalNative && newBase > runningPrincipalBase) {
              totalAcquiredBase += newBase - runningPrincipalBase
            }
            runningPrincipalBase = newBase
          }
        }

        prevObservedNative = curObservedNative
        prevPrincipalNative = curPrincipalNative
      }

      const missingFx =
        (observedMinor !== 0 || principalMinor !== 0) &&
        asset.currency !== baseCurrency &&
        fxRateToBaseMicros === null
      const marketValueBaseMinor = missingFx
        ? null
        : observedMinor === 0
          ? 0
          : convertMinorCurrency(observedMinor, asset.currency, baseCurrency, fxRateToBaseMicros ?? FX_SCALE)
      const costBasisBaseMinor =
        principalMinor === 0
          ? 0
          : hasExactHistoricalBase
            ? toSafeNumber(runningPrincipalBase, 'trackBHistoricalCostBase')
            : missingFx
              ? 0
              : convertMinorCurrency(
                  principalMinor,
                  asset.currency,
                  baseCurrency,
                  fxRateToBaseMicros ?? FX_SCALE
                )

      let unrealizedPricePnlBase = 0n
      let unrealizedFxPnlBase = 0n
      if (marketValueBaseMinor !== null) {
        unrealizedPricePnlBase = BigInt(
          observedMinor === principalMinor
            ? 0
            : convertMinorCurrency(
                observedMinor - principalMinor,
                asset.currency,
                baseCurrency,
                fxRateToBaseMicros ?? FX_SCALE
              )
        )
        unrealizedFxPnlBase =
          BigInt(marketValueBaseMinor) - BigInt(costBasisBaseMinor) - unrealizedPricePnlBase
      }

      const pricePnlBase = realizedPricePnlBase + unrealizedPricePnlBase
      const fxPnlBase = realizedFxPnlBase + unrealizedFxPnlBase
      const realizedPnlBase = realizedPricePnlBase + realizedFxPnlBase
      const unrealizedPnlBase = unrealizedPricePnlBase + unrealizedFxPnlBase
      const totalNetPnlBase = pricePnlBase + fxPnlBase

      const pricePnlBaseMinor = toSafeNumber(pricePnlBase, 'trackBPricePnl')
      const fxPnlBaseMinor = toSafeNumber(fxPnlBase, 'trackBFxPnl')
      const realizedPnlBaseMinor = toSafeNumber(realizedPnlBase, 'trackBRealizedPnl')
      const unrealizedPnlBaseMinor = toSafeNumber(unrealizedPnlBase, 'trackBUnrealizedPnl')
      const totalNetPnlBaseMinor = toSafeNumber(totalNetPnlBase, 'trackBTotalNetPnl')
      const denomBase = BigInt(costBasisBaseMinor) > 0n ? BigInt(costBasisBaseMinor) : totalAcquiredBase
      const returnRatio =
        !missingFx && denomBase > 0n ? totalNetPnlBaseMinor / Number(denomBase) : null

      results.push({
        assetId: asset.id,
        asset: { ...asset },
        accountId: asset.accountId,
        effectiveGroupId: effectiveGroup,
        includeInInvestment: includeInInv,
        quantityScaled: 0,
        pendingBuyAmountMinor: 0,
        avgCostUnitPriceScaled: 0,
        costBasisMinor: principalMinor,
        costBasisBaseMinor,
        marketPriceScaled: null,
        priceSource: latest ? 'calibration' : null,
        priceUnit: asset.priceUnit,
        quoteAt: latest ? `${latest.observedDate}T00:00:00Z` : null,
        navDate: latest?.observedDate ?? null,
        isManualOverride: false,
        marketValueMinor: observedMinor,
        marketValueBaseMinor,
        fxRateToBaseMicros,
        missingPrice: false,
        missingFx,
        pricePnlBaseMinor,
        fxPnlBaseMinor,
        dividendBaseMinor: 0,
        interestBaseMinor: 0,
        uncapitalizedFeeBaseMinor: 0,
        realizedPnlBaseMinor,
        unrealizedPnlBaseMinor,
        totalNetPnlBaseMinor,
        returnRatio
      })
      continue
    }

    // --- Track A: Ledger Asset ---
    const state = stateByAsset.get(asset.id)!
    const quote = quoteMap.get(asset.id) ?? null
    const isManualOverride = quote?.manualOverridePriceScaled != null
    const marketPriceScaled = quote?.manualOverridePriceScaled ?? quote?.officialPriceScaled ?? null
    const priceSource = isManualOverride ? 'manual' : (quote?.source ?? null)

    const hasQty = state.qtyScaled > 0n
    const hasPending = state.pendingBuyAmountMinor > 0n

    const missingPrice = hasQty && marketPriceScaled === null
    const missingFx =
      (hasQty || hasPending) && asset.currency !== baseCurrency && fxRateToBaseMicros === null

    let marketValueMinor: number | null = 0
    let marketValueBaseMinor: number | null = 0
    let unrealizedPricePnlBase = 0n
    let unrealizedFxPnlBase = 0n

    if (!hasQty && !hasPending) {
      marketValueMinor = 0
      marketValueBaseMinor = 0
    } else if (!hasQty && hasPending) {
      marketValueMinor = toSafeNumber(state.pendingBuyAmountMinor, 'pendingMarketValueMinor')
      if (missingFx) {
        marketValueBaseMinor = null
      } else {
        marketValueBaseMinor = convertMinorCurrency(
          marketValueMinor,
          asset.currency,
          baseCurrency,
          fxRateToBaseMicros ?? FX_SCALE
        )
        unrealizedFxPnlBase = BigInt(marketValueBaseMinor) - state.pendingBuyBaseMinor
      }
    } else {
      if (missingPrice) {
        marketValueMinor = null
        marketValueBaseMinor = null
      } else {
        const settledValueMinor = BigInt(
          calcGrossMinor(
            toSafeNumber(state.qtyScaled, 'qtyScaled'),
            marketPriceScaled!,
            asset.currency
          )
        )
        const totalNativeVal = settledValueMinor + state.pendingBuyAmountMinor
        marketValueMinor = toSafeNumber(totalNativeVal, 'marketValueMinor')

        if (missingFx) {
          marketValueBaseMinor = null
        } else {
          const settledValueBase = BigInt(
            convertMinorCurrency(
              toSafeNumber(settledValueMinor, 'settledValueMinor'),
              asset.currency,
              baseCurrency,
              fxRateToBaseMicros ?? FX_SCALE
            )
          )
          const pendingValueBase = hasPending
            ? BigInt(
                convertMinorCurrency(
                  toSafeNumber(state.pendingBuyAmountMinor, 'pendingMinor'),
                  asset.currency,
                  baseCurrency,
                  fxRateToBaseMicros ?? FX_SCALE
                )
              )
            : 0n

          marketValueBaseMinor = toSafeNumber(
            settledValueBase + pendingValueBase,
            'marketValueBaseMinor'
          )

          const unrealizedPriceNative = toSafeNumber(
            settledValueMinor - state.costBasisMinor,
            'unrealizedPriceNative'
          )
          unrealizedPricePnlBase = BigInt(
            convertMinorCurrency(
              unrealizedPriceNative,
              asset.currency,
              baseCurrency,
              fxRateToBaseMicros ?? FX_SCALE
            )
          )
          const totalUnrealizedBase =
            settledValueBase - state.costBasisBaseMinor + (pendingValueBase - state.pendingBuyBaseMinor)
          unrealizedFxPnlBase = totalUnrealizedBase - unrealizedPricePnlBase
        }
      }
    }

    // Keep full attribution identity strictly in `bigint` before boundary conversion (Invariant:)
    const pricePnlBaseBig = state.realizedPricePnlBaseMinor + unrealizedPricePnlBase
    const fxPnlBaseBig = state.realizedFxPnlBaseMinor + unrealizedFxPnlBase
    const dividendBaseBig = state.dividendBaseMinor
    const interestBaseBig = state.interestBaseMinor
    const uncapitalizedFeeBaseBig = state.uncapitalizedFeeBaseMinor
    const realizedPnlBaseBig =
      state.realizedPricePnlBaseMinor +
      state.realizedFxPnlBaseMinor +
      dividendBaseBig +
      interestBaseBig -
      uncapitalizedFeeBaseBig
    const unrealizedPnlBaseBig = unrealizedPricePnlBase + unrealizedFxPnlBase
    const totalNetPnlBaseBig =
      pricePnlBaseBig + fxPnlBaseBig + dividendBaseBig + interestBaseBig - uncapitalizedFeeBaseBig

    const pricePnlBaseMinor = toSafeNumber(pricePnlBaseBig, 'pricePnlBaseMinor')
    const fxPnlBaseMinor = toSafeNumber(fxPnlBaseBig, 'fxPnlBaseMinor')
    const dividendBaseMinor = toSafeNumber(dividendBaseBig, 'dividendBaseMinor')
    const interestBaseMinor = toSafeNumber(interestBaseBig, 'interestBaseMinor')
    const uncapitalizedFeeBaseMinor = toSafeNumber(
      uncapitalizedFeeBaseBig,
      'uncapitalizedFeeBaseMinor'
    )
    const realizedPnlBaseMinor = toSafeNumber(realizedPnlBaseBig, 'realizedPnlBaseMinor')
    const unrealizedPnlBaseMinor = toSafeNumber(unrealizedPnlBaseBig, 'unrealizedPnlBaseMinor')
    const totalNetPnlBaseMinor = toSafeNumber(totalNetPnlBaseBig, 'totalNetPnlBaseMinor')

    const denomCostBase =
      state.costBasisBaseMinor + state.pendingBuyBaseMinor > 0n
        ? state.costBasisBaseMinor + state.pendingBuyBaseMinor
        : state.totalAcquiredCostBaseMinor
    const returnRatio =
      missingPrice || missingFx || denomCostBase <= 0n
        ? null
        : totalNetPnlBaseMinor / Number(denomCostBase)

    results.push({
      assetId: asset.id,
      asset: { ...asset },
      accountId: asset.accountId,
      effectiveGroupId: effectiveGroup,
      includeInInvestment: includeInInv,
      quantityScaled: toSafeNumber(state.qtyScaled, 'quantityScaled'),
      pendingBuyAmountMinor: toSafeNumber(state.pendingBuyAmountMinor, 'pendingBuyAmountMinor'),
      avgCostUnitPriceScaled: computeAvgCostUnitPriceScaled(
        state.costBasisMinor,
        state.qtyScaled,
        asset.currency
      ),
      costBasisMinor: toSafeNumber(state.costBasisMinor, 'costBasisMinor'),
      costBasisBaseMinor: toSafeNumber(state.costBasisBaseMinor, 'costBasisBaseMinor'),
      marketPriceScaled,
      priceSource,
      priceType: isManualOverride ? 'manual' : (quote?.priceType ?? null),
      isStale: isManualOverride ? false : Boolean(quote?.isStale),
      priceUnit: quote?.priceUnit ?? asset.priceUnit,
      quoteAt: quote?.quoteAt ?? null,
      navDate: quote?.navDate ?? null,
      isManualOverride,
      marketValueMinor,
      marketValueBaseMinor,
      fxRateToBaseMicros,
      missingPrice,
      missingFx,
      pricePnlBaseMinor,
      fxPnlBaseMinor,
      dividendBaseMinor,
      interestBaseMinor,
      uncapitalizedFeeBaseMinor,
      realizedPnlBaseMinor,
      unrealizedPnlBaseMinor,
      totalNetPnlBaseMinor,
      returnRatio
    })
  }

  return results
}

// ---------------------------------------------------------------------------
// 2. Standalone Account FEE Attribution Helper (Invariant:)
// ---------------------------------------------------------------------------

/**
 * Computes uncapitalized fees from standalone account `FEE` events (no `assetId`, cash-only leg),
 * strictly deduplicating any `FEE` event that already has a `position_entries` row and honoring
 * reversals and frozen `groupIdSnapshot` / `includeInInvestmentSnapshot` boundaries.
 */
export function computeStandaloneAccountFeeBaseMinor(
  events: readonly LedgerEventRecord[],
  positionEntries: readonly PositionEntryRecord[],
  cashEntries: readonly CashEntryRecord[],
  scopeFilter: ScopeFilter,
  asOfDate?: string
): bigint {
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, asOfDate)

  const eventsWithPositionEntry = new Set<string>()
  for (const p of positionEntries) {
    eventsWithPositionEntry.add(p.eventId)
  }

  const standaloneFeeEventIds = new Set<string>()
  for (const ev of events) {
    if (ev.eventType !== 'FEE') continue
    if (asOfDate && ev.eventDate > asOfDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    if (eventsWithPositionEntry.has(ev.id)) continue
    standaloneFeeEventIds.add(ev.id)
  }

  if (standaloneFeeEventIds.size === 0) return 0n

  let totalFeeBase = 0n
  for (const c of cashEntries) {
    if (!standaloneFeeEventIds.has(c.eventId)) continue
    if (!isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) continue
    const base = BigInt(c.baseAmountMinor)
    // Cash debit for a fee is negative; positive fee cost is -base (or abs)
    totalFeeBase += base < 0n ? -base : base
  }
  return totalFeeBase
}

/**
 * Computes interest income from standalone cash-account `INTEREST` events (no `position_entries` row),
 * strictly deduplicating any `INTEREST` event already attributed on a holding position.
 */
export function computeStandaloneAccountInterestBaseMinor(
  events: readonly LedgerEventRecord[],
  positionEntries: readonly PositionEntryRecord[],
  cashEntries: readonly CashEntryRecord[],
  scopeFilter: ScopeFilter,
  asOfDate?: string
): bigint {
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, asOfDate)
  const eventsWithPositionEntry = new Set<string>()
  for (const p of positionEntries) {
    eventsWithPositionEntry.add(p.eventId)
  }

  const standaloneInterestIds = new Set<string>()
  for (const ev of events) {
    if (ev.eventType !== 'INTEREST') continue
    if (asOfDate && ev.eventDate > asOfDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    if (eventsWithPositionEntry.has(ev.id)) continue
    standaloneInterestIds.add(ev.id)
  }
  if (standaloneInterestIds.size === 0) return 0n

  let totalInterestBase = 0n
  for (const c of cashEntries) {
    if (!standaloneInterestIds.has(c.eventId)) continue
    if (!isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) continue
    totalInterestBase += BigInt(c.baseAmountMinor)
  }
  return totalInterestBase
}

/**
 * Computes fee/tax delta from standalone `DIVIDEND_TAX_ADJUSTMENT` events lacking a `position_entries` row.
 * Refund (+cash) -> negative fee delta; supplement (-cash) -> positive fee delta.
 */
export function computeStandaloneTaxAdjustmentFeeDeltaBaseMinor(
  events: readonly LedgerEventRecord[],
  positionEntries: readonly PositionEntryRecord[],
  cashEntries: readonly CashEntryRecord[],
  scopeFilter: ScopeFilter,
  asOfDate?: string
): bigint {
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, asOfDate)
  const eventsWithPositionEntry = new Set<string>()
  for (const p of positionEntries) {
    eventsWithPositionEntry.add(p.eventId)
  }

  const standaloneAdjIds = new Set<string>()
  for (const ev of events) {
    if (ev.eventType !== 'DIVIDEND_TAX_ADJUSTMENT') continue
    if (asOfDate && ev.eventDate > asOfDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    if (eventsWithPositionEntry.has(ev.id)) continue
    standaloneAdjIds.add(ev.id)
  }
  if (standaloneAdjIds.size === 0) return 0n

  let feeDeltaBase = 0n
  for (const c of cashEntries) {
    if (!standaloneAdjIds.has(c.eventId)) continue
    if (!isInScope(c.includeInInvestmentSnapshot, c.groupIdSnapshot, scopeFilter)) continue
    feeDeltaBase += -BigInt(c.baseAmountMinor)
  }
  return feeDeltaBase
}

/**
 * Computes realized + unrealized foreign-currency cash FX gain/loss in base currency minor units
 * using moving weighted-average frozen `baseAmountMinor` per `(accountId, currency)` bucket
 * (Hardening: covers deposits, trades, dividends, internal transfers, withdrawals & reversals).
 */
export function computeCashFxAttributionBaseMinor(
  events: readonly LedgerEventRecord[],
  cashEntries: readonly CashEntryRecord[],
  cashBalances: readonly CashAccountBalance[],
  scopeFilter: ScopeFilter,
  fxMap: FxRateMapInput,
  baseCurrency: CurrencyCode,
  asOfDate?: string
): bigint {
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, asOfDate)
  const eventById = new Map<string, LedgerEventRecord>()
  for (const ev of events) {
    if (asOfDate && ev.eventDate > asOfDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    eventById.set(ev.id, ev)
  }

  // Filter active in-scope foreign-currency cash legs and sort chronologically
  // (putting outflow leg before inflow leg within an internal transfer event)
  const activeLegs: Array<{ ev: LedgerEventRecord; entry: CashEntryRecord }> = []
  const inScopeTransferLegCounts = new Map<string, number>()

  for (const entry of cashEntries) {
    if (entry.currency === baseCurrency) continue
    const ev = eventById.get(entry.eventId)
    if (!ev) continue
    if (!isInScope(entry.includeInInvestmentSnapshot, entry.groupIdSnapshot, scopeFilter)) continue
    activeLegs.push({ ev, entry })
    if (ev.eventType === 'TRANSFER_INTERNAL') {
      const pairKey = ev.transferPairId ?? ev.id
      inScopeTransferLegCounts.set(pairKey, (inScopeTransferLegCounts.get(pairKey) ?? 0) + 1)
    }
  }

  activeLegs.sort((a, b) => {
    const cmp = compareChronologicalWithPriority(
      a.ev.eventDate,
      a.ev.seqInDay,
      a.ev.eventType,
      a.ev.id,
      b.ev.eventDate,
      b.ev.seqInDay,
      b.ev.eventType,
      b.ev.id
    )
    if (cmp !== 0) return cmp
    if (a.ev.eventType === 'TRANSFER_INTERNAL' && a.entry.amountDeltaMinor !== b.entry.amountDeltaMinor) {
      return a.entry.amountDeltaMinor < b.entry.amountDeltaMinor ? -1 : 1
    }
    return a.entry.id.localeCompare(b.entry.id)
  })

  interface CashBucket {
    qtyNative: bigint
    costBase: bigint
  }
  const buckets = new Map<string, CashBucket>()
  const transferCarriedBase = new Map<string, bigint>()
  let realizedFxBase = 0n

  for (const { ev, entry } of activeLegs) {
    const key = `${entry.accountId}:${entry.currency}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { qtyNative: 0n, costBase: 0n }
      buckets.set(key, bucket)
    }

    const deltaNative = BigInt(entry.amountDeltaMinor)
    if (deltaNative === 0n) continue

    const isSameScopeInternalTransfer =
      ev.eventType === 'TRANSFER_INTERNAL' &&
      (inScopeTransferLegCounts.get(ev.transferPairId ?? ev.id) ?? 0) >= 2
    const pairKey = ev.transferPairId ?? ev.id

    if (isSameScopeInternalTransfer && deltaNative > 0n && transferCarriedBase.has(pairKey)) {
      const carried = transferCarriedBase.get(pairKey)!
      transferCarriedBase.delete(pairKey)
      bucket.qtyNative += deltaNative
      bucket.costBase += carried
      continue
    }

    const deltaBase = BigInt(entry.baseAmountMinor)

    if (
      bucket.qtyNative === 0n ||
      (bucket.qtyNative > 0n && deltaNative > 0n) ||
      (bucket.qtyNative < 0n && deltaNative < 0n)
    ) {
      bucket.qtyNative += deltaNative
      bucket.costBase += deltaBase
      continue
    }

    // Opposite sign: reduce existing cash balance (or overdraft)
    const absQty = bucket.qtyNative < 0n ? -bucket.qtyNative : bucket.qtyNative
    const absDelta = deltaNative < 0n ? -deltaNative : deltaNative

    if (absDelta <= absQty) {
      const removedCostBase =
        absDelta === absQty
          ? bucket.costBase
          : mulDivHalfEven(bucket.costBase, absDelta, absQty)
      bucket.qtyNative += deltaNative
      bucket.costBase -= removedCostBase

      if (isSameScopeInternalTransfer && deltaNative < 0n) {
        transferCarriedBase.set(pairKey, removedCostBase)
      } else {
        realizedFxBase += -deltaBase - removedCostBase
      }
    } else {
      // Crosses zero: close existing bucket and open opposite-sign remainder
      const closeDeltaBase = mulDivHalfEven(deltaBase, absQty, absDelta)
      const openDeltaBase = deltaBase - closeDeltaBase
      const openDeltaNative = deltaNative + bucket.qtyNative

      if (isSameScopeInternalTransfer && deltaNative < 0n) {
        transferCarriedBase.set(pairKey, bucket.costBase - openDeltaBase)
      } else {
        realizedFxBase += -closeDeltaBase - bucket.costBase
      }
      bucket.qtyNative = openDeltaNative
      bucket.costBase = openDeltaBase
    }
  }

  // Unrealized FX gain/loss on remaining ledger-tracked foreign cash balances in scope
  let unrealizedFxBase = 0n
  const seenKeys = new Set<string>()
  for (const cash of cashBalances) {
    if (cash.currency === baseCurrency) continue
    if (!isInScope(cash.includeInInvestment, cash.groupId, scopeFilter)) continue
    const key = `${cash.accountId}:${cash.currency}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    const bucket = buckets.get(key)
    if (!bucket || bucket.qtyNative === 0n) continue

    const fxMicros = resolveFxRateMicros(cash.currency, baseCurrency, fxMap)
    if (fxMicros === null) continue

    const spotTrackedBase = BigInt(
      convertMinorCurrency(
        toSafeNumber(bucket.qtyNative, 'cashFxTrackedNative'),
        cash.currency,
        baseCurrency,
        fxMicros
      )
    )
    unrealizedFxBase += spotTrackedBase - bucket.costBase
  }

  return realizedFxBase + unrealizedFxBase
}

// ---------------------------------------------------------------------------
// 3. Portfolio Summary Aggregation (`computePortfolioSummary`)
// ---------------------------------------------------------------------------

export interface ComputePortfolioSummaryOptions {
  asOf?: string // YYYY-MM-DD or ISO timestamp
  xirr?: XirrResult
  twr?: TwrSeriesResult
  externalCashflows?: readonly ExternalCashflowItem[]
  snapshots?: readonly PortfolioSnapshotRecord[]
  previousNetWorthBaseMinor?: number | null
  todayBodExternalCashflowBaseMinor?: number
  /** Optional raw events/entries to automatically include standalone account FEE events (Invariant:) */
  events?: readonly LedgerEventRecord[]
  positionEntries?: readonly PositionEntryRecord[]
  cashEntries?: readonly CashEntryRecord[]
  /** Explicit standalone account fee override if raw events aren't passed */
  standaloneFeeBaseMinor?: number | bigint
  /** Additional missing FX currencies detected externally (e.g., foreign-currency credit card liabilities, Invariant:) */
  missingFxCurrencies?: readonly CurrencyCode[]
  /** Unsettled mandatory obligations in baseCurrency minor units for itemized investable cash (A19) */
  unsettledObligationsBaseMinor?: number
  /** Explicitly reserved cash override (defaults to frozen cash when omitted) */
  reservedCashBaseMinor?: number
}

/**
 * Pure itemized Personal Investable Cash calculator (A19).
 * Strictly enforces ZERO 1:1 FX fallback: if any non-zero foreign cash balance or obligation
 * lacks an FX rate, `investableCashBase` is `null` and missing currencies are listed explicitly.
 */
export function computeInvestableCashBreakdown(input: {
  cashBalances: readonly CashAccountBalance[]
  scopeFilter?: ScopeFilter
  fxMap: FxRateMapInput
  baseCurrency: CurrencyCode
  unsettledObligationsBaseMinor?: number
  reservedCashBaseMinor?: number
  externalMissingFxCurrencies?: readonly CurrencyCode[]
}): InvestableCashBreakdown {
  let totalCashBig = 0n
  let frozenCashBig = 0n
  const missingFx = new Set<CurrencyCode>(input.externalMissingFxCurrencies ?? [])
  const effectiveScope: ScopeFilter = input.scopeFilter ?? {
    scope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY
  }

  for (const cash of input.cashBalances) {
    if (!isInScope(cash.includeInInvestment, cash.groupId, effectiveScope)) continue
    const fxMicros = resolveFxRateMicros(cash.currency, input.baseCurrency, input.fxMap)
    if (cash.currency !== input.baseCurrency && fxMicros === null) {
      if (cash.totalMinor !== 0 || cash.frozenMinor !== 0) {
        missingFx.add(cash.currency)
      }
      continue
    }
    const rate = fxMicros ?? FX_SCALE
    totalCashBig += BigInt(convertMinorCurrency(cash.totalMinor, cash.currency, input.baseCurrency, rate))
    frozenCashBig += BigInt(convertMinorCurrency(cash.frozenMinor, cash.currency, input.baseCurrency, rate))
  }

  const totalCashBase = toSafeNumber(totalCashBig, 'investableCash.totalCashBase')
  const reservedCashBase =
    input.reservedCashBaseMinor !== undefined
      ? input.reservedCashBaseMinor
      : toSafeNumber(frozenCashBig, 'investableCash.reservedCashBase')
  const unsettledObligationsBase = Math.max(0, input.unsettledObligationsBaseMinor ?? 0)
  const missingFxCurrencies = Array.from(missingFx).sort()

  const investableCashBase =
    missingFxCurrencies.length > 0
      ? null
      : toSafeNumber(
          BigInt(totalCashBase) - BigInt(reservedCashBase) - BigInt(unsettledObligationsBase),
          'investableCash.investableCashBase'
        )

  return {
    totalCashBase,
    unsettledObligationsBase,
    reservedCashBase,
    investableCashBase,
    missingFxCurrencies
  }
}

export function computePortfolioSummary(
  scope: ViewScope,
  groupFilter: string,
  positions: readonly ComputedPosition[],
  cashBalances: readonly CashAccountBalance[],
  cardDebtMinor: number,
  otherLiabilitiesMinor: number,
  fxMap: FxRateMapInput,
  baseCurrency: CurrencyCode,
  displayCurrency: DisplayCurrencyCode,
  options?: ComputePortfolioSummaryOptions
): PortfolioSummary {
  const groupScopeKey = groupFilter || ALL_GROUP_SCOPE_KEY
  const scopeFilter: ScopeFilter = { scope, groupScopeKey }

  let positionsAssetsBase = 0n
  let positionLiabilitiesBase = 0n
  let pricePnlBase = 0n
  let fxPnlBase = 0n
  let dividendBase = 0n
  let interestBase = 0n
  let uncapitalizedFeeBase = 0n
  let anyMissingValuation = false
  let totalHoldingCount = 0
  let valuedHoldingCount = 0
  let hasMissingPrices = false
  let hasMissingFx = false
  let unvaluedCostBasisBase = 0n
  let totalCostBasisBase = 0n
  const missingFxCurrencySet = new Set<CurrencyCode>(options?.missingFxCurrencies ?? [])
  if (missingFxCurrencySet.size > 0) {
    anyMissingValuation = true
    hasMissingFx = true
  }

  const classTotals = new Map<AssetClass, bigint>()
  const currencyTotals = new Map<CurrencyCode, bigint>()

  const addClassTotal = (assetClass: AssetClass, val: bigint): void => {
    if (val <= 0n) return
    classTotals.set(assetClass, (classTotals.get(assetClass) ?? 0n) + val)
  }

  const addCurrencyTotal = (currency: CurrencyCode, val: bigint): void => {
    if (val <= 0n) return
    currencyTotals.set(currency, (currencyTotals.get(currency) ?? 0n) + val)
  }

  for (const pos of positions) {
    const posInclude = isNonInvestmentAssetClass(pos.asset.assetClass)
      ? false
      : pos.includeInInvestment
    if (!isInScope(posInclude, pos.effectiveGroupId, scopeFilter)) continue

    const isActiveHolding =
      pos.quantityScaled > 0 ||
      pos.pendingBuyAmountMinor > 0 ||
      pos.asset.trackingMode === 'calibration' && (pos.marketValueMinor ?? 0) !== 0
    if (isActiveHolding) {
      totalHoldingCount += 1
      if (!pos.missingPrice && !pos.missingFx) {
        valuedHoldingCount += 1
      } else {
        unvaluedCostBasisBase += BigInt(pos.costBasisBaseMinor)
      }
    }
    totalCostBasisBase += BigInt(pos.costBasisBaseMinor)

    if (pos.missingPrice) {
      anyMissingValuation = true
      hasMissingPrices = true
    }
    if (pos.missingFx) {
      anyMissingValuation = true
      hasMissingFx = true
      missingFxCurrencySet.add(pos.asset.currency)
    }

    const mvBase = BigInt(pos.marketValueBaseMinor ?? 0)
    if (pos.asset.assetClass === 'liability') {
      positionLiabilitiesBase += mvBase < 0n ? -mvBase : mvBase
    } else {
      positionsAssetsBase += mvBase
      addClassTotal(pos.asset.assetClass, mvBase)
      addCurrencyTotal(pos.asset.currency, mvBase)
    }

    pricePnlBase += BigInt(pos.pricePnlBaseMinor)
    fxPnlBase += BigInt(pos.fxPnlBaseMinor)
    dividendBase += BigInt(pos.dividendBaseMinor)
    interestBase += BigInt(pos.interestBaseMinor ?? 0)
    uncapitalizedFeeBase += BigInt(pos.uncapitalizedFeeBaseMinor)
  }

  // Invariant: Include standalone account FEE events (deduped against asset-linked fees)
  const asOf = options?.asOf ?? new Date().toISOString().slice(0, 10)
  const asOfDateOnly = asOf.slice(0, 10)
  if (options?.events && options?.cashEntries) {
    uncapitalizedFeeBase += computeStandaloneAccountFeeBaseMinor(
      options.events,
      options.positionEntries ?? [],
      options.cashEntries,
      scopeFilter,
      asOfDateOnly
    )
    interestBase += computeStandaloneAccountInterestBaseMinor(
      options.events,
      options.positionEntries ?? [],
      options.cashEntries,
      scopeFilter,
      asOfDateOnly
    )
    uncapitalizedFeeBase += computeStandaloneTaxAdjustmentFeeDeltaBaseMinor(
      options.events,
      options.positionEntries ?? [],
      options.cashEntries,
      scopeFilter,
      asOfDateOnly
    )
  } else if (options?.standaloneFeeBaseMinor !== undefined) {
    uncapitalizedFeeBase += BigInt(options.standaloneFeeBaseMinor)
  }

  let cashTotalBase = 0n
  let cashFrozenBase = 0n
  let cashAvailableBase = 0n

  for (const cash of cashBalances) {
    if (!isInScope(cash.includeInInvestment, cash.groupId, scopeFilter)) continue
    const fxMicros = resolveFxRateMicros(cash.currency, baseCurrency, fxMap)
    if (cash.currency !== baseCurrency && fxMicros === null) {
      if (cash.totalMinor !== 0 || cash.frozenMinor !== 0) {
        anyMissingValuation = true
        hasMissingFx = true
        missingFxCurrencySet.add(cash.currency)
      }
      continue
    }
    const rate = fxMicros ?? FX_SCALE
    const totalB = BigInt(convertMinorCurrency(cash.totalMinor, cash.currency, baseCurrency, rate))
    const frozenB = BigInt(convertMinorCurrency(cash.frozenMinor, cash.currency, baseCurrency, rate))
    const availB = BigInt(convertMinorCurrency(cash.availableMinor, cash.currency, baseCurrency, rate))

    cashTotalBase += totalB
    cashFrozenBase += frozenB
    cashAvailableBase += availB

    if (totalB > 0n) {
      addClassTotal('cash', totalB)
      addCurrencyTotal(cash.currency, totalB)
    }
  }

  // Hardening: Include realized + unrealized foreign-currency cash FX attribution
  if (options?.events && options?.cashEntries) {
    fxPnlBase += computeCashFxAttributionBaseMinor(
      options.events,
      options.cashEntries,
      cashBalances,
      scopeFilter,
      fxMap,
      baseCurrency,
      asOfDateOnly
    )
  }

  // Spec §1.4: Credit card debt and non-investment liabilities NEVER pollute Investment View
  const effectiveCardDebtBase = scope === 'investment' ? 0n : BigInt(cardDebtMinor)
  const effectiveOtherLiabBase =
    scope === 'investment' ? 0n : BigInt(otherLiabilitiesMinor) + positionLiabilitiesBase

  const totalAssetsBase = positionsAssetsBase + cashTotalBase
  const totalLiabilitiesBase = effectiveCardDebtBase + effectiveOtherLiabBase
  const netWorthBase = totalAssetsBase - totalLiabilitiesBase

  const totalAssetsBaseMinor = toSafeNumber(totalAssetsBase, 'totalAssetsBaseMinor')
  const totalLiabilitiesBaseMinor = toSafeNumber(totalLiabilitiesBase, 'totalLiabilitiesBaseMinor')
  const netWorthBaseMinor = toSafeNumber(netWorthBase, 'netWorthBaseMinor')

  // Invariant: Compute full identity strictly in `bigint` before final boundary conversion!
  const totalNetPnlBase = pricePnlBase + fxPnlBase + dividendBase + interestBase - uncapitalizedFeeBase

  const attribution: PnlAttribution = {
    pricePnlBaseMinor: toSafeNumber(pricePnlBase, 'summaryPricePnl'),
    fxPnlBaseMinor: toSafeNumber(fxPnlBase, 'summaryFxPnl'),
    dividendBaseMinor: toSafeNumber(dividendBase, 'summaryDividend'),
    interestBaseMinor: toSafeNumber(interestBase, 'summaryInterest'),
    uncapitalizedFeeBaseMinor: toSafeNumber(uncapitalizedFeeBase, 'summaryFee'),
    totalNetPnlBaseMinor: toSafeNumber(totalNetPnlBase, 'summaryTotalNetPnl')
  }

  // Invariant: Identity FX (1_000_000) ONLY when baseCurrency === displayCurrency!
  const resolvedDisplayFx = resolveFxRateMicros(baseCurrency, displayCurrency, fxMap)
  const displayFxMissing = baseCurrency !== displayCurrency && resolvedDisplayFx === null
  const displayFxRateMicros =
    baseCurrency === displayCurrency ? FX_SCALE : (resolvedDisplayFx ?? 0)
  const missingFxCurrencies = Array.from(missingFxCurrencySet).sort()

  const twr: TwrSeriesResult =
    options?.twr ??
    (options?.snapshots
      ? computeForwardTwrSeries(options.snapshots)
      : { points: [], cumulativeTwr: null, maxDrawdown: null, hasBreaks: false })

  const xirr: XirrResult =
    options?.xirr ??
    (options?.externalCashflows
      ? computeXirr(
          externalCashflowsToXirrFlows(options.externalCashflows),
          asOfDateOnly,
          anyMissingValuation ? null : netWorthBaseMinor,
          { endingValueMissing: anyMissingValuation }
        )
      : { rate: null, status: 'insufficient_cashflows' })

  let dailyChangeBaseMinor: number | null = null
  let dailyChangeRatio: number | null = null
  let dailyChangeIsStale = false
  let dailyChangeFromDate: string | null = null
  let dailyChangeToDate: string | null = null
  if (options?.previousNetWorthBaseMinor != null && !anyMissingValuation) {
    const cfToday = options.todayBodExternalCashflowBaseMinor ?? 0
    const denom = BigInt(options.previousNetWorthBaseMinor) + BigInt(cfToday)
    dailyChangeBaseMinor = toSafeNumber(BigInt(netWorthBaseMinor) - denom, 'dailyChangeBaseMinor')
    dailyChangeRatio = denom > 0n ? dailyChangeBaseMinor / Number(denom) : null
    dailyChangeFromDate = null
    dailyChangeToDate = asOfDateOnly
    dailyChangeIsStale = false
  } else if (twr.points.length >= 2 && !anyMissingValuation) {
    const last = twr.points[twr.points.length - 1]
    const prev = twr.points[twr.points.length - 2]
    if (last.dailyReturn !== null) {
      const denom = BigInt(prev.netWorthBaseMinor) + BigInt(last.bodExternalCashflowBaseMinor)
      dailyChangeBaseMinor = toSafeNumber(
        BigInt(last.netWorthBaseMinor) - denom,
        'twrDailyChangeBaseMinor'
      )
      dailyChangeRatio = last.dailyReturn
      dailyChangeFromDate = prev.snapshotDate
      dailyChangeToDate = last.snapshotDate
      dailyChangeIsStale = last.snapshotDate !== asOfDateOnly
    }
  }

  let totalPositiveForWeights = 0n
  for (const val of classTotals.values()) {
    totalPositiveForWeights += val
  }

  const assetClassBreakdown = Array.from(classTotals.entries())
    .map(([assetClass, val]) => ({
      assetClass,
      valueBaseMinor: toSafeNumber(val, 'classValueBaseMinor'),
      weightBps:
        totalPositiveForWeights > 0n
          ? toSafeNumber(mulDivHalfEven(val, BPS_SCALE_BIGINT, totalPositiveForWeights), 'classWeightBps')
          : 0
    }))
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)

  let totalPositiveCurrency = 0n
  for (const val of currencyTotals.values()) {
    totalPositiveCurrency += val
  }

  const currencyExposure = Array.from(currencyTotals.entries())
    .map(([currency, val]) => ({
      currency,
      valueBaseMinor: toSafeNumber(val, 'currencyValueBaseMinor'),
      weightBps:
        totalPositiveCurrency > 0n
          ? toSafeNumber(
              mulDivHalfEven(val, BPS_SCALE_BIGINT, totalPositiveCurrency),
              'currencyWeightBps'
            )
          : 0
    }))
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)

  const unvaluedCostBasisBaseMinor = toSafeNumber(unvaluedCostBasisBase, 'unvaluedCostBasisBaseMinor')
  const endingMarketValueBase = anyMissingValuation ? null : netWorthBaseMinor
  const totalReturnBase = anyMissingValuation ? null : attribution.totalNetPnlBaseMinor
  const returnPct =
    anyMissingValuation || totalCostBasisBase <= 0n
      ? null
      : attribution.totalNetPnlBaseMinor / Number(totalCostBasisBase)

  const investableCashBreakdown = computeInvestableCashBreakdown({
    cashBalances,
    scopeFilter,
    fxMap,
    baseCurrency,
    unsettledObligationsBaseMinor: options?.unsettledObligationsBaseMinor,
    reservedCashBaseMinor: options?.reservedCashBaseMinor,
    externalMissingFxCurrencies: options?.missingFxCurrencies
  })

  return {
    scope,
    groupScopeKey,
    baseCurrency,
    displayCurrency,
    displayFxRateMicros,
    displayFxMissing,
    missingFxCurrencies,
    valuedHoldingCount,
    totalHoldingCount,
    hasMissingPrices,
    hasMissingFx,
    unvaluedCostBasisBaseMinor,
    endingMarketValueBase,
    totalReturnBase,
    returnPct,
    investableCashBreakdown,
    asOf,
    totalAssetsBaseMinor,
    totalLiabilitiesBaseMinor,
    netWorthBaseMinor,
    cashTotalBaseMinor: toSafeNumber(cashTotalBase, 'cashTotalBaseMinor'),
    cashFrozenBaseMinor: toSafeNumber(cashFrozenBase, 'cashFrozenBaseMinor'),
    cashAvailableBaseMinor: toSafeNumber(cashAvailableBase, 'cashAvailableBaseMinor'),
    creditCardDebtBaseMinor: toSafeNumber(effectiveCardDebtBase, 'creditCardDebtBaseMinor'),
    otherLiabilitiesBaseMinor: toSafeNumber(effectiveOtherLiabBase, 'otherLiabilitiesBaseMinor'),
    dailyChangeBaseMinor,
    dailyChangeRatio,
    dailyChangeIsStale,
    dailyChangeFromDate,
    dailyChangeToDate,
    attribution,
    xirr,
    twr,
    assetClassBreakdown,
    currencyExposure
  }
}
