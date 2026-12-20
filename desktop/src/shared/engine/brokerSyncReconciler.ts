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
import { buildContentFingerprint } from './csvFingerprint'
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
  pending?: boolean
  withholdingReplay?: boolean
}

export interface ReconcileBrokerSnapshotInput {
  snapshot: BrokerNormalizedSnapshot
  targetAccountId: string
  existingFingerprints: ReadonlySet<string>
  /** Active (non-reversed) same-channel broker external_tx_ids already persisted in ledger. */
  existingActiveExternalIds?: ReadonlySet<string>
  /** Namespaced alias key (`exec:`, `trade:`, `tx:`, `act:`, `raw:`) -> existing active event + economic key. */
  existingAuthoritativeAliasMap?: ReadonlyMap<string, ExistingBrokerAliasTarget>
  /** A reversal releases ownership without breaking the identity of the execution. */
  reversedAliases?: ReadonlyMap<string, ReversedBrokerAliases>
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

export function brokerImportChannel(institution: string): string {
  if (institution === 'ibkr') return 'ibkr_flex'
  if (institution === 'schwab') return 'schwab_api'
  return institution
}

export function flexTradeFormat(aliases: readonly string[]): string {
  return ['trade:', 'exec:', 'tx:'].find((prefix) => aliases.some((id) => id.startsWith(prefix) && id.length > prefix.length)) ?? 'none'
}

export function buildBrokerEconomicCompatibilityKey(
  tx: Pick<
    BrokerParsedTransaction,
    'eventType' | 'eventDate' | 'symbol' | 'currency' | 'quantityScaled' | 'unitPriceScaled' | 'grossAmountMinor' | 'feeMinor' | 'taxMinor'
  >
): string {
  const sym = (tx.symbol ?? '').trim().toUpperCase()
  const qty = Math.abs(Number.isFinite(tx.quantityScaled ?? 0) ? (tx.quantityScaled ?? 0) : 0)
  const gross = Math.abs(Number.isFinite(tx.grossAmountMinor) ? tx.grossAmountMinor : 0)
  const fee = Math.abs(Number.isFinite(tx.feeMinor) ? tx.feeMinor : 0)
  const tax = Math.abs(Number.isFinite(tx.taxMinor) ? tx.taxMinor : 0)
  // A standalone fee may encode its charge as gross cash or as an explicit fee.
  if (tx.eventType === 'FEE') {
    return `FEE|${sym}|${tx.currency}|${qty}|0|${fee || tax ? fee : gross}|${tax}`
  }
  const normalizedEventType = tx.eventType === 'DRIP' ? 'BUY' : tx.eventType
  const amounts = `${normalizedEventType}|${sym}|${tx.currency}|${qty}|${gross}|${fee}|${tax}`
  return normalizedEventType === 'BUY' || normalizedEventType === 'SELL'
    ? `${amounts}|${tx.eventDate}|${Math.abs(tx.unitPriceScaled ?? 0)}`
    : amounts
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

// A broker may report paired legs (e.g. trade + fee, or DRIP dividend + buy) against the same ID.
// Only the local ownership / merge grouping key is typed. Peers continue to receive the original alias.
export function brokerAliasStorageKey(eventType: string, alias: string): string {
  if (eventType === 'FEE') return `FEE|${alias}`
  if (eventType === 'DIVIDEND') return `DIVIDEND|${alias}`
  return alias
}

export function brokerAliasWireKey(key: string): string {
  if (key.startsWith('FEE|')) return key.slice(4)
  if (key.startsWith('DIVIDEND|')) return key.slice(9)
  return key
}

export interface ReversedBrokerAliases {
  aliases: string[]
}

export function isCashId(key: string): boolean {
  return /^(tx|act):\S/.test(key)
}

function cashCharge(tx: BrokerParsedTransaction): number {
  return (tx.feeMinor + tx.taxMinor) || Math.abs(tx.grossAmountMinor)
}

// Within one account, prefer the explicit tax leg regardless of row order.
// Leave contradictory fees intact so reconciliation can flag both rows.
function foldWithholdingCopies(rows: readonly BrokerParsedTransaction[]): BrokerParsedTransaction[] {
  const taxes = new Map<string, BrokerParsedTransaction>()
  for (const tx of rows) {
    if (tx.eventType !== 'DIVIDEND_TAX_ADJUSTMENT') continue
    for (const key of collectTransactionNamespacedAuthoritativeKeys(tx)) {
      if (isCashId(key)) taxes.set(key, tx)
    }
  }
  return rows.map((tx) => {
    if (tx.eventType !== 'FEE') return tx
    const tax = taxes.get(collectTransactionNamespacedAuthoritativeKeys(tx).find(isCashId) ?? '')
    return tax && tax.currency === tx.currency && cashCharge(tax) === cashCharge(tx) ? tax : tx
  })
}

interface BrokerAliasComponent {
  aliases: string[]
  econKey: string
  owner: ExistingBrokerAliasTarget | null
  legacyWithholding: boolean
  conflict: boolean
}

/**
 * Resolve a single provider/account batch before classifying any row. Economics are
 * evidence of a conflict, never a reason to disconnect two rows sharing an ID.
 * Every member references the same component, including unselected bridge rows.
 */
export function resolveBrokerAliasComponents(
  transactions: readonly BrokerParsedTransaction[],
  active: ReadonlyMap<string, ExistingBrokerAliasTarget>,
  reversed?: ReadonlyMap<string, ReversedBrokerAliases>
): BrokerAliasComponent[] {
  const parents = transactions.map((_, index) => index)
  const root = (index: number): number => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]]
      index = parents[index]
    }
    return index
  }
  const firstByKey = new Map<string, number>()
  const cashById = new Map<string, number>()
  const firstByOwner = new Map<string, number>()
  const connect = (seen: Map<string, number>, key: string, index: number): void => {
    const first = seen.get(key)
    if (first === undefined) seen.set(key, index)
    else parents[root(index)] = root(first)
  }

  const expandedReversed = new Set<ReversedBrokerAliases>()
  const rows = transactions.map((tx, index) => {
    const econKey = buildBrokerEconomicCompatibilityKey(tx)
    const keys = new Set<string>()
    for (const alias of collectTransactionNamespacedAuthoritativeKeys(tx)) {
      const key = brokerAliasStorageKey(tx.eventType, alias)
      keys.add(key)
      const prior = reversed?.get(key)
      if (prior && !expandedReversed.has(prior)) {
        expandedReversed.add(prior)
        for (const priorKey of prior.aliases) keys.add(priorKey)
      }
    }
    const owners = new Set<ExistingBrokerAliasTarget>()
    let legacyWithholding = false
    const linkOwner = (key: string): void => {
      const owner = active.get(key)
      if (!owner) return
      owners.add(owner)
      connect(firstByOwner, owner.eventId, index)
    }
    for (const key of keys) {
      connect(firstByKey, key, index)
      const wire = brokerAliasWireKey(key)
      const fee = tx.eventType === 'FEE'
      if (!isCashId(wire) || (!fee && tx.eventType !== 'DIVIDEND_TAX_ADJUSTMENT')) {
        linkOwner(key)
        continue
      }
      connect(cashById, wire, index)
      // Fees may also share an ID with a trade. Only bridge the two cash representations.
      for (const candidate of [wire, brokerAliasStorageKey('FEE', wire)]) {
        const prior = active.get(candidate)
        if (!prior) continue
        const [kind, , currency, , gross, charge, tax] = prior.econKey?.split('|') ?? []
        if (kind !== 'FEE' && kind !== 'DIVIDEND_TAX_ADJUSTMENT') {
          if (candidate === key) linkOwner(key)
          continue
        }
        const same = currency === tx.currency && (Number(charge) + Number(tax) || Number(gross)) === cashCharge(tx)
        legacyWithholding ||= same && !fee && kind === 'FEE'
        owners.add(same ? { ...prior, econKey, withholdingReplay: fee && kind !== 'FEE' } : prior)
        connect(firstByOwner, prior.eventId, index)
      }
    }
    // Legacy bare IDs may identify an owner but never create a new bare alias.
    if (keys.size) linkOwner(brokerAliasStorageKey(tx.eventType, `raw:${tx.externalId.trim()}`))
    return { econKey, keys, owners, legacyWithholding }
  })

  const components = new Map<number, BrokerAliasComponent>()
  const result = rows.map(({ econKey, keys, owners, legacyWithholding }, index) => {
    const id = root(index)
    let component = components.get(id)
    if (!component) {
      component = { aliases: [], econKey, owner: null, legacyWithholding: false, conflict: false }
      components.set(id, component)
    }
    if (component.econKey !== econKey) component.conflict = true
    if (legacyWithholding) component.legacyWithholding = true
    for (const key of keys) {
      if (firstByKey.get(key) === index) component.aliases.push(brokerAliasWireKey(key))
    }
    for (const owner of owners) {
      if (
        owner.pending ||
        (owner.econKey !== null && owner.econKey !== econKey) ||
        (component.owner && component.owner.eventId !== owner.eventId)
      ) {
        component.conflict = true
      }
      component.owner = owner
    }
    return component
  })
  for (const component of components.values()) component.aliases.sort()
  return result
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

  const active = new Map(existingAuthoritativeAliasMap)
  const namespacedPrimaryIds = new Set<string>()
  for (const [key, owner] of active) {
    if (!brokerAliasWireKey(key).startsWith('raw:')) namespacedPrimaryIds.add(owner.primaryExternalTxId)
  }
  for (const rawId of existingActiveExternalIds ?? []) {
    const id = rawId.trim()
    if (isSyntheticBrokerExternalId(id) || namespacedPrimaryIds.has(id)) continue
    const key = `raw:${id}`
    if (!active.has(key)) active.set(key, { eventId: key, primaryExternalTxId: id, econKey: null })
  }
  const rows = foldWithholdingCopies(snapshot.transactions)
  const components = resolveBrokerAliasComponents(rows, active, input.reversedAliases)
  const seenComponents = new Set<BrokerAliasComponent>()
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
    const tx = rows[index]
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

    const component = components[index]
    const isAuthId = component.aliases.length > 0
    const primaryRawId = tx.externalId.trim()
    if (component.conflict) {
      conflictTransactionsCount += 1
      duplicateTransactionsCount += 1
      extraWarnings.push(
        `RECONCILE_REQUIRED: Transaction ${primaryRawId} (${tx.symbol ?? tx.eventType} ${tx.eventDate}) has conflicting amounts for the same broker ID. The whole statement is blocked.`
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
      ? component.owner !== null ||
        seenComponents.has(component) ||
        seenUnlinkedFingerprints.has(tx.contentFingerprint) ||
        seenUnlinkedFingerprints.has(accountBoundFingerprint)
      : seenAllFingerprints.has(tx.contentFingerprint) ||
        seenAllFingerprints.has(accountBoundFingerprint)

    if (isDuplicate) {
      duplicateTransactionsCount += 1
      if (component.owner && !component.owner.withholdingReplay && !seenComponents.has(component)) {
        newAliasCount += component.aliases.filter(
          (key) => !active.has(brokerAliasStorageKey(tx.eventType, key))
        ).length
      }
      if (isAuthId) seenComponents.add(component)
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
        seenComponents.add(component)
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
