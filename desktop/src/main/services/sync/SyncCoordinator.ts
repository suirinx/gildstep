// SyncCoordinator (ISyncCoordinator) — Single Shared Mutex Orchestrator for Gildstep v1.0.0.
// Coordinates OperationStore, MergeEngine, ConflictResolver, CheckpointService, DeviceRegistry,
// KeyManager, RecoveryService, SyncHttpServer, and all 5 SyncTransport implementations.

import crypto from 'node:crypto'
import type { SqliteEngine } from '../../db/engine'
import type { ImmutableLedgerOperation } from '../../../shared/engine/ledger'
import { CheckpointService } from './CheckpointService'
import { ConflictResolver } from './ConflictResolver'
import {
  DeviceRegistry,
  type LocalDeviceIdentityState,
  type LocalSecretProtector
} from './DeviceRegistry'
import type { EpochRotationBundle, KeyManager } from './KeyManager'
import { MergeEngine, type EvaluatedLedgerState } from './MergeEngine'
import { OperationStore } from './OperationStore'
import { RecoveryService } from './RecoveryService'
import type {
  ConflictResolutionDecision,
  EncryptedSyncObject,
  ISyncCoordinator,
  SyncConflictRecord,
  SyncCursorRecord,
  SyncRunSummary,
  SyncOutboxOperationInput,
  SyncOutboxWriter,
  SyncTransport,
  SyncTransportId,
  TrustedDeviceRecord
} from './SyncContracts'
import {
  SyncTransportError,
  computeOpaqueDeviceId,
  sha256HexBytes
} from './SyncTransport'

/** Optional extension implemented by direct bidirectional HTTP transports (LAN & Tailscale). */
export interface DirectBidirectionalSyncTransport extends SyncTransport {
  runDirectBidirectionalSync(context: {
    operationStore: OperationStore
    mergeEngine: MergeEngine
    checkpointService: CheckpointService
    deviceRegistry: DeviceRegistry
    keyManager: KeyManager
    localIdentity: LocalDeviceIdentityState
  }): Promise<SyncRunSummary>
}

/** Optional extension implemented by object-store transports supporting ACK-gated pruning. */
export interface PrunableSyncTransport extends SyncTransport {
  deleteObjects(objectIds: readonly string[]): Promise<void>
}

function isDirectTransport(t: SyncTransport): t is DirectBidirectionalSyncTransport {
  return typeof (t as Partial<DirectBidirectionalSyncTransport>).runDirectBidirectionalSync === 'function'
}

function isPrunableTransport(t: SyncTransport): t is PrunableSyncTransport {
  return typeof (t as Partial<PrunableSyncTransport>).deleteObjects === 'function'
}

export interface SyncCoordinatorDeps {
  engine: SqliteEngine
  deviceRegistry: DeviceRegistry
  operationStore: OperationStore
  mergeEngine: MergeEngine
  conflictResolver: ConflictResolver
  checkpointService: CheckpointService
  recoveryService: RecoveryService
  keyManager: KeyManager
  getLocalIdentity: () => LocalDeviceIdentityState
  isLocked?: () => boolean
  nowProvider?: () => Date
  targetBatchBytes?: number
}

export class SyncCoordinator implements ISyncCoordinator {
  public readonly engine: SqliteEngine
  public readonly deviceRegistry: DeviceRegistry
  public readonly operationStore: OperationStore
  public readonly mergeEngine: MergeEngine
  public readonly conflictResolver: ConflictResolver
  public readonly checkpointService: CheckpointService
  public readonly recoveryService: RecoveryService
  public readonly keyManager: KeyManager

  private readonly getLocalIdentity: () => LocalDeviceIdentityState
  private readonly isLocked: () => boolean
  private readonly nowProvider: () => Date
  private readonly targetBatchBytes: number
  private readonly transports = new Map<SyncTransportId, SyncTransport>()
  private readonly seenRemoteObjectsByTransport = new Map<SyncTransportId, Set<string>>()
  private syncMutex: Promise<void> = Promise.resolve()

  constructor(deps: SyncCoordinatorDeps) {
    this.engine = deps.engine
    this.deviceRegistry = deps.deviceRegistry
    this.operationStore = deps.operationStore
    this.mergeEngine = deps.mergeEngine
    this.conflictResolver = deps.conflictResolver
    this.checkpointService = deps.checkpointService
    this.recoveryService = deps.recoveryService
    this.keyManager = deps.keyManager
    this.getLocalIdentity = deps.getLocalIdentity
    this.isLocked = deps.isLocked ?? (() => false)
    this.nowProvider = deps.nowProvider ?? (() => new Date())
    this.targetBatchBytes = Math.min(256 * 1024, Math.max(64 * 1024, deps.targetBatchBytes ?? 128 * 1024))
  }

