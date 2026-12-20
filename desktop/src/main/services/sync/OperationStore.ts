// Operation Log v1 Store, Outbox/Inbox Persistence, and 5-State Independent Cursors.
// Implements IOperationStore and guarantees gap-safe cursor progression (101+103 without 102 keeps appliedSeq=101).

import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import {
  buildImmutableOperation,
  type ImmutableLedgerOperation
} from '../../../shared/engine/ledger'
import { KeyManager, signOperationHash } from './KeyManager'
import type {
  IOperationStore,
  SyncCursorRecord,
  SyncTransportId
} from './SyncContracts'

export interface ActorSeqRange {
  actorId: string
  actorEpoch: number
  fromSeq: number
  toSeq: number
}

export interface OutboxPacketRow {
  id: string
  operationId: string
  batchId: string | null
  keyEpoch: number
  packetHash: string
  encryptedBlob: Uint8Array
  byteLength: number
  state: 'queued' | 'uploading' | 'acked' | 'failed'
  retryCount: number
  lastErrorCode: string | null
  nextRetryAt: string | null
  createdAt: string
  updatedAt: string
}

export interface InboxEntryRow {
  id: string
  transportId: SyncTransportId
  remoteObjectRef: string
  packetHash: string
  operationId: string | null
  actorId: string | null
  actorEpoch: number | null
  actorSeq: number | null
  keyEpoch: number | null
  batchId: string | null
  encryptedBlob: Uint8Array | null
  processingState: 'received' | 'validated' | 'pending' | 'applied' | 'quarantined' | 'rejected'
  pendingReason: string | null
  errorCode: string | null
  receivedAt: string
  updatedAt: string
}

interface RawLedgerOpRow {
  operation_id: string
  protocol_version: number
  ledger_id: string
  key_epoch: number
  actor_id: string
  actor_epoch: number
  actor_seq: number
  dependencies_json: string
  hlc: string
  batch_id: string | null
  batch_size: number | null
  batch_index: number | null
  base_version: string | null
  business_date: string
  intraday_sequence: number | null
  rules_version: number
  op_type: string
  entity_type: string
  entity_id: string
  payload_json: string
  recorded_at_utc: string
  previous_hash: string
  operation_hash: string
  actor_signature_b64: string
  apply_status: 'pending' | 'applied' | 'quarantined' | 'rejected'
  quarantine_conflict_id: string | null
}

interface RawCursorRow {
  transport_id: SyncTransportId
  remote_actor_id: string
  remote_actor_epoch: number
  received_seq: number
  validated_seq: number
  applied_seq: number
  pending_count: number
  acknowledged_seq: number
  remote_change_token: string | null
  last_checkpoint_id: string | null
  last_checkpoint_acked_at: string | null
  updated_at: string
}

export interface StoredOperationRecord {
  op: ImmutableLedgerOperation
  applyStatus: 'pending' | 'applied' | 'quarantined' | 'rejected'
  quarantineConflictId: string | null
}

export class OperationStore implements IOperationStore {
  private readonly engine: SqliteEngine
  private readonly nowProvider: () => Date
  private hlcLastMs = 0
  private hlcLogicalCounter = 0

  constructor(engine: SqliteEngine, options?: { nowProvider?: () => Date }) {
    this.engine = engine
    this.nowProvider = options?.nowProvider ?? (() => new Date())
  }

