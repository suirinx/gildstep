// Deterministic Operation Log v1 Merge Engine (All 14 Conflict Rules, Bucket-Scoped Quarantine,
// Order-Independent Common Baseline, Atomic batchId Staging, 5-State Cursor Gap Handling).

import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import {
  canonicalJsonStringify,
  type ImmutableLedgerOperation
} from '../../../shared/engine/ledger'
import {
  FX_SCALE,
  QTY_SCALE,
  calcGrossMinor,
  convertMinorCurrency,
  mulDivHalfEven,
  parseDecimalToScaledBigIntStrict,
  parseStrictMinorUnits,
  parseStrictScaledPrice,
  toSafeNumber
} from '../../../shared/engine/money'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import { buildInstrumentCanonicalKey, normalizeInstrumentSymbol } from '../../../shared/engine/checkin'
import { sortOperationsDeterministically } from '../../../shared/engine/ordering'
import {
  ACCOUNT_TYPES,
  ASSET_CLASSES,
  CURRENCIES,
  MARKETS,
  isNonInvestmentAssetClass,
  type AccountType,
  type AssetClass,
  type CurrencyCode,
  type Market,
  type PriceUnit
} from '../../../shared/types/domain'
import { META_KEYS } from '../../db/schema'
import type { DeviceRegistry } from './DeviceRegistry'
import type { OperationStore } from './OperationStore'
import { validateIncomingOperation } from './OperationValidator'
import type {
  ConflictBucketType,
  ConflictKind,
  ConflictResolutionDecision,
  IMergeEngine,
  MergeOutcome,
  SyncConflictRecord,
  SyncTransportId
} from './SyncContracts'

const ECONOMIC_OP_TYPES = new Set<string>([
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'DIVIDEND_TAX_ADJUSTMENT',
  'DRIP',
  'FEE',
  'SPLIT',
  'CORPORATE_ACTION',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL',
  'OPENING_POSITION',
  'OPENING_SNAPSHOT',
  'LEGACY_MATCHED',
  'DEPOSIT',
  'WITHDRAW',
  'CONTRIBUTION',
  'REDEMPTION',
  'VALUATION',
  'FUND_SUBSCRIBE_PENDING',
  'FUND_SUBSCRIBE_CONFIRM',
  'REPAYMENT',
  'CALIBRATION',
  'CALIBRATE_SHARES',
  'ADJUSTMENT'
])

/**
 * Detects pending OTC fund subscription/redemption semantics across both explicit op types
 * (`FUND_SUBSCRIBE_PENDING` / `FUND_REDEEM_PENDING`) and BUY/SELL payload flags emitted by
 * mobile or desktop pending-confirmation flows (Round 6 R6-18).
 */
function isPendingOtcConfirmationOp(opType: string, payload: Record<string, unknown>): boolean {
  if (opType === 'FUND_SUBSCRIBE_PENDING' || opType === 'FUND_REDEEM_PENDING') return true
  if (payload.pendingConfirmation === true || payload.isPendingConfirmation === true) return true
  const ps = typeof payload.pendingStatus === 'string' ? payload.pendingStatus.trim().toLowerCase() : ''
  if (ps === 'pending_confirm' || ps === 'pending') return true
  const os = typeof payload.orderStatus === 'string' ? payload.orderStatus.trim().toLowerCase() : ''
  if (os === 'pending_confirm' || os === 'pending') return true
  return false
}

const POSITION_INFLOW_OPS = new Set<string>([
  'BUY',
  'OPENING_POSITION',
  'OPENING_SNAPSHOT',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL',
  'DRIP'
])

const NON_ECONOMIC_FIELDS = ['note', 'memo', 'counterparty', 'category', 'label'] as const

export interface ProjectedAccount {
  accountId: string
  name: string
  currency: string
  defaultTrackingMode: string
  archived: boolean
  archivedByOpId: string | null
}

export interface ProjectedHolding {
  accountId: string
  instrumentId: string
  currency: string
  quantityScaled: bigint
  costBasisMinor: bigint
  realizedPnlMinor: bigint
  quarantined: boolean
}

export interface ProjectedCashBucket {
  accountId: string
  currency: string
  balanceMinor: bigint
  entryOpIds: string[]
  quarantined: boolean
}

export interface ProjectedTransactionState {
  entityId: string
  opId: string
  opType: string
  accountId: string | null
  instrumentId: string | null
  currency: string
  businessDate: string
  payload: Record<string, unknown>
  reversed: boolean
  quarantined: boolean
}

export interface EvaluatedLedgerState {
  orderedOpIds: string[]
  effectiveOpIds: Set<string>
  supersededOpIds: Set<string>
  duplicateEventIdToCanonical: Map<string, string>
  quarantinedOpIds: Set<string>
  quarantinedBuckets: Set<string>
  conflicts: SyncConflictRecord[]
  accounts: Map<string, ProjectedAccount>
  holdingsByBucket: Map<string, ProjectedHolding>
  cashByBucket: Map<string, ProjectedCashBucket>
  transactionsByEntity: Map<string, ProjectedTransactionState>
  tagsByEntity: Map<string, Set<string>>
  watchlistItems: Set<string>
  locksByAccount: Map<string, { lockedThroughDate: string; lockOpId: string }>
}

function deterministicConflictId(
  conflictKind: ConflictKind,
  bucketKey: string,
  opIds: readonly string[]
): string {
  const sorted = [...new Set(opIds)].sort()
  return crypto
    .createHash('sha256')
    .update(`${conflictKind}|${bucketKey}|${sorted.join(',')}`, 'utf8')
    .digest('hex')
    .slice(0, 32)
}

function actorKey(op: Pick<ImmutableLedgerOperation, 'actorId' | 'actorEpoch'>): string {
  return `${op.actorId}:${op.actorEpoch}`
}

function parseOptionalCurrency(payload: Record<string, unknown>): CurrencyCode {
  const c = typeof payload.currency === 'string' ? payload.currency.toUpperCase() : 'CNY'
  return c as CurrencyCode
}

function parseQtyScaled(payload: Record<string, unknown>): bigint {
  const raw = payload.quantity ?? payload.quantityDelta
  if (raw === undefined || raw === null || raw === '') return 0n
  if (typeof raw === 'string') {
    const neg = raw.trim().startsWith('-')
    const abs = parseDecimalToScaledBigIntStrict(neg ? raw.trim().slice(1) : raw.trim(), 8, 'quantity')
    return neg ? -abs : abs
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) {
    return BigInt(raw)
  }
  return 0n
}

function parseMinor(payload: Record<string, unknown>, field: string, currency: CurrencyCode): bigint {
  const raw = payload[field]
  if (raw === undefined || raw === null || raw === '') return 0n
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    const neg = trimmed.startsWith('-')
    const abs = BigInt(parseStrictMinorUnits(neg ? trimmed.slice(1) : trimmed, currency))
    return neg ? -abs : abs
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) {
    return BigInt(raw)
  }
  return 0n
}

function parseUnitPriceScaled(payload: Record<string, unknown>): bigint {
  const raw = payload.unitPrice
  if (raw === undefined || raw === null || raw === '') return 0n
  if (typeof raw === 'string') {
    return BigInt(parseStrictScaledPrice(raw))
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) {
    return BigInt(raw)
  }
  return 0n
}

function getPayloadAccountId(op: ImmutableLedgerOperation): string | null {
  if (typeof op.payload.accountId === 'string' && op.payload.accountId.length > 0) {
    return op.payload.accountId
  }
  if (op.entityType === 'account') return op.entityId
  return null
}

function getPayloadInstrumentId(op: ImmutableLedgerOperation): string | null {
  if (
    typeof op.payload.instrumentIdentityKey === 'string' &&
    op.payload.instrumentIdentityKey.length > 0
  ) {
    return op.payload.instrumentIdentityKey
  }
  if (typeof op.payload.instrumentId === 'string' && op.payload.instrumentId.length > 0) {
    return op.payload.instrumentId
  }
  if (typeof op.payload.assetId === 'string' && op.payload.assetId.length > 0) {
    return op.payload.assetId
  }
  if (typeof op.payload.symbol === 'string' && op.payload.symbol.length > 0) {
    return op.payload.symbol
  }
  return null
}

function getBrokerOrderKey(op: ImmutableLedgerOperation): string | null {
  const brokerOrderId = op.payload.brokerOrderId ?? op.payload.externalTxId
  if (typeof brokerOrderId !== 'string' || brokerOrderId.trim().length === 0) return null
  const inst = typeof op.payload.institutionCode === 'string' ? op.payload.institutionCode.trim() : ''
  const extAcc =
    typeof op.payload.externalAccountRef === 'string' ? op.payload.externalAccountRef.trim() : ''
  return `${inst}|${extAcc}|${brokerOrderId.trim()}`
}

function canonicalEconomicFingerprint(op: ImmutableLedgerOperation): string {
  const p = op.payload
  return canonicalJsonStringify({
    opType: op.opType,
    accountId: getPayloadAccountId(op),
    instrumentId: getPayloadInstrumentId(op),
    businessDate: op.businessDate,
    quantity: p.quantity ?? null,
    unitPrice: p.unitPrice ?? null,
    grossAmount: p.grossAmount ?? null,
    fee: p.fee ?? '0',
    tax: p.tax ?? '0',
    currency: parseOptionalCurrency(p)
  })
}

function canonicalResolutionKey(decision: {
  action: string
  winningOpIds?: readonly string[]
}): string {
  return canonicalJsonStringify({
    action: decision.action,
    winningOpIds: [...(decision.winningOpIds ?? [])].sort()
  })
}

/**
 * Computes transitive causal observation vectors for every operation in O(N * A) time.
 * `causallyPrecedes(a, b)` is O(1) using these vectors.
 */
function buildCausalObservationVectors(
  ops: readonly ImmutableLedgerOperation[]
): Map<string, Map<string, number>> {
  const byActorSeq = new Map<string, ImmutableLedgerOperation>()
  for (const op of ops) {
    byActorSeq.set(`${actorKey(op)}#${op.actorSequence}`, op)
  }

  // Topological order by causal edges (within actor chain + explicit dependencies)
  const inDegree = new Map<string, number>()
  const adj = new Map<string, string[]>()
  const byId = new Map<string, ImmutableLedgerOperation>()

  for (const op of ops) {
    byId.set(op.operationId, op)
    inDegree.set(op.operationId, 0)
    adj.set(op.operationId, [])
  }

  const addEdge = (fromId: string, toId: string): void => {
    if (fromId === toId) return
    adj.get(fromId)!.push(toId)
    inDegree.set(toId, (inDegree.get(toId) ?? 0) + 1)
  }

  for (const op of ops) {
    if (op.actorSequence > 1) {
      const prev = byActorSeq.get(`${actorKey(op)}#${op.actorSequence - 1}`)
      if (prev) addEdge(prev.operationId, op.operationId)
    }
    for (const [depActor, depSeq] of Object.entries(op.dependencies ?? {})) {
      if (depSeq <= 0) continue
      const depOp = byActorSeq.get(`${depActor}#${depSeq}`)
      if (depOp) addEdge(depOp.operationId, op.operationId)
    }
  }

  const queue: string[] = []
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id)
  }
  queue.sort()

  const topo: ImmutableLedgerOperation[] = []
  const visited = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    topo.push(byId.get(id)!)
    for (const nextId of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1
      inDegree.set(nextId, nextDeg)
      if (nextDeg === 0) queue.push(nextId)
    }
  }
  // Append any remaining ops deterministically (e.g. partial history)
  for (const op of ops) {
    if (!visited.has(op.operationId)) topo.push(op)
  }

  const observed = new Map<string, Map<string, number>>()
  for (const op of topo) {
    const vec = new Map<string, number>()
    const mergeVec = (src?: Map<string, number>): void => {
      if (!src) return
      for (const [k, v] of src.entries()) {
        if ((vec.get(k) ?? 0) < v) vec.set(k, v)
      }
    }
    // Own predecessor in actor chain
    if (op.actorSequence > 1) {
      const prev = byActorSeq.get(`${actorKey(op)}#${op.actorSequence - 1}`)
      if (prev) mergeVec(observed.get(prev.operationId))
    }
    // Explicit dependencies
    for (const [depActor, depSeq] of Object.entries(op.dependencies ?? {})) {
      if (depSeq <= 0) continue
      if ((vec.get(depActor) ?? 0) < depSeq) vec.set(depActor, depSeq)
      const depOp = byActorSeq.get(`${depActor}#${depSeq}`)
      if (depOp) mergeVec(observed.get(depOp.operationId))
    }
    // Self
    const selfK = actorKey(op)
    if ((vec.get(selfK) ?? 0) < op.actorSequence) {
      vec.set(selfK, op.actorSequence)
    }
    observed.set(op.operationId, vec)
  }
  return observed
}

function causallyPrecedes(
  a: ImmutableLedgerOperation,
  b: ImmutableLedgerOperation,
  observed: ReadonlyMap<string, ReadonlyMap<string, number>>
): boolean {
  if (a.operationId === b.operationId) return false
  const vecB = observed.get(b.operationId)
  if (!vecB) return false
  return (vecB.get(actorKey(a)) ?? 0) >= a.actorSequence
}

function findMaximalOps(
  ops: readonly ImmutableLedgerOperation[],
  observed: ReadonlyMap<string, ReadonlyMap<string, number>>
): ImmutableLedgerOperation[] {
  return ops.filter((candidate) => !ops.some((other) => causallyPrecedes(candidate, other, observed)))
}

/**
 * Pure, 100% deterministic, order-independent Operation Log v1 evaluator.
 * Implements all 14 conflict/concurrency rules, bucket-scoped quarantine, common baseline rollback,
 * CRDT OR-Set tags & watchlist, HLC LWW non-core edits, BigInt WAC cost basis, and CONFLICT_RESOLVE convergence.
 */
