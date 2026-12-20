import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  safeStorage,
  session,
  shell
} from 'electron'
import { APP_VERSION } from './appVersion'
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type CurrencyCode,
  type McpPendingApprovalRecord,
  type ProfileId
} from '../shared/types/domain'
import { resolveFxRateMicros } from '../shared/engine/accounting'
import { FX_SCALE } from '../shared/engine/money'
import { getTodayIsoInTimezone } from '../shared/engine/obligations'
import {
  SqliteEngine,
  getAutoBackupDayPrefix,
  getProfileAutoBackupDir,
  inspectDailyPortfolioSnapshotFreshness
} from './db/engine'
import { initializeFreshDatabase } from './db/migrations'
import {
  createTriggeredAutoBackup,
  createVerifiedBackup,
  cleanupStaleStagingFiles,
  listBackups
} from './db/backup'
import {
  ensureStorageDirectories,
  ProfileManager,
  resolveStoragePaths
} from './db/profiles'
import { setBackupDrillReader, type DomainRepositories } from './db/repositories'
import { DeviceLockStore, resolveLockConfigPath } from './security/lockStore'
import { SecurityGuard } from './security/guard'
import {
  QUOTES_SESSION_PARTITION,
  QuoteSessionClient,
  createLazyElectronSession,
  toElectronProxyConfig
} from './services/quotes/sessionClient'
import { QuoteService } from './services/quotes/quoteService'
import type { IntelService } from './services/intel/intelService'
import type { SymbolCatalystService } from './services/intel/symbolCatalystService'
import type { OcrService } from './services/ocr/ocrService'
import type { McpService } from './services/mcp/mcpService'
import type { DesktopSyncRuntime } from './ipc/syncRuntimeBridge'
import type { BrokerSyncService } from './services/broker/brokerSyncService'
import type { BrokerLiveHubService } from './services/broker/brokerLiveHubService'
import { ProxyConfigStore } from './services/proxyConfigStore'
import { readLastBackupDrillFromDisk } from './services/backup/backupDrillReader'
import { shouldFireMarketCloseReminder } from './services/agent/localAgentService'
import { RuntimeTelemetryHub } from './services/agent/runtimeTelemetryHub'
import { UiControlBridge } from './services/agent/uiControlBridge'
import { PrivacyNotifier } from './services/notifier'
import { LocaleService } from './services/localeService'
import { getAppLocale, setAppLocale, tShared } from '../shared/i18n/core'
import {
  BackgroundScheduler,
  isAnyTrackedMarketOpen,
  scanDueObligationRemindersPure,
  type DueReminderCandidate,
  type ReminderDedupeStore
} from './services/scheduler'
import {
  createAppTray,
  createMainWindow,
  installMacApplicationMenu,
  loadMainWindowContent,
  pruneStaleChromiumCachesOnVersionChange,
  recordGpuCrashSafeMode,
  resolveAppIconPath,
  resolveGpuAccelerationPolicy,
  wirePowerAndIdleLock,
  type AppTrayHandle
} from './window/desktopShell'

const INTEL_SESSION_PARTITION = 'persist:market-intel' as const
const BYOK_AI_SESSION_PARTITION = 'persist:byok-ai' as const
const AI_PROVIDER_SESSION_PARTITION = 'persist:ai-provider' as const
const SYNC_GDRIVE_SESSION_PARTITION = 'persist:sync-gdrive' as const
const SYNC_WEBDAV_SESSION_PARTITION = 'persist:sync-webdav' as const
const SYNC_S3_SESSION_PARTITION = 'persist:sync-s3' as const
const BROKER_SYNC_SESSION_PARTITION = 'persist:broker-sync' as const
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type RegisteredIpcRuntime
} from './ipc/registerIpc'

// ---------------------------------------------------------------------------
// Step 0 Gate Probe (PRESERVED INTACT — invoked via GILDSTEP_STEP0_PROBE=1)
// ---------------------------------------------------------------------------

interface Step0ProbeVerdict {
  ok: boolean
  electronVersion: string
  nodeVersion: string
  isPackaged: boolean
  execPath: string
  nodeSqliteAvailable: boolean
  journalMode: string | null
  synchronous: number | null
  foreignKeys: number | null
  walOk: boolean
  txCommitOk: boolean
  vacuumIntoOk: boolean
  mainIntegrityCheck: string | null
  backupIntegrityCheck: string | null
  backupRowAmountMinor: number | null
  reopenPersisted: boolean
  quotesSessionSetProxyOk: boolean
  quotesSessionFetchOk: boolean
  quotesSessionCloseConnectionsOk: boolean
  realSchemaStartupQueryOk: boolean
  error?: string
}

const isStep0Probe = process.env.GILDSTEP_STEP0_PROBE === '1'
let probeTempDir: string | null = null

// Task 11A P1: Set canonical app name BEFORE any app.getPath('userData') call so
// packaged Windows production builds persist cleanly under `%APPDATA%\Gildstep` (Spec §3.1).
const labBuild = (!app.isPackaged && process.env.GILDSTEP_LAB === '1') ||
  app.getName() === 'GildstepLab' || path.basename(process.execPath).toLowerCase() === 'gildsteplab.exe'
app.setName(labBuild ? 'GildstepLab' : 'Gildstep')
if (labBuild) {
  app.setAppUserModelId('io.github.suirinx.gildstep.lab')
  app.setPath('userData', path.join(app.getPath('appData'), 'GildstepLab'))
}

if (isStep0Probe) {
  probeTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-step0-'))
  app.setPath('userData', path.join(probeTempDir, 'userData'))
} else if (process.env.GILDSTEP_USER_DATA_DIR && process.env.GILDSTEP_USER_DATA_DIR.trim().length > 0) {
  app.setPath('userData', path.resolve(process.env.GILDSTEP_USER_DATA_DIR.trim()))
} else if (!app.isPackaged) {
  // P0-01: Isolate unpackaged dev/preview sessions so they never touch production `%APPDATA%\Gildstep`
  app.setPath('userData', path.join(app.getPath('appData'), 'Gildstep-Dev'))
}

