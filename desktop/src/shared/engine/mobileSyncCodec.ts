// Byte-exact language-neutral binary codecs for Gildstep Mobile Companion Sync:
// - GSPROJ v1 (Encrypted Mobile Read-Only Projection, §6.2)
// - GSDRAFT v1 (Encrypted Append-Only Mobile Draft Inbox Envelope, §6.3)
// - Strict 16-key `mobile/projection-manifest.json` validator (§6.2A)
// - Zero-secret mobile pairing URI builder & parser
//
// Zero static `node:*` imports or `Buffer` globals so this module compiles cleanly under
// both `tsconfig.web.json` (DOM/ES2023) and `tsconfig.node.json` (Node 22+ / Electron Main).

import {
  CURRENCIES,
  GSDRAFT_MAGIC,
  GSPROJ_MAGIC,
  MOBILE_AUTH_TAG_BYTES,
  MOBILE_CRYPTO_APP_ID,
  MOBILE_CRYPTO_SPEC_LABEL,
  MOBILE_DRAFT_FILENAME_REGEX,
  MOBILE_DRAFT_KINDS,
  MOBILE_DRAFT_MAX_BYTES,
  MOBILE_DRAFT_SCHEMA_VERSION,
  MOBILE_IV_BYTES,
  MOBILE_KEY_LEN,
  MOBILE_PROJECTION_COMPRESSIONS,
  MOBILE_PROJECTION_FILENAME_REGEX,
  MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS,
  MOBILE_PROJECTION_MAX_BYTES,
  MOBILE_PROJECTION_MAX_DECOMPRESSED_BYTES,
  MOBILE_PROJECTION_SCHEMA_VERSION,
  MOBILE_SALT_BYTES,
  MOBILE_SCRYPT_N,
  MOBILE_SCRYPT_P,
  MOBILE_SCRYPT_R,
  type CurrencyCode,
  type LanSyncPairingMeta,
  type MobileDraftHeaderV1,
  type MobileDraftKind,
  type MobileDraftPayloadV1,
  type MobilePairingSanitizedMeta,
  type MobileProjectionCompression,
  type MobileProjectionHeaderV1,
  type MobileProjectionManifestV1,
  type MobileProjectionPayloadV1
} from '../types/domain'

const GSPROJ_MAGIC_BYTES = new Uint8Array([0x48, 0x46, 0x50, 0x52, 0x4f, 0x4a]) // "GSPROJ"
const GSDRAFT_MAGIC_BYTES = new Uint8Array([0x48, 0x46, 0x44, 0x52, 0x41, 0x46, 0x54]) // "GSDRAFT"
const GSPROJ_MAX_HEADER_BYTES = 64 * 1024
const GSDRAFT_MAX_HEADER_BYTES = 16 * 1024
const SCRYPT_MAXMEM = 64 * 1024 * 1024 // 64 MiB OpenSSL hard cap

const ALLOWED_MANIFEST_KEY_SET = new Set<string>(MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS)
const VALID_CURRENCY_SET = new Set<string>(CURRENCIES)
const VALID_DRAFT_KIND_SET = new Set<string>(MOBILE_DRAFT_KINDS)
const VALID_COMPRESSION_SET = new Set<string>(MOBILE_PROJECTION_COMPRESSIONS)
const SHA256_HEX_RE = /^[a-f0-9]{64}$/
const ISO_8601_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DRAFT_DEVICE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_DECODE_TABLE = (() => {
  const table = new Int16Array(128).fill(-1)
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i
  }
  return table
})()

export type MobileSyncCodecErrorCode =
  | 'INVALID_PASSPHRASE'
  | 'INVALID_MAGIC'
  | 'INVALID_FRAME'
  | 'INVALID_HEADER'
  | 'INVALID_PAYLOAD'
  | 'HEADER_PAYLOAD_MISMATCH'
  | 'DECRYPT_FAILED'
  | 'FILE_TOO_LARGE'
  | 'INVALID_FILENAME'
  | 'MANIFEST_INVALID'
  | 'MANIFEST_EXTRA_KEY'
  | 'CRYPTO_UNAVAILABLE'

export class MobileSyncCodecError extends Error {
  public readonly code: MobileSyncCodecErrorCode

  constructor(code: MobileSyncCodecErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'MobileSyncCodecError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

// ---------------------------------------------------------------------------
// Minimal Node Crypto / Zlib Bridge (Zero static `node:*` imports)
// ---------------------------------------------------------------------------

interface NodeCipherLike {
  setAAD: (aad: Uint8Array) => void
  update: (data: Uint8Array) => Uint8Array
  final: () => Uint8Array
  getAuthTag: () => Uint8Array
}

interface NodeDecipherLike {
  setAAD: (aad: Uint8Array) => void
  setAuthTag: (tag: Uint8Array) => void
  update: (data: Uint8Array) => Uint8Array
  final: () => Uint8Array
}

interface NodeHashLike {
  update: (data: Uint8Array) => NodeHashLike
  digest: (encoding: 'hex') => string
}

interface NodeCryptoBuiltin {
  randomBytes: (size: number) => Uint8Array
  scryptSync: (
    password: Uint8Array | string,
    salt: Uint8Array,
    keylen: number,
    options: { N: number; r: number; p: number; maxmem: number }
  ) => Uint8Array
  createCipheriv: (algorithm: string, key: Uint8Array, iv: Uint8Array) => NodeCipherLike
  createDecipheriv: (algorithm: string, key: Uint8Array, iv: Uint8Array) => NodeDecipherLike
  createHash: (algorithm: string) => NodeHashLike
}

interface NodeZlibBuiltin {
  gzipSync: (input: Uint8Array) => Uint8Array
  gunzipSync: (input: Uint8Array, options?: { maxOutputLength?: number }) => Uint8Array
}

function getNodeBuiltin<T>(moduleId: string): T {
  const proc = (
    globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }
  ).process
  const mod = proc?.getBuiltinModule?.(moduleId) as T | undefined
  if (!mod) {
    throw new MobileSyncCodecError(
      'CRYPTO_UNAVAILABLE',
      `Built-in Node module "${moduleId}" is unavailable in this runtime`
    )
  }
  return mod
}

// ---------------------------------------------------------------------------
// Pure Byte / Encoding / Timestamp / Filename Helpers
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

export function utf8Encode(text: string): Uint8Array {
  return textEncoder.encode(text)
}

export function utf8Decode(bytes: Uint8Array): string {
  return textDecoder.decode(bytes)
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function writeUint32BE(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new MobileSyncCodecError('INVALID_FRAME', `UInt32 out of range: ${value}`)
  }
  const out = new Uint8Array(4)
  out[0] = (value >>> 24) & 0xff
  out[1] = (value >>> 16) & 0xff
  out[2] = (value >>> 8) & 0xff
  out[3] = value & 0xff
  return out
}

export function readUint32BE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'Truncated UInt32 header length field')
  }
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  )
}

export function toHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

