// Main-Process Compliant Multi-Broker Read-Only Sync Service for Gildstep v1.4.0.
// Supports:
//   - Interactive Brokers (IBKR): Official Flex Web Service (2-step SendRequest -> GetStatement
//     with 1019 retry) + XML/CSV file import
//   - Charles Schwab: Official Trader API OAuth 2.0 (loopback HTTPS auth URL builder, refresh-token
//     rotation persisted via OS DPAPI safeStorage, read-only accounts/positions + 60-day transactions)
//     + JSON/CSV file import
//   - Firstrade: Zero-API / Zero-Password-Scraping compliant CSV/OFX/QFX file import & local
//     drop-folder scanner (symlink-safe, <= 10 MiB regular files only)
// Security & Accounting Invariants:
//   - Strict HTTPS host allowlist (no HTTP, no URL credentials, no custom ports, no untrusted redirects)
//   - Fail-closed DPAPI safeStorage encryption (NEVER writes plaintext secrets to disk)
//   - Zero secret exposure in getStatus() or error messages
//   - Bound one-time previewToken (30m TTL, max 16 active, bound to profile/generation/revision)
//   - Single atomic SQLite transaction (BEGIN IMMEDIATE) for all selected tx + optional cash calibration

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type net from 'node:net'
import path from 'node:path'
import { APP_USER_AGENT } from '../../appVersion'
import {
  emitSyncedBrokerAliasesUpdateOp,
  emitSyncedDividendTaxAdjustmentOp,
  resolveSyncOutboxWriter,
  withPendingBrokerSyncAliases
} from '../sync/SyncOutboxEmitter'
import {
  BROKER_SYNC_PROVIDER_IDS,
  DEFAULT_BROKER_READABLE_SCOPES,
  type BrokerReadableScopesConfig,
  type AssetClass,
  type BrokerParsedTransaction,
  type BrokerSyncCommitInput,
  type BrokerSyncCommitResult,
  type BrokerSyncConnectionStatus,
  type BrokerSyncPreviewResult,
  type BrokerSyncProviderId,
  type BrokerSyncStatusSnapshot,
  type CurrencyCode,
  type LedgerEventType,
  type Market,
  type PriceUnit,
  type ProfileId,
  type ProxyConfig,
  type UpdateBrokerSyncConfigInput
} from '../../../shared/types/domain'
import type {
  BuildSchwabAuthUrlInput,
  BuildSchwabAuthUrlResult,
  FetchBrokerSyncPreviewInput,
  RecordTradeInput
} from '../../../shared/types/ipc'
import {
  computeOptionDteDays,
  parseBrokerExportContent,
  parseFirstradeExport,
  parseIbkrFlexXml,
  parseSchwabExport,
  type BrokerNormalizedOptionPosition,
  type BrokerNormalizedSnapshot
} from '../../../shared/engine/brokerSyncParsers'
import {
  buildBrokerEconomicCompatibilityKey,
  collectTransactionNamespacedAuthoritativeKeys,
  hasAuthoritativeBrokerExternalId,
  reconcileBrokerSnapshotPure,
  type ExistingBrokerAliasTarget
} from '../../../shared/engine/brokerSyncReconciler'
import { resolveFxRateMicros } from '../../../shared/engine/accounting'
import { buildContentFingerprint } from '../../../shared/engine/csv'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import { FX_SCALE } from '../../../shared/engine/money'
import type { SqliteEngine } from '../../db/engine'
import type { DomainRepositories } from '../../db/repositories'
import {
  isSafeStorageAvailableSync,
  safeStorageDecryptSync,
  safeStorageEncryptSync,
  type SafeStorageLike
} from '../ocr/ocrService'
import {
  toElectronProxyConfig,
  type ElectronSessionLike
} from '../quotes/sessionClient'

// ---------------------------------------------------------------------------
// Constants & Strict Allowlists
// ---------------------------------------------------------------------------

export const BROKER_SYNC_CONFIG_FILENAME = 'broker-sync-config.json' as const
export const BROKER_SYNC_CONFIG_VERSION = 1 as const
export const BROKER_SYNC_SESSION_PARTITION = 'persist:broker-sync' as const

export const BROKER_SYNC_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'ndcdyn.interactivebrokers.com',
  'gdcdyn.interactivebrokers.com',
  'api.schwabapi.com'
])

export const DEFAULT_SCHWAB_REDIRECT_URI = 'https://127.0.0.1:8182/callback' as const
export const SCHWAB_OAUTH_BIND_HOST = '127.0.0.1' as const
export const DEFAULT_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS = 180_000
export const MIN_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS = 50
export const MAX_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS = 600_000
export const DEFAULT_FIRSTRADE_WATCH_DEBOUNCE_MS = 800
export const MAX_FIRSTRADE_WATCH_DEBOUNCE_MS = 60_000
const MAX_FIRSTRADE_SEEN_SIGNATURES = 2_048
const MAX_SCHWAB_CALLBACK_URL_LENGTH = 8_192
const MAX_SCHWAB_AUTH_CODE_LENGTH = 4_096
const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/
export const IBKR_FLEX_SEND_REQUEST_URL =
  'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest' as const
export const IBKR_FLEX_DEFAULT_GET_STATEMENT_URL =
  'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement' as const
export const SCHWAB_OAUTH_AUTHORIZE_URL = 'https://api.schwabapi.com/v1/oauth/authorize' as const
export const SCHWAB_OAUTH_TOKEN_URL = 'https://api.schwabapi.com/v1/oauth/token' as const
export const SCHWAB_TRADER_ACCOUNT_NUMBERS_URL =
  'https://api.schwabapi.com/trader/v1/accounts/accountNumbers' as const
export const SCHWAB_TRADER_ACCOUNTS_NO_POSITIONS_URL =
  'https://api.schwabapi.com/trader/v1/accounts' as const
export const SCHWAB_TRADER_ACCOUNTS_URL =
  'https://api.schwabapi.com/trader/v1/accounts?fields=positions' as const

export const BROKER_PREVIEW_TTL_MS = 30 * 60_000 // 30 minutes
export const MAX_ACTIVE_BROKER_PREVIEWS = 16
export const MAX_BROKER_IMPORT_BYTES = 10 * 1024 * 1024 // 10 MiB
export const MAX_BROKER_API_RESPONSE_BYTES = 15 * 1024 * 1024 // 15 MiB
export const MAX_BROKER_OAUTH_RESPONSE_BYTES = 256 * 1024 // 256 KiB
export const DEFAULT_BROKER_REQUEST_TIMEOUT_MS = 25_000
export const MAX_BROKER_REDIRECTS = 2
export const IBKR_MAX_GENERATION_RETRIES = 3
const IBKR_RETRY_DELAYS_MS = [1_500, 3_000, 5_000] as const
const SCHWAB_TX_LOOKBACK_DAYS = 60
const SCHWAB_TOKEN_EXPIRY_BUFFER_MS = 60_000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const ALLOWED_DROP_FOLDER_EXTENSIONS = new Set(['.csv', '.ofx', '.qfx'])
const SAFE_SCHWAB_HASH_PATTERN = /^[A-Za-z0-9._~-]{1,256}$/

// ---------------------------------------------------------------------------
// Error Types
// ---------------------------------------------------------------------------

export type BrokerSyncErrorCode =
  | 'VALIDATION_ERROR'
  | 'SAFE_STORAGE_UNAVAILABLE'
  | 'SSRF_BLOCKED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_PREVIEW_TOKEN'
  | 'BROKER_API_ERROR'
  | 'BROKER_NOT_CONFIGURED'
  | 'UNSUPPORTED_PROVIDER_API'
  | 'PROXY_UNREACHABLE'
  | 'IO_ERROR'

export class BrokerSyncError extends Error {
  public readonly code: BrokerSyncErrorCode

  constructor(code: BrokerSyncErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'BrokerSyncError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

// ---------------------------------------------------------------------------
// Injectable Interfaces & Internal Storage Types
// ---------------------------------------------------------------------------

export interface BrokerFetchResponseLike {
  ok: boolean
  status: number
  headers?: { get: (name: string) => string | null } | Headers
  body?: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | null
  text: () => Promise<string>
  arrayBuffer?: () => Promise<ArrayBuffer>
}

export type BrokerFetchFn = (
  url: string,
  init: {
    method: 'GET' | 'POST'
    headers?: Record<string, string>
    body?: string
    redirect: 'manual'
    signal?: AbortSignal
  }
) => Promise<BrokerFetchResponseLike>

export interface BrokerSyncServiceOptions {
  securityDir: string
  safeStorage?: SafeStorageLike | null
  session?: ElectronSessionLike | null
  fetchImpl?: BrokerFetchFn
  initialProxyConfig?: ProxyConfig
  nowProvider?: () => Date
  sleepImpl?: (ms: number) => Promise<void>
  requestTimeoutMs?: number
  idGenerator?: () => string
  firstradeWatchDebounceMs?: number
}

export type SchwabOAuthListenerMode =
  | 'http_loopback'
  | 'https_loopback_self_signed'
  | 'manual_https_paste_fallback'

export interface SchwabOAuthCallbackCapture {
  code: string
  state: string
  callbackUrl: string
  capturedAt: string
  captureSource: 'loopback_listener' | 'manual_paste'
}

export interface EphemeralLoopbackTlsCredentials {
  key: string
  cert: string
  fingerprint256: string
  validFrom: string
  validTo: string
  subjectAltNames: readonly ['IP:127.0.0.1', 'DNS:localhost']
}

export interface BrokerSyncPreviewWithOptions extends BrokerSyncPreviewResult {
  optionPositions?: BrokerNormalizedOptionPosition[]
}

export interface StartSchwabOAuthCallbackListenerInput {
  redirectUri?: string
  expectedState?: string
  timeoutMs?: number
  onSchwabCallbackCaptured?: (event: SchwabOAuthCallbackCapture) => void
  /**
   * Optional local TLS key/cert PEM for `https://127.0.0.1:<port>/...` self-signed loopback capture.
   */
  tlsOptions?: {
    key: string | Buffer
    cert: string | Buffer
  }
  /**
   * When `true` (default for `https://127.0.0.1` / `https://localhost`), automatically generates
   * an ephemeral in-memory self-signed RSA 2048 X.509 v3 certificate if `tlsOptions` is omitted.
   * Set to `false` to explicitly stay in `manual_https_paste_fallback` mode.
   */
  autoGenerateTls?: boolean
  /**
   * Optional injectable credential generator override (for deterministic unit testing of fallback paths).
   */
  tlsGenerator?: () => {
    key: string | Buffer
    cert: string | Buffer
  }
}

export interface StartSchwabOAuthCallbackListenerResult {
  listening: boolean
  listenerMode: SchwabOAuthListenerMode
  bindHost: '127.0.0.1'
  port: number
  callbackUrl: string
  manualPasteFallbackAvailable: boolean
  notice: string
  startedAt: string
  expiresAt: string
  waitForCode: Promise<SchwabOAuthCallbackCapture>
}

export interface SchwabOAuthCallbackListenerStatus {
  active: boolean
  listening: boolean
  listenerMode: SchwabOAuthListenerMode | null
  bindHost: '127.0.0.1' | null
  port: number | null
  callbackUrl: string | null
  manualPasteFallbackAvailable: boolean
  notice: string | null
  startedAt: string | null
  expiresAt: string | null
}

export type FirstradeDropFolderExt = '.csv' | '.ofx' | '.qfx'

export interface FirstradeDropFolderEvent {
  provider: 'firstrade'
  fileName: string
  detectedAt: string
  fileSizeBytes: number
  fileExt: FirstradeDropFolderExt
}

export interface StartFirstradeWatcherOptions {
  debounceMs?: number
  folderPath?: string
}

export interface FirstradeWatcherStatus {
  watching: boolean
  folderPath: string | null
  debounceMs: number
  startedAt: string | null
  lastEventAt: string | null
  lastDetectedFileName: string | null
  eventsEmittedCount: number
  lastError: string | null
}

export interface BrokerSyncSessionContext {
  profile: ProfileId
  ledgerGeneration: number
  ledgerMutationRevision: number
}

interface PersistedBrokerProviderConfig {
  targetAccountId: string | null
  ibkrQueryId: string | null
  ibkrFlexTokenEncBase64: string | null
  schwabAccountHash: string | null
  schwabTokenExpiresAt: string | null
  schwabClientIdEncBase64: string | null
  schwabClientSecretEncBase64: string | null
  schwabRefreshTokenEncBase64: string | null
  schwabAccessTokenEncBase64: string | null
  firstradeDropFolderPath: string | null
  lastSyncedAt: string | null
  lastSyncSummary: string | null
}

interface PersistedBrokerSyncConfigFile {
  version: number
  providers: Record<BrokerSyncProviderId, PersistedBrokerProviderConfig>
}

interface BoundBrokerPreview {
  token: string
  profile: ProfileId
  ledgerGeneration: number
  ledgerMutationRevision: number
  targetAccountId: string
  provider: BrokerSyncProviderId
  brokerAccountId: string | null
  snapshot: BrokerNormalizedSnapshot
  preview: BrokerSyncPreviewWithOptions
  expiresAtMs: number
}

interface ParsedSchwabCallbackListenerUri {
  protocol: 'http:' | 'https:'
  hostname: '127.0.0.1' | 'localhost'
  port: number
  pathname: string
  normalizedUrl: string
}

interface ActiveSchwabOAuthSession {
  listenerMode: SchwabOAuthListenerMode
  bindHost: '127.0.0.1'
  port: number
  pathname: string
  callbackUrl: string
  expectedState: string
  notice: string
  startedAt: string
  expiresAt: string
  server: http.Server | https.Server | null
  sockets: Set<net.Socket>
  timeoutTimer: ReturnType<typeof setTimeout> | null
  settled: boolean
  onCaptured?: (event: SchwabOAuthCallbackCapture) => void
  resolveWait: (capture: SchwabOAuthCallbackCapture) => void
  rejectWait: (err: Error) => void
}

interface ActiveFirstradeWatcherState {
  folderPath: string
  debounceMs: number
  startedAt: string
  lastEventAt: string | null
  lastDetectedFileName: string | null
  eventsEmittedCount: number
  lastError: string | null
  watcher: fs.FSWatcher
  pendingTimers: Map<string, ReturnType<typeof setTimeout>>
  seenFileSignatures: Map<string, string>
  onEvent: (event: FirstradeDropFolderEvent) => void
  closed: boolean
}

// ---------------------------------------------------------------------------
// Pure In-Memory Ephemeral Self-Signed Loopback TLS Certificate Generator
// (Zero External Dependencies, Pure Node `crypto`, RSA 2048 + X.509 v3)
// ---------------------------------------------------------------------------

function derEncodeLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length])
  }
  const bytes: number[] = []
  let remaining = length
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff)
    remaining = Math.floor(remaining / 256)
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derEncodeLength(content.length), content])
}

function derSequence(items: ReadonlyArray<Buffer>): Buffer {
  return derTlv(0x30, Buffer.concat(items))
}

function derSet(items: ReadonlyArray<Buffer>): Buffer {
  return derTlv(0x31, Buffer.concat(items))
}

function derInteger(raw: Buffer): Buffer {
  let offset = 0
  while (offset < raw.length - 1 && raw[offset] === 0x00 && (raw[offset + 1] & 0x80) === 0) {
    offset += 1
  }
  const trimmed = raw.subarray(offset)
  const needsPositivePad = trimmed.length === 0 || (trimmed[0] & 0x80) !== 0
  const body = needsPositivePad ? Buffer.concat([Buffer.from([0x00]), trimmed]) : trimmed
  return derTlv(0x02, body)
}

function derBitString(bytes: Buffer, unusedBits = 0): Buffer {
  return derTlv(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]))
}

function derOctetString(bytes: Buffer): Buffer {
  return derTlv(0x04, bytes)
}

function derNull(): Buffer {
  return Buffer.from([0x05, 0x00])
}

function derOid(oid: string): Buffer {
  const arcs = oid.split('.').map((part) => Number.parseInt(part, 10))
  const out: number[] = [arcs[0] * 40 + arcs[1]]
  for (let i = 2; i < arcs.length; i += 1) {
    const arc = arcs[i]
    if (arc === 0) {
      out.push(0)
      continue
    }
    const stack: number[] = []
    let value = arc
    while (value > 0) {
      stack.push(value & 0x7f)
      value = Math.floor(value / 128)
    }
    for (let j = stack.length - 1; j >= 0; j -= 1) {
      out.push(j > 0 ? stack[j] | 0x80 : stack[j])
    }
  }
  return derTlv(0x06, Buffer.from(out))
}

function derUtf8String(value: string): Buffer {
  return derTlv(0x0c, Buffer.from(value, 'utf-8'))
}

function derContextExplicit(tagNumber: number, content: Buffer): Buffer {
  return derTlv(0xa0 | tagNumber, content)
}

function derAsn1Time(date: Date): Buffer {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  const hours = String(date.getUTCHours()).padStart(2, '0')
  const minutes = String(date.getUTCMinutes()).padStart(2, '0')
  const seconds = String(date.getUTCSeconds()).padStart(2, '0')
  if (year >= 1950 && year <= 2049) {
    const yy = String(year % 100).padStart(2, '0')
    return derTlv(0x17, Buffer.from(`${yy}${month}${day}${hours}${minutes}${seconds}Z`, 'ascii'))
  }
  const yyyy = String(year).padStart(4, '0')
  return derTlv(0x18, Buffer.from(`${yyyy}${month}${day}${hours}${minutes}${seconds}Z`, 'ascii'))
}

function derExtension(oid: string, critical: boolean, extnValueDer: Buffer): Buffer {
  const fields: Buffer[] = [derOid(oid)]
  if (critical) {
    fields.push(Buffer.from([0x01, 0x01, 0xff])) // DER BOOLEAN TRUE
  }
  fields.push(derOctetString(extnValueDer))
  return derSequence(fields)
}

function derToPem(der: Buffer, label: string): string {
  const b64 = der.toString('base64')
  const lines: string[] = []
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64))
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

/**
 * Generates an ephemeral, strictly in-memory RSA 2048 keypair and self-signed X.509 v3
 * certificate for local Schwab loopback OAuth (`CN=127.0.0.1`, SAN `IP:127.0.0.1` + `DNS:localhost`,
 * 24-hour validity). NEVER writes private keys or certificates to disk.
 */
export function generateEphemeralLoopbackTlsCredentials(options?: {
  now?: Date
  validityHours?: number
}): EphemeralLoopbackTlsCredentials {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048
  })

  const rawNowMs = (options?.now ?? new Date()).getTime()
  const validFromMs = Math.floor(rawNowMs / 1000) * 1000
  const validityHours =
    typeof options?.validityHours === 'number' &&
    Number.isFinite(options.validityHours) &&
    options.validityHours > 0
      ? options.validityHours
      : 24
  const validFromDate = new Date(validFromMs)
  const validToDate = new Date(validFromMs + Math.round(validityHours * 3_600_000))

  // RFC 5280 positive random serial number (16 bytes, MSB cleared, guaranteed non-zero)
  const serialBytes = crypto.randomBytes(16)
  serialBytes[0] = (serialBytes[0] & 0x7f) || 0x01

  // sha256WithRSAEncryption (OID 1.2.840.113549.1.1.11) + NULL
  const sigAlgId = derSequence([derOid('1.2.840.113549.1.1.11'), derNull()])

  // Subject & Issuer: CN=127.0.0.1
  const nameDer = derSequence([
    derSet([derSequence([derOid('2.5.4.3'), derUtf8String(SCHWAB_OAUTH_BIND_HOST)])])
  ])

  // SubjectPublicKeyInfo directly from Node crypto SPKI DER export
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer

  // X.509 v3 Extensions: BasicConstraints (CA:FALSE), KeyUsage, ExtKeyUsage (serverAuth), SAN
  const basicConstraintsExt = derExtension('2.5.29.19', true, derSequence([]))
  // digitalSignature (bit 0 = 0x80) | keyEncipherment (bit 2 = 0x20) -> 0xa0, 5 unused trailing bits
  const keyUsageExt = derExtension('2.5.29.15', true, derBitString(Buffer.from([0xa0]), 5))
  const extKeyUsageExt = derExtension(
    '2.5.29.37',
    false,
    derSequence([derOid('1.3.6.1.5.5.7.3.1')])
  )
  const sanExt = derExtension(
    '2.5.29.17',
    false,
    derSequence([
      derTlv(0x87, Buffer.from([127, 0, 0, 1])), // iPAddress [7] IMPLICIT OCTET STRING
      derTlv(0x82, Buffer.from('localhost', 'ascii')) // dNSName [2] IMPLICIT IA5String
    ])
  )

  const tbsCertificate = derSequence([
    derContextExplicit(0, derInteger(Buffer.from([0x02]))), // v3
    derInteger(serialBytes),
    sigAlgId,
    nameDer, // issuer
    derSequence([derAsn1Time(validFromDate), derAsn1Time(validToDate)]),
    nameDer, // subject
    spkiDer,
    derContextExplicit(
      3,
      derSequence([basicConstraintsExt, keyUsageExt, extKeyUsageExt, sanExt])
    )
  ])

  const signature = crypto.sign('sha256', tbsCertificate, privateKey)
  const certDer = derSequence([tbsCertificate, sigAlgId, derBitString(signature, 0)])

  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const certPem = derToPem(certDer, 'CERTIFICATE')
  const sha256Hex = crypto.createHash('sha256').update(certDer).digest('hex').toUpperCase()
  const fingerprint256 = sha256Hex.match(/.{2}/g)!.join(':')

  return {
    key: keyPem,
    cert: certPem,
    fingerprint256,
    validFrom: validFromDate.toISOString(),
    validTo: validToDate.toISOString(),
    subjectAltNames: ['IP:127.0.0.1', 'DNS:localhost'] as const
  }
}

