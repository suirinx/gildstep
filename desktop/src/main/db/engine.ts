import fs from 'node:fs'
import path from 'node:path'
import {
  DatabaseSync,
  type SQLInputValue,
  type StatementResultingChanges,
  type StatementSync
} from 'node:sqlite'
import type { ProfileId, SqliteMaintenanceResult, WriteGateState } from '../../shared/types/domain'
import type { IpcErrorCode } from '../../shared/types/ipc'

export interface FolioStoragePaths {
  userDataDir: string
  dataDir: string
  realDbPath: string
  demoDbPath: string
  backupsDir: string
  autoBackupsDir: string
  demoBackupsDir: string
  preMigrationBackupsDir: string
  corruptedBackupsDir: string
  securityDir: string
  logsDir: string
  /** Independent rebuildable market cache directory (strictly outside data/ & backups/) */
  cacheDir?: string
  /** Independent rebuildable OHLCV & trading calendar SQLite cache file */
  marketCacheDbPath?: string
  /** Independent isolated paper trading & auto-execution directory (strictly outside data/ & backups/) */
  tradingDir?: string
  /** Isolated paper trading & execution audit SQLite file */
  paperTradingDbPath?: string
}

export interface SqliteCompanionPaths {
  main: string
  wal: string
  shm: string
  journal: string
}

export function getSqliteCompanionPaths(dbPath: string): SqliteCompanionPaths {
  return {
    main: dbPath,
    wal: `${dbPath}-wal`,
    shm: `${dbPath}-shm`,
    journal: `${dbPath}-journal`
  }
}

export function getProfileDbPath(paths: FolioStoragePaths, profile: ProfileId): string {
  return profile === 'demo' ? paths.demoDbPath : paths.realDbPath
}

export function getProfileAutoBackupDir(paths: FolioStoragePaths, profile: ProfileId): string {
  return profile === 'demo' ? paths.demoBackupsDir : paths.autoBackupsDir
}

export const RESTORE_OPS_ROOT_NAME = '.restore-ops' as const
export const RESTORE_OP_DIR_PREFIX = '.restore-op-' as const

export function getProfileStagingDir(paths: FolioStoragePaths, profile: ProfileId): string {
  return path.join(getProfileAutoBackupDir(paths, profile), '.staging')
}

export function getProfileRestoreOpsRoot(
  pathsOrDataDir: FolioStoragePaths | string,
  profile: ProfileId
): string {
  const dataDir = typeof pathsOrDataDir === 'string' ? pathsOrDataDir : pathsOrDataDir.dataDir
  return path.join(dataDir, RESTORE_OPS_ROOT_NAME, profile)
}

export function isValidRestoreOpId(opId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/.test(opId)
}

export function inferProfileFromDbPath(dbPath: string): ProfileId {
  return path.basename(dbPath).toLowerCase() === 'demo.db' ? 'demo' : 'real'
}

export function getRestoreMarkerPath(dbPath: string): string {
  return `${dbPath}.restore-in-progress`
}

export function getRestoreCandidatePath(dbPath: string): string {
  return `${dbPath}.restore-candidate`
}

/**
 * Lists per-operation restore directories strictly inside the profile-scoped root
 * (`data/.restore-ops/<profile>/`), guaranteeing complete isolation between `real` and `demo`
 * from the very first file created (Hardening:).
 */
export function listRestoreOpDirsForProfile(dataDir: string, profile: ProfileId): string[] {
  const profileOpsRoot = getProfileRestoreOpsRoot(dataDir, profile)
  if (!fs.existsSync(profileOpsRoot)) return []

  const matches: string[] = []
  for (const entry of fs.readdirSync(profileOpsRoot, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      matches.push(path.join(profileOpsRoot, entry.name))
    }
  }
  return matches.sort()
}