  public registerTransport(transport: SyncTransport): void {
    this.transports.set(transport.id, transport)
  }

  public unregisterTransport(transportId: SyncTransportId): void {
    this.transports.delete(transportId)
  }

  public getRegisteredTransport(transportId: SyncTransportId): SyncTransport | null {
    return this.transports.get(transportId) ?? null
  }

  /**
   * Serializes sync runs via a single shared async mutex so concurrent triggers
   * across transports or timers never race on cursors/outbox/checkpoints.
   */
  public async syncNow(transportId?: SyncTransportId): Promise<SyncRunSummary[]> {
    const run = async (): Promise<SyncRunSummary[]> => {
      if (this.isLocked()) {
        throw new SyncTransportError('LOCKED', 'Cannot sync while vault is locked', {
          retryable: false
        })
      }
      if (this.engine.isFrozenReadOnly()) {
        throw new SyncTransportError(
          'DB_READONLY',
          'Sync and remote pruning halted while database is in read-only recovery mode',
          { retryable: false }
        )
      }

      const targets = transportId
        ? [this.transports.get(transportId)].filter((t): t is SyncTransport => Boolean(t))
        : [...this.transports.values()]

      const summaries: SyncRunSummary[] = []
      for (const transport of targets) {
        const summary = await this.syncSingleTransport(transport)
        summaries.push(summary)
      }
      return summaries
    }

    let release!: () => void
    const prev = this.syncMutex
    this.syncMutex = new Promise<void>((r) => {
      release = r
    })
    await prev
    try {
      return await run()
    } finally {
      release()
    }
  }

