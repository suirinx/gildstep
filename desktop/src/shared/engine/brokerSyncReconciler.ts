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
export const CONFLICT_TX_SKIP_REASON =
  'RECONCILE_REQUIRED: Authoritative broker ID matches an existing transaction with conflicting economics'

export interface ReconcileBrokerLocalPosition {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  quantityScaled: number
}

export interface ExistingBrokerAliasTarget {
  eventId: string
  primaryExternalTxId: string
  econKey: string | null
}

export interface ReconcileBrokerSnapshotInput {
  snapshot: BrokerNormalizedSnapshot
  targetAccountId: string
  existingFingerprints: ReadonlySet<string>
  /** Active (non-reversed) same-channel broker external_tx_ids already persisted in ledger. */
  existingActiveExternalIds?: ReadonlySet<string>
  /** Namespaced alias key (`exec:`, `trade:`, `tx:`, `act:`, `raw:`) -> existing active event + economic key. */
  existingAuthoritativeAliasMap?: ReadonlyMap<string, ExistingBrokerAliasTarget>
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

export function buildBrokerEconomicCompatibilityKey(
  tx: Pick<
    BrokerParsedTransaction,
    'eventType' | 'symbol' | 'currency' | 'quantityScaled' | 'grossAmountMinor' | 'feeMinor' | 'taxMinor'
  >
): string {
  const sym = (tx.symbol ?? '').trim().toUpperCase()
  const qty = Math.abs(Number.isFinite(tx.quantityScaled ?? 0) ? (tx.quantityScaled ?? 0) : 0)
  const gross = Math.abs(Number.isFinite(tx.grossAmountMinor) ? tx.grossAmountMinor : 0)
  const fee = Math.abs(Number.isFinite(tx.feeMinor) ? tx.feeMinor : 0)
  const tax = Math.abs(Number.isFinite(tx.taxMinor) ? tx.taxMinor : 0)
  return `${tx.eventType}|${sym}|${tx.currency}|${qty}|${gross}|${fee}|${tax}`
}

export function collectTransactionNamespacedAuthoritativeKeys(
  tx: Pick<
    BrokerParsedTransaction,
    'externalId' | 'externalIdAuthoritative' | 'secondaryExternalIds' | 'authoritativeIdKeys'
  >
): string[] {
  if (!hasAuthoritativeBrokerExternalId(tx)) return []
  const out = new Set<string>()
  if (Array.isArray(tx.authoritativeIdKeys) && tx.authoritativeIdKeys.length > 0) {
    for (const rawKey of tx.authoritativeIdKeys) {
      const trimmed = typeof rawKey === 'string' ? rawKey.trim() : ''
      if (!trimmed) continue
      const colonIdx = trimmed.indexOf(':')
      const valuePart = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : trimmed
      if (valuePart && !isSyntheticBrokerExternalId(valuePart)) {
        out.add(trimmed)
      }
    }
    return Array.from(out)
  }
  const primary = tx.externalId.trim()
  if (primary && !isSyntheticBrokerExternalId(primary)) {
    out.add(`raw:${primary}`)
  }
  return Array.from(out)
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
    existingAuthoritativeAliasMap,
    existingUnlinkedFingerprints,
    localPositions,
    localCashByCurrency
  } = input

  // 1. Transaction deduplication:
  //    - Uses NAMESPACED authoritative keys (`exec:`, `trade:`, `tx:`, `act:`, `raw:`) so `tx:`
  //      never collides with `trade:` and shared `actionID` never collapses dividend + withholding.
  //    - Requires compatible economic content before accepting a secondary-ID match (contradictions
  //      are NOT silently discarded).
  //    - Performs transitive alias expansion across matched rows within the same batch.
  //    - Non-authoritative synthetic transactions fall back to economic fingerprint deduplication.
  const seenAuthoritativeEntries = new Map<
    string,
    { econKey: string | null; primaryRawId: string; fromPersisted: boolean }
  >()
  const persistedAliasKeys = new Set<string>()
  const primaryIdsWithNamespacedAliases = new Set<string>()
  if (existingAuthoritativeAliasMap) {
    for (const [aliasKey, target] of existingAuthoritativeAliasMap.entries()) {
      seenAuthoritativeEntries.set(aliasKey, {
        econKey: target.econKey,
        primaryRawId: target.primaryExternalTxId,
        fromPersisted: true
      })
      persistedAliasKeys.add(aliasKey)
      if (!aliasKey.startsWith('raw:') && target.primaryExternalTxId) {
        primaryIdsWithNamespacedAliases.add(target.primaryExternalTxId)
      }
    }
  }
  for (const rawId of existingActiveExternalIds ?? []) {
    const trimmed = rawId.trim()
    if (!trimmed || isSyntheticBrokerExternalId(trimmed)) continue
    if (primaryIdsWithNamespacedAliases.has(trimmed)) continue
    if (!seenAuthoritativeEntries.has(`raw:${trimmed}`)) {
      seenAuthoritativeEntries.set(`raw:${trimmed}`, {
        econKey: null,
        primaryRawId: trimmed,
        fromPersisted: true
      })
      persistedAliasKeys.add(`raw:${trimmed}`)
    }
  }
  const seenUnlinkedFingerprints = new Set<string>(
    existingUnlinkedFingerprints ?? existingFingerprints
  )
  const seenAllFingerprints = new Set<string>(existingFingerprints)
  const transactions: BrokerReconciliationTxItem[] = []
  const extraWarnings: string[] = []
  let newTransactionsCount = 0
  let duplicateTransactionsCount = 0
  let newAliasCount = 0
  let conflictTransactionsCount = 0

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