export function listRestoreOpDirsForDb(dbPath: string, profile?: ProfileId): string[] {
  const resolvedProfile = profile ?? inferProfileFromDbPath(dbPath)
  return listRestoreOpDirsForProfile(path.dirname(dbPath), resolvedProfile)
}

export function listExistingDbArtifacts(dbPath: string, profile?: ProfileId): string[] {
  const c = getSqliteCompanionPaths(dbPath)
  const candidates = [
    c.main,
    c.wal,
    c.shm,
    c.journal,
    getRestoreMarkerPath(dbPath),
    getRestoreCandidatePath(dbPath),
    ...listRestoreOpDirsForDb(dbPath, profile)
  ]
  return candidates.filter((filePath) => fs.existsSync(filePath))
}

export class DbEngineError extends Error {
  public readonly code: IpcErrorCode
  public readonly causeError?: unknown

  constructor(code: IpcErrorCode, message: string, causeError?: unknown) {
    super(`[${code}] ${message}`)
    this.name = 'DbEngineError'
    this.code = code
    this.causeError = causeError
  }
}

export interface WriteGateLike {
  getState(): WriteGateState
  enterDraining(): Promise<void>
  enterFrozenReadOnly(): void
  releaseToOpen(): void
}

/**
 * Coordinates global write admission and in-flight write draining for atomic restores
 * and corruption freeze protection (Spec V2.2 §5.2).
 */
export class WriteGate implements WriteGateLike {
  private state: WriteGateState = 'open'
  private inFlightWrites = 0
  private drainWaiters: Array<() => void> = []

  public getState(): WriteGateState {
    return this.state
  }

  public getInFlightCount(): number {
    return this.inFlightWrites
  }

  public acquireWriteLease(): () => void {
    if (this.state === 'draining') {
      throw new DbEngineError(
        'WRITE_GATE_DRAINING',
        'Write gate is draining for backup/restore; retry once complete'
      )
    }
    if (this.state === 'frozen_readonly') {
      throw new DbEngineError(
        'DB_READONLY_CORRUPTED',
        'Database write gate is frozen in read-only recovery mode'
      )
    }

    this.inFlightWrites += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.inFlightWrites = Math.max(0, this.inFlightWrites - 1)
      if (this.inFlightWrites === 0 && this.drainWaiters.length > 0) {
        const waiters = this.drainWaiters.splice(0, this.drainWaiters.length)
        for (const resolve of waiters) {
          resolve()
        }
      }
    }
  }

  public async runWrite<T>(fn: () => Promise<T> | T): Promise<T> {
    const release = this.acquireWriteLease()
    try {
      return await fn()
    } finally {
      release()
    }
  }

  public async enterDraining(): Promise<void> {
    this.state = 'draining'
    if (this.inFlightWrites === 0) {
      return
    }
    await new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve)
    })
  }

  public enterFrozenReadOnly(): void {
    this.state = 'frozen_readonly'
  }

  public releaseToOpen(): void {
    this.state = 'open'
  }
}

export interface StructuredErrorDetails {
  ioErrorCode: string | null
  sqliteErrCode: number | null
  message: string
}

export function extractErrorDetails(err: unknown): StructuredErrorDetails {
  if (!err || typeof err !== 'object') {
    return {
      ioErrorCode: null,
      sqliteErrCode: null,
      message: String(err)
    }
  }
  const e = err as {
    code?: unknown
    errcode?: unknown
    message?: unknown
    causeError?: unknown
  }
  let ioErrorCode = typeof e.code === 'string' ? e.code : null
  let sqliteErrCode = typeof e.errcode === 'number' ? e.errcode : null
  const message =
    typeof e.message === 'string'
      ? e.message
      : err instanceof Error
        ? err.message
        : String(err)

  if (e.causeError && (ioErrorCode === null || sqliteErrCode === null)) {
    const nested = extractErrorDetails(e.causeError)
    if (ioErrorCode === null) ioErrorCode = nested.ioErrorCode
    if (sqliteErrCode === null) sqliteErrCode = nested.sqliteErrCode
  }

  return { ioErrorCode, sqliteErrCode, message }
}

