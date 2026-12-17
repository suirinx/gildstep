// Pure Deterministic Broker Reconciliation Engine for Gildstep v1.4.0.
// Deduplicates parsed broker transactions against existing ledger fingerprints and intra-batch
// duplicates, reconciles positions using unified instrument identity with 1e-6 share tolerance,
// and diffs multi-currency cash balances with exact BigInt arithmetic (zero NaN / precision drift).
// Zero Electron / DOM / Node-FS / SQLite dependencies.

import type {
  BrokerParsedTransaction,
  BrokerReconciliationCashDiff,
  BrokerReconciliationPositionDiff,
  BrokerReconciliationTxItem,
  BrokerSyncPreviewResult,
  CurrencyCode,
  Market
} from '../types/domain'
import type { BrokerNormalizedSnapshot } from './brokerSyncParsers'
import { buildContentFingerprint } from './csv'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { toSafeNumber } from './money'

/**
 * Quantity matching tolerance: 1e-6 shares expressed in 1e8-scaled integer units (1e-6 * 1e8 = 100).
 */
export const BROKER_RECONCILIATION_QTY_TOLERANCE_SCALED = 100
const QTY_TOLERANCE_BIGINT = BigInt(BROKER_RECONCILIATION_QTY_TOLERANCE_SCALED)

export const DUPLICATE_TX_SKIP_REASON = 'Already imported in ledger'

export interface ReconcileBrokerLocalPosition {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  quantityScaled: number
}

export interface ReconcileBrokerSnapshotInput {
  snapshot: BrokerNormalizedSnapshot
  targetAccountId: string
  existingFingerprints: ReadonlySet<string>
  /** Active (non-reversed) same-channel broker external_tx_ids already persisted in ledger. */
  existingActiveExternalIds?: ReadonlySet<string>
  /** Fingerprints of existing ledger rows WITHOUT an authoritative same-channel external_tx_id (e.g., manual/unlinked entries). */
  existingUnlinkedFingerprints?: ReadonlySet<string>
  localPositions: ReadonlyArray<ReconcileBrokerLocalPosition>
  localCashByCurrency: ReadonlyMap<CurrencyCode, number>
  previewToken: string
  nowIso: string
}

const SYNTHETIC_BROKER_EXTERNAL_ID_PREFIXES = [
  'ibkr-trade-',
  'ibkr-cash-',
  'ibkr-csv-',
  'schwab-api-',
  'schwab-csv-',
  'schwab-tx-',
  'ft-csv-',
  'ft-ofx-',
  'synthetic:'
] as const

export function isSyntheticBrokerExternalId(rawId: string | null | undefined): boolean {
  const trimmed = (rawId ?? '').trim()
  if (trimmed.length === 0) return true
  return SYNTHETIC_BROKER_EXTERNAL_ID_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
}

export function hasAuthoritativeBrokerExternalId(
  tx: Pick<BrokerParsedTransaction, 'externalId' | 'externalIdAuthoritative'>
): boolean {
  const trimmed = (tx.externalId ?? '').trim()
  if (trimmed.length === 0) return false
  if (typeof tx.externalIdAuthoritative === 'boolean') {
    return tx.externalIdAuthoritative
  }
  return !isSyntheticBrokerExternalId(trimmed)
}

export function collectTransactionAuthoritativeIds(
  tx: Pick<BrokerParsedTransaction, 'externalId' | 'externalIdAuthoritative' | 'secondaryExternalIds'>
): string[] {
  if (!hasAuthoritativeBrokerExternalId(tx)) return []
  const out = new Set<string>()
  const primary = tx.externalId.trim()
  if (primary && !isSyntheticBrokerExternalId(primary)) {
    out.add(primary)
  }
  for (const sec of tx.secondaryExternalIds ?? []) {
    const trimmed = typeof sec === 'string' ? sec.trim() : ''
    if (trimmed && !isSyntheticBrokerExternalId(trimmed)) {
      out.add(trimmed)
    }
  }
  return Array.from(out)
}

interface AggregatedPosition {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  qtyBig: bigint
}

function toSafeBigInt(value: number): bigint {
  if (!Number.isFinite(value)) return 0n
  return BigInt(Math.trunc(value))
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value
}

const POSITION_DIFF_STATUS_ORDER: Readonly<
  Record<BrokerReconciliationPositionDiff['status'], number>
> = {
  missing_locally: 0,
  qty_mismatch: 1,
  extra_locally: 2,
  matched: 3
}

/**
 * Pure deterministic reconciliation of a normalized broker snapshot against local ledger state:
 * - Flags transactions matching `existingFingerprints` (either provider-scoped or bound to
 *   `targetAccountId`) or duplicated earlier in the same batch as `duplicate: true`,
 *   `selectedByDefault: false`, `skipReason: 'Already imported in ledger'`.
 * - Matches broker vs local positions through `normalizeInstrumentIdentity` with 1e-6 share
 *   tolerance (`100` scaled units) into `matched`, `qty_mismatch`, `missing_locally`, `extra_locally`.
 * - Diffs broker cash balances vs `localCashByCurrency` into `matched` vs `mismatch`.
 */