    const namespacedKeys = collectTransactionNamespacedAuthoritativeKeys(tx)
    const isAuthId = namespacedKeys.length > 0
    const econKey = buildBrokerEconomicCompatibilityKey(tx)
    const primaryRawId = tx.externalId.trim()

    let matchedAuthEntry: { econKey: string | null; primaryRawId: string; fromPersisted: boolean } | null =
      null
    let conflictingAuthEntry: {
      econKey: string | null
      primaryRawId: string
      fromPersisted: boolean
    } | null = null
    if (isAuthId) {
      // 1. Check namespaced authoritative keys (`exec:`, `trade:`, `tx:`, `act:`) FIRST.
      //    Distinguish compatible duplicate vs existing authoritative ID with contradictory economics!
      for (const nsKey of namespacedKeys) {
        const hit = seenAuthoritativeEntries.get(nsKey)
        if (!hit) continue
        if (hit.econKey === null || hit.econKey === econKey) {
          matchedAuthEntry = hit
          break
        } else if (!conflictingAuthEntry) {
          conflictingAuthEntry = hit
        }
      }
      // 2. Legacy fallback ONLY for pre-existing un-namespaced `raw:` entries (never populated when
      //    explicit namespaced keys are present on stored/seen rows).
      if (!matchedAuthEntry && !conflictingAuthEntry) {
        const directRaw = seenAuthoritativeEntries.get(`raw:${primaryRawId}`)
        if (directRaw) {
          if (directRaw.econKey === null || directRaw.econKey === econKey) {
            matchedAuthEntry = directRaw
          } else {
            conflictingAuthEntry = directRaw
          }
        }
      }
    }

    // [P0 #4] Authoritative ID exists with contradictory economics (e.g. missing optional commission/tax):
    // NEVER classify as new (which would double-book!) — quarantine as conflict / reconcile_required!
    if (isAuthId && !matchedAuthEntry && conflictingAuthEntry) {
      conflictTransactionsCount += 1
      duplicateTransactionsCount += 1
      extraWarnings.push(
        `RECONCILE_REQUIRED: Transaction ${primaryRawId} (${tx.symbol ?? tx.eventType} ${tx.eventDate}) shares an authoritative broker ID with an existing ledger entry but has conflicting economic amounts; quarantined from automatic commit`
      )
      transactions.push({
        index,
        tx,
        duplicate: true,
        selectedByDefault: false,
        skipReason: CONFLICT_TX_SKIP_REASON,
        status: 'conflict',
        reconcileRequired: true
      })
      continue
    }

    const isDuplicate = isAuthId
      ? matchedAuthEntry !== null ||
        seenUnlinkedFingerprints.has(tx.contentFingerprint) ||
        seenUnlinkedFingerprints.has(accountBoundFingerprint)
      : seenAllFingerprints.has(tx.contentFingerprint) ||
        seenAllFingerprints.has(accountBoundFingerprint)

    if (isDuplicate) {
      duplicateTransactionsCount += 1
      // Transitive intra-batch alias expansion when an incoming duplicate reveals new authoritative keys!
      // Store ONLY `namespacedKeys` (never pollute with `raw:` when explicit namespaces exist).
      if (isAuthId && matchedAuthEntry) {
        const expandedEntry = {
          econKey: matchedAuthEntry.econKey ?? econKey,
          primaryRawId: matchedAuthEntry.primaryRawId,
          fromPersisted: matchedAuthEntry.fromPersisted
        }
        for (const nsKey of namespacedKeys) {
          if (!seenAuthoritativeEntries.has(nsKey)) {
            seenAuthoritativeEntries.set(nsKey, expandedEntry)
          }
          if (expandedEntry.fromPersisted && !persistedAliasKeys.has(nsKey)) {
            persistedAliasKeys.add(nsKey)
            newAliasCount += 1
          }
        }
      }
      transactions.push({
        index,
        tx,
        duplicate: true,
        selectedByDefault: false,
        skipReason: DUPLICATE_TX_SKIP_REASON,
        status: 'duplicate',
        reconcileRequired: false
      })
    } else {
      newTransactionsCount += 1
      if (isAuthId) {
        const entry = { econKey, primaryRawId, fromPersisted: false }
        for (const nsKey of namespacedKeys) {
          seenAuthoritativeEntries.set(nsKey, entry)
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
        skipReason: null,
        status: 'new',
        reconcileRequired: false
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
    newAliasCount,
    conflictTransactionsCount,
    transactions,
    positionDiffs,
    cashDiffs,
    warnings: [...snapshot.warnings, ...extraWarnings]
  }
}