export function fromHex(hex: string): Uint8Array {
  const cleaned = hex.trim().toLowerCase()
  if (cleaned.length % 2 !== 0 || !/^[0-9a-f]*$/.test(cleaned)) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'Invalid hex input')
  }
  const out = new Uint8Array(cleaned.length / 2)
  for (let i = 0; i < out.byteLength; i += 1) {
    out[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function toBase64(bytes: Uint8Array): string {
  let out = ''
  const len = bytes.byteLength
  let i = 0
  while (i + 2 < len) {
    const triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out +=
      BASE64_ALPHABET[(triple >>> 18) & 63] +
      BASE64_ALPHABET[(triple >>> 12) & 63] +
      BASE64_ALPHABET[(triple >>> 6) & 63] +
      BASE64_ALPHABET[triple & 63]
    i += 3
  }
  const rem = len - i
  if (rem === 1) {
    const v = bytes[i]
    out += BASE64_ALPHABET[(v >>> 2) & 63] + BASE64_ALPHABET[(v << 4) & 63] + '=='
  } else if (rem === 2) {
    const v = (bytes[i] << 8) | bytes[i + 1]
    out +=
      BASE64_ALPHABET[(v >>> 10) & 63] +
      BASE64_ALPHABET[(v >>> 4) & 63] +
      BASE64_ALPHABET[(v << 2) & 63] +
      '='
  }
  return out
}

export function fromBase64Strict(input: string): Uint8Array {
  if (typeof input !== 'string' || input.length === 0 || input.length % 4 !== 0) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'Invalid Base64 length')
  }
  let pad = 0
  if (input.endsWith('==')) pad = 2
  else if (input.endsWith('=')) pad = 1

  const byteLen = (input.length / 4) * 3 - pad
  const out = new Uint8Array(byteLen)
  let outIdx = 0

  for (let i = 0; i < input.length; i += 4) {
    const isLast = i + 4 === input.length
    const c0 = input.charCodeAt(i)
    const c1 = input.charCodeAt(i + 1)
    const c2 = input.charCodeAt(i + 2)
    const c3 = input.charCodeAt(i + 3)
    const v0 = c0 < 128 ? BASE64_DECODE_TABLE[c0] : -1
    const v1 = c1 < 128 ? BASE64_DECODE_TABLE[c1] : -1
    const v2 = isLast && pad === 2 && c2 === 61 ? 0 : c2 < 128 ? BASE64_DECODE_TABLE[c2] : -1
    const v3 = isLast && pad >= 1 && c3 === 61 ? 0 : c3 < 128 ? BASE64_DECODE_TABLE[c3] : -1
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new MobileSyncCodecError('INVALID_HEADER', 'Invalid Base64 character')
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < byteLen) out[outIdx++] = (triple >>> 16) & 0xff
    if (outIdx < byteLen) out[outIdx++] = (triple >>> 8) & 0xff
    if (outIdx < byteLen) out[outIdx++] = triple & 0xff
  }
  return out
}

export function sha256Hex(bytes: Uint8Array): string {
  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')
  return cryptoMod.createHash('sha256').update(bytes).digest('hex')
}

export function deriveMobileSyncKey(passphrase: string, salt: Uint8Array): Uint8Array {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new MobileSyncCodecError('INVALID_PASSPHRASE', 'Sync passphrase must be non-empty')
  }
  if (salt.byteLength !== MOBILE_SALT_BYTES) {
    throw new MobileSyncCodecError(
      'INVALID_HEADER',
      `Salt must be exactly ${MOBILE_SALT_BYTES} bytes`
    )
  }
  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')
  const key = cryptoMod.scryptSync(utf8Encode(passphrase), salt, MOBILE_KEY_LEN, {
    N: MOBILE_SCRYPT_N,
    r: MOBILE_SCRYPT_R,
    p: MOBILE_SCRYPT_P,
    maxmem: SCRYPT_MAXMEM
  })
  return new Uint8Array(key.buffer, key.byteOffset, key.byteLength)
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return leap ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

export function isValidIsoTimestamp(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const m = ISO_8601_TS_RE.exec(raw)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const h = Number(m[4])
  const mi = Number(m[5])
  const s = Number(m[6])
  if (
    mo < 1 ||
    mo > 12 ||
    d < 1 ||
    d > daysInMonth(y, mo) ||
    h < 0 ||
    h > 23 ||
    mi < 0 ||
    mi > 59 ||
    s < 0 ||
    s > 59
  ) {
    return false
  }
  if (m[7] !== 'Z') {
    const tzH = Number(m[9])
    const tzM = Number(m[10])
    if (tzH > 23 || tzM > 59) return false
  }
  return Number.isFinite(Date.parse(raw))
}

export function isValidIsoCalendarDate(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const m = ISO_DATE_RE.exec(raw)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  return y >= 1970 && y <= 2200 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo)
}

export function isValidMobileDraftFileName(fileName: string): boolean {
  if (
    typeof fileName !== 'string' ||
    fileName.length === 0 ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    /[\x00-\x1f\x7f]/.test(fileName)
  ) {
    return false
  }
  return MOBILE_DRAFT_FILENAME_REGEX.test(fileName)
}

export function isValidMobileProjectionFileName(fileName: string): boolean {
  if (
    typeof fileName !== 'string' ||
    fileName.length === 0 ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    /[\x00-\x1f\x7f]/.test(fileName)
  ) {
    return false
  }
  return MOBILE_PROJECTION_FILENAME_REGEX.test(fileName)
}

function formatUtcStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

export function buildMobileProjectionFileName(
  revision: number,
  now: Date,
  sha256: string
): string {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new MobileSyncCodecError('INVALID_FILENAME', `Invalid projection revision: ${revision}`)
  }
  const normalizedSha = sha256.trim().toLowerCase()
  if (!SHA256_HEX_RE.test(normalizedSha)) {
    throw new MobileSyncCodecError('INVALID_FILENAME', 'Projection SHA-256 must be 64 lowercase hex chars')
  }
  const fileName = `gildstep-mobile-proj-r${String(revision).padStart(6, '0')}-${formatUtcStamp(now)}-${normalizedSha.slice(0, 12)}.gsproj`
  if (!isValidMobileProjectionFileName(fileName)) {
    throw new MobileSyncCodecError('INVALID_FILENAME', `Generated projection filename invalid: ${fileName}`)
  }
  return fileName
}

export function buildMobileDraftFileName(deviceId: string, seq: number, sha256: string): string {
  const trimmedDeviceId = deviceId.trim()
  if (!DRAFT_DEVICE_ID_RE.test(trimmedDeviceId)) {
    throw new MobileSyncCodecError(
      'INVALID_FILENAME',
      `Draft deviceId must match /^[a-zA-Z0-9_-]{8,64}$/, got "${deviceId}"`
    )
  }
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > 99_999_999) {
    throw new MobileSyncCodecError('INVALID_FILENAME', `Draft seq must be 1..99999999, got ${seq}`)
  }
  const normalizedSha = sha256.trim().toLowerCase()
  if (!SHA256_HEX_RE.test(normalizedSha)) {
    throw new MobileSyncCodecError('INVALID_FILENAME', 'Draft SHA-256 must be 64 lowercase hex chars')
  }
  const fileName = `draft-${trimmedDeviceId}-${String(seq).padStart(8, '0')}-${normalizedSha.slice(0, 12)}.gsdraft`
  if (!isValidMobileDraftFileName(fileName)) {
    throw new MobileSyncCodecError('INVALID_FILENAME', `Generated draft filename invalid: ${fileName}`)
  }
  return fileName
}

// ---------------------------------------------------------------------------
// §6.2A Strict 16-Key Zero-Sensitive-Data Projection Manifest Validator
// ---------------------------------------------------------------------------

export function validateMobileProjectionManifest(
  rawInput: string | Record<string, unknown>
): MobileProjectionManifestV1 {
  let parsed: unknown
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput)
    } catch (err) {
      throw new MobileSyncCodecError('MANIFEST_INVALID', 'Invalid projection-manifest.json JSON', err)
    }
  } else {
    parsed = rawInput
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MobileSyncCodecError('MANIFEST_INVALID', 'Projection manifest must be a JSON object')
  }

  const obj = parsed as Record<string, unknown>
  const keys = Object.keys(obj)
  const extraKeys = keys.filter((k) => !ALLOWED_MANIFEST_KEY_SET.has(k))
  if (extraKeys.length > 0) {
    throw new MobileSyncCodecError(
      'MANIFEST_EXTRA_KEY',
      `Forbidden extra key(s) in mobile/projection-manifest.json: ${extraKeys.join(', ')}`
    )
  }

  if (
    obj.formatVersion !== 1 ||
    obj.packageKind !== 'mobile_readonly_projection' ||
    obj.app !== 'Gildstep' ||
    obj.profile !== 'real' ||
    obj.projectionSchemaVersion !== MOBILE_PROJECTION_SCHEMA_VERSION ||
    typeof obj.sourceLedgerSchemaVersion !== 'number' ||
    !Number.isSafeInteger(obj.sourceLedgerSchemaVersion) ||
    obj.sourceLedgerSchemaVersion < 1 ||
    typeof obj.revision !== 'number' ||
    !Number.isSafeInteger(obj.revision) ||
    obj.revision < 1 ||
    typeof obj.sourceLedgerSha256 !== 'string' ||
    !SHA256_HEX_RE.test(obj.sourceLedgerSha256) ||
    typeof obj.deviceId !== 'string' ||
    obj.deviceId.trim().length === 0 ||
    obj.deviceId.length > 128 ||
    typeof obj.deviceName !== 'string' ||
    obj.deviceName.trim().length === 0 ||
    obj.deviceName.length > 64 ||
    !isValidIsoTimestamp(obj.updatedAt) ||
    typeof obj.latestFile !== 'string' ||
    !isValidMobileProjectionFileName(obj.latestFile) ||
    typeof obj.sha256 !== 'string' ||
    !SHA256_HEX_RE.test(obj.sha256) ||
    typeof obj.sizeBytes !== 'number' ||
    !Number.isSafeInteger(obj.sizeBytes) ||
    obj.sizeBytes < 1 ||
    obj.sizeBytes > MOBILE_PROJECTION_MAX_BYTES ||
    obj.kdf !== 'scrypt' ||
    obj.cipher !== 'aes-256-gcm'
  ) {
    throw new MobileSyncCodecError(
      'MANIFEST_INVALID',
      'mobile/projection-manifest.json failed strict schema/allowlist validation'
    )
  }

  return {
    formatVersion: 1,
    packageKind: 'mobile_readonly_projection',
    app: 'Gildstep',
    profile: 'real',
    projectionSchemaVersion: 1,
    sourceLedgerSchemaVersion: obj.sourceLedgerSchemaVersion,
    revision: obj.revision,
    sourceLedgerSha256: obj.sourceLedgerSha256,
    deviceId: obj.deviceId,
    deviceName: obj.deviceName,
    updatedAt: obj.updatedAt,
    latestFile: obj.latestFile,
    sha256: obj.sha256,
    sizeBytes: obj.sizeBytes,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm'
  }
}