export function reconcileBrokerSnapshotPure(
  input: ReconcileBrokerSnapshotInput
): BrokerSyncPreviewResult {
  const {
    snapshot,
    targetAccountId,
    existingFingerprints,
    existingActiveExternalIds,
    existingUnlinkedFingerprints,
    localPositions,
    localCashByCurrency
  } = input

  // 1. Transaction deduplication:
  //    - Same-channel transactions carrying distinct authoritative broker execution/tx IDs
  //      (e.g., ibExecID E1 vs E2 on the same date/price/qty) are NEVER collapsed against each other.
  //    - Authoritative transactions dedup against `existingActiveExternalIds` + intra-batch authoritative IDs
  //      + `existingUnlinkedFingerprints` (manual/unlinked entries lacking authoritative same-channel IDs).
  //    - Non-authoritative transactions fall back to economic fingerprint deduplication.
  const seenAuthoritativeIds = new Set<string>(existingActiveExternalIds ?? [])
  const seenUnlinkedFingerprints = new Set<string>(
    existingUnlinkedFingerprints ?? existingFingerprints
  )
  const seenAllFingerprints = new Set<string>(existingFingerprints)
  const transactions: BrokerReconciliationTxItem[] = []
  let newTransactionsCount = 0
  let duplicateTransactionsCount = 0

  for (let index = 0; index < snapshot.transactions.length; index++) {
    const tx = snapshot.transactions[index]
    const accountBoundFingerprint = buildContentFingerprint({
      accountId: targetAccountId,
      eventDate: tx.eventDate,
      eventType: tx.eventType,
      symbol: tx.symbol ?? '',
      quantityScaled: Math.abs(Number.isFinite(tx.quantityScaled ?? 0) ? (tx.quantityScaled ?? 0) : 0),
      unitPriceScaled: Math.abs(
        Number.isFinite(tx.unitPriceScaled ?? 0) ? (tx.unitPriceScaled ?? 0) : 0
      ),
      grossAmountMinor: Math.abs(Number.isFinite(tx.grossAmountMinor) ? tx.grossAmountMinor : 0),
      currency: tx.currency,
      feeMinor: Math.abs(Number.isFinite(tx.feeMinor) ? tx.feeMinor : 0),
      taxMinor: Math.abs(Number.isFinite(tx.taxMinor) ? tx.taxMinor : 0)
    })

    const authIds = collectTransactionAuthoritativeIds(tx)
    const isAuthId = authIds.length > 0
    const isDuplicate = isAuthId
      ? authIds.some((id) => seenAuthoritativeIds.has(id)) ||
        seenUnlinkedFingerprints.has(tx.contentFingerprint) ||
        seenUnlinkedFingerprints.has(accountBoundFingerprint)
      : seenAllFingerprints.has(tx.contentFingerprint) ||
        seenAllFingerprints.has(accountBoundFingerprint)

    if (isDuplicate) {
      duplicateTransactionsCount += 1
      transactions.push({
        index,
        tx,
        duplicate: true,
        selectedByDefault: false,
        skipReason: DUPLICATE_TX_SKIP_REASON
      })
    } else {
      newTransactionsCount += 1
      if (isAuthId) {
        for (const id of authIds) {
          seenAuthoritativeIds.add(id)
        }
      } else {
        seenUnlinkedFingerprints.add(tx.contentFingerprint)
        seenUnlinkedFingerprints.add(accountBoundFingerprint)
      }
      seenAllFingerprints.add(tx.contentFingerprint)
      seenAllFingerprints.add(accountBoundFingerprint)
      transactions.push({
        index,
        tx,
        duplicate: false,
        selectedByDefault: true,
        skipReason: null
      })
    }
  }

  // 2. Position reconciliation via unified instrument identity
  const brokerPosByKey = new Map<string, AggregatedPosition>()
  for (const pos of snapshot.positions) {
    const identity = normalizeInstrumentIdentity({ symbol: pos.symbol, market: pos.market })
    const key = identity.identityKey
    const qtyBig = toSafeBigInt(pos.quantityScaled)
    const existing = brokerPosByKey.get(key)
    if (existing) {
      existing.qtyBig += qtyBig
    } else {
      brokerPosByKey.set(key, {
        symbol: identity.canonicalSymbol,
        market: identity.market,
        name: pos.name.trim() || identity.canonicalSymbol,
        currency: pos.currency,
        qtyBig
      })
    }
  }

  const localPosByKey = new Map<string, AggregatedPosition>()
  for (const pos of localPositions) {
    const identity = normalizeInstrumentIdentity({ symbol: pos.symbol, market: pos.market })
    const key = identity.identityKey
    const qtyBig = toSafeBigInt(pos.quantityScaled)
    const existing = localPosByKey.get(key)
    if (existing) {
      existing.qtyBig += qtyBig
    } else {
      localPosByKey.set(key, {
        symbol: identity.canonicalSymbol,
        market: identity.market,
        name: pos.name.trim() || identity.canonicalSymbol,
        currency: pos.currency,
        qtyBig
      })
    }
  }

  const allPositionKeys = new Set<string>([...brokerPosByKey.keys(), ...localPosByKey.keys()])
  const positionDiffs: BrokerReconciliationPositionDiff[] = []

  for (const key of allPositionKeys) {
    const brokerPos = brokerPosByKey.get(key)
    const localPos = localPosByKey.get(key)
    const brokerQtyBig = brokerPos?.qtyBig ?? 0n
    const localQtyBig = localPos?.qtyBig ?? 0n
    const absBroker = absBigInt(brokerQtyBig)
    const absLocal = absBigInt(localQtyBig)

    // Skip closed zero-vs-zero positions so archived/zeroed local assets are not flagged
    if (absBroker <= QTY_TOLERANCE_BIGINT && absLocal <= QTY_TOLERANCE_BIGINT) {
      continue
    }

    const deltaBig = brokerQtyBig - localQtyBig
    const absDelta = absBigInt(deltaBig)

    let status: BrokerReconciliationPositionDiff['status']
    if (absLocal <= QTY_TOLERANCE_BIGINT && absBroker > QTY_TOLERANCE_BIGINT) {
      status = 'missing_locally'
    } else if (absBroker <= QTY_TOLERANCE_BIGINT && absLocal > QTY_TOLERANCE_BIGINT) {
      status = 'extra_locally'
    } else if (absDelta <= QTY_TOLERANCE_BIGINT) {
      status = 'matched'
    } else {
      status = 'qty_mismatch'
    }

    const ref = brokerPos ?? localPos!
    positionDiffs.push({
      symbol: ref.symbol,
      market: ref.market,
      name: brokerPos?.name || localPos?.name || ref.symbol,
      currency: brokerPos?.currency ?? localPos!.currency,
      brokerQuantityScaled: toSafeNumber(brokerQtyBig, `positionDiff.broker(${ref.symbol})`),
      localQuantityScaled: toSafeNumber(localQtyBig, `positionDiff.local(${ref.symbol})`),
      deltaQuantityScaled: toSafeNumber(deltaBig, `positionDiff.delta(${ref.symbol})`),
      status
    })
  }

  positionDiffs.sort((a, b) => {
    const statusCmp = POSITION_DIFF_STATUS_ORDER[a.status] - POSITION_DIFF_STATUS_ORDER[b.status]
    if (statusCmp !== 0) return statusCmp
    const marketCmp = a.market.localeCompare(b.market)
    if (marketCmp !== 0) return marketCmp
    return a.symbol.localeCompare(b.symbol)
  })

  // 3. Multi-currency cash balance reconciliation
  const brokerCashByCurrency = new Map<CurrencyCode, bigint>()
  for (const cb of snapshot.cashBalances) {
    brokerCashByCurrency.set(
      cb.currency,
      (brokerCashByCurrency.get(cb.currency) ?? 0n) + toSafeBigInt(cb.balanceMinor)
    )
  }

  const allCurrencies = new Set<CurrencyCode>([
    ...brokerCashByCurrency.keys(),
    ...localCashByCurrency.keys()
  ])
  const cashDiffs: BrokerReconciliationCashDiff[] = []

  for (const currency of allCurrencies) {
    const hasBroker = brokerCashByCurrency.has(currency)
    const brokerBig = brokerCashByCurrency.get(currency) ?? 0n
    const localBig = toSafeBigInt(localCashByCurrency.get(currency) ?? 0)

    if (!hasBroker && localBig === 0n) {
      continue
    }

    const deltaBig = brokerBig - localBig
    cashDiffs.push({
      currency,
      brokerBalanceMinor: toSafeNumber(brokerBig, `cashDiff.broker(${currency})`),
      localBalanceMinor: toSafeNumber(localBig, `cashDiff.local(${currency})`),
      deltaMinor: toSafeNumber(deltaBig, `cashDiff.delta(${currency})`),
      status: deltaBig === 0n ? 'matched' : 'mismatch'
    })
  }

  cashDiffs.sort((a, b) => a.currency.localeCompare(b.currency))

  return {
    previewToken: input.previewToken,
    provider: snapshot.provider,
    sourceLabel: snapshot.sourceLabel,
    targetAccountId,
    fetchedAt: input.nowIso,
    totalTransactionsParsed: snapshot.transactions.length,
    newTransactionsCount,
    duplicateTransactionsCount,
    transactions,
    positionDiffs,
    cashDiffs,
    warnings: [...snapshot.warnings]
  }
}
