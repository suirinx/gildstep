import fs from 'node:fs'
import path from 'node:path'
import type { BackupSandboxDrillResult, ProfileId } from '../../../shared/types/domain'

export const LAST_BACKUP_DRILL_FILE_PREFIX = 'last-backup-drill-' as const

const DRILL_KINDS = new Set<BackupSandboxDrillResult['backupKind']>([
  'auto_snapshot',
  'encrypted_backup',
  'live_vacuum_copy'
])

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
  if (
    typeof r.backupKind !== 'string' ||
    !DRILL_KINDS.has(r.backupKind as BackupSandboxDrillResult['backupKind'])
  ) {
    return null
  }
  if (typeof r.passed !== 'boolean') return null
  if (typeof r.integrityCheckOk !== 'boolean' || typeof r.foreignKeyCheckOk !== 'boolean') {
    return null
  }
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

export function readLastBackupDrillFromDisk(
  securityDir: string,
  profile: ProfileId
): BackupSandboxDrillResult | null {
  const filePath = path.join(securityDir, `${LAST_BACKUP_DRILL_FILE_PREFIX}${profile}.json`)
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
    return parsePersistedDrillResult(raw)
  } catch {
    return null
  }
}
