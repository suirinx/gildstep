import { APP_VERSION } from '../../appVersion'
import { getAppLocale, tShared } from '../../../shared/i18n'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  ALL_GROUP_SCOPE_KEY,
  CURRENT_SCHEMA_VERSION,
  MOBILE_CRYPTO_APP_ID,
  MOBILE_CRYPTO_SPEC_LABEL,
  MOBILE_DRAFT_INBOX_DIR,
  MOBILE_DRAFT_MAX_BYTES,
  MOBILE_PROJECTION_DIR,
  MOBILE_PROJECTION_FILENAME_REGEX,
  MOBILE_PROJECTION_MANIFEST_FILENAME,
  computeSyncTargetIdentity,
  type AssetClass,
  type CommitMobileDraftInboxResult,
  type CommittedMobileDraftReceipt,
  type CredentialSecretState,
  type CurrencyCode,
  type DismissMobileDraftInboxResult,
  type Market,
  type MobileDraftInboxItem,
  type MobileDraftInboxRejectedFile,
  type MobileDraftInboxScanResult,
  type MobilePairingPayloadResult,
  type MobilePairingSanitizedMeta,
  type MobileProjectionActivityItem,
  type MobileProjectionAnnualAttribution,
  type MobileProjectionGoalSummaryItem,
  type MobileProjectionManifestV1,
  type MobileProjectionPayloadV1,
  type MobileProjectionPerformancePoint,
  type MobileProjectionPublishResult,
  type MobileProjectionResearchBriefItem,
  type MobileProjectionReturnCalendarMonth,
  type MobileProjectionStatusSummary,
  type MobileProjectionWatchlistItem,
  type MobileProjectionXraySummary,
  type PriceUnit,
  type ProxyConfig,
  type SyncManifestRecord,
  type SyncMirrorMode,
  type SyncMirrorSettingsRecord,
  type SyncMirrorStatusResult,
  type SyncPushResult,
  type UpdateSyncMirrorSettingsInput
} from '../../../shared/types/domain'
import {
  MobileSyncCodecError,
  buildMobilePairingUri,
  buildMobileProjectionFileName,
  decodeHfdraft,
  encodeHfproj,
  inspectHfdraftHeader,
  isValidMobileDraftFileName,
  sanitizeFolderHintForPairing,
  sanitizeWebdavForPairing,
  validateMobileProjectionManifest
} from '../../../shared/engine/mobileSyncCodec'
import { generateQrMatrix } from '../../../shared/engine/qrMatrix'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import { computeContentFingerprint } from '../../../shared/engine/ledger'
import { PRICE_SCALE, QTY_SCALE, currencyMinorFactor } from '../../../shared/engine/money'
import { computeReturnCalendar } from '../../../shared/engine/wealthPlanner'
import {
  GSBACKUP_MAX_FILE_BYTES,
  createVerifiedBackupSync,
  exportEncryptedBackup,
  verifyCandidateDatabase,
  decryptEncryptedBackupToFile
} from '../../db/backup'
import {
  getProfileAutoBackupDir,
  getProfileStagingDir,
  getSqliteCompanionPaths,
  type FolioStoragePaths,
  type SqliteEngine
} from '../../db/engine'
import {
  createRepositories,
  redactResearchDigestText,
  type RepositoryWriteGate
} from '../../db/repositories'
import { META_KEYS } from '../../db/schema'
import {
  type ElectronSessionLike,
  toElectronProxyConfig
} from '../quotes/sessionClient'
import {
  type DnsLookupFn,
  defaultDnsLookup,
  isPrivateOrReservedIp
} from '../intel/intelService'
import {
  isSafeStorageAvailableSync,
  safeStorageDecryptSync,
  safeStorageEncryptAsync,
  type SafeStorageLike
} from '../ocr/ocrService'

export const SYNC_WEBDAV_SESSION_PARTITION = 'persist:sync-webdav' as const
export const SYNC_MANIFEST_FILENAME = 'gildstep-sync-manifest.json'
export const SYNC_MANIFEST_MAX_BYTES = 64 * 1024 // 64 KiB cap for remote sync manifest JSON
export const SYNC_CONFIG_VERSION = 2 as const
export const DEFAULT_SYNC_MAX_SNAPSHOTS = 15
const SAFE_SNAPSHOT_FILENAME_REGEX = /^[a-zA-Z0-9._-]+\.gsbackup$/
const SYNC_SNAPSHOT_PREFIX = 'gildstep-sync-r'
const GENERATED_SNAPSHOT_NAME =
  /^gildstep-sync-r(\d{6,})-\d{8}-\d{6}(?:-[a-f0-9]{12})?\.gsbackup$/
const ALLOWED_SYNC_MANIFEST_KEYS = new Set([
  'formatVersion',
  'app',
  'profile',
  'schemaVersion',
  'revision',
  'deviceId',
  'deviceName',
  'updatedAt',
  'latestFile',
  'sha256',
  'sizeBytes',
  'kdf',
  'cipher'
])
const ISO_8601_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return isLeap ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

export function isValidIso8601Timestamp(raw: string): boolean {
  const match = ISO_8601_TIMESTAMP_RE.exec(raw)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInGregorianMonth(year, month) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false
  }
  if (match[7] !== 'Z') {
    const tzHour = Number(match[9])
    const tzMinute = Number(match[10])
    if (tzHour > 23 || tzMinute > 59) return false
  }
  return Number.isFinite(Date.parse(raw))
}
const WEBDAV_TIMEOUT_MS = 25_000

export type SyncMirrorErrorCode =
  | 'VALIDATION_ERROR'
  | 'SAFE_STORAGE_UNAVAILABLE'
  | 'SSRF_BLOCKED'
  | 'PROXY_UNREACHABLE'
  | 'SYNC_NOT_CONFIGURED'
  | 'SYNC_CONFLICT'
  | 'CONFLICT_PRECONDITION_FAILED'
  | 'SYNC_SNAPSHOT_CHANGED'
  | 'SYNC_IN_PROGRESS'
  | 'SHA256_MISMATCH'
  | 'WEBDAV_ERROR'
  | 'IO_ERROR'

export type SyncConflictReason =
  | 'same_revision_hash_divergence'
  | 'etag_mismatch'
  | 'remote_revision_ahead'
  | 'divergent_local_and_remote'

export interface SyncMirrorSettingsWithState extends SyncMirrorSettingsRecord {
  lastRemoteEtag?: string | null
  hasLocalUnpublishedChanges?: boolean
  localUnpublishedChanges?: boolean
}

export interface SyncMirrorStatusWithForkGuard extends SyncMirrorStatusResult {
  settings: SyncMirrorSettingsWithState
  conflictReason?: SyncConflictReason | null
  errorCode?: SyncMirrorErrorCode | null
  remoteRevision?: number | null
  lastSyncedRevision?: number
  hasLocalUnpublishedChanges?: boolean
  localUnpublishedChanges?: boolean
  remotePayloadSha256?: string | null
  lastSyncedSha256?: string | null
  localSnapshotSha256?: string | null
  remoteEtag?: string | null
  lastRemoteEtag?: string | null
}

export interface SyncPushResultWithForkGuard extends SyncPushResult {
  conflictReason?: SyncConflictReason | null
  errorCode?: SyncMirrorErrorCode | null
  remoteRevision?: number | null
  lastSyncedRevision?: number
  hasLocalUnpublishedChanges?: boolean
  localUnpublishedChanges?: boolean
  remotePayloadSha256?: string | null
  lastSyncedSha256?: string | null
  localSnapshotSha256?: string | null
  preservedSnapshotFile?: string | null
  remoteEtag?: string | null
  expectedEtag?: string | null
}

export interface GetSyncStatusOptions {
  localRevision?: number | null
  localSnapshotSha256?: string | null
  hasLocalUnpublishedChanges?: boolean
}

export interface EvaluateSyncStateInput {
  remoteManifest: SyncManifestRecord | null
  lastSyncedRevision: number
  lastSyncedSha256: string | null
  localSnapshotSha256?: string | null
  localRevision?: number | null
  localDeviceId: string
  hasLocalUnpublishedChanges: boolean
}

export interface SyncStateEvaluation {
  remoteStatus: 'in_sync' | 'local_ahead' | 'remote_ahead' | 'conflict'
  conflictReason: SyncConflictReason | null
  remoteRevision: number | null
  lastSyncedRevision: number
  hasLocalUnpublishedChanges: boolean
  localUnpublishedChanges: boolean
  remotePayloadSha256: string | null
  lastSyncedSha256: string | null
  localSnapshotSha256: string | null
}

export class SyncMirrorError extends Error {
  public readonly code: SyncMirrorErrorCode

  constructor(code: SyncMirrorErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'SyncMirrorError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

interface PersistedSyncConfig {
  configVersion: number
  enabled: boolean
  mode: SyncMirrorMode
  folderPath: string
  webdavUrl: string
  webdavUsername: string
  webdavRemoteDir: string
  allowLocalHttpWebdav: boolean
  maxSnapshots: number
  deviceId: string
  deviceName: string
  deviceNameCustomized: boolean
  lastSyncedRevision: number
  lastSyncedAt: string | null
  lastSyncedSha256: string | null
  lastSyncedFile: string | null
  lastRemoteEtag: string | null
  lastSyncedLocalFingerprint: string | null
  publishMobileProjection: boolean
  autoPublishMobileProjection: boolean
  lastMobileProjectionRevision: number | null
  lastMobileProjectionAt: string | null
  lastMobileProjectionSha256: string | null
  lastMobileProjectionFile: string | null
  lastMobileProjectionSizeBytes: number | null
  acknowledgedDraftIds: string[]
  acknowledgedIdempotencyKeys: string[]
}

interface RemoteManifestReadResult {
  manifest: SyncManifestRecord | null
  etag: string | null
}

interface PersistedSyncSecrets {
  syncPassphraseBase64?: string
  webdavPasswordBase64?: string
  webdavPasswordTargetKey?: string
}

export interface WebdavFetchResponseLike {
  ok: boolean
  status: number
  headers?: { get: (name: string) => string | null } | Headers
  body?: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | null
  text: () => Promise<string>
  arrayBuffer: () => Promise<ArrayBuffer>
}

export type WebdavFetchFn = (
  url: string,
  init: {
    method: string
    headers?: Record<string, string>
    body?: Uint8Array | string
    redirect: 'manual'
    signal?: AbortSignal
  }
) => Promise<WebdavFetchResponseLike>

export interface SyncMirrorServiceOptions {
  securityDir: string
  storagePaths: FolioStoragePaths
  safeStorage?: SafeStorageLike | null
  webdavSession?: ElectronSessionLike | null
  webdavFetchImpl?: WebdavFetchFn
  initialProxyConfig?: ProxyConfig
  dnsLookup?: DnsLookupFn
  nowProvider?: () => Date
  webdavTimeoutMs?: number
  unlinkFileImpl?: (filePath: string) => void
}

export function buildAnonymousDeviceName(deviceId: string): string {
  return `Desktop-${deviceId.replace(/[^a-fA-F0-9]/g, '').slice(-4).toUpperCase() || '0000'}`
}

/**
 * Canonical WebDAV credential binding tuple: `(protocol, host, port, username, normalizedBasePath)`.
 * Prevents saved passwords from ever being sent to a changed host/port/path/user or HTTP downgrade.
 */
export function normalizeWebdavTargetKey(rawUrl: string, username: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (!host) return null
    const defaultPort = protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : ''
    const port = parsed.port || defaultPort
    const normalizedBasePath = parsed.pathname.replace(/\/+$/, '') || '/'
    return JSON.stringify([protocol, host, port, username.trim(), normalizedBasePath])
  } catch {
    return null
  }
}

function normalizeFolderPathForCompare(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  const resolved = path.resolve(trimmed).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isLinkLocalMetadataIp(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower.startsWith('169.254.')) return true
  if (lower.startsWith('fe80:')) return true
  return false
}

function isLocalLanOrLoopbackIp(ip: string): boolean {
  if (isLinkLocalMetadataIp(ip)) return false
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '127.0.0.1' || lower.startsWith('127.')) return true
  if (lower.startsWith('10.')) return true
  if (lower.startsWith('192.168.')) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(lower)) return true
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true
  return false
}

/**
 * Validates WebDAV base URL strictly:
 * - Rejects embedded URL credentials (`https://user:pass@host`) and non-HTTP(S) schemes.
 * - Default mode requires `https://` and blocks private/loopback/metadata IPs (SSRF protection).
 * - When `allowLocalHttpWebdav` is explicitly enabled (for local Synology/QNAP NAS or LAN WebDAV),
 *   permits `http://` or `https://` strictly to RFC1918 LAN or loopback (never link-local metadata 169.254.*).
 */
export async function validateWebdavEndpointUrl(
  rawUrl: string,
  allowLocalHttpWebdav: boolean,
  dnsLookup: DnsLookupFn = defaultDnsLookup
): Promise<URL> {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncUrlRequired'))
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncInvalidUrl'))
  }

  if (parsed.username || parsed.password) {
    throw new SyncMirrorError(
      'VALIDATION_ERROR',
      tShared(getAppLocale(), 'services:syncEmbeddedCredentials')
    )
  }

  if (parsed.search || parsed.hash || trimmed.includes('?') || trimmed.includes('#')) {
    throw new SyncMirrorError(
      'VALIDATION_ERROR',
      tShared(getAppLocale(), 'services:syncQueryOrFragment')
    )
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SyncMirrorError('SSRF_BLOCKED', tShared(getAppLocale(), 'services:syncScheme'))
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncInvalidHostname'))
  }

  // Resolve IP(s) to enforce strict SSRF/LAN boundary
  let resolvedIps: string[] = []
  if (net.isIP(host)) {
    resolvedIps = [host]
  } else if (host === 'localhost') {
    resolvedIps = ['127.0.0.1']
  } else {
    try {
      const records = await dnsLookup(host)
      resolvedIps = records.map((r) => r.address)
    } catch (err) {
      throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDnsFailed', { host }), err)
    }
  }

  if (resolvedIps.length === 0) {
    throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDnsEmpty', { host }))
  }

  for (const ip of resolvedIps) {
    if (isLinkLocalMetadataIp(ip)) {
      throw new SyncMirrorError('SSRF_BLOCKED', tShared(getAppLocale(), 'services:syncBlockedAddress'))
    }
    const isPrivate = isPrivateOrReservedIp(ip)
    if (parsed.protocol === 'http:') {
      if (!allowLocalHttpWebdav || !isLocalLanOrLoopbackIp(ip)) {
        throw new SyncMirrorError(
          'SSRF_BLOCKED',
          tShared(getAppLocale(), 'services:syncRequiresHttps')
        )
      }
    } else if (isPrivate && !allowLocalHttpWebdav) {
      throw new SyncMirrorError(
        'SSRF_BLOCKED',
        tShared(getAppLocale(), 'services:syncRequiresLocalAccess')
      )
    }
  }

  return parsed
}

export function sanitizeRemoteSubdir(rawDir: string): string {
  const cleaned = rawDir
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (!cleaned) return 'Gildstep-Sync'
  const segments = cleaned.split('/').filter(Boolean)
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || !/^[a-zA-Z0-9._\u4e00-\u9fa5 -]{1,64}$/.test(seg)) {
      throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncInvalidFolder', {
        segment: seg
      }))
    }
  }
  return segments.join('/')
}

export function isValidSafeSnapshotFileName(fileName: string): boolean {
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
    return false
  }
  return SAFE_SNAPSHOT_FILENAME_REGEX.test(fileName)
}

export function parseSyncManifestJson(rawText: string): SyncManifestRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncManifestJson'), err)
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncManifestFormat'))
  }
  const obj = parsed as Record<string, unknown>
  if (obj.formatVersion !== 1 || obj.app !== 'Gildstep' || obj.profile !== 'real') {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncManifestProtocol'))
  }
  const unknownKeys = Object.keys(obj).filter((k) => !ALLOWED_SYNC_MANIFEST_KEYS.has(k))
  if (
    unknownKeys.length > 0 ||
    typeof obj.revision !== 'number' ||
    !Number.isSafeInteger(obj.revision) ||
    obj.revision < 1 ||
    typeof obj.schemaVersion !== 'number' ||
    !Number.isSafeInteger(obj.schemaVersion) ||
    obj.schemaVersion < 1 ||
    obj.kdf !== 'scrypt' ||
    obj.cipher !== 'aes-256-gcm' ||
    typeof obj.deviceId !== 'string' ||
    !obj.deviceId.trim() ||
    typeof obj.deviceName !== 'string' ||
    !obj.deviceName.trim() ||
    obj.deviceName.length > 120 ||
    typeof obj.updatedAt !== 'string' ||
    !isValidIso8601Timestamp(obj.updatedAt) ||
    typeof obj.latestFile !== 'string' ||
    !isValidSafeSnapshotFileName(obj.latestFile) ||
    typeof obj.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(obj.sha256) ||
    typeof obj.sizeBytes !== 'number' ||
    !Number.isSafeInteger(obj.sizeBytes) ||
    obj.sizeBytes <= 0 ||
    obj.sizeBytes > GSBACKUP_MAX_FILE_BYTES
  ) {
    throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncManifestFields'))
  }

  return {
    formatVersion: 1,
    app: 'Gildstep',
    profile: 'real',
    schemaVersion: obj.schemaVersion,
    revision: obj.revision,
    deviceId: obj.deviceId,
    deviceName: obj.deviceName,
    updatedAt: obj.updatedAt,
    latestFile: obj.latestFile,
    sha256: obj.sha256.toLowerCase(),
    sizeBytes: obj.sizeBytes,
    kdf: obj.kdf,
    cipher: obj.cipher
  }
}

function canonicalizeSqlValue(val: unknown): string {
  if (val === null) return 'null'
  if (val === undefined) return 'undefined'
  if (typeof val === 'bigint') return `bi:${val.toString()}`
  if (val instanceof Uint8Array) return `bin:${Buffer.from(val).toString('base64')}`
  return JSON.stringify(val)
}

const MAX_LOGICAL_FINGERPRINT_DB_BYTES = 16 * 1024 * 1024 // 16 MiB cap for logical SQLite row hashing

function computeRawDbFilesFingerprint(dbPath: string): string | null {
  try {
    const mainStat = fs.lstatSync(dbPath)
    if (!mainStat.isFile() || mainStat.isSymbolicLink() || mainStat.size > GSBACKUP_MAX_FILE_BYTES) {
      return null
    }
    const hash = crypto.createHash('sha256')
    const mainBuf = fs.readFileSync(dbPath)
    hash.update('main:')
    hash.update(String(mainBuf.length))
    hash.update(':')
    hash.update(mainBuf)

    const companions = getSqliteCompanionPaths(dbPath)
    for (const [label, compPath] of [
      ['wal', companions.wal],
      ['journal', companions.journal]
    ] as const) {
      if (!fs.existsSync(compPath)) continue
      const compStat = fs.lstatSync(compPath)
      if (!compStat.isFile() || compStat.isSymbolicLink() || compStat.size === 0) continue
      if (compStat.size > GSBACKUP_MAX_FILE_BYTES) return null
      const compBuf = fs.readFileSync(compPath)
      hash.update(`|${label}:`)
      hash.update(String(compBuf.length))
      hash.update(':')
      hash.update(compBuf)
    }
    return hash.digest('hex')
  } catch {
    return null
  }
}

function sha256BufferHex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function normalizeSha256(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  return /^[a-f0-9]{64}$/.test(trimmed) ? trimmed : null
}

/**
 * Sanitizes an HTTP ETag header value (RFC 9110 §8.8.3) while preserving strong/weak
 * entity-tag syntax verbatim so `If-Match` comparisons remain exact and header-injection safe.
 */
export function normalizeHttpEtag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 256 || /[\r\n\0]/.test(trimmed)) {
    return null
  }
  return trimmed
}

function extractResponseEtag(res: WebdavFetchResponseLike): string | null {
  const raw = res.headers?.get?.('etag') ?? res.headers?.get?.('ETag') ?? null
  return normalizeHttpEtag(raw)
}

/**
 * Pure 3-axis sync state & same-revision fork detector:
 * - Axis 1: `remoteRevision` (+ `remotePayloadSha256`)
 * - Axis 2: `lastSyncedRevision` (+ `lastSyncedSha256` & optional `localSnapshotSha256`)
 * - Axis 3: `hasLocalUnpublishedChanges`
 *
 * Invariant: when `remoteRevision === localRevision`, NEVER return `'in_sync'` if
 * `remotePayloadSha256` differs from `lastSyncedSha256` or `localSnapshotSha256` (or if
 * `lastSyncedSha256` is missing). Always return `'conflict'` with
 * `conflictReason: 'same_revision_hash_divergence'`.
 */
export function evaluateSyncState(input: EvaluateSyncStateInput): SyncStateEvaluation {
  const lastSyncedRevision =
    Number.isSafeInteger(input.lastSyncedRevision) && input.lastSyncedRevision >= 0
      ? input.lastSyncedRevision
      : 0
  const effectiveLocalRevision =
    typeof input.localRevision === 'number' &&
    Number.isSafeInteger(input.localRevision) &&
    input.localRevision >= 0
      ? input.localRevision
      : lastSyncedRevision
  const lastSyncedSha256 = normalizeSha256(input.lastSyncedSha256)
  const localSnapshotSha256 = normalizeSha256(input.localSnapshotSha256)
  const hasLocalUnpublishedChanges = Boolean(input.hasLocalUnpublishedChanges)

  if (!input.remoteManifest) {
    return {
      remoteStatus: effectiveLocalRevision > 0 ? 'local_ahead' : 'in_sync',
      conflictReason: null,
      remoteRevision: null,
      lastSyncedRevision,
      hasLocalUnpublishedChanges,
      localUnpublishedChanges: hasLocalUnpublishedChanges,
      remotePayloadSha256: null,
      lastSyncedSha256,
      localSnapshotSha256
    }
  }

  const remoteRevision = input.remoteManifest.revision
  const remotePayloadSha256 = input.remoteManifest.sha256.toLowerCase()

  if (remoteRevision === effectiveLocalRevision) {
    const hashDiverged =
      lastSyncedSha256 === null ||
      remotePayloadSha256 !== lastSyncedSha256 ||
      (localSnapshotSha256 !== null &&
        (remotePayloadSha256 !== localSnapshotSha256 || localSnapshotSha256 !== lastSyncedSha256))

    if (hashDiverged) {
      return {
        remoteStatus: 'conflict',
        conflictReason: 'same_revision_hash_divergence',
        remoteRevision,
        lastSyncedRevision,
        hasLocalUnpublishedChanges,
        localUnpublishedChanges: hasLocalUnpublishedChanges,
        remotePayloadSha256,
        lastSyncedSha256,
        localSnapshotSha256
      }
    }

    if (hasLocalUnpublishedChanges) {
      return {
        remoteStatus: 'local_ahead',
        conflictReason: null,
        remoteRevision,
        lastSyncedRevision,
        hasLocalUnpublishedChanges: true,
        localUnpublishedChanges: true,
        remotePayloadSha256,
        lastSyncedSha256,
        localSnapshotSha256
      }
    }

    return {
      remoteStatus: 'in_sync',
      conflictReason: null,
      remoteRevision,
      lastSyncedRevision,
      hasLocalUnpublishedChanges: false,
      localUnpublishedChanges: false,
      remotePayloadSha256,
      lastSyncedSha256,
      localSnapshotSha256
    }
  }

  if (remoteRevision > effectiveLocalRevision) {
    if (
      hasLocalUnpublishedChanges &&
      effectiveLocalRevision > 0 &&
      input.remoteManifest.deviceId !== input.localDeviceId
    ) {
      return {
        remoteStatus: 'conflict',
        conflictReason: 'divergent_local_and_remote',
        remoteRevision,
        lastSyncedRevision,
        hasLocalUnpublishedChanges: true,
        localUnpublishedChanges: true,
        remotePayloadSha256,
        lastSyncedSha256,
        localSnapshotSha256
      }
    }

    return {
      remoteStatus: 'remote_ahead',
      conflictReason: null,
      remoteRevision,
      lastSyncedRevision,
      hasLocalUnpublishedChanges,
      localUnpublishedChanges: hasLocalUnpublishedChanges,
      remotePayloadSha256,
      lastSyncedSha256,
      localSnapshotSha256
    }
  }

  return {
    remoteStatus: 'local_ahead',
    conflictReason: null,
    remoteRevision,
    lastSyncedRevision,
    hasLocalUnpublishedChanges,
    localUnpublishedChanges: hasLocalUnpublishedChanges,
    remotePayloadSha256,
    lastSyncedSha256,
    localSnapshotSha256
  }
}

