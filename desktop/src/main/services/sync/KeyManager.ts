// Operation Log v1 Cryptographic Core & Key Ring Manager for Gildstep v1.0.0.
// Implements docs/sync-protocol-v1.md §3 with 100% byte-for-byte parity against
// docs/sync-crypto-golden-vectors.json (Node crypto <-> Android Kotlin BouncyCastle 1.79).

import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { canonicalJsonStringify } from '../../../shared/engine/ledger'

export const SCRYPT_N = 16384 as const
export const SCRYPT_R = 8 as const
export const SCRYPT_P = 1 as const
export const SCRYPT_KEY_LEN = 32 as const
export const SCRYPT_SALT_BYTES = 16 as const
export const GCM_IV_BYTES = 12 as const
export const GCM_TAG_BYTES = 16 as const
export const SCRYPT_MAX_ESTIMATED_MEM = 32 * 1024 * 1024
export const SCRYPT_MAXMEM = 64 * 1024 * 1024

export const GSOP1_MAGIC = Buffer.from('GSOP1', 'ascii')
export const GSBACKUP_MAGIC = Buffer.from('GSBACKUP', 'ascii')
export const GSOP1_MAX_HEADER_BYTES = 16 * 1024
export const GSOP1_MAX_PACKET_BYTES = 64 * 1024 * 1024
export const GSBACKUP_MAX_HEADER_BYTES = 64 * 1024
export const GSBACKUP_MAX_FILE_BYTES = 256 * 1024 * 1024
export const GSOP1_MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024

// Fixed RFC 8410 ASN.1 DER prefixes for raw 32-byte Ed25519 & X25519 keys
export const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
export const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
export const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
export const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

const HKDF_INFO_OP_ENC = 'gildstep-v1-op-enc-key'
const HKDF_INFO_CHECKPOINT_ENC = 'gildstep-v1-checkpoint-enc-key'
const HKDF_INFO_BACKUP_ENC = 'gildstep-v1-backup-enc-key'
const HKDF_INFO_DEVICE_MGMT = 'gildstep-v1-device-mgmt-subkey'
const HKDF_INFO_GSBACKUP_FILE = 'gildstep-v1-gsbackup-file-key'
const HKDF_INFO_ADMIN_SEED = 'gildstep-v1-admin-revocation-ed25519-seed'
const HKDF_INFO_PAIRING_SESSION = 'gildstep-v1-pairing-session-key'
const HKDF_INFO_PAIRING_SAS = 'gildstep-v1-pairing-sas-6digit'

export type KeyManagerErrorCode =
  | 'INVALID_PASSPHRASE'
  | 'INVALID_KEY'
  | 'UNKNOWN_KEY_EPOCH'
  | 'INVALID_MAGIC'
  | 'INVALID_FRAME'
  | 'INVALID_HEADER'
  | 'DECRYPT_FAILED'
  | 'INVALID_ADMIN_SIGNATURE'
  | 'RECIPIENT_NOT_AUTHORIZED'
  | 'FILE_TOO_LARGE'

export class KeyManagerError extends Error {
  public readonly code: KeyManagerErrorCode

  constructor(code: KeyManagerErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'KeyManagerError'
    this.code = code
    if (cause !== undefined) {
      ;(this as { cause?: unknown }).cause = cause
    }
  }
}

export interface DerivedVaultSubkeys {
  opEncKey: Buffer
  checkpointEncKey: Buffer
  backupEncKey: Buffer
  deviceMgmtSubkey: Buffer
}

export interface PassphraseMasterKeyEnvelope {
  kdf: 'scrypt'
  scryptN: number
  scryptR: number
  scryptP: number
  keyLen: number
  saltBase64: string
  ivBase64: string
  ciphertextWithTagBase64: string
}

export type GsopPacketKind = 'op_batch' | 'checkpoint' | 'head' | 'ack'
export type GsopCompression = 'none' | 'gzip'

export interface Gsop1Header {
  magic: 'GSOP1'
  version: 1
  kind: GsopPacketKind
  ledgerId: string
  keyEpoch: number
  cipher: 'aes-256-gcm'
  compression: GsopCompression
  ivBase64: string
}

export interface GsbackupHeader {
  magic: 'GSBACKUP'
  version: 1
  appId: 'io.github.suirinx.gildstep'
  schemaVersion: 1
  syncProtocolVersion: 1
  rulesVersion: 1
  kdf: 'scrypt'
  scryptN: number
  scryptR: number
  scryptP: number
  keyLen: number
  cipher: 'aes-256-gcm'
  compression: GsopCompression
  saltBase64: string
  ivBase64: string
  createdAt: string
  profile?: 'real' | 'demo'
}

export function isPortableGsbackupHeader(header: Record<string, unknown>): boolean {
  return (
    header.magic === 'GSBACKUP' &&
    header.version === 1 &&
    header.kdf === 'scrypt' &&
    header.cipher === 'aes-256-gcm'
  )
}

export interface EpochRecipientWrap {
  deviceId: string
  ivBase64: string
  wrappedKeyBase64: string
}

export interface EpochRotationBundlePayload {
  protocolVersion: 1
  ledgerId: string
  keyEpoch: number
  previousKeyEpoch: number
  revokedDeviceIds: string[]
  ephemeralX25519PublicKeyB64: string
  recipients: EpochRecipientWrap[]
  passphraseEnvelope: PassphraseMasterKeyEnvelope
  issuedAtUtc: string
}

