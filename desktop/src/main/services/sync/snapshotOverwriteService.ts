// Locked Snapshot Overwrite Sync Service (`overwrite_snapshot`) with Broker API Account Isolation.
// Encrypts/decrypts `gildstep-sync-snapshot.gsenc` using canonical cross-platform GSBACKUP v1
// (scrypt + HKDF-SHA256 + AES-256-GCM + gzip — 100% compatible with Android SyncCrypto.kt).
//
// Core Safety Guarantees:
// 1. Sync policy is locked to `overwrite_snapshot` (explicit push-overwrite-remote or pull-overwrite-local).
// 2. Broker API accounts (Schwab API / IBKR Flex / Client Portal API / Firstrade broker sync) are
//    partitioned separately: EXCLUDED from exported snapshots and NEVER overwritten or wiped on pull.
//    Manual CSV imports (e.g. `ibkr_activity`, `schwab_csv` with non-null `import_preset_id`) are NOT
//    falsely excluded.
// 3. Bidirectional Desktop <-> Android canonical column/enum normalization on export & import.
// 4. Complete FK-safe child table cleanup before deleting non-broker parents (`PRAGMA foreign_key_check`).
// 5. Mandatory Confirmation Modal: `executeOverwriteSync` fails closed with `OVERWRITE_CONFIRMATION_REQUIRED`
//    unless `confirmedOverwrite === true`.
// 6. Automatic Pre-Overwrite Local Recovery Backup (`VACUUM INTO`) before mutating local SQLite on pull.
// 7. Hard-blocked in Demo Sandbox Mode (`DEMO_MODE_SYNC_BLOCKED`).

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  ASSET_CLASSES,
  CURRENCIES,
  LEDGER_EVENT_TYPES,
  MARKETS,
  PRICE_UNITS,
  type CurrencyCode
} from '../../../shared/types/domain'
import { convertMinorCurrency } from '../../../shared/engine/money'
import type { AiWeeklyBriefV1 } from '../../../shared/engine/weeklyBrief'
import type { StrategyTagDefinition } from '../../../shared/engine/strategyTags'
import { validateAndSanitizeWeeklyBriefV1 } from '../../../shared/engine/weeklyBrief'
import { AI_WEEKLY_BRIEFS_META_KEY } from '../agent/weeklyBriefService'
import type { SqliteEngine } from '../../db/engine'
import {
  decodeGsbackupArchive,
  encodeGsbackupArchive,
  KeyManagerError
} from './KeyManager'
import { SyncTransportError } from './SyncTransport'
import { SYNC_SNAPSHOT_FILENAME } from './cloudDriveDetector'

export const LOCKED_SYNC_POLICY_MODE = 'overwrite_snapshot' as const
export const OVERWRITE_SNAPSHOT_SCHEMA_VERSION = 'gildstep_overwrite_snapshot_v1' as const
export const BROKER_API_ACCOUNTS_META_KEY = 'broker_api_account_ids_v1' as const
export const CUSTOM_STRATEGY_TAGS_META_KEY = 'custom_strategy_tags_v1' as const

const BROKER_API_INSTITUTION_CODES = new Set(['ibkr', 'schwab', 'firstrade'])
const BROKER_API_EVENT_SOURCES = new Set(['broker_sync', 'broker_api', 'ibkr_flex', 'schwab_api'])
const PREVIEW_TOKEN_TTL_MS = 10 * 60 * 1000 // 10 minutes

const VALID_CURRENCIES = new Set<string>(CURRENCIES)
const VALID_MARKETS = new Set<string>(MARKETS)
const VALID_PRICE_UNITS = new Set<string>(PRICE_UNITS)
const VALID_ASSET_CLASSES = new Set<string>(ASSET_CLASSES)
const VALID_DESKTOP_EVENT_TYPES = new Set<string>(LEDGER_EVENT_TYPES)
const VALID_ACCOUNT_TYPES = new Set([
  'bank',
  'broker',
  'fund_platform',
  'crypto_exchange',
  'credit_card',
  'cash_wallet',
  'other'
])
const VALID_TRACKING_MODES_ACCOUNT = new Set([
  'balance_only',
  'holdings_snapshot',
  'transactions_full'
])

export type SyncOverwriteDirection = 'push_overwrite_remote' | 'pull_overwrite_local'

export interface BrokerPartitionedAccountInfo {
  id: string
  name: string
  institution: string
  accountType: string
  defaultCurrency: string
  isBrokerApiAccount: boolean
  brokerProviderHint: string | null
}

export interface BrokerAccountPartitionResult {
  brokerApiAccountIds: Set<string>
  manualAccountIds: Set<string>
  brokerAccounts: BrokerPartitionedAccountInfo[]
  manualAccounts: BrokerPartitionedAccountInfo[]
}

export interface GildstepOverwriteSnapshotV1 {
  schemaVersion: typeof OVERWRITE_SNAPSHOT_SCHEMA_VERSION
  syncMode: typeof LOCKED_SYNC_POLICY_MODE
  snapshotId: string
  exportedAt: string
  sourceDeviceName: string
  sourcePlatform: 'windows' | 'macos' | 'linux' | 'android'
  baseCurrency: CurrencyCode
  nonBrokerOnly: true
  excludedBrokerAccountCount: number
  counts: {
    accounts: number
    assets: number
    transactions: number
    weeklyBriefs: number
  }
  tables: {
    portfolio_groups: Array<Record<string, unknown>>
    accounts: Array<Record<string, unknown>>
    instruments: Array<Record<string, unknown>>
    assets: Array<Record<string, unknown>>
    ledger_events: Array<Record<string, unknown>>
    position_entries: Array<Record<string, unknown>>
    cash_entries: Array<Record<string, unknown>>
    cash_checkpoints: Array<Record<string, unknown>>
    calibration_entries: Array<Record<string, unknown>>
    fx_rates: Array<Record<string, unknown>>
    quotes_cache: Array<Record<string, unknown>>
    ai_weekly_briefs: AiWeeklyBriefV1[]
    custom_strategy_tags: StrategyTagDefinition[]
  }
}

export interface SyncOverwritePolicySummary {
  syncMode: typeof LOCKED_SYNC_POLICY_MODE
  locked: true
  defaultSnapshotFileName: typeof SYNC_SNAPSHOT_FILENAME
  brokerApiAccountCount: number
  brokerApiAccounts: BrokerPartitionedAccountInfo[]
  manualAccountCount: number
  manualAccounts: BrokerPartitionedAccountInfo[]
  localTransactionCount: number
  isDemoMode: boolean
}

export interface SyncOverwritePreviewInput {
  direction: SyncOverwriteDirection
  targetFolderPath?: string
  targetFilePath?: string
  passphrase: string
  locale?: 'zh-CN' | 'en'
}

export interface SyncOverwritePreview {
  syncMode: typeof LOCKED_SYNC_POLICY_MODE
  direction: SyncOverwriteDirection
  requiresConfirmation: true
  previewToken: string
  expiresAt: string
  targetFilePath: string
  remoteFileExists: boolean
  remoteReadableWithPassphrase: boolean
  remoteSnapshotId: string | null
  remoteSnapshotSha256: string | null
  remoteExportedAt: string | null
  remoteSourceDevice: string | null
  remoteAccountCount: number | null
  remoteAssetCount: number | null
  remoteTransactionCount: number | null
  localTimestamp: string
  localManualAccountCount: number
  localManualAssetCount: number
  localManualTransactionCount: number
  protectedBrokerApiAccountCount: number
  protectedBrokerApiAccounts: BrokerPartitionedAccountInfo[]
  warningTitle: string
  warningMessage: string
}

export interface SyncOverwriteExecuteInput {
  direction: SyncOverwriteDirection
  targetFolderPath?: string
  targetFilePath?: string
  passphrase: string
  confirmedOverwrite: boolean
  previewToken?: string
  locale?: 'zh-CN' | 'en'
}

export interface SyncOverwriteExecutionResult {
  syncMode: typeof LOCKED_SYNC_POLICY_MODE
  direction: SyncOverwriteDirection
  targetFilePath: string
  snapshotId: string
  snapshotSha256: string
  completedAt: string
  writtenAccountCount: number
  writtenAssetCount: number
  writtenTransactionCount: number
  preservedBrokerApiAccountCount: number
  preOverwriteBackupPath: string | null
}

export class SnapshotOverwriteError extends Error {
  public readonly code:
    | 'DEMO_MODE_SYNC_BLOCKED'
    | 'OVERWRITE_CONFIRMATION_REQUIRED'
    | 'INVALID_PREVIEW_TOKEN'
    | 'VALIDATION_ERROR'
    | 'NOT_FOUND'
    | 'DECRYPT_FAILED'
    | 'CORRUPTED_SNAPSHOT'

  constructor(
    code:
      | 'DEMO_MODE_SYNC_BLOCKED'
      | 'OVERWRITE_CONFIRMATION_REQUIRED'
      | 'INVALID_PREVIEW_TOKEN'
      | 'VALIDATION_ERROR'
      | 'NOT_FOUND'
      | 'DECRYPT_FAILED'
      | 'CORRUPTED_SNAPSHOT',
    message: string
  ) {
    super(message)
    this.name = 'SnapshotOverwriteError'
    this.code = code
  }
}

function tableExists(engine: SqliteEngine, tableName: string): boolean {
  const row = engine.get<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    tableName
  )
  return Boolean(row)
}

function getTableColumns(engine: SqliteEngine, tableName: string): string[] {
  if (!tableExists(engine, tableName)) return []
  const rows = engine.all<{ name: string }>(`PRAGMA table_info(${tableName})`)
  return rows.map((r) => r.name)
}

function nonEmptyStr(val: unknown): string | null {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : null
}

function safeInt(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val)
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val)
    if (Number.isFinite(n)) return Math.trunc(n)
  }
  return fallback
}

function inferPriceUnitForMarket(market: string): string {
  switch (market) {
    case 'GOLD_CN':
      return 'gram'
    case 'GOLD_INTL':
      return 'oz'
    case 'CN_OTC_FUND':
      return 'unit_nav'
    case 'CRYPTO':
      return 'coin'
    case 'CASH_FI':
      return 'fiat'
    default:
      return 'share'
  }
}

function inferExchangeForMarket(market: string): string {
  switch (market) {
    case 'US':
      return 'US'
    case 'HK':
      return 'HKEX'
    case 'CN_A':
    case 'CN_ETF':
      return 'CN'
    case 'CN_OTC_FUND':
      return 'CN_OTC'
    case 'JP':
      return 'TSE'
    case 'KR':
      return 'KRX'
    case 'GOLD_CN':
      return 'SGE'
    case 'GOLD_INTL':
      return 'LBMA'
    case 'CRYPTO':
      return 'CRYPTO'
    default:
      return 'OTC'
  }
}

function inferAssetTypeForMarketAndUnit(market: string, priceUnit: string, assetClass?: string): string {
  if (assetClass === 'etf' || market === 'CN_ETF') return 'etf'
  if (assetClass === 'mutual_fund' || market === 'CN_OTC_FUND' || priceUnit === 'unit_nav') return 'fund'
  if (assetClass === 'gold' || market === 'GOLD_CN' || market === 'GOLD_INTL') return 'gold'
  if (assetClass === 'crypto' || market === 'CRYPTO' || priceUnit === 'coin') return 'crypto'
  if (assetClass === 'cash' || market === 'CASH_FI' || priceUnit === 'fiat') return 'cash'
  if (assetClass === 'fixed_income') return 'bond'
  if (market === 'CN_A' || market === 'US' || market === 'HK' || market === 'JP' || market === 'KR') {
    return 'stock'
  }
  return 'other'
}

function inferAssetClassForMarket(market: string): string {
  switch (market) {
    case 'CN_A':
      return 'equity_cn'
    case 'CN_ETF':
      return 'etf'
    case 'CN_OTC_FUND':
      return 'mutual_fund'
    case 'HK':
      return 'equity_hk'
    case 'US':
      return 'equity_us'
    case 'JP':
    case 'KR':
      return 'equity_global'
    case 'GOLD_CN':
    case 'GOLD_INTL':
      return 'gold'
    case 'CRYPTO':
      return 'crypto'
    case 'CASH_FI':
      return 'cash'
    default:
      return 'other'
  }
}