async function runStep0Probe(): Promise<Step0ProbeVerdict> {
  const workDir = probeTempDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-step0-'))
  const dbPath = path.join(workDir, 'probe.db')
  const backupPath = path.join(workDir, 'probe-backup.db')

  const verdict: Step0ProbeVerdict = {
    ok: false,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    nodeSqliteAvailable: false,
    journalMode: null,
    synchronous: null,
    foreignKeys: null,
    walOk: false,
    txCommitOk: false,
    vacuumIntoOk: false,
    mainIntegrityCheck: null,
    backupIntegrityCheck: null,
    backupRowAmountMinor: null,
    reopenPersisted: false,
    quotesSessionSetProxyOk: false,
    quotesSessionFetchOk: false,
    quotesSessionCloseConnectionsOk: false,
    realSchemaStartupQueryOk: false
  }

  try {
    const sqlite = await import('node:sqlite')
    const { DatabaseSync } = sqlite
    if (typeof DatabaseSync !== 'function') {
      throw new Error('node:sqlite DatabaseSync export is not a constructor')
    }
    verdict.nodeSqliteAvailable = true

    const db = new DatabaseSync(dbPath)
    try {
      const jmRow = db.prepare('PRAGMA journal_mode = WAL').get() as
        | { journal_mode?: string }
        | undefined
      db.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;')
      const syncRow = db.prepare('PRAGMA synchronous').get() as
        | { synchronous?: number }
        | undefined
      const fkRow = db.prepare('PRAGMA foreign_keys').get() as
        | { foreign_keys?: number }
        | undefined

      verdict.journalMode = jmRow?.journal_mode?.toLowerCase() ?? null
      verdict.synchronous = typeof syncRow?.synchronous === 'number' ? syncRow.synchronous : null
      verdict.foreignKeys = typeof fkRow?.foreign_keys === 'number' ? fkRow.foreign_keys : null
      verdict.walOk =
        verdict.journalMode === 'wal' && verdict.synchronous === 2 && verdict.foreignKeys === 1

      db.exec(`
        CREATE TABLE parent_accounts (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL
        );
        CREATE TABLE child_entries (
          id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES parent_accounts(id),
          amount_minor INTEGER NOT NULL
        );
      `)

      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('INSERT INTO parent_accounts (id, name) VALUES (?, ?)').run(
          'acc-1',
          'Primary CNY Cash'
        )
        db.prepare(
          'INSERT INTO child_entries (id, account_id, amount_minor) VALUES (?, ?, ?)'
        ).run('ce-1', 'acc-1', 699500)
        db.exec('COMMIT')
        verdict.txCommitOk = true
      } catch (txErr) {
        db.exec('ROLLBACK')
        throw txErr
      }

      const escapedBackupPath = backupPath.replace(/'/g, "''")
      db.exec(`VACUUM INTO '${escapedBackupPath}'`)

      const mainIntegrity = db.prepare('PRAGMA integrity_check').get() as
        | { integrity_check?: string }
        | undefined
      verdict.mainIntegrityCheck = mainIntegrity?.integrity_check ?? null
    } finally {
      db.close()
    }

    const backupDb = new DatabaseSync(backupPath, { readOnly: true })
    try {
      const backupIntegrity = backupDb.prepare('PRAGMA integrity_check').get() as
        | { integrity_check?: string }
        | undefined
      verdict.backupIntegrityCheck = backupIntegrity?.integrity_check ?? null
      const row = backupDb
        .prepare('SELECT amount_minor FROM child_entries WHERE id = ?')
        .get('ce-1') as { amount_minor?: number } | undefined
      verdict.backupRowAmountMinor =
        typeof row?.amount_minor === 'number' ? row.amount_minor : null
      verdict.vacuumIntoOk =
        verdict.mainIntegrityCheck === 'ok' &&
        verdict.backupIntegrityCheck === 'ok' &&
        verdict.backupRowAmountMinor === 699500
    } finally {
      backupDb.close()
    }

    const reopened = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = reopened
        .prepare('SELECT amount_minor FROM child_entries WHERE id = ?')
        .get('ce-1') as { amount_minor?: number } | undefined
      verdict.reopenPersisted = row?.amount_minor === 699500
    } finally {
      reopened.close()
    }

    const quotesSession = session.fromPartition(QUOTES_SESSION_PARTITION)
    await quotesSession.setProxy({ mode: 'direct' })
    verdict.quotesSessionSetProxyOk = true
    verdict.quotesSessionFetchOk = typeof quotesSession.fetch === 'function'
    verdict.quotesSessionCloseConnectionsOk =
      typeof quotesSession.closeAllConnections === 'function'

    // Step 1 real-schema startup query sub-check in the same isolated temp dir:
    // initializes full production Schema v7, inserts a synthetic ledger event & snapshot,
    // and executes the exact startup snapshot freshness query helper (`valuation_as_of`).
    const realSchemaDbPath = path.join(workDir, 'probe-schema.db')
    const schemaEngine = new SqliteEngine(realSchemaDbPath)
    try {
      initializeFreshDatabase(schemaEngine, { profile: 'real', baseCurrency: 'CNY' })
      schemaEngine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at
        ) VALUES ('probe-evt-1', 'DEPOSIT', '2026-12-12', 1, 'system', 'probe-fp-1', '2026-12-12T00:00:00.000Z')`
      )
      const beforeSnap = inspectDailyPortfolioSnapshotFreshness(schemaEngine, '2026-12-12', 'CNY')
      schemaEngine.run(
        `INSERT INTO portfolio_snapshots (
          id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
          total_assets_minor, total_liabilities_minor, net_worth_minor, bod_external_cashflow_minor,
          nav_unit_micros, recalc_dirty, valuation_audit_json
        ) VALUES (
          'probe-snap-1', 'net_worth', 'ALL', '2026-12-12', 'CNY', 1, '2026-12-12T01:00:00.000Z',
          100000, 0, 100000, 0, 1000000, 0, NULL
        )`
      )
      const afterSnap = inspectDailyPortfolioSnapshotFreshness(schemaEngine, '2026-12-12', 'CNY')
      verdict.realSchemaStartupQueryOk =
        beforeSnap.hasLedgerEvents &&
        beforeSnap.needsSnapshot &&
        afterSnap.hasLedgerEvents &&
        !afterSnap.needsSnapshot &&
        afterSnap.latestValuationAsOf === '2026-12-12T01:00:00.000Z'
    } finally {
      schemaEngine.close()
    }

    verdict.ok =
      verdict.nodeSqliteAvailable &&
      verdict.walOk &&
      verdict.txCommitOk &&
      verdict.vacuumIntoOk &&
      verdict.reopenPersisted &&
      verdict.quotesSessionSetProxyOk &&
      verdict.quotesSessionFetchOk &&
      verdict.quotesSessionCloseConnectionsOk &&
      verdict.realSchemaStartupQueryOk
  } catch (err) {
    verdict.error = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    verdict.ok = false
  }

  return verdict
}

// ---------------------------------------------------------------------------
// Safe Operational Logger (Spec §3.1 — NEVER logs amounts, PINs, passphrases, holdings)
// ---------------------------------------------------------------------------

function appendSafeMainLog(logsDir: string, event: string, code = 'OK'): void {
  try {
    fs.mkdirSync(logsDir, { recursive: true })
    const logPath = path.join(logsDir, 'main.log')
    const sanitizedEvent = event.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 80)
    const sanitizedCode = code.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 64)
    const line = `${new Date().toISOString()} [INFO] event=${sanitizedEvent} code=${sanitizedCode}\n`
    fs.appendFileSync(logPath, line, 'utf-8')
  } catch {
    // Logging failure must never crash main process
  }
}

/**
 * Classifies an unexpected main-process error into a strictly allowlisted privacy-safe code.
 * NEVER reads raw error messages, stack traces, file paths, symbols, or monetary amounts.
 */
function classifySafeProcessErrorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; name?: unknown }
    const rawCode = typeof rec.code === 'string' ? rec.code.toUpperCase() : ''
    if (/^(?:E[A-Z0-9_]{2,24}|SQLITE_[A-Z0-9_]{1,24}|ERR_[A-Z0-9_]{1,24})$/.test(rawCode)) {
      return rawCode
    }
    const rawName = typeof rec.name === 'string' ? rec.name : ''
    switch (rawName) {
      case 'TypeError':
        return 'TYPE_ERROR'
      case 'RangeError':
        return 'RANGE_ERROR'
      case 'ReferenceError':
        return 'REFERENCE_ERROR'
      case 'SyntaxError':
        return 'SYNTAX_ERROR'
      case 'URIError':
        return 'URI_ERROR'
      case 'AbortError':
        return 'ABORT_ERROR'
      case 'DbEngineError':
        return 'DB_ENGINE_ERROR'
      case 'SyncTransportError':
        return 'SYNC_TRANSPORT_ERROR'
      case 'BrokerSyncError':
        return 'BROKER_SYNC_ERROR'
      case 'QuoteFetchError':
        return 'QUOTE_FETCH_ERROR'
    }
  }
  return 'UNHANDLED_ERR'
}

// ---------------------------------------------------------------------------
// Due Obligation Catch-Up Scanner (Zero Monetary Figures)
// ---------------------------------------------------------------------------

function scanDueObligationReminders(
  repos: DomainRepositories | null,
  nowIso: string
): DueReminderCandidate[] {
  if (!repos) return []
  const todayIso = getTodayIsoInTimezone(nowIso, 'Asia/Shanghai')

  // Ensure current/next monthly instances exist before scanning and reuse the returned list
  const obligationInstances = repos.obligations.ensureMonthlyInstances(todayIso)

  return scanDueObligationRemindersPure({
    recurringObligations: repos.obligations.listRecurringObligations({ includeInactive: false }),
    obligationInstances,
    nowIso
  })
}

// ---------------------------------------------------------------------------
// Electron Main Entry Point
// ---------------------------------------------------------------------------

if (isStep0Probe) {
  app.whenReady().then(async () => {
    const verdict = await runStep0Probe()
    const payload = JSON.stringify(verdict, null, 2)
    if (process.env.GILDSTEP_STEP0_OUT) {
      fs.mkdirSync(path.dirname(process.env.GILDSTEP_STEP0_OUT), { recursive: true })
      fs.writeFileSync(process.env.GILDSTEP_STEP0_OUT, payload, 'utf-8')
    }
    console.log(`GILDSTEP_STEP0_VERDICT=${payload}`)
    if (probeTempDir) {
      try {
        fs.rmSync(probeTempDir, { recursive: true, force: true })
      } catch {
        // Ignore transient temp cleanup lock on Windows exit
      }
    }
    app.exit(verdict.ok ? 0 : 1)
  })
} else {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
  } else {
    // v0.5.2 Startup & GPU Hardening:
    // 1. Default Windows pure-2D workbench to Skia software compositing (immune to virtual display
    //    adapter D3D11/Dawn `GPU_crashed` stalls) with explicit `--enable-gpu` opt-in and crash marker fallback.
    const userDataBeforeReady = app.getPath('userData')
    const earlyLogsDir = resolveStoragePaths(userDataBeforeReady).logsDir
    const runtimeTelemetryHub = new RuntimeTelemetryHub()
    const uiControlBridge = new UiControlBridge()
    process.on('uncaughtException', (err) => {
      const safeCode = classifySafeProcessErrorCode(err)
      appendSafeMainLog(earlyLogsDir, 'process_uncaught_exception', safeCode)
      runtimeTelemetryHub.emit({
        kind: 'uncaught_exception',
        severity: 'critical',
        code: safeCode,
        source: 'main'
      })
    })
    process.on('unhandledRejection', (reason) => {
      const safeCode = classifySafeProcessErrorCode(reason)
      appendSafeMainLog(earlyLogsDir, 'process_unhandled_rejection', safeCode)
      runtimeTelemetryHub.emit({
        kind: 'unhandled_rejection',
        severity: 'error',
        code: safeCode,
        source: 'main'
      })
    })
    const gpuPolicy = resolveGpuAccelerationPolicy({
      userDataDir: userDataBeforeReady,
      argv: process.argv,
      env: process.env,
      platform: process.platform
    })
    if (gpuPolicy.disableHardwareAcceleration) {
      app.disableHardwareAcceleration()
    }
    // 2. Clear ONLY stale Chromium GPU/Shader/Code caches when upgrading app versions,
    //    strictly AFTER acquiring single-instance lock and BEFORE app.whenReady() opens cache files.
    const cachePruneResult = pruneStaleChromiumCachesOnVersionChange(
      userDataBeforeReady,
      APP_VERSION
    )

    let mainWin: BrowserWindow | null = null
    let gpuCrashReloads = 0
    let trayHandle: AppTrayHandle | null = null
    let scheduler: BackgroundScheduler | null = null
    let ipcRuntime: RegisteredIpcRuntime | null = null
    let disposePowerLock: (() => void) | null = null
    let profileManager: ProfileManager | null = null
    let quoteSessionClient: QuoteSessionClient | null = null
    let intelService: IntelService | null = null
    let symbolCatalystService: SymbolCatalystService | null = null
    let ocrService: OcrService | null = null
    let mcpService: McpService | null = null
    let syncRuntime: DesktopSyncRuntime | null = null
    let brokerSyncService: BrokerSyncService | null = null
    let brokerLiveHubService: BrokerLiveHubService | null = null
    let cleanShutdownStarted = false
    let cleanShutdownCompleted = false
    let isQuitting = false
    let shouldKeepRunningInTray = (): boolean => false

    const showAndFocusMainWindow = (): void => {
      if (!mainWin || mainWin.isDestroyed()) return
      if (!mainWin.isVisible()) mainWin.show()
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.focus()
    }

    app.on('second-instance', () => {
      showAndFocusMainWindow()
    })

    app.on('before-quit', (event) => {
      isQuitting = true
      if (cleanShutdownCompleted) {
        return
      }
      event.preventDefault()
      if (cleanShutdownStarted) {
        return
      }
      cleanShutdownStarted = true
      scheduler?.stop()
      disposePowerLock?.()
      quoteSessionClient?.abortAllInFlight()
      intelService?.abortAllInFlight()
      symbolCatalystService?.abortAllInFlight()
      brokerSyncService?.dispose()
      brokerLiveHubService?.dispose()
      mcpService?.revokeAllInFlight('app_quit')
      ipcRuntime?.dispose()
      trayHandle?.destroy()
      void Promise.allSettled([
        Promise.resolve(mcpService?.stop()),
        Promise.resolve(syncRuntime?.dispose())
      ]).finally(() => {
        try {
          profileManager?.close()
        } catch {
          // Best-effort close on quit
        }
        cleanShutdownCompleted = true
        app.quit()
      })
    })

    app.whenReady().then(async () => {
      const storagePaths = resolveStoragePaths(app.getPath('userData'))
      const localeService = new LocaleService({
        userDataDir: storagePaths.userDataDir,
        systemLocale: app.getLocale()
      })
      setAppLocale(localeService.getLocale().resolvedLocale)
      ensureStorageDirectories(storagePaths)
      // Invariant: Clean up stale per-profile plaintext/temp staging residue from prior crashes
      cleanupStaleStagingFiles(storagePaths)
      const safeLog = (event: string, code?: string): void =>
        appendSafeMainLog(storagePaths.logsDir, event, code)

      safeLog('app_boot_start', app.isPackaged ? 'packaged' : 'dev')
      safeLog(
        'gpu_render_policy',
        `${gpuPolicy.disableHardwareAcceleration ? 'software' : 'hardware'}_${gpuPolicy.reason}`
      )
      if (cachePruneResult.cleared.length > 0) {
        safeLog('stale_cache_pruned', `count_${cachePruneResult.cleared.length}`)
      }

      app.on('child-process-gone', (_event, details) => {
        safeLog('child_process_gone', `${details.type}_${details.reason}`)
        runtimeTelemetryHub.emit({
          kind: 'child_process_gone',
          severity: details.type === 'GPU' ? 'warn' : 'error',
          code: `${details.type}_${details.reason}`,
          source: 'electron'
        })
        if (details.type === 'GPU' && !isQuitting) {
          recordGpuCrashSafeMode(storagePaths.userDataDir, details.reason)
          if (mainWin && !mainWin.isDestroyed() && gpuCrashReloads < 1) {
            gpuCrashReloads += 1
            safeLog('gpu_crash_recovery_reload', details.reason)
            setTimeout(() => {
              if (mainWin && !mainWin.isDestroyed() && !isQuitting) {
                mainWin.webContents.reloadIgnoringCache()
              }
            }, 300)
          }
        }
      })

      // 1. Initialize independent device lock & central SecurityGuard BEFORE opening any SQLite DB
      const lockStore = new DeviceLockStore(resolveLockConfigPath(storagePaths.userDataDir))
      const devOrigin = !app.isPackaged ? (process.env.ELECTRON_RENDERER_URL ?? null) : null
      const rendererDir = path.resolve(__dirname, '../renderer')

      const guard = new SecurityGuard({
        lockStore,
        getTrustedMainFrame: () =>
          mainWin && !mainWin.isDestroyed() ? mainWin.webContents.mainFrame : null,
        isPackaged: app.isPackaged,
        devOrigin,
        packagedRendererRoot: app.isPackaged ? rendererDir : null
      })

      const writeGateBridge = createGuardWriteGateBridge(guard)
      profileManager = new ProfileManager(storagePaths, writeGateBridge)

      // 2. Startup profile selection (Zero-Demo v1.0.0 — Spec §4.1 & §4.2):
      //    Production NEVER opens a demo database. ALWAYS open 'real' (`data/gildstep.db`).
      //    If ANY ledger artifact, orphan `-wal`/`-shm`, recovery op-log, or unrecognized file exists,
      //    `openProfileDatabaseWithGuard` strictly blocks first-run init and enters Read-Only Recovery.
      const initialProfile: ProfileId = 'real'
      const todayIso = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')

      const openRes = profileManager.openProfile(initialProfile, {
        locale: localeService.getLocale().resolvedLocale
      })
      guard.setDbHealth(openRes.health.state)
      if (openRes.health.state !== 'healthy') {
        guard.freezeReadOnly()
      }
      safeLog('db_opened', `${initialProfile}_${openRes.health.state}`)

      // 3. Dedicated proxy-isolated quotesSession (Spec §5.1 — lazily materialized on first fetch to slim boot RAM)
      const createIsolatedLazyPartition = (partition: string) =>
        createLazyElectronSession(partition, () => session.fromPartition(partition))

      const quotesElectronSession = createIsolatedLazyPartition(QUOTES_SESSION_PARTITION)
      quoteSessionClient = new QuoteSessionClient({
        session: quotesElectronSession,
        initialProxyConfig: DEFAULT_APP_SETTINGS.proxy,
        onPause: () => scheduler?.pause(),
        onResume: () => scheduler?.resume()
      })
      const quoteService = new QuoteService({ sessionClient: quoteSessionClient })

      // 3b. v0.5–v1.5 isolated services (strictly separate lazy partitions + lazy dynamic imports to keep startup lean & fast)
      const proxyConfigStore = new ProxyConfigStore(DEFAULT_APP_SETTINGS.proxy)
      const intelElectronSession = createIsolatedLazyPartition(INTEL_SESSION_PARTITION)
      const byokElectronSession = createIsolatedLazyPartition(BYOK_AI_SESSION_PARTITION)
      const aiProviderElectronSession = createIsolatedLazyPartition(AI_PROVIDER_SESSION_PARTITION)
      proxyConfigStore.registerTarget({
        name: 'aiProvider',
        updateProxyConfig: async (proxy) => {
          await aiProviderElectronSession.closeAllConnections()
          await aiProviderElectronSession.setProxy(toElectronProxyConfig(proxy))
        }
      })
      const syncGdriveElectronSession = createIsolatedLazyPartition(SYNC_GDRIVE_SESSION_PARTITION)
      const syncWebdavElectronSession = createIsolatedLazyPartition(SYNC_WEBDAV_SESSION_PARTITION)
      const syncS3ElectronSession = createIsolatedLazyPartition(SYNC_S3_SESSION_PARTITION)
      const brokerSyncElectronSession = createIsolatedLazyPartition(BROKER_SYNC_SESSION_PARTITION)

      const getIntelService = async (): Promise<IntelService> => {
        if (intelService) return intelService
        const { IntelService } = await import('./services/intel/intelService')
        const svc = new IntelService({
          session: intelElectronSession,
          initialProxyConfig: proxyConfigStore.getProxyConfig()
        })
        await proxyConfigStore.applyToNewTarget({
          name: 'intel',
          updateProxyConfig: (p) => svc.updateProxyConfig(p)
        })
        intelService = svc
        return svc
      }

      const getSymbolCatalystService = async (): Promise<SymbolCatalystService> => {
        if (symbolCatalystService) return symbolCatalystService
        const { createSymbolCatalystService } = await import('./services/intel/symbolCatalystService')
        const svc = createSymbolCatalystService({
          session: intelElectronSession,
          initialProxyConfig: proxyConfigStore.getProxyConfig()
        })
        await proxyConfigStore.applyToNewTarget({
          name: 'symbolCatalyst',
          updateProxyConfig: (p) => svc.updateProxyConfig(p)
        })
        symbolCatalystService = svc
        return svc
      }

      const getOcrService = async (): Promise<OcrService> => {
        if (ocrService) return ocrService
        const { OcrService } = await import('./services/ocr/ocrService')
        const svc = new OcrService({
          securityDir: storagePaths.securityDir,
          safeStorage,
          byokSession: byokElectronSession,
          initialProxyConfig: proxyConfigStore.getProxyConfig()
        })
        await proxyConfigStore.applyToNewTarget({
          name: 'ocr',
          updateProxyConfig: (p) => svc.updateProxyConfig(p),
          setProxyOutageBlocked: (b) => svc.setProxyOutageBlocked(b)
        })
        ocrService = svc
        return svc
      }

      let sendMcpApproval: ((approval: McpPendingApprovalRecord) => void) | null = null
      const runMcpVerifiedBackup = async () => {
        const currentEngine = profileManager?.getCurrentEngine()
        const activeProfile = profileManager?.getActiveProfile()
        if (
          !currentEngine ||
          !currentEngine.isOpen() ||
          !activeProfile ||
          profileManager?.isDemoSandboxActive() ||
          guard.getDbHealth() !== 'healthy'
        ) {
          return null
        }
        return guard.runWrite(() =>
          createVerifiedBackup(
            currentEngine,
            getProfileAutoBackupDir(storagePaths, activeProfile),
            'auto'
          )
        )
      }

      const getMcpService = async (): Promise<McpService> => {
        if (mcpService) return mcpService
        const { McpService } = await import('./services/mcp/mcpService')
        mcpService = new McpService({
          securityDir: storagePaths.securityDir,
          appVersion: APP_VERSION,
          guard,
          runtimeTelemetryHub,
          uiControlBridge,
          onApprovalRequested: (approval) => {
            sendMcpApproval?.(approval)
          },
          withAuthorizedRepos: (fn) => {
            const repos = ipcRuntime?.getRepositories()
            if (!repos) {
              throw new Error('Active database repositories are unavailable')
            }
            const mcpRepos = {
              ...repos,
              engine: profileManager?.getCurrentEngine() ?? null,
              maintenanceRepo: ipcRuntime?.createMaintenanceRepo() ?? null,
              ohlcvService: ipcRuntime?.getOhlcvService() ?? null,
              diagnosticsService: ipcRuntime?.getDiagnosticsService() ?? null,
              healthCenterService: ipcRuntime?.getHealthCenterService() ?? null,
              decisionWorkbenchService: ipcRuntime?.getDecisionWorkbenchService() ?? null,
              quantService: ipcRuntime?.getQuantService() ?? null,
              shortTermDataService: ipcRuntime?.getShortTermDataService() ?? null,
              fundamentalsMacroService: ipcRuntime?.getFundamentalsMacroService() ?? null,
              symbolCatalystService:
                ipcRuntime?.getSymbolCatalystService() ?? symbolCatalystService ?? null,
              autoExecutionService: ipcRuntime?.getAutoExecutionService() ?? null,
              brokerSyncService: ipcRuntime?.getBrokerSyncService() ?? brokerSyncService ?? null,
              brokerLiveHubService:
                ipcRuntime?.getBrokerLiveHubService() ?? brokerLiveHubService ?? null,
              agentUndoJournal: ipcRuntime?.getAgentUndoJournal() ?? null,
              uiControlBridge,
              runtimeTelemetryHub,
              setMarketDataSourcePreference: (
                pref: Parameters<
                  ReturnType<NonNullable<typeof ipcRuntime>['getRound5Runtime']>['setMarketDataSourcePreference']
                >[0]
              ) => ipcRuntime!.getRound5Runtime().setMarketDataSourcePreference(pref),
              getUpcomingEarnings: () =>
                ipcRuntime?.getRound5Runtime().getCachedUsTop50Earnings() ?? [],
              onLedgerMutated: (info: {
                reason: string
                source: 'mcp' | 'undo'
                undoEntryId?: string | null
                affectedEventIds?: string[]
              }) => {
                ipcRuntime?.markLedgerMutated()
                uiControlBridge.notifyLedgerMutated({
                  reason: info.reason,
                  source: info.source,
                  ledgerGeneration: guard.getLedgerGeneration(),
                  undoEntryId: info.undoEntryId,
                  affectedEventIds: info.affectedEventIds
                })
              },
              resetDemoProfile: (input?: { reason?: string }) =>
                ipcRuntime!.resetDemoProfileForMcp(input),
              restoreVerifiedBackup: (input: { backupPath: string; reason?: string }) =>
                ipcRuntime!.restoreVerifiedBackupForMcp(input),
              undoAgentAction: (input?: { entryId?: string }) =>
                ipcRuntime!.undoAgentActionForMcp(input),
              createVerifiedBackup: () => runMcpVerifiedBackup(),
              createPreWriteBackup: () => runMcpVerifiedBackup(),
              refreshQuotes: async () => {
                const res = await ipcRuntime?.refreshQuotesAndEvaluateAlerts()
                return res
                  ? {
                      updatedCount: res.updatedCount,
                      fxUpdatedCount: res.fxUpdatedCount,
                      failedCount: res.failedCount,
                      refreshedAt: res.refreshedAt
                    }
                  : { updatedCount: 0 }
              }
            }
            return fn(mcpRepos)
          }
        })
        return mcpService
      }

      const getSyncRuntime = async (): Promise<DesktopSyncRuntime> => {
        if (syncRuntime) return syncRuntime
        const { DesktopSyncRuntime } = await import('./ipc/syncRuntimeBridge')
        const rt = new DesktopSyncRuntime({
          securityDir: storagePaths.securityDir,
          storagePaths,
          safeStorage,
          gdriveSession: syncGdriveElectronSession,
          webdavSession: syncWebdavElectronSession,
          s3Session: syncS3ElectronSession,
          initialProxyConfig: proxyConfigStore.getProxyConfig(),
          getEngine: () => profileManager?.getCurrentEngine() ?? null,
          isLocked: () => guard.isLocked(),
          isDbReadOnly: () => guard.getDbHealth() !== 'healthy' || guard.getWriteGate() !== 'open',
          isDemoMode: () => profileManager?.isDemoSandboxActive() ?? false,
          onSafeLog: safeLog,
          openExternalUrl: (url) => shell.openExternal(url)
        })
        await proxyConfigStore.applyToNewTarget({
          name: 'sync',
          updateProxyConfig: (p) => rt.updateProxyConfig(p),
          setProxyOutageBlocked: (b) => rt.setProxyOutageBlocked(b)
        })
        syncRuntime = rt
        return rt
      }

      const getBrokerSyncService = async (): Promise<BrokerSyncService> => {
        if (brokerSyncService) return brokerSyncService
        const { BrokerSyncService } = await import('./services/broker/brokerSyncService')
        const svc = new BrokerSyncService({
          securityDir: storagePaths.securityDir,
          safeStorage,
          session: brokerSyncElectronSession,
          initialProxyConfig: proxyConfigStore.getProxyConfig()
        })
        await proxyConfigStore.applyToNewTarget({
          name: 'brokerSync',
          updateProxyConfig: (p) => svc.updateProxyConfig(p)
        })
        brokerSyncService = svc
        return svc
      }

      const getBrokerLiveHubService = async (): Promise<BrokerLiveHubService> => {
        if (brokerLiveHubService) return brokerLiveHubService
        const [bSync, { BrokerLiveHubService }] = await Promise.all([
          getBrokerSyncService(),
          import('./services/broker/brokerLiveHubService')
        ])
        brokerLiveHubService = new BrokerLiveHubService({
          securityDir: storagePaths.securityDir,
          brokerSyncService: bSync,
          session: brokerSyncElectronSession,
          getActiveProfile: () => profileManager?.getActiveProfile() ?? 'real',
          getBaseCurrency: () => {
            try {
              return ipcRuntime?.getRepositories()?.portfolio.getSettings().baseCurrency ?? 'USD'
            } catch {
              return 'USD'
            }
          },
          getFxRatesToBase: () => {
            const base = (() => {
              try {
                return ipcRuntime?.getRepositories()?.portfolio.getSettings().baseCurrency ?? 'USD'
              } catch {
                return 'USD' as CurrencyCode
              }
            })()
            const out: Record<string, number> = { [base]: 1 }
            try {
              const liveRates = ipcRuntime?.getRepositories()?.portfolio.getFxRates() ?? []
              const fxMap = new Map(liveRates.map((r) => [r.pair, r]))
              for (const cur of ['USD', 'CNY', 'HKD', 'EUR', 'GBP', 'JPY', 'SGD', 'KRW'] as const) {
                if (cur === base) {
                  out[cur] = 1
                  continue
                }
                const micros = resolveFxRateMicros(cur, base, fxMap)
                if (micros !== null && micros > 0) {
                  out[cur] = micros / FX_SCALE
                }
              }
            } catch {
              // Use default base rate only
            }
            return out
          },
          getLocalPositions: () => {
            try {
              return (
                ipcRuntime
                  ?.getRepositories()
                  ?.portfolio.listPositions({ scope: 'investment' })
                  .map((p) => ({
                    symbol: p.asset.symbol,
                    name: p.asset.name,
                    market: p.asset.market,
                    currency: p.asset.currency,
                    quantityScaled: p.quantityScaled,
                    marketValueBaseMinor: p.marketValueBaseMinor
                  })) ?? []
              )
            } catch {
              return []
            }
          }
        })
        return brokerLiveHubService
      }

      // 3c. v0.7 Sandbox Backup Restore Drill & Manual Read-Only GitHub Update Check (lazy-loaded cold paths)
      setBackupDrillReader(() =>
        readLastBackupDrillFromDisk(
          storagePaths.securityDir,
          profileManager?.getActiveProfile() ?? 'real'
        )
      )

      const getEmergencyKitService = async () => {
        const { EmergencyKitService } = await import('./services/emergency/emergencyKitService')
        return new EmergencyKitService()
      }

      const getBackupDrillService = async () => {
        const { createBackupDrillService } = await import('./services/backup/backupDrillService')
        return createBackupDrillService({
          getPaths: () => storagePaths,
          getProfile: () => profileManager?.getActiveProfile() ?? 'real',
          securityDir: storagePaths.securityDir,
          getSecuritySnapshot: () => ({
            sessionEpoch: guard.getEpoch(),
            ledgerGeneration: guard.getLedgerGeneration(),
            isLocked: guard.isLocked()
          })
        })
      }

      const getAppUpdaterService = async () => {
        const [{ createUpdateCheckService }, { createAppUpdaterService, createElectronSessionFetchAsset }] =
          await Promise.all([
            import('./services/updateCheckService'),
            import('./services/appUpdaterService')
          ])
        const updateCheckService = createUpdateCheckService({
          labBuild,
          getCurrentVersion: () => APP_VERSION,
          getSession: () => intelElectronSession
        })
        return createAppUpdaterService({
          labBuild,
          securityDir: storagePaths.securityDir,
          updatesDir: path.join(storagePaths.userDataDir, 'updates'),
          isPortableRuntime: () =>
            Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR),
          checkForUpdate: (input) => updateCheckService.checkForUpdate(input),
          fetchAsset: createElectronSessionFetchAsset(() => intelElectronSession),
          createPreUpgradeBackup: async () => {
            const currentEngine = profileManager?.getCurrentEngine()
            if (
              !currentEngine ||
              !currentEngine.isOpen() ||
              guard.getDbHealth() !== 'healthy'
            ) {
              return null
            }
            const entry = await guard.runWrite(() =>
              createTriggeredAutoBackup(currentEngine, storagePaths, 'pre_db_upgrade')
            )
            return entry.fullPath
          },
          openFolder: (dirPath) => shell.openPath(dirPath),
          requestQuit: () => {
            isQuitting = true
            app.quit()
          }
        })
      }

      // 4. Privacy-safe Windows OS Notifier (ZERO monetary figures; suppressed in 'demo' profile)
      const notifier = new PrivacyNotifier({
        getActiveProfile: () => profileManager?.getActiveProfile() ?? 'real',
        notificationFactory: {
          isSupported: () => Notification.isSupported(),
          create: (opts) => new Notification(opts)
        },
        onNotificationClick: () => showAndFocusMainWindow()
      })

      // 5. Read current settings safely if DB is healthy
      const readCurrentSettings = (): AppSettings => {
        const repos = ipcRuntime?.getRepositories()
        if (repos && guard.getDbHealth() === 'healthy') {
          try {
            return repos.portfolio.getSettings()
          } catch {
            return DEFAULT_APP_SETTINGS
          }
        }
        return DEFAULT_APP_SETTINGS
      }
      shouldKeepRunningInTray = () => Boolean(readCurrentSettings().minimizeToTray)

      // 6. Prepare window factory (deferred load until ALL IPC handlers & initial settings are ready!)
      const iconPath = resolveAppIconPath([
        app.getAppPath(),
        process.resourcesPath,
        path.resolve(__dirname, '../..')
      ])
      const preloadPath = path.join(__dirname, '../preload/index.js')
      const rendererHtmlPath = path.join(rendererDir, 'index.html')

      const createWindowInstance = (
        initialTheme?: AppSettings['theme']
      ): BrowserWindow =>
        createMainWindow({
          preloadPath,
          rendererHtmlPath,
          isPackaged: app.isPackaged,
          devOrigin,
          packagedRendererRoot: app.isPackaged ? rendererDir : null,
          iconPath,
          theme: initialTheme ?? readCurrentSettings().theme,
          guard,
          isQuitting: () => isQuitting,
          shouldCloseToTray: () => shouldKeepRunningInTray(),
          shouldBlurOnUnfocus: () => readCurrentSettings().privacyBlurOnUnfocus,
          deferLoad: true,
          onSafeLog: safeLog
        })

      // 7. Create SQLite-backed dynamic dedupe store & BackgroundScheduler
      const dynamicDedupeStore: ReminderDedupeStore = {
        hasDispatched: (targetKey, triggerKey) => {
          const repos = ipcRuntime?.getRepositories()
          if (!repos) return true
          return repos.settingsAlerts.hasDispatched(targetKey, triggerKey)
        },
        recordDispatched: (targetKey, triggerKey, channel, dispatchedAtIso) => {
          const repos = ipcRuntime?.getRepositories()
          if (!repos) return
          repos.settingsAlerts.recordDispatched(targetKey, triggerKey, channel, dispatchedAtIso)
        }
      }

      // Invariant:& R2 #13: Ensure today's daily `portfolio_snapshots` entry exists AND stays fresh
      // (Asia/Shanghai) whenever the active DB is healthy, open, has ledger events, and either
      // today's snapshot is missing/dirty or newer quotes/FX arrived since the last snapshot write.
      const ensureDailyPortfolioSnapshot = async (
        nowIso: string,
        opts?: { forceRefreshToday?: boolean }
      ): Promise<void> => {
        const snapshotDate = getTodayIsoInTimezone(nowIso, 'Asia/Shanghai')
        try {
          const repos = ipcRuntime?.getRepositories()
          const currentEngine = profileManager?.getCurrentEngine()
          if (!repos || !currentEngine || !currentEngine.isOpen()) return
          if (guard.getDbHealth() !== 'healthy' || guard.getWriteGate() !== 'open') return

          const baseCurrency = readCurrentSettings().baseCurrency
          const freshness = inspectDailyPortfolioSnapshotFreshness(
            currentEngine,
            snapshotDate,
            baseCurrency
          )
          if (!freshness.hasLedgerEvents) return
          if (!opts?.forceRefreshToday && !freshness.needsSnapshot) {
            return
          }

          await guard.runWrite(() => {
            repos.portfolio.recordDailySnapshot(snapshotDate)
          })
          safeLog('daily_portfolio_snapshot_ok', snapshotDate)
        } catch {
          safeLog('daily_portfolio_snapshot_failed', snapshotDate)
        }
      }

      scheduler = new BackgroundScheduler({
        guard,
        notifier,
        dedupeStore: dynamicDedupeStore,
        onRefreshQuotes: async () => {
          if (!ipcRuntime) return
          const res = await ipcRuntime.refreshQuotesAndEvaluateAlerts()
          if (res.updatedCount > 0 || res.fxUpdatedCount > 0) {
            await ensureDailyPortfolioSnapshot(new Date().toISOString(), {
              forceRefreshToday: true
            })
          }
        },
        onScanDueReminders: async (nowIso) =>
          scanDueObligationReminders(ipcRuntime?.getRepositories() ?? null, nowIso),
        onEvaluateAlerts: async () => {
          if (!ipcRuntime) return []
          await guard.runWrite(() => ipcRuntime!.evaluateAlertsAndNotify())
          return []
        },
        onEnsureDailySnapshot: async (nowIso) => {
          await ensureDailyPortfolioSnapshot(nowIso)
        },
        onCheckMarketCloseReminder: (nowIso) => {
          const agentSvc = ipcRuntime?.getLocalAgentService()
          if (!agentSvc) return null
          const check = shouldFireMarketCloseReminder({
            now: new Date(nowIso),
            enabled: agentSvc.isMarketCloseReminderEnabled(),
            locked: guard.isLocked(),
            lastFiredDate: null
          })
          if (!check.fire) return null
          return {
            targetKey: 'agent:market_close_reminder',
            triggerKey: check.todayKey,
            category: 'market_close_reminder'
          }
        },
        onEvaluateDrawdownAlerts: async (nowIso) => {
          if (!ipcRuntime) return []
          return ipcRuntime.getRound5Runtime().runBackgroundDrawdownAlerts(nowIso)
        },
        onCheckDisclosureUpdates: async (nowIso) => {
          if (!ipcRuntime) return []
          return ipcRuntime.getRound5Runtime().runBackgroundDisclosureCheck(nowIso)
        },
        onGenerateMorningDailyBrief: async (nowIso) => {
          if (!ipcRuntime) return null
          return ipcRuntime.getRound5Runtime().runBackgroundMorningBrief(nowIso)
        },
        onCheckWeeklyPatrol: async (nowIso) => {
          if (!ipcRuntime || profileManager?.isDemoSandboxActive()) return
          await ipcRuntime.runDueWeeklyPatrol(nowIso)
        },
        quoteIntervalMinutes: DEFAULT_APP_SETTINGS.quoteRefreshIntervalMinutes,
        quoteIntervalSeconds: 30,
        isWindowVisible: () =>
          Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isMinimized()),
        isAnyMarketOpen: (now) => {
          try {
            const assets = ipcRuntime?.getRepositories()?.portfolio.listAssets({
              includeArchived: false
            })
            const tracked = assets
              ?.filter((a) => a.quoteMode === 'auto')
              .map((a) => a.market)
            return isAnyTrackedMarketOpen(now, tracked && tracked.length > 0 ? tracked : undefined)
          } catch {
            return isAnyTrackedMarketOpen(now)
          }
        }
      })

      // 8. Register ALL guarded IPC channels BEFORE creating or loading the renderer window
      //    so `app:getBootstrap` can NEVER race with IPC registration!
      const broadcaster = createWindowEventBroadcaster(() =>
        mainWin && !mainWin.isDestroyed() ? mainWin.webContents : null
      )
      sendMcpApproval = (approval) => broadcaster.sendMcpApprovalRequested?.(approval)

      ipcRuntime = registerIpcHandlers({
        localeService,
        onLocaleChanged: () => {
          trayHandle?.refreshMenu()
          if (mainWin && !mainWin.isDestroyed()) {
            mainWin.setTitle(tShared(getAppLocale(), 'common:appName'))
          }
        },
        onUpdateTraySummary: (summary) => trayHandle?.updateSummary(summary),
        ipcMain,
        appVersion: APP_VERSION,
        storagePaths,
        guard,
        profileManager,
        writeGateBridge,
        quoteSessionClient,
        quoteService,
        getIntelService,
        getSymbolCatalystService,
        getOcrService,
        getMcpService,
        getEmergencyKitService,
        getSyncRuntime,
        getBrokerSyncService,
        getBrokerLiveHubService,
        getBackupDrillService,
        getAppUpdaterService,
        runtimeTelemetryHub,
        uiControlBridge,
        safeStorage,
        aiProviderSession: aiProviderElectronSession,
        proxyConfigStore,
        notifier,
        scheduler,
        dialogs: {
          showOpenDialog: async (opts) => {
            const res = mainWin
              ? await dialog.showOpenDialog(mainWin, {
                  title: opts.title,
                  defaultPath: opts.defaultPath,
                  filters: opts.filters,
                  properties: ['openFile']
                })
              : await dialog.showOpenDialog({
                  title: opts.title,
                  defaultPath: opts.defaultPath,
                  filters: opts.filters,
                  properties: ['openFile']
                })
            return { canceled: res.canceled, filePaths: res.filePaths }
          },
          showOpenDirectoryDialog: async (opts) => {
            const res = mainWin
              ? await dialog.showOpenDialog(mainWin, {
                  title: opts.title,
                  defaultPath: opts.defaultPath,
                  properties: ['openDirectory', 'createDirectory']
                })
              : await dialog.showOpenDialog({
                  title: opts.title,
                  defaultPath: opts.defaultPath,
                  properties: ['openDirectory', 'createDirectory']
                })
            return { canceled: res.canceled, filePaths: res.filePaths }
          },
          showSaveDialog: async (opts) => {
            const res = mainWin
              ? await dialog.showSaveDialog(mainWin, {
                  title: opts.title,
                  defaultPath: opts.defaultPath,
                  filters: opts.filters
                })
              : await dialog.showSaveDialog({
                  title: opts.title,
                  defaultPath: opts.defaultPath,
                  filters: opts.filters
                })
            return { canceled: res.canceled, filePath: res.filePath }
          }
        },
        windowControls: {
          minimize: () => mainWin?.minimize(),
          toggleMaximize: () => {
            if (!mainWin) return false
            if (mainWin.isMaximized()) {
              mainWin.unmaximize()
              return false
            }
            mainWin.maximize()
            return true
          },
          close: () => mainWin?.close(),
          isMaximized: () => Boolean(mainWin?.isMaximized())
        },
        openPathInOsExplorer: (dirPath) => shell.openPath(dirPath),
        openExternalUrl: (url) => shell.openExternal(url),
        broadcaster,
        onSafeLog: safeLog
      })

      // 9a. Apply fast synchronous persisted settings + fail-closed startup proxy BEFORE creating mainWin
      //     so theme, privacyBlur & proxy isolation take effect before the very first renderer frame/IPC.
      const initialSettings =
        openRes.health.state === 'healthy' ? readCurrentSettings() : DEFAULT_APP_SETTINGS
      if (openRes.health.state === 'healthy') {
        if (initialSettings.privacyBlurDefault) {
          guard.setPrivacyBlur(true)
        }
        scheduler.updateQuoteInterval(initialSettings.quoteRefreshIntervalMinutes)
        const repos = ipcRuntime.getRepositories()
        if (repos) {
          repos.obligations.ensureMonthlyInstances(todayIso)
        }
        // Round 6 one-time migration cleanup: purge retired social provider key preference only
        ipcRuntime.getRound5Runtime().cleanupLegacySocialKeys()

        const proxyStoreRes = await proxyConfigStore.applyAll(initialSettings.proxy)
        const quoteProxyRes = await Promise.allSettled([
          quoteSessionClient!.applyProxyConfig(initialSettings.proxy)
        ])
        const failedProxyTargets: string[] = [...proxyStoreRes.failedTargets]
        if (quoteProxyRes[0].status === 'rejected') {
          failedProxyTargets.push('quote')
        }
        if (failedProxyTargets.length > 0) {
          // P1 fail-closed: NEVER leave mixed proxy state across sessions on startup!
          safeLog('initial_proxy_apply_failed_closed', failedProxyTargets.join(','))
          proxyConfigStore.markOutageBlocked(true)
          const failClosedProxy = { mode: 'custom', protocol: 'http', host: '', port: 0 } as const
          await Promise.allSettled([
            quoteSessionClient.applyProxyConfig(failClosedProxy),
            proxyConfigStore.applyAll(failClosedProxy)
          ])
          proxyConfigStore.markOutageBlocked(true)
          ;(
            ipcRuntime as unknown as { markProxyOutageBlocked?: (reason?: string) => void } | null
          )?.markProxyOutageBlocked?.(failedProxyTargets.join(','))
        }
      }

      // 9b. Create mainWin and assign BEFORE calling loadMainWindowContent so
      //     `SecurityGuard.getTrustedMainFrame()` always sees the bound mainWin immediately.
      mainWin = createWindowInstance(initialSettings.theme)
      mainWin.webContents.on('render-process-gone', (_event, details) => {
        safeLog('renderer_process_gone', details.reason)
        runtimeTelemetryHub.emit({
          kind: 'renderer_process_gone',
          severity: 'critical',
          code: `RENDERER_${details.reason}`,
          source: 'renderer'
        })
      })
      mainWin.webContents.on('console-message', (_event, level) => {
        if (level >= 3) {
          runtimeTelemetryHub.emit({
            kind: 'renderer_console_error',
            severity: 'error',
            code: 'RENDERER_CONSOLE_ERROR',
            source: 'renderer'
          })
        }
      })
      // Gently trim idle renderer & SQLite memory when minimized/hidden to Windows system tray
      mainWin.on('hide', () => {
        try {
          const currentEngine = profileManager?.getCurrentEngine()
          if (currentEngine && currentEngine.isOpen()) {
            currentEngine.exec('PRAGMA shrink_memory;')
          }
          ipcRuntime?.trimIdleMemory()
        } catch {
          // Best-effort memory release only
        }
        try {
          if (mainWin && !mainWin.isDestroyed()) {
            void mainWin.webContents.session?.clearCache?.().catch(() => undefined)
          }
        } catch {
          // Best-effort renderer cache trim only
        }
      })
      void loadMainWindowContent(mainWin, {
        isPackaged: app.isPackaged,
        devOrigin,
        rendererHtmlPath
      })

      // Standard macOS application menu (Cmd+, Settings, Cmd+Q Quit, Cmd+W Close) — no-op on Windows
      installMacApplicationMenu({
        onOpenSettings: () => {
          showAndFocusMainWindow()
          if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading()) {
            broadcaster.sendTrayAction?.('open_settings')
          }
        },
        onTogglePrivacy: () => {
          if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading()) {
            broadcaster.sendTrayAction?.('toggle_privacy')
          } else if (!guard.isLocked()) {
            guard.setPrivacyBlur(!guard.isPrivacyBlurred())
          }
        },
        onRefreshQuotes: () => {
          if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading()) {
            broadcaster.sendTrayAction?.('refresh_quotes')
          }
        },
        onRequestQuit: () => {
          isQuitting = true
          app.quit()
        }
      })

      // Only warm McpService on startup if the user explicitly enabled MCP in mcp-config.json
      try {
        const mcpCfgPath = path.join(storagePaths.securityDir, 'mcp-config.json')
        if (fs.existsSync(mcpCfgPath)) {
          const parsedMcp = JSON.parse(fs.readFileSync(mcpCfgPath, 'utf8')) as { enabled?: boolean }
          if (parsedMcp?.enabled === true) {
            void getMcpService().catch(() => undefined)
          }
        }
      } catch {
        // Non-fatal: MCP stays lazy
      }

      // 10. System Tray & Power/Idle Auto-Lock
      const isRendererReadyForTrayAction = (): boolean =>
        Boolean(mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading())

      trayHandle = createAppTray({
        iconPath,
        guard,
        onShowWindow: () => showAndFocusMainWindow(),
        onTogglePrivacy: () => {
          if (isRendererReadyForTrayAction()) {
            broadcaster.sendTrayAction?.('toggle_privacy')
          } else if (!guard.isLocked()) {
            guard.setPrivacyBlur(!guard.isPrivacyBlurred())
          }
        },
        onRefreshQuotes: () => {
          if (isRendererReadyForTrayAction()) {
            broadcaster.sendTrayAction?.('refresh_quotes')
            return
          }
          void ipcRuntime?.refreshQuotesAndEvaluateAlerts().catch(() => {
            safeLog('tray_quote_refresh_failed', 'QUOTE_ERR')
          })
        },
        onQuickRecord: () => {
          showAndFocusMainWindow()
          if (isRendererReadyForTrayAction()) {
            broadcaster.sendTrayAction?.('quick_record')
          }
        },
        onLockApp: () => {
          if (isRendererReadyForTrayAction()) {
            broadcaster.sendTrayAction?.('lock_app')
          }
        },
        onRequestQuit: () => {
          isQuitting = true
          app.quit()
        }
      })

      const abortSensitiveTasksOnLock = (): void => {
        mcpService?.invalidateTokensOnContextChange('lock')
        intelService?.abortAllInFlight()
        symbolCatalystService?.abortAllInFlight()
        syncRuntime?.onDeviceLockedOrSleep()
        brokerSyncService?.abortAllInFlight()
        brokerSyncService?.invalidatePreviews()
        brokerLiveHubService?.abortAllInFlight()
        brokerLiveHubService?.revokeAllPendingApprovals('device_lock')
        // AI Redline #5 (Review Focus #5): IMMEDIATELY abort active AI & OCR requests on device lock!
        ipcRuntime?.getLocalAgentService().cancelRun()
        ;(ocrService as { abortAllInFlight?: () => void } | null)?.abortAllInFlight?.()
      }

      guard.onLockStateChanged((status) => {
        if (status.isLocked) {
          abortSensitiveTasksOnLock()
        }
      })

      disposePowerLock = wirePowerAndIdleLock({
        guard,
        mcpService,
        getMcpService: () => mcpService,
        onPowerLockOrSuspend: abortSensitiveTasksOnLock,
        getSettings: () => {
          const s = readCurrentSettings()
          return {
            lockOnSystemSleep: s.lockOnSystemSleep,
            autoLockIdleMinutes: s.autoLockIdleMinutes
          }
        },
        onSystemResume: () => {
          void scheduler?.runCatchUpScan()
        }
      })

      // 11. Ensure daily snapshot, defer heavy VACUUM INTO backup until after first paint & start scheduler.
      if (openRes.health.state === 'healthy') {
        // P0-01: Independent failure boundaries so snapshot, auto-backup & scheduler never block one another.
        try {
          // Invariant: Ensure today's daily portfolio snapshot exists on healthy startup
          await ensureDailyPortfolioSnapshot(new Date().toISOString())
        } catch {
          safeLog('startup_snapshot_phase_failed', 'ERR')
        }

        // Daily automatic VACUUM INTO snapshot deferred after first paint (or 1500ms fallback)
        try {
          let didScheduleStartupBackup = false
          const runDeferredStartupAutoBackup = (): void => {
            if (didScheduleStartupBackup || isQuitting) return
            didScheduleStartupBackup = true
            try {
              const currentEngine = profileManager?.getCurrentEngine()
              if (
                !currentEngine ||
                !currentEngine.isOpen() ||
                !profileManager ||
                profileManager.isDemoSandboxActive()
              ) {
                return
              }
              const activeProf = profileManager.getActiveProfile()
              const backupNow = new Date()
              const existingBackups = listBackups(storagePaths, activeProf).filter(
                (b) => b.category === 'auto'
              )
              const todayPrefix = getAutoBackupDayPrefix(backupNow)
              const todayTriggeredPrefix = `auto-daily-${todayPrefix.slice('auto-'.length)}`
              if (
                !existingBackups.some(
                  (b) =>
                    b.fileName.startsWith(todayPrefix) || b.fileName.startsWith(todayTriggeredPrefix)
                )
              ) {
                void guard
                  .runWrite(() =>
                    createTriggeredAutoBackup(currentEngine, storagePaths, 'daily', {
                      now: backupNow
                    })
                  )
                  .then(() => safeLog('startup_auto_backup_ok', activeProf))
                  .catch(() => safeLog('startup_auto_backup_failed', activeProf))
              }
            } catch {
              safeLog('startup_auto_backup_failed', 'ERR')
            }
          }
          if (mainWin && !mainWin.isDestroyed()) {
            mainWin.webContents.once('did-finish-load', () => {
              setTimeout(runDeferredStartupAutoBackup, 350)
            })
          }
          setTimeout(runDeferredStartupAutoBackup, 1500)
        } catch {
          safeLog('startup_auto_backup_schedule_failed', 'ERR')
        }
      }

      try {
        scheduler.start()
        if (openRes.health.state === 'healthy') {
          void scheduler.runCatchUpScan().catch(() => {
            safeLog('scheduler_catchup_failed', 'ERR')
          })
          // A15: Immediate background quote fetch on boot ONLY when existing holdings exist
          // (guarantees zero unsolicited network requests on empty fresh-install cold start!).
          setTimeout(() => {
            if (isQuitting || guard.isLocked()) return
            const repos = ipcRuntime?.getRepositories()
            if (!repos) return
            const activeAssets = repos.portfolio.listAssets({ includeArchived: false })
            if (activeAssets.length > 0) {
              void ipcRuntime?.refreshQuotesAndEvaluateAlerts().catch(() => {
                safeLog('startup_quote_refresh_failed', 'QUOTE_ERR')
              })
            }
          }, 800)
        }
      } catch {
        safeLog('scheduler_start_failed', 'ERR')
      }

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          mainWin = createWindowInstance()
          void loadMainWindowContent(mainWin, {
            isPackaged: app.isPackaged,
            devOrigin,
            rendererHtmlPath
          })
        } else {
          showAndFocusMainWindow()
        }
      })
    })

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin' && (isQuitting || !shouldKeepRunningInTray())) {
        isQuitting = true
        app.quit()
      }
    })
  }
}