export interface KeyRingProvider {
  getMasterKey(keyEpoch: number): Buffer | null
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0
}

function assertHex64(hex: string, label: string): Buffer {
  if (!/^[a-f0-9]{64}$/.test(hex)) {
    throw new KeyManagerError('INVALID_KEY', `${label} must be 64 lowercase hex characters`)
  }
  return Buffer.from(hex, 'hex')
}

function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, infoUtf8: string, length = 32): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(infoUtf8, 'utf8'), length))
}

function aesGcmEncrypt(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, plaintext: Uint8Array) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const authTag = cipher.getAuthTag()
  return { ciphertext, authTag }
}

function aesGcmDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array,
  authTag: Uint8Array
): Buffer {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch (err) {
    throw new KeyManagerError('DECRYPT_FAILED', 'AES-256-GCM authentication or decryption failed', err)
  }
}

export function deriveScryptKey(
  passphrase: string,
  salt: Uint8Array,
  params: { N?: number; r?: number; p?: number; keyLen?: number } = {}
): Buffer {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new KeyManagerError('INVALID_PASSPHRASE', 'Passphrase must be non-empty')
  }
  if (salt.byteLength !== SCRYPT_SALT_BYTES) {
    throw new KeyManagerError('INVALID_HEADER', `Salt must be ${SCRYPT_SALT_BYTES} bytes`)
  }
  const N = params.N ?? SCRYPT_N
  const r = params.r ?? SCRYPT_R
  const p = params.p ?? SCRYPT_P
  const keyLen = params.keyLen ?? SCRYPT_KEY_LEN
  if (!isPowerOfTwo(N) || r <= 0 || p <= 0 || keyLen !== SCRYPT_KEY_LEN) {
    throw new KeyManagerError('INVALID_HEADER', 'Invalid scrypt KDF parameters')
  }
  const estimatedMem = 128 * N * r * p
  if (estimatedMem > SCRYPT_MAX_ESTIMATED_MEM || estimatedMem >= SCRYPT_MAXMEM) {
    throw new KeyManagerError('INVALID_HEADER', 'scrypt memory cost exceeds bounded DoS limit')
  }
  const normalized = Buffer.from(passphrase.normalize('NFC'), 'utf8')
  return Buffer.from(crypto.scryptSync(normalized, salt, keyLen, { N, r, p, maxmem: SCRYPT_MAXMEM }))
}

/**
 * Derives the 4 domain-separated 32-byte subkeys for a VaultMasterKey(keyEpoch) via HKDF-SHA256.
 */
export function deriveSubkeys(masterKey: Uint8Array, ledgerIdHex: string): DerivedVaultSubkeys {
  if (masterKey.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'VaultMasterKey must be exactly 32 bytes')
  }
  const salt = assertHex64(ledgerIdHex, 'ledgerId')
  return {
    opEncKey: hkdfSha256(masterKey, salt, HKDF_INFO_OP_ENC, 32),
    checkpointEncKey: hkdfSha256(masterKey, salt, HKDF_INFO_CHECKPOINT_ENC, 32),
    backupEncKey: hkdfSha256(masterKey, salt, HKDF_INFO_BACKUP_ENC, 32),
    deviceMgmtSubkey: hkdfSha256(masterKey, salt, HKDF_INFO_DEVICE_MGMT, 32)
  }
}

export function wrapMasterKeyWithPassphrase(
  masterKey: Uint8Array,
  passphrase: string,
  ledgerIdHex: string,
  keyEpoch: number,
  options?: { salt?: Uint8Array; iv?: Uint8Array }
): PassphraseMasterKeyEnvelope {
  if (masterKey.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'VaultMasterKey must be exactly 32 bytes')
  }
  if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 1) {
    throw new KeyManagerError('INVALID_HEADER', 'keyEpoch must be an integer >= 1')
  }
  const ledgerSalt = assertHex64(ledgerIdHex, 'ledgerId')
  const salt = options?.salt ? Buffer.from(options.salt) : crypto.randomBytes(SCRYPT_SALT_BYTES)
  const iv = options?.iv ? Buffer.from(options.iv) : crypto.randomBytes(GCM_IV_BYTES)
  const kdfKey = deriveScryptKey(passphrase, salt)
  const wrapKey = hkdfSha256(kdfKey, ledgerSalt, `gildstep-v1-master-key-wrap:${keyEpoch}`, 32)
  const aad = Buffer.from(`gildstep-v1-master-key-envelope:${ledgerIdHex}:${keyEpoch}`, 'utf8')
  try {
    const { ciphertext, authTag } = aesGcmEncrypt(wrapKey, iv, aad, masterKey)
    return {
      kdf: 'scrypt',
      scryptN: SCRYPT_N,
      scryptR: SCRYPT_R,
      scryptP: SCRYPT_P,
      keyLen: SCRYPT_KEY_LEN,
      saltBase64: salt.toString('base64'),
      ivBase64: iv.toString('base64'),
      ciphertextWithTagBase64: Buffer.concat([ciphertext, authTag]).toString('base64')
    }
  } finally {
    kdfKey.fill(0)
    wrapKey.fill(0)
  }
}