export function evaluateOperationLogState(
  rawOps: readonly ImmutableLedgerOperation[],
  options?: {
    previouslyAppliedOpIds?: ReadonlySet<string>
    existingSecurityOrProtocolConflicts?: readonly SyncConflictRecord[]
    nowIso?: string
  }
): EvaluatedLedgerState {
  const nowIso = options?.nowIso ?? '1970-01-01T00:00:00.000Z'
  const prevApplied = options?.previouslyAppliedOpIds ?? new Set<string>()

  // Deduplicate by operationId deterministically (Rule #2); detect hash tampering (Rule #14)
  const dedupMap = new Map<string, ImmutableLedgerOperation>()
  const conflicts: SyncConflictRecord[] = [...(options?.existingSecurityOrProtocolConflicts ?? [])]
  const quarantinedBuckets = new Set<string>()
  const quarantinedOpIds = new Set<string>()
  const supersededOpIds = new Set<string>()

  for (const c of conflicts) {
    if (c.status !== 'resolved') {
      quarantinedBuckets.add(c.bucketKey)
      for (const id of c.conflictingOpIds) quarantinedOpIds.add(id)
    }
  }

  for (const op of rawOps) {
    const existing = dedupMap.get(op.operationId)
    if (existing) {
      if (existing.operationHash !== op.operationHash) {
        const bucketKey = `security:${op.operationId}`
        const conflictId = deterministicConflictId('operation_hash_tampering', bucketKey, [
          op.operationId
        ])
        quarantinedBuckets.add(bucketKey)
        quarantinedOpIds.add(op.operationId)
        conflicts.push({
          conflictId,
          conflictKind: 'operation_hash_tampering',
          bucketType: 'security',
          bucketKey,
          entityType: op.entityType,
          entityId: op.entityId,
          accountId: getPayloadAccountId(op),
          instrumentId: getPayloadInstrumentId(op),
          currency: parseOptionalCurrency(op.payload),
          baselineOpId: null,
          conflictingOpIds: [op.operationId],
          details: { reason: 'Conflicting operationHash for identical operationId' },
          localCommittedImpacted: prevApplied.has(op.operationId),
          status: 'open',
          resolutionOpId: null,
          resolvedDecision: null,
          detectedAt: nowIso,
          resolvedAt: null
        })
      }
      continue
    }
    dedupMap.set(op.operationId, op)
  }

  const allOps = [...dedupMap.values()]
  const observed = buildCausalObservationVectors(allOps)
  const orderedOps = sortOperationsDeterministically(allOps)
  const orderedOpIds = orderedOps.map((o) => o.operationId)

  // --- Step A: Index CONFLICT_RESOLVE decisions (including divergent resolution escalation!) ---
  const resolveOpsByConflictId = new Map<string, ImmutableLedgerOperation[]>()
  for (const op of orderedOps) {
    if (op.opType === 'CONFLICT_RESOLVE') {
      const targetConflictId =
        typeof op.payload.conflictId === 'string' ? op.payload.conflictId : op.entityId
      const list = resolveOpsByConflictId.get(targetConflictId) ?? []
      list.push(op)
      resolveOpsByConflictId.set(targetConflictId, list)
    }
  }

  interface ResolvedConflictOutcome {
    status: 'resolved' | 'escalated'
    resolutionOpId: string | null
    decision: ConflictResolutionDecision | null
    divergentOps?: ImmutableLedgerOperation[]
  }

  const resolvedDecisions = new Map<string, ResolvedConflictOutcome>()
  for (const [conflictId, resOps] of resolveOpsByConflictId.entries()) {
    const maximal = findMaximalOps(resOps, observed)
    const distinctDecisions = new Map<
      string,
      { op: ImmutableLedgerOperation; decision: ConflictResolutionDecision }
    >()
    for (const op of maximal) {
      const action = String(op.payload.action ?? 'keep_specific_ops') as ConflictResolutionDecision['action']
      const winningOpIds = Array.isArray(op.payload.winningOpIds)
        ? op.payload.winningOpIds.map(String).sort()
        : undefined
      const decision: ConflictResolutionDecision = {
        conflictId,
        action,
        ...(winningOpIds ? { winningOpIds } : {}),
        note: typeof op.payload.note === 'string' ? op.payload.note : null
      }
      const key = canonicalResolutionKey(decision)
      const prev = distinctDecisions.get(key)
      if (!prev || op.operationHash < prev.op.operationHash) {
        distinctDecisions.set(key, { op, decision })
      }
    }

    if (distinctDecisions.size === 1) {
      const chosen = [...distinctDecisions.values()][0]
      resolvedDecisions.set(conflictId, {
        status: 'resolved',
        resolutionOpId: chosen.op.operationId,
        decision: chosen.decision
      })
    } else if (distinctDecisions.size > 1) {
      resolvedDecisions.set(conflictId, {
        status: 'escalated',
        resolutionOpId: null,
        decision: null,
        divergentOps: maximal
      })
    }
  }

  const registerConflict = (input: {
    conflictKind: ConflictKind
    bucketType: ConflictBucketType
    bucketKey: string
    entityType: string | null
    entityId: string | null
    accountId: string | null
    instrumentId: string | null
    currency: string | null
    baselineOpId: string | null
    conflictingOpIds: string[]
    details: Record<string, unknown>
  }): { resolved: boolean; decision: ConflictResolutionDecision | null; conflictId: string } => {
    const sortedIds = [...new Set(input.conflictingOpIds)].sort()
    const conflictId = deterministicConflictId(input.conflictKind, input.bucketKey, sortedIds)
    const resolution = resolvedDecisions.get(conflictId)
    const localImpacted = sortedIds.some((id) => prevApplied.has(id))

    if (resolution?.status === 'resolved' && resolution.decision) {
      conflicts.push({
        conflictId,
        conflictKind: input.conflictKind,
        bucketType: input.bucketType,
        bucketKey: input.bucketKey,
        entityType: input.entityType,
        entityId: input.entityId,
        accountId: input.accountId,
        instrumentId: input.instrumentId,
        currency: input.currency,
        baselineOpId: input.baselineOpId,
        conflictingOpIds: sortedIds,
        details: input.details,
        localCommittedImpacted: localImpacted,
        status: 'resolved',
        resolutionOpId: resolution.resolutionOpId,
        resolvedDecision: resolution.decision as unknown as Record<string, unknown>,
        detectedAt: nowIso,
        resolvedAt: nowIso
      })
      return { resolved: true, decision: resolution.decision, conflictId }
    }

    if (resolution?.status === 'escalated') {
      quarantinedBuckets.add(input.bucketKey)
      for (const id of sortedIds) quarantinedOpIds.add(id)
      conflicts.push({
        conflictId,
        conflictKind: 'divergent_conflict_resolution',
        bucketType: input.bucketType,
        bucketKey: input.bucketKey,
        entityType: input.entityType,
        entityId: input.entityId,
        accountId: input.accountId,
        instrumentId: input.instrumentId,
        currency: input.currency,
        baselineOpId: input.baselineOpId,
        conflictingOpIds: [
          ...sortedIds,
          ...(resolution.divergentOps ?? []).map((o) => o.operationId)
        ].sort(),
        details: {
          ...input.details,
          originalConflictKind: input.conflictKind,
          divergentResolutions: (resolution.divergentOps ?? []).map((o) => o.payload)
        },
        localCommittedImpacted: localImpacted,
        status: 'escalated',
        resolutionOpId: null,
        resolvedDecision: null,
        detectedAt: nowIso,
        resolvedAt: null
      })
      return { resolved: false, decision: null, conflictId }
    }

    quarantinedBuckets.add(input.bucketKey)
    for (const id of sortedIds) quarantinedOpIds.add(id)
    conflicts.push({
      conflictId,
      conflictKind: input.conflictKind,
      bucketType: input.bucketType,
      bucketKey: input.bucketKey,
      entityType: input.entityType,
      entityId: input.entityId,
      accountId: input.accountId,
      instrumentId: input.instrumentId,
      currency: input.currency,
      baselineOpId: input.baselineOpId,
      conflictingOpIds: sortedIds,
      details: input.details,
      localCommittedImpacted: localImpacted,
      status: 'open',
      resolutionOpId: null,
      resolvedDecision: null,
      detectedAt: nowIso,
      resolvedAt: null
    })
    return { resolved: false, decision: null, conflictId }
  }

  // --- Step B: Accounts & Reconciliation Locks ---
  const accounts = new Map<string, ProjectedAccount>()
  const archiveOpsByAccount = new Map<string, ImmutableLedgerOperation[]>()
  const lockSetOpsByAccount = new Map<string, ImmutableLedgerOperation[]>()
  const lockReleaseOpsByAccount = new Map<string, ImmutableLedgerOperation[]>()

  for (const op of orderedOps) {
    if (op.opType === 'ACCOUNT_CREATE' || op.opType === 'ACCOUNT_UPDATE') {
      const accId = getPayloadAccountId(op) ?? op.entityId
      const prev = accounts.get(accId)
      accounts.set(accId, {
        accountId: accId,
        name:
          typeof op.payload.name === 'string'
            ? op.payload.name
            : (prev?.name ?? accId),
        currency: parseOptionalCurrency(op.payload),
        defaultTrackingMode:
          typeof op.payload.defaultTrackingMode === 'string'
            ? op.payload.defaultTrackingMode
            : (prev?.defaultTrackingMode ?? 'transactions_full'),
        archived:
          typeof op.payload.archived === 'boolean'
            ? op.payload.archived
            : (prev?.archived ?? false),
        archivedByOpId: prev?.archivedByOpId ?? null
      })
    } else if (op.opType === 'ACCOUNT_ARCHIVE') {
      const accId = getPayloadAccountId(op) ?? op.entityId
      const list = archiveOpsByAccount.get(accId) ?? []
      list.push(op)
      archiveOpsByAccount.set(accId, list)
      const prev = accounts.get(accId)
      accounts.set(accId, {
        accountId: accId,
        name: prev?.name ?? accId,
        currency: prev?.currency ?? parseOptionalCurrency(op.payload),
        defaultTrackingMode: prev?.defaultTrackingMode ?? 'transactions_full',
        archived: true,
        archivedByOpId: op.operationId
      })
    } else if (op.opType === 'RECONCILIATION_LOCK_SET') {
      const accId = getPayloadAccountId(op) ?? op.entityId
      const list = lockSetOpsByAccount.get(accId) ?? []
      list.push(op)
      lockSetOpsByAccount.set(accId, list)
    } else if (op.opType === 'RECONCILIATION_LOCK_RELEASE') {
      const accId = getPayloadAccountId(op) ?? op.entityId
      const list = lockReleaseOpsByAccount.get(accId) ?? []
      list.push(op)
      lockReleaseOpsByAccount.set(accId, list)
    }
  }

  const locksByAccount = new Map<string, { lockedThroughDate: string; lockOpId: string; lockOp: ImmutableLedgerOperation }>()
  for (const [accId, setOps] of lockSetOpsByAccount.entries()) {
    const releaseOps = lockReleaseOpsByAccount.get(accId) ?? []
    const activeLocks = setOps.filter(
      (lockOp) => !releaseOps.some((rel) => causallyPrecedes(lockOp, rel, observed))
    )
    if (activeLocks.length > 0) {
      activeLocks.sort((a, b) => {
        const dateA = String(a.payload.lockedThroughDate ?? '')
        const dateB = String(b.payload.lockedThroughDate ?? '')
        if (dateA !== dateB) return dateB.localeCompare(dateA)
        return a.operationHash.localeCompare(b.operationHash)
      })
      const active = activeLocks[0]
      locksByAccount.set(accId, {
        lockedThroughDate: String(active.payload.lockedThroughDate ?? active.businessDate),
        lockOpId: active.operationId,
        lockOp: active
      })
    }
  }

  // --- Step C: CRDT OR-Set Tags & Watchlist (Rules #5 & #11) ---
  const tagsByEntity = new Map<string, Set<string>>()
  const tagAddOps = orderedOps.filter((o) => o.opType === 'TAG_ADD')
  const tagRemoveOps = orderedOps.filter((o) => o.opType === 'TAG_REMOVE')

  for (const addOp of tagAddOps) {
    const targetKey = `${String(addOp.payload.entityType ?? addOp.entityType)}:${String(addOp.payload.entityId ?? addOp.entityId)}`
    const tagId = String(addOp.payload.tagId ?? addOp.payload.tagName ?? '')
    if (!tagId) continue
    const removed = tagRemoveOps.some((rem) => {
      const remTargetKey = `${String(rem.payload.entityType ?? rem.entityType)}:${String(rem.payload.entityId ?? rem.entityId)}`
      const remTagId = String(rem.payload.tagId ?? rem.payload.tagName ?? '')
      if (remTargetKey !== targetKey || remTagId !== tagId) return false
      const explicitObserved = Array.isArray(rem.payload.observedAddOpIds)
        ? (rem.payload.observedAddOpIds as unknown[]).map(String)
        : []
      return (
        explicitObserved.includes(addOp.operationId) ||
        causallyPrecedes(addOp, rem, observed)
      )
    })
    if (!removed) {
      let set = tagsByEntity.get(targetKey)
      if (!set) {
        set = new Set<string>()
        tagsByEntity.set(targetKey, set)
      }
      set.add(tagId)
    }
  }

  const watchlistItems = new Set<string>()
  const wlAddOps = orderedOps.filter((o) => o.opType === 'WATCHLIST_ADD')
  const wlRemoveOps = orderedOps.filter((o) => o.opType === 'WATCHLIST_REMOVE')
  for (const addOp of wlAddOps) {
    const itemKey = String(addOp.payload.symbol ?? addOp.entityId)
    const removed = wlRemoveOps.some((rem) => {
      const remKey = String(rem.payload.symbol ?? rem.entityId)
      if (remKey !== itemKey) return false
      const explicitObserved = Array.isArray(rem.payload.observedAddOpIds)
        ? (rem.payload.observedAddOpIds as unknown[]).map(String)
        : []
      return (
        explicitObserved.includes(addOp.operationId) ||
        causallyPrecedes(addOp, rem, observed)
      )
    })
    if (!removed) watchlistItems.add(itemKey)
  }

  // --- Step D: Broker Order Deduplication & Mismatch (Rules #3 & #4) ---
  const duplicateEventIdToCanonical = new Map<string, string>()
  const opsByBrokerKey = new Map<string, ImmutableLedgerOperation[]>()
  for (const op of orderedOps) {
    if (!ECONOMIC_OP_TYPES.has(op.opType)) continue
    const bk = getBrokerOrderKey(op)
    if (!bk) continue
    const list = opsByBrokerKey.get(bk) ?? []
    list.push(op)
    opsByBrokerKey.set(bk, list)
  }

  for (const [brokerKey, group] of opsByBrokerKey.entries()) {
    if (group.length < 2) continue
    const fingerprints = new Set(group.map(canonicalEconomicFingerprint))
    if (fingerprints.size === 1) {
      // Rule #3: Same broker order ID with identical economic content -> coalesce to single fact
      const sortedByHash = [...group].sort((a, b) => a.operationHash.localeCompare(b.operationHash))
      const winner = sortedByHash[0]
      for (let i = 1; i < sortedByHash.length; i++) {
        supersededOpIds.add(sortedByHash[i].operationId)
        if (sortedByHash[i].entityId && winner.entityId && sortedByHash[i].entityId !== winner.entityId) {
          duplicateEventIdToCanonical.set(sortedByHash[i].entityId, winner.entityId)
        }
      }
    } else {
      // Rule #4: Contradictory economic content for same brokerOrderId -> conflict!
      const first = group[0]
      const accId = getPayloadAccountId(first)
      const instId = getPayloadInstrumentId(first)
      const bucketType: ConflictBucketType = instId && accId ? 'position' : 'entity'
      const bucketKey =
        instId && accId ? `position:${accId}:${instId}` : `entity:broker:${brokerKey}`
      const res = registerConflict({
        conflictKind: 'broker_order_mismatch',
        bucketType,
        bucketKey,
        entityType: first.entityType,
        entityId: first.entityId,
        accountId: accId,
        instrumentId: instId,
        currency: parseOptionalCurrency(first.payload),
        baselineOpId: null,
        conflictingOpIds: group.map((o) => o.operationId),
        details: {
          brokerOrderKey: brokerKey,
          candidates: group.map((o) => ({
            operationId: o.operationId,
            quantity: o.payload.quantity,
            unitPrice: o.payload.unitPrice,
            grossAmount: o.payload.grossAmount,
            currency: o.payload.currency
          }))
        }
      })
      if (res.resolved && res.decision) {
        const winners = new Set(res.decision.winningOpIds ?? [])
        const winningOps = group.filter((o) => winners.has(o.operationId))
        const singleWinnerEntityId = winningOps.length === 1 ? winningOps[0].entityId : null
        for (const o of group) {
          if (res.decision.action !== 'keep_both' && !winners.has(o.operationId)) {
            supersededOpIds.add(o.operationId)
            if (singleWinnerEntityId && o.entityId && o.entityId !== singleWinnerEntityId) {
              duplicateEventIdToCanonical.set(o.entityId, singleWinnerEntityId)
            }
          }
        }
      }
    }
  }

  const resolveCanonicalEntityId = (rawId: string): string => {
    let cur = rawId
    const visited = new Set<string>()
    while (duplicateEventIdToCanonical.has(cur) && !visited.has(cur)) {
      visited.add(cur)
      cur = duplicateEventIdToCanonical.get(cur)!
    }
    return cur
  }

  // --- Step E: Per-Entity Edits & Reversals (Rules #5, #6, #7, #8) ---
  const baseEconomicOpByEntity = new Map<string, ImmutableLedgerOperation>()
  const economicEditsByEntity = new Map<string, ImmutableLedgerOperation[]>()
  const nonEconomicEditsByEntity = new Map<string, ImmutableLedgerOperation[]>()
  const reversalsByEntity = new Map<string, ImmutableLedgerOperation[]>()

  for (const op of orderedOps) {
    if (supersededOpIds.has(op.operationId) || quarantinedOpIds.has(op.operationId)) continue
    if (ECONOMIC_OP_TYPES.has(op.opType)) {
      const entityKey =
        op.opType === 'TRANSFER_INTERNAL' &&
        op.batchId != null &&
        op.batchIndex != null &&
        baseEconomicOpByEntity.has(op.entityId)
          ? `${op.entityId}#${op.batchIndex}`
          : op.entityId
      if (!baseEconomicOpByEntity.has(entityKey)) {
        baseEconomicOpByEntity.set(entityKey, op)
      }
    } else if (op.opType === 'EDIT_ECONOMIC') {
      const targetId = resolveCanonicalEntityId(String(op.payload.targetEntityId ?? op.entityId))
      const list = economicEditsByEntity.get(targetId) ?? []
      list.push(op)
      economicEditsByEntity.set(targetId, list)
    } else if (op.opType === 'EDIT_NON_ECONOMIC') {
      const targetId = resolveCanonicalEntityId(String(op.payload.targetEntityId ?? op.entityId))
      const list = nonEconomicEditsByEntity.get(targetId) ?? []
      list.push(op)
      nonEconomicEditsByEntity.set(targetId, list)
    } else if (op.opType === 'REVERSAL') {
      const targetId = resolveCanonicalEntityId(
        String(
          op.payload.reversesEventId ??
            op.payload.reversesEntityId ??
            op.payload.targetEntityId ??
            op.entityId
        )
      )
      const list = reversalsByEntity.get(targetId) ?? []
      list.push(op)
      reversalsByEntity.set(targetId, list)
    }
  }

  const transactionsByEntity = new Map<string, ProjectedTransactionState>()
  const activeEconomicOps: Array<{
    baseOp: ImmutableLedgerOperation
    effectiveOp: ImmutableLedgerOperation
    effectivePayload: Record<string, unknown>
    effectiveBusinessDate: string
  }> = []

  for (const [entityId, baseOp] of baseEconomicOpByEntity.entries()) {
    const econEdits = economicEditsByEntity.get(entityId) ?? []
    const nonEconEdits = nonEconomicEditsByEntity.get(entityId) ?? []
    const reversals = reversalsByEntity.get(entityId) ?? []
    const accId = getPayloadAccountId(baseOp)
    const instId = getPayloadInstrumentId(baseOp)
    const currency = parseOptionalCurrency(baseOp.payload)

    // Rule #10: Archived account write check
    const archiveOps = accId ? (archiveOpsByAccount.get(accId) ?? []) : []
    if (archiveOps.length > 0) {
      // Conflict if account is archived (concurrent archive + trade, or write into archived account)
      const bucketKey = `account:${accId}`
      const res = registerConflict({
        conflictKind: 'archived_account_write',
        bucketType: 'account',
        bucketKey,
        entityType: baseOp.entityType,
        entityId,
        accountId: accId,
        instrumentId: instId,
        currency,
        baselineOpId: null,
        conflictingOpIds: [baseOp.operationId, ...archiveOps.map((o) => o.operationId)],
        details: {
          accountId: accId,
          tradeOperationId: baseOp.operationId
        }
      })
      if (!res.resolved) {
        transactionsByEntity.set(entityId, {
          entityId,
          opId: baseOp.operationId,
          opType: baseOp.opType,
          accountId: accId,
          instrumentId: instId,
          currency,
          businessDate: baseOp.businessDate,
          payload: { ...baseOp.payload },
          reversed: false,
          quarantined: true
        })
        continue
      }
      if (
        res.decision &&
        res.decision.action === 'keep_specific_ops' &&
        !(res.decision.winningOpIds ?? []).includes(baseOp.operationId)
      ) {
        supersededOpIds.add(baseOp.operationId)
        continue
      }
    }

    // Rule #12: Reconciliation lock violation check
    const activeLock = accId ? locksByAccount.get(accId) : undefined
    if (
      activeLock &&
      baseOp.businessDate <= activeLock.lockedThroughDate &&
      !causallyPrecedes(baseOp, activeLock.lockOp, observed)
    ) {
      const bucketKey = `reconciliation_lock:${accId}`
      const res = registerConflict({
        conflictKind: 'reconciliation_lock_violation',
        bucketType: 'reconciliation_lock',
        bucketKey,
        entityType: baseOp.entityType,
        entityId,
        accountId: accId,
        instrumentId: instId,
        currency,
        baselineOpId: activeLock.lockOpId,
        conflictingOpIds: [baseOp.operationId, activeLock.lockOpId],
        details: {
          accountId: accId,
          businessDate: baseOp.businessDate,
          lockedThroughDate: activeLock.lockedThroughDate
        }
      })
      if (!res.resolved || res.decision?.action !== 'unlock_and_apply') {
        if (res.resolved && res.decision?.action === 'dismiss_quarantine') {
          supersededOpIds.add(baseOp.operationId)
        }
        transactionsByEntity.set(entityId, {
          entityId,
          opId: baseOp.operationId,
          opType: baseOp.opType,
          accountId: accId,
          instrumentId: instId,
          currency,
          businessDate: baseOp.businessDate,
          payload: { ...baseOp.payload },
          reversed: false,
          quarantined: !res.resolved
        })
        continue
      }
    }

    // Rule #7: Edit vs Reversal conflict check (concurrent edit & reversal on same entity)
    const allEdits = [...econEdits, ...nonEconEdits]
    const concurrentEditVsReversalPairs: ImmutableLedgerOperation[] = []
    for (const editOp of allEdits) {
      for (const revOp of reversals) {
        if (
          !causallyPrecedes(editOp, revOp, observed) &&
          !causallyPrecedes(revOp, editOp, observed)
        ) {
          concurrentEditVsReversalPairs.push(editOp, revOp)
        }
      }
    }

    let skipReversal = false
    let skipEconEdits = false
    let forcedWinningOpIds: Set<string> | null = null

    if (concurrentEditVsReversalPairs.length > 0) {
      const uniqueConflicting = [
        ...new Map(concurrentEditVsReversalPairs.map((o) => [o.operationId, o])).values()
      ]
      const bucketKey = `entity:${entityId}`
      const res = registerConflict({
        conflictKind: 'edit_vs_reversal',
        bucketType: 'entity',
        bucketKey,
        entityType: baseOp.entityType,
        entityId,
        accountId: accId,
        instrumentId: instId,
        currency,
        baselineOpId: baseOp.operationId,
        conflictingOpIds: uniqueConflicting.map((o) => o.operationId),
        details: {
          editOpIds: allEdits.map((o) => o.operationId),
          reversalOpIds: reversals.map((o) => o.operationId)
        }
      })
      if (!res.resolved) {
        // Order-independent common baseline: keep baseOp, quarantine conflicting edits & reversals
        skipReversal = true
        skipEconEdits = true
      } else if (res.decision) {
        forcedWinningOpIds = new Set(res.decision.winningOpIds ?? [])
        for (const o of uniqueConflicting) {
          if (!forcedWinningOpIds.has(o.operationId)) {
            supersededOpIds.add(o.operationId)
          }
        }
      }
    }

    // Rule #8: Reversals (idempotent — even if N devices reverse concurrently, takes effect strictly ONCE!)
    const activeReversals = skipReversal
      ? []
      : reversals.filter((r) => !supersededOpIds.has(r.operationId) && !quarantinedOpIds.has(r.operationId))

    if (activeReversals.length > 0) {
      const sortedRev = [...activeReversals].sort((a, b) =>
        a.operationHash.localeCompare(b.operationHash)
      )
      for (let i = 1; i < sortedRev.length; i++) {
        supersededOpIds.add(sortedRev[i].operationId)
      }
      transactionsByEntity.set(entityId, {
        entityId,
        opId: baseOp.operationId,
        opType: baseOp.opType,
        accountId: accId,
        instrumentId: instId,
        currency,
        businessDate: baseOp.businessDate,
        payload: { ...baseOp.payload },
        reversed: true,
        quarantined: false
      })
      continue
    }

    // Rule #6: Concurrent economic edits
    let effectivePayload: Record<string, unknown> = { ...baseOp.payload }
    let effectiveBusinessDate = baseOp.businessDate
    let effectiveOp = baseOp
    let entityQuarantined = skipEconEdits

    const activeEconEdits = skipEconEdits
      ? []
      : econEdits.filter((e) => !supersededOpIds.has(e.operationId) && !quarantinedOpIds.has(e.operationId))

    if (activeEconEdits.length > 0) {
      const maximalEcon = findMaximalOps(activeEconEdits, observed)
      if (maximalEcon.length === 1) {
        const win = maximalEcon[0]
        effectivePayload = { ...effectivePayload, ...win.payload }
        if (typeof win.payload.businessDate === 'string') {
          effectiveBusinessDate = win.payload.businessDate
        }
        effectiveOp = win
      } else if (maximalEcon.length >= 2) {
        const bucketKey = `entity:${entityId}`
        const res = registerConflict({
          conflictKind: 'concurrent_economic_edit',
          bucketType: 'entity',
          bucketKey,
          entityType: baseOp.entityType,
          entityId,
          accountId: accId,
          instrumentId: instId,
          currency,
          baselineOpId: baseOp.operationId,
          conflictingOpIds: maximalEcon.map((o) => o.operationId),
          details: {
            baselinePayload: baseOp.payload,
            conflictingEdits: maximalEcon.map((o) => ({
              operationId: o.operationId,
              payload: o.payload
            }))
          }
        })
        if (!res.resolved) {
          // Roll back to order-independent common baseline (baseOp)!
          entityQuarantined = true
        } else if (res.decision) {
          const winners = new Set(res.decision.winningOpIds ?? [])
          const chosen =
            maximalEcon.find((o) => winners.has(o.operationId)) ??
            [...maximalEcon].sort((a, b) => a.operationHash.localeCompare(b.operationHash))[0]
          for (const o of maximalEcon) {
            if (o.operationId !== chosen.operationId) supersededOpIds.add(o.operationId)
          }
          effectivePayload = { ...effectivePayload, ...chosen.payload }
          if (typeof chosen.payload.businessDate === 'string') {
            effectiveBusinessDate = chosen.payload.businessDate
          }
          effectiveOp = chosen
        }
      }
    }

    // Rule #5: Disjoint/non-core field edits merge via field-level HLC LWW (zero conflict!)
    const activeNonEcon = nonEconEdits.filter(
      (e) => !supersededOpIds.has(e.operationId) && !quarantinedOpIds.has(e.operationId)
    )
    if (activeNonEcon.length > 0) {
      const sortedLww = [...activeNonEcon].sort((a, b) => {
        if (a.hlc !== b.hlc) return a.hlc < b.hlc ? -1 : 1
        return a.operationHash < b.operationHash ? -1 : 1
      })
      for (const ne of sortedLww) {
        for (const field of NON_ECONOMIC_FIELDS) {
          if (ne.payload[field] !== undefined) {
            effectivePayload[field] = ne.payload[field]
          }
        }
      }
    }

    transactionsByEntity.set(entityId, {
      entityId,
      opId: baseOp.operationId,
      opType: baseOp.opType,
      accountId: accId,
      instrumentId: instId,
      currency,
      businessDate: effectiveBusinessDate,
      payload: effectivePayload,
      reversed: false,
      quarantined: entityQuarantined
    })

    activeEconomicOps.push({
      baseOp,
      effectiveOp,
      effectivePayload,
      effectiveBusinessDate
    })
  }

  // --- Step F: Deterministic Position Bucket Replay & Concurrent Oversell Detection (Rule #9) ---
  // Group active position-affecting operations by bucket `(accountId, instrumentId)` so that
  // an oversell in stock A NEVER freezes stock B or any unrelated account!
  const holdingsByBucket = new Map<string, ProjectedHolding>()
  const opsByPositionBucket = new Map<string, typeof activeEconomicOps>()
  const oversellQuarantinedOpIds = new Set<string>()

  for (const item of activeEconomicOps) {
    const accId = getPayloadAccountId(item.baseOp)
    const instId = getPayloadInstrumentId(item.baseOp)
    if (!accId || !instId) continue
    const opType = item.baseOp.opType
    if (
      !POSITION_INFLOW_OPS.has(opType) &&
      opType !== 'SELL' &&
      opType !== 'SPLIT' &&
      opType !== 'CORPORATE_ACTION'
    ) {
      continue
    }
    const bKey = `position:${accId}:${instId}`
    const list = opsByPositionBucket.get(bKey) ?? []
    list.push(item)
    opsByPositionBucket.set(bKey, list)
  }

  for (const [bucketKey, bucketItems] of opsByPositionBucket.entries()) {
    const first = bucketItems[0]
    const accId = getPayloadAccountId(first.baseOp)!
    const instId = getPayloadInstrumentId(first.baseOp)!
    const currency = parseOptionalCurrency(first.effectivePayload)

    // Evaluate deterministically in total order (re-sorted with effective businessDate if edited)
    const sortedBucketOps = sortOperationsDeterministically(
      bucketItems.map((b) => ({
        ...b.baseOp,
        businessDate: b.effectiveBusinessDate
      }))
    )
    const itemByOpId = new Map(bucketItems.map((b) => [b.baseOp.operationId, b]))

    const runBucketReplay = (
      excludedOpIds: ReadonlySet<string>
    ): {
      holding: ProjectedHolding
      oversellSellOps: ImmutableLedgerOperation[]
      baselineHolding: ProjectedHolding
    } => {
      let qtyScaled = 0n
      let costBasisMinor = 0n
      let realizedPnlMinor = 0n
      let baselineSnapshot: ProjectedHolding = {
        accountId: accId,
        instrumentId: instId,
        currency,
        quantityScaled: 0n,
        costBasisMinor: 0n,
        realizedPnlMinor: 0n,
        quarantined: false
      }
      const processedSells: ImmutableLedgerOperation[] = []

      for (const ordered of sortedBucketOps) {
        if (excludedOpIds.has(ordered.operationId)) continue
        const item = itemByOpId.get(ordered.operationId)!
        const p = item.effectivePayload
        const opType = item.baseOp.opType

        // Round 6 R6-18: Pending OTC fund subscriptions/redemptions NEVER alter confirmed holdings!
        if (isPendingOtcConfirmationOp(opType, p)) continue

        if (POSITION_INFLOW_OPS.has(opType)) {
          const qty = parseQtyScaled(p)
          const gross = parseMinor(p, 'grossAmount', currency)
          const fee = parseMinor(p, 'fee', currency)
          const tax = parseMinor(p, 'tax', currency)
          const costOverride = p.costBasis !== undefined ? parseMinor(p, 'costBasis', currency) : null
          qtyScaled += qty
          costBasisMinor += costOverride !== null ? costOverride : gross + fee + tax
          baselineSnapshot = {
            accountId: accId,
            instrumentId: instId,
            currency,
            quantityScaled: qtyScaled,
            costBasisMinor,
            realizedPnlMinor,
            quarantined: false
          }
        } else if (opType === 'SPLIT' || opType === 'CORPORATE_ACTION') {
          const numStr = String(p.ratioNumerator ?? '1')
          const denStr = String(p.ratioDenominator ?? '1')
          const num = parseDecimalToScaledBigIntStrict(numStr, 6, 'splitRatio')
          const den = parseDecimalToScaledBigIntStrict(denStr, 6, 'splitRatio')
          if (num > 0n && den > 0n) {
            qtyScaled = mulDivHalfEven(qtyScaled, num, den)
          }
          baselineSnapshot = {
            accountId: accId,
            instrumentId: instId,
            currency,
            quantityScaled: qtyScaled,
            costBasisMinor,
            realizedPnlMinor,
            quarantined: false
          }
        } else if (opType === 'SELL') {
          const sellQty = parseQtyScaled(p)
          if (sellQty > qtyScaled) {
            // Collect this sell + any previously applied sells that are concurrent with it
            const conflictingSells = [item.baseOp]
            for (const prevSell of processedSells) {
              if (
                !causallyPrecedes(prevSell, item.baseOp, observed) &&
                !causallyPrecedes(item.baseOp, prevSell, observed)
              ) {
                conflictingSells.push(prevSell)
              }
            }
            return {
              holding: baselineSnapshot,
              oversellSellOps: conflictingSells,
              baselineHolding: baselineSnapshot
            }
          }
          const gross = parseMinor(p, 'grossAmount', currency)
          const fee = parseMinor(p, 'fee', currency)
          const tax = parseMinor(p, 'tax', currency)
          const costSold =
            qtyScaled > 0n ? mulDivHalfEven(costBasisMinor, sellQty, qtyScaled) : 0n
          const netProceeds = gross - fee - tax
          realizedPnlMinor += netProceeds - costSold
          qtyScaled -= sellQty
          costBasisMinor -= costSold
          processedSells.push(item.baseOp)
        }
      }

      return {
        holding: {
          accountId: accId,
          instrumentId: instId,
          currency,
          quantityScaled: qtyScaled,
          costBasisMinor,
          realizedPnlMinor,
          quarantined: false
        },
        oversellSellOps: [],
        baselineHolding: baselineSnapshot
      }
    }

    const firstPass = runBucketReplay(new Set<string>())
    if (firstPass.oversellSellOps.length === 0) {
      holdingsByBucket.set(bucketKey, firstPass.holding)
    } else {
      const conflictOpIds = firstPass.oversellSellOps.map((o) => o.operationId).sort()
      const res = registerConflict({
        conflictKind: 'concurrent_oversell',
        bucketType: 'position',
        bucketKey,
        entityType: 'ledger_event',
        entityId: null,
        accountId: accId,
        instrumentId: instId,
        currency,
        baselineOpId: null,
        conflictingOpIds: conflictOpIds,
        details: {
          availableQuantityScaled: firstPass.baselineHolding.quantityScaled.toString(),
          conflictingSellOpIds: conflictOpIds
        }
      })

      if (res.resolved && res.decision) {
        const winners = new Set(res.decision.winningOpIds ?? [])
        const excluded = new Set<string>()
        for (const id of conflictOpIds) {
          if (!winners.has(id)) {
            excluded.add(id)
            supersededOpIds.add(id)
          }
        }
        const replayAfterResolve = runBucketReplay(excluded)
        holdingsByBucket.set(bucketKey, replayAfterResolve.holding)
      } else {
        // Order-independent baseline rollback for THIS bucket ONLY (never clamp to 0, never negative!)
        const excluded = new Set(conflictOpIds)
        for (const id of conflictOpIds) {
          oversellQuarantinedOpIds.add(id)
          const tx = transactionsByEntity.get(
            itemByOpId.get(id)?.baseOp.entityId ?? ''
          )
          if (tx) tx.quarantined = true
        }
        const safeBaseline = runBucketReplay(excluded)
        holdingsByBucket.set(bucketKey, {
          ...safeBaseline.holding,
          quarantined: true
        })
      }
    }
  }

  // --- Step G: Deterministic Cash Bucket Projection ---
  const cashByBucket = new Map<string, ProjectedCashBucket>()
  const ensureCashBucket = (accountId: string, currency: string): ProjectedCashBucket => {
    const key = `cash:${accountId}:${currency}`
    let bucket = cashByBucket.get(key)
    if (!bucket) {
      bucket = {
        accountId,
        currency,
        balanceMinor: 0n,
        entryOpIds: [],
        quarantined: quarantinedBuckets.has(key)
      }
      cashByBucket.set(key, bucket)
    }
    return bucket
  }

  for (const item of activeEconomicOps) {
    if (oversellQuarantinedOpIds.has(item.baseOp.operationId)) continue
    const accId = getPayloadAccountId(item.baseOp)
    if (!accId) continue
    const p = item.effectivePayload
    const currency = parseOptionalCurrency(p)
    const opType = item.baseOp.opType
    const gross =
      p.grossAmount !== undefined && p.grossAmount !== null
        ? parseMinor(p, 'grossAmount', currency)
        : parseMinor(p, 'amount', currency)
    const fee = parseMinor(p, 'fee', currency)
    const tax = parseMinor(p, 'tax', currency)
    const linkCash = p.linkCashAccount !== false && p.settleCashAutomatically !== false

    let delta = 0n
    if (opType === 'DEPOSIT' || opType === 'CONTRIBUTION') {
      delta = gross < 0n ? -gross : gross
    } else if (opType === 'WITHDRAW' || opType === 'REDEMPTION' || opType === 'REPAYMENT') {
      delta = -(gross < 0n ? -gross : gross)
    } else if (opType === 'DIVIDEND' || opType === 'INTEREST') {
      delta = (gross < 0n ? -gross : gross) - fee - tax
    } else if (opType === 'FEE') {
      delta = -(fee + tax > 0n ? fee + tax : gross < 0n ? -gross : gross)
    } else if (opType === 'BUY' && linkCash) {
      delta = -((gross < 0n ? -gross : gross) + fee + tax)
    } else if (opType === 'SELL' && linkCash) {
      delta = (gross < 0n ? -gross : gross) - fee - tax
    } else if (opType === 'TRANSFER_INTERNAL') {
      const rawDir = String(
        p.transferDirection ??
          p.direction ??
          (p.leg === 'outgoing' ? 'out' : p.leg === 'incoming' ? 'in' : '')
      ).toLowerCase()
      const absGross = gross < 0n ? -gross : gross
      if (rawDir === 'out' || rawDir === 'outgoing') {
        delta = -(absGross + fee)
      } else if (rawDir === 'in' || rawDir === 'incoming') {
        delta = absGross
      } else if (p.amountDelta !== undefined) {
        delta = parseMinor(p, 'amountDelta', currency)
      } else if (gross < 0n) {
        delta = gross - fee
      } else if (gross > 0n) {
        delta = gross
      }
    }

    if (delta !== 0n) {
      const bucket = ensureCashBucket(accId, currency)
      bucket.balanceMinor += delta
      bucket.entryOpIds.push(item.baseOp.operationId)
    }
  }

  // --- Step H: Compute final effective operation set ---
  const effectiveOpIds = new Set<string>()
  for (const op of orderedOps) {
    if (supersededOpIds.has(op.operationId)) continue
    if (quarantinedOpIds.has(op.operationId)) continue
    if (oversellQuarantinedOpIds.has(op.operationId)) continue
    effectiveOpIds.add(op.operationId)
  }

  // Sort conflicts deterministically by conflictId
  conflicts.sort((a, b) => a.conflictId.localeCompare(b.conflictId))

  const cleanLocks = new Map<string, { lockedThroughDate: string; lockOpId: string }>()
  for (const [accId, lock] of locksByAccount.entries()) {
    cleanLocks.set(accId, { lockedThroughDate: lock.lockedThroughDate, lockOpId: lock.lockOpId })
  }

  return {
    orderedOpIds,
    effectiveOpIds,
    supersededOpIds,
    duplicateEventIdToCanonical,
    quarantinedOpIds: new Set([...quarantinedOpIds, ...oversellQuarantinedOpIds]),
    quarantinedBuckets,
    conflicts,
    accounts,
    holdingsByBucket,
    cashByBucket,
    transactionsByEntity,
    tagsByEntity,
    watchlistItems,
    locksByAccount: cleanLocks
  }
}