export function isFileLockError(err: unknown): boolean {
  if (err instanceof DbEngineError && err.code === 'DB_FILE_LOCKED') {
    return true
  }
  if (!err || typeof err !== 'object') return false
  const e = err as {
    code?: unknown
    errcode?: unknown
    errstr?: unknown
    message?: unknown
    causeError?: unknown
  }
  const code = typeof e.code === 'string' ? e.code.toUpperCase() : ''
  if (
    code === 'EBUSY' ||
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'EMFILE' ||
    code === 'ENFILE' ||
    code === 'EAGAIN' ||
    code === 'DB_FILE_LOCKED'
  ) {
    return true
  }
  // SQLite extended/primary lock codes: SQLITE_BUSY (5), SQLITE_LOCKED (6), SQLITE_BUSY_* (5 | (n<<8))
  if (typeof e.errcode === 'number') {
    const primary = e.errcode & 0xff
    if (primary === 5 || primary === 6) {
      return true
    }
  }
  if (e.causeError && isFileLockError(e.causeError)) {
    return true
  }
  const text = `${typeof e.errstr === 'string' ? e.errstr : ''} ${typeof e.message === 'string' ? e.message : ''}`
  return /\b(EBUSY|EACCES|EPERM|SQLITE_BUSY|SQLITE_LOCKED)\b|database is locked|database table is locked|resource busy or locked/i.test(
    text
  )
}

export function isCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { errcode?: unknown; errstr?: unknown; message?: unknown }
  if (typeof e.errcode === 'number') {
    const primary = e.errcode & 0xff
    // SQLITE_CORRUPT (11), SQLITE_NOTADB (26)
    if (primary === 11 || primary === 26) {
      return true
    }
  }
  const text = `${typeof e.errstr === 'string' ? e.errstr : ''} ${typeof e.message === 'string' ? e.message : ''}`
  return /database disk image is malformed|file is not a database|malformed|corrupt/i.test(text)
}

export function isNodeSqliteAvailable(ctor: unknown = DatabaseSync): boolean {
  return typeof ctor === 'function'
}

export interface SqliteOpenOptions {
  readOnly?: boolean
  timeoutMs?: number
  enableWal?: boolean
  databaseSyncCtor?: typeof DatabaseSync
}

export interface IntegrityCheckResult {
  ok: boolean
  messages: string[]
}

export interface ForeignKeyViolation {
  table: string
  rowid: number | bigint
  parent: string
  fkid: number
}

export interface ForeignKeyCheckResult {
  ok: boolean
  violations: ForeignKeyViolation[]
}

export interface WalCheckpointResult {
  busy: number
  log: number
  checkpointed: number
}

/**
 * Locked single-engine SQLite wrapper backed exclusively by Node built-in `node:sqlite` (`DatabaseSync`).
 * Single-engine production persistence only; no WASM fallback permitted (Spec V2.2 §2.2).
 */
export class SqliteEngine {
  public readonly dbPath: string
  public readonly readOnly: boolean
  public readonly engineKind = 'node:sqlite' as const

  private readonly db: DatabaseSync
  private frozenReadOnly = false
  private savepointCounter = 0

