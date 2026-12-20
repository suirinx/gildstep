import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import {
  CURRENCIES,
  CURRENT_SCHEMA_VERSION,
  type BackupFileEntry,
  type CurrencyCode,
  type DbHealthState,
  type DbHealthStatus,
  type EncryptedBackupHeader,
  type ProfileId
} from '../../shared/types/domain'
import type { IpcErrorCode } from '../../shared/types/ipc'
import { encryptedBackupHeaderSchema } from '../../shared/schemas/ipc'
import { FX_SCALE, mulDivHalfEven, validateRepaymentConservation } from '../../shared/engine/money'
import { compareChronologicalWithPriority } from '../../shared/engine/accounting'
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
  extractErrorDetails,
  formatBackupTimestamp,
  getProfileAutoBackupDir,
  getProfileDbPath,
  getProfileRestoreOpsRoot,
  getProfileStagingDir,
  getRestoreCandidatePath,
  getRestoreMarkerPath,
  getSqliteCompanionPaths,
  inferProfileFromDbPath,
  isFileLockError,
  isValidRestoreOpId,
  listExistingDbArtifacts,
  listRestoreOpDirsForDb,
  listRestoreOpDirsForProfile,
  type FolioStoragePaths,
  type WriteGateLike
} from './engine'

export const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\0', 'ascii')
export const GSBACKUP_MAGIC = Buffer.from('GSBACKUP', 'ascii')
export const GSBACKUP_MAX_FILE_BYTES = 256 * 1024 * 1024 // 256 MiB
export const GSBACKUP_MAX_HEADER_BYTES = 64 * 1024 // 64 KiB
export const GSBACKUP_SCRYPT_N = 16384
export const GSBACKUP_SCRYPT_R = 8
export const GSBACKUP_SCRYPT_P = 1
export const GSBACKUP_KEY_LEN = 32
export const GSBACKUP_SCRYPT_MAX_ESTIMATED_MEM = 32 * 1024 * 1024 // 32 MiB logical cost cap (2x headroom below OpenSSL maxmem)
export const GSBACKUP_SCRYPT_MAXMEM = 64 * 1024 * 1024 // 64 MiB OpenSSL hard cap
export const GSBACKUP_SALT_BYTES = 16
export const GSBACKUP_IV_BYTES = 12
export const GSBACKUP_TAG_BYTES = 16
export const GSBACKUP_HKDF_INFO = 'gildstep-v1-gsbackup-file-key' as const
export const DEFAULT_MAX_AUTO_BACKUPS = 15

export interface PortableEncryptedBackupHeader extends EncryptedBackupHeader {
  cipher?: 'aes-256-gcm'
  compression?: 'none' | 'gzip'
  syncProtocolVersion?: number
  rulesVersion?: number
}

export function isPortableGsbackupHeader(header: PortableEncryptedBackupHeader): boolean {
  return header.cipher === 'aes-256-gcm'
}

function derivePortableGsbackupFileKey(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLen: number }
): Buffer {
  const normalized = Buffer.from(passphrase.normalize('NFC'), 'utf8')
  const kdfKey = crypto.scryptSync(normalized, salt, params.keyLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: GSBACKUP_SCRYPT_MAXMEM
  })
  try {
    return Buffer.from(
      crypto.hkdfSync('sha256', kdfKey, salt, Buffer.from(GSBACKUP_HKDF_INFO, 'utf8'), params.keyLen)
    )
  } finally {
    kdfKey.fill(0)
  }
}

export class BackupSizeError extends DbEngineError {}

/** Both restore and sandbox drills count the complete input, including SQLite sidecars. */
export function assertBackupSize(bytes: number, maxBytes = GSBACKUP_MAX_FILE_BYTES): void {
  const limit = Math.min(GSBACKUP_MAX_FILE_BYTES, maxBytes)
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > limit) {
    throw new BackupSizeError('CORRUPTED_BACKUP', `Backup size (${bytes} bytes) is outside 1..${limit} bytes`)
  }
}

const VALID_CURRENCY_SET = new Set<string>(CURRENCIES)

const REQUIRED_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  position_entries: [
    'id',
    'event_id',
    'asset_id',
    'account_id',
    'group_id_snapshot',
    'include_in_investment_snapshot',
    'quantity_delta_scaled',
    'unit_price_scaled',
    'gross_amount_minor',
    'fee_minor',
    'tax_minor',
    'currency',
    'tx_fx_rate_micros',
    'base_amount_minor',
    'cost_basis_override_minor',
    'pending_status'
  ],
  cash_entries: [
    'id',
    'event_id',
    'account_id',
    'group_id_snapshot',
    'include_in_investment_snapshot',
    'currency',
    'amount_delta_minor',
    'tx_fx_rate_micros',
    'base_amount_minor',
    'settlement_status',
    'entry_role'
  ],
  ledger_events: [
    'id',
    'event_type',
    'event_date',
    'seq_in_day',
    'institution_code',
    'external_account_ref',
    'external_tx_id',
    'content_fingerprint'
  ],
  assets: [
    'id',
    'symbol',
    'market',
    'asset_class',
    'currency',
    'price_unit',
    'tracking_mode',
    'include_in_investment',
    'account_id'
  ],
  credit_card_statements: [
    'id',
    'card_id',
    'cycle_key',
    'prior_balance_carried_minor',
    'new_charges_minor',
    'adjustments_minor',
    'statement_total_minor'
  ],
  repayment_payments: [
    'id',
    'target_kind',
    'ledger_event_id',
    'idempotency_key',
    'bill_currency',
    'bill_offset_minor',
    'cash_currency',
    'cash_deducted_minor',
    'fx_rate_micros',
    'status'
  ]
}

const REQUIRED_V3_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  assets: ['instrument_id'],
  fx_history: ['pair', 'rate_date', 'rate_micros', 'source', 'observed_at', 'first_available_at', 'is_manual'],
  credit_card_statements: ['unbilled_observed_at', 'unbilled_includes_prepayment'],
  ledger_events: ['matched_rule_id', 'matched_rule_version', 'import_preset_id'],
  instruments: [
    'id',
    'canonical_key',
    'market',
    'symbol',
    'name',
    'currency',
    'price_unit',
    'asset_class',
    'created_at',
    'updated_at'
  ],
  price_observations: [
    'id',
    'instrument_id',
    'trade_date',
    'observed_at',
    'first_available_at',
    'price_scaled',
    'prev_close_scaled',
    'currency',
    'price_unit',
    'price_type',
    'source',
    'is_stale',
    'is_manual',
    'created_at'
  ],
  import_rules: [
    'id',
    'name',
    'enabled',
    'priority',
    'institution_filter',
    'match_field',
    'match_operator',
    'pattern',
    'action_event_type',
    'action_account_id',
    'action_fee_handling',
    'action_fee_bps',
    'action_note_append',
    'version',
    'created_at',
    'updated_at'
  ],
  checkin_batches: ['id', 'idempotency_key', 'as_of_date', 'result_json', 'created_at']
}

const REQUIRED_V4_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  benchmark_definitions: [
    'id',
    'code',
    'name',
    'kind',
    'currency',
    'price_unit',
    'symbol',
    'market',
    'provider_source',
    'license_note',
    'blend_components_json',
    'rebalance_freq',
    'is_builtin',
    'active',
    'created_at',
    'updated_at'
  ],
  benchmark_points: [
    'benchmark_id',
    'point_date',
    'value_scaled',
    'currency',
    'source',
    'is_manual',
    'first_available_at'
  ]
}

const REQUIRED_V5_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  ledger_events: ['related_event_id', 'is_special_distribution', 'tax_unknown'],
  income_announcements: [
    'id',
    'asset_id',
    'instrument_id',
    'kind',
    'ex_date',
    'pay_date',
    'per_unit_gross_scaled',
    'estimated_total_gross_minor',
    'currency',
    'is_special',
    'source',
    'note',
    'created_at'
  ],
  taxonomy_dimensions: [
    'id',
    'code',
    'name',
    'kind',
    'description',
    'is_builtin',
    'sort_order',
    'created_at',
    'updated_at'
  ],
  taxonomy_nodes: ['id', 'dimension_id', 'parent_id', 'code', 'name', 'color', 'sort_order'],
  asset_taxonomy_assignments: [
    'id',
    'asset_id',
    'dimension_id',
    'node_id',
    'weight_bps',
    'effective_date',
    'created_at'
  ],
  watchlist_items: [
    'id',
    'instrument_id',
    'market',
    'symbol',
    'name',
    'currency',
    'price_unit',
    'asset_class',
    'target_buy_price_scaled',
    'drawdown_from_high_bps',
    'high_52w_price_scaled',
    'thesis_note',
    'strategy_tag',
    'latest_price_scaled',
    'latest_quote_at',
    'alert_rule_id',
    'created_at',
    'updated_at'
  ],
  fund_disclosures: [
    'id',
    'instrument_id',
    'fund_symbol',
    'fund_name',
    'report_period',
    'disclosed_at',
    'template_version',
    'weight_denominator',
    'coverage_bps',
    'source_url',
    'source_name',
    'holdings_json',
    'created_at'
  ]
}

const REQUIRED_V7_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  watchlist_items: ['latest_quote_fetched_at'],
  reconciliation_locks: [
    'id',
    'scope',
    'group_scope_key',
    'locked_through_date',
    'expected_net_worth_base_minor',
    'observed_net_worth_base_minor',
    'diff_base_minor',
    'explained_base_minor',
    'unexplained_base_minor',
    'diff_items_json',
    'note',
    'locked_at',
    'updated_at'
  ],
  agent_analysis_reports: [
    'id',
    'profile',
    'target_type',
    'symbol',
    'asset_name',
    'strategy_lens',
    'provider',
    'model_label',
    'scope',
    'group_scope_key',
    'privacy_mode',
    'include_amounts',
    'as_of_date',
    'title',
    'summary',
    'raw_score',
    'adjusted_score',
    'raw_action',
    'final_action',
    'guardrail_reason',
    'artifact_json',
    'raw_response_text',
    'prompt_hash',
    'signal_count',
    'context_pack_summary_json',
    'created_at'
  ],
  decision_signals: [
    'id',
    'report_id',
    'asset_id',
    'symbol',
    'asset_name',
    'market',
    'currency',
    'price_unit',
    'strategy_lens',
    'raw_score',
    'adjusted_score',
    'raw_action',
    'final_action',
    'guardrail_applied',
    'guardrail_reason',
    'confidence',
    'thesis',
    'invalidation_condition',
    'status',
    'status_reason',
    'horizon_days',
    'entry_date',
    'entry_price_scaled',
    'entry_currency',
    'target_price_scaled',
    'stop_loss_price_scaled',
    'target_buy_note',
    'stop_loss_note',
    'expires_at',
    'invalidated_by_signal_id',
    'invalidation_reason',
    'created_at',
    'updated_at'
  ],
  decision_signal_outcomes: [
    'id',
    'signal_id',
    'horizon',
    'horizon_days',
    'target_eval_date',
    'observed_date',
    'evaluated_at',
    'observed_price_scaled',
    'return_bps',
    'outcome_status',
    'created_at'
  ]
}

const REQUIRED_V6_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  intel_feeds: [
    'id',
    'name',
    'url',
    'kind',
    'region',
    'license_note',
    'is_builtin',
    'enabled',
    'etag',
    'last_modified',
    'last_success_at',
    'paused_until',
    'last_error',
    'created_at'
  ],
  intel_items_cache: [
    'id',
    'feed_id',
    'feed_name',
    'region',
    'title',
    'summary_text',
    'link_url',
    'published_at',
    'fetched_at'
  ],
  kol_portfolios: [
    'id',
    'name',
    'source_kind',
    'cik',
    'report_period',
    'accession_no',
    'amendment_type',
    'disclosed_at',
    'weight_scope_note',
    'source_url',
    'holdings_json',
    'created_at',
    'updated_at'
  ]
}

const REQUIRED_V8_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  watchlist_items: ['latest_quote_source']
}

const REQUIRED_V9_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  decision_signal_outcomes: [
    'eval_calendar_mode',
    'baseline_price_scaled',
    'benchmark_code',
    'benchmark_return_bps',
    'excess_return_bps',
    'mfe_bps',
    'mae_bps'
  ],
  research_memory_entries: [
    'id',
    'symbol',
    'market',
    'strategy_lens',
    'report_id',
    'signal_id',
    'as_of_date',
    'action',
    'adjusted_score',
    'thesis_summary',
    'invalidation_condition',
    'key_risks_json',
    'key_catalysts_json',
    'technical_regime',
    'outcome_30d_verdict',
    'outcome_30d_return_bps',
    'created_at'
  ]
}

const REQUIRED_V10_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  research_sessions: [
    'id',
    'identity_key',
    'symbol',
    'market',
    'title',
    'strategy_lens',
    'privacy_mode',
    'created_at',
    'updated_at'
  ],
  research_messages: [
    'id',
    'session_id',
    'role',
    'content',
    'prompt_hash',
    'provider',
    'warnings_json',
    'created_at'
  ]
}

const REQUIRED_V11_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  ledger_events: ['tags_json'],
  wealth_goals: [
    'id',
    'name',
    'category',
    'target_amount_minor',
    'currency',
    'target_date',
    'linked_account_ids_json',
    'linked_group_id',
    'monthly_contribution_minor',
    'expected_annual_return_bps',
    'notes',
    'archived',
    'created_at',
    'updated_at'
  ],
  contribution_limits: [
    'id',
    'name',
    'tax_year',
    'category',
    'annual_limit_minor',
    'contributed_minor',
    'currency',
    'linked_account_id',
    'notes',
    'updated_at'
  ],
  sip_plans: [
    'id',
    'asset_id',
    'account_id',
    'amount_minor',
    'currency',
    'frequency',
    'day_of_period',
    'next_run_date',
    'active',
    'note',
    'last_executed_at',
    'created_at',
    'updated_at'
  ],
  dividend_tax_rules: ['id', 'scope_kind', 'scope_key', 'withholding_bps', 'updated_at'],
  ai_copilot_threads: ['id', 'title', 'context_scope', 'created_at', 'updated_at'],
  ai_copilot_messages: [
    'id',
    'thread_id',
    'role',
    'content',
    'provider',
    'model_label',
    'proposed_actions_json',
    'cited_symbols_json',
    'created_at'
  ]
}

const REQUIRED_FK_TABLES = [
  'position_entries',
  'cash_entries',
  'repayment_payments',
  'payment_allocations'
] as const

const sequenceHighWaterMark = new Map<string, number>()

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathStrictlyInsideDir(childPath: string, parentDir: string): boolean {
  const normChild = normalizePathForCompare(childPath)
  const normParent = normalizePathForCompare(parentDir)
  const prefix = normParent.endsWith(path.sep) ? normParent : `${normParent}${path.sep}`
  return normChild.startsWith(prefix)
}

export function allocateMonotonicName(
  dir: string,
  prefix: string,
  ext: string,
  now: Date = new Date()
): string {
  fs.mkdirSync(dir, { recursive: true })
  const ts = formatBackupTimestamp(now)
  const pattern = new RegExp(`^${escapeRegex(prefix)}-${ts}-(\\d+)${escapeRegex(ext)}$`)

  let maxSeq = 0
  for (const entry of fs.readdirSync(dir)) {
    const match = pattern.exec(entry)
    if (match) {
      const parsed = Number.parseInt(match[1], 10)
      if (Number.isSafeInteger(parsed) && parsed > maxSeq) {
        maxSeq = parsed
      }
    }
  }

  const key = `${path.resolve(dir)}|${prefix}|${ts}|${ext}`
  const prevMem = sequenceHighWaterMark.get(key) ?? 0
  const nextSeq = Math.max(maxSeq, prevMem) + 1
  sequenceHighWaterMark.set(key, nextSeq)

  return `${prefix}-${ts}-${String(nextSeq).padStart(3, '0')}${ext}`
}

