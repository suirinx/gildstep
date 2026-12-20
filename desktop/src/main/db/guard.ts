import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  CURRENT_SCHEMA_VERSION,
  type CurrencyCode,
  type DbHealthStatus,
  type ProfileId
} from '../../shared/types/domain'
import type { IpcErrorCode } from '../../shared/types/ipc'
import {
  APP_ID,
  META_KEYS,
  SCHEMA_V1_TABLES,
  SCHEMA_V3_TABLES,
  SCHEMA_V4_TABLES,
  SCHEMA_V5_TABLES,
  SCHEMA_V6_TABLES,
  SCHEMA_V7_TABLES,
  SCHEMA_V8_TABLES,
  SCHEMA_V9_TABLES,
  SCHEMA_V10_TABLES,
  SCHEMA_V11_TABLES
} from './schema'
import {
  DbEngineError,
  SqliteEngine,
  getProfileDbPath,
  getRestoreCandidatePath,
  getRestoreMarkerPath,
  getSqliteCompanionPaths,
  isCorruptionError,
  isFileLockError,
  isNodeSqliteAvailable,
  listExistingDbArtifacts,
  listRestoreOpDirsForProfile,
  type FolioStoragePaths,
  type WriteGateLike
} from './engine'
import {
  cleanupStaleStagingFiles,
  executeIdempotentRollbackFromOld,
  hasSqliteMagicHeader,
  quarantineDatabaseFiles,
  readRestoreOpJournalStrict,
  verifyCandidateDatabase,
  verifyRestoreOpDirContainment,
  writeRestoreJournalAtomically
} from './backup'
import {
  getProfilePreMigrationDir,
  initializeFreshDatabase,
  runMigrationsIfNeededSync
} from './migrations'

export interface StartupStorageTraceReport {
  hasAnyLedgerTraces: boolean
  knownArtifacts: string[]
  unrecognizedFiles: string[]
  traces: string[]
  /** True when ANY trace exists without a verified healthy main DB (blocks first-run onboarding). */
  requiresRecovery: boolean
  /** Strictly true ONLY on a genuinely blank installation with ZERO ledger/WAL/SHM/op-log/stray files. */
  canEnterFirstRunOnboarding: boolean
}

const KNOWN_MAIN_ARTIFACT_NAMES = (dbPath: string): ReadonlySet<string> => {
  const base = path.basename(dbPath).toLowerCase()
  return new Set([
    base,
    `${base}-wal`,
    `${base}-shm`,
    `${base}-journal`,
    `${base}.restore-in-progress`,
    `${base}.restore-candidate`
  ])
}

/**
 * Lists any unrecognized ledger/database or stray files inside `data/` that do not belong
 * to the canonical `gildstep.db*` artifact set (e.g., renamed DBs, orphaned `.sqlite`/`.db-wal` files).
 */
export function listUnrecognizedDataDirArtifacts(dataDir: string, mainDbPath: string): string[] {
  if (!fs.existsSync(dataDir)) return []
  const knownNames = KNOWN_MAIN_ARTIFACT_NAMES(mainDbPath)
  const unrecognized: string[] = []
  for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
    const lower = entry.name.toLowerCase()
    if (lower === '.restore-ops' && entry.isDirectory()) {
      continue
    }
    // Isolated v1.4 ephemeral demo sandbox files must never trigger real-ledger corruption recovery
    if (
      lower === 'gildstep-demo.sqlite' ||
      lower === 'gildstep-demo.sqlite-wal' ||
      lower === 'gildstep-demo.sqlite-shm' ||
      lower === 'gildstep-demo.sqlite-journal'
    ) {
      continue
    }
    if (knownNames.has(lower)) {
      continue
    }
    if (entry.isFile() || entry.isSymbolicLink()) {
      unrecognized.push(path.join(dataDir, entry.name))
    }
  }
  return unrecognized.sort()
}

/**
 * Inspects `data/` before opening SQLite or deciding whether first-run 3-step onboarding is permitted.
 * Review Focus #1: If ANY of main DB, `-wal`, `-shm`, `-journal`, recovery op log, or unrecognized
 * ledger file exists on disk, first-run onboarding is strictly FORBIDDEN.
 */