  private async syncSingleTransport(transport: SyncTransport): Promise<SyncRunSummary> {
    const identity = this.getLocalIdentity()

    if (isDirectTransport(transport)) {
      return transport.runDirectBidirectionalSync({
        operationStore: this.operationStore,
        mergeEngine: this.mergeEngine,
        checkpointService: this.checkpointService,
        deviceRegistry: this.deviceRegistry,
        keyManager: this.keyManager,
        localIdentity: identity
      })
    }

    // Object-Store Transport Pipeline (Google Drive / WebDAV / Folder-SAF)
    await transport.connect()
    try {
      const seenSet =
        this.seenRemoteObjectsByTransport.get(transport.id) ?? new Set<string>()
      this.seenRemoteObjectsByTransport.set(transport.id, seenSet)

      const changeToken = this.operationStore.getRemoteChangeToken(transport.id)
      const discovered = await transport.discoverChanges({
        remoteChangeToken: changeToken,
        knownVersionVector: this.operationStore.getVersionVector()
      })

      if (discovered.nextChangeToken !== null) {
        this.operationStore.updateRemoteChangeToken(transport.id, discovered.nextChangeToken)
      }

      // Download order: bootstrap epoch bundles -> checkpoints -> op_batches -> acks
      const toDownload = discovered.refs.filter(
        (ref) =>
          ref.kind === 'bootstrap' ||
          ref.kind === 'ack' ||
          !seenSet.has(ref.objectId)
      )

      let downloadedOps = 0
      let appliedOps = 0
      let pendingOps = 0
      let quarantinedConflicts = 0

      if (toDownload.length > 0) {
        const downloaded = await transport.download(toDownload)

        // 1. Apply any newer bootstrap epoch rotation bundles FIRST so later epochs decrypt cleanly!
        const bootstrapObjs = downloaded.filter((d) => d.ref.kind === 'bootstrap')
        for (const b of bootstrapObjs) {
          try {
            const bundle = JSON.parse(Buffer.from(b.bytes).toString('utf8')) as EpochRotationBundle
            if (bundle.payload.keyEpoch > this.keyManager.activeKeyEpoch) {
              this.deviceRegistry.applySignedEpochBundle({
                bundle,
                localDeviceId: identity.deviceId,
                localX25519PrivateKeyRaw: identity.keys.x25519PrivateKeyRaw,
                keyManager: this.keyManager
              })
            }
          } catch {
            // Ignore foreign or already-applied bootstrap bundles
          }
        }

        // 2. Apply checkpoints
        for (const cp of downloaded.filter((d) => d.ref.kind === 'checkpoint')) {
          const applied = this.checkpointService.applyCheckpointPacket({
            packetBytes: cp.bytes,
            mergeEngine: this.mergeEngine,
            transportId: transport.id,
            localDeviceId: identity.deviceId
          })
          downloadedOps += applied.payload.operations.length
          appliedOps += applied.mergeOutcome.appliedOperationIds.length
          pendingOps += applied.mergeOutcome.pendingOperationIds.length
          quarantinedConflicts += applied.mergeOutcome.quarantinedConflictIds.length
          seenSet.add(cp.ref.objectId)
        }

        // 3. Decode & ingest op_batches
        const incomingOps: ImmutableLedgerOperation[] = []
        for (const obj of downloaded.filter((d) => d.ref.kind === 'op_batch')) {
          const decoded = this.keyManager.decodePacket(obj.bytes)
          if (decoded.header.kind !== 'op_batch') continue
          const parsed = JSON.parse(decoded.plaintext.toString('utf8')) as {
            operations?: ImmutableLedgerOperation[]
          }
          if (Array.isArray(parsed.operations)) {
            incomingOps.push(...parsed.operations)
            downloadedOps += parsed.operations.length
          }
          seenSet.add(obj.ref.objectId)
        }

        if (incomingOps.length > 0) {
          const mergeOutcome = this.mergeEngine.ingestOperations(incomingOps, {
            transportId: transport.id,
            remoteObjectRefPrefix: `${transport.id}`
          })
          appliedOps += mergeOutcome.appliedOperationIds.length
          pendingOps += mergeOutcome.pendingOperationIds.length
          quarantinedConflicts += mergeOutcome.quarantinedConflictIds.length
        }

        // 4. Decode peer acknowledgements to feed ACK-gated pruning!
        for (const ackObj of downloaded.filter((d) => d.ref.kind === 'ack')) {
          try {
            const decoded = this.keyManager.decodePacket(ackObj.bytes)
            if (decoded.header.kind !== 'ack') continue
            const ackPayload = JSON.parse(decoded.plaintext.toString('utf8')) as {
              deviceId?: string
              checkpointId?: string | null
            }
            if (ackPayload.deviceId && ackPayload.checkpointId) {
              this.operationStore.recordCheckpointAck(ackPayload.checkpointId, ackPayload.deviceId)
            }
          } catch {
            // Ignore undecryptable/stale ack frames
          }
        }
      }

      // 5. Batch queued outbox ops into 64-256 KiB opaque GSOP1 objects and upload
      const queued = this.operationStore.listQueuedOutboxPackets(1000)
      let uploadedOps = 0
      if (queued.length > 0) {
        const opsToUpload: ImmutableLedgerOperation[] = []
        for (const row of queued) {
          const op = this.operationStore.getOperationById(row.operationId)
          if (op) opsToUpload.push(op)
        }

        const uploadObjects = this.packOperationsIntoBatches(
          opsToUpload,
          Math.min(this.targetBatchBytes, transport.capabilities.maxBatchBytes)
        )
        const receipts = await transport.upload(uploadObjects)
        for (const receipt of receipts) {
          seenSet.add(receipt.objectId)
        }
        this.operationStore.markOutboxAcked(opsToUpload.map((o) => o.operationId))
        uploadedOps = opsToUpload.length
      }

      // 6. Publish encrypted head & acknowledgement progress
      const opaqueDeviceId = computeOpaqueDeviceId(identity.deviceId, identity.ledgerId)
      const headBytes = this.keyManager.encodePacket({
        kind: 'head',
        keyEpoch: this.keyManager.activeKeyEpoch,
        plaintext: Buffer.from(
          JSON.stringify({
            deviceId: identity.deviceId,
            versionVector: this.operationStore.getVersionVector(),
            updatedAtUtc: this.nowProvider().toISOString()
          }),
          'utf8'
        ),
        compression: 'none'
      })
      await transport.publishProgress({
        deviceIdHash: opaqueDeviceId,
        kind: 'head',
        bytes: headBytes
      })

      const latestCp = this.operationStore.getLatestCheckpoint()
      const ackBytes = this.keyManager.encodePacket({
        kind: 'ack',
        keyEpoch: this.keyManager.activeKeyEpoch,
        plaintext: Buffer.from(
          JSON.stringify({
            deviceId: identity.deviceId,
            appliedVector: this.operationStore.getVersionVector(),
            checkpointId: latestCp?.checkpointId ?? null,
            ackedAtUtc: this.nowProvider().toISOString()
          }),
          'utf8'
        ),
        compression: 'none'
      })
      await transport.publishProgress({
        deviceIdHash: opaqueDeviceId,
        kind: 'ack',
        bytes: ackBytes
      })

      // 7. ACK-gated pruning (ONLY when EVERY active device has ACKed latest checkpoint!)
      if (latestCp && isPrunableTransport(transport)) {
        const pruneCheck = this.checkpointService.evaluatePrunableChunks(latestCp.checkpointId)
        if (pruneCheck.eligible && pruneCheck.prunableChunkRefs.length > 0) {
          await transport.deleteObjects(pruneCheck.prunableChunkRefs)
        }
      }

      return {
        transportId: transport.id,
        uploadedOps,
        downloadedOps,
        appliedOps,
        pendingOps,
        quarantinedConflicts,
        activeKeyEpoch: this.keyManager.activeKeyEpoch,
        completedAtUtc: this.nowProvider().toISOString()
      }
    } finally {
      await transport.disconnect()
    }
  }

