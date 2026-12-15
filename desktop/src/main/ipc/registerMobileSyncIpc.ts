// Dedicated v1.9.2 IPC handler registrar for Mobile Companion Sync (GSPROJ v1,
// Zero-Secret Pairing QR, Encrypted GSDRAFT Inbox Scan/Commit/Dismiss) and
// Active-Profile SQLite Maintenance (integrity_check + WAL checkpoint + optimize + VACUUM).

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
import {
  commitMobileDraftInboxSchema,
  dismissMobileDraftInboxSchema,
  publishMobileProjectionSchema,
  scanMobileDraftInboxSchema,
  startLanSyncSchema
} from '../../shared/schemas/ipc'
import { runSqliteMaintenance, type SqliteEngine } from '../db/engine'
import type { ProfileManager } from '../db/profiles'
import type { RepositoryWriteGate } from '../db/repositories'
import { GuardIpcError, LockedMidFlightError, type SecurityGuard } from '../security/guard'
import type { LanSyncService } from '../services/sync/lanSyncService'
import type { SyncMirrorService } from '../services/sync/syncMirrorService'
import type { IpcRegisterFn } from './registerIpc'

export interface RegisterMobileSyncIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  profileManager: ProfileManager
  writeGateBridge: RepositoryWriteGate
  requireHealthyEngine: () => SqliteEngine
  requireSyncMirrorService: () => SyncMirrorService
  requireLanSyncService: () => LanSyncService
  markLedgerMutated: () => void
  assertProxyHealthyForOutbound: (contextLabel: string) => void
  dialogText: (key: string) => string
  nowProvider: () => Date
  onSafeLog?: (event: string, code?: string) => void
}

export function registerMobileSyncIpcHandlers(deps: RegisterMobileSyncIpcDeps): void {
  const {
    register,
    guard,
    profileManager,
    writeGateBridge,
    requireHealthyEngine,
    requireSyncMirrorService,
    requireLanSyncService,
    markLedgerMutated,
    assertProxyHealthyForOutbound,
    dialogText,
    nowProvider,
    onSafeLog
  } = deps

  register(
    IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION,
    {},
    async (payload, ctx): Promise<MobileProjectionPublishResult> => {
      const parsed = publishMobileProjectionSchema.parse(payload ?? {}) ?? {}
      const service = requireSyncMirrorService()
      if (service.getSettings().mode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('push'))
      }

      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startGen = ctx.startLedgerGeneration
      const engine = requireHealthyEngine()

      const checkStillValid = (): void => {
        if (guard.isLocked() || guard.getEpoch() !== startEpoch) {
          throw new LockedMidFlightError('Session locked during mobile projection publish')
        }
        if (
          profileManager.getActiveProfile() !== startProfile ||
          guard.getLedgerGeneration() !== startGen
        ) {
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or ledger changed during mobile projection publish'
          )
        }
      }

      checkStillValid()
      const result = await service.publishMobileProjectionNow({
        engine,
        activeProfile: startProfile,
        passphrase: parsed.passphrase,
        beforePublishCheck: checkStillValid
      })
      checkStillValid()
      onSafeLog?.('sync_mobile_projection_published', `r${result.manifest.revision}`)
      return result
    }
  )

  register(
    IPC_CHANNELS.SYNC_GET_MOBILE_PAIRING_PAYLOAD,
    { allowWhenDbUnhealthy: true, sensitive: false },
    (): MobilePairingPayloadResult => {
      const service = requireSyncMirrorService()
      return service.getMobilePairingPayload()
    }
  )

  register(
    IPC_CHANNELS.SYNC_SCAN_MOBILE_DRAFT_INBOX,
    {},
    async (payload, ctx): Promise<MobileDraftInboxScanResult> => {
      const parsed = scanMobileDraftInboxSchema.parse(payload ?? {}) ?? {}
      const service = requireSyncMirrorService()
      if (service.getSettings().mode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('pull'))
      }
      ctx.assertStillAuthorized()
      const activeProfile = profileManager.getActiveProfile()
      const engine = profileManager.getCurrentEngine() ?? undefined
      const result = await service.scanMobileDraftInbox({
        activeProfile,
        passphrase: parsed.passphrase,
        engine
      })
      ctx.assertStillAuthorized()
      return result
    }
  )

  register(
    IPC_CHANNELS.SYNC_COMMIT_MOBILE_DRAFT_INBOX,
    { mutatesDb: true },
    async (payload, ctx): Promise<CommitMobileDraftInboxResult> => {
      const parsed = commitMobileDraftInboxSchema.parse(payload)
      const service = requireSyncMirrorService()
      if (service.getSettings().mode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('pull'))
      }
      ctx.assertStillAuthorized()
      const activeProfile = profileManager.getActiveProfile()
      const engine = requireHealthyEngine()
      const result = await service.commitMobileDraftInboxItems({
        engine,
        activeProfile,
        draftIds: parsed.draftIds,
        passphrase: parsed.passphrase,
        defaultAccountId: parsed.defaultAccountId,
        writeGate: writeGateBridge
      })
      if (result.committedCount > 0) {
        markLedgerMutated()
      }
      ctx.assertStillAuthorized()
      onSafeLog?.('sync_mobile_draft_committed', String(result.committedCount))
      return result
    }
  )

  register(
    IPC_CHANNELS.SYNC_DISMISS_MOBILE_DRAFT_INBOX,
    {},
    async (payload, ctx): Promise<DismissMobileDraftInboxResult> => {
      const parsed = dismissMobileDraftInboxSchema.parse(payload)
      ctx.assertStillAuthorized()
      const service = requireSyncMirrorService()
      const result = await service.dismissMobileDraftInboxItem({
        activeProfile: profileManager.getActiveProfile(),
        draftId: parsed.draftId,
        fileName: parsed.fileName
      })
      ctx.assertStillAuthorized()
      onSafeLog?.('sync_mobile_draft_dismissed', parsed.draftId)
      return result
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
      const status = await requireLanSyncService().start(parsed)
      ctx.assertStillAuthorized()
      onSafeLog?.('sync_lan_started', String(status.port))
      return status
    }
  )

  register(
    IPC_CHANNELS.SYNC_LAN_STOP,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (): Promise<LanSyncStatus> => {
      const status = await requireLanSyncService().stop()
      onSafeLog?.('sync_lan_stopped', 'ok')
      return status
    }
  )

  register(
    IPC_CHANNELS.SYNC_LAN_GET_STATUS,
    { allowWhenDbUnhealthy: true, sensitive: false },
    (): LanSyncStatus => requireLanSyncService().getStatus()
  )
}
