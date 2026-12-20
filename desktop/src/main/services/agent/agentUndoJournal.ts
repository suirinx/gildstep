// Agent Session Rollback Journal for Gildstep.
// Captures pre-mutation verified SQLite snapshots (`VACUUM INTO`) inside
// `<profileDir>/.agent-undo/<entryId>.db` (bounded FIFO cap = 15 snapshots),
// persists privacy-safe `index.json`, and executes WriteGate-drained atomic rollbacks
// validated by `verifyCandidateDatabase`.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AgentUndoActionResult,
  AgentUndoEntry,
  DbHealthState,
  DbHealthStatus,
  ProfileId
} from '../../../shared/types/domain'
import {
  DbEngineError,
  type FolioStoragePaths,
  type SqliteEngine,
  type WriteGateLike
} from '../../db/engine'
import {
  restoreFromBackupAtomically,
  verifyCandidateDatabase
} from '../../db/backup'
import { sanitizeTelemetryText } from './runtimeTelemetryHub'

export const AGENT_UNDO_MAX_SNAPSHOTS = 15
export const AGENT_UNDO_DIR_NAME = '.agent-undo' as const
export const AGENT_UNDO_INDEX_FILE = 'index.json' as const

export interface AgentUndoJournalOptions {
  storagePaths: FolioStoragePaths
  /** Resolves `<profileDir>` for a profile; snapshots are stored in `<profileDir>/.agent-undo/<entryId>.db`. */
  getProfileDir?: (profile: ProfileId) => string
  getActiveProfile: () => ProfileId
  getCurrentEngine: () => SqliteEngine | null
  getCurrentDbHealth: () => DbHealthState
  writeGate: WriteGateLike
  isPrivacyBlurred?: () => boolean
  maxSnapshots?: number
  nowProvider?: () => Date
  /**
   * Invoked after `restoreFromBackupAtomically` completes so the host runtime can adopt the
   * restored engine, rebuild repositories, bump ledgerGeneration, call `markLedgerMutated()`,
   * and broadcast `event:ledgerMutated` + `event:agentTakeoverState`.
   */
  onRestored: (ctx: {
    profile: ProfileId
    engine: SqliteEngine
    health: DbHealthStatus
    entry: AgentUndoEntry
  }) => Promise<{ ledgerGeneration: number }> | { ledgerGeneration: number }
}

export interface CaptureUndoSnapshotInput {
  toolName: string
  actorLabel?: string
  summaryZh: string
  summaryEn: string
  privacyBlur?: boolean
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
        // ignore temp cleanup failure
      }
    }
  }
}

function safeEntryId(): string {
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(6).toString('hex')
  return `undo-${ts}-${rand}`
}

function sanitizeSummaryForPrivacy(summary: string): string {
  return sanitizeTelemetryText(summary, 160)
}

export class AgentUndoJournal {
  private readonly storagePaths: FolioStoragePaths
  private readonly getProfileDir: (profile: ProfileId) => string
  private readonly getActiveProfile: () => ProfileId
  private readonly getCurrentEngine: () => SqliteEngine | null
  private readonly getCurrentDbHealth: () => DbHealthState
  private readonly writeGate: WriteGateLike
  private readonly isPrivacyBlurred: () => boolean
  private readonly maxSnapshots: number
  private readonly nowProvider: () => Date
  private readonly onRestored: AgentUndoJournalOptions['onRestored']

  constructor(options: AgentUndoJournalOptions) {
    this.storagePaths = options.storagePaths
    this.getProfileDir =
      options.getProfileDir ?? ((profile) => path.join(options.storagePaths.backupsDir, profile))
    this.getActiveProfile = options.getActiveProfile
    this.getCurrentEngine = options.getCurrentEngine
    this.getCurrentDbHealth = options.getCurrentDbHealth
    this.writeGate = options.writeGate
    this.isPrivacyBlurred = options.isPrivacyBlurred ?? (() => false)
    this.maxSnapshots = Math.max(
      1,
      Math.min(50, Math.trunc(options.maxSnapshots ?? AGENT_UNDO_MAX_SNAPSHOTS))
    )
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.onRestored = options.onRestored
  }

  public getUndoDir(profile: ProfileId = this.getActiveProfile()): string {
    return path.join(this.getProfileDir(profile), AGENT_UNDO_DIR_NAME)
  }

  private getIndexPath(profile: ProfileId): string {
    return path.join(this.getUndoDir(profile), AGENT_UNDO_INDEX_FILE)
  }