  private packOperationsIntoBatches(
    ops: readonly ImmutableLedgerOperation[],
    maxBatchBytes: number
  ): EncryptedSyncObject[] {
    const batches: EncryptedSyncObject[] = []
    let currentOps: ImmutableLedgerOperation[] = []
    let currentEpoch = this.keyManager.activeKeyEpoch

    const flush = (): void => {
      if (currentOps.length === 0) return
      const bytes = this.keyManager.encodePacket({
        kind: 'op_batch',
        keyEpoch: currentEpoch,
        plaintext: Buffer.from(JSON.stringify({ operations: currentOps }), 'utf8'),
        compression: 'gzip'
      })
      batches.push({
        kind: 'op_batch',
        objectName: `${crypto.randomUUID()}.bin`,
        keyEpoch: currentEpoch,
        packetSha256: sha256HexBytes(bytes),
        bytes
      })
      currentOps = []
    }

    let approxBytes = 0
    for (const op of ops) {
      const epoch = this.keyManager.hasEpochKey(op.keyEpoch)
        ? op.keyEpoch
        : this.keyManager.activeKeyEpoch
      const est = JSON.stringify(op).length
      if (
        currentOps.length > 0 &&
        (epoch !== currentEpoch || approxBytes + est > maxBatchBytes)
      ) {
        flush()
        approxBytes = 0
      }
      currentEpoch = epoch
      currentOps.push(op)
      approxBytes += est
    }
    flush()
    return batches
  }

  public getStatus(): {
    ledgerId: string
    activeKeyEpoch: number
    openConflicts: number
    pendingOutboxCount: number
    cursors: SyncCursorRecord[]
    trustedDevices: TrustedDeviceRecord[]
  } {
    const openConflicts = this.conflictResolver
      .listConflicts()
      .filter((c) => c.status !== 'resolved').length
    return {
      ledgerId: this.deviceRegistry.getLedgerId(),
      activeKeyEpoch: this.keyManager.activeKeyEpoch,
      openConflicts,
      pendingOutboxCount: this.operationStore.countPendingOutbox(),
      cursors: this.operationStore.getCursors(),
      trustedDevices: this.deviceRegistry.listTrustedDevices()
    }
  }

  public listConflicts(): SyncConflictRecord[] {
    return this.conflictResolver.listConflicts()
  }

  public resolveConflict(decision: ConflictResolutionDecision): ImmutableLedgerOperation {
    return this.conflictResolver.resolveConflict(decision)
  }

  public listTrustedDevices(): TrustedDeviceRecord[] {
    return this.deviceRegistry.listTrustedDevices()
  }

  public async revokeDevice(input: {
    passphrase: string
    revokedDeviceId: string
  }): Promise<{ newKeyEpoch: number; revokedDeviceId: string; bundle: EpochRotationBundle }> {
    const identity = this.getLocalIdentity()
    const rotated = this.deviceRegistry.rotateKeyEpochAndRevokeDevice({
      passphrase: input.passphrase,
      revokedDeviceIds: [input.revokedDeviceId],
      keyManager: this.keyManager,
      issuedByDeviceId: identity.deviceId
    })

    // Upload signed epoch-<N+1>.bin bundle to all registered object-store transports
    const bundleBytes = Buffer.from(JSON.stringify(rotated.bundle), 'utf8')
    const bundleObj: EncryptedSyncObject = {
      kind: 'bootstrap',
      objectName: `epoch-${rotated.bundle.payload.keyEpoch}.bin`,
      keyEpoch: rotated.bundle.payload.keyEpoch,
      packetSha256: sha256HexBytes(bundleBytes),
      bytes: bundleBytes
    }
    for (const transport of this.transports.values()) {
      if (!isDirectTransport(transport)) {
        try {
          await transport.connect()
          await transport.upload([bundleObj])
          await transport.disconnect()
        } catch {
          // Non-fatal if an offline transport is temporarily unreachable; will publish on next sync
        }
      }
    }

    return {
      newKeyEpoch: rotated.bundle.payload.keyEpoch,
      revokedDeviceId: input.revokedDeviceId,
      bundle: rotated.bundle
    }
  }
}