export function detectStartupStorageTraces(paths: FolioStoragePaths): StartupStorageTraceReport {
  const knownArtifacts = listExistingDbArtifacts(paths.realDbPath, 'real')
  const unrecognizedFiles = listUnrecognizedDataDirArtifacts(paths.dataDir, paths.realDbPath)
  const traces = [...knownArtifacts, ...unrecognizedFiles]
  const hasAnyLedgerTraces = traces.length > 0
  const mainExists = fs.existsSync(paths.realDbPath)
  const hasRestoreOpResidue =
    listRestoreOpDirsForProfile(paths.dataDir, 'real').length > 0 ||
    fs.existsSync(getRestoreMarkerPath(paths.realDbPath)) ||
    fs.existsSync(getRestoreCandidatePath(paths.realDbPath))
  const requiresRecovery =
    hasAnyLedgerTraces && (!mainExists || unrecognizedFiles.length > 0 || hasRestoreOpResidue)

  return {
    hasAnyLedgerTraces,
    knownArtifacts,
    unrecognizedFiles,
    traces,
    requiresRecovery,
    canEnterFirstRunOnboarding: !hasAnyLedgerTraces
  }
}

export interface GuardDiagnostics {
  mode:
    | 'fresh_init'
    | 'existing_healthy'
    | 'file_locked'
    | 'schema_too_new'
    | 'corrupted_readonly'
    | 'engine_unavailable'
  checkedFiles: string[]
  errors: string[]
  quarantinedFiles: string[]
  recoveredRestoreOpId?: string | null
}

export interface GuardOpenResult {
  health: DbHealthStatus
  engine?: SqliteEngine
  initializedFresh: boolean
  diagnostics: GuardDiagnostics
}

export interface OpenWithGuardOptions {
  writeGate?: WriteGateLike
  expectedSchemaVersion?: number
  baseCurrency?: CurrencyCode
  now?: Date
  databaseSyncCtor?: typeof DatabaseSync
  probeFileAccess?: (filePath: string) => void
  /** Optional reader override for `journal.json` (enables deterministic EACCES/EBUSY testing). */
  readJournalFile?: (filePath: string) => string
  initializeFresh?: (engine: SqliteEngine) => void
}

function defaultProbeFileAccess(filePath: string): void {
  const lstat = fs.lstatSync(filePath)
  if (lstat.isDirectory() || lstat.isSymbolicLink()) {
    return
  }
  const fd = fs.openSync(filePath, 'r')
  fs.closeSync(fd)
}