export function hasSqliteMagicHeader(filePath: string): boolean {
  const stat = fs.statSync(filePath)
  if (stat.size < 100) {
    return false
  }
  const fd = fs.openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(16)
    const bytesRead = fs.readSync(fd, header, 0, 16, 0)
    return bytesRead === 16 && header.equals(SQLITE_HEADER_MAGIC)
  } finally {
    fs.closeSync(fd)
  }
}

export interface QuarantineResult {
  quarantineDir: string
  copiedFiles: string[]
}

export function quarantineDatabaseFiles(
  dbPath: string,
  corruptedBackupsDir: string,
  options?: {
    prefix?: string
    now?: Date
    profile?: ProfileId
    extraFiles?: readonly string[]
    diagnostics?: Record<string, unknown>
  }
): QuarantineResult {
  fs.mkdirSync(corruptedBackupsDir, { recursive: true })
  const folderName = allocateMonotonicName(
    corruptedBackupsDir,
    options?.prefix ?? 'corrupted',
    '',
    options?.now
  )
  const quarantineDir = path.join(corruptedBackupsDir, folderName)
  fs.mkdirSync(quarantineDir, { recursive: true })

  const resolvedProfile = options?.profile ?? inferProfileFromDbPath(dbPath)
  const companions = getSqliteCompanionPaths(dbPath)
  const allPossible = Array.from(
    new Set([
      companions.main,
      companions.wal,
      companions.shm,
      companions.journal,
      getRestoreMarkerPath(dbPath),
      getRestoreCandidatePath(dbPath),
      ...listRestoreOpDirsForDb(dbPath, resolvedProfile),
      ...(options?.extraFiles ?? [])
    ])
  )
  const copiedFiles: string[] = []
  const fileSizes: Record<string, number> = {}

  for (const src of allPossible) {
    if (!fs.existsSync(src)) continue
    const lstat = fs.lstatSync(src)
    if (lstat.isSymbolicLink()) continue
    const base = path.basename(src)
    const dest = path.join(quarantineDir, base)
    if (lstat.isDirectory()) {
      fs.cpSync(src, dest, { recursive: true, dereference: false })
      copiedFiles.push(base)
      fileSizes[base] = computeDirectorySizeBytes(dest)
    } else {
      fs.copyFileSync(src, dest)
      copiedFiles.push(base)
      fileSizes[base] = fs.statSync(dest).size
    }
  }

  // Diagnostic metadata ONLY — never log monetary values, holdings, or passphrases (Spec §3.1).
  const safeDiag = {
    quarantinedAt: (options?.now ?? new Date()).toISOString(),
    sourceDbFile: path.basename(dbPath),
    profile: resolvedProfile,
    copiedFiles,
    fileSizes,
    ...(options?.diagnostics ?? {})
  }
  fs.writeFileSync(
    path.join(quarantineDir, 'diagnostics.json'),
    JSON.stringify(safeDiag, null, 2),
    'utf-8'
  )

  return { quarantineDir, copiedFiles }
}

export interface VerifyCandidateOptions {
  maxSchemaVersion?: number
  expectedProfile?: ProfileId
  databaseSyncCtor?: typeof DatabaseSync
}

export interface CandidateVerificationResult {
  ok: boolean
  errors: string[]
  errorCode: IpcErrorCode | null
  ioErrorCode: string | null
  sqliteErrCode: number | null
  appId: string | null
  schemaVersion: number | null
  profile: ProfileId | null
  baseCurrency: CurrencyCode | null
}