function formatSameRevisionForkMessage(
  remoteManifest: SyncManifestRecord,
  lastSyncedRevision: number,
  lastSyncedSha256: string | null,
  policyNote?: string
): string {
  const remoteDigest = remoteManifest.sha256.toLowerCase().slice(0, 12)
  const localDigest = lastSyncedSha256 ? lastSyncedSha256.slice(0, 12) : 'missing'
  if (getAppLocale() === 'en') {
    const base = `Content fork detected at revision r${remoteManifest.revision} (last synced r${lastSyncedRevision}): remote SHA-256 ${remoteDigest} differs from local SHA-256 ${localDigest} (device ${remoteManifest.deviceName}). Silent overwrite is blocked; pull and restore or explicitly confirm a forced overwrite.`
    return policyNote ? `${base} ${policyNote}` : base
  }
  const base = `检测到同修订号分叉冲突（r${remoteManifest.revision}，本机上次同步 r${lastSyncedRevision}）：远端密文摘要 ${remoteDigest}（设备「${remoteManifest.deviceName}」）与本机摘要 ${localDigest} 不一致。已阻断静默覆盖，请先拉取核验或显式确认强制覆盖`
  return policyNote ? `${base}（${policyNote}）` : base
}

function formatPreconditionConflictMessage(
  remoteManifest: SyncManifestRecord | null,
  lastSyncedRevision: number,
  preservedSnapshotFile: string
): string {
  const remoteDesc = remoteManifest
    ? `r${remoteManifest.revision} / ${remoteManifest.sha256.slice(0, 12)}`
    : 'updated manifest'
  if (getAppLocale() === 'en') {
    return `WebDAV conditional write rejected (HTTP 412 Precondition Failed / ETag mismatch) while updating from r${lastSyncedRevision} (remote is now ${remoteDesc}). Local changes and uploaded snapshot ${preservedSnapshotFile} were preserved without overwriting the remote manifest. Refresh status and resolve explicitly.`
  }
  return `WebDAV 条件写入冲突（HTTP 412 Precondition Failed / ETag 不匹配，本机基线 r${lastSyncedRevision}，远端当前 ${remoteDesc}）。已保留本机修改与已上传的不可变快照 ${preservedSnapshotFile}，未覆盖远端清单；请刷新状态后显式处理冲突。`
}

function formatDivergentLocalAndRemoteMessage(
  remoteManifest: SyncManifestRecord,
  lastSyncedRevision: number
): string {
  if (getAppLocale() === 'en') {
    return `Sync conflict: remote advanced to r${remoteManifest.revision} (device ${remoteManifest.deviceName}) while this device also has unpublished local changes on top of r${lastSyncedRevision}.`
  }
  return `检测到双向分叉冲突：远端已由设备「${remoteManifest.deviceName}」推进至 r${remoteManifest.revision}，同时本机在 r${lastSyncedRevision} 之后存在未发布修改。`
}

function formatLocalUnpublishedAheadMessage(revision: number): string {
  if (getAppLocale() === 'en') {
    return `Local ledger has unpublished changes since synced revision r${revision}. Push an encrypted snapshot to update the remote mirror.`
  }
  return `本机账本在已同步版本 r${revision} 之后存在未发布修改，可推送加密镜像同步至远端。`
}

function formatUtcStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

export function buildSnapshotFileName(revision: number, now: Date, sha256Hex?: string): string {
  const hashSuffix =
    typeof sha256Hex === 'string' && /^[a-f0-9]{12,}$/i.test(sha256Hex.trim())
      ? `-${sha256Hex.trim().toLowerCase().slice(0, 12)}`
      : ''
  return `${SYNC_SNAPSHOT_PREFIX}${String(revision).padStart(6, '0')}-${formatUtcStamp(now)}${hashSuffix}.gsbackup`
}

function atomicWriteFileSync(targetPath: string, data: Buffer | string): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.hf-sync-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmpPath, data)
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true })
    } catch {
      // ignore cleanup error
    }
    throw err
  }
}

function joinWebdavUrl(baseUrl: URL, remoteDir: string, fileName?: string): string {
  const target = new URL(baseUrl.origin)
  const basePath = baseUrl.pathname.replace(/\/+$/, '')
  const encodedDir = remoteDir
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/')
  target.pathname = fileName
    ? `${basePath}/${encodedDir}/${encodeURIComponent(fileName)}`
    : `${basePath}/${encodedDir}/`
  return target.toString()
}

function joinWebdavSubpath(
  baseUrl: URL,
  remoteDir: string,
  subSegments: readonly string[],
  isDir = false
): string {
  const target = new URL(baseUrl.origin)
  const basePath = baseUrl.pathname.replace(/\/+$/, '')
  const dirParts = remoteDir
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
  const subParts = subSegments.filter(Boolean).map((s) => encodeURIComponent(s))
  const joined = [basePath, ...dirParts, ...subParts].filter(Boolean).join('/')
  target.pathname = `${joined.startsWith('/') ? '' : '/'}${joined}${isDir ? '/' : ''}`
  return target.toString()
}

const MAX_PERSISTED_ACK_DRAFT_IDS = 2000

function normalizeStringListCapped(raw: unknown, maxLen: number): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 160 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out.length > maxLen ? out.slice(out.length - maxLen) : out
}

function buildMobileProjectionStatusSummary(
  cfg: PersistedSyncConfig
): MobileProjectionStatusSummary {
  return {
    enabled: Boolean(cfg.publishMobileProjection),
    lastPublishedRevision: cfg.lastMobileProjectionRevision,
    lastPublishedAt: cfg.lastMobileProjectionAt,
    lastPublishedSha256: cfg.lastMobileProjectionSha256,
    lastPublishedFile: cfg.lastMobileProjectionFile,
    lastPublishedSizeBytes: cfg.lastMobileProjectionSizeBytes,
    acknowledgedDraftIdsCount: cfg.acknowledgedDraftIds.length
  }
}

function parseWebdavPropfindBasenames(xmlText: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const hrefRe = /<(?:[a-zA-Z0-9_-]+:)?href[^>]*>([^<]{1,1024})<\/(?:[a-zA-Z0-9_-]+:)?href>/gi
  let match: RegExpExecArray | null
  while ((match = hrefRe.exec(xmlText)) !== null) {
    const rawHref = match[1].trim()
    if (!rawHref || rawHref.endsWith('/')) continue
    let decodedPath = rawHref
    try {
      decodedPath = decodeURIComponent(rawHref)
    } catch {
      // Keep raw segment if percent-decoding fails
    }
    const clean = decodedPath.split('?')[0].split('#')[0].replace(/\/+$/, '')
    const baseName = clean.split('/').pop() ?? ''
    if (!baseName || baseName === MOBILE_DRAFT_INBOX_DIR || seen.has(baseName)) continue
    seen.add(baseName)
    out.push(baseName)
  }
  return out
}

function inferDraftAssetDefaults(
  symbol: string,
  currency: CurrencyCode,
  explicitMarket?: Market | null
): { market: Market; assetClass: AssetClass; priceUnit: PriceUnit } {
  if (explicitMarket) {
    const assetClass: AssetClass =
      explicitMarket === 'CN_A'
        ? 'equity_cn'
        : explicitMarket === 'CN_ETF'
          ? 'etf'
          : explicitMarket === 'CN_OTC_FUND'
            ? 'mutual_fund'
            : explicitMarket === 'HK'
              ? 'equity_hk'
              : explicitMarket === 'US'
                ? 'equity_us'
                : explicitMarket === 'GOLD_CN' || explicitMarket === 'GOLD_INTL'
                  ? 'gold'
                  : explicitMarket === 'CRYPTO'
                    ? 'crypto'
                    : explicitMarket === 'CASH_FI'
                      ? 'fixed_income'
                      : 'equity_global'
    const priceUnit: PriceUnit =
      explicitMarket === 'CN_OTC_FUND'
        ? 'unit_nav'
        : explicitMarket === 'GOLD_CN'
          ? 'gram'
          : explicitMarket === 'GOLD_INTL'
            ? 'oz'
            : explicitMarket === 'CRYPTO'
              ? 'coin'
              : 'share'
    return { market: explicitMarket, assetClass, priceUnit }
  }
  const sym = symbol.trim().toUpperCase()
  if (currency === 'CNY' && /^(51|15|56|58)\d{4}$/.test(sym)) {
    return { market: 'CN_ETF', assetClass: 'etf', priceUnit: 'share' }
  }
  if (currency === 'CNY' && /^\d{6}$/.test(sym)) {
    return { market: 'CN_A', assetClass: 'equity_cn', priceUnit: 'share' }
  }
  if (currency === 'HKD' || /^\d{5}$/.test(sym)) {
    return { market: 'HK', assetClass: 'equity_hk', priceUnit: 'share' }
  }
  if (currency === 'USD') {
    return { market: 'US', assetClass: 'equity_us', priceUnit: 'share' }
  }
  return { market: 'NON_STANDARD', assetClass: 'other', priceUnit: 'share' }
}