// ---------------------------------------------------------------------------
// §6.2B GSPROJ v1 Binary Codec
// Frame: [6B "GSPROJ"][4B UInt32BE headerLen][N B JSON Header][M B Ciphertext][16B AuthTag]
// AAD = first (10 + N) bytes
// ---------------------------------------------------------------------------

function validateProjectionHeader(raw: unknown): MobileProjectionHeaderV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'GSPROJ header must be a JSON object')
  }
  const h = raw as Record<string, unknown>
  if (
    h.magic !== GSPROJ_MAGIC ||
    h.version !== 1 ||
    h.kdf !== 'scrypt' ||
    h.scryptN !== MOBILE_SCRYPT_N ||
    h.scryptR !== MOBILE_SCRYPT_R ||
    h.scryptP !== MOBILE_SCRYPT_P ||
    h.keyLen !== MOBILE_KEY_LEN ||
    typeof h.saltBase64 !== 'string' ||
    typeof h.ivBase64 !== 'string' ||
    !isValidIsoTimestamp(h.createdAt) ||
    h.appId !== MOBILE_CRYPTO_APP_ID ||
    h.profile !== 'real' ||
    h.projectionSchemaVersion !== MOBILE_PROJECTION_SCHEMA_VERSION ||
    typeof h.sourceLedgerRevision !== 'number' ||
    !Number.isSafeInteger(h.sourceLedgerRevision) ||
    h.sourceLedgerRevision < 1 ||
    typeof h.sourceLedgerSha256 !== 'string' ||
    !SHA256_HEX_RE.test(h.sourceLedgerSha256) ||
    typeof h.compression !== 'string' ||
    !VALID_COMPRESSION_SET.has(h.compression)
  ) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'GSPROJ header failed strict validation')
  }
  const salt = fromBase64Strict(h.saltBase64)
  const iv = fromBase64Strict(h.ivBase64)
  if (salt.byteLength !== MOBILE_SALT_BYTES || iv.byteLength !== MOBILE_IV_BYTES) {
    throw new MobileSyncCodecError(
      'INVALID_HEADER',
      'GSPROJ header salt (16B) or iv (12B) length invalid'
    )
  }

  return {
    magic: GSPROJ_MAGIC,
    version: 1,
    kdf: 'scrypt',
    scryptN: MOBILE_SCRYPT_N,
    scryptR: MOBILE_SCRYPT_R,
    scryptP: MOBILE_SCRYPT_P,
    keyLen: MOBILE_KEY_LEN,
    saltBase64: h.saltBase64,
    ivBase64: h.ivBase64,
    createdAt: h.createdAt,
    appId: MOBILE_CRYPTO_APP_ID,
    profile: 'real',
    projectionSchemaVersion: MOBILE_PROJECTION_SCHEMA_VERSION,
    sourceLedgerRevision: h.sourceLedgerRevision,
    sourceLedgerSha256: h.sourceLedgerSha256,
    compression: h.compression as MobileProjectionCompression
  }
}

export function validateMobileProjectionPayload(raw: unknown): MobileProjectionPayloadV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ payload must be a JSON object')
  }
  const p = raw as Record<string, unknown>
  if (
    !isValidIsoTimestamp(p.generatedAt) ||
    !isValidIsoCalendarDate(p.asOfDate) ||
    typeof p.baseCurrency !== 'string' ||
    !VALID_CURRENCY_SET.has(p.baseCurrency) ||
    typeof p.displayCurrency !== 'string' ||
    !VALID_CURRENCY_SET.has(p.displayCurrency) ||
    p.privacyDefaultMasked !== true ||
    !p.overview ||
    typeof p.overview !== 'object' ||
    !p.cashMetrics ||
    typeof p.cashMetrics !== 'object' ||
    !Array.isArray(p.accounts) ||
    !Array.isArray(p.holdings) ||
    !Array.isArray(p.obligationsUpcoming) ||
    !Array.isArray(p.fxRatesSnapshot) ||
    !Array.isArray(p.acknowledgedDraftIds) ||
    !p.acknowledgedDraftIds.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ payload failed structural validation')
  }

  const ov = p.overview as Record<string, unknown>
  const cm = p.cashMetrics as Record<string, unknown>
  const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
  if (
    !isSafeInt(ov.netWorthBaseMinor) ||
    !isSafeInt(ov.totalAssetsBaseMinor) ||
    !isSafeInt(ov.portfolioMarketValueBaseMinor) ||
    !isSafeInt(ov.totalLiabilitiesBaseMinor) ||
    !isSafeInt(cm.cashTotalBaseMinor) ||
    !isSafeInt(cm.cashFrozenBaseMinor) ||
    !isSafeInt(cm.creditCardUnpaidBaseMinor) ||
    !isSafeInt(cm.mandatoryDue30dBaseMinor) ||
    (cm.trueInvestableCashBaseMinor !== null && !isSafeInt(cm.trueInvestableCashBaseMinor))
  ) {
    throw new MobileSyncCodecError(
      'INVALID_PAYLOAD',
      'GSPROJ monetary fields must be exact integer minor units'
    )
  }

  // Backward-compatible optional GSPROJ v1.1 rich mobile field validation
  if (p.payloadVersion !== undefined && p.payloadVersion !== 1 && p.payloadVersion !== 2) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ payloadVersion must be 1 or 2')
  }
  if (p.returnCalendar !== undefined) {
    const rc = p.returnCalendar as Record<string, unknown> | null
    if (!rc || typeof rc !== 'object' || Array.isArray(rc) || !Array.isArray(rc.months)) {
      throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ returnCalendar.months must be an array')
    }
  }
  if (p.performanceSeries !== undefined && !Array.isArray(p.performanceSeries)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ performanceSeries must be an array')
  }
  if (p.annualAttribution !== undefined) {
    const aa = p.annualAttribution as Record<string, unknown> | null
    if (
      !aa ||
      typeof aa !== 'object' ||
      Array.isArray(aa) ||
      typeof aa.year !== 'string' ||
      !isSafeInt(aa.marketPriceMinor) ||
      !isSafeInt(aa.dividendsInterestMinor) ||
      !isSafeInt(aa.fxImpactMinor) ||
      !isSafeInt(aa.feesTaxMinor) ||
      !isSafeInt(aa.netPnlMinor) ||
      typeof aa.reconciled !== 'boolean'
    ) {
      throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ annualAttribution failed validation')
    }
  }
  if (p.recentActivities !== undefined && !Array.isArray(p.recentActivities)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ recentActivities must be an array')
  }
  if (p.watchlist !== undefined && !Array.isArray(p.watchlist)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ watchlist must be an array')
  }
  if (p.goalsSummary !== undefined && !Array.isArray(p.goalsSummary)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ goalsSummary must be an array')
  }
  if (p.xraySummary !== undefined) {
    const xs = p.xraySummary as Record<string, unknown> | null
    if (
      !xs ||
      typeof xs !== 'object' ||
      Array.isArray(xs) ||
      !isSafeInt(xs.score) ||
      !isSafeInt(xs.passedCount) ||
      !isSafeInt(xs.totalCount) ||
      !Array.isArray(xs.topWarnings)
    ) {
      throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ xraySummary failed validation')
    }
  }
  if (p.latestResearchBriefs !== undefined && !Array.isArray(p.latestResearchBriefs)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ latestResearchBriefs must be an array')
  }

  return p as unknown as MobileProjectionPayloadV1
}

