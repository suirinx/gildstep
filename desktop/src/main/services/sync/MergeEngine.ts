// Deterministic Operation Log v1 Merge Engine (All 14 Conflict Rules, Bucket-Scoped Quarantine,
// Order-Independent Common Baseline, Atomic batchId Staging, 5-State Cursor Gap Handling).

import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import {
  canonicalJsonStringify,
  type ImmutableLedgerOperation
} from '../../../shared/engine/ledger'
import {
  mulDivHalfEven,
  parseDecimalToScaledBigIntStrict,
  parseStrictMinorUnits,
  parseStrictScaledPrice
} from '../../../shared/engine/money'
import { sortOperationsDeterministically } from '../../../shared/engine/ordering'
import type { CurrencyCode } from '../../../shared/types/domain'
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
  'ADJUSTMENT'
])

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
      for (let i = 1; i < sortedByHash.length; i++) {
        supersededOpIds.add(sortedByHash[i].operationId)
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
        for (const o of group) {
          if (res.decision.action !== 'keep_both' && !winners.has(o.operationId)) {
            supersededOpIds.add(o.operationId)
          }
        }
      }
    }
  }

  // --- Step E: Per-Entity Edits & Reversals (Rules #5, #6, #7, #8) ---
  const baseEconomicOpByEntity = new Map<string, ImmutableLedgerOperation>()
  const economicEditsByEntity = new Map<string, ImmutableLedgerOperation[]>()
  const nonEconomicEditsByEntity = new Map<string, ImmutableLedgerOperation[]>()
  const reversalsByEntity = new Map<string, ImmutableLedgerOperation[]>()

  for (const op of orderedOps) {
    if (supersededOpIds.has(op.operationId) || quarantinedOpIds.has(op.operationId)) continue
    if (ECONOMIC_OP_TYPES.has(op.opType)) {
      if (!baseEconomicOpByEntity.has(op.entityId)) {
        baseEconomicOpByEntity.set(op.entityId, op)
      }
    } else if (op.opType === 'EDIT_ECONOMIC') {
      const targetId = String(op.payload.targetEntityId ?? op.entityId)
      const list = economicEditsByEntity.get(targetId) ?? []
      list.push(op)
      economicEditsByEntity.set(targetId, list)
    } else if (op.opType === 'EDIT_NON_ECONOMIC') {
      const targetId = String(op.payload.targetEntityId ?? op.entityId)
      const list = nonEconomicEditsByEntity.get(targetId) ?? []
      list.push(op)
      nonEconomicEditsByEntity.set(targetId, list)
    } else if (op.opType === 'REVERSAL') {
      const targetId = String(op.payload.reversesEntityId ?? op.payload.targetEntityId ?? op.entityId)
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
    const gross = parseMinor(p, 'grossAmount', currency)
    const fee = parseMinor(p, 'fee', currency)
    const tax = parseMinor(p, 'tax', currency)
    const linkCash = p.linkCashAccount !== false

    let delta = 0n
    if (opType === 'DEPOSIT' || opType === 'CONTRIBUTION') {
      delta = gross
    } else if (opType === 'WITHDRAW' || opType === 'REDEMPTION' || opType === 'REPAYMENT') {
      delta = -gross
    } else if (opType === 'DIVIDEND' || opType === 'INTEREST') {
      delta = gross - fee - tax
    } else if (opType === 'FEE') {
      delta = -(fee + tax > 0n ? fee + tax : gross)
    } else if (opType === 'BUY' && linkCash) {
      delta = -(gross + fee + tax)
    } else if (opType === 'SELL' && linkCash) {
      delta = gross - fee - tax
    } else if (opType === 'TRANSFER_INTERNAL') {
      const dir = String(p.direction ?? '')
      if (dir === 'out') {
        delta = -(gross + fee)
      } else if (dir === 'in') {
        delta = gross
      } else if (p.amountDelta !== undefined) {
        delta = parseMinor(p, 'amountDelta', currency)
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
  private readonly pendingPool = new Map<string, PendingBatchOp>()
  private lastEvaluatedState: EvaluatedLedgerState | null = null

  constructor(
    engine: SqliteEngine,
    store: OperationStore,
    deviceRegistry: DeviceRegistry,
    options?: { nowProvider?: () => Date }
  ) {
    this.engine = engine
    this.store = store
    this.deviceRegistry = deviceRegistry
    this.nowProvider = options?.nowProvider ?? (() => new Date())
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
    })

    this.lastEvaluatedState = evaluated
    return evaluated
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