export function unwrapMasterKeyWithPassphrase(
  envelope: PassphraseMasterKeyEnvelope,
  passphrase: string,
  ledgerIdHex: string,
  keyEpoch: number
): Buffer {
  const ledgerSalt = assertHex64(ledgerIdHex, 'ledgerId')
  const salt = Buffer.from(envelope.saltBase64, 'base64')
  const iv = Buffer.from(envelope.ivBase64, 'base64')
  const ctAndTag = Buffer.from(envelope.ciphertextWithTagBase64, 'base64')
  if (iv.length !== GCM_IV_BYTES || ctAndTag.length !== 32 + GCM_TAG_BYTES) {
    throw new KeyManagerError('INVALID_FRAME', 'Invalid passphrase master-key envelope length')
  }
  const kdfKey = deriveScryptKey(passphrase, salt, {
    N: envelope.scryptN,
    r: envelope.scryptR,
    p: envelope.scryptP,
    keyLen: envelope.keyLen
  })
  const wrapKey = hkdfSha256(kdfKey, ledgerSalt, `gildstep-v1-master-key-wrap:${keyEpoch}`, 32)
  const aad = Buffer.from(`gildstep-v1-master-key-envelope:${ledgerIdHex}:${keyEpoch}`, 'utf8')
  try {
    return aesGcmDecrypt(
      wrapKey,
      iv,
      aad,
      ctAndTag.subarray(0, 32),
      ctAndTag.subarray(32)
    )
  } finally {
    kdfKey.fill(0)
    wrapKey.fill(0)
  }
}

export interface RawDeviceIdentityKeys {
  ed25519PrivateKeyRaw: Buffer
  ed25519PublicKeyRaw: Buffer
  x25519PrivateKeyRaw: Buffer
  x25519PublicKeyRaw: Buffer
}

export interface EpochRotationBundle {
  payload: EpochRotationBundlePayload
  adminSignatureB64: string
}

export function ed25519FromRawPrivate(seed32: Uint8Array): crypto.KeyObject {
  return ed25519FromRawSeed(seed32).privateKey
}

export function ed25519FromRawPublic(pub32: Uint8Array): crypto.KeyObject {
  if (pub32.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'Ed25519 public key must be 32 bytes')
  }
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pub32)]),
    format: 'der',
    type: 'spki'
  })
}

export function ed25519FromRawSeed(seed32: Uint8Array): {
  privateKey: crypto.KeyObject
  publicKey: crypto.KeyObject
  seedRaw: Buffer
  publicKeyRaw: Buffer
} {
  if (seed32.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'Ed25519 seed must be 32 bytes')
  }
  const seedRaw = Buffer.from(seed32)
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seedRaw]),
    format: 'der',
    type: 'pkcs8'
  })
  const publicKey = crypto.createPublicKey(privateKey)
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  return {
    privateKey,
    publicKey,
    seedRaw,
    publicKeyRaw: Buffer.from(spki.subarray(ED25519_SPKI_PREFIX.length))
  }
}

export function x25519FromRawPrivate(priv32: Uint8Array): {
  privateKey: crypto.KeyObject
  publicKey: crypto.KeyObject
  privateKeyRaw: Buffer
  publicKeyRaw: Buffer
} {
  if (priv32.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'X25519 private key must be 32 bytes')
  }
  const privateKeyRaw = Buffer.from(priv32)
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, privateKeyRaw]),
    format: 'der',
    type: 'pkcs8'
  })
  const publicKey = crypto.createPublicKey(privateKey)
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  return {
    privateKey,
    publicKey,
    privateKeyRaw,
    publicKeyRaw: Buffer.from(spki.subarray(X25519_SPKI_PREFIX.length))
  }
}

export function x25519SharedSecret(privKeyRaw: Uint8Array, remotePubKeyRaw: Uint8Array): Buffer {
  if (privKeyRaw.byteLength !== 32 || remotePubKeyRaw.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'X25519 keys must be 32 bytes')
  }
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, Buffer.from(privKeyRaw)]),
    format: 'der',
    type: 'pkcs8'
  })
  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(remotePubKeyRaw)]),
    format: 'der',
    type: 'spki'
  })
  return crypto.diffieHellman({ privateKey, publicKey })
}

export function generateDeviceIdentityKeys(): {
  deviceId: string
  ed25519SeedRaw: Buffer
  ed25519PublicKeyRaw: Buffer
  x25519PrivateKeyRaw: Buffer
  x25519PublicKeyRaw: Buffer
} {
  const ed = ed25519FromRawSeed(crypto.randomBytes(32))
  const x = x25519FromRawPrivate(crypto.randomBytes(32))
  return {
    deviceId: computeActorIdFromEd25519Pub(ed.publicKeyRaw),
    ed25519SeedRaw: ed.seedRaw,
    ed25519PublicKeyRaw: ed.publicKeyRaw,
    x25519PrivateKeyRaw: x.privateKeyRaw,
    x25519PublicKeyRaw: x.publicKeyRaw
  }
}

export function computeActorIdFromEd25519Pub(rawPub32: Uint8Array): string {
  if (rawPub32.byteLength !== 32) {
    throw new KeyManagerError('INVALID_KEY', 'Ed25519 public key must be 32 bytes')
  }
  return crypto.createHash('sha256').update(rawPub32).digest('hex')
}

