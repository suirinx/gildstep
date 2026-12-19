// Full-History Compacted Checkpoint Service & ACK-Gated Remote Chunk Pruning.
// Guarantees zero history truncation (Gate #24) and refuses pruning until EVERY active
// non-revoked trusted device has ACKed the covering checkpoint (and never during corrupted/RO state).

import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import type { ImmutableLedgerOperation } from '../../../shared/engine/ledger'
import type { DeviceRegistry } from './DeviceRegistry'
import type { KeyManager } from './KeyManager'
import type { MergeEngine } from './MergeEngine'
import type { OperationStore } from './OperationStore'
import type { MergeOutcome, SyncTransportId } from './SyncContracts'

export interface FullHistoryCheckpointPayload {
  protocolVersion: 1
  checkpointId: string
  ledgerId: string
  keyEpoch: number
  createdAtUtc: string
  versionVector: Record<string, number>
  appliedOperationIds: string[]
  coveredChunkRefs: string[]
  /** 100% of canonical operations — ZERO history truncation! */
  operations: ImmutableLedgerOperation[]
}

export interface BuiltCheckpointResult {
  checkpointId: string
  keyEpoch: number
  packetBytes: Buffer
  packetSha256: string
  operationCount: number
  versionVector: Record<string, number>
  coveredChunkRefs: string[]
}

export class CheckpointService {
  private readonly engine: SqliteEngine
  private readonly store: OperationStore
  private readonly deviceRegistry: DeviceRegistry
  private readonly keyManager: KeyManager
  private readonly nowProvider: () => Date
  private readonly cachedPackets = new Map<string, Buffer>()

  constructor(deps: {
    engine: SqliteEngine
    store: OperationStore
    deviceRegistry: DeviceRegistry
    keyManager: KeyManager
    nowProvider?: () => Date
  }) {
    this.engine = deps.engine
    this.store = deps.store
    this.deviceRegistry = deps.deviceRegistry
    this.keyManager = deps.keyManager
    this.nowProvider = deps.nowProvider ?? (() => new Date())
  }

  /**
   * Builds a full-history compacted `GSOP1` checkpoint frame preserving 100% of canonical operations,
   * full version vector, and complete applied operationId set (compacting away redundant chunk files).
   */
  public buildFullHistoryCheckpoint(options?: {
    checkpointId?: string
    coveredChunkRefs?: readonly string[]
    remoteObjectRef?: string | null
    localDeviceId?: string
  }): BuiltCheckpointResult {
    const ledgerId = this.deviceRegistry.getLedgerId()
    const keyEpoch = this.keyManager.activeKeyEpoch
    const checkpointId = options?.checkpointId ?? crypto.randomUUID()
    const createdAtUtc = this.nowProvider().toISOString()

    const operations = this.store.listAllOperations()
    const versionVector = this.store.getVersionVector()
    const appliedOperationIds = operations.map((o) => o.operationId).sort()
    const coveredChunkRefs = [...new Set(options?.coveredChunkRefs ?? [])].sort()

    const payload: FullHistoryCheckpointPayload = {
      protocolVersion: 1,
      checkpointId,
      ledgerId,
      keyEpoch,
      createdAtUtc,
      versionVector,
      appliedOperationIds,
      coveredChunkRefs,
      operations
    }

    const packetBytes = this.keyManager.encodePacket({
      kind: 'checkpoint',
      keyEpoch,
      plaintext: Buffer.from(JSON.stringify(payload), 'utf8'),
      compression: 'gzip'
    })
    const packetSha256 = crypto.createHash('sha256').update(packetBytes).digest('hex')

    this.store.recordCheckpointMetadata({
      checkpointId,
      ledgerId,
      keyEpoch,
      versionVector,
      operationCount: operations.length,
      coveredChunkRefs,
      packetSha256,
      byteLength: packetBytes.byteLength,
      remoteObjectRef: options?.remoteObjectRef ?? null
    })

    if (options?.localDeviceId) {
      this.store.recordCheckpointAck(checkpointId, options.localDeviceId)
    }

    this.cachedPackets.set(checkpointId, packetBytes)
    return {
      checkpointId,
      keyEpoch,
      packetBytes,
      packetSha256,
      operationCount: operations.length,
      versionVector,
      coveredChunkRefs
    }
  }

  public getCheckpointPacketBytes(checkpointId: string): Buffer | null {
    return this.cachedPackets.get(checkpointId) ?? null
  }

  public registerCheckpointPacketBytes(checkpointId: string, bytes: Uint8Array): void {
    this.cachedPackets.set(checkpointId, Buffer.from(bytes))
  }