interface PendingBatchOp {
  op: ImmutableLedgerOperation
  transportId: SyncTransportId
  remoteObjectRef: string
  packetHash: string
}

export class MergeEngine implements IMergeEngine {
  private readonly engine: SqliteEngine
  private readonly store: OperationStore
  private readonly deviceRegistry: DeviceRegistry
  private readonly nowProvider: () => Date
  private readonly onStateMaterialized?: (state: EvaluatedLedgerState) => void
  private readonly pendingPool = new Map<string, PendingBatchOp>()
  private lastEvaluatedState: EvaluatedLedgerState | null = null

  constructor(
    engine: SqliteEngine,
    store: OperationStore,
    deviceRegistry: DeviceRegistry,
    options?: {
      nowProvider?: () => Date
      onStateMaterialized?: (state: EvaluatedLedgerState) => void
    }
  ) {
    this.engine = engine
    this.store = store
    this.deviceRegistry = deviceRegistry
    this.nowProvider = options?.nowProvider ?? (() => new Date())
    this.onStateMaterialized = options?.onStateMaterialized
  }

  public getLastEvaluatedState(): EvaluatedLedgerState {
    if (!this.lastEvaluatedState) {
      this.lastEvaluatedState = this.rebuildStateAndPersist()
    }
    return this.lastEvaluatedState
  }