function parseMetaJson(raw: string | undefined): unknown {
  if (raw === undefined) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function hasUniqueIndexOnColumns(
  db: DatabaseSync,
  tableName: string,
  expectedCols: readonly string[],
  requirePartialWhere?: RegExp
): boolean {
  const indexes = db
    .prepare(`PRAGMA index_list("${tableName}")`)
    .all() as Array<{ name: string; unique: number; partial?: number }>

  for (const idx of indexes) {
    if (idx.unique !== 1) continue
    const escapedIdx = idx.name.replace(/"/g, '""')
    const cols = (
      db.prepare(`PRAGMA index_info("${escapedIdx}")`).all() as Array<{
        seqno: number
        name: string | null
      }>
    )
      .sort((a, b) => a.seqno - b.seqno)
      .map((c) => c.name)

    if (
      cols.length === expectedCols.length &&
      cols.every((col, i) => col === expectedCols[i])
    ) {
      if (!requirePartialWhere) return true
      const row = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(idx.name) as { sql?: string | null } | undefined
      if (typeof row?.sql === 'string' && requirePartialWhere.test(row.sql)) {
        return true
      }
    }
  }
  return false
}

/**
 * Opens a candidate SQLite database strictly in read-only mode and validates:
 * - SQLite header magic & PRAGMA integrity_check
 * - PRAGMA foreign_key_check
 * - app_meta (app_id, schema_version <= maxSchemaVersion, profile match, valid base_currency enum)
 * - Complete v1 schema table set, critical columns (including `position_entries.split_ratio_micros`),
 *   foreign key declarations, and critical unique indexes (including bank-tx idempotency partial index)
 * - Core ledger & credit card accounting invariants (including LEFT JOIN 0-allocation, cash deduction,
 *   and same-currency / cross-currency repayment conservation — Hardening:)
 *
 * Preserves structured I/O & SQLite error codes (`EBUSY`, `EACCES`, `SQLITE_BUSY`) so callers
 * never misclassify transient file locks as corruption (Invariant:).
 */
export function verifyCandidateDatabase(
  candidateDbPath: string,
  options: VerifyCandidateOptions = {}
): CandidateVerificationResult {
  const maxSchemaVersion = options.maxSchemaVersion ?? CURRENT_SCHEMA_VERSION
  const expectedProfile = options.expectedProfile
  const Ctor =
    'databaseSyncCtor' in options && options.databaseSyncCtor !== undefined
      ? options.databaseSyncCtor
      : DatabaseSync

  const errors: string[] = []
  let errorCode: IpcErrorCode | null = null
  let ioErrorCode: string | null = null
  let sqliteErrCode: number | null = null
  let appId: string | null = null
  let schemaVersion: number | null = null
  let profile: ProfileId | null = null
  let baseCurrency: CurrencyCode | null = null

  const setErrorCode = (code: IpcErrorCode): void => {
    // Prioritize DB_FILE_LOCKED > PROFILE_MISMATCH > DB_SCHEMA_TOO_NEW > CORRUPTED_BACKUP
    if (errorCode === 'DB_FILE_LOCKED') return
    if (code === 'DB_FILE_LOCKED') {
      errorCode = code
      return
    }
    if (errorCode === 'PROFILE_MISMATCH') return
    if (code === 'PROFILE_MISMATCH') {
      errorCode = code
      return
    }
    if (errorCode === null) {
      errorCode = code
    }
  }

  let db: DatabaseSync | null = null
  try {
    if (!fs.existsSync(candidateDbPath)) {
      return {
        ok: false,
        errors: ['Candidate database file does not exist'],
        errorCode: 'NOT_FOUND',
        ioErrorCode: 'ENOENT',
        sqliteErrCode: null,
        appId,
        schemaVersion,
        profile,
        baseCurrency
      }
    }

    if (!hasSqliteMagicHeader(candidateDbPath)) {
      return {
        ok: false,
        errors: ['File is not a valid SQLite 3 database (invalid header or size < 100 bytes)'],
        errorCode: 'CORRUPTED_BACKUP',
        ioErrorCode: null,
        sqliteErrCode: null,
        appId,
        schemaVersion,
        profile,
        baseCurrency
      }
    }

    db = new Ctor(candidateDbPath, {
      readOnly: true,
      timeout: 2000,
      enableForeignKeyConstraints: true
    })

    // 1. PRAGMA integrity_check
    const icRows = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>
    const icMessages = icRows.map((r) => String(r.integrity_check ?? ''))
    if (!(icMessages.length === 1 && icMessages[0].toLowerCase() === 'ok')) {
      errors.push(`PRAGMA integrity_check failed: ${icMessages.join('; ')}`)
      setErrorCode('CORRUPTED_BACKUP')
    }

    // 2. PRAGMA foreign_key_check
    const fkRows = db.prepare('PRAGMA foreign_key_check').all()
    if (fkRows.length > 0) {
      errors.push(`PRAGMA foreign_key_check found ${fkRows.length} violation(s)`)
      setErrorCode('CORRUPTED_BACKUP')
    }

    // 3. Required tables check
    const existingTables = new Set(
      (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    )

    if (!existingTables.has('app_meta')) {
      errors.push('Missing required app_meta table')
      setErrorCode('CORRUPTED_BACKUP')
      return {
        ok: false,
        errors,
        errorCode,
        ioErrorCode,
        sqliteErrCode,
        appId,
        schemaVersion,
        profile,
        baseCurrency
      }
    }

    // 4. Metadata checks
    const metaRows = db.prepare('SELECT key, value_json FROM app_meta').all() as Array<{
      key: string
      value_json: string
    }>
    const metaMap = new Map(metaRows.map((r) => [r.key, r.value_json]))

    const rawAppId = parseMetaJson(metaMap.get(META_KEYS.APP_ID))
    appId = typeof rawAppId === 'string' ? rawAppId : null
    if (appId !== APP_ID) {
      errors.push(`Unexpected app_id "${String(appId)}" (expected "${APP_ID}")`)
      setErrorCode('CORRUPTED_BACKUP')
    }

    const rawSchemaVer = parseMetaJson(metaMap.get(META_KEYS.SCHEMA_VERSION))
    schemaVersion =
      typeof rawSchemaVer === 'number' && Number.isInteger(rawSchemaVer) ? rawSchemaVer : null
    if (schemaVersion === null || schemaVersion < 1) {
      errors.push(`Invalid schema_version "${String(rawSchemaVer)}"`)
      setErrorCode('CORRUPTED_BACKUP')
    } else if (schemaVersion > maxSchemaVersion) {
      errors.push(
        `Database schema_version (${schemaVersion}) is newer than supported (${maxSchemaVersion})`
      )
      setErrorCode('DB_SCHEMA_TOO_NEW')
    }

    const rawProfile = parseMetaJson(metaMap.get(META_KEYS.PROFILE))
    profile = rawProfile === 'real' || rawProfile === 'demo' ? rawProfile : null
    if (profile === null) {
      errors.push(`Missing or invalid app_meta.profile "${String(rawProfile)}"`)
      setErrorCode(expectedProfile ? 'PROFILE_MISMATCH' : 'CORRUPTED_BACKUP')
    } else if (expectedProfile && profile !== expectedProfile) {
      errors.push(
        `Database profile "${profile}" does not match expected profile "${expectedProfile}"`
      )
      setErrorCode('PROFILE_MISMATCH')
    }

    // R2 P1 #1: Validate base_currency against supported CURRENCIES enum
    const rawBaseCurrency = parseMetaJson(metaMap.get(META_KEYS.BASE_CURRENCY))
    if (typeof rawBaseCurrency === 'string' && VALID_CURRENCY_SET.has(rawBaseCurrency)) {
      baseCurrency = rawBaseCurrency as CurrencyCode
    } else {
      baseCurrency = null
      errors.push(`Invalid or unsupported app_meta.base_currency "${String(rawBaseCurrency)}"`)
      setErrorCode('CORRUPTED_BACKUP')
    }

    const requiredTables =
      schemaVersion === CURRENT_SCHEMA_VERSION || (schemaVersion !== null && schemaVersion >= 11)
        ? SCHEMA_V11_TABLES
        : schemaVersion !== null && schemaVersion >= 10
        ? SCHEMA_V10_TABLES
        : schemaVersion !== null && schemaVersion >= 9
          ? SCHEMA_V9_TABLES
        : schemaVersion !== null && schemaVersion >= 8
        ? SCHEMA_V8_TABLES
        : schemaVersion !== null && schemaVersion >= 7
        ? SCHEMA_V7_TABLES
        : schemaVersion !== null && schemaVersion >= 6
        ? SCHEMA_V6_TABLES
        : schemaVersion !== null && schemaVersion >= 5
          ? SCHEMA_V5_TABLES
          : schemaVersion !== null && schemaVersion >= 4
            ? SCHEMA_V4_TABLES
            : schemaVersion !== null && schemaVersion >= 3
              ? SCHEMA_V3_TABLES
              : SCHEMA_V1_TABLES
    const missingTables = requiredTables.filter((t) => !existingTables.has(t))
    if (missingTables.length > 0) {
      errors.push(`Missing required schema tables: ${missingTables.join(', ')}`)
      setErrorCode('CORRUPTED_BACKUP')
    }

    // 5. Structural schema constraints (columns, FKs, unique indexes) & core accounting invariants
    if (missingTables.length === 0) {
      // 5a. Required columns check (consolidated Gildstep v1.0.0 Schema v1 includes all columns!)
      const isConsolidatedV1 = schemaVersion === CURRENT_SCHEMA_VERSION
      for (const [tableName, reqCols] of Object.entries(REQUIRED_COLUMNS_BY_TABLE)) {
        const colSet = new Set(
          (
            db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
          ).map((c) => c.name)
        )
        const effectiveReqCols =
          tableName === 'position_entries' &&
          (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 2))
            ? [...reqCols, 'split_ratio_micros']
            : reqCols
        const missingCols = effectiveReqCols.filter((col) => !colSet.has(col))
        if (missingCols.length > 0) {
          errors.push(`Table "${tableName}" missing required column(s): ${missingCols.join(', ')}`)
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 3)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V3_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v3 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 4)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V4_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v4 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 5)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V5_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v5 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 6)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V6_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v6 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 7)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V7_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v7 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 8)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V8_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v8 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 9)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V9_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v9 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 10)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V10_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v10 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 11)) {
        for (const [tableName, reqCols] of Object.entries(REQUIRED_V11_COLUMNS_BY_TABLE)) {
          const colSet = new Set(
            (
              db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
            ).map((c) => c.name)
          )
          const missingCols = reqCols.filter((col) => !colSet.has(col))
          if (missingCols.length > 0) {
            errors.push(`Table "${tableName}" missing required v11 column(s): ${missingCols.join(', ')}`)
            setErrorCode('CORRUPTED_BACKUP')
          }
        }
      }

      // 5b. Foreign key declarations present on critical child tables
      // In Gildstep v1.0.0 (CURRENT_SCHEMA_VERSION = 1), the consolidated v1 schema includes
      // all tables (research_messages, sip_plans, ai_copilot_messages, etc.), so validate FKs
      // on every critical child table present in the database.
      const v1ConsolidatedOptionalFkTables = [
        'price_observations',
        'benchmark_points',
        'income_announcements',
        'taxonomy_nodes',
        'asset_taxonomy_assignments',
        'intel_items_cache',
        'decision_signals',
        'decision_signal_outcomes',
        'research_memory_entries',
        'research_messages',
        'sip_plans',
        'ai_copilot_messages'
      ]
      const effectiveFkTables: readonly string[] =
        schemaVersion !== null && schemaVersion >= 11
          ? [...REQUIRED_FK_TABLES, ...v1ConsolidatedOptionalFkTables]
          : schemaVersion === CURRENT_SCHEMA_VERSION
            ? [
                ...REQUIRED_FK_TABLES,
                ...v1ConsolidatedOptionalFkTables.filter((t) => existingTables.has(t))
              ]
            : schemaVersion !== null && schemaVersion >= 10
          ? [
              ...REQUIRED_FK_TABLES,
              'price_observations',
              'benchmark_points',
              'income_announcements',
              'taxonomy_nodes',
              'asset_taxonomy_assignments',
              'intel_items_cache',
              'decision_signals',
              'decision_signal_outcomes',
              'research_memory_entries',
              'research_messages'
            ]
          : schemaVersion !== null && schemaVersion >= 9
          ? [
              ...REQUIRED_FK_TABLES,
              'price_observations',
              'benchmark_points',
              'income_announcements',
              'taxonomy_nodes',
              'asset_taxonomy_assignments',
              'intel_items_cache',
              'decision_signals',
              'decision_signal_outcomes',
              'research_memory_entries'
            ]
          : schemaVersion !== null && schemaVersion >= 7
          ? [
              ...REQUIRED_FK_TABLES,
              'price_observations',
              'benchmark_points',
              'income_announcements',
              'taxonomy_nodes',
              'asset_taxonomy_assignments',
              'intel_items_cache',
              'decision_signals',
              'decision_signal_outcomes'
            ]
          : schemaVersion !== null && schemaVersion >= 6
          ? [
              ...REQUIRED_FK_TABLES,
              'price_observations',
              'benchmark_points',
              'income_announcements',
              'taxonomy_nodes',
              'asset_taxonomy_assignments',
              'intel_items_cache'
            ]
          : schemaVersion !== null && schemaVersion >= 5
            ? [
                ...REQUIRED_FK_TABLES,
                'price_observations',
                'benchmark_points',
                'income_announcements',
                'taxonomy_nodes',
                'asset_taxonomy_assignments'
              ]
            : schemaVersion !== null && schemaVersion >= 4
              ? [...REQUIRED_FK_TABLES, 'price_observations', 'benchmark_points']
              : schemaVersion !== null && schemaVersion >= 3
                ? [...REQUIRED_FK_TABLES, 'price_observations']
                : REQUIRED_FK_TABLES
      for (const fkTable of effectiveFkTables) {
        const fkDefs = db.prepare(`PRAGMA foreign_key_list("${fkTable}")`).all()
        if (fkDefs.length === 0) {
          errors.push(`Table "${fkTable}" is missing declared foreign key constraints`)
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      // 5c. Critical unique indexes (including bank-tx idempotency partial unique index!)
      if (
        !hasUniqueIndexOnColumns(
          db,
          'ledger_events',
          ['institution_code', 'external_account_ref', 'external_tx_id'],
          /WHERE\s+external_tx_id\s+IS\s+NOT\s+NULL/i
        )
      ) {
        errors.push(
          'Missing required partial unique index on ledger_events(institution_code, external_account_ref, external_tx_id) WHERE external_tx_id IS NOT NULL'
        )
        setErrorCode('CORRUPTED_BACKUP')
      }

      if (!hasUniqueIndexOnColumns(db, 'credit_card_statements', ['card_id', 'cycle_key'])) {
        errors.push('Missing required UNIQUE index on credit_card_statements(card_id, cycle_key)')
        setErrorCode('CORRUPTED_BACKUP')
      }

      if (!hasUniqueIndexOnColumns(db, 'obligation_instances', ['obligation_id', 'cycle_key'])) {
        errors.push('Missing required UNIQUE index on obligation_instances(obligation_id, cycle_key)')
        setErrorCode('CORRUPTED_BACKUP')
      }

      if (!hasUniqueIndexOnColumns(db, 'repayment_payments', ['idempotency_key'])) {
        errors.push('Missing required UNIQUE index on repayment_payments(idempotency_key)')
        setErrorCode('CORRUPTED_BACKUP')
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 3)) {
        if (!hasUniqueIndexOnColumns(db, 'instruments', ['canonical_key'])) {
          errors.push('Missing required UNIQUE index on instruments(canonical_key)')
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (
          !hasUniqueIndexOnColumns(db, 'price_observations', [
            'instrument_id',
            'trade_date',
            'price_type'
          ])
        ) {
          errors.push(
            'Missing required UNIQUE index on price_observations(instrument_id, trade_date, price_type)'
          )
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (!hasUniqueIndexOnColumns(db, 'checkin_batches', ['idempotency_key'])) {
          errors.push('Missing required UNIQUE index on checkin_batches(idempotency_key)')
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 4)) {
        if (!hasUniqueIndexOnColumns(db, 'benchmark_definitions', ['code'])) {
          errors.push('Missing required UNIQUE index on benchmark_definitions(code)')
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 5)) {
        if (!hasUniqueIndexOnColumns(db, 'taxonomy_dimensions', ['code'])) {
          errors.push('Missing required UNIQUE index on taxonomy_dimensions(code)')
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (!hasUniqueIndexOnColumns(db, 'taxonomy_nodes', ['dimension_id', 'code'])) {
          errors.push('Missing required UNIQUE index on taxonomy_nodes(dimension_id, code)')
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (
          !hasUniqueIndexOnColumns(db, 'asset_taxonomy_assignments', [
            'asset_id',
            'dimension_id',
            'node_id'
          ])
        ) {
          errors.push(
            'Missing required UNIQUE index on asset_taxonomy_assignments(asset_id, dimension_id, node_id)'
          )
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (!hasUniqueIndexOnColumns(db, 'watchlist_items', ['market', 'symbol', 'currency'])) {
          errors.push('Missing required UNIQUE index on watchlist_items(market, symbol, currency)')
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (!hasUniqueIndexOnColumns(db, 'fund_disclosures', ['fund_symbol', 'report_period'])) {
          errors.push('Missing required UNIQUE index on fund_disclosures(fund_symbol, report_period)')
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 6)) {
        if (!hasUniqueIndexOnColumns(db, 'intel_feeds', ['url'])) {
          errors.push('Missing required UNIQUE index on intel_feeds(url)')
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (
          !hasUniqueIndexOnColumns(
            db,
            'kol_portfolios',
            ['cik', 'report_period', 'accession_no'],
            /WHERE\s+cik\s+IS\s+NOT\s+NULL\s+AND\s+accession_no\s+IS\s+NOT\s+NULL/i
          )
        ) {
          errors.push(
            'Missing required partial UNIQUE index on kol_portfolios(cik, report_period, accession_no) WHERE cik IS NOT NULL AND accession_no IS NOT NULL'
          )
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      if (isConsolidatedV1 || (schemaVersion !== null && schemaVersion >= 7)) {
        if (
          !hasUniqueIndexOnColumns(db, 'reconciliation_locks', [
            'scope',
            'group_scope_key',
            'locked_through_date'
          ])
        ) {
          errors.push(
            'Missing required UNIQUE index on reconciliation_locks(scope, group_scope_key, locked_through_date)'
          )
          setErrorCode('CORRUPTED_BACKUP')
        }
        if (!hasUniqueIndexOnColumns(db, 'decision_signal_outcomes', ['signal_id', 'horizon_days'])) {
          errors.push('Missing required UNIQUE index on decision_signal_outcomes(signal_id, horizon_days)')
          setErrorCode('CORRUPTED_BACKUP')
        }
      }

      // 5d. Core accounting & ledger invariants
      const badNonInvestAssets = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM assets WHERE asset_class IN ('real_estate', 'liability') AND include_in_investment != 0"
        )
        .get() as { cnt: number }
      if (badNonInvestAssets.cnt > 0) {
        errors.push(`Found ${badNonInvestAssets.cnt} real_estate/liability asset(s) flagged include_in_investment`)
        setErrorCode('CORRUPTED_BACKUP')
      }

      const badStatements = db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM credit_card_statements WHERE statement_total_minor != (prior_balance_carried_minor + new_charges_minor + adjustments_minor)'
        )
        .get() as { cnt: number }
      if (badStatements.cnt > 0) {
        errors.push(`Found ${badStatements.cnt} credit_card_statements with mismatched totals`)
        setErrorCode('CORRUPTED_BACKUP')
      }

      // Hardening: LEFT JOIN catches active card repayments with 0 allocations as well as mismatched sums
      const badAllocations = db
        .prepare(
          `SELECT rp.id
           FROM repayment_payments rp
           LEFT JOIN payment_allocations pa ON pa.payment_id = rp.id
           WHERE rp.status = 'active' AND rp.target_kind = 'card_statement'
           GROUP BY rp.id, rp.bill_offset_minor
           HAVING COALESCE(SUM(pa.allocated_minor), 0) != rp.bill_offset_minor`
        )
        .all()
      if (badAllocations.length > 0) {
        errors.push(
          `Found ${badAllocations.length} active card repayment(s) with missing or mismatched payment_allocations`
        )
        setErrorCode('CORRUPTED_BACKUP')
      }

      // Hardening: Every active repayment MUST have a matching cash deduction entry & currency
      const badRepaymentCash = db
        .prepare(
          `SELECT rp.id
           FROM repayment_payments rp
           LEFT JOIN cash_entries ce
             ON ce.event_id = rp.ledger_event_id
            AND ce.currency = rp.cash_currency
            AND ce.entry_role = 'repayment'
           WHERE rp.status = 'active'
           GROUP BY rp.id, rp.cash_deducted_minor
           HAVING COUNT(ce.id) = 0 OR COALESCE(SUM(ce.amount_delta_minor), 0) != -rp.cash_deducted_minor`
        )
        .all()
      if (badRepaymentCash.length > 0) {
        errors.push(
          `Found ${badRepaymentCash.length} active repayment(s) missing matching cash deduction entry or currency`
        )
        setErrorCode('CORRUPTED_BACKUP')
      }

      // Hardening: Repayment conservation (same-currency exact equality & fx=1.0; cross-currency conversion consistency ±1 minor unit)
      const activeRepayments = db
        .prepare(
          `SELECT id, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros
           FROM repayment_payments
           WHERE status = 'active'`
        )
        .all() as Array<{
        id: string
        bill_currency: string
        bill_offset_minor: number
        cash_currency: string
        cash_deducted_minor: number
        fx_rate_micros: number
      }>
      let conservationFailures = 0
      for (const rp of activeRepayments) {
        if (!VALID_CURRENCY_SET.has(rp.bill_currency) || !VALID_CURRENCY_SET.has(rp.cash_currency)) {
          conservationFailures += 1
          continue
        }
        const conservation = validateRepaymentConservation({
          billCurrency: rp.bill_currency as CurrencyCode,
          billOffsetMinor: rp.bill_offset_minor,
          cashCurrency: rp.cash_currency as CurrencyCode,
          cashDeductedMinor: rp.cash_deducted_minor,
          fxRateMicros: rp.fx_rate_micros
        })
        if (!conservation.ok) {
          conservationFailures += 1
        }
      }
      if (conservationFailures > 0) {
        errors.push(
          `Found ${conservationFailures} active repayment(s) violating same-currency or cross-currency settlement conservation`
        )
        setErrorCode('CORRUPTED_BACKUP')
      }

      const hasSplitRatioCol = (
        db.prepare('PRAGMA table_info("position_entries")').all() as Array<{ name: string }>
      ).some((c) => c.name === 'split_ratio_micros')
      const ledgerEventCols = new Set(
        (db.prepare('PRAGMA table_info("ledger_events")').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      )
      const hasReversesEventCol = ledgerEventCols.has('reverses_event_id')
      const hasRelatedEventCol = ledgerEventCols.has('related_event_id')
      const reversedTargetExpr =
        hasReversesEventCol && hasRelatedEventCol
          ? 'COALESCE(reverses_event_id, related_event_id)'
          : hasReversesEventCol
            ? 'reverses_event_id'
            : hasRelatedEventCol
              ? 'related_event_id'
              : null
      const reversedIds = new Set(
        reversedTargetExpr
          ? (
              db
                .prepare(
                  `SELECT ${reversedTargetExpr} AS target_event_id FROM ledger_events WHERE event_type = 'REVERSAL' AND ${reversedTargetExpr} IS NOT NULL`
                )
                .all() as Array<{ target_event_id: string }>
            ).map((r) => r.target_event_id)
          : []
      )
      const posReplayRows = db
        .prepare(
          hasSplitRatioCol
            ? `SELECT pe.id AS pe_id, pe.asset_id, pe.account_id, pe.event_id, pe.quantity_delta_scaled, pe.split_ratio_micros, le.event_date, le.seq_in_day, le.event_type
               FROM position_entries pe
               JOIN ledger_events le ON le.id = pe.event_id
               WHERE pe.pending_status = 'settled'
               ORDER BY le.event_date ASC, le.seq_in_day ASC, le.id ASC, pe.id ASC`
            : `SELECT pe.id AS pe_id, pe.asset_id, pe.account_id, pe.event_id, pe.quantity_delta_scaled, NULL AS split_ratio_micros, le.event_date, le.seq_in_day, le.event_type
               FROM position_entries pe
               JOIN ledger_events le ON le.id = pe.event_id
               WHERE pe.pending_status = 'settled'
               ORDER BY le.event_date ASC, le.seq_in_day ASC, le.id ASC, pe.id ASC`
        )
        .all() as Array<{
        pe_id: string
        asset_id: string
        account_id: string
        event_id: string
        quantity_delta_scaled: number
        split_ratio_micros: number | null
        event_date: string
        seq_in_day: number
        event_type: string
      }>
      posReplayRows.sort((a, b) => {
        const cmp = compareChronologicalWithPriority(
          a.event_date,
          a.seq_in_day,
          a.event_type,
          a.event_id,
          b.event_date,
          b.seq_in_day,
          b.event_type,
          b.event_id
        )
        if (cmp !== 0) return cmp
        if (a.pe_id === b.pe_id) return 0
        return a.pe_id < b.pe_id ? -1 : 1
      })
      const qtyByBucket = new Map<string, bigint>()
      const oversoldBuckets = new Set<string>()
      const fxScaleBig = BigInt(FX_SCALE)
      for (const row of posReplayRows) {
        if (row.event_type === 'REVERSAL' || reversedIds.has(row.event_id)) {
          continue
        }
        const key = `${row.asset_id}::${row.account_id}`
        let qty = qtyByBucket.get(key) ?? 0n
        if (row.event_type === 'SPLIT' && row.split_ratio_micros != null && row.split_ratio_micros > 0) {
          qty = mulDivHalfEven(qty, BigInt(row.split_ratio_micros), fxScaleBig)
        } else {
          qty += BigInt(row.quantity_delta_scaled)
        }
        qtyByBucket.set(key, qty)
        if (qty < 0n) {
          oversoldBuckets.add(key)
        }
      }
      for (const [key, qty] of qtyByBucket.entries()) {
        if (qty < 0n) oversoldBuckets.add(key)
      }
      if (oversoldBuckets.size > 0) {
        errors.push(`Found ${oversoldBuckets.size} oversold negative position(s)`)
        setErrorCode('CORRUPTED_BACKUP')
      }

      const badCheckpoints = db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM cash_checkpoints WHERE frozen_balance_minor < 0 OR (observed_total_balance_minor >= 0 AND frozen_balance_minor > observed_total_balance_minor)'
        )
        .get() as { cnt: number }
      if (badCheckpoints.cnt > 0) {
        errors.push(`Found ${badCheckpoints.cnt} cash_checkpoints with invalid frozen balance`)
        setErrorCode('CORRUPTED_BACKUP')
      }

      const badObligationKinds = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM recurring_obligations WHERE kind NOT IN ('dca', 'fixed_maturity', 'other_mandatory')"
        )
        .get() as { cnt: number }
      if (badObligationKinds.cnt > 0) {
        errors.push(`Found ${badObligationKinds.cnt} recurring_obligations with unsupported kind`)
        setErrorCode('CORRUPTED_BACKUP')
      }
    }
  } catch (err) {
    const details = extractErrorDetails(err)
    ioErrorCode = details.ioErrorCode
    sqliteErrCode = details.sqliteErrCode
    errors.push(details.message)
    if (isFileLockError(err)) {
      setErrorCode('DB_FILE_LOCKED')
    } else {
      setErrorCode('CORRUPTED_BACKUP')
    }
  } finally {
    if (db && db.isOpen) {
      db.close()
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    errorCode: errors.length === 0 ? null : errorCode ?? 'CORRUPTED_BACKUP',
    ioErrorCode,
    sqliteErrCode,
    appId,
    schemaVersion,
    profile,
    baseCurrency
  }
}

function removeFileQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
  } catch {
    // ignore cleanup failure
  }
}

function removeDirQuietly(dirPath: string): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    }
  } catch {
    // ignore cleanup failure
  }
}

