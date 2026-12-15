import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LockConfigState } from '../../shared/types/domain'
import type { IpcErrorCode } from '../../shared/types/ipc'

export const LOCK_CONFIG_VERSION = 1 as const
export const DEFAULT_SCRYPT_N = 16_384
export const DEFAULT_SCRYPT_R = 8
export const DEFAULT_SCRYPT_P = 1
export const LOCK_KEY_LEN = 32
export const LOCK_SALT_BYTES = 16
export const MAX_SCRYPT_N = 65_536
export const MIN_SCRYPT_N = 16_384
export const MAX_SCRYPT_R = 16
export const MIN_SCRYPT_R = 8
export const MAX_SCRYPT_P = 4
export const MIN_SCRYPT_P = 1
export const MAX_SCRYPT_MEM_BYTES = 64 * 1024 * 1024 // 64 MiB logical scrypt cost cap (128*N*r)
export const SCRYPT_OPENSSL_MAXMEM_BYTES = 128 * 1024 * 1024 // OpenSSL maxmem headroom for bounded N/r
export const MAX_LOCK_CONFIG_BYTES = 64 * 1024 // 64 KiB max config size

export const BACKOFF_THRESHOLD_FAILURES = 5
export const BACKOFF_BASE_MS = 30_000 // 30s at 5th consecutive failure
export const BACKOFF_MAX_MS = 3_600_000 // 1 hour cap

export const CORRUPTED_LOCK_RESET_PHRASE = 'RESET LOCK'
export const CORRUPTED_LOCK_RESET_PHRASES = [
  CORRUPTED_LOCK_RESET_PHRASE,
  'RESET-LOCK',
  'RESET_LOCK',
  '重置应用锁'
] as const

export interface LockConfigFile {
  version: typeof LOCK_CONFIG_VERSION
  enabled: true
  kdf: 'scrypt'
  scryptN: number
  scryptR: number
  scryptP: number
  keyLen: typeof LOCK_KEY_LEN
  saltBase64: string
  hashBase64: string
  failedAttempts: number
  lockedUntilMs: number | null
  updatedAt: string
  integritySha256: string
}

export interface LockStoreStatus {
  lockConfigState: LockConfigState
  isLockEnabled: boolean
  failedAttempts: number
  lockedUntilIso: string | null
}

export type LockVerifyResult =
  | {
      ok: true
      failedAttempts: 0
      lockedUntilIso: null
    }
  | {
      ok: false
      error: Extract<IpcErrorCode, 'INVALID_PIN' | 'PIN_RATE_LIMITED' | 'LOCK_CONFIG_CORRUPTED' | 'CONFLICT'>
      message: string
      failedAttempts: number
      lockedUntilIso: string | null
      retryAfterMs?: number
    }

export type LockMutationResult =
  | {
      ok: true
      status: LockStoreStatus
    }
  | {
      ok: false
      error: Extract<
        IpcErrorCode,
        'INVALID_PIN' | 'PIN_RATE_LIMITED' | 'LOCK_CONFIG_CORRUPTED' | 'CONFLICT' | 'VALIDATION_ERROR' | 'LOCKED'
      >
      message: string
      status: LockStoreStatus
    }

export interface LockMutationHooks {
  /**
   * Optional pre-commit authorization check invoked AFTER async scrypt finishes
   * and immediately BEFORE writing or removing `lock-config.json` (Invariant:).
   */
  beforeMutate?: () => boolean
}

export interface DeviceLockStoreOptions {
  nowProvider?: () => number
}

export function resolveLockConfigPath(userDataDir: string): string {
  return path.join(userDataDir, 'security', 'lock-config.json')
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0
}

function isCanonicalBase64OfByteLength(value: unknown, expectedBytes: number): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  const buf = Buffer.from(value, 'base64')
  if (buf.length !== expectedBytes) return false
  return buf.toString('base64') === value
}

function computeIntegritySha256(record: Omit<LockConfigFile, 'integritySha256'>): string {
  const canonicalPayload = [
    String(record.version),
    String(record.enabled),
    record.kdf,
    String(record.scryptN),
    String(record.scryptR),
    String(record.scryptP),
    String(record.keyLen),
    record.saltBase64,
    record.hashBase64,
    String(record.failedAttempts),
    record.lockedUntilMs === null ? 'null' : String(record.lockedUntilMs),
    record.updatedAt
  ].join('|')
  return crypto.createHash('sha256').update(canonicalPayload, 'utf-8').digest('hex')
}

