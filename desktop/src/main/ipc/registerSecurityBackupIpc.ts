import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { APP_VERSION } from '../appVersion'
import type { AppLocale } from '../../shared/i18n'
import {
  ALL_GROUP_SCOPE_KEY,
  type AppSettings,
  type BootstrapState,
  type DbHealthStatus,
  type EmergencyKitExportResult,
  type McpActionAuditRecord,
  type McpPendingApprovalRecord,
  type PortableDataBundleExportResult,
  type SyncMirrorSettingsRecord,
  type SyncMirrorStatusResult,
  type SyncPullResult,
  type SyncPushResult
} from '../../shared/types/domain'
import {
  IPC_CHANNELS,
  type McpGetStatusResponse,
  type McpRotateTokenResult,
  type TestSyncConnectionResult,
  type VerifyEmergencyKitResult
} from '../../shared/types/ipc'
import {
  changePinSchema,
  checkGithubUpdateSchema,
  disablePinSchema,
  downloadAppUpdateSchema,
  exportEmergencyKitSchema,
  exportEncryptedBackupSchema,
  exportMonthlyReportSchema,
  exportPortableDataBundleSchema,
  installAppUpdateSchema,
  listMcpActionAuditSchema,
  openGithubReleaseUrlSchema,
  pinInputSchema,
  resetCorruptedLockSchema,
  resolveMcpApprovalSchema,
  restoreFromBackupSchema,
  runBackupSandboxDrillSchema,
  setPrivacyBlurSchema,
  syncPullAndRestoreSchema,
  syncPushNowSchema,
  testSyncConnectionSchema,
  updateAppUpdateSettingsSchema,
  updateMcpSettingsSchema,
  updateSyncMirrorSettingsSchema,
  verifyEmergencyKitSchema
} from '../../shared/schemas/ipc'
import { getTodayIsoInTimezone } from '../../shared/engine/obligations'
import { buildPortableReadableZipBundle } from '../../shared/engine/portableZipExport'
import { generateMonthlyMarkdownReport } from '../../shared/engine/report'
import {
  getProfileAutoBackupDir,
  type FolioStoragePaths,
  type SqliteEngine
} from '../db/engine'
import {
  createVerifiedBackup,
  exportEncryptedBackup,
  listBackups,
  restoreFromBackupAtomically
} from '../db/backup'
import type { ProfileManager } from '../db/profiles'
import type { DomainRepositories, RepositoryWriteGate } from '../db/repositories'
import {
  GuardIpcError,
  LockedMidFlightError,
  type SecurityGuard
} from '../security/guard'
import type { McpService } from '../services/mcp/mcpService'
import type { EmergencyKitService } from '../services/emergency/emergencyKitService'
import type { SyncMirrorService } from '../services/sync/syncMirrorService'
import type { BackupDrillService } from '../services/backup/backupDrillService'
import type { AppUpdaterService } from '../services/appUpdaterService'
import type { BackgroundScheduler } from '../services/scheduler'
import {
  writeTextFileAtomically,
  type DesktopDialogsLike,
  type IpcRegisterFn,
  type RendererEventBroadcaster
} from './registerIpc'

export interface RegisterSecurityBackupIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  profileManager: ProfileManager
  storagePaths: FolioStoragePaths
  writeGateBridge: RepositoryWriteGate
  requireRepos: () => DomainRepositories
  requireHealthyEngine: () => SqliteEngine
  rebuildRepositories: () => DomainRepositories | null
  getDbHealthStatus: () => DbHealthStatus
  buildBootstrapState: () => BootstrapState
  syncRuntimeFromSettings: (
    settings: AppSettings | null,
    opts?: { skipSyncMirrorAbort?: boolean }
  ) => Promise<void>
  runExclusiveDbLifecycle: <T>(fn: () => Promise<T>) => Promise<T>
  abortActiveQuoteBatches: (options?: { skipSyncMirrorAbort?: boolean }) => void
  revokeAllCsvSessions: () => void
  assertProxyHealthyForOutbound: (contextLabel: string) => void
  locale: () => AppLocale
  dialogText: (key: string) => string
  nowProvider: () => Date
  dialogs: DesktopDialogsLike
  broadcaster: RendererEventBroadcaster
  scheduler?: Pick<BackgroundScheduler, 'pause' | 'resume' | 'updateQuoteInterval'>
  mcpService?: McpService
  requireMcpService: () => McpService
  requireEmergencyKitService: () => EmergencyKitService
  requireSyncMirrorService: () => SyncMirrorService
  backupDrillService: BackupDrillService
  appUpdaterService: AppUpdaterService
  openExternalUrl?: (url: string) => Promise<void>
  onSafeLog?: (event: string, code?: string) => void
}

/**
 * Registers Security & Device Lock, Backups/DB Health/Monthly Reports, Local MCP,
 * Emergency Kit, Cross-Device Encrypted Sync Mirror, Backup Sandbox Drill & App Updater IPC handlers.
 */
