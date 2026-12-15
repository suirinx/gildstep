import { getAppLocale, tShared } from '../../../shared/i18n'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BackupSandboxDrillResult, ProfileId } from '../../../shared/types/domain'
import type { RunBackupSandboxDrillInput } from '../../../shared/types/ipc'
import {
  BackupSizeError,
  GSBACKUP_MAGIC,
  GSBACKUP_MAX_FILE_BYTES,
  assertBackupSize,
  decryptEncryptedBackupToFile,
  hasSqliteMagicHeader,
  stagePlainDbCandidate,
  verifyCandidateDatabase
} from '../../db/backup'
import {
  DbEngineError,
  getProfileAutoBackupDir,
  getProfileDbPath,
  getProfileStagingDir,
  getSqliteCompanionPaths,
  type FolioStoragePaths
} from '../../db/engine'

export const LAST_BACKUP_DRILL_FILE_PREFIX = 'last-backup-drill-' as const
export const BACKUP_DRILL_TEMP_PREFIX = 'hf-drill-' as const
export const MAX_BACKUP_DRILL_FILE_BYTES = GSBACKUP_MAX_FILE_BYTES
const SELECTION_TOKEN_TTL_MS = 15 * 60_000
const MAX_SELECTION_TOKENS = 16
const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\u0000', 'utf8')

export interface BackupDrillSecuritySnapshot {
  sessionEpoch: number
  ledgerGeneration: number
  isLocked: boolean
}

export interface BackupDrillServiceOptions {
  getPaths: () => FolioStoragePaths
  getProfile: () => ProfileId
  securityDir: string
  getSecuritySnapshot?: () => BackupDrillSecuritySnapshot
  now?: () => Date
  /** Defaults to the profile's private staging directory so startup can clear crash residue. */
  tempRootDir?: string
}

export interface BackupDrillService {
  runDrill(input: RunBackupSandboxDrillInput): Promise<BackupSandboxDrillResult>
  getLastDrill(profile?: ProfileId): BackupSandboxDrillResult | null
  /**
   * Registers a main-process-selected `.gsbackup` file path and returns a short-lived opaque
   * token bound to `(activeProfile, canonicalPath)`. Renderer can never supply raw paths.
   */
  registerSelectionToken(
    filePath: string,
    profile?: ProfileId
  ): { selectionToken: string; fileName: string }
  clearSelectionTokens(profile?: ProfileId): void
}

interface BoundSelectionToken {
  token: string
  profile: ProfileId
  canonicalPath: string
  fileName: string
  expiresAtMs: number
}

class DrillFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DrillFailure'
  }
}