export interface CreateGildstepSyncEngineOptions {
  engine: SqliteEngine
  displayName?: string
  platform?: TrustedDeviceRecord['platform']
  protector?: LocalSecretProtector
  isLocked?: () => boolean
  nowProvider?: () => Date
  initialMasterKey?: Uint8Array
  /** Invoked whenever MergeEngine materializes remote operations into Desktop's SQLite ledger tables. */
  onStateMaterialized?: (state: EvaluatedLedgerState) => void
}

export interface GildstepSyncEngineBundle {
  coordinator: SyncCoordinator
  deviceRegistry: DeviceRegistry
  operationStore: OperationStore
  mergeEngine: MergeEngine
  conflictResolver: ConflictResolver
  checkpointService: CheckpointService
  recoveryService: RecoveryService
  keyManager: KeyManager
  identity: LocalDeviceIdentityState
  outboxWriter: SyncOutboxWriter
}

/**
 * Creates the canonical `SyncOutboxWriter` bound to a sync engine bundle so `PortfolioRepository`
 * can automatically emit Ed25519-signed `ledger_operations` + `GSOP1`-encrypted `sync_outbox`
 * packets inside every normal Desktop UI write transaction (A20 / P0-17).
 */
export function createSyncOutboxWriter(
  bundle: Pick<
    GildstepSyncEngineBundle,
    'operationStore' | 'deviceRegistry' | 'keyManager' | 'identity'
  >
): SyncOutboxWriter {
  return {
    emitOperation(input: SyncOutboxOperationInput): ImmutableLedgerOperation {
      return bundle.operationStore.createSignedLocalOperation({
        ledgerId: bundle.deviceRegistry.getLedgerId(),
        actorId: bundle.identity.deviceId,
        actorEpoch: bundle.identity.actorEpoch,
        ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
        keyManager: bundle.keyManager,
        opType: input.opType,
        entityType: input.entityType,
        entityId: input.entityId,
        businessDate: input.businessDate,
        payload: input.payload,
        batchId: input.batchId ?? null,
        batchSize: input.batchSize ?? null,
        batchIndex: input.batchIndex ?? null,
        baseVersion: input.baseVersion ?? null,
        intradaySequence: input.intradaySequence ?? null,
        extraDependencies: input.dependencies,
        enqueueOutbox: true
      })
    }
  }
}

/**
 * Canonical factory for wiring the 9-module Gildstep v1.0.0 Sync Engine inside Desktop main/IPC.
 */
export function createGildstepSyncEngine(
  options: CreateGildstepSyncEngineOptions
): GildstepSyncEngineBundle {
  const deviceRegistry = new DeviceRegistry(options.engine, {
    protector: options.protector,
    nowProvider: options.nowProvider
  })
  const { identity, keyManager } = deviceRegistry.initializeOrLoadLocalIdentity({
    displayName: options.displayName,
    platform: options.platform,
    initialMasterKey: options.initialMasterKey
  })
  const getLocalIdentity = (): LocalDeviceIdentityState => identity
  const operationStore = new OperationStore(options.engine, {
    nowProvider: options.nowProvider
  })
  const mergeEngine = new MergeEngine(options.engine, operationStore, deviceRegistry, {
    nowProvider: options.nowProvider,
    onStateMaterialized: options.onStateMaterialized
  })
  const conflictResolver = new ConflictResolver({
    engine: options.engine,
    store: operationStore,
    mergeEngine,
    getLocalIdentity,
    keyManager,
    nowProvider: options.nowProvider
  })
  const checkpointService = new CheckpointService({
    engine: options.engine,
    store: operationStore,
    deviceRegistry,
    keyManager,
    nowProvider: options.nowProvider
  })
  const recoveryService = new RecoveryService({
    nowProvider: options.nowProvider
  })
  const coordinator = new SyncCoordinator({
    engine: options.engine,
    deviceRegistry,
    operationStore,
    mergeEngine,
    conflictResolver,
    checkpointService,
    recoveryService,
    keyManager,
    getLocalIdentity,
    isLocked: options.isLocked,
    nowProvider: options.nowProvider
  })
  const outboxWriter = createSyncOutboxWriter({
    operationStore,
    deviceRegistry,
    keyManager,
    identity
  })

  return {
    coordinator,
    deviceRegistry,
    operationStore,
    mergeEngine,
    conflictResolver,
    checkpointService,
    recoveryService,
    keyManager,
    identity,
    outboxWriter
  }
}