export function signOperationHash(operationHashHex: string, ed25519Seed32: Uint8Array): string {
  const hashBuf = assertHex64(operationHashHex, 'operationHash')
  const { privateKey } = ed25519FromRawSeed(ed25519Seed32)
  const msg = Buffer.concat([Buffer.from('gildstep-op-v1:', 'utf8'), hashBuf])
  return crypto.sign(null, msg, privateKey).toString('base64')
}

export function verifyOperationSignature(
  operationHashHex: string,
  signatureB64: string,
  ed25519PublicKeyRaw: Uint8Array
): boolean {
  if (!/^[a-f0-9]{64}$/.test(operationHashHex) || ed25519PublicKeyRaw.byteLength !== 32) {
    return false
  }
  try {
    const sigBuf = Buffer.from(signatureB64, 'base64')
    if (sigBuf.length !== 64) return false
    const publicKey = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(ed25519PublicKeyRaw)]),
      format: 'der',
      type: 'spki'
    })
    const msg = Buffer.concat([
      Buffer.from('gildstep-op-v1:', 'utf8'),
      Buffer.from(operationHashHex, 'hex')
    ])
    return crypto.verify(null, msg, publicKey, sigBuf)
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// GSOP1 Binary Packet Codec (Full Header AAD + keyEpoch + Zero Plaintext Meta)
// ---------------------------------------------------------------------------

export function encodeGsopPacket(
  input: {
    kind: GsopPacketKind
    ledgerId: string
    keyEpoch: number
    compression?: GsopCompression
    iv?: Uint8Array
  },
  plaintext: Uint8Array,
  keyRing: KeyRingProvider
): { packet: Buffer; header: Gsop1Header; headerJson: string; packetSha256: string } {
  assertHex64(input.ledgerId, 'ledgerId')
  const masterKey = keyRing.getMasterKey(input.keyEpoch)
  if (!masterKey) {
    throw new KeyManagerError('UNKNOWN_KEY_EPOCH', `Missing master key for keyEpoch ${input.keyEpoch}`)
  }
  const iv = input.iv ? Buffer.from(input.iv) : crypto.randomBytes(GCM_IV_BYTES)
  if (iv.length !== GCM_IV_BYTES) {
    throw new KeyManagerError('INVALID_HEADER', `GSOP1 IV must be ${GCM_IV_BYTES} bytes`)
  }
  const compression: GsopCompression = input.compression ?? 'none'
  const header: Gsop1Header = {
    cipher: 'aes-256-gcm',
    compression,
    ivBase64: iv.toString('base64'),
    keyEpoch: input.keyEpoch,
    kind: input.kind,
    ledgerId: input.ledgerId,
    magic: 'GSOP1',
    version: 1
  }
  const headerJson = canonicalJsonStringify(header)
  const headerBytes = Buffer.from(headerJson, 'utf8')
  if (headerBytes.length > GSOP1_MAX_HEADER_BYTES) {
    throw new KeyManagerError('INVALID_HEADER', 'GSOP1 header exceeds max allowed size')
  }
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(headerBytes.length, 0)
  const aad = Buffer.concat([GSOP1_MAGIC, lenBuf, headerBytes])

  const bodyPlain = compression === 'gzip' ? zlib.gzipSync(plaintext) : Buffer.from(plaintext)
  const subkeys = deriveSubkeys(masterKey, input.ledgerId)
  const encKey = input.kind === 'checkpoint' ? subkeys.checkpointEncKey : subkeys.opEncKey
  try {
    const { ciphertext, authTag } = aesGcmEncrypt(encKey, iv, aad, bodyPlain)
    const packet = Buffer.concat([aad, ciphertext, authTag])
    if (packet.length > GSOP1_MAX_PACKET_BYTES) {
      throw new KeyManagerError('FILE_TOO_LARGE', 'GSOP1 packet exceeds maximum size cap')
    }
    const packetSha256 = crypto.createHash('sha256').update(packet).digest('hex')
    return { packet, header, headerJson, packetSha256 }
  } finally {
    subkeys.opEncKey.fill(0)
    subkeys.checkpointEncKey.fill(0)
    subkeys.backupEncKey.fill(0)
    subkeys.deviceMgmtSubkey.fill(0)
  }
}

