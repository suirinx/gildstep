import fs from 'node:fs'
import path from 'node:path'
import type { AppLocale } from '../../shared/i18n/types'
import {
  type DbHealthStatus,
  type ProfileId
} from '../../shared/types/domain'
import {
  DbEngineError,
  SqliteEngine,
  WriteGate,
  getProfileAutoBackupDir,
  getProfileDbPath,
  getProfileRestoreOpsRoot,
  getProfileStagingDir,
  getSqliteCompanionPaths,
  listExistingDbArtifacts,
  listRestoreOpDirsForDb,
  listRestoreOpDirsForProfile,
  type FolioStoragePaths,
  type WriteGateLike
} from './engine'
import {
  cleanupStaleStagingFiles,
  type RestoreFileRole
} from './backup'
import {
  openProfileDatabaseWithGuard,
  type GuardOpenResult,
  type OpenWithGuardOptions
} from './guard'

export {
  cleanupStaleStagingFiles,
  getProfileAutoBackupDir,
  getProfileDbPath,
  getProfileRestoreOpsRoot,
  getProfileStagingDir,
  getSqliteCompanionPaths,
  listExistingDbArtifacts,
  listRestoreOpDirsForDb,
  listRestoreOpDirsForProfile,
  type FolioStoragePaths
}

/**
 * Resolves the canonical Gildstep v1.0.0 directory layout under `%APPDATA%\Gildstep` (`userData`):
 * - `data/gildstep.db`
 * - `backups/auto/`
 * - `backups/pre-migration/`
 * - `backups/corrupted/`
 * - `security/`
 * - `logs/`
 * - `cache/market-cache.db`
 * - `trading/paper-execution.db`
 * Zero demo profile or demo database is ever created in production.
 */
export function resolveStoragePaths(userDataDir: string): FolioStoragePaths {
  const root = path.resolve(userDataDir)
  const dataDir = path.join(root, 'data')
  const backupsDir = path.join(root, 'backups')
  const cacheDir = path.join(root, 'cache')
  const tradingDir = path.join(root, 'trading')
  return {
    userDataDir: root,
    dataDir,
    realDbPath: path.join(dataDir, 'gildstep.db'),
    demoDbPath: path.join(dataDir, 'demo.db'),
    backupsDir,
    autoBackupsDir: path.join(backupsDir, 'auto'),
    demoBackupsDir: path.join(backupsDir, 'demo'),
    preMigrationBackupsDir: path.join(backupsDir, 'pre-migration'),
    corruptedBackupsDir: path.join(backupsDir, 'corrupted'),
    securityDir: path.join(root, 'security'),
    logsDir: path.join(root, 'logs'),
    cacheDir,
    marketCacheDbPath: path.join(cacheDir, 'market-cache.db'),
    tradingDir,
    paperTradingDbPath: path.join(tradingDir, 'paper-execution.db')
  }
}

export function ensureStorageDirectories(paths: FolioStoragePaths): void {
  const dirs = [
    paths.userDataDir,
    paths.dataDir,
    paths.backupsDir,
    paths.autoBackupsDir,
    paths.preMigrationBackupsDir,
    paths.corruptedBackupsDir,
    paths.securityDir,
    paths.logsDir,
    ...(paths.cacheDir ? [paths.cacheDir] : []),
    ...(paths.tradingDir ? [paths.tradingDir] : [])
  ]
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

export interface ResetDemoProfileOptions {
  locale?: AppLocale
  demoAnchorDate?: string
  probeFileAccess?: (filePath: string) => void
  swapFileMover?: (src: string, dest: string, role: RestoreFileRole | 'candidate') => void
}

/**
 * Manages clean switching and complete disk isolation between `real` (`data/gildstep.db`)
 * and `demo` (`data/demo.db`) profiles.
 */
export class ProfileManager {
  public readonly paths: FolioStoragePaths
  public readonly writeGate: WriteGateLike

  private activeProfile: ProfileId = 'real'
  private currentEngine: SqliteEngine | null = null
  private currentHealth: DbHealthStatus | null = null

  constructor(paths: FolioStoragePaths, writeGate: WriteGateLike = new WriteGate()) {
    this.paths = paths
    this.writeGate = writeGate
    ensureStorageDirectories(paths)
  }

  public getActiveProfile(): ProfileId {
    return this.activeProfile
  }

  public getCurrentEngine(): SqliteEngine | null {
    return this.currentEngine
  }

  public getCurrentHealth(): DbHealthStatus | null {
    return this.currentHealth
  }

  public openProfile(
    profile: ProfileId,
    options: Omit<OpenWithGuardOptions, 'writeGate' | 'initializeFresh'> & {
      demoAnchorDate?: string
      locale?: AppLocale
    } = {}
  ): GuardOpenResult {
    if (profile === 'demo') {
      throw new DbEngineError('DEMO_DISABLED', 'Demo ledger is disabled in Gildstep v1.0.0')
    }

    this.closeCurrentEngine()
    this.activeProfile = 'real'

    const res = openProfileDatabaseWithGuard(this.paths, 'real', {
      ...options,
      writeGate: this.writeGate
    })

    this.currentEngine = res.engine ?? null
    this.currentHealth = res.health
    return res
  }

  public switchProfile(
    profile: ProfileId,
    options?: Omit<OpenWithGuardOptions, 'writeGate' | 'initializeFresh'> & {
      demoAnchorDate?: string
      locale?: AppLocale
    }
  ): GuardOpenResult {
    return this.openProfile(profile, options)
  }

  /**
   * Lock-safe & rollback-safe Demo reset (Hardening:):
   * 1. Generates & verifies fresh `demo.db` in isolated `backups/demo/.staging/` FIRST.
   * 2. Independently probes ALL target Demo files (`demo.db`, `-wal`, `-shm`, `-journal`, op journals)
   *    for `EBUSY`/`EACCES` — if ANY file is locked, aborts with `DB_FILE_LOCKED` leaving Demo & Real 100% intact!
   * 3. Publishes fresh Demo DB through the per-op-journaled rollback-safe swap core (`data/.restore-ops/demo/<opId>/`).
   * Never touches `data/gildstep.db` or `backups/auto/`.
   */
  public resetDemoProfile(_options: ResetDemoProfileOptions = {}): GuardOpenResult {
    throw new DbEngineError('DEMO_DISABLED', 'Demo ledger is disabled in Gildstep v1.0.0')
  }

  /**
   * Replaces the currently held engine/health after an atomic restore completes.
   */
  public adoptRestoredEngine(
    profile: ProfileId,
    engine: SqliteEngine,
    health: DbHealthStatus
  ): void {
    if (this.currentEngine && this.currentEngine !== engine && this.currentEngine.isOpen()) {
      this.currentEngine.close()
    }
    this.activeProfile = profile
    this.currentEngine = engine
    this.currentHealth = health
  }

  public close(): void {
    this.closeCurrentEngine()
  }

  private closeCurrentEngine(): void {
    if (this.currentEngine) {
      try {
        this.currentEngine.close()
      } finally {
        this.currentEngine = null
      }
    }
  }
}
