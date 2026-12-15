// Vault security, DB health, encrypted backups, MCP access control & sync mirror domain types.

import type { CredentialSecretState, ProfileId } from './core'
import type { MobileProjectionPublishResult, MobileProjectionStatusSummary } from './mobileSync'

export const DB_HEALTH_STATES = [
  'healthy',
  'file_locked',
  'schema_too_new',
  'corrupted_readonly',
  'engine_unavailable'
] as const

export type DbHealthState = (typeof DB_HEALTH_STATES)[number]

export const LOCK_CONFIG_STATES = ['disabled', 'active', 'lock_config_corrupted'] as const

export type LockConfigState = (typeof LOCK_CONFIG_STATES)[number]

export const WRITE_GATE_STATES = ['open', 'draining', 'frozen_readonly'] as const

export type WriteGateState = (typeof WRITE_GATE_STATES)[number]

export interface SecurityStatus {
  lockConfigState: LockConfigState
  isLockEnabled: boolean
  isLocked: boolean
  privacyBlur: boolean
  sessionEpoch: number
  failedAttempts: number
  lockedUntilIso: string | null
}

export interface DbHealthStatus {
  state: DbHealthState
  profile: ProfileId
  dbPath: string
  engineKind: 'node:sqlite'
  quarantineDir: string | null
  writeGate: WriteGateState
  errorCode: string | null
  message: string | null
  detectedSchemaVersion: number | null
  expectedSchemaVersion: number
  ledgerGeneration?: number
}

export interface DbHealthChangedEvent {
  dbHealth: DbHealthStatus
  profile: ProfileId
  ledgerGeneration: number
}

export interface BackupFileEntry {
  fileName: string
  fullPath: string
  category: 'auto' | 'pre_migration' | 'corrupted' | 'encrypted'
  createdAt: string
  sizeBytes: number
}

export interface EncryptedBackupHeader {
  magic: 'GSBACKUP'
  version: 1
  kdf: 'scrypt'
  scryptN: number
  scryptR: number
  scryptP: number
  keyLen: 32
  saltBase64: string
  ivBase64: string
  createdAt: string
  appId: 'io.github.suirinx.gildstep'
  schemaVersion: number
  profile: ProfileId
}

export const MCP_ACCESS_MODES = ['privacy_ratio_only', 'full_amounts', 'full_control'] as const

export type McpAccessMode = (typeof MCP_ACCESS_MODES)[number]

export const MCP_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled'
] as const

export type McpApprovalStatus = (typeof MCP_APPROVAL_STATUSES)[number]

export interface McpPendingApprovalRecord {
  approvalId: string
  toolName: string
  actionSummary: string
  impactDetail: string
  riskLevel: 'high' | 'critical'
  requestedAt: string
  expiresAt: string
  status: McpApprovalStatus
}

export interface McpActionAuditRecord {
  id: string
  toolName: string
  accessMode: McpAccessMode
  category: 'read' | 'write' | 'destructive' | 'broker_trade'
  outcome:
    | 'allowed'
    | 'blocked'
    | 'approval_approved'
    | 'approval_rejected'
    | 'approval_timeout'
    | 'error'
  summary: string
  backupPath: string | null
  createdAt: string
}

export const MCP_DOMAIN_PERMISSION_KEYS = [
  'ledgerRead',
  'ledgerWrite',
  'marketSync',
  'wealthPlanning',
  'brokerReadPreview',
  'liveTradeApproval'
] as const

export type McpDomainPermissionKey = (typeof MCP_DOMAIN_PERMISSION_KEYS)[number]

export interface McpDomainPermissions {
  ledgerRead: boolean
  ledgerWrite: boolean
  marketSync: boolean
  wealthPlanning: boolean
  brokerReadPreview: boolean
  /** Permanently locked false via MCP; live broker dispatch is unconditionally forbidden. */
  liveTradeApproval: boolean
}

export const DEFAULT_MCP_DOMAIN_PERMISSIONS: McpDomainPermissions = {
  ledgerRead: true,
  ledgerWrite: true,
  marketSync: true,
  wealthPlanning: true,
  brokerReadPreview: true,
  liveTradeApproval: false
}