export interface EncodeHfprojInput {
  passphrase: string
  payload: MobileProjectionPayloadV1
  sourceLedgerRevision: number
  sourceLedgerSha256: string
  compression?: MobileProjectionCompression
  salt?: Uint8Array
  iv?: Uint8Array
  createdAt?: string
  now?: Date
}

export interface EncodeHfprojResult {
  frame: Uint8Array
  header: MobileProjectionHeaderV1
  headerJsonBytes: Uint8Array
  aadBytes: Uint8Array
  ciphertext: Uint8Array
  authTag: Uint8Array
  sha256: string
  sizeBytes: number
}

export function encodeHfproj(input: EncodeHfprojInput): EncodeHfprojResult {
  if (typeof input.passphrase !== 'string' || input.passphrase.length < 6) {
    throw new MobileSyncCodecError(
      'INVALID_PASSPHRASE',
      'Passphrase must be at least 6 characters for GSPROJ encoding'
    )
  }
  const validatedPayload = validateMobileProjectionPayload(input.payload)
  const normalizedLedgerSha = input.sourceLedgerSha256.trim().toLowerCase()
  if (!SHA256_HEX_RE.test(normalizedLedgerSha)) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'sourceLedgerSha256 must be 64 lowercase hex chars')
  }
  if (!Number.isSafeInteger(input.sourceLedgerRevision) || input.sourceLedgerRevision < 1) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'sourceLedgerRevision must be a safe integer >= 1')
  }

  const compression: MobileProjectionCompression = input.compression ?? 'none'
  if (!VALID_COMPRESSION_SET.has(compression)) {
    throw new MobileSyncCodecError('INVALID_HEADER', `Unsupported compression: ${String(compression)}`)
  }

  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')
  const salt = input.salt ? new Uint8Array(input.salt) : new Uint8Array(cryptoMod.randomBytes(MOBILE_SALT_BYTES))
  const iv = input.iv ? new Uint8Array(input.iv) : new Uint8Array(cryptoMod.randomBytes(MOBILE_IV_BYTES))
  if (salt.byteLength !== MOBILE_SALT_BYTES || iv.byteLength !== MOBILE_IV_BYTES) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'Salt must be 16 bytes and IV must be 12 bytes')
  }

  const createdAt = input.createdAt ?? (input.now ?? new Date()).toISOString()
  if (!isValidIsoTimestamp(createdAt)) {
    throw new MobileSyncCodecError('INVALID_HEADER', `Invalid createdAt ISO timestamp: ${createdAt}`)
  }

  const header: MobileProjectionHeaderV1 = {
    magic: GSPROJ_MAGIC,
    version: 1,
    kdf: 'scrypt',
    scryptN: MOBILE_SCRYPT_N,
    scryptR: MOBILE_SCRYPT_R,
    scryptP: MOBILE_SCRYPT_P,
    keyLen: MOBILE_KEY_LEN,
    saltBase64: toBase64(salt),
    ivBase64: toBase64(iv),
    createdAt,
    appId: MOBILE_CRYPTO_APP_ID,
    profile: 'real',
    projectionSchemaVersion: MOBILE_PROJECTION_SCHEMA_VERSION,
    sourceLedgerRevision: input.sourceLedgerRevision,
    sourceLedgerSha256: normalizedLedgerSha,
    compression
  }

  const headerJsonBytes = utf8Encode(JSON.stringify(header))
  if (headerJsonBytes.byteLength > GSPROJ_MAX_HEADER_BYTES) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'GSPROJ header exceeds maximum size')
  }
  const lenBytes = writeUint32BE(headerJsonBytes.byteLength)
  const aadBytes = concatBytes(GSPROJ_MAGIC_BYTES, lenBytes, headerJsonBytes)

  const payloadJsonBytes = utf8Encode(JSON.stringify(validatedPayload))
  let plaintextBytes = payloadJsonBytes
  if (compression === 'gzip') {
    const zlibMod = getNodeBuiltin<NodeZlibBuiltin>('node:zlib')
    const gz = zlibMod.gzipSync(payloadJsonBytes)
    plaintextBytes = new Uint8Array(gz.buffer, gz.byteOffset, gz.byteLength)
  }

  let derivedKey: Uint8Array | null = null
  try {
    derivedKey = deriveMobileSyncKey(input.passphrase, salt)
    const cipher = cryptoMod.createCipheriv('aes-256-gcm', derivedKey, iv)
    cipher.setAAD(aadBytes)
    const c1 = cipher.update(plaintextBytes)
    const c2 = cipher.final()
    const ciphertext = concatBytes(
      new Uint8Array(c1.buffer, c1.byteOffset, c1.byteLength),
      new Uint8Array(c2.buffer, c2.byteOffset, c2.byteLength)
    )
    const rawTag = cipher.getAuthTag()
    const authTag = new Uint8Array(rawTag.buffer, rawTag.byteOffset, rawTag.byteLength)
    const frame = concatBytes(aadBytes, ciphertext, authTag)

    if (frame.byteLength > MOBILE_PROJECTION_MAX_BYTES) {
      throw new MobileSyncCodecError(
        'FILE_TOO_LARGE',
        `GSPROJ frame exceeds maximum size (${MOBILE_PROJECTION_MAX_BYTES} bytes)`
      )
    }

    return {
      frame,
      header,
      headerJsonBytes,
      aadBytes,
      ciphertext,
      authTag,
      sha256: sha256Hex(frame),
      sizeBytes: frame.byteLength
    }
  } finally {
    derivedKey?.fill(0)
  }
}

export interface DecodeHfprojResult {
  header: MobileProjectionHeaderV1
  payload: MobileProjectionPayloadV1
  sha256: string
  sizeBytes: number
}