  public getQuarantinedBucketKeys(): ReadonlySet<string> {
    return this.getLastEvaluatedState().quarantinedBuckets
  }

  public ingestOperations(
    operations: readonly ImmutableLedgerOperation[],
    options?: {
      transportId?: SyncTransportId
      remoteObjectRefPrefix?: string
      enforcePrerequisiteEntities?: boolean
    }
  ): MergeOutcome {
    const transportId: SyncTransportId = options?.transportId ?? 'lan'
    const refPrefix = options?.remoteObjectRefPrefix ?? 'direct'
    const enforcePrereqs = options?.enforcePrerequisiteEntities ?? false

    const outcome: MergeOutcome = {
      appliedOperationIds: [],
      pendingOperationIds: [],
      quarantinedConflictIds: [],
      duplicateOperationIds: [],
      rejectedOperationIds: []
    }

    const ledgerId = this.deviceRegistry.getLedgerId()
    const trustedDevices = this.deviceRegistry.getTrustedDeviceAuthMap()
    const affectedCursors = new Set<string>()

    // Sort incoming ops by actorSeq within actor so sequential batches validate smoothly
    const sortedInput = [...operations].sort((a, b) => {
      if (a.actorId !== b.actorId) return a.actorId.localeCompare(b.actorId)
      if (a.actorEpoch !== b.actorEpoch) return a.actorEpoch - b.actorEpoch
      return a.actorSequence - b.actorSequence
    })

    for (const op of sortedInput) {
      const ref = `${refPrefix}:${op.operationId}`
      const packetHash = op.operationHash || crypto.createHash('sha256').update(JSON.stringify(op)).digest('hex')
      if (op.actorId && op.actorEpoch) {
        affectedCursors.add(`${op.actorId}|${op.actorEpoch}`)
      }

      // 1. Check duplicate or same-id tampering (Rules #2 & #14)
      const existingById = this.store.getOperationById(op.operationId)
      if (existingById) {
        if (existingById.operationHash === op.operationHash) {
          outcome.duplicateOperationIds.push(op.operationId)
          continue
        }
        // Rule #14: Same operationId with different digest!
        const conflictId = this.persistSecurityOrProtocolConflict({
          conflictKind: 'operation_hash_tampering',
          bucketType: 'security',
          bucketKey: `security:${op.operationId}`,
          op,
          detail: 'Same operationId arrived with a different operationHash'
        })
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          processingState: 'quarantined',
          errorCode: 'OPERATION_HASH_TAMPERING'
        })
        outcome.quarantinedConflictIds.push(conflictId)
        continue
      }

