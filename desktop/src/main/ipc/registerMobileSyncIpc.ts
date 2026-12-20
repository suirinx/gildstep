// Dedicated IPC handler registrar for Gildstep v1.0.0 Peer-to-Peer Sync Engine
// (SyncCoordinator, SyncHttpServer, TailscaleProbe, GoogleDriveOAuth/BYO, Conflict Center,
// Trusted Devices, Legacy Mobile/LAN adapters) and Active-Profile SQLite Maintenance.

import { z } from 'zod'
import type {
  CommitMobileDraftInboxResult,
  DismissMobileDraftInboxResult,
  LanSyncStatus,
  MobileDraftInboxScanResult,
  MobilePairingPayloadResult,
  MobileProjectionPublishResult,
  SqliteMaintenanceResult
} from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import { startLanSyncSchema } from '../../shared/schemas/ipc'
import { runSqliteMaintenance, type SqliteEngine } from '../db/engine'
import type { ProfileManager } from '../db/profiles'
import type { RepositoryWriteGate } from '../db/repositories'
import { GuardIpcError, type SecurityGuard } from '../security/guard'
import type { IpcRegisterFn } from './registerIpc'
import {
  SYNC_V1_CHANNELS,
  type DesktopSyncRuntime,
  type DesktopSyncV1Status,
  type DesktopTailscaleProbeSummary
} from './syncRuntimeBridge'
import {
  SyncTransportError,
  type ConflictResolutionDecision,
  type SyncConflictRecord,
  type SyncRunSummary,
  type SyncTransportId,
  type TrustedDeviceRecord
} from '../services/sync'

const syncTransportIdSchema = z.enum([
  'google_drive',
  'tailscale',
  'lan',
  'webdav',
  'folder_saf'
])

const syncV1SyncNowSchema = z
  .object({
    transportId: syncTransportIdSchema.optional(),
    expectedDeliveryScope: z.string().trim().min(1).max(512).optional()
  })
  .optional()

const syncV1ResolveConflictSchema = z.object({
  conflictId: z.string().min(1),
  action: z.enum([
    'keep_local',
    'keep_remote',
    'keep_both',
    'keep_specific_ops',
    'dismiss_quarantine',
    'unlock_and_apply'
  ]),
  winningOpIds: z.array(z.string()).optional(),
  note: z.string().nullable().optional()
})

const syncV1RevokeDeviceSchema = z.object({
  passphrase: z.string().min(1),
  revokedDeviceId: z.string().min(1)
})

const syncV1StartPairingSchema = z
  .object({
    preferredMode: z.enum(['serve_https', 'direct_ip']).optional(),
    optInServeConfirmed: z.boolean().optional(),
    port: z.number().int().min(0).max(65535).optional()
  })
  .optional()

const syncV1GetPairingSasSchema = z.object({
  pairingSessionId: z.string().min(1)
})

const syncV1ConfirmPairingSasSchema = z.object({
  pairingSessionId: z.string().min(1),
  sasCode: z.string().min(6)
})

const syncV1SaveGdriveByoSchema = z.object({
  clientId: z.string().min(4),
  clientSecret: z.string().min(4)
})

const syncV1MigrateGdriveByoSchema = z.object({
  clientId: z.string().min(4),
  clientSecret: z.string().min(4),
  recoveryPassphrase: z.string().min(4),
  includeDriveFileScope: z.boolean().optional()
})

export interface RegisterMobileSyncIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  profileManager: ProfileManager
  writeGateBridge: RepositoryWriteGate
  requireHealthyEngine: () => SqliteEngine
  syncRuntime: DesktopSyncRuntime
  markLedgerMutated: () => void
  assertProxyHealthyForOutbound: (contextLabel: string) => void
  dialogText: (key: string) => string
  nowProvider: () => Date
  onSafeLog?: (event: string, code?: string) => void
}