export interface McpSettingsRecord {
  enabled: boolean
  accessMode: McpAccessMode
  httpEnabled: boolean
  httpPort: number
  hasHttpToken: boolean
  permissionEpoch: number
  stdioBridgeCommand: string
  stdioBridgeAvailable?: boolean
  offlineBoundaryNote: string
  domainPermissions?: McpDomainPermissions
  killSwitchActive?: boolean
}

export interface UpdateMcpSettingsInput {
  enabled?: boolean
  accessMode?: McpAccessMode
  httpEnabled?: boolean
  httpPort?: number
  rotateToken?: boolean
  domainPermissions?: Partial<McpDomainPermissions>
  killSwitchActive?: boolean
}

export interface McpStatusSnapshot {
  enabled: boolean
  runningHttp: boolean
  httpUrl: string | null
  accessMode: McpAccessMode
  permissionEpoch: number
  activeRequests: number
  lastRequestAt: string | null
  blockedByLockCount: number
  killSwitchActive?: boolean
}

export const SYNC_MIRROR_MODES = ['folder', 'webdav'] as const

export type SyncMirrorMode = (typeof SYNC_MIRROR_MODES)[number]

export function computeSyncTargetIdentity(input: {
  mode: SyncMirrorMode
  folderPath?: string | null
  webdavUrl?: string | null
  webdavUsername?: string | null
  webdavRemoteDir?: string | null
  allowLocalHttpWebdav?: boolean
}): string {
  if (input.mode === 'folder') {
    const raw = (input.folderPath ?? '').trim()
    const normalizedFolder = raw.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
    return `folder:${normalizedFolder}`
  }
  const rawUrl = (input.webdavUrl ?? '').trim()
  const username = (input.webdavUsername ?? '').trim()
  const remoteDir =
    (input.webdavRemoteDir ?? '').trim().replace(/^\/+|\/+$/g, '') || 'Gildstep-Sync'
  const lanFlag = input.allowLocalHttpWebdav ? 'lan' : 'https'
  try {
    const parsed = new URL(rawUrl)
    const protocol = parsed.protocol.toLowerCase()
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    const defaultPort = protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : ''
    const port = parsed.port || defaultPort
    const basePath = parsed.pathname.replace(/\/+$/, '') || '/'
    return `webdav:${protocol}//${host}:${port}${basePath}|${username}|${remoteDir}|${lanFlag}`
  } catch {
    return `webdav:raw:${rawUrl}|${username}|${remoteDir}|${lanFlag}`
  }
}

export interface SyncManifestRecord {
  formatVersion: 1
  app: 'Gildstep'
  profile: 'real'
  schemaVersion: number
  revision: number
  deviceId: string
  deviceName: string
  updatedAt: string
  latestFile: string
  sha256: string
  sizeBytes: number
  kdf: 'scrypt'
  cipher: 'aes-256-gcm'
}

export type SyncMirrorErrorCode =
  | 'VALIDATION_ERROR'
  | 'SAFE_STORAGE_UNAVAILABLE'
  | 'SSRF_BLOCKED'
  | 'PROXY_UNREACHABLE'
  | 'SYNC_NOT_CONFIGURED'
  | 'SYNC_CONFLICT'
  | 'CONFLICT_PRECONDITION_FAILED'
  | 'SYNC_SNAPSHOT_CHANGED'
  | 'SYNC_IN_PROGRESS'
  | 'SHA256_MISMATCH'
  | 'WEBDAV_ERROR'
  | 'IO_ERROR'

export type SyncConflictReason =
  | 'same_revision_hash_divergence'
  | 'etag_mismatch'
  | 'remote_revision_ahead'
  | 'divergent_local_and_remote'