export function decodeHfproj(frame: Uint8Array, passphrase: string): DecodeHfprojResult {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new MobileSyncCodecError('INVALID_PASSPHRASE', 'Passphrase is required to decrypt .gsproj')
  }
  if (frame.byteLength > MOBILE_PROJECTION_MAX_BYTES) {
    throw new MobileSyncCodecError(
      'FILE_TOO_LARGE',
      `GSPROJ frame (${frame.byteLength} bytes) exceeds ${MOBILE_PROJECTION_MAX_BYTES} byte cap`
    )
  }
  const minBytes = GSPROJ_MAGIC_BYTES.byteLength + 4 + 2 + MOBILE_AUTH_TAG_BYTES
  if (frame.byteLength < minBytes) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'GSPROJ frame is truncated')
  }
  if (!bytesEqual(frame.subarray(0, GSPROJ_MAGIC_BYTES.byteLength), GSPROJ_MAGIC_BYTES)) {
    throw new MobileSyncCodecError('INVALID_MAGIC', 'Invalid GSPROJ magic prefix')
  }

  const headerLen = readUint32BE(frame, GSPROJ_MAGIC_BYTES.byteLength)
  const headerStart = GSPROJ_MAGIC_BYTES.byteLength + 4 // 10
  const headerEnd = headerStart + headerLen
  if (
    headerLen < 2 ||
    headerLen > GSPROJ_MAX_HEADER_BYTES ||
    headerEnd + MOBILE_AUTH_TAG_BYTES > frame.byteLength
  ) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'GSPROJ header length out of bounds')
  }

  const aadBytes = frame.subarray(0, headerEnd)
  let rawHeader: unknown
  try {
    rawHeader = JSON.parse(utf8Decode(frame.subarray(headerStart, headerEnd)))
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'Malformed UTF-8/JSON in GSPROJ header', err)
  }
  const header = validateProjectionHeader(rawHeader)
  const salt = fromBase64Strict(header.saltBase64)
  const iv = fromBase64Strict(header.ivBase64)

  const ciphertext = frame.subarray(headerEnd, frame.byteLength - MOBILE_AUTH_TAG_BYTES)
  const authTag = frame.subarray(frame.byteLength - MOBILE_AUTH_TAG_BYTES)

  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')
  let derivedKey: Uint8Array | null = null
  let plainBytes: Uint8Array
  try {
    derivedKey = deriveMobileSyncKey(passphrase, salt)
    const decipher = cryptoMod.createDecipheriv('aes-256-gcm', derivedKey, iv)
    decipher.setAAD(aadBytes)
    decipher.setAuthTag(authTag)
    try {
      const p1 = decipher.update(ciphertext)
      const p2 = decipher.final()
      plainBytes = concatBytes(
        new Uint8Array(p1.buffer, p1.byteOffset, p1.byteLength),
        new Uint8Array(p2.buffer, p2.byteOffset, p2.byteLength)
      )
    } catch (err) {
      throw new MobileSyncCodecError(
        'DECRYPT_FAILED',
        'GSPROJ decryption failed: wrong passphrase or tampered frame/AAD/tag',
        err
      )
    }
  } finally {
    derivedKey?.fill(0)
  }

  if (header.compression === 'gzip') {
    try {
      const zlibMod = getNodeBuiltin<NodeZlibBuiltin>('node:zlib')
      const inflated = zlibMod.gunzipSync(plainBytes, {
        maxOutputLength: MOBILE_PROJECTION_MAX_DECOMPRESSED_BYTES
      })
      plainBytes = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
    } catch (err) {
      throw new MobileSyncCodecError(
        'INVALID_PAYLOAD',
        'GSPROJ gzip decompression failed or exceeded safety cap',
        err
      )
    }
  }

  let parsedPayload: unknown
  try {
    parsedPayload = JSON.parse(utf8Decode(plainBytes))
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSPROJ decrypted payload is not valid JSON', err)
  }

  const payload = validateMobileProjectionPayload(parsedPayload)
  return {
    header,
    payload,
    sha256: sha256Hex(frame),
    sizeBytes: frame.byteLength
  }
}

// ---------------------------------------------------------------------------
// §6.3B GSDRAFT v1 Binary Codec
// Frame: [7B "GSDRAFT"][4B UInt32BE headerLen][N B JSON Header][M B Ciphertext][16B AuthTag]
// AAD = first (11 + N) bytes, max total frame = 256 KiB
// ---------------------------------------------------------------------------

function validateDraftHeader(raw: unknown): MobileDraftHeaderV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'GSDRAFT header must be a JSON object')
  }
  const h = raw as Record<string, unknown>
  if (
    h.magic !== GSDRAFT_MAGIC ||
    h.version !== 1 ||
    h.kdf !== 'scrypt' ||
    h.scryptN !== MOBILE_SCRYPT_N ||
    h.scryptR !== MOBILE_SCRYPT_R ||
    h.scryptP !== MOBILE_SCRYPT_P ||
    h.keyLen !== MOBILE_KEY_LEN ||
    typeof h.saltBase64 !== 'string' ||
    typeof h.ivBase64 !== 'string' ||
    !isValidIsoTimestamp(h.createdAt) ||
    h.appId !== MOBILE_CRYPTO_APP_ID ||
    h.profile !== 'real' ||
    h.draftSchemaVersion !== MOBILE_DRAFT_SCHEMA_VERSION ||
    typeof h.deviceId !== 'string' ||
    !DRAFT_DEVICE_ID_RE.test(h.deviceId) ||
    typeof h.seq !== 'number' ||
    !Number.isSafeInteger(h.seq) ||
    h.seq < 1 ||
    h.seq > 99_999_999 ||
    typeof h.draftId !== 'string' ||
    h.draftId.trim().length < 8 ||
    h.draftId.length > 128
  ) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'GSDRAFT header failed strict validation')
  }

  const salt = fromBase64Strict(h.saltBase64)
  const iv = fromBase64Strict(h.ivBase64)
  if (salt.byteLength !== MOBILE_SALT_BYTES || iv.byteLength !== MOBILE_IV_BYTES) {
    throw new MobileSyncCodecError(
      'INVALID_HEADER',
      'GSDRAFT header salt (16B) or iv (12B) length invalid'
    )
  }

  return {
    magic: GSDRAFT_MAGIC,
    version: 1,
    kdf: 'scrypt',
    scryptN: MOBILE_SCRYPT_N,
    scryptR: MOBILE_SCRYPT_R,
    scryptP: MOBILE_SCRYPT_P,
    keyLen: MOBILE_KEY_LEN,
    saltBase64: h.saltBase64,
    ivBase64: h.ivBase64,
    createdAt: h.createdAt,
    appId: MOBILE_CRYPTO_APP_ID,
    profile: 'real',
    draftSchemaVersion: MOBILE_DRAFT_SCHEMA_VERSION,
    deviceId: h.deviceId,
    seq: h.seq,
    draftId: h.draftId
  }
}