      // Check same (actorId, actorEpoch, actorSeq) equivocation (Rule #14)
      const existingBySeq = this.store.getOperationByActorSeq(
        op.actorId,
        op.actorEpoch,
        op.actorSequence
      )
      if (existingBySeq && existingBySeq.operationId !== op.operationId) {
        const conflictId = this.persistSecurityOrProtocolConflict({
          conflictKind: 'operation_hash_tampering',
          bucketType: 'security',
          bucketKey: `security:${op.actorId}:${op.actorEpoch}:${op.actorSequence}`,
          op,
          detail: 'Equivocating operation for identical (actorId, actorEpoch, actorSequence)'
        })
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          processingState: 'quarantined',
          errorCode: 'ACTOR_SEQ_EQUIVOCATION'
        })
        outcome.quarantinedConflictIds.push(conflictId)
        continue
      }

      // 2. Check predecessor sequence gap (5-state cursor gap invariant: 101+103 missing 102!)
      let expectedPreviousHash: string | null = op.actorSequence === 1 ? '0'.repeat(64) : null
      if (op.actorSequence > 1) {
        const prevOp = this.store.getOperationByActorSeq(
          op.actorId,
          op.actorEpoch,
          op.actorSequence - 1
        )
        if (!prevOp) {
          // Validate basic schema/signature/hash first before parking as pending
          const preCheck = validateIncomingOperation(op, {
            expectedLedgerId: ledgerId,
            trustedDevices
          })
          if (preCheck.status === 'rejected') {
            this.store.upsertInboxEntry({
              transportId,
              remoteObjectRef: ref,
              packetHash,
              operationId: op.operationId,
              actorId: op.actorId,
              actorEpoch: op.actorEpoch,
              actorSeq: op.actorSequence,
              keyEpoch: op.keyEpoch,
              batchId: op.batchId,
              processingState: 'rejected',
              errorCode: preCheck.errorCode
            })
            outcome.rejectedOperationIds.push(op.operationId)
            continue
          }
          if (preCheck.status === 'quarantined') {
            const conflictId = this.persistSecurityOrProtocolConflict({
              conflictKind: preCheck.conflictKind,
              bucketType: preCheck.conflictKind === 'unknown_op_type' ? 'protocol' : 'security',
              bucketKey: `${preCheck.conflictKind === 'unknown_op_type' ? 'protocol' : 'security'}:${op.operationId}`,
              op,
              detail: preCheck.detail
            })
            this.store.upsertInboxEntry({
              transportId,
              remoteObjectRef: ref,
              packetHash,
              operationId: op.operationId,
              actorId: op.actorId,
              actorEpoch: op.actorEpoch,
              actorSeq: op.actorSequence,
              keyEpoch: op.keyEpoch,
              batchId: op.batchId,
              processingState: 'quarantined',
              errorCode: preCheck.errorCode
            })
            outcome.quarantinedConflictIds.push(conflictId)
            continue
          }

          // Validated envelope, parked in Pending waiting on predecessor sequence!
          this.pendingPool.set(op.operationId, { op, transportId, remoteObjectRef: ref, packetHash })
          this.store.upsertInboxEntry({
            transportId,
            remoteObjectRef: ref,
            packetHash,
            operationId: op.operationId,
            actorId: op.actorId,
            actorEpoch: op.actorEpoch,
            actorSeq: op.actorSequence,
            keyEpoch: op.keyEpoch,
            batchId: op.batchId,
            encryptedBlob: Buffer.from(JSON.stringify(op), 'utf8'),
            processingState: 'pending',
            pendingReason: 'MISSING_PREDECESSOR_SEQ'
          })
          outcome.pendingOperationIds.push(op.operationId)
          continue
        }
        expectedPreviousHash = prevOp.operationHash
      }

      // 3. Full strict OperationValidator pass (including hash chain & prerequisite entities!)
      const existingAccountIds = enforcePrereqs ? this.loadExistingAccountIds() : undefined
      const validation = validateIncomingOperation(op, {
        expectedLedgerId: ledgerId,
        trustedDevices,
        expectedPreviousHash,
        existingAccountIds
      })

      if (validation.status === 'rejected') {
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          processingState: 'rejected',
          errorCode: validation.errorCode
        })
        outcome.rejectedOperationIds.push(op.operationId)
        continue
      }

      if (validation.status === 'quarantined') {
        const isProtocol = validation.conflictKind === 'unknown_op_type'
        const conflictId = this.persistSecurityOrProtocolConflict({
          conflictKind: validation.conflictKind,
          bucketType: isProtocol ? 'protocol' : 'security',
          bucketKey: `${isProtocol ? 'protocol' : 'security'}:${op.operationId}`,
          op,
          detail: validation.detail
        })
        // Advance sequence slot as quarantined only for unknown_op_type (protocol) so future ops don't hang forever,
        // while keeping tampering isolated from ledger_operations!
        if (isProtocol) {
          this.store.appendLocalOperation(op, 'quarantined', conflictId)
        }
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          processingState: 'quarantined',
          errorCode: validation.errorCode
        })
        outcome.quarantinedConflictIds.push(conflictId)
        continue
      }

      if (validation.status === 'pending') {
        this.pendingPool.set(op.operationId, { op, transportId, remoteObjectRef: ref, packetHash })
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          encryptedBlob: Buffer.from(JSON.stringify(op), 'utf8'),
          processingState: 'pending',
          pendingReason: validation.pendingReason
        })
        outcome.pendingOperationIds.push(op.operationId)
        continue
      }

      // 4. Atomic Multi-Leg batchId Staging (Gate #11: NEVER commit half a transfer!)
      if (op.batchId && (op.batchSize ?? 0) >= 2) {
        this.pendingPool.set(op.operationId, { op, transportId, remoteObjectRef: ref, packetHash })
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          encryptedBlob: Buffer.from(JSON.stringify(op), 'utf8'),
          processingState: 'pending',
          pendingReason: 'INCOMPLETE_ATOMIC_BATCH'
        })

        const batchMembers = [...this.pendingPool.values()].filter(
          (entry) => entry.op.batchId === op.batchId
        )
        const expectedSize = op.batchSize!
        const distinctIndices = new Set(
          batchMembers.map((m) => m.op.batchIndex).filter((idx) => idx !== undefined && idx !== null)
        )
        if (batchMembers.length < expectedSize || distinctIndices.size < expectedSize) {
          outcome.pendingOperationIds.push(op.operationId)
          continue
        }

        // All batchSize legs are present and validated! Commit atomically in ONE SQLite transaction!
        batchMembers.sort((a, b) => (a.op.batchIndex ?? 0) - (b.op.batchIndex ?? 0))
        this.engine.transaction(() => {
          for (const member of batchMembers) {
            this.store.appendLocalOperation(member.op, 'applied', null)
            this.store.upsertInboxEntry({
              transportId: member.transportId,
              remoteObjectRef: member.remoteObjectRef,
              packetHash: member.packetHash,
              operationId: member.op.operationId,
              actorId: member.op.actorId,
              actorEpoch: member.op.actorEpoch,
              actorSeq: member.op.actorSequence,
              keyEpoch: member.op.keyEpoch,
              batchId: member.op.batchId,
              processingState: 'applied',
              pendingReason: null
            })
            this.pendingPool.delete(member.op.operationId)
            outcome.appliedOperationIds.push(member.op.operationId)
            affectedCursors.add(`${member.op.actorId}|${member.op.actorEpoch}`)
          }
        })
        // Remove any earlier legs that were marked pending in this same batch call
        const appliedSet = new Set(outcome.appliedOperationIds)
        outcome.pendingOperationIds = outcome.pendingOperationIds.filter((id) => !appliedSet.has(id))
        continue
      }

      // 5. Commit single validated op into ledger_operations & mark inbox applied
      this.engine.transaction(() => {
        this.store.appendLocalOperation(op, 'applied', null)
        this.store.upsertInboxEntry({
          transportId,
          remoteObjectRef: ref,
          packetHash,
          operationId: op.operationId,
          actorId: op.actorId,
          actorEpoch: op.actorEpoch,
          actorSeq: op.actorSequence,
          keyEpoch: op.keyEpoch,
          batchId: op.batchId,
          processingState: 'applied',
          pendingReason: null
        })
      })
      outcome.appliedOperationIds.push(op.operationId)
    }

    // Drain any pending operations whose prerequisites/gaps/batches are now satisfied
    const retried = this.retryPendingOperations({ enforcePrerequisiteEntities: enforcePrereqs })
    outcome.appliedOperationIds.push(...retried.appliedOperationIds)
    outcome.quarantinedConflictIds.push(...retried.quarantinedConflictIds)
    outcome.rejectedOperationIds.push(...retried.rejectedOperationIds)

    // Rebuild deterministic projections & sync_conflicts table
    const evaluated = this.rebuildStateAndPersist()
    for (const c of evaluated.conflicts) {
      if (c.status !== 'resolved' && !outcome.quarantinedConflictIds.includes(c.conflictId)) {
        // Include conflicts newly surfaced by ingested ops
        const ingestedSet = new Set(sortedInput.map((o) => o.operationId))
        if (c.conflictingOpIds.some((id) => ingestedSet.has(id))) {
          outcome.quarantinedConflictIds.push(c.conflictId)
        }
      }
    }

    // Recompute all 5-state independent cursors
    for (const pair of affectedCursors) {
      const [actorId, epochStr] = pair.split('|')
      this.store.recomputeCursor(transportId, actorId, Number.parseInt(epochStr, 10))
    }

    return outcome
  }

  public retryPendingOperations(options?: { enforcePrerequisiteEntities?: boolean }): MergeOutcome {
    const outcome: MergeOutcome = {
      appliedOperationIds: [],
      pendingOperationIds: [],
      quarantinedConflictIds: [],
      duplicateOperationIds: [],
      rejectedOperationIds: []
    }

    // Hydrate pendingPool from SQLite sync_inbox if empty (e.g. after app restart)
    if (this.pendingPool.size === 0) {
      const persistedPending = this.store.listPendingInboxEntries()
      for (const row of persistedPending) {
        if (!row.encryptedBlob || !row.operationId) continue
        try {
          const op = JSON.parse(Buffer.from(row.encryptedBlob).toString('utf8')) as ImmutableLedgerOperation
          this.pendingPool.set(op.operationId, {
            op,
            transportId: row.transportId,
            remoteObjectRef: row.remoteObjectRef,
            packetHash: row.packetHash
          })
        } catch {
          // Ignore non-JSON raw encrypted blob staged externally
        }
      }
    }

    const ledgerId = this.deviceRegistry.getLedgerId()
    const trustedDevices = this.deviceRegistry.getTrustedDeviceAuthMap()
    const enforcePrereqs = options?.enforcePrerequisiteEntities ?? false

    let progress = true
    while (progress && this.pendingPool.size > 0) {
      progress = false
      const candidates = [...this.pendingPool.values()].sort((a, b) => {
        if (a.op.actorId !== b.op.actorId) return a.op.actorId.localeCompare(b.op.actorId)
        if (a.op.actorEpoch !== b.op.actorEpoch) return a.op.actorEpoch - b.op.actorEpoch
        return a.op.actorSequence - b.op.actorSequence
      })

      for (const entry of candidates) {
        if (!this.pendingPool.has(entry.op.operationId)) continue
        const op = entry.op

        // Check predecessor sequence gap
        let expectedPreviousHash: string | null = op.actorSequence === 1 ? '0'.repeat(64) : null
        if (op.actorSequence > 1) {
          const prevOp = this.store.getOperationByActorSeq(
            op.actorId,
            op.actorEpoch,
            op.actorSequence - 1
          )
          if (!prevOp) continue
          expectedPreviousHash = prevOp.operationHash
        }

        const existingAccountIds = enforcePrereqs ? this.loadExistingAccountIds() : undefined
        const validation = validateIncomingOperation(op, {
          expectedLedgerId: ledgerId,
          trustedDevices,
          expectedPreviousHash,
          existingAccountIds
        })

        if (validation.status === 'pending') continue

        if (validation.status === 'rejected') {
          this.pendingPool.delete(op.operationId)
          this.store.upsertInboxEntry({
            transportId: entry.transportId,
            remoteObjectRef: entry.remoteObjectRef,
            packetHash: entry.packetHash,
            operationId: op.operationId,
            actorId: op.actorId,
            actorEpoch: op.actorEpoch,
            actorSeq: op.actorSequence,
            keyEpoch: op.keyEpoch,
            batchId: op.batchId,
            processingState: 'rejected',
            pendingReason: null,
            errorCode: validation.errorCode
          })
          outcome.rejectedOperationIds.push(op.operationId)
          progress = true
          continue
        }

        if (validation.status === 'quarantined') {
          this.pendingPool.delete(op.operationId)
          const isProtocol = validation.conflictKind === 'unknown_op_type'
          const conflictId = this.persistSecurityOrProtocolConflict({
            conflictKind: validation.conflictKind,
            bucketType: isProtocol ? 'protocol' : 'security',
            bucketKey: `${isProtocol ? 'protocol' : 'security'}:${op.operationId}`,
            op,
            detail: validation.detail
          })
          if (isProtocol) this.store.appendLocalOperation(op, 'quarantined', conflictId)
          this.store.upsertInboxEntry({
            transportId: entry.transportId,
            remoteObjectRef: entry.remoteObjectRef,
            packetHash: entry.packetHash,
            operationId: op.operationId,
            actorId: op.actorId,
            actorEpoch: op.actorEpoch,
            actorSeq: op.actorSequence,
            keyEpoch: op.keyEpoch,
            batchId: op.batchId,
            processingState: 'quarantined',
            pendingReason: null,
            errorCode: validation.errorCode
          })
          outcome.quarantinedConflictIds.push(conflictId)
          progress = true
          continue
        }

        // Atomic batch check
        if (op.batchId && (op.batchSize ?? 0) >= 2) {
          const members = [...this.pendingPool.values()].filter(
            (m) => m.op.batchId === op.batchId
          )
          const distinctIdx = new Set(
            members.map((m) => m.op.batchIndex).filter((i) => i !== undefined && i !== null)
          )
          if (members.length < op.batchSize! || distinctIdx.size < op.batchSize!) {
            continue
          }
          // Ensure every leg's predecessor sequence is also satisfied (or is an earlier leg in same batch!)
          members.sort((a, b) => (a.op.batchIndex ?? 0) - (b.op.batchIndex ?? 0))
          const batchSeqSet = new Set(
            members.map((m) => `${m.op.actorId}:${m.op.actorEpoch}#${m.op.actorSequence}`)
          )
          const allPredsReady = members.every((m) => {
            if (m.op.actorSequence === 1) return true
            if (
              this.store.getOperationByActorSeq(
                m.op.actorId,
                m.op.actorEpoch,
                m.op.actorSequence - 1
              )
            ) {
              return true
            }
            return batchSeqSet.has(
              `${m.op.actorId}:${m.op.actorEpoch}#${m.op.actorSequence - 1}`
            )
          })
          if (!allPredsReady) continue

          this.engine.transaction(() => {
            for (const m of members) {
              this.store.appendLocalOperation(m.op, 'applied', null)
              this.store.upsertInboxEntry({
                transportId: m.transportId,
                remoteObjectRef: m.remoteObjectRef,
                packetHash: m.packetHash,
                operationId: m.op.operationId,
                actorId: m.op.actorId,
                actorEpoch: m.op.actorEpoch,
                actorSeq: m.op.actorSequence,
                keyEpoch: m.op.keyEpoch,
                batchId: m.op.batchId,
                processingState: 'applied',
                pendingReason: null
              })
              this.pendingPool.delete(m.op.operationId)
              outcome.appliedOperationIds.push(m.op.operationId)
            }
          })
          for (const m of members) {
            this.store.recomputeCursor(m.transportId, m.op.actorId, m.op.actorEpoch)
          }
          progress = true
          continue
        }

        this.engine.transaction(() => {
          this.store.appendLocalOperation(op, 'applied', null)
          this.store.upsertInboxEntry({
            transportId: entry.transportId,
            remoteObjectRef: entry.remoteObjectRef,
            packetHash: entry.packetHash,
            operationId: op.operationId,
            actorId: op.actorId,
            actorEpoch: op.actorEpoch,
            actorSeq: op.actorSequence,
            keyEpoch: op.keyEpoch,
            batchId: op.batchId,
            processingState: 'applied',
            pendingReason: null
          })
        })
        this.pendingPool.delete(op.operationId)
        this.store.recomputeCursor(entry.transportId, op.actorId, op.actorEpoch)
        outcome.appliedOperationIds.push(op.operationId)
        progress = true
      }
    }

    for (const remaining of this.pendingPool.values()) {
      outcome.pendingOperationIds.push(remaining.op.operationId)
    }

    if (outcome.appliedOperationIds.length > 0 || outcome.quarantinedConflictIds.length > 0) {
      this.rebuildStateAndPersist()
    }
    return outcome
  }

  public rebuildStateAndPersist(): EvaluatedLedgerState {
    const stored = this.store.listAllStoredOperations()
    const previouslyApplied = new Set(
      stored.filter((s) => s.applyStatus === 'applied').map((s) => s.op.operationId)
    )

    // Load persisted security/protocol conflicts (unknown_op_type / operation_hash_tampering)
    const secProtoRows = this.engine.all<{
      conflict_id: string
      conflict_kind: ConflictKind
      bucket_type: ConflictBucketType
      bucket_key: string
      entity_type: string | null
      entity_id: string | null
      account_id: string | null
      instrument_id: string | null
      currency: string | null
      baseline_op_id: string | null
      conflicting_op_ids_json: string
      details_json: string
      local_committed_impacted: number
      status: 'open' | 'escalated' | 'resolved'
      resolution_op_id: string | null
      resolved_decision_json: string | null
      detected_at: string
      resolved_at: string | null
    }>(
      `SELECT * FROM sync_conflicts WHERE bucket_type IN ('security', 'protocol')`
    )

    const existingSecurityOrProtocolConflicts: SyncConflictRecord[] = secProtoRows.map((r) => ({
      conflictId: r.conflict_id,
      conflictKind: r.conflict_kind,
      bucketType: r.bucket_type,
      bucketKey: r.bucket_key,
      entityType: r.entity_type,
      entityId: r.entity_id,
      accountId: r.account_id,
      instrumentId: r.instrument_id,
      currency: r.currency,
      baselineOpId: r.baseline_op_id,
      conflictingOpIds: JSON.parse(r.conflicting_op_ids_json) as string[],
      details: JSON.parse(r.details_json) as Record<string, unknown>,
      localCommittedImpacted: r.local_committed_impacted === 1,
      status: r.status,
      resolutionOpId: r.resolution_op_id,
      resolvedDecision: r.resolved_decision_json
        ? (JSON.parse(r.resolved_decision_json) as Record<string, unknown>)
        : null,
      detectedAt: r.detected_at,
      resolvedAt: r.resolved_at
    }))

    const evaluated = evaluateOperationLogState(
      stored.map((s) => s.op),
      {
        previouslyAppliedOpIds: previouslyApplied,
        existingSecurityOrProtocolConflicts,
        nowIso: this.nowProvider().toISOString()
      }
    )

    // Persist conflicts & updated op apply_status inside one transaction
    this.engine.transaction(() => {
      for (const c of evaluated.conflicts) {
        this.engine.run(
          `INSERT INTO sync_conflicts (
            conflict_id, conflict_kind, bucket_type, bucket_key,
            entity_type, entity_id, account_id, instrument_id, currency,
            baseline_op_id, conflicting_op_ids_json, details_json,
            local_committed_impacted, status, resolution_op_id, resolved_decision_json,
            detected_at, resolved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(conflict_id) DO UPDATE SET
            conflict_kind = excluded.conflict_kind,
            conflicting_op_ids_json = excluded.conflicting_op_ids_json,
            details_json = excluded.details_json,
            local_committed_impacted = MAX(sync_conflicts.local_committed_impacted, excluded.local_committed_impacted),
            status = excluded.status,
            resolution_op_id = excluded.resolution_op_id,
            resolved_decision_json = excluded.resolved_decision_json,
            resolved_at = excluded.resolved_at`,
          c.conflictId,
          c.conflictKind,
          c.bucketType,
          c.bucketKey,
          c.entityType,
          c.entityId,
          c.accountId,
          c.instrumentId,
          c.currency,
          c.baselineOpId,
          JSON.stringify(c.conflictingOpIds),
          JSON.stringify(c.details),
          c.localCommittedImpacted ? 1 : 0,
          c.status,
          c.resolutionOpId,
          c.resolvedDecision ? JSON.stringify(c.resolvedDecision) : null,
          c.detectedAt,
          c.resolvedAt
        )
      }

      // Sync ledger_operations.apply_status for quarantined vs applied ops
      const opToConflictId = new Map<string, string>()
      for (const c of evaluated.conflicts) {
        if (c.status !== 'resolved') {
          for (const opId of c.conflictingOpIds) {
            opToConflictId.set(opId, c.conflictId)
          }
        }
      }
      for (const s of stored) {
        const qConflict = opToConflictId.get(s.op.operationId) ?? null
        const targetStatus = qConflict ? 'quarantined' : 'applied'
        if (s.applyStatus !== targetStatus || s.quarantineConflictId !== qConflict) {
          this.store.updateOperationApplyStatus(s.op.operationId, targetStatus, qConflict)
        }
      }

      // A20 / P0-17: Idempotently materialize applied remote operations into Desktop's
      // ordinary SQLite tables so synced Android/peer accounts, assets, trades, transfers,
      // and reversals appear immediately in Overview, Holdings, Ledger, and survive restarts!
      this.materializeEvaluatedOperationsIntoDesktopTables(
        stored.map((s) => s.op),
        evaluated
      )
    })

    this.lastEvaluatedState = evaluated
    this.onStateMaterialized?.(evaluated)
    return evaluated
  }

  private materializeEvaluatedOperationsIntoDesktopTables(
    allOps: readonly ImmutableLedgerOperation[],
    evaluated: EvaluatedLedgerState
  ): void {
    const hasLedgerEvents = this.engine.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'ledger_events'`
    )
    if (!hasLedgerEvents || Number(hasLedgerEvents.cnt) === 0) return

    const opById = new Map<string, ImmutableLedgerOperation>()
    for (const op of allOps) opById.set(op.operationId, op)

    const orderedEffective: ImmutableLedgerOperation[] = []
    const seenIds = new Set<string>()
    for (const opId of evaluated.orderedOpIds) {
      if (!evaluated.effectiveOpIds.has(opId) || seenIds.has(opId)) continue
      const op = opById.get(opId)
      if (op) {
        orderedEffective.push(op)
        seenIds.add(opId)
      }
    }
    for (const op of allOps) {
      if (!evaluated.effectiveOpIds.has(op.operationId) || seenIds.has(op.operationId)) continue
      orderedEffective.push(op)
      seenIds.add(op.operationId)
    }

    if (orderedEffective.length === 0) return

    const validCurrencySet = new Set<string>(CURRENCIES)
    const validMarketSet = new Set<string>(MARKETS)
    const validAssetClassSet = new Set<string>(ASSET_CLASSES)
    const validAccountTypeSet = new Set<string>(ACCOUNT_TYPES)
    const nowIso = this.nowProvider().toISOString()

    // Resolve baseCurrency from app_meta (default CNY)
    let baseCurrency: CurrencyCode = 'CNY'
    const baseRow = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.BASE_CURRENCY
    )
    if (baseRow) {
      try {
        const parsed = JSON.parse(baseRow.value_json)
        if (typeof parsed === 'string' && validCurrencySet.has(parsed)) {
          baseCurrency = parsed as CurrencyCode
        }
      } catch {
        // Keep CNY fallback
      }
    }

    const resolveGroupId = (includeInInvestment: boolean): string => {
      const targetScope = includeInInvestment ? 'investment' : 'net_worth_only'
      const existing = this.engine.get<{ id: string }>(
        'SELECT id FROM portfolio_groups WHERE scope = ? ORDER BY is_default DESC, sort_order ASC LIMIT 1',
        targetScope
      )
      if (existing) return existing.id
      const anyGroup = this.engine.get<{ id: string }>(
        'SELECT id FROM portfolio_groups ORDER BY is_default DESC, sort_order ASC LIMIT 1'
      )
      if (anyGroup) return anyGroup.id
      const fallbackId = includeInInvestment ? 'grp-investment' : 'grp-net-worth'
      this.engine.run(
        `INSERT OR IGNORE INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
         VALUES (?, ?, ?, ?, ?, ?)`,
        fallbackId,
        includeInInvestment ? '投资资产' : '生活与负债',
        targetScope,
        includeInInvestment ? '#D6B872' : '#75B89A',
        includeInInvestment ? 0 : 1,
        includeInInvestment ? 1 : 0
      )
      return fallbackId
    }

    const resolveCurrency = (raw: unknown, fallback: CurrencyCode = baseCurrency): CurrencyCode => {
      if (typeof raw === 'string') {
        const up = raw.trim().toUpperCase()
        if (validCurrencySet.has(up)) return up as CurrencyCode
      }
      return fallback
    }

    const ensureAccount = (
      accountId: string,
      hints?: {
        name?: string
        institution?: string
        accountType?: string
        defaultCurrency?: CurrencyCode
        defaultTrackingMode?: string
        isLiquidCash?: boolean
        includeInInvestment?: boolean
        notes?: string | null
        archived?: boolean
      },
      updateExisting = false
    ): {
      id: string
      groupId: string
      includeInInvestment: boolean
      defaultCurrency: CurrencyCode
    } => {
      const existing = this.engine.get<{
        id: string
        name: string
        institution: string
        account_type: string
        default_currency: CurrencyCode
        default_tracking_mode: string
        is_liquid_cash: number
        include_in_investment: number
        group_id: string
        notes: string | null
        archived: number
      }>('SELECT * FROM accounts WHERE id = ?', accountId)

      const accType: AccountType =
        hints?.accountType && validAccountTypeSet.has(hints.accountType)
          ? (hints.accountType as AccountType)
          : ((existing?.account_type as AccountType | undefined) ?? 'broker')
      const currency = hints?.defaultCurrency ?? existing?.default_currency ?? baseCurrency
      const trackingMode =
        hints?.defaultTrackingMode === 'balance_only' ||
        hints?.defaultTrackingMode === 'holdings_snapshot' ||
        hints?.defaultTrackingMode === 'transactions_full'
          ? hints.defaultTrackingMode
          : (existing?.default_tracking_mode ?? 'transactions_full')
      const includeInInv =
        hints?.includeInInvestment ??
        (existing ? Number(existing.include_in_investment) === 1 : accType !== 'credit_card')
      const isLiquid =
        hints?.isLiquidCash ??
        (existing
          ? Number(existing.is_liquid_cash) === 1
          : accType === 'bank' || accType === 'broker' || accType === 'cash_wallet')
      const groupId = existing?.group_id ?? resolveGroupId(includeInInv)

      if (!existing) {
        this.engine.run(
          `INSERT OR IGNORE INTO accounts (
            id, name, institution, account_type, default_currency, default_tracking_mode,
            is_liquid_cash, include_in_investment, group_id, notes, archived
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          accountId,
          hints?.name?.trim() || accountId,
          hints?.institution?.trim() || '',
          accType,
          currency,
          trackingMode,
          isLiquid ? 1 : 0,
          includeInInv ? 1 : 0,
          groupId,
          hints?.notes ?? null,
          hints?.archived ? 1 : 0
        )
        return { id: accountId, groupId, includeInInvestment: includeInInv, defaultCurrency: currency }
      }

      if (updateExisting) {
        this.engine.run(
          `UPDATE accounts
           SET name = ?, institution = ?, account_type = ?, default_currency = ?,
               default_tracking_mode = ?, is_liquid_cash = ?, include_in_investment = ?,
               notes = ?, archived = ?
           WHERE id = ?`,
          hints?.name?.trim() || existing.name,
          hints?.institution !== undefined ? hints.institution.trim() : existing.institution,
          accType,
          currency,
          trackingMode,
          isLiquid ? 1 : 0,
          includeInInv ? 1 : 0,
          hints?.notes !== undefined ? hints.notes : existing.notes,
          hints?.archived !== undefined ? (hints.archived ? 1 : 0) : existing.archived,
          accountId
        )
      }

      return {
        id: existing.id,
        groupId: existing.group_id,
        includeInInvestment: includeInInv,
        defaultCurrency: currency
      }
    }

    const resolveInstrumentAndAsset = (
      account: { id: string; groupId: string; includeInInvestment: boolean },
      payload: Record<string, unknown>,
      currency: CurrencyCode
    ): { assetId: string; instrumentId: string; groupId: string; includeInInvestment: boolean } | null => {
      const explicitAssetId =
        typeof payload.assetId === 'string' && payload.assetId.trim().length > 0
          ? payload.assetId.trim()
          : null
      if (explicitAssetId) {
        const existingAsset = this.engine.get<{
          id: string
          instrument_id: string | null
          group_id: string | null
          include_in_investment: number
        }>('SELECT id, instrument_id, group_id, include_in_investment FROM assets WHERE id = ?', explicitAssetId)
        if (existingAsset) {
          return {
            assetId: existingAsset.id,
            instrumentId: existingAsset.instrument_id ?? '',
            groupId: existingAsset.group_id ?? account.groupId,
            includeInInvestment: Number(existingAsset.include_in_investment) === 1
          }
        }
      }

      const rawKey =
        (typeof payload.instrumentIdentityKey === 'string' && payload.instrumentIdentityKey.trim()) ||
        (typeof payload.instrumentId === 'string' && payload.instrumentId.trim()) ||
        (typeof payload.symbol === 'string' && payload.symbol.trim()) ||
        ''
      if (!rawKey) return null

      let parsedSymbol = rawKey
      let parsedMarketHint: string | null =
        typeof payload.market === 'string' && payload.market.trim().length > 0
          ? payload.market.trim().toUpperCase()
          : null
      let parsedAssetTypeHint: string | null =
        typeof payload.assetType === 'string' && payload.assetType.trim().length > 0
          ? payload.assetType.trim().toLowerCase()
          : null

      const parts = rawKey.split(':')
      if (parts.length >= 4) {
        parsedMarketHint = parts[0].trim().toUpperCase() || parsedMarketHint
        parsedAssetTypeHint = parts[2].trim().toLowerCase() || parsedAssetTypeHint
        parsedSymbol = parts.slice(3).join(':').trim() || rawKey
      }

      const explicitSymbol =
        typeof payload.symbol === 'string' && payload.symbol.trim().length > 0
          ? payload.symbol.trim()
          : parsedSymbol

      const guessedMarket: Market =
        parsedMarketHint && validMarketSet.has(parsedMarketHint)
          ? (parsedMarketHint as Market)
          : /^(?:SH|SZ|BJ)?[.:]?\d{6}(?:\.(?:SH|SZ|SS|BJ))?$/.test(explicitSymbol.toUpperCase())
            ? /^(?:51|52|56|58|15|16)\d{4}$/.test(explicitSymbol.toUpperCase())
              ? 'CN_ETF'
              : 'CN_A'
            : currency === 'HKD'
              ? 'HK'
              : currency === 'USD'
                ? 'US'
                : currency === 'JPY'
                  ? 'JP'
                  : currency === 'KRW'
                    ? 'KR'
                    : 'CN_A'

      const mappedAssetType =
        parsedAssetTypeHint === 'mutual_fund'
          ? 'fund'
          : parsedAssetTypeHint === 'commodity'
            ? 'gold'
            : parsedAssetTypeHint === 'stock' ||
                parsedAssetTypeHint === 'etf' ||
                parsedAssetTypeHint === 'fund' ||
                parsedAssetTypeHint === 'bond' ||
                parsedAssetTypeHint === 'index' ||
                parsedAssetTypeHint === 'cash' ||
                parsedAssetTypeHint === 'gold' ||
                parsedAssetTypeHint === 'crypto' ||
                parsedAssetTypeHint === 'other'
              ? parsedAssetTypeHint
              : undefined

      const norm = normalizeInstrumentIdentity({
        symbol: explicitSymbol,
        market: guessedMarket,
        assetType: mappedAssetType,
        currency
      })

      const market: Market = validMarketSet.has(norm.market) ? (norm.market as Market) : 'NON_STANDARD'
      let assetCurrency: CurrencyCode = currency
      let priceUnit: PriceUnit = 'share'
      if (market === 'GOLD_CN') {
        assetCurrency = 'CNY'
        priceUnit = 'gram'
      } else if (market === 'GOLD_INTL') {
        assetCurrency = 'USD'
        priceUnit = 'oz'
      } else if (market === 'CN_OTC_FUND' || norm.assetType === 'fund') {
        priceUnit = 'unit_nav'
      } else if (market === 'CRYPTO' || norm.assetType === 'crypto') {
        priceUnit = 'coin'
      } else if (market === 'CASH_FI') {
        priceUnit = 'fiat'
      }

      const rawClass = typeof payload.assetClass === 'string' ? payload.assetClass.trim() : ''
      const assetClass: AssetClass = validAssetClassSet.has(rawClass)
        ? (rawClass as AssetClass)
        : norm.assetType === 'etf'
          ? 'etf'
          : norm.assetType === 'fund'
            ? 'mutual_fund'
            : market === 'CN_A'
              ? 'equity_cn'
              : market === 'HK'
                ? 'equity_hk'
                : market === 'US'
                  ? 'equity_us'
                  : market === 'GOLD_CN' || market === 'GOLD_INTL'
                    ? 'gold'
                    : market === 'CRYPTO'
                      ? 'crypto'
                      : market === 'CASH_FI'
                        ? 'fixed_income'
                        : 'equity_global'

      const displaySymbol = normalizeInstrumentSymbol(market, norm.standardSymbol) || norm.standardSymbol
      const displayName =
        (typeof payload.assetName === 'string' && payload.assetName.trim()) ||
        (typeof payload.name === 'string' && payload.name.trim()) ||
        displaySymbol

      const canonicalKey = buildInstrumentCanonicalKey(market, displaySymbol, assetCurrency, priceUnit)
      let instRow = this.engine.get<{ id: string }>(
        'SELECT id FROM instruments WHERE canonical_key = ?',
        canonicalKey
      )
      if (!instRow) {
        const instId = `inst-sync-${crypto.createHash('sha256').update(canonicalKey).digest('hex').slice(0, 16)}`
        this.engine.run(
          `INSERT OR IGNORE INTO instruments (
            id, canonical_key, market, symbol, name, currency, price_unit, asset_class, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          instId,
          canonicalKey,
          market,
          displaySymbol,
          displayName,
          assetCurrency,
          priceUnit,
          assetClass,
          nowIso,
          nowIso
        )
        instRow = this.engine.get<{ id: string }>(
          'SELECT id FROM instruments WHERE canonical_key = ?',
          canonicalKey
        ) ?? { id: instId }
      }

      // Look up existing account-scoped asset by (account_id, instrument_id) or (account_id, UPPER(symbol))
      let assetRow = this.engine.get<{
        id: string
        group_id: string | null
        include_in_investment: number
      }>(
        `SELECT id, group_id, include_in_investment
         FROM assets
         WHERE account_id = ? AND archived = 0
           AND (instrument_id = ? OR UPPER(symbol) = UPPER(?))
         LIMIT 1`,
        account.id,
        instRow.id,
        displaySymbol
      )

      const includeInInv = isNonInvestmentAssetClass(assetClass)
        ? false
        : account.includeInInvestment

      if (!assetRow) {
        const newAssetId =
          explicitAssetId ??
          `ast-sync-${crypto.createHash('sha256').update(`${account.id}|${canonicalKey}`).digest('hex').slice(0, 16)}`
        this.engine.run(
          `INSERT OR IGNORE INTO assets (
            id, symbol, market, asset_class, name, currency, price_unit, quote_mode,
            tracking_mode, lot_size_scaled, allow_fractional, min_trade_minor,
            default_fee_bps, include_in_investment, account_id, group_id, instrument_id, metadata_json, archived
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'auto', 'ledger', ?, 1, 0, 0, ?, ?, ?, ?, NULL, 0)`,
          newAssetId,
          displaySymbol,
          market,
          assetClass,
          displayName,
          assetCurrency,
          priceUnit,
          QTY_SCALE,
          includeInInv ? 1 : 0,
          account.id,
          account.groupId,
          instRow.id
        )
        assetRow = {
          id: newAssetId,
          group_id: account.groupId,
          include_in_investment: includeInInv ? 1 : 0
        }
      }

      return {
        assetId: assetRow.id,
        instrumentId: instRow.id,
        groupId: assetRow.group_id ?? account.groupId,
        includeInInvestment: Number(assetRow.include_in_investment) === 1
      }
    }

    let materializedAny = false
    let earliestMaterializedDate: string | null = null

    // Pass 1: Accounts
    for (const op of orderedEffective) {
      if (op.opType === 'ACCOUNT_CREATE' || op.opType === 'ACCOUNT_UPDATE') {
        const accId = getPayloadAccountId(op) ?? op.entityId
        if (!accId) continue
        ensureAccount(
          accId,
          {
            name: typeof op.payload.name === 'string' ? op.payload.name : undefined,
            institution:
              typeof op.payload.institution === 'string' ? op.payload.institution : undefined,
            accountType:
              typeof op.payload.accountType === 'string' ? op.payload.accountType : undefined,
            defaultCurrency:
              typeof op.payload.defaultCurrency === 'string' || typeof op.payload.currency === 'string'
                ? resolveCurrency(op.payload.defaultCurrency ?? op.payload.currency)
                : undefined,
            defaultTrackingMode:
              typeof op.payload.defaultTrackingMode === 'string'
                ? op.payload.defaultTrackingMode
                : typeof op.payload.trackingMode === 'string'
                  ? op.payload.trackingMode
                  : undefined,
            isLiquidCash:
              typeof op.payload.isLiquidCash === 'boolean' ? op.payload.isLiquidCash : undefined,
            includeInInvestment:
              typeof op.payload.includeInInvestment === 'boolean'
                ? op.payload.includeInInvestment
                : undefined,
            notes:
              typeof op.payload.notes === 'string'
                ? op.payload.notes
                : typeof op.payload.note === 'string'
                  ? op.payload.note
                  : undefined,
            archived: typeof op.payload.archived === 'boolean' ? op.payload.archived : undefined
          },
          true
        )
        materializedAny = true
      } else if (op.opType === 'ACCOUNT_ARCHIVE') {
        const accId = getPayloadAccountId(op) ?? op.entityId
        if (!accId) continue
        const res = this.engine.run('UPDATE accounts SET archived = 1 WHERE id = ?', accId)
        if (Number(res.changes) > 0) materializedAny = true
      }
    }

    // Pass 2: Assets / Instruments
    for (const op of orderedEffective) {
      if (op.opType === 'ASSET_UPSERT' || op.opType === 'INSTRUMENT_UPSERT') {
        const accId = getPayloadAccountId(op)
        if (!accId) continue
        const currency = resolveCurrency(op.payload.currency)
        const acc = ensureAccount(accId, { defaultCurrency: currency }, false)
        const resolved = resolveInstrumentAndAsset(
          acc,
          { ...op.payload, assetId: op.opType === 'ASSET_UPSERT' ? op.entityId : op.payload.assetId },
          currency
        )
        if (resolved) materializedAny = true
      }
    }

    // Pass 3: Economic Events & Reversals (idempotently skip already materialized source_operation_id)
    const MATERIALIZABLE_LEDGER_TYPES = new Set<string>([
      'BUY',
      'SELL',
      'DIVIDEND',
      'INTEREST',
      'DIVIDEND_TAX_ADJUSTMENT',
      'DRIP',
      'FEE',
      'SPLIT',
      'TRANSFER_INTERNAL',
      'TRANSFER_EXTERNAL',
      'OPENING_POSITION',
      'LEGACY_MATCHED',
      'DEPOSIT',
      'WITHDRAW',
      'CONTRIBUTION',
      'REDEMPTION',
      'VALUATION',
      'FUND_SUBSCRIBE_PENDING',
      'FUND_SUBSCRIBE_CONFIRM',
      'REPAYMENT',
      'CALIBRATION',
      'CALIBRATE_SHARES',
      'REVERSAL'
    ])
    const POSITION_OPS = new Set<string>([
      'BUY',
      'SELL',
      'OPENING_POSITION',
      'LEGACY_MATCHED',
      'TRANSFER_EXTERNAL',
      'DIVIDEND',
      'INTEREST',
      'DRIP',
      'SPLIT',
      'FUND_SUBSCRIBE_PENDING',
      'FUND_SUBSCRIBE_CONFIRM',
      'CALIBRATION',
      'CALIBRATE_SHARES'
    ])

    const resolveCanonicalEventId = (startId: string): string => {
      let cur = startId
      const visited = new Set<string>()
      while (evaluated.duplicateEventIdToCanonical.has(cur) && !visited.has(cur)) {
        visited.add(cur)
        cur = evaluated.duplicateEventIdToCanonical.get(cur)!
      }
      return cur
    }

    const resolveCanonicalLedgerEventRow = (
      rawTargetEventId: string
    ): { id: string; event_type: string; event_date: string } | undefined => {
      const canonicalTargetId = resolveCanonicalEventId(rawTargetEventId)
      const direct =
        this.engine.get<{ id: string; event_type: string; event_date: string }>(
          'SELECT id, event_type, event_date FROM ledger_events WHERE id = ?',
          rawTargetEventId
        ) ??
        (canonicalTargetId !== rawTargetEventId
          ? this.engine.get<{ id: string; event_type: string; event_date: string }>(
              'SELECT id, event_type, event_date FROM ledger_events WHERE id = ?',
              canonicalTargetId
            )
          : undefined)
      if (direct) return direct

      const origOp = allOps.find(
        (candidate) =>
          ECONOMIC_OP_TYPES.has(candidate.opType) &&
          (candidate.entityId === rawTargetEventId || candidate.entityId === canonicalTargetId)
      )
      if (!origOp) return undefined
      const inst =
        typeof origOp.payload.institutionCode === 'string'
          ? origOp.payload.institutionCode.trim()
          : ''
      const extAcc =
        typeof origOp.payload.externalAccountRef === 'string'
          ? origOp.payload.externalAccountRef.trim()
          : ''
      const extTxRaw = origOp.payload.brokerOrderId ?? origOp.payload.externalTxId
      const extTx = typeof extTxRaw === 'string' ? extTxRaw.trim() : ''
      if (!inst || !extAcc || !extTx) return undefined
      return this.engine.get<{ id: string; event_type: string; event_date: string }>(
        `SELECT id, event_type, event_date FROM ledger_events
         WHERE institution_code = ?
           AND external_account_ref = ?
           AND external_tx_id = ?
           AND event_type != 'REVERSAL'
         LIMIT 1`,
        inst,
        extAcc,
        extTx
      )
    }

    const applyEvaluatedTxStateToMaterializedRow = (
      targetRow: { id: string; event_type: string; event_date: string },
      txState: ProjectedTransactionState
    ): void => {
      const p = txState.payload
      const currency = resolveCurrency(p.currency ?? txState.currency)
      const nextDate = txState.businessDate || targetRow.event_date
      const nextNote =
        typeof p.note === 'string' ? p.note : typeof p.memo === 'string' ? p.memo : undefined

      if (nextNote !== undefined) {
        this.engine.run(
          'UPDATE ledger_events SET event_date = ?, note = ? WHERE id = ?',
          nextDate,
          nextNote,
          targetRow.id
        )
      } else {
        this.engine.run(
          'UPDATE ledger_events SET event_date = ? WHERE id = ?',
          nextDate,
          targetRow.id
        )
      }

      const qtyBig = parseQtyScaled(p)
      const absQtyScaled = toSafeNumber(qtyBig < 0n ? -qtyBig : qtyBig, 'sync.edit.qty')
      const unitPriceScaled = toSafeNumber(parseUnitPriceScaled(p), 'sync.edit.unitPrice')
      const rawGrossBig =
        p.grossAmount !== undefined && p.grossAmount !== null
          ? parseMinor(p, 'grossAmount', currency)
          : parseMinor(p, 'amount', currency)
      const computedGrossMinor =
        rawGrossBig !== 0n
          ? toSafeNumber(rawGrossBig < 0n ? -rawGrossBig : rawGrossBig, 'sync.edit.gross')
          : absQtyScaled > 0 && unitPriceScaled > 0
            ? calcGrossMinor(absQtyScaled, unitPriceScaled, currency)
            : 0
      const rawFeeBig = parseMinor(p, 'fee', currency)
      const feeMinor = toSafeNumber(rawFeeBig < 0n ? -rawFeeBig : rawFeeBig, 'sync.edit.fee')
      const rawTaxBig = parseMinor(p, 'tax', currency)
      const taxMinor = toSafeNumber(rawTaxBig < 0n ? -rawTaxBig : rawTaxBig, 'sync.edit.tax')

      const posRow = this.engine.get<{
        id: string
        tx_fx_rate_micros: number
        quantity_delta_scaled: number
      }>('SELECT id, tx_fx_rate_micros, quantity_delta_scaled FROM position_entries WHERE event_id = ? LIMIT 1', targetRow.id)
      if (posRow) {
        const fxRate = Number.isSafeInteger(posRow.tx_fx_rate_micros) && posRow.tx_fx_rate_micros > 0
          ? posRow.tx_fx_rate_micros
          : FX_SCALE
        const signedQty =
          txState.opType === 'SELL'
            ? -absQtyScaled
            : txState.opType === 'CALIBRATION' || txState.opType === 'CALIBRATE_SHARES'
              ? toSafeNumber(qtyBig, 'sync.edit.calibQty')
              : absQtyScaled
        const baseAmountMinor =
          currency === baseCurrency
            ? computedGrossMinor
            : convertMinorCurrency(computedGrossMinor, currency, baseCurrency, fxRate)
        this.engine.run(
          `UPDATE position_entries
           SET quantity_delta_scaled = ?, unit_price_scaled = ?, gross_amount_minor = ?,
               fee_minor = ?, tax_minor = ?, base_amount_minor = ?
           WHERE id = ?`,
          signedQty,
          unitPriceScaled,
          computedGrossMinor,
          feeMinor,
          taxMinor,
          baseAmountMinor,
          posRow.id
        )
      }

      const cashRow = this.engine.get<{
        id: string
        tx_fx_rate_micros: number
      }>('SELECT id, tx_fx_rate_micros FROM cash_entries WHERE event_id = ? LIMIT 1', targetRow.id)
      if (cashRow) {
        const fxRate = Number.isSafeInteger(cashRow.tx_fx_rate_micros) && cashRow.tx_fx_rate_micros > 0
          ? cashRow.tx_fx_rate_micros
          : FX_SCALE
        let nextCashDelta = 0
        if (txState.opType === 'BUY' || txState.opType === 'FUND_SUBSCRIBE_PENDING') {
          nextCashDelta = -(computedGrossMinor + feeMinor + taxMinor)
        } else if (txState.opType === 'SELL') {
          nextCashDelta = computedGrossMinor - feeMinor - taxMinor
        } else if (txState.opType === 'DEPOSIT' || txState.opType === 'DIVIDEND' || txState.opType === 'INTEREST') {
          nextCashDelta = computedGrossMinor - feeMinor - taxMinor
        } else if (txState.opType === 'WITHDRAW') {
          nextCashDelta = -(computedGrossMinor + feeMinor + taxMinor)
        } else if (txState.opType === 'FEE' || txState.opType === 'DIVIDEND_TAX_ADJUSTMENT') {
          nextCashDelta = -(feeMinor + taxMinor > 0 ? feeMinor + taxMinor : computedGrossMinor)
        }
        if (nextCashDelta !== 0) {
          const absCash = Math.abs(nextCashDelta)
          const absBase =
            currency === baseCurrency
              ? absCash
              : convertMinorCurrency(absCash, currency, baseCurrency, fxRate)
          const signedBase = nextCashDelta < 0 ? -absBase : absBase
          this.engine.run(
            `UPDATE cash_entries
             SET amount_delta_minor = ?, base_amount_minor = ?
             WHERE id = ?`,
            nextCashDelta,
            signedBase,
            cashRow.id
          )
        }
      }
    }

    for (const op of orderedEffective) {
      if (op.opType === 'EDIT_NON_ECONOMIC') {
        const rawTargetId = String(op.payload.targetEntityId ?? op.entityId)
        const targetRow = resolveCanonicalLedgerEventRow(rawTargetId)
        if (!targetRow) continue
        const canonicalId = resolveCanonicalEventId(rawTargetId)
        const txState =
          evaluated.transactionsByEntity.get(canonicalId) ??
          evaluated.transactionsByEntity.get(targetRow.id)
        const effectiveNote =
          typeof txState?.payload?.note === 'string'
            ? txState.payload.note
            : typeof txState?.payload?.memo === 'string'
              ? txState.payload.memo
              : typeof op.payload.note === 'string'
                ? op.payload.note
                : typeof op.payload.memo === 'string'
                  ? op.payload.memo
                  : null
        if (effectiveNote !== null) {
          const res = this.engine.run(
            'UPDATE ledger_events SET note = ? WHERE id = ?',
            effectiveNote,
            targetRow.id
          )
          if (Number(res.changes) > 0) materializedAny = true
        }
        continue
      }

      if (op.opType === 'EDIT_ECONOMIC') {
        const rawTargetId = String(op.payload.targetEntityId ?? op.entityId)
        const targetRow = resolveCanonicalLedgerEventRow(rawTargetId)
        if (!targetRow) continue
        const canonicalId = resolveCanonicalEventId(rawTargetId)
        const txState =
          evaluated.transactionsByEntity.get(canonicalId) ??
          evaluated.transactionsByEntity.get(targetRow.id)
        if (txState && !txState.reversed && !txState.quarantined) {
          applyEvaluatedTxStateToMaterializedRow(targetRow, txState)
          materializedAny = true
          if (!earliestMaterializedDate || txState.businessDate < earliestMaterializedDate) {
            earliestMaterializedDate = txState.businessDate
          }
        }
        continue
      }

      if (!MATERIALIZABLE_LEDGER_TYPES.has(op.opType)) continue

      // Idempotency guard 1: already materialized by source_operation_id
      const existingBySource = this.engine.get<{ id: string }>(
        'SELECT id FROM ledger_events WHERE source_operation_id = ? LIMIT 1',
        op.operationId
      )
      if (existingBySource) continue

      if (op.opType === 'REVERSAL') {
        const rawTargetEventId = String(
          op.payload.reversesEventId ??
            op.payload.reversesEntityId ??
            op.payload.targetEntityId ??
            op.entityId
        )
        const targetRow = resolveCanonicalLedgerEventRow(rawTargetEventId)
        if (!targetRow) continue
        const alreadyRev = this.engine.get<{ id: string }>(
          `SELECT id FROM ledger_events WHERE event_type = 'REVERSAL' AND reverses_event_id = ? LIMIT 1`,
          targetRow.id
        )
        if (alreadyRev) continue

        const revEventId = `evt-sync-rev-${op.operationId.slice(0, 16)}`
        const note =
          typeof op.payload.reason === 'string'
            ? op.payload.reason
            : typeof op.payload.note === 'string'
              ? op.payload.note
              : null
        this.engine.run(
          `INSERT OR IGNORE INTO ledger_events (
            id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
            batch_id, source_operation_id, operation_hash, op_priority_rank,
            source, content_fingerprint, note, created_at
          ) VALUES (?, 'REVERSAL', ?, 0, ?, NULL, ?, ?, ?, 20, 'system', ?, ?, ?)`,
          revEventId,
          targetRow.event_date,
          targetRow.id,
          op.batchId,
          op.operationId,
          op.operationHash,
          op.operationHash.slice(0, 16),
          note,
          op.recordedAtUtc || nowIso
        )

        // Negate position & cash entries of target event so Desktop projection stays balanced
        const origPos = this.engine.all<{
          id: string
          asset_id: string
          account_id: string
          group_id_snapshot: string
          include_in_investment_snapshot: number
          quantity_delta_scaled: number
          unit_price_scaled: number
          gross_amount_minor: number
          fee_minor: number
          tax_minor: number
          currency: CurrencyCode
          tx_fx_rate_micros: number
          base_amount_minor: number
          cost_basis_override_minor: number | null
          pending_status: string
        }>('SELECT * FROM position_entries WHERE event_id = ?', targetRow.id)
        for (let i = 0; i < origPos.length; i += 1) {
          const p = origPos[i]
          this.engine.run(
            `INSERT OR IGNORE INTO position_entries (
              id, event_id, asset_id, account_id, group_id_snapshot,
              include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled,
              gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros,
              base_amount_minor, cost_basis_override_minor, split_ratio_micros, pending_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
            `pos-sync-rev-${op.operationId.slice(0, 12)}-${i}`,
            revEventId,
            p.asset_id,
            p.account_id,
            p.group_id_snapshot,
            p.include_in_investment_snapshot,
            -p.quantity_delta_scaled,
            p.unit_price_scaled,
            -p.gross_amount_minor,
            -p.fee_minor,
            -p.tax_minor,
            p.currency,
            p.tx_fx_rate_micros,
            -p.base_amount_minor,
            p.cost_basis_override_minor !== null ? -p.cost_basis_override_minor : null,
            p.pending_status
          )
        }

        const origCash = this.engine.all<{
          id: string
          account_id: string
          group_id_snapshot: string
          include_in_investment_snapshot: number
          currency: CurrencyCode
          amount_delta_minor: number
          tx_fx_rate_micros: number
          base_amount_minor: number
          settlement_status: string
        }>('SELECT * FROM cash_entries WHERE event_id = ?', targetRow.id)
        for (let i = 0; i < origCash.length; i += 1) {
          const c = origCash[i]
          this.engine.run(
            `INSERT OR IGNORE INTO cash_entries (
              id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
              currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
              settlement_status, entry_role
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reversal')`,
            `cash-sync-rev-${op.operationId.slice(0, 12)}-${i}`,
            revEventId,
            c.account_id,
            c.group_id_snapshot,
            c.include_in_investment_snapshot,
            c.currency,
            -c.amount_delta_minor,
            c.tx_fx_rate_micros,
            -c.base_amount_minor,
            c.settlement_status
          )
        }

        materializedAny = true
        if (!earliestMaterializedDate || targetRow.event_date < earliestMaterializedDate) {
          earliestMaterializedDate = targetRow.event_date
        }
        continue
      }

      // Skip local Desktop events whose entityId was already inserted by persistWritePlan
      // (unless this is the 2nd leg of an atomic batchId TRANSFER_INTERNAL!)
      const existingById = this.engine.get<{ id: string }>(
        'SELECT id FROM ledger_events WHERE id = ? LIMIT 1',
        op.entityId
      )
      if (existingById && !(op.opType === 'TRANSFER_INTERNAL' && op.batchId != null)) {
        continue
      }

      const accId = getPayloadAccountId(op)
      if (!accId) continue
      const p = op.payload
      const currency = resolveCurrency(p.currency)
      const account = ensureAccount(
        accId,
        {
          name: typeof p.accountName === 'string' ? p.accountName : undefined,
          defaultCurrency: currency
        },
        false
      )

      const isPendingOrder = isPendingOtcConfirmationOp(op.opType, p)
      const ledgerEventType =
        op.opType === 'CALIBRATE_SHARES'
          ? 'CALIBRATION'
          : isPendingOrder && op.opType === 'BUY'
            ? 'FUND_SUBSCRIBE_PENDING'
            : op.opType
      const eventId =
        !existingById && op.entityId.trim().length > 0
          ? op.entityId
          : `evt-sync-${op.operationId.slice(0, 16)}`
      const qtyBig = parseQtyScaled(p)
      const absQtyScaled = toSafeNumber(qtyBig < 0n ? -qtyBig : qtyBig, 'sync.qty')
      const unitPriceScaled = toSafeNumber(parseUnitPriceScaled(p), 'sync.unitPrice')
      const rawGrossBig =
        p.grossAmount !== undefined && p.grossAmount !== null
          ? parseMinor(p, 'grossAmount', currency)
          : parseMinor(p, 'amount', currency)
      const computedGrossMinor =
        rawGrossBig !== 0n
          ? toSafeNumber(rawGrossBig < 0n ? -rawGrossBig : rawGrossBig, 'sync.gross')
          : absQtyScaled > 0 && unitPriceScaled > 0
            ? calcGrossMinor(absQtyScaled, unitPriceScaled, currency)
            : 0
      const feeMinor = toSafeNumber(
        parseMinor(p, 'fee', currency) < 0n ? -parseMinor(p, 'fee', currency) : parseMinor(p, 'fee', currency),
        'sync.fee'
      )
      const taxMinor = toSafeNumber(
        parseMinor(p, 'tax', currency) < 0n ? -parseMinor(p, 'tax', currency) : parseMinor(p, 'tax', currency),
        'sync.tax'
      )

      // Round 6 R6-20: Resolve transaction FX without silently fabricating 1:1 base-currency valuation!
      let txFxRateMicros: number | null = currency === baseCurrency ? FX_SCALE : null
      if (txFxRateMicros === null && typeof p.txFxRate === 'string' && p.txFxRate.trim().length > 0) {
        try {
          const parsedFx = toSafeNumber(
            parseDecimalToScaledBigIntStrict(p.txFxRate.trim(), 6, 'txFxRate'),
            'sync.txFxRate'
          )
          if (parsedFx > 0) txFxRateMicros = parsedFx
        } catch {
          txFxRateMicros = null
        }
      } else if (
        txFxRateMicros === null &&
        typeof p.txFxRateMicros === 'number' &&
        Number.isSafeInteger(p.txFxRateMicros) &&
        p.txFxRateMicros > 0
      ) {
        txFxRateMicros = p.txFxRateMicros
      }

      if (txFxRateMicros === null && currency !== baseCurrency) {
        const directPair = `${currency}/${baseCurrency}`
        const inversePair = `${baseCurrency}/${currency}`
        // 1) Historical point-in-time FX strictly <= op.businessDate (anti-lookahead)
        const histDirect = this.engine.get<{ rate_micros: number }>(
          'SELECT rate_micros FROM fx_history WHERE pair = ? AND rate_date <= ? ORDER BY rate_date DESC LIMIT 1',
          directPair,
          op.businessDate
        )
        if (histDirect && Number.isSafeInteger(histDirect.rate_micros) && histDirect.rate_micros > 0) {
          txFxRateMicros = histDirect.rate_micros
        } else {
          const histInv = this.engine.get<{ rate_micros: number }>(
            'SELECT rate_micros FROM fx_history WHERE pair = ? AND rate_date <= ? ORDER BY rate_date DESC LIMIT 1',
            inversePair,
            op.businessDate
          )
          if (histInv && Number.isSafeInteger(histInv.rate_micros) && histInv.rate_micros > 0) {
            txFxRateMicros = Math.max(1, Math.round((FX_SCALE * FX_SCALE) / histInv.rate_micros))
          }
        }
        // 2) Live fx_rates cache ONLY when op.businessDate >= today OR rate quote_at <= op.businessDate
        if (txFxRateMicros === null) {
          const todayIso = nowIso.slice(0, 10)
          const liveDirect = this.engine.get<{ eff_rate: number; quote_date: string }>(
            `SELECT COALESCE(manual_override_micros, rate_micros) AS eff_rate, substr(quote_at, 1, 10) AS quote_date
             FROM fx_rates WHERE pair = ? LIMIT 1`,
            directPair
          )
          if (
            liveDirect &&
            Number.isSafeInteger(liveDirect.eff_rate) &&
            liveDirect.eff_rate > 0 &&
            (op.businessDate >= todayIso || liveDirect.quote_date <= op.businessDate)
          ) {
            txFxRateMicros = liveDirect.eff_rate
          } else {
            const liveInv = this.engine.get<{ eff_rate: number; quote_date: string }>(
              `SELECT COALESCE(manual_override_micros, rate_micros) AS eff_rate, substr(quote_at, 1, 10) AS quote_date
               FROM fx_rates WHERE pair = ? LIMIT 1`,
              inversePair
            )
            if (
              liveInv &&
              Number.isSafeInteger(liveInv.eff_rate) &&
              liveInv.eff_rate > 0 &&
              (op.businessDate >= todayIso || liveInv.quote_date <= op.businessDate)
            ) {
              txFxRateMicros = Math.max(1, Math.round((FX_SCALE * FX_SCALE) / liveInv.eff_rate))
            }
          }
        }
      }

      const fxResolved = currency === baseCurrency || txFxRateMicros !== null
      const storedTxFxRateMicros = txFxRateMicros ?? FX_SCALE

      const note =
        typeof p.note === 'string' ? p.note : typeof p.memo === 'string' ? p.memo : null
      const linkCash = p.linkCashAccount !== false && p.settleCashAutomatically !== false
      const transferPairId =
        op.opType === 'FUND_SUBSCRIBE_CONFIRM'
          ? (typeof p.pendingEventId === 'string' && p.pendingEventId.trim().length > 0
              ? p.pendingEventId.trim()
              : typeof p.relatedEventId === 'string' && p.relatedEventId.trim().length > 0
                ? p.relatedEventId.trim()
                : op.batchId)
          : op.batchId

      const evInsertRes = this.engine.run(
        `INSERT OR IGNORE INTO ledger_events (
          id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
          batch_id, source_operation_id, operation_hash, op_priority_rank,
          source, institution_code, external_account_ref, external_tx_id,
          content_fingerprint, note, created_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 20, 'system', ?, ?, ?, ?, ?, ?)`,
        eventId,
        ledgerEventType,
        op.businessDate,
        op.intradaySequence ?? 0,
        transferPairId,
        op.batchId,
        op.operationId,
        op.operationHash,
        typeof p.institutionCode === 'string' ? p.institutionCode : null,
        typeof p.externalAccountRef === 'string' ? p.externalAccountRef : null,
        typeof p.brokerOrderId === 'string'
          ? p.brokerOrderId
          : typeof p.externalTxId === 'string'
            ? p.externalTxId
            : null,
        op.operationHash.slice(0, 16),
        note,
        op.recordedAtUtc || nowIso
      )
      if (Number(evInsertRes.changes) === 0) {
        continue
      }

      // Position entry materialization
      if (POSITION_OPS.has(op.opType)) {
        const resolvedInst = resolveInstrumentAndAsset(account, p, currency)
        if (resolvedInst) {
          const isPendingBuySubscribe =
            isPendingOrder && (op.opType === 'BUY' || op.opType === 'FUND_SUBSCRIBE_PENDING')
          const signedQty = isPendingBuySubscribe
            ? 0
            : op.opType === 'SELL'
              ? -absQtyScaled
              : op.opType === 'CALIBRATION' || op.opType === 'CALIBRATE_SHARES'
                ? toSafeNumber(qtyBig, 'sync.calQty')
                : absQtyScaled
          const totalOutlayMinor =
            op.opType === 'BUY' || op.opType === 'OPENING_POSITION' || op.opType === 'FUND_SUBSCRIBE_PENDING'
              ? computedGrossMinor + feeMinor + taxMinor
              : computedGrossMinor
          const posBaseMinor =
            currency === baseCurrency
              ? totalOutlayMinor
              : fxResolved && txFxRateMicros !== null
                ? convertMinorCurrency(totalOutlayMinor, currency, baseCurrency, txFxRateMicros)
                : 0
          const pendingStatus = isPendingOrder ? 'pending_confirm' : 'settled'

          let splitRatioMicros: number | null = null
          if (op.opType === 'SPLIT') {
            if (typeof p.splitRatioMicros === 'number' && Number.isSafeInteger(p.splitRatioMicros) && p.splitRatioMicros > 0) {
              splitRatioMicros = p.splitRatioMicros
            } else if (typeof p.splitRatio === 'string' && p.splitRatio.trim().length > 0) {
              try {
                const sr = toSafeNumber(
                  parseDecimalToScaledBigIntStrict(p.splitRatio.trim(), 6, 'splitRatio'),
                  'sync.splitRatio'
                )
                if (sr > 0) splitRatioMicros = sr
              } catch {
                splitRatioMicros = null
              }
            }
          }

          this.engine.run(
            `INSERT OR IGNORE INTO position_entries (
              id, event_id, asset_id, account_id, group_id_snapshot,
              include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled,
              gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros,
              base_amount_minor, cost_basis_override_minor, split_ratio_micros, pending_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            `pos-sync-${op.operationId.slice(0, 16)}`,
            eventId,
            resolvedInst.assetId,
            account.id,
            resolvedInst.groupId,
            resolvedInst.includeInInvestment ? 1 : 0,
            signedQty,
            unitPriceScaled,
            computedGrossMinor,
            feeMinor,
            taxMinor,
            currency,
            storedTxFxRateMicros,
            posBaseMinor,
            op.opType === 'OPENING_POSITION' || op.opType === 'LEGACY_MATCHED' || op.opType === 'TRANSFER_EXTERNAL'
              ? totalOutlayMinor
              : null,
            splitRatioMicros,
            pendingStatus
          )
        }
      }

      // Cash entry materialization (strictly zero cash entry for OPENING_POSITION / CALIBRATION!)
      let cashDeltaMinor = 0
      let entryRole:
        | 'trade_settlement'
        | 'dividend'
        | 'fee_tax'
        | 'deposit_withdraw'
        | 'internal_transfer'
        | null = null
      let cashSettlementStatus: 'settled' | 'unsettled' | 'frozen' = 'settled'

      if (op.opType === 'DEPOSIT') {
        cashDeltaMinor = computedGrossMinor
        entryRole = 'deposit_withdraw'
      } else if (op.opType === 'WITHDRAW') {
        cashDeltaMinor = -computedGrossMinor
        entryRole = 'deposit_withdraw'
      } else if (op.opType === 'DIVIDEND' || op.opType === 'INTEREST') {
        if (linkCash) {
          cashDeltaMinor = computedGrossMinor - feeMinor - taxMinor
          entryRole = 'dividend'
        }
      } else if (op.opType === 'FEE') {
        if (linkCash) {
          cashDeltaMinor = -(feeMinor + taxMinor > 0 ? feeMinor + taxMinor : computedGrossMinor)
          entryRole = 'fee_tax'
        }
      } else if ((op.opType === 'BUY' || op.opType === 'FUND_SUBSCRIBE_PENDING') && linkCash) {
        cashDeltaMinor = -(computedGrossMinor + feeMinor + taxMinor)
        entryRole = 'trade_settlement'
        if (isPendingOrder) cashSettlementStatus = 'frozen'
      } else if (op.opType === 'SELL' && linkCash) {
        if (!isPendingOrder) {
          cashDeltaMinor = computedGrossMinor - feeMinor - taxMinor
          entryRole = 'trade_settlement'
        }
      } else if (op.opType === 'TRANSFER_INTERNAL') {
        const rawDir = String(
          p.transferDirection ??
            p.direction ??
            (p.leg === 'outgoing' ? 'out' : p.leg === 'incoming' ? 'in' : '')
        ).toLowerCase()
        if (rawDir === 'out' || rawDir === 'outgoing' || rawGrossBig < 0n) {
          cashDeltaMinor = -(computedGrossMinor + feeMinor)
        } else {
          cashDeltaMinor = computedGrossMinor
        }
        entryRole = 'internal_transfer'
      }

      if (cashDeltaMinor !== 0 && entryRole) {
        const cashBaseMinor =
          currency === baseCurrency
            ? cashDeltaMinor
            : fxResolved && txFxRateMicros !== null
              ? convertMinorCurrency(cashDeltaMinor, currency, baseCurrency, txFxRateMicros)
              : 0
        this.engine.run(
          `INSERT OR IGNORE INTO cash_entries (
            id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
            currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
            settlement_status, entry_role
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          `cash-sync-${op.operationId.slice(0, 16)}`,
          eventId,
          account.id,
          account.groupId,
          account.includeInInvestment ? 1 : 0,
          currency,
          cashDeltaMinor,
          storedTxFxRateMicros,
          cashBaseMinor,
          cashSettlementStatus,
          entryRole
        )
      }

      materializedAny = true
      if (!earliestMaterializedDate || op.businessDate < earliestMaterializedDate) {
        earliestMaterializedDate = op.businessDate
      }
    }

    // Pass 4: Re-apply canonical effective EDIT_ECONOMIC / EDIT_NON_ECONOMIC state onto all
    // materialized surviving rows so back-dated or out-of-order edits always converge 1:1 with evaluated state.
    for (const op of orderedEffective) {
      if (op.opType !== 'EDIT_ECONOMIC' && op.opType !== 'EDIT_NON_ECONOMIC') continue
      const rawTargetId = String(op.payload.targetEntityId ?? op.entityId)
      const targetRow = resolveCanonicalLedgerEventRow(rawTargetId)
      if (!targetRow) continue
      const canonicalId = resolveCanonicalEventId(rawTargetId)
      const txState =
        evaluated.transactionsByEntity.get(canonicalId) ??
        evaluated.transactionsByEntity.get(targetRow.id)
      if (op.opType === 'EDIT_ECONOMIC' && txState && !txState.reversed && !txState.quarantined) {
        applyEvaluatedTxStateToMaterializedRow(targetRow, txState)
        materializedAny = true
        if (!earliestMaterializedDate || txState.businessDate < earliestMaterializedDate) {
          earliestMaterializedDate = txState.businessDate
        }
      } else if (op.opType === 'EDIT_NON_ECONOMIC') {
        const effectiveNote =
          typeof txState?.payload?.note === 'string'
            ? txState.payload.note
            : typeof txState?.payload?.memo === 'string'
              ? txState.payload.memo
              : typeof op.payload.note === 'string'
                ? op.payload.note
                : typeof op.payload.memo === 'string'
                  ? op.payload.memo
                  : null
        if (effectiveNote !== null) {
          const res = this.engine.run(
            'UPDATE ledger_events SET note = ? WHERE id = ?',
            effectiveNote,
            targetRow.id
          )
          if (Number(res.changes) > 0) materializedAny = true
        }
      }
    }

    if (materializedAny) {
      if (earliestMaterializedDate) {
        this.engine.run(
          'UPDATE portfolio_snapshots SET recalc_dirty = 1 WHERE snapshot_date >= ?',
          earliestMaterializedDate
        )
      }
      const genRow = this.engine.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        META_KEYS.LEDGER_GENERATION
      )
      let currentGen = 1
      if (genRow) {
        try {
          const n = JSON.parse(genRow.value_json)
          if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 1) currentGen = n
        } catch {
          currentGen = 1
        }
      }
      this.engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_GENERATION,
        JSON.stringify(currentGen + 1),
        nowIso
      )
    }
  }

  private persistSecurityOrProtocolConflict(input: {
    conflictKind: ConflictKind
    bucketType: 'security' | 'protocol'
    bucketKey: string
    op: ImmutableLedgerOperation
    detail: string
  }): string {
    const nowIso = this.nowProvider().toISOString()
    const conflictId = deterministicConflictId(input.conflictKind, input.bucketKey, [
      input.op.operationId
    ])
    this.engine.run(
      `INSERT INTO sync_conflicts (
        conflict_id, conflict_kind, bucket_type, bucket_key,
        entity_type, entity_id, account_id, instrument_id, currency,
        baseline_op_id, conflicting_op_ids_json, details_json,
        local_committed_impacted, status, resolution_op_id, resolved_decision_json,
        detected_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, 'open', NULL, NULL, ?, NULL)
      ON CONFLICT(conflict_id) DO UPDATE SET
        details_json = excluded.details_json`,
      conflictId,
      input.conflictKind,
      input.bucketType,
      input.bucketKey,
      input.op.entityType,
      input.op.entityId,
      getPayloadAccountId(input.op),
      getPayloadInstrumentId(input.op),
      parseOptionalCurrency(input.op.payload),
      JSON.stringify([input.op.operationId]),
      JSON.stringify({ detail: input.detail, opType: input.op.opType }),
      nowIso
    )
    return conflictId
  }

  private loadExistingAccountIds(): Set<string> {
    const set = new Set<string>()
    const accRows = this.engine.all<{ id: string }>('SELECT id FROM accounts')
    for (const r of accRows) set.add(r.id)
    const opRows = this.engine.all<{ entity_id: string }>(
      `SELECT entity_id FROM ledger_operations WHERE op_type = 'ACCOUNT_CREATE'`
    )
    for (const r of opRows) set.add(r.entity_id)
    return set
  }
}

// Re-export unit price parser for callers needing scaled valuation helper
export { parseUnitPriceScaled }