function cleanupSqliteCompanionFiles(dbPath: string): void {
  const c = getSqliteCompanionPaths(dbPath)
  removeFileQuietly(c.wal)
  removeFileQuietly(c.shm)
  removeFileQuietly(c.journal)
}

function fsyncFile(filePath: string): void {
  const fd = fs.openSync(filePath, 'r+')
  try {
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Strictly performs same-volume atomic file rename (Invariant:).
 * Never silently degrades to non-atomic copy+unlink during final publish or critical swap.
 */
function atomicRenameSameVolume(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.renameSync(src, dest)
}

/**
 * Cleans up stale plaintext/temp staging files inside per-profile staging directories
 * (`backups/auto/.staging/`, `backups/demo/.staging/`) and legacy temp markers in backup dirs.
 * NEVER touches `data/` or any `.restore-ops/` recovery journal directories!
 */
export function cleanupStaleStagingFiles(
  paths: FolioStoragePaths,
  profile?: ProfileId
): number {
  let removed = 0
  const profiles: ProfileId[] = profile ? [profile] : ['real', 'demo']

  for (const p of profiles) {
    const stagingDir = getProfileStagingDir(paths, p)
    if (fs.existsSync(stagingDir)) {
      for (const entry of fs.readdirSync(stagingDir)) {
        const full = path.join(stagingDir, entry)
        try {
          fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
          removed += 1
        } catch {
          // ignore locked/in-use temp file
        }
      }
    }

    const autoDir = getProfileAutoBackupDir(paths, p)
    if (fs.existsSync(autoDir)) {
      for (const entry of fs.readdirSync(autoDir)) {
        if (entry.startsWith('.staging-') || entry.startsWith('.hfexp-') || entry.startsWith('.fvexp-')) {
          const full = path.join(autoDir, entry)
          try {
            fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
            removed += 1
          } catch {
            // ignore
          }
        }
      }
    }
  }

  if (!profile && fs.existsSync(paths.backupsDir)) {
    for (const entry of fs.readdirSync(paths.backupsDir)) {
      if (
        entry.startsWith('.restore-stage-') ||
        entry.startsWith('.hfexport-stage-') ||
        entry.startsWith('.hfexp-') ||
        entry.startsWith('.fvexport-stage-') ||
        entry.startsWith('.fvexp-')
      ) {
        const full = path.join(paths.backupsDir, entry)
        try {
          fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
          removed += 1
        } catch {
          // ignore
        }
      }
    }
  }

  return removed
}

export interface CreateVerifiedBackupOptions {
  maxAutoBackups?: number
  maxFileBytes?: number
  preMigrationFromVersion?: number
  prefixOverride?: string
  now?: Date
  maxSchemaVersion?: number
  expectedProfile?: ProfileId
  verifyCandidate?: (stagingPath: string) => CandidateVerificationResult
}

/**
 * Synchronous online WAL-safe backup via SQLite `VACUUM INTO` -> read-only verification -> monotonic publish -> prune.
 * Plaintext staging lives inside `backupDir/.staging/` (same volume for atomic rename).
 * NEVER prunes existing backups if the new candidate fails verification (Spec §5.2).
 */
export function createVerifiedBackupSync(
  engine: SqliteEngine,
  backupDir: string,
  category: 'auto' | 'pre_migration',
  options: CreateVerifiedBackupOptions = {}
): BackupFileEntry {
  fs.mkdirSync(backupDir, { recursive: true })
  const stagingRoot = path.join(backupDir, '.staging')
  fs.mkdirSync(stagingRoot, { recursive: true })

  const now = options.now ?? new Date()
  const stagingPath = path.join(stagingRoot, `staging-${crypto.randomUUID()}.db`)

  try {
    engine.vacuumInto(stagingPath)

    const verifier =
      options.verifyCandidate ??
      ((p: string) =>
        verifyCandidateDatabase(p, {
          maxSchemaVersion: options.maxSchemaVersion,
          expectedProfile: options.expectedProfile
        }))
    const verification = verifier(stagingPath)
    if (!verification.ok) {
      throw new DbEngineError(
        verification.errorCode ?? 'CORRUPTED_BACKUP',
        `Backup verification failed: ${verification.errors.join('; ')}`
      )
    }

    // Enforce the same size limit used by backup drill and real restore BEFORE publishing or
    // rotating auto-backups, so oversized snapshots can never evict the last recoverable backup.
    const maxBytes = options.maxFileBytes ?? GSBACKUP_MAX_FILE_BYTES
    const stagedStat = fs.statSync(stagingPath)
    assertBackupSize(stagedStat.size, maxBytes)

    const prefix =
      options.prefixOverride ??
      (category === 'auto'
        ? 'auto'
        : `pre-v${options.preMigrationFromVersion ?? verification.schemaVersion ?? CURRENT_SCHEMA_VERSION}`)
    const fileName = allocateMonotonicName(backupDir, prefix, '.db', now)
    const finalPath = path.join(backupDir, fileName)

    fsyncFile(stagingPath)
    atomicRenameSameVolume(stagingPath, finalPath)
    cleanupSqliteCompanionFiles(stagingPath)

    if (category === 'auto') {
      const maxKeep = Math.max(1, options.maxAutoBackups ?? DEFAULT_MAX_AUTO_BACKUPS)
      const autoFiles = fs
        .readdirSync(backupDir)
        .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.db'))
        .sort()

      if (autoFiles.length > maxKeep) {
        const toDelete = autoFiles.slice(0, autoFiles.length - maxKeep)
        for (const oldFile of toDelete) {
          removeFileQuietly(path.join(backupDir, oldFile))
        }
      }
    }

    const stat = fs.statSync(finalPath)
    return {
      fileName,
      fullPath: finalPath,
      category,
      createdAt: now.toISOString(),
      sizeBytes: stat.size
    }
  } catch (err) {
    removeFileQuietly(stagingPath)
    cleanupSqliteCompanionFiles(stagingPath)
    throw err
  }
}

/**
 * Online WAL-safe backup via SQLite `VACUUM INTO` -> read-only verification -> monotonic publish -> prune.
 * Plaintext staging lives inside `backupDir/.staging/` (same volume for atomic rename).
 * NEVER prunes existing backups if the new candidate fails verification (Spec §5.2).
 */
export async function createVerifiedBackup(
  engine: SqliteEngine,
  backupDir: string,
  category: 'auto' | 'pre_migration',
  options: CreateVerifiedBackupOptions = {}
): Promise<BackupFileEntry> {
  return createVerifiedBackupSync(engine, backupDir, category, options)
}

export interface ParsedEncryptedFrame {
  header: EncryptedBackupHeader
  aadBytes: Buffer
  ciphertextOffset: number
  ciphertextLength: number
  authTagOffset: number
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0
}

const GSBACKUP_STREAM_CHUNK_BYTES = 64 * 1024

function readExactFromFd(fd: number, target: Buffer, position: number): number {
  let offset = 0
  while (offset < target.length) {
    const n = fs.readSync(fd, target, offset, target.length - offset, position + offset)
    if (n <= 0) break
    offset += n
  }
  return offset
}

function writeAllToFd(fd: number, data: Buffer): void {
  let offset = 0
  while (offset < data.length) {
    const written = fs.writeSync(fd, data, offset, data.length - offset)
    if (written <= 0) {
      throw new DbEngineError('IO_ERROR', 'Short write while writing encrypted backup stream')
    }
    offset += written
  }
}

function validateParsedEncryptedHeader(
  aadBytes: Buffer,
  headerJsonBuf: Buffer,
  totalLength: number,
  ciphertextOffset: number
): ParsedEncryptedFrame {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(headerJsonBuf.toString('utf8'))
  } catch (err) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Corrupted JSON in .gsbackup header', err)
  }

  const parsed = encryptedBackupHeaderSchema.safeParse(parsedJson)
  if (!parsed.success) {
    throw new DbEngineError(
      'CORRUPTED_BACKUP',
      `Invalid .gsbackup header fields: ${parsed.error.issues.map((i) => i.message).join('; ')}`
    )
  }

  const header = parsed.data
  if (!isPowerOfTwo(header.scryptN)) {
    throw new DbEngineError('CORRUPTED_BACKUP', `Invalid scryptN parameter: ${header.scryptN}`)
  }

  const estimatedMem = 128 * header.scryptN * header.scryptR * header.scryptP
  if (estimatedMem > GSBACKUP_SCRYPT_MAX_ESTIMATED_MEM || estimatedMem >= GSBACKUP_SCRYPT_MAXMEM) {
    throw new DbEngineError(
      'CORRUPTED_BACKUP',
      `scrypt memory requirement (${estimatedMem}) exceeds bounded DoS limit (${GSBACKUP_SCRYPT_MAX_ESTIMATED_MEM})`
    )
  }

  const salt = Buffer.from(header.saltBase64, 'base64')
  const iv = Buffer.from(header.ivBase64, 'base64')
  if (salt.length !== GSBACKUP_SALT_BYTES || iv.length !== GSBACKUP_IV_BYTES) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid salt or IV byte length in .gsbackup header')
  }

  const authTagOffset = totalLength - GSBACKUP_TAG_BYTES
  const ciphertextLength = authTagOffset - ciphertextOffset
  if (ciphertextLength <= 0) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Encrypted backup payload is empty or truncated')
  }

  return {
    header,
    aadBytes,
    ciphertextOffset,
    ciphertextLength,
    authTagOffset
  }
}

export function parseEncryptedBackupHeader(raw: Buffer): ParsedEncryptedFrame {
  const minLength = GSBACKUP_MAGIC.length + 4 + 2 + GSBACKUP_TAG_BYTES
  if (raw.length < minLength) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Encrypted backup file is truncated or too small')
  }

  if (!raw.subarray(0, GSBACKUP_MAGIC.length).equals(GSBACKUP_MAGIC)) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid .gsbackup magic header')
  }

  const headerLen = raw.readUInt32BE(GSBACKUP_MAGIC.length)
  const headerStart = GSBACKUP_MAGIC.length + 4
  const ciphertextOffset = headerStart + headerLen
  if (
    headerLen <= 0 ||
    headerLen > GSBACKUP_MAX_HEADER_BYTES ||
    ciphertextOffset + GSBACKUP_TAG_BYTES >= raw.length
  ) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid or truncated .gsbackup header length')
  }

  return validateParsedEncryptedHeader(
    raw.subarray(0, ciphertextOffset),
    raw.subarray(headerStart, ciphertextOffset),
    raw.length,
    ciphertextOffset
  )
}

function parseEncryptedBackupHeaderFromFd(fd: number, totalLength: number): ParsedEncryptedFrame {
  const minLength = GSBACKUP_MAGIC.length + 4 + 2 + GSBACKUP_TAG_BYTES
  if (totalLength < minLength) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Encrypted backup file is truncated or too small')
  }

  const prefixLen = GSBACKUP_MAGIC.length + 4
  const prefixBuf = Buffer.allocUnsafe(prefixLen)
  if (readExactFromFd(fd, prefixBuf, 0) !== prefixLen) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Encrypted backup file is truncated or too small')
  }
  if (!prefixBuf.subarray(0, GSBACKUP_MAGIC.length).equals(GSBACKUP_MAGIC)) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid .gsbackup magic header')
  }

  const headerLen = prefixBuf.readUInt32BE(GSBACKUP_MAGIC.length)
  const ciphertextOffset = prefixLen + headerLen
  if (
    headerLen <= 0 ||
    headerLen > GSBACKUP_MAX_HEADER_BYTES ||
    ciphertextOffset + GSBACKUP_TAG_BYTES >= totalLength
  ) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid or truncated .gsbackup header length')
  }

  const headerJsonBuf = Buffer.allocUnsafe(headerLen)
  if (readExactFromFd(fd, headerJsonBuf, prefixLen) !== headerLen) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Invalid or truncated .gsbackup header length')
  }

  const aadBytes = Buffer.concat([prefixBuf, headerJsonBuf])
  return validateParsedEncryptedHeader(aadBytes, headerJsonBuf, totalLength, ciphertextOffset)
}

function parseEncryptedBackupHeaderFromFile(filePath: string): {
  frame: ParsedEncryptedFrame
  sizeBytes: number
} {
  const fd = fs.openSync(filePath, 'r')
  try {
    const stat = fs.fstatSync(fd)
    return {
      frame: parseEncryptedBackupHeaderFromFd(fd, stat.size),
      sizeBytes: stat.size
    }
  } finally {
    fs.closeSync(fd)
  }
}

function streamCopyAndHashFile(
  srcPath: string,
  dstPath: string,
  maxFileBytes: number
): { sizeBytes: number; sha256: string } {
  const srcFd = fs.openSync(srcPath, 'r')
  let dstFd: number | null = null
  try {
    dstFd = fs.openSync(dstPath, 'w')
    const hash = crypto.createHash('sha256')
    const chunkBuf = Buffer.allocUnsafe(GSBACKUP_STREAM_CHUNK_BYTES)
    let totalBytes = 0
    while (true) {
      const n = fs.readSync(srcFd, chunkBuf, 0, chunkBuf.length, null)
      if (n <= 0) break
      totalBytes += n
      if (totalBytes > maxFileBytes) {
        throw new DbEngineError(
          'CORRUPTED_BACKUP',
          `Encrypted backup (${totalBytes} bytes) exceeds max allowed size (${maxFileBytes} bytes)`
        )
      }
      const slice = n === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, n)
      hash.update(slice)
      writeAllToFd(dstFd, slice)
    }
    fs.fsyncSync(dstFd)
    return { sizeBytes: totalBytes, sha256: hash.digest('hex') }
  } finally {
    fs.closeSync(srcFd)
    if (dstFd !== null) fs.closeSync(dstFd)
  }
}

function streamHashFile(filePath: string): { sizeBytes: number; sha256: string } {
  const fd = fs.openSync(filePath, 'r')
  try {
    const hash = crypto.createHash('sha256')
    const chunkBuf = Buffer.allocUnsafe(GSBACKUP_STREAM_CHUNK_BYTES)
    let totalBytes = 0
    while (true) {
      const n = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, null)
      if (n <= 0) break
      totalBytes += n
      const slice = n === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, n)
      hash.update(slice)
    }
    return { sizeBytes: totalBytes, sha256: hash.digest('hex') }
  } finally {
    fs.closeSync(fd)
  }
}

export interface PublishEncryptedBackupOptions {
  expectedProfile?: ProfileId
  maxFileBytes?: number
  beforeRenameCheck?: () => void | Promise<void>
  injectFailureBeforeRename?: () => void
  /** Test-only hook to corrupt bytes on the written target temp file before SHA-256 read-back verification. */
  injectTempFileCorruptionBeforeVerify?: (targetTmpPath: string) => void
}

/**
 * Atomically publishes a staged `.gsbackup` ciphertext file to `destPath` (Hardening:):
 * 1. Verifies source `.gsbackup` framing, AAD header, GCM tag length, optional profile, and computes SHA-256 digest.
 * 2. Streams ciphertext in 64 KiB chunks to a unique temp file in `path.dirname(destPath)` (same volume!) and calls `fsyncSync`.
 * 3. Streams back the `fsync`ed temp file and verifies FULL SHA-256 digest equality + header integrity
 *    (catching even same-length silent bit-flip corruption BEFORE replacing any pre-existing archive!).
 * 4. Runs optional `beforeRenameCheck` (e.g. session/epoch/ledgerGeneration re-check).
 * 5. Atomically replaces `destPath` via `fs.renameSync`.
 * On any error, cleans up ONLY the unique temp file so any pre-existing `destPath` archive stays intact!
 */