function buildMobileProjectionPayloadFromEngine(
  engine: SqliteEngine,
  acknowledgedDraftIds: readonly string[],
  now: Date
): { payload: MobileProjectionPayloadV1; schemaVersion: number } {
  let schemaVersion: number = CURRENT_SCHEMA_VERSION
  try {
    const row = engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.SCHEMA_VERSION
    )
    if (row?.value_json) {
      const parsed = JSON.parse(row.value_json) as unknown
      if (typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 1) {
        schemaVersion = parsed
      }
    }
  } catch {
    // Fall back to CURRENT_SCHEMA_VERSION
  }

  const repos = createRepositories(engine, { nowProvider: () => now })
  const settings = repos.portfolio.getSettings()
  const asOfDate = getTodayIsoInTimezone(now, 'Asia/Shanghai')
  const overview = repos.portfolio.getOverview({
    scope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    displayCurrency: settings.displayCurrency,
    asOfDate
  })
  const positions = repos.portfolio.listPositions({
    scope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY
  })
  const accounts = repos.portfolio.listAccounts({ includeArchived: false })
  const cashBalances = repos.portfolio.listCashBalances()
  const cashMetrics = repos.obligations.getCashMetrics(
    asOfDate,
    settings.obligationReserveWindowDays
  )
  const cardsById = new Map(repos.obligations.listCards().map((c) => [c.id, c]))
  const recurringById = new Map(repos.obligations.listRecurringObligations().map((r) => [r.id, r]))
  const upcomingStatements = repos.obligations
    .listStatementsWithRemaining({ asOfDate })
    .filter((s) => s.remainingMinor > 0)
  const upcomingInstances = repos.obligations
    .listObligationInstances({ asOfDate })
    .filter((i) => i.remainingMinor > 0 && i.status !== 'paid' && i.status !== 'skipped')
  const fxRates = repos.portfolio.getFxRates()

  const cashByAccountCurrency = new Map<
    string,
    { totalMinor: number; frozenMinor: number; availableMinor: number }
  >()
  for (const bal of cashBalances) {
    cashByAccountCurrency.set(`${bal.accountId}:${bal.currency}`, {
      totalMinor: Math.trunc(bal.totalMinor),
      frozenMinor: Math.trunc(bal.frozenMinor),
      availableMinor: Math.trunc(bal.availableMinor)
    })
  }

  const portfolioMarketValueBaseMinor = Math.max(
    0,
    Math.trunc(overview.totalAssetsBaseMinor) - Math.trunc(overview.cashTotalBaseMinor)
  )
  const creditCardUnpaidBaseMinor = Math.max(0, Math.trunc(overview.creditCardDebtBaseMinor))
  const mandatoryDue30dBaseMinor = Math.max(
    0,
    Math.trunc(cashMetrics.totalMandatoryReservedBaseMinor) - creditCardUnpaidBaseMinor
  )
  const trueInvestableCashBaseMinor =
    cashMetrics.personalRealInvestableBaseMinor !== undefined
      ? cashMetrics.personalRealInvestableBaseMinor !== null
        ? Math.trunc(cashMetrics.personalRealInvestableBaseMinor)
        : null
      : Math.trunc(cashMetrics.familyRealInvestableBaseMinor)

  const missingCashFx = Array.from(
    new Set<CurrencyCode>([
      ...(cashMetrics.missingFxCurrencies ?? []),
      ...(cashMetrics.missingObligationFxCurrencies ?? [])
    ])
  ).sort()

  const obligationsUpcoming = [
    ...upcomingStatements.map((s) => {
      const card = cardsById.get(s.cardId)
      return {
        id: s.statementId,
        kind: 'credit_card_statement' as const,
        title: card ? `${card.cardName} (${s.cycleKey})` : `Card Statement ${s.cycleKey}`,
        dueDate: s.dueDate,
        currency: s.currency,
        remainingMinor: Math.trunc(s.remainingMinor),
        isOverdue: Boolean(s.isOverdue),
        status: s.status
      }
    }),
    ...upcomingInstances.map((inst) => {
      const def = recurringById.get(inst.obligationId)
      return {
        id: inst.id,
        kind: 'recurring_obligation' as const,
        title: def ? `${def.name} (${inst.cycleKey})` : `Obligation ${inst.cycleKey}`,
        dueDate: inst.dueDate,
        currency: inst.currency,
        remainingMinor: Math.trunc(inst.remainingMinor),
        isOverdue: inst.status === 'overdue' || inst.dueDate < asOfDate,
        status: inst.status
      }
    })
  ].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id))

  const payload: MobileProjectionPayloadV1 = {
    payloadVersion: 2,
    generatedAt: now.toISOString(),
    asOfDate,
    baseCurrency: overview.baseCurrency,
    displayCurrency: overview.displayCurrency,
    privacyDefaultMasked: true,
    overview: {
      netWorthBaseMinor: Math.trunc(overview.netWorthBaseMinor),
      totalAssetsBaseMinor: Math.trunc(overview.totalAssetsBaseMinor),
      portfolioMarketValueBaseMinor,
      totalLiabilitiesBaseMinor: Math.trunc(overview.totalLiabilitiesBaseMinor),
      dailyChangeBaseMinor:
        overview.dailyChangeBaseMinor !== null ? Math.trunc(overview.dailyChangeBaseMinor) : null,
      dailyChangeRatioBps:
        overview.dailyChangeRatio !== null && Number.isFinite(overview.dailyChangeRatio)
          ? Math.round(overview.dailyChangeRatio * 10_000)
          : null,
      dailyChangeIsStale: Boolean(overview.dailyChangeIsStale),
      fromDate: overview.dailyChangeFromDate ?? null,
      toDate: overview.dailyChangeToDate ?? null,
      missingFxCurrencies: [...(overview.missingFxCurrencies ?? [])].sort()
    },
    cashMetrics: {
      cashTotalBaseMinor: Math.trunc(overview.cashTotalBaseMinor),
      cashFrozenBaseMinor: Math.trunc(overview.cashFrozenBaseMinor),
      creditCardUnpaidBaseMinor,
      mandatoryDue30dBaseMinor,
      trueInvestableCashBaseMinor,
      reserveWindowDays: Math.trunc(settings.obligationReserveWindowDays),
      missingFxCurrencies: missingCashFx
    },
    accounts: accounts.map((acc) => {
      const bal = cashByAccountCurrency.get(`${acc.id}:${acc.defaultCurrency}`)
      return {
        id: acc.id,
        name: acc.name,
        institution: acc.institution,
        accountType: acc.accountType,
        defaultCurrency: acc.defaultCurrency,
        isLiquidCash: Boolean(acc.isLiquidCash),
        includeInInvestment: Boolean(acc.includeInInvestment),
        groupId: acc.groupId,
        cashTotalMinor: bal?.totalMinor ?? 0,
        cashFrozenMinor: bal?.frozenMinor ?? 0,
        cashAvailableMinor: bal?.availableMinor ?? 0
      }
    }),
    holdings: positions.map((pos) => ({
      assetId: pos.assetId,
      accountId: pos.accountId,
      symbol: pos.asset.symbol,
      name: pos.asset.name,
      market: pos.asset.market,
      assetClass: pos.asset.assetClass,
      currency: pos.asset.currency,
      quantityScaled: Math.trunc(pos.quantityScaled),
      avgCostUnitPriceScaled: Math.trunc(pos.avgCostUnitPriceScaled),
      marketPriceScaled:
        pos.marketPriceScaled !== null ? Math.trunc(pos.marketPriceScaled) : null,
      costBasisMinor: Math.trunc(pos.costBasisMinor),
      costBasisBaseMinor: Math.trunc(pos.costBasisBaseMinor),
      marketValueMinor: pos.marketValueMinor !== null ? Math.trunc(pos.marketValueMinor) : null,
      marketValueBaseMinor:
        pos.marketValueBaseMinor !== null ? Math.trunc(pos.marketValueBaseMinor) : null,
      unrealizedPnlBaseMinor: Math.trunc(pos.unrealizedPnlBaseMinor),
      returnRatioBps:
        pos.returnRatio !== null && Number.isFinite(pos.returnRatio)
          ? Math.round(pos.returnRatio * 10_000)
          : null,
      missingPrice: Boolean(pos.missingPrice),
      missingFx: Boolean(pos.missingFx)
    })),
    obligationsUpcoming,
    fxRatesSnapshot: fxRates
      .map((fx) => ({
        pair: fx.pair,
        rateMicros: Math.trunc(fx.rateMicros),
        fetchedAt: fx.fetchedAt
      }))
      .sort((a, b) => a.pair.localeCompare(b.pair)),
    acknowledgedDraftIds: Array.from(new Set(acknowledgedDraftIds))
  }

  // GSPROJ v1.1 rich mobile fields (backward-compatible optional fields)
  // 1. Return Calendar (up to last 12 months with data from computeReturnCalendar)
  try {
    const snapRows = engine.all<{
      id: string
      scope: 'net_worth' | 'investment'
      group_scope_key: string
      snapshot_date: string
      base_currency: CurrencyCode
      version: number
      valuation_as_of: string
      total_assets_minor: number
      total_liabilities_minor: number
      net_worth_minor: number
      bod_external_cashflow_minor: number
      nav_unit_micros: number | null
      recalc_dirty: number
      valuation_audit_json: string | null
    }>(
      `SELECT * FROM portfolio_snapshots
       WHERE scope = 'net_worth' AND group_scope_key = ? AND base_currency = ?
       ORDER BY snapshot_date ASC, version ASC`,
      ALL_GROUP_SCOPE_KEY,
      overview.baseCurrency
    )
    const snapshots = snapRows.map((r) => ({
      id: r.id,
      scope: r.scope,
      groupScopeKey: r.group_scope_key,
      snapshotDate: r.snapshot_date,
      baseCurrency: r.base_currency,
      version: Number(r.version),
      valuationAsOf: r.valuation_as_of,
      totalAssetsMinor: Number(r.total_assets_minor),
      totalLiabilitiesMinor: Number(r.total_liabilities_minor),
      netWorthMinor: Number(r.net_worth_minor),
      bodExternalCashflowMinor: Number(r.bod_external_cashflow_minor),
      navUnitMicros: r.nav_unit_micros !== null ? Number(r.nav_unit_micros) : null,
      recalcDirty: r.recalc_dirty === 1,
      valuationAuditJson: r.valuation_audit_json
    }))
    const uniqueYearMonths = Array.from(
      new Set(snapshots.map((s) => s.snapshotDate.slice(0, 7)))
    )
      .sort((a, b) => a.localeCompare(b))
      .slice(-12)
    const calendarMonths: MobileProjectionReturnCalendarMonth[] = []
    for (const ym of uniqueYearMonths) {
      const [yStr, mStr] = ym.split('-')
      const yearNum = Number(yStr)
      const monthNum = Number(mStr)
      if (!Number.isInteger(yearNum) || !Number.isInteger(monthNum)) continue
      const cal = computeReturnCalendar({
        snapshots,
        currency: overview.baseCurrency,
        scope: 'net_worth',
        year: yearNum,
        month: monthNum,
        fallbackDate: asOfDate
      })
      const validDays = cal.days
        .filter((d) => d.hasData && d.pnlBaseMinor !== null && d.netWorthBaseMinor !== null)
        .map((d) => ({
          date: d.date,
          pnlMinor: Math.trunc(d.pnlBaseMinor!),
          returnBps:
            d.returnPct !== null && Number.isFinite(d.returnPct)
              ? Math.round(d.returnPct * 100)
              : null,
          closingNetWorthMinor: Math.trunc(d.netWorthBaseMinor!)
        }))
      if (validDays.length === 0) continue
      calendarMonths.push({
        yearMonth: ym,
        monthPnlMinor: Math.trunc(cal.monthSummary.totalPnlBaseMinor),
        monthReturnBps:
          cal.monthSummary.returnPct !== null && Number.isFinite(cal.monthSummary.returnPct)
            ? Math.round(cal.monthSummary.returnPct * 100)
            : null,
        winDays: cal.monthSummary.positiveDays,
        lossDays: cal.monthSummary.negativeDays,
        days: validDays
      })
    }
    payload.returnCalendar = { months: calendarMonths }
  } catch {
    payload.returnCalendar = { months: [] }
  }

  // 2. Performance Series (up to 365 daily points)
  try {
    const twr = repos.portfolio.getTwrSeries({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    const series: MobileProjectionPerformancePoint[] = twr.points.slice(-365).map((pt) => ({
      date: pt.snapshotDate,
      netWorthMinor: Math.trunc(pt.netWorthBaseMinor),
      cumulativeReturnBps:
        pt.navUnit !== null && Number.isFinite(pt.navUnit)
          ? Math.round((pt.navUnit - 1) * 10_000)
          : null
    }))
    payload.performanceSeries = series
  } catch {
    payload.performanceSeries = []
  }

  // 3. Annual Attribution (current year)
  try {
    const currentYearNum = Number(asOfDate.slice(0, 4))
    const attr = repos.portfolio.getAnnualAttribution({
      period: Number.isFinite(currentYearNum) ? currentYearNum : 'trailing_12m',
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    const annualAttribution: MobileProjectionAnnualAttribution = {
      year: asOfDate.slice(0, 4),
      marketPriceMinor: Math.trunc(attr.marketPriceContributionMinor),
      dividendsInterestMinor: Math.trunc(attr.dividendInterestMinor),
      fxImpactMinor: Math.trunc(attr.fxCurrencyContributionMinor),
      feesTaxMinor: Math.trunc(attr.feesAndWithholdingTaxMinor),
      netPnlMinor: Math.trunc(attr.totalGainMinor),
      reconciled: Boolean(attr.reconcilesExactly)
    }
    payload.annualAttribution = annualAttribution
  } catch {
    // Optional if insufficient snapshot history
  }

  // 4. Recent Activities (latest 100 events)
  try {
    const actRes = repos.wealthPlanner.listLedgerActivities({
      limit: 100,
      offset: 0,
      includeReversed: false
    })
    const recentActivities: MobileProjectionActivityItem[] = actRes.items.map((item) => ({
      id: item.eventId,
      eventDate: item.eventDate,
      eventType: item.eventType,
      accountId: item.accountId ?? '',
      accountName: item.accountName ?? '',
      ...(item.symbol ? { symbol: item.symbol } : {}),
      ...(item.market ? { market: item.market } : {}),
      ...(item.assetName ? { assetName: item.assetName } : {}),
      ...(item.quantityDeltaScaled !== null
        ? { quantityScaled: String(Math.trunc(item.quantityDeltaScaled)) }
        : {}),
      ...(item.unitPriceScaled !== null
        ? { priceScaled: String(Math.trunc(item.unitPriceScaled)) }
        : {}),
      amountMinor: Math.trunc(item.grossAmountMinor),
      currency: item.currency,
      feeMinor: Math.trunc(item.feeMinor),
      taxMinor: Math.trunc(item.taxMinor),
      ...(item.note ? { note: item.note } : {}),
      reversible: Boolean(item.canReverse)
    }))
    payload.recentActivities = recentActivities
  } catch {
    payload.recentActivities = []
  }

  // 5. Watchlist
  try {
    const wlItems = repos.portfolio.listWatchlist()
    const watchlist: MobileProjectionWatchlistItem[] = wlItems.map((w) => ({
      symbol: w.symbol,
      market: w.market,
      name: w.name,
      ...(w.latestPriceScaled !== null && w.latestPriceScaled > 0
        ? { lastPrice: (w.latestPriceScaled / PRICE_SCALE).toFixed(4).replace(/\.?0+$/, '') }
        : {}),
      changeBps: null,
      currency: w.currency
    }))
    payload.watchlist = watchlist
  } catch {
    payload.watchlist = []
  }

  // 6. Goals Summary
  try {
    const goalProgressList = repos.wealthPlanner.listGoals({ includeArchived: false })
    const goalsSummary: MobileProjectionGoalSummaryItem[] = goalProgressList.map((gp) => ({
      id: gp.goal.id,
      name: gp.goal.name,
      category: gp.goal.category,
      currentMinor: Math.trunc(gp.currentFundedMinor),
      targetMinor: Math.trunc(gp.goal.targetAmountMinor),
      currency: gp.goal.currency,
      ...(gp.goal.targetDate ? { targetDate: gp.goal.targetDate } : {})
    }))
    payload.goalsSummary = goalsSummary
  } catch {
    payload.goalsSummary = []
  }

  // 7. Portfolio X-Ray Summary
  try {
    const xray = repos.wealthPlanner.getPortfolioXray({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    const xraySummary: MobileProjectionXraySummary = {
      score: Math.trunc(xray.score),
      passedCount: Math.trunc(xray.passCount),
      totalCount: xray.checks.length,
      topWarnings: xray.checks
        .filter((c) => c.status !== 'pass')
        .slice(0, 5)
        .map((c) => ({
          id: c.id,
          severity: c.status === 'fail' ? 'critical' : 'warn',
          title: c.id
        }))
    }
    payload.xraySummary = xraySummary
  } catch {
    // Optional if X-Ray cannot compute on empty ledger
  }

  // 8. Latest 5 Redacted Research Briefs (STRICTLY ZERO personal monetary amounts!)
  try {
    const reports = repos.portfolio.listResearchReports({ limit: 5 })
    const trustedNumericTickers = new Set<string>(
      positions
        .map((p) => p.asset.symbol.trim().toUpperCase())
        .filter((s) => /^\d{5,6}$/.test(s))
    )
    const sensitiveAccountTokens = accounts
      .flatMap((a) => [a.name, a.institution])
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
    const scrubBriefText = (raw: string): string => {
      let cleaned = redactResearchDigestText(raw, trustedNumericTickers)
      for (const tok of sensitiveAccountTokens) {
        if (cleaned.includes(tok)) {
          cleaned = cleaned.split(tok).join('[account]')
        }
      }
      return cleaned.slice(0, 400)
    }
    const latestResearchBriefs: MobileProjectionResearchBriefItem[] = reports.map((rep) => {
      const topSignal = rep.payload?.signals?.[0]
      return {
        id: rep.id,
        createdAt: rep.createdAt,
        title: scrubBriefText(rep.title),
        ...(topSignal?.symbol ? { symbol: topSignal.symbol } : {}),
        summary: scrubBriefText(rep.summary),
        ...(topSignal?.finalAction ? { stance: topSignal.finalAction } : {})
      }
    })
    payload.latestResearchBriefs = latestResearchBriefs
  } catch {
    payload.latestResearchBriefs = []
  }

  return { payload, schemaVersion }
}

export class SyncMirrorService {
  private readonly securityDir: string
  private readonly configPath: string
  private readonly secretsPath: string
  private readonly storagePaths: FolioStoragePaths
  private readonly safeStorage: SafeStorageLike | null
  private readonly webdavSession: ElectronSessionLike | null
  private readonly webdavFetchImpl: WebdavFetchFn | null
  private readonly dnsLookup: DnsLookupFn
  private readonly nowProvider: () => Date
  private readonly webdavTimeoutMs: number
  private readonly unlinkFileImpl: (filePath: string) => void
  private readonly activeControllers = new Set<AbortController>()
  private activeWriteOp: 'push' | 'restore' | 'update_settings' | 'mobile_projection' | 'mobile_draft_commit' | null = null
  private proxyBlocked = false
  private autoPublishTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: SyncMirrorServiceOptions) {
    fs.mkdirSync(options.securityDir, { recursive: true })
    this.securityDir = options.securityDir
    this.configPath = path.join(options.securityDir, 'sync-config.json')
    this.secretsPath = path.join(options.securityDir, 'sync-secrets.enc.json')
    this.storagePaths = options.storagePaths
    this.safeStorage = options.safeStorage ?? null
    this.webdavSession = options.webdavSession ?? null
    this.webdavFetchImpl = options.webdavFetchImpl ?? null
    this.dnsLookup = options.dnsLookup ?? defaultDnsLookup
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.webdavTimeoutMs =
      typeof options.webdavTimeoutMs === 'number' && options.webdavTimeoutMs > 0
        ? options.webdavTimeoutMs
        : WEBDAV_TIMEOUT_MS
    this.unlinkFileImpl = options.unlinkFileImpl ?? ((p) => fs.unlinkSync(p))
    if (options.initialProxyConfig && this.webdavSession) {
      void this.webdavSession.setProxy(toElectronProxyConfig(options.initialProxyConfig)).catch(() => undefined)
    }
  }

  public setProxyOutageBlocked(blocked: boolean): void {
    this.proxyBlocked = blocked
  }

  public async updateProxyConfig(proxy: ProxyConfig): Promise<void> {
    if (!this.webdavSession) {
      this.proxyBlocked = false
      return
    }
    try {
      const electronProxy = toElectronProxyConfig(proxy)
      await this.webdavSession.closeAllConnections()
      await this.webdavSession.setProxy(electronProxy)
      this.proxyBlocked = false
    } catch (err) {
      this.proxyBlocked = true
      throw new SyncMirrorError(
        'PROXY_UNREACHABLE',
        tShared(getAppLocale(), 'services:syncProxyFailed', { error: err instanceof Error ? err.message : String(err) }),
        err
      )
    }
  }

  private async runWithWriteLock<T>(
    op: 'push' | 'restore' | 'update_settings' | 'mobile_projection' | 'mobile_draft_commit',
    fn: () => Promise<T>
  ): Promise<T> {
    if (this.activeWriteOp !== null) {
      throw new SyncMirrorError(
        'SYNC_IN_PROGRESS',
        tShared(getAppLocale(), 'services:syncBusy')
      )
    }
    this.activeWriteOp = op
    try {
      return await fn()
    } finally {
      this.activeWriteOp = null
    }
  }

  private abortGeneration = 0

  public abortAllInFlight(): void {
    this.cancelScheduledAutoPublish()
    this.abortGeneration += 1
    for (const ctrl of [...this.activeControllers]) {
      ctrl.abort()
    }
    this.activeControllers.clear()
  }

  public cancelScheduledAutoPublish(): void {
    if (this.autoPublishTimer !== null) {
      clearTimeout(this.autoPublishTimer)
      this.autoPublishTimer = null
    }
  }

  /**
   * Opt-in debounced auto-publish (default 30s) triggered after real-ledger mutations when
   * `enabled && publishMobileProjection && autoPublishMobileProjection` are ALL true.
   */
  public scheduleAutoPublishMobileProjection(params: {
    getEngine: () => SqliteEngine | null
    getActiveProfile: () => 'real' | 'demo'
    canPublish?: () => boolean
    debounceMs?: number
    onPublished?: (res: MobileProjectionPublishResult) => void
    onError?: (err: unknown) => void
  }): boolean {
    const cfg = this.loadConfig()
    if (!cfg.enabled || !cfg.publishMobileProjection || !cfg.autoPublishMobileProjection) {
      return false
    }
    if (params.getActiveProfile() !== 'real') {
      return false
    }
    const hasTarget =
      (cfg.mode === 'folder' && Boolean(cfg.folderPath)) ||
      (cfg.mode === 'webdav' && Boolean(cfg.webdavUrl))
    if (!hasTarget) return false

    this.cancelScheduledAutoPublish()
    const delayMs =
      typeof params.debounceMs === 'number' && params.debounceMs >= 0
        ? params.debounceMs
        : 30_000
    this.autoPublishTimer = setTimeout(() => {
      this.autoPublishTimer = null
      if (params.canPublish && !params.canPublish()) return
      if (params.getActiveProfile() !== 'real') return
      const engine = params.getEngine()
      if (!engine || !engine.isOpen()) return
      void this.publishMobileProjectionNow({
        engine,
        activeProfile: 'real',
        beforePublishCheck: () => {
          if (params.canPublish && !params.canPublish()) {
            throw new SyncMirrorError('VALIDATION_ERROR', 'Auto-publish cancelled due to state change')
          }
        }
      })
        .then((res) => params.onPublished?.(res))
        .catch((err) => params.onError?.(err))
    }, delayMs)
    if (typeof this.autoPublishTimer.unref === 'function') {
      this.autoPublishTimer.unref()
    }
    return true
  }

  private assertNotAborted(opAbortGen: number, beforePublishCheck?: () => void): void {
    if (this.abortGeneration !== opAbortGen) {
      throw new SyncMirrorError(
        'WEBDAV_ERROR',
        tShared(getAppLocale(), 'services:syncRequestFailed', {
          method: 'SYNC',
          error: 'Aborted'
        })
      )
    }
    beforePublishCheck?.()
  }

  private isSafeStorageAvailable(): boolean {
    return isSafeStorageAvailableSync(this.safeStorage)
  }

  private loadConfig(): PersistedSyncConfig {
    const fileExists = fs.existsSync(this.configPath)
    let parsed: Partial<PersistedSyncConfig> | null = null
    try {
      if (fileExists) {
        parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<PersistedSyncConfig>
      }
    } catch {
      parsed = null
    }

    const deviceId =
      typeof parsed?.deviceId === 'string' && parsed.deviceId.trim().length >= 8
        ? parsed.deviceId.trim()
        : `dev-${crypto.randomUUID()}`

    const anonName = buildAnonymousDeviceName(deviceId)
    const loadedVersion =
      typeof parsed?.configVersion === 'number' && Number.isInteger(parsed.configVersion)
        ? parsed.configVersion
        : 1
    const isLegacyConfig = fileExists && loadedVersion < SYNC_CONFIG_VERSION
    const explicitCustomized = parsed?.deviceNameCustomized === true

    // P1-06: Legacy pre-v2 sync-config.json without explicit `deviceNameCustomized === true`
    // may have persisted the raw OS hostname; automatically re-anonymize to `Desktop-XXXX`.
    let resolvedDeviceName: string
    let resolvedCustomized: boolean
    if (isLegacyConfig && !explicitCustomized) {
      resolvedDeviceName = anonName
      resolvedCustomized = false
    } else if (typeof parsed?.deviceName === 'string' && parsed.deviceName.trim()) {
      resolvedDeviceName = parsed.deviceName.trim().slice(0, 64)
      resolvedCustomized = explicitCustomized
    } else {
      resolvedDeviceName = anonName
      resolvedCustomized = false
    }

    const cfg: PersistedSyncConfig = {
      configVersion: SYNC_CONFIG_VERSION,
      enabled: Boolean(parsed?.enabled),
      mode: parsed?.mode === 'webdav' ? 'webdav' : 'folder',
      folderPath: typeof parsed?.folderPath === 'string' ? parsed.folderPath : '',
      webdavUrl: typeof parsed?.webdavUrl === 'string' ? parsed.webdavUrl : '',
      webdavUsername: typeof parsed?.webdavUsername === 'string' ? parsed.webdavUsername : '',
      webdavRemoteDir:
        typeof parsed?.webdavRemoteDir === 'string' && parsed.webdavRemoteDir.trim()
          ? parsed.webdavRemoteDir.trim()
          : 'Gildstep-Sync',
      allowLocalHttpWebdav: Boolean(parsed?.allowLocalHttpWebdav),
      maxSnapshots:
        typeof parsed?.maxSnapshots === 'number' && Number.isInteger(parsed.maxSnapshots)
          ? Math.max(3, Math.min(100, parsed.maxSnapshots))
          : DEFAULT_SYNC_MAX_SNAPSHOTS,
      deviceId,
      deviceName: resolvedDeviceName,
      deviceNameCustomized: resolvedCustomized,
      lastSyncedRevision:
        typeof parsed?.lastSyncedRevision === 'number' && parsed.lastSyncedRevision >= 0
          ? Math.trunc(parsed.lastSyncedRevision)
          : 0,
      lastSyncedAt: typeof parsed?.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      lastSyncedSha256:
        typeof parsed?.lastSyncedSha256 === 'string'
          ? (normalizeSha256(parsed.lastSyncedSha256) ?? parsed.lastSyncedSha256)
          : null,
      lastSyncedFile: typeof parsed?.lastSyncedFile === 'string' ? parsed.lastSyncedFile : null,
      lastRemoteEtag: normalizeHttpEtag(parsed?.lastRemoteEtag),
      lastSyncedLocalFingerprint: normalizeSha256(parsed?.lastSyncedLocalFingerprint),
      publishMobileProjection: Boolean(parsed?.publishMobileProjection),
      autoPublishMobileProjection: Boolean(parsed?.autoPublishMobileProjection),
      lastMobileProjectionRevision:
        typeof parsed?.lastMobileProjectionRevision === 'number' &&
        Number.isSafeInteger(parsed.lastMobileProjectionRevision) &&
        parsed.lastMobileProjectionRevision >= 1
          ? parsed.lastMobileProjectionRevision
          : null,
      lastMobileProjectionAt:
        typeof parsed?.lastMobileProjectionAt === 'string' ? parsed.lastMobileProjectionAt : null,
      lastMobileProjectionSha256: normalizeSha256(parsed?.lastMobileProjectionSha256),
      lastMobileProjectionFile:
        typeof parsed?.lastMobileProjectionFile === 'string'
          ? parsed.lastMobileProjectionFile
          : null,
      lastMobileProjectionSizeBytes:
        typeof parsed?.lastMobileProjectionSizeBytes === 'number' &&
        Number.isSafeInteger(parsed.lastMobileProjectionSizeBytes) &&
        parsed.lastMobileProjectionSizeBytes > 0
          ? parsed.lastMobileProjectionSizeBytes
          : null,
      acknowledgedDraftIds: normalizeStringListCapped(
        parsed?.acknowledgedDraftIds,
        MAX_PERSISTED_ACK_DRAFT_IDS
      ),
      acknowledgedIdempotencyKeys: normalizeStringListCapped(
        parsed?.acknowledgedIdempotencyKeys,
        MAX_PERSISTED_ACK_DRAFT_IDS
      )
    }

    if (!fileExists || isLegacyConfig) {
      this.saveConfig(cfg)
    }
    return cfg
  }

  private saveConfig(cfg: PersistedSyncConfig): void {
    atomicWriteFileSync(
      this.configPath,
      JSON.stringify({ ...cfg, configVersion: SYNC_CONFIG_VERSION }, null, 2)
    )
  }

  private loadRawSecrets(): PersistedSyncSecrets {
    try {
      if (!fs.existsSync(this.secretsPath)) return {}
      return JSON.parse(fs.readFileSync(this.secretsPath, 'utf-8')) as PersistedSyncSecrets
    } catch {
      return {}
    }
  }

  private saveRawSecrets(secrets: PersistedSyncSecrets): void {
    if (!secrets.syncPassphraseBase64 && !secrets.webdavPasswordBase64) {
      if (fs.existsSync(this.secretsPath)) {
        try {
          this.unlinkFileImpl(this.secretsPath)
        } catch (err) {
          const code =
            typeof err === 'object' && err !== null && 'code' in err
              ? String((err as { code?: unknown }).code)
              : ''
          if (code === 'ENOENT') return
          throw new SyncMirrorError(
            'IO_ERROR',
            tShared(getAppLocale(), 'services:syncSecretRemovalFailed', {
              error: err instanceof Error ? err.message : String(err)
            }),
            err
          )
        }
      }
      return
    }
    atomicWriteFileSync(this.secretsPath, JSON.stringify(secrets, null, 2))
  }

  private readSecretWithState(
    base64Cipher?: string,
    label = tShared(getAppLocale(), 'services:syncCredential')
  ): {
    state: CredentialSecretState
    value: string | null
    error: string | null
  } {
    if (!base64Cipher) {
      return { state: 'unset', value: null, error: null }
    }
    if (!this.isSafeStorageAvailable() || !this.safeStorage) {
      return {
        state: 'unavailable',
        value: null,
        error: tShared(getAppLocale(), 'services:syncStorageUnavailable', { label })
      }
    }
    try {
      const value = safeStorageDecryptSync(this.safeStorage, Buffer.from(base64Cipher, 'base64'))
      return { state: 'available', value, error: null }
    } catch {
      return {
        state: 'decryption_failed',
        value: null,
        error: tShared(getAppLocale(), 'services:syncDecryptionFailed', { label })
      }
    }
  }

  private resolveSyncPassphrase(explicitPassphrase?: string): string | null {
    if (typeof explicitPassphrase === 'string' && explicitPassphrase.length > 0) {
      return explicitPassphrase
    }
    const rawSecrets = this.loadRawSecrets()
    const secret = this.readSecretWithState(rawSecrets.syncPassphraseBase64, tShared(getAppLocale(), 'services:syncPassphrase'))
    if (secret.state === 'decryption_failed' || secret.state === 'unavailable') {
      throw new SyncMirrorError(
        'SAFE_STORAGE_UNAVAILABLE',
        secret.error ?? tShared(getAppLocale(), 'services:syncPassphraseUnreadable')
      )
    }
    return secret.value
  }

  private resolveWebdavPasswordForTarget(
    targetUrl: string,
    targetUsername: string,
    _savedCfg: PersistedSyncConfig,
    explicitPassword?: string
  ): string {
    if (typeof explicitPassword === 'string' && explicitPassword.length > 0) {
      return explicitPassword
    }
    const rawSecrets = this.loadRawSecrets()
    if (!rawSecrets.webdavPasswordBase64) {
      return ''
    }

    // P0-02-B: NEVER auto-rebind a legacy secret lacking explicit target binding!
    const requestedKey = normalizeWebdavTargetKey(targetUrl, targetUsername)
    const boundKey =
      typeof rawSecrets.webdavPasswordTargetKey === 'string' &&
      rawSecrets.webdavPasswordTargetKey.trim().length > 0
        ? rawSecrets.webdavPasswordTargetKey.trim()
        : null
    if (!boundKey) {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncLegacyPassword')
      )
    }
    if (!requestedKey || requestedKey !== boundKey) {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncTargetChanged')
      )
    }

    const secret = this.readSecretWithState(rawSecrets.webdavPasswordBase64, tShared(getAppLocale(), 'services:syncWebdavPassword'))
    if (secret.state === 'decryption_failed' || secret.state === 'unavailable') {
      throw new SyncMirrorError(
        'SAFE_STORAGE_UNAVAILABLE',
        secret.error ?? tShared(getAppLocale(), 'services:syncPasswordUnreadable')
      )
    }
    return secret.value ?? ''
  }

  private async encryptSecret(plain: string): Promise<string> {
    if (!this.isSafeStorageAvailable() || !this.safeStorage) {
      throw new SyncMirrorError(
        'SAFE_STORAGE_UNAVAILABLE',
        tShared(getAppLocale(), 'services:syncStorageRequired')
      )
    }
    return (await safeStorageEncryptAsync(this.safeStorage, plain)).toString('base64')
  }

  private computeLocalLedgerFingerprint(): string | null {
    const dbPath = this.storagePaths.realDbPath
    if (!dbPath || !fs.existsSync(dbPath)) {
      return null
    }
    try {
      const mainStat = fs.lstatSync(dbPath)
      if (!mainStat.isFile() || mainStat.isSymbolicLink() || mainStat.size === 0) {
        return null
      }
      if (mainStat.size <= MAX_LOGICAL_FINGERPRINT_DB_BYTES) {
        let roDb: DatabaseSync | null = null
        try {
          roDb = new DatabaseSync(dbPath, { readOnly: true, timeout: 250 })
          const tables = roDb
            .prepare(
              `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
            )
            .all() as Array<{ name: string; sql: string | null }>

          const hash = crypto.createHash('sha256')
          hash.update('hf-logical-ledger-v1\n')
          for (const table of tables) {
            hash.update(`T:${table.name}:${table.sql ?? ''}\n`)
            const quoted = `"${table.name.replace(/"/g, '""')}"`
            const rows = roDb.prepare(`SELECT * FROM ${quoted}`).all() as Array<
              Record<string, unknown>
            >
            const encodedRows = rows.map((row) =>
              Object.keys(row)
                .map((col) => `${col}=${canonicalizeSqlValue(row[col])}`)
                .join('\u001f')
            )
            encodedRows.sort()
            hash.update(`C:${encodedRows.length}\n`)
            for (const line of encodedRows) {
              hash.update(line)
              hash.update('\n')
            }
          }
          return hash.digest('hex')
        } catch {
          // Fall back to raw file fingerprint if DB is locked, corrupted, or unreadable via sqlite
        } finally {
          try {
            if (roDb && roDb.isOpen) {
              roDb.close()
            }
          } catch {
            // ignore close error
          }
        }
      }
      return computeRawDbFilesFingerprint(dbPath)
    } catch {
      return null
    }
  }

  private computeHasLocalUnpublishedChanges(cfg: PersistedSyncConfig): boolean {
    const currentFingerprint = this.computeLocalLedgerFingerprint()
    if (cfg.lastSyncedLocalFingerprint !== null) {
      if (currentFingerprint === null) return false
      return currentFingerprint !== cfg.lastSyncedLocalFingerprint
    }
    return cfg.lastSyncedRevision === 0 && currentFingerprint !== null
  }

  private readLocalSnapshotSha256(cfg: PersistedSyncConfig): string | null {
    if (
      cfg.mode !== 'folder' ||
      !cfg.folderPath ||
      !cfg.lastSyncedFile ||
      !isValidSafeSnapshotFileName(cfg.lastSyncedFile)
    ) {
      return null
    }
    const candidatePath = path.join(cfg.folderPath, cfg.lastSyncedFile)
    try {
      if (!fs.existsSync(candidatePath)) return null
      const stat = fs.lstatSync(candidatePath)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > GSBACKUP_MAX_FILE_BYTES) {
        return null
      }
      return sha256BufferHex(fs.readFileSync(candidatePath))
    } catch {
      return null
    }
  }

  public getSettings(): SyncMirrorSettingsWithState {
    const cfg = this.loadConfig()
    const rawSecrets = this.loadRawSecrets()
    const passSecret = this.readSecretWithState(rawSecrets.syncPassphraseBase64, tShared(getAppLocale(), 'services:syncPassphrase'))

    const currentWebdavKey = normalizeWebdavTargetKey(cfg.webdavUrl, cfg.webdavUsername)
    const boundWebdavKey =
      typeof rawSecrets.webdavPasswordTargetKey === 'string' &&
      rawSecrets.webdavPasswordTargetKey.trim().length > 0
        ? rawSecrets.webdavPasswordTargetKey.trim()
        : null
    const hasDavSecret = Boolean(rawSecrets.webdavPasswordBase64)
    const davUnboundOrMismatched =
      hasDavSecret && (!boundWebdavKey || (currentWebdavKey !== null && boundWebdavKey !== currentWebdavKey))

    const davSecret = davUnboundOrMismatched
      ? {
          state: 'reauth_required' as CredentialSecretState,
          value: null,
          error:
            tShared(getAppLocale(), 'services:syncUnboundPassword')
        }
      : this.readSecretWithState(rawSecrets.webdavPasswordBase64, tShared(getAppLocale(), 'services:syncWebdavPassword'))

    let credentialState: CredentialSecretState = 'unset'
    if (passSecret.state === 'decryption_failed' || davSecret.state === 'decryption_failed') {
      credentialState = 'decryption_failed'
    } else if (passSecret.state === 'unavailable' || davSecret.state === 'unavailable') {
      credentialState = 'unavailable'
    } else if (passSecret.state === 'reauth_required' || davSecret.state === 'reauth_required') {
      credentialState = 'reauth_required'
    } else if (passSecret.state === 'available' || davSecret.state === 'available') {
      credentialState = 'available'
    }
    const secretErrors = [passSecret.error, davSecret.error].filter(
      (msg): msg is string => typeof msg === 'string' && msg.length > 0
    )

    const hasLocalUnpublishedChanges = this.computeHasLocalUnpublishedChanges(cfg)

    return {
      enabled: cfg.enabled,
      mode: cfg.mode,
      folderPath: cfg.folderPath,
      webdavUrl: cfg.webdavUrl,
      webdavUsername: cfg.webdavUsername,
      webdavRemoteDir: cfg.webdavRemoteDir,
      allowLocalHttpWebdav: cfg.allowLocalHttpWebdav,
      maxSnapshots: cfg.maxSnapshots,
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      targetIdentity: computeSyncTargetIdentity(cfg),
      hasSavedPassphrase: Boolean(rawSecrets.syncPassphraseBase64),
      hasSavedWebdavPassword: hasDavSecret && !davUnboundOrMismatched,
      safeStorageAvailable: this.isSafeStorageAvailable(),
      credentialState,
      passphraseCredentialState: passSecret.state,
      webdavPasswordCredentialState: davSecret.state,
      secretError: secretErrors.length > 0 ? secretErrors.join('；') : null,
      lastSyncedRevision: cfg.lastSyncedRevision,
      lastSyncedAt: cfg.lastSyncedAt,
      lastSyncedSha256: cfg.lastSyncedSha256,
      lastSyncedFile: cfg.lastSyncedFile,
      lastRemoteEtag: cfg.lastRemoteEtag,
      hasLocalUnpublishedChanges,
      localUnpublishedChanges: hasLocalUnpublishedChanges,
      publishMobileProjection: cfg.publishMobileProjection,
      autoPublishMobileProjection: cfg.autoPublishMobileProjection,
      mobileProjection: buildMobileProjectionStatusSummary(cfg)
    }
  }

  public async updateSettings(
    input: UpdateSyncMirrorSettingsInput
  ): Promise<SyncMirrorSettingsWithState> {
    return this.runWithWriteLock('update_settings', async () => {
      const cfg = this.loadConfig()
      const rawSecrets = this.loadRawSecrets()

      const nextMode: SyncMirrorMode = input.mode ?? cfg.mode
      const nextAllowLocalHttp = input.allowLocalHttpWebdav ?? cfg.allowLocalHttpWebdav
      const nextFolderPath =
        input.folderPath !== undefined ? input.folderPath.trim() : cfg.folderPath
      const nextWebdavUrl =
        input.webdavUrl !== undefined ? input.webdavUrl.trim() : cfg.webdavUrl
      const nextWebdavUsername =
        input.webdavUsername !== undefined ? input.webdavUsername.trim() : cfg.webdavUsername
      const nextWebdavRemoteDir =
        input.webdavRemoteDir !== undefined
          ? sanitizeRemoteSubdir(input.webdavRemoteDir)
          : cfg.webdavRemoteDir

      if (nextMode === 'webdav' && nextWebdavUrl) {
        await validateWebdavEndpointUrl(nextWebdavUrl, nextAllowLocalHttp, this.dnsLookup)
      }

      const prevBoundKey =
        typeof rawSecrets.webdavPasswordTargetKey === 'string' &&
        rawSecrets.webdavPasswordTargetKey.trim().length > 0
          ? rawSecrets.webdavPasswordTargetKey.trim()
          : null
      const nextWebdavKey = normalizeWebdavTargetKey(nextWebdavUrl, nextWebdavUsername)
      const webdavIdentityChanged = prevBoundKey === null || prevBoundKey !== nextWebdavKey

      if (input.clearSyncPassphrase) {
        delete rawSecrets.syncPassphraseBase64
      } else if (typeof input.syncPassphrase === 'string' && input.syncPassphrase.length > 0) {
        if (input.syncPassphrase.length < 8) {
          throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncShortPassphrase'))
        }
        rawSecrets.syncPassphraseBase64 = await this.encryptSecret(input.syncPassphrase)
      }

      if (input.clearWebdavPassword) {
        delete rawSecrets.webdavPasswordBase64
        delete rawSecrets.webdavPasswordTargetKey
      } else if (typeof input.webdavPassword === 'string' && input.webdavPassword.length > 0) {
        rawSecrets.webdavPasswordBase64 = await this.encryptSecret(input.webdavPassword)
        if (nextWebdavKey) {
          rawSecrets.webdavPasswordTargetKey = nextWebdavKey
        } else {
          delete rawSecrets.webdavPasswordTargetKey
        }
      } else if (webdavIdentityChanged && rawSecrets.webdavPasswordBase64) {
        // P0-02-B: Clear old or legacy unbound password whenever target changes or binding is missing.
        delete rawSecrets.webdavPasswordBase64
        delete rawSecrets.webdavPasswordTargetKey
      }

      const folderTargetChanged =
        normalizeFolderPathForCompare(cfg.folderPath) !==
        normalizeFolderPathForCompare(nextFolderPath)
      const modeChanged = nextMode !== cfg.mode
      const webdavCursorTargetChanged =
        normalizeWebdavTargetKey(cfg.webdavUrl, cfg.webdavUsername) !== nextWebdavKey ||
        cfg.webdavRemoteDir !== nextWebdavRemoteDir
      const shouldResetCursor =
        modeChanged ||
        (nextMode === 'folder' && folderTargetChanged) ||
        (nextMode === 'webdav' && webdavCursorTargetChanged)

      let nextDeviceName = cfg.deviceName
      let nextDeviceNameCustomized = cfg.deviceNameCustomized
      if (input.deviceName !== undefined && input.deviceName.trim().length > 0) {
        nextDeviceName = input.deviceName.trim().slice(0, 64)
        if (nextDeviceName !== buildAnonymousDeviceName(cfg.deviceId)) {
          nextDeviceNameCustomized = true
        }
      }

      const nextCfg: PersistedSyncConfig = {
        ...cfg,
        configVersion: SYNC_CONFIG_VERSION,
        enabled: input.enabled ?? cfg.enabled,
        mode: nextMode,
        folderPath: nextFolderPath,
        webdavUrl: nextWebdavUrl,
        webdavUsername: nextWebdavUsername,
        webdavRemoteDir: nextWebdavRemoteDir,
        allowLocalHttpWebdav: nextAllowLocalHttp,
        maxSnapshots:
          input.maxSnapshots !== undefined
            ? Math.max(3, Math.min(100, Math.trunc(input.maxSnapshots)))
            : cfg.maxSnapshots,
        deviceName: nextDeviceName,
        deviceNameCustomized: nextDeviceNameCustomized,
        publishMobileProjection: input.publishMobileProjection ?? cfg.publishMobileProjection,
        autoPublishMobileProjection:
          input.autoPublishMobileProjection ?? cfg.autoPublishMobileProjection,
        ...(shouldResetCursor
          ? {
              lastSyncedRevision: 0,
              lastSyncedAt: null,
              lastSyncedSha256: null,
              lastSyncedFile: null,
              lastRemoteEtag: null,
              lastSyncedLocalFingerprint: null,
              lastMobileProjectionRevision: null,
              lastMobileProjectionAt: null,
              lastMobileProjectionSha256: null,
              lastMobileProjectionFile: null,
              lastMobileProjectionSizeBytes: null
            }
          : {})
      }

      // Persist/delete secrets FIRST so a deletion failure aborts before mutating sync-config.json!
      this.saveRawSecrets(rawSecrets)
      this.saveConfig(nextCfg)
      return this.getSettings()
    })
  }

  private async readResponseBufferBounded(
    res: WebdavFetchResponseLike,
    maxBytes: number,
    signal: AbortSignal,
    label: string
  ): Promise<Buffer> {
    if (signal.aborted) {
      throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDownloadAborted', { label }))
    }

    const contentLenRaw = res.headers?.get?.('content-length')
    if (contentLenRaw) {
      const declaredLen = Number.parseInt(contentLenRaw, 10)
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncDeclaredSize', { label, size: declaredLen, limit: maxBytes })
        )
      }
    }

    const body = res.body
    if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
      const reader = (body as ReadableStream<Uint8Array>).getReader()
      const onAbort = (): void => {
        void reader.cancel().catch(() => undefined)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const chunks: Buffer[] = []
      let total = 0
      try {
        while (true) {
          if (signal.aborted) {
            await reader.cancel().catch(() => undefined)
            throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDownloadAborted', { label }))
          }
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined)
            throw new SyncMirrorError(
              'VALIDATION_ERROR',
              tShared(getAppLocale(), 'services:syncOversize', { label, limit: maxBytes })
            )
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
        }
        return Buffer.concat(chunks, total)
      } finally {
        signal.removeEventListener('abort', onAbort)
        try {
          reader.releaseLock()
        } catch {
          // ignore
        }
      }
    }

    if (body && typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
      const chunks: Buffer[] = []
      let total = 0
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        if (signal.aborted) {
          throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDownloadAborted', { label }))
        }
        total += chunk.byteLength
        if (total > maxBytes) {
          throw new SyncMirrorError(
            'VALIDATION_ERROR',
            tShared(getAppLocale(), 'services:syncOversize', { label, limit: maxBytes })
          )
        }
        chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
      }
      return Buffer.concat(chunks, total)
    }

    // Fallback for lightweight responses without a stream body: race arrayBuffer() against abort/timeout
    let onAbortReject: (() => void) | null = null
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbortReject = () =>
        reject(new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDownloadAborted', { label })))
      if (signal.aborted) {
        onAbortReject()
      } else {
        signal.addEventListener('abort', onAbortReject, { once: true })
      }
    })

    try {
      const ab = await Promise.race([res.arrayBuffer(), abortPromise])
      if (ab.byteLength > maxBytes) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncOversize', { label, limit: maxBytes })
        )
      }
      return Buffer.from(ab)
    } finally {
      if (onAbortReject) {
        signal.removeEventListener('abort', onAbortReject)
      }
    }
  }

  private async performWebdavRequest<T = WebdavFetchResponseLike>(
    url: string,
    method: string,
    auth: { username: string; password: string },
    options?: {
      body?: Uint8Array | string
      contentType?: string
      depth?: string
      ifMatch?: string
      ifNoneMatch?: string
      opAbortGen?: number
      consumeResponse?: (res: WebdavFetchResponseLike, signal: AbortSignal) => Promise<T>
    }
  ): Promise<T> {
    if (options?.opAbortGen !== undefined && this.abortGeneration !== options.opAbortGen) {
      throw new SyncMirrorError(
        'WEBDAV_ERROR',
        tShared(getAppLocale(), 'services:syncRequestFailed', {
          method,
          error: 'Aborted'
        })
      )
    }
    if (this.proxyBlocked) {
      throw new SyncMirrorError(
        'PROXY_UNREACHABLE',
        tShared(getAppLocale(), 'services:syncProxyBlocked')
      )
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.webdavTimeoutMs)
    this.activeControllers.add(controller)

    try {
      const headers: Record<string, string> = {
        'User-Agent': `Gildstep-Sync/${APP_VERSION}`
      }
      if (auth.username || auth.password) {
        const token = Buffer.from(`${auth.username}:${auth.password}`, 'utf-8').toString('base64')
        headers.Authorization = `Basic ${token}`
      }
      if (options?.contentType) {
        headers['Content-Type'] = options.contentType
      }
      if (options?.depth) {
        headers.Depth = options.depth
      }
      if (options?.ifMatch) {
        const normalizedIfMatch = normalizeHttpEtag(options.ifMatch)
        if (normalizedIfMatch) {
          headers['If-Match'] = normalizedIfMatch
        }
      }
      if (options?.ifNoneMatch) {
        const normalizedIfNoneMatch = normalizeHttpEtag(options.ifNoneMatch)
        if (normalizedIfNoneMatch) {
          headers['If-None-Match'] = normalizedIfNoneMatch
        }
      }

      const fetchFn: WebdavFetchFn =
        this.webdavFetchImpl ??
        ((u, init) => {
          if (!this.webdavSession) {
            throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncMissingSession'))
          }
          return this.webdavSession.fetch(u, init as RequestInit) as unknown as Promise<WebdavFetchResponseLike>
        })

      const res = await fetchFn(url, {
        method,
        headers,
        body: options?.body,
        redirect: 'manual',
        signal: controller.signal
      })

      if (
        controller.signal.aborted ||
        (options?.opAbortGen !== undefined && this.abortGeneration !== options.opAbortGen)
      ) {
        throw new SyncMirrorError(
          'WEBDAV_ERROR',
          tShared(getAppLocale(), 'services:syncRequestFailed', {
            method,
            error: 'Aborted'
          })
        )
      }

      if (res.status >= 300 && res.status < 400) {
        throw new SyncMirrorError(
          'SSRF_BLOCKED',
          tShared(getAppLocale(), 'services:syncRedirect', { status: res.status })
        )
      }

      if (options?.consumeResponse) {
        return await options.consumeResponse(res, controller.signal)
      }

      return res as unknown as T
    } catch (err) {
      if (err instanceof SyncMirrorError) throw err
      throw new SyncMirrorError(
        'WEBDAV_ERROR',
        tShared(getAppLocale(), 'services:syncRequestFailed', {
          method,
          error: err instanceof Error ? err.message : String(err)
        }),
        err
      )
    } finally {
      clearTimeout(timer)
      this.activeControllers.delete(controller)
    }
  }

  private async readRemoteManifestWithMeta(
    cfg: PersistedSyncConfig,
    overrideWebdavPassword?: string,
    savedCfgForAuth?: PersistedSyncConfig,
    opAbortGen?: number
  ): Promise<RemoteManifestReadResult> {
    if (cfg.mode === 'folder') {
      if (!cfg.folderPath) return { manifest: null, etag: null }
      const manifestPath = path.join(cfg.folderPath, SYNC_MANIFEST_FILENAME)
      if (!fs.existsSync(manifestPath)) return { manifest: null, etag: null }
      const stat = fs.statSync(manifestPath)
      if (stat.size > SYNC_MANIFEST_MAX_BYTES) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncManifestTooLarge', { size: stat.size, limit: SYNC_MANIFEST_MAX_BYTES })
        )
      }
      const raw = fs.readFileSync(manifestPath, 'utf-8')
      return { manifest: parseSyncManifestJson(raw), etag: null }
    }

    // WebDAV mode
    if (opAbortGen !== undefined) {
      this.assertNotAborted(opAbortGen)
    }
    const baseUrl = await validateWebdavEndpointUrl(
      cfg.webdavUrl,
      cfg.allowLocalHttpWebdav,
      this.dnsLookup
    )
    if (opAbortGen !== undefined) {
      this.assertNotAborted(opAbortGen)
    }
    const password = this.resolveWebdavPasswordForTarget(
      cfg.webdavUrl,
      cfg.webdavUsername,
      savedCfgForAuth ?? cfg,
      overrideWebdavPassword
    )
    const manifestUrl = joinWebdavUrl(baseUrl, cfg.webdavRemoteDir, SYNC_MANIFEST_FILENAME)
    const fetched = await this.performWebdavRequest<{ text: string; etag: string | null } | null>(
      manifestUrl,
      'GET',
      {
        username: cfg.webdavUsername,
        password
      },
      {
        opAbortGen,
        consumeResponse: async (res, signal) => {
          if (res.status === 404) return null
          if (!res.ok) {
            throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncManifestUnavailable', {
              status: res.status
            }))
          }
          const etag = extractResponseEtag(res)
          const buf = await this.readResponseBufferBounded(
            res,
            SYNC_MANIFEST_MAX_BYTES,
            signal,
            tShared(getAppLocale(), 'services:syncManifest')
          )
          return { text: buf.toString('utf-8'), etag }
        }
      }
    )
    if (fetched === null) return { manifest: null, etag: null }
    return {
      manifest: parseSyncManifestJson(fetched.text),
      etag: fetched.etag
    }
  }

  private async readRemoteManifest(
    cfg: PersistedSyncConfig,
    overrideWebdavPassword?: string,
    savedCfgForAuth?: PersistedSyncConfig,
    opAbortGen?: number
  ): Promise<SyncManifestRecord | null> {
    const result = await this.readRemoteManifestWithMeta(
      cfg,
      overrideWebdavPassword,
      savedCfgForAuth,
      opAbortGen
    )
    return result.manifest
  }

  public async getStatus(options?: GetSyncStatusOptions): Promise<SyncMirrorStatusWithForkGuard> {
    const settings = this.getSettings()
    const cfg = this.loadConfig()
    const hasLocalUnpublishedChanges =
      typeof options?.hasLocalUnpublishedChanges === 'boolean'
        ? options.hasLocalUnpublishedChanges
        : this.computeHasLocalUnpublishedChanges(cfg)
    const localSnapshotSha256 =
      normalizeSha256(options?.localSnapshotSha256) ?? this.readLocalSnapshotSha256(cfg)
    const lastSyncedSha256 = normalizeSha256(cfg.lastSyncedSha256)

    const configured =
      cfg.mode === 'folder' ? cfg.folderPath.length > 0 : cfg.webdavUrl.length > 0
    if (!configured) {
      return {
        settings,
        remoteManifest: null,
        remoteStatus: 'unconfigured',
        statusMessage: tShared(getAppLocale(), 'services:syncNotConfigured'),
        conflictReason: null,
        errorCode: null,
        remoteRevision: null,
        lastSyncedRevision: cfg.lastSyncedRevision,
        hasLocalUnpublishedChanges,
        localUnpublishedChanges: hasLocalUnpublishedChanges,
        remotePayloadSha256: null,
        lastSyncedSha256,
        localSnapshotSha256,
        remoteEtag: null,
        lastRemoteEtag: cfg.lastRemoteEtag,
        mobileProjection: settings.mobileProjection ?? null
      }
    }

    try {
      const remoteRead = await this.readRemoteManifestWithMeta(cfg)
      const remoteManifest = remoteRead.manifest

      let effectiveSettings = settings
      if (cfg.mode === 'webdav' && this.activeWriteOp === null) {
        const latestCfg = this.loadConfig()
        const sameTarget =
          computeSyncTargetIdentity(latestCfg) === computeSyncTargetIdentity(cfg)
        if (sameTarget && latestCfg.lastRemoteEtag !== remoteRead.etag) {
          this.saveConfig({
            ...latestCfg,
            lastRemoteEtag: remoteRead.etag
          })
          effectiveSettings = {
            ...settings,
            lastRemoteEtag: remoteRead.etag
          }
        }
      }

      const evaluation = evaluateSyncState({
        remoteManifest,
        lastSyncedRevision: cfg.lastSyncedRevision,
        lastSyncedSha256,
        localSnapshotSha256,
        localRevision: options?.localRevision,
        localDeviceId: cfg.deviceId,
        hasLocalUnpublishedChanges
      })

      if (!remoteManifest) {
        return {
          settings: effectiveSettings,
          remoteManifest: null,
          remoteStatus: evaluation.remoteStatus,
          statusMessage:
            cfg.mode === 'folder'
              ? tShared(getAppLocale(), 'services:syncFolderReady')
              : tShared(getAppLocale(), 'services:syncWebdavReady'),
          conflictReason: null,
          errorCode: null,
          remoteRevision: null,
          lastSyncedRevision: evaluation.lastSyncedRevision,
          hasLocalUnpublishedChanges: evaluation.hasLocalUnpublishedChanges,
          localUnpublishedChanges: evaluation.localUnpublishedChanges,
          remotePayloadSha256: null,
          lastSyncedSha256: evaluation.lastSyncedSha256,
          localSnapshotSha256: evaluation.localSnapshotSha256,
          remoteEtag: remoteRead.etag,
          lastRemoteEtag: effectiveSettings.lastRemoteEtag ?? null,
          mobileProjection: effectiveSettings.mobileProjection ?? null
        }
      }

      if (evaluation.remoteStatus === 'conflict') {
        const statusMessage =
          evaluation.conflictReason === 'same_revision_hash_divergence'
            ? formatSameRevisionForkMessage(
                remoteManifest,
                cfg.lastSyncedRevision,
                evaluation.lastSyncedSha256
              )
            : formatDivergentLocalAndRemoteMessage(remoteManifest, cfg.lastSyncedRevision)
        return {
          settings: effectiveSettings,
          remoteManifest,
          remoteStatus: 'conflict',
          statusMessage,
          conflictReason: evaluation.conflictReason,
          errorCode: 'SYNC_CONFLICT',
          remoteRevision: evaluation.remoteRevision,
          lastSyncedRevision: evaluation.lastSyncedRevision,
          hasLocalUnpublishedChanges: evaluation.hasLocalUnpublishedChanges,
          localUnpublishedChanges: evaluation.localUnpublishedChanges,
          remotePayloadSha256: evaluation.remotePayloadSha256,
          lastSyncedSha256: evaluation.lastSyncedSha256,
          localSnapshotSha256: evaluation.localSnapshotSha256,
          remoteEtag: remoteRead.etag,
          lastRemoteEtag: effectiveSettings.lastRemoteEtag ?? null,
          mobileProjection: effectiveSettings.mobileProjection ?? null
        }
      }

      if (evaluation.remoteStatus === 'remote_ahead') {
        const isOtherDevice = remoteManifest.deviceId !== cfg.deviceId
        return {
          settings: effectiveSettings,
          remoteManifest,
          remoteStatus: 'remote_ahead',
          statusMessage: isOtherDevice
            ? tShared(getAppLocale(), 'services:syncNewerDevice', {
                device: remoteManifest.deviceName,
                revision: remoteManifest.revision
              })
            : tShared(getAppLocale(), 'services:syncNewerRemote', {
                revision: remoteManifest.revision
              }),
          conflictReason: null,
          errorCode: null,
          remoteRevision: evaluation.remoteRevision,
          lastSyncedRevision: evaluation.lastSyncedRevision,
          hasLocalUnpublishedChanges: evaluation.hasLocalUnpublishedChanges,
          localUnpublishedChanges: evaluation.localUnpublishedChanges,
          remotePayloadSha256: evaluation.remotePayloadSha256,
          lastSyncedSha256: evaluation.lastSyncedSha256,
          localSnapshotSha256: evaluation.localSnapshotSha256,
          remoteEtag: remoteRead.etag,
          lastRemoteEtag: effectiveSettings.lastRemoteEtag ?? null,
          mobileProjection: effectiveSettings.mobileProjection ?? null
        }
      }

      if (evaluation.remoteStatus === 'in_sync') {
        return {
          settings: effectiveSettings,
          remoteManifest,
          remoteStatus: 'in_sync',
          statusMessage: tShared(getAppLocale(), 'services:syncCurrent', {
            revision: remoteManifest.revision,
            updatedAt: remoteManifest.updatedAt
          }),
          conflictReason: null,
          errorCode: null,
          remoteRevision: evaluation.remoteRevision,
          lastSyncedRevision: evaluation.lastSyncedRevision,
          hasLocalUnpublishedChanges: false,
          localUnpublishedChanges: false,
          remotePayloadSha256: evaluation.remotePayloadSha256,
          lastSyncedSha256: evaluation.lastSyncedSha256,
          localSnapshotSha256: evaluation.localSnapshotSha256,
          remoteEtag: remoteRead.etag,
          lastRemoteEtag: effectiveSettings.lastRemoteEtag ?? null,
          mobileProjection: effectiveSettings.mobileProjection ?? null
        }
      }

      return {
        settings: effectiveSettings,
        remoteManifest,
        remoteStatus: 'local_ahead',
        statusMessage:
          remoteManifest.revision === cfg.lastSyncedRevision &&
          evaluation.hasLocalUnpublishedChanges
            ? formatLocalUnpublishedAheadMessage(remoteManifest.revision)
            : tShared(getAppLocale(), 'services:syncLocalAhead', {
                localRevision: cfg.lastSyncedRevision,
                revision: remoteManifest.revision
              }),
        conflictReason: null,
        errorCode: null,
        remoteRevision: evaluation.remoteRevision,
        lastSyncedRevision: evaluation.lastSyncedRevision,
        hasLocalUnpublishedChanges: evaluation.hasLocalUnpublishedChanges,
        localUnpublishedChanges: evaluation.localUnpublishedChanges,
        remotePayloadSha256: evaluation.remotePayloadSha256,
        lastSyncedSha256: evaluation.lastSyncedSha256,
        localSnapshotSha256: evaluation.localSnapshotSha256,
        remoteEtag: remoteRead.etag,
        lastRemoteEtag: effectiveSettings.lastRemoteEtag ?? null,
        mobileProjection: effectiveSettings.mobileProjection ?? null
      }
    } catch (err) {
      return {
        settings,
        remoteManifest: null,
        remoteStatus: 'unreachable',
        statusMessage: err instanceof Error ? err.message : tShared(getAppLocale(), 'services:syncStatusFailed'),
        conflictReason: null,
        errorCode: err instanceof SyncMirrorError ? err.code : 'WEBDAV_ERROR',
        remoteRevision: null,
        lastSyncedRevision: cfg.lastSyncedRevision,
        hasLocalUnpublishedChanges,
        localUnpublishedChanges: hasLocalUnpublishedChanges,
        remotePayloadSha256: null,
        lastSyncedSha256,
        localSnapshotSha256,
        remoteEtag: null,
        lastRemoteEtag: cfg.lastRemoteEtag,
        mobileProjection: settings.mobileProjection ?? null
      }
    }
  }

  public async testConnection(override?: {
    mode?: SyncMirrorMode
    folderPath?: string
    webdavUrl?: string
    webdavUsername?: string
    webdavPassword?: string
    webdavRemoteDir?: string
    allowLocalHttpWebdav?: boolean
  }): Promise<{ ok: boolean; message: string; remoteRevision: number | null }> {
    const cfg = this.loadConfig()
    const mode = override?.mode ?? cfg.mode
    if (mode === 'folder') {
      const targetDir = (override?.folderPath ?? cfg.folderPath).trim()
      if (!targetDir) {
        throw new SyncMirrorError('SYNC_NOT_CONFIGURED', tShared(getAppLocale(), 'services:syncChooseFolder'))
      }
      fs.mkdirSync(targetDir, { recursive: true })
      // Probe writability with an empty atomic temp file then immediately remove
      const probeFile = path.join(targetDir, `.hf-probe-${crypto.randomUUID()}.tmp`)
      fs.writeFileSync(probeFile, 'ok', 'utf-8')
      fs.rmSync(probeFile, { force: true })
      const manifest = await this.readRemoteManifest({ ...cfg, mode: 'folder', folderPath: targetDir })
      return {
        ok: true,
        message: manifest
          ? tShared(getAppLocale(), 'services:syncExistingFolder', { revision: manifest.revision })
          : tShared(getAppLocale(), 'services:syncWritableFolder'),
        remoteRevision: manifest?.revision ?? null
      }
    }

    const webdavUrl = (override?.webdavUrl ?? cfg.webdavUrl).trim()
    const allowLocal = override?.allowLocalHttpWebdav ?? cfg.allowLocalHttpWebdav
    const remoteDir = sanitizeRemoteSubdir(override?.webdavRemoteDir ?? cfg.webdavRemoteDir)
    const username = (override?.webdavUsername ?? cfg.webdavUsername).trim()

    const baseUrl = await validateWebdavEndpointUrl(webdavUrl, allowLocal, this.dnsLookup)
    const password = this.resolveWebdavPasswordForTarget(
      webdavUrl,
      username,
      cfg,
      override?.webdavPassword
    )
    const dirUrl = joinWebdavUrl(baseUrl, remoteDir)
    // Ensure directory or probe OPTIONS/MKCOL
    const mkRes = await this.performWebdavRequest(dirUrl, 'MKCOL', { username, password })
    if (!mkRes.ok && mkRes.status !== 405 && mkRes.status !== 409) {
      if (mkRes.status === 401 || mkRes.status === 403) {
        throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncAuthFailed', {
          status: mkRes.status
        }))
      }
      throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDirectoryFailed', {
        status: mkRes.status
      }))
    }
    const manifest = await this.readRemoteManifest(
      {
        ...cfg,
        mode: 'webdav',
        webdavUrl,
        webdavUsername: username,
        webdavRemoteDir: remoteDir,
        allowLocalHttpWebdav: allowLocal
      },
      password,
      cfg
    )
    return {
      ok: true,
      message: manifest
        ? tShared(getAppLocale(), 'services:syncExistingWebdav', { revision: manifest.revision })
        : tShared(getAppLocale(), 'services:syncWritableWebdav'),
      remoteRevision: manifest?.revision ?? null
    }
  }

  /**
   * Exports an AES-256-GCM encrypted `.gsbackup` snapshot of the REAL ledger and publishes
   * it + `gildstep-sync-manifest.json` to the configured folder or WebDAV endpoint.
   * Refuses silent overwrite if another device published a newer revision!
   */
  public async pushEncryptedMirror(params: {
    engine: SqliteEngine
    activeProfile: 'real' | 'demo'
    passphrase?: string
    forceOverwriteOnConflict?: boolean
    expectedTargetIdentity?: string
    expectedRevision?: number
    expectedSha256?: string
    publishMobileProjection?: boolean
    beforePublishCheck?: () => void
  }): Promise<SyncPushResultWithForkGuard> {
    return this.runWithWriteLock('push', async () => {
      const pushAbortGen = this.abortGeneration
      const checkPushNotAborted = (): void => this.assertNotAborted(pushAbortGen)
      const checkPushAuthorized = (): void => this.assertNotAborted(pushAbortGen, params.beforePublishCheck)
      checkPushNotAborted()

      if (params.activeProfile !== 'real') {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncDemoBlocked')
        )
      }

      const cfg = this.loadConfig()
      const currentTargetIdentity = computeSyncTargetIdentity(cfg)
      const effectivePassphrase = this.resolveSyncPassphrase(params.passphrase)
      const lastSyncedSha256 = normalizeSha256(cfg.lastSyncedSha256)
      const localSnapshotSha256 = this.readLocalSnapshotSha256(cfg)
      const hasLocalUnpublishedChanges = this.computeHasLocalUnpublishedChanges(cfg)

      if (!effectivePassphrase || effectivePassphrase.length < 8) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncNeedsPassphrase')
        )
      }

      if (cfg.mode === 'folder' && !cfg.folderPath) {
        throw new SyncMirrorError('SYNC_NOT_CONFIGURED', tShared(getAppLocale(), 'services:syncChooseFolder'))
      }
      if (cfg.mode === 'webdav' && !cfg.webdavUrl) {
        throw new SyncMirrorError('SYNC_NOT_CONFIGURED', tShared(getAppLocale(), 'services:syncNeedsServer'))
      }

      // P0-03-B: Force overwrite MUST supply and match (expectedTargetIdentity, expectedRevision, expectedSha256)
      const expectedTargetId = params.expectedTargetIdentity?.trim() ?? ''
      const expectedRev = params.expectedRevision
      const expectedSha = params.expectedSha256?.trim().toLowerCase() ?? ''
      if (params.forceOverwriteOnConflict === true) {
        if (
          !expectedTargetId ||
          typeof expectedRev !== 'number' ||
          !Number.isInteger(expectedRev) ||
          expectedRev < 1 ||
          !/^[a-f0-9]{64}$/.test(expectedSha)
        ) {
          throw new SyncMirrorError(
            'VALIDATION_ERROR',
            tShared(getAppLocale(), 'services:syncOverwriteProof')
          )
        }
        if (expectedTargetId !== currentTargetIdentity) {
          throw new SyncMirrorError(
            'SYNC_SNAPSHOT_CHANGED',
            tShared(getAppLocale(), 'services:syncOverwriteTargetChanged')
          )
        }
      }

      const isSameRevisionHashFork = (remote: SyncManifestRecord): boolean => {
        if (cfg.lastSyncedRevision <= 0 || remote.revision !== cfg.lastSyncedRevision) {
          return false
        }
        const remoteSha = remote.sha256.toLowerCase()
        if (lastSyncedSha256 === null || remoteSha !== lastSyncedSha256) {
          return true
        }
        if (
          localSnapshotSha256 !== null &&
          (remoteSha !== localSnapshotSha256 || localSnapshotSha256 !== lastSyncedSha256)
        ) {
          return true
        }
        return false
      }

      const conflictPolicyNote =
        cfg.mode === 'folder'
          ? tShared(getAppLocale(), 'services:syncCopyBeforeOverwrite')
          : tShared(getAppLocale(), 'services:syncNoRemoteCopy')

      // 1. Check remote manifest for cross-device conflict or same-revision fork BEFORE writing!
      const initialRemoteRead = await this.readRemoteManifestWithMeta(
        cfg,
        undefined,
        undefined,
        pushAbortGen
      )
      const remoteManifest = initialRemoteRead.manifest
      checkPushNotAborted()
      if (params.forceOverwriteOnConflict === true) {
        if (
          !remoteManifest ||
          remoteManifest.revision !== expectedRev ||
          remoteManifest.sha256.toLowerCase() !== expectedSha
        ) {
          throw new SyncMirrorError(
            'SYNC_SNAPSHOT_CHANGED',
            tShared(getAppLocale(), 'services:syncOverwriteSnapshotChanged')
          )
        }
      } else if (remoteManifest && isSameRevisionHashFork(remoteManifest)) {
        return {
          status: 'conflict',
          conflictReason: 'same_revision_hash_divergence',
          errorCode: 'SYNC_CONFLICT',
          manifest: null,
          remoteManifest,
          targetIdentity: currentTargetIdentity,
          prunedCount: 0,
          remoteRevision: remoteManifest.revision,
          lastSyncedRevision: cfg.lastSyncedRevision,
          hasLocalUnpublishedChanges,
          localUnpublishedChanges: hasLocalUnpublishedChanges,
          remotePayloadSha256: remoteManifest.sha256.toLowerCase(),
          lastSyncedSha256,
          localSnapshotSha256,
          remoteEtag: initialRemoteRead.etag,
          message: formatSameRevisionForkMessage(
            remoteManifest,
            cfg.lastSyncedRevision,
            lastSyncedSha256,
            conflictPolicyNote
          )
        }
      } else if (
        remoteManifest &&
        remoteManifest.revision > cfg.lastSyncedRevision &&
        remoteManifest.deviceId !== cfg.deviceId
      ) {
        return {
          status: 'conflict',
          conflictReason:
            hasLocalUnpublishedChanges && cfg.lastSyncedRevision > 0
              ? 'divergent_local_and_remote'
              : 'remote_revision_ahead',
          errorCode: 'SYNC_CONFLICT',
          manifest: null,
          remoteManifest,
          targetIdentity: currentTargetIdentity,
          prunedCount: 0,
          remoteRevision: remoteManifest.revision,
          lastSyncedRevision: cfg.lastSyncedRevision,
          hasLocalUnpublishedChanges,
          localUnpublishedChanges: hasLocalUnpublishedChanges,
          remotePayloadSha256: remoteManifest.sha256.toLowerCase(),
          lastSyncedSha256,
          localSnapshotSha256,
          remoteEtag: initialRemoteRead.etag,
          message: tShared(getAppLocale(), 'services:syncConflict', {
            device: remoteManifest.deviceName,
            revision: remoteManifest.revision,
            localRevision: cfg.lastSyncedRevision,
            policy: conflictPolicyNote
          })
        }
      }

      const now = this.nowProvider()
      const nextRevision = Math.max(cfg.lastSyncedRevision, remoteManifest?.revision ?? 0) + 1
      if (!Number.isSafeInteger(nextRevision) || nextRevision < 1) {
        throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncManifestFields'))
      }

      // 2. Stage encrypted .gsbackup strictly inside isolated per-profile staging dir
      const stagingDir = getProfileStagingDir(this.storagePaths, 'real')
      fs.mkdirSync(stagingDir, { recursive: true })
      const stagedCipherPath = path.join(stagingDir, `sync-stage-${crypto.randomUUID()}.gsbackup`)

      try {
        const exported = await exportEncryptedBackup(
          params.engine,
          stagedCipherPath,
          effectivePassphrase,
          {
            profile: 'real',
            paths: this.storagePaths,
            now,
            beforeRenameCheck: params.beforePublishCheck
          }
        )

        const cipherBuf = fs.readFileSync(exported.filePath)
        const sha256 = sha256BufferHex(cipherBuf)
        // Content-addressed immutable snapshot filename prevents same-second collisions across concurrent writers.
        const snapshotFileName = buildSnapshotFileName(nextRevision, now, sha256)
        const manifest: SyncManifestRecord = {
          formatVersion: 1,
          app: 'Gildstep',
          profile: 'real',
          schemaVersion: exported.header.schemaVersion,
          revision: nextRevision,
          deviceId: cfg.deviceId,
          // Always publish an anonymous alias derived from deviceId; custom local labels never leave this device.
          deviceName: buildAnonymousDeviceName(cfg.deviceId),
          updatedAt: now.toISOString(),
          latestFile: snapshotFileName,
          sha256,
          sizeBytes: cipherBuf.length,
          kdf: 'scrypt',
          cipher: 'aes-256-gcm'
        }

        checkPushAuthorized()

        // P0-03-B: Re-verify target identity and remote manifest IMMEDIATELY before publish!
        const latestCfg = this.loadConfig()
        if (computeSyncTargetIdentity(latestCfg) !== currentTargetIdentity) {
          throw new SyncMirrorError(
            'SYNC_SNAPSHOT_CHANGED',
            tShared(getAppLocale(), 'services:syncTargetDuringPush')
          )
        }
        const prePublishRead = await this.readRemoteManifestWithMeta(
          cfg,
          undefined,
          undefined,
          pushAbortGen
        )
        const prePublishRemote = prePublishRead.manifest
        checkPushAuthorized()
        if (params.forceOverwriteOnConflict === true) {
          if (
            !prePublishRemote ||
            prePublishRemote.revision !== expectedRev ||
            prePublishRemote.sha256.toLowerCase() !== expectedSha
          ) {
            throw new SyncMirrorError(
              'SYNC_SNAPSHOT_CHANGED',
              tShared(getAppLocale(), 'services:syncSnapshotDuringPush')
            )
          }
        } else if (prePublishRemote && isSameRevisionHashFork(prePublishRemote)) {
          return {
            status: 'conflict',
            conflictReason: 'same_revision_hash_divergence',
            errorCode: 'SYNC_CONFLICT',
            manifest: null,
            remoteManifest: prePublishRemote,
            targetIdentity: currentTargetIdentity,
            prunedCount: 0,
            remoteRevision: prePublishRemote.revision,
            lastSyncedRevision: cfg.lastSyncedRevision,
            hasLocalUnpublishedChanges,
            localUnpublishedChanges: hasLocalUnpublishedChanges,
            remotePayloadSha256: prePublishRemote.sha256.toLowerCase(),
            lastSyncedSha256,
            localSnapshotSha256,
            remoteEtag: prePublishRead.etag,
            message: formatSameRevisionForkMessage(
              prePublishRemote,
              cfg.lastSyncedRevision,
              lastSyncedSha256,
              conflictPolicyNote
            )
          }
        } else if (
          prePublishRemote &&
          prePublishRemote.revision > cfg.lastSyncedRevision &&
          prePublishRemote.deviceId !== cfg.deviceId
        ) {
          return {
            status: 'conflict',
            conflictReason:
              hasLocalUnpublishedChanges && cfg.lastSyncedRevision > 0
                ? 'divergent_local_and_remote'
                : 'remote_revision_ahead',
            errorCode: 'SYNC_CONFLICT',
            manifest: null,
            remoteManifest: prePublishRemote,
            targetIdentity: currentTargetIdentity,
            prunedCount: 0,
            remoteRevision: prePublishRemote.revision,
            lastSyncedRevision: cfg.lastSyncedRevision,
            hasLocalUnpublishedChanges,
            localUnpublishedChanges: hasLocalUnpublishedChanges,
            remotePayloadSha256: prePublishRemote.sha256.toLowerCase(),
            lastSyncedSha256,
            localSnapshotSha256,
            remoteEtag: prePublishRead.etag,
            message: tShared(getAppLocale(), 'services:syncConflictBeforePush', {
              device: prePublishRemote.deviceName,
              revision: prePublishRemote.revision,
              localRevision: cfg.lastSyncedRevision,
              policy: conflictPolicyNote
            })
          }
        }

        let prunedCount = 0
        let publishedRemoteEtag: string | null = null
        let sentIfMatchEtag: string | null = null
        if (cfg.mode === 'folder') {
          fs.mkdirSync(cfg.folderPath, { recursive: true })

          // P0-03-B: In folder mode, creating & SHA-256 verifying the conflict copy MUST succeed
          // before publishing; if the remote snapshot file is missing/incomplete, ABORT push!
          if (params.forceOverwriteOnConflict === true && prePublishRemote) {
            const oldRemotePath = path.join(cfg.folderPath, prePublishRemote.latestFile)
            const conflictBackupPath = path.join(
              cfg.folderPath,
              `conflict-r${String(prePublishRemote.revision).padStart(6, '0')}-${prePublishRemote.latestFile}`
            )
            if (!fs.existsSync(oldRemotePath)) {
              throw new SyncMirrorError(
                'IO_ERROR',
                tShared(getAppLocale(), 'services:syncConflictMissing', { file: prePublishRemote.latestFile })
              )
            }
            let oldRemoteBytes: Buffer
            if (fs.statSync(oldRemotePath).size > GSBACKUP_MAX_FILE_BYTES) {
              throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncRestoreOversize'))
            }
            try {
              oldRemoteBytes = fs.readFileSync(oldRemotePath)
            } catch (err) {
              throw new SyncMirrorError(
                'IO_ERROR',
                tShared(getAppLocale(), 'services:syncConflictReadFailed', {
                  error: err instanceof Error ? err.message : String(err)
                }),
                err
              )
            }
            const actualOldRemoteSha = sha256BufferHex(oldRemoteBytes)
            if (actualOldRemoteSha !== prePublishRemote.sha256.toLowerCase()) {
              throw new SyncMirrorError(
                'SHA256_MISMATCH',
                tShared(getAppLocale(), 'services:syncConflictMismatch')
              )
            }
            if (oldRemoteBytes.length !== prePublishRemote.sizeBytes) {
              throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncMetadataMismatch'))
            }

            let existingConflictVerified = false
            if (fs.existsSync(conflictBackupPath)) {
              try {
                existingConflictVerified =
                  sha256BufferHex(fs.readFileSync(conflictBackupPath)) ===
                  prePublishRemote.sha256.toLowerCase()
              } catch {
                existingConflictVerified = false
              }
            }
            if (!existingConflictVerified) {
              try {
                atomicWriteFileSync(conflictBackupPath, oldRemoteBytes)
              } catch (err) {
                throw new SyncMirrorError(
                  'IO_ERROR',
                  tShared(getAppLocale(), 'services:syncConflictWriteFailed', {
                    error: err instanceof Error ? err.message : String(err)
                  }),
                  err
                )
              }
              let copiedSha: string
              try {
                copiedSha = sha256BufferHex(fs.readFileSync(conflictBackupPath))
              } catch (err) {
                throw new SyncMirrorError(
                  'IO_ERROR',
                  tShared(getAppLocale(), 'services:syncConflictVerificationFailed', {
                    error: err instanceof Error ? err.message : String(err)
                  }),
                  err
                )
              }
              if (copiedSha !== prePublishRemote.sha256.toLowerCase()) {
                throw new SyncMirrorError(
                  'SHA256_MISMATCH',
                  tShared(getAppLocale(), 'services:syncConflictHashMismatch')
                )
              }
            }
          }

          // Snapshot-first publishing: write & verify immutable content-addressed blob BEFORE updating manifest.
          const destSnapshotPath = path.join(cfg.folderPath, snapshotFileName)
          atomicWriteFileSync(destSnapshotPath, cipherBuf)
          const writtenSha = sha256BufferHex(fs.readFileSync(destSnapshotPath))
          if (writtenSha !== sha256) {
            throw new SyncMirrorError('SHA256_MISMATCH', tShared(getAppLocale(), 'services:syncFolderHashMismatch'))
          }
          atomicWriteFileSync(
            path.join(cfg.folderPath, SYNC_MANIFEST_FILENAME),
            JSON.stringify(manifest, null, 2)
          )

          prunedCount = this.pruneOldFolderSnapshots(cfg.folderPath, cfg.maxSnapshots, snapshotFileName)
        } else {
          checkPushAuthorized()
          const baseUrl = await validateWebdavEndpointUrl(
            cfg.webdavUrl,
            cfg.allowLocalHttpWebdav,
            this.dnsLookup
          )
          checkPushAuthorized()
          const password = this.resolveWebdavPasswordForTarget(
            cfg.webdavUrl,
            cfg.webdavUsername,
            cfg
          )
          const auth = { username: cfg.webdavUsername, password }
          const dirUrl = joinWebdavUrl(baseUrl, cfg.webdavRemoteDir)
          checkPushAuthorized()
          const mkRes = await this.performWebdavRequest(dirUrl, 'MKCOL', auth, { opAbortGen: pushAbortGen })
          checkPushAuthorized()
          if (!mkRes.ok && mkRes.status !== 405) {
            if (mkRes.status === 401 || mkRes.status === 403) {
              throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncAuthFailed', {
                status: mkRes.status
              }))
            }
            throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDirectoryFailed', {
              status: mkRes.status
            }))
          }

          // 2a. Snapshot-first publishing: ALWAYS upload immutable content-addressed snapshot blob FIRST!
          checkPushAuthorized()
          const fileUrl = joinWebdavUrl(baseUrl, cfg.webdavRemoteDir, snapshotFileName)
          const putFileRes = await this.performWebdavRequest(fileUrl, 'PUT', auth, {
            body: cipherBuf,
            contentType: 'application/octet-stream',
            opAbortGen: pushAbortGen
          })
          checkPushAuthorized()
          if (!putFileRes.ok) {
            throw new SyncMirrorError(
              'WEBDAV_ERROR',
              tShared(getAppLocale(), 'services:syncUploadFailed', { status: putFileRes.status })
            )
          }

          // 2b. Conditional manifest PUT using RFC 9110 If-Match / If-None-Match: *
          checkPushAuthorized()
          const manifestUrl = joinWebdavUrl(baseUrl, cfg.webdavRemoteDir, SYNC_MANIFEST_FILENAME)
          let manifestIfNoneMatch: string | undefined
          if (prePublishRemote !== null) {
            const canFallbackToPersistedEtag =
              cfg.lastRemoteEtag !== null &&
              prePublishRemote.revision === cfg.lastSyncedRevision &&
              lastSyncedSha256 !== null &&
              prePublishRemote.sha256.toLowerCase() === lastSyncedSha256
            sentIfMatchEtag =
              prePublishRead.etag ?? (canFallbackToPersistedEtag ? cfg.lastRemoteEtag : null)
          } else {
            manifestIfNoneMatch = '*'
          }

          const putManifestRes = await this.performWebdavRequest(manifestUrl, 'PUT', auth, {
            body: JSON.stringify(manifest, null, 2),
            contentType: 'application/json; charset=utf-8',
            ifMatch: sentIfMatchEtag ?? undefined,
            ifNoneMatch: manifestIfNoneMatch,
            opAbortGen: pushAbortGen
          })
          checkPushAuthorized()
          if (putManifestRes.status === 412) {
            // HTTP 412 Precondition Failed: NEVER retry an unconditional overwrite!
            // Preserve local changes, local sync cursor, and the uploaded immutable snapshot blob.
            let latestRemoteRead: RemoteManifestReadResult = prePublishRead
            try {
              latestRemoteRead = await this.readRemoteManifestWithMeta(
                cfg,
                undefined,
                undefined,
                pushAbortGen
              )
            } catch {
              // Keep prePublishRead if best-effort refresh fails
            }
            const latestManifest = latestRemoteRead.manifest ?? prePublishRemote
            const currentLocalUnpublished = this.computeHasLocalUnpublishedChanges(cfg)
            return {
              status: 'conflict',
              conflictReason: 'etag_mismatch',
              errorCode: 'CONFLICT_PRECONDITION_FAILED',
              manifest: null,
              remoteManifest: latestManifest,
              targetIdentity: currentTargetIdentity,
              prunedCount: 0,
              remoteRevision: latestManifest?.revision ?? null,
              lastSyncedRevision: cfg.lastSyncedRevision,
              hasLocalUnpublishedChanges: currentLocalUnpublished,
              localUnpublishedChanges: currentLocalUnpublished,
              remotePayloadSha256: latestManifest?.sha256.toLowerCase() ?? null,
              lastSyncedSha256,
              localSnapshotSha256: sha256,
              preservedSnapshotFile: snapshotFileName,
              remoteEtag: latestRemoteRead.etag,
              expectedEtag: sentIfMatchEtag,
              message: formatPreconditionConflictMessage(
                latestManifest,
                cfg.lastSyncedRevision,
                snapshotFileName
              )
            }
          }
          if (!putManifestRes.ok) {
            throw new SyncMirrorError(
              'WEBDAV_ERROR',
              tShared(getAppLocale(), 'services:syncUpdateManifestFailed', { status: putManifestRes.status })
            )
          }
          publishedRemoteEtag = extractResponseEtag(putManifestRes)
        }

        // 3. Persist updated local sync cursor, ETag & local ledger fingerprint only if still authorized
        checkPushAuthorized()
        const syncedLocalFingerprint = this.computeLocalLedgerFingerprint()
        const updatedCfg: PersistedSyncConfig = {
          ...cfg,
          lastSyncedRevision: nextRevision,
          lastSyncedAt: manifest.updatedAt,
          lastSyncedSha256: sha256,
          lastSyncedFile: snapshotFileName,
          lastRemoteEtag: cfg.mode === 'webdav' ? publishedRemoteEtag : null,
          lastSyncedLocalFingerprint: syncedLocalFingerprint
        }
        this.saveConfig(updatedCfg)

        // 4. Optional v1.9.2 Mobile Read-Only Projection (.gsproj + mobile/projection-manifest.json)
        let mobileProjection: MobileProjectionPublishResult | null = null
        if (updatedCfg.publishMobileProjection || params.publishMobileProjection === true) {
          const nextProjRevision = Math.max(
            nextRevision,
            (updatedCfg.lastMobileProjectionRevision ?? 0) + 1
          )
          mobileProjection = await this.publishMobileProjectionInternal({
            cfg: updatedCfg,
            engine: params.engine,
            passphrase: effectivePassphrase,
            sourceLedgerRevision: nextProjRevision,
            sourceLedgerSha256: sha256,
            sourceLedgerSchemaVersion: exported.header.schemaVersion,
            now,
            opAbortGen: pushAbortGen,
            checkAuthorized: checkPushAuthorized
          })
        }

        return {
          status: 'pushed',
          conflictReason: null,
          errorCode: null,
          manifest,
          remoteManifest: manifest,
          targetIdentity: currentTargetIdentity,
          prunedCount,
          remoteRevision: nextRevision,
          lastSyncedRevision: nextRevision,
          hasLocalUnpublishedChanges: false,
          localUnpublishedChanges: false,
          remotePayloadSha256: sha256,
          lastSyncedSha256: sha256,
          localSnapshotSha256: sha256,
          remoteEtag: cfg.mode === 'webdav' ? publishedRemoteEtag : null,
          expectedEtag: sentIfMatchEtag,
          mobileProjection,
          message: tShared(getAppLocale(), 'services:syncPushComplete', {
            revision: nextRevision,
            size: (cipherBuf.length / 1024).toFixed(1)
          })
        }
      } finally {
        try {
          if (fs.existsSync(stagedCipherPath)) fs.rmSync(stagedCipherPath, { force: true })
        } catch {
          // ignore
        }
      }
    })
  }

  private pruneOldFolderSnapshots(
    folderPath: string,
    maxSnapshots: number,
    protectedFileName: string
  ): number {
    try {
      const entries = fs
        .readdirSync(folderPath, { withFileTypes: true })
        .flatMap((entry) => {
          if (!entry.isFile() || entry.isSymbolicLink() || entry.name === protectedFileName) return []
          const match = GENERATED_SNAPSHOT_NAME.exec(entry.name)
          if (!match) return []
          const revision = Number(match[1])
          if (!Number.isSafeInteger(revision) || revision < 1 || match[1] !== String(revision).padStart(6, '0')) {
            return []
          }
          return [{ name: entry.name, revision }]
        })
        .sort((a, b) => b.revision - a.revision || b.name.localeCompare(a.name))

      const keepExtra = Math.max(0, maxSnapshots - 1)
      const toDelete = entries.slice(keepExtra)
      let deleted = 0
      for (const { name } of toDelete) {
        try {
          const file = path.join(folderPath, name)
          if (!fs.lstatSync(file).isFile()) continue
          fs.unlinkSync(file)
          deleted += 1
        } catch {
          // ignore locked files being synced by cloud client
        }
      }
      return deleted
    } catch {
      return 0
    }
  }

  /**
   * Fetches the latest remote encrypted `.gsbackup`, verifies SHA-256 against
   * `gildstep-sync-manifest.json`, and either:
   * - `verifyOnly: true`: verifies passphrase + SQLite integrity inside isolated temp dir without touching local DB
   * - `verifyOnly: false`: lends an authenticated plaintext candidate to the atomic restore callback
   */
  public async pullAndVerifyOrRestore(params: {
    passphrase?: string
    verifyOnly?: boolean
    expectedRevision?: number
    expectedSha256?: string
    beforeRestoreCheck?: () => void
    restoreFile?: (verifiedDbPath: string) => Promise<{ ledgerGeneration?: number }>
  }): Promise<{
    status: 'restored' | 'verified_only' | 'no_remote_backup'
    manifest: SyncManifestRecord | null
    sha256Verified: boolean
    ledgerGeneration?: number
    message: string
  }> {
    // P0-03-A: Real restore (verifyOnly !== true) MUST supply BOTH expectedRevision and expectedSha256
    if (params.verifyOnly !== true) {
      if (
        typeof params.expectedRevision !== 'number' ||
        !Number.isInteger(params.expectedRevision) ||
        params.expectedRevision < 1 ||
        typeof params.expectedSha256 !== 'string' ||
        !/^[a-fA-F0-9]{64}$/.test(params.expectedSha256.trim())
      ) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncRestoreProof')
        )
      }
    }

    const executePull = async (): Promise<{
      status: 'restored' | 'verified_only' | 'no_remote_backup'
      manifest: SyncManifestRecord | null
      sha256Verified: boolean
      ledgerGeneration?: number
      message: string
    }> => {
      const pullAbortGen = this.abortGeneration
      const checkPullNotAborted = (): void => this.assertNotAborted(pullAbortGen)
      const checkPullAuthorized = (): void => this.assertNotAborted(pullAbortGen, params.beforeRestoreCheck)
      checkPullNotAborted()

      const cfg = this.loadConfig()
      const effectivePassphrase = this.resolveSyncPassphrase(params.passphrase)

      if (!effectivePassphrase || effectivePassphrase.length < 6) {
        throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncRestorePassphrase'))
      }

      const remoteRead = await this.readRemoteManifestWithMeta(
        cfg,
        undefined,
        undefined,
        pullAbortGen
      )
      const remoteManifest = remoteRead.manifest
      checkPullNotAborted()
      if (!remoteManifest) {
        return {
          status: 'no_remote_backup',
          manifest: null,
          sha256Verified: false,
          message: tShared(getAppLocale(), 'services:syncNoSnapshot')
        }
      }

      if (!isValidSafeSnapshotFileName(remoteManifest.latestFile)) {
        throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncInvalidSnapshotName'))
      }

      // Frozen Interface #1 & P0-03-A: Verify remote manifest matches BOTH expectedRevision and expectedSha256
      if (params.verifyOnly !== true) {
        const revisionMismatch = remoteManifest.revision !== params.expectedRevision
        const shaMismatch =
          remoteManifest.sha256.toLowerCase() !== params.expectedSha256!.trim().toLowerCase()
        if (revisionMismatch || shaMismatch) {
          throw new SyncMirrorError(
            'SYNC_SNAPSHOT_CHANGED',
            tShared(getAppLocale(), 'services:syncRestoreChanged', {
              revision: remoteManifest.revision,
              digest: remoteManifest.sha256.slice(0, 12)
            })
          )
        }
      }

      let rawCipherBuf: Buffer
      if (cfg.mode === 'folder') {
        const sourcePath = path.join(cfg.folderPath, remoteManifest.latestFile)
        if (!fs.existsSync(sourcePath)) {
          throw new SyncMirrorError('IO_ERROR', tShared(getAppLocale(), 'services:syncMissingFile', {
            file: remoteManifest.latestFile
          }))
        }
        const stat = fs.statSync(sourcePath)
        if (stat.size > GSBACKUP_MAX_FILE_BYTES) {
          throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncRestoreOversize'))
        }
        rawCipherBuf = fs.readFileSync(sourcePath)
      } else {
        const baseUrl = await validateWebdavEndpointUrl(
          cfg.webdavUrl,
          cfg.allowLocalHttpWebdav,
          this.dnsLookup
        )
        checkPullNotAborted()
        const password = this.resolveWebdavPasswordForTarget(
          cfg.webdavUrl,
          cfg.webdavUsername,
          cfg
        )
        const fileUrl = joinWebdavUrl(baseUrl, cfg.webdavRemoteDir, remoteManifest.latestFile)
        rawCipherBuf = await this.performWebdavRequest<Buffer>(
          fileUrl,
          'GET',
          {
            username: cfg.webdavUsername,
            password
          },
          {
            opAbortGen: pullAbortGen,
            consumeResponse: async (res, signal) => {
              if (!res.ok) {
                throw new SyncMirrorError('WEBDAV_ERROR', tShared(getAppLocale(), 'services:syncDownloadFailed', {
                  status: res.status
                }))
              }
              return this.readResponseBufferBounded(
                res,
                GSBACKUP_MAX_FILE_BYTES,
                signal,
                tShared(getAppLocale(), 'services:syncSnapshot')
              )
            }
          }
        )
      }

      checkPullAuthorized()

      const actualSha = sha256BufferHex(rawCipherBuf)
      if (actualSha !== remoteManifest.sha256) {
        throw new SyncMirrorError(
          'SHA256_MISMATCH',
          tShared(getAppLocale(), 'services:syncRestoreMismatch')
        )
      }
      if (rawCipherBuf.length !== remoteManifest.sizeBytes) {
        throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncMetadataMismatch'))
      }

      const stagingDir = getProfileStagingDir(this.storagePaths, 'real')
      fs.mkdirSync(stagingDir, { recursive: true })
      const pullDir = fs.mkdtempSync(path.join(stagingDir, 'pull-'))
      const downloadedPath = path.join(pullDir, 'snapshot.gsbackup')
      const verifyPlainPath = path.join(pullDir, 'candidate.db')

      try {
        fs.writeFileSync(downloadedPath, rawCipherBuf)
        const { header } = decryptEncryptedBackupToFile(downloadedPath, effectivePassphrase, verifyPlainPath)
        if (
          header.profile !== remoteManifest.profile ||
          header.schemaVersion !== remoteManifest.schemaVersion ||
          header.kdf !== remoteManifest.kdf
        ) {
          throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncMetadataMismatch'))
        }

        if (params.verifyOnly) {
          const check = verifyCandidateDatabase(verifyPlainPath, { expectedProfile: 'real' })
          if (!check.ok) {
            throw new SyncMirrorError(
              'VALIDATION_ERROR',
              tShared(getAppLocale(), 'services:syncIntegrityFailed', { error: check.errors.join('; ') })
            )
          }
          return {
            status: 'verified_only',
            manifest: remoteManifest,
            sha256Verified: true,
            message: tShared(getAppLocale(), 'services:syncVerified', { revision: remoteManifest.revision })
          }
        }

        if (!params.restoreFile) {
          throw new SyncMirrorError('VALIDATION_ERROR', tShared(getAppLocale(), 'services:syncMissingRestore'))
        }

        checkPullAuthorized()
        const restored = await params.restoreFile(verifyPlainPath)
        checkPullNotAborted()
        this.saveConfig({
          ...cfg,
          lastSyncedRevision: remoteManifest.revision,
          lastSyncedAt: remoteManifest.updatedAt,
          lastSyncedSha256: remoteManifest.sha256,
          lastSyncedFile: remoteManifest.latestFile,
          lastRemoteEtag: cfg.mode === 'webdav' ? remoteRead.etag : null,
          lastSyncedLocalFingerprint: this.computeLocalLedgerFingerprint()
        })

        return {
          status: 'restored',
          manifest: remoteManifest,
          sha256Verified: true,
          ledgerGeneration: restored.ledgerGeneration,
          message: tShared(getAppLocale(), 'services:syncRestored', { revision: remoteManifest.revision })
        }
      } finally {
        try {
          fs.rmSync(pullDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
        } catch {
          // Startup cleanup retries locked staging files, including any SQLite companions.
        }
      }
    }

    return params.verifyOnly === true
      ? executePull()
      : this.runWithWriteLock('restore', executePull)
  }

  // ---------------------------------------------------------------------------
  // v1.9.2 Mobile Companion Sync: GSPROJ Emission, Zero-Secret Pairing QR & GSDRAFT Inbox
  // ---------------------------------------------------------------------------

  private pruneOldMobileProjections(
    mobileDir: string,
    maxSnapshots: number,
    protectedFileName: string
  ): number {
    try {
      const entries = fs
        .readdirSync(mobileDir, { withFileTypes: true })
        .flatMap((entry) => {
          if (!entry.isFile() || entry.isSymbolicLink() || entry.name === protectedFileName) return []
          const match = MOBILE_PROJECTION_FILENAME_REGEX.exec(entry.name)
          if (!match) return []
          const revision = Number(match[1])
          if (!Number.isSafeInteger(revision) || revision < 1) return []
          return [{ name: entry.name, revision }]
        })
        .sort((a, b) => b.revision - a.revision || b.name.localeCompare(a.name))

      const keepExtra = Math.max(0, maxSnapshots - 1)
      const toDelete = entries.slice(keepExtra)
      let deleted = 0
      for (const { name } of toDelete) {
        try {
          const full = path.join(mobileDir, name)
          if (!fs.lstatSync(full).isFile()) continue
          fs.unlinkSync(full)
          deleted += 1
        } catch {
          // Ignore transient lock from cloud sync agent
        }
      }
      return deleted
    } catch {
      return 0
    }
  }

  private async publishMobileProjectionInternal(params: {
    cfg: PersistedSyncConfig
    engine: SqliteEngine
    passphrase: string
    sourceLedgerRevision: number
    sourceLedgerSha256: string
    sourceLedgerSchemaVersion?: number
    now: Date
    opAbortGen: number
    checkAuthorized: () => void
  }): Promise<MobileProjectionPublishResult> {
    const { cfg, engine, passphrase, sourceLedgerRevision, sourceLedgerSha256, now, opAbortGen } =
      params
    params.checkAuthorized()

    const { payload, schemaVersion } = buildMobileProjectionPayloadFromEngine(
      engine,
      cfg.acknowledgedDraftIds,
      now
    )
    const effectiveSchemaVersion = params.sourceLedgerSchemaVersion ?? schemaVersion

    const encoded = encodeHfproj({
      passphrase,
      payload,
      sourceLedgerRevision,
      sourceLedgerSha256,
      compression: 'none',
      now
    })
    const fileName = buildMobileProjectionFileName(sourceLedgerRevision, now, encoded.sha256)
    const manifest: MobileProjectionManifestV1 = validateMobileProjectionManifest({
      formatVersion: 1,
      packageKind: 'mobile_readonly_projection',
      app: 'Gildstep',
      profile: 'real',
      projectionSchemaVersion: 1,
      sourceLedgerSchemaVersion: effectiveSchemaVersion,
      revision: sourceLedgerRevision,
      sourceLedgerSha256: sourceLedgerSha256.toLowerCase(),
      deviceId: cfg.deviceId,
      deviceName: buildAnonymousDeviceName(cfg.deviceId),
      updatedAt: now.toISOString(),
      latestFile: fileName,
      sha256: encoded.sha256,
      sizeBytes: encoded.sizeBytes,
      kdf: 'scrypt',
      cipher: 'aes-256-gcm'
    })

    const frameBuffer = Buffer.from(
      encoded.frame.buffer,
      encoded.frame.byteOffset,
      encoded.frame.byteLength
    )
    let prunedCount = 0

    if (cfg.mode === 'folder') {
      const mobileDir = path.join(cfg.folderPath, MOBILE_PROJECTION_DIR)
      fs.mkdirSync(mobileDir, { recursive: true })

      // Snapshot-first invariant: write & SHA-256 verify immutable .gsproj BEFORE updating manifest!
      const destProjPath = path.join(mobileDir, fileName)
      atomicWriteFileSync(destProjPath, frameBuffer)
      const verifiedSha = sha256BufferHex(fs.readFileSync(destProjPath))
      if (verifiedSha !== encoded.sha256) {
        throw new SyncMirrorError(
          'SHA256_MISMATCH',
          tShared(getAppLocale(), 'services:syncFolderHashMismatch')
        )
      }
      atomicWriteFileSync(
        path.join(mobileDir, MOBILE_PROJECTION_MANIFEST_FILENAME),
        JSON.stringify(manifest, null, 2)
      )
      prunedCount = this.pruneOldMobileProjections(mobileDir, cfg.maxSnapshots, fileName)
    } else {
      params.checkAuthorized()
      const baseUrl = await validateWebdavEndpointUrl(
        cfg.webdavUrl,
        cfg.allowLocalHttpWebdav,
        this.dnsLookup
      )
      params.checkAuthorized()
      const password = this.resolveWebdavPasswordForTarget(cfg.webdavUrl, cfg.webdavUsername, cfg)
      const auth = { username: cfg.webdavUsername, password }

      const rootDirUrl = joinWebdavUrl(baseUrl, cfg.webdavRemoteDir)
      const mkRootRes = await this.performWebdavRequest(rootDirUrl, 'MKCOL', auth, { opAbortGen })
      if (!mkRootRes.ok && mkRootRes.status !== 405) {
        throw new SyncMirrorError(
          'WEBDAV_ERROR',
          tShared(getAppLocale(), 'services:syncDirectoryFailed', { status: mkRootRes.status })
        )
      }

      const mobileDirUrl = joinWebdavSubpath(
        baseUrl,
        cfg.webdavRemoteDir,
        [MOBILE_PROJECTION_DIR],
        true
      )
      const mkMobileRes = await this.performWebdavRequest(mobileDirUrl, 'MKCOL', auth, {
        opAbortGen
      })
      if (!mkMobileRes.ok && mkMobileRes.status !== 405) {
        throw new SyncMirrorError(
          'WEBDAV_ERROR',
          tShared(getAppLocale(), 'services:syncDirectoryFailed', { status: mkMobileRes.status })
        )
      }

      // Snapshot-first invariant: upload immutable .gsproj FIRST, then projection-manifest.json!
      params.checkAuthorized()
      const projFileUrl = joinWebdavSubpath(baseUrl, cfg.webdavRemoteDir, [
        MOBILE_PROJECTION_DIR,
        fileName
      ])
      const putProjRes = await this.performWebdavRequest(projFileUrl, 'PUT', auth, {
        body: frameBuffer,
        contentType: 'application/octet-stream',
        opAbortGen
      })
      if (!putProjRes.ok) {
        throw new SyncMirrorError(
          'WEBDAV_ERROR',
          tShared(getAppLocale(), 'services:syncUploadFailed', { status: putProjRes.status })
        )
      }

      params.checkAuthorized()
      const projManifestUrl = joinWebdavSubpath(baseUrl, cfg.webdavRemoteDir, [
        MOBILE_PROJECTION_DIR,
        MOBILE_PROJECTION_MANIFEST_FILENAME
      ])
      const putProjManifestRes = await this.performWebdavRequest(projManifestUrl, 'PUT', auth, {
        body: JSON.stringify(manifest, null, 2),
        contentType: 'application/json; charset=utf-8',
        opAbortGen
      })
      if (!putProjManifestRes.ok) {
        throw new SyncMirrorError(
          'WEBDAV_ERROR',
          tShared(getAppLocale(), 'services:syncUpdateManifestFailed', {
            status: putProjManifestRes.status
          })
        )
      }
    }

    params.checkAuthorized()
    // Mirror encrypted .gsproj + zero-amount manifest to local LAN cache for 1-tap Wi-Fi sync
    this.writeLanMobileProjectionCache(manifest, frameBuffer)

    const latestCfg = this.loadConfig()
    this.saveConfig({
      ...latestCfg,
      lastMobileProjectionRevision: sourceLedgerRevision,
      lastMobileProjectionAt: manifest.updatedAt,
      lastMobileProjectionSha256: encoded.sha256,
      lastMobileProjectionFile: fileName,
      lastMobileProjectionSizeBytes: encoded.sizeBytes
    })

    const locale = getAppLocale()
    const message =
      locale === 'en'
        ? `Published encrypted mobile projection r${sourceLedgerRevision} (${(encoded.sizeBytes / 1024).toFixed(1)} KiB).`
        : `已发布加密移动投影包 r${sourceLedgerRevision}（${(encoded.sizeBytes / 1024).toFixed(1)} KiB）。`

    return {
      status: 'published',
      manifest,
      fileName,
      sha256: encoded.sha256,
      sizeBytes: encoded.sizeBytes,
      acknowledgedDraftCount: payload.acknowledgedDraftIds.length,
      prunedCount,
      message
    }
  }

  private getLanCacheDir(): string {
    return path.join(this.securityDir, 'lan-mobile-cache')
  }

  private getLanInboxDir(): string {
    return path.join(this.securityDir, 'lan-inbox')
  }

  private writeLanMobileProjectionCache(
    manifest: MobileProjectionManifestV1,
    frameBuffer: Buffer
  ): void {
    try {
      const cacheDir = this.getLanCacheDir()
      fs.mkdirSync(cacheDir, { recursive: true })
      const destProj = path.join(cacheDir, manifest.latestFile)
      atomicWriteFileSync(destProj, frameBuffer)
      atomicWriteFileSync(
        path.join(cacheDir, MOBILE_PROJECTION_MANIFEST_FILENAME),
        JSON.stringify(manifest, null, 2)
      )
      this.pruneOldMobileProjections(cacheDir, 3, manifest.latestFile)
    } catch {
      // Non-fatal if cache mirror cannot be written
    }
  }

  public getAnonymousDeviceName(): string {
    return buildAnonymousDeviceName(this.loadConfig().deviceId)
  }

  /**
   * Returns the latest encrypted `.gsproj` + zero-amount `projection-manifest.json` + strong ETag
   * for the opt-in LAN Wi-Fi Sync server (REAL profile only). Rebuilds from live SQLite if the
   * local cache is empty or behind the current ledger fingerprint / acknowledgedDraftIds.
   */
  public getLanProjectionArtifacts(params: {
    engine: SqliteEngine
    activeProfile: 'real' | 'demo'
    passphrase?: string
  }): {
    manifest: MobileProjectionManifestV1
    frame: Buffer
    etag: string
  } {
    if (params.activeProfile !== 'real') {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncDemoBlocked')
      )
    }
    const cfg = this.loadConfig()
    const cacheDir = this.getLanCacheDir()
    const manifestPath = path.join(cacheDir, MOBILE_PROJECTION_MANIFEST_FILENAME)
    const liveFingerprint = this.computeLocalLedgerFingerprint()

    if (fs.existsSync(manifestPath)) {
      try {
        const rawManifest = fs.readFileSync(manifestPath, 'utf-8')
        const parsedManifest = validateMobileProjectionManifest(rawManifest)
        const binPath = path.join(cacheDir, parsedManifest.latestFile)
        if (fs.existsSync(binPath)) {
          const cachedRevisionMatches =
            cfg.lastMobileProjectionRevision === null ||
            parsedManifest.revision >= cfg.lastMobileProjectionRevision
          const fingerprintFresh =
            !liveFingerprint ||
            parsedManifest.sourceLedgerSha256 === liveFingerprint ||
            parsedManifest.sourceLedgerSha256 === normalizeSha256(cfg.lastSyncedSha256)
          if (cachedRevisionMatches && fingerprintFresh) {
            const frame = fs.readFileSync(binPath)
            if (sha256BufferHex(frame) === parsedManifest.sha256) {
              return {
                manifest: parsedManifest,
                frame,
                etag: `"${parsedManifest.sha256}"`
              }
            }
          }
        }
      } catch {
        // Fall through to fresh generation
      }
    }

    // Generate fresh encrypted .gsproj on demand using saved or provided passphrase
    const effectivePassphrase = this.resolveSyncPassphrase(params.passphrase)
    if (!effectivePassphrase || effectivePassphrase.length < 8) {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncNeedsPassphrase')
      )
    }
    const now = this.nowProvider()
    const nextRevision =
      cfg.lastMobileProjectionRevision !== null
        ? Math.max(cfg.lastSyncedRevision, cfg.lastMobileProjectionRevision) + 1
        : Math.max(1, cfg.lastSyncedRevision)
    const sourceLedgerSha256 =
      liveFingerprint ?? normalizeSha256(cfg.lastSyncedSha256) ?? '0'.repeat(64)

    const { payload, schemaVersion } = buildMobileProjectionPayloadFromEngine(
      params.engine,
      cfg.acknowledgedDraftIds,
      now
    )
    const encoded = encodeHfproj({
      passphrase: effectivePassphrase,
      payload,
      sourceLedgerRevision: nextRevision,
      sourceLedgerSha256,
      compression: 'none',
      now
    })
    const fileName = buildMobileProjectionFileName(nextRevision, now, encoded.sha256)
    const manifest: MobileProjectionManifestV1 = validateMobileProjectionManifest({
      formatVersion: 1,
      packageKind: 'mobile_readonly_projection',
      app: 'Gildstep',
      profile: 'real',
      projectionSchemaVersion: 1,
      sourceLedgerSchemaVersion: schemaVersion,
      revision: nextRevision,
      sourceLedgerSha256: sourceLedgerSha256.toLowerCase(),
      deviceId: cfg.deviceId,
      deviceName: buildAnonymousDeviceName(cfg.deviceId),
      updatedAt: now.toISOString(),
      latestFile: fileName,
      sha256: encoded.sha256,
      sizeBytes: encoded.sizeBytes,
      kdf: 'scrypt',
      cipher: 'aes-256-gcm'
    })
    const frame = Buffer.from(
      encoded.frame.buffer,
      encoded.frame.byteOffset,
      encoded.frame.byteLength
    )
    this.writeLanMobileProjectionCache(manifest, frame)
    this.saveConfig({
      ...cfg,
      lastMobileProjectionRevision: nextRevision,
      lastMobileProjectionAt: manifest.updatedAt,
      lastMobileProjectionSha256: encoded.sha256,
      lastMobileProjectionFile: fileName,
      lastMobileProjectionSizeBytes: encoded.sizeBytes
    })
    return {
      manifest,
      frame,
      etag: `"${encoded.sha256}"`
    }
  }

  /**
   * Validates and enqueues an encrypted `.gsdraft` received over LAN Wi-Fi into the Pending Draft
   * Inbox for explicit human review. NEVER commits to the SQLite ledger!
   */
  public enqueueLanDraftFrame(params: {
    fileName: string
    frame: Buffer
    activeProfile: 'real' | 'demo'
  }): {
    savedPath: string
    fileName: string
    draftId: string
    deviceId: string
    seq: number
    sha256: string
    sizeBytes: number
    pendingFileCount: number
    alreadyExists: boolean
  } {
    if (params.activeProfile !== 'real') {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncDemoBlocked')
      )
    }
    const fileName = params.fileName.trim()
    if (!isValidMobileDraftFileName(fileName)) {
      throw new SyncMirrorError('VALIDATION_ERROR', `Invalid draft filename: ${fileName}`)
    }
    if (params.frame.length === 0 || params.frame.length > MOBILE_DRAFT_MAX_BYTES) {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        `Draft payload must be 1..${MOBILE_DRAFT_MAX_BYTES} bytes`
      )
    }
    const inspected = inspectHfdraftHeader(params.frame)
    const expectedSha12 = fileName.slice(-20, -8)
    if (inspected.sha256.slice(0, 12) !== expectedSha12) {
      throw new SyncMirrorError(
        'SHA256_MISMATCH',
        `Draft SHA-256 prefix (${inspected.sha256.slice(0, 12)}) does not match filename (${expectedSha12})`
      )
    }
    if (inspected.header.profile !== 'real') {
      throw new SyncMirrorError('VALIDATION_ERROR', 'Draft header profile must be "real"')
    }
    const expectedFileName = `draft-${inspected.header.deviceId}-${String(inspected.header.seq).padStart(8, '0')}-${inspected.sha256.slice(0, 12)}.gsdraft`
    if (fileName !== expectedFileName) {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        'Draft filename deviceId/seq/sha12 does not match authenticated GSDRAFT header'
      )
    }

    const cfg = this.loadConfig()
    const targetInboxDir =
      cfg.mode === 'folder' && cfg.folderPath
        ? path.join(cfg.folderPath, MOBILE_DRAFT_INBOX_DIR)
        : this.getLanInboxDir()
    fs.mkdirSync(targetInboxDir, { recursive: true })
    const destPath = path.join(targetInboxDir, fileName)

    let alreadyExists = false
    if (fs.existsSync(destPath)) {
      alreadyExists = true
    } else {
      atomicWriteFileSync(destPath, params.frame)
    }

    const pendingFiles = fs
      .readdirSync(targetInboxDir, { withFileTypes: true })
      .filter((e) => e.isFile() && isValidMobileDraftFileName(e.name))

    return {
      savedPath: destPath,
      fileName,
      draftId: inspected.header.draftId,
      deviceId: inspected.header.deviceId,
      seq: inspected.header.seq,
      sha256: inspected.sha256,
      sizeBytes: inspected.sizeBytes,
      pendingFileCount: pendingFiles.length,
      alreadyExists
    }
  }

  /**
   * Publishes an encrypted `.gsproj` v1 read-only mobile projection + zero-sensitive-data
   * `mobile/projection-manifest.json` on demand for the REAL profile only.
   */
  public async publishMobileProjectionNow(params: {
    engine: SqliteEngine
    activeProfile: 'real' | 'demo'
    passphrase?: string
    beforePublishCheck?: () => void
  }): Promise<MobileProjectionPublishResult> {
    return this.runWithWriteLock('mobile_projection', async () => {
      const opAbortGen = this.abortGeneration
      const checkAuthorized = (): void =>
        this.assertNotAborted(opAbortGen, params.beforePublishCheck)
      checkAuthorized()

      if (params.activeProfile !== 'real') {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncDemoBlocked')
        )
      }

      const cfg = this.loadConfig()
      const effectivePassphrase = this.resolveSyncPassphrase(params.passphrase)
      if (!effectivePassphrase || effectivePassphrase.length < 8) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncNeedsPassphrase')
        )
      }
      if (cfg.mode === 'folder' && !cfg.folderPath) {
        throw new SyncMirrorError(
          'SYNC_NOT_CONFIGURED',
          tShared(getAppLocale(), 'services:syncChooseFolder')
        )
      }
      if (cfg.mode === 'webdav' && !cfg.webdavUrl) {
        throw new SyncMirrorError(
          'SYNC_NOT_CONFIGURED',
          tShared(getAppLocale(), 'services:syncNeedsServer')
        )
      }

      const now = this.nowProvider()
      const revision =
        cfg.lastMobileProjectionRevision !== null
          ? Math.max(cfg.lastSyncedRevision, cfg.lastMobileProjectionRevision) + 1
          : Math.max(1, cfg.lastSyncedRevision)
      const sourceLedgerSha256 =
        this.computeLocalLedgerFingerprint() ??
        normalizeSha256(cfg.lastSyncedSha256) ??
        '0'.repeat(64)

      return this.publishMobileProjectionInternal({
        cfg,
        engine: params.engine,
        passphrase: effectivePassphrase,
        sourceLedgerRevision: revision,
        sourceLedgerSha256,
        now,
        opAbortGen,
        checkAuthorized
      })
    })
  }

  /**
   * Builds a strictly zero-secret pairing URI + deterministic ISO/IEC 18004 QR matrix for
   * mobile companion onboarding. NEVER embeds passphrase, WebDAV password, username, PIN,
   * OS hostname, full local filesystem path, or any financial data!
   */
  public getMobilePairingPayload(): MobilePairingPayloadResult {
    const cfg = this.loadConfig()
    const anonymousDeviceName = buildAnonymousDeviceName(cfg.deviceId)
    const davSanitized =
      cfg.mode === 'webdav'
        ? sanitizeWebdavForPairing(cfg.webdavUrl)
        : { origin: null, basePath: null }

    const sanitizedMeta: MobilePairingSanitizedMeta = {
      protocolVersion: 1,
      appId: MOBILE_CRYPTO_APP_ID,
      channel: cfg.mode,
      deviceName: anonymousDeviceName,
      webdavOrigin: cfg.mode === 'webdav' ? davSanitized.origin : null,
      webdavBasePath: cfg.mode === 'webdav' ? davSanitized.basePath : null,
      webdavRemoteDir: cfg.mode === 'webdav' ? sanitizeRemoteSubdir(cfg.webdavRemoteDir) : null,
      allowLocalHttpWebdav: cfg.mode === 'webdav' ? Boolean(cfg.allowLocalHttpWebdav) : false,
      folderHint: cfg.mode === 'folder' ? sanitizeFolderHintForPairing(cfg.folderPath) : null,
      cryptoSpec: MOBILE_CRYPTO_SPEC_LABEL,
      passphraseRequiredOnDevice: true
    }

    const uri = buildMobilePairingUri(sanitizedMeta)

    // Defense-in-depth fail-closed check: ensure no saved secret ever leaked into URI or meta.
    const serializedMeta = JSON.stringify(sanitizedMeta)
    const rawSecrets = this.loadRawSecrets()
    for (const cipherB64 of [rawSecrets.syncPassphraseBase64, rawSecrets.webdavPasswordBase64]) {
      const secretRead = this.readSecretWithState(cipherB64)
      if (secretRead.value && secretRead.value.length >= 4) {
        if (uri.includes(secretRead.value) || serializedMeta.includes(secretRead.value)) {
          throw new SyncMirrorError(
            'VALIDATION_ERROR',
            'Zero-secret invariant violated while building mobile pairing payload'
          )
        }
      }
    }

    const qrMatrix = generateQrMatrix(uri, 'M')
    return {
      uri,
      qrMatrix,
      sanitizedMeta,
      generatedAt: this.nowProvider().toISOString()
    }
  }

  private async scanMobileDraftInboxInternal(params: {
    cfg: PersistedSyncConfig
    passphrase: string
    opAbortGen: number
    engine?: SqliteEngine
  }): Promise<MobileDraftInboxScanResult> {
    const { cfg, passphrase, opAbortGen, engine } = params
    const scannedAt = this.nowProvider().toISOString()
    const items: MobileDraftInboxItem[] = []
    const rejectedFiles: MobileDraftInboxRejectedFile[] = []

    const ackDraftIdSet = new Set(cfg.acknowledgedDraftIds)
    const ackIdemKeySet = new Set(cfg.acknowledgedIdempotencyKeys)
    if (engine && engine.isOpen()) {
      try {
        const committedRows = engine.all<{ external_tx_id: string }>(
          `SELECT external_tx_id FROM ledger_events
           WHERE institution_code = 'MOBILE_DRAFT' AND external_tx_id IS NOT NULL`
        )
        for (const r of committedRows) {
          if (r.external_tx_id) ackIdemKeySet.add(r.external_tx_id)
        }
      } catch {
        // Ignore if table unavailable
      }
    }

    const candidateEntries: Array<{
      fileName: string
      readBytes: () => Promise<Buffer>
      sizeHint?: number
    }> = []

    const seenCandidateFileNames = new Set<string>()
    const collectLocalInboxDir = (inboxDir: string): void => {
      if (!fs.existsSync(inboxDir)) return
      const dirEntries = fs.readdirSync(inboxDir, { withFileTypes: true })
      for (const entry of dirEntries) {
        if (entry.isDirectory() && entry.name === '.archived') continue
        if (entry.isSymbolicLink() || !entry.isFile()) {
          rejectedFiles.push({
            fileName: entry.name,
            reasonCode: 'INVALID_FILENAME',
            message: `Skipped non-regular inbox entry: ${entry.name}`
          })
          continue
        }
        if (seenCandidateFileNames.has(entry.name)) continue
        seenCandidateFileNames.add(entry.name)
        const fullPath = path.join(inboxDir, entry.name)
        let sizeHint: number | undefined
        try {
          sizeHint = fs.statSync(fullPath).size
        } catch {
          sizeHint = undefined
        }
        candidateEntries.push({
          fileName: entry.name,
          sizeHint,
          readBytes: async () => fs.readFileSync(fullPath)
        })
      }
    }

    const lanInboxDir = this.getLanInboxDir()
    const hasLanInboxFiles =
      fs.existsSync(lanInboxDir) &&
      fs
        .readdirSync(lanInboxDir, { withFileTypes: true })
        .some((e) => e.isFile() && !e.isSymbolicLink())

    if (cfg.mode === 'folder') {
      if (!cfg.folderPath && !hasLanInboxFiles) {
        throw new SyncMirrorError(
          'SYNC_NOT_CONFIGURED',
          tShared(getAppLocale(), 'services:syncChooseFolder')
        )
      }
      if (cfg.folderPath) {
        collectLocalInboxDir(path.join(cfg.folderPath, MOBILE_DRAFT_INBOX_DIR))
      }
    } else {
      if (!cfg.webdavUrl && !hasLanInboxFiles) {
        throw new SyncMirrorError(
          'SYNC_NOT_CONFIGURED',
          tShared(getAppLocale(), 'services:syncNeedsServer')
        )
      }
      if (cfg.webdavUrl) {
        const baseUrl = await validateWebdavEndpointUrl(
          cfg.webdavUrl,
          cfg.allowLocalHttpWebdav,
          this.dnsLookup
        )
        const password = this.resolveWebdavPasswordForTarget(cfg.webdavUrl, cfg.webdavUsername, cfg)
        const auth = { username: cfg.webdavUsername, password }
        const inboxUrl = joinWebdavSubpath(
          baseUrl,
          cfg.webdavRemoteDir,
          [MOBILE_DRAFT_INBOX_DIR],
          true
        )

        const propfindXml = await this.performWebdavRequest<string | null>(
          inboxUrl,
          'PROPFIND',
          auth,
          {
            depth: '1',
            opAbortGen,
            consumeResponse: async (res, signal) => {
              if (res.status === 404) return null
              if (!res.ok && res.status !== 207) {
                throw new SyncMirrorError(
                  'WEBDAV_ERROR',
                  tShared(getAppLocale(), 'services:syncManifestUnavailable', { status: res.status })
                )
              }
              const buf = await this.readResponseBufferBounded(res, 512 * 1024, signal, 'inbox')
              return buf.toString('utf-8')
            }
          }
        )

        if (propfindXml) {
          const names = parseWebdavPropfindBasenames(propfindXml)
          for (const fileName of names) {
            if (seenCandidateFileNames.has(fileName)) continue
            seenCandidateFileNames.add(fileName)
            const fileUrl = joinWebdavSubpath(baseUrl, cfg.webdavRemoteDir, [
              MOBILE_DRAFT_INBOX_DIR,
              fileName
            ])
            candidateEntries.push({
              fileName,
              readBytes: async () =>
                this.performWebdavRequest<Buffer>(fileUrl, 'GET', auth, {
                  opAbortGen,
                  consumeResponse: async (res, signal) => {
                    if (!res.ok) {
                      throw new SyncMirrorError(
                        'WEBDAV_ERROR',
                        tShared(getAppLocale(), 'services:syncDownloadFailed', {
                          status: res.status
                        })
                      )
                    }
                    return this.readResponseBufferBounded(
                      res,
                      MOBILE_DRAFT_MAX_BYTES,
                      signal,
                      fileName
                    )
                  }
                })
            })
          }
        }
      }
    }

    // Always include drafts received over LAN Wi-Fi (strictly pending human review)
    collectLocalInboxDir(lanInboxDir)

    // Sort deterministically so deduplication always keeps the earliest seq/fileName
    candidateEntries.sort((a, b) => a.fileName.localeCompare(b.fileName))

    const seenBatchDraftIds = new Set<string>()
    const seenBatchIdemKeys = new Set<string>()
    let duplicateSkippedCount = 0

    for (const candidate of candidateEntries) {
      if (!isValidMobileDraftFileName(candidate.fileName)) {
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode: 'INVALID_FILENAME',
          message: `Draft filename rejected by strict §6.3A basename regex: ${candidate.fileName}`
        })
        continue
      }

      if (typeof candidate.sizeHint === 'number' && candidate.sizeHint > MOBILE_DRAFT_MAX_BYTES) {
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode: 'FILE_TOO_LARGE',
          message: `Draft file exceeds 256 KiB cap (${candidate.sizeHint} bytes)`
        })
        continue
      }

      let rawBuf: Buffer
      try {
        rawBuf = await candidate.readBytes()
      } catch (err) {
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode: 'FILE_TOO_LARGE',
          message: err instanceof Error ? err.message : 'Failed to read draft file'
        })
        continue
      }

      if (rawBuf.length > MOBILE_DRAFT_MAX_BYTES) {
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode: 'FILE_TOO_LARGE',
          message: `Draft file exceeds 256 KiB cap (${rawBuf.length} bytes)`
        })
        continue
      }

      const fileShaHex = sha256BufferHex(rawBuf)
      const expectedSha12 = candidate.fileName.slice(-20, -8) // 12 hex chars before ".gsdraft"
      if (fileShaHex.slice(0, 12) !== expectedSha12) {
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode: 'SHA256_MISMATCH',
          message: `Draft content SHA-256 prefix (${fileShaHex.slice(0, 12)}) does not match filename (${expectedSha12})`
        })
        continue
      }

      let decoded: ReturnType<typeof decodeHfdraft>
      try {
        decoded = decodeHfdraft(rawBuf, passphrase)
      } catch (err) {
        const code = err instanceof MobileSyncCodecError ? err.code : 'DECRYPT_FAILED'
        const reasonCode: MobileDraftInboxRejectedFile['reasonCode'] =
          code === 'FILE_TOO_LARGE'
            ? 'FILE_TOO_LARGE'
            : code === 'HEADER_PAYLOAD_MISMATCH'
              ? 'HEADER_PAYLOAD_MISMATCH'
              : code === 'INVALID_PAYLOAD'
                ? 'INVALID_PAYLOAD'
                : 'DECRYPT_FAILED'
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode,
          message: err instanceof Error ? err.message : 'Failed to decrypt draft envelope'
        })
        continue
      }

      const { header, payload } = decoded

      if (ackDraftIdSet.has(payload.draftId) || ackIdemKeySet.has(payload.idempotencyKey)) {
        duplicateSkippedCount += 1
        continue
      }

      if (seenBatchDraftIds.has(payload.draftId) || seenBatchIdemKeys.has(payload.idempotencyKey)) {
        duplicateSkippedCount += 1
        rejectedFiles.push({
          fileName: candidate.fileName,
          reasonCode: 'DUPLICATE_IDEMPOTENCY_KEY',
          message: `Duplicate draftId/idempotencyKey skipped: ${payload.idempotencyKey}`
        })
        continue
      }

      seenBatchDraftIds.add(payload.draftId)
      seenBatchIdemKeys.add(payload.idempotencyKey)

      items.push({
        fileName: candidate.fileName,
        draftId: payload.draftId,
        idempotencyKey: payload.idempotencyKey,
        deviceId: payload.deviceId,
        seq: header.seq,
        createdAt: payload.createdAt,
        baseLedgerRevision: payload.baseLedgerRevision,
        draftKind: payload.draftKind,
        payload: payload.payload,
        sha256: decoded.sha256,
        sizeBytes: decoded.sizeBytes,
        status: 'pending'
      })
    }

    items.sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) ||
        a.seq - b.seq ||
        a.draftId.localeCompare(b.draftId)
    )

    return {
      scannedAt,
      items,
      rejectedFiles,
      totalFilesScanned: candidateEntries.length,
      pendingCount: items.length,
      duplicateSkippedCount
    }
  }

  /**
   * Scans `inbox/*.gsdraft`, validates strict filenames & 256 KiB cap, decrypts & authenticates
   * every envelope, and deduplicates by `draftId` & `idempotencyKey` (REAL profile only).
   */
  public async scanMobileDraftInbox(params: {
    activeProfile: 'real' | 'demo'
    passphrase?: string
    engine?: SqliteEngine
  }): Promise<MobileDraftInboxScanResult> {
    if (params.activeProfile !== 'real') {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncDemoBlocked')
      )
    }
    const cfg = this.loadConfig()
    const effectivePassphrase = this.resolveSyncPassphrase(params.passphrase)
    if (!effectivePassphrase || effectivePassphrase.length < 6) {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        tShared(getAppLocale(), 'services:syncRestorePassphrase')
      )
    }
    return this.scanMobileDraftInboxInternal({
      cfg,
      passphrase: effectivePassphrase,
      opAbortGen: this.abortGeneration,
      engine: params.engine
    })
  }

  private archiveCommittedDraftFile(cfg: PersistedSyncConfig, fileName: string): void {
    if (!isValidMobileDraftFileName(fileName)) return
    const candidateDirs: string[] = [this.getLanInboxDir()]
    if (cfg.mode === 'folder' && cfg.folderPath) {
      candidateDirs.unshift(path.join(cfg.folderPath, MOBILE_DRAFT_INBOX_DIR))
    }
    for (const inboxDir of candidateDirs) {
      const src = path.join(inboxDir, fileName)
      if (!fs.existsSync(src)) continue
      try {
        const archiveDir = path.join(inboxDir, '.archived')
        fs.mkdirSync(archiveDir, { recursive: true })
        fs.renameSync(src, path.join(archiveDir, fileName))
      } catch {
        // Non-fatal if sync daemon holds temporary lock; acknowledgedDraftIds prevents re-import
      }
    }
  }

  /**
   * Atomically commits user-reviewed mobile drafts into the REAL SQLite ledger:
   * - Refuses demo profile;
   * - Creates a verified pre-write SQLite backup BEFORE mutating the ledger;
   * - Re-scans & re-authenticates `.gsdraft` envelopes directly from sync storage;
   * - Writes all selected drafts inside ONE atomic SQLite transaction (full rollback on any failure);
   * - Persists `acknowledgedDraftIds` & `acknowledgedIdempotencyKeys` so the next `.gsproj`
   *   embeds the encrypted acknowledgment receipt for mobile queue cleanup (§6.3C).
   */
  public async commitMobileDraftInboxItems(params: {
    engine: SqliteEngine
    activeProfile: 'real' | 'demo'
    draftIds: string[]
    passphrase?: string
    defaultAccountId?: string
    writeGate?: RepositoryWriteGate
  }): Promise<CommitMobileDraftInboxResult> {
    return this.runWithWriteLock('mobile_draft_commit', async () => {
      if (params.activeProfile !== 'real') {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncDemoBlocked')
        )
      }
      const requestedIds = Array.from(
        new Set(params.draftIds.map((id) => id.trim()).filter((id) => id.length > 0))
      )
      if (requestedIds.length === 0) {
        throw new SyncMirrorError('VALIDATION_ERROR', 'At least one draftId must be selected')
      }

      const cfg = this.loadConfig()
      const effectivePassphrase = this.resolveSyncPassphrase(params.passphrase)
      if (!effectivePassphrase || effectivePassphrase.length < 6) {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncRestorePassphrase')
        )
      }

      const scan = await this.scanMobileDraftInboxInternal({
        cfg,
        passphrase: effectivePassphrase,
        opAbortGen: this.abortGeneration,
        engine: params.engine
      })

      const requestedSet = new Set(requestedIds)
      const selectedItems = scan.items.filter((item) => requestedSet.has(item.draftId))
      const now = this.nowProvider()

      if (selectedItems.length === 0) {
        return {
          committedCount: 0,
          skippedDuplicateCount: requestedIds.length,
          acknowledgedDraftIds: [...cfg.acknowledgedDraftIds],
          preWriteBackupPath: null,
          receipts: requestedIds.map((id) => ({
            draftId: id,
            idempotencyKey: '',
            draftKind: 'transaction_draft',
            ledgerEventId: null,
            journalId: null,
            status: 'skipped_duplicate',
            note: 'Draft already acknowledged or not found in inbox'
          })),
          message:
            getAppLocale() === 'en'
              ? 'No new pending drafts to commit (already acknowledged or absent).'
              : '没有可合入的新待确认草稿（已处理或不存在）。'
        }
      }

      // Mandatory pre-write verified backup BEFORE mutating the REAL SQLite ledger!
      const backupDir = getProfileAutoBackupDir(this.storagePaths, 'real')
      const preBackup = createVerifiedBackupSync(params.engine, backupDir, 'auto', {
        now,
        expectedProfile: 'real',
        prefixOverride: 'pre-mobile-draft'
      })

      const receipts: CommittedMobileDraftReceipt[] = []
      const newlyAckDraftIds: string[] = []
      const newlyAckIdemKeys: string[] = []
      const committedFileNames: string[] = []

      let releaseWriteLease: (() => void) | null = null
      if (params.writeGate) {
        if (typeof params.writeGate.acquireWriteLease === 'function') {
          releaseWriteLease = params.writeGate.acquireWriteLease()
        } else if (params.writeGate.getState() !== 'open') {
          throw new SyncMirrorError('SYNC_IN_PROGRESS', 'Database write gate is not open')
        }
      }

      try {
        params.engine.transaction(() => {
          const repos = createRepositories(params.engine, { nowProvider: () => now })
          const accounts = repos.portfolio.listAccounts({ includeArchived: false })
          const accountsById = new Map(accounts.map((a) => [a.id, a]))
          const defaultAccount =
            (params.defaultAccountId ? accountsById.get(params.defaultAccountId) : null) ??
            accounts[0] ??
            null

          for (const item of selectedItems) {
            // Double-check idempotency against ledger_events inside the transaction
            const existingEv = params.engine.get<{ id: string }>(
              `SELECT id FROM ledger_events
               WHERE institution_code = 'MOBILE_DRAFT' AND external_tx_id = ?`,
              item.idempotencyKey
            )
            if (existingEv) {
              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: existingEv.id,
                journalId: null,
                status: 'skipped_duplicate',
                note: 'Duplicate idempotencyKey already recorded in ledger'
              })
              continue
            }

            const p = item.payload
            const targetAccount =
              (p.accountRefId ? accountsById.get(p.accountRefId) : null) ?? defaultAccount

            if (item.draftKind === 'transaction_draft') {
              if (!targetAccount) {
                throw new SyncMirrorError(
                  'VALIDATION_ERROR',
                  'No active account available to commit mobile transaction draft'
                )
              }
              const tradeType =
                p.eventType === 'SELL' ||
                p.eventType === 'DIVIDEND' ||
                p.eventType === 'DRIP' ||
                p.eventType === 'FEE' ||
                p.eventType === 'OPENING_POSITION' ||
                p.eventType === 'FUND_SUBSCRIBE_PENDING'
                  ? p.eventType
                  : 'BUY'
              const symbol = (p.symbol ?? '').trim().toUpperCase()
              if (!symbol && tradeType !== 'FEE') {
                throw new SyncMirrorError(
                  'VALIDATION_ERROR',
                  `Transaction draft ${item.draftId} requires a symbol`
                )
              }

              let assetId = p.assetId ?? null
              if (!assetId && symbol) {
                const existingAsset = repos.portfolio
                  .listAssets({ includeArchived: false })
                  .find(
                    (a) =>
                      a.accountId === targetAccount.id && a.symbol.toUpperCase() === symbol
                  )
                if (existingAsset) {
                  assetId = existingAsset.id
                } else {
                  const inferred = inferDraftAssetDefaults(symbol, p.currency, p.market)
                  const created = repos.portfolio.upsertAsset({
                    symbol,
                    name: symbol,
                    market: inferred.market,
                    assetClass: inferred.assetClass,
                    currency: p.currency,
                    priceUnit: inferred.priceUnit,
                    quoteMode: 'auto',
                    trackingMode: 'ledger',
                    accountId: targetAccount.id,
                    includeInInvestment: targetAccount.includeInInvestment
                  })
                  assetId = created.id
                }
              }

              const grossMinor = Math.abs(p.amountMinor)
              const qtyScaled =
                typeof p.quantityScaled === 'number' && p.quantityScaled > 0
                  ? p.quantityScaled
                  : tradeType === 'BUY' || tradeType === 'SELL' || tradeType === 'OPENING_POSITION'
                    ? QTY_SCALE
                    : 0
              const unitPriceScaled =
                typeof p.unitPriceScaled === 'number' && p.unitPriceScaled > 0
                  ? p.unitPriceScaled
                  : qtyScaled > 0
                    ? Math.max(
                        1,
                        Math.round(
                          (grossMinor / currencyMinorFactor(p.currency)) *
                            (QTY_SCALE / qtyScaled) *
                            PRICE_SCALE
                        )
                      )
                    : 0

              const recorded = repos.portfolio.recordTrade(
                {
                  eventType: tradeType,
                  eventDate: p.eventDate,
                  accountId: targetAccount.id,
                  assetId,
                  linkCashAccount: true,
                  quantityScaled: qtyScaled,
                  unitPriceScaled,
                  grossAmountMinor: grossMinor,
                  feeMinor: Math.max(0, p.feeMinor ?? 0),
                  taxMinor: Math.max(0, p.taxMinor ?? 0),
                  currency: p.currency,
                  note: p.note ?? `Mobile draft (${item.deviceId})`
                },
                {
                  source: 'manual',
                  institutionCode: 'MOBILE_DRAFT',
                  externalAccountRef: item.deviceId,
                  externalTxId: item.idempotencyKey
                }
              )

              let journalId: string | null = null
              if (p.strategyTag || p.emotionTag) {
                const journal = repos.settingsAlerts.upsertJournal({
                  eventId: recorded.event.id,
                  thesis: p.note ?? `Mobile draft ${symbol}`,
                  strategyTag: p.strategyTag ?? null,
                  emotionTag: p.emotionTag ?? null
                })
                journalId = journal.id
              }

              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: recorded.event.id,
                journalId,
                status: 'committed',
                note: p.note ?? null
              })
            } else if (item.draftKind === 'cash_flow_draft') {
              if (!targetAccount) {
                throw new SyncMirrorError(
                  'VALIDATION_ERROR',
                  'No active account available to commit mobile cash flow draft'
                )
              }
              const cashType =
                p.eventType === 'WITHDRAW' ||
                p.eventType === 'FEE' ||
                p.eventType === 'INTEREST' ||
                p.eventType === 'DIVIDEND' ||
                p.eventType === 'DEPOSIT'
                  ? p.eventType
                  : p.amountMinor < 0
                    ? 'WITHDRAW'
                    : 'DEPOSIT'
              const recorded = repos.portfolio.recordTrade(
                {
                  eventType: cashType,
                  eventDate: p.eventDate,
                  accountId: targetAccount.id,
                  linkCashAccount: true,
                  grossAmountMinor: Math.abs(p.amountMinor),
                  feeMinor: Math.max(0, p.feeMinor ?? 0),
                  taxMinor: Math.max(0, p.taxMinor ?? 0),
                  currency: p.currency,
                  note: p.note ?? `Mobile cash flow (${item.deviceId})`
                },
                {
                  source: 'manual',
                  institutionCode: 'MOBILE_DRAFT',
                  externalAccountRef: item.deviceId,
                  externalTxId: item.idempotencyKey
                }
              )
              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: recorded.event.id,
                journalId: null,
                status: 'committed',
                note: p.note ?? null
              })
            } else if (item.draftKind === 'journal_note_draft') {
              let targetEventId: string | null = null
              if (p.relatedEventId) {
                const found = params.engine.get<{ id: string }>(
                  'SELECT id FROM ledger_events WHERE id = ?',
                  p.relatedEventId
                )
                if (found) targetEventId = found.id
              }
              if (!targetEventId) {
                targetEventId = crypto.randomUUID()
                const seqRow = params.engine.get<{ max_seq: number | null }>(
                  'SELECT MAX(seq_in_day) AS max_seq FROM ledger_events WHERE event_date = ?',
                  p.eventDate
                )
                const nextSeq = (seqRow?.max_seq ?? 0) + 1
                const fp = computeContentFingerprint({
                  eventType: 'CALIBRATION',
                  eventDate: p.eventDate,
                  accountId: targetAccount?.id ?? 'mobile',
                  symbol: p.symbol ?? 'JOURNAL',
                  quantityScaled: 0,
                  unitPriceScaled: 0,
                  grossAmountMinor: 0,
                  feeMinor: 0,
                  taxMinor: 0,
                  currency: p.currency
                })
                params.engine.run(
                  `INSERT INTO ledger_events (
                    id, event_type, event_date, seq_in_day, source,
                    institution_code, external_account_ref, external_tx_id,
                    content_fingerprint, note, created_at
                  ) VALUES (?, 'CALIBRATION', ?, ?, 'manual', 'MOBILE_DRAFT', ?, ?, ?, ?, ?)`,
                  targetEventId,
                  p.eventDate,
                  nextSeq,
                  item.deviceId,
                  item.idempotencyKey,
                  fp,
                  p.note ?? 'Mobile journal note',
                  now.toISOString()
                )
              }
              const journal = repos.settingsAlerts.upsertJournal({
                eventId: targetEventId,
                thesis: p.note ?? 'Mobile journal note',
                strategyTag: p.strategyTag ?? 'mobile_journal',
                emotionTag: p.emotionTag ?? null
              })
              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: targetEventId,
                journalId: journal.id,
                status: 'committed',
                note: p.note ?? null
              })
            } else if (item.draftKind === 'edit_activity_draft') {
              const targetEventId = (p.targetEventId ?? '').trim()
              if (!targetEventId) {
                throw new SyncMirrorError(
                  'VALIDATION_ERROR',
                  `edit_activity_draft ${item.draftId} requires targetEventId`
                )
              }
              const resolvedUnitPrice =
                typeof p.priceScaled === 'number' && p.priceScaled > 0
                  ? p.priceScaled
                  : typeof p.unitPriceScaled === 'number' && p.unitPriceScaled > 0
                    ? p.unitPriceScaled
                    : undefined
              const editResult = repos.wealthPlanner.editLedgerActivity({
                eventId: targetEventId,
                eventDate: p.eventDate || undefined,
                quantityScaled:
                  typeof p.quantityScaled === 'number' && p.quantityScaled > 0
                    ? p.quantityScaled
                    : undefined,
                unitPriceScaled: resolvedUnitPrice,
                amountMinor:
                  typeof p.amountMinor === 'number' && p.amountMinor > 0
                    ? p.amountMinor
                    : undefined,
                feeMinor:
                  typeof p.feeMinor === 'number' && p.feeMinor >= 0 ? p.feeMinor : undefined,
                taxMinor:
                  typeof p.taxMinor === 'number' && p.taxMinor >= 0 ? p.taxMinor : undefined,
                note: p.note !== undefined ? p.note : undefined,
                reason: p.reason?.trim() || `Mobile edit draft approved (${item.deviceId})`
              })
              // Record idempotency on the atomic REVERSAL event so duplicates can never re-apply
              params.engine.run(
                `UPDATE ledger_events
                 SET institution_code = 'MOBILE_DRAFT',
                     external_account_ref = ?,
                     external_tx_id = ?
                 WHERE id = ?`,
                item.deviceId,
                item.idempotencyKey,
                editResult.reversedEventId
              )
              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: editResult.newEventId,
                journalId: null,
                status: 'committed',
                note: p.reason ?? p.note ?? `Edited ${targetEventId} -> ${editResult.newEventId}`
              })
            } else if (item.draftKind === 'reverse_activity_draft') {
              const targetEventId = (p.targetEventId ?? '').trim()
              if (!targetEventId) {
                throw new SyncMirrorError(
                  'VALIDATION_ERROR',
                  `reverse_activity_draft ${item.draftId} requires targetEventId`
                )
              }
              const reversed = repos.wealthPlanner.reverseLedgerActivity({
                eventId: targetEventId,
                reason: p.reason?.trim() || p.note?.trim() || `Mobile reversal draft approved (${item.deviceId})`
              })
              params.engine.run(
                `UPDATE ledger_events
                 SET institution_code = 'MOBILE_DRAFT',
                     external_account_ref = ?,
                     external_tx_id = ?
                 WHERE id = ?`,
                item.deviceId,
                item.idempotencyKey,
                reversed.event.id
              )
              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: reversed.event.id,
                journalId: null,
                status: 'committed',
                note: p.reason ?? p.note ?? `Reversed ${targetEventId}`
              })
            } else {
              // reconciliation_flag
              const flagEventId = crypto.randomUUID()
              const seqRow = params.engine.get<{ max_seq: number | null }>(
                'SELECT MAX(seq_in_day) AS max_seq FROM ledger_events WHERE event_date = ?',
                p.eventDate
              )
              const nextSeq = (seqRow?.max_seq ?? 0) + 1
              const fp = computeContentFingerprint({
                eventType: 'CALIBRATION',
                eventDate: p.eventDate,
                accountId: targetAccount?.id ?? 'mobile',
                symbol: p.symbol ?? 'RECON_FLAG',
                quantityScaled: 0,
                unitPriceScaled: 0,
                grossAmountMinor: Math.abs(p.amountMinor),
                feeMinor: 0,
                taxMinor: 0,
                currency: p.currency
              })
              const flagNote = `[MOBILE_RECON_FLAG] ${p.note ?? 'Flagged on mobile companion'}`
              params.engine.run(
                `INSERT INTO ledger_events (
                  id, event_type, event_date, seq_in_day, source,
                  institution_code, external_account_ref, external_tx_id,
                  content_fingerprint, note, created_at
                ) VALUES (?, 'CALIBRATION', ?, ?, 'manual', 'MOBILE_DRAFT', ?, ?, ?, ?, ?)`,
                flagEventId,
                p.eventDate,
                nextSeq,
                item.deviceId,
                item.idempotencyKey,
                fp,
                flagNote,
                now.toISOString()
              )
              newlyAckDraftIds.push(item.draftId)
              newlyAckIdemKeys.push(item.idempotencyKey)
              committedFileNames.push(item.fileName)
              receipts.push({
                draftId: item.draftId,
                idempotencyKey: item.idempotencyKey,
                draftKind: item.draftKind,
                ledgerEventId: flagEventId,
                journalId: null,
                status: 'committed',
                note: flagNote
              })
            }
          }
        })
      } finally {
        releaseWriteLease?.()
      }

      const nextAckDraftIds = normalizeStringListCapped(
        [...cfg.acknowledgedDraftIds, ...newlyAckDraftIds],
        MAX_PERSISTED_ACK_DRAFT_IDS
      )
      const nextAckIdemKeys = normalizeStringListCapped(
        [...cfg.acknowledgedIdempotencyKeys, ...newlyAckIdemKeys],
        MAX_PERSISTED_ACK_DRAFT_IDS
      )
      const latestCfg = this.loadConfig()
      const updatedCfg: PersistedSyncConfig = {
        ...latestCfg,
        acknowledgedDraftIds: nextAckDraftIds,
        acknowledgedIdempotencyKeys: nextAckIdemKeys
      }
      this.saveConfig(updatedCfg)

      for (const fileName of committedFileNames) {
        this.archiveCommittedDraftFile(updatedCfg, fileName)
      }

      const committedCount = receipts.filter((r) => r.status === 'committed').length
      const skippedDuplicateCount = receipts.filter((r) => r.status === 'skipped_duplicate').length

      // v1.9.5 Convergence Guarantee: IMMEDIATELY republish updated `.gsproj` with `acknowledgedDraftIds`
      // after human-confirmed commit so Android converges cleanly!
      let republishedProjection: MobileProjectionPublishResult | null = null
      let republishError: string | null = null
      const hasConfiguredTarget =
        (updatedCfg.mode === 'folder' && Boolean(updatedCfg.folderPath)) ||
        (updatedCfg.mode === 'webdav' && Boolean(updatedCfg.webdavUrl))

      if (newlyAckDraftIds.length > 0 && effectivePassphrase.length >= 8) {
        const nextProjRevision =
          updatedCfg.lastMobileProjectionRevision !== null
            ? Math.max(updatedCfg.lastSyncedRevision, updatedCfg.lastMobileProjectionRevision) + 1
            : Math.max(1, updatedCfg.lastSyncedRevision)
        const sourceLedgerSha256 =
          this.computeLocalLedgerFingerprint() ??
          normalizeSha256(updatedCfg.lastSyncedSha256) ??
          '0'.repeat(64)

        if (hasConfiguredTarget) {
          try {
            republishedProjection = await this.publishMobileProjectionInternal({
              cfg: updatedCfg,
              engine: params.engine,
              passphrase: effectivePassphrase,
              sourceLedgerRevision: nextProjRevision,
              sourceLedgerSha256,
              now: this.nowProvider(),
              opAbortGen: this.abortGeneration,
              checkAuthorized: () => {}
            })
          } catch (err) {
            republishError = err instanceof Error ? err.message : String(err)
          }
        } else {
          // LAN-only mode without folder/WebDAV target: refresh local LAN projection cache immediately
          try {
            const lan = this.getLanProjectionArtifacts({
              engine: params.engine,
              activeProfile: 'real',
              passphrase: effectivePassphrase
            })
            republishedProjection = {
              status: 'published',
              manifest: lan.manifest,
              fileName: lan.manifest.latestFile,
              sha256: lan.manifest.sha256,
              sizeBytes: lan.manifest.sizeBytes,
              acknowledgedDraftCount: nextAckDraftIds.length,
              prunedCount: 0,
              message:
                getAppLocale() === 'en'
                  ? `Refreshed LAN mobile projection r${lan.manifest.revision}.`
                  : `已刷新局域网移动投影包 r${lan.manifest.revision}。`
            }
          } catch (err) {
            republishError = err instanceof Error ? err.message : String(err)
          }
        }
      }

      return {
        committedCount,
        skippedDuplicateCount,
        acknowledgedDraftIds: nextAckDraftIds,
        preWriteBackupPath: preBackup.fullPath,
        receipts,
        republishedProjection,
        republishError,
        message:
          getAppLocale() === 'en'
            ? `Committed ${committedCount} mobile draft(s) into the real ledger (${skippedDuplicateCount} duplicate skipped).`
            : `已合入 ${committedCount} 条移动端加密草稿至真实账本（跳过重复 ${skippedDuplicateCount} 条）。`
      }
    })
  }

  /**
   * Dismisses a mobile draft inbox item without writing to the SQLite ledger and adds its
   * `draftId` to `acknowledgedDraftIds` so the mobile companion can clean up its local queue.
   */
  public async dismissMobileDraftInboxItem(params: {
    activeProfile: 'real' | 'demo'
    draftId: string
    fileName?: string
  }): Promise<DismissMobileDraftInboxResult> {
    return this.runWithWriteLock('mobile_draft_commit', async () => {
      if (params.activeProfile !== 'real') {
        throw new SyncMirrorError(
          'VALIDATION_ERROR',
          tShared(getAppLocale(), 'services:syncDemoBlocked')
        )
      }
      const draftId = params.draftId.trim()
      if (!draftId) {
        throw new SyncMirrorError('VALIDATION_ERROR', 'draftId is required')
      }

      const cfg = this.loadConfig()
      const nextAckDraftIds = normalizeStringListCapped(
        [...cfg.acknowledgedDraftIds, draftId],
        MAX_PERSISTED_ACK_DRAFT_IDS
      )
      this.saveConfig({
        ...cfg,
        acknowledgedDraftIds: nextAckDraftIds
      })

      if (params.fileName) {
        this.archiveCommittedDraftFile(cfg, params.fileName)
      }

      return {
        draftId,
        dismissed: true,
        acknowledgedDraftIds: nextAckDraftIds,
        message:
          getAppLocale() === 'en'
            ? `Dismissed mobile draft ${draftId}.`
            : `已忽略移动端草稿 ${draftId}。`
      }
    })
  }
}