  constructor(dbPath: string, options: SqliteOpenOptions = {}) {
    const Ctor =
      'databaseSyncCtor' in options && options.databaseSyncCtor !== undefined
        ? options.databaseSyncCtor
        : DatabaseSync
    if (!isNodeSqliteAvailable(Ctor)) {
      throw new DbEngineError(
        'DB_ENGINE_UNAVAILABLE',
        'Built-in node:sqlite DatabaseSync is unavailable in this runtime; refusing unsafe fallback'
      )
    }

    this.dbPath = dbPath
    this.readOnly = options.readOnly ?? false
    const timeoutMs = options.timeoutMs ?? 5000

    if (!this.readOnly && dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    }

    let openedDb: DatabaseSync | null = null
    try {
      openedDb = new Ctor(dbPath, {
        readOnly: this.readOnly,
        timeout: timeoutMs,
        enableForeignKeyConstraints: true
      })

      if (!this.readOnly) {
        openedDb.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(timeoutMs))};`)
        openedDb.exec('PRAGMA foreign_keys = ON;')

        const enableWal = options.enableWal ?? dbPath !== ':memory:'
        if (enableWal) {
          const jmRow = openedDb.prepare('PRAGMA journal_mode = WAL').get() as
            | { journal_mode?: string }
            | undefined
          const activeMode = jmRow?.journal_mode?.toLowerCase() ?? ''
          if (activeMode !== 'wal') {
            throw new DbEngineError(
              'IO_ERROR',
              `Failed to enable WAL journal mode (got "${activeMode}")`
            )
          }
        }
        openedDb.exec('PRAGMA synchronous = FULL;')
      }
      try {
        // Cap SQLite page cache (~16 MiB), keep temp tables in RAM, and bound WAL growth.
        openedDb.exec('PRAGMA cache_size = -16000;')
        openedDb.exec('PRAGMA temp_store = MEMORY;')
        if (!this.readOnly && dbPath !== ':memory:') {
          openedDb.exec('PRAGMA wal_autocheckpoint = 1000;')
          openedDb.exec('PRAGMA journal_size_limit = 8388608;')
        }
      } catch {
        // Non-fatal on restricted/mock connections
      }
      this.db = openedDb
    } catch (err) {
      try {
        if (openedDb && openedDb.isOpen) {
          openedDb.close()
        }
      } catch {
        // ignore close error on failed init
      }
      if (err instanceof DbEngineError) {
        throw err
      }
      if (isFileLockError(err)) {
        throw new DbEngineError(
          'DB_FILE_LOCKED',
          `Database file is locked or inaccessible: ${dbPath}`,
          err
        )
      }
      throw err
    }
  }

  public isOpen(): boolean {
    return this.db.isOpen
  }

  public isInTransaction(): boolean {
    return this.db.isTransaction
  }

  public isFrozenReadOnly(): boolean {
    return this.readOnly || this.frozenReadOnly
  }

  public freezeReadOnly(): void {
    this.frozenReadOnly = true
  }

  public getRawDatabase(): DatabaseSync {
    return this.db
  }

  private assertOpen(): void {
    if (!this.db.isOpen) {
      throw new DbEngineError('IO_ERROR', `Database connection is already closed: ${this.dbPath}`)
    }
  }

  private assertWritable(): void {
    this.assertOpen()
    if (this.readOnly || this.frozenReadOnly) {
      throw new DbEngineError(
        'DB_READONLY_CORRUPTED',
        `Write rejected: database connection is read-only/frozen (${this.dbPath})`
      )
    }
  }

  public exec(sql: string): void {
    this.assertOpen()
    // Block mutating DDL/DML and mutating PRAGMAs when read-only/frozen
    if (this.readOnly || this.frozenReadOnly) {
      const trimmed = sql.trim()
      const isReadOnlySelect = /^SELECT\b/i.test(trimmed)
      const isReadOnlyPragma = /^PRAGMA\s+[A-Za-z0-9_]+(?:\([^)]*\))?\s*;?$/i.test(trimmed)
      if (!isReadOnlySelect && !isReadOnlyPragma) {
        this.assertWritable()
      }
    }
    this.db.exec(sql)
  }

  public prepare(sql: string): StatementSync {
    this.assertOpen()
    return this.db.prepare(sql)
  }

  public get<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined {
    this.assertOpen()
    return this.db.prepare(sql).get(...params) as T | undefined
  }

  public all<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[] {
    this.assertOpen()
    return this.db.prepare(sql).all(...params) as T[]
  }

  public run(sql: string, ...params: SQLInputValue[]): StatementResultingChanges {
    this.assertWritable()
    return this.db.prepare(sql).run(...params)
  }

  public transaction<T>(
    fn: (engine: SqliteEngine) => T,
    mode: 'IMMEDIATE' | 'DEFERRED' | 'EXCLUSIVE' = 'IMMEDIATE'
  ): T {
    this.assertWritable()

    if (this.db.isTransaction) {
      const spName = `fv_sp_${++this.savepointCounter}`
      this.db.exec(`SAVEPOINT ${spName}`)
      try {
        const result = fn(this)
        this.db.exec(`RELEASE SAVEPOINT ${spName}`)
        return result
      } catch (err) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`)
          this.db.exec(`RELEASE SAVEPOINT ${spName}`)
        } catch {
          // ignore secondary rollback failure
        }
        throw err
      }
    }

    this.db.exec(`BEGIN ${mode}`)
    try {
      const result = fn(this)
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      try {
        if (this.db.isTransaction) {
          this.db.exec('ROLLBACK')
        }
      } catch {
        // ignore secondary rollback failure
      }
      throw err
    }
  }

  public pragmaIntegrityCheck(): IntegrityCheckResult {
    this.assertOpen()
    const rows = this.db.prepare('PRAGMA integrity_check').all() as Array<{
      integrity_check?: string
    }>
    const messages = rows
      .map((r) => (typeof r.integrity_check === 'string' ? r.integrity_check : String(r)))
      .filter((m) => m.length > 0)
    const ok = messages.length === 1 && messages[0].toLowerCase() === 'ok'
    return { ok, messages }
  }

  public pragmaForeignKeyCheck(): ForeignKeyCheckResult {
    this.assertOpen()
    const rows = this.db.prepare('PRAGMA foreign_key_check').all() as unknown as ForeignKeyViolation[]
    return {
      ok: rows.length === 0,
      violations: rows
    }
  }

  /**
   * Produces a consistent standalone single-file SQLite snapshot including uncheckpointed WAL frames.
   */
  public vacuumInto(destinationPath: string): void {
    this.assertOpen()
    const resolvedDest = path.resolve(destinationPath)
    fs.mkdirSync(path.dirname(resolvedDest), { recursive: true })
    if (fs.existsSync(resolvedDest)) {
      throw new DbEngineError(
        'IO_ERROR',
        `VACUUM INTO target already exists: ${resolvedDest}`
      )
    }
    const escaped = resolvedDest.replace(/'/g, "''")
    this.db.exec(`VACUUM INTO '${escaped}'`)
  }

  public checkpoint(
    mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE'
  ): WalCheckpointResult {
    this.assertWritable()
    const row = this.db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined
    return {
      busy: row?.busy ?? 0,
      log: row?.log ?? 0,
      checkpointed: row?.checkpointed ?? 0
    }
  }

  public runMaintenance(options?: { now?: Date }): SqliteMaintenanceResult {
    return runSqliteMaintenance(this, options)
  }

  public close(): void {
    if (this.db.isOpen) {
      if (!this.readOnly && !this.frozenReadOnly && this.dbPath !== ':memory:') {
        try {
          this.db.exec('PRAGMA optimize;')
        } catch {
          // Best-effort planner statistics refresh before close
        }
        try {
          this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
        } catch {
          // Best-effort WAL truncate before close; never block handle cleanup
        }
      }
      this.db.close()
    }
  }
}