export interface SyncMirrorSettingsRecord {
  enabled: boolean
  mode: SyncMirrorMode
  folderPath: string
  webdavUrl: string
  webdavUsername: string
  webdavRemoteDir: string
  allowLocalHttpWebdav: boolean
  maxSnapshots: number
  deviceId: string
  deviceName: string
  targetIdentity?: string
  hasSavedPassphrase: boolean
  hasSavedWebdavPassword: boolean
  safeStorageAvailable: boolean
  credentialState?: CredentialSecretState
  passphraseCredentialState?: CredentialSecretState
  webdavPasswordCredentialState?: CredentialSecretState
  secretError?: string | null
  lastSyncedRevision: number
  lastSyncedAt: string | null
  lastSyncedSha256: string | null
  lastSyncedFile: string | null
  lastRemoteEtag?: string | null
  hasLocalUnpublishedChanges?: boolean
  localUnpublishedChanges?: boolean
  publishMobileProjection?: boolean
  autoPublishMobileProjection?: boolean
  mobileProjection?: MobileProjectionStatusSummary | null
}

export interface UpdateSyncMirrorSettingsInput {
  enabled?: boolean
  mode?: SyncMirrorMode
  folderPath?: string
  webdavUrl?: string
  webdavUsername?: string
  webdavRemoteDir?: string
  allowLocalHttpWebdav?: boolean
  maxSnapshots?: number
  deviceName?: string
  syncPassphrase?: string
  clearSyncPassphrase?: boolean
  webdavPassword?: string
  clearWebdavPassword?: boolean
  publishMobileProjection?: boolean
  autoPublishMobileProjection?: boolean
}

export type SyncRemoteStatus =
  | 'unconfigured'
  | 'in_sync'
  | 'local_ahead'
  | 'remote_ahead'
  | 'conflict'
  | 'unreachable'

export interface SyncMirrorStatusResult {
  settings: SyncMirrorSettingsRecord
  remoteManifest: SyncManifestRecord | null
  remoteStatus: SyncRemoteStatus
  statusMessage: string
  conflictReason?: SyncConflictReason | null
  errorCode?: SyncMirrorErrorCode | null
  remoteRevision?: number | null
  lastSyncedRevision?: number
  hasLocalUnpublishedChanges?: boolean
  localUnpublishedChanges?: boolean
  remotePayloadSha256?: string | null
  lastSyncedSha256?: string | null
  localSnapshotSha256?: string | null
  remoteEtag?: string | null
  lastRemoteEtag?: string | null
  mobileProjection?: MobileProjectionStatusSummary | null
}

export interface SyncPushResult {
  status: 'pushed' | 'conflict'
  manifest: SyncManifestRecord | null
  remoteManifest: SyncManifestRecord | null
  targetIdentity?: string
  prunedCount: number
  message: string
  conflictReason?: SyncConflictReason | null
  errorCode?: SyncMirrorErrorCode | null
  remoteRevision?: number | null
  lastSyncedRevision?: number
  hasLocalUnpublishedChanges?: boolean
  localUnpublishedChanges?: boolean
  remotePayloadSha256?: string | null
  lastSyncedSha256?: string | null
  localSnapshotSha256?: string | null
  preservedSnapshotFile?: string | null
  remoteEtag?: string | null
  expectedEtag?: string | null
  mobileProjection?: MobileProjectionPublishResult | null
}

export interface SyncPullResult {
  status: 'restored' | 'verified_only' | 'no_remote_backup'
  manifest: SyncManifestRecord | null
  sha256Verified: boolean
  ledgerGeneration?: number
  message: string
}

export const BACKUP_DRILL_STATUSES = ['never', 'passed', 'failed'] as const

export type BackupDrillStatus = (typeof BACKUP_DRILL_STATUSES)[number]

export const BACKUP_DRILL_SOURCE_KINDS = ['auto_snapshot', 'encrypted_hfbackup'] as const

export type BackupDrillSourceKind = (typeof BACKUP_DRILL_SOURCE_KINDS)[number]

export interface PickEncryptedBackupFileResult {
  selected: boolean
  selectionToken: string | null
  fileName: string | null
}

export interface BackupSandboxDrillResult {
  id: string
  executedAt: string
  sourceFile: string | null
  backupKind: 'auto_snapshot' | 'encrypted_backup' | 'live_vacuum_copy'
  passed: boolean
  integrityCheckOk: boolean
  foreignKeyCheckOk: boolean
  schemaVersion: number | null
  tableCount: number
  ledgerEventCount: number
  durationMs: number
  errorMessage: string | null
}