export async function publishEncryptedBackupAtomically(
  tempCipherPath: string,
  destPath: string,
  beforeRenameCheckOrOptions?: (() => void | Promise<void>) | PublishEncryptedBackupOptions
): Promise<{ filePath: string; sizeBytes: number; header: EncryptedBackupHeader; sha256: string }> {
  const opts: PublishEncryptedBackupOptions =
    typeof beforeRenameCheckOrOptions === 'function'
      ? { beforeRenameCheck: beforeRenameCheckOrOptions }
      : beforeRenameCheckOrOptions ?? {}

  const maxFileBytes = opts.maxFileBytes ?? GSBACKUP_MAX_FILE_BYTES
  if (!fs.existsSync(tempCipherPath)) {
    throw new DbEngineError('NOT_FOUND', `Staged encrypted backup not found: ${tempCipherPath}`)
  }

  const srcStat = fs.statSync(tempCipherPath)
  if (srcStat.size > maxFileBytes) {
    throw new DbEngineError(
      'CORRUPTED_BACKUP',
      `Encrypted backup (${srcStat.size} bytes) exceeds max allowed size (${maxFileBytes} bytes)`
    )
  }

  const { frame } = parseEncryptedBackupHeaderFromFile(tempCipherPath)
  if (opts.expectedProfile && frame.header.profile !== opts.expectedProfile) {
    throw new DbEngineError(
      'PROFILE_MISMATCH',
      `Encrypted backup profile "${frame.header.profile}" does not match expected profile "${opts.expectedProfile}"`
    )
  }

  const resolvedDest = path.resolve(destPath)
  const destDir = path.dirname(resolvedDest)
  fs.mkdirSync(destDir, { recursive: true })

  const targetTmpPath = path.join(
    destDir,
    `.gsbackup-pub-${process.pid}-${crypto.randomUUID()}.tmp`
  )

  try {
    const copied = streamCopyAndHashFile(tempCipherPath, targetTmpPath, maxFileBytes)

    opts.injectTempFileCorruptionBeforeVerify?.(targetTmpPath)

    // R2 P1 #2: Verify FULL SHA-256 read-back match on fsynced temp file BEFORE replacing destPath
    const readBack = streamHashFile(targetTmpPath)
    if (readBack.sizeBytes !== copied.sizeBytes || readBack.sha256 !== copied.sha256) {
      throw new DbEngineError(
        'CORRUPTED_BACKUP',
        'Published encrypted backup temp file failed full SHA-256 read-back verification'
      )
    }
    parseEncryptedBackupHeaderFromFile(targetTmpPath)

    // Final authorization / sessionEpoch / ledgerGeneration check before atomic publish
    await opts.beforeRenameCheck?.()
    opts.injectFailureBeforeRename?.()

    atomicRenameSameVolume(targetTmpPath, resolvedDest)

    return {
      filePath: resolvedDest,
      sizeBytes: copied.sizeBytes,
      header: frame.header,
      sha256: copied.sha256
    }
  } finally {
    removeFileQuietly(targetTmpPath)
  }
}

export interface ExportEncryptedBackupOptions {
  profile?: ProfileId
  paths?: FolioStoragePaths
  stagingDir?: string
  now?: Date
  maxFileBytes?: number
  beforeRenameCheck?: () => void | Promise<void>
}

export async function exportEncryptedBackup(
  engine: SqliteEngine,
  outPath: string,
  passphrase: string,
  options: ExportEncryptedBackupOptions = {}
): Promise<{ filePath: string; sizeBytes: number; header: EncryptedBackupHeader }> {
  if (typeof passphrase !== 'string' || passphrase.length < 6) {
    throw new DbEngineError(
      'VALIDATION_ERROR',
      'Passphrase must be at least 6 characters for encrypted backup export'
    )
  }

  const maxFileBytes = options.maxFileBytes ?? GSBACKUP_MAX_FILE_BYTES
  const resolvedOut = path.resolve(outPath)
  const profileHint = options.profile ?? 'real'

  // Invariant: Keep plaintext SQLite staging strictly isolated per-profile (never in shared root or user destDir!)
  let ownedTempPlainDir: string | null = null
  let plainStagingDir: string
  if (options.stagingDir) {
    plainStagingDir = options.stagingDir
    fs.mkdirSync(plainStagingDir, { recursive: true })
  } else if (options.paths) {
    plainStagingDir = getProfileStagingDir(options.paths, profileHint)
    fs.mkdirSync(plainStagingDir, { recursive: true })
  } else {
    ownedTempPlainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-plain-stage-'))
    plainStagingDir = ownedTempPlainDir
  }

  const stagingDbPath = path.join(plainStagingDir, `gsexp-${crypto.randomUUID()}.db`)
  const stagedCipherPath = path.join(plainStagingDir, `gsexp-${crypto.randomUUID()}.gsbackup.stage`)
  let derivedKey: Buffer | null = null

  try {
    engine.vacuumInto(stagingDbPath)
    const verification = verifyCandidateDatabase(stagingDbPath, {
      expectedProfile: options.profile
    })
    if (!verification.ok) {
      throw new DbEngineError(
        verification.errorCode ?? 'CORRUPTED_BACKUP',
        `Cannot export invalid database: ${verification.errors.join('; ')}`
      )
    }

    const salt = crypto.randomBytes(GSBACKUP_SALT_BYTES)
    const iv = crypto.randomBytes(GSBACKUP_IV_BYTES)
    const effectiveProfile = options.profile ?? verification.profile ?? 'real'

    const header: PortableEncryptedBackupHeader = {
      appId: APP_ID,
      cipher: 'aes-256-gcm',
      compression: 'none',
      createdAt: (options.now ?? new Date()).toISOString(),
      ivBase64: iv.toString('base64'),
      kdf: 'scrypt',
      keyLen: GSBACKUP_KEY_LEN,
      magic: 'GSBACKUP',
      profile: effectiveProfile,
      rulesVersion: 1,
      saltBase64: salt.toString('base64'),
      schemaVersion: verification.schemaVersion ?? CURRENT_SCHEMA_VERSION,
      scryptN: GSBACKUP_SCRYPT_N,
      scryptP: GSBACKUP_SCRYPT_P,
      scryptR: GSBACKUP_SCRYPT_R,
      syncProtocolVersion: 1,
      version: 1
    }

    const headerJsonBytes = Buffer.from(JSON.stringify(header), 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(headerJsonBytes.length, 0)
    const aadBytes = Buffer.concat([GSBACKUP_MAGIC, lenBuf, headerJsonBytes])

    // Write portable GSBACKUP v1 (scrypt NFC + HKDF-SHA256) so Android SyncCrypto.kt and
    // Desktop KeyManager.ts decrypt manual exports byte-for-byte with zero conversion!
    derivedKey = derivePortableGsbackupFileKey(passphrase, salt, {
      N: header.scryptN,
      r: header.scryptR,
      p: header.scryptP,
      keyLen: GSBACKUP_KEY_LEN
    })

    const plainStat = fs.statSync(stagingDbPath)
    const projectedSize = aadBytes.length + plainStat.size + GSBACKUP_TAG_BYTES
    if (projectedSize > maxFileBytes) {
      throw new DbEngineError(
        'CORRUPTED_BACKUP',
        `Encrypted backup exceeds maximum size limit (${maxFileBytes} bytes)`
      )
    }

    const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv)
    cipher.setAAD(aadBytes)

    // Stream plaintext SQLite -> AES-256-GCM ciphertext in 64 KiB chunks to keep peak RAM O(1).
    const srcFd = fs.openSync(stagingDbPath, 'r')
    let dstFd: number | null = null
    try {
      dstFd = fs.openSync(stagedCipherPath, 'w')
      writeAllToFd(dstFd, aadBytes)
      let writtenTotal = aadBytes.length

      const chunkBuf = Buffer.allocUnsafe(GSBACKUP_STREAM_CHUNK_BYTES)
      while (true) {
        const n = fs.readSync(srcFd, chunkBuf, 0, chunkBuf.length, null)
        if (n <= 0) break
        const encChunk = cipher.update(n === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, n))
        if (encChunk.length > 0) {
          writtenTotal += encChunk.length
          if (writtenTotal + GSBACKUP_TAG_BYTES > maxFileBytes) {
            throw new DbEngineError(
              'CORRUPTED_BACKUP',
              `Encrypted backup exceeds maximum size limit (${maxFileBytes} bytes)`
            )
          }
          writeAllToFd(dstFd, encChunk)
        }
      }

      const finalChunk = cipher.final()
      if (finalChunk.length > 0) {
        writtenTotal += finalChunk.length
        writeAllToFd(dstFd, finalChunk)
      }
      const authTag = cipher.getAuthTag()
      writtenTotal += authTag.length
      if (writtenTotal > maxFileBytes) {
        throw new DbEngineError(
          'CORRUPTED_BACKUP',
          `Encrypted backup exceeds maximum size limit (${maxFileBytes} bytes)`
        )
      }
      writeAllToFd(dstFd, authTag)
      fs.fsyncSync(dstFd)
    } finally {
      fs.closeSync(srcFd)
      if (dstFd !== null) fs.closeSync(dstFd)
    }

    const published = await publishEncryptedBackupAtomically(stagedCipherPath, resolvedOut, {
      expectedProfile: effectiveProfile,
      maxFileBytes,
      beforeRenameCheck: options.beforeRenameCheck
    })

    return {
      filePath: published.filePath,
      sizeBytes: published.sizeBytes,
      header: published.header
    }
  } finally {
    if (derivedKey) {
      derivedKey.fill(0)
    }
    removeFileQuietly(stagingDbPath)
    cleanupSqliteCompanionFiles(stagingDbPath)
    removeFileQuietly(stagedCipherPath)
    if (ownedTempPlainDir) {
      removeDirQuietly(ownedTempPlainDir)
    }
  }
}

export function decryptEncryptedBackupToFile(
  sourcePath: string,
  passphrase: string,
  destDbPath: string,
  options?: { maxFileBytes?: number; expectedProfile?: ProfileId }
): { header: EncryptedBackupHeader } {
  const maxFileBytes = options?.maxFileBytes ?? GSBACKUP_MAX_FILE_BYTES
  if (!fs.existsSync(sourcePath)) {
    throw new DbEngineError('NOT_FOUND', `Backup file not found: ${sourcePath}`)
  }

  const stat = fs.statSync(sourcePath)
  assertBackupSize(stat.size, maxFileBytes)

  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new DbEngineError('INVALID_PASSPHRASE', 'Passphrase is required to decrypt .gsbackup file')
  }

  const resolvedDest = path.resolve(destDbPath)
  const destDir = path.dirname(resolvedDest)
  fs.mkdirSync(destDir, { recursive: true })

  const tmpDecPath = path.join(destDir, `.gsdec-${process.pid}-${crypto.randomUUID()}.tmp`)
  const tmpGunzipPath = path.join(destDir, `.gsgz-${process.pid}-${crypto.randomUUID()}.tmp`)

  let srcFd: number | null = null
  let tmpFd: number | null = null
  let derivedKey: Buffer | null = null
  try {
    srcFd = fs.openSync(sourcePath, 'r')
    const fstat = fs.fstatSync(srcFd)
    assertBackupSize(fstat.size, maxFileBytes)
    const frame = parseEncryptedBackupHeaderFromFd(srcFd, fstat.size)

    const salt = Buffer.from(frame.header.saltBase64, 'base64')
    const iv = Buffer.from(frame.header.ivBase64, 'base64')
    const authTag = Buffer.allocUnsafe(GSBACKUP_TAG_BYTES)
    if (readExactFromFd(srcFd, authTag, frame.authTagOffset) !== GSBACKUP_TAG_BYTES) {
      throw new DbEngineError('CORRUPTED_BACKUP', 'Encrypted backup auth tag is truncated')
    }

    const portableHeader = frame.header as PortableEncryptedBackupHeader
    const isPortable = isPortableGsbackupHeader(portableHeader)

    try {
      derivedKey = isPortable
        ? derivePortableGsbackupFileKey(passphrase, salt, {
            N: frame.header.scryptN,
            r: frame.header.scryptR,
            p: frame.header.scryptP,
            keyLen: frame.header.keyLen
          })
        : crypto.scryptSync(passphrase, salt, frame.header.keyLen, {
            N: frame.header.scryptN,
            r: frame.header.scryptR,
            p: frame.header.scryptP,
            maxmem: GSBACKUP_SCRYPT_MAXMEM
          })
    } catch (kdfErr) {
      throw new DbEngineError(
        'CORRUPTED_BACKUP',
        'Failed to derive decryption key with backup KDF parameters',
        kdfErr
      )
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv)
    decipher.setAAD(frame.aadBytes)
    decipher.setAuthTag(authTag)

    // Stream AES-256-GCM decryption into an unexposed temp file; ONLY publish after `decipher.final()` verifies GCM tag!
    const isGzipped = portableHeader.compression === 'gzip'
    const streamTargetPath = isGzipped ? tmpGunzipPath : tmpDecPath
    const headBytes = Buffer.alloc(SQLITE_HEADER_MAGIC.length)
    let headFilled = 0
    let plainTotalBytes = 0

    try {
      tmpFd = fs.openSync(streamTargetPath, 'w')
      const chunkBuf = Buffer.allocUnsafe(GSBACKUP_STREAM_CHUNK_BYTES)
      let remaining = frame.ciphertextLength
      let position = frame.ciphertextOffset

      while (remaining > 0) {
        const toRead = Math.min(chunkBuf.length, remaining)
        const n = fs.readSync(srcFd, chunkBuf, 0, toRead, position)
        if (n <= 0) {
          throw new Error('Unexpected EOF while reading encrypted backup ciphertext')
        }
        remaining -= n
        position += n
        const decChunk = decipher.update(n === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, n))
        if (decChunk.length > 0) {
          plainTotalBytes += decChunk.length
          if (plainTotalBytes > maxFileBytes) {
            throw new Error('Decrypted backup payload exceeds maximum allowed size')
          }
          if (!isGzipped && headFilled < headBytes.length) {
            const copyLen = Math.min(headBytes.length - headFilled, decChunk.length)
            decChunk.copy(headBytes, headFilled, 0, copyLen)
            headFilled += copyLen
          }
          writeAllToFd(tmpFd, decChunk)
        }
      }

      const finalChunk = decipher.final()
      if (finalChunk.length > 0) {
        plainTotalBytes += finalChunk.length
        if (plainTotalBytes > maxFileBytes) {
          throw new Error('Decrypted backup payload exceeds maximum allowed size')
        }
        if (!isGzipped && headFilled < headBytes.length) {
          const copyLen = Math.min(headBytes.length - headFilled, finalChunk.length)
          finalChunk.copy(headBytes, headFilled, 0, copyLen)
          headFilled += copyLen
        }
        writeAllToFd(tmpFd, finalChunk)
      }
      fs.fsyncSync(tmpFd)
      fs.closeSync(tmpFd)
      tmpFd = null

      if (isGzipped) {
        const verifiedGz = fs.readFileSync(tmpGunzipPath)
        const inflated = zlib.gunzipSync(verifiedGz, { maxOutputLength: maxFileBytes })
        plainTotalBytes = inflated.length
        inflated.copy(headBytes, 0, 0, Math.min(headBytes.length, inflated.length))
        headFilled = Math.min(headBytes.length, inflated.length)
        fs.writeFileSync(tmpDecPath, inflated)
        fsyncFile(tmpDecPath)
      }
    } catch (err) {
      throw new DbEngineError(
        'INVALID_PASSPHRASE',
        'Passphrase is incorrect or encrypted backup header/ciphertext was tampered',
        err
      )
    }

    // Invariant: Verify AAD-authenticated profile matches expected target profile!
    if (options?.expectedProfile && frame.header.profile !== options.expectedProfile) {
      throw new DbEngineError(
        'PROFILE_MISMATCH',
        `Encrypted backup belongs to profile "${frame.header.profile}" and cannot be restored into "${options.expectedProfile}"`
      )
    }

    if (
      plainTotalBytes < 100 ||
      headFilled < SQLITE_HEADER_MAGIC.length ||
      !headBytes.equals(SQLITE_HEADER_MAGIC)
    ) {
      throw new DbEngineError(
        'CORRUPTED_BACKUP',
        'Decrypted payload is not a valid SQLite 3 database'
      )
    }

    atomicRenameSameVolume(tmpDecPath, resolvedDest)
    return { header: frame.header }
  } finally {
    if (srcFd !== null) fs.closeSync(srcFd)
    if (tmpFd !== null) fs.closeSync(tmpFd)
    if (derivedKey) {
      derivedKey.fill(0)
    }
    removeFileQuietly(tmpDecPath)
    removeFileQuietly(tmpGunzipPath)
  }
}