  /**
   * Decodes a `GSOP1` checkpoint frame and applies 100% of operations idempotently via MergeEngine.
   * Zero duplicate bookings even if the receiving device already applied a subset of operations (Gate #24).
   */
  public applyCheckpointPacket(input: {
    packetBytes: Uint8Array
    remoteObjectRef?: string
    mergeEngine: MergeEngine
    transportId: SyncTransportId
    localDeviceId: string
  }): { payload: FullHistoryCheckpointPayload; mergeOutcome: MergeOutcome } {
    const decoded = this.keyManager.decodePacket(input.packetBytes)
    if (decoded.header.kind !== 'checkpoint') {
      throw new Error(`Expected GSOP1 checkpoint packet, got ${decoded.header.kind}`)
    }
    const ledgerId = this.deviceRegistry.getLedgerId()
    if (decoded.header.ledgerId !== ledgerId) {
      throw new Error('Checkpoint ledgerId mismatch')
    }

    // Android v1.0 checkpoints carried rulesVersion but omitted the optional
    // protocol/version metadata. They can be read, but cannot authorize pruning.
    const raw = JSON.parse(decoded.plaintext.toString('utf8')) as FullHistoryCheckpointPayload & {
      rulesVersion?: number
    }
    const legacy = raw.protocolVersion === undefined && raw.rulesVersion === 1
    if ((!legacy && raw.protocolVersion !== 1) || (raw.rulesVersion ?? 1) !== 1 ||
        raw.ledgerId !== ledgerId || raw.keyEpoch !== decoded.header.keyEpoch ||
        !raw.checkpointId || !Array.isArray(raw.operations) || !Array.isArray(raw.appliedOperationIds)) {
      throw new Error('Invalid checkpoint payload envelope')
    }
    const payload: FullHistoryCheckpointPayload = {
      ...raw, protocolVersion: 1,
      createdAtUtc: raw.createdAtUtc || this.nowProvider().toISOString(),
      coveredChunkRefs: legacy ? [] : (raw.coveredChunkRefs ?? [])
    }
    const packetSha256 = crypto.createHash('sha256').update(input.packetBytes).digest('hex')
    const existing = this.store.getCheckpointRecord(payload.checkpointId)
    if (existing && existing.packetSha256 !== packetSha256) throw new Error('Conflicting checkpoint ID')

    const mergeOutcome = input.mergeEngine.ingestOperations(payload.operations, {
      transportId: input.transportId,
      remoteObjectRefPrefix: `checkpoint:${payload.checkpointId}`
    })

    if (mergeOutcome.rejectedOperationIds.length || payload.operations.some(
      (op) => this.store.getOperationById(op.operationId)?.operationHash !== op.operationHash
    )) throw new Error('Checkpoint contains uncommitted operations')
    this.store.recordCheckpointMetadata({
      remoteObjectRef: input.remoteObjectRef,
      checkpointId: payload.checkpointId,
      ledgerId: payload.ledgerId,
      keyEpoch: decoded.header.keyEpoch,
      versionVector: payload.versionVector,
      operationCount: payload.operations.length,
      coveredChunkRefs: payload.coveredChunkRefs,
      packetSha256,
      byteLength: input.packetBytes.byteLength
    })
    this.store.recordCheckpointAck(payload.checkpointId, input.localDeviceId)
    this.cachedPackets.set(payload.checkpointId, Buffer.from(input.packetBytes))

    return { payload, mergeOutcome }
  }

  /**
   * ACK-Gated Remote Pruning Policy (docs/sync-protocol-v1.md §8.2):
   * Returns covered remote chunk refs eligible for deletion ONLY IF:
   * 1. Local database is healthy & writable (NEVER prunes in read-only/corrupted recovery state);
   * 2. EVERY active (non-revoked) trusted device has ACKed `checkpointId` in `sync_checkpoint_acks`.
   */
  public evaluatePrunableChunks(checkpointId: string): {
    eligible: boolean
    reason: string
    prunableChunkRefs: string[]
    missingDeviceIds: string[]
  } {
    if (this.engine.isFrozenReadOnly()) {
      return {
        eligible: false,
        reason: 'DB_FROZEN_READONLY',
        prunableChunkRefs: [],
        missingDeviceIds: []
      }
    }

    const checkpoint = this.store.getCheckpointRecord(checkpointId)
    if (!checkpoint) {
      return {
        eligible: false,
        reason: 'CHECKPOINT_NOT_FOUND',
        prunableChunkRefs: [],
        missingDeviceIds: []
      }
    }

    const activeDevices = this.deviceRegistry.listActiveDevices()
    if (activeDevices.length === 0) {
      return {
        eligible: false,
        reason: 'NO_ACTIVE_DEVICES',
        prunableChunkRefs: [],
        missingDeviceIds: []
      }
    }

    const ackedSet = new Set(this.store.listCheckpointAckDeviceIds(checkpointId))
    const missingDeviceIds = activeDevices
      .map((d) => d.deviceId)
      .filter((id) => !ackedSet.has(id))

    if (missingDeviceIds.length > 0) {
      return {
        eligible: false,
        reason: 'WAITING_FOR_ACTIVE_DEVICE_ACKS',
        prunableChunkRefs: [],
        missingDeviceIds
      }
    }

    return {
      eligible: true,
      reason: 'ALL_ACTIVE_DEVICES_ACKED',
      prunableChunkRefs: checkpoint.coveredChunkRefs,
      missingDeviceIds: []
    }
  }
}
