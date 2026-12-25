// Canonical TypeScript interfaces for Gildstep v1.0.0 Peer-to-Peer Sync Core.
// Exported for Desktop IPC/UI wiring (@desktop-app) and Phase 3-4 sync implementation (@core-sync).

import type { ImmutableLedgerOperation } from '../../../shared/engine/ledger'

export type SyncTransportId =
  | 'google_drive'
  | 'tailscale'
  | 'lan'
  | 'webdav'
  | 'folder_saf'
  | 's3_compatible'

export type NetworkPolicyId =
  | 'MarketQuotePolicy'
  | 'MarketIntelPolicy'
  | 'GoogleDrivePolicy'
  | 'WebDavPolicy'
  | 'S3CompatiblePolicy'
  | 'AiProviderPolicy'
  | 'LocalLanPolicy'
  | 'TailscalePolicy'

export type ConflictKind =
  | 'broker_order_mismatch'
  | 'concurrent_economic_edit'
  | 'edit_vs_reversal'
  | 'concurrent_oversell'
  | 'archived_account_write'
  | 'reconciliation_lock_violation'
  | 'unknown_op_type'
  | 'operation_hash_tampering'
  | 'divergent_conflict_resolution'
  | 'missing_prerequisite_entity'
  | 'other'

export type ConflictBucketType =
  | 'entity'
  | 'position'
  | 'cash'
  | 'account'
  | 'reconciliation_lock'
  | 'security'
  | 'protocol'

export interface SyncCursorRecord {
  transportId: SyncTransportId
  remoteActorId: string
  remoteActorEpoch: number
  /** 5 independent states — NEVER collapsed into a single revision integer. */
  receivedSeq: number
  validatedSeq: number
  appliedSeq: number
  pendingCount: number
  acknowledgedSeq: number
  remoteChangeToken: string | null
  lastCheckpointId: string | null
  lastCheckpointAckedAt: string | null
  updatedAt: string
}

export interface SyncConflictRecord {
  conflictId: string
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
  localCommittedImpacted: boolean
  status: 'open' | 'escalated' | 'resolved'
  resolutionOpId: string | null
  resolvedDecision: Record<string, unknown> | null
  detectedAt: string
  resolvedAt: string | null
}

export interface ConflictResolutionDecision {
  conflictId: string
  action: 'keep_local' | 'keep_remote' | 'keep_both' | 'keep_specific_ops' | 'dismiss_quarantine' | 'unlock_and_apply'
  winningOpIds?: string[]
  note?: string | null
}

export interface TrustedDeviceRecord {
  deviceId: string
  ledgerId: string
  displayName: string
  platform: 'windows' | 'android' | 'macos' | 'ios' | 'linux'
  ed25519PublicKeyB64: string
  x25519PublicKeyB64: string
  currentActorEpoch: number
  minKeyEpoch: number
  maxKeyEpoch: number
  status: 'active' | 'revoked'
  pairedAt: string
  lastSeenAt: string | null
  revokedAt: string | null
  revocationOpId: string | null
  revocationSignatureB64: string | null
}

export interface DevicePairingQrPayload {
  protocolVersion: 1
  randomPairingSessionId: string
  ephemeralPairingPublicKey: string
  oneTimeRandomChallenge: string
  candidateAddresses: string[]
  expiresAt: string
}

export interface DualVaultSummary {
  ledgerId: string
  accountCount: number
  transactionCount: number
  earliestBusinessDate: string | null
  latestBusinessDate: string | null
  baseCurrency: string
}

export interface DualVaultAdoptionChoice {
  primaryLedgerId: string
  secondaryBackupGsbackupPath: string
  secondaryBackupCsvPath: string
}

export interface SyncTransportCapabilities {
  supportsIncrementalChangeFeed: boolean
  supportsResumableUpload: boolean
  supportsDirectBidirectionalHttp: boolean
  supportsConditionalWrite: boolean
  maxBatchBytes: number
}

export interface TransportCursor {
  remoteChangeToken: string | null
  knownVersionVector: Record<string, number>
}

export interface RemoteObjectRef {
  kind: 'bootstrap' | 'checkpoint' | 'op_batch' | 'head' | 'ack'
  objectId: string
  etag?: string | null
  sizeBytes?: number
  keyEpoch?: number
}

export interface DiscoveredChanges {
  refs: RemoteObjectRef[]
  nextChangeToken: string | null
  fullRescanPerformed: boolean
  /** True when remote listing hit page cap or returned an incomplete continuation state (must fail-closed & block pruning). */
  listingTruncated?: boolean
}

