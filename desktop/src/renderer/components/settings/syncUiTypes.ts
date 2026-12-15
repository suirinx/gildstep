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