function parseMetaJson(raw: string | undefined): unknown {
  if (raw === undefined) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

interface CopyDiagnosisOutcome {
  kind: 'healthy' | 'schema_too_new' | 'profile_mismatch' | 'corrupted' | 'file_locked'
  detectedSchemaVersion: number | null
  errors: string[]
}

/**
 * Copies the full `.db/-wal/-shm/-journal` file set into an isolated temp directory and
 * performs read-only SQLite diagnostics exclusively on the copy so original files remain
 * 100% byte-for-byte untouched prior to verification or quarantine (Spec V2.2 §5.2).
 *
 * Strictly checks `app_meta.profile === expectedProfile` (Invariant:) and preserves structured
 * `EBUSY`/`EACCES`/`SQLITE_BUSY` error codes across secondary candidate verification (Invariant:).
 */
function diagnoseDatabaseOnIsolatedCopy(
  dbPath: string,
  expectedProfile: ProfileId,
  expectedSchemaVersion: number,
  databaseSyncCtor: typeof DatabaseSync
): CopyDiagnosisOutcome {
  const diagDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-guard-diag-'))
  const companions = getSqliteCompanionPaths(dbPath)
  const copyMainPath = path.join(diagDir, path.basename(dbPath))

  try {
    for (const src of [companions.main, companions.wal, companions.shm, companions.journal]) {
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(diagDir, path.basename(src)))
      }
    }

    let ro: DatabaseSync | null = null
    try {
      ro = new databaseSyncCtor(copyMainPath, {
        readOnly: true,
        timeout: 1500,
        enableForeignKeyConstraints: true
      })

      const icRows = ro.prepare('PRAGMA integrity_check').all() as Array<{
        integrity_check?: string
      }>
      const icMsgs = icRows.map((r) => String(r.integrity_check ?? ''))
      if (!(icMsgs.length === 1 && icMsgs[0].toLowerCase() === 'ok')) {
        return {
          kind: 'corrupted',
          detectedSchemaVersion: null,
          errors: [`PRAGMA integrity_check failed: ${icMsgs.join('; ')}`]
        }
      }

      const tables = new Set(
        (
          ro
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
            .all() as Array<{ name: string }>
        ).map((r) => r.name)
      )
      if (!tables.has('app_meta')) {
        return {
          kind: 'corrupted',
          detectedSchemaVersion: null,
          errors: ['Database is missing required app_meta table']
        }
      }

      const metaRows = ro.prepare('SELECT key, value_json FROM app_meta').all() as Array<{
        key: string
        value_json: string
      }>
      const metaMap = new Map(metaRows.map((r) => [r.key, r.value_json]))
      const appId = parseMetaJson(metaMap.get(META_KEYS.APP_ID))
      const rawVersion = parseMetaJson(metaMap.get(META_KEYS.SCHEMA_VERSION))
      const rawProfile = parseMetaJson(metaMap.get(META_KEYS.PROFILE))
      const detectedSchemaVersion =
        typeof rawVersion === 'number' && Number.isInteger(rawVersion) ? rawVersion : null
      const detectedProfile = rawProfile === 'real' || rawProfile === 'demo' ? rawProfile : null

      if (appId !== APP_ID) {
        return {
          kind: 'corrupted',
          detectedSchemaVersion,
          errors: [`Unrecognized database app_id "${String(appId)}" (expected "${APP_ID}")`]
        }
      }

      if (detectedSchemaVersion === null || detectedSchemaVersion < 1) {
        return {
          kind: 'corrupted',
          detectedSchemaVersion,
          errors: [`Invalid schema_version "${String(rawVersion)}" in app_meta`]
        }
      }

      if (detectedSchemaVersion > expectedSchemaVersion) {
        return {
          kind: 'schema_too_new',
          detectedSchemaVersion,
          errors: [
            `Database schema version ${detectedSchemaVersion} is newer than supported version ${expectedSchemaVersion}`
          ]
        }
      }

      if (detectedProfile !== expectedProfile) {
        return {
          kind: 'profile_mismatch',
          detectedSchemaVersion,
          errors: [
            `Database profile "${String(rawProfile)}" at ${path.basename(dbPath)} does not match expected profile "${expectedProfile}"`
          ]
        }
      }

      const fkRows = ro.prepare('PRAGMA foreign_key_check').all()
      if (fkRows.length > 0) {
        return {
          kind: 'corrupted',
          detectedSchemaVersion,
          errors: [`PRAGMA foreign_key_check found ${fkRows.length} violation(s)`]
        }
      }

      const requiredTables =
        detectedSchemaVersion === expectedSchemaVersion || detectedSchemaVersion >= 11
          ? SCHEMA_V11_TABLES
          : detectedSchemaVersion >= 10
          ? SCHEMA_V10_TABLES
          : detectedSchemaVersion >= 9
          ? SCHEMA_V9_TABLES
          : detectedSchemaVersion >= 8
          ? SCHEMA_V8_TABLES
          : detectedSchemaVersion >= 7
          ? SCHEMA_V7_TABLES
          : detectedSchemaVersion >= 6
          ? SCHEMA_V6_TABLES
          : detectedSchemaVersion >= 5
            ? SCHEMA_V5_TABLES
            : detectedSchemaVersion >= 4
              ? SCHEMA_V4_TABLES
              : detectedSchemaVersion >= 3
                ? SCHEMA_V3_TABLES
                : SCHEMA_V1_TABLES
      const missingTables = requiredTables.filter((t) => !tables.has(t))
      if (missingTables.length > 0) {
        return {
          kind: 'corrupted',
          detectedSchemaVersion,
          errors: [`Missing required tables: ${missingTables.join(', ')}`]
        }
      }
    } finally {
      if (ro && ro.isOpen) {
        ro.close()
      }
    }

    const verify = verifyCandidateDatabase(copyMainPath, {
      maxSchemaVersion: expectedSchemaVersion,
      expectedProfile,
      databaseSyncCtor
    })
    if (!verify.ok) {
      if (
        verify.errorCode === 'DB_FILE_LOCKED' ||
        (verify.ioErrorCode !== null && isFileLockError({ code: verify.ioErrorCode })) ||
        (verify.sqliteErrCode !== null && isFileLockError({ errcode: verify.sqliteErrCode }))
      ) {
        return {
          kind: 'file_locked',
          detectedSchemaVersion: verify.schemaVersion,
          errors: verify.errors
        }
      }
      if (verify.errorCode === 'PROFILE_MISMATCH') {
        return {
          kind: 'profile_mismatch',
          detectedSchemaVersion: verify.schemaVersion,
          errors: verify.errors
        }
      }
      if (verify.errorCode === 'DB_SCHEMA_TOO_NEW') {
        return {
          kind: 'schema_too_new',
          detectedSchemaVersion: verify.schemaVersion,
          errors: verify.errors
        }
      }
      return {
        kind: 'corrupted',
        detectedSchemaVersion: verify.schemaVersion,
        errors: verify.errors
      }
    }

    return {
      kind: 'healthy',
      detectedSchemaVersion: verify.schemaVersion,
      errors: []
    }
  } catch (err) {
    if (isFileLockError(err)) {
      return {
        kind: 'file_locked',
        detectedSchemaVersion: null,
        errors: [err instanceof Error ? err.message : String(err)]
      }
    }
    return {
      kind: 'corrupted',
      detectedSchemaVersion: null,
      errors: [err instanceof Error ? err.message : String(err)]
    }
  } finally {
    try {
      fs.rmSync(diagDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function removeQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    }
  } catch {
    // ignore
  }
}

