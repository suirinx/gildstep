// Renderer-local structural mirror of SyncContracts.ts types so tsconfig.web.json
// stays cleanly decoupled from Electron main-process files while preserving exact structural compatibility.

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
  action:
    | 'keep_local'
    | 'keep_remote'
    | 'keep_both'
    | 'keep_specific_ops'
    | 'dismiss_quarantine'
    | 'unlock_and_apply'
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

export type SyncDestinationTransportId =
  | 'tailscale'
  | 'lan'
  | 'google_drive'
  | 'webdav'
  | 'folder_saf'
  | 's3_compatible'

export interface SyncDestinationProgress {
  id: string
  transportId: SyncDestinationTransportId
  deliveryScope?: string | null
  label: string
  lastSyncedAt: string | null
  pendingUploadCount: number | null
  status: 'synced' | 'not_synced' | 'pending' | 'listening' | 'reauth_required' | 'error' | 'idle'
  canRetry?: boolean
  lastError?: string | null
}

export interface GildstepSyncStatusSnapshot {
  ledgerId: string | null
  activeKeyEpoch: number
  openConflicts: number
  pendingOutboxCount: number
  trustedDevices: TrustedDeviceRecord[]
  destinations?: SyncDestinationProgress[]
  directServer: {
    running: boolean
    policy: 'TailscalePolicy' | 'LocalLanPolicy' | null
    host: string | null
    port: number | null
    advertisedBaseUrl: string | null
  }
  googleDrive: {
    hasCredentials: boolean
    credentialSource: 'build_env' | 'byo' | 'none'
    connected: boolean
    hasDriveFileScope: boolean
  }
  proxyBlocked: boolean
}

export interface GildstepSyncIpcResult<T> {
  ok: boolean
  data?: T
  error?: string
  message?: string
}

export interface GildstepSyncBridge {
  getStatus: () => Promise<GildstepSyncIpcResult<GildstepSyncStatusSnapshot>>
  syncNow: (input?: {
    transportId?: 'google_drive' | 'tailscale' | 'lan' | 'webdav' | 'folder_saf' | 's3_compatible'
    expectedDeliveryScope?: string
  }) => Promise<GildstepSyncIpcResult<Array<{ transportId: string; uploadedOps: number; appliedOps: number; quarantinedConflicts: number }>>>
  listConflicts: () => Promise<GildstepSyncIpcResult<SyncConflictRecord[]>>
  resolveConflict: (
    decision: ConflictResolutionDecision
  ) => Promise<GildstepSyncIpcResult<{ resolved: boolean; operationId: string }>>
  listTrustedDevices: () => Promise<GildstepSyncIpcResult<TrustedDeviceRecord[]>>
  revokeDevice: (input: {
    passphrase: string
    revokedDeviceId: string
  }) => Promise<GildstepSyncIpcResult<{ newKeyEpoch: number; revokedDeviceId: string }>>
  probeTailscale: () => Promise<GildstepSyncIpcResult<unknown>>
  startTailscalePairing: (input?: {
    preferredMode?: 'serve_https' | 'direct_ip'
    optInServeConfirmed?: boolean
    port?: number
  }) => Promise<
    GildstepSyncIpcResult<{
      qrPayload: DevicePairingQrPayload
      boundHost: string
      boundPort: number
      advertisedBaseUrl: string
      mode: 'serve_https' | 'direct_ip' | 'lan_fallback'
      ctPrivacyWarning: string | null
    }>
  >
  getPairingSas: (input: {
    pairingSessionId: string
  }) => Promise<GildstepSyncIpcResult<{ sasCode: string | null }>>
  confirmPairingSas: (input: {
    pairingSessionId: string
    sasCode: string
  }) => Promise<GildstepSyncIpcResult<TrustedDeviceRecord>>
  stopDirectServer: () => Promise<GildstepSyncIpcResult<{ stopped: true }>>
  getGdriveStatus: () => Promise<GildstepSyncIpcResult<GildstepSyncStatusSnapshot['googleDrive']>>
  saveGdriveByo: (input: {
    clientId: string
    clientSecret: string
  }) => Promise<GildstepSyncIpcResult<GildstepSyncStatusSnapshot['googleDrive']>>
  clearGdriveByo: () => Promise<GildstepSyncIpcResult<GildstepSyncStatusSnapshot['googleDrive']>>
  migrateGdriveByo: (input: {
    clientId: string
    clientSecret: string
    recoveryPassphrase: string
    includeDriveFileScope?: boolean
  }) => Promise<GildstepSyncIpcResult<unknown>>
}

export function getGildstepSyncApi(): GildstepSyncBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as unknown as { gildstepSync?: GildstepSyncBridge }).gildstepSync
  return bridge ?? null
}