const DRILL_KINDS = new Set<BackupSandboxDrillResult['backupKind']>([
  'auto_snapshot',
  'encrypted_backup',
  'live_vacuum_copy'
])

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function resolveCanonicalPath(p: string): string {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return path.resolve(p)
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${crypto.randomUUID()}`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    const fd = fs.openSync(tmp, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, filePath)
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        // ignore
      }
    }
  }
}

function isNullableString(v: unknown): v is string | null {
  return v === null || typeof v === 'string'
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0
}

/** Strict shape validation for the persisted last-drill record; anything else is treated as absent. */
export function parsePersistedDrillResult(raw: unknown): BackupSandboxDrillResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || r.id.length === 0) return null
  if (typeof r.executedAt !== 'string' || Number.isNaN(Date.parse(r.executedAt))) return null
  if (!isNullableString(r.sourceFile)) return null
  if (typeof r.sourceFile === 'string' && (r.sourceFile.includes('/') || r.sourceFile.includes('\\'))) {
    return null
  }
  if (typeof r.backupKind !== 'string' || !DRILL_KINDS.has(r.backupKind as BackupSandboxDrillResult['backupKind'])) {
    return null
  }
  if (typeof r.passed !== 'boolean') return null
  if (typeof r.integrityCheckOk !== 'boolean' || typeof r.foreignKeyCheckOk !== 'boolean') return null
  if (!(r.schemaVersion === null || isNonNegativeInt(r.schemaVersion))) return null
  if (!isNonNegativeInt(r.tableCount) || !isNonNegativeInt(r.ledgerEventCount)) return null
  if (!isNonNegativeInt(r.durationMs)) return null
  if (!isNullableString(r.errorMessage)) return null
  return {
    id: r.id,
    executedAt: r.executedAt,
    sourceFile: r.sourceFile,
    backupKind: r.backupKind as BackupSandboxDrillResult['backupKind'],
    passed: r.passed,
    integrityCheckOk: r.integrityCheckOk,
    foreignKeyCheckOk: r.foreignKeyCheckOk,
    schemaVersion: r.schemaVersion,
    tableCount: r.tableCount,
    ledgerEventCount: r.ledgerEventCount,
    durationMs: r.durationMs,
    errorMessage: r.errorMessage
  }
}

function listFilesByMtimeDesc(dir: string, predicate: (name: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return []
  const out: Array<{ full: string; mtimeMs: number; name: string }> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.') || !predicate(entry.name)) continue
    const full = path.join(dir, entry.name)
    try {
      out.push({ full, mtimeMs: fs.statSync(full).mtimeMs, name: entry.name })
    } catch {
      // vanished between readdir and stat
    }
  }
  return out
    .sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.name.localeCompare(a.name)))
    .map((e) => e.full)
}

/** Removes absolute paths and the passphrase from any message before it can reach the UI or disk. */
function sanitizeMessage(message: string, passphrase?: string): string {
  let out = message
  if (passphrase && passphrase.length > 0) {
    out = out.split(passphrase).join('***')
  }
  out = out
    .replace(/[A-Za-z]:[\\/][^\s'"`]*/g, '<path>')
    .replace(/\\\\[^\s'"`]+/g, '<path>')
    .replace(/(^|[\s'"`(])\/[^\s'"`]*\/[^\s'"`]*/g, '$1<path>')
  return out.length > 300 ? `${out.slice(0, 297)}...` : out
}

function mapDrillError(err: unknown, passphrase?: string): string {
  if (err instanceof DrillFailure) return err.message
  if (err instanceof BackupSizeError) return tShared(getAppLocale(), 'services:drillSize')
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
  switch (code) {
    case 'INVALID_PASSPHRASE':
      return tShared(getAppLocale(), 'services:drillDecryptFailed')
    case 'PROFILE_MISMATCH':
      return tShared(getAppLocale(), 'services:drillDifferentProfile')
    case 'CORRUPTED_BACKUP':
      return tShared(getAppLocale(), 'services:drillCorrupted')
    case 'NOT_FOUND':
    case 'ENOENT':
      return tShared(getAppLocale(), 'services:drillMissing')
    case 'EACCES':
    case 'EPERM':
    case 'EBUSY':
      return tShared(getAppLocale(), 'services:drillUnreadable', { code })
    default:
      break
  }
  const raw = err instanceof Error ? err.message : String(err)
  return sanitizeMessage(tShared(getAppLocale(), 'services:drillFailed', { error: raw }), passphrase)
}

function copyFromFd(sourceFd: number, destPath: string, expectedSize: number): void {
  const destFd = fs.openSync(destPath, 'w', 0o600)
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024)
    let offset = 0
    while (offset < expectedSize) {
      const toRead = Math.min(chunk.length, expectedSize - offset)
      const bytesRead = fs.readSync(sourceFd, chunk, 0, toRead, offset)
      if (bytesRead <= 0 || fs.writeSync(destFd, chunk, 0, bytesRead) !== bytesRead) {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillFileChanged'))
      }
      offset += bytesRead
    }
    if (fs.fstatSync(sourceFd).size !== expectedSize) {
      throw new DrillFailure(tShared(getAppLocale(), 'services:drillFileChanged'))
    }
  } finally {
    fs.closeSync(destFd)
  }
}

export function resolveLastDrillReceiptPath(securityDir: string, profile: ProfileId): string {
  return path.join(securityDir, `${LAST_BACKUP_DRILL_FILE_PREFIX}${profile}.json`)
}

/**
 * Backup Sandbox Drill: proves a backup is actually restorable WITHOUT touching the live database.
 * - Strict explicit `sourceKind`:
 *   - `auto_snapshot`: ONLY drills latest `.db` inside active profile's `backups/auto` (or `backups/demo`).
 *   - `encrypted_hfbackup`: REQUIRES main-owned opaque `selectionToken` (matching active profile) + `passphrase`;
 *     NEVER falls back to `auto_snapshot` and NEVER accepts arbitrary renderer file paths.
 * - Rejects live DB & companion files (including symlink/realpath aliases) BEFORE reading any bytes.
 * - Opens source via a single `fd`, checks `fstatSync(fd).isFile()` + size cap + magic header from that `fd`.
 * - Scopes persisted drill receipts (`last-backup-drill-<profile>.json`) & `inFlight` strictly per profile,
 *   and checks `(profile, sessionEpoch, ledgerGeneration, isLocked)` across async boundaries.
 */
export function createBackupDrillService(options: BackupDrillServiceOptions): BackupDrillService {
  const nowProvider = options.now ?? (() => new Date())
  const inFlightByProfile = new Map<
    ProfileId,
    { sourceKey: string; promise: Promise<BackupSandboxDrillResult> }
  >()
  const selectionTokens = new Map<string, BoundSelectionToken>()

  const collectLiveDbFileIds = (paths: FolioStoragePaths): Array<{ dev: bigint; ino: bigint }> => {
    const ids: Array<{ dev: bigint; ino: bigint }> = []
    for (const profile of ['real', 'demo'] as const) {
      const companions = getSqliteCompanionPaths(getProfileDbPath(paths, profile))
      for (const p of [companions.main, companions.wal, companions.shm, companions.journal]) {
        try {
          const st = fs.statSync(p, { bigint: true })
          ids.push({ dev: st.dev, ino: st.ino })
        } catch {
          // companion file does not exist
        }
      }
    }
    return ids
  }

  const matchesLiveDbFileId = (
    stat: Pick<fs.BigIntStats, 'dev' | 'ino'>,
    liveIds: ReadonlyArray<{ dev: bigint; ino: bigint }>
  ): boolean => liveIds.some((id) => id.dev === stat.dev && id.ino === stat.ino)

  const isLiveDatabasePath = (candidate: string, paths: FolioStoragePaths): boolean => {
    const rawNorm = normalizeForCompare(candidate)
    const canonicalNorm = normalizeForCompare(resolveCanonicalPath(candidate))
    for (const profile of ['real', 'demo'] as const) {
      const companions = getSqliteCompanionPaths(getProfileDbPath(paths, profile))
      for (const p of [companions.main, companions.wal, companions.shm, companions.journal]) {
        const pRaw = normalizeForCompare(p)
        const pCanonical = normalizeForCompare(resolveCanonicalPath(p))
        if (rawNorm === pRaw || canonicalNorm === pRaw || canonicalNorm === pCanonical || rawNorm === pCanonical) {
          return true
        }
      }
    }
    // Also detect NTFS/POSIX hard-link aliases to live DB or companion files by (dev, ino)
    try {
      const candStat = fs.statSync(candidate, { bigint: true })
      if (matchesLiveDbFileId(candStat, collectLiveDbFileIds(paths))) {
        return true
      }
    } catch {
      // candidate missing or unreadable; handled downstream
    }
    return false
  }

  // Apply the same live DB, link and identity checks to the main file and every SQLite companion.
  const openCheckedSource = (file: string, paths: FolioStoragePaths): number => {
    if (isLiveDatabasePath(file, paths)) {
      throw new DrillFailure(tShared(getAppLocale(), 'services:drillLiveDatabase'))
    }
    let fd: number | undefined
    try {
      const before = fs.lstatSync(file, { bigint: true })
      if (before.isSymbolicLink() || !before.isFile()) {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillSymlink'))
      }
      if (matchesLiveDbFileId(before, collectLiveDbFileIds(paths)) || before.nlink > 1n) {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillHardLink'))
      }
      fd = fs.openSync(file, 'r')
      const after = fs.fstatSync(fd, { bigint: true })
      if (!after.isFile()) throw new DrillFailure(tShared(getAppLocale(), 'services:drillNotFile'))
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.nlink !== 1n ||
        matchesLiveDbFileId(after, collectLiveDbFileIds(paths))
      ) {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillFileChanged'))
      }
      return fd
    } catch (err) {
      if (fd !== undefined) fs.closeSync(fd)
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillMissing'))
      }
      throw err
    }
  }

  const pruneExpiredTokens = (): void => {
    const nowMs = nowProvider().getTime()
    for (const [k, v] of selectionTokens.entries()) {
      if (v.expiresAtMs <= nowMs) selectionTokens.delete(k)
    }
    while (selectionTokens.size > MAX_SELECTION_TOKENS) {
      const oldestKey = selectionTokens.keys().next().value
      if (oldestKey !== undefined) selectionTokens.delete(oldestKey)
      else break
    }
  }

  const persistForProfile = (profile: ProfileId, result: BackupSandboxDrillResult): void => {
    try {
      atomicWriteJson(resolveLastDrillReceiptPath(options.securityDir, profile), result)
    } catch {
      // Persisting the drill receipt must never mask the drill verdict itself.
    }
  }

  const execute = async (
    input: RunBackupSandboxDrillInput,
    startProfile: ProfileId
  ): Promise<BackupSandboxDrillResult> => {
    const startedMs = Date.now()
    const executedAt = nowProvider().toISOString()
    const paths = options.getPaths()
    const startSec = options.getSecuritySnapshot?.() ?? null
    const passphrase = typeof input.passphrase === 'string' ? input.passphrase : undefined

    const assertContextUnchanged = (): void => {
      if (options.getProfile() !== startProfile) {
        throw new DbEngineError('CONFLICT', 'Active profile changed during backup sandbox drill')
      }
      if (startSec && options.getSecuritySnapshot) {
        const cur = options.getSecuritySnapshot()
        if (
          cur.isLocked ||
          cur.sessionEpoch !== startSec.sessionEpoch ||
          cur.ledgerGeneration !== startSec.ledgerGeneration
        ) {
          throw new DbEngineError('CONFLICT', 'Security context changed during backup sandbox drill')
        }
      }
    }

    const result: BackupSandboxDrillResult = {
      id: crypto.randomUUID(),
      executedAt,
      sourceFile: null,
      backupKind: input.sourceKind === 'encrypted_hfbackup' ? 'encrypted_backup' : 'auto_snapshot',
      passed: false,
      integrityCheckOk: false,
      foreignKeyCheckOk: false,
      schemaVersion: null,
      tableCount: 0,
      ledgerEventCount: 0,
      durationMs: 0,
      errorMessage: null
    }

    // Yield once so the IPC caller is never blocked synchronously before the drill starts.
    await new Promise<void>((resolve) => setImmediate(resolve))
    assertContextUnchanged()

    let sandboxDir: string | null = null
    let sourceFd: number | null = null
    try {
      let sourcePath: string
      let kind: 'auto_snapshot' | 'encrypted_backup'

      if (input.sourceKind === 'encrypted_hfbackup') {
        kind = 'encrypted_backup'
        if (!passphrase || passphrase.length === 0) {
          throw new DrillFailure(tShared(getAppLocale(), 'services:drillPassphraseRequired'))
        }
        pruneExpiredTokens()
        const tokenKey = typeof input.selectionToken === 'string' ? input.selectionToken.trim() : ''
        const bound = tokenKey ? selectionTokens.get(tokenKey) : undefined
        if (!bound || bound.profile !== startProfile) {
          throw new DrillFailure(tShared(getAppLocale(), 'services:drillTokenInvalid'))
        }
        sourcePath = bound.canonicalPath
      } else if (input.sourceKind === 'auto_snapshot') {
        kind = 'auto_snapshot'
        const autoDir = getProfileAutoBackupDir(paths, startProfile)
        const latest = listFilesByMtimeDesc(autoDir, (n) => n.toLowerCase().endsWith('.db'))[0]
        if (!latest) {
          throw new DrillFailure(tShared(getAppLocale(), 'services:drillNoAutoBackup'))
        }
        sourcePath = resolveCanonicalPath(latest)
      } else {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillUnsupportedSource'))
      }

      // Defer setting result.sourceFile until candidate profile ownership is positively confirmed.
      result.backupKind = kind
      sourceFd = openCheckedSource(sourcePath, paths)
      const fileSize = fs.fstatSync(sourceFd).size
      assertBackupSize(fileSize)

      const headerLen = Math.max(GSBACKUP_MAGIC.length, SQLITE_HEADER_MAGIC.length)
      const magicBuf = Buffer.alloc(headerLen)
      const magicRead = fs.readSync(sourceFd, magicBuf, 0, headerLen, 0)

      const sandboxRoot = options.tempRootDir ?? getProfileStagingDir(paths, startProfile)
      fs.mkdirSync(sandboxRoot, { recursive: true })
      sandboxDir = fs.mkdtempSync(path.join(sandboxRoot, BACKUP_DRILL_TEMP_PREFIX))
      const sandboxDbPath = path.join(sandboxDir, 'drill-candidate.db')

      if (kind === 'encrypted_backup') {
        if (
          magicRead < GSBACKUP_MAGIC.length ||
          !magicBuf.subarray(0, GSBACKUP_MAGIC.length).equals(GSBACKUP_MAGIC)
        ) {
          throw new DrillFailure(tShared(getAppLocale(), 'services:drillEncryptedHeader'))
        }
        // Copy from the verified fd into sandbox first so decrypt operates on our isolated snapshot
        const sandboxEncPath = path.join(sandboxDir, 'drill-source.gsbackup')
        copyFromFd(sourceFd, sandboxEncPath, fileSize)
        fs.closeSync(sourceFd)
        sourceFd = null

        decryptEncryptedBackupToFile(sandboxEncPath, passphrase ?? '', sandboxDbPath, {
          expectedProfile: startProfile
        })
      } else {
        if (
          magicRead < SQLITE_HEADER_MAGIC.length ||
          !magicBuf.subarray(0, SQLITE_HEADER_MAGIC.length).equals(SQLITE_HEADER_MAGIC)
        ) {
          throw new DrillFailure(tShared(getAppLocale(), 'services:drillSqliteHeader'))
        }
        const mainFd = sourceFd
        stagePlainDbCandidate(
          sourcePath,
          getProfileDbPath(paths, startProfile),
          sandboxDir,
          sandboxDbPath,
          MAX_BACKUP_DRILL_FILE_BYTES,
          (file, destination, expectedSize) => {
            if (file === sourcePath) {
              if (fileSize !== expectedSize) {
                throw new DrillFailure(tShared(getAppLocale(), 'services:drillFileChanged'))
              }
              copyFromFd(mainFd, destination, fileSize)
              return
            }
            const companionFd = openCheckedSource(file, paths)
            try {
              copyFromFd(companionFd, destination, expectedSize)
            } finally {
              fs.closeSync(companionFd)
            }
          }
        )
        fs.closeSync(sourceFd)
        sourceFd = null
      }

      if (!hasSqliteMagicHeader(sandboxDbPath)) {
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillSqliteHeader'))
      }

      // Require positive confirmation of candidate profile ownership BEFORE assigning sourceFile
      // or collecting/publishing any table count, schema version, or row telemetry!
      const verification = verifyCandidateDatabase(sandboxDbPath, {
        expectedProfile: startProfile
      })
      if (verification.profile !== startProfile) {
        result.sourceFile = null
        result.schemaVersion = null
        result.tableCount = 0
        result.ledgerEventCount = 0
        result.integrityCheckOk = false
        result.foreignKeyCheckOk = false
        if (verification.errorCode === 'PROFILE_MISMATCH') {
          throw new DrillFailure(tShared(getAppLocale(), 'services:drillProfileMismatch'))
        }
        throw new DrillFailure(tShared(getAppLocale(), 'services:drillMetadataMissing'))
      }
      result.sourceFile = path.basename(sourcePath)

      const problems: string[] = []
      let db: DatabaseSync | null = null
      try {
        db = new DatabaseSync(sandboxDbPath, { readOnly: true, timeout: 2000 })

        const icRows = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: unknown }>
        const icMessages = icRows.map((r) => String(r.integrity_check ?? ''))
        result.integrityCheckOk = icMessages.length === 1 && icMessages[0].toLowerCase() === 'ok'
        if (!result.integrityCheckOk) problems.push(tShared(getAppLocale(), 'services:drillIntegrityFailed'))

        const fkRows = db.prepare('PRAGMA foreign_key_check').all()
        result.foreignKeyCheckOk = fkRows.length === 0
        if (!result.foreignKeyCheckOk) problems.push(tShared(getAppLocale(), 'services:drillForeignKeys', {
          violations: fkRows.length
        }))

        const tables = (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
            .all() as Array<{ name: string }>
        ).map((r) => r.name)
        result.tableCount = tables.length
        const tableSet = new Set(tables)

        if (tableSet.has('app_meta')) {
          const row = db.prepare("SELECT value_json FROM app_meta WHERE key = 'schema_version'").get() as
            | { value_json?: unknown }
            | undefined
          if (row && typeof row.value_json === 'string') {
            try {
              const parsed = JSON.parse(row.value_json) as unknown
              const n = typeof parsed === 'number' ? parsed : Number.parseInt(String(parsed), 10)
              result.schemaVersion = Number.isInteger(n) && n >= 0 ? n : null
            } catch {
              result.schemaVersion = null
            }
          }
        }
        if (result.schemaVersion === null) problems.push(tShared(getAppLocale(), 'services:drillSchema'))

        const countRows = (table: string): number | null => {
          if (!tableSet.has(table)) return null
          const row = db!.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c?: unknown } | undefined
          return typeof row?.c === 'number' ? row.c : Number(row?.c ?? 0)
        }
        const ledgerCount = countRows('ledger_events')
        const accountCount = countRows('accounts')
        const assetCount = countRows('assets')
        result.ledgerEventCount = ledgerCount ?? 0
        if (ledgerCount === null || accountCount === null || assetCount === null) {
          problems.push(tShared(getAppLocale(), 'services:drillTables'))
        }
      } finally {
        db?.close()
      }

      if (problems.length === 0 && !verification.ok) {
        problems.push(sanitizeMessage(verification.errors[0] ?? tShared(getAppLocale(), 'services:drillStructure'), passphrase))
      }

      result.passed = problems.length === 0
      result.errorMessage = result.passed ? null : problems.join('；')
    } catch (err) {
      if (err instanceof DbEngineError && err.code === 'CONFLICT') {
        throw err
      }
      const errCode =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
      if (errCode === 'PROFILE_MISMATCH') {
        // Never leak foreign-profile filename or telemetry on mismatch
        result.sourceFile = null
        result.schemaVersion = null
        result.tableCount = 0
        result.ledgerEventCount = 0
        result.integrityCheckOk = false
        result.foreignKeyCheckOk = false
      }
      result.passed = false
      result.errorMessage = mapDrillError(err, passphrase)
    } finally {
      if (sourceFd !== null) {
        try {
          fs.closeSync(sourceFd)
        } catch {
          // ignore
        }
      }
      if (sandboxDir) {
        try {
          fs.rmSync(sandboxDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        } catch {
          // best effort
        }
      }
      result.durationMs = Math.max(0, Date.now() - startedMs)
    }

    // Re-check profile & security context BEFORE persisting or returning the receipt!
    assertContextUnchanged()
    persistForProfile(startProfile, result)
    return result
  }

  return {
    runDrill(input: RunBackupSandboxDrillInput): Promise<BackupSandboxDrillResult> {
      const profile = options.getProfile()
      const sourceKey = `${profile}:${input.sourceKind}:${
        input.sourceKind === 'encrypted_hfbackup' ? (input.selectionToken ?? '').trim() : 'auto'
      }`
      const existing = inFlightByProfile.get(profile)
      if (existing) {
        // NEVER coalesce concurrent encrypted drills (passphrases may differ!) — always reject as busy.
        if (input.sourceKind === 'auto_snapshot' && existing.sourceKey === sourceKey) {
          return existing.promise
        }
        return Promise.reject(
          new DbEngineError(
            'CONFLICT',
            input.sourceKind === 'encrypted_hfbackup'
              ? tShared(getAppLocale(), 'services:drillBusyEncrypted')
              : tShared(getAppLocale(), 'services:drillBusyOther')
          )
        )
      }
      const promise = execute(input, profile).finally(() => {
        if (inFlightByProfile.get(profile)?.promise === promise) {
          inFlightByProfile.delete(profile)
        }
      })
      inFlightByProfile.set(profile, { sourceKey, promise })
      return promise
    },

    getLastDrill(profile?: ProfileId): BackupSandboxDrillResult | null {
      const targetProfile = profile ?? options.getProfile()
      const receiptPath = resolveLastDrillReceiptPath(options.securityDir, targetProfile)
      try {
        if (!fs.existsSync(receiptPath)) return null
        return parsePersistedDrillResult(JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as unknown)
      } catch {
        return null
      }
    },

    registerSelectionToken(
      filePath: string,
      profile?: ProfileId
    ): { selectionToken: string; fileName: string } {
      const paths = options.getPaths()
      const targetProfile = profile ?? options.getProfile()
      const canonicalPath = resolveCanonicalPath(filePath)
      if (isLiveDatabasePath(canonicalPath, paths)) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:drillSelectLive')
        )
      }
      if (!fs.existsSync(canonicalPath)) {
        throw new DbEngineError('NOT_FOUND', tShared(getAppLocale(), 'services:drillSelectMissing'))
      }
      const st = fs.lstatSync(canonicalPath, { bigint: true })
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new DbEngineError('NOT_FOUND', tShared(getAppLocale(), 'services:drillSelectMissing'))
      }
      if (st.nlink > 1n || matchesLiveDbFileId(st, collectLiveDbFileIds(paths))) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:drillSelectHardLink')
        )
      }
      pruneExpiredTokens()
      const token = crypto.randomBytes(24).toString('base64url')
      const fileName = path.basename(canonicalPath)
      selectionTokens.set(token, {
        token,
        profile: targetProfile,
        canonicalPath,
        fileName,
        expiresAtMs: nowProvider().getTime() + SELECTION_TOKEN_TTL_MS
      })
      return { selectionToken: token, fileName }
    },

    clearSelectionTokens(profile?: ProfileId): void {
      if (!profile) {
        selectionTokens.clear()
        return
      }
      for (const [k, v] of selectionTokens.entries()) {
        if (v.profile === profile) selectionTokens.delete(k)
      }
    }
  }
}