type OpJournalRecoveryOutcome =
  | { kind: 'none' }
  | { kind: 'recovered'; opId: string }
  | { kind: 'file_locked'; errors: string[] }
  | { kind: 'corrupted'; errors: string[] }

/**
 * Resolves an interrupted profile-scoped `.restore-ops/<profile>/<opId>/` journal on startup
 * (Hardening:):
 * - Scans ONLY `data/.restore-ops/<profile>/` (never touches the other profile!).
 * - `EACCES`/`EBUSY` reading `journal.json` -> returns `file_locked` (ZERO quarantine!).
 * - Invalid/tampered journal or symlink -> refuses to move ANY files and quarantines in-place!
 * - Idempotent rollback copies from immutable `old/` (safe across repeated crashes!) and ONLY
 *   deletes `opDir` AFTER verifying the complete old or new DB opens cleanly.
 */
function resolveInterruptedRestoreOpJournals(
  paths: FolioStoragePaths,
  dbPath: string,
  profile: ProfileId,
  expectedSchemaVersion: number,
  Ctor: typeof DatabaseSync,
  readJournalFile?: (filePath: string) => string
): OpJournalRecoveryOutcome {
  const opDirs = listRestoreOpDirsForProfile(paths.dataDir, profile)
  if (opDirs.length === 0) {
    return { kind: 'none' }
  }

  if (opDirs.length > 1) {
    return {
      kind: 'corrupted',
      errors: [
        `Found ${opDirs.length} overlapping incomplete restore operations for profile "${profile}"; refusing automatic recovery and quarantining all artifacts`
      ]
    }
  }

  const opDir = opDirs[0]
  const readRes = readRestoreOpJournalStrict(paths.dataDir, profile, opDir, readJournalFile)

  if (readRes.status === 'file_locked') {
    return {
      kind: 'file_locked',
      errors: [`Restore journal is locked or inaccessible (${path.basename(opDir)}): ${readRes.error}`]
    }
  }

  if (readRes.status === 'invalid') {
    return {
      kind: 'corrupted',
      errors: [`Tampered or invalid restore journal (${path.basename(opDir)}): ${readRes.error}`]
    }
  }

  if (readRes.status === 'missing') {
    // Crash occurred after creating profile-scoped opDir (and maybe staging candidate.db) BEFORE writing journal.json.
    // Only safe to discard if containment is valid, old/ has ZERO files, and live dbPath is verified healthy!
    const containment = verifyRestoreOpDirContainment(paths.dataDir, profile, opDir)
    const oldDir = path.join(opDir, 'old')
    const oldHasFiles = fs.existsSync(oldDir) && fs.readdirSync(oldDir).length > 0
    if (containment.ok && !oldHasFiles && fs.existsSync(dbPath) && hasSqliteMagicHeader(dbPath)) {
      const diag = diagnoseDatabaseOnIsolatedCopy(dbPath, profile, expectedSchemaVersion, Ctor)
      if (diag.kind === 'file_locked') {
        return { kind: 'file_locked', errors: diag.errors }
      }
      if (diag.kind === 'healthy') {
        removeQuietly(opDir)
        return { kind: 'recovered', opId: containment.opId }
      }
    }
    return {
      kind: 'corrupted',
      errors: [`Incomplete restore operation directory (${path.basename(opDir)}) missing journal.json`]
    }
  }

  const journal = readRes.journal
  const journalPath = path.join(opDir, 'journal.json')

  try {
    if (
      journal.phase === 'staged' ||
      journal.phase === 'committed' ||
      journal.phase === 'rolled_back'
    ) {
      if (fs.existsSync(dbPath) && hasSqliteMagicHeader(dbPath)) {
        const diag = diagnoseDatabaseOnIsolatedCopy(dbPath, profile, expectedSchemaVersion, Ctor)
        if (diag.kind === 'file_locked') {
          return { kind: 'file_locked', errors: diag.errors }
        }
        if (diag.kind === 'healthy') {
          removeQuietly(opDir)
          return { kind: 'recovered', opId: journal.opId }
        }
      }
      return {
        kind: 'corrupted',
        errors: [`Interrupted restore journal (${journal.phase}) left database unverified`]
      }
    }

    if (journal.phase === 'publishing_candidate' || journal.phase === 'verifying_new') {
      // First check whether the published candidate DB is already complete and healthy!
      if (fs.existsSync(dbPath) && hasSqliteMagicHeader(dbPath)) {
        const newDiag = diagnoseDatabaseOnIsolatedCopy(dbPath, profile, expectedSchemaVersion, Ctor)
        if (newDiag.kind === 'file_locked') {
          return { kind: 'file_locked', errors: newDiag.errors }
        }
        if (newDiag.kind === 'healthy') {
          journal.phase = 'committed'
          writeRestoreJournalAtomically(journalPath, journal)
          removeQuietly(opDir)
          return { kind: 'recovered', opId: journal.opId }
        }
      }

      // Candidate incomplete -> idempotent rollback from immutable old/ and verify restored old DB!
      executeIdempotentRollbackFromOld({
        dataDir: paths.dataDir,
        profile,
        targetDbPath: dbPath,
        journal
      })
      if (fs.existsSync(dbPath) && hasSqliteMagicHeader(dbPath)) {
        const oldDiag = diagnoseDatabaseOnIsolatedCopy(dbPath, profile, expectedSchemaVersion, Ctor)
        if (oldDiag.kind === 'file_locked') {
          return { kind: 'file_locked', errors: oldDiag.errors }
        }
        if (oldDiag.kind === 'healthy') {
          journal.phase = 'rolled_back'
          writeRestoreJournalAtomically(journalPath, journal)
          removeQuietly(opDir)
          return { kind: 'recovered', opId: journal.opId }
        }
      }
      return {
        kind: 'corrupted',
        errors: ['Interrupted restore during candidate publish could not verify recovered database']
      }
    }

    // phase === 'moving_old' | 'rolling_back' -> idempotent rollback from immutable old/ & verify!
    executeIdempotentRollbackFromOld({
      dataDir: paths.dataDir,
      profile,
      targetDbPath: dbPath,
      journal
    })
    if (fs.existsSync(dbPath) && hasSqliteMagicHeader(dbPath)) {
      const oldDiag = diagnoseDatabaseOnIsolatedCopy(dbPath, profile, expectedSchemaVersion, Ctor)
      if (oldDiag.kind === 'file_locked') {
        return { kind: 'file_locked', errors: oldDiag.errors }
      }
      if (oldDiag.kind === 'healthy') {
        journal.phase = 'rolled_back'
        writeRestoreJournalAtomically(journalPath, journal)
        removeQuietly(opDir)
        return { kind: 'recovered', opId: journal.opId }
      }
    }

    return {
      kind: 'corrupted',
      errors: [
        `Interrupted restore (${journal.phase}) rollback failed verification; preserving op journal in quarantine`
      ]
    }
  } catch (err) {
    if (isFileLockError(err)) {
      return {
        kind: 'file_locked',
        errors: [err instanceof Error ? err.message : String(err)]
      }
    }
    return {
      kind: 'corrupted',
      errors: [err instanceof Error ? err.message : String(err)]
    }
  }
}