export interface EncryptedSyncObject {
  kind: 'bootstrap' | 'checkpoint' | 'op_batch' | 'head' | 'ack'
  objectName: string
  keyEpoch: number
  packetSha256: string
  bytes: Uint8Array
  expectedEtag?: string | null
}

export interface UploadReceipt {
  objectId: string
  objectName: string
  packetSha256: string
  etag?: string | null
  alreadyExisted: boolean
}

export interface DownloadedSyncObject {
  ref: RemoteObjectRef
  bytes: Uint8Array
  etag?: string | null
}

export interface EncryptedProgressHead {
  deviceIdHash: string
  kind: 'head' | 'ack'
  bytes: Uint8Array
  expectedEtag?: string | null
}

export interface SyncTransport {
  readonly id: SyncTransportId
  /** Local-only target identity, available after connect. Never sent over the wire. */
  readonly deliveryScope?: string
  readonly policy: NetworkPolicyId
  readonly capabilities: SyncTransportCapabilities
  connect(): Promise<void>
  discoverChanges(cursor: TransportCursor): Promise<DiscoveredChanges>
  upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]>
  download(refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]>
  publishProgress(progress: EncryptedProgressHead): Promise<void>
  disconnect(): Promise<void>
}

export interface SyncRunSummary {
  transportId: SyncTransportId
  uploadedOps: number
  downloadedOps: number
  appliedOps: number
  pendingOps: number
  quarantinedConflicts: number
  activeKeyEpoch: number
  completedAtUtc: string
}

export interface SyncOutboxOperationInput {
  businessDate: string
  opType: string
  entityType: string
  entityId: string
  payload: Record<string, unknown>
  batchId?: string | null
  batchSize?: number | null
  batchIndex?: number | null
  baseVersion?: string | null
  intradaySequence?: number | null
  dependencies?: Record<string, number>
}

/**
 * Atomic bridge wired by Desktop's sync runtime into `PortfolioRepository` so every normal
 * UI mutation automatically appends a signed `ledger_operations` record and encrypted `GSOP1`
 * `sync_outbox` packet inside the SAME SQLite transaction (A20 / P0-17).
 */
export interface SyncOutboxWriter {
  emitOperation(input: SyncOutboxOperationInput): ImmutableLedgerOperation
}

export interface IOperationStore {
  appendLocalOperation(op: ImmutableLedgerOperation): void
  getOperationById(operationId: string): ImmutableLedgerOperation | null
  listOperationsAfter(versionVector: Readonly<Record<string, number>>): ImmutableLedgerOperation[]
  getVersionVector(): Record<string, number>
  getCursors(transportId?: SyncTransportId): SyncCursorRecord[]
  enqueueOutboxPacket(input: {
    operationId: string
    batchId: string | null
    keyEpoch: number
    packetHash: string
    encryptedBlob: Uint8Array
  }): void
}

export interface MergeOutcome {
  appliedOperationIds: string[]
  pendingOperationIds: string[]
  quarantinedConflictIds: string[]
  duplicateOperationIds: string[]
  rejectedOperationIds: string[]
}

export interface IMergeEngine {
  ingestOperations(operations: readonly ImmutableLedgerOperation[]): MergeOutcome
  retryPendingOperations(): MergeOutcome
  getQuarantinedBucketKeys(): ReadonlySet<string>
}

export interface IConflictResolver {
  listConflicts(filter?: { status?: SyncConflictRecord['status'] }): SyncConflictRecord[]
  resolveConflict(decision: ConflictResolutionDecision): ImmutableLedgerOperation
}

export interface ISyncCoordinator {
  registerTransport(transport: SyncTransport): void
  syncNow(transportId?: SyncTransportId): Promise<SyncRunSummary[]>
  getStatus(): {
    ledgerId: string
    activeKeyEpoch: number
    openConflicts: number
    pendingOutboxCount: number
    cursors: SyncCursorRecord[]
    trustedDevices: TrustedDeviceRecord[]
  }
  listConflicts(): SyncConflictRecord[]
  resolveConflict(decision: ConflictResolutionDecision): ImmutableLedgerOperation
  listTrustedDevices(): TrustedDeviceRecord[]
  revokeDevice(input: {
    passphrase: string
    revokedDeviceId: string
  }): Promise<{ newKeyEpoch: number; revokedDeviceId: string }>
}