export function validateMobileDraftPayload(raw: unknown): MobileDraftPayloadV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSDRAFT payload must be a JSON object')
  }
  const p = raw as Record<string, unknown>
  if (
    typeof p.draftId !== 'string' ||
    p.draftId.trim().length < 8 ||
    p.draftId.length > 128 ||
    typeof p.idempotencyKey !== 'string' ||
    p.idempotencyKey.trim().length === 0 ||
    p.idempotencyKey.length > 128 ||
    typeof p.deviceId !== 'string' ||
    !DRAFT_DEVICE_ID_RE.test(p.deviceId) ||
    !isValidIsoTimestamp(p.createdAt) ||
    typeof p.baseLedgerRevision !== 'number' ||
    !Number.isSafeInteger(p.baseLedgerRevision) ||
    p.baseLedgerRevision < 0 ||
    typeof p.draftKind !== 'string' ||
    !VALID_DRAFT_KIND_SET.has(p.draftKind) ||
    !p.payload ||
    typeof p.payload !== 'object' ||
    Array.isArray(p.payload)
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSDRAFT payload envelope failed validation')
  }

  const draftKind = p.draftKind as MobileDraftKind
  const isMutationDraft =
    draftKind === 'edit_activity_draft' || draftKind === 'reverse_activity_draft'

  const entry = p.payload as Record<string, unknown>

  if (isMutationDraft) {
    if (
      typeof entry.targetEventId !== 'string' ||
      entry.targetEventId.trim().length === 0 ||
      entry.targetEventId.length > 128
    ) {
      throw new MobileSyncCodecError(
        'INVALID_PAYLOAD',
        `GSDRAFT ${draftKind} requires a non-empty targetEventId`
      )
    }
    if (
      entry.eventDate !== undefined &&
      entry.eventDate !== null &&
      !isValidIsoCalendarDate(entry.eventDate)
    ) {
      throw new MobileSyncCodecError(
        'INVALID_PAYLOAD',
        'GSDRAFT entry eventDate must be a valid YYYY-MM-DD date'
      )
    }
    if (
      entry.currency !== undefined &&
      entry.currency !== null &&
      (typeof entry.currency !== 'string' || !VALID_CURRENCY_SET.has(entry.currency))
    ) {
      throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSDRAFT entry currency is invalid')
    }
    if (
      entry.amountMinor !== undefined &&
      entry.amountMinor !== null &&
      (typeof entry.amountMinor !== 'number' || !Number.isSafeInteger(entry.amountMinor))
    ) {
      throw new MobileSyncCodecError(
        'INVALID_PAYLOAD',
        'GSDRAFT entry amountMinor must be a safe integer'
      )
    }
  } else if (
    !isValidIsoCalendarDate(entry.eventDate) ||
    typeof entry.currency !== 'string' ||
    !VALID_CURRENCY_SET.has(entry.currency) ||
    typeof entry.amountMinor !== 'number' ||
    !Number.isSafeInteger(entry.amountMinor)
  ) {
    throw new MobileSyncCodecError(
      'INVALID_PAYLOAD',
      'GSDRAFT entry payload requires valid eventDate, currency, and integer amountMinor'
    )
  }

  if (
    entry.quantityScaled !== undefined &&
    entry.quantityScaled !== null &&
    (typeof entry.quantityScaled !== 'number' || !Number.isSafeInteger(entry.quantityScaled))
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'quantityScaled must be a safe integer')
  }
  if (
    entry.unitPriceScaled !== undefined &&
    entry.unitPriceScaled !== null &&
    (typeof entry.unitPriceScaled !== 'number' || !Number.isSafeInteger(entry.unitPriceScaled))
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'unitPriceScaled must be a safe integer')
  }
  if (
    entry.priceScaled !== undefined &&
    entry.priceScaled !== null &&
    (typeof entry.priceScaled !== 'number' || !Number.isSafeInteger(entry.priceScaled))
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'priceScaled must be a safe integer')
  }
  if (
    entry.feeMinor !== undefined &&
    entry.feeMinor !== null &&
    (typeof entry.feeMinor !== 'number' || !Number.isSafeInteger(entry.feeMinor) || entry.feeMinor < 0)
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'feeMinor must be a non-negative safe integer')
  }
  if (
    entry.taxMinor !== undefined &&
    entry.taxMinor !== null &&
    (typeof entry.taxMinor !== 'number' || !Number.isSafeInteger(entry.taxMinor) || entry.taxMinor < 0)
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'taxMinor must be a non-negative safe integer')
  }
  if (
    entry.reason !== undefined &&
    entry.reason !== null &&
    (typeof entry.reason !== 'string' || entry.reason.length > 500)
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'reason must be a string up to 500 characters')
  }

  const resolvedEventDate =
    typeof entry.eventDate === 'string' ? entry.eventDate : (p.createdAt as string).slice(0, 10)
  const resolvedCurrency: CurrencyCode =
    typeof entry.currency === 'string' && VALID_CURRENCY_SET.has(entry.currency)
      ? (entry.currency as CurrencyCode)
      : 'CNY'
  const resolvedAmountMinor =
    typeof entry.amountMinor === 'number' && Number.isSafeInteger(entry.amountMinor)
      ? entry.amountMinor
      : 0

  return {
    draftId: p.draftId,
    idempotencyKey: p.idempotencyKey,
    deviceId: p.deviceId,
    createdAt: p.createdAt,
    baseLedgerRevision: p.baseLedgerRevision,
    draftKind,
    payload: {
      eventDate: resolvedEventDate,
      currency: resolvedCurrency,
      amountMinor: resolvedAmountMinor,
      ...(entry.eventType !== undefined ? { eventType: entry.eventType as MobileDraftPayloadV1['payload']['eventType'] } : {}),
      ...(entry.symbol !== undefined ? { symbol: typeof entry.symbol === 'string' ? entry.symbol : null } : {}),
      ...(entry.market !== undefined ? { market: entry.market as MobileDraftPayloadV1['payload']['market'] } : {}),
      ...(entry.quantityScaled !== undefined ? { quantityScaled: entry.quantityScaled as number | null } : {}),
      ...(entry.unitPriceScaled !== undefined ? { unitPriceScaled: entry.unitPriceScaled as number | null } : {}),
      ...(entry.priceScaled !== undefined ? { priceScaled: entry.priceScaled as number | null } : {}),
      ...(entry.feeMinor !== undefined ? { feeMinor: entry.feeMinor as number | null } : {}),
      ...(entry.taxMinor !== undefined ? { taxMinor: entry.taxMinor as number | null } : {}),
      ...(entry.accountRefId !== undefined ? { accountRefId: typeof entry.accountRefId === 'string' ? entry.accountRefId : null } : {}),
      ...(entry.assetId !== undefined ? { assetId: typeof entry.assetId === 'string' ? entry.assetId : null } : {}),
      ...(entry.relatedEventId !== undefined ? { relatedEventId: typeof entry.relatedEventId === 'string' ? entry.relatedEventId : null } : {}),
      ...(entry.targetEventId !== undefined ? { targetEventId: typeof entry.targetEventId === 'string' ? entry.targetEventId.trim() : null } : {}),
      ...(entry.reason !== undefined ? { reason: typeof entry.reason === 'string' ? entry.reason : null } : {}),
      ...(entry.strategyTag !== undefined ? { strategyTag: typeof entry.strategyTag === 'string' ? entry.strategyTag : null } : {}),
      ...(entry.emotionTag !== undefined ? { emotionTag: typeof entry.emotionTag === 'string' ? entry.emotionTag : null } : {}),
      ...(entry.note !== undefined ? { note: typeof entry.note === 'string' ? entry.note : null } : {})
    }
  }
}

export interface EncodeHfdraftInput {
  passphrase: string
  payload: MobileDraftPayloadV1
  seq: number
  salt?: Uint8Array
  iv?: Uint8Array
  createdAt?: string
  now?: Date
}

export interface EncodeHfdraftResult {
  frame: Uint8Array
  header: MobileDraftHeaderV1
  headerJsonBytes: Uint8Array
  aadBytes: Uint8Array
  ciphertext: Uint8Array
  authTag: Uint8Array
  sha256: string
  sizeBytes: number
  fileName: string
}

export function encodeHfdraft(input: EncodeHfdraftInput): EncodeHfdraftResult {
  if (typeof input.passphrase !== 'string' || input.passphrase.length < 6) {
    throw new MobileSyncCodecError(
      'INVALID_PASSPHRASE',
      'Passphrase must be at least 6 characters for GSDRAFT encoding'
    )
  }
  const validatedPayload = validateMobileDraftPayload(input.payload)
  if (!Number.isSafeInteger(input.seq) || input.seq < 1 || input.seq > 99_999_999) {
    throw new MobileSyncCodecError('INVALID_HEADER', `Draft seq must be 1..99999999, got ${input.seq}`)
  }

  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')
  const salt = input.salt ? new Uint8Array(input.salt) : new Uint8Array(cryptoMod.randomBytes(MOBILE_SALT_BYTES))
  const iv = input.iv ? new Uint8Array(input.iv) : new Uint8Array(cryptoMod.randomBytes(MOBILE_IV_BYTES))
  if (salt.byteLength !== MOBILE_SALT_BYTES || iv.byteLength !== MOBILE_IV_BYTES) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'Salt must be 16 bytes and IV must be 12 bytes')
  }

  const createdAt = input.createdAt ?? (input.now ?? new Date()).toISOString()
  if (!isValidIsoTimestamp(createdAt)) {
    throw new MobileSyncCodecError('INVALID_HEADER', `Invalid createdAt ISO timestamp: ${createdAt}`)
  }

  const header: MobileDraftHeaderV1 = {
    magic: GSDRAFT_MAGIC,
    version: 1,
    kdf: 'scrypt',
    scryptN: MOBILE_SCRYPT_N,
    scryptR: MOBILE_SCRYPT_R,
    scryptP: MOBILE_SCRYPT_P,
    keyLen: MOBILE_KEY_LEN,
    saltBase64: toBase64(salt),
    ivBase64: toBase64(iv),
    createdAt,
    appId: MOBILE_CRYPTO_APP_ID,
    profile: 'real',
    draftSchemaVersion: MOBILE_DRAFT_SCHEMA_VERSION,
    deviceId: validatedPayload.deviceId,
    seq: input.seq,
    draftId: validatedPayload.draftId
  }

  const headerJsonBytes = utf8Encode(JSON.stringify(header))
  if (headerJsonBytes.byteLength > GSDRAFT_MAX_HEADER_BYTES) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'GSDRAFT header exceeds maximum size')
  }
  const lenBytes = writeUint32BE(headerJsonBytes.byteLength)
  const aadBytes = concatBytes(GSDRAFT_MAGIC_BYTES, lenBytes, headerJsonBytes)
  const payloadJsonBytes = utf8Encode(JSON.stringify(validatedPayload))

  let derivedKey: Uint8Array | null = null
  try {
    derivedKey = deriveMobileSyncKey(input.passphrase, salt)
    const cipher = cryptoMod.createCipheriv('aes-256-gcm', derivedKey, iv)
    cipher.setAAD(aadBytes)
    const c1 = cipher.update(payloadJsonBytes)
    const c2 = cipher.final()
    const ciphertext = concatBytes(
      new Uint8Array(c1.buffer, c1.byteOffset, c1.byteLength),
      new Uint8Array(c2.buffer, c2.byteOffset, c2.byteLength)
    )
    const rawTag = cipher.getAuthTag()
    const authTag = new Uint8Array(rawTag.buffer, rawTag.byteOffset, rawTag.byteLength)
    const frame = concatBytes(aadBytes, ciphertext, authTag)

    if (frame.byteLength > MOBILE_DRAFT_MAX_BYTES) {
      throw new MobileSyncCodecError(
        'FILE_TOO_LARGE',
        `GSDRAFT frame (${frame.byteLength} bytes) exceeds 256 KiB cap (${MOBILE_DRAFT_MAX_BYTES} bytes)`
      )
    }

    const sha256 = sha256Hex(frame)
    const fileName = buildMobileDraftFileName(validatedPayload.deviceId, input.seq, sha256)

    return {
      frame,
      header,
      headerJsonBytes,
      aadBytes,
      ciphertext,
      authTag,
      sha256,
      sizeBytes: frame.byteLength,
      fileName
    }
  } finally {
    derivedKey?.fill(0)
  }
}