function measureSqliteFootprintBytes(dbPath: string): number {
  if (!dbPath || dbPath === ':memory:') return 0
  const companions = getSqliteCompanionPaths(dbPath)
  let total = 0
  for (const filePath of [companions.main, companions.wal, companions.shm, companions.journal]) {
    try {
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath)
        if (stat.isFile()) {
          total += stat.size
        }
      }
    } catch {
      // Ignore transient companion disappearance during WAL truncation
    }
  }
  return total
}

/**
 * Executes a safe SQLite maintenance pass on the active writable profile DB:
 * 1. `PRAGMA integrity_check` (fail-closed: refuses VACUUM if DB is already unhealthy!)
 * 2. `PRAGMA wal_checkpoint(TRUNCATE)`
 * 3. `PRAGMA optimize`
 * 4. `VACUUM` + post-VACUUM `PRAGMA wal_checkpoint(TRUNCATE)` + final `PRAGMA integrity_check`
 * Returns exact before/after footprint bytes, reclaimed bytes, duration, and integrity verdict.
 */
export function runSqliteMaintenance(
  engine: SqliteEngine,
  options?: { now?: Date }
): SqliteMaintenanceResult {
  const startedAt = Date.now()
  const ranAt = (options?.now ?? new Date()).toISOString()

  if (!engine.isOpen()) {
    throw new DbEngineError('IO_ERROR', `Database connection is closed: ${engine.dbPath}`)
  }
  if (engine.isFrozenReadOnly()) {
    throw new DbEngineError(
      'DB_READONLY_CORRUPTED',
      `SQLite maintenance rejected: database connection is read-only/frozen (${engine.dbPath})`
    )
  }
  if (engine.isInTransaction()) {
    throw new DbEngineError(
      'CONFLICT',
      'Cannot execute SQLite maintenance (VACUUM) while an active transaction is open'
    )
  }

  const dbBytesBefore = measureSqliteFootprintBytes(engine.dbPath)
  const preIntegrity = engine.pragmaIntegrityCheck()
  if (!preIntegrity.ok) {
    const dbBytesAfter = measureSqliteFootprintBytes(engine.dbPath)
    return {
      ok: false,
      integrityCheck: preIntegrity.messages.join('; ') || 'failed',
      integrityMessages: preIntegrity.messages,
      walCheckpoint: { busy: 0, log: 0, checkpointed: 0 },
      dbBytesBefore,
      dbBytesAfter,
      reclaimedBytes: Math.max(0, dbBytesBefore - dbBytesAfter),
      durationMs: Math.max(0, Date.now() - startedAt),
      ranAt
    }
  }

  const isFileBacked = engine.dbPath !== ':memory:'
  const walCheckpoint = isFileBacked
    ? engine.checkpoint('TRUNCATE')
    : { busy: 0, log: 0, checkpointed: 0 }

  engine.exec('PRAGMA optimize;')
  engine.exec('VACUUM;')

  if (isFileBacked) {
    // VACUUM writes compacted pages via WAL when WAL mode is active; truncate WAL cleanly.
    engine.checkpoint('TRUNCATE')
  }

  const postIntegrity = engine.pragmaIntegrityCheck()
  const dbBytesAfter = measureSqliteFootprintBytes(engine.dbPath)
  const reclaimedBytes = Math.max(0, dbBytesBefore - dbBytesAfter)

  return {
    ok: postIntegrity.ok,
    integrityCheck: postIntegrity.ok ? 'ok' : postIntegrity.messages.join('; ') || 'failed',
    integrityMessages: postIntegrity.messages,
    walCheckpoint,
    dbBytesBefore,
    dbBytesAfter,
    reclaimedBytes,
    durationMs: Math.max(0, Date.now() - startedAt),
    ranAt
  }
}