export function decodeGsopPacket(
  packetBytes: Uint8Array,
  keyRing: KeyRingProvider
): { header: Gsop1Header; plaintext: Buffer; packetSha256: string } {
  const raw = Buffer.from(packetBytes)
  if (raw.length < GSOP1_MAGIC.length + 4 + 2 + GCM_TAG_BYTES) {
    throw new KeyManagerError('INVALID_FRAME', 'GSOP1 frame truncated')
  }
  if (raw.length > GSOP1_MAX_PACKET_BYTES) {
    throw new KeyManagerError('FILE_TOO_LARGE', 'GSOP1 frame exceeds maximum size limit')
  }
  if (!raw.subarray(0, GSOP1_MAGIC.length).equals(GSOP1_MAGIC)) {
    throw new KeyManagerError('INVALID_MAGIC', 'Invalid GSOP1 magic prefix')
  }
  const headerLen = raw.readUInt32BE(GSOP1_MAGIC.length)
  const headerStart = GSOP1_MAGIC.length + 4
  const ctOffset = headerStart + headerLen
  if (headerLen <= 0 || headerLen > GSOP1_MAX_HEADER_BYTES || ctOffset + GCM_TAG_BYTES >= raw.length) {
    throw new KeyManagerError('INVALID_FRAME', 'Invalid GSOP1 header length')
  }

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw.subarray(headerStart, ctOffset).toString('utf8')) as Record<string, unknown>
  } catch (err) {
    throw new KeyManagerError('INVALID_HEADER', 'Malformed GSOP1 header JSON', err)
  }

  if (
    parsed.magic !== 'GSOP1' ||
    parsed.version !== 1 ||
    parsed.cipher !== 'aes-256-gcm' ||
    (parsed.kind !== 'op_batch' &&
      parsed.kind !== 'checkpoint' &&
      parsed.kind !== 'head' &&
      parsed.kind !== 'ack') ||
    (parsed.compression !== 'none' && parsed.compression !== 'gzip') ||
    typeof parsed.ledgerId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(parsed.ledgerId) ||
    typeof parsed.keyEpoch !== 'number' ||
    !Number.isSafeInteger(parsed.keyEpoch) ||
    parsed.keyEpoch < 1 ||
    typeof parsed.ivBase64 !== 'string'
  ) {
    throw new KeyManagerError('INVALID_HEADER', 'GSOP1 header failed strict validation')
  }

  const header = parsed as unknown as Gsop1Header
  const iv = Buffer.from(header.ivBase64, 'base64')
  if (iv.length !== GCM_IV_BYTES) {
    throw new KeyManagerError('INVALID_HEADER', 'Invalid GSOP1 IV length')
  }

  const masterKey = keyRing.getMasterKey(header.keyEpoch)
  if (!masterKey) {
    throw new KeyManagerError('UNKNOWN_KEY_EPOCH', `Missing master key for keyEpoch ${header.keyEpoch}`)
  }

  const aad = raw.subarray(0, ctOffset)
  const tagOffset = raw.length - GCM_TAG_BYTES
  const ciphertext = raw.subarray(ctOffset, tagOffset)
  const authTag = raw.subarray(tagOffset)

  const subkeys = deriveSubkeys(masterKey, header.ledgerId)
  const decKey = header.kind === 'checkpoint' ? subkeys.checkpointEncKey : subkeys.opEncKey
  try {
    const rawPlain = aesGcmDecrypt(decKey, iv, aad, ciphertext, authTag)
    const plaintext =
      header.compression === 'gzip'
        ? zlib.gunzipSync(rawPlain, { maxOutputLength: GSOP1_MAX_DECOMPRESSED_BYTES })
        : rawPlain
    const packetSha256 = crypto.createHash('sha256').update(raw).digest('hex')
    return { header, plaintext, packetSha256 }
  } finally {
    subkeys.opEncKey.fill(0)
    subkeys.checkpointEncKey.fill(0)
    subkeys.backupEncKey.fill(0)
    subkeys.deviceMgmtSubkey.fill(0)
  }
}

// ---------------------------------------------------------------------------
// GSBACKUP Portable Passphrase-Encrypted Archive Codec
// ---------------------------------------------------------------------------

export function encodeGsbackupArchive(
  plaintextBytes: Uint8Array,
  passphrase: string,
  options?: { salt?: Uint8Array; iv?: Uint8Array; compression?: GsopCompression; createdAt?: string }
): { frame: Buffer; header: GsbackupHeader; sha256: string } {
  const salt = options?.salt ? Buffer.from(options.salt) : crypto.randomBytes(SCRYPT_SALT_BYTES)
  const iv = options?.iv ? Buffer.from(options.iv) : crypto.randomBytes(GCM_IV_BYTES)
  const compression: GsopCompression = options?.compression ?? 'none'
  const header: GsbackupHeader = {
    appId: 'io.github.suirinx.gildstep',
    cipher: 'aes-256-gcm',
    compression,
    createdAt: options?.createdAt ?? new Date().toISOString(),
    ivBase64: iv.toString('base64'),
    kdf: 'scrypt',
    keyLen: SCRYPT_KEY_LEN,
    magic: 'GSBACKUP',
    rulesVersion: 1,
    saltBase64: salt.toString('base64'),
    schemaVersion: 1,
    scryptN: SCRYPT_N,
    scryptP: SCRYPT_P,
    scryptR: SCRYPT_R,
    syncProtocolVersion: 1,
    version: 1
  }

  const headerBytes = Buffer.from(canonicalJsonStringify(header), 'utf8')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(headerBytes.length, 0)
  const aad = Buffer.concat([GSBACKUP_MAGIC, lenBuf, headerBytes])

  const kdfKey = deriveScryptKey(passphrase, salt)
  const fileKey = hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
  const bodyPlain = compression === 'gzip' ? zlib.gzipSync(plaintextBytes) : Buffer.from(plaintextBytes)
  try {
    const { ciphertext, authTag } = aesGcmEncrypt(fileKey, iv, aad, bodyPlain)
    const frame = Buffer.concat([aad, ciphertext, authTag])
    if (frame.length > GSBACKUP_MAX_FILE_BYTES) {
      throw new KeyManagerError('FILE_TOO_LARGE', 'GSBACKUP archive exceeds 256 MiB limit')
    }
    const sha256 = crypto.createHash('sha256').update(frame).digest('hex')
    return { frame, header, sha256 }
  } finally {
    kdfKey.fill(0)
    fileKey.fill(0)
  }
}