function derivePinHash(
  pin: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLen: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      pin,
      salt,
      params.keyLen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: SCRYPT_OPENSSL_MAXMEM_BYTES
      },
      (err, derivedKey) => {
        if (err) {
          reject(err)
          return
        }
        resolve(derivedKey)
      }
    )
  })
}

function computeBackoffDurationMs(failedAttempts: number): number | null {
  if (failedAttempts < BACKOFF_THRESHOLD_FAILURES) {
    return null
  }
  const exponent = Math.min(20, failedAttempts - BACKOFF_THRESHOLD_FAILURES)
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** exponent)
}

function validatePinFormat(pin: string): string | null {
  if (typeof pin !== 'string' || pin.length < 4 || pin.length > 64) {
    return 'PIN must be between 4 and 64 characters'
  }
  return null
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.lock-config.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  )
  const fd = fs.openSync(tmpPath, 'w', 0o600)
  try {
    fs.writeFileSync(fd, content, 'utf-8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmpPath, filePath)
}

function parseAndValidateConfig(rawText: string): LockConfigFile | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return null
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }

  const obj = parsed as Record<string, unknown>

  if (Object.keys(obj).length !== 13) return null
  if (obj.version !== LOCK_CONFIG_VERSION) return null
  if (obj.enabled !== true) return null
  if (obj.kdf !== 'scrypt') return null

  const scryptN = obj.scryptN
  const scryptR = obj.scryptR
  const scryptP = obj.scryptP
  const keyLen = obj.keyLen

  if (
    typeof scryptN !== 'number' ||
    !isPowerOfTwo(scryptN) ||
    scryptN < MIN_SCRYPT_N ||
    scryptN > MAX_SCRYPT_N
  ) {
    return null
  }
  if (
    typeof scryptR !== 'number' ||
    !Number.isInteger(scryptR) ||
    scryptR < MIN_SCRYPT_R ||
    scryptR > MAX_SCRYPT_R
  ) {
    return null
  }
  if (
    typeof scryptP !== 'number' ||
    !Number.isInteger(scryptP) ||
    scryptP < MIN_SCRYPT_P ||
    scryptP > MAX_SCRYPT_P
  ) {
    return null
  }
  // Bounded memory check: scrypt requires ~128 * N * r bytes
  if (128 * scryptN * scryptR > MAX_SCRYPT_MEM_BYTES) {
    return null
  }
  if (keyLen !== LOCK_KEY_LEN) return null

  if (!isCanonicalBase64OfByteLength(obj.saltBase64, LOCK_SALT_BYTES)) return null
  if (!isCanonicalBase64OfByteLength(obj.hashBase64, LOCK_KEY_LEN)) return null

  const failedAttempts = obj.failedAttempts
  if (
    typeof failedAttempts !== 'number' ||
    !Number.isSafeInteger(failedAttempts) ||
    failedAttempts < 0
  ) {
    return null
  }

  const lockedUntilMs = obj.lockedUntilMs
  if (
    lockedUntilMs !== null &&
    (typeof lockedUntilMs !== 'number' || !Number.isSafeInteger(lockedUntilMs) || lockedUntilMs < 0)
  ) {
    return null
  }

  const updatedAt = obj.updatedAt
  if (typeof updatedAt !== 'string' || updatedAt.length === 0 || updatedAt.length > 64) {
    return null
  }

  const integritySha256 = obj.integritySha256
  if (typeof integritySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(integritySha256)) {
    return null
  }

  const candidateWithoutDigest: Omit<LockConfigFile, 'integritySha256'> = {
    version: LOCK_CONFIG_VERSION,
    enabled: true,
    kdf: 'scrypt',
    scryptN,
    scryptR,
    scryptP,
    keyLen: LOCK_KEY_LEN,
    saltBase64: obj.saltBase64,
    hashBase64: obj.hashBase64,
    failedAttempts,
    lockedUntilMs,
    updatedAt
  }

  const expectedDigest = computeIntegritySha256(candidateWithoutDigest)
  const actualBuf = Buffer.from(integritySha256, 'hex')
  const expectedBuf = Buffer.from(expectedDigest, 'hex')
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null
  }

  return {
    ...candidateWithoutDigest,
    integritySha256
  }
}