// ---------------------------------------------------------------------------
// Pure URL & Security Validators
// ---------------------------------------------------------------------------

function redactUrlForError(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return '[invalid-url]'
  }
}

/**
 * Validates that an outbound broker API URL strictly adheres to the HTTPS host allowlist:
 * - Scheme MUST be `https:`
 * - Embedded credentials (`user:pass@host`) are forbidden
 * - Custom/non-default ports are forbidden
 * - Hostname MUST exactly match an entry in `BROKER_SYNC_ALLOWED_HOSTS`
 */
export function validateBrokerApiUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    throw new BrokerSyncError('SSRF_BLOCKED', 'Broker API URL cannot be empty')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new BrokerSyncError('SSRF_BLOCKED', 'Invalid broker API URL')
  }

  if (parsed.protocol !== 'https:') {
    throw new BrokerSyncError(
      'SSRF_BLOCKED',
      `Only HTTPS broker API URLs are permitted, got "${parsed.protocol}"`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new BrokerSyncError('SSRF_BLOCKED', 'Embedded credentials in broker API URLs are forbidden')
  }

  // WHATWG URL leaves `port` empty for default HTTPS port 443 and non-empty for any custom port.
  if (parsed.port !== '') {
    throw new BrokerSyncError(
      'SSRF_BLOCKED',
      `Custom port "${parsed.port}" is forbidden for broker API URLs`
    )
  }

  const hostname = parsed.hostname.toLowerCase()
  if (!BROKER_SYNC_ALLOWED_HOSTS.has(hostname)) {
    throw new BrokerSyncError(
      'SSRF_BLOCKED',
      `Host "${hostname}" is not in the broker sync HTTPS allowlist`
    )
  }

  return parsed
}

/**
 * Validates Charles Schwab OAuth 2.0 loopback redirect URI:
 * - Must be `https://127.0.0.1...` or `https://localhost...`
 * - Embedded credentials are forbidden
 */
export function validateSchwabRedirectUri(rawRedirectUri: string): string {
  const trimmed = rawRedirectUri.trim()
  if (trimmed.length === 0) {
    throw new BrokerSyncError('VALIDATION_ERROR', 'Schwab OAuth2 redirectUri cannot be empty')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new BrokerSyncError('VALIDATION_ERROR', 'Schwab OAuth2 redirectUri must be a valid URL')
  }

  if (parsed.protocol !== 'https:') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth2 redirectUri must use https:// (loopback HTTPS only)'
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth2 redirectUri must not contain embedded credentials'
    )
  }

  const host = parsed.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      `Schwab OAuth2 redirectUri host "${host}" rejected; only 127.0.0.1 or localhost is permitted`
    )
  }

  return parsed.toString()
}

/**
 * Validates a redirectUri intended for the local Schwab loopback OAuth callback listener:
 * - Scheme MUST be `http:` or `https:`
 * - Hostname MUST strictly be `127.0.0.1` or `localhost` (NEVER `0.0.0.0` or external hosts)
 * - Embedded credentials, query strings, and fragments are forbidden
 * - Explicit loopback port MUST be `0` (ephemeral, for tests) or `1024..65535`
 */
export function validateSchwabCallbackListenerRedirectUri(
  rawRedirectUri: string
): ParsedSchwabCallbackListenerUri {
  const trimmed = rawRedirectUri.trim()
  if (trimmed.length === 0) {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback listener redirectUri cannot be empty'
    )
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback listener redirectUri must be a valid URL'
    )
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      `Schwab OAuth callback listener redirectUri must use http:// or https://, got "${parsed.protocol}"`
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback listener redirectUri must not contain embedded credentials'
    )
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback listener redirectUri must not include query parameters or fragments'
    )
  }

  const host = parsed.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      `Schwab OAuth callback listener host "${host}" rejected; strictly 127.0.0.1 or localhost loopback is permitted (0.0.0.0 and external hosts are forbidden)`
    )
  }

  if (parsed.port === '') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback listener redirectUri must specify an explicit loopback port (0 or 1024..65535)'
    )
  }

  const port = Number.parseInt(parsed.port, 10)
  if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      `Schwab OAuth callback listener port "${parsed.port}" is invalid; expected 0 (ephemeral) or 1024..65535`
    )
  }

  const pathname = parsed.pathname && parsed.pathname.length > 0 ? parsed.pathname : '/callback'
  return {
    protocol: parsed.protocol,
    hostname: host,
    port,
    pathname,
    normalizedUrl: `${parsed.protocol}//${host}:${port}${pathname}`
  }
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8')
  const bufB = Buffer.from(b, 'utf-8')
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA)
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

/**
 * Parses and validates a manually pasted Charles Schwab OAuth callback URL
 * (primary fallback when Schwab enforces `https://127.0.0.1:8182/callback`).
 * Validates loopback host, constant-time CSRF `state` match, and bounded `code`.
 */
export function parseSchwabOAuthCallbackUrl(
  rawCallbackUrl: string,
  expectedState: string,
  capturedAt = new Date().toISOString()
): SchwabOAuthCallbackCapture {
  const normalizedExpectedState = expectedState.trim()
  if (normalizedExpectedState.length === 0) {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Expected OAuth state token cannot be empty when validating Schwab callback URL'
    )
  }

  const trimmed = rawCallbackUrl.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_SCHWAB_CALLBACK_URL_LENGTH) {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Pasted Schwab OAuth callback URL is empty or exceeds maximum allowed length'
    )
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Pasted Schwab OAuth callback URL is not a valid URL'
    )
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Pasted Schwab OAuth callback URL must use http:// or https://'
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Pasted Schwab OAuth callback URL must not contain embedded credentials'
    )
  }

  const host = parsed.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      `Pasted Schwab OAuth callback URL host "${host}" rejected; expected loopback 127.0.0.1 or localhost`
    )
  }

  const providedState = parsed.searchParams.get('state') ?? ''
  if (providedState.length === 0 || !constantTimeStringEqual(providedState, normalizedExpectedState)) {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback state verification failed (missing or mismatched CSRF state token)'
    )
  }

  const oauthError = (parsed.searchParams.get('error') ?? '').trim()
  if (oauthError.length > 0) {
    const safeErrorCode = oauthError.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'oauth_error'
    throw new BrokerSyncError(
      'BROKER_API_ERROR',
      `Charles Schwab OAuth authorization returned error "${safeErrorCode}"`
    )
  }

  const code = (parsed.searchParams.get('code') ?? '').trim()
  if (
    code.length === 0 ||
    code.length > MAX_SCHWAB_AUTH_CODE_LENGTH ||
    CONTROL_CHAR_PATTERN.test(code)
  ) {
    throw new BrokerSyncError(
      'VALIDATION_ERROR',
      'Schwab OAuth callback URL is missing a valid authorization code'
    )
  }

  return {
    code,
    state: providedState,
    callbackUrl: `${parsed.origin}${parsed.pathname}`,
    capturedAt,
    captureSource: 'manual_paste'
  }
}