export function decodeGsbackupArchive(
  frameBytes: Uint8Array,
  passphrase: string
): { header: GsbackupHeader; plaintext: Buffer } {
  const raw = Buffer.from(frameBytes)
  if (raw.length < GSBACKUP_MAGIC.length + 4 + 2 + GCM_TAG_BYTES) {
    throw new KeyManagerError('INVALID_FRAME', 'GSBACKUP archive truncated')
  }
  if (raw.length > GSBACKUP_MAX_FILE_BYTES) {
    throw new KeyManagerError('FILE_TOO_LARGE', 'GSBACKUP archive exceeds 256 MiB limit')
  }
  if (!raw.subarray(0, GSBACKUP_MAGIC.length).equals(GSBACKUP_MAGIC)) {
    throw new KeyManagerError('INVALID_MAGIC', 'Invalid GSBACKUP magic prefix')
  }
  const headerLen = raw.readUInt32BE(GSBACKUP_MAGIC.length)
  const headerStart = GSBACKUP_MAGIC.length + 4
  const ctOffset = headerStart + headerLen
  if (headerLen <= 0 || headerLen > GSBACKUP_MAX_HEADER_BYTES || ctOffset + GCM_TAG_BYTES >= raw.length) {
    throw new KeyManagerError('INVALID_FRAME', 'Invalid GSBACKUP header length')
  }

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw.subarray(headerStart, ctOffset).toString('utf8')) as Record<string, unknown>
  } catch (err) {
    throw new KeyManagerError('INVALID_HEADER', 'Malformed GSBACKUP header JSON', err)
  }
  if (
    parsed.magic !== 'GSBACKUP' ||
    parsed.version !== 1 ||
    parsed.appId !== 'io.github.suirinx.gildstep' ||
    parsed.kdf !== 'scrypt' ||
    parsed.cipher !== 'aes-256-gcm' ||
    typeof parsed.saltBase64 !== 'string' ||
    typeof parsed.ivBase64 !== 'string'
  ) {
    throw new KeyManagerError('INVALID_HEADER', 'GSBACKUP header failed strict validation')
  }

  const header = parsed as unknown as GsbackupHeader
  const salt = Buffer.from(header.saltBase64, 'base64')
  const iv = Buffer.from(header.ivBase64, 'base64')
  const kdfKey = deriveScryptKey(passphrase, salt, {
    N: header.scryptN,
    r: header.scryptR,
    p: header.scryptP,
    keyLen: header.keyLen
  })
  const fileKey = hkdfSha256(kdfKey, salt, HKDF_INFO_GSBACKUP_FILE, 32)
  const aad = raw.subarray(0, ctOffset)
  const tagOffset = raw.length - GCM_TAG_BYTES
  try {
    const rawPlain = aesGcmDecrypt(
      fileKey,
      iv,
      aad,
      raw.subarray(ctOffset, tagOffset),
      raw.subarray(tagOffset)
    )
    const plaintext =
      header.compression === 'gzip'
        ? zlib.gunzipSync(rawPlain, { maxOutputLength: GSBACKUP_MAX_FILE_BYTES })
        : rawPlain
    return { header, plaintext }
  } finally {
    kdfKey.fill(0)
    fileKey.fill(0)
  }
}

// ---------------------------------------------------------------------------
// Passphrase-Derived AdminRevocationKey & X25519 Key-Epoch Rotation
// ---------------------------------------------------------------------------

export function deriveAdminRevocationKeyPair(
  passphrase: string,
  adminSalt: Uint8Array,
  ledgerIdHex: string
): {
  privateKey: crypto.KeyObject
  publicKey: crypto.KeyObject
  seedRaw: Buffer
  publicKeyRaw: Buffer
} {
  const ledgerSalt = assertHex64(ledgerIdHex, 'ledgerId')
  const kdfKey = deriveScryptKey(passphrase, adminSalt)
  try {
    const seed = hkdfSha256(kdfKey, ledgerSalt, HKDF_INFO_ADMIN_SEED, 32)
    return ed25519FromRawSeed(seed)
  } finally {
    kdfKey.fill(0)
  }
}