export function registerSecurityBackupIpcHandlers(deps: RegisterSecurityBackupIpcDeps): void {
  const {
    register,
    guard,
    profileManager,
    storagePaths,
    writeGateBridge,
    requireRepos,
    requireHealthyEngine,
    rebuildRepositories,
    getDbHealthStatus,
    buildBootstrapState,
    syncRuntimeFromSettings,
    runExclusiveDbLifecycle,
    abortActiveQuoteBatches,
    revokeAllCsvSessions,
    assertProxyHealthyForOutbound,
    locale,
    dialogText,
    nowProvider,
    dialogs,
    broadcaster,
    scheduler,
    mcpService,
    requireMcpService,
    requireEmergencyKitService,
    requireSyncMirrorService,
    backupDrillService,
    appUpdaterService,
    openExternalUrl,
    onSafeLog
  } = deps

  // -------------------------------------------------------------------------
  // Security & Device Lock
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.SECURITY_GET_STATUS,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => guard.getStatus()
  )

  register(
    IPC_CHANNELS.SECURITY_SETUP_PIN,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    async (payload) => {
      const parsed = pinInputSchema.parse(payload)
      const res = await guard.setupPin(parsed.pin)
      if (!res.ok) throw new GuardIpcError(res.error, res.message, res.details)
      return res.data
    }
  )

  register(
    IPC_CHANNELS.SECURITY_VERIFY_PIN,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    async (payload) => {
      const parsed = pinInputSchema.parse(payload)
      const res = await guard.unlock(parsed.pin)
      if (!res.ok) throw new GuardIpcError(res.error, res.message, res.details)
      return res.data
    }
  )

  register(
    IPC_CHANNELS.SECURITY_CHANGE_PIN,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    async (payload) => {
      const parsed = changePinSchema.parse(payload)
      const res = await guard.changePin(parsed.currentPin, parsed.newPin)
      if (!res.ok) throw new GuardIpcError(res.error, res.message, res.details)
      return res.data
    }
  )

  register(
    IPC_CHANNELS.SECURITY_DISABLE_PIN,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    async (payload) => {
      const parsed = disablePinSchema.parse(payload)
      const res = await guard.disablePin(parsed.currentPin)
      if (!res.ok) throw new GuardIpcError(res.error, res.message, res.details)
      return res.data
    }
  )

  register(
    IPC_CHANNELS.SECURITY_LOCK,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => guard.lock()
  )

  register(
    IPC_CHANNELS.SECURITY_SET_PRIVACY_BLUR,
    { allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    (payload) => {
      const parsed = setPrivacyBlurSchema.parse(payload)
      return guard.setPrivacyBlur(parsed.enabled)
    }
  )

  register(
    IPC_CHANNELS.SECURITY_RESET_CORRUPTED_LOCK,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    (payload) => {
      const parsed = resetCorruptedLockSchema.parse(payload)
      const res = guard.resetCorruptedLockConfig(parsed.confirmPhrase)
      if (!res.ok) throw new GuardIpcError(res.error, res.message, res.details)
      return res.data
    }
  )

  // -------------------------------------------------------------------------
  // Backups, DB Health & Monthly Reports
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.BACKUP_LIST,
    { allowWhenDbUnhealthy: true },
    () => listBackups(storagePaths, profileManager.getActiveProfile())
  )

  register(IPC_CHANNELS.BACKUP_CREATE_AUTO, { mutatesDb: true }, async () => {
    const engine = requireHealthyEngine()
    const profile = profileManager.getActiveProfile()
    const dir = getProfileAutoBackupDir(storagePaths, profile)
    return createVerifiedBackup(engine, dir, 'auto', { now: nowProvider() })
  })

  // Invariant: Per-profile plaintext staging + atomic same-volume .gsbackup publish + pre-rename session/generation re-check!
  register(IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED, {}, async (payload, ctx) => {
    const parsed = exportEncryptedBackupSchema.parse(payload)
    const engine = requireHealthyEngine()
    const profile = profileManager.getActiveProfile()
    const stamp = nowProvider().toISOString().slice(0, 10)

    const picked = await dialogs.showSaveDialog({
      title: dialogText('saveBackup'),
      defaultPath: `gildstep-${profile}-${stamp}.gsbackup`,
      filters: [{ name: dialogText('backupFile'), extensions: ['hfbackup'] }]
    })
    if (picked.canceled || !picked.filePath) {
      throw new GuardIpcError('CANCELLED', 'Encrypted backup export cancelled by user')
    }

    ctx.assertStillAuthorized()

    const exported = await exportEncryptedBackup(engine, picked.filePath, parsed.passphrase, {
      profile,
      paths: storagePaths,
      now: nowProvider(),
      beforeRenameCheck: () => {
        // Final pre-publish authorization, epoch & ledgerGeneration verification right before atomic rename!
        ctx.assertStillAuthorized()
      }
    })

    onSafeLog?.('encrypted_backup_exported', profile)
    return { filePath: exported.filePath, sizeBytes: exported.sizeBytes }
  })

  // Invariant:& R2 #06: Unified lifecycle mutex acquired BEFORE first await; refuses file_locked; re-verifies auth after drain & before swap!
  register(
    IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE,
    {
      allowWhenDbUnhealthy: true,
      allowLedgerGenerationChange: true,
      isLifecycleOp: true,
      allowStaleContext: true
    },
    async (payload, ctx) => {
      const parsed = restoreFromBackupSchema.parse(payload ?? {})

      return runExclusiveDbLifecycle(async () => {
        const initialHealth = getDbHealthStatus()
        // Invariant: NEVER restore, quarantine, or overwrite when DB is file_locked (retry only!)
        if (initialHealth.state === 'file_locked') {
          throw new GuardIpcError(
            'DB_FILE_LOCKED',
            'Database file is currently locked by another process; retry opening instead of restoring'
          )
        }

        const startProfile = profileManager.getActiveProfile()
        const startEngine = profileManager.getCurrentEngine()
        const startEpoch = ctx.startEpoch
        const startGen = ctx.startLedgerGeneration

        let sourcePath = parsed.filePath
        if (!sourcePath) {
          const picked = await dialogs.showOpenDialog({
            title: dialogText('openBackup'),
            defaultPath:
              startProfile === 'demo' ? storagePaths.demoBackupsDir : storagePaths.backupsDir,
            filters: [{ name: dialogText('backups'), extensions: ['hfbackup', 'db'] }]
          })
          if (picked.canceled || !picked.filePaths[0]) {
            throw new GuardIpcError('CANCELLED', 'Backup restore cancelled by user')
          }
          sourcePath = picked.filePaths[0]
        }

        const verifyRestoreAuthorized = (): void => {
          if (guard.isLocked() || guard.getEpoch() !== startEpoch) {
            throw new LockedMidFlightError('Session locked during backup restore')
          }
          if (guard.getLedgerGeneration() !== startGen) {
            throw new GuardIpcError('CONFLICT', 'Ledger generation changed during backup restore')
          }
          if (profileManager.getActiveProfile() !== startProfile) {
            throw new GuardIpcError('CONFLICT', 'Active profile changed during backup restore')
          }
          if (profileManager.getCurrentEngine() !== startEngine) {
            throw new GuardIpcError('CONFLICT', 'Active database handle changed during backup restore')
          }
        }

        verifyRestoreAuthorized()

        scheduler?.pause()
        try {
          abortActiveQuoteBatches()
          mcpService?.invalidateTokensOnContextChange?.('profile_switch')
          const restored = await restoreFromBackupAtomically({
            sourcePath,
            passphrase: parsed.passphrase,
            paths: storagePaths,
            profile: startProfile,
            writeGate: writeGateBridge,
            currentEngine: startEngine,
            currentDbHealth: initialHealth.state,
            afterDrainCheck: verifyRestoreAuthorized,
            beforeSwapCommitCheck: verifyRestoreAuthorized
          })

          revokeAllCsvSessions()
          profileManager.adoptRestoredEngine(startProfile, restored.engine, restored.health)
          guard.setDbHealth('healthy')

          const repos = rebuildRepositories()
          if (repos) {
            const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
            repos.obligations.ensureMonthlyInstances(todayIso)
            // Hardening: Hold writeGate in 'draining' across async proxy sync before opening restored DB
            await guard.beginDrain()
            await syncRuntimeFromSettings(repos.portfolio.getSettings())
          }

          guard.bumpLedgerGeneration()
          guard.releaseWriteGate()

          const bootstrap = buildBootstrapState()
          broadcaster.sendDbHealthChanged(bootstrap.dbHealth)
          onSafeLog?.('backup_restored', startProfile)
          return bootstrap
        } catch (restoreErr) {
          // Invariant: If restore aborted AFTER Phase 4 closed `startEngine` (e.g. LOCKED in
          // beforeSwapCommitCheck or on-disk rollback), reopen `startProfile` so `profileManager`
          // never stays stuck holding a closed handle until app restart.
          if (startEngine && !startEngine.isOpen()) {
            try {
              const reopened = profileManager.openProfile(startProfile, { locale: locale() })
              guard.setDbHealth(reopened.health.state)
              if (reopened.health.state === 'healthy') {
                guard.releaseWriteGate()
              } else {
                guard.freezeReadOnly()
              }
              rebuildRepositories()
              broadcaster.sendDbHealthChanged(getDbHealthStatus())
            } catch {
              guard.freezeReadOnly()
            }
          }
          throw restoreErr
        } finally {
          if (guard.getWriteGate() === 'draining') {
            if (guard.getDbHealth() === 'healthy') {
              guard.releaseWriteGate()
            } else {
              guard.freezeReadOnly()
            }
          }
          scheduler?.resume()
        }
      })
    }
  )

  register(
    IPC_CHANNELS.BACKUP_GET_DB_HEALTH,
    { allowWhileLocked: true, allowWhenDbUnhealthy: true, sensitive: false, allowStaleContext: true },
    () => getDbHealthStatus()
  )

  register(
    IPC_CHANNELS.BACKUP_RETRY_OPEN,
    {
      allowWhenDbUnhealthy: true,
      allowLedgerGenerationChange: true,
      isLifecycleOp: true,
      allowStaleContext: true
    },
    async (_payload, ctx) =>
      runExclusiveDbLifecycle(async () => {
        scheduler?.pause()
        try {
          await guard.beginDrain()
          ctx.assertStillAuthorized()

          abortActiveQuoteBatches()
          revokeAllCsvSessions()
          mcpService?.revokeAllInFlight('db_retry_open')
          const activeProfile = profileManager.getActiveProfile()
          const openRes = profileManager.openProfile(activeProfile, { locale: locale() })
          guard.setDbHealth(openRes.health.state)

          const repos = rebuildRepositories()
          if (repos && openRes.health.state === 'healthy') {
            const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
            repos.obligations.ensureMonthlyInstances(todayIso)
            await guard.beginDrain()
            await syncRuntimeFromSettings(repos.portfolio.getSettings())
          } else {
            guard.freezeReadOnly()
          }

          guard.bumpLedgerGeneration()
          if (openRes.health.state === 'healthy') {
            guard.releaseWriteGate()
          } else {
            guard.freezeReadOnly()
          }

          const bootstrap = buildBootstrapState()
          broadcaster.sendDbHealthChanged(bootstrap.dbHealth)
          return bootstrap
        } finally {
          if (guard.getWriteGate() === 'draining') {
            if (guard.getDbHealth() === 'healthy') {
              guard.releaseWriteGate()
            } else {
              guard.freezeReadOnly()
            }
          }
          scheduler?.resume()
        }
      })
  )

  // Invariant: Re-verify sessionEpoch, ledgerGeneration AND privacyBlur RIGHT BEFORE disk write & IPC return!
  register(IPC_CHANNELS.BACKUP_EXPORT_MONTHLY_REPORT, {}, async (payload, ctx) => {
    const parsed = exportMonthlyReportSchema.parse(payload)
    const repos = requireRepos()
    const settings = repos.portfolio.getSettings()
    const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
    const requestedBlur = parsed.privacyBlur || guard.isPrivacyBlurred()

    const summary = repos.portfolio.getOverview({
      scope: parsed.scope,
      groupScopeKey: parsed.groupScopeKey ?? ALL_GROUP_SCOPE_KEY,
      displayCurrency: settings.displayCurrency,
      asOfDate: todayIso
    })
    const positions = repos.portfolio.listPositions({
      scope: parsed.scope,
      groupScopeKey: parsed.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    })
    const cashMetrics = repos.obligations.getCashMetrics(
      todayIso,
      settings.obligationReserveWindowDays
    )
    const upcomingStatements = repos.obligations
      .listStatementsWithRemaining({ asOfDate: todayIso })
      .filter((s) => s.remainingMinor > 0)

    const renderMarkdown = (privacyBlur: boolean): string =>
      generateMonthlyMarkdownReport({
        summary,
        positions,
        upcomingObligations: upcomingStatements,
        accountShortfalls: cashMetrics.accountShortfalls,
        periodLabel: parsed.periodLabel,
        privacyBlur
      })

    const label = parsed.periodLabel.replace(/[^a-zA-Z0-9_-]/g, '_')
    // Numeric prefixes distinguish generated private reports from repository guides.
    const safePeriod = /^[0-9]/.test(label) ? label : nowProvider().toISOString().slice(0, 10) + '-' + label
    const picked = await dialogs.showSaveDialog({
      title: dialogText('saveReport'),
      defaultPath: `gildstep-report-${safePeriod}.md`,
      filters: [{ name: dialogText('reportFile'), extensions: ['md'] }]
    })
    if (picked.canceled || !picked.filePath) {
      throw new GuardIpcError('CANCELLED', 'Monthly report export cancelled by user')
    }

    // Final authorization, generation & live privacyBlur check RIGHT BEFORE writing to disk!
    ctx.assertStillAuthorized()
    const finalBlur = requestedBlur || guard.isPrivacyBlurred()
    const markdown = renderMarkdown(finalBlur)
    writeTextFileAtomically(picked.filePath, markdown)

    ctx.assertStillAuthorized()
    // If privacy blur turned on concurrently right after write, redact BOTH disk & IPC response
    if (!finalBlur && guard.isPrivacyBlurred()) {
      const redacted = renderMarkdown(true)
      writeTextFileAtomically(picked.filePath, redacted)
      return {
        filePath: path.resolve(picked.filePath),
        markdown: redacted
      }
    }

    return {
      filePath: path.resolve(picked.filePath),
      markdown
    }
  })

  // v1.9.5 Portable Human-Readable ZIP Bundle Export (Strictly ZERO PINs, passphrases, or tokens!)
  register(
    IPC_CHANNELS.BACKUP_EXPORT_PORTABLE_DATA_BUNDLE,
    {},
    async (payload, ctx): Promise<PortableDataBundleExportResult> => {
      const parsed = exportPortableDataBundleSchema.parse(payload ?? {}) ?? {}
      const repos = requireRepos()
      const profile = profileManager.getActiveProfile()
      const now = nowProvider()
      const exportedAt = now.toISOString()
      const stamp = exportedAt.slice(0, 10)

      let targetPath = parsed.outputPath
      if (!targetPath) {
        const picked = await dialogs.showSaveDialog({
          title: dialogText('saveBackup'),
          defaultPath: `gildstep-portable-${profile}-${stamp}.zip`,
          filters: [{ name: 'ZIP Archive', extensions: ['zip'] }]
        })
        if (picked.canceled || !picked.filePath) {
          throw new GuardIpcError('CANCELLED', 'Portable ZIP export cancelled by user')
        }
        targetPath = picked.filePath
      }

      ctx.assertStillAuthorized()

      const settings = repos.portfolio.getSettings()
      const accounts = repos.portfolio.listAccounts({ includeArchived: true })
      const assets = repos.portfolio.listAssets({ includeArchived: true })
      const activitiesRes = repos.wealthPlanner.listLedgerActivities({
        includeReversed: true,
        limit: 500,
        offset: 0
      })
      const allActivities = [...activitiesRes.items]
      let offset = activitiesRes.items.length
      while (offset < activitiesRes.totalCount && offset < 50_000) {
        const page = repos.wealthPlanner.listLedgerActivities({
          includeReversed: true,
          limit: 500,
          offset
        })
        if (page.items.length === 0) break
        allActivities.push(...page.items)
        offset += page.items.length
      }
      const goals = repos.wealthPlanner.listGoals({ includeArchived: true }).map((g) => g.goal)
      const watchlist = repos.portfolio.listWatchlist()

      const built = buildPortableReadableZipBundle({
        appVersion: APP_VERSION,
        profile,
        exportedAt,
        settings,
        accounts,
        assets,
        ledgerRows: allActivities.map((a) => ({
          eventId: a.eventId,
          eventDate: a.eventDate,
          eventType: a.eventType,
          accountId: a.accountId,
          accountName: a.accountName,
          symbol: a.symbol,
          assetName: a.assetName,
          market: a.market,
          quantityDeltaScaled: a.quantityDeltaScaled,
          unitPriceScaled: a.unitPriceScaled,
          grossAmountMinor: a.grossAmountMinor,
          feeMinor: a.feeMinor,
          taxMinor: a.taxMinor,
          currency: a.currency,
          source: a.source,
          isReversed: a.isReversed,
          note: a.note
        })),
        goals,
        watchlist
      })

      ctx.assertStillAuthorized()

      const resolvedPath = path.resolve(targetPath)
      const dir = path.dirname(resolvedPath)
      fs.mkdirSync(dir, { recursive: true })
      const tmpPath = path.join(dir, `.hf-zip-${process.pid}-${crypto.randomUUID()}.tmp`)
      try {
        const buf = Buffer.from(
          built.zipBytes.buffer,
          built.zipBytes.byteOffset,
          built.zipBytes.byteLength
        )
        fs.writeFileSync(tmpPath, buf)
        const fd = fs.openSync(tmpPath, 'r+')
        try {
          fs.fsyncSync(fd)
        } finally {
          fs.closeSync(fd)
        }
        fs.renameSync(tmpPath, resolvedPath)
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
        } catch {
          // ignore cleanup failure
        }
        throw err
      }

      onSafeLog?.('portable_zip_exported', profile)
      return {
        filePath: resolvedPath,
        sizeBytes: built.sizeBytes,
        entryCount: built.entries.length,
        entries: built.entries,
        exportedAt
      }
    }
  )

  // -------------------------------------------------------------------------
  // Local MCP Bridge & Approval Controls
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.MCP_GET_STATUS, {}, (): McpGetStatusResponse =>
    requireMcpService().getStatusResponse()
  )

  register(
    IPC_CHANNELS.MCP_UPDATE_SETTINGS,
    {},
    async (payload, ctx): Promise<McpGetStatusResponse> => {
      const parsed = updateMcpSettingsSchema.parse(payload)
      const service = requireMcpService()
      const prevSettings = service.getSettings()
      const res = await service.updateSettings(parsed)
      // Frozen Interface #2: Guarantee token invalidation when accessMode changes (even if mocked/wrapped)
      if (
        parsed.accessMode !== undefined &&
        parsed.accessMode !== prevSettings.accessMode &&
        service.getSettings().permissionEpoch === prevSettings.permissionEpoch
      ) {
        service.invalidateTokensOnContextChange?.('access_level_change')
        ctx.assertStillAuthorized()
        return service.getStatusResponse()
      }
      ctx.assertStillAuthorized()
      return res
    }
  )

  register(IPC_CHANNELS.MCP_ROTATE_TOKEN, {}, (): McpRotateTokenResult =>
    requireMcpService().rotateToken()
  )

  register(
    IPC_CHANNELS.MCP_LIST_PENDING_APPROVALS,
    {},
    (): McpPendingApprovalRecord[] => mcpService?.listPendingApprovals() ?? []
  )

  register(
    IPC_CHANNELS.MCP_RESOLVE_APPROVAL,
    {},
    (payload): McpPendingApprovalRecord => {
      const parsed = resolveMcpApprovalSchema.parse(payload)
      const resolved = requireMcpService().resolveApproval(parsed)
      if (!resolved) {
        throw new GuardIpcError(
          'NOT_FOUND',
          `Pending MCP approval "${parsed.approvalId}" was not found or already resolved`
        )
      }
      return resolved
    }
  )

  register(
    IPC_CHANNELS.MCP_LIST_ACTION_AUDIT,
    {},
    (payload): McpActionAuditRecord[] => {
      const parsed = listMcpActionAuditSchema.parse(payload)
      return mcpService?.listActionAudit(parsed) ?? []
    }
  )

  // -------------------------------------------------------------------------
  // Emergency Kit Export & Verification
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.EMERGENCY_EXPORT_KIT,
    {},
    async (payload, ctx): Promise<EmergencyKitExportResult> => {
      const parsed = exportEmergencyKitSchema.parse(payload)
      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration

      const checkContextStillValid = (): void => {
        ctx.assertStillAuthorized()
        if (
          guard.getEpoch() !== startEpoch ||
          profileManager.getActiveProfile() !== startProfile ||
          profileManager.getCurrentEngine() !== startEngine ||
          guard.getLedgerGeneration() !== startLedgerGen
        ) {
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed during emergency kit export'
          )
        }
      }

      checkContextStillValid()

      const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
      const saveRes = await dialogs.showSaveDialog({
        title: dialogText('saveKit'),
        defaultPath: `Gildstep-EmergencyKit-${todayIso}.html`,
        filters: [{ name: dialogText('kitFile'), extensions: ['html'] }]
      })
      if (saveRes.canceled || !saveRes.filePath) {
        throw new GuardIpcError('CANCELLED', 'Emergency kit export cancelled by user')
      }

      // Re-check lock & epoch BEFORE building and encrypting
      checkContextStillValid()

      const structure = requireRepos().portfolio.buildEmergencyKitData(parsed)
      const exported = await requireEmergencyKitService().exportEncryptedKit(
        structure,
        parsed.passphrase,
        saveRes.filePath
      )

      // Re-check lock & epoch AFTER encrypting before returning metadata
      checkContextStillValid()
      onSafeLog?.('emergency_kit_exported', startProfile)
      return exported
    }
  )

  register(
    IPC_CHANNELS.EMERGENCY_VERIFY_KIT,
    {},
    async (payload, ctx): Promise<VerifyEmergencyKitResult> => {
      const parsed = verifyEmergencyKitSchema.parse(payload)
      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startLedgerGen = ctx.startLedgerGeneration

      ctx.assertStillAuthorized()

      let targetFilePath = parsed.filePath
      if (!targetFilePath) {
        const picked = await dialogs.showOpenDialog({
          title: dialogText('openKit'),
          filters: [{ name: dialogText('kitFile'), extensions: ['html'] }]
        })
        if (picked.canceled || !picked.filePaths[0]) {
          throw new GuardIpcError('CANCELLED', 'Emergency kit verification cancelled by user')
        }
        targetFilePath = picked.filePaths[0]
      }

      ctx.assertStillAuthorized()
      const verified = await requireEmergencyKitService().verifyEncryptedKit(
        targetFilePath,
        parsed.passphrase
      )
      ctx.assertStillAuthorized()
      if (
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        guard.getLedgerGeneration() !== startLedgerGen
      ) {
        throw new GuardIpcError(
          'CONFLICT',
          'Active profile or database changed during emergency kit verification'
        )
      }
      return verified
    }
  )

  // -------------------------------------------------------------------------
  // Cross-Device Encrypted Sync Mirror
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.SYNC_GET_STATUS,
    { allowWhenDbUnhealthy: true },
    async (): Promise<SyncMirrorStatusResult> => {
      const service = requireSyncMirrorService()
      if (service.getSettings().mode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('webdavStatus'))
      }
      return service.getStatus()
    }
  )

  register(
    IPC_CHANNELS.SYNC_UPDATE_SETTINGS,
    { allowWhenDbUnhealthy: true },
    async (payload): Promise<SyncMirrorSettingsRecord> => {
      const parsed = updateSyncMirrorSettingsSchema.parse(payload)
      const updated = await requireSyncMirrorService().updateSettings(parsed)
      onSafeLog?.('sync_settings_updated', updated.mode)
      return updated
    }
  )

  register(
    IPC_CHANNELS.SYNC_PICK_FOLDER,
    { allowWhenDbUnhealthy: true },
    async (): Promise<{ canceled: boolean; folderPath: string | null }> => {
      if (!dialogs.showOpenDirectoryDialog) {
        throw new GuardIpcError('INTERNAL_ERROR', 'Directory picker dialog is unavailable')
      }
      const picked = await dialogs.showOpenDirectoryDialog({
        title: dialogText('chooseSync')
      })
      if (picked.canceled || !picked.filePaths[0]) {
        return { canceled: true, folderPath: null }
      }
      return { canceled: false, folderPath: picked.filePaths[0] }
    }
  )

  register(
    IPC_CHANNELS.SYNC_TEST_CONNECTION,
    { allowWhenDbUnhealthy: true },
    async (payload): Promise<TestSyncConnectionResult> => {
      const parsed = testSyncConnectionSchema.parse(payload ?? {}) ?? {}
      const service = requireSyncMirrorService()
      const effectiveMode = parsed.mode ?? service.getSettings().mode
      if (effectiveMode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('webdavTest'))
      }
      return service.testConnection(parsed)
    }
  )

  register(
    IPC_CHANNELS.SYNC_PUSH_NOW,
    {},
    async (payload, ctx): Promise<SyncPushResult> => {
      const parsedRaw = syncPushNowSchema.parse(payload ?? {}) ?? {}
      const rawObj =
        payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
      const parsed = parsedRaw as typeof parsedRaw & {
        expectedTargetIdentity?: string
        expectedRevision?: number
        expectedSha256?: string
      }
      const expectedTargetIdentity =
        parsed.expectedTargetIdentity ??
        (typeof rawObj.expectedTargetIdentity === 'string' &&
        rawObj.expectedTargetIdentity.trim().length > 0
          ? rawObj.expectedTargetIdentity.trim()
          : undefined)
      const expectedRevision =
        parsed.expectedRevision ??
        (typeof rawObj.expectedRevision === 'number' &&
        Number.isInteger(rawObj.expectedRevision) &&
        rawObj.expectedRevision >= 1
          ? rawObj.expectedRevision
          : undefined)
      const expectedSha256 =
        parsed.expectedSha256 ??
        (typeof rawObj.expectedSha256 === 'string' &&
        /^[a-fA-F0-9]{64}$/.test(rawObj.expectedSha256.trim())
          ? rawObj.expectedSha256.trim()
          : undefined)

      if (parsed.forceOverwriteOnConflict === true) {
        if (!expectedTargetIdentity || expectedRevision === undefined || !expectedSha256) {
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            dialogText('overwrite')
          )
        }
      }

      const service = requireSyncMirrorService()
      if (service.getSettings().mode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('push'))
      }
      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startGen = ctx.startLedgerGeneration
      const engine = profileManager.getCurrentEngine()
      if (!engine || !engine.isOpen()) {
        throw new GuardIpcError('DB_ENGINE_UNAVAILABLE', 'Database engine is not open')
      }
      const checkStillValid = (): void => {
        if (guard.isLocked() || guard.getEpoch() !== startEpoch) {
          throw new LockedMidFlightError('Session locked during sync mirror push')
        }
        if (
          profileManager.getActiveProfile() !== startProfile ||
          guard.getLedgerGeneration() !== startGen
        ) {
          throw new GuardIpcError('CONFLICT', 'Active profile or ledger changed during sync push')
        }
      }
      checkStillValid()
      const pushParams = {
        engine,
        activeProfile: startProfile,
        passphrase: parsed.passphrase,
        forceOverwriteOnConflict: parsed.forceOverwriteOnConflict,
        expectedTargetIdentity,
        expectedRevision,
        expectedSha256,
        beforePublishCheck: checkStillValid
      } as Parameters<typeof service.pushEncryptedMirror>[0]
      const result = await service.pushEncryptedMirror(pushParams)
      checkStillValid()
      onSafeLog?.('sync_mirror_push', result.status)
      return result
    }
  )

  register(
    IPC_CHANNELS.SYNC_PULL_AND_RESTORE,
    {
      allowWhenDbUnhealthy: true,
      allowLedgerGenerationChange: true,
      isLifecycleOp: true,
      allowStaleContext: true
    },
    async (payload, ctx): Promise<SyncPullResult> => {
      const parsed = syncPullAndRestoreSchema.parse(payload ?? {}) ?? {}
      const service = requireSyncMirrorService()
      if (service.getSettings().mode === 'webdav') {
        assertProxyHealthyForOutbound(dialogText('pull'))
      }
      if (parsed.verifyOnly) {
        ctx.assertStillAuthorized()
        const verified = await service.pullAndVerifyOrRestore({
          passphrase: parsed.passphrase,
          verifyOnly: true,
          expectedRevision: parsed.expectedRevision,
          expectedSha256: parsed.expectedSha256
        })
        ctx.assertStillAuthorized()
        return verified
      }

      // P0-03-A: Real restore (!verifyOnly) MUST carry both verified expectedRevision and expectedSha256
      if (
        parsed.expectedRevision === undefined ||
        !parsed.expectedSha256 ||
        !/^[a-fA-F0-9]{64}$/.test(parsed.expectedSha256.trim())
      ) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          dialogText('restore')
        )
      }

      return runExclusiveDbLifecycle(async () => {
        const initialHealth = getDbHealthStatus()
        if (initialHealth.state === 'file_locked') {
          throw new GuardIpcError(
            'DB_FILE_LOCKED',
            'Database file is locked by another process; close other instances before restoring'
          )
        }
        const startProfile = profileManager.getActiveProfile()
        if (startProfile !== 'real') {
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            dialogText('realOnly')
          )
        }
        const startEngine = profileManager.getCurrentEngine()
        const startEpoch = ctx.startEpoch
        const startGen = ctx.startLedgerGeneration

        const verifyAuthorized = (): void => {
          if (guard.isLocked() || guard.getEpoch() !== startEpoch) {
            throw new LockedMidFlightError('Session locked during sync mirror restore')
          }
          if (
            guard.getLedgerGeneration() !== startGen ||
            profileManager.getActiveProfile() !== startProfile ||
            profileManager.getCurrentEngine() !== startEngine
          ) {
            throw new GuardIpcError('CONFLICT', 'Database context changed during sync restore')
          }
        }
        verifyAuthorized()

        return service.pullAndVerifyOrRestore({
          passphrase: parsed.passphrase,
          verifyOnly: false,
          expectedRevision: parsed.expectedRevision,
          expectedSha256: parsed.expectedSha256,
          beforeRestoreCheck: verifyAuthorized,
          restoreFile: async (verifiedDbPath) => {
            scheduler?.pause()
            try {
              abortActiveQuoteBatches({ skipSyncMirrorAbort: true })
              mcpService?.invalidateTokensOnContextChange?.('profile_switch')
              const restored = await restoreFromBackupAtomically({
                sourcePath: verifiedDbPath,
                paths: storagePaths,
                profile: 'real',
                writeGate: writeGateBridge,
                currentEngine: startEngine,
                currentDbHealth: initialHealth.state,
                afterDrainCheck: verifyAuthorized,
                beforeSwapCommitCheck: verifyAuthorized
              })

              revokeAllCsvSessions()
              profileManager.adoptRestoredEngine('real', restored.engine, restored.health)
              guard.setDbHealth('healthy')

              const repos = rebuildRepositories()
              if (repos) {
                const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
                repos.obligations.ensureMonthlyInstances(todayIso)
                await guard.beginDrain()
                await syncRuntimeFromSettings(repos.portfolio.getSettings(), { skipSyncMirrorAbort: true })
              }

              guard.bumpLedgerGeneration()
              guard.releaseWriteGate()

              const bootstrap = buildBootstrapState()
              broadcaster.sendDbHealthChanged(bootstrap.dbHealth)
              onSafeLog?.('sync_mirror_restored', 'real')
              return { ledgerGeneration: bootstrap.ledgerGeneration }
            } catch (restoreErr) {
              if (startEngine && !startEngine.isOpen()) {
                try {
                  const reopened = profileManager.openProfile('real')
                  guard.setDbHealth(reopened.health.state)
                  if (reopened.health.state === 'healthy') {
                    guard.releaseWriteGate()
                  } else {
                    guard.freezeReadOnly()
                  }
                  rebuildRepositories()
                  broadcaster.sendDbHealthChanged(getDbHealthStatus())
                } catch {
                  guard.freezeReadOnly()
                }
              }
              throw restoreErr
            } finally {
              if (guard.getWriteGate() === 'draining') {
                if (guard.getDbHealth() === 'healthy') {
                  guard.releaseWriteGate()
                } else {
                  guard.freezeReadOnly()
                }
              }
              scheduler?.resume()
            }
          }
        })
      })
    }
  )

  // -------------------------------------------------------------------------
  // Backup Sandbox Drill & GitHub/App Updater
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.BACKUP_RUN_SANDBOX_DRILL,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      const parsed = runBackupSandboxDrillSchema.parse(payload)
      const res = await backupDrillService.runDrill(parsed)
      onSafeLog?.('backup_sandbox_drill', res.passed ? 'passed' : 'failed')
      return res
    }
  )

  register(
    IPC_CHANNELS.BACKUP_GET_LAST_DRILL,
    { allowWhenDbUnhealthy: true, sensitive: false },
    () => backupDrillService.getLastDrill()
  )

  register(
    IPC_CHANNELS.BACKUP_PICK_ENCRYPTED_FILE,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async () => {
      const startProfile = profileManager.getActiveProfile()
      const startEpoch = guard.getEpoch()
      const picked = await dialogs.showOpenDialog({
        title: dialogText('drill'),
        defaultPath: storagePaths.backupsDir,
        filters: [{ name: dialogText('backupFile'), extensions: ['hfbackup'] }]
      })
      if (guard.isLocked() || guard.getEpoch() !== startEpoch || profileManager.getActiveProfile() !== startProfile) {
        throw new GuardIpcError('CONFLICT', 'Security context changed while picking backup file')
      }
      if (picked.canceled || picked.filePaths.length === 0) {
        return { selected: false, selectionToken: null, fileName: null }
      }
      const registered = backupDrillService.registerSelectionToken(picked.filePaths[0], startProfile)
      return {
        selected: true,
        selectionToken: registered.selectionToken,
        fileName: registered.fileName
      }
    }
  )

  register(
    IPC_CHANNELS.APP_CHECK_GITHUB_UPDATE,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (payload) => {
      const parsed = checkGithubUpdateSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('update'))
      const res = await appUpdaterService.checkForUpdate(parsed)
      onSafeLog?.('github_update_check', res.status)
      return res
    }
  )

  register(
    IPC_CHANNELS.APP_UPDATE_GET_STATE,
    { allowWhileLocked: false, allowWhenDbUnhealthy: true, sensitive: false },
    () => appUpdaterService.getState()
  )

  register(
    IPC_CHANNELS.APP_UPDATE_SET_SETTINGS,
    { allowWhileLocked: false, allowWhenDbUnhealthy: true, sensitive: false },
    (payload) => {
      const parsed = updateAppUpdateSettingsSchema.parse(payload ?? {})
      const next = appUpdaterService.setSettings(parsed)
      onSafeLog?.(
        'app_update_settings_updated',
        next.settings.autoDownloadUpdates ? 'auto_dl_on' : 'auto_dl_off'
      )
      return next
    }
  )

  register(
    IPC_CHANNELS.APP_UPDATE_DOWNLOAD,
    { allowWhileLocked: false, allowWhenDbUnhealthy: true, sensitive: false },
    async (payload) => {
      const parsed = downloadAppUpdateSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('update'))
      const next = await appUpdaterService.downloadUpdate(parsed)
      onSafeLog?.('app_update_download', next.download.status)
      return next
    }
  )

  register(
    IPC_CHANNELS.APP_UPDATE_INSTALL,
    { allowWhileLocked: false, allowWhenDbUnhealthy: true, sensitive: false },
    async (payload) => {
      const parsed = installAppUpdateSchema.parse(payload)
      const res = await appUpdaterService.installUpdate(parsed)
      onSafeLog?.(
        'app_update_install',
        res.launched ? 'launched' : res.isPortable ? 'portable_opened' : 'not_launched'
      )
      return res
    }
  )

  register(
    IPC_CHANNELS.APP_OPEN_RELEASE_URL,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (payload) => {
      const parsed = openGithubReleaseUrlSchema.parse(payload)
      let parsedUrl: URL
      try {
        parsedUrl = new URL(parsed.url)
      } catch {
        throw new GuardIpcError('VALIDATION_ERROR', 'Invalid release URL')
      }
      if (
        parsedUrl.protocol !== 'https:' ||
        parsedUrl.username !== '' ||
        parsedUrl.password !== '' ||
        parsedUrl.port !== '' ||
        parsedUrl.hostname.toLowerCase() !== 'github.com' ||
        (parsedUrl.pathname !== '/suirinx/gildstep/releases' &&
          !parsedUrl.pathname.startsWith('/suirinx/gildstep/releases/'))
      ) {
        throw new GuardIpcError('VALIDATION_ERROR', 'Release URL outside strict suirinx/gildstep releases allowlist')
      }
      if (openExternalUrl) {
        await openExternalUrl(parsedUrl.toString())
      }
      onSafeLog?.('open_github_release_url', 'opened')
      return { opened: true }
    }
  )
}