export interface DecodeHfdraftResult {
  header: MobileDraftHeaderV1
  payload: MobileDraftPayloadV1
  sha256: string
  sizeBytes: number
}

export function decodeHfdraft(frame: Uint8Array, passphrase: string): DecodeHfdraftResult {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new MobileSyncCodecError('INVALID_PASSPHRASE', 'Passphrase is required to decrypt .gsdraft')
  }
  if (frame.byteLength > MOBILE_DRAFT_MAX_BYTES) {
    throw new MobileSyncCodecError(
      'FILE_TOO_LARGE',
      `GSDRAFT frame (${frame.byteLength} bytes) exceeds 256 KiB cap (${MOBILE_DRAFT_MAX_BYTES} bytes)`
    )
  }
  const minBytes = GSDRAFT_MAGIC_BYTES.byteLength + 4 + 2 + MOBILE_AUTH_TAG_BYTES
  if (frame.byteLength < minBytes) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'GSDRAFT frame is truncated')
  }
  if (!bytesEqual(frame.subarray(0, GSDRAFT_MAGIC_BYTES.byteLength), GSDRAFT_MAGIC_BYTES)) {
    throw new MobileSyncCodecError('INVALID_MAGIC', 'Invalid GSDRAFT magic prefix')
  }

  const headerLen = readUint32BE(frame, GSDRAFT_MAGIC_BYTES.byteLength)
  const headerStart = GSDRAFT_MAGIC_BYTES.byteLength + 4 // 11
  const headerEnd = headerStart + headerLen
  if (
    headerLen < 2 ||
    headerLen > GSDRAFT_MAX_HEADER_BYTES ||
    headerEnd + MOBILE_AUTH_TAG_BYTES > frame.byteLength
  ) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'GSDRAFT header length out of bounds')
  }

  const aadBytes = frame.subarray(0, headerEnd)
  let rawHeader: unknown
  try {
    rawHeader = JSON.parse(utf8Decode(frame.subarray(headerStart, headerEnd)))
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'Malformed UTF-8/JSON in GSDRAFT header', err)
  }
  const header = validateDraftHeader(rawHeader)
  const salt = fromBase64Strict(header.saltBase64)
  const iv = fromBase64Strict(header.ivBase64)

  const ciphertext = frame.subarray(headerEnd, frame.byteLength - MOBILE_AUTH_TAG_BYTES)
  const authTag = frame.subarray(frame.byteLength - MOBILE_AUTH_TAG_BYTES)

  const cryptoMod = getNodeBuiltin<NodeCryptoBuiltin>('node:crypto')
  let derivedKey: Uint8Array | null = null
  let plainBytes: Uint8Array
  try {
    derivedKey = deriveMobileSyncKey(passphrase, salt)
    const decipher = cryptoMod.createDecipheriv('aes-256-gcm', derivedKey, iv)
    decipher.setAAD(aadBytes)
    decipher.setAuthTag(authTag)
    try {
      const p1 = decipher.update(ciphertext)
      const p2 = decipher.final()
      plainBytes = concatBytes(
        new Uint8Array(p1.buffer, p1.byteOffset, p1.byteLength),
        new Uint8Array(p2.buffer, p2.byteOffset, p2.byteLength)
      )
    } catch (err) {
      throw new MobileSyncCodecError(
        'DECRYPT_FAILED',
        'GSDRAFT decryption failed: wrong passphrase or tampered frame/AAD/tag',
        err
      )
    }
  } finally {
    derivedKey?.fill(0)
  }

  let parsedPayload: unknown
  try {
    parsedPayload = JSON.parse(utf8Decode(plainBytes))
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'GSDRAFT decrypted payload is not valid JSON', err)
  }
  const payload = validateMobileDraftPayload(parsedPayload)

  // Strict authenticated Header <-> Payload identity binding (§6.3C)
  if (header.draftId !== payload.draftId || header.deviceId !== payload.deviceId) {
    throw new MobileSyncCodecError(
      'HEADER_PAYLOAD_MISMATCH',
      'GSDRAFT header draftId/deviceId does not match decrypted payload'
    )
  }

  return {
    header,
    payload,
    sha256: sha256Hex(frame),
    sizeBytes: frame.byteLength
  }
}

/**
 * Validates the unencrypted GSDRAFT binary frame envelope & authenticated header metadata
 * WITHOUT decrypting the payload (used by the LAN Wi-Fi intake endpoint before queuing into `inbox/`).
 */
export function inspectHfdraftHeader(frame: Uint8Array): {
  header: MobileDraftHeaderV1
  sha256: string
  sizeBytes: number
} {
  if (frame.byteLength > MOBILE_DRAFT_MAX_BYTES) {
    throw new MobileSyncCodecError(
      'FILE_TOO_LARGE',
      `GSDRAFT frame (${frame.byteLength} bytes) exceeds 256 KiB cap (${MOBILE_DRAFT_MAX_BYTES} bytes)`
    )
  }
  const minBytes = GSDRAFT_MAGIC_BYTES.byteLength + 4 + 2 + MOBILE_AUTH_TAG_BYTES
  if (frame.byteLength < minBytes) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'GSDRAFT frame is truncated')
  }
  if (!bytesEqual(frame.subarray(0, GSDRAFT_MAGIC_BYTES.byteLength), GSDRAFT_MAGIC_BYTES)) {
    throw new MobileSyncCodecError('INVALID_MAGIC', 'Invalid GSDRAFT magic prefix')
  }
  const headerLen = readUint32BE(frame, GSDRAFT_MAGIC_BYTES.byteLength)
  const headerStart = GSDRAFT_MAGIC_BYTES.byteLength + 4
  const headerEnd = headerStart + headerLen
  if (
    headerLen < 2 ||
    headerLen > GSDRAFT_MAX_HEADER_BYTES ||
    headerEnd + MOBILE_AUTH_TAG_BYTES > frame.byteLength
  ) {
    throw new MobileSyncCodecError('INVALID_FRAME', 'GSDRAFT header length out of bounds')
  }
  let rawHeader: unknown
  try {
    rawHeader = JSON.parse(utf8Decode(frame.subarray(headerStart, headerEnd)))
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_HEADER', 'Malformed UTF-8/JSON in GSDRAFT header', err)
  }
  const header = validateDraftHeader(rawHeader)
  return {
    header,
    sha256: sha256Hex(frame),
    sizeBytes: frame.byteLength
  }
}

// ---------------------------------------------------------------------------
// Zero-Secret Mobile Pairing URI Builder & Sanitizer
// ---------------------------------------------------------------------------

export function sanitizeWebdavForPairing(rawUrl: string): {
  origin: string | null
  basePath: string | null
} {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { origin: null, basePath: null }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { origin: null, basePath: null }
    }
    // Strictly strip username, password, query, and hash — NEVER embed secrets!
    const host = parsed.hostname.toLowerCase()
    if (!host) return { origin: null, basePath: null }
    const portSuffix = parsed.port ? `:${parsed.port}` : ''
    const origin = `${parsed.protocol.toLowerCase()}//${host}${portSuffix}`
    const basePath = parsed.pathname.replace(/\/+$/, '') || '/'
    return { origin, basePath }
  } catch {
    return { origin: null, basePath: null }
  }
}