export function issueDeviceRevocation(input: {
  passphrase: string
  adminSalt: Uint8Array
  pinnedAdminPublicKeyRaw: Uint8Array
  ledgerIdHex: string
  currentKeyEpoch: number
  revokedDeviceIds: readonly string[]
  survivingDevices: ReadonlyArray<{ deviceId: string; x25519PublicKeyRaw: Uint8Array }>
  issuedAtUtc?: string
}): {
  newKeyEpoch: number
  newMasterKey: Buffer
  epochBundlePayload: EpochRotationBundlePayload
  adminSignatureB64: string
} {
  const adminKeys = deriveAdminRevocationKeyPair(input.passphrase, input.adminSalt, input.ledgerIdHex)
  try {
    if (!adminKeys.publicKeyRaw.equals(Buffer.from(input.pinnedAdminPublicKeyRaw))) {
      throw new KeyManagerError(
        'INVALID_ADMIN_SIGNATURE',
        'Recovery passphrase does not match vault AdminRevocationKey'
      )
    }

    const newKeyEpoch = input.currentKeyEpoch + 1
    const newMasterKey = crypto.randomBytes(32)
    const ephX = x25519FromRawPrivate(crypto.randomBytes(32))
    const revokedSet = new Set(input.revokedDeviceIds)

    const recipients: EpochRecipientWrap[] = []
    for (const dev of input.survivingDevices) {
      if (revokedSet.has(dev.deviceId)) continue
      const shared = x25519SharedSecret(ephX.privateKeyRaw, dev.x25519PublicKeyRaw)
      const wrapSalt = Buffer.concat([ephX.publicKeyRaw, Buffer.from(dev.x25519PublicKeyRaw)])
      const wrapKey = hkdfSha256(
        shared,
        wrapSalt,
        `gildstep-v1-epoch-wrap:${input.ledgerIdHex}:${newKeyEpoch}`,
        32
      )
      const iv = crypto.randomBytes(GCM_IV_BYTES)
      const aad = Buffer.from(
        `gildstep-v1-epoch-recipient:${input.ledgerIdHex}:${newKeyEpoch}:${dev.deviceId}`,
        'utf8'
      )
      try {
        const { ciphertext, authTag } = aesGcmEncrypt(wrapKey, iv, aad, newMasterKey)
        recipients.push({
          deviceId: dev.deviceId,
          ivBase64: iv.toString('base64'),
          wrappedKeyBase64: Buffer.concat([ciphertext, authTag]).toString('base64')
        })
      } finally {
        shared.fill(0)
        wrapKey.fill(0)
      }
    }

    const passphraseEnvelope = wrapMasterKeyWithPassphrase(
      newMasterKey,
      input.passphrase,
      input.ledgerIdHex,
      newKeyEpoch
    )

    const epochBundlePayload: EpochRotationBundlePayload = {
      protocolVersion: 1,
      ledgerId: input.ledgerIdHex,
      keyEpoch: newKeyEpoch,
      previousKeyEpoch: input.currentKeyEpoch,
      revokedDeviceIds: [...revokedSet].sort(),
      ephemeralX25519PublicKeyB64: ephX.publicKeyRaw.toString('base64'),
      recipients,
      passphraseEnvelope,
      issuedAtUtc: input.issuedAtUtc ?? new Date().toISOString()
    }

    const bundleHash = crypto
      .createHash('sha256')
      .update(canonicalJsonStringify(epochBundlePayload), 'utf8')
      .digest()
    const sigInput = Buffer.concat([Buffer.from('gildstep-epoch-v1:', 'utf8'), bundleHash])
    const adminSignatureB64 = crypto.sign(null, sigInput, adminKeys.privateKey).toString('base64')

    ephX.privateKeyRaw.fill(0)
    return {
      newKeyEpoch,
      newMasterKey,
      epochBundlePayload,
      adminSignatureB64
    }
  } finally {
    adminKeys.seedRaw.fill(0)
  }
}

export function verifyAndUnwrapEpochBundle(
  bundle: EpochRotationBundlePayload,
  adminSignatureB64: string,
  pinnedAdminPublicKeyRaw: Uint8Array,
  localDeviceId: string,
  localX25519PrivRaw: Uint8Array
): { keyEpoch: number; revokedDeviceIds: string[]; masterKey: Buffer } {
  if (pinnedAdminPublicKeyRaw.byteLength !== 32) {
    throw new KeyManagerError('INVALID_ADMIN_SIGNATURE', 'Invalid pinned AdminRevocationKey')
  }
  const bundleHash = crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(bundle), 'utf8')
    .digest()
  const sigInput = Buffer.concat([Buffer.from('gildstep-epoch-v1:', 'utf8'), bundleHash])
  const adminPub = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pinnedAdminPublicKeyRaw)]),
    format: 'der',
    type: 'spki'
  })

  let verified = false
  try {
    const sigBuf = Buffer.from(adminSignatureB64, 'base64')
    verified = sigBuf.length === 64 && crypto.verify(null, sigInput, adminPub, sigBuf)
  } catch {
    verified = false
  }
  if (!verified) {
    throw new KeyManagerError(
      'INVALID_ADMIN_SIGNATURE',
      'Epoch rotation / device revocation bundle failed AdminRevocationKey signature verification'
    )
  }

  const entry = bundle.recipients.find((r) => r.deviceId === localDeviceId)
  if (!entry) {
    throw new KeyManagerError(
      'RECIPIENT_NOT_AUTHORIZED',
      'Local device is not listed as an authorized surviving recipient in this keyEpoch bundle'
    )
  }

  const localX = x25519FromRawPrivate(localX25519PrivRaw)
  const ephPubRaw = Buffer.from(bundle.ephemeralX25519PublicKeyB64, 'base64')
  const shared = x25519SharedSecret(localX.privateKeyRaw, ephPubRaw)
  const wrapSalt = Buffer.concat([ephPubRaw, localX.publicKeyRaw])
  const wrapKey = hkdfSha256(
    shared,
    wrapSalt,
    `gildstep-v1-epoch-wrap:${bundle.ledgerId}:${bundle.keyEpoch}`,
    32
  )
  const iv = Buffer.from(entry.ivBase64, 'base64')
  const ctAndTag = Buffer.from(entry.wrappedKeyBase64, 'base64')
  const aad = Buffer.from(
    `gildstep-v1-epoch-recipient:${bundle.ledgerId}:${bundle.keyEpoch}:${localDeviceId}`,
    'utf8'
  )
  try {
    const masterKey = aesGcmDecrypt(
      wrapKey,
      iv,
      aad,
      ctAndTag.subarray(0, 32),
      ctAndTag.subarray(32)
    )
    return {
      keyEpoch: bundle.keyEpoch,
      revokedDeviceIds: [...bundle.revokedDeviceIds],
      masterKey
    }
  } finally {
    shared.fill(0)
    wrapKey.fill(0)
  }
}