export function registerMobileSyncIpcHandlers(deps: RegisterMobileSyncIpcDeps): void {
  const {
    register,
    profileManager,
    writeGateBridge,
    requireHealthyEngine,
    syncRuntime,
    markLedgerMutated,
    assertProxyHealthyForOutbound,
    dialogText,
    nowProvider,
    onSafeLog
  } = deps

  // -------------------------------------------------------------------------
  // Gildstep v1.0.0 9-Module Peer-to-Peer Sync IPC Channels (syncV1:*)
  // -------------------------------------------------------------------------

  register(
    SYNC_V1_CHANNELS.GET_STATUS,
    { allowWhenDbUnhealthy: true, sensitive: false },
    (): DesktopSyncV1Status => syncRuntime.getSyncV1Status()
  )

  register(
    SYNC_V1_CHANNELS.SYNC_NOW,
    { mutatesDb: true },
    async (payload, ctx): Promise<SyncRunSummary[]> => {
      const parsed = syncV1SyncNowSchema.parse(payload ?? {}) ?? {}
      if (parsed.transportId === 'google_drive' || parsed.transportId === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('push'))
      }
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      let summaries: SyncRunSummary[]
      try {
        summaries = await syncRuntime.syncNow(
          parsed.transportId as SyncTransportId | undefined,
          parsed.expectedDeliveryScope
        )
      } catch (err) {
        if (err instanceof GuardIpcError) throw err
        if (err instanceof SyncTransportError) {
          if (err.code === 'NOT_FOUND') {
            throw new GuardIpcError('NOT_FOUND', 'SYNC_ERR:NOT_FOUND')
          }
          if (err.code === 'POLICY_VIOLATION') {
            throw new GuardIpcError('CONFLICT', 'SYNC_ERR:SCOPE_MISMATCH')
          }
          if (
            err.code === 'AUTH_REVOKED' ||
            err.code === 'AUTH_REQUIRED' ||
            err.code === 'TOKEN_EXPIRED' ||
            err.code === 'DEVICE_REVOKED'
          ) {
            throw new GuardIpcError('VALIDATION_ERROR', 'SYNC_ERR:AUTH_ERROR')
          }
          if (typeof err.httpStatus === 'number' && err.httpStatus >= 400 && err.httpStatus <= 599) {
            throw new GuardIpcError('IO_ERROR', `SYNC_ERR:HTTP_ERROR:${err.httpStatus}`)
          }
          if (err.code === 'NETWORK_ERROR') {
            throw new GuardIpcError('IO_ERROR', 'SYNC_ERR:NETWORK_ERROR')
          }
          throw new GuardIpcError('IO_ERROR', 'SYNC_ERR:SYNC_FAILED')
        }
        // Never leak raw URLs, file paths, usernames, or server bodies into IPC error text
        throw new GuardIpcError('IO_ERROR', 'SYNC_ERR:SYNC_FAILED')
      }
      ctx.assertStillAuthorized()
      if (summaries.some((s) => s.appliedOps > 0)) {
        markLedgerMutated()
      }
      onSafeLog?.('sync_v1_run', String(summaries.length))
      return summaries
    }
  )

  register(
    SYNC_V1_CHANNELS.LIST_CONFLICTS,
    { allowWhenDbUnhealthy: true },
    (): SyncConflictRecord[] => syncRuntime.listConflicts()
  )

  register(
    SYNC_V1_CHANNELS.RESOLVE_CONFLICT,
    { mutatesDb: true },
    (payload, ctx): { resolved: boolean; operationId: string } => {
      const decision = syncV1ResolveConflictSchema.parse(payload) as ConflictResolutionDecision
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      const res = syncRuntime.resolveConflict(decision)
      markLedgerMutated()
      onSafeLog?.('sync_v1_conflict_resolved', decision.action)
      return res
    }
  )

  register(
    SYNC_V1_CHANNELS.LIST_TRUSTED_DEVICES,
    { allowWhenDbUnhealthy: true },
    (): TrustedDeviceRecord[] => syncRuntime.listTrustedDevices()
  )

  register(
    SYNC_V1_CHANNELS.REVOKE_DEVICE,
    { mutatesDb: true },
    async (payload, ctx): Promise<{ newKeyEpoch: number; revokedDeviceId: string }> => {
      const parsed = syncV1RevokeDeviceSchema.parse(payload)
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      const res = await syncRuntime.revokeDevice(parsed)
      ctx.assertStillAuthorized()
      return res
    }
  )

  register(
    SYNC_V1_CHANNELS.PROBE_TAILSCALE,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (): Promise<DesktopTailscaleProbeSummary> => syncRuntime.probeTailscale()
  )

  register(
    SYNC_V1_CHANNELS.START_TAILSCALE_PAIRING,
    {},
    async (payload, ctx) => {
      const parsed = syncV1StartPairingSchema.parse(payload ?? {}) ?? {}
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      const res = await syncRuntime.startTailscalePairing(parsed)
      ctx.assertStillAuthorized()
      return res
    }
  )

  register(
    SYNC_V1_CHANNELS.GET_PAIRING_SAS,
    { allowWhenDbUnhealthy: true },
    (payload): { sasCode: string | null } => {
      const parsed = syncV1GetPairingSasSchema.parse(payload)
      return { sasCode: syncRuntime.getPairingSas(parsed.pairingSessionId) }
    }
  )

  register(
    SYNC_V1_CHANNELS.CONFIRM_PAIRING_SAS,
    { mutatesDb: true },
    (payload, ctx): TrustedDeviceRecord => {
      const parsed = syncV1ConfirmPairingSasSchema.parse(payload)
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      return syncRuntime.confirmPairingSas(parsed)
    }
  )

  register(
    SYNC_V1_CHANNELS.STOP_DIRECT_SERVER,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (): Promise<{ stopped: true }> => {
      await syncRuntime.stopDirectServer()
      return { stopped: true }
    }
  )

  register(
    SYNC_V1_CHANNELS.GET_GDRIVE_STATUS,
    { allowWhenDbUnhealthy: true, sensitive: false },
    () => syncRuntime.getSyncV1Status().googleDrive
  )

  register(
    SYNC_V1_CHANNELS.SAVE_GDRIVE_BYO,
    { mutatesDb: true },
    (payload, ctx) => {
      const parsed = syncV1SaveGdriveByoSchema.parse(payload)
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      return syncRuntime.saveGoogleDriveByoCredentials(parsed)
    }
  )

  register(
    SYNC_V1_CHANNELS.CLEAR_GDRIVE_BYO,
    { mutatesDb: true },
    (_payload, ctx) => {
      ctx.assertStillAuthorized()
      return syncRuntime.clearGoogleDriveByoCredentials()
    }
  )

  register(
    SYNC_V1_CHANNELS.MIGRATE_GDRIVE_BYO,
    { mutatesDb: true },
    async (payload, ctx) => {
      const parsed = syncV1MigrateGdriveByoSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('push'))
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      const res = await syncRuntime.runGoogleDriveByoMigration(parsed)
      ctx.assertStillAuthorized()
      return res
    }
  )

  // -------------------------------------------------------------------------
  // Backward-Compatible Mobile/LAN Adapters + SQLite Maintenance
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION,
    {},
    async (_payload, ctx): Promise<MobileProjectionPublishResult> => {
      ctx.assertStillAuthorized()
      requireHealthyEngine()
      const summaries = await syncRuntime.syncNow()
      const epoch = summaries[0]?.activeKeyEpoch ?? 1
      const fileName = `sync-v1-epoch-${epoch}.bin`
      const sha256 = '0'.repeat(64)
      return {
        status: 'published',
        manifest: {
          formatVersion: 1,
          packageKind: 'mobile_readonly_projection',
          app: 'Gildstep',
          profile: 'real',
          projectionSchemaVersion: 1,
          sourceLedgerSchemaVersion: 1,
          revision: epoch,
          sourceLedgerSha256: sha256,
          deviceId: syncRuntime.getBundle()?.identity.deviceId ?? 'local',
          deviceName: syncRuntime.getLegacySettings().deviceName,
          updatedAt: nowProvider().toISOString(),
          latestFile: fileName,
          sha256,
          sizeBytes: 0,
          kdf: 'scrypt',
          cipher: 'aes-256-gcm'
        },
        fileName,
        sha256,
        sizeBytes: 0,
        acknowledgedDraftCount: 0,
        prunedCount: 0,
        message: 'Peer-to-peer encrypted sync completed'
      }
    }
  )

  register(
    IPC_CHANNELS.SYNC_GET_MOBILE_PAIRING_PAYLOAD,
    { allowWhenDbUnhealthy: true, sensitive: false },
    (): MobilePairingPayloadResult => syncRuntime.getLegacyMobilePairingPayload()
  )

  register(
    IPC_CHANNELS.SYNC_SCAN_MOBILE_DRAFT_INBOX,
    {},
    async (_payload, ctx): Promise<MobileDraftInboxScanResult> => {
      ctx.assertStillAuthorized()
      return {
        scannedAt: nowProvider().toISOString(),
        items: [],
        rejectedFiles: [],
        totalFilesScanned: 0,
        pendingCount: 0,
        duplicateSkippedCount: 0
      }
    }
  )

  register(
    IPC_CHANNELS.SYNC_COMMIT_MOBILE_DRAFT_INBOX,
    { mutatesDb: true },
    async (_payload, ctx): Promise<CommitMobileDraftInboxResult> => {
      ctx.assertStillAuthorized()
      return {
        committedCount: 0,
        skippedDuplicateCount: 0,
        acknowledgedDraftIds: [],
        preWriteBackupPath: null,
        receipts: [],
        republishedProjection: null,
        republishError: null,
        message: 'Peer-to-peer sync applies operations directly; no legacy drafts pending'
      }
    }
  )

  register(
    IPC_CHANNELS.SYNC_DISMISS_MOBILE_DRAFT_INBOX,
    {},
    async (payload, ctx): Promise<DismissMobileDraftInboxResult> => {
      ctx.assertStillAuthorized()
      const draftId =
        payload && typeof payload === 'object' && 'draftId' in payload && typeof (payload as { draftId?: unknown }).draftId === 'string'
          ? (payload as { draftId: string }).draftId
          : ''
      return {
        draftId,
        dismissed: true,
        acknowledgedDraftIds: [],
        message: 'Legacy draft inbox is superseded by peer-to-peer sync'
      }
    }
  )

  register(
    IPC_CHANNELS.BACKUP_RUN_SQLITE_MAINTENANCE,
    { mutatesDb: true },
    async (_payload, ctx): Promise<SqliteMaintenanceResult> => {
      ctx.assertStillAuthorized()
      const engine = requireHealthyEngine()
      const activeProfile = profileManager.getActiveProfile()

      let release: (() => void) | null = null
      if (typeof writeGateBridge.acquireWriteLease === 'function') {
        release = writeGateBridge.acquireWriteLease()
      } else if (writeGateBridge.getState() !== 'open') {
        throw new GuardIpcError('WRITE_GATE_DRAINING', 'Database write gate is busy')
      }

      try {
        const res = runSqliteMaintenance(engine, { now: nowProvider() })
        onSafeLog?.('sqlite_maintenance_completed', res.ok ? 'ok' : 'integrity_failed')
        return {
          ...res,
          profile: activeProfile
        }
      } finally {
        release?.()
      }
    }
  )

  register(
    IPC_CHANNELS.SYNC_LAN_START,
    {},
    async (payload, ctx): Promise<LanSyncStatus> => {
      const parsed = startLanSyncSchema.parse(payload ?? {}) ?? {}
      ctx.assertStillAuthorized()
      if (profileManager.getActiveProfile() !== 'real') {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          'LAN Wi-Fi sync is strictly restricted to the real profile'
        )
      }
      requireHealthyEngine()
      const status = await syncRuntime.startLegacyLanServer(parsed)
      ctx.assertStillAuthorized()
      onSafeLog?.('sync_lan_started', String(status.port))
      return status
    }
  )

  register(
    IPC_CHANNELS.SYNC_LAN_STOP,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (): Promise<LanSyncStatus> => {
      const status = await syncRuntime.stopLegacyLanServer()
      onSafeLog?.('sync_lan_stopped', 'ok')
      return status
    }
  )

  register(
    IPC_CHANNELS.SYNC_LAN_GET_STATUS,
    { allowWhenDbUnhealthy: true, sensitive: false },
    (): LanSyncStatus => syncRuntime.getLegacyLanStatus()
  )
}