/**
 * Reads active bound Broker API account IDs from `<securityDir>/broker-sync-config.json`
 * without eagerly importing heavy `BrokerSyncService`. Protects even empty newly-bound API accounts.
 */
export function readBoundBrokerApiAccountIdsFromSecurityDir(securityDir: string): string[] {
  const cfgPath = path.join(securityDir, 'broker-sync-config.json')
  if (!fs.existsSync(cfgPath)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      providers?: Record<
        string,
        {
          targetAccountId?: string | null
          ibkrQueryId?: string | null
          ibkrFlexTokenEncBase64?: string | null
          schwabAccountHash?: string | null
          schwabClientIdEncBase64?: string | null
          schwabRefreshTokenEncBase64?: string | null
          schwabAccessTokenEncBase64?: string | null
          firstradeDropFolderPath?: string | null
          lastSyncedAt?: string | null
        }
      >
    }
    const ids = new Set<string>()
    if (raw && raw.providers && typeof raw.providers === 'object') {
      for (const providerCfg of Object.values(raw.providers)) {
        if (!providerCfg || typeof providerCfg !== 'object') continue
        const targetId = nonEmptyStr(providerCfg.targetAccountId)
        if (!targetId) continue
        const hasBrokerBinding = Boolean(
          nonEmptyStr(providerCfg.ibkrQueryId) ||
            nonEmptyStr(providerCfg.ibkrFlexTokenEncBase64) ||
            nonEmptyStr(providerCfg.schwabAccountHash) ||
            nonEmptyStr(providerCfg.schwabClientIdEncBase64) ||
            nonEmptyStr(providerCfg.schwabRefreshTokenEncBase64) ||
            nonEmptyStr(providerCfg.schwabAccessTokenEncBase64) ||
            nonEmptyStr(providerCfg.firstradeDropFolderPath) ||
            nonEmptyStr(providerCfg.lastSyncedAt)
        )
        if (hasBrokerBinding) {
          ids.add(targetId)
        }
      }
    }
    return [...ids]
  } catch {
    return []
  }
}

export function resolveSnapshotFilePath(input: {
  targetFolderPath?: string
  targetFilePath?: string
}): string {
  const rawFile = input.targetFilePath?.trim()
  const rawFolder = input.targetFolderPath?.trim()
  if (rawFile) {
    const resolved = path.resolve(rawFile)
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return path.join(resolved, SYNC_SNAPSHOT_FILENAME)
    }
    return resolved
  }
  if (rawFolder) {
    const resolved = path.resolve(rawFolder)
    if (resolved.toLowerCase().endsWith('.gsenc')) {
      return resolved
    }
    return path.join(resolved, SYNC_SNAPSHOT_FILENAME)
  }
  throw new SnapshotOverwriteError(
    'VALIDATION_ERROR',
    'A targetFolderPath or targetFilePath is required for snapshot sync'
  )
}