type LoadedConfig =
  | { state: 'disabled'; config: null }
  | { state: 'active'; config: LockConfigFile }
  | { state: 'lock_config_corrupted'; config: null }

/**
 * Independent device-lock persistence backed by `%APPDATA%\Gildstep\security\lock-config.json`.
 * Completely decoupled from the SQLite ledger database (Spec §3.1 & §5.3).
 */
export class DeviceLockStore {
  private readonly configPath: string
  private readonly nowProvider: () => number
  private opChain: Promise<void> = Promise.resolve()

  constructor(configPath: string, options?: DeviceLockStoreOptions) {
    this.configPath = configPath
    this.nowProvider = options?.nowProvider ?? (() => Date.now())
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn)
    this.opChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  public getConfigPath(): string {
    return this.configPath
  }

  private load(): LoadedConfig {
    let stat: fs.Stats
    try {
      stat = fs.statSync(this.configPath)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') {
        return { state: 'disabled', config: null }
      }
      // Unreadable or non-ENOENT error on existing path MUST stay protected, never silently unlock
      return { state: 'lock_config_corrupted', config: null }
    }

    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_LOCK_CONFIG_BYTES) {
      return { state: 'lock_config_corrupted', config: null }
    }

    let rawText: string
    try {
      rawText = fs.readFileSync(this.configPath, 'utf-8')
    } catch {
      return { state: 'lock_config_corrupted', config: null }
    }

    const validated = parseAndValidateConfig(rawText)
    if (!validated) {
      return { state: 'lock_config_corrupted', config: null }
    }

    return { state: 'active', config: validated }
  }

  private save(recordWithoutDigest: Omit<LockConfigFile, 'integritySha256'>): LockConfigFile {
    const fullRecord: LockConfigFile = {
      ...recordWithoutDigest,
      integritySha256: computeIntegritySha256(recordWithoutDigest)
    }
    writeFileAtomically(this.configPath, JSON.stringify(fullRecord, null, 2))
    return fullRecord
  }

  public getStatus(): LockStoreStatus {
    const loaded = this.load()
    if (loaded.state === 'disabled') {
      return {
        lockConfigState: 'disabled',
        isLockEnabled: false,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    }
    if (loaded.state === 'lock_config_corrupted') {
      return {
        lockConfigState: 'lock_config_corrupted',
        isLockEnabled: true,
        failedAttempts: 0,
        lockedUntilIso: null
      }
    }

    const nowMs = this.nowProvider()
    const lockedUntilIso =
      loaded.config.lockedUntilMs !== null && loaded.config.lockedUntilMs > nowMs
        ? new Date(loaded.config.lockedUntilMs).toISOString()
        : null

    return {
      lockConfigState: 'active',
      isLockEnabled: true,
      failedAttempts: loaded.config.failedAttempts,
      lockedUntilIso
    }
  }

  public setupPin(pin: string, hooks?: LockMutationHooks): Promise<LockMutationResult> {
    return this.runSerialized(() => this.setupPinUnlocked(pin, hooks))
  }

  private async setupPinUnlocked(
    pin: string,
    hooks?: LockMutationHooks
  ): Promise<LockMutationResult> {
    const formatErr = validatePinFormat(pin)
    if (formatErr) {
      return { ok: false, error: 'VALIDATION_ERROR', message: formatErr, status: this.getStatus() }
    }

    const loaded = this.load()
    if (loaded.state === 'lock_config_corrupted') {
      return {
        ok: false,
        error: 'LOCK_CONFIG_CORRUPTED',
        message: 'Device lock configuration is corrupted; reset it explicitly before setting a new PIN',
        status: this.getStatus()
      }
    }
    if (loaded.state === 'active') {
      return {
        ok: false,
        error: 'CONFLICT',
        message: 'Device lock PIN is already configured; use changePin instead',
        status: this.getStatus()
      }
    }

    const salt = crypto.randomBytes(LOCK_SALT_BYTES)
    const derived = await derivePinHash(pin, salt, {
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P,
      keyLen: LOCK_KEY_LEN
    })

    if (hooks?.beforeMutate && !hooks.beforeMutate()) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked while setting up device PIN',
        status: this.getStatus()
      }
    }

    this.save({
      version: LOCK_CONFIG_VERSION,
      enabled: true,
      kdf: 'scrypt',
      scryptN: DEFAULT_SCRYPT_N,
      scryptR: DEFAULT_SCRYPT_R,
      scryptP: DEFAULT_SCRYPT_P,
      keyLen: LOCK_KEY_LEN,
      saltBase64: salt.toString('base64'),
      hashBase64: derived.toString('base64'),
      failedAttempts: 0,
      lockedUntilMs: null,
      updatedAt: new Date(this.nowProvider()).toISOString()
    })

    return { ok: true, status: this.getStatus() }
  }

  public verifyPin(pin: string): Promise<LockVerifyResult> {
    return this.runSerialized(() => this.verifyPinUnlocked(pin))
  }

  private async verifyPinUnlocked(pin: string): Promise<LockVerifyResult> {
    const loaded = this.load()
    if (loaded.state === 'lock_config_corrupted') {
      return {
        ok: false,
        error: 'LOCK_CONFIG_CORRUPTED',
        message: 'Device lock configuration is corrupted or tampered; cannot verify PIN',
        failedAttempts: 0,
        lockedUntilIso: null
      }
    }
    if (loaded.state === 'disabled') {
      return {
        ok: false,
        error: 'CONFLICT',
        message: 'Device lock is not enabled',
        failedAttempts: 0,
        lockedUntilIso: null
      }
    }

    const config = loaded.config
    const nowMs = this.nowProvider()

    if (config.lockedUntilMs !== null && nowMs < config.lockedUntilMs) {
      return {
        ok: false,
        error: 'PIN_RATE_LIMITED',
        message: 'Too many failed PIN attempts; please wait before retrying',
        failedAttempts: config.failedAttempts,
        lockedUntilIso: new Date(config.lockedUntilMs).toISOString(),
        retryAfterMs: config.lockedUntilMs - nowMs
      }
    }

    const salt = Buffer.from(config.saltBase64, 'base64')
    const expectedHash = Buffer.from(config.hashBase64, 'base64')
    const actualHash = await derivePinHash(pin, salt, {
      N: config.scryptN,
      r: config.scryptR,
      p: config.scryptP,
      keyLen: config.keyLen
    })

    const matched =
      actualHash.length === expectedHash.length && crypto.timingSafeEqual(actualHash, expectedHash)

    if (!matched) {
      const nextFailures = config.failedAttempts + 1
      const backoffMs = computeBackoffDurationMs(nextFailures)
      const nextLockedUntilMs = backoffMs !== null ? nowMs + backoffMs : null

      this.save({
        version: config.version,
        enabled: true,
        kdf: config.kdf,
        scryptN: config.scryptN,
        scryptR: config.scryptR,
        scryptP: config.scryptP,
        keyLen: config.keyLen,
        saltBase64: config.saltBase64,
        hashBase64: config.hashBase64,
        failedAttempts: nextFailures,
        lockedUntilMs: nextLockedUntilMs,
        updatedAt: new Date(nowMs).toISOString()
      })

      return {
        ok: false,
        error: 'INVALID_PIN',
        message: 'Incorrect device PIN',
        failedAttempts: nextFailures,
        lockedUntilIso: nextLockedUntilMs !== null ? new Date(nextLockedUntilMs).toISOString() : null,
        retryAfterMs: backoffMs ?? undefined
      }
    }

    // Successful verification resets persistent failure counters & lockout
    if (config.failedAttempts !== 0 || config.lockedUntilMs !== null) {
      this.save({
        version: config.version,
        enabled: true,
        kdf: config.kdf,
        scryptN: config.scryptN,
        scryptR: config.scryptR,
        scryptP: config.scryptP,
        keyLen: config.keyLen,
        saltBase64: config.saltBase64,
        hashBase64: config.hashBase64,
        failedAttempts: 0,
        lockedUntilMs: null,
        updatedAt: new Date(nowMs).toISOString()
      })
    }

    return {
      ok: true,
      failedAttempts: 0,
      lockedUntilIso: null
    }
  }

  public changePin(
    currentPin: string,
    newPin: string,
    hooks?: LockMutationHooks
  ): Promise<LockMutationResult> {
    return this.runSerialized(() => this.changePinUnlocked(currentPin, newPin, hooks))
  }

  private async changePinUnlocked(
    currentPin: string,
    newPin: string,
    hooks?: LockMutationHooks
  ): Promise<LockMutationResult> {
    const formatErr = validatePinFormat(newPin)
    if (formatErr) {
      return { ok: false, error: 'VALIDATION_ERROR', message: formatErr, status: this.getStatus() }
    }

    const verification = await this.verifyPinUnlocked(currentPin)
    if (!verification.ok) {
      return {
        ok: false,
        error: verification.error,
        message: verification.message,
        status: this.getStatus()
      }
    }

    const salt = crypto.randomBytes(LOCK_SALT_BYTES)
    const derived = await derivePinHash(newPin, salt, {
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P,
      keyLen: LOCK_KEY_LEN
    })

    if (hooks?.beforeMutate && !hooks.beforeMutate()) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked while changing device PIN',
        status: this.getStatus()
      }
    }

    this.save({
      version: LOCK_CONFIG_VERSION,
      enabled: true,
      kdf: 'scrypt',
      scryptN: DEFAULT_SCRYPT_N,
      scryptR: DEFAULT_SCRYPT_R,
      scryptP: DEFAULT_SCRYPT_P,
      keyLen: LOCK_KEY_LEN,
      saltBase64: salt.toString('base64'),
      hashBase64: derived.toString('base64'),
      failedAttempts: 0,
      lockedUntilMs: null,
      updatedAt: new Date(this.nowProvider()).toISOString()
    })

    return { ok: true, status: this.getStatus() }
  }

  public disablePin(currentPin: string, hooks?: LockMutationHooks): Promise<LockMutationResult> {
    return this.runSerialized(() => this.disablePinUnlocked(currentPin, hooks))
  }

  private async disablePinUnlocked(
    currentPin: string,
    hooks?: LockMutationHooks
  ): Promise<LockMutationResult> {
    const verification = await this.verifyPinUnlocked(currentPin)
    if (!verification.ok) {
      return {
        ok: false,
        error: verification.error,
        message: verification.message,
        status: this.getStatus()
      }
    }

    if (hooks?.beforeMutate && !hooks.beforeMutate()) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked while disabling device PIN',
        status: this.getStatus()
      }
    }

    fs.rmSync(this.configPath, { force: true })
    return { ok: true, status: this.getStatus() }
  }

  /**
   * Explicitly recovers ONLY when `lock-config.json` is in `lock_config_corrupted` state.
   * Refuses to bypass a healthy active lock!
   */
  public resetCorruptedConfig(confirmPhrase: string): LockMutationResult {
    const loaded = this.load()
    if (loaded.state !== 'lock_config_corrupted') {
      return {
        ok: false,
        error: 'CONFLICT',
        message: 'resetCorruptedConfig is only permitted when lock-config.json is corrupted',
        status: this.getStatus()
      }
    }

    const normalized = confirmPhrase.trim()
    const accepted = CORRUPTED_LOCK_RESET_PHRASES.some(
      (phrase) => phrase.toUpperCase() === normalized.toUpperCase()
    )
    if (!accepted) {
      return {
        ok: false,
        error: 'VALIDATION_ERROR',
        message: `Confirmation phrase mismatch; expected "${CORRUPTED_LOCK_RESET_PHRASE}"`,
        status: this.getStatus()
      }
    }

    // Preserve a copy of the corrupted file for audit/diagnostics before clearing active path
    try {
      if (fs.existsSync(this.configPath)) {
        const ts = new Date(this.nowProvider()).toISOString().replace(/[:.]/g, '-')
        const backupPath = path.join(
          path.dirname(this.configPath),
          `lock-config.corrupted-${ts}.json`
        )
        fs.copyFileSync(this.configPath, backupPath)
        fs.rmSync(this.configPath, { force: true })
      }
    } catch {
      // Best-effort forensic copy; ensure main path is removed if possible
      fs.rmSync(this.configPath, { force: true })
    }

    return { ok: true, status: this.getStatus() }
  }
}