/**
 * Pre-init database opener and corruption guard (Spec V2.2 §5.2, Audit & R2 #01/#02/#03/#10).
 */
export function openProfileDatabaseWithGuard(
  paths: FolioStoragePaths,
  profile: ProfileId,
  options: OpenWithGuardOptions = {}
): GuardOpenResult {
  const expectedSchemaVersion = options.expectedSchemaVersion ?? CURRENT_SCHEMA_VERSION
  const dbPath = getProfileDbPath(paths, profile)
  const now = options.now ?? new Date()
  const Ctor =
    'databaseSyncCtor' in options && options.databaseSyncCtor !== undefined
      ? options.databaseSyncCtor
      : DatabaseSync
  const probeAccess = options.probeFileAccess ?? defaultProbeFileAccess

  // 0. Verify locked single SQLite engine (`node:sqlite`) is available
  if (!isNodeSqliteAvailable(Ctor)) {
    options.writeGate?.enterFrozenReadOnly()
    return {
      initializedFresh: false,
      health: {
        state: 'engine_unavailable',
        profile,
        dbPath,
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'frozen_readonly',
        errorCode: 'DB_ENGINE_UNAVAILABLE',
        message: 'Built-in node:sqlite engine is unavailable in this environment',
        detectedSchemaVersion: null,
        expectedSchemaVersion
      },
      diagnostics: {
        mode: 'engine_unavailable',
        checkedFiles: [],
        errors: ['node:sqlite DatabaseSync unavailable'],
        quarantinedFiles: []
      }
    }
  }

  const profileCorruptedDir =
    profile === 'demo'
      ? path.join(paths.demoBackupsDir, 'corrupted')
      : paths.corruptedBackupsDir

  fs.mkdirSync(paths.dataDir, { recursive: true })
  fs.mkdirSync(profileCorruptedDir, { recursive: true })

  // Invariant: Clean up stale plaintext staging residue in this profile's backup staging dir on startup
  cleanupStaleStagingFiles(paths, profile)

  // 1. Check existence of ANY SQLite artifact OR unrecognized ledger file for THIS profile
  //    (.db / -wal / -shm / -journal / markers / .restore-ops/<profile>/* / unrecognized files in data/)
  const existingArtifacts = listExistingDbArtifacts(dbPath, profile)
  const unrecognizedDataFiles =
    profile === 'real' ? listUnrecognizedDataDirArtifacts(paths.dataDir, dbPath) : []
  const allDetectedTraces = [...existingArtifacts, ...unrecognizedDataFiles]

  if (allDetectedTraces.length === 0) {
    try {
      const engine = new SqliteEngine(dbPath, { databaseSyncCtor: Ctor })
      try {
        if (options.initializeFresh) {
          options.initializeFresh(engine)
        } else {
          initializeFreshDatabase(engine, {
            profile,
            baseCurrency: options.baseCurrency ?? 'CNY',
            nowIso: now.toISOString()
          })
        }
      } catch (initErr) {
        engine.close()
        throw initErr
      }

      options.writeGate?.releaseToOpen()
      return {
        engine,
        initializedFresh: true,
        health: {
          state: 'healthy',
          profile,
          dbPath,
          engineKind: 'node:sqlite',
          quarantineDir: null,
          writeGate: 'open',
          errorCode: null,
          message: null,
          detectedSchemaVersion: expectedSchemaVersion,
          expectedSchemaVersion
        },
        diagnostics: {
          mode: 'fresh_init',
          checkedFiles: [],
          errors: [],
          quarantinedFiles: []
        }
      }
    } catch (err) {
      if (isFileLockError(err) || (err instanceof DbEngineError && err.code === 'DB_FILE_LOCKED')) {
        options.writeGate?.enterFrozenReadOnly()
        return {
          initializedFresh: false,
          health: {
            state: 'file_locked',
            profile,
            dbPath,
            engineKind: 'node:sqlite',
            quarantineDir: null,
            writeGate: 'frozen_readonly',
            errorCode: 'DB_FILE_LOCKED',
            message: err instanceof Error ? err.message : String(err),
            detectedSchemaVersion: null,
            expectedSchemaVersion
          },
          diagnostics: {
            mode: 'file_locked',
            checkedFiles: [],
            errors: [err instanceof Error ? err.message : String(err)],
            quarantinedFiles: []
          }
        }
      }
      throw err
    }
  }

  const failAsCorrupted = (
    errors: string[],
    detectedSchemaVersion: number | null,
    errorCode: IpcErrorCode = 'DB_READONLY_CORRUPTED'
  ): GuardOpenResult => {
    options.writeGate?.enterFrozenReadOnly()
    const quarantine = quarantineDatabaseFiles(dbPath, profileCorruptedDir, {
      prefix: 'corrupted',
      now,
      profile,
      extraFiles: unrecognizedDataFiles,
      diagnostics: {
        errorCode,
        profile,
        detectedSchemaVersion,
        expectedSchemaVersion,
        errors
      }
    })

    return {
      initializedFresh: false,
      health: {
        state: 'corrupted_readonly',
        profile,
        dbPath,
        engineKind: 'node:sqlite',
        quarantineDir: quarantine.quarantineDir,
        writeGate: 'frozen_readonly',
        errorCode,
        message: errors.join('; ') || 'Database failed integrity checks and was quarantined',
        detectedSchemaVersion,
        expectedSchemaVersion
      },
      diagnostics: {
        mode: 'corrupted_readonly',
        checkedFiles: allDetectedTraces,
        errors,
        quarantinedFiles: quarantine.copiedFiles
      }
    }
  }

  if (existingArtifacts.length === 0 && unrecognizedDataFiles.length > 0) {
    return failAsCorrupted(
      [
        `Detected unrecognized ledger file(s) in data directory (${unrecognizedDataFiles.map((f) => path.basename(f)).join(', ')}); refusing first-run onboarding and preserving original files in Read-Only Recovery`
      ],
      null
    )
  }

  const failAsFileLocked = (
    errors: string[],
    detectedSchemaVersion: number | null = null
  ): GuardOpenResult => {
    options.writeGate?.enterFrozenReadOnly()
    return {
      initializedFresh: false,
      health: {
        state: 'file_locked',
        profile,
        dbPath,
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'frozen_readonly',
        errorCode: 'DB_FILE_LOCKED',
        message: errors.join('; '),
        detectedSchemaVersion,
        expectedSchemaVersion
      },
      diagnostics: {
        mode: 'file_locked',
        checkedFiles: existingArtifacts,
        errors,
        quarantinedFiles: []
      }
    }
  }

  // 2a. Probe file lock / permissions FIRST (Review Focus #4: EBUSY/EACCES -> file_locked, NO quarantine)
  for (const filePath of existingArtifacts) {
    if (fs.existsSync(filePath)) {
      const st = fs.lstatSync(filePath)
      if (st.isDirectory() || st.isSymbolicLink()) {
        continue
      }
    }
    try {
      probeAccess(filePath)
    } catch (err) {
      if (isFileLockError(err)) {
        const msg = err instanceof Error ? err.message : String(err)
        return failAsFileLocked([
          `Database file is locked or inaccessible (${path.basename(filePath)}): ${msg}`
        ])
      }
    }
  }

  // 2b. Check profile-scoped persistent restore journals FIRST (Hardening:)
  let recoveredRestoreOpId: string | null = null
  const opRecovery = resolveInterruptedRestoreOpJournals(
    paths,
    dbPath,
    profile,
    expectedSchemaVersion,
    Ctor,
    options.readJournalFile
  )
  if (opRecovery.kind === 'file_locked') {
    return failAsFileLocked(opRecovery.errors)
  }
  if (opRecovery.kind === 'corrupted') {
    return failAsCorrupted(opRecovery.errors, null)
  }
  if (opRecovery.kind === 'recovered') {
    recoveredRestoreOpId = opRecovery.opId
  }

  // 2c. Legacy interrupted restore residue (.restore-in-progress / .restore-candidate) or orphan companions
  const restoreMarkerPath = getRestoreMarkerPath(dbPath)
  const restoreCandidatePath = getRestoreCandidatePath(dbPath)
  if (fs.existsSync(restoreMarkerPath) || fs.existsSync(restoreCandidatePath)) {
    return failAsCorrupted(
      [
        'Detected incomplete database restore residue (.restore-in-progress / .restore-candidate); refusing automatic init and preserving files in quarantine'
      ],
      null
    )
  }

  if (!fs.existsSync(dbPath)) {
    return failAsCorrupted(
      ['Main database file is missing while WAL/SHM/journal companion file(s) exist'],
      null
    )
  }

  // 2d. Quick header check BEFORE touching SQLite
  try {
    if (!hasSqliteMagicHeader(dbPath)) {
      return failAsCorrupted(
        ['Database header is invalid or file is truncated (< 100 bytes / bad SQLite 3 magic)'],
        null
      )
    }
  } catch (err) {
    if (isFileLockError(err)) {
      return failAsFileLocked([err instanceof Error ? err.message : String(err)])
    }
    return failAsCorrupted([err instanceof Error ? err.message : String(err)], null)
  }

  // 2e. Full read-only diagnosis on an ISOLATED COPY (zero mutation to original files!)
  const diagnosis = diagnoseDatabaseOnIsolatedCopy(dbPath, profile, expectedSchemaVersion, Ctor)
  if (diagnosis.kind === 'file_locked') {
    return failAsFileLocked(diagnosis.errors)
  }

  if (diagnosis.kind === 'schema_too_new') {
    options.writeGate?.enterFrozenReadOnly()
    return {
      initializedFresh: false,
      health: {
        state: 'schema_too_new',
        profile,
        dbPath,
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'frozen_readonly',
        errorCode: 'DB_SCHEMA_TOO_NEW',
        message: diagnosis.errors.join('; '),
        detectedSchemaVersion: diagnosis.detectedSchemaVersion,
        expectedSchemaVersion
      },
      diagnostics: {
        mode: 'schema_too_new',
        checkedFiles: existingArtifacts,
        errors: diagnosis.errors,
        quarantinedFiles: []
      }
    }
  }

  if (diagnosis.kind === 'profile_mismatch') {
    return failAsCorrupted(diagnosis.errors, diagnosis.detectedSchemaVersion, 'PROFILE_MISMATCH')
  }

  if (diagnosis.kind === 'corrupted') {
    return failAsCorrupted(diagnosis.errors, diagnosis.detectedSchemaVersion)
  }

  // 2f. Isolated copy passed ALL checks — open real writable WAL engine and run any needed schema migrations
  let engine: SqliteEngine | null = null
  try {
    engine = new SqliteEngine(dbPath, { databaseSyncCtor: Ctor })
    let effectiveSchemaVersion = diagnosis.detectedSchemaVersion ?? expectedSchemaVersion
    if (effectiveSchemaVersion < expectedSchemaVersion) {
      const migResult = runMigrationsIfNeededSync(engine, {
        preMigrationDir: getProfilePreMigrationDir(paths, profile),
        targetVersion: expectedSchemaVersion,
        now
      })
      effectiveSchemaVersion = migResult.toVersion
    }
    options.writeGate?.releaseToOpen()
    return {
      engine,
      initializedFresh: false,
      health: {
        state: 'healthy',
        profile,
        dbPath,
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: effectiveSchemaVersion,
        expectedSchemaVersion
      },
      diagnostics: {
        mode: 'existing_healthy',
        checkedFiles: existingArtifacts,
        errors: [],
        quarantinedFiles: [],
        recoveredRestoreOpId
      }
    }
  } catch (err) {
    if (engine && engine.isOpen()) {
      try {
        engine.close()
      } catch {
        // ignore close failure
      }
    }
    if (isFileLockError(err) || (err instanceof DbEngineError && err.code === 'DB_FILE_LOCKED')) {
      return failAsFileLocked(
        [err instanceof Error ? err.message : String(err)],
        diagnosis.detectedSchemaVersion
      )
    }
    if (
      isCorruptionError(err) ||
      (err instanceof DbEngineError &&
        (err.code === 'DB_READONLY_CORRUPTED' || err.code === 'CORRUPTED_BACKUP'))
    ) {
      return failAsCorrupted(
        [err instanceof Error ? err.message : String(err)],
        diagnosis.detectedSchemaVersion
      )
    }
    throw err
  }
}