export function sanitizeFolderHintForPairing(rawFolderPath: string): string {
  const trimmed = rawFolderPath.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return 'Gildstep-Sync'
  const segments = trimmed.split(/[\\/]+/).filter(Boolean)
  const last = segments[segments.length - 1] ?? 'Gildstep-Sync'
  const safe = last.replace(/[^a-zA-Z0-9._\u4e00-\u9fa5 -]/g, '').trim().slice(0, 48)
  return safe && safe !== '.' && safe !== '..' ? safe : 'Gildstep-Sync'
}

export function buildMobilePairingUri(meta: MobilePairingSanitizedMeta): string {
  const params = new URLSearchParams()
  params.set('v', '1')
  params.set('app', MOBILE_CRYPTO_APP_ID)
  params.set('ch', meta.channel)
  params.set('dn', meta.deviceName.slice(0, 32))
  params.set('cs', MOBILE_CRYPTO_SPEC_LABEL)

  if (meta.channel === 'webdav') {
    if (meta.webdavOrigin) {
      // Re-sanitize defensively so userinfo/query/hash can never slip through
      const reSanitized = sanitizeWebdavForPairing(meta.webdavOrigin)
      if (reSanitized.origin) {
        params.set('wo', reSanitized.origin)
      }
    }
    if (meta.webdavBasePath) {
      const cleanPath = meta.webdavBasePath.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/'
      params.set('wp', cleanPath)
    }
    if (meta.webdavRemoteDir) {
      const cleanDir = meta.webdavRemoteDir
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '')
        .slice(0, 64)
      if (cleanDir && !cleanDir.includes('..')) {
        params.set('wd', cleanDir)
      }
    }
    if (meta.allowLocalHttpWebdav) {
      params.set('lan', '1')
    }
  } else {
    params.set('fh', sanitizeFolderHintForPairing(meta.folderHint ?? 'Gildstep-Sync'))
  }

  return `gildstep://pair/v1?${params.toString()}`
}

export function parseMobilePairingUri(uri: string): MobilePairingSanitizedMeta {
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Invalid mobile pairing URI', err)
  }
  if (parsed.protocol !== 'gildstep:' || parsed.hostname !== 'pair' || parsed.pathname !== '/v1') {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Unsupported pairing URI scheme or path')
  }
  if (parsed.username || parsed.password) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Pairing URI must never contain embedded credentials')
  }

  const sp = parsed.searchParams
  const version = sp.get('v')
  const appId = sp.get('app')
  const ch = sp.get('ch')
  const dn = sp.get('dn')
  const cs = sp.get('cs')

  if (
    version !== '1' ||
    appId !== MOBILE_CRYPTO_APP_ID ||
    (ch !== 'folder' && ch !== 'webdav') ||
    !dn ||
    cs !== MOBILE_CRYPTO_SPEC_LABEL
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Pairing URI missing required protocol parameters')
  }

  // Reject any forbidden secret query parameters outright
  for (const key of sp.keys()) {
    if (/(pass|pwd|secret|token|pin|auth|key|user)/i.test(key)) {
      throw new MobileSyncCodecError(
        'INVALID_PAYLOAD',
        `Forbidden credential parameter "${key}" in pairing URI`
      )
    }
  }

  const rawOrigin = sp.get('wo')
  const sanitizedDav = rawOrigin ? sanitizeWebdavForPairing(rawOrigin) : { origin: null, basePath: null }

  return {
    protocolVersion: 1,
    appId: MOBILE_CRYPTO_APP_ID,
    channel: ch,
    deviceName: dn,
    webdavOrigin: ch === 'webdav' ? sanitizedDav.origin : null,
    webdavBasePath: ch === 'webdav' ? (sp.get('wp') || '/') : null,
    webdavRemoteDir: ch === 'webdav' ? (sp.get('wd') || 'Gildstep-Sync') : null,
    allowLocalHttpWebdav: ch === 'webdav' && sp.get('lan') === '1',
    folderHint: ch === 'folder' ? sanitizeFolderHintForPairing(sp.get('fh') ?? 'Gildstep-Sync') : null,
    cryptoSpec: MOBILE_CRYPTO_SPEC_LABEL,
    passphraseRequiredOnDevice: true
  }
}

function isAllowedLanPairingHost(host: string): boolean {
  const lower = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (!lower) return false
  if (lower.startsWith('169.254.') || lower.startsWith('fe80:')) return false
  if (lower === '127.0.0.1' || lower === 'localhost' || lower === '::1') return true
  if (lower.startsWith('10.') || lower.startsWith('192.168.')) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(lower)) return true
  return false
}

const LAN_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/

/**
 * Builds an opt-in LAN Wi-Fi pairing URI carrying the ephemeral per-session `lanToken`
 * and local LAN URL — strictly NEVER containing the sync passphrase, PIN, or WebDAV password!
 */
export function buildLanSyncPairingUri(meta: LanSyncPairingMeta): string {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(meta.lanUrl.trim())
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Invalid LAN sync URL', err)
  }
  if (
    parsedUrl.protocol !== 'http:' ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash ||
    !isAllowedLanPairingHost(parsedUrl.hostname)
  ) {
    throw new MobileSyncCodecError(
      'INVALID_PAYLOAD',
      'LAN sync URL must be a clean local RFC1918/loopback http:// origin without credentials'
    )
  }
  if (!LAN_TOKEN_RE.test(meta.lanToken)) {
    throw new MobileSyncCodecError(
      'INVALID_PAYLOAD',
      'LAN sync ephemeral token must be 32..128 URL-safe characters'
    )
  }

  const cleanOrigin = `http://${parsedUrl.hostname}${parsedUrl.port ? `:${parsedUrl.port}` : ''}`
  const params = new URLSearchParams()
  params.set('channel', 'lan')
  params.set('lanUrl', cleanOrigin)
  params.set('lanToken', meta.lanToken)
  params.set('v', '1')
  params.set('app', MOBILE_CRYPTO_APP_ID)
  params.set('dn', meta.deviceName.slice(0, 32))
  params.set('cs', MOBILE_CRYPTO_SPEC_LABEL)
  return `gildstep://pair/v1?${params.toString()}`
}

export function parseLanSyncPairingUri(uri: string): LanSyncPairingMeta {
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Invalid LAN pairing URI', err)
  }
  if (parsed.protocol !== 'gildstep:' || parsed.hostname !== 'pair' || parsed.pathname !== '/v1') {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Unsupported pairing URI scheme or path')
  }
  if (parsed.username || parsed.password) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Pairing URI must never contain embedded credentials')
  }
  const sp = parsed.searchParams
  for (const key of sp.keys()) {
    if (key === 'lanToken') continue
    if (/(pass|pwd|secret|token|pin|auth|key|user)/i.test(key)) {
      throw new MobileSyncCodecError(
        'INVALID_PAYLOAD',
        `Forbidden secret parameter "${key}" in LAN pairing URI`
      )
    }
  }
  const channel = sp.get('channel')
  const lanUrl = sp.get('lanUrl')
  const lanToken = sp.get('lanToken')
  const version = sp.get('v')
  const appId = sp.get('app')
  const dn = sp.get('dn')
  const cs = sp.get('cs')
  if (
    channel !== 'lan' ||
    !lanUrl ||
    !lanToken ||
    !LAN_TOKEN_RE.test(lanToken) ||
    version !== '1' ||
    appId !== MOBILE_CRYPTO_APP_ID ||
    !dn ||
    cs !== MOBILE_CRYPTO_SPEC_LABEL
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'LAN pairing URI missing required parameters')
  }
  let parsedLan: URL
  try {
    parsedLan = new URL(lanUrl)
  } catch (err) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'Invalid lanUrl inside LAN pairing URI', err)
  }
  if (
    parsedLan.protocol !== 'http:' ||
    parsedLan.username ||
    parsedLan.password ||
    !isAllowedLanPairingHost(parsedLan.hostname)
  ) {
    throw new MobileSyncCodecError('INVALID_PAYLOAD', 'lanUrl must point to a local LAN/loopback host')
  }
  return {
    protocolVersion: 1,
    appId: MOBILE_CRYPTO_APP_ID,
    channel: 'lan',
    deviceName: dn,
    lanUrl: `http://${parsedLan.hostname}${parsedLan.port ? `:${parsedLan.port}` : ''}`,
    lanToken,
    cryptoSpec: MOBILE_CRYPTO_SPEC_LABEL,
    passphraseRequiredOnDevice: true
  }
}