function renderSchwabOAuthHtmlPage(params: {
  ok: boolean
  titleEn: string
  titleZh: string
  bodyEn: string
  bodyZh: string
}): string {
  const accent = params.ok ? '#15803d' : '#b91c1c'
  const badgeText = params.ok ? 'AUTHORIZED / 授权已接收' : 'REJECTED / 校验未通过'
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Gildstep — ${params.titleEn} / ${params.titleZh}</title>
  <style>
    body { margin: 0; padding: 32px 16px; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
    .card { max-width: 520px; margin: 48px auto; background: #ffffff; border: 1px solid #e2e8f0; border-top: 3px solid ${accent}; border-radius: 6px; padding: 28px; }
    .badge { display: inline-block; font-size: 11px; font-weight: 600; letter-spacing: 0.06em; color: ${accent}; border: 1px solid ${accent}; padding: 3px 8px; border-radius: 4px; margin-bottom: 14px; }
    h1 { font-size: 18px; margin: 0 0 6px; font-weight: 600; }
    h2 { font-size: 15px; margin: 0 0 16px; font-weight: 500; color: #334155; }
    p { font-size: 14px; line-height: 1.6; margin: 0 0 10px; color: #334155; }
    .foot { margin-top: 18px; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">${badgeText}</div>
    <h1>${params.titleEn}</h1>
    <h2>${params.titleZh}</h2>
    <p>${params.bodyEn}</p>
    <p>${params.bodyZh}</p>
    <div class="foot">Gildstep Local Loopback OAuth Listener (127.0.0.1)</div>
  </main>
</body>
</html>`
}

function isEligibleDropFolderFileName(fileName: string): FirstradeDropFolderExt | null {
  if (!fileName || fileName.length === 0) return null
  if (fileName.startsWith('.')) return null
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return null
  if (path.basename(fileName) !== fileName) return null
  const ext = path.extname(fileName).toLowerCase()
  if (!ALLOWED_DROP_FOLDER_EXTENSIONS.has(ext)) return null
  return ext as FirstradeDropFolderExt
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function createEmptyProviderConfig(): PersistedBrokerProviderConfig {
  return {
    targetAccountId: null,
    ibkrQueryId: null,
    ibkrFlexTokenEncBase64: null,
    schwabAccountHash: null,
    schwabTokenExpiresAt: null,
    schwabClientIdEncBase64: null,
    schwabClientSecretEncBase64: null,
    schwabRefreshTokenEncBase64: null,
    schwabAccessTokenEncBase64: null,
    firstradeDropFolderPath: null,
    lastSyncedAt: null,
    lastSyncSummary: null
  }
}

function normalizeNullableString(value: unknown, maxLen = 1024): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  return trimmed.slice(0, maxLen)
}

function sanitizePersistedProviderConfig(raw: unknown): PersistedBrokerProviderConfig {
  const defaults = createEmptyProviderConfig()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const obj = raw as Record<string, unknown>
  return {
    targetAccountId: normalizeNullableString(obj.targetAccountId, 128),
    ibkrQueryId: normalizeNullableString(obj.ibkrQueryId, 128),
    ibkrFlexTokenEncBase64: normalizeNullableString(obj.ibkrFlexTokenEncBase64, 16_384),
    schwabAccountHash: normalizeNullableString(obj.schwabAccountHash, 256),
    schwabTokenExpiresAt: normalizeNullableString(obj.schwabTokenExpiresAt, 64),
    schwabClientIdEncBase64: normalizeNullableString(obj.schwabClientIdEncBase64, 16_384),
    schwabClientSecretEncBase64: normalizeNullableString(obj.schwabClientSecretEncBase64, 16_384),
    schwabRefreshTokenEncBase64: normalizeNullableString(obj.schwabRefreshTokenEncBase64, 32_768),
    schwabAccessTokenEncBase64: normalizeNullableString(obj.schwabAccessTokenEncBase64, 32_768),
    firstradeDropFolderPath: normalizeNullableString(obj.firstradeDropFolderPath, 1024),
    lastSyncedAt: normalizeNullableString(obj.lastSyncedAt, 64),
    lastSyncSummary: normalizeNullableString(obj.lastSyncSummary, 512)
  }
}

function atomicWriteFileSync(targetPath: string, data: string): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.hf-broker-sync-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmpPath, data, 'utf-8')
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.rmSync(tmpPath, { force: true })
      }
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

function decodeXmlBasicEntities(value: string): string {
  if (!value.includes('&')) return value
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Linear-time, ReDoS-free XML leaf element text reader (case-insensitive tag match).
 */
function readXmlTagText(xml: string, tagName: string): string | null {
  const lower = xml.toLowerCase()
  const openToken = `<${tagName.toLowerCase()}`
  const closeToken = `</${tagName.toLowerCase()}>`

  let cursor = 0
  while (cursor < lower.length) {
    const startIdx = lower.indexOf(openToken, cursor)
    if (startIdx === -1) return null
    const afterNameIdx = startIdx + openToken.length
    const boundary = lower[afterNameIdx]
    if (boundary !== '>' && boundary !== ' ' && boundary !== '\t' && boundary !== '\r' && boundary !== '\n') {
      cursor = afterNameIdx
      continue
    }
    const openEnd = xml.indexOf('>', afterNameIdx)
    if (openEnd === -1) return null
    if (xml[openEnd - 1] === '/') {
      cursor = openEnd + 1
      continue
    }
    const closeIdx = lower.indexOf(closeToken, openEnd + 1)
    if (closeIdx === -1) return null
    return decodeXmlBasicEntities(xml.slice(openEnd + 1, closeIdx).trim())
  }
  return null
}

async function readBoundedResponseText(
  response: BrokerFetchResponseLike,
  maxBytes: number
): Promise<string> {
  const contentLength = response.headers?.get('content-length') ?? null
  if (contentLength !== null) {
    const declared = Number.parseInt(contentLength, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (response.body && 'cancel' in response.body && typeof response.body.cancel === 'function') {
        try {
          await response.body.cancel()
        } catch {
          // ignore stream cancel error
        }
      }
      throw new BrokerSyncError(
        'BROKER_API_ERROR',
        `Broker API response Content-Length (${declared}B) exceeds ${maxBytes}B limit`
      )
    }
  }

  if (
    response.body &&
    typeof (response.body as ReadableStream<Uint8Array>).getReader === 'function'
  ) {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel()
          throw new BrokerSyncError(
            'BROKER_API_ERROR',
            `Broker API response exceeded ${maxBytes}B stream limit`
          )
        }
        chunks.push(value)
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore
      }
    }
    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8').decode(merged)
  }

  const text = await response.text()
  if (Buffer.byteLength(text, 'utf-8') > maxBytes) {
    throw new BrokerSyncError(
      'BROKER_API_ERROR',
      `Broker API response exceeds ${maxBytes}B limit`
    )
  }
  return text
}

function inferAssetDefaultsForMarket(market: Market): {
  assetClass: AssetClass
  priceUnit: PriceUnit
} {
  switch (market) {
    case 'CN_A':
      return { assetClass: 'equity_cn', priceUnit: 'share' }
    case 'CN_ETF':
      return { assetClass: 'etf', priceUnit: 'share' }
    case 'CN_OTC_FUND':
      return { assetClass: 'mutual_fund', priceUnit: 'unit_nav' }
    case 'HK':
      return { assetClass: 'equity_hk', priceUnit: 'share' }
    case 'US':
      return { assetClass: 'equity_us', priceUnit: 'share' }
    case 'JP':
    case 'KR':
      return { assetClass: 'equity_global', priceUnit: 'share' }
    case 'GOLD_CN':
      return { assetClass: 'gold', priceUnit: 'gram' }
    case 'GOLD_INTL':
      return { assetClass: 'gold', priceUnit: 'oz' }
    case 'CRYPTO':
      return { assetClass: 'crypto', priceUnit: 'coin' }
    case 'CASH_FI':
      return { assetClass: 'fixed_income', priceUnit: 'share' }
    case 'NON_STANDARD':
    default:
      return { assetClass: 'other', priceUnit: 'share' }
  }
}

function txTypeCommitOrder(eventType: LedgerEventType): number {
  switch (eventType) {
    case 'DEPOSIT':
      return 0
    case 'OPENING_POSITION':
    case 'LEGACY_MATCHED':
    case 'TRANSFER_EXTERNAL':
      return 1
    case 'BUY':
      return 2
    case 'DRIP':
      return 3
    case 'DIVIDEND':
    case 'INTEREST':
      return 4
    case 'DIVIDEND_TAX_ADJUSTMENT':
      return 5
    case 'SELL':
      return 6
    case 'FEE':
      return 7
    case 'WITHDRAW':
      return 8
    default:
      return 9
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function extractSchwabAccountHashFromRecord(acct: Record<string, unknown>): string | null {
  const sec = asRecord(acct.securitiesAccount)
  const candidates = [
    acct.hashValue,
    acct.accountHash,
    sec?.hashValue,
    sec?.accountHash
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && SAFE_SCHWAB_HASH_PATTERN.test(c.trim())) {
      return c.trim()
    }
  }
  return null
}

function matchesSchwabAccountHash(acct: Record<string, unknown>, targetHash: string): boolean {
  const sec = asRecord(acct.securitiesAccount)
  return (
    acct.hashValue === targetHash ||
    acct.accountHash === targetHash ||
    sec?.hashValue === targetHash ||
    sec?.accountHash === targetHash ||
    sec?.accountNumber === targetHash
  )
}

// ---------------------------------------------------------------------------
// BrokerSyncService Implementation
// ---------------------------------------------------------------------------

export class BrokerSyncService {
  private readonly configPath: string
  private readonly safeStorage: SafeStorageLike | null
  private readonly session: ElectronSessionLike | null
  private readonly fetchImpl: BrokerFetchFn | null
  private readonly nowProvider: () => Date
  private readonly sleepImpl: (ms: number) => Promise<void>
  private readonly requestTimeoutMs: number
  private readonly idGenerator: () => string
  private readonly defaultFirstradeWatchDebounceMs: number
  private readonly previewTokens = new Map<string, BoundBrokerPreview>()
  private readonly activeControllers = new Set<AbortController>()
  private readonly schwabCallbackListeners = new Set<(event: SchwabOAuthCallbackCapture) => void>()
  private lastGeneratedSchwabAuth: { state: string; redirectUri: string } | null = null
  private schwabOAuthSession: ActiveSchwabOAuthSession | null = null
  private firstradeWatcher: ActiveFirstradeWatcherState | null = null
  private lastFirstradeWatcherError: string | null = null
  private schwabCredentialGeneration = 1

  constructor(options: BrokerSyncServiceOptions) {
    fs.mkdirSync(options.securityDir, { recursive: true })
    this.configPath = path.join(options.securityDir, BROKER_SYNC_CONFIG_FILENAME)
    this.safeStorage = options.safeStorage ?? null
    this.session = options.session ?? null
    this.fetchImpl = options.fetchImpl ?? null
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.sleepImpl =
      options.sleepImpl ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    this.requestTimeoutMs =
      typeof options.requestTimeoutMs === 'number' && options.requestTimeoutMs > 0
        ? options.requestTimeoutMs
        : DEFAULT_BROKER_REQUEST_TIMEOUT_MS
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
    this.defaultFirstradeWatchDebounceMs =
      typeof options.firstradeWatchDebounceMs === 'number' &&
      Number.isFinite(options.firstradeWatchDebounceMs) &&
      options.firstradeWatchDebounceMs >= 0 &&
      options.firstradeWatchDebounceMs <= MAX_FIRSTRADE_WATCH_DEBOUNCE_MS
        ? Math.floor(options.firstradeWatchDebounceMs)
        : DEFAULT_FIRSTRADE_WATCH_DEBOUNCE_MS

    if (options.initialProxyConfig && this.session) {
      void this.session
        .setProxy(toElectronProxyConfig(options.initialProxyConfig))
        .catch(() => undefined)
    }
  }

  public async updateProxyConfig(proxy: ProxyConfig): Promise<void> {
    if (!this.session) return
    try {
      const electronProxy = toElectronProxyConfig(proxy)
      await this.session.closeAllConnections()
      await this.session.setProxy(electronProxy)
    } catch (err) {
      throw new BrokerSyncError(
        'PROXY_UNREACHABLE',
        `Failed to update broker sync proxy configuration: ${err instanceof Error ? err.message : String(err)}`,
        err
      )
    }
  }

  public invalidatePreviews(): void {
    this.previewTokens.clear()
  }

  public getActivePreviewCount(): number {
    this.pruneExpiredPreviews(this.nowProvider().getTime())
    return this.previewTokens.size
  }

  public abortAllInFlight(): void {
    for (const ctrl of [...this.activeControllers]) {
      ctrl.abort()
    }
    this.activeControllers.clear()
    this.lastGeneratedSchwabAuth = null
    this.stopSchwabOAuthCallbackListener()
    this.stopFirstradeDropFolderWatcher()
  }

  public dispose(): void {
    this.abortAllInFlight()
    this.invalidatePreviews()
    this.schwabCallbackListeners.clear()
  }

  // -------------------------------------------------------------------------
  // Config & DPAPI SafeStorage Persistence
  // -------------------------------------------------------------------------

  private isSafeStorageAvailable(): boolean {
    return isSafeStorageAvailableSync(this.safeStorage)
  }

  private encryptSecretOrFailClosed(plainSecret: string): string {
    if (!this.isSafeStorageAvailable() || !this.safeStorage) {
      throw new BrokerSyncError(
        'SAFE_STORAGE_UNAVAILABLE',
        'OS DPAPI/Keychain safeStorage encryption is unavailable; refusing to persist broker secrets in plaintext'
      )
    }
    const encrypted = safeStorageEncryptSync(this.safeStorage, plainSecret)
    return encrypted.toString('base64')
  }

  private decryptSecret(encBase64: string | null, label: string): string | null {
    if (!encBase64) return null
    if (!this.isSafeStorageAvailable() || !this.safeStorage) {
      throw new BrokerSyncError(
        'SAFE_STORAGE_UNAVAILABLE',
        `OS safeStorage encryption is unavailable to decrypt ${label}`
      )
    }
    try {
      return safeStorageDecryptSync(this.safeStorage, Buffer.from(encBase64, 'base64'))
    } catch (err) {
      throw new BrokerSyncError(
        'SAFE_STORAGE_UNAVAILABLE',
        `Failed to decrypt ${label}; please re-save broker credentials`,
        err
      )
    }
  }

  private loadConfig(): PersistedBrokerSyncConfigFile {
    const empty: PersistedBrokerSyncConfigFile = {
      version: BROKER_SYNC_CONFIG_VERSION,
      providers: {
        ibkr: createEmptyProviderConfig(),
        schwab: createEmptyProviderConfig(),
        firstrade: createEmptyProviderConfig()
      }
    }

    if (!fs.existsSync(this.configPath)) {
      return empty
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as {
        providers?: Partial<Record<BrokerSyncProviderId, unknown>>
      }
      if (!raw || typeof raw !== 'object' || !raw.providers) {
        return empty
      }
      return {
        version: BROKER_SYNC_CONFIG_VERSION,
        providers: {
          ibkr: sanitizePersistedProviderConfig(raw.providers.ibkr),
          schwab: sanitizePersistedProviderConfig(raw.providers.schwab),
          firstrade: sanitizePersistedProviderConfig(raw.providers.firstrade)
        }
      }
    } catch {
      return empty
    }
  }

  private saveConfig(cfg: PersistedBrokerSyncConfigFile): void {
    atomicWriteFileSync(
      this.configPath,
      JSON.stringify({ ...cfg, version: BROKER_SYNC_CONFIG_VERSION }, null, 2)
    )
  }

  private toConnectionStatus(
    provider: BrokerSyncProviderId,
    p: PersistedBrokerProviderConfig
  ): BrokerSyncConnectionStatus {
    if (provider === 'ibkr') {
      const hasToken = Boolean(p.ibkrFlexTokenEncBase64)
      return {
        provider,
        configured: Boolean(hasToken && p.ibkrQueryId),
        supportsApiSync: true,
        targetAccountId: p.targetAccountId,
        hasTokenOrSecret: hasToken,
        ibkrQueryId: p.ibkrQueryId,
        schwabAccountHash: null,
        schwabTokenExpiresAt: null,
        firstradeDropFolderPath: null,
        lastSyncedAt: p.lastSyncedAt,
        lastSyncSummary: p.lastSyncSummary
      }
    }

    if (provider === 'schwab') {
      const hasSecret = Boolean(
        p.schwabClientIdEncBase64 ||
          p.schwabClientSecretEncBase64 ||
          p.schwabRefreshTokenEncBase64 ||
          p.schwabAccessTokenEncBase64
      )
      const configured = Boolean(
        p.schwabAccessTokenEncBase64 ||
          (p.schwabClientIdEncBase64 &&
            p.schwabClientSecretEncBase64 &&
            p.schwabRefreshTokenEncBase64)
      )
      return {
        provider,
        configured,
        supportsApiSync: true,
        targetAccountId: p.targetAccountId,
        hasTokenOrSecret: hasSecret,
        ibkrQueryId: null,
        schwabAccountHash: p.schwabAccountHash,
        schwabTokenExpiresAt: p.schwabTokenExpiresAt,
        firstradeDropFolderPath: null,
        lastSyncedAt: p.lastSyncedAt,
        lastSyncSummary: p.lastSyncSummary
      }
    }

    // Firstrade: zero official retail API, CSV/OFX import & drop-folder only
    return {
      provider: 'firstrade',
      configured: Boolean(p.firstradeDropFolderPath),
      supportsApiSync: false,
      targetAccountId: p.targetAccountId,
      hasTokenOrSecret: false,
      ibkrQueryId: null,
      schwabAccountHash: null,
      schwabTokenExpiresAt: null,
      firstradeDropFolderPath: p.firstradeDropFolderPath,
      lastSyncedAt: p.lastSyncedAt,
      lastSyncSummary: p.lastSyncSummary
    }
  }

  /**
   * Returns sanitized broker sync status across all 3 providers.
   * NEVER exposes raw tokens, client IDs, client secrets, or refresh tokens.
   */
  public getStatus(): BrokerSyncStatusSnapshot {
    const cfg = this.loadConfig()
    return {
      providers: BROKER_SYNC_PROVIDER_IDS.map((id) =>
        this.toConnectionStatus(id, cfg.providers[id])
      ),
      safeStorageAvailable: this.isSafeStorageAvailable()
    }
  }

  public updateConfig(input: UpdateBrokerSyncConfigInput): BrokerSyncStatusSnapshot {
    const provider = input.provider
    if (!BROKER_SYNC_PROVIDER_IDS.includes(provider)) {
      throw new BrokerSyncError('VALIDATION_ERROR', `Unsupported broker provider: ${String(provider)}`)
    }

    const cfg = this.loadConfig()
    const current = { ...cfg.providers[provider] }

    const ibkrToken =
      provider === 'ibkr' && typeof input.ibkrFlexToken === 'string'
        ? input.ibkrFlexToken.trim()
        : ''
    const schwabClientId =
      provider === 'schwab' && typeof input.schwabClientId === 'string'
        ? input.schwabClientId.trim()
        : ''
    const schwabClientSecret =
      provider === 'schwab' && typeof input.schwabClientSecret === 'string'
        ? input.schwabClientSecret.trim()
        : ''
    const schwabRefreshToken =
      provider === 'schwab' && typeof input.schwabRefreshToken === 'string'
        ? input.schwabRefreshToken.trim()
        : ''
    const schwabAccessToken =
      provider === 'schwab' && typeof input.schwabAccessToken === 'string'
        ? input.schwabAccessToken.trim()
        : ''

    // Validate encryption BEFORE mutating any config state (fail closed, zero plaintext fallback)
    const hasSecretsToEncrypt =
      ibkrToken.length > 0 ||
      schwabClientId.length > 0 ||
      schwabClientSecret.length > 0 ||
      schwabRefreshToken.length > 0 ||
      schwabAccessToken.length > 0

    if (hasSecretsToEncrypt && !this.isSafeStorageAvailable()) {
      throw new BrokerSyncError(
        'SAFE_STORAGE_UNAVAILABLE',
        'OS DPAPI/Keychain safeStorage encryption is unavailable; refusing to write plaintext broker secrets'
      )
    }

    if (input.clearSecrets === true) {
      if (provider === 'ibkr') {
        current.ibkrFlexTokenEncBase64 = null
      } else if (provider === 'schwab') {
        current.schwabClientIdEncBase64 = null
        current.schwabClientSecretEncBase64 = null
        current.schwabRefreshTokenEncBase64 = null
        current.schwabAccessTokenEncBase64 = null
        current.schwabTokenExpiresAt = null
      }
    }

    if (input.targetAccountId !== undefined) {
      current.targetAccountId = normalizeNullableString(input.targetAccountId, 128)
    }

    if (provider === 'ibkr') {
      if (input.ibkrQueryId !== undefined) {
        current.ibkrQueryId = normalizeNullableString(input.ibkrQueryId, 128)
      }
      if (ibkrToken.length > 0) {
        current.ibkrFlexTokenEncBase64 = this.encryptSecretOrFailClosed(ibkrToken)
      }
    } else if (provider === 'schwab') {
      if (input.schwabAccountHash !== undefined) {
        const normalizedHash = normalizeNullableString(input.schwabAccountHash, 256)
        if (normalizedHash !== null && !SAFE_SCHWAB_HASH_PATTERN.test(normalizedHash)) {
          throw new BrokerSyncError(
            'VALIDATION_ERROR',
            'Schwab account hash contains invalid characters'
          )
        }
        current.schwabAccountHash = normalizedHash
      }
      if (schwabClientId.length > 0) {
        current.schwabClientIdEncBase64 = this.encryptSecretOrFailClosed(schwabClientId)
      }
      if (schwabClientSecret.length > 0) {
        current.schwabClientSecretEncBase64 = this.encryptSecretOrFailClosed(schwabClientSecret)
      }
      if (schwabRefreshToken.length > 0) {
        current.schwabRefreshTokenEncBase64 = this.encryptSecretOrFailClosed(schwabRefreshToken)
      }
      if (schwabAccessToken.length > 0) {
        current.schwabAccessTokenEncBase64 = this.encryptSecretOrFailClosed(schwabAccessToken)
        current.schwabTokenExpiresAt = null
      }
    } else if (provider === 'firstrade') {
      if (input.firstradeDropFolderPath !== undefined) {
        current.firstradeDropFolderPath = normalizeNullableString(
          input.firstradeDropFolderPath,
          1024
        )
      }
    }

    cfg.providers[provider] = current
    this.saveConfig(cfg)

    if (
      provider === 'schwab' &&
      (input.clearSecrets === true ||
        schwabClientId.length > 0 ||
        schwabClientSecret.length > 0 ||
        schwabRefreshToken.length > 0 ||
        schwabAccessToken.length > 0 ||
        input.schwabAccountHash !== undefined)
    ) {
      this.schwabCredentialGeneration += 1
    }

    if (provider === 'firstrade' && input.firstradeDropFolderPath !== undefined) {
      const nextResolved = current.firstradeDropFolderPath
        ? path.resolve(current.firstradeDropFolderPath)
        : null
      if (this.firstradeWatcher && this.firstradeWatcher.folderPath !== nextResolved) {
        this.stopFirstradeDropFolderWatcher()
      }
    }

    return this.getStatus()
  }

  // -------------------------------------------------------------------------
  // Strict Allowlisted HTTPS Fetch (Manual Redirect Validation + Bounded Body)
  // -------------------------------------------------------------------------

  private async performAllowedFetch(
    rawUrl: string,
    init: {
      method: 'GET' | 'POST'
      headers?: Record<string, string>
      body?: string
      maxBytes?: number
      allowRedirects?: boolean
    }
  ): Promise<{ status: number; ok: boolean; text: string; finalUrl: string }> {
    const fetchFn: BrokerFetchFn =
      this.fetchImpl ??
      (this.session
        ? (u, opts) => this.session!.fetch(u, opts)
        : (u, opts) => globalThis.fetch(u, opts))

    let currentUrl = validateBrokerApiUrl(rawUrl)
    let currentHeaders: Record<string, string> = {
      'User-Agent': APP_USER_AGENT,
      ...(init.headers ?? {})
    }
    const maxBytes = init.maxBytes ?? MAX_BROKER_API_RESPONSE_BYTES
    const allowRedirects = init.allowRedirects ?? true

    for (let redirectCount = 0; redirectCount <= MAX_BROKER_REDIRECTS; redirectCount++) {
      const controller = new AbortController()
      this.activeControllers.add(controller)
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs)

      let response: BrokerFetchResponseLike
      try {
        response = await fetchFn(currentUrl.toString(), {
          method: init.method,
          headers: currentHeaders,
          ...(init.body !== undefined ? { body: init.body } : {}),
          redirect: 'manual',
          signal: controller.signal
        })
      } catch (err) {
        if (err instanceof BrokerSyncError) throw err
        const isAbort =
          err instanceof Error && (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'))
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          isAbort
            ? `Broker API request timed out or was cancelled (${redactUrlForError(currentUrl.toString())})`
            : `Broker API network request failed (${redactUrlForError(currentUrl.toString())})`,
          err
        )
      } finally {
        clearTimeout(timer)
        this.activeControllers.delete(controller)
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        if (!allowRedirects) {
          throw new BrokerSyncError(
            'SSRF_BLOCKED',
            `Unexpected HTTP ${response.status} redirect blocked on broker endpoint`
          )
        }
        const location = response.headers?.get('location') ?? response.headers?.get('Location') ?? null
        if (!location) {
          throw new BrokerSyncError(
            'BROKER_API_ERROR',
            `Broker API returned HTTP ${response.status} redirect without Location header`
          )
        }
        if (redirectCount >= MAX_BROKER_REDIRECTS) {
          throw new BrokerSyncError(
            'SSRF_BLOCKED',
            `Broker API exceeded maximum redirect hops (${MAX_BROKER_REDIRECTS})`
          )
        }
        let nextResolved: string
        try {
          nextResolved = new URL(location, currentUrl).toString()
        } catch {
          throw new BrokerSyncError('SSRF_BLOCKED', 'Broker API returned malformed redirect Location URL')
        }
        const validatedNext = validateBrokerApiUrl(nextResolved)
        // Strip Authorization header if host changes across redirect
        if (validatedNext.hostname.toLowerCase() !== currentUrl.hostname.toLowerCase()) {
          const stripped: Record<string, string> = {}
          for (const [k, v] of Object.entries(currentHeaders)) {
            if (k.toLowerCase() !== 'authorization') {
              stripped[k] = v
            }
          }
          currentHeaders = stripped
        }
        currentUrl = validatedNext
        continue
      }

      const text = await readBoundedResponseText(response, maxBytes)
      return {
        status: response.status,
        ok: response.ok,
        text,
        finalUrl: currentUrl.toString()
      }
    }

    throw new BrokerSyncError('SSRF_BLOCKED', 'Broker API redirect limit exceeded')
  }

  // -------------------------------------------------------------------------
  // IBKR Official Flex Web Service (2-Step SendRequest -> GetStatement)
  // -------------------------------------------------------------------------

  private loadReadableScopes(): BrokerReadableScopesConfig {
    const cfgPath = path.join(path.dirname(this.configPath), 'broker-live-config.json')
    if (!fs.existsSync(cfgPath)) return DEFAULT_BROKER_READABLE_SCOPES
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
        readableScopes?: Partial<BrokerReadableScopesConfig>
      }
      const rs = raw?.readableScopes
      if (!rs) return DEFAULT_BROKER_READABLE_SCOPES
      return {
        schwab: { ...DEFAULT_BROKER_READABLE_SCOPES.schwab, ...(rs.schwab ?? {}) },
        ibkrGateway: { ...DEFAULT_BROKER_READABLE_SCOPES.ibkrGateway, ...(rs.ibkrGateway ?? {}) },
        ibkrFlex: { ...DEFAULT_BROKER_READABLE_SCOPES.ibkrFlex, ...(rs.ibkrFlex ?? {}) }
      }
    } catch {
      return DEFAULT_BROKER_READABLE_SCOPES
    }
  }

  private async fetchIbkrFlexSnapshot(): Promise<BrokerNormalizedSnapshot> {
    const flexScopes = this.loadReadableScopes().ibkrFlex
    const anyFlexEnabled =
      flexScopes.openPositions ||
      flexScopes.trades ||
      flexScopes.cashTransactions ||
      flexScopes.corporateActions ||
      flexScopes.accountSummary
    if (!anyFlexEnabled) {
      return {
        provider: 'ibkr',
        sourceLabel: 'IBKR Flex Web Service',
        positions: [],
        optionPositions: [],
        transactions: [],
        cashBalances: [],
        warnings: ['IBKR Flex readable scopes are all disabled_by_user']
      }
    }

    const cfg = this.loadConfig().providers.ibkr
    const queryId = cfg.ibkrQueryId
    const flexToken = this.decryptSecret(cfg.ibkrFlexTokenEncBase64, 'IBKR Flex token')

    if (!flexToken || !queryId) {
      throw new BrokerSyncError(
        'BROKER_NOT_CONFIGURED',
        'IBKR Flex Web Service requires both a saved Flex Token and Flex Query ID'
      )
    }

    const sendUrl = new URL(IBKR_FLEX_SEND_REQUEST_URL)
    sendUrl.searchParams.set('t', flexToken)
    sendUrl.searchParams.set('q', queryId)
    sendUrl.searchParams.set('v', '3')

    const sendRes = await this.performAllowedFetch(sendUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/xml, text/xml' }
    })

    if (!sendRes.ok) {
      throw new BrokerSyncError(
        'BROKER_API_ERROR',
        `IBKR Flex SendRequest failed with HTTP ${sendRes.status}`
      )
    }

    const sendStatus = (readXmlTagText(sendRes.text, 'Status') ?? '').toLowerCase()
    if (sendStatus !== 'success') {
      const errCode = readXmlTagText(sendRes.text, 'ErrorCode') ?? 'unknown'
      const errMsg = readXmlTagText(sendRes.text, 'ErrorMessage') ?? 'SendRequest failed'
      throw new BrokerSyncError(
        'BROKER_API_ERROR',
        `IBKR Flex SendRequest rejected (code ${errCode}): ${errMsg}`
      )
    }

    const referenceCode = readXmlTagText(sendRes.text, 'ReferenceCode')
    if (!referenceCode) {
      throw new BrokerSyncError(
        'BROKER_API_ERROR',
        'IBKR Flex SendRequest succeeded but returned no ReferenceCode'
      )
    }

    // Validate optional <Url> from SendRequest against strict allowlist (prevents SSRF/token exfil)
    const returnedUrl = readXmlTagText(sendRes.text, 'Url')
    const statementBaseUrl = returnedUrl
      ? validateBrokerApiUrl(returnedUrl)
      : validateBrokerApiUrl(IBKR_FLEX_DEFAULT_GET_STATEMENT_URL)

    const getUrl = new URL(`${statementBaseUrl.origin}${statementBaseUrl.pathname}`)
    getUrl.searchParams.set('t', flexToken)
    getUrl.searchParams.set('q', referenceCode)
    getUrl.searchParams.set('v', '3')

    let lastErrorMessage = 'IBKR Flex GetStatement failed'
    for (let attempt = 0; attempt <= IBKR_MAX_GENERATION_RETRIES; attempt++) {
      const stmtRes = await this.performAllowedFetch(getUrl.toString(), {
        method: 'GET',
        headers: { Accept: 'application/xml, text/xml' }
      })

      if (!stmtRes.ok) {
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          `IBKR Flex GetStatement failed with HTTP ${stmtRes.status}`
        )
      }

      const errorCode = readXmlTagText(stmtRes.text, 'ErrorCode')
      const statusTag = (readXmlTagText(stmtRes.text, 'Status') ?? '').toLowerCase()

      if (errorCode === '1019') {
        lastErrorMessage =
          readXmlTagText(stmtRes.text, 'ErrorMessage') ??
          'Statement generation in progress (IBKR ErrorCode 1019)'
        if (attempt < IBKR_MAX_GENERATION_RETRIES) {
          const delayMs =
            IBKR_RETRY_DELAYS_MS[Math.min(attempt, IBKR_RETRY_DELAYS_MS.length - 1)]
          await this.sleepImpl(delayMs)
          continue
        }
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          `IBKR Flex statement still generating after ${IBKR_MAX_GENERATION_RETRIES} retries (code 1019): ${lastErrorMessage}`
        )
      }

      if (statusTag === 'fail' || (errorCode && errorCode !== '0')) {
        const errMsg = readXmlTagText(stmtRes.text, 'ErrorMessage') ?? 'GetStatement failed'
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          `IBKR Flex GetStatement rejected (code ${errorCode ?? 'unknown'}): ${errMsg}`
        )
      }

      return parseIbkrFlexXml(stmtRes.text, 'IBKR Flex Web Service', flexScopes)
    }

    throw new BrokerSyncError('BROKER_API_ERROR', lastErrorMessage)
  }

  // -------------------------------------------------------------------------
  // Charles Schwab Official Trader API (OAuth 2.0 Read-Only)
  // -------------------------------------------------------------------------

  public buildSchwabAuthUrl(input?: BuildSchwabAuthUrlInput): BuildSchwabAuthUrlResult {
    const redirectUri = validateSchwabRedirectUri(
      input?.redirectUri ?? DEFAULT_SCHWAB_REDIRECT_URI
    )

    const cfg = this.loadConfig().providers.schwab
    const clientId = this.decryptSecret(cfg.schwabClientIdEncBase64, 'Schwab Client ID')
    if (!clientId) {
      throw new BrokerSyncError(
        'BROKER_NOT_CONFIGURED',
        'Charles Schwab Client ID must be configured before generating an OAuth2 authorization URL'
      )
    }

    const state = crypto.randomBytes(16).toString('base64url')
    const url = new URL(SCHWAB_OAUTH_AUTHORIZE_URL)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)

    this.lastGeneratedSchwabAuth = { state, redirectUri }

    return {
      authUrl: url.toString(),
      redirectUri,
      state
    }
  }

  public onSchwabCallbackCaptured(
    listener: (event: SchwabOAuthCallbackCapture) => void
  ): () => void {
    this.schwabCallbackListeners.add(listener)
    return () => {
      this.schwabCallbackListeners.delete(listener)
    }
  }

  public getSchwabOAuthCallbackListenerStatus(): SchwabOAuthCallbackListenerStatus {
    const s = this.schwabOAuthSession
    if (!s || s.settled) {
      return {
        active: false,
        listening: false,
        listenerMode: null,
        bindHost: null,
        port: null,
        callbackUrl: null,
        manualPasteFallbackAvailable: true,
        notice: null,
        startedAt: null,
        expiresAt: null
      }
    }
    return {
      active: true,
      listening: s.server !== null && s.server.listening,
      listenerMode: s.listenerMode,
      bindHost: s.bindHost,
      port: s.port,
      callbackUrl: s.callbackUrl,
      manualPasteFallbackAvailable: true,
      notice: s.notice,
      startedAt: s.startedAt,
      expiresAt: s.expiresAt
    }
  }

  private emitSchwabCallbackCaptured(
    capture: SchwabOAuthCallbackCapture,
    perStartListener?: (event: SchwabOAuthCallbackCapture) => void
  ): void {
    if (perStartListener) {
      try {
        perStartListener(capture)
      } catch {
        // Never allow subscriber callback exceptions to crash main process
      }
    }
    for (const listener of [...this.schwabCallbackListeners]) {
      try {
        listener(capture)
      } catch {
        // Never allow subscriber callback exceptions to crash main process
      }
    }
  }

  private closeSchwabSessionServer(
    session: ActiveSchwabOAuthSession,
    forceDestroySockets: boolean
  ): void {
    if (session.timeoutTimer) {
      clearTimeout(session.timeoutTimer)
      session.timeoutTimer = null
    }
    const srv = session.server
    session.server = null
    if (!srv) return

    try {
      srv.close()
    } catch {
      // ignore close errors
    }

    if (forceDestroySockets) {
      try {
        if (typeof srv.closeAllConnections === 'function') {
          srv.closeAllConnections()
        }
      } catch {
        // ignore
      }
      for (const sock of [...session.sockets]) {
        try {
          sock.destroy()
        } catch {
          // ignore
        }
      }
      session.sockets.clear()
    } else {
      try {
        if (typeof srv.closeIdleConnections === 'function') {
          srv.closeIdleConnections()
        }
      } catch {
        // ignore
      }
      if (session.sockets.size > 0) {
        const graceTimer = setTimeout(() => {
          for (const sock of [...session.sockets]) {
            try {
              sock.destroy()
            } catch {
              // ignore
            }
          }
          session.sockets.clear()
        }, 50)
        graceTimer.unref?.()
      }
    }
  }

  public stopSchwabOAuthCallbackListener(): void {
    const existing = this.schwabOAuthSession
    if (!existing) return
    this.schwabOAuthSession = null

    const shouldReject = !existing.settled
    existing.settled = true
    this.closeSchwabSessionServer(existing, true)

    if (shouldReject) {
      existing.rejectWait(
        new BrokerSyncError(
          'BROKER_API_ERROR',
          'Charles Schwab OAuth callback listener was stopped before receiving a callback'
        )
      )
    }
  }

  /**
   * Manual callback URL paste fallback (primary fallback when Schwab enforces
   * `https://127.0.0.1:8182/callback` without a local trusted TLS certificate).
   * Validates CSRF `state` in constant time and resolves any active OAuth listener session.
   */
  public submitSchwabManualCallbackUrl(
    rawCallbackUrl: string,
    expectedStateOverride?: string
  ): SchwabOAuthCallbackCapture {
    const active = this.schwabOAuthSession && !this.schwabOAuthSession.settled
      ? this.schwabOAuthSession
      : null
    const expectedState =
      expectedStateOverride !== undefined
        ? expectedStateOverride
        : active?.expectedState ?? this.lastGeneratedSchwabAuth?.state ?? ''

    const capture = parseSchwabOAuthCallbackUrl(
      rawCallbackUrl,
      expectedState,
      this.nowProvider().toISOString()
    )

    this.lastGeneratedSchwabAuth = null

    if (active) {
      active.settled = true
      if (this.schwabOAuthSession === active) {
        this.schwabOAuthSession = null
      }
      this.closeSchwabSessionServer(active, true)
      this.emitSchwabCallbackCaptured(capture, active.onCaptured)
      active.resolveWait(capture)
    } else {
      this.emitSchwabCallbackCaptured(capture)
    }

    return capture
  }

  private sendSchwabOAuthHtml(
    res: http.ServerResponse,
    statusCode: number,
    html: string,
    onDone?: () => void
  ): void {
    res.writeHead(statusCode, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      Connection: 'close'
    })
    if (onDone) {
      let called = false
      const finishOnce = (): void => {
        if (called) return
        called = true
        onDone()
      }
      res.once('close', finishOnce)
      res.end(html, finishOnce)
    } else {
      res.end(html)
    }
  }

  private handleSchwabCallbackHttpRequest(
    session: ActiveSchwabOAuthSession,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void {
    if (session.settled) {
      this.sendSchwabOAuthHtml(
        res,
        410,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Callback Listener Closed',
          titleZh: '回调监听已结束',
          bodyEn: 'This local OAuth callback session has already completed or closed.',
          bodyZh: '本次本地 OAuth 回调会话已完成或关闭，请返回星阶桌面端。'
        })
      )
      return
    }

    // Strict Host header validation prevents DNS rebinding attacks
    const hostHeader = (req.headers.host ?? '').trim().toLowerCase()
    const validHosts = new Set([`127.0.0.1:${session.port}`, `localhost:${session.port}`])
    if (!validHosts.has(hostHeader)) {
      this.sendSchwabOAuthHtml(
        res,
        403,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Forbidden Host Header',
          titleZh: '主机头校验未通过',
          bodyEn: 'Only local 127.0.0.1 loopback callback requests are accepted.',
          bodyZh: '仅允许本机 127.0.0.1 回环地址发起回调请求。'
        })
      )
      return
    }

    if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
      this.sendSchwabOAuthHtml(
        res,
        405,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Method Not Allowed',
          titleZh: '不支持的请求方法',
          bodyEn: 'OAuth callback endpoint accepts GET requests only.',
          bodyZh: 'OAuth 回调端点仅支持 GET 请求。'
        })
      )
      return
    }

    const rawReqUrl = req.url ?? '/'
    if (rawReqUrl.length > MAX_SCHWAB_CALLBACK_URL_LENGTH) {
      this.sendSchwabOAuthHtml(
        res,
        400,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Callback URL Too Long',
          titleZh: '回调地址超出长度限制',
          bodyEn: 'The OAuth callback request exceeded maximum allowed URL length.',
          bodyZh: 'OAuth 回调请求超出允许的最大长度限制。'
        })
      )
      return
    }

    let parsedReqUrl: URL
    try {
      parsedReqUrl = new URL(rawReqUrl, `http://127.0.0.1:${session.port}`)
    } catch {
      this.sendSchwabOAuthHtml(
        res,
        400,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Malformed Callback Request',
          titleZh: '回调请求格式无效',
          bodyEn: 'The callback URL could not be parsed.',
          bodyZh: '无法解析回调请求地址。'
        })
      )
      return
    }

    // Ignore browser auxiliary requests like /favicon.ico without closing the listener
    if (parsedReqUrl.pathname !== session.pathname) {
      this.sendSchwabOAuthHtml(
        res,
        404,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Callback Path Not Found',
          titleZh: '未找到回调路径',
          bodyEn: 'This path does not match the configured OAuth callback path.',
          bodyZh: '当前路径与配置的 OAuth 回调路径不匹配。'
        })
      )
      return
    }

    // 1. Validate exact CSRF state match FIRST (constant-time)
    const providedState = parsedReqUrl.searchParams.get('state') ?? ''
    if (
      providedState.length === 0 ||
      !constantTimeStringEqual(providedState, session.expectedState)
    ) {
      this.sendSchwabOAuthHtml(
        res,
        400,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'State Verification Failed (CSRF Protection)',
          titleZh: '状态令牌校验失败（CSRF 保护）',
          bodyEn:
            'The OAuth state token is missing or does not match the active Gildstep authorization session. Please restart authorization from Gildstep.',
          bodyZh:
            '回调缺少 state 参数或与当前星阶授权会话不匹配，请求已被拒绝。请返回星阶重新发起授权。'
        })
      )
      return
    }

    // 2. Check for explicit OAuth error returned with matching state
    const oauthError = (parsedReqUrl.searchParams.get('error') ?? '').trim()
    if (oauthError.length > 0) {
      const safeErrorCode = oauthError.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'oauth_error'
      session.settled = true
      if (this.schwabOAuthSession === session) {
        this.schwabOAuthSession = null
      }
      this.lastGeneratedSchwabAuth = null
      if (session.timeoutTimer) {
        clearTimeout(session.timeoutTimer)
        session.timeoutTimer = null
      }
      try {
        session.server?.close()
      } catch {
        // ignore
      }
      this.sendSchwabOAuthHtml(
        res,
        400,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Authorization Denied or Failed',
          titleZh: '授权未获批准或失败',
          bodyEn:
            'Charles Schwab returned an authorization error. You may close this tab and retry in Gildstep.',
          bodyZh: 'Charles Schwab 返回了授权错误，您可以关闭此页面并在星阶桌面端重试。'
        }),
        () => {
          this.closeSchwabSessionServer(session, false)
          session.rejectWait(
            new BrokerSyncError(
              'BROKER_API_ERROR',
              `Charles Schwab OAuth authorization failed (${safeErrorCode})`
            )
          )
        }
      )
      return
    }

    // 3. Validate non-empty bounded authorization code
    const code = (parsedReqUrl.searchParams.get('code') ?? '').trim()
    if (
      code.length === 0 ||
      code.length > MAX_SCHWAB_AUTH_CODE_LENGTH ||
      CONTROL_CHAR_PATTERN.test(code)
    ) {
      this.sendSchwabOAuthHtml(
        res,
        400,
        renderSchwabOAuthHtmlPage({
          ok: false,
          titleEn: 'Missing Authorization Code',
          titleZh: '缺少授权码',
          bodyEn:
            'The callback matched the state token but did not include a valid authorization code.',
          bodyZh: '状态校验已通过，但回调地址缺少有效的授权码（code）。'
        })
      )
      return
    }

    // 4. Valid single-shot capture: latch immediately, stop accepting new connections, return 200 HTML
    session.settled = true
    if (this.schwabOAuthSession === session) {
      this.schwabOAuthSession = null
    }
    this.lastGeneratedSchwabAuth = null
    if (session.timeoutTimer) {
      clearTimeout(session.timeoutTimer)
      session.timeoutTimer = null
    }
    try {
      session.server?.close()
    } catch {
      // ignore
    }

    const capture: SchwabOAuthCallbackCapture = {
      code,
      state: providedState,
      callbackUrl: session.callbackUrl,
      capturedAt: this.nowProvider().toISOString(),
      captureSource: 'loopback_listener'
    }

    this.sendSchwabOAuthHtml(
      res,
      200,
      renderSchwabOAuthHtmlPage({
        ok: true,
        titleEn: 'Charles Schwab Authorization Captured',
        titleZh: 'Charles Schwab 授权码已接收',
        bodyEn:
          'Gildstep has safely captured the OAuth callback on 127.0.0.1 and closed this local listener. You may close this browser tab and return to Gildstep.',
        bodyZh:
          '星阶 Gildstep 已通过本机回环地址（127.0.0.1）安全接收授权回调并自动关闭临时监听。您现在可以关闭此浏览器标签页并返回桌面端。'
      }),
      () => {
        this.closeSchwabSessionServer(session, false)
        this.emitSchwabCallbackCaptured(capture, session.onCaptured)
        session.resolveWait(capture)
      }
    )
  }

  /**
   * Starts a single-shot Charles Schwab local loopback OAuth callback listener bound STRICTLY
   * to `127.0.0.1` (NEVER `0.0.0.0`).
   * - `http://127.0.0.1:<port>/...` -> live `http_loopback` server bound strictly to `127.0.0.1`.
   * - `https://127.0.0.1:<port>/...` (or `https://localhost:<port>/...`) -> live `https_loopback_self_signed`
   *   server using caller `tlsOptions` OR an auto-generated ephemeral in-memory RSA 2048 X.509 v3 cert
   *   (when `autoGenerateTls !== false`).
   * - Gracefully falls back to `manual_https_paste_fallback` if `autoGenerateTls === false` or if
   *   ephemeral TLS generation / server bind fails, keeping CSRF state verification & manual paste active.
   */
  public async startSchwabOAuthCallbackListener(
    input?: StartSchwabOAuthCallbackListenerInput
  ): Promise<StartSchwabOAuthCallbackListenerResult> {
    const rawState =
      input?.expectedState !== undefined
        ? input.expectedState
        : this.lastGeneratedSchwabAuth?.state ?? ''
    const expectedState = rawState.trim()
    if (expectedState.length === 0) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        'Schwab OAuth callback listener requires a non-empty expectedState CSRF token'
      )
    }

    const rawRedirectUri =
      input?.redirectUri ?? this.lastGeneratedSchwabAuth?.redirectUri ?? DEFAULT_SCHWAB_REDIRECT_URI
    const parsedUri = validateSchwabCallbackListenerRedirectUri(rawRedirectUri)

    const timeoutMs =
      input?.timeoutMs !== undefined ? input.timeoutMs : DEFAULT_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS
    if (
      typeof timeoutMs !== 'number' ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs < MIN_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS ||
      timeoutMs > MAX_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS
    ) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        `Schwab OAuth callback listener timeoutMs must be between ${MIN_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS} and ${MAX_SCHWAB_OAUTH_CALLBACK_TIMEOUT_MS}`
      )
    }

    // Stop any previous active OAuth callback listener cleanly before starting a new one
    this.stopSchwabOAuthCallbackListener()

    const nowMs = this.nowProvider().getTime()
    const startedAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + timeoutMs).toISOString()

    let resolveWait!: (capture: SchwabOAuthCallbackCapture) => void
    let rejectWait!: (err: Error) => void
    const waitForCode = new Promise<SchwabOAuthCallbackCapture>((resolve, reject) => {
      resolveWait = resolve
      rejectWait = reject
    })
    // Prevent UnhandledPromiseRejection when IPC callers rely on `onSchwabCallbackCaptured` without awaiting `waitForCode`,
    // while keeping `waitForCode` itself rejected for callers/tests that explicitly await it.
    waitForCode.catch(() => undefined)

    const shouldUseHttpsLoopback =
      parsedUri.protocol === 'https:' &&
      (Boolean(input?.tlsOptions) || input?.autoGenerateTls !== false)

    const session: ActiveSchwabOAuthSession = {
      listenerMode:
        parsedUri.protocol === 'http:'
          ? 'http_loopback'
          : shouldUseHttpsLoopback
            ? 'https_loopback_self_signed'
            : 'manual_https_paste_fallback',
      bindHost: SCHWAB_OAUTH_BIND_HOST,
      port: parsedUri.port,
      pathname: parsedUri.pathname,
      callbackUrl: parsedUri.normalizedUrl,
      expectedState,
      notice: '',
      startedAt,
      expiresAt,
      server: null,
      sockets: new Set<net.Socket>(),
      timeoutTimer: null,
      settled: false,
      onCaptured: input?.onSchwabCallbackCaptured,
      resolveWait,
      rejectWait
    }

    if (session.listenerMode === 'manual_https_paste_fallback') {
      session.notice =
        `Charles Schwab requires an HTTPS loopback callback (${parsedUri.normalizedUrl}). ` +
        'No local TLS certificate was provided, so manual HTTPS callback URL paste fallback is active: ' +
        'after signing in, copy the redirected callback URL from your browser address bar and paste it into Gildstep.'
    } else {
      let server: http.Server | https.Server | null = null
      try {
        if (session.listenerMode === 'https_loopback_self_signed') {
          const resolvedTlsOptions =
            input?.tlsOptions ??
            (input?.tlsGenerator
              ? input.tlsGenerator()
              : generateEphemeralLoopbackTlsCredentials())
          server = https.createServer(
            {
              key: resolvedTlsOptions.key,
              cert: resolvedTlsOptions.cert
            },
            (req, res) => this.handleSchwabCallbackHttpRequest(session, req, res)
          )
        } else {
          server = http.createServer((req, res) =>
            this.handleSchwabCallbackHttpRequest(session, req, res)
          )
        }
      } catch (err) {
        if (parsedUri.protocol === 'https:') {
          // Graceful fallback to manual HTTPS paste if ephemeral/custom TLS cert/key fails initialization
          session.listenerMode = 'manual_https_paste_fallback'
          session.notice =
            `Local self-signed HTTPS listener could not initialize TLS (${err instanceof Error ? err.message : String(err)}); ` +
            'fell back cleanly to manual HTTPS callback URL paste mode.'
          server = null
        } else {
          throw new BrokerSyncError(
            'IO_ERROR',
            `Failed to create Schwab OAuth loopback listener: ${err instanceof Error ? err.message : String(err)}`,
            err
          )
        }
      }

      if (server) {
        const activeServer = server
        activeServer.keepAliveTimeout = 1_000
        activeServer.headersTimeout = 5_000
        activeServer.requestTimeout = 10_000
        activeServer.on('connection', (socket: net.Socket) => {
          session.sockets.add(socket)
          socket.once('close', () => {
            session.sockets.delete(socket)
          })
        })

        try {
          const boundAddress = await new Promise<net.AddressInfo>((resolve, reject) => {
            const onError = (err: Error): void => {
              activeServer.removeListener('listening', onListening)
              reject(err)
            }
            const onListening = (): void => {
              activeServer.removeListener('error', onError)
              const addr = activeServer.address()
              if (!addr || typeof addr !== 'object') {
                reject(new Error('Loopback server did not expose a valid socket address'))
                return
              }
              resolve(addr)
            }
            activeServer.once('error', onError)
            activeServer.once('listening', onListening)
            // Strictly bind ONLY to 127.0.0.1 (NEVER 0.0.0.0)
            activeServer.listen(parsedUri.port, SCHWAB_OAUTH_BIND_HOST)
          })

          if (boundAddress.address !== SCHWAB_OAUTH_BIND_HOST) {
            try {
              activeServer.close()
            } catch {
              // ignore
            }
            throw new BrokerSyncError(
              'SSRF_BLOCKED',
              `Schwab OAuth callback listener bound to unexpected host "${boundAddress.address}"; strictly 127.0.0.1 is required`
            )
          }

          session.server = activeServer
          session.port = boundAddress.port
          session.callbackUrl = `${parsedUri.protocol}//${SCHWAB_OAUTH_BIND_HOST}:${boundAddress.port}${parsedUri.pathname}`
          session.notice =
            session.listenerMode === 'https_loopback_self_signed'
              ? `Self-signed HTTPS loopback listener active on ${SCHWAB_OAUTH_BIND_HOST}:${boundAddress.port}. Manual callback URL paste remains available as primary fallback.`
              : `HTTP loopback listener active on ${SCHWAB_OAUTH_BIND_HOST}:${boundAddress.port}. Manual callback URL paste remains available as fallback.`

          // Prevent uncaught error events after initial listen
          activeServer.on('error', () => {
            if (!session.settled) {
              session.settled = true
              if (this.schwabOAuthSession === session) {
                this.schwabOAuthSession = null
              }
              this.closeSchwabSessionServer(session, true)
              session.rejectWait(
                new BrokerSyncError(
                  'IO_ERROR',
                  'Schwab OAuth loopback callback listener encountered a socket error'
                )
              )
            }
          })
        } catch (err) {
          for (const sock of [...session.sockets]) {
            try {
              sock.destroy()
            } catch {
              // ignore
            }
          }
          session.sockets.clear()
          if (err instanceof BrokerSyncError) throw err
          if (parsedUri.protocol === 'https:') {
            session.listenerMode = 'manual_https_paste_fallback'
            session.server = null
            session.notice =
              `Could not bind local HTTPS loopback listener on ${SCHWAB_OAUTH_BIND_HOST}:${parsedUri.port}; ` +
              'fell back cleanly to manual HTTPS callback URL paste mode.'
          } else {
            throw new BrokerSyncError(
              'IO_ERROR',
              `Failed to bind Schwab OAuth loopback listener on ${SCHWAB_OAUTH_BIND_HOST}:${parsedUri.port}: ${err instanceof Error ? err.message : String(err)}`,
              err
            )
          }
        }
      }
    }

    // Re-check in case another startSchwabOAuthCallbackListener raced during async listen
    if (this.schwabOAuthSession) {
      this.stopSchwabOAuthCallbackListener()
    }

    session.timeoutTimer = setTimeout(() => {
      if (session.settled) return
      session.settled = true
      if (this.schwabOAuthSession === session) {
        this.schwabOAuthSession = null
      }
      this.closeSchwabSessionServer(session, true)
      session.rejectWait(
        new BrokerSyncError(
          'BROKER_API_ERROR',
          `Charles Schwab OAuth callback listener timed out after ${timeoutMs}ms`
        )
      )
    }, timeoutMs)

    this.schwabOAuthSession = session

    return {
      listening: session.server !== null && session.server.listening,
      listenerMode: session.listenerMode,
      bindHost: session.bindHost,
      port: session.port,
      callbackUrl: session.callbackUrl,
      manualPasteFallbackAvailable: true,
      notice: session.notice,
      startedAt: session.startedAt,
      expiresAt: session.expiresAt,
      waitForCode
    }
  }

  private async refreshSchwabAccessToken(
    clientId: string,
    clientSecret: string,
    refreshToken: string,
    expectedGen?: number
  ): Promise<{ accessToken: string; expiresAt: string }> {
    const startGen = expectedGen ?? this.schwabCredentialGeneration
    if (this.schwabCredentialGeneration !== startGen) {
      throw new BrokerSyncError(
        'BROKER_NOT_CONFIGURED',
        'Charles Schwab credentials were cleared or modified before token refresh could start'
      )
    }
    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`, 'utf-8').toString('base64')
    const formBody = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken
    }).toString()

    const tokenRes = await this.performAllowedFetch(SCHWAB_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: formBody,
      maxBytes: MAX_BROKER_OAUTH_RESPONSE_BYTES,
      allowRedirects: false
    })

    if (!tokenRes.ok) {
      throw new BrokerSyncError(
        'BROKER_API_ERROR',
        `Charles Schwab OAuth token refresh failed with HTTP ${tokenRes.status}`
      )
    }

    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asRecord(JSON.parse(tokenRes.text))
    } catch {
      parsed = null
    }

    const newAccessToken =
      typeof parsed?.access_token === 'string' ? parsed.access_token.trim() : ''
    if (newAccessToken.length === 0) {
      throw new BrokerSyncError(
        'BROKER_API_ERROR',
        'Charles Schwab OAuth token refresh response missing access_token'
      )
    }

    const newRefreshToken =
      typeof parsed?.refresh_token === 'string' ? parsed.refresh_token.trim() : ''
    const rawExpiresIn =
      typeof parsed?.expires_in === 'number' && Number.isFinite(parsed.expires_in) && parsed.expires_in > 0
        ? parsed.expires_in
        : 1800
    const expiresAt = new Date(this.nowProvider().getTime() + rawExpiresIn * 1000).toISOString()

    // Reject persisting delayed tokens if Schwab credentials were cleared or replaced mid-refresh
    if (this.schwabCredentialGeneration !== startGen) {
      throw new BrokerSyncError(
        'BROKER_NOT_CONFIGURED',
        'Charles Schwab credentials were cleared or modified while token refresh was in flight; discarded stale tokens'
      )
    }

    // Persist rotated tokens encrypted via DPAPI safeStorage (fail closed if unavailable)
    const fullCfg = this.loadConfig()
    const schwabCfg = { ...fullCfg.providers.schwab }
    schwabCfg.schwabAccessTokenEncBase64 = this.encryptSecretOrFailClosed(newAccessToken)
    if (newRefreshToken.length > 0) {
      schwabCfg.schwabRefreshTokenEncBase64 = this.encryptSecretOrFailClosed(newRefreshToken)
    }
    schwabCfg.schwabTokenExpiresAt = expiresAt
    fullCfg.providers.schwab = schwabCfg
    this.saveConfig(fullCfg)

    return { accessToken: newAccessToken, expiresAt }
  }

  /**
   * Monotonic credential generation counter incremented whenever Schwab credentials or
   * accountHash are cleared or updated. Used to fence delayed token refreshes and 401 retries.
   */
  public getSchwabCredentialGeneration(): number {
    return this.schwabCredentialGeneration
  }

  /**
   * Internal main-process-only helper returning the saved Charles Schwab account hash (if any).
   * NEVER exposed to IPC, renderer, or MCP.
   */
  public getSchwabAccountHash(): string | null {
    const cfg = this.loadConfig().providers.schwab
    const hash = cfg.schwabAccountHash?.trim() ?? ''
    return hash.length > 0 ? hash : null
  }

  /**
   * Internal main-process-only helper returning a valid Charles Schwab OAuth 2.0 access token,
   * transparently refreshing and persisting rotated DPAPI-encrypted tokens when expired or forced.
   * NEVER exposed to IPC, renderer, or MCP.
   */
  public async getValidSchwabAccessToken(options?: {
    forceRefresh?: boolean
  }): Promise<{
    accessToken: string
    expiresAt: string | null
    accountHash: string | null
  }> {
    const startedGen = this.schwabCredentialGeneration
    const cfg = this.loadConfig().providers.schwab
    const clientId = this.decryptSecret(cfg.schwabClientIdEncBase64, 'Schwab Client ID')
    const clientSecret = this.decryptSecret(cfg.schwabClientSecretEncBase64, 'Schwab Client Secret')
    const refreshToken = this.decryptSecret(cfg.schwabRefreshTokenEncBase64, 'Schwab Refresh Token')
    const accessToken = this.decryptSecret(cfg.schwabAccessTokenEncBase64, 'Schwab Access Token')

    const nowMs = this.nowProvider().getTime()
    const expiresMs = cfg.schwabTokenExpiresAt ? Date.parse(cfg.schwabTokenExpiresAt) : Number.NaN
    const isExpired =
      Number.isFinite(expiresMs) && expiresMs <= nowMs + SCHWAB_TOKEN_EXPIRY_BUFFER_MS
    const canRefresh = Boolean(clientId && clientSecret && refreshToken)

    if (!accessToken || isExpired || options?.forceRefresh) {
      if (!canRefresh) {
        throw new BrokerSyncError(
          'BROKER_NOT_CONFIGURED',
          'Charles Schwab live API requires a valid Access Token or configured Client ID, Client Secret, and Refresh Token'
        )
      }
      const refreshed = await this.refreshSchwabAccessToken(
        clientId!,
        clientSecret!,
        refreshToken!,
        startedGen
      )
      return {
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt,
        accountHash: cfg.schwabAccountHash ?? null
      }
    }

    return {
      accessToken,
      expiresAt: cfg.schwabTokenExpiresAt ?? null,
      accountHash: cfg.schwabAccountHash ?? null
    }
  }

  private async fetchSchwabApiSnapshot(): Promise<BrokerNormalizedSnapshot> {
    const schwabScopes = this.loadReadableScopes().schwab
    if (
      !schwabScopes.accountsAndBalances &&
      !schwabScopes.positions &&
      !schwabScopes.transactions
    ) {
      return {
        provider: 'schwab',
        sourceLabel: 'Charles Schwab Official API',
        positions: [],
        optionPositions: [],
        transactions: [],
        cashBalances: [],
        warnings: ['Charles Schwab readable sync scopes are disabled_by_user'],
        calibrationEligible: false
      }
    }

    // Capture credential generation BEFORE reading secrets and propagate across ALL async boundaries
    const startedGen = this.schwabCredentialGeneration
    const assertSchwabGenUnchanged = () => {
      if (this.schwabCredentialGeneration !== startedGen) {
        throw new BrokerSyncError(
          'BROKER_NOT_CONFIGURED',
          'Charles Schwab credentials were cleared or modified while sync request was in flight'
        )
      }
    }

    const cfg = this.loadConfig().providers.schwab
    const clientId = this.decryptSecret(cfg.schwabClientIdEncBase64, 'Schwab Client ID')
    const clientSecret = this.decryptSecret(cfg.schwabClientSecretEncBase64, 'Schwab Client Secret')
    const refreshToken = this.decryptSecret(cfg.schwabRefreshTokenEncBase64, 'Schwab Refresh Token')
    let accessToken = this.decryptSecret(cfg.schwabAccessTokenEncBase64, 'Schwab Access Token')

    const nowMs = this.nowProvider().getTime()
    const expiresMs = cfg.schwabTokenExpiresAt ? Date.parse(cfg.schwabTokenExpiresAt) : Number.NaN
    const isExpired = Number.isFinite(expiresMs) && expiresMs <= nowMs + SCHWAB_TOKEN_EXPIRY_BUFFER_MS
    const canRefresh = Boolean(clientId && clientSecret && refreshToken)

    let refreshedThisCall = false
    if (!accessToken || isExpired) {
      if (!canRefresh) {
        throw new BrokerSyncError(
          'BROKER_NOT_CONFIGURED',
          'Charles Schwab API sync requires a valid Access Token or configured Client ID, Client Secret, and Refresh Token'
        )
      }
      const refreshed = await this.refreshSchwabAccessToken(
        clientId!,
        clientSecret!,
        refreshToken!,
        startedGen
      )
      assertSchwabGenUnchanged()
      accessToken = refreshed.accessToken
      refreshedThisCall = true
    }

    // Resolve accountNumber -> hashValue mapping FIRST when available
    const numberToHash = new Map<string, string>()
    const knownAccountHashes = new Set<string>()
    try {
      assertSchwabGenUnchanged()
      const numRes = await this.performAllowedFetch(SCHWAB_TRADER_ACCOUNT_NUMBERS_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      })
      assertSchwabGenUnchanged()
      if (numRes.ok && numRes.text.trim().length > 0) {
        const parsedNums = JSON.parse(numRes.text) as unknown
        if (Array.isArray(parsedNums)) {
          for (const item of parsedNums) {
            const rec = asRecord(item)
            const acctNum = typeof rec?.accountNumber === 'string' ? rec.accountNumber.trim() : ''
            const hashVal = typeof rec?.hashValue === 'string' ? rec.hashValue.trim() : ''
            if (acctNum && hashVal && SAFE_SCHWAB_HASH_PATTERN.test(hashVal)) {
              numberToHash.set(acctNum, hashVal)
              knownAccountHashes.add(hashVal)
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof BrokerSyncError && err.code === 'BROKER_NOT_CONFIGURED') {
        throw err
      }
      // Non-fatal if endpoint unavailable in mock/older payload; strict matching below still enforces exactness
    }

    const resolveRecordHash = (acct: Record<string, unknown>): string | null => {
      const direct = extractSchwabAccountHashFromRecord(acct)
      if (direct) return direct
      const sec = asRecord(acct.securitiesAccount)
      const acctNum = typeof sec?.accountNumber === 'string' ? sec.accountNumber.trim() : ''
      if (acctNum && numberToHash.has(acctNum)) {
        return numberToHash.get(acctNum) ?? null
      }
      return null
    }

    const configuredHash = cfg.schwabAccountHash?.trim() || null
    let accountHash: string | null = configuredHash
    let filteredAccounts: Record<string, unknown>[] = []
    const needAccountsFetch = schwabScopes.accountsAndBalances || schwabScopes.positions

    if (needAccountsFetch) {
      assertSchwabGenUnchanged()
      const accountsUrl = schwabScopes.positions
        ? SCHWAB_TRADER_ACCOUNTS_URL
        : SCHWAB_TRADER_ACCOUNTS_NO_POSITIONS_URL

      let accountsRes = await this.performAllowedFetch(accountsUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      })
      assertSchwabGenUnchanged()

      // If an un-expired/manual access token was rejected with 401 and refresh credentials exist, refresh once
      if (accountsRes.status === 401 && !refreshedThisCall && canRefresh) {
        assertSchwabGenUnchanged()
        const refreshed = await this.refreshSchwabAccessToken(
          clientId!,
          clientSecret!,
          refreshToken!,
          startedGen
        )
        assertSchwabGenUnchanged()
        accessToken = refreshed.accessToken
        accountsRes = await this.performAllowedFetch(accountsUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json'
          }
        })
        assertSchwabGenUnchanged()
      }

      if (!accountsRes.ok) {
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          `Charles Schwab accounts fetch failed with HTTP ${accountsRes.status}`
        )
      }

      let rawAccountsPayload: unknown
      try {
        rawAccountsPayload = JSON.parse(accountsRes.text)
      } catch (err) {
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          'Charles Schwab accounts endpoint returned invalid JSON',
          err
        )
      }

      const rawAccountsList = Array.isArray(rawAccountsPayload)
        ? rawAccountsPayload
        : rawAccountsPayload && typeof rawAccountsPayload === 'object'
          ? [rawAccountsPayload]
          : []

      const accountObjects = rawAccountsList
        .map(asRecord)
        .filter((item): item is Record<string, unknown> => item !== null)

      if (configuredHash) {
        const matched = accountObjects.filter((acct) => {
          const resolved = resolveRecordHash(acct)
          if (resolved !== null) {
            return resolved === configuredHash
          }
          return matchesSchwabAccountHash(acct, configuredHash)
        })
        if (matched.length !== 1) {
          throw new BrokerSyncError(
            'VALIDATION_ERROR',
            `BROKER_ACCOUNT_UNMATCHED: Configured Charles Schwab account hash matched ${matched.length} of ${accountObjects.length} returned account(s); refusing to mix cross-account data`
          )
        }
        filteredAccounts = matched
        accountHash = resolveRecordHash(matched[0]) ?? configuredHash
      } else {
        if (accountObjects.length !== 1) {
          throw new BrokerSyncError(
            'VALIDATION_ERROR',
            `BROKER_ACCOUNT_UNMATCHED: Charles Schwab returned ${accountObjects.length} account(s) with no configured account hash; configure an exact Schwab Account Hash before syncing`
          )
        }
        filteredAccounts = accountObjects
        accountHash = resolveRecordHash(accountObjects[0])
      }
    } else if (configuredHash && knownAccountHashes.size > 0 && !knownAccountHashes.has(configuredHash)) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        'BROKER_ACCOUNT_UNMATCHED: Configured Charles Schwab account hash was not found in /trader/v1/accounts/accountNumbers'
      )
    }

    const extraWarnings: string[] = []
    let transactionsPayload: unknown[] = []

    if (accountHash && schwabScopes.transactions) {
      assertSchwabGenUnchanged()
      if (!SAFE_SCHWAB_HASH_PATTERN.test(accountHash)) {
        throw new BrokerSyncError(
          'VALIDATION_ERROR',
          'Charles Schwab account hash contains invalid characters'
        )
      }
      const endDate = new Date(nowMs).toISOString()
      const startDate = new Date(nowMs - SCHWAB_TX_LOOKBACK_DAYS * 86_400_000).toISOString()
      const txUrl = new URL(
        `https://api.schwabapi.com/trader/v1/accounts/${encodeURIComponent(accountHash)}/transactions`
      )
      txUrl.searchParams.set('startDate', startDate)
      txUrl.searchParams.set('endDate', endDate)

      const txRes = await this.performAllowedFetch(txUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      })
      assertSchwabGenUnchanged()

      if (!txRes.ok) {
        throw new BrokerSyncError(
          'BROKER_API_ERROR',
          `Charles Schwab transactions fetch failed with HTTP ${txRes.status}`
        )
      }

      const trimmedTx = txRes.text.trim()
      if (trimmedTx.length > 0) {
        let parsedTx: unknown
        try {
          parsedTx = JSON.parse(trimmedTx)
        } catch (err) {
          throw new BrokerSyncError(
            'BROKER_API_ERROR',
            'Charles Schwab transactions endpoint returned invalid JSON',
            err
          )
        }
        if (Array.isArray(parsedTx)) {
          transactionsPayload = parsedTx
        }
      }
    } else if (!schwabScopes.transactions) {
      extraWarnings.push('Charles Schwab transactions scope disabled_by_user')
    } else {
      extraWarnings.push(
        'Schwab account hash is not configured; fetched positions and cash balances only (configure Account Hash to sync transactions)'
      )
    }

    const snapshot = parseSchwabExport(
      JSON.stringify({
        accounts: filteredAccounts,
        transactions: transactionsPayload
      }),
      'Charles Schwab Trader API'
    )

    if (!schwabScopes.accountsAndBalances) {
      snapshot.cashBalances = []
      extraWarnings.push('Charles Schwab accountsAndBalances scope disabled_by_user')
    }
    if (!schwabScopes.positions) {
      snapshot.positions = []
      snapshot.optionPositions = []
      extraWarnings.push('Charles Schwab positions scope disabled_by_user')
    }

    if (accountHash) {
      snapshot.brokerAccountIds = [accountHash]
      snapshot.transactions = snapshot.transactions.map((tx) => ({
        ...tx,
        brokerAccountId: tx.brokerAccountId || accountHash
      }))
      snapshot.positions = snapshot.positions.map((pos) => ({
        ...pos,
        brokerAccountId: pos.brokerAccountId || accountHash
      }))
      snapshot.cashBalances = snapshot.cashBalances.map((cb) => ({
        ...cb,
        brokerAccountId: cb.brokerAccountId || accountHash
      }))
    } else {
      snapshot.brokerAccountIds = []
    }

    // Require ALL FOUR conditions for cash calibration eligibility:
    // (a) both accountsAndBalances && positions scopes enabled,
    // (b) exact 1 matched account,
    // (c) explicit `Array.isArray(secAcct.positions)` present,
    // (d) authoritative `currentBalances` cash field (`cashBalance` or `totalCash` ONLY —
    //     NEVER `cashAvailableForTrading` / `buyingPower` / `availableFunds` or `initialBalances`!)
    //     and NO conflict between `cashBalance` and `totalCash`.
    const matchedAcct = filteredAccounts.length === 1 ? filteredAccounts[0] : null
    const matchedSecAcct = matchedAcct
      ? (asRecord(matchedAcct.securitiesAccount) ?? matchedAcct)
      : null
    const hasExplicitPositionsArray = Boolean(
      matchedSecAcct && Array.isArray(matchedSecAcct.positions)
    )
    const currentBalancesRec = asRecord(matchedSecAcct?.currentBalances)
    const rawCashBalance =
      typeof currentBalancesRec?.cashBalance === 'number' &&
      Number.isFinite(currentBalancesRec.cashBalance)
        ? currentBalancesRec.cashBalance
        : null
    const rawTotalCash =
      typeof currentBalancesRec?.totalCash === 'number' &&
      Number.isFinite(currentBalancesRec.totalCash)
        ? currentBalancesRec.totalCash
        : null
    const hasConflictingAuthoritativeCash =
      rawCashBalance !== null &&
      rawTotalCash !== null &&
      Math.abs(rawCashBalance - rawTotalCash) > 0.005
    if (hasConflictingAuthoritativeCash) {
      extraWarnings.push(
        'Charles Schwab currentBalances reported conflicting cashBalance and totalCash; cash calibration disabled'
      )
    }
    const hasVerifiedCurrentCashBalance =
      (rawCashBalance !== null || rawTotalCash !== null) && !hasConflictingAuthoritativeCash

    // Combine centralized parser validation with API scope & exact single-account checks
    snapshot.calibrationEligible =
      snapshot.calibrationEligible === true &&
      schwabScopes.accountsAndBalances &&
      schwabScopes.positions &&
      filteredAccounts.length === 1 &&
      hasExplicitPositionsArray &&
      hasVerifiedCurrentCashBalance

    if (extraWarnings.length > 0) {
      snapshot.warnings.push(...extraWarnings)
    }
    return snapshot
  }

  // -------------------------------------------------------------------------
  // Firstrade Drop-Folder Scanner (Symlink-Safe, <= 10 MiB Regular Files)
  // -------------------------------------------------------------------------

  private scanFirstradeDropFolder(): BrokerNormalizedSnapshot {
    const cfg = this.loadConfig().providers.firstrade
    const folderPath = cfg.firstradeDropFolderPath
    if (!folderPath) {
      throw new BrokerSyncError(
        'BROKER_NOT_CONFIGURED',
        'Firstrade export drop folder is not configured; pick an export folder or import a CSV/OFX file directly'
      )
    }

    const resolvedDir = path.resolve(folderPath)
    let dirStat: fs.Stats
    try {
      dirStat = fs.lstatSync(resolvedDir)
    } catch (err) {
      throw new BrokerSyncError(
        'NOT_FOUND',
        `Firstrade drop folder does not exist or is inaccessible: ${resolvedDir}`,
        err
      )
    }

    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        'Firstrade drop folder must be a regular local directory (symlinks are rejected)'
      )
    }

    const entries = fs.readdirSync(resolvedDir)
    const candidates: Array<{ name: string; fullPath: string; mtimeMs: number }> = []

    for (const entryName of entries) {
      const ext = path.extname(entryName).toLowerCase()
      if (!ALLOWED_DROP_FOLDER_EXTENSIONS.has(ext)) continue

      const fullPath = path.join(resolvedDir, entryName)
      let st: fs.Stats
      try {
        st = fs.lstatSync(fullPath)
      } catch {
        continue
      }

      // Strictly skip symlinks, directories, empty files, and files > 10 MiB
      if (st.isSymbolicLink() || !st.isFile()) continue
      if (st.size <= 0 || st.size > MAX_BROKER_IMPORT_BYTES) continue

      candidates.push({
        name: entryName,
        fullPath,
        mtimeMs: st.mtimeMs
      })
    }

    if (candidates.length === 0) {
      throw new BrokerSyncError(
        'NOT_FOUND',
        'No eligible .csv, .ofx, or .qfx export file (<= 10 MiB) found in the Firstrade drop folder'
      )
    }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
    const latest = candidates[0]

    // Re-check lstat and size before reading to narrow TOCTOU window
    const finalStat = fs.lstatSync(latest.fullPath)
    if (finalStat.isSymbolicLink() || !finalStat.isFile() || finalStat.size > MAX_BROKER_IMPORT_BYTES) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        `Selected Firstrade export file "${latest.name}" failed safety validation`
      )
    }

    const rawBytes = fs.readFileSync(latest.fullPath)
    if (rawBytes.byteLength > MAX_BROKER_IMPORT_BYTES) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        `Firstrade export file "${latest.name}" exceeds 10 MiB limit`
      )
    }

    const text = rawBytes.toString('utf-8').replace(/^\uFEFF/, '')
    return parseFirstradeExport(text, latest.name)
  }

  // -------------------------------------------------------------------------
  // Firstrade Drop-Folder Real-Time Watcher (Native fs.watch + Debounce)
  // -------------------------------------------------------------------------

  private validateFirstradeDropFolderDir(rawFolderPath: string): string {
    const resolvedDir = path.resolve(rawFolderPath)
    let dirStat: fs.Stats
    try {
      dirStat = fs.lstatSync(resolvedDir)
    } catch (err) {
      throw new BrokerSyncError(
        'NOT_FOUND',
        `Firstrade drop folder does not exist or is inaccessible: ${resolvedDir}`,
        err
      )
    }

    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        'Firstrade drop folder must be a regular local directory (symlinks are rejected)'
      )
    }

    try {
      fs.accessSync(resolvedDir, fs.constants.R_OK)
      fs.readdirSync(resolvedDir)
    } catch (err) {
      throw new BrokerSyncError(
        'IO_ERROR',
        `Firstrade drop folder is not readable: ${resolvedDir}`,
        err
      )
    }

    return resolvedDir
  }

  private rememberFirstradeSignature(
    state: ActiveFirstradeWatcherState,
    fileName: string,
    signature: string
  ): void {
    if (state.seenFileSignatures.has(fileName)) {
      state.seenFileSignatures.delete(fileName)
    } else if (state.seenFileSignatures.size >= MAX_FIRSTRADE_SEEN_SIGNATURES) {
      const oldestKey = state.seenFileSignatures.keys().next().value
      if (oldestKey) {
        state.seenFileSignatures.delete(oldestKey)
      }
    }
    state.seenFileSignatures.set(fileName, signature)
  }

  private seedFirstradeExistingSignatures(state: ActiveFirstradeWatcherState): void {
    let entries: string[]
    try {
      entries = fs.readdirSync(state.folderPath)
    } catch {
      return
    }
    for (const fileName of entries) {
      if (!isEligibleDropFolderFileName(fileName)) continue
      const fullPath = path.join(state.folderPath, fileName)
      try {
        const st = fs.lstatSync(fullPath)
        if (st.isSymbolicLink() || !st.isFile()) continue
        if (st.size <= 0 || st.size > MAX_BROKER_IMPORT_BYTES) continue
        this.rememberFirstradeSignature(state, fileName, `${Math.round(st.mtimeMs)}:${st.size}`)
      } catch {
        // ignore transient entry error
      }
    }
  }

  private inspectFirstradeCandidateFile(
    state: ActiveFirstradeWatcherState,
    fileName: string
  ): void {
    if (state.closed || this.firstradeWatcher !== state) return

    const fileExt = isEligibleDropFolderFileName(fileName)
    if (!fileExt) return

    // Re-check watched directory is still a regular non-symlink directory
    try {
      const dirStat = fs.lstatSync(state.folderPath)
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        state.lastError = 'Firstrade drop folder is no longer a valid non-symlink directory'
        this.lastFirstradeWatcherError = state.lastError
        this.stopFirstradeDropFolderWatcher()
        return
      }
    } catch {
      state.lastError = 'Firstrade drop folder became inaccessible'
      this.lastFirstradeWatcherError = state.lastError
      this.stopFirstradeDropFolderWatcher()
      return
    }

    const fullPath = path.join(state.folderPath, fileName)
    if (path.dirname(fullPath) !== state.folderPath) return

    let st: fs.Stats
    try {
      st = fs.lstatSync(fullPath)
    } catch (err) {
      // If file was deleted/moved away, forget its signature so re-dropping the same name later emits cleanly
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code === 'ENOENT') {
        state.seenFileSignatures.delete(fileName)
      }
      return
    }

    // Strictly reject symlinks, directories, empty placeholder files, and files > 10 MiB
    if (st.isSymbolicLink() || !st.isFile()) return
    if (st.size <= 0 || st.size > MAX_BROKER_IMPORT_BYTES) return

    // Deduplicate identical (filename, mtimeMs, size) events (rounded ms matches Node st.mtime & avoids NTFS sub-ms jitter)
    const signature = `${Math.round(st.mtimeMs)}:${st.size}`
    if (state.seenFileSignatures.get(fileName) === signature) {
      return
    }
    this.rememberFirstradeSignature(state, fileName, signature)

    const detectedAt = this.nowProvider().toISOString()
    state.lastEventAt = detectedAt
    state.lastDetectedFileName = fileName
    state.eventsEmittedCount += 1

    const event: FirstradeDropFolderEvent = {
      provider: 'firstrade',
      fileName,
      detectedAt,
      fileSizeBytes: st.size,
      fileExt
    }

    try {
      state.onEvent(event)
    } catch {
      // Never allow consumer callback exceptions to crash the watcher loop
    }
  }

  private rescanFirstradeDropFolderForEvents(state: ActiveFirstradeWatcherState): void {
    if (state.closed || this.firstradeWatcher !== state) return
    let entries: string[]
    try {
      entries = fs.readdirSync(state.folderPath)
    } catch {
      return
    }
    const presentSet = new Set(entries)
    for (const trackedName of [...state.seenFileSignatures.keys()]) {
      if (!presentSet.has(trackedName)) {
        state.seenFileSignatures.delete(trackedName)
      }
    }
    for (const fileName of entries) {
      if (isEligibleDropFolderFileName(fileName)) {
        this.inspectFirstradeCandidateFile(state, fileName)
      }
    }
  }

  public startFirstradeDropFolderWatcher(
    onEvent: (event: FirstradeDropFolderEvent) => void,
    options?: StartFirstradeWatcherOptions
  ): FirstradeWatcherStatus {
    const configuredFolder =
      options?.folderPath !== undefined
        ? normalizeNullableString(options.folderPath, 1024)
        : this.loadConfig().providers.firstrade.firstradeDropFolderPath

    if (!configuredFolder) {
      throw new BrokerSyncError(
        'BROKER_NOT_CONFIGURED',
        'Firstrade export drop folder is not configured; configure a local folder before starting the watcher'
      )
    }

    const debounceMs =
      options?.debounceMs !== undefined ? options.debounceMs : this.defaultFirstradeWatchDebounceMs
    if (
      typeof debounceMs !== 'number' ||
      !Number.isFinite(debounceMs) ||
      debounceMs < 0 ||
      debounceMs > MAX_FIRSTRADE_WATCH_DEBOUNCE_MS
    ) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        `Firstrade watcher debounceMs must be between 0 and ${MAX_FIRSTRADE_WATCH_DEBOUNCE_MS}`
      )
    }

    const resolvedDir = this.validateFirstradeDropFolderDir(configuredFolder)

    // Cleanly stop any previously active watcher before opening a new handle
    this.stopFirstradeDropFolderWatcher()
    this.lastFirstradeWatcherError = null

    const startedAt = this.nowProvider().toISOString()
    const effectiveDebounceMs = Math.floor(debounceMs)

    let state!: ActiveFirstradeWatcherState
    let watcher: fs.FSWatcher
    try {
      watcher = fs.watch(resolvedDir, { persistent: false }, (_eventType, rawFilename) => {
        if (!state || state.closed || this.firstradeWatcher !== state) return

        const candidateName = typeof rawFilename === 'string' ? rawFilename : ''

        if (candidateName.length === 0) {
          // Some OS events omit filename; schedule a single debounced directory rescan
          const rescanKey = '__RESCAN__'
          const existingTimer = state.pendingTimers.get(rescanKey)
          if (existingTimer) clearTimeout(existingTimer)
          const timer = setTimeout(() => {
            state.pendingTimers.delete(rescanKey)
            this.rescanFirstradeDropFolderForEvents(state)
          }, effectiveDebounceMs)
          state.pendingTimers.set(rescanKey, timer)
          return
        }

        if (!isEligibleDropFolderFileName(candidateName)) {
          return
        }

        const existingTimer = state.pendingTimers.get(candidateName)
        if (existingTimer) {
          clearTimeout(existingTimer)
        }
        const timer = setTimeout(() => {
          state.pendingTimers.delete(candidateName)
          this.inspectFirstradeCandidateFile(state, candidateName)
        }, effectiveDebounceMs)
        state.pendingTimers.set(candidateName, timer)
      })
    } catch (err) {
      const msg = `Failed to watch Firstrade drop folder: ${err instanceof Error ? err.message : String(err)}`
      this.lastFirstradeWatcherError = msg
      throw new BrokerSyncError('IO_ERROR', msg, err)
    }

    state = {
      folderPath: resolvedDir,
      debounceMs: effectiveDebounceMs,
      startedAt,
      lastEventAt: null,
      lastDetectedFileName: null,
      eventsEmittedCount: 0,
      lastError: null,
      watcher,
      pendingTimers: new Map(),
      seenFileSignatures: new Map(),
      onEvent,
      closed: false
    }

    this.seedFirstradeExistingSignatures(state)

    watcher.on('error', (err) => {
      const msg = `Firstrade drop folder watcher error: ${err instanceof Error ? err.message : String(err)}`
      state.lastError = msg
      this.lastFirstradeWatcherError = msg
      if (this.firstradeWatcher === state) {
        this.stopFirstradeDropFolderWatcher()
      }
    })

    this.firstradeWatcher = state
    return this.getFirstradeWatcherStatus()
  }

  public stopFirstradeDropFolderWatcher(): void {
    const existing = this.firstradeWatcher
    if (!existing) return
    this.firstradeWatcher = null
    existing.closed = true

    for (const timer of existing.pendingTimers.values()) {
      clearTimeout(timer)
    }
    existing.pendingTimers.clear()
    existing.seenFileSignatures.clear()

    try {
      existing.watcher.close()
    } catch {
      // ignore watcher close error
    }
  }

  public getFirstradeWatcherStatus(): FirstradeWatcherStatus {
    const w = this.firstradeWatcher
    if (!w || w.closed) {
      return {
        watching: false,
        folderPath: this.loadConfig().providers.firstrade.firstradeDropFolderPath,
        debounceMs: this.defaultFirstradeWatchDebounceMs,
        startedAt: null,
        lastEventAt: null,
        lastDetectedFileName: null,
        eventsEmittedCount: 0,
        lastError: this.lastFirstradeWatcherError
      }
    }
    return {
      watching: true,
      folderPath: w.folderPath,
      debounceMs: w.debounceMs,
      startedAt: w.startedAt,
      lastEventAt: w.lastEventAt,
      lastDetectedFileName: w.lastDetectedFileName,
      eventsEmittedCount: w.eventsEmittedCount,
      lastError: w.lastError
    }
  }

  // -------------------------------------------------------------------------
  // Unified Reconciliation Preview & Bound Preview Token Management
  // -------------------------------------------------------------------------

  private pruneExpiredPreviews(nowMs: number): void {
    for (const [token, bound] of this.previewTokens.entries()) {
      if (bound.expiresAtMs <= nowMs) {
        this.previewTokens.delete(token)
      }
    }
  }

  private ensureBrokerIdAliasesTable(engine: SqliteEngine): void {
    engine.run(
      `CREATE TABLE IF NOT EXISTS broker_sync_id_aliases (
         institution_code TEXT NOT NULL,
         external_account_ref TEXT NOT NULL,
         alias_key TEXT NOT NULL,
         event_id TEXT NOT NULL,
         econ_key TEXT NOT NULL,
         PRIMARY KEY (institution_code, external_account_ref, alias_key)
       )`
    )
  }

  private collectTargetAccountDedupState(
    engine: SqliteEngine,
    targetAccountId: string,
    provider: BrokerSyncProviderId,
    canonicalExternalAccountRef: string
  ): {
    allFingerprints: Set<string>
    unlinkedFingerprints: Set<string>
    activeExternalTxIds: Set<string>
    authoritativeAliasMap: Map<string, ExistingBrokerAliasTarget>
  } {
    const allFingerprints = new Set<string>()
    const unlinkedFingerprints = new Set<string>()
    const activeExternalTxIds = new Set<string>()
    const authoritativeAliasMap = new Map<string, ExistingBrokerAliasTarget>()

    const activeExtRows = engine.all<{
      id: string
      event_type: LedgerEventType
      external_tx_id: string
    }>(
      `SELECT id, event_type, external_tx_id FROM ledger_events
       WHERE institution_code = ?
         AND external_account_ref IN (?, ?)
         AND external_tx_id IS NOT NULL
         AND TRIM(external_tx_id) != ''
         AND event_type != 'REVERSAL'
         AND id NOT IN (
           SELECT reverses_event_id FROM ledger_events
           WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
         )`,
      provider,
      canonicalExternalAccountRef,
      targetAccountId
    )
    const activeEventIds = new Set<string>()
    const eventEconKeyById = new Map<string, string>()
    const eventsWithNamespacedAliases = new Set<string>()
    const loadedAliasRows: Array<{
      alias_key: string
      event_id: string
      econ_key: string
      external_tx_id: string | null
    }> = []

    // Pre-load atomically persisted namespaced authoritative aliases for active (non-reversed) events
    // so events tracked by namespaced aliases (even if `external_tx_id` was NULL due to cross-namespace
    // raw-ID collision) are recognized as same-channel authoritative and never polluted with `raw:`.
    const hasAliasTable = engine.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'broker_sync_id_aliases'`
    )
    if (hasAliasTable && Number(hasAliasTable.cnt) > 0) {
      const aliasRows = engine.all<{
        alias_key: string
        event_id: string
        econ_key: string
        external_tx_id: string | null
      }>(
        `SELECT a.alias_key, a.event_id, a.econ_key, le.external_tx_id
         FROM broker_sync_id_aliases a
         JOIN ledger_events le ON le.id = a.event_id
         WHERE a.institution_code = ?
           AND a.external_account_ref IN (?, ?)
           AND le.event_type != 'REVERSAL'
           AND le.id NOT IN (
             SELECT reverses_event_id FROM ledger_events
             WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
           )`,
        provider,
        canonicalExternalAccountRef,
        targetAccountId
      )
      for (const ar of aliasRows) {
        if (!ar.alias_key) continue
        loadedAliasRows.push(ar)
        if (!ar.alias_key.startsWith('raw:')) {
          eventsWithNamespacedAliases.add(ar.event_id)
        }
      }
    }

    // 2. Canonical account-bound fingerprints & economic compatibility keys from position entries
    const posRows = engine.all<{
      event_id: string
      account_id: string
      event_date: string
      event_type: LedgerEventType
      symbol: string
      quantity_delta_scaled: number
      unit_price_scaled: number
      gross_amount_minor: number
      fee_minor: number
      tax_minor: number
      currency: CurrencyCode
      institution_code: string | null
      external_tx_id: string | null
    }>(
      `SELECT pe.event_id, pe.account_id, le.event_date, le.event_type, a.symbol,
              pe.quantity_delta_scaled, pe.unit_price_scaled, pe.gross_amount_minor,
              pe.fee_minor, pe.tax_minor, pe.currency, le.institution_code, le.external_tx_id
       FROM position_entries pe
       JOIN ledger_events le ON le.id = pe.event_id
       JOIN assets a ON a.id = pe.asset_id
       WHERE pe.account_id = ?
         AND le.event_type NOT IN ('REVERSAL', 'CONTRIBUTION', 'REDEMPTION')
         AND le.id NOT IN (
           SELECT reverses_event_id FROM ledger_events
           WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
         )`,
      targetAccountId
    )
    for (const pr of posRows) {
      eventEconKeyById.set(
        pr.event_id,
        buildBrokerEconomicCompatibilityKey({
          eventType: pr.event_type,
          symbol: pr.symbol,
          currency: pr.currency,
          quantityScaled: Math.abs(pr.quantity_delta_scaled),
          grossAmountMinor: Math.abs(pr.gross_amount_minor),
          feeMinor: Math.abs(pr.fee_minor),
          taxMinor: Math.abs(pr.tax_minor)
        })
      )
      const fp = buildContentFingerprint({
        accountId: pr.account_id,
        eventDate: pr.event_date,
        eventType: pr.event_type,
        symbol: pr.symbol,
        quantityScaled: Math.abs(pr.quantity_delta_scaled),
        unitPriceScaled: Math.abs(pr.unit_price_scaled),
        grossAmountMinor: Math.abs(pr.gross_amount_minor),
        currency: pr.currency,
        feeMinor: Math.abs(pr.fee_minor),
        taxMinor: Math.abs(pr.tax_minor)
      })
      allFingerprints.add(fp)
      const isSameChannelAuth =
        eventsWithNamespacedAliases.has(pr.event_id) ||
        (pr.institution_code === provider &&
          typeof pr.external_tx_id === 'string' &&
          pr.external_tx_id.trim().length > 0 &&
          hasAuthoritativeBrokerExternalId({ externalId: pr.external_tx_id }))
      if (!isSameChannelAuth) {
        unlinkedFingerprints.add(fp)
      }
    }

    // 3. Canonical account-bound fingerprints & economic keys from standalone cash entries
    const cashRows = engine.all<{
      event_id: string
      account_id: string
      event_date: string
      event_type: LedgerEventType
      amount_delta_minor: number
      currency: CurrencyCode
      institution_code: string | null
      external_tx_id: string | null
    }>(
      `SELECT ce.event_id, ce.account_id, le.event_date, le.event_type, ce.amount_delta_minor, ce.currency,
              le.institution_code, le.external_tx_id
       FROM cash_entries ce
       JOIN ledger_events le ON le.id = ce.event_id
       WHERE ce.account_id = ?
         AND le.event_type IN ('DEPOSIT', 'WITHDRAW', 'INTEREST', 'FEE', 'DIVIDEND_TAX_ADJUSTMENT')
         AND NOT EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id)
         AND le.id NOT IN (
           SELECT reverses_event_id FROM ledger_events
           WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
         )`,
      targetAccountId
    )
    for (const cr of cashRows) {
      const absAmt = Math.abs(cr.amount_delta_minor)
      const grossAmt =
        cr.event_type === 'FEE' || cr.event_type === 'DIVIDEND_TAX_ADJUSTMENT' ? 0 : absAmt
      const feeAmt = cr.event_type === 'FEE' ? absAmt : 0
      const taxAmt = cr.event_type === 'DIVIDEND_TAX_ADJUSTMENT' ? absAmt : 0
      eventEconKeyById.set(
        cr.event_id,
        buildBrokerEconomicCompatibilityKey({
          eventType: cr.event_type,
          symbol: null,
          currency: cr.currency,
          quantityScaled: null,
          grossAmountMinor: grossAmt,
          feeMinor: feeAmt,
          taxMinor: taxAmt
        })
      )
      const fp = buildContentFingerprint({
        accountId: cr.account_id,
        eventDate: cr.event_date,
        eventType: cr.event_type,
        symbol: '',
        quantityScaled: 0,
        unitPriceScaled: 0,
        grossAmountMinor: grossAmt,
        currency: cr.currency,
        feeMinor: feeAmt,
        taxMinor: taxAmt
      })
      allFingerprints.add(fp)
      const isSameChannelAuth =
        eventsWithNamespacedAliases.has(cr.event_id) ||
        (cr.institution_code === provider &&
          typeof cr.external_tx_id === 'string' &&
          cr.external_tx_id.trim().length > 0 &&
          hasAuthoritativeBrokerExternalId({ externalId: cr.external_tx_id }))
      if (!isSameChannelAuth) {
        unlinkedFingerprints.add(fp)
      }
    }

    for (const r of activeExtRows) {
      const primaryId = r.external_tx_id.trim()
      if (!hasAuthoritativeBrokerExternalId({ externalId: primaryId })) continue
      activeEventIds.add(r.id)
      // Only add legacy `raw:` alias when the event does NOT already have explicit namespaced aliases
      if (!eventsWithNamespacedAliases.has(r.id)) {
        activeExternalTxIds.add(primaryId)
        const econKey = eventEconKeyById.get(r.id) ?? null
        authoritativeAliasMap.set(`raw:${primaryId}`, {
          eventId: r.id,
          primaryExternalTxId: primaryId,
          econKey
        })
      }
    }

    for (const ar of loadedAliasRows) {
      authoritativeAliasMap.set(ar.alias_key, {
        eventId: ar.event_id,
        primaryExternalTxId: ar.external_tx_id?.trim() ?? '',
        econKey: ar.econ_key || eventEconKeyById.get(ar.event_id) || null
      })
    }

    // 1. Persisted ledger_events fingerprints associated with targetAccountId (non-reversed)
    const eventRows = engine.all<{
      id: string
      content_fingerprint: string
      institution_code: string | null
      external_tx_id: string | null
    }>(
      `SELECT DISTINCT le.id, le.content_fingerprint, le.institution_code, le.external_tx_id
       FROM ledger_events le
       WHERE le.event_type != 'REVERSAL'
         AND le.content_fingerprint IS NOT NULL
         AND le.content_fingerprint != ''
         AND le.id NOT IN (
           SELECT reverses_event_id FROM ledger_events
           WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
         )
         AND (
           le.external_account_ref IN (?, ?)
           OR EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.account_id = ?)
           OR EXISTS (SELECT 1 FROM cash_entries ce WHERE ce.event_id = le.id AND ce.account_id = ?)
         )`,
      canonicalExternalAccountRef,
      targetAccountId,
      targetAccountId,
      targetAccountId
    )
    for (const row of eventRows) {
      allFingerprints.add(row.content_fingerprint)
      const isSameChannelAuth =
        eventsWithNamespacedAliases.has(row.id) ||
        (row.institution_code === provider &&
          typeof row.external_tx_id === 'string' &&
          row.external_tx_id.trim().length > 0 &&
          hasAuthoritativeBrokerExternalId({ externalId: row.external_tx_id }))
      if (!isSameChannelAuth) {
        unlinkedFingerprints.add(row.content_fingerprint)
      }
    }

    return { allFingerprints, unlinkedFingerprints, activeExternalTxIds, authoritativeAliasMap }
  }

  public async fetchPreview(
    repos: Pick<DomainRepositories, 'portfolio'>,
    engine: SqliteEngine,
    input: FetchBrokerSyncPreviewInput,
    ctx: BrokerSyncSessionContext
  ): Promise<BrokerSyncPreviewWithOptions> {
    const provider = input.provider
    if (!BROKER_SYNC_PROVIDER_IDS.includes(provider)) {
      throw new BrokerSyncError('VALIDATION_ERROR', `Unsupported broker provider: ${String(provider)}`)
    }

    const targetAccount = repos.portfolio
      .listAccounts({ includeArchived: true })
      .find((a) => a.id === input.targetAccountId)
    if (!targetAccount) {
      throw new BrokerSyncError(
        'NOT_FOUND',
        `Target account not found: ${input.targetAccountId}`
      )
    }
    if (targetAccount.archived) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        `Target account "${targetAccount.name}" is archived`
      )
    }

    let snapshot: BrokerNormalizedSnapshot

    if (typeof input.rawContent === 'string' && input.rawContent.length > 0) {
      if (Buffer.byteLength(input.rawContent, 'utf-8') > MAX_BROKER_IMPORT_BYTES) {
        throw new BrokerSyncError(
          'VALIDATION_ERROR',
          `Broker export content exceeds maximum size (${MAX_BROKER_IMPORT_BYTES} bytes)`
        )
      }
      snapshot = parseBrokerExportContent(provider, input.rawContent, input.fileName)
    } else if (input.scanDropFolder === true) {
      if (provider !== 'firstrade') {
        throw new BrokerSyncError(
          'VALIDATION_ERROR',
          `Drop-folder scan is only supported for Firstrade, got "${provider}"`
        )
      }
      snapshot = this.scanFirstradeDropFolder()
    } else if (input.pickFile === true) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        'File import requires rawContent provided by the native file picker dialog'
      )
    } else if (provider === 'firstrade') {
      throw new BrokerSyncError(
        'UNSUPPORTED_PROVIDER_API',
        'Firstrade does not offer an official retail read-only API (and Gildstep refuses password scraping). Please import a Firstrade CSV/OFX export file or scan your configured drop folder.'
      )
    } else if (provider === 'ibkr') {
      snapshot = await this.fetchIbkrFlexSnapshot()
    } else {
      snapshot = await this.fetchSchwabApiSnapshot()
    }

    // Reject ambiguous multi-account broker statements mapped onto a single local account
    const distinctBrokerAccountIds = new Set<string>()
    for (const id of snapshot.brokerAccountIds ?? []) {
      const trimmed = id.trim()
      if (trimmed) distinctBrokerAccountIds.add(trimmed)
    }
    for (const tx of snapshot.transactions) {
      const trimmed = tx.brokerAccountId?.trim() ?? ''
      if (trimmed) distinctBrokerAccountIds.add(trimmed)
    }
    for (const pos of snapshot.positions) {
      const trimmed = pos.brokerAccountId?.trim() ?? ''
      if (trimmed) distinctBrokerAccountIds.add(trimmed)
    }
    if (distinctBrokerAccountIds.size > 1) {
      throw new BrokerSyncError(
        'VALIDATION_ERROR',
        `AMBIGUOUS_MULTI_ACCOUNT_STATEMENT: Broker statement contains ${distinctBrokerAccountIds.size} distinct broker accounts; split or filter to one account before importing into a single local account`
      )
    }
    let resolvedBrokerAccountId: string | null =
      distinctBrokerAccountIds.size === 1 ? Array.from(distinctBrokerAccountIds)[0] : null

    // [P1 #1] Account-less CSV / statement fallback: resolve an unambiguous existing broker
    // account ref mapped onto `targetAccountId` for this provider; reject if multiple conflicting
    // broker account refs exist on that local account!
    if (!resolvedBrokerAccountId) {
      const existingRefs = new Set<string>()
      const ledgerRefRows = engine.all<{ external_account_ref: string }>(
        `SELECT DISTINCT le.external_account_ref
         FROM ledger_events le
         WHERE le.institution_code = ?
           AND le.external_account_ref IS NOT NULL
           AND TRIM(le.external_account_ref) != ''
           AND le.external_account_ref != ?
           AND le.event_type != 'REVERSAL'
           AND le.id NOT IN (
             SELECT reverses_event_id FROM ledger_events
             WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
           )
           AND (
             EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.account_id = ?)
             OR EXISTS (SELECT 1 FROM cash_entries ce WHERE ce.event_id = le.id AND ce.account_id = ?)
           )`,
        provider,
        targetAccount.id,
        targetAccount.id,
        targetAccount.id
      )
      for (const r of ledgerRefRows) {
        const trimmed = r.external_account_ref.trim()
        if (trimmed) existingRefs.add(trimmed)
      }
      const hasAliasTable = engine.get<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'broker_sync_id_aliases'`
      )
      if (hasAliasTable && Number(hasAliasTable.cnt) > 0) {
        const aliasRefRows = engine.all<{ external_account_ref: string }>(
          `SELECT DISTINCT a.external_account_ref
           FROM broker_sync_id_aliases a
           JOIN ledger_events le ON le.id = a.event_id
           WHERE a.institution_code = ?
             AND a.external_account_ref != ?
             AND le.event_type != 'REVERSAL'
             AND le.id NOT IN (
               SELECT reverses_event_id FROM ledger_events
               WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
             )
             AND (
               EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.account_id = ?)
               OR EXISTS (SELECT 1 FROM cash_entries ce WHERE ce.event_id = le.id AND ce.account_id = ?)
             )`,
          provider,
          targetAccount.id,
          targetAccount.id,
          targetAccount.id
        )
        for (const r of aliasRefRows) {
          const trimmed = r.external_account_ref.trim()
          if (trimmed) existingRefs.add(trimmed)
        }
      }
      if (existingRefs.size === 1) {
        resolvedBrokerAccountId = Array.from(existingRefs)[0]
      } else if (existingRefs.size > 1) {
        throw new BrokerSyncError(
          'VALIDATION_ERROR',
          `AMBIGUOUS_BROKER_ACCOUNT_MAPPING: Statement omits the broker Account column while local account "${targetAccount.name}" contains transactions from ${existingRefs.size} distinct broker accounts; include the Account column or reconcile manually`
        )
      }
    }

    const now = this.nowProvider()
    const nowIso = now.toISOString()
    const nowMs = now.getTime()

    const canonicalRefForDedup = resolvedBrokerAccountId || targetAccount.id
    const dedupState = this.collectTargetAccountDedupState(
      engine,
      targetAccount.id,
      provider,
      canonicalRefForDedup
    )

    const localPositions = repos.portfolio
      .listPositions()
      .filter((p) => p.accountId === targetAccount.id)
      .map((p) => ({
        symbol: p.asset.symbol,
        market: p.asset.market,
        name: p.asset.name,
        currency: p.asset.currency,
        quantityScaled: p.quantityScaled
      }))

    const localCashByCurrency = new Map<CurrencyCode, number>()
    for (const cb of repos.portfolio.listCashBalances()) {
      if (cb.accountId !== targetAccount.id) continue
      localCashByCurrency.set(
        cb.currency,
        (localCashByCurrency.get(cb.currency) ?? 0) + cb.totalMinor
      )
    }

    const previewToken = this.idGenerator()
    const basePreview = reconcileBrokerSnapshotPure({
      snapshot,
      targetAccountId: targetAccount.id,
      existingFingerprints: dedupState.allFingerprints,
      existingActiveExternalIds: dedupState.activeExternalTxIds,
      existingAuthoritativeAliasMap: dedupState.authoritativeAliasMap,
      existingUnlinkedFingerprints: dedupState.unlinkedFingerprints,
      localPositions,
      localCashByCurrency,
      previewToken,
      nowIso
    })
    const optionPositions: BrokerNormalizedOptionPosition[] | undefined =
      snapshot.optionPositions && snapshot.optionPositions.length > 0
        ? snapshot.optionPositions.map((opt) => ({
            ...opt,
            dteDays: computeOptionDteDays(opt.expirationDate, now)
          }))
        : undefined
    const preview: BrokerSyncPreviewWithOptions = optionPositions
      ? { ...basePreview, optionPositions }
      : basePreview

    // Store bound one-time preview token (TTL 30m, max 16 active)
    this.pruneExpiredPreviews(nowMs)
    while (this.previewTokens.size >= MAX_ACTIVE_BROKER_PREVIEWS) {
      const oldestKey = this.previewTokens.keys().next().value
      if (!oldestKey) break
      this.previewTokens.delete(oldestKey)
    }

    this.previewTokens.set(previewToken, {
      token: previewToken,
      profile: ctx.profile,
      ledgerGeneration: ctx.ledgerGeneration,
      ledgerMutationRevision: ctx.ledgerMutationRevision,
      targetAccountId: targetAccount.id,
      provider,
      brokerAccountId: resolvedBrokerAccountId,
      snapshot,
      preview,
      expiresAtMs: nowMs + BROKER_PREVIEW_TTL_MS
    })

    return preview
  }

  // -------------------------------------------------------------------------
  // Single-Transaction Atomic Reconciliation Commit
  // -------------------------------------------------------------------------

  private resolveCommitFxRateMicros(
    repos: Pick<DomainRepositories, 'portfolio'>,
    currency: CurrencyCode,
    baseCurrency: CurrencyCode,
    eventDate: string
  ): number | undefined {
    if (currency === baseCurrency) {
      return FX_SCALE
    }
    const historical = repos.portfolio.lookupHistoricalFxRate(currency, eventDate, baseCurrency)
    if (historical && historical.rateMicros > 0) {
      return historical.rateMicros
    }
    const liveRates = repos.portfolio.getFxRates()
    if (liveRates.length > 0) {
      const fxMap = new Map(liveRates.map((r) => [r.pair, r]))
      const liveResolved = resolveFxRateMicros(currency, baseCurrency, fxMap)
      if (liveResolved !== null && liveResolved > 0) {
        return liveResolved
      }
    }
    return undefined
  }

  private findMatchingDividendEventId(
    engine: SqliteEngine,
    targetAccountId: string,
    assetId: string | null,
    currency: CurrencyCode,
    eventDate: string
  ): string | null {
    if (!assetId) return null
    const row = engine.get<{ id: string }>(
      `SELECT le.id
       FROM ledger_events le
       JOIN position_entries pe ON pe.event_id = le.id
       WHERE le.event_type IN ('DIVIDEND', 'DRIP')
         AND pe.account_id = ?
         AND pe.asset_id = ?
         AND pe.currency = ?
         AND le.event_date <= ?
         AND le.id NOT IN (
           SELECT reverses_event_id FROM ledger_events
           WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
         )
       ORDER BY le.event_date DESC, le.seq_in_day DESC
       LIMIT 1`,
      targetAccountId,
      assetId,
      currency,
      eventDate
    )
    return row?.id ?? null
  }

  public commitPreview(
    repos: Pick<DomainRepositories, 'portfolio'>,
    engine: SqliteEngine,
    input: BrokerSyncCommitInput,
    ctx: BrokerSyncSessionContext
  ): BrokerSyncCommitResult {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const syncedAt = now.toISOString()

    this.pruneExpiredPreviews(nowMs)

    const bound = this.previewTokens.get(input.previewToken)
    if (
      !bound ||
      bound.expiresAtMs <= nowMs ||
      bound.profile !== ctx.profile ||
      bound.ledgerGeneration !== ctx.ledgerGeneration ||
      bound.ledgerMutationRevision !== ctx.ledgerMutationRevision
    ) {
      this.previewTokens.delete(input.previewToken)
      throw new BrokerSyncError(
        'INVALID_PREVIEW_TOKEN',
        'Broker sync preview token is invalid, expired, already used, or stale; please re-fetch preview before committing'
      )
    }

    const totalTxCount = bound.preview.transactions.length
    const selectedSet = new Set<number>()
    for (const rawIdx of input.selectedTxIndices) {
      if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= totalTxCount) {
        throw new BrokerSyncError(
          'VALIDATION_ERROR',
          `Selected transaction index ${rawIdx} is out of bounds (0..${Math.max(0, totalTxCount - 1)})`
        )
      }
      selectedSet.add(rawIdx)
    }

    // Consume one-time preview token before executing atomic commit
    this.previewTokens.delete(input.previewToken)

    const targetAccountId = bound.targetAccountId
    const provider = bound.provider

    const commitOutcome = engine.transaction(() => {
      const targetAccount = repos.portfolio
        .listAccounts({ includeArchived: true })
        .find((a) => a.id === targetAccountId)
      if (!targetAccount || targetAccount.archived) {
        throw new BrokerSyncError(
          'NOT_FOUND',
          `Target account "${targetAccountId}" is missing or archived`
        )
      }

      const baseCurrency = repos.portfolio.getSettings().baseCurrency
      const canonicalExternalAccountRef = bound.brokerAccountId || targetAccountId
      this.ensureBrokerIdAliasesTable(engine)
      const liveDedupState = this.collectTargetAccountDedupState(
        engine,
        targetAccountId,
        provider,
        canonicalExternalAccountRef
      )

      const syncOutboxWriter = resolveSyncOutboxWriter(repos.portfolio, engine)
      const newlyInsertedEventIds = new Set<string>()

      const isEventReversedInTx = (eventId: string): boolean => {
        const row = engine.get<{ id: string }>(
          `SELECT id FROM ledger_events WHERE event_type = 'REVERSAL' AND reverses_event_id = ? LIMIT 1`,
          eventId
        )
        if (row) return true
        const exists = engine.get<{ id: string }>(
          'SELECT id FROM ledger_events WHERE id = ? LIMIT 1',
          eventId
        )
        return !exists
      }

      const persistAliasesInTx = (
        externalAccountRef: string,
        eventId: string,
        primaryRawId: string,
        namespacedKeys: readonly string[],
        econKey: string
      ): string[] => {
        // Persist ONLY explicit namespaced keys when present (never pollute with `raw:` when
        // explicit namespaces exist so `tx:900` never collides with `trade:900`!).
        // [P0 #5] Reassign obsolete aliases whose prior owner is REVERSED atomically!
        const allAliasKeys = new Set<string>(namespacedKeys)
        if (
          allAliasKeys.size === 0 &&
          primaryRawId &&
          hasAuthoritativeBrokerExternalId({ externalId: primaryRawId })
        ) {
          allAliasKeys.add(`raw:${primaryRawId}`)
        }
        const newlyPersisted: string[] = []
        for (const aliasKey of allAliasKeys) {
          const existingOwner = engine.get<{ event_id: string }>(
            `SELECT event_id FROM broker_sync_id_aliases
             WHERE institution_code = ? AND external_account_ref = ? AND alias_key = ?
             LIMIT 1`,
            provider,
            externalAccountRef,
            aliasKey
          )
          if (!existingOwner) {
            engine.run(
              `INSERT INTO broker_sync_id_aliases (
                 institution_code, external_account_ref, alias_key, event_id, econ_key
               ) VALUES (?, ?, ?, ?, ?)`,
              provider,
              externalAccountRef,
              aliasKey,
              eventId,
              econKey
            )
            newlyPersisted.push(aliasKey)
          } else if (existingOwner.event_id !== eventId && isEventReversedInTx(existingOwner.event_id)) {
            engine.run(
              `UPDATE broker_sync_id_aliases
               SET event_id = ?, econ_key = ?
               WHERE institution_code = ? AND external_account_ref = ? AND alias_key = ?`,
              eventId,
              econKey,
              provider,
              externalAccountRef,
              aliasKey
            )
            newlyPersisted.push(aliasKey)
          }
          const currentLive = liveDedupState.authoritativeAliasMap.get(aliasKey)
          if (!currentLive || currentLive.eventId !== eventId && isEventReversedInTx(currentLive.eventId)) {
            liveDedupState.authoritativeAliasMap.set(aliasKey, {
              eventId,
              primaryExternalTxId: primaryRawId,
              econKey
            })
          }
        }
        return newlyPersisted
      }

      const classifyExistingAliasTarget = (
        tx: BrokerParsedTransaction,
        namespacedKeys: readonly string[],
        econKey: string
      ):
        | { kind: 'compatible'; target: ExistingBrokerAliasTarget }
        | { kind: 'conflict'; target: ExistingBrokerAliasTarget }
        | { kind: 'none' } => {
        let conflictingTarget: ExistingBrokerAliasTarget | null = null
        for (const key of namespacedKeys) {
          const hit = liveDedupState.authoritativeAliasMap.get(key)
          if (!hit) continue
          if (hit.econKey === null || hit.econKey === econKey) {
            return { kind: 'compatible', target: hit }
          }
          if (!conflictingTarget) conflictingTarget = hit
        }
        const primaryRawId = tx.externalId.trim()
        const rawHit = liveDedupState.authoritativeAliasMap.get(`raw:${primaryRawId}`)
        if (rawHit) {
          if (rawHit.econKey === null || rawHit.econKey === econKey) {
            return { kind: 'compatible', target: rawHit }
          }
          if (!conflictingTarget) conflictingTarget = rawHit
        }
        if (conflictingTarget) {
          return { kind: 'conflict', target: conflictingTarget }
        }
        return { kind: 'none' }
      }

      // [P0 #3] Compute COMPLETE intra-batch alias equivalence graph across ALL compatible rows
      // (both selected AND unselected duplicates) so newly inserted events immediately own ALL
      // aliases discovered anywhere in the batch AND emit them in signed sync payloads!
      const batchRowInfo = bound.preview.transactions.map((previewItem) => {
        const tx = previewItem.tx
        const nsKeys = collectTransactionNamespacedAuthoritativeKeys(tx)
        const econKey = buildBrokerEconomicCompatibilityKey(tx)
        return { index: previewItem.index, tx, nsKeys, econKey }
      })
      const batchParent = new Map<number, number>()
      const batchFind = (idx: number): number => {
        let cur = idx
        while (batchParent.has(cur) && batchParent.get(cur)! !== cur) {
          cur = batchParent.get(cur)!
        }
        return cur
      }
      const batchUnion = (a: number, b: number): void => {
        const ra = batchFind(a)
        const rb = batchFind(b)
        if (ra !== rb) batchParent.set(rb, ra)
      }
      const firstBatchIndexByScopedKey = new Map<string, number>()
      for (const info of batchRowInfo) {
        batchParent.set(info.index, info.index)
        if (info.nsKeys.length === 0) continue
        const ref = info.tx.brokerAccountId?.trim() || canonicalExternalAccountRef
        for (const k of info.nsKeys) {
          const scopedKey = `${ref}|${info.econKey}|${k}`
          const existingIdx = firstBatchIndexByScopedKey.get(scopedKey)
          if (existingIdx !== undefined) {
            batchUnion(existingIdx, info.index)
          } else {
            firstBatchIndexByScopedKey.set(scopedKey, info.index)
          }
        }
      }
      const batchAliasesByRoot = new Map<number, Set<string>>()
      for (const info of batchRowInfo) {
        if (info.nsKeys.length === 0) continue
        const root = batchFind(info.index)
        let set = batchAliasesByRoot.get(root)
        if (!set) {
          set = new Set<string>()
          batchAliasesByRoot.set(root, set)
        }
        for (const k of info.nsKeys) set.add(k)
      }
      const getCompleteBatchAliasesForIndex = (idx: number, fallbackKeys: readonly string[]): string[] => {
        const set = batchAliasesByRoot.get(batchFind(idx))
        if (!set || set.size === 0) return [...fallbackKeys]
        return Array.from(set).sort()
      }

      // [P0 #5] Separate ACTIVE external_tx_ids from REVERSED external_tx_ids so reimporting a
      // previously reversed fill cleanly releases the reversed row's unique external_tx_id claim
      // and grants the active reimported event ownership of both `external_tx_id` AND all aliases!
      const extIdRows = engine.all<{ id: string; external_tx_id: string; is_reversed: number }>(
        `SELECT le.id, le.external_tx_id,
                CASE WHEN EXISTS (
                  SELECT 1 FROM ledger_events r
                  WHERE r.event_type = 'REVERSAL' AND r.reverses_event_id = le.id
                ) THEN 1 ELSE 0 END AS is_reversed
         FROM ledger_events le
         WHERE le.institution_code = ?
           AND le.external_account_ref IN (?, ?)
           AND le.external_tx_id IS NOT NULL
           AND le.event_type != 'REVERSAL'`,
        provider,
        canonicalExternalAccountRef,
        targetAccountId
      )
      const activeUsedExternalTxIds = new Set<string>()
      const reversedEventIdsByExternalTxId = new Map<string, string[]>()
      for (const r of extIdRows) {
        if (Number(r.is_reversed) === 1) {
          const list = reversedEventIdsByExternalTxId.get(r.external_tx_id) ?? []
          list.push(r.id)
          reversedEventIdsByExternalTxId.set(r.external_tx_id, list)
        } else {
          activeUsedExternalTxIds.add(r.external_tx_id)
        }
      }

      // Track already-existing events whose alias sets grew during this commit so we emit ONE
      // signed `EDIT_NON_ECONOMIC` alias-update op per enriched existing event!
      const enrichedExistingEvents = new Map<
        string,
        { businessDate: string; externalAccountRef: string }
      >()

      // Pre-insert pass: persist newly discovered authoritative aliases on rows already matching
      // an existing active event in SQLite.
      for (const info of batchRowInfo) {
        if (info.nsKeys.length === 0) continue
        const match = classifyExistingAliasTarget(info.tx, info.nsKeys, info.econKey)
        if (match.kind === 'compatible') {
          const refForAlias = info.tx.brokerAccountId?.trim() || canonicalExternalAccountRef
          const completeAliases = getCompleteBatchAliasesForIndex(info.index, info.nsKeys)
          const newlyAdded = persistAliasesInTx(
            refForAlias,
            match.target.eventId,
            info.tx.externalId.trim(),
            completeAliases,
            match.target.econKey ?? info.econKey
          )
          if (newlyAdded.length > 0 && !newlyInsertedEventIds.has(match.target.eventId)) {
            enrichedExistingEvents.set(match.target.eventId, {
              businessDate: info.tx.eventDate,
              externalAccountRef: refForAlias
            })
          }
        }
      }

      // Map active ledger assets on targetAccountId by (identityKey, currency)
      const assetCache = new Map<string, string>()
      for (const a of repos.portfolio.listAssets({ includeArchived: false })) {
        if (a.accountId !== targetAccountId || a.trackingMode !== 'ledger') continue
        const identity = normalizeInstrumentIdentity({ symbol: a.symbol, market: a.market })
        assetCache.set(`${identity.identityKey}::${a.currency}`, a.id)
      }

      const ensureAssetForTx = (tx: BrokerParsedTransaction): string | null => {
        if (!tx.symbol) return null
        const market: Market = tx.market ?? 'US'
        const identity = normalizeInstrumentIdentity({ symbol: tx.symbol, market })
        const cacheKey = `${identity.identityKey}::${tx.currency}`
        const existingId = assetCache.get(cacheKey)
        if (existingId) return existingId

        const defaults = inferAssetDefaultsForMarket(identity.market)
        const created = repos.portfolio.upsertAsset({
          symbol: identity.canonicalSymbol,
          market: identity.market,
          assetClass: defaults.assetClass,
          name: (tx.name ?? '').trim() || identity.canonicalSymbol,
          currency: tx.currency,
          priceUnit: defaults.priceUnit,
          quoteMode: 'auto',
          trackingMode: 'ledger',
          allowFractional: true,
          includeInInvestment: targetAccount.includeInInvestment,
          accountId: targetAccountId,
          groupId: targetAccount.groupId
        })
        assetCache.set(cacheKey, created.id)
        return created.id
      }

      // Sort selected items chronologically (with BUY/DEPOSIT/DIVIDEND before SELL/TAX/WITHDRAW on same day)
      const selectedItems = bound.preview.transactions
        .filter((item) => selectedSet.has(item.index))
        .sort((a, b) => {
          const dateCmp = a.tx.eventDate.localeCompare(b.tx.eventDate)
          if (dateCmp !== 0) return dateCmp
          const typeCmp =
            txTypeCommitOrder(a.tx.eventType) - txTypeCommitOrder(b.tx.eventType)
          if (typeCmp !== 0) return typeCmp
          return a.index - b.index
        })

      let importedTxCount = 0
      let latestImportedDate: string | null = null

      for (const item of selectedItems) {
        const tx = item.tx
        const namespacedKeys = collectTransactionNamespacedAuthoritativeKeys(tx)
        const isAuthId = namespacedKeys.length > 0
        const econKey = buildBrokerEconomicCompatibilityKey(tx)
        const completeAliases = getCompleteBatchAliasesForIndex(item.index, namespacedKeys)
        const aliasCheck = isAuthId
          ? classifyExistingAliasTarget(tx, namespacedKeys, econKey)
          : ({ kind: 'none' } as const)

        // [P0 #4] Quarantine contradictory-economics rows sharing an existing authoritative ID in commit too!
        if (item.status === 'conflict' || item.reconcileRequired === true || aliasCheck.kind === 'conflict') {
          continue
        }

        const matchedExisting = aliasCheck.kind === 'compatible' ? aliasCheck.target : null
        const isLiveDup = isAuthId
          ? matchedExisting !== null ||
            liveDedupState.unlinkedFingerprints.has(tx.contentFingerprint)
          : liveDedupState.allFingerprints.has(tx.contentFingerprint)
        if (item.duplicate || isLiveDup) {
          if (isAuthId && matchedExisting) {
            const refForAlias = tx.brokerAccountId?.trim() || canonicalExternalAccountRef
            const newlyAdded = persistAliasesInTx(
              refForAlias,
              matchedExisting.eventId,
              tx.externalId.trim(),
              completeAliases,
              matchedExisting.econKey ?? econKey
            )
            if (newlyAdded.length > 0 && !newlyInsertedEventIds.has(matchedExisting.eventId)) {
              enrichedExistingEvents.set(matchedExisting.eventId, {
                businessDate: tx.eventDate,
                externalAccountRef: refForAlias
              })
            }
          }
          continue
        }

        const txFxRateMicros = this.resolveCommitFxRateMicros(
          repos,
          tx.currency,
          baseCurrency,
          tx.eventDate
        )

        // Persist ONLY genuine authoritative broker IDs in `external_tx_id`; keep synthetic/ordinal IDs NULL!
        // [P0 #5] If a previously REVERSED row holds this exact `external_tx_id`, release it atomically
        // so the newly active reimport owns its primary `external_tx_id` cleanly!
        const primaryTrimmedId = tx.externalId.trim()
        let safeExternalTxId: string | null = null
        if (isAuthId && primaryTrimmedId.length > 0 && !activeUsedExternalTxIds.has(primaryTrimmedId)) {
          const revHolders = reversedEventIdsByExternalTxId.get(primaryTrimmedId)
          if (revHolders && revHolders.length > 0) {
            for (const revId of revHolders) {
              engine.run('UPDATE ledger_events SET external_tx_id = NULL WHERE id = ?', revId)
            }
            reversedEventIdsByExternalTxId.delete(primaryTrimmedId)
          }
          safeExternalTxId = primaryTrimmedId
        }

        const resolvedExternalAccountRef =
          tx.brokerAccountId?.trim() || canonicalExternalAccountRef

        const meta = {
          source: 'csv' as const,
          institutionCode: provider,
          externalAccountRef: resolvedExternalAccountRef,
          externalTxId: safeExternalTxId,
          contentFingerprintOverride: tx.contentFingerprint
        }

        const note = tx.notes || `Broker sync (${provider})`

        if (tx.eventType === 'SPLIT') {
          throw new BrokerSyncError(
            'VALIDATION_ERROR',
            `Broker sync cannot auto-commit SPLIT for ${tx.symbol ?? 'unknown'} without explicit split ratio; please record stock splits manually in Ledger`
          )
        }

        let explicitInsertedEventId: string | null = null

        if (tx.eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
          const taxAmountMinor = tx.taxMinor > 0 ? tx.taxMinor : Math.abs(tx.grossAmountMinor)
          if (taxAmountMinor <= 0) {
            continue
          }
          const assetId = ensureAssetForTx(tx)
          const matchedDivId = this.findMatchingDividendEventId(
            engine,
            targetAccountId,
            assetId,
            tx.currency,
            tx.eventDate
          )
          if (matchedDivId && txFxRateMicros !== undefined) {
            const adj = repos.portfolio.recordDividendTaxAdjustment({
              originalDividendEventId: matchedDivId,
              adjustmentKind: 'supplement',
              eventDate: tx.eventDate,
              amountMinor: taxAmountMinor,
              currency: tx.currency,
              linkedCashAccountId: targetAccountId,
              txFxRateMicros,
              note
            })
            explicitInsertedEventId = adj.event.id
            engine.run(
              `UPDATE ledger_events
               SET source = ?, institution_code = ?, external_account_ref = ?, external_tx_id = ?, content_fingerprint = ?
               WHERE id = ?`,
              'csv',
              provider,
              resolvedExternalAccountRef,
              safeExternalTxId,
              tx.contentFingerprint,
              adj.event.id
            )
            // [P0 #7] Emit signed DIVIDEND_TAX_ADJUSTMENT sync op inside the EXACT SAME transaction!
            if (syncOutboxWriter) {
              const adjAsset = assetId
                ? (repos.portfolio.listAssets({ includeArchived: true }).find((a) => a.id === assetId) ??
                    null)
                : null
              emitSyncedDividendTaxAdjustmentOp({
                writer: syncOutboxWriter,
                engine,
                eventId: adj.event.id,
                originalDividendEventId: matchedDivId,
                eventDate: tx.eventDate,
                seqInDay: adj.event.seqInDay,
                account: targetAccount,
                asset: adjAsset,
                taxAmountMinor,
                currency: tx.currency,
                txFxRateMicros,
                note,
                institutionCode: provider,
                externalAccountRef: resolvedExternalAccountRef,
                externalTxId: safeExternalTxId,
                brokerAliases: completeAliases
              })
            }
          } else {
            // Standalone withholding tax without a linked dividend event: record as cash fee_tax leg
            withPendingBrokerSyncAliases(engine, completeAliases, () => {
              repos.portfolio.recordTrade(
                {
                  eventType: 'FEE',
                  eventDate: tx.eventDate,
                  accountId: targetAccountId,
                  assetId,
                  linkCashAccount: true,
                  grossAmountMinor: taxAmountMinor,
                  feeMinor: 0,
                  taxMinor: taxAmountMinor,
                  currency: tx.currency,
                  txFxRateMicros,
                  note
                },
                meta
              )
            })
          }
        } else if (tx.eventType === 'DEPOSIT' || tx.eventType === 'WITHDRAW') {
          if (tx.grossAmountMinor <= 0) continue
          const cashMoveType = tx.eventType
          withPendingBrokerSyncAliases(engine, completeAliases, () => {
            repos.portfolio.recordTrade(
              {
                eventType: cashMoveType,
                eventDate: tx.eventDate,
                accountId: targetAccountId,
                assetId: null,
                linkCashAccount: true,
                grossAmountMinor: tx.grossAmountMinor,
                feeMinor: 0,
                taxMinor: 0,
                currency: tx.currency,
                txFxRateMicros,
                note
              },
              meta
            )
          })
        } else if (tx.eventType === 'FEE') {
          const feeTotal = tx.feeMinor + tx.taxMinor > 0 ? tx.feeMinor + tx.taxMinor : tx.grossAmountMinor
          if (feeTotal <= 0) continue
          const assetId = ensureAssetForTx(tx)
          withPendingBrokerSyncAliases(engine, completeAliases, () => {
            repos.portfolio.recordTrade(
              {
                eventType: 'FEE',
                eventDate: tx.eventDate,
                accountId: targetAccountId,
                assetId,
                linkCashAccount: true,
                grossAmountMinor: feeTotal,
                feeMinor: tx.feeMinor > 0 ? tx.feeMinor : feeTotal,
                taxMinor: tx.taxMinor,
                currency: tx.currency,
                txFxRateMicros,
                note
              },
              meta
            )
          })
        } else if (tx.eventType === 'INTEREST') {
          if (tx.grossAmountMinor <= 0) continue
          const assetId = ensureAssetForTx(tx)
          withPendingBrokerSyncAliases(engine, completeAliases, () => {
            repos.portfolio.recordTrade(
              {
                eventType: 'INTEREST',
                eventDate: tx.eventDate,
                accountId: targetAccountId,
                assetId,
                linkCashAccount: true,
                grossAmountMinor: tx.grossAmountMinor,
                feeMinor: tx.feeMinor,
                taxMinor: tx.taxMinor,
                currency: tx.currency,
                txFxRateMicros,
                note
              },
              meta
            )
          })
        } else if (tx.eventType === 'DIVIDEND') {
          if (tx.grossAmountMinor <= 0) continue
          const assetId = ensureAssetForTx(tx)
          // Ledger DIVIDEND requires an asset; cash-only money-market dividends without a symbol record as INTEREST
          const effectiveType: RecordTradeInput['eventType'] = assetId ? 'DIVIDEND' : 'INTEREST'
          withPendingBrokerSyncAliases(engine, completeAliases, () => {
            repos.portfolio.recordTrade(
              {
                eventType: effectiveType,
                eventDate: tx.eventDate,
                accountId: targetAccountId,
                assetId,
                linkCashAccount: true,
                grossAmountMinor: tx.grossAmountMinor,
                feeMinor: tx.feeMinor,
                taxMinor: tx.taxMinor,
                currency: tx.currency,
                txFxRateMicros,
                note
              },
              meta
            )
          })
        } else if (tx.eventType === 'BUY' || tx.eventType === 'SELL' || tx.eventType === 'DRIP') {
          const assetId = ensureAssetForTx(tx)
          if (!assetId) {
            throw new BrokerSyncError(
              'VALIDATION_ERROR',
              `Broker ${tx.eventType} transaction on ${tx.eventDate} is missing a security symbol`
            )
          }
          // DRIP writes two paired events (DIVIDEND + BUY); omit externalTxId so the UNIQUE index
          // on (institution_code, external_account_ref, external_tx_id) never collides between legs.
          const tradeMeta =
            tx.eventType === 'DRIP' ? { ...meta, externalTxId: null } : meta
          const tradeEventType = tx.eventType

          withPendingBrokerSyncAliases(engine, completeAliases, () => {
            repos.portfolio.recordTrade(
              {
                eventType: tradeEventType,
                eventDate: tx.eventDate,
                accountId: targetAccountId,
                assetId,
                linkCashAccount: true,
                quantityScaled: tx.quantityScaled ?? 0,
                unitPriceScaled: tx.unitPriceScaled ?? 0,
                grossAmountMinor: tx.grossAmountMinor,
                feeMinor: tx.feeMinor,
                taxMinor: tx.taxMinor,
                currency: tx.currency,
                txFxRateMicros,
                note
              },
              tradeMeta
            )
          })
        } else {
          throw new BrokerSyncError(
            'VALIDATION_ERROR',
            `Unsupported broker sync transaction eventType "${tx.eventType}"`
          )
        }

        liveDedupState.allFingerprints.add(tx.contentFingerprint)
        if (!isAuthId) {
          liveDedupState.unlinkedFingerprints.add(tx.contentFingerprint)
        }
        if (isAuthId && tx.eventType !== 'DRIP') {
          if (safeExternalTxId) {
            activeUsedExternalTxIds.add(safeExternalTxId)
          }
          const insertedId =
            explicitInsertedEventId ??
            (safeExternalTxId
              ? engine.get<{ id: string }>(
                  `SELECT id FROM ledger_events
                   WHERE institution_code = ?
                     AND external_account_ref = ?
                     AND external_tx_id = ?
                   ORDER BY rowid DESC LIMIT 1`,
                  provider,
                  resolvedExternalAccountRef,
                  safeExternalTxId
                )?.id ?? null
              : engine.get<{ id: string }>(
                  `SELECT id FROM ledger_events
                   WHERE institution_code = ?
                     AND external_account_ref = ?
                     AND content_fingerprint = ?
                   ORDER BY rowid DESC LIMIT 1`,
                  provider,
                  resolvedExternalAccountRef,
                  tx.contentFingerprint
                )?.id ?? null)
          if (insertedId) {
            newlyInsertedEventIds.add(insertedId)
            persistAliasesInTx(
              resolvedExternalAccountRef,
              insertedId,
              safeExternalTxId ?? tx.externalId.trim(),
              completeAliases,
              econKey
            )
          }
        }
        if (!latestImportedDate || tx.eventDate > latestImportedDate) {
          latestImportedDate = tx.eventDate
        }
        importedTxCount += 1
      }

      // [P0 #3] Post-insert pass across ALL preview rows (including unselected intra-batch duplicates!)
      // so every compatible alias discovered in the batch is persisted against the newly inserted or
      // existing canonical event before committing the SQLite transaction!
      for (const info of batchRowInfo) {
        if (info.nsKeys.length === 0) continue
        const match = classifyExistingAliasTarget(info.tx, info.nsKeys, info.econKey)
        if (match.kind === 'compatible') {
          const refForAlias = info.tx.brokerAccountId?.trim() || canonicalExternalAccountRef
          const completeAliases = getCompleteBatchAliasesForIndex(info.index, info.nsKeys)
          const newlyAdded = persistAliasesInTx(
            refForAlias,
            match.target.eventId,
            info.tx.externalId.trim(),
            completeAliases,
            match.target.econKey ?? info.econKey
          )
          if (newlyAdded.length > 0 && !newlyInsertedEventIds.has(match.target.eventId)) {
            enrichedExistingEvents.set(match.target.eventId, {
              businessDate: info.tx.eventDate,
              externalAccountRef: refForAlias
            })
          }
        }
      }

      // [P0 #6] Emit signed `EDIT_NON_ECONOMIC` alias-update ops for any existing events whose
      // authoritative alias sets grew during this commit (e.g. skipped duplicate EX-1+TRD-1!).
      if (syncOutboxWriter && enrichedExistingEvents.size > 0) {
        for (const [evId, metaInfo] of enrichedExistingEvents.entries()) {
          const storedAliases = engine
            .all<{ alias_key: string }>(
              'SELECT alias_key FROM broker_sync_id_aliases WHERE event_id = ? ORDER BY alias_key ASC',
              evId
            )
            .map((r) => r.alias_key.trim())
            .filter((k) => k.length > 0)
          if (storedAliases.length > 0) {
            emitSyncedBrokerAliasesUpdateOp({
              writer: syncOutboxWriter,
              businessDate: metaInfo.businessDate,
              eventId: evId,
              institutionCode: provider,
              externalAccountRef: metaInfo.externalAccountRef,
              brokerAliases: storedAliases
            })
          }
        }
      }

      // Optional cash calibration inside the SAME atomic SQLite transaction.
      // Prohibited whenever required scopes are disabled, snapshot is incomplete/cross-account,
      // OR (for Schwab) `calibrationEligible !== true` (explicit eligibility mandatory!).
      const calibratedCurrencies: CurrencyCode[] = []
      const isCalibrationAllowed =
        provider === 'schwab'
          ? bound.snapshot.calibrationEligible === true
          : bound.snapshot.calibrationEligible !== false
      if (
        input.applyCashCalibration === true &&
        isCalibrationAllowed &&
        bound.snapshot.cashBalances.length > 0
      ) {
        const postLocalCash = new Map<CurrencyCode, number>()
        for (const cb of repos.portfolio.listCashBalances()) {
          if (cb.accountId !== targetAccountId) continue
          postLocalCash.set(cb.currency, (postLocalCash.get(cb.currency) ?? 0) + cb.totalMinor)
        }

        const todayIso = syncedAt.slice(0, 10)
        const observedDate =
          latestImportedDate && latestImportedDate > todayIso ? latestImportedDate : todayIso

        for (const brokerCash of bound.snapshot.cashBalances) {
          const currentMinor = postLocalCash.get(brokerCash.currency) ?? 0
          if (currentMinor !== brokerCash.balanceMinor) {
            repos.portfolio.recordCashCheckpoint({
              accountId: targetAccountId,
              currency: brokerCash.currency,
              observedDate,
              observedTotalBalanceMinor: brokerCash.balanceMinor,
              frozenBalanceMinor: 0,
              note: `Broker sync cash calibration (${provider})`
            })
            calibratedCurrencies.push(brokerCash.currency)
          }
        }
      }

      return {
        importedTxCount,
        skippedCount: totalTxCount - importedTxCount,
        calibratedCurrencies
      }
    }, 'IMMEDIATE')

    // Persist sync status summary ONLY after SQLite transaction committed cleanly
    const cfg = this.loadConfig()
    const summaryParts = [
      `Imported ${commitOutcome.importedTxCount}`,
      `skipped ${commitOutcome.skippedCount}`
    ]
    if (commitOutcome.calibratedCurrencies.length > 0) {
      summaryParts.push(`calibrated ${commitOutcome.calibratedCurrencies.join('/')}`)
    }
    cfg.providers[provider] = {
      ...cfg.providers[provider],
      targetAccountId,
      lastSyncedAt: syncedAt,
      lastSyncSummary: summaryParts.join(', ')
    }
    this.saveConfig(cfg)

    return {
      provider,
      targetAccountId,
      importedTxCount: commitOutcome.importedTxCount,
      skippedCount: commitOutcome.skippedCount,
      calibratedCurrencies: commitOutcome.calibratedCurrencies,
      syncedAt
    }
  }
}

export function createBrokerSyncService(options: BrokerSyncServiceOptions): BrokerSyncService {
  return new BrokerSyncService(options)
}