  private readIndex(profile: ProfileId): AgentUndoEntry[] {
    const idxPath = this.getIndexPath(profile)
    if (!fs.existsSync(idxPath)) return []
    try {
      const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter(
        (item): item is AgentUndoEntry =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as AgentUndoEntry).entryId === 'string' &&
              typeof (item as AgentUndoEntry).snapshotFileName === 'string'
          )
      )
    } catch {
      return []
    }
  }

  private writeIndex(profile: ProfileId, entries: AgentUndoEntry[]): void {
    atomicWriteJson(this.getIndexPath(profile), entries)
  }

  private resolveSafeSnapshotPath(profile: ProfileId, entry: AgentUndoEntry): string {
    const undoDir = path.resolve(this.getUndoDir(profile))
    const fileName = path.basename(entry.snapshotFileName)
    if (!/^undo-[a-z0-9-]+\.db$/i.test(fileName)) {
      throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid undo snapshot file name')
    }
    const resolved = path.resolve(undoDir, fileName)
    const prefix = undoDir.endsWith(path.sep) ? undoDir : `${undoDir}${path.sep}`
    if (!resolved.startsWith(prefix)) {
      throw new DbEngineError('CORRUPTED_BACKUP', 'Undo snapshot path escaped undo directory')
    }
    return resolved
  }

  /**
   * Captures a pre-mutation verified SQLite snapshot via `VACUUM INTO` inside
   * `<profileDir>/.agent-undo/<entryId>.db`, enforcing the FIFO cap (15).
   */
  public captureBeforeMutation(input: CaptureUndoSnapshotInput): AgentUndoEntry {
    const engine = this.getCurrentEngine()
    const profile = this.getActiveProfile()
    const dbHealth = this.getCurrentDbHealth()

    if (!engine || !engine.isOpen() || dbHealth !== 'healthy') {
      throw new DbEngineError(
        'DB_READONLY_CORRUPTED',
        'Cannot capture undo snapshot while database is closed or unhealthy'
      )
    }

    const undoDir = this.getUndoDir(profile)
    fs.mkdirSync(undoDir, { recursive: true })

    const entryId = safeEntryId()
    const snapshotFileName = `${entryId}.db`
    const finalPath = path.join(undoDir, snapshotFileName)
    const tmpPath = path.join(undoDir, `.${entryId}.${crypto.randomUUID()}.tmp.db`)

    try {
      const escaped = tmpPath.replace(/'/g, "''")
      engine.exec(`VACUUM INTO '${escaped}'`)

      const verified = verifyCandidateDatabase(tmpPath, { expectedProfile: profile })
      if (!verified.ok) {
        throw new DbEngineError(
          verified.errorCode ?? 'CORRUPTED_BACKUP',
          `Pre-mutation undo snapshot failed verification: ${verified.errors.join('; ')}`
        )
      }

      fs.renameSync(tmpPath, finalPath)
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath)
        } catch {
          // ignore cleanup failure
        }
      }
    }

    const stat = fs.statSync(finalPath)
    const privacyRedacted = Boolean(input.privacyBlur) || this.isPrivacyBlurred()
    const summaryZh = privacyRedacted
      ? sanitizeSummaryForPrivacy(input.summaryZh)
      : input.summaryZh.trim().slice(0, 200)
    const summaryEn = privacyRedacted
      ? sanitizeSummaryForPrivacy(input.summaryEn)
      : input.summaryEn.trim().slice(0, 200)

    const entry: AgentUndoEntry = {
      entryId,
      toolName: input.toolName.trim().slice(0, 80) || 'agent_write',
      actorLabel: (input.actorLabel?.trim() || 'MCP Agent').slice(0, 64),
      summaryZh: summaryZh || `执行 ${input.toolName}`,
      summaryEn: summaryEn || `Executed ${input.toolName}`,
      profile,
      createdAt: this.nowProvider().toISOString(),
      snapshotFileName,
      sizeBytes: stat.size,
      undone: false,
      undoneAt: null,
      privacyRedacted
    }

    const existing = this.readIndex(profile)
    existing.push(entry)

    // Bounded FIFO eviction: prune oldest snapshots above maxSnapshots (default 15)
    while (existing.length > this.maxSnapshots) {
      const evicted = existing.shift()
      if (evicted) {
        try {
          const evictedPath = this.resolveSafeSnapshotPath(profile, evicted)
          if (fs.existsSync(evictedPath)) {
            fs.unlinkSync(evictedPath)
          }
        } catch {
          // Best-effort cleanup of evicted snapshot
        }
      }
    }

    this.writeIndex(profile, existing)
    return entry
  }

  public listEntries(options?: {
    profile?: ProfileId
    limit?: number
    includeUndone?: boolean
    privacyBlur?: boolean
  }): AgentUndoEntry[] {
    const profile = options?.profile ?? this.getActiveProfile()
    const includeUndone = options?.includeUndone ?? true
    const privacyBlur = Boolean(options?.privacyBlur) || this.isPrivacyBlurred()
    const limit =
      typeof options?.limit === 'number' && Number.isInteger(options.limit) && options.limit > 0
        ? Math.min(this.maxSnapshots, options.limit)
        : this.maxSnapshots

    let entries = this.readIndex(profile).reverse() // newest first
    if (!includeUndone) {
      entries = entries.filter((e) => !e.undone)
    }

    return entries.slice(0, limit).map((e) =>
      privacyBlur
        ? {
            ...e,
            summaryZh: sanitizeSummaryForPrivacy(e.summaryZh),
            summaryEn: sanitizeSummaryForPrivacy(e.summaryEn),
            privacyRedacted: true
          }
        : { ...e }
    )
  }

  public getLatestUndoableEntry(profile: ProfileId = this.getActiveProfile()): AgentUndoEntry | null {
    const entries = this.readIndex(profile)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (!entries[i].undone) return entries[i]
    }
    return null
  }

  /**
   * Validates the target snapshot via `verifyCandidateDatabase`, drains `WriteGate` cleanly,
   * atomically restores the pre-mutation SQLite DB, notifies host to bump `ledgerGeneration`
   * + `markLedgerMutated()` + broadcast events, and marks the journal entry `undone: true`.
   */
  public async undoAction(entryId?: string): Promise<AgentUndoActionResult> {
    const profile = this.getActiveProfile()
    const entries = this.readIndex(profile)
    let targetIndex = -1

    if (entryId && entryId.trim().length > 0) {
      const wanted = entryId.trim()
      targetIndex = entries.findIndex((e) => e.entryId === wanted)
      if (targetIndex < 0) {
        throw new DbEngineError('NOT_FOUND', `Undo snapshot "${wanted}" not found`)
      }
      if (entries[targetIndex].undone) {
        throw new DbEngineError('CONFLICT', `Undo snapshot "${wanted}" has already been undone`)
      }
    } else {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        if (!entries[i].undone) {
          targetIndex = i
          break
        }
      }
      if (targetIndex < 0) {
        throw new DbEngineError('NOT_FOUND', 'No undoable agent action found in rollback journal')
      }
    }

    const target = entries[targetIndex]
    const snapshotPath = this.resolveSafeSnapshotPath(profile, target)
    if (!fs.existsSync(snapshotPath)) {
      throw new DbEngineError('NOT_FOUND', `Undo snapshot file missing for "${target.entryId}"`)
    }

    const candidateCheck = verifyCandidateDatabase(snapshotPath, { expectedProfile: profile })
    if (!candidateCheck.ok) {
      throw new DbEngineError(
        candidateCheck.errorCode ?? 'CORRUPTED_BACKUP',
        `Undo snapshot failed integrity verification: ${candidateCheck.errors.join('; ')}`
      )
    }

    const currentEngine = this.getCurrentEngine()
    const currentDbHealth = this.getCurrentDbHealth()

    let updatedEntry: AgentUndoEntry | null = null
    let ledgerGeneration = 0

    await restoreFromBackupAtomically({
      sourcePath: snapshotPath,
      paths: this.storagePaths,
      profile,
      writeGate: this.writeGate,
      currentEngine,
      currentDbHealth,
      preserveOldBackup: false,
      // Keep WriteGate strictly 'draining' until index update, adoptRestoredEngine(), and
      // rebuildRepositories() finish; only then does restoreFromBackupAtomically release WriteGate to 'open'.
      onBeforeReleaseWriteGate: async ({ engine, health }) => {
        const undoneAt = this.nowProvider().toISOString()
        const nextUpdated: AgentUndoEntry = {
          ...target,
          undone: true,
          undoneAt
        }
        updatedEntry = nextUpdated

        // Mark the target entry (and any newer non-undone entries superseded by rolling back earlier) as undone
        for (let i = targetIndex; i < entries.length; i += 1) {
          if (!entries[i].undone) {
            entries[i] = { ...entries[i], undone: true, undoneAt }
          }
        }
        this.writeIndex(profile, entries)

        const res = await this.onRestored({
          profile,
          engine,
          health,
          entry: nextUpdated
        })
        ledgerGeneration = res.ledgerGeneration
      }
    })

    return {
      undone: true,
      entry: updatedEntry!,
      ledgerGeneration
    }
  }

  /**
   * Discards an unused or rolled-back snapshot entry from both `index.json` and disk.
   */
  public discardEntry(entryId: string, profile: ProfileId = this.getActiveProfile()): boolean {
    const wanted = entryId.trim()
    if (!wanted) return false
    const entries = this.readIndex(profile)
    const idx = entries.findIndex((e) => e.entryId === wanted)
    if (idx < 0) return false
    const [removed] = entries.splice(idx, 1)
    try {
      const snapPath = this.resolveSafeSnapshotPath(profile, removed)
      if (fs.existsSync(snapPath)) {
        fs.unlinkSync(snapPath)
      }
    } catch {
      // Best-effort cleanup of discarded snapshot file
    }
    this.writeIndex(profile, entries)
    return true
  }

  /**
   * Clears all snapshots and index metadata for a profile (invoked on profile reset).
   */
  public clearProfile(profile: ProfileId = this.getActiveProfile()): void {
    const undoDir = this.getUndoDir(profile)
    if (!fs.existsSync(undoDir)) return
    for (const file of fs.readdirSync(undoDir)) {
      try {
        fs.rmSync(path.join(undoDir, file), { recursive: true, force: true })
      } catch {
        // ignore best-effort cleanup error
      }
    }
  }
}