export function markBrokerApiAccount(
  engine: SqliteEngine,
  accountId: string,
  isBrokerApi: boolean,
  nowIso: string = new Date().toISOString()
): string[] {
  const current = readExplicitBrokerApiAccountIds(engine)
  if (isBrokerApi) {
    current.add(accountId)
  } else {
    current.delete(accountId)
  }
  const sorted = [...current].sort()
  engine.run(
    `INSERT INTO app_meta (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    BROKER_API_ACCOUNTS_META_KEY,
    JSON.stringify(sorted),
    nowIso
  )
  return sorted
}

function readExplicitBrokerApiAccountIds(engine: SqliteEngine): Set<string> {
  const out = new Set<string>()
  const row = engine.get<{ value_json: string }>(
    'SELECT value_json FROM app_meta WHERE key = ?',
    BROKER_API_ACCOUNTS_META_KEY
  )
  if (!row?.value_json) return out
  try {
    const parsed = JSON.parse(row.value_json) as unknown
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim().length > 0) {
          out.add(item.trim())
        }
      }
    }
  } catch {
    // Ignore malformed metadata
  }
  return out
}

/**
 * Authoritatively partitions accounts into:
 * - `brokerApiAccountIds`: Schwab API / IBKR Flex / Client Portal API / Firstrade broker-API linked accounts
 * - `manualAccountIds`: manual, CSV (including `ibkr_activity` / `schwab_csv` presets), OCR, and opening-balance accounts.
 */
export function classifyBrokerApiAccounts(
  engine: SqliteEngine,
  extraBrokerAccountIds?: Iterable<string>
): BrokerAccountPartitionResult {
  const brokerIds = readExplicitBrokerApiAccountIds(engine)
  const providerHintByAccountId = new Map<string, string>()

  if (extraBrokerAccountIds) {
    for (const id of extraBrokerAccountIds) {
      if (id && id.trim().length > 0) brokerIds.add(id.trim())
    }
  }

  // 1. Accounts with events originating from Broker API sync — STRICTLY excluding manual CSV imports
  //    (manual CSV preset imports always populate `import_preset_id`, whereas BrokerSyncService leaves
  //    `import_preset_id IS NULL` and/or writes `broker_sync_id_aliases`).
  const brokerPosRows = engine.all<{
    account_id: string
    institution_code: string | null
    source: string | null
  }>(
    `SELECT DISTINCT p.account_id,
            LOWER(COALESCE(e.institution_code, '')) AS institution_code,
            LOWER(COALESCE(e.source, '')) AS source
     FROM position_entries p
     JOIN ledger_events e ON e.id = p.event_id
     WHERE (
       LOWER(COALESCE(e.institution_code, '')) IN ('ibkr', 'schwab', 'firstrade')
       AND e.import_preset_id IS NULL
       AND (
         LOWER(COALESCE(e.source, '')) != 'csv'
         OR e.external_tx_id IS NOT NULL
         OR e.external_account_ref IS NOT NULL
       )
     ) OR LOWER(COALESCE(e.source, '')) IN ('broker_sync', 'broker_api', 'ibkr_flex', 'schwab_api')`
  )
  for (const row of brokerPosRows) {
    brokerIds.add(row.account_id)
    if (row.institution_code && BROKER_API_INSTITUTION_CODES.has(row.institution_code)) {
      providerHintByAccountId.set(row.account_id, row.institution_code)
    } else if (row.source && BROKER_API_EVENT_SOURCES.has(row.source)) {
      providerHintByAccountId.set(row.account_id, row.source)
    }
  }

  const brokerCashRows = engine.all<{
    account_id: string
    institution_code: string | null
    source: string | null
  }>(
    `SELECT DISTINCT c.account_id,
            LOWER(COALESCE(e.institution_code, '')) AS institution_code,
            LOWER(COALESCE(e.source, '')) AS source
     FROM cash_entries c
     JOIN ledger_events e ON e.id = c.event_id
     WHERE (
       LOWER(COALESCE(e.institution_code, '')) IN ('ibkr', 'schwab', 'firstrade')
       AND e.import_preset_id IS NULL
       AND (
         LOWER(COALESCE(e.source, '')) != 'csv'
         OR e.external_tx_id IS NOT NULL
         OR e.external_account_ref IS NOT NULL
       )
     ) OR LOWER(COALESCE(e.source, '')) IN ('broker_sync', 'broker_api', 'ibkr_flex', 'schwab_api')`
  )
  for (const row of brokerCashRows) {
    brokerIds.add(row.account_id)
    if (row.institution_code && BROKER_API_INSTITUTION_CODES.has(row.institution_code)) {
      providerHintByAccountId.set(row.account_id, row.institution_code)
    }
  }

  // 2. Accounts linked via broker_sync_id_aliases table (ONLY written by BrokerSyncService)
  if (tableExists(engine, 'broker_sync_id_aliases')) {
    const aliasAccRows = engine.all<{ account_id: string }>(
      `SELECT DISTINCT p.account_id FROM position_entries p
       JOIN broker_sync_id_aliases b ON b.event_id = p.event_id
       UNION
       SELECT DISTINCT c.account_id FROM cash_entries c
       JOIN broker_sync_id_aliases b ON b.event_id = c.event_id`
    )
    for (const row of aliasAccRows) {
      brokerIds.add(row.account_id)
    }
  }

  // 3. Accounts explicitly tagged with [broker-api] marker in notes
  const accountRows = engine.all<{
    id: string
    name: string
    institution: string
    account_type: string
    default_currency: string
    notes: string | null
  }>(
    `SELECT id, name, institution, account_type, default_currency, notes
     FROM accounts
     ORDER BY id ASC`
  )

  const brokerAccounts: BrokerPartitionedAccountInfo[] = []
  const manualAccounts: BrokerPartitionedAccountInfo[] = []
  const manualAccountIds = new Set<string>()

  for (const row of accountRows) {
    const notesLower = (row.notes ?? '').toLowerCase()
    if (notesLower.includes('[broker-api]') || notesLower.includes('broker_api_linked')) {
      brokerIds.add(row.id)
    }
    const isBrokerApi = brokerIds.has(row.id)
    const info: BrokerPartitionedAccountInfo = {
      id: row.id,
      name: row.name,
      institution: row.institution,
      accountType: row.account_type,
      defaultCurrency: row.default_currency,
      isBrokerApiAccount: isBrokerApi,
      brokerProviderHint: isBrokerApi
        ? (providerHintByAccountId.get(row.id) ??
          (row.institution.toLowerCase().includes('schwab')
            ? 'schwab'
            : row.institution.toLowerCase().includes('ibkr') ||
                row.institution.toLowerCase().includes('interactive')
              ? 'ibkr'
              : 'broker_api'))
        : null
    }
    if (isBrokerApi) {
      brokerAccounts.push(info)
    } else {
      manualAccountIds.add(row.id)
      manualAccounts.push(info)
    }
  }

  return {
    brokerApiAccountIds: new Set(brokerAccounts.map((a) => a.id)),
    manualAccountIds,
    brokerAccounts,
    manualAccounts
  }
}

function collectBrokerProtectedIds(
  engine: SqliteEngine,
  brokerApiAccountIds: ReadonlySet<string>
): {
  brokerAssetIds: Set<string>
  brokerEventIds: Set<string>
  brokerGroupIds: Set<string>
} {
  const brokerAssetIds = new Set<string>()
  const brokerEventIds = new Set<string>()
  const brokerGroupIds = new Set<string>()

  if (brokerApiAccountIds.size === 0) {
    return { brokerAssetIds, brokerEventIds, brokerGroupIds }
  }

  const accRows = engine.all<{ id: string; group_id: string }>('SELECT id, group_id FROM accounts')
  for (const r of accRows) {
    if (brokerApiAccountIds.has(r.id) && r.group_id) {
      brokerGroupIds.add(r.group_id)
    }
  }

  const assetRows = engine.all<{ id: string; account_id: string; group_id: string | null }>(
    'SELECT id, account_id, group_id FROM assets'
  )
  for (const r of assetRows) {
    if (brokerApiAccountIds.has(r.account_id)) {
      brokerAssetIds.add(r.id)
      if (r.group_id) brokerGroupIds.add(r.group_id)
    }
  }

  const posRows = engine.all<{ event_id: string; account_id: string; asset_id: string }>(
    'SELECT event_id, account_id, asset_id FROM position_entries'
  )
  for (const r of posRows) {
    if (brokerApiAccountIds.has(r.account_id) || brokerAssetIds.has(r.asset_id)) {
      brokerEventIds.add(r.event_id)
    }
  }

  const cashRows = engine.all<{ event_id: string; account_id: string }>(
    'SELECT event_id, account_id FROM cash_entries'
  )
  for (const r of cashRows) {
    if (brokerApiAccountIds.has(r.account_id)) {
      brokerEventIds.add(r.event_id)
    }
  }

  if (tableExists(engine, 'cash_checkpoints')) {
    const ccRows = engine.all<{ event_id: string; account_id: string }>(
      'SELECT event_id, account_id FROM cash_checkpoints'
    )
    for (const r of ccRows) {
      if (brokerApiAccountIds.has(r.account_id)) {
        brokerEventIds.add(r.event_id)
      }
    }
  }

  if (tableExists(engine, 'calibration_entries')) {
    const calRows = engine.all<{
      event_id: string
      asset_id: string
      linked_cash_account_id: string | null
    }>('SELECT event_id, asset_id, linked_cash_account_id FROM calibration_entries')
    for (const r of calRows) {
      if (
        brokerAssetIds.has(r.asset_id) &&
        (!r.linked_cash_account_id || brokerApiAccountIds.has(r.linked_cash_account_id))
      ) {
        brokerEventIds.add(r.event_id)
      }
    }
  }

  const allEvents = engine.all<{
    id: string
    institution_code: string | null
    source: string | null
    import_preset_id: string | null
    external_tx_id: string | null
    external_account_ref: string | null
    reverses_event_id: string | null
    related_event_id: string | null
  }>(
    `SELECT id, institution_code, source, import_preset_id, external_tx_id, external_account_ref,
            reverses_event_id, related_event_id
     FROM ledger_events`
  )
  for (const ev of allEvents) {
    const inst = (ev.institution_code ?? '').toLowerCase()
    const src = (ev.source ?? '').toLowerCase()
    const isTrueBrokerApiEvent =
      BROKER_API_EVENT_SOURCES.has(src) ||
      (BROKER_API_INSTITUTION_CODES.has(inst) &&
        ev.import_preset_id == null &&
        (src !== 'csv' || ev.external_tx_id != null || ev.external_account_ref != null))
    if (isTrueBrokerApiEvent) {
      brokerEventIds.add(ev.id)
    }
  }

  // Propagate reversal/related links so FK chains stay 100% closed
  let changed = true
  while (changed) {
    changed = false
    for (const ev of allEvents) {
      if (
        brokerEventIds.has(ev.id) &&
        ev.reverses_event_id &&
        !brokerEventIds.has(ev.reverses_event_id)
      ) {
        brokerEventIds.add(ev.reverses_event_id)
        changed = true
      }
      if (
        brokerEventIds.has(ev.id) &&
        ev.related_event_id &&
        !brokerEventIds.has(ev.related_event_id)
      ) {
        brokerEventIds.add(ev.related_event_id)
        changed = true
      }
      if (
        !brokerEventIds.has(ev.id) &&
        ((ev.reverses_event_id && brokerEventIds.has(ev.reverses_event_id)) ||
          (ev.related_event_id && brokerEventIds.has(ev.related_event_id)))
      ) {
        brokerEventIds.add(ev.id)
        changed = true
      }
    }
  }

  return { brokerAssetIds, brokerEventIds, brokerGroupIds }
}

export function buildNonBrokerOverwriteSnapshot(
  engine: SqliteEngine,
  options?: {
    sourceDeviceName?: string
    sourcePlatform?: 'windows' | 'macos' | 'linux' | 'android'
    nowIso?: string
    extraBrokerAccountIds?: Iterable<string>
  }
): GildstepOverwriteSnapshotV1 {
  const nowIso = options?.nowIso ?? new Date().toISOString()
  const partition = classifyBrokerApiAccounts(engine, options?.extraBrokerAccountIds)
  const { brokerAssetIds, brokerEventIds } = collectBrokerProtectedIds(
    engine,
    partition.brokerApiAccountIds
  )

  const settingsRow = engine.get<{ value_json: string }>(
    "SELECT value_json FROM app_meta WHERE key = 'app_settings'"
  )
  let baseCurrency: CurrencyCode = 'CNY'
  if (settingsRow?.value_json) {
    try {
      const parsed = JSON.parse(settingsRow.value_json) as { baseCurrency?: CurrencyCode }
      if (parsed.baseCurrency) baseCurrency = parsed.baseCurrency
    } catch {
      // default CNY
    }
  }

  const portfolioGroups = engine
    .all<Record<string, unknown>>('SELECT * FROM portfolio_groups ORDER BY id ASC')
    .map((g) => ({
      ...g,
      created_at: g.created_at ?? nowIso,
      updated_at: g.updated_at ?? g.created_at ?? nowIso
    }))

  const accounts = engine
    .all<Record<string, unknown>>('SELECT * FROM accounts ORDER BY id ASC')
    .filter((r) => !partition.brokerApiAccountIds.has(String(r.id)))
    .map((a) => ({
      ...a,
      created_at: a.created_at ?? nowIso,
      updated_at: a.updated_at ?? nowIso
    }))

  const rawAssets = engine
    .all<Record<string, unknown>>('SELECT * FROM assets ORDER BY id ASC')
    .filter(
      (r) =>
        !partition.brokerApiAccountIds.has(String(r.account_id)) &&
        !brokerAssetIds.has(String(r.id))
    )

  const rawInstruments = engine.all<Record<string, unknown>>(
    'SELECT * FROM instruments ORDER BY id ASC'
  )
  const instrumentsById = new Map<string, Record<string, unknown>>()
  const assetClassByInstId = new Map<string, string>()
  for (const a of rawAssets) {
    if (a.instrument_id && typeof a.asset_class === 'string') {
      assetClassByInstId.set(String(a.instrument_id), a.asset_class)
    }
  }
  for (const inst of rawInstruments) {
    const id = String(inst.id)
    const market = String(inst.market ?? 'NON_STANDARD')
    const symbol = String(inst.symbol ?? '')
    const priceUnit = String(inst.price_unit ?? inferPriceUnitForMarket(market))
    const canonicalKey = String(inst.canonical_key ?? `${market}:${symbol}:${inst.currency ?? 'CNY'}`)
    const assetClass = assetClassByInstId.get(id) ?? inferAssetClassForMarket(market)
    instrumentsById.set(id, {
      ...inst,
      canonical_key: canonicalKey,
      identity_key: canonicalKey,
      symbol,
      standard_symbol: symbol,
      display_symbol: symbol,
      price_unit: priceUnit,
      quote_unit: priceUnit,
      exchange: inst.exchange ?? inferExchangeForMarket(market),
      asset_type: inst.asset_type ?? inferAssetTypeForMarketAndUnit(market, priceUnit, assetClass),
      asset_class: inst.asset_class ?? assetClass,
      created_at: inst.created_at ?? nowIso,
      updated_at: inst.updated_at ?? inst.created_at ?? nowIso
    })
  }

  // Ensure every exported asset has a concrete `instrument_id` (synthesizing a canonical
  // instrument if a legacy Desktop asset had `instrument_id = NULL`) so Android's
  // `NOT NULL REFERENCES instruments(id)` always succeeds seamlessly!
  const assetInstrumentIdByAssetId = new Map<string, string>()
  const assets: Array<Record<string, unknown>> = rawAssets.map((a) => {
    const assetId = String(a.id)
    const market = String(a.market ?? 'NON_STANDARD')
    const symbol = String(a.symbol ?? assetId)
    const currency = String(a.currency ?? baseCurrency)
    const priceUnit = String(a.price_unit ?? inferPriceUnitForMarket(market))
    const assetClass = String(a.asset_class ?? inferAssetClassForMarket(market))
    let instId = nonEmptyStr(a.instrument_id)
    if (!instId || !instrumentsById.has(instId)) {
      const canonicalKey = `${market}:${symbol}:${currency}`
      const existingByKey = Array.from(instrumentsById.values()).find(
        (i) => i.canonical_key === canonicalKey
      )
      if (existingByKey) {
        instId = String(existingByKey.id)
      } else {
        instId = `inst-${crypto.createHash('sha256').update(canonicalKey).digest('hex').slice(0, 16)}`
        instrumentsById.set(instId, {
          id: instId,
          canonical_key: canonicalKey,
          identity_key: canonicalKey,
          market,
          exchange: inferExchangeForMarket(market),
          symbol,
          standard_symbol: symbol,
          display_symbol: symbol,
          asset_type: inferAssetTypeForMarketAndUnit(market, priceUnit, assetClass),
          name: String(a.name ?? symbol),
          currency,
          price_unit: priceUnit,
          quote_unit: priceUnit,
          asset_class: assetClass,
          created_at: nowIso,
          updated_at: nowIso
        })
      }
    }
    assetInstrumentIdByAssetId.set(assetId, instId)
    const trackingMode = String(a.tracking_mode ?? 'ledger')
    return {
      ...a,
      instrument_id: instId,
      price_unit: priceUnit,
      quote_unit: priceUnit,
      tracking_mode: trackingMode,
      tracking_mode_override: trackingMode === 'calibration' ? 'holdings_snapshot' : null,
      created_at: a.created_at ?? nowIso,
      updated_at: a.updated_at ?? nowIso
    }
  })

  const instruments = Array.from(instrumentsById.values()).sort((a, b) =>
    String(a.id).localeCompare(String(b.id))
  )

  const ledgerEvents: Array<Record<string, unknown>> = engine
    .all<Record<string, unknown>>(
      'SELECT * FROM ledger_events ORDER BY event_date ASC, seq_in_day ASC, id ASC'
    )
    .filter((r) => !brokerEventIds.has(String(r.id)))
    .map((e) => ({
      ...e,
      business_date: e.business_date ?? e.event_date,
      intraday_sequence: e.intraday_sequence ?? e.seq_in_day ?? 0,
      recorded_at_utc: e.recorded_at_utc ?? e.created_at ?? nowIso,
      operation_hash:
        e.operation_hash ??
        e.content_fingerprint ??
        crypto.createHash('sha256').update(`ev:${String(e.id)}`).digest('hex')
    }))

  const nonBrokerEventIdSet = new Set(ledgerEvents.map((r) => String(r.id)))
  const nonBrokerAssetIdSet = new Set(assets.map((r) => String(r.id)))

  const positionEntries = engine
    .all<Record<string, unknown>>('SELECT * FROM position_entries ORDER BY id ASC')
    .filter(
      (r) =>
        !partition.brokerApiAccountIds.has(String(r.account_id)) &&
        nonBrokerEventIdSet.has(String(r.event_id)) &&
        nonBrokerAssetIdSet.has(String(r.asset_id))
    )
    .map((p) => ({
      ...p,
      instrument_id:
        p.instrument_id ?? assetInstrumentIdByAssetId.get(String(p.asset_id)) ?? null
    }))

  const cashEntries = engine
    .all<Record<string, unknown>>('SELECT * FROM cash_entries ORDER BY id ASC')
    .filter(
      (r) =>
        !partition.brokerApiAccountIds.has(String(r.account_id)) &&
        nonBrokerEventIdSet.has(String(r.event_id))
    )
  const cashCheckpoints = engine
    .all<Record<string, unknown>>('SELECT * FROM cash_checkpoints ORDER BY id ASC')
    .filter(
      (r) =>
        !partition.brokerApiAccountIds.has(String(r.account_id)) &&
        nonBrokerEventIdSet.has(String(r.event_id))
    )
  const calibrationEntries = engine
    .all<Record<string, unknown>>('SELECT * FROM calibration_entries ORDER BY id ASC')
    .filter(
      (r) =>
        nonBrokerAssetIdSet.has(String(r.asset_id)) &&
        nonBrokerEventIdSet.has(String(r.event_id))
    )
    .map((r) =>
      r.linked_cash_account_id &&
      partition.brokerApiAccountIds.has(String(r.linked_cash_account_id))
        ? { ...r, linked_cash_account_id: null }
        : r
    )
  const fxRates = tableExists(engine, 'fx_rates')
    ? engine.all<Record<string, unknown>>('SELECT * FROM fx_rates ORDER BY pair ASC')
    : []
  const quotesCache = tableExists(engine, 'quotes_cache')
    ? engine
        .all<Record<string, unknown>>('SELECT * FROM quotes_cache ORDER BY asset_id ASC')
        .filter((r) => nonBrokerAssetIdSet.has(String(r.asset_id)))
    : []

  let aiWeeklyBriefs: AiWeeklyBriefV1[] = []
  const briefRow = engine.get<{ value_json: string }>(
    'SELECT value_json FROM app_meta WHERE key = ?',
    AI_WEEKLY_BRIEFS_META_KEY
  )
  if (briefRow?.value_json) {
    try {
      const parsed = JSON.parse(briefRow.value_json) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const check = validateAndSanitizeWeeklyBriefV1(item)
          if (check.ok && check.brief) aiWeeklyBriefs.push(check.brief)
        }
      }
    } catch {
      aiWeeklyBriefs = []
    }
  }

  let customStrategyTags: StrategyTagDefinition[] = []
  const tagsRow = engine.get<{ value_json: string }>(
    'SELECT value_json FROM app_meta WHERE key = ?',
    CUSTOM_STRATEGY_TAGS_META_KEY
  )
  if (tagsRow?.value_json) {
    try {
      const parsed = JSON.parse(tagsRow.value_json) as unknown
      if (Array.isArray(parsed)) {
        customStrategyTags = parsed as StrategyTagDefinition[]
      }
    } catch {
      customStrategyTags = []
    }
  }

  const platform: 'windows' | 'macos' | 'linux' | 'android' =
    options?.sourcePlatform ??
    (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux')

  return {
    schemaVersion: OVERWRITE_SNAPSHOT_SCHEMA_VERSION,
    syncMode: LOCKED_SYNC_POLICY_MODE,
    snapshotId: crypto.randomUUID(),
    exportedAt: nowIso,
    sourceDeviceName: options?.sourceDeviceName ?? 'Desktop',
    sourcePlatform: platform,
    baseCurrency,
    nonBrokerOnly: true,
    excludedBrokerAccountCount: partition.brokerAccounts.length,
    counts: {
      accounts: accounts.length,
      assets: assets.length,
      transactions: ledgerEvents.length,
      weeklyBriefs: aiWeeklyBriefs.length
    },
    tables: {
      portfolio_groups: portfolioGroups,
      accounts,
      instruments,
      assets,
      ledger_events: ledgerEvents,
      position_entries: positionEntries,
      cash_entries: cashEntries,
      cash_checkpoints: cashCheckpoints,
      calibration_entries: calibrationEntries,
      fx_rates: fxRates,
      quotes_cache: quotesCache,
      ai_weekly_briefs: aiWeeklyBriefs,
      custom_strategy_tags: customStrategyTags
    }
  }
}

export function encodeEncryptedOverwriteSnapshot(
  snapshot: GildstepOverwriteSnapshotV1,
  passphrase: string
): { frame: Buffer; sha256: string } {
  if (!passphrase || passphrase.length < 8) {
    throw new SnapshotOverwriteError(
      'VALIDATION_ERROR',
      'Sync encryption passphrase must be at least 8 characters'
    )
  }
  const plainBytes = Buffer.from(JSON.stringify(snapshot), 'utf8')
  const encoded = encodeGsbackupArchive(plainBytes, passphrase, {
    compression: 'gzip',
    createdAt: snapshot.exportedAt
  })
  return { frame: encoded.frame, sha256: encoded.sha256 }
}

export function decodeEncryptedOverwriteSnapshot(
  frameBytes: Uint8Array,
  passphrase: string
): { snapshot: GildstepOverwriteSnapshotV1; sha256: string } {
  if (!passphrase || passphrase.length === 0) {
    throw new SnapshotOverwriteError('VALIDATION_ERROR', 'Sync passphrase is required')
  }
  let decoded: ReturnType<typeof decodeGsbackupArchive>
  try {
    decoded = decodeGsbackupArchive(frameBytes, passphrase)
  } catch (err) {
    if (err instanceof KeyManagerError) {
      throw new SnapshotOverwriteError('DECRYPT_FAILED', `Failed to decrypt sync snapshot: ${err.code}`)
    }
    throw new SnapshotOverwriteError('DECRYPT_FAILED', 'Failed to decrypt sync snapshot')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(decoded.plaintext.toString('utf8'))
  } catch {
    throw new SnapshotOverwriteError('CORRUPTED_SNAPSHOT', 'Decrypted sync snapshot is not valid JSON')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SnapshotOverwriteError('CORRUPTED_SNAPSHOT', 'Sync snapshot root must be an object')
  }
  const obj = parsed as Partial<GildstepOverwriteSnapshotV1>
  if (
    obj.schemaVersion !== OVERWRITE_SNAPSHOT_SCHEMA_VERSION ||
    obj.syncMode !== LOCKED_SYNC_POLICY_MODE ||
    typeof obj.snapshotId !== 'string' ||
    typeof obj.exportedAt !== 'string' ||
    !obj.tables ||
    typeof obj.tables !== 'object'
  ) {
    throw new SnapshotOverwriteError(
      'CORRUPTED_SNAPSHOT',
      'Unrecognized or corrupted gildstep_overwrite_snapshot_v1 payload'
    )
  }

  const sha256 = crypto.createHash('sha256').update(frameBytes).digest('hex')
  return { snapshot: obj as GildstepOverwriteSnapshotV1, sha256 }
}

// ---------------------------------------------------------------------------
// Bidirectional Canonical Row Normalizers (Android <-> Desktop Schema Parity)
// ---------------------------------------------------------------------------

function normalizeDesktopSource(raw: unknown): 'manual' | 'csv' | 'repayment' | 'system' {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (s === 'csv') return 'csv'
  if (s === 'repayment') return 'repayment'
  if (s === 'system' || s === 'sync' || s === 'broker_sync' || s === 'broker_api') return 'system'
  // Android 'ocr' | 'nl' | 'manual' -> Desktop 'manual'
  return 'manual'
}

function normalizeDesktopEventType(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (VALID_DESKTOP_EVENT_TYPES.has(s)) return s
  if (s === 'HOLDINGS_SNAPSHOT' || s === 'ADJUSTMENT' || s === 'CALIBRATE_SHARES') {
    return 'CALIBRATION'
  }
  if (s === 'CORPORATE_ACTION') {
    return 'SPLIT'
  }
  return 'CALIBRATION'
}

function normalizeCurrency(raw: unknown, fallback: string = 'CNY'): string {
  const c = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return VALID_CURRENCIES.has(c) ? c : fallback
}

function normalizeMarket(raw: unknown): string {
  const m = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return VALID_MARKETS.has(m) ? m : 'NON_STANDARD'
}

function normalizePriceUnit(raw: unknown, market: string): string {
  if (market === 'GOLD_CN') return 'gram'
  if (market === 'GOLD_INTL') return 'oz'
  const u = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return VALID_PRICE_UNITS.has(u) ? u : inferPriceUnitForMarket(market)
}

function normalizeAssetClass(raw: unknown, market: string): string {
  const ac = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return VALID_ASSET_CLASSES.has(ac) ? ac : inferAssetClassForMarket(market)
}

function normalizeIncomingGroup(
  row: Record<string, unknown>,
  nowIso: string
): Record<string, unknown> {
  const scope = row.scope === 'net_worth_only' ? 'net_worth_only' : 'investment'
  return {
    ...row,
    id: String(row.id),
    name: nonEmptyStr(row.name) ?? 'Portfolio',
    scope,
    color: nonEmptyStr(row.color) ?? '#3B82F6',
    sort_order: safeInt(row.sort_order, 0),
    created_at: nonEmptyStr(row.created_at) ?? nowIso
  }
}

function normalizeIncomingAccount(
  row: Record<string, unknown>,
  defaultGroupId: string,
  validGroupIds: ReadonlySet<string>
): Record<string, unknown> {
  const rawType = typeof row.account_type === 'string' ? row.account_type.trim().toLowerCase() : ''
  const accountType = VALID_ACCOUNT_TYPES.has(rawType) ? rawType : 'other'
  const rawTrack =
    typeof row.default_tracking_mode === 'string' ? row.default_tracking_mode.trim() : ''
  const trackingMode = VALID_TRACKING_MODES_ACCOUNT.has(rawTrack) ? rawTrack : 'transactions_full'
  const rawGroup = nonEmptyStr(row.group_id)
  const groupId = rawGroup && validGroupIds.has(rawGroup) ? rawGroup : defaultGroupId
  return {
    ...row,
    id: String(row.id),
    name: nonEmptyStr(row.name) ?? 'Account',
    institution: typeof row.institution === 'string' ? row.institution : '',
    account_type: accountType,
    default_currency: normalizeCurrency(row.default_currency, 'CNY'),
    default_tracking_mode: trackingMode,
    is_liquid_cash: safeInt(row.is_liquid_cash, 1) ? 1 : 0,
    include_in_investment: safeInt(row.include_in_investment, 1) ? 1 : 0,
    group_id: groupId,
    notes: typeof row.notes === 'string' ? row.notes : null,
    archived: safeInt(row.archived, 0) ? 1 : 0
  }
}

function normalizeIncomingInstrument(
  row: Record<string, unknown>,
  nowIso: string
): Record<string, unknown> {
  const market = normalizeMarket(row.market)
  const currency =
    market === 'GOLD_CN'
      ? 'CNY'
      : market === 'GOLD_INTL'
        ? 'USD'
        : normalizeCurrency(row.currency, 'CNY')
  const symbol =
    nonEmptyStr(row.symbol) ??
    nonEmptyStr(row.standard_symbol) ??
    nonEmptyStr(row.display_symbol) ??
    String(row.id)
  const priceUnit = normalizePriceUnit(row.price_unit ?? row.quote_unit, market)
  const canonicalKey =
    nonEmptyStr(row.canonical_key) ??
    nonEmptyStr(row.identity_key) ??
    `${market}:${symbol}:${currency}`
  const createdAt = nonEmptyStr(row.created_at) ?? nowIso
  const updatedAt = nonEmptyStr(row.updated_at) ?? createdAt
  return {
    ...row,
    id: String(row.id),
    canonical_key: canonicalKey,
    market,
    symbol,
    name: nonEmptyStr(row.name) ?? symbol,
    currency,
    price_unit: priceUnit,
    created_at: createdAt,
    updated_at: updatedAt
  }
}

function normalizeIncomingAsset(
  row: Record<string, unknown>,
  instById: ReadonlyMap<string, Record<string, unknown>>,
  accById: ReadonlyMap<string, Record<string, unknown>>,
  defaultGroupId: string,
  validGroupIds: ReadonlySet<string>,
  instrumentIdRemap: ReadonlyMap<string, string>
): Record<string, unknown> {
  const rawInstId = nonEmptyStr(row.instrument_id)
  const mappedInstId = rawInstId ? (instrumentIdRemap.get(rawInstId) ?? rawInstId) : null
  const inst = mappedInstId ? instById.get(mappedInstId) : undefined
  const market = normalizeMarket(row.market ?? inst?.market)
  const currency =
    market === 'GOLD_CN'
      ? 'CNY'
      : market === 'GOLD_INTL'
        ? 'USD'
        : normalizeCurrency(row.currency ?? inst?.currency, 'CNY')
  const symbol =
    nonEmptyStr(row.symbol) ??
    nonEmptyStr(inst?.symbol) ??
    String(row.id)
  const priceUnit = normalizePriceUnit(row.price_unit ?? row.quote_unit ?? inst?.price_unit, market)
  const assetClass = normalizeAssetClass(row.asset_class, market)

  let trackingMode: 'ledger' | 'calibration' = 'ledger'
  if (row.tracking_mode === 'calibration') {
    trackingMode = 'calibration'
  } else if (row.tracking_mode === 'ledger') {
    trackingMode = 'ledger'
  } else if (
    row.tracking_mode_override === 'holdings_snapshot' ||
    row.tracking_mode_override === 'balance_only'
  ) {
    trackingMode = 'calibration'
  }

  const acc = accById.get(String(row.account_id))
  const rawGroup = nonEmptyStr(row.group_id) ?? nonEmptyStr(acc?.group_id)
  const groupId = rawGroup && validGroupIds.has(rawGroup) ? rawGroup : defaultGroupId
  const rawInclude = safeInt(row.include_in_investment, 1) ? 1 : 0
  const includeInInvestment =
    assetClass === 'real_estate' || assetClass === 'liability' ? 0 : rawInclude

  return {
    ...row,
    id: String(row.id),
    symbol,
    market,
    asset_class: assetClass,
    name: nonEmptyStr(row.name) ?? nonEmptyStr(inst?.name) ?? symbol,
    currency,
    price_unit: priceUnit,
    quote_mode: row.quote_mode === 'manual' ? 'manual' : 'auto',
    tracking_mode: trackingMode,
    lot_size_scaled: Math.max(1, safeInt(row.lot_size_scaled, 100_000_000)),
    allow_fractional: safeInt(row.allow_fractional, 1) ? 1 : 0,
    min_trade_minor: Math.max(0, safeInt(row.min_trade_minor, 0)),
    default_fee_bps: Math.max(0, Math.min(10_000, safeInt(row.default_fee_bps, 0))),
    include_in_investment: includeInInvestment,
    account_id: String(row.account_id),
    group_id: groupId,
    instrument_id: mappedInstId && instById.has(mappedInstId) ? mappedInstId : null,
    metadata_json: typeof row.metadata_json === 'string' ? row.metadata_json : null,
    archived: safeInt(row.archived, 0) ? 1 : 0
  }
}

function normalizeIncomingLedgerEvent(
  row: Record<string, unknown>,
  nowIso: string
): Record<string, unknown> {
  const id = String(row.id)
  const eventType = normalizeDesktopEventType(row.event_type)
  const eventDate =
    nonEmptyStr(row.event_date) ?? nonEmptyStr(row.business_date) ?? nowIso.slice(0, 10)
  const seqInDay = safeInt(row.seq_in_day ?? row.intraday_sequence, 0)
  const createdAt = nonEmptyStr(row.created_at) ?? nonEmptyStr(row.recorded_at_utc) ?? nowIso
  const fingerprint =
    nonEmptyStr(row.content_fingerprint) ??
    crypto.createHash('sha256').update(`sync:${id}:${eventDate}:${eventType}`).digest('hex')
  return {
    ...row,
    id,
    event_type: eventType,
    event_date: eventDate,
    seq_in_day: seqInDay,
    reverses_event_id: nonEmptyStr(row.reverses_event_id),
    transfer_pair_id: nonEmptyStr(row.transfer_pair_id),
    batch_id: nonEmptyStr(row.batch_id),
    source_operation_id: nonEmptyStr(row.source_operation_id),
    operation_hash: nonEmptyStr(row.operation_hash),
    op_priority_rank: safeInt(row.op_priority_rank, 20),
    related_event_id: nonEmptyStr(row.related_event_id),
    is_special_distribution: safeInt(row.is_special_distribution, 0) ? 1 : 0,
    tax_unknown: safeInt(row.tax_unknown, 0) ? 1 : 0,
    source: normalizeDesktopSource(row.source),
    institution_code: nonEmptyStr(row.institution_code),
    external_account_ref: nonEmptyStr(row.external_account_ref),
    external_tx_id: nonEmptyStr(row.external_tx_id ?? row.broker_order_id),
    content_fingerprint: fingerprint,
    note: typeof row.note === 'string' ? row.note : null,
    tags_json: typeof row.tags_json === 'string' ? row.tags_json : '[]',
    matched_rule_id: nonEmptyStr(row.matched_rule_id),
    matched_rule_version:
      row.matched_rule_version == null ? null : safeInt(row.matched_rule_version, 1),
    import_preset_id: nonEmptyStr(row.import_preset_id),
    created_at: createdAt
  }
}

const VALID_CASH_ENTRY_ROLES = new Set([
  'trade_settlement',
  'dividend',
  'fee_tax',
  'deposit_withdraw',
  'contribution_redemption',
  'repayment',
  'internal_transfer',
  'reconcile_adj',
  'reversal'
])

function normalizeIncomingPositionEntry(
  row: Record<string, unknown>,
  assetById: ReadonlyMap<string, Record<string, unknown>>,
  accById: ReadonlyMap<string, Record<string, unknown>>,
  defaultGroupId: string,
  validGroupIds: ReadonlySet<string>,
  baseCurrency: CurrencyCode
): Record<string, unknown> {
  const asset = assetById.get(String(row.asset_id))
  const acc = accById.get(String(row.account_id))
  const rawGroup =
    nonEmptyStr(row.group_id_snapshot) ?? nonEmptyStr(asset?.group_id) ?? nonEmptyStr(acc?.group_id)
  const groupIdSnapshot = rawGroup && validGroupIds.has(rawGroup) ? rawGroup : defaultGroupId
  const includeSnap =
    row.include_in_investment_snapshot != null
      ? safeInt(row.include_in_investment_snapshot, 1)
        ? 1
        : 0
      : safeInt(asset?.include_in_investment, 1)
        ? 1
        : 0
  const currency = normalizeCurrency(
    row.currency ?? asset?.currency ?? acc?.default_currency,
    baseCurrency
  ) as CurrencyCode
  const grossAmountMinor = safeInt(row.gross_amount_minor, 0)
  const txFxRateMicros = Math.max(1, safeInt(row.tx_fx_rate_micros, 1_000_000))
  const baseAmountMinor =
    row.base_amount_minor != null
      ? safeInt(row.base_amount_minor, 0)
      : convertMinorCurrency(grossAmountMinor, currency, baseCurrency, txFxRateMicros)
  const rawPending = typeof row.pending_status === 'string' ? row.pending_status.trim() : ''
  const pendingStatus =
    rawPending === 'pending_confirm' || rawPending === 'cancelled' ? rawPending : 'settled'

  return {
    ...row,
    id: String(row.id),
    event_id: String(row.event_id),
    asset_id: String(row.asset_id),
    account_id: String(row.account_id),
    group_id_snapshot: groupIdSnapshot,
    include_in_investment_snapshot: includeSnap,
    quantity_delta_scaled: safeInt(row.quantity_delta_scaled, 0),
    unit_price_scaled: Math.max(0, safeInt(row.unit_price_scaled, 0)),
    gross_amount_minor: grossAmountMinor,
    fee_minor: Math.max(0, safeInt(row.fee_minor, 0)),
    tax_minor: Math.max(0, safeInt(row.tax_minor, 0)),
    currency,
    tx_fx_rate_micros: txFxRateMicros,
    base_amount_minor: baseAmountMinor,
    cost_basis_override_minor:
      row.cost_basis_override_minor == null ? null : safeInt(row.cost_basis_override_minor, 0),
    split_ratio_micros:
      row.split_ratio_micros == null
        ? null
        : Math.max(1, safeInt(row.split_ratio_micros, 1_000_000)),
    pending_status: pendingStatus
  }
}

function normalizeIncomingCashEntry(
  row: Record<string, unknown>,
  accById: ReadonlyMap<string, Record<string, unknown>>,
  defaultGroupId: string,
  validGroupIds: ReadonlySet<string>,
  baseCurrency: CurrencyCode
): Record<string, unknown> {
  const acc = accById.get(String(row.account_id))
  const rawGroup = nonEmptyStr(row.group_id_snapshot) ?? nonEmptyStr(acc?.group_id)
  const groupIdSnapshot = rawGroup && validGroupIds.has(rawGroup) ? rawGroup : defaultGroupId
  const includeSnap =
    row.include_in_investment_snapshot != null
      ? safeInt(row.include_in_investment_snapshot, 1)
        ? 1
        : 0
      : safeInt(acc?.include_in_investment, 1)
        ? 1
        : 0
  const currency = normalizeCurrency(
    row.currency ?? acc?.default_currency,
    baseCurrency
  ) as CurrencyCode
  const amountDeltaMinor = safeInt(row.amount_delta_minor, 0)
  const txFxRateMicros = Math.max(1, safeInt(row.tx_fx_rate_micros, 1_000_000))
  const baseAmountMinor =
    row.base_amount_minor != null
      ? safeInt(row.base_amount_minor, 0)
      : convertMinorCurrency(amountDeltaMinor, currency, baseCurrency, txFxRateMicros)
  const rawSettle = typeof row.settlement_status === 'string' ? row.settlement_status.trim() : ''
  const settlementStatus =
    rawSettle === 'unsettled' || rawSettle === 'frozen' ? rawSettle : 'settled'
  const rawRole = typeof row.entry_role === 'string' ? row.entry_role.trim() : ''
  const entryRole = VALID_CASH_ENTRY_ROLES.has(rawRole) ? rawRole : 'deposit_withdraw'

  return {
    ...row,
    id: String(row.id),
    event_id: String(row.event_id),
    account_id: String(row.account_id),
    group_id_snapshot: groupIdSnapshot,
    include_in_investment_snapshot: includeSnap,
    currency,
    amount_delta_minor: amountDeltaMinor,
    tx_fx_rate_micros: txFxRateMicros,
    base_amount_minor: baseAmountMinor,
    settlement_status: settlementStatus,
    entry_role: entryRole
  }
}

function normalizeIncomingCashCheckpoint(
  row: Record<string, unknown>,
  accById: ReadonlyMap<string, Record<string, unknown>>,
  nowIso: string,
  eventId: string
): Record<string, unknown> {
  const acc = accById.get(String(row.account_id))
  const observedTotal = safeInt(
    row.observed_total_balance_minor ?? row.observed_balance_minor,
    0
  )
  const frozen = Math.max(0, safeInt(row.frozen_balance_minor, 0))
  return {
    ...row,
    id: String(row.id),
    event_id: eventId,
    account_id: String(row.account_id),
    currency: normalizeCurrency(row.currency ?? acc?.default_currency, 'CNY'),
    observed_total_balance_minor: observedTotal,
    frozen_balance_minor: frozen,
    observed_date:
      nonEmptyStr(row.observed_date) ?? nonEmptyStr(row.business_date) ?? nowIso.slice(0, 10),
    seq_in_day: safeInt(row.seq_in_day ?? row.intraday_sequence, 0),
    note: typeof row.note === 'string' ? row.note : null
  }
}

function normalizeIncomingCalibrationEntry(
  row: Record<string, unknown>,
  nowIso: string
): Record<string, unknown> {
  const rawKind = typeof row.entry_kind === 'string' ? row.entry_kind.trim().toUpperCase() : ''
  const entryKind =
    rawKind === 'CONTRIBUTION' ||
    rawKind === 'REDEMPTION' ||
    rawKind === 'VALUATION' ||
    rawKind === 'CALIBRATION'
      ? rawKind
      : 'CALIBRATION'
  return {
    ...row,
    id: String(row.id),
    event_id: String(row.event_id),
    asset_id: String(row.asset_id),
    entry_kind: entryKind,
    observed_date:
      nonEmptyStr(row.observed_date) ?? nonEmptyStr(row.business_date) ?? nowIso.slice(0, 10),
    seq_in_day: safeInt(row.seq_in_day ?? row.intraday_sequence, 0),
    observed_balance_minor: safeInt(row.observed_balance_minor, 0),
    principal_cost_minor: Math.max(0, safeInt(row.principal_cost_minor, 0)),
    linked_cash_account_id: nonEmptyStr(row.linked_cash_account_id),
    note: typeof row.note === 'string' ? row.note : null
  }
}

const TABLE_CONFLICT_COLUMNS: Record<string, string> = {
  fx_rates: 'pair',
  quotes_cache: 'asset_id'
}

function upsertRowsByAllowedColumns(
  engine: SqliteEngine,
  tableName: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  conflictColumn?: string
): void {
  if (rows.length === 0) return
  const validCols = new Set(getTableColumns(engine, tableName))
  if (validCols.size === 0) return
  const pkCol = conflictColumn ?? TABLE_CONFLICT_COLUMNS[tableName] ?? 'id'

  for (const row of rows) {
    const keys = Object.keys(row).filter((k) => validCols.has(k))
    if (keys.length === 0) continue
    const placeholders = keys.map(() => '?').join(', ')
    const colList = keys.join(', ')
    let sql: string
    if (validCols.has(pkCol) && keys.includes(pkCol)) {
      const updateCols = keys.filter((k) => k !== pkCol)
      const conflictClause =
        updateCols.length > 0
          ? `ON CONFLICT(${pkCol}) DO UPDATE SET ${updateCols.map((c) => `${c} = excluded.${c}`).join(', ')}`
          : `ON CONFLICT(${pkCol}) DO NOTHING`
      sql = `INSERT INTO ${tableName} (${colList}) VALUES (${placeholders}) ${conflictClause}`
    } else {
      sql = `INSERT OR REPLACE INTO ${tableName} (${colList}) VALUES (${placeholders})`
    }
    const values = keys.map((k) => {
      const v = row[k]
      if (v === undefined) return null
      return v as string | number | bigint | Uint8Array | null
    })
    engine.run(sql, ...values)
  }
}

function deleteRowsNotInSet(
  engine: SqliteEngine,
  tableName: string,
  columnName: string,
  keepIds: ReadonlySet<string>
): void {
  if (!tableExists(engine, tableName)) return
  if (keepIds.size === 0) {
    engine.run(`DELETE FROM ${tableName}`)
    return
  }
  const kept = [...keepIds]
  const placeholders = kept.map(() => '?').join(', ')
  engine.run(`DELETE FROM ${tableName} WHERE ${columnName} NOT IN (${placeholders})`, ...kept)
}

function writeAtomicFile(targetPath: string, bytes: Uint8Array): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${targetPath}.tmp.${crypto.randomBytes(6).toString('hex')}`
  const fd = fs.openSync(tmpPath, 'w', 0o600)
  try {
    fs.writeSync(fd, bytes)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmpPath, targetPath)
}

interface IssuedPreviewRecord {
  token: string
  direction: SyncOverwriteDirection
  targetFilePath: string
  remoteSnapshotSha256: string | null
  expiresAtMs: number
}

export interface SnapshotOverwriteServiceDeps {
  getEngine: () => SqliteEngine | null
  isDemoMode: () => boolean
  backupsDir: string
  getExtraBrokerAccountIds?: () => Iterable<string>
  onAfterLocalOverwrite?: () => void
  nowProvider?: () => Date
  getDeviceLabel?: () => string
}

export class SnapshotOverwriteService {
  private readonly deps: SnapshotOverwriteServiceDeps
  private readonly nowProvider: () => Date
  private readonly issuedPreviews = new Map<string, IssuedPreviewRecord>()

  constructor(deps: SnapshotOverwriteServiceDeps) {
    this.deps = deps
    this.nowProvider = deps.nowProvider ?? (() => new Date())
  }

  private assertNotDemoMode(): void {
    if (this.deps.isDemoMode()) {
      throw new SyncTransportError(
        'DEMO_MODE_SYNC_BLOCKED',
        'Cross-device sync is hard-blocked while Demo Sandbox Mode is active',
        { retryable: false }
      )
    }
  }

  private requireEngine(): SqliteEngine {
    const engine = this.deps.getEngine()
    if (!engine || !engine.isOpen()) {
      throw new SnapshotOverwriteError('NOT_FOUND', 'Active ledger database is not open')
    }
    return engine
  }

  private pruneExpiredPreviews(): void {
    const nowMs = this.nowProvider().getTime()
    for (const [token, rec] of this.issuedPreviews.entries()) {
      if (rec.expiresAtMs <= nowMs) {
        this.issuedPreviews.delete(token)
      }
    }
  }

  public getPolicySummary(): SyncOverwritePolicySummary {
    const isDemo = this.deps.isDemoMode()
    const engine = this.deps.getEngine()
    if (!engine || !engine.isOpen()) {
      return {
        syncMode: LOCKED_SYNC_POLICY_MODE,
        locked: true,
        defaultSnapshotFileName: SYNC_SNAPSHOT_FILENAME,
        brokerApiAccountCount: 0,
        brokerApiAccounts: [],
        manualAccountCount: 0,
        manualAccounts: [],
        localTransactionCount: 0,
        isDemoMode: isDemo
      }
    }
    const partition = classifyBrokerApiAccounts(engine, this.deps.getExtraBrokerAccountIds?.())
    const { brokerEventIds } = collectBrokerProtectedIds(engine, partition.brokerApiAccountIds)
    const totalEvents =
      engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM ledger_events')?.c ?? 0
    return {
      syncMode: LOCKED_SYNC_POLICY_MODE,
      locked: true,
      defaultSnapshotFileName: SYNC_SNAPSHOT_FILENAME,
      brokerApiAccountCount: partition.brokerAccounts.length,
      brokerApiAccounts: partition.brokerAccounts,
      manualAccountCount: partition.manualAccounts.length,
      manualAccounts: partition.manualAccounts,
      localTransactionCount: Math.max(0, totalEvents - brokerEventIds.size),
      isDemoMode: isDemo
    }
  }

  public previewOverwriteSync(input: SyncOverwritePreviewInput): SyncOverwritePreview {
    this.assertNotDemoMode()
    this.pruneExpiredPreviews()
    const engine = this.requireEngine()
    const targetFilePath = resolveSnapshotFilePath(input)
    const now = this.nowProvider()
    const nowIso = now.toISOString()
    const locale = input.locale === 'en' ? 'en' : 'zh-CN'

    const partition = classifyBrokerApiAccounts(engine, this.deps.getExtraBrokerAccountIds?.())
    const { brokerAssetIds, brokerEventIds } = collectBrokerProtectedIds(
      engine,
      partition.brokerApiAccountIds
    )
    const totalAssets = engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM assets')?.c ?? 0
    const totalEvents = engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM ledger_events')?.c ?? 0
    const localManualAssetCount = Math.max(0, totalAssets - brokerAssetIds.size)
    const localManualTransactionCount = Math.max(0, totalEvents - brokerEventIds.size)

    const remoteFileExists =
      fs.existsSync(targetFilePath) && !fs.statSync(targetFilePath).isDirectory()
    let remoteReadableWithPassphrase = false
    let remoteSnapshotId: string | null = null
    let remoteSnapshotSha256: string | null = null
    let remoteExportedAt: string | null = null
    let remoteSourceDevice: string | null = null
    let remoteAccountCount: number | null = null
    let remoteAssetCount: number | null = null
    let remoteTransactionCount: number | null = null

    if (remoteFileExists) {
      const rawBytes = fs.readFileSync(targetFilePath)
      remoteSnapshotSha256 = crypto.createHash('sha256').update(rawBytes).digest('hex')
      if (input.passphrase && input.passphrase.length > 0) {
        try {
          const decoded = decodeEncryptedOverwriteSnapshot(rawBytes, input.passphrase)
          remoteReadableWithPassphrase = true
          remoteSnapshotId = decoded.snapshot.snapshotId
          remoteExportedAt = decoded.snapshot.exportedAt
          remoteSourceDevice = decoded.snapshot.sourceDeviceName
          remoteAccountCount = decoded.snapshot.counts.accounts
          remoteAssetCount = decoded.snapshot.counts.assets
          remoteTransactionCount = decoded.snapshot.counts.transactions
        } catch (err) {
          if (input.direction === 'pull_overwrite_local') {
            throw err
          }
          remoteReadableWithPassphrase = false
        }
      }
    } else if (input.direction === 'pull_overwrite_local') {
      throw new SnapshotOverwriteError(
        'NOT_FOUND',
        `Remote encrypted snapshot file not found: ${path.basename(targetFilePath)}`
      )
    }

    const token = crypto.randomBytes(24).toString('hex')
    const expiresAtMs = now.getTime() + PREVIEW_TOKEN_TTL_MS
    this.issuedPreviews.set(token, {
      token,
      direction: input.direction,
      targetFilePath,
      remoteSnapshotSha256,
      expiresAtMs
    })

    const brokerCount = partition.brokerAccounts.length
    const isPush = input.direction === 'push_overwrite_remote'
    const warningTitle =
      locale === 'en'
        ? isPush
          ? 'Confirm Overwrite Remote Cloud Snapshot'
          : 'Confirm Overwrite Local Non-Broker Ledger'
        : isPush
          ? '确认覆盖云端同步快照'
          : '确认覆盖本地非券商账本数据'

    const warningMessage =
      locale === 'en'
        ? isPush
          ? `This will encrypt and OVERWRITE the remote cloud snapshot (${path.basename(targetFilePath)}) with your ${partition.manualAccounts.length} local manual/CSV/OCR account(s) and ${localManualTransactionCount} transaction(s). ${brokerCount} Broker API account(s) are isolated and excluded from cloud overwrite.`
          : `This will OVERWRITE your local non-broker accounts (${partition.manualAccounts.length} -> ${remoteAccountCount ?? 0}) and transactions (${localManualTransactionCount} -> ${remoteTransactionCount ?? 0}) with the remote snapshot. An automatic local backup will be saved first, and all ${brokerCount} Broker API account(s) will remain untouched.`
        : isPush
          ? `此操作将以本地 ${partition.manualAccounts.length} 个手工/CSV/OCR 账户和 ${localManualTransactionCount} 条交易记录加密并覆盖云端快照（${path.basename(targetFilePath)}）。已隔离保护的 ${brokerCount} 个券商 API 账户不会被上传或覆盖。`
          : `此操作将以云端快照覆盖本地非券商账户（${partition.manualAccounts.length} -> ${remoteAccountCount ?? 0}）与交易记录（${localManualTransactionCount} -> ${remoteTransactionCount ?? 0}）。系统将先自动创建本地恢复备份，且 ${brokerCount} 个券商 API 账户将被完整隔离保留、绝不被覆盖。`

    return {
      syncMode: LOCKED_SYNC_POLICY_MODE,
      direction: input.direction,
      requiresConfirmation: true,
      previewToken: token,
      expiresAt: new Date(expiresAtMs).toISOString(),
      targetFilePath,
      remoteFileExists,
      remoteReadableWithPassphrase,
      remoteSnapshotId,
      remoteSnapshotSha256,
      remoteExportedAt,
      remoteSourceDevice,
      remoteAccountCount,
      remoteAssetCount,
      remoteTransactionCount,
      localTimestamp: nowIso,
      localManualAccountCount: partition.manualAccounts.length,
      localManualAssetCount,
      localManualTransactionCount,
      protectedBrokerApiAccountCount: brokerCount,
      protectedBrokerApiAccounts: partition.brokerAccounts,
      warningTitle,
      warningMessage
    }
  }

  public executeOverwriteSync(input: SyncOverwriteExecuteInput): SyncOverwriteExecutionResult {
    this.assertNotDemoMode()
    this.pruneExpiredPreviews()

    // Mandatory explicit confirmation gate (Fail-Closed!)
    if (input.confirmedOverwrite !== true) {
      throw new SnapshotOverwriteError(
        'OVERWRITE_CONFIRMATION_REQUIRED',
        'Overwrite sync requires explicit user confirmation (confirmedOverwrite: true)'
      )
    }

    const engine = this.requireEngine()
    const targetFilePath = resolveSnapshotFilePath(input)
    const now = this.nowProvider()
    const nowIso = now.toISOString()

    if (input.previewToken) {
      const rec = this.issuedPreviews.get(input.previewToken)
      if (!rec || rec.direction !== input.direction || rec.targetFilePath !== targetFilePath) {
        throw new SnapshotOverwriteError(
          'INVALID_PREVIEW_TOKEN',
          'Overwrite preview token is invalid, expired, or does not match direction/target'
        )
      }
      this.issuedPreviews.delete(input.previewToken)
    }

    if (input.direction === 'push_overwrite_remote') {
      const snapshot = buildNonBrokerOverwriteSnapshot(engine, {
        sourceDeviceName: this.deps.getDeviceLabel?.() ?? 'Desktop',
        nowIso,
        extraBrokerAccountIds: this.deps.getExtraBrokerAccountIds?.()
      })
      const encoded = encodeEncryptedOverwriteSnapshot(snapshot, input.passphrase)
      writeAtomicFile(targetFilePath, encoded.frame)
      return {
        syncMode: LOCKED_SYNC_POLICY_MODE,
        direction: 'push_overwrite_remote',
        targetFilePath,
        snapshotId: snapshot.snapshotId,
        snapshotSha256: encoded.sha256,
        completedAt: nowIso,
        writtenAccountCount: snapshot.counts.accounts,
        writtenAssetCount: snapshot.counts.assets,
        writtenTransactionCount: snapshot.counts.transactions,
        preservedBrokerApiAccountCount: snapshot.excludedBrokerAccountCount,
        preOverwriteBackupPath: null
      }
    }

    // pull_overwrite_local:
    if (!fs.existsSync(targetFilePath) || fs.statSync(targetFilePath).isDirectory()) {
      throw new SnapshotOverwriteError(
        'NOT_FOUND',
        `Remote encrypted snapshot file not found: ${path.basename(targetFilePath)}`
      )
    }
    const rawBytes = fs.readFileSync(targetFilePath)
    const { snapshot, sha256 } = decodeEncryptedOverwriteSnapshot(rawBytes, input.passphrase)

    // 1. Automatic local pre-overwrite recovery backup via VACUUM INTO
    fs.mkdirSync(this.deps.backupsDir, { recursive: true })
    const stamp = nowIso.replace(/[:.]/g, '-')
    const preOverwriteBackupPath = path.join(
      this.deps.backupsDir,
      `pre-overwrite-sync-${stamp}-${crypto.randomBytes(3).toString('hex')}.db`
    )
    const escapedBackupPath = preOverwriteBackupPath.replace(/'/g, "''")
    engine.exec(`VACUUM INTO '${escapedBackupPath}'`)

    // 2. Atomic broker-API-preserving overwrite inside a single SQLite transaction
    const partition = classifyBrokerApiAccounts(engine, this.deps.getExtraBrokerAccountIds?.())
    const protectedBrokerAccountIds = partition.brokerApiAccountIds
    const { brokerAssetIds, brokerEventIds } = collectBrokerProtectedIds(
      engine,
      protectedBrokerAccountIds
    )

    let writtenAccountsCount = 0
    let writtenAssetsCount = 0
    let writtenEventsCount = 0

    engine.transaction(() => {
      engine.exec('PRAGMA defer_foreign_keys = ON;')

      // A. Child tables first in strict FK dependency order (preserving ALL Broker API rows!)
      if (tableExists(engine, 'payment_allocations')) {
        if (brokerEventIds.size === 0) {
          engine.run('DELETE FROM payment_allocations')
        } else {
          const keepPayments = new Set(
            engine
              .all<{ id: string; ledger_event_id: string }>(
                'SELECT id, ledger_event_id FROM repayment_payments'
              )
              .filter((r) => brokerEventIds.has(r.ledger_event_id))
              .map((r) => r.id)
          )
          deleteRowsNotInSet(engine, 'payment_allocations', 'payment_id', keepPayments)
        }
      }
      if (tableExists(engine, 'repayment_payments')) {
        if (brokerEventIds.size === 0) {
          engine.run('DELETE FROM repayment_payments')
        } else {
          const allPay = engine.all<{ id: string; ledger_event_id: string }>(
            'SELECT id, ledger_event_id FROM repayment_payments'
          )
          const delPay = engine.prepare('DELETE FROM repayment_payments WHERE id = ?')
          for (const r of allPay) {
            if (!brokerEventIds.has(r.ledger_event_id)) delPay.run(r.id)
          }
        }
      }
      if (tableExists(engine, 'obligation_instances')) {
        const keepOblIds = new Set(
          tableExists(engine, 'recurring_obligations')
            ? engine
                .all<{ id: string; linked_cash_account_id: string; target_asset_id: string | null }>(
                  'SELECT id, linked_cash_account_id, target_asset_id FROM recurring_obligations'
                )
                .filter(
                  (r) =>
                    protectedBrokerAccountIds.has(r.linked_cash_account_id) &&
                    (!r.target_asset_id || brokerAssetIds.has(r.target_asset_id))
                )
                .map((r) => r.id)
            : []
        )
        const allInst = engine.all<{
          id: string
          obligation_id: string
          linked_cash_account_id_snapshot: string
        }>('SELECT id, obligation_id, linked_cash_account_id_snapshot FROM obligation_instances')
        const delInst = engine.prepare('DELETE FROM obligation_instances WHERE id = ?')
        for (const r of allInst) {
          if (
            !protectedBrokerAccountIds.has(r.linked_cash_account_id_snapshot) ||
            !keepOblIds.has(r.obligation_id)
          ) {
            delInst.run(r.id)
          }
        }
      }
      if (tableExists(engine, 'recurring_obligations')) {
        const allRec = engine.all<{
          id: string
          linked_cash_account_id: string
          target_asset_id: string | null
        }>('SELECT id, linked_cash_account_id, target_asset_id FROM recurring_obligations')
        const delRec = engine.prepare('DELETE FROM recurring_obligations WHERE id = ?')
        for (const r of allRec) {
          const keep =
            protectedBrokerAccountIds.has(r.linked_cash_account_id) &&
            (!r.target_asset_id || brokerAssetIds.has(r.target_asset_id))
          if (!keep) delRec.run(r.id)
        }
      }
      if (tableExists(engine, 'obligations')) {
        const allObl = engine.all<{
          id: string
          linked_cash_account_id: string
          target_asset_id: string | null
        }>('SELECT id, linked_cash_account_id, target_asset_id FROM obligations')
        const delObl = engine.prepare('DELETE FROM obligations WHERE id = ?')
        for (const r of allObl) {
          const keep =
            protectedBrokerAccountIds.has(r.linked_cash_account_id) &&
            (!r.target_asset_id || brokerAssetIds.has(r.target_asset_id))
          if (!keep) delObl.run(r.id)
        }
      }
      if (tableExists(engine, 'credit_card_statements')) {
        const keepCardIds = new Set(
          tableExists(engine, 'credit_cards')
            ? engine
                .all<{ id: string; account_id: string; default_cash_account_id: string }>(
                  'SELECT id, account_id, default_cash_account_id FROM credit_cards'
                )
                .filter(
                  (c) =>
                    protectedBrokerAccountIds.has(c.account_id) &&
                    protectedBrokerAccountIds.has(c.default_cash_account_id)
                )
                .map((c) => c.id)
            : []
        )
        const allStmts = engine.all<{
          id: string
          card_id: string
          linked_cash_account_id_snapshot: string
        }>('SELECT id, card_id, linked_cash_account_id_snapshot FROM credit_card_statements')
        const delStmt = engine.prepare('DELETE FROM credit_card_statements WHERE id = ?')
        for (const s of allStmts) {
          if (
            !protectedBrokerAccountIds.has(s.linked_cash_account_id_snapshot) ||
            !keepCardIds.has(s.card_id)
          ) {
            delStmt.run(s.id)
          }
        }
      }
      if (tableExists(engine, 'credit_cards')) {
        const allCards = engine.all<{
          id: string
          account_id: string
          default_cash_account_id: string
        }>('SELECT id, account_id, default_cash_account_id FROM credit_cards')
        const delCard = engine.prepare('DELETE FROM credit_cards WHERE id = ?')
        for (const c of allCards) {
          if (
            !protectedBrokerAccountIds.has(c.account_id) ||
            !protectedBrokerAccountIds.has(c.default_cash_account_id)
          ) {
            delCard.run(c.id)
          }
        }
      }
      if (tableExists(engine, 'pending_fund_subscriptions')) {
        const cols = new Set(getTableColumns(engine, 'pending_fund_subscriptions'))
        if (cols.has('account_id') && cols.has('asset_id')) {
          const allPend = engine.all<{
            id: string
            account_id: string
            asset_id: string
            subscribe_event_id: string | null
          }>('SELECT id, account_id, asset_id, subscribe_event_id FROM pending_fund_subscriptions')
          const delPend = engine.prepare('DELETE FROM pending_fund_subscriptions WHERE id = ?')
          for (const r of allPend) {
            const keep =
              protectedBrokerAccountIds.has(r.account_id) &&
              brokerAssetIds.has(r.asset_id) &&
              (!r.subscribe_event_id || brokerEventIds.has(r.subscribe_event_id))
            if (!keep) delPend.run(r.id)
          }
        } else {
          deleteRowsNotInSet(engine, 'pending_fund_subscriptions', 'subscribe_event_id', brokerEventIds)
        }
      }
      if (tableExists(engine, 'trade_journals')) {
        deleteRowsNotInSet(engine, 'trade_journals', 'event_id', brokerEventIds)
      }
      if (tableExists(engine, 'holdings_snapshots')) {
        const allSnaps = engine.all<{
          id: string
          account_id: string
          asset_id: string
          event_id: string | null
        }>('SELECT id, account_id, asset_id, event_id FROM holdings_snapshots')
        const delSnap = engine.prepare('DELETE FROM holdings_snapshots WHERE id = ?')
        for (const r of allSnaps) {
          const keep =
            protectedBrokerAccountIds.has(r.account_id) &&
            brokerAssetIds.has(r.asset_id) &&
            (!r.event_id || brokerEventIds.has(r.event_id))
          if (!keep) delSnap.run(r.id)
        }
      }
      if (tableExists(engine, 'corporate_actions')) {
        const rows = engine.all<{
          id: string
          account_id: string | null
          asset_id: string | null
        }>('SELECT id, account_id, asset_id FROM corporate_actions')
        const del = engine.prepare('DELETE FROM corporate_actions WHERE id = ?')
        for (const r of rows) {
          const accOk = !r.account_id || protectedBrokerAccountIds.has(r.account_id)
          const assetOk = !r.asset_id || brokerAssetIds.has(r.asset_id)
          if (!(accOk && assetOk) || (!r.account_id && !r.asset_id)) {
            del.run(r.id)
          }
        }
      }
      if (tableExists(engine, 'sip_plans')) {
        const rows = engine.all<{ id: string; account_id: string; asset_id: string }>(
          'SELECT id, account_id, asset_id FROM sip_plans'
        )
        const del = engine.prepare('DELETE FROM sip_plans WHERE id = ?')
        for (const r of rows) {
          if (!protectedBrokerAccountIds.has(r.account_id) || !brokerAssetIds.has(r.asset_id)) {
            del.run(r.id)
          }
        }
      }
      if (tableExists(engine, 'dca_plans')) {
        const rows = engine.all<{ id: string; account_id: string; asset_id: string }>(
          'SELECT id, account_id, asset_id FROM dca_plans'
        )
        const del = engine.prepare('DELETE FROM dca_plans WHERE id = ?')
        for (const r of rows) {
          if (!protectedBrokerAccountIds.has(r.account_id) || !brokerAssetIds.has(r.asset_id)) {
            del.run(r.id)
          }
        }
      }
      if (tableExists(engine, 'contribution_limits')) {
        if (protectedBrokerAccountIds.size === 0) {
          engine.run('UPDATE contribution_limits SET linked_account_id = NULL')
        } else {
          const kept = [...protectedBrokerAccountIds]
          const ph = kept.map(() => '?').join(', ')
          engine.run(
            `UPDATE contribution_limits SET linked_account_id = NULL WHERE linked_account_id IS NOT NULL AND linked_account_id NOT IN (${ph})`,
            ...kept
          )
        }
      }
      if (tableExists(engine, 'import_rules')) {
        if (protectedBrokerAccountIds.size === 0) {
          engine.run('UPDATE import_rules SET action_account_id = NULL')
        } else {
          const kept = [...protectedBrokerAccountIds]
          const ph = kept.map(() => '?').join(', ')
          engine.run(
            `UPDATE import_rules SET action_account_id = NULL WHERE action_account_id IS NOT NULL AND action_account_id NOT IN (${ph})`,
            ...kept
          )
        }
      }
      if (tableExists(engine, 'alert_rules')) {
        if (protectedBrokerAccountIds.size === 0 && brokerAssetIds.size === 0) {
          engine.run('UPDATE alert_rules SET asset_id = NULL, account_id = NULL')
        } else {
          const rows = engine.all<{
            id: string
            account_id: string | null
            asset_id: string | null
          }>('SELECT id, account_id, asset_id FROM alert_rules')
          const upd = engine.prepare('UPDATE alert_rules SET asset_id = ?, account_id = ? WHERE id = ?')
          for (const r of rows) {
            const nextAsset = r.asset_id && brokerAssetIds.has(r.asset_id) ? r.asset_id : null
            const nextAcc =
              r.account_id && protectedBrokerAccountIds.has(r.account_id) ? r.account_id : null
            if (nextAsset !== r.asset_id || nextAcc !== r.account_id) {
              upd.run(nextAsset, nextAcc, r.id)
            }
          }
        }
      }
      if (tableExists(engine, 'reconciliation_locks')) {
        const cols = new Set(getTableColumns(engine, 'reconciliation_locks'))
        if (cols.has('account_id')) {
          deleteRowsNotInSet(engine, 'reconciliation_locks', 'account_id', protectedBrokerAccountIds)
        }
      }
      if (tableExists(engine, 'calibration_entries')) {
        const allCal = engine.all<{
          id: string
          asset_id: string
          event_id: string
          linked_cash_account_id: string | null
        }>('SELECT id, asset_id, event_id, linked_cash_account_id FROM calibration_entries')
        const delCal = engine.prepare('DELETE FROM calibration_entries WHERE id = ?')
        for (const r of allCal) {
          const keep =
            brokerAssetIds.has(r.asset_id) &&
            brokerEventIds.has(r.event_id) &&
            (!r.linked_cash_account_id || protectedBrokerAccountIds.has(r.linked_cash_account_id))
          if (!keep) delCal.run(r.id)
        }
      }
      deleteRowsNotInSet(engine, 'cash_checkpoints', 'account_id', protectedBrokerAccountIds)
      if (tableExists(engine, 'position_entries')) {
        if (protectedBrokerAccountIds.size === 0) {
          engine.run('DELETE FROM position_entries')
        } else {
          const allPos = engine.all<{ id: string; account_id: string; asset_id: string; event_id: string }>(
            'SELECT id, account_id, asset_id, event_id FROM position_entries'
          )
          const delPos = engine.prepare('DELETE FROM position_entries WHERE id = ?')
          for (const row of allPos) {
            if (
              !protectedBrokerAccountIds.has(row.account_id) ||
              !brokerAssetIds.has(row.asset_id) ||
              !brokerEventIds.has(row.event_id)
            ) {
              delPos.run(row.id)
            }
          }
        }
      }
      if (tableExists(engine, 'cash_entries')) {
        if (protectedBrokerAccountIds.size === 0) {
          engine.run('DELETE FROM cash_entries')
        } else {
          const allCash = engine.all<{ id: string; account_id: string; event_id: string }>(
            'SELECT id, account_id, event_id FROM cash_entries'
          )
          const delCash = engine.prepare('DELETE FROM cash_entries WHERE id = ?')
          for (const row of allCash) {
            if (!protectedBrokerAccountIds.has(row.account_id) || !brokerEventIds.has(row.event_id)) {
              delCash.run(row.id)
            }
          }
        }
      }
      deleteRowsNotInSet(engine, 'ledger_events', 'id', brokerEventIds)
      if (tableExists(engine, 'income_announcements')) {
        deleteRowsNotInSet(engine, 'income_announcements', 'asset_id', brokerAssetIds)
      }
      if (tableExists(engine, 'asset_taxonomy_assignments')) {
        deleteRowsNotInSet(engine, 'asset_taxonomy_assignments', 'asset_id', brokerAssetIds)
      }
      if (tableExists(engine, 'quotes_cache')) {
        deleteRowsNotInSet(engine, 'quotes_cache', 'asset_id', brokerAssetIds)
      }
      deleteRowsNotInSet(engine, 'assets', 'id', brokerAssetIds)
      deleteRowsNotInSet(engine, 'accounts', 'id', protectedBrokerAccountIds)

      // B. Upsert canonical normalized remote rows (supporting BOTH Desktop & Android snapshots!)
      const existingGroups = engine.all<{ id: string }>('SELECT id FROM portfolio_groups')
      const normalizedGroups = (snapshot.tables.portfolio_groups ?? []).map((g) =>
        normalizeIncomingGroup(g, nowIso)
      )
      upsertRowsByAllowedColumns(engine, 'portfolio_groups', normalizedGroups)

      const validGroupIds = new Set<string>([
        ...existingGroups.map((g) => g.id),
        ...normalizedGroups.map((g) => String(g.id))
      ])
      let defaultGroupId = validGroupIds.values().next().value as string | undefined
      if (!defaultGroupId) {
        defaultGroupId = 'grp-default-sync'
        upsertRowsByAllowedColumns(engine, 'portfolio_groups', [
          {
            id: defaultGroupId,
            name: 'Default',
            scope: 'investment',
            color: '#3B82F6',
            sort_order: 0,
            created_at: nowIso
          }
        ])
        validGroupIds.add(defaultGroupId)
      }

      // Deduplicate instruments by `canonical_key` against existing local instruments so
      // `price_observations`, `watchlist`, and protected broker `assets` FKs NEVER break!
      const existingInstRows = engine.all<{ id: string; canonical_key: string }>(
        'SELECT id, canonical_key FROM instruments'
      )
      const existingInstIdByKey = new Map(existingInstRows.map((r) => [r.canonical_key, r.id]))
      const instrumentIdRemap = new Map<string, string>()
      const instToUpsert: Array<Record<string, unknown>> = []
      const instById = new Map<string, Record<string, unknown>>()
      for (const r of existingInstRows) {
        instById.set(r.id, { id: r.id, canonical_key: r.canonical_key })
      }
      for (const rawInst of snapshot.tables.instruments ?? []) {
        const norm = normalizeIncomingInstrument(rawInst, nowIso)
        const incomingId = String(norm.id)
        const key = String(norm.canonical_key)
        const existingId = existingInstIdByKey.get(key)
        if (existingId && existingId !== incomingId) {
          instrumentIdRemap.set(incomingId, existingId)
          instById.set(existingId, { ...norm, id: existingId })
        } else {
          existingInstIdByKey.set(key, incomingId)
          instById.set(incomingId, norm)
          instToUpsert.push(norm)
        }
      }
      upsertRowsByAllowedColumns(engine, 'instruments', instToUpsert)

      // Defensively filter & normalize incoming accounts/assets/events/entries
      const incomingAccounts = (snapshot.tables.accounts ?? [])
        .filter((r) => !protectedBrokerAccountIds.has(String(r.id)))
        .map((r) => normalizeIncomingAccount(r, defaultGroupId!, validGroupIds))
      const accById = new Map(incomingAccounts.map((a) => [String(a.id), a]))
      upsertRowsByAllowedColumns(engine, 'accounts', incomingAccounts)

      const incomingAssets = (snapshot.tables.assets ?? [])
        .filter(
          (r) =>
            !protectedBrokerAccountIds.has(String(r.account_id)) &&
            !brokerAssetIds.has(String(r.id)) &&
            accById.has(String(r.account_id))
        )
        .map((r) =>
          normalizeIncomingAsset(
            r,
            instById,
            accById,
            defaultGroupId!,
            validGroupIds,
            instrumentIdRemap
          )
        )
      const assetById = new Map(incomingAssets.map((a) => [String(a.id), a]))
      const incomingAssetIdSet = new Set(assetById.keys())
      upsertRowsByAllowedColumns(engine, 'assets', incomingAssets)

      const incomingEvents = (snapshot.tables.ledger_events ?? [])
        .filter((r) => !brokerEventIds.has(String(r.id)))
        .map((r) => normalizeIncomingLedgerEvent(r, nowIso))
      const incomingEventIdSet = new Set(incomingEvents.map((e) => String(e.id)))
      // Null out any dangling reverses_event_id / related_event_id referencing excluded events
      const sanitizedEvents = incomingEvents.map((e) => ({
        ...e,
        reverses_event_id:
          e.reverses_event_id && incomingEventIdSet.has(String(e.reverses_event_id))
            ? e.reverses_event_id
            : null,
        related_event_id:
          e.related_event_id && incomingEventIdSet.has(String(e.related_event_id))
            ? e.related_event_id
            : null
      }))
      upsertRowsByAllowedColumns(engine, 'ledger_events', sanitizedEvents)

      const snapshotBaseCcy = normalizeCurrency(snapshot.baseCurrency, 'CNY') as CurrencyCode
      const incomingPosEntries = (snapshot.tables.position_entries ?? [])
        .filter(
          (r) =>
            !protectedBrokerAccountIds.has(String(r.account_id)) &&
            accById.has(String(r.account_id)) &&
            incomingEventIdSet.has(String(r.event_id)) &&
            incomingAssetIdSet.has(String(r.asset_id))
        )
        .map((r) =>
          normalizeIncomingPositionEntry(
            r,
            assetById,
            accById,
            defaultGroupId!,
            validGroupIds,
            snapshotBaseCcy
          )
        )
      upsertRowsByAllowedColumns(engine, 'position_entries', incomingPosEntries)

      const incomingCashEntries = (snapshot.tables.cash_entries ?? [])
        .filter(
          (r) =>
            !protectedBrokerAccountIds.has(String(r.account_id)) &&
            accById.has(String(r.account_id)) &&
            incomingEventIdSet.has(String(r.event_id))
        )
        .map((r) =>
          normalizeIncomingCashEntry(r, accById, defaultGroupId!, validGroupIds, snapshotBaseCcy)
        )
      upsertRowsByAllowedColumns(engine, 'cash_entries', incomingCashEntries)

      const rawCheckpoints = (snapshot.tables.cash_checkpoints ?? []).filter(
        (r) =>
          !protectedBrokerAccountIds.has(String(r.account_id)) &&
          accById.has(String(r.account_id))
      )
      const synthesizedCcEvents: Array<Record<string, unknown>> = []
      const incomingCheckpoints: Array<Record<string, unknown>> = []
      for (const r of rawCheckpoints) {
        let evId = nonEmptyStr(r.event_id)
        if (!evId || !incomingEventIdSet.has(evId)) {
          evId = `ev-cc-${String(r.id)}`
          if (!incomingEventIdSet.has(evId)) {
            incomingEventIdSet.add(evId)
            synthesizedCcEvents.push(
              normalizeIncomingLedgerEvent(
                {
                  id: evId,
                  event_type: 'CALIBRATION',
                  event_date:
                    nonEmptyStr(r.observed_date) ??
                    nonEmptyStr(r.business_date) ??
                    nowIso.slice(0, 10),
                  seq_in_day: safeInt(r.seq_in_day ?? r.intraday_sequence, 0),
                  source: 'system',
                  note: typeof r.note === 'string' ? r.note : 'Cash checkpoint'
                },
                nowIso
              )
            )
          }
        }
        incomingCheckpoints.push(normalizeIncomingCashCheckpoint(r, accById, nowIso, evId))
      }
      if (synthesizedCcEvents.length > 0) {
        upsertRowsByAllowedColumns(engine, 'ledger_events', synthesizedCcEvents)
      }
      upsertRowsByAllowedColumns(engine, 'cash_checkpoints', incomingCheckpoints)

      const incomingCalibrations = (snapshot.tables.calibration_entries ?? [])
        .filter(
          (r) =>
            incomingAssetIdSet.has(String(r.asset_id)) &&
            incomingEventIdSet.has(String(r.event_id))
        )
        .map((r) => {
          const norm = normalizeIncomingCalibrationEntry(r, nowIso)
          const linked = norm.linked_cash_account_id
          if (linked && !accById.has(String(linked)) && !protectedBrokerAccountIds.has(String(linked))) {
            norm.linked_cash_account_id = null
          }
          return norm
        })
      upsertRowsByAllowedColumns(engine, 'calibration_entries', incomingCalibrations)

      const incomingFxRates =
        snapshot.tables.fx_rates ??
        ((snapshot.tables as Record<string, unknown>).fx_rates_cache as
          | Array<Record<string, unknown>>
          | undefined) ??
        []
      upsertRowsByAllowedColumns(engine, 'fx_rates', incomingFxRates)

      const incomingQuotesCache = (snapshot.tables.quotes_cache ?? []).filter((r) =>
        incomingAssetIdSet.has(String(r.asset_id))
      )
      upsertRowsByAllowedColumns(engine, 'quotes_cache', incomingQuotesCache)

      // P2 #4 symmetry: ALWAYS overwrite local `ai_weekly_briefs_v1` when field is an array (including `[]`)
      if (Array.isArray(snapshot.tables.ai_weekly_briefs)) {
        const sanitizedBriefs: AiWeeklyBriefV1[] = []
        for (const item of snapshot.tables.ai_weekly_briefs) {
          const res = validateAndSanitizeWeeklyBriefV1(item)
          if (res.ok && res.brief) sanitizedBriefs.push(res.brief)
        }
        engine.run(
          `INSERT INTO app_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          AI_WEEKLY_BRIEFS_META_KEY,
          JSON.stringify(sanitizedBriefs.slice(0, 52)),
          nowIso
        )
      }
      if (Array.isArray(snapshot.tables.custom_strategy_tags)) {
        engine.run(
          `INSERT INTO app_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          CUSTOM_STRATEGY_TAGS_META_KEY,
          JSON.stringify(snapshot.tables.custom_strategy_tags),
          nowIso
        )
      }

      if (tableExists(engine, 'portfolio_snapshots')) {
        engine.run('UPDATE portfolio_snapshots SET recalc_dirty = 1')
      }

      const fkCheck = engine.pragmaForeignKeyCheck()
      if (!fkCheck.ok) {
        throw new SnapshotOverwriteError(
          'CORRUPTED_SNAPSHOT',
          `Foreign key verification failed after snapshot overwrite (${fkCheck.violations.length} violation(s))`
        )
      }

      writtenAccountsCount = incomingAccounts.length
      writtenAssetsCount = incomingAssets.length
      writtenEventsCount = sanitizedEvents.length
    })

    this.deps.onAfterLocalOverwrite?.()

    return {
      syncMode: LOCKED_SYNC_POLICY_MODE,
      direction: 'pull_overwrite_local',
      targetFilePath,
      snapshotId: snapshot.snapshotId,
      snapshotSha256: sha256,
      completedAt: nowIso,
      writtenAccountCount: writtenAccountsCount,
      writtenAssetCount: writtenAssetsCount,
      writtenTransactionCount: writtenEventsCount,
      preservedBrokerApiAccountCount: protectedBrokerAccountIds.size,
      preOverwriteBackupPath
    }
  }
}
