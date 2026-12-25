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
  DownloadedSyncObject,
  EncryptedSyncObject,
  ISyncCoordinator,
  RemoteObjectRef,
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

const SEEN_REMOTE_OBJECTS_META_KEY = 'sync_seen_remote_objects_v1'
const MAX_SEEN_REMOTE_OBJECTS_PER_SCOPE = 10_000
const MAX_SEEN_REMOTE_SCOPES = 32
const DEFAULT_REMOTE_DOWNLOAD_CHUNK_SIZE = 20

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
  isDemoMode?: () => boolean
  nowProvider?: () => Date
  targetBatchBytes?: number
  downloadChunkSize?: number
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
  private readonly isDemoMode: () => boolean
  private readonly nowProvider: () => Date
  private readonly targetBatchBytes: number
  private readonly downloadChunkSize: number
  private readonly transports = new Map<SyncTransportId, SyncTransport>()
  private readonly seenRemoteObjectsByTransport = new Map<string, Set<string>>()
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
    this.isDemoMode = deps.isDemoMode ?? (() => false)
    this.nowProvider = deps.nowProvider ?? (() => new Date())
    this.targetBatchBytes = Math.min(256 * 1024, Math.max(64 * 1024, deps.targetBatchBytes ?? 128 * 1024))
    this.downloadChunkSize = Math.max(1, Math.min(100, deps.downloadChunkSize ?? DEFAULT_REMOTE_DOWNLOAD_CHUNK_SIZE))
    this.loadSeenRemoteObjectsFromDb()
  }

  private loadSeenRemoteObjectsFromDb(): void {
    try {
      const row = this.engine.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        SEEN_REMOTE_OBJECTS_META_KEY
      )
      if (!row?.value_json) return
      const parsed = JSON.parse(row.value_json) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      for (const [scope, ids] of Object.entries(parsed as Record<string, unknown>)) {
        if (!Array.isArray(ids)) continue
        const set = new Set<string>()
        for (const item of ids) {
          if (typeof item === 'string' && item.length > 0) {
            set.add(item)
          }
        }
        if (set.size > MAX_SEEN_REMOTE_OBJECTS_PER_SCOPE) {
          const trimmed = Array.from(set).slice(-MAX_SEEN_REMOTE_OBJECTS_PER_SCOPE)
          this.seenRemoteObjectsByTransport.set(scope, new Set(trimmed))
        } else if (set.size > 0) {
          this.seenRemoteObjectsByTransport.set(scope, set)
        }
      }
    } catch {
      // Non-fatal if DB metadata is unavailable or malformed
    }
  }

  private markSeenRemoteObject(scope: string, seenSet: Set<string>, objectId: string): void {
    // Refresh LRU position within this transport scope
    if (seenSet.has(objectId)) {
      seenSet.delete(objectId)
    }
    seenSet.add(objectId)
    while (seenSet.size > MAX_SEEN_REMOTE_OBJECTS_PER_SCOPE) {
      const oldest = seenSet.values().next().value
      if (oldest === undefined) break
      seenSet.delete(oldest)
    }
    // Refresh scope LRU order and cap total scopes persisted
    this.seenRemoteObjectsByTransport.delete(scope)
    this.seenRemoteObjectsByTransport.set(scope, seenSet)
    while (this.seenRemoteObjectsByTransport.size > MAX_SEEN_REMOTE_SCOPES) {
      const oldestScope = this.seenRemoteObjectsByTransport.keys().next().value
      if (oldestScope === undefined) break
      this.seenRemoteObjectsByTransport.delete(oldestScope)
    }
  }

  private persistSeenRemoteObjectsToDb(): void {
    if (this.engine.isFrozenReadOnly()) return
    try {
      const payload: Record<string, string[]> = {}
      for (const [scope, set] of this.seenRemoteObjectsByTransport.entries()) {
        if (set.size > 0) {
          payload[scope] = Array.from(set).slice(-MAX_SEEN_REMOTE_OBJECTS_PER_SCOPE)
        }
      }
      this.engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        SEEN_REMOTE_OBJECTS_META_KEY,
        JSON.stringify(payload),
        this.nowProvider().toISOString()
      )
    } catch {
      // Non-fatal cache write; in-memory set remains consistent
    }
  }

  private async downloadVerifiedChunk(
    transport: SyncTransport,
    chunkRefs: readonly RemoteObjectRef[]
  ): Promise<DownloadedSyncObject[]> {
    const downloaded = await transport.download(chunkRefs)
    const outstanding = new Map(chunkRefs.map((ref) => [ref.objectId, ref.kind]))
    for (const { ref } of downloaded) {
      if (outstanding.get(ref.objectId) !== ref.kind || !outstanding.delete(ref.objectId)) {
        throw new SyncTransportError('INTEGRITY_ERROR', 'Unexpected sync download')
      }
    }
    if (outstanding.size > 0) {
      throw new SyncTransportError('NETWORK_ERROR', 'Incomplete sync download', { retryable: true })
    }
    return downloaded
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

  private assertNotDemoMode(): void {
    if (this.isDemoMode()) {
      throw new SyncTransportError(
        'DEMO_MODE_SYNC_BLOCKED',
        'All sync transports are hard-blocked while Demo Sandbox Mode is active',
        { retryable: false }
      )
    }
    try {
      const row = this.engine.get<{ value_json: string }>(
        "SELECT value_json FROM app_meta WHERE key = 'profile'"
      )
      if (row?.value_json) {
        const parsed = JSON.parse(row.value_json)
        if (parsed === 'demo') {
          throw new SyncTransportError(
            'DEMO_MODE_SYNC_BLOCKED',
            'All sync transports are hard-blocked on Demo Sandbox databases',
            { retryable: false }
          )
        }
      }
    } catch (err) {
      if (err instanceof SyncTransportError) throw err
    }
  }

  /**
   * Serializes sync runs via a single shared async mutex so concurrent triggers
   * across transports or timers never race on cursors/outbox/checkpoints.
   */
  public async syncNow(
    transportId?: SyncTransportId,
    expectedScope?: {
      expectedLedgerId?: string
      expectedDeliveryScope?: string
    }
  ): Promise<SyncRunSummary[]> {
    const run = async (): Promise<SyncRunSummary[]> => {
      this.assertNotDemoMode()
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

      if (
        expectedScope?.expectedLedgerId &&
        this.deviceRegistry.getLedgerId() !== expectedScope.expectedLedgerId
      ) {
        throw new SyncTransportError(
          'POLICY_VIOLATION',
          'Active ledger changed while sync was queued.',
          { retryable: false }
        )
      }

      const targets = transportId
        ? [this.transports.get(transportId)].filter((t): t is SyncTransport => Boolean(t))
        : [...this.transports.values()]

      if (transportId && !targets.length) {
        if (expectedScope?.expectedDeliveryScope !== undefined) {
          throw new SyncTransportError(
            'POLICY_VIOLATION',
            'Sync destination configuration changed while sync was queued.',
            { retryable: false }
          )
        }
        throw new SyncTransportError('NOT_FOUND', 'Sync destination is unavailable')
      }

      if (transportId && expectedScope?.expectedDeliveryScope !== undefined) {
        const activeTarget = targets[0]
        const activeScope = activeTarget?.deliveryScope ?? activeTarget?.id ?? null
        if (activeScope !== expectedScope.expectedDeliveryScope) {
          throw new SyncTransportError(
            'POLICY_VIOLATION',
            'Sync destination configuration changed while sync was queued.',
            { retryable: false }
          )
        }
      }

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

  private computeDeliveryScopeKey(ledgerId: string, transport: SyncTransport): string {
    return (
      'sync.delivery.' +
      crypto
        .createHash('sha256')
        .update(JSON.stringify([ledgerId, transport.id, transport.deliveryScope ?? transport.id]))
        .digest('hex')
    )
  }

  private computeDestinationMetaKey(scopeKey: string): string {
    return 'sync.dest.meta.' + scopeKey.slice('sync.delivery.'.length)
  }

  private readDestinationMeta(scopeKey: string): {
    lastSuccessfulSyncAt: string | null
    lastError: string | null
  } {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM local_preferences WHERE key = ?',
      this.computeDestinationMetaKey(scopeKey)
    )
    if (!row?.value_json) {
      return { lastSuccessfulSyncAt: null, lastError: null }
    }
    try {
      const parsed = JSON.parse(row.value_json) as {
        lastSuccessfulSyncAt?: unknown
        lastError?: unknown
      }
      return {
        lastSuccessfulSyncAt:
          typeof parsed.lastSuccessfulSyncAt === 'string' && parsed.lastSuccessfulSyncAt.trim()
            ? parsed.lastSuccessfulSyncAt
            : null,
        lastError:
          typeof parsed.lastError === 'string' && parsed.lastError.trim() ? parsed.lastError : null
      }
    } catch {
      return { lastSuccessfulSyncAt: null, lastError: null }
    }
  }

  private writeDestinationMeta(
    scopeKey: string,
    patch: { lastSuccessfulSyncAt?: string | null; lastError?: string | null }
  ): void {
    if (this.engine.isFrozenReadOnly()) return
    const prev = this.readDestinationMeta(scopeKey)
    const next = {
      lastSuccessfulSyncAt:
        patch.lastSuccessfulSyncAt !== undefined
          ? patch.lastSuccessfulSyncAt
          : prev.lastSuccessfulSyncAt,
      lastError: patch.lastError !== undefined ? patch.lastError : prev.lastError
    }
    this.engine.run(
      `INSERT INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      this.computeDestinationMetaKey(scopeKey),
      JSON.stringify(next),
      this.nowProvider().toISOString()
    )
  }

  private sanitizeSyncErrorMessage(err: unknown): string {
    const msg = err instanceof Error ? err.message : String(err ?? 'Sync failed')
    return msg.replace(/[\r\n]+/g, ' ').slice(0, 180)
  }

  private async syncSingleTransport(transport: SyncTransport): Promise<SyncRunSummary> {
    const identity = this.getLocalIdentity()

    if (isDirectTransport(transport)) {
      const directScope = this.computeDeliveryScopeKey(identity.ledgerId, transport)
      // Capture operations present prior to direct sync so confirmed completion marks exact delivered scope
      const preSyncOps = this.operationStore.listUndelivered(directScope, identity.ledgerId)
      try {
        const summary = await transport.runDirectBidirectionalSync({
          operationStore: this.operationStore,
          mergeEngine: this.mergeEngine,
          checkpointService: this.checkpointService,
          deviceRegistry: this.deviceRegistry,
          keyManager: this.keyManager,
          localIdentity: identity
        })
        if (!this.engine.isFrozenReadOnly()) {
          // Always write the direct delivery scope marker (even when 0 ops needed push) so pendingUploadCount = 0 is reliable
          this.operationStore.recordDelivery(directScope, preSyncOps)
          const existingRow = this.engine.get<{ key: string }>(
            'SELECT key FROM local_preferences WHERE key = ?',
            directScope
          )
          if (!existingRow) {
            this.engine.run(
              `INSERT INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
              directScope,
              JSON.stringify(this.operationStore.getVersionVector()),
              summary.completedAtUtc
            )
          }
          this.writeDestinationMeta(directScope, {
            lastSuccessfulSyncAt: summary.completedAtUtc,
            lastError: null
          })
        }
        return summary
      } catch (err) {
        try {
          this.writeDestinationMeta(directScope, {
            lastError: this.sanitizeSyncErrorMessage(err)
          })
        } catch {
          // Non-fatal metadata write
        }
        throw err
      }
    }

    // Object-Store Transport Pipeline (Google Drive / WebDAV / Folder-SAF)
    try {
      await transport.connect()
      try {
        const scope = this.computeDeliveryScopeKey(identity.ledgerId, transport)
      const seenSet = this.seenRemoteObjectsByTransport.get(scope) ?? new Set<string>()
      this.seenRemoteObjectsByTransport.set(scope, seenSet)

      const feed = transport.capabilities.supportsIncrementalChangeFeed ? '__transport__' + scope : '__transport__'
      const changeToken = this.operationStore.getRemoteChangeToken(transport.id, feed)
      const discovered = await transport.discoverChanges({
        remoteChangeToken: changeToken,
        knownVersionVector: this.operationStore.getVersionVector()
      })

      if (discovered.listingTruncated) {
        throw new SyncTransportError(
          'SERVER_ERROR',
          'Remote object listing was truncated before completion; refusing to prune or claim full sync success',
          { retryable: true }
        )
      }

      // Download order: bootstrap epoch bundles -> checkpoints -> op_batches -> acks
      const uniqueRefs = new Map(discovered.refs.map((ref) => [ref.objectId, ref]))
      const toDownload = [...uniqueRefs.values()].filter(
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
        const chunkSize = this.downloadChunkSize
        const bootstrapRefs = toDownload.filter((ref) => ref.kind === 'bootstrap')
        const checkpointRefs = toDownload.filter((ref) => ref.kind === 'checkpoint')
        const opBatchRefs = toDownload.filter((ref) => ref.kind === 'op_batch')
        const ackRefs = toDownload.filter((ref) => ref.kind === 'ack')

        // 1. Apply any newer bootstrap epoch rotation bundles FIRST so later epochs decrypt cleanly!
        if (bootstrapRefs.length > 0) {
          const bundles: EpochRotationBundle[] = []
          for (let start = 0; start < bootstrapRefs.length; start += chunkSize) {
            const downloadedChunk = await this.downloadVerifiedChunk(
              transport,
              bootstrapRefs.slice(start, start + chunkSize)
            )
            for (const b of downloadedChunk) {
              const parsed = JSON.parse(Buffer.from(b.bytes).toString('utf8')) as EpochRotationBundle
              if (parsed.payload?.ledgerId === identity.ledgerId) {
                bundles.push(parsed)
              }
            }
          }
          bundles.sort((a, b) => a.payload.keyEpoch - b.payload.keyEpoch)
          for (const bundle of bundles) {
            if (bundle.payload.keyEpoch > this.keyManager.activeKeyEpoch) {
              this.deviceRegistry.applySignedEpochBundle({
                bundle,
                localDeviceId: identity.deviceId,
                localX25519PrivateKeyRaw: identity.keys.x25519PrivateKeyRaw,
                keyManager: this.keyManager
              })
            }
          }
        }

        // 2. Apply checkpoints in bounded chunks
        for (let start = 0; start < checkpointRefs.length; start += chunkSize) {
          if (this.isLocked() || this.engine.isFrozenReadOnly()) {
            throw new SyncTransportError('LOCKED', 'Sync was paused')
          }
          const downloadedChunk = await this.downloadVerifiedChunk(
            transport,
            checkpointRefs.slice(start, start + chunkSize)
          )
          for (const cp of downloadedChunk) {
            const applied = this.checkpointService.applyCheckpointPacket({
              packetBytes: cp.bytes,
              remoteObjectRef: cp.ref.objectId,
              mergeEngine: this.mergeEngine,
              transportId: transport.id,
              localDeviceId: identity.deviceId
            })
            downloadedOps += applied.payload.operations.length
            appliedOps += applied.mergeOutcome.appliedOperationIds.length
            pendingOps += applied.mergeOutcome.pendingOperationIds.length
            quarantinedConflicts += applied.mergeOutcome.quarantinedConflictIds.length
            this.markSeenRemoteObject(scope, seenSet, cp.ref.objectId)
          }
          this.persistSeenRemoteObjectsToDb()
        }

        // 3. Decode & ingest op_batches in bounded chunks so large remote histories never buffer unboundedly
        for (let start = 0; start < opBatchRefs.length; start += chunkSize) {
          if (this.isLocked() || this.engine.isFrozenReadOnly()) {
            throw new SyncTransportError('LOCKED', 'Sync was paused')
          }
          const downloadedChunk = await this.downloadVerifiedChunk(
            transport,
            opBatchRefs.slice(start, start + chunkSize)
          )
          const chunkOps: ImmutableLedgerOperation[] = []
          for (const obj of downloadedChunk) {
            const decoded = this.keyManager.decodePacket(obj.bytes)
            if (decoded.header.kind !== 'op_batch') {
              throw new SyncTransportError('INTEGRITY_ERROR', 'Operation batch expected')
            }
            const parsed = JSON.parse(decoded.plaintext.toString('utf8')) as {
              operations?: ImmutableLedgerOperation[]
            }
            if (!Array.isArray(parsed.operations) || parsed.operations.length === 0) {
              throw new SyncTransportError('INTEGRITY_ERROR', 'Missing operations in batch')
            }
            for (const op of parsed.operations) chunkOps.push(op)
            downloadedOps += parsed.operations.length
          }

          if (chunkOps.length > 0) {
            const mergeOutcome = this.mergeEngine.ingestOperations(chunkOps, {
              transportId: transport.id,
              remoteObjectRefPrefix: `${transport.id}`
            })
            if (mergeOutcome.rejectedOperationIds.length > 0) {
              throw new SyncTransportError('INTEGRITY_ERROR', 'Some operations could not be applied')
            }
            appliedOps += mergeOutcome.appliedOperationIds.length
            pendingOps += mergeOutcome.pendingOperationIds.length
            quarantinedConflicts += mergeOutcome.quarantinedConflictIds.length
          }

          // Advance only after this chunk's merge transaction commits. A failed download or
          // projection must be replayable, including in the same application process.
          for (const { ref } of downloadedChunk) {
            this.markSeenRemoteObject(scope, seenSet, ref.objectId)
          }
          this.persistSeenRemoteObjectsToDb()
        }

        // 4. Decode peer acknowledgements in bounded chunks to feed ACK-gated pruning!
        for (let start = 0; start < ackRefs.length; start += chunkSize) {
          const downloadedChunk = await this.downloadVerifiedChunk(
            transport,
            ackRefs.slice(start, start + chunkSize)
          )
          for (const ackObj of downloadedChunk) {
            try {
              const decoded = this.keyManager.decodePacket(ackObj.bytes)
              if (decoded.header.kind !== 'ack') continue
              const ackPayload = JSON.parse(decoded.plaintext.toString('utf8')) as {
                deviceId?: string
                ledgerId?: string
                checkpointId?: string | null
              }
              if (
                ackPayload.deviceId &&
                ackPayload.checkpointId &&
                (ackPayload.ledgerId === undefined || ackPayload.ledgerId === identity.ledgerId)
              ) {
                this.operationStore.recordCheckpointAck(ackPayload.checkpointId, ackPayload.deviceId)
              }
            } catch {
              // Ignore undecryptable/stale ack frames
            }
          }
        }
      }

      if (discovered.nextChangeToken !== null) {
        this.operationStore.updateRemoteChangeToken(transport.id, discovered.nextChangeToken, feed)
      }

      // 5. Batch queued outbox ops into 64-256 KiB opaque GSOP1 objects and upload
      const queued = this.operationStore.listUndelivered(scope, identity.ledgerId)
      let uploadedOps = 0
      for (let start = 0; start < queued.length; start += 1000) {
        if (this.isLocked() || this.engine.isFrozenReadOnly()) {
          throw new SyncTransportError('LOCKED', 'Sync was paused')
        }
        const opsToUpload = queued.slice(start, start + 1000)
        const uploadObjects = this.packOperationsIntoBatches(
          opsToUpload,
          Math.min(this.targetBatchBytes, transport.capabilities.maxBatchBytes)
        )
        const receipts = await transport.upload(uploadObjects)
        const expected = new Map(uploadObjects.map((o) => [o.objectName, o.packetSha256]))
        const uploaded = new Set<string>()
        for (const receipt of receipts) {
          if (!receipt.objectId || uploaded.has(receipt.objectId) ||
              expected.get(receipt.objectName) !== receipt.packetSha256 ||
              !expected.delete(receipt.objectName)) {
            throw new SyncTransportError('INTEGRITY_ERROR', 'Invalid upload confirmation')
          }
          uploaded.add(receipt.objectId)
        }
        if (expected.size > 0) {
          throw new SyncTransportError('NETWORK_ERROR', 'Missing upload confirmation', { retryable: true })
        }
        for (const objectId of uploaded) {
          this.markSeenRemoteObject(scope, seenSet, objectId)
        }
        this.persistSeenRemoteObjectsToDb()
        this.operationStore.recordDelivery(scope, opsToUpload)
        uploadedOps += opsToUpload.length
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
            ledgerId: identity.ledgerId,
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
      // A locally created or differently hosted checkpoint is not proof that the
      // target contains a recoverable copy. Only prune objects listed on this target.
      const checkpointRef = latestCp && this.operationStore.getCheckpointRecord(latestCp.checkpointId)?.remoteObjectRef
      if (latestCp && isPrunableTransport(transport) && !this.isLocked() &&
          discovered.fullRescanPerformed && !discovered.listingTruncated &&
          checkpointRef && uniqueRefs.get(checkpointRef)?.kind === 'checkpoint') {
        const pruneCheck = this.checkpointService.evaluatePrunableChunks(latestCp.checkpointId)
        if (pruneCheck.eligible && pruneCheck.prunableChunkRefs.length > 0) {
          const toDelete = pruneCheck.prunableChunkRefs.filter((id) => uniqueRefs.get(id)?.kind === 'op_batch')
          if (toDelete.length) await transport.deleteObjects(toDelete)
        }
      }

      const completedAtUtc = this.nowProvider().toISOString()
      this.writeDestinationMeta(scope, {
        lastSuccessfulSyncAt: completedAtUtc,
        lastError: null
      })

      return {
        transportId: transport.id,
        uploadedOps,
        downloadedOps,
        appliedOps,
        pendingOps,
        quarantinedConflicts,
        activeKeyEpoch: this.keyManager.activeKeyEpoch,
        completedAtUtc
      }
      } finally {
        await transport.disconnect()
      }
    } catch (err) {
      try {
        // Recompute from current transport.deliveryScope so error lands on the exact scope getStatus() reads!
        const errorScope = this.computeDeliveryScopeKey(identity.ledgerId, transport)
        this.writeDestinationMeta(errorScope, {
          lastError: this.sanitizeSyncErrorMessage(err)
        })
      } catch {
        // Non-fatal metadata write
      }
      throw err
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
      const est = Buffer.byteLength(JSON.stringify(op), 'utf8') + 1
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

  public getDestinationStatuses(): Array<{
    transportId: SyncTransportId
    deliveryScope: string
    pendingUploadCount: number | null
    lastSyncedAt: string | null
    lastError: string | null
    status: 'synced' | 'not_synced' | 'pending' | 'error'
  }> {
    const ledgerId = this.deviceRegistry.getLedgerId()
    const out: Array<{
      transportId: SyncTransportId
      deliveryScope: string
      pendingUploadCount: number | null
      lastSyncedAt: string | null
      lastError: string | null
      status: 'synced' | 'not_synced' | 'pending' | 'error'
    }> = []

    for (const transport of this.transports.values()) {
      const scope = this.computeDeliveryScopeKey(ledgerId, transport)
      const meta = this.readDestinationMeta(scope)
      let pendingUploadCount: number | null
      if (isDirectTransport(transport)) {
        const hasDirectAckRecord = Boolean(
          this.engine.get<{ key: string }>(
            'SELECT key FROM local_preferences WHERE key = ?',
            scope
          )
        )
        pendingUploadCount = hasDirectAckRecord
          ? this.operationStore.listUndelivered(scope, ledgerId).length
          : null
      } else {
        pendingUploadCount = this.operationStore.listUndelivered(scope, ledgerId).length
      }

      const status: 'synced' | 'not_synced' | 'pending' | 'error' = meta.lastError
        ? 'error'
        : !meta.lastSuccessfulSyncAt
          ? 'not_synced'
          : pendingUploadCount !== null && pendingUploadCount > 0
            ? 'pending'
            : 'synced'

      out.push({
        transportId: transport.id,
        deliveryScope: transport.deliveryScope ?? transport.id,
        pendingUploadCount,
        lastSyncedAt: meta.lastSuccessfulSyncAt,
        lastError: meta.lastError,
        status
      })
    }
    return out
  }

  public getStatus(): {
    ledgerId: string
    activeKeyEpoch: number
    openConflicts: number
    pendingOutboxCount: number
    cursors: SyncCursorRecord[]
    trustedDevices: TrustedDeviceRecord[]
    destinations: Array<{
      transportId: SyncTransportId
      deliveryScope: string
      pendingUploadCount: number | null
      lastSyncedAt: string | null
      lastError: string | null
      status: 'synced' | 'not_synced' | 'pending' | 'error'
    }>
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
      trustedDevices: this.deviceRegistry.listTrustedDevices(),
      destinations: this.getDestinationStatuses()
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
  isDemoMode?: () => boolean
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
    isDemoMode: options.isDemoMode,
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