  public nextHlc(actorId: string, observedHlc?: string | null): string {
    const wallMs = this.nowProvider().getTime()
    let remoteMs = 0
    let remoteCounter = 0
    if (observedHlc) {
      const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)-([0-9a-fA-F]{4})-/.exec(observedHlc)
      if (m) {
        const parsed = Date.parse(m[1])
        if (Number.isFinite(parsed)) {
          remoteMs = parsed
          remoteCounter = Number.parseInt(m[2], 16)
        }
      }
    }
    const maxMs = Math.max(wallMs, this.hlcLastMs, remoteMs)
    if (maxMs === this.hlcLastMs && maxMs === remoteMs) {
      this.hlcLogicalCounter = Math.max(this.hlcLogicalCounter, remoteCounter) + 1
    } else if (maxMs === this.hlcLastMs) {
      this.hlcLogicalCounter += 1
    } else if (maxMs === remoteMs) {
      this.hlcLogicalCounter = remoteCounter + 1
    } else {
      this.hlcLogicalCounter = 0
    }
    this.hlcLastMs = maxMs
    const iso = new Date(maxMs).toISOString()
    const counterHex = (this.hlcLogicalCounter & 0xffff).toString(16).padStart(4, '0')
    return `${iso}-${counterHex}-${actorId.slice(0, 8)}`
  }

  public getActorHead(
    actorId: string,
    actorEpoch: number
  ): { lastSeq: number; lastHash: string } {
    const row = this.engine.get<{ actor_seq: number; operation_hash: string }>(
      `SELECT actor_seq, operation_hash
       FROM ledger_operations
       WHERE actor_id = ? AND actor_epoch = ?
       ORDER BY actor_seq DESC
       LIMIT 1`,
      actorId,
      actorEpoch
    )
    return {
      lastSeq: row?.actor_seq ?? 0,
      lastHash: row?.operation_hash ?? '0'.repeat(64)
    }
  }

  public createSignedLocalOperation(input: {
    ledgerId: string
    actorId: string
    actorEpoch: number
    ed25519PrivateKeyRaw: Uint8Array
    keyManager: KeyManager
    operationId?: string
    opType: string
    entityType: string
    entityId: string
    businessDate: string
    payload: Record<string, unknown>
    intradaySequence?: number | null
    baseVersion?: string | null
    batchId?: string | null
    batchSize?: number | null
    batchIndex?: number | null
    extraDependencies?: Record<string, number>
    enqueueOutbox?: boolean
  }): ImmutableLedgerOperation {
    const nowIso = this.nowProvider().toISOString()
    const head = this.getActorHead(input.actorId, input.actorEpoch)
    const nextSeq = head.lastSeq + 1
    const deps: Record<string, number> = {
      ...this.getVersionVector(),
      ...(input.extraDependencies ?? {})
    }
    const op = buildImmutableOperation({
      ledgerId: input.ledgerId,
      operationId: input.operationId ?? crypto.randomUUID(),
      keyEpoch: input.keyManager.activeKeyEpoch,
      actorId: input.actorId,
      actorEpoch: input.actorEpoch,
      actorSequence: nextSeq,
      dependencies: deps,
      hlc: this.nextHlc(input.actorId),
      batchId: input.batchId ?? null,
      batchSize: input.batchSize ?? null,
      batchIndex: input.batchIndex ?? null,
      baseVersion: input.baseVersion ?? null,
      businessDate: input.businessDate,
      intradaySequence: input.intradaySequence ?? null,
      opType: input.opType,
      entityType: input.entityType,
      entityId: input.entityId,
      payload: input.payload,
      recordedAtUtc: nowIso,
      previousHash: head.lastHash,
      sha256Hex: (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex'),
      signOperationHash: (hashHex) => signOperationHash(hashHex, input.ed25519PrivateKeyRaw)
    })

    this.engine.transaction(() => {
      this.appendLocalOperation(op)
      if (input.enqueueOutbox !== false) {
        const packet = input.keyManager.encodePacket({
          kind: 'op_batch',
          keyEpoch: op.keyEpoch,
          plaintext: Buffer.from(JSON.stringify({ operations: [op] }), 'utf8'),
          compression: 'gzip'
        })
        const packetHash = crypto.createHash('sha256').update(packet).digest('hex')
        this.enqueueOutboxPacket({
          operationId: op.operationId,
          batchId: op.batchId,
          keyEpoch: op.keyEpoch,
          packetHash,
          encryptedBlob: packet
        })
      }
    })
    return op
  }

  public appendLocalOperation(
    op: ImmutableLedgerOperation,
    applyStatus: 'pending' | 'applied' | 'quarantined' | 'rejected' = 'applied',
    quarantineConflictId: string | null = null
  ): void {
    this.engine.run(
      `INSERT OR IGNORE INTO ledger_operations (
        operation_id, protocol_version, ledger_id, key_epoch,
        actor_id, actor_epoch, actor_seq, dependencies_json, hlc,
        batch_id, batch_size, batch_index, base_version,
        business_date, intraday_sequence, rules_version,
        op_type, entity_type, entity_id, payload_json,
        recorded_at_utc, previous_hash, operation_hash, actor_signature_b64,
        apply_status, quarantine_conflict_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      op.operationId,
      op.protocolVersion,
      op.ledgerId,
      op.keyEpoch,
      op.actorId,
      op.actorEpoch,
      op.actorSequence,
      JSON.stringify(op.dependencies),
      op.hlc,
      op.batchId,
      op.batchSize ?? null,
      op.batchIndex ?? null,
      op.baseVersion,
      op.businessDate,
      op.intradaySequence,
      op.rulesVersion,
      op.opType,
      op.entityType,
      op.entityId,
      JSON.stringify(op.payload),
      op.recordedAtUtc,
      op.previousHash,
      op.operationHash,
      op.actorSignatureB64,
      applyStatus,
      quarantineConflictId
    )
  }

  public updateOperationApplyStatus(
    operationId: string,
    applyStatus: 'pending' | 'applied' | 'quarantined' | 'rejected',
    quarantineConflictId: string | null = null
  ): void {
    this.engine.run(
      `UPDATE ledger_operations
       SET apply_status = ?, quarantine_conflict_id = ?
       WHERE operation_id = ?`,
      applyStatus,
      quarantineConflictId,
      operationId
    )
  }

  public getOperationById(operationId: string): ImmutableLedgerOperation | null {
    const row = this.engine.get<RawLedgerOpRow>(
      'SELECT * FROM ledger_operations WHERE operation_id = ?',
      operationId
    )
    return row ? this.mapOpRow(row) : null
  }

  public getOperationByActorSeq(
    actorId: string,
    actorEpoch: number,
    actorSeq: number
  ): ImmutableLedgerOperation | null {
    const row = this.engine.get<RawLedgerOpRow>(
      `SELECT * FROM ledger_operations
       WHERE actor_id = ? AND actor_epoch = ? AND actor_seq = ?`,
      actorId,
      actorEpoch,
      actorSeq
    )
    return row ? this.mapOpRow(row) : null
  }

  public listAllStoredOperations(): StoredOperationRecord[] {
    const rows = this.engine.all<RawLedgerOpRow>(
      `SELECT * FROM ledger_operations
       ORDER BY business_date ASC, actor_id ASC, actor_epoch ASC, actor_seq ASC`
    )
    return rows.map((row) => ({
      op: this.mapOpRow(row),
      applyStatus: row.apply_status,
      quarantineConflictId: row.quarantine_conflict_id
    }))
  }

  public listAllOperations(): ImmutableLedgerOperation[] {
    return this.listAllStoredOperations().map((r) => r.op)
  }

  public listOperationsAfter(
    versionVector: Readonly<Record<string, number>>
  ): ImmutableLedgerOperation[] {
    const all = this.listAllOperations()
    return all.filter((op) => {
      const key = `${op.actorId}:${op.actorEpoch}`
      const known = versionVector[key] ?? 0
      return op.actorSequence > known
    })
  }

  public listOperationsByRanges(ranges: readonly ActorSeqRange[]): ImmutableLedgerOperation[] {
    const result: ImmutableLedgerOperation[] = []
    for (const r of ranges) {
      const rows = this.engine.all<RawLedgerOpRow>(
        `SELECT * FROM ledger_operations
         WHERE actor_id = ? AND actor_epoch = ? AND actor_seq >= ? AND actor_seq <= ?
         ORDER BY actor_seq ASC`,
        r.actorId,
        r.actorEpoch,
        r.fromSeq,
        r.toSeq
      )
      for (const row of rows) {
        result.push(this.mapOpRow(row))
      }
    }
    return result
  }

  /**
   * Computes contiguous version vector `{ "${actorId}:${actorEpoch}": highestContiguousSeq }`.
   */
  public getVersionVector(): Record<string, number> {
    const rows = this.engine.all<{
      actor_id: string
      actor_epoch: number
      actor_seq: number
      apply_status: string
    }>(
      `SELECT actor_id, actor_epoch, actor_seq, apply_status
       FROM ledger_operations
       WHERE apply_status IN ('applied', 'quarantined')
       ORDER BY actor_id ASC, actor_epoch ASC, actor_seq ASC`
    )
    const seqMap = new Map<string, Set<number>>()
    for (const r of rows) {
      const k = `${r.actor_id}:${r.actor_epoch}`
      let set = seqMap.get(k)
      if (!set) {
        set = new Set<number>()
        seqMap.set(k, set)
      }
      set.add(r.actor_seq)
    }
    const vector: Record<string, number> = {}
    for (const [k, set] of seqMap.entries()) {
      let contiguous = 0
      while (set.has(contiguous + 1)) {
        contiguous += 1
      }
      if (contiguous > 0) {
        vector[k] = contiguous
      }
    }
    return vector
  }

  public computeMissingRanges(
    remoteVector: Readonly<Record<string, number>>
  ): { missingForLocal: ActorSeqRange[]; availableForRemote: ActorSeqRange[] } {
    const localVector = this.getVersionVector()
    const allKeys = new Set([...Object.keys(localVector), ...Object.keys(remoteVector)])
    const missingForLocal: ActorSeqRange[] = []
    const availableForRemote: ActorSeqRange[] = []

    for (const key of allKeys) {
      const sep = key.lastIndexOf(':')
      if (sep <= 0) continue
      const actorId = key.slice(0, sep)
      const actorEpoch = Number.parseInt(key.slice(sep + 1), 10)
      if (!Number.isSafeInteger(actorEpoch) || actorEpoch < 1) continue
      const localSeq = localVector[key] ?? 0
      const remoteSeq = remoteVector[key] ?? 0
      if (remoteSeq > localSeq) {
        missingForLocal.push({
          actorId,
          actorEpoch,
          fromSeq: localSeq + 1,
          toSeq: remoteSeq
        })
      } else if (localSeq > remoteSeq) {
        availableForRemote.push({
          actorId,
          actorEpoch,
          fromSeq: remoteSeq + 1,
          toSeq: localSeq
        })
      }
    }
    return { missingForLocal, availableForRemote }
  }

  // --- Inbox staging (preserves Received/Validated/Pending/Applied/Quarantined/Rejected) ---

  public upsertInboxEntry(input: {
    transportId: SyncTransportId
    remoteObjectRef: string
    packetHash: string
    operationId?: string | null
    actorId?: string | null
    actorEpoch?: number | null
    actorSeq?: number | null
    keyEpoch?: number | null
    batchId?: string | null
    encryptedBlob?: Uint8Array | null
    processingState: InboxEntryRow['processingState']
    pendingReason?: string | null
    errorCode?: string | null
  }): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO sync_inbox (
        id, transport_id, remote_object_ref, packet_hash,
        operation_id, actor_id, actor_epoch, actor_seq, key_epoch, batch_id,
        encrypted_blob, processing_state, pending_reason, error_code,
        received_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(transport_id, remote_object_ref) DO UPDATE SET
        packet_hash = excluded.packet_hash,
        operation_id = COALESCE(excluded.operation_id, sync_inbox.operation_id),
        actor_id = COALESCE(excluded.actor_id, sync_inbox.actor_id),
        actor_epoch = COALESCE(excluded.actor_epoch, sync_inbox.actor_epoch),
        actor_seq = COALESCE(excluded.actor_seq, sync_inbox.actor_seq),
        key_epoch = COALESCE(excluded.key_epoch, sync_inbox.key_epoch),
        batch_id = COALESCE(excluded.batch_id, sync_inbox.batch_id),
        encrypted_blob = COALESCE(excluded.encrypted_blob, sync_inbox.encrypted_blob),
        processing_state = excluded.processing_state,
        pending_reason = excluded.pending_reason,
        error_code = excluded.error_code,
        updated_at = excluded.updated_at`,
      crypto.randomUUID(),
      input.transportId,
      input.remoteObjectRef,
      input.packetHash,
      input.operationId ?? null,
      input.actorId ?? null,
      input.actorEpoch ?? null,
      input.actorSeq ?? null,
      input.keyEpoch ?? null,
      input.batchId ?? null,
      input.encryptedBlob ? Buffer.from(input.encryptedBlob) : null,
      input.processingState,
      input.pendingReason ?? null,
      input.errorCode ?? null,
      nowIso,
      nowIso
    )
  }

  public listPendingInboxEntries(): InboxEntryRow[] {
    const rows = this.engine.all<{
      id: string
      transport_id: SyncTransportId
      remote_object_ref: string
      packet_hash: string
      operation_id: string | null
      actor_id: string | null
      actor_epoch: number | null
      actor_seq: number | null
      key_epoch: number | null
      batch_id: string | null
      encrypted_blob: Uint8Array | null
      processing_state: InboxEntryRow['processingState']
      pending_reason: string | null
      error_code: string | null
      received_at: string
      updated_at: string
    }>(
      `SELECT * FROM sync_inbox
       WHERE processing_state = 'pending'
       ORDER BY actor_id ASC, actor_epoch ASC, actor_seq ASC, received_at ASC`
    )
    return rows.map((r) => ({
      id: r.id,
      transportId: r.transport_id,
      remoteObjectRef: r.remote_object_ref,
      packetHash: r.packet_hash,
      operationId: r.operation_id,
      actorId: r.actor_id,
      actorEpoch: r.actor_epoch,
      actorSeq: r.actor_seq,
      keyEpoch: r.key_epoch,
      batchId: r.batch_id,
      encryptedBlob: r.encrypted_blob,
      processingState: r.processing_state,
      pendingReason: r.pending_reason,
      errorCode: r.error_code,
      receivedAt: r.received_at,
      updatedAt: r.updated_at
    }))
  }

  // --- 5-State Independent Cursors ---

  public recomputeCursor(
    transportId: SyncTransportId,
    remoteActorId: string,
    remoteActorEpoch: number
  ): SyncCursorRecord {
    const existing = this.getCursor(transportId, remoteActorId, remoteActorEpoch)

    // Collect all seqs seen in sync_inbox for this (transport, actor, epoch)
    const inboxRows = this.engine.all<{
      actor_seq: number
      processing_state: InboxEntryRow['processingState']
    }>(
      `SELECT actor_seq, processing_state
       FROM sync_inbox
       WHERE transport_id = ? AND actor_id = ? AND actor_epoch = ? AND actor_seq IS NOT NULL`,
      transportId,
      remoteActorId,
      remoteActorEpoch
    )

    // Also include already committed/quarantined ledger_operations for this actor+epoch
    const opRows = this.engine.all<{
      actor_seq: number
      apply_status: string
    }>(
      `SELECT actor_seq, apply_status
       FROM ledger_operations
       WHERE actor_id = ? AND actor_epoch = ?`,
      remoteActorId,
      remoteActorEpoch
    )

    let receivedSeq = existing?.receivedSeq ?? 0
    const validatedSet = new Set<number>()
    const appliedSet = new Set<number>()
    let pendingCount = 0

    for (const r of opRows) {
      if (r.actor_seq > receivedSeq) receivedSeq = r.actor_seq
      if (r.apply_status === 'applied' || r.apply_status === 'quarantined') {
        validatedSet.add(r.actor_seq)
        appliedSet.add(r.actor_seq)
      }
    }

    for (const r of inboxRows) {
      if (r.actor_seq > receivedSeq) receivedSeq = r.actor_seq
      if (
        r.processing_state === 'validated' ||
        r.processing_state === 'pending' ||
        r.processing_state === 'applied' ||
        r.processing_state === 'quarantined'
      ) {
        validatedSet.add(r.actor_seq)
      }
      if (r.processing_state === 'applied' || r.processing_state === 'quarantined') {
        appliedSet.add(r.actor_seq)
      }
      if (r.processing_state === 'pending') {
        pendingCount += 1
      }
    }

    // Contiguous progression ONLY (101 + 103 without 102 keeps appliedSeq = 101!)
    let validatedSeq = 0
    while (validatedSet.has(validatedSeq + 1)) validatedSeq += 1
    let appliedSeq = 0
    while (appliedSet.has(appliedSeq + 1)) appliedSeq += 1

    const acknowledgedSeq = Math.min(existing?.acknowledgedSeq ?? 0, appliedSeq)
    const nowIso = this.nowProvider().toISOString()

    this.engine.run(
      `INSERT INTO sync_cursors (
        transport_id, remote_actor_id, remote_actor_epoch,
        received_seq, validated_seq, applied_seq, pending_count, acknowledged_seq,
        remote_change_token, last_checkpoint_id, last_checkpoint_acked_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(transport_id, remote_actor_id, remote_actor_epoch) DO UPDATE SET
        received_seq = excluded.received_seq,
        validated_seq = excluded.validated_seq,
        applied_seq = excluded.applied_seq,
        pending_count = excluded.pending_count,
        acknowledged_seq = excluded.acknowledged_seq,
        updated_at = excluded.updated_at`,
      transportId,
      remoteActorId,
      remoteActorEpoch,
      receivedSeq,
      validatedSeq,
      appliedSeq,
      pendingCount,
      acknowledgedSeq,
      existing?.remoteChangeToken ?? null,
      existing?.lastCheckpointId ?? null,
      existing?.lastCheckpointAckedAt ?? null,
      nowIso
    )

    return this.getCursor(transportId, remoteActorId, remoteActorEpoch)!
  }

  public markCursorAcknowledged(
    transportId: SyncTransportId,
    remoteActorId: string,
    remoteActorEpoch: number,
    acknowledgedSeq: number,
    checkpointId?: string | null
  ): void {
    const nowIso = this.nowProvider().toISOString()
    const current = this.recomputeCursor(transportId, remoteActorId, remoteActorEpoch)
    const boundedAck = Math.min(Math.max(current.acknowledgedSeq, acknowledgedSeq), current.appliedSeq)
    this.engine.run(
      `UPDATE sync_cursors
       SET acknowledged_seq = ?,
           last_checkpoint_id = COALESCE(?, last_checkpoint_id),
           last_checkpoint_acked_at = CASE WHEN ? IS NOT NULL THEN ? ELSE last_checkpoint_acked_at END,
           updated_at = ?
       WHERE transport_id = ? AND remote_actor_id = ? AND remote_actor_epoch = ?`,
      boundedAck,
      checkpointId ?? null,
      checkpointId ?? null,
      nowIso,
      nowIso,
      transportId,
      remoteActorId,
      remoteActorEpoch
    )
  }

  public updateRemoteChangeToken(
    transportId: SyncTransportId,
    remoteChangeToken: string | null,
    remoteActorId = '__transport__',
    remoteActorEpoch = 1
  ): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO sync_cursors (
        transport_id, remote_actor_id, remote_actor_epoch,
        received_seq, validated_seq, applied_seq, pending_count, acknowledged_seq,
        remote_change_token, updated_at
      ) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, ?)
      ON CONFLICT(transport_id, remote_actor_id, remote_actor_epoch) DO UPDATE SET
        remote_change_token = excluded.remote_change_token,
        updated_at = excluded.updated_at`,
      transportId,
      remoteActorId,
      remoteActorEpoch,
      remoteChangeToken,
      nowIso
    )
  }

  public getRemoteChangeToken(transportId: SyncTransportId, remoteActorId = '__transport__'): string | null {
    const row = this.engine.get<{ remote_change_token: string | null }>(
      `SELECT remote_change_token FROM sync_cursors
       WHERE transport_id = ? AND remote_actor_id = ? AND remote_actor_epoch = 1`,
      transportId, remoteActorId
    )
    return row?.remote_change_token ?? null
  }

  public getCursor(
    transportId: SyncTransportId,
    remoteActorId: string,
    remoteActorEpoch: number
  ): SyncCursorRecord | null {
    const row = this.engine.get<RawCursorRow>(
      `SELECT * FROM sync_cursors
       WHERE transport_id = ? AND remote_actor_id = ? AND remote_actor_epoch = ?`,
      transportId,
      remoteActorId,
      remoteActorEpoch
    )
    return row ? this.mapCursorRow(row) : null
  }

  public getCursors(transportId?: SyncTransportId): SyncCursorRecord[] {
    const rows = transportId
      ? this.engine.all<RawCursorRow>(
          `SELECT * FROM sync_cursors
           WHERE transport_id = ? AND remote_actor_id NOT GLOB '__transport__*'
           ORDER BY remote_actor_id ASC, remote_actor_epoch ASC`,
          transportId
        )
      : this.engine.all<RawCursorRow>(
          `SELECT * FROM sync_cursors
           WHERE remote_actor_id NOT GLOB '__transport__*'
           ORDER BY transport_id ASC, remote_actor_id ASC, remote_actor_epoch ASC`
        )
    return rows.map((r) => this.mapCursorRow(r))
  }

  // --- Outbox ---

  public enqueueOutboxPacket(input: {
    operationId: string
    batchId: string | null
    keyEpoch: number
    packetHash: string
    encryptedBlob: Uint8Array
  }): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT OR IGNORE INTO sync_outbox (
        id, operation_id, batch_id, key_epoch, packet_hash,
        encrypted_blob, byte_length, state, retry_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
      crypto.randomUUID(),
      input.operationId,
      input.batchId,
      input.keyEpoch,
      input.packetHash,
      Buffer.from(input.encryptedBlob),
      input.encryptedBlob.byteLength,
      nowIso,
      nowIso
    )
  }

  public listQueuedOutboxPackets(limit = 500): OutboxPacketRow[] {
    const rows = this.engine.all<{
      id: string
      operation_id: string
      batch_id: string | null
      key_epoch: number
      packet_hash: string
      encrypted_blob: Uint8Array
      byte_length: number
      state: OutboxPacketRow['state']
      retry_count: number
      last_error_code: string | null
      next_retry_at: string | null
      created_at: string
      updated_at: string
    }>(
      `SELECT * FROM sync_outbox
       WHERE state IN ('queued', 'failed')
       ORDER BY created_at ASC
       LIMIT ?`,
      limit
    )
    return rows.map((r) => ({
      id: r.id,
      operationId: r.operation_id,
      batchId: r.batch_id,
      keyEpoch: r.key_epoch,
      packetHash: r.packet_hash,
      encryptedBlob: r.encrypted_blob,
      byteLength: r.byte_length,
      state: r.state,
      retryCount: r.retry_count,
      lastErrorCode: r.last_error_code,
      nextRetryAt: r.next_retry_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }))
  }

  /**
   * The global outbox status only means at least one destination received the
   * operation. Keep delivery watermarks per destination (including folder path
   * or Drive vault changes). Replaying older v1 history is idempotent by op ID.
   */
  public listUndelivered(scope: string, ledgerId: string): ImmutableLedgerOperation[] {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM local_preferences WHERE key = ?', scope
    )
    const delivered: Record<string, number> = row ? JSON.parse(row.value_json) : {}
    const actors = this.engine.all<{ actor_id: string; actor_epoch: number }>(
      `SELECT DISTINCT l.actor_id, l.actor_epoch FROM ledger_operations l
       JOIN sync_outbox q ON q.operation_id = l.operation_id WHERE l.ledger_id = ?`, ledgerId
    )
    const result: ImmutableLedgerOperation[] = []
    for (const { actor_id, actor_epoch } of actors) {
      const seq = delivered[`${actor_id}:${actor_epoch}`] ?? 0
      const ops = this.engine.all<RawLedgerOpRow>(
        `SELECT l.* FROM ledger_operations l JOIN sync_outbox q ON q.operation_id = l.operation_id
         WHERE l.ledger_id = ? AND l.actor_id = ? AND l.actor_epoch = ? AND l.actor_seq > ?
         ORDER BY l.actor_seq`, ledgerId, actor_id, actor_epoch, seq
      )
      for (const op of ops) result.push(this.mapOpRow(op))
    }
    return result
  }

  public recordDelivery(scope: string, ops: readonly ImmutableLedgerOperation[]): void {
    this.engine.transaction(() => {
      const row = this.engine.get<{ value_json: string }>(
        'SELECT value_json FROM local_preferences WHERE key = ?', scope
      )
      const vector: Record<string, number> = row ? JSON.parse(row.value_json) : {}
      for (const op of ops) {
        const key = `${op.actorId}:${op.actorEpoch}`
        vector[key] = Math.max(vector[key] ?? 0, op.actorSequence)
      }
      this.engine.run(
        'INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)',
        scope, JSON.stringify(vector), this.nowProvider().toISOString()
      )
      this.markOutboxAcked(ops.map((op) => op.operationId))
    })
  }

  public recordDeliveryVector(
    scope: string,
    appliedVector: Record<string, number>,
    syncedAtUtc?: string,
    ledgerId?: string
  ): void {
    const nowIso = syncedAtUtc ?? this.nowProvider().toISOString()
    this.engine.transaction(() => {
      const row = this.engine.get<{ value_json: string }>(
        'SELECT value_json FROM local_preferences WHERE key = ?',
        scope
      )
      const vector: Record<string, number> = row ? JSON.parse(row.value_json) : {}
      for (const [actorKey, seq] of Object.entries(appliedVector)) {
        if (!Number.isSafeInteger(seq) || seq < 0) continue
        vector[actorKey] = Math.max(vector[actorKey] ?? 0, seq)

        const sep = actorKey.lastIndexOf(':')
        if (sep > 0 && seq > 0) {
          const actorId = actorKey.slice(0, sep)
          const actorEpoch = Number.parseInt(actorKey.slice(sep + 1), 10)
          if (Number.isSafeInteger(actorEpoch) && actorEpoch >= 1) {
            if (ledgerId) {
              this.engine.run(
                `UPDATE sync_outbox
                 SET state = 'acked', last_error_code = NULL, updated_at = ?
                 WHERE state != 'acked'
                   AND operation_id IN (
                     SELECT operation_id FROM ledger_operations
                     WHERE ledger_id = ? AND actor_id = ? AND actor_epoch = ? AND actor_seq <= ?
                   )`,
                nowIso,
                ledgerId,
                actorId,
                actorEpoch,
                seq
              )
            } else {
              this.engine.run(
                `UPDATE sync_outbox
                 SET state = 'acked', last_error_code = NULL, updated_at = ?
                 WHERE state != 'acked'
                   AND operation_id IN (
                     SELECT operation_id FROM ledger_operations
                     WHERE actor_id = ? AND actor_epoch = ? AND actor_seq <= ?
                   )`,
                nowIso,
                actorId,
                actorEpoch,
                seq
              )
            }
          }
        }
      }
      this.engine.run(
        'INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)',
        scope,
        JSON.stringify(vector),
        nowIso
      )
      if (scope.startsWith('sync.delivery.')) {
        const metaKey = 'sync.dest.meta.' + scope.slice('sync.delivery.'.length)
        this.engine.run(
          'INSERT OR REPLACE INTO local_preferences(key, value_json, updated_at) VALUES (?, ?, ?)',
          metaKey,
          JSON.stringify({ lastSuccessfulSyncAt: nowIso, lastError: null }),
          nowIso
        )
      }
    })
  }

  public countPendingOutbox(): number {
    const row = this.engine.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM sync_outbox WHERE state != 'acked'`
    )
    return row?.cnt ?? 0
  }

  public markOutboxAcked(operationIds: readonly string[]): void {
    if (operationIds.length === 0) return
    const nowIso = this.nowProvider().toISOString()
    this.engine.transaction(() => {
      for (const opId of operationIds) {
        this.engine.run(
          `UPDATE sync_outbox SET state = 'acked', last_error_code = NULL, updated_at = ?
           WHERE operation_id = ?`,
          nowIso,
          opId
        )
      }
    })
  }

  public markOutboxFailed(operationId: string, errorCode: string, nextRetryAt: string | null): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `UPDATE sync_outbox
       SET state = 'failed', retry_count = retry_count + 1, last_error_code = ?, next_retry_at = ?, updated_at = ?
       WHERE operation_id = ?`,
      errorCode,
      nextRetryAt,
      nowIso,
      operationId
    )
  }

  // --- Checkpoints & ACK-Gated Pruning ---

  public recordCheckpointMetadata(input: {
    checkpointId: string
    ledgerId: string
    keyEpoch: number
    versionVector: Record<string, number>
    operationCount: number
    coveredChunkRefs: string[]
    packetSha256: string
    byteLength: number
    remoteObjectRef?: string | null
  }): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO sync_checkpoints (
        checkpoint_id, ledger_id, key_epoch, version_vector_json,
        operation_count, covered_chunk_refs_json, packet_sha256,
        byte_length, remote_object_ref, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(checkpoint_id) DO UPDATE SET
        remote_object_ref = COALESCE(excluded.remote_object_ref, sync_checkpoints.remote_object_ref)`,
      input.checkpointId,
      input.ledgerId,
      input.keyEpoch,
      JSON.stringify(input.versionVector),
      input.operationCount,
      JSON.stringify(input.coveredChunkRefs),
      input.packetSha256,
      input.byteLength,
      input.remoteObjectRef ?? null,
      nowIso
    )
  }

  public recordCheckpointAck(checkpointId: string, deviceId: string): void {
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO sync_checkpoint_acks (checkpoint_id, device_id, acked_at)
       VALUES (?, ?, ?)
       ON CONFLICT(checkpoint_id, device_id) DO UPDATE SET acked_at = excluded.acked_at`,
      checkpointId,
      deviceId,
      nowIso
    )
  }

  public listCheckpointAckDeviceIds(checkpointId: string): string[] {
    const rows = this.engine.all<{ device_id: string }>(
      'SELECT device_id FROM sync_checkpoint_acks WHERE checkpoint_id = ?',
      checkpointId
    )
    return rows.map((r) => r.device_id)
  }

  public getCheckpointRecord(checkpointId: string): {
    checkpointId: string
    ledgerId: string
    keyEpoch: number
    versionVector: Record<string, number>
    operationCount: number
    coveredChunkRefs: string[]
    packetSha256: string
    byteLength: number
    remoteObjectRef: string | null
    createdAt: string
  } | null {
    const row = this.engine.get<{
      checkpoint_id: string
      ledger_id: string
      key_epoch: number
      version_vector_json: string
      operation_count: number
      covered_chunk_refs_json: string
      packet_sha256: string
      byte_length: number
      remote_object_ref: string | null
      created_at: string
    }>('SELECT * FROM sync_checkpoints WHERE checkpoint_id = ?', checkpointId)
    if (!row) return null
    return {
      checkpointId: row.checkpoint_id,
      ledgerId: row.ledger_id,
      keyEpoch: row.key_epoch,
      versionVector: JSON.parse(row.version_vector_json) as Record<string, number>,
      operationCount: row.operation_count,
      coveredChunkRefs: JSON.parse(row.covered_chunk_refs_json) as string[],
      packetSha256: row.packet_sha256,
      byteLength: row.byte_length,
      remoteObjectRef: row.remote_object_ref,
      createdAt: row.created_at
    }
  }

  public getLatestCheckpoint(): {
    checkpointId: string
    keyEpoch: number
    operationCount: number
    packetSha256: string
    byteLength: number
    createdAt: string
  } | null {
    const row = this.engine.get<{
      checkpoint_id: string
      key_epoch: number
      operation_count: number
      packet_sha256: string
      byte_length: number
      created_at: string
    }>(
      `SELECT checkpoint_id, key_epoch, operation_count, packet_sha256, byte_length, created_at
       FROM sync_checkpoints
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`
    )
    if (!row) return null
    return {
      checkpointId: row.checkpoint_id,
      keyEpoch: row.key_epoch,
      operationCount: row.operation_count,
      packetSha256: row.packet_sha256,
      byteLength: row.byte_length,
      createdAt: row.created_at
    }
  }

  private mapOpRow(row: RawLedgerOpRow): ImmutableLedgerOperation {
    return {
      protocolVersion: 1,
      ledgerId: row.ledger_id,
      operationId: row.operation_id,
      keyEpoch: row.key_epoch,
      actorId: row.actor_id,
      actorEpoch: row.actor_epoch,
      actorSequence: row.actor_seq,
      dependencies: JSON.parse(row.dependencies_json) as Record<string, number>,
      hlc: row.hlc,
      batchId: row.batch_id,
      ...(row.batch_size !== null ? { batchSize: row.batch_size } : {}),
      ...(row.batch_index !== null ? { batchIndex: row.batch_index } : {}),
      baseVersion: row.base_version,
      businessDate: row.business_date,
      intradaySequence: row.intraday_sequence,
      rulesVersion: 1,
      opType: row.op_type,
      entityType: row.entity_type,
      entityId: row.entity_id,
      payload: JSON.parse(row.payload_json) as Record<string, unknown>,
      recordedAtUtc: row.recorded_at_utc,
      previousHash: row.previous_hash,
      operationHash: row.operation_hash,
      actorSignatureB64: row.actor_signature_b64
    }
  }

  private mapCursorRow(row: RawCursorRow): SyncCursorRecord {
    return {
      transportId: row.transport_id,
      remoteActorId: row.remote_actor_id,
      remoteActorEpoch: row.remote_actor_epoch,
      receivedSeq: row.received_seq,
      validatedSeq: row.validated_seq,
      appliedSeq: row.applied_seq,
      pendingCount: row.pending_count,
      acknowledgedSeq: row.acknowledged_seq,
      remoteChangeToken: row.remote_change_token,
      lastCheckpointId: row.last_checkpoint_id,
      lastCheckpointAckedAt: row.last_checkpoint_acked_at,
      updatedAt: row.updated_at
    }
  }
}