export function formatBackupTimestamp(date: Date = new Date()): string {
  const pad2 = (n: number): string => String(n).padStart(2, '0')
  const y = date.getUTCFullYear()
  const mo = pad2(date.getUTCMonth() + 1)
  const d = pad2(date.getUTCDate())
  const h = pad2(date.getUTCHours())
  const mi = pad2(date.getUTCMinutes())
  const s = pad2(date.getUTCSeconds())
  return `${y}${mo}${d}-${h}${mi}${s}`
}

/**
 * Returns the canonical UTC day prefix (`auto-YYYYMMDD-`) shared between
 * `createVerifiedBackup` (`formatBackupTimestamp`) and startup auto-backup deduplication.
 */
export function getAutoBackupDayPrefix(date: Date = new Date()): string {
  return `auto-${formatBackupTimestamp(date).slice(0, 8)}-`
}

export interface DailySnapshotFreshnessResult {
  hasLedgerEvents: boolean
  needsSnapshot: boolean
  existingCleanCount: number
  latestValuationAsOf: string | null
}

/**
 * Queries `portfolio_snapshots` using canonical schema column `valuation_as_of`
 * (and `base_currency` when available) to decide whether today's snapshot is missing,
 * dirty, or predates newer cached quotes/FX rates.
 */
export function inspectDailyPortfolioSnapshotFreshness(
  engine: SqliteEngine,
  snapshotDate: string,
  baseCurrency?: string | null
): DailySnapshotFreshnessResult {
  const hasEvents = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')
  if (!hasEvents || hasEvents.cnt === 0) {
    return {
      hasLedgerEvents: false,
      needsSnapshot: false,
      existingCleanCount: 0,
      latestValuationAsOf: null
    }
  }

  let resolvedBaseCurrency =
    typeof baseCurrency === 'string' && baseCurrency.trim().length > 0 ? baseCurrency.trim() : null
  if (!resolvedBaseCurrency) {
    const metaRow = engine.get<{ value_json: string }>(
      "SELECT value_json FROM app_meta WHERE key = 'base_currency'"
    )
    if (metaRow?.value_json) {
      try {
        const parsed = JSON.parse(metaRow.value_json) as unknown
        if (typeof parsed === 'string' && parsed.trim().length > 0) {
          resolvedBaseCurrency = parsed.trim()
        }
      } catch {
        // fallback to unfiltered query below
      }
    }
  }

  const existingClean = resolvedBaseCurrency
    ? engine.get<{ cnt: number; max_valuation_as_of: string | null }>(
        `SELECT COUNT(*) AS cnt, MAX(valuation_as_of) AS max_valuation_as_of
         FROM portfolio_snapshots
         WHERE snapshot_date = ?
           AND scope = 'net_worth'
           AND group_scope_key = 'ALL'
           AND base_currency = ?
           AND recalc_dirty = 0`,
        snapshotDate,
        resolvedBaseCurrency
      )
    : engine.get<{ cnt: number; max_valuation_as_of: string | null }>(
        `SELECT COUNT(*) AS cnt, MAX(valuation_as_of) AS max_valuation_as_of
         FROM portfolio_snapshots
         WHERE snapshot_date = ?
           AND scope = 'net_worth'
           AND group_scope_key = 'ALL'
           AND recalc_dirty = 0`,
        snapshotDate
      )

  if (existingClean && existingClean.cnt > 0 && existingClean.max_valuation_as_of) {
    const latestQuote = engine.get<{ latest_at: string | null }>(
      'SELECT MAX(fetched_at) AS latest_at FROM quotes_cache'
    )
    const latestFx = engine.get<{ latest_at: string | null }>(
      'SELECT MAX(fetched_at) AS latest_at FROM fx_rates'
    )
    const quoteNewer =
      Boolean(latestQuote?.latest_at) &&
      latestQuote!.latest_at! > existingClean.max_valuation_as_of
    const fxNewer =
      Boolean(latestFx?.latest_at) &&
      latestFx!.latest_at! > existingClean.max_valuation_as_of
    return {
      hasLedgerEvents: true,
      needsSnapshot: quoteNewer || fxNewer,
      existingCleanCount: existingClean.cnt,
      latestValuationAsOf: existingClean.max_valuation_as_of
    }
  }

  return {
    hasLedgerEvents: true,
    needsSnapshot: true,
    existingCleanCount: existingClean?.cnt ?? 0,
    latestValuationAsOf: existingClean?.max_valuation_as_of ?? null
  }
}