function isEncryptedBackupFile(sourcePath: string): boolean {
  if (sourcePath.toLowerCase().endsWith('.gsbackup')) {
    return true
  }
  const stat = fs.statSync(sourcePath)
  if (stat.size < GSBACKUP_MAGIC.length) return false
  const fd = fs.openSync(sourcePath, 'r')
  try {
    const buf = Buffer.alloc(GSBACKUP_MAGIC.length)
    const read = fs.readSync(fd, buf, 0, GSBACKUP_MAGIC.length, 0)
    return read === GSBACKUP_MAGIC.length && buf.equals(GSBACKUP_MAGIC)
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Stages a plain `.db` source file consistently into `stagedCandidatePath` (Hardening:):
 * - Rejects restoring directly from the target live DB path.
 * - If companion `-wal` / `-shm` / `-journal` exist alongside `sourcePath`, copies the entire
 *   source file set to an isolated staging subdir and executes SQLite `VACUUM INTO` so ALL
 *   committed uncheckpointed WAL transactions (e.g., last repayment + cash leg) are coalesced
 *   consistently without touching the user's source directory!
 */
export function stagePlainDbCandidate(
  sourcePath: string,
  targetDbPath: string,
  stagingDir: string,
  stagedCandidatePath: string,
  maxBytes = GSBACKUP_MAX_FILE_BYTES,
  copySource: (source: string, destination: string, size: number) => void =
    (source, destination) => fs.copyFileSync(source, destination)
): void {
  if (normalizePathForCompare(sourcePath) === normalizePathForCompare(targetDbPath)) {
    throw new DbEngineError(
      'CONFLICT',
      'Cannot restore a profile database directly from its own active live database file'
    )
  }

  const srcCompanions = getSqliteCompanionPaths(sourcePath)
  const existingSrcFiles = new Map<string, number>()
  for (const f of [srcCompanions.main, srcCompanions.wal, srcCompanions.shm, srcCompanions.journal]) {
    try {
      existingSrcFiles.set(f, fs.statSync(f).size)
    } catch (err) {
      if (f !== srcCompanions.main && (err as NodeJS.ErrnoException).code === 'ENOENT') continue
      if (isFileLockError(err)) {
        throw new DbEngineError('DB_FILE_LOCKED', `Source backup file is locked: ${path.basename(f)}`, err)
      }
      throw err
    }
  }
  assertBackupSize([...existingSrcFiles.values()].reduce((sum, size) => sum + size, 0), maxBytes)
  const stageFile = (source: string, destination: string): void => {
    const expectedSize = existingSrcFiles.get(source)!
    copySource(source, destination, expectedSize)
    if (fs.statSync(destination).size !== expectedSize) {
      throw new DbEngineError('CORRUPTED_BACKUP', 'Source backup changed during staging')
    }
  }

  if (existingSrcFiles.size === 1) {
    try {
      stageFile(srcCompanions.main, stagedCandidatePath)
    } catch (err) {
      if (isFileLockError(err)) {
        throw new DbEngineError('DB_FILE_LOCKED', `Source backup file is locked: ${sourcePath}`, err)
      }
      throw err
    }
    return
  }

  // Source has uncheckpointed WAL / rollback journal -> copy full file set into isolated dir and VACUUM INTO!
  const srcCopyDir = path.join(stagingDir, 'src-wal-copy')
  fs.mkdirSync(srcCopyDir, { recursive: true })
  const copyMain = path.join(srcCopyDir, path.basename(sourcePath))
  const hasRollbackJournal = existingSrcFiles.has(srcCompanions.journal)

  try {
    for (const f of existingSrcFiles.keys()) {
      stageFile(f, path.join(srcCopyDir, path.basename(f)))
    }
  } catch (err) {
    if (isFileLockError(err)) {
      throw new DbEngineError(
        'DB_FILE_LOCKED',
        `Source backup companion file is locked; retry once unlocked`,
        err
      )
    }
    throw err
  }

  if (!hasSqliteMagicHeader(copyMain)) {
    throw new DbEngineError('CORRUPTED_BACKUP', 'Source database header is invalid')
  }

  let srcDb: DatabaseSync | null = null
  try {
    srcDb = new DatabaseSync(copyMain, {
      readOnly: !hasRollbackJournal,
      timeout: 2000,
      enableForeignKeyConstraints: true
    })
    const escapedOut = path.resolve(stagedCandidatePath).replace(/'/g, "''")
    srcDb.exec(`VACUUM INTO '${escapedOut}'`)
  } catch (err) {
    if (isFileLockError(err)) {
      throw new DbEngineError('DB_FILE_LOCKED', 'Source database is locked during snapshot read', err)
    }
    throw new DbEngineError(
      'CORRUPTED_BACKUP',
      `Failed to snapshot source database with WAL/journal companions: ${err instanceof Error ? err.message : String(err)}`,
      err
    )
  } finally {
    if (srcDb && srcDb.isOpen) {
      srcDb.close()
    }
  }
}

// ---------------------------------------------------------------------------
// Profile-Scoped Role-Only Persistent Recovery Journal & Idempotent Rollback
// (Hardening:)
// ---------------------------------------------------------------------------

export const RESTORE_FILE_ROLES = ['main', 'wal', 'shm', 'journal'] as const
export type RestoreFileRole = (typeof RESTORE_FILE_ROLES)[number]
const VALID_ROLE_SET = new Set<string>(RESTORE_FILE_ROLES)

export const RESTORE_JOURNAL_PHASES = [
  'staged',
  'moving_old',
  'publishing_candidate',
  'verifying_new',
  'rolling_back',
  'rolled_back',
  'committed'
] as const
export type RestoreJournalPhase = (typeof RESTORE_JOURNAL_PHASES)[number]
const VALID_PHASE_SET = new Set<string>(RESTORE_JOURNAL_PHASES)

const ALLOWED_JOURNAL_KEYS = new Set<string>([
  'version',
  'opId',
  'profile',
  'phase',
  'movedOldRoles',
  'restoredOldRoles',
  'candidatePublished',
  'startedAt',
  'preservedOldBackupFileName'
])

/**
 * Role-only persistent restore journal stored strictly inside `data/.restore-ops/<profile>/<opId>/journal.json`.
 * Persists ZERO arbitrary file paths — all source/dest paths are reconstructed from trusted profile roots (Hardening:).
 */
export interface RestoreOpJournal {
  version: 2
  opId: string
  profile: ProfileId
  phase: RestoreJournalPhase
  movedOldRoles: RestoreFileRole[]
  restoredOldRoles: RestoreFileRole[]
  candidatePublished: boolean
  startedAt: string
  preservedOldBackupFileName: string | null
}

export interface TrustedRestoreOpPaths {
  profileOpsRoot: string
  opDir: string
  oldDir: string
  candidatePath: string
  journalPath: string
  getRoleLivePath: (role: RestoreFileRole) => string
  getRoleOldPath: (role: RestoreFileRole) => string
}

export function reconstructTrustedRestoreOpPaths(
  dataDir: string,
  profile: ProfileId,
  targetDbPath: string,
  opId: string
): TrustedRestoreOpPaths {
  if (!isValidRestoreOpId(opId)) {
    throw new DbEngineError('VALIDATION_ERROR', `Invalid restore operation ID "${opId}"`)
  }
  const profileOpsRoot = path.resolve(getProfileRestoreOpsRoot(dataDir, profile))
  const opDir = path.resolve(profileOpsRoot, opId)
  if (!isPathStrictlyInsideDir(opDir, profileOpsRoot)) {
    throw new DbEngineError('VALIDATION_ERROR', `Restore opDir escaped profile root`)
  }

  const oldDir = path.resolve(opDir, 'old')
  const candidatePath = path.resolve(opDir, 'candidate.db')
  const journalPath = path.resolve(opDir, 'journal.json')
  const companions = getSqliteCompanionPaths(path.resolve(targetDbPath))

  const getRoleLivePath = (role: RestoreFileRole): string => {
    if (!VALID_ROLE_SET.has(role)) {
      throw new DbEngineError('VALIDATION_ERROR', `Invalid restore file role "${String(role)}"`)
    }
    return companions[role]
  }

  const getRoleOldPath = (role: RestoreFileRole): string => {
    const live = getRoleLivePath(role)
    const oldPath = path.resolve(oldDir, path.basename(live))
    if (!isPathStrictlyInsideDir(oldPath, oldDir)) {
      throw new DbEngineError('VALIDATION_ERROR', `Restore old backup path escaped oldDir`)
    }
    return oldPath
  }

  return {
    profileOpsRoot,
    opDir,
    oldDir,
    candidatePath,
    journalPath,
    getRoleLivePath,
    getRoleOldPath
  }
}

export function verifyRestoreOpDirContainment(
  dataDir: string,
  profile: ProfileId,
  opDir: string
): { ok: true; opId: string } | { ok: false; error: string } {
  const opId = path.basename(opDir)
  if (!isValidRestoreOpId(opId)) {
    return { ok: false, error: `Invalid restore op directory name "${opId}"` }
  }
  const profileOpsRoot = path.resolve(getProfileRestoreOpsRoot(dataDir, profile))
  if (!fs.existsSync(profileOpsRoot) || !fs.existsSync(opDir)) {
    return { ok: false, error: 'Restore op directory or profile root does not exist' }
  }

  const rootLstat = fs.lstatSync(profileOpsRoot)
  const opLstat = fs.lstatSync(opDir)
  if (rootLstat.isSymbolicLink() || opLstat.isSymbolicLink() || !opLstat.isDirectory()) {
    return { ok: false, error: 'Restore op directory or root is a symbolic link or non-directory' }
  }

  const realRoot = fs.realpathSync(profileOpsRoot)
  const realOp = fs.realpathSync(opDir)
  if (!isPathStrictlyInsideDir(realOp, realRoot)) {
    return { ok: false, error: 'Restore op directory realpath escaped trusted profile root' }
  }

  const oldDir = path.join(opDir, 'old')
  if (fs.existsSync(oldDir)) {
    const oldLstat = fs.lstatSync(oldDir)
    if (oldLstat.isSymbolicLink() || !oldLstat.isDirectory()) {
      return { ok: false, error: 'Restore old/ directory is a symbolic link or non-directory' }
    }
    const realOld = fs.realpathSync(oldDir)
    if (!isPathStrictlyInsideDir(realOld, realOp)) {
      return { ok: false, error: 'Restore old/ realpath escaped opDir' }
    }
    for (const entry of fs.readdirSync(oldDir)) {
      const child = path.join(oldDir, entry)
      const childLstat = fs.lstatSync(child)
      if (childLstat.isSymbolicLink() || !childLstat.isFile()) {
        return { ok: false, error: `Restore old/ contains symbolic link or non-file "${entry}"` }
      }
      if (!isPathStrictlyInsideDir(fs.realpathSync(child), realOld)) {
        return { ok: false, error: `Restore old/ file "${entry}" escaped old/` }
      }
    }
  }

  return { ok: true, opId }
}

export function writeRestoreJournalAtomically(
  journalPath: string,
  journal: RestoreOpJournal
): void {
  const dir = path.dirname(journalPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${journalPath}.tmp-${process.pid}-${crypto.randomUUID()}`
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(journal, null, 2), 'utf-8')
    fsyncFile(tmpPath)
    atomicRenameSameVolume(tmpPath, journalPath)
  } finally {
    removeFileQuietly(tmpPath)
  }
}

export type ReadRestoreJournalResult =
  | { status: 'ok'; journal: RestoreOpJournal }
  | { status: 'missing' }
  | { status: 'file_locked'; error: string; ioErrorCode: string | null }
  | { status: 'invalid'; error: string }

/**
 * Strictly reads and validates a role-only `RestoreOpJournal` inside `data/.restore-ops/<profile>/<opId>/`.
 * Distinguishes `EACCES`/`EBUSY` (`file_locked`, zero quarantine) from corrupt/tampered journals (Hardening:).
 */
export function readRestoreOpJournalStrict(
  dataDir: string,
  expectedProfile: ProfileId,
  opDir: string,
  readTextFile: (filePath: string) => string = (p) => fs.readFileSync(p, 'utf-8')
): ReadRestoreJournalResult {
  try {
    const containment = verifyRestoreOpDirContainment(dataDir, expectedProfile, opDir)
    if (!containment.ok) {
      return { status: 'invalid', error: containment.error }
    }

    const journalPath = path.join(opDir, 'journal.json')
    if (!fs.existsSync(journalPath)) {
      return { status: 'missing' }
    }

    const jLstat = fs.lstatSync(journalPath)
    if (jLstat.isSymbolicLink() || !jLstat.isFile()) {
      return { status: 'invalid', error: 'Restore journal is a symbolic link or non-file' }
    }

    let rawText: string
    try {
      rawText = readTextFile(journalPath)
    } catch (readErr) {
      if (isFileLockError(readErr)) {
        const details = extractErrorDetails(readErr)
        return {
          status: 'file_locked',
          error: details.message,
          ioErrorCode: details.ioErrorCode
        }
      }
      return {
        status: 'invalid',
        error: readErr instanceof Error ? readErr.message : String(readErr)
      }
    }

    let parsedObj: unknown
    try {
      parsedObj = JSON.parse(rawText)
    } catch {
      return { status: 'invalid', error: 'Restore journal contains malformed JSON' }
    }

    if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
      return { status: 'invalid', error: 'Restore journal root must be a JSON object' }
    }

    const rec = parsedObj as Record<string, unknown>
    for (const key of Object.keys(rec)) {
      if (!ALLOWED_JOURNAL_KEYS.has(key)) {
        return { status: 'invalid', error: `Restore journal contains unexpected field "${key}"` }
      }
    }

    if (rec.version !== 2) {
      return { status: 'invalid', error: `Unsupported restore journal version "${String(rec.version)}"` }
    }
    if (typeof rec.opId !== 'string' || rec.opId !== containment.opId) {
      return { status: 'invalid', error: 'Restore journal opId does not match directory identity' }
    }
    if (rec.profile !== expectedProfile) {
      return {
        status: 'invalid',
        error: `Restore journal profile "${String(rec.profile)}" does not match expected "${expectedProfile}"`
      }
    }
    if (typeof rec.phase !== 'string' || !VALID_PHASE_SET.has(rec.phase)) {
      return { status: 'invalid', error: `Invalid restore journal phase "${String(rec.phase)}"` }
    }
    if (typeof rec.candidatePublished !== 'boolean') {
      return { status: 'invalid', error: 'Restore journal candidatePublished must be boolean' }
    }
    if (typeof rec.startedAt !== 'string' || rec.startedAt.length === 0) {
      return { status: 'invalid', error: 'Restore journal startedAt must be non-empty string' }
    }
    if (
      rec.preservedOldBackupFileName !== null &&
      typeof rec.preservedOldBackupFileName !== 'string'
    ) {
      return { status: 'invalid', error: 'Restore journal preservedOldBackupFileName invalid' }
    }

    if (!Array.isArray(rec.movedOldRoles) || !Array.isArray(rec.restoredOldRoles)) {
      return { status: 'invalid', error: 'Restore journal role lists must be arrays' }
    }

    const movedSet = new Set<RestoreFileRole>()
    for (const r of rec.movedOldRoles) {
      if (typeof r !== 'string' || !VALID_ROLE_SET.has(r) || movedSet.has(r as RestoreFileRole)) {
        return { status: 'invalid', error: `Invalid or duplicate movedOldRoles entry "${String(r)}"` }
      }
      movedSet.add(r as RestoreFileRole)
    }

    const restoredSet = new Set<RestoreFileRole>()
    for (const r of rec.restoredOldRoles) {
      if (
        typeof r !== 'string' ||
        !VALID_ROLE_SET.has(r) ||
        !movedSet.has(r as RestoreFileRole) ||
        restoredSet.has(r as RestoreFileRole)
      ) {
        return {
          status: 'invalid',
          error: `Invalid or out-of-set restoredOldRoles entry "${String(r)}"`
        }
      }
      restoredSet.add(r as RestoreFileRole)
    }

    return {
      status: 'ok',
      journal: {
        version: 2,
        opId: rec.opId,
        profile: expectedProfile,
        phase: rec.phase as RestoreJournalPhase,
        movedOldRoles: Array.from(movedSet),
        restoredOldRoles: Array.from(restoredSet),
        candidatePublished: rec.candidatePublished,
        startedAt: rec.startedAt,
        preservedOldBackupFileName: rec.preservedOldBackupFileName as string | null
      }
    }
  } catch (err) {
    if (isFileLockError(err)) {
      const details = extractErrorDetails(err)
      return {
        status: 'file_locked',
        error: details.message,
        ioErrorCode: details.ioErrorCode
      }
    }
    return {
      status: 'invalid',
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export function readRestoreOpJournal(
  opDir: string,
  expectedProfile?: ProfileId
): RestoreOpJournal | null {
  const inferredProfile =
    expectedProfile ??
    (path.basename(path.dirname(opDir)) === 'demo' ? 'demo' : 'real')
  const dataDir = path.dirname(path.dirname(path.dirname(opDir)))
  const res = readRestoreOpJournalStrict(dataDir, inferredProfile, opDir)
  return res.status === 'ok' ? res.journal : null
}

function cleanupRollbackTempsForOp(dataDir: string, opId: string): void {
  if (!fs.existsSync(dataDir)) return
  const prefix = `.rb-${opId}-`
  for (const entry of fs.readdirSync(dataDir)) {
    if (entry.startsWith(prefix) && entry.endsWith('.tmp')) {
      removeFileQuietly(path.join(dataDir, entry))
    }
  }
}

/**
 * Executes an idempotent, non-destructive rollback from immutable `old/` (Hardening:):
 * - NEVER moves/renames files out of `old/`! Always copies `old/<file>` -> unique temp file in `dataDir` -> `fsync` -> atomic `renameSync` into live path.
 * - Safe to interrupt and re-run any number of times (even after restoring `main` and crashing again before writing `rolled_back`!).
 * - Removes candidate-only companion files (`-wal`/`-shm`/`-journal` not present in `movedOldRoles`) ONLY when `candidatePublished === true`.
 * - NEVER deletes `opDir` or `old/` until caller proves the restored old DB opens and passes verification!
 */
export function executeIdempotentRollbackFromOld(params: {
  dataDir: string
  profile: ProfileId
  targetDbPath: string
  journal: RestoreOpJournal
  onAfterRoleRestored?: (role: RestoreFileRole) => void
}): void {
  const { dataDir, profile, targetDbPath, journal, onAfterRoleRestored } = params
  const trusted = reconstructTrustedRestoreOpPaths(dataDir, profile, targetDbPath, journal.opId)
  const containment = verifyRestoreOpDirContainment(dataDir, profile, trusted.opDir)
  if (!containment.ok) {
    throw new DbEngineError('CORRUPTED_BACKUP', `Rollback aborted: ${containment.error}`)
  }

  // Verify live target dataDir realpath integrity
  const realDataDir = fs.realpathSync(dataDir)

  journal.phase = 'rolling_back'
  writeRestoreJournalAtomically(trusted.journalPath, journal)

  // Step 1: Restore every moved role from immutable old/ via copy -> fsync -> atomic rename
  for (const role of RESTORE_FILE_ROLES) {
    if (!journal.movedOldRoles.includes(role)) continue
    const srcOld = trusted.getRoleOldPath(role)
    const destLive = trusted.getRoleLivePath(role)

    if (!fs.existsSync(srcOld)) {
      // Forward move crashed BEFORE relocating this role out of dataDir -> live file is already untouched!
      continue
    }

    if (fs.existsSync(destLive) && fs.lstatSync(destLive).isSymbolicLink()) {
      throw new DbEngineError('CORRUPTED_BACKUP', `Refusing rollback onto symbolic link ${path.basename(destLive)}`)
    }
    const realDestParent = fs.realpathSync(path.dirname(destLive))
    const canonicalDestLive = path.join(realDestParent, path.basename(destLive))
    if (!isPathStrictlyInsideDir(canonicalDestLive, realDataDir)) {
      throw new DbEngineError('CORRUPTED_BACKUP', `Rollback destination escaped dataDir`)
    }

    const rbTmp = path.join(dataDir, `.rb-${journal.opId}-${role}-${crypto.randomUUID()}.tmp`)
    try {
      fs.copyFileSync(srcOld, rbTmp)
      fsyncFile(rbTmp)
      atomicRenameSameVolume(rbTmp, destLive)
    } finally {
      removeFileQuietly(rbTmp)
    }

    // Hook fires AFTER atomic rename back to live path and BEFORE persisting restoredOldRoles/rolled_back
    // (pins Hardening:double-crash recovery test!)
    onAfterRoleRestored?.(role)

    if (!journal.restoredOldRoles.includes(role)) {
      journal.restoredOldRoles.push(role)
      writeRestoreJournalAtomically(trusted.journalPath, journal)
    }
  }

  // Step 2: If candidate had already been published, delete candidate-only companion files
  // (roles NOT in movedOldRoles) so failed WAL candidate never leaves stale companions next to old DB!
  if (journal.candidatePublished) {
    for (const compRole of ['wal', 'shm', 'journal'] as const) {
      if (!journal.movedOldRoles.includes(compRole)) {
        removeFileQuietly(trusted.getRoleLivePath(compRole))
      }
    }
  }

  cleanupRollbackTempsForOp(dataDir, journal.opId)
}

export type RestorePhase =
  | 'stage_validate_candidate'
  | 'enter_draining_and_await'
  | 'preserve_quiescent_old_db'
  | 'close_old_engine'
  | 'swap_files_and_clear_wal'
  | 'reopen_and_verify_new_db'
  | 'release_write_gate'

export interface RestoreBackupOptions {
  sourcePath: string
  passphrase?: string
  paths: FolioStoragePaths
  profile: ProfileId
  writeGate: WriteGateLike
  currentEngine: SqliteEngine | null
  currentDbHealth?: DbHealthState
  maxEncryptedFileBytes?: number
  /** Defaults to true; set false only for intentional Demo profile reset after staging fresh demo DB. */
  preserveOldBackup?: boolean
  onPhase?: (phase: RestorePhase) => void | Promise<void>
  /** Optional authorization / epoch re-check right after enterDraining() completes (Invariant:). */
  afterDrainCheck?: () => void | Promise<void>
  /** Optional authorization / epoch re-check right before atomic candidate publish (Invariant:). */
  beforeSwapCommitCheck?: () => void | Promise<void>
  migrateAfterRestore?: (engine: SqliteEngine) => void | Promise<void>
  /**
   * Optional hook invoked AFTER reopen/verify/migration succeed and BEFORE releasing `writeGate`
   * back to `'open'`, allowing callers to adopt the restored engine and rebuild repositories while
   * `writeGate` stays strictly `'draining'`.
   */
  onBeforeReleaseWriteGate?: (ctx: {
    engine: SqliteEngine
    health: DbHealthStatus
    preservedOldBackupPath: string | null
    restoredFromEncrypted: boolean
  }) => void | Promise<void>
  /**
   * When true, `restoreFromBackupAtomically` leaves `writeGate` in `'draining'` on success so the
   * caller can finish adopting the restored engine and explicitly call `writeGate.releaseToOpen()`.
   */
  keepWriteGateDraining?: boolean
  /** Test-only fault injection hook for per-file same-volume move during swap. */
  swapFileMover?: (src: string, dest: string, fileRole: RestoreFileRole | 'candidate') => void
  /** Test-only fault injection hook right after candidate publish before reopen verification completes. */
  injectFailureAfterCandidatePublish?: () => void
  /** Test-only fault injection hook right before persisting `phase = 'committed'` (while newEngine is open!). */
  injectFailureOnCommitJournal?: () => void
  /** Test-only hook invoked during rollback right after each role is restored from immutable `old/`. */
  onAfterRollbackRoleRestored?: (role: RestoreFileRole) => void
}

export interface RestoreBackupResult {
  engine: SqliteEngine
  health: DbHealthStatus
  preservedOldBackupPath: string | null
  restoredFromEncrypted: boolean
}

/**
 * Synchronous per-op-journaled swap core shared by `restoreFromBackupAtomically` and `ProfileManager.resetDemoProfile`
 * (Hardening:).
 */
export function swapVerifiedCandidateWithJournalSync(params: {
  stagedCandidatePath: string
  paths: FolioStoragePaths
  profile: ProfileId
  currentDbHealth: DbHealthState
  preservedOldBackupPath: string | null
  beforeSwapCommitCheckSync?: () => void
  swapFileMover?: (src: string, dest: string, fileRole: RestoreFileRole | 'candidate') => void
  injectFailureAfterCandidatePublish?: () => void
  injectFailureOnCommitJournal?: () => void
  onAfterRollbackRoleRestored?: (role: RestoreFileRole) => void
  postOpenVerify?: (newEngine: SqliteEngine) => void
}): { engine: SqliteEngine; health: DbHealthStatus } {
  const {
    stagedCandidatePath,
    paths,
    profile,
    currentDbHealth,
    preservedOldBackupPath,
    beforeSwapCommitCheckSync,
    swapFileMover,
    injectFailureAfterCandidatePublish,
    injectFailureOnCommitJournal,
    onAfterRollbackRoleRestored,
    postOpenVerify
  } = params

  const targetDbPath = getProfileDbPath(paths, profile)
  const opId = crypto.randomUUID()
  const trusted = reconstructTrustedRestoreOpPaths(paths.dataDir, profile, targetDbPath, opId)

  const moveSameVolume = (
    src: string,
    dest: string,
    role: RestoreFileRole | 'candidate'
  ): void => {
    if (swapFileMover) {
      swapFileMover(src, dest, role)
      return
    }
    atomicRenameSameVolume(src, dest)
  }

  fs.mkdirSync(paths.dataDir, { recursive: true })
  fs.mkdirSync(trusted.oldDir, { recursive: true })

  // Stage candidate onto targetDbPath's volume inside profile-scoped opDir BEFORE moving any old file
  fs.copyFileSync(stagedCandidatePath, trusted.candidatePath)
  fsyncFile(trusted.candidatePath)

  const opJournal: RestoreOpJournal = {
    version: 2,
    opId,
    profile,
    phase: 'staged',
    movedOldRoles: [],
    restoredOldRoles: [],
    candidatePublished: false,
    startedAt: new Date().toISOString(),
    preservedOldBackupFileName: preservedOldBackupPath ? path.basename(preservedOldBackupPath) : null
  }
  writeRestoreJournalAtomically(trusted.journalPath, opJournal)

  let newEngine: SqliteEngine | null = null

  try {
    // Move existing companion files into immutable opDir/old/ one-by-one, recording role BEFORE move
    opJournal.phase = 'moving_old'
    writeRestoreJournalAtomically(trusted.journalPath, opJournal)

    for (const role of RESTORE_FILE_ROLES) {
      const livePath = trusted.getRoleLivePath(role)
      if (!fs.existsSync(livePath)) continue
      const oldBackupPath = trusted.getRoleOldPath(role)
      opJournal.movedOldRoles.push(role)
      writeRestoreJournalAtomically(trusted.journalPath, opJournal)
      moveSameVolume(livePath, oldBackupPath, role)
    }

    beforeSwapCommitCheckSync?.()

    // Atomic same-volume candidate publish
    opJournal.phase = 'publishing_candidate'
    writeRestoreJournalAtomically(trusted.journalPath, opJournal)

    moveSameVolume(trusted.candidatePath, targetDbPath, 'candidate')
    cleanupSqliteCompanionFiles(targetDbPath)

    opJournal.candidatePublished = true
    opJournal.phase = 'verifying_new'
    writeRestoreJournalAtomically(trusted.journalPath, opJournal)

    injectFailureAfterCandidatePublish?.()

    // Reopen & verify new DB; ALWAYS close newEngine if ANY verification or commit-journal write fails (R2 #01!)
    newEngine = new SqliteEngine(targetDbPath)
    const ic = newEngine.pragmaIntegrityCheck()
    if (!ic.ok) {
      throw new DbEngineError(
        'CORRUPTED_BACKUP',
        `Reopened database failed integrity_check: ${ic.messages.join('; ')}`
      )
    }
    const fk = newEngine.pragmaForeignKeyCheck()
    if (!fk.ok) {
      throw new DbEngineError(
        'CORRUPTED_BACKUP',
        `Reopened database failed foreign_key_check (${fk.violations.length} violations)`
      )
    }
    const profRow = newEngine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.PROFILE
    )
    const reopenedProfile = parseMetaJson(profRow?.value_json)
    if (reopenedProfile !== profile) {
      throw new DbEngineError(
        'PROFILE_MISMATCH',
        `Reopened database profile "${String(reopenedProfile)}" does not match "${profile}"`
      )
    }
    postOpenVerify?.(newEngine)

    injectFailureOnCommitJournal?.()

    opJournal.phase = 'committed'
    writeRestoreJournalAtomically(trusted.journalPath, opJournal)

    // Phase 7 cleanup strictly AFTER commit verification: remove ONLY ops inside THIS profile's owned root!
    removeDirQuietly(trusted.opDir)
    removeFileQuietly(getRestoreMarkerPath(targetDbPath))
    removeFileQuietly(getRestoreCandidatePath(targetDbPath))
    for (const staleOpDir of listRestoreOpDirsForProfile(paths.dataDir, profile)) {
      const check = verifyRestoreOpDirContainment(paths.dataDir, profile, staleOpDir)
      if (check.ok) {
        removeDirQuietly(staleOpDir)
      }
    }

    const health: DbHealthStatus = {
      state: 'healthy',
      profile,
      dbPath: targetDbPath,
      engineKind: 'node:sqlite',
      quarantineDir: null,
      writeGate: 'open',
      errorCode: null,
      message: null,
      detectedSchemaVersion: CURRENT_SCHEMA_VERSION,
      expectedSchemaVersion: CURRENT_SCHEMA_VERSION
    }
    return { engine: newEngine, health }
  } catch (err) {
    // R2 #01: Close newEngine handle FIRST before touching any file in rollback!
    if (newEngine) {
      try {
        if (newEngine.isOpen()) {
          newEngine.close()
        }
      } catch {
        // ignore close failure
      }
      newEngine = null
    }

    // R2 #01: Idempotent non-destructive rollback from immutable old/!
    // Never delete opDir (and its immutable old/) until the entire restored old DB reopens cleanly!
    let rollbackVerifiedClean = false
    try {
      executeIdempotentRollbackFromOld({
        dataDir: paths.dataDir,
        profile,
        targetDbPath,
        journal: opJournal,
        onAfterRoleRestored: onAfterRollbackRoleRestored
      })

      if (opJournal.movedOldRoles.length === 0) {
        rollbackVerifiedClean = true
      } else if (currentDbHealth === 'corrupted_readonly') {
        rollbackVerifiedClean = opJournal.movedOldRoles.every((r) =>
          fs.existsSync(trusted.getRoleLivePath(r))
        )
      } else if (fs.existsSync(targetDbPath)) {
        const oldCheck = verifyCandidateDatabase(targetDbPath, { expectedProfile: profile })
        rollbackVerifiedClean = oldCheck.ok
      }
    } catch {
      rollbackVerifiedClean = false
    }

    if (rollbackVerifiedClean) {
      try {
        opJournal.phase = 'rolled_back'
        writeRestoreJournalAtomically(trusted.journalPath, opJournal)
      } catch {
        // ignore
      }
      removeDirQuietly(trusted.opDir)
    }
    // If !rollbackVerifiedClean: KEEP opDir (with journal.json + immutable old/) intact on disk!

    throw err
  }
}

/**
 * Drain-before-snapshot atomic restore with profile-scoped role-only persistent recovery journal
 * (Spec V2.2 §5.2, Hardening:, Hardening:).
 */
export async function restoreFromBackupAtomically(
  options: RestoreBackupOptions
): Promise<RestoreBackupResult> {
  const {
    sourcePath,
    passphrase,
    paths,
    profile,
    writeGate,
    currentEngine,
    currentDbHealth = 'healthy',
    preserveOldBackup = true,
    onPhase,
    afterDrainCheck,
    beforeSwapCommitCheck,
    migrateAfterRestore,
    onBeforeReleaseWriteGate,
    keepWriteGateDraining = false,
    swapFileMover,
    injectFailureAfterCandidatePublish,
    injectFailureOnCommitJournal,
    onAfterRollbackRoleRestored
  } = options

  // Invariant: NEVER quarantine, move, or overwrite a locked database!
  if (currentDbHealth === 'file_locked') {
    throw new DbEngineError(
      'DB_FILE_LOCKED',
      'Cannot restore, quarantine, or overwrite a locked database; retry opening once the file lock clears'
    )
  }

  const maxBytes = options.maxEncryptedFileBytes ?? GSBACKUP_MAX_FILE_BYTES
  if (!fs.existsSync(sourcePath)) {
    throw new DbEngineError('NOT_FOUND', `Backup file does not exist: ${sourcePath}`)
  }

  const stageId = crypto.randomUUID()
  const profileStagingRoot = getProfileStagingDir(paths, profile)
  fs.mkdirSync(profileStagingRoot, { recursive: true })
  const stagingDir = fs.mkdtempSync(path.join(profileStagingRoot, `restore-${stageId}-`))
  const stagedCandidatePath = path.join(stagingDir, 'candidate.db')

  const targetDbPath = getProfileDbPath(paths, profile)
  let restoredFromEncrypted = false
  let enteredDraining = false
  let oldEngineClosed = false
  const priorWriteGateState = writeGate.getState()
  let preservedOldBackupPath: string | null = null

  try {
    // Phase 1: Stage & validate candidate completely in isolation (ZERO touch on writeGate or dataDir!)
    await onPhase?.('stage_validate_candidate')
    const encrypted = isEncryptedBackupFile(sourcePath)
    if (encrypted) {
      restoredFromEncrypted = true
      decryptEncryptedBackupToFile(sourcePath, passphrase ?? '', stagedCandidatePath, {
        maxFileBytes: maxBytes,
        expectedProfile: profile
      })
    } else {
      // R2 #04: Consistently snapshot plain .db sources including any uncheckpointed WAL/journal companions!
      stagePlainDbCandidate(sourcePath, targetDbPath, stagingDir, stagedCandidatePath, maxBytes)
    }

    // Invariant:+ R2 #20 + R2 P1 #1: Strictly verify profile, schema constraints & invariants BEFORE draining!
    const candidateCheck = verifyCandidateDatabase(stagedCandidatePath, {
      expectedProfile: profile
    })
    if (!candidateCheck.ok) {
      if (candidateCheck.errorCode === 'PROFILE_MISMATCH' || candidateCheck.profile !== profile) {
        throw new DbEngineError(
          'PROFILE_MISMATCH',
          `Backup profile "${String(candidateCheck.profile)}" does not match target profile "${profile}"`
        )
      }
      if (candidateCheck.errorCode === 'DB_FILE_LOCKED') {
        throw new DbEngineError(
          'DB_FILE_LOCKED',
          `Backup candidate is locked: ${candidateCheck.errors.join('; ')}`
        )
      }
      throw new DbEngineError(
        candidateCheck.errorCode ?? 'CORRUPTED_BACKUP',
        `Backup candidate failed verification: ${candidateCheck.errors.join('; ')}`
      )
    }

    // Phase 2: Enter draining & await all in-flight writes
    enteredDraining = true
    await onPhase?.('enter_draining_and_await')
    await writeGate.enterDraining()
    await afterDrainCheck?.()

    // Phase 3: Preserve final quiescent old DB (strictly isolated by profile)
    await onPhase?.('preserve_quiescent_old_db')
    if (preserveOldBackup) {
      const preRestoreDir =
        profile === 'demo'
          ? path.join(paths.demoBackupsDir, 'pre-restore')
          : paths.preMigrationBackupsDir
      const corruptedPreserveDir =
        profile === 'demo'
          ? path.join(paths.demoBackupsDir, 'corrupted')
          : paths.corruptedBackupsDir

      if (currentEngine && currentEngine.isOpen() && currentDbHealth !== 'corrupted_readonly') {
        const preserved = await createVerifiedBackup(
          currentEngine,
          preRestoreDir,
          'pre_migration',
          { prefixOverride: 'pre-restore', expectedProfile: profile }
        )
        preservedOldBackupPath = preserved.fullPath
      } else if (listExistingDbArtifacts(targetDbPath, profile).length > 0) {
        const existingCompanions = getSqliteCompanionPaths(targetDbPath)
        for (const f of [
          existingCompanions.main,
          existingCompanions.wal,
          existingCompanions.shm,
          existingCompanions.journal
        ]) {
          if (!fs.existsSync(f)) continue
          try {
            const fd = fs.openSync(f, 'r')
            fs.closeSync(fd)
          } catch (probeErr) {
            if (isFileLockError(probeErr)) {
              throw new DbEngineError(
                'DB_FILE_LOCKED',
                `Target database file is locked (${path.basename(f)}); refusing quarantine/restore`,
                probeErr
              )
            }
          }
        }

        const quarantined = quarantineDatabaseFiles(targetDbPath, corruptedPreserveDir, {
          prefix: 'corrupted-pre-restore',
          profile,
          diagnostics: {
            reason: 'Preserved existing database file set prior to restore from backup'
          }
        })
        preservedOldBackupPath = quarantined.quarantineDir
      }
    }

    // Phase 4: Close old engine handle
    await onPhase?.('close_old_engine')
    if (currentEngine && currentEngine.isOpen()) {
      currentEngine.close()
      oldEngineClosed = true
    }

    // Async pre-swap authorization check (Invariant:)
    await beforeSwapCommitCheck?.()

    // Phase 5 & 6: Profile-scoped role-only persistent journal swap & reopen verification
    // If restoring a valid older-version backup (e.g. v1 -> v2) without a custom migrateAfterRestore hook,
    // migrate atomically inside postOpenVerify BEFORE journal commit so any failure rolls back cleanly.
    let postOpenMigrate: ((eng: SqliteEngine) => void) | undefined
    if (
      !migrateAfterRestore &&
      candidateCheck.schemaVersion !== null &&
      candidateCheck.schemaVersion < CURRENT_SCHEMA_VERSION
    ) {
      const { runMigrationsIfNeededSync, getProfilePreMigrationDir } = await import('./migrations')
      postOpenMigrate = (eng: SqliteEngine) => {
        runMigrationsIfNeededSync(eng, {
          preMigrationDir: getProfilePreMigrationDir(paths, profile),
          targetVersion: CURRENT_SCHEMA_VERSION
        })
      }
    }

    await onPhase?.('swap_files_and_clear_wal')
    const swapped = swapVerifiedCandidateWithJournalSync({
      stagedCandidatePath,
      paths,
      profile,
      currentDbHealth,
      preservedOldBackupPath,
      swapFileMover,
      injectFailureAfterCandidatePublish,
      injectFailureOnCommitJournal,
      onAfterRollbackRoleRestored,
      postOpenVerify: postOpenMigrate
    })

    await onPhase?.('reopen_and_verify_new_db')
    if (migrateAfterRestore) {
      try {
        await migrateAfterRestore(swapped.engine)
      } catch (migErr) {
        swapped.engine.close()
        throw migErr
      }
    }

    if (onBeforeReleaseWriteGate) {
      try {
        await onBeforeReleaseWriteGate({
          engine: swapped.engine,
          health: swapped.health,
          preservedOldBackupPath,
          restoredFromEncrypted
        })
      } catch (hookErr) {
        try {
          if (swapped.engine.isOpen()) {
            swapped.engine.close()
          }
        } catch {
          // ignore close failure
        }
        throw hookErr
      }
    }

    // Phase 7: Release write gate (unless caller explicitly requested keepWriteGateDraining)
    if (!keepWriteGateDraining) {
      writeGate.releaseToOpen()
      await onPhase?.('release_write_gate')
    }

    return {
      engine: swapped.engine,
      health: swapped.health,
      preservedOldBackupPath,
      restoredFromEncrypted
    }
  } catch (err) {
    if (enteredDraining) {
      if (oldEngineClosed || priorWriteGateState === 'frozen_readonly') {
        writeGate.enterFrozenReadOnly()
      } else {
        writeGate.releaseToOpen()
      }
    }
    throw err
  } finally {
    removeDirQuietly(stagingDir)
  }
}

function computeDirectorySizeBytes(dirPath: string): number {
  let total = 0
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isFile()) {
      total += fs.statSync(full).size
    } else if (entry.isDirectory()) {
      total += computeDirectorySizeBytes(full)
    }
  }
  return total
}

export type AutoBackupTriggerReason =
  | 'daily'
  | 'pre_db_upgrade'
  | 'pre_batch_import'
  | 'pre_large_historical_recalc'

export interface TriggeredAutoBackupOptions {
  /** When configured, writes passphrase-encrypted `.gsbackup`; otherwise writes verified app-private SQLite `.db` snapshot. */
  recoveryPassphrase?: string | null
  now?: Date
  maxKeep?: number
}

export interface TriggeredAutoBackupEntry extends BackupFileEntry {
  trigger: AutoBackupTriggerReason
  format: 'sqlite' | 'gsbackup'
}

/**
 * Executes one of the 4 automatic local backup triggers (Spec §6.5):
 * 1. `daily` — daily automatic local snapshot
 * 2. `pre_db_upgrade` — before database schema or app upgrade
 * 3. `pre_batch_import` — before CSV / broker batch import commit
 * 4. `pre_large_historical_recalc` — before bulk historical recalculation or backfill calibration
 *
 * Uses verified app-private SQLite snapshots before a Recovery Passphrase is configured,
 * and upgrades automatically to passphrase-encrypted `.gsbackup` archives once configured.
 */
export async function createTriggeredAutoBackup(
  engine: SqliteEngine,
  paths: FolioStoragePaths,
  trigger: AutoBackupTriggerReason,
  options: TriggeredAutoBackupOptions = {}
): Promise<TriggeredAutoBackupEntry> {
  const now = options.now ?? new Date()
  const maxKeep = Math.max(1, options.maxKeep ?? DEFAULT_MAX_AUTO_BACKUPS)
  const isUpgrade = trigger === 'pre_db_upgrade'
  const targetDir = isUpgrade ? paths.preMigrationBackupsDir : paths.autoBackupsDir
  const category: 'auto' | 'pre_migration' = isUpgrade ? 'pre_migration' : 'auto'
  const prefix = isUpgrade ? 'pre-db-upgrade' : `auto-${trigger}`
  const passphrase =
    typeof options.recoveryPassphrase === 'string' && options.recoveryPassphrase.trim().length >= 6
      ? options.recoveryPassphrase
      : null

  fs.mkdirSync(targetDir, { recursive: true })

  if (passphrase) {
    const fileName = allocateMonotonicName(targetDir, prefix, '.gsbackup', now)
    const finalPath = path.join(targetDir, fileName)
    const exported = await exportEncryptedBackup(engine, finalPath, passphrase, {
      profile: 'real',
      paths,
      now
    })

    if (category === 'auto') {
      const matching = fs
        .readdirSync(targetDir)
        .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.gsbackup'))
        .sort()
      const excess = matching.length - maxKeep
      for (let i = 0; i < excess; i += 1) {
        removeFileQuietly(path.join(targetDir, matching[i]))
      }
    }

    return {
      fileName,
      fullPath: exported.filePath,
      category,
      createdAt: now.toISOString(),
      sizeBytes: exported.sizeBytes,
      trigger,
      format: 'gsbackup'
    }
  }

  const sqliteEntry = createVerifiedBackupSync(engine, targetDir, category, {
    prefixOverride: prefix,
    maxAutoBackups: maxKeep,
    expectedProfile: 'real',
    now
  })
  return {
    ...sqliteEntry,
    trigger,
    format: 'sqlite'
  }
}

export function listBackups(paths: FolioStoragePaths, profile: ProfileId): BackupFileEntry[] {
  const entries: BackupFileEntry[] = []

  const isBackupFile = (name: string): boolean =>
    !name.startsWith('.') && (name.endsWith('.db') || name.endsWith('.gsbackup'))

  const autoDir = getProfileAutoBackupDir(paths, profile)
  if (fs.existsSync(autoDir)) {
    for (const fileName of fs.readdirSync(autoDir)) {
      if (!isBackupFile(fileName)) continue
      const fullPath = path.join(autoDir, fileName)
      const stat = fs.statSync(fullPath)
      if (!stat.isFile()) continue
      entries.push({
        fileName,
        fullPath,
        category: 'auto',
        createdAt: stat.mtime.toISOString(),
        sizeBytes: stat.size
      })
    }
  }

  if (profile === 'real' && fs.existsSync(paths.preMigrationBackupsDir)) {
    for (const fileName of fs.readdirSync(paths.preMigrationBackupsDir)) {
      if (!isBackupFile(fileName)) continue
      const fullPath = path.join(paths.preMigrationBackupsDir, fileName)
      const stat = fs.statSync(fullPath)
      if (!stat.isFile()) continue
      entries.push({
        fileName,
        fullPath,
        category: 'pre_migration',
        createdAt: stat.mtime.toISOString(),
        sizeBytes: stat.size
      })
    }
  }

  if (profile === 'real' && fs.existsSync(paths.corruptedBackupsDir)) {
    for (const entry of fs.readdirSync(paths.corruptedBackupsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const fullPath = path.join(paths.corruptedBackupsDir, entry.name)
      const stat = fs.statSync(fullPath)
      entries.push({
        fileName: entry.name,
        fullPath,
        category: 'corrupted',
        createdAt: stat.mtime.toISOString(),
        sizeBytes: computeDirectorySizeBytes(fullPath)
      })
    }
  }

  return entries.sort((a, b) => {
    const timeDiff = b.createdAt.localeCompare(a.createdAt)
    return timeDiff !== 0 ? timeDiff : b.fileName.localeCompare(a.fileName)
  })
}