// ---------------------------------------------------------------------------
// Noise-Style Ephemeral QR Pairing Session Key & 6-Digit SAS Code
// ---------------------------------------------------------------------------

export function computePairingSessionAndSas(input: {
  pairingSessionId: string
  challengeB64: string
  localEphemeralX25519PrivRaw: Uint8Array
  remoteEphemeralX25519PubRaw: Uint8Array
  initiatorEd25519PubRaw: Uint8Array
  initiatorX25519EphPubRaw: Uint8Array
  responderEd25519PubRaw: Uint8Array
  responderX25519EphPubRaw: Uint8Array
}): { sessionKey: Buffer; sasCode: string; transcriptHashHex: string } {
  const shared = x25519SharedSecret(
    input.localEphemeralX25519PrivRaw,
    input.remoteEphemeralX25519PubRaw
  )
  const transcriptJson = canonicalJsonStringify({
    protocolVersion: 1,
    pairingSessionId: input.pairingSessionId,
    challengeB64: input.challengeB64,
    initiatorEd25519PubB64: Buffer.from(input.initiatorEd25519PubRaw).toString('base64'),
    initiatorX25519EphPubB64: Buffer.from(input.initiatorX25519EphPubRaw).toString('base64'),
    responderEd25519PubB64: Buffer.from(input.responderEd25519PubRaw).toString('base64'),
    responderX25519EphPubB64: Buffer.from(input.responderX25519EphPubRaw).toString('base64')
  })
  const transcriptHash = crypto.createHash('sha256').update(transcriptJson, 'utf8').digest()
  try {
    const sessionKey = hkdfSha256(shared, transcriptHash, HKDF_INFO_PAIRING_SESSION, 32)
    const sasBytes = hkdfSha256(shared, transcriptHash, HKDF_INFO_PAIRING_SAS, 4)
    const sasCode = String(sasBytes.readUInt32BE(0) % 1_000_000).padStart(6, '0')
    return {
      sessionKey,
      sasCode,
      transcriptHashHex: transcriptHash.toString('hex')
    }
  } finally {
    shared.fill(0)
  }
}

// ---------------------------------------------------------------------------
// Stateful Multi-Epoch KeyManager (Retains Historical Epochs for Log Replay)
// ---------------------------------------------------------------------------

export class KeyManager implements KeyRingProvider {
  public readonly ledgerId: string
  private readonly keysByEpoch = new Map<number, Buffer>()
  private _activeKeyEpoch = 0

  constructor(ledgerIdHex: string) {
    assertHex64(ledgerIdHex, 'ledgerId')
    this.ledgerId = ledgerIdHex
  }

  public get activeKeyEpoch(): number {
    return this._activeKeyEpoch
  }

  public setMasterKey(keyEpoch: number, masterKey: Uint8Array, makeActive = true): void {
    if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 1) {
      throw new KeyManagerError('INVALID_KEY', 'keyEpoch must be an integer >= 1')
    }
    if (masterKey.byteLength !== 32) {
      throw new KeyManagerError('INVALID_KEY', 'VaultMasterKey must be 32 bytes')
    }
    this.keysByEpoch.set(keyEpoch, Buffer.from(masterKey))
    if (makeActive || keyEpoch > this._activeKeyEpoch) {
      this._activeKeyEpoch = keyEpoch
    }
  }

  public addEpochKey(keyEpoch: number, masterKey: Uint8Array, makeActive = true): void {
    this.setMasterKey(keyEpoch, masterKey, makeActive)
  }

  public hasEpochKey(keyEpoch: number): boolean {
    return this.keysByEpoch.has(keyEpoch)
  }

  public getMasterKey(keyEpoch: number): Buffer | null {
    return this.keysByEpoch.get(keyEpoch) ?? null
  }

  public requireMasterKey(keyEpoch: number): Buffer {
    const k = this.keysByEpoch.get(keyEpoch)
    if (!k) {
      throw new KeyManagerError('UNKNOWN_KEY_EPOCH', `Missing master key for keyEpoch ${keyEpoch}`)
    }
    return k
  }

  public getActiveKeyEpoch(): number {
    return this._activeKeyEpoch
  }

  public listEpochs(): number[] {
    return [...this.keysByEpoch.keys()].sort((a, b) => a - b)
  }

  public listKeyEpochs(): number[] {
    return this.listEpochs()
  }

  public encodePacket(input: {
    kind: GsopPacketKind
    keyEpoch?: number
    plaintext: Uint8Array
    compression?: GsopCompression
    iv?: Uint8Array
  }): Buffer {
    const epoch = input.keyEpoch ?? this._activeKeyEpoch
    return encodeGsopPacket(
      {
        kind: input.kind,
        ledgerId: this.ledgerId,
        keyEpoch: epoch,
        compression: input.compression ?? 'none',
        iv: input.iv
      },
      input.plaintext,
      this
    ).packet
  }

  public decodePacket(packetBytes: Uint8Array): {
    header: Gsop1Header
    plaintext: Buffer
    packetSha256: string
  } {
    return decodeGsopPacket(packetBytes, this)
  }

  public clearSensitiveMemory(): void {
    for (const buf of this.keysByEpoch.values()) {
      buf.fill(0)
    }
    this.keysByEpoch.clear()
    this._activeKeyEpoch = 0
  }
}
