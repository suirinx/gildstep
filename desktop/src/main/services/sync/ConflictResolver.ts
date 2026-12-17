// Conflict Resolver (IConflictResolver).
// Lists open/escalated/resolved conflicts from sync_conflicts and emits immutable CONFLICT_RESOLVE ops.

import { DbEngineError, type SqliteEngine } from '../../db/engine'
import type { ImmutableLedgerOperation } from '../../../shared/engine/ledger'
import type { LocalDeviceIdentityState } from './DeviceRegistry'
import type { KeyManager } from './KeyManager'
import type { MergeEngine } from './MergeEngine'
import type { OperationStore } from './OperationStore'
import type {
  ConflictBucketType,
  ConflictKind,
  ConflictResolutionDecision,
  IConflictResolver,
  SyncConflictRecord
} from './SyncContracts'

interface RawConflictRow {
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
}

export class ConflictResolver implements IConflictResolver {
  private readonly engine: SqliteEngine
  private readonly store: OperationStore
  private readonly mergeEngine: MergeEngine
  private readonly getLocalIdentity: () => LocalDeviceIdentityState
  private readonly keyManager: KeyManager
  private readonly nowProvider: () => Date

  constructor(deps: {
    engine: SqliteEngine
    store: OperationStore
    mergeEngine: MergeEngine
    getLocalIdentity: () => LocalDeviceIdentityState
    keyManager: KeyManager
    nowProvider?: () => Date
  }) {
    this.engine = deps.engine
    this.store = deps.store
    this.mergeEngine = deps.mergeEngine
    this.getLocalIdentity = deps.getLocalIdentity
    this.keyManager = deps.keyManager
    this.nowProvider = deps.nowProvider ?? (() => new Date())
  }

  public listConflicts(filter?: { status?: SyncConflictRecord['status'] }): SyncConflictRecord[] {
    const rows = filter?.status
      ? this.engine.all<RawConflictRow>(
          `SELECT * FROM sync_conflicts WHERE status = ? ORDER BY detected_at DESC, conflict_id ASC`,
          filter.status
        )
      : this.engine.all<RawConflictRow>(
          `SELECT * FROM sync_conflicts ORDER BY detected_at DESC, conflict_id ASC`
        )
    return rows.map((r) => ({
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
  }

  public getConflictById(conflictId: string): SyncConflictRecord | null {
    return this.listConflicts().find((c) => c.conflictId === conflictId) ?? null
  }

  public resolveConflict(decision: ConflictResolutionDecision): ImmutableLedgerOperation {
    return this.engine.transaction(() => this.resolveInTransaction(decision))
  }

  private resolveInTransaction(decision: ConflictResolutionDecision): ImmutableLedgerOperation {
    const existing = this.getConflictById(decision.conflictId)
    if (!existing) {
      throw new Error(`Conflict not found: ${decision.conflictId}`)
    }

    const identity = this.getLocalIdentity()
    const businessDate = this.nowProvider().toISOString().slice(0, 10)
    let normalizedWinning = decision.winningOpIds
      ? [...new Set(decision.winningOpIds)].sort()
      : undefined
    let suppressedOpId: string | undefined
    const broker = existing.conflictKind === 'broker_order_mismatch' ||
      existing.details.originalConflictKind === 'broker_order_mismatch'
    if (broker && decision.action.toLowerCase() === 'keep_both') {
      throw new DbEngineError('BROKER_CONFLICT_KEEP_BOTH_FORBIDDEN', 'Select one broker posting')
    }
    const conflictingOpIds = broker
      ? existing.conflictingOpIds.filter((id) => this.store.getOperationById(id)?.opType !== 'CONFLICT_RESOLVE')
      : existing.conflictingOpIds
    if (broker) {
      if (!normalizedWinning?.length && (decision.action === 'keep_local' || decision.action === 'keep_remote')) {
        normalizedWinning = conflictingOpIds.filter((id) => {
          const op = this.store.getOperationById(id)
          return op && (op.actorId === identity.deviceId) === (decision.action === 'keep_local')
        })
      }
      if (normalizedWinning?.length !== 1 || !conflictingOpIds.includes(normalizedWinning[0])) {
        throw new Error('Select exactly one candidate for this broker conflict')
      }
      if (conflictingOpIds.length === 2) {
        const [winner] = normalizedWinning
        suppressedOpId = conflictingOpIds.find((id) => id !== winner)
      }
    }

    const resolveOp = this.store.createSignedLocalOperation({
      ledgerId: identity.ledgerId,
      actorId: identity.deviceId,
      actorEpoch: identity.actorEpoch,
      ed25519PrivateKeyRaw: identity.keys.ed25519PrivateKeyRaw,
      keyManager: this.keyManager,
      opType: 'CONFLICT_RESOLVE',
      entityType: 'conflict',
      entityId: decision.conflictId,
      businessDate,
      payload: {
        conflictId: decision.conflictId,
        action: decision.action,
        ...(suppressedOpId ? { suppressedOpId, choice: decision.action.toUpperCase() } : {}),
        ...(normalizedWinning ? { winningOpIds: normalizedWinning } : {}),
        conflictingOpIds,
        note: decision.note ?? null
      }
    })

    // Immediately re-evaluate projections & conflict state
    this.mergeEngine.rebuildStateAndPersist()
    return resolveOp
  }
}
