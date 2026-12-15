import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  DbHealthState,
  SecurityStatus,
  WriteGateState
} from '../../shared/types/domain'
import type { IpcErrorCode, IpcResult } from '../../shared/types/ipc'
import type { DeviceLockStore } from './lockStore'

export interface SenderFrameLike {
  readonly url: string
  readonly processId?: number
  readonly routingId?: number
}

export interface IpcEventLike {
  readonly senderFrame: SenderFrameLike | null | undefined
}

export interface GuardedIpcOptions {
  channel: string
  /** If true, handler may run while app is locked (e.g. security:verifyPin, security:getStatus, window controls). Default: false */
  allowWhileLocked?: boolean
  /** If true, handler performs a DB write and requires dbHealth === 'healthy' and writeGate === 'open'. Default: false */
  mutatesDb?: boolean
  /** If true, handler may run even when dbHealth !== 'healthy' (e.g. recovery / security / settings read). Default: false */
  allowWhenDbUnhealthy?: boolean
  /** If true, enforces pre-send lock & sessionEpoch re-check before returning result or error. Default: !allowWhileLocked */
  sensitive?: boolean
  /** If true, allows the handler itself to bump `ledgerGeneration` (e.g., profile switch / restore / reset). Default: false */
  allowLedgerGenerationChange?: boolean
  /**
   * Optional caller-observed `ledgerGeneration` (Hardening:). When provided and
   * `!allowLedgerGenerationChange`, rejects immediately with `CONFLICT` BEFORE executing if stale.
   */
  expectedLedgerGeneration?: number
}

export interface GuardedIpcContext {
  readonly startEpoch: number
  readonly startLedgerGeneration: number
  /**
   * Checks whether session is still unlocked, at the same sessionEpoch, and (unless
   * `allowLedgerGenerationChange` is true) at the same ledgerGeneration.
   * Call immediately before publishing sensitive exported files to disk!
   */
  isStillAuthorized: () => boolean
  /**
   * Throws `LockedMidFlightError` if locked/epoch changed, or `GuardIpcError('CONFLICT')`
   * if `ledgerGeneration` changed (unless `allowLedgerGenerationChange` is true).
   */
  assertStillAuthorized: () => void
}

export interface WriteGateController {
  getWriteGate: () => WriteGateState
  getActiveWriteCount: () => number
  beginDrain: () => Promise<void>
  freezeReadOnly: () => void
  releaseWriteGate: () => void
  runWrite: <T>(fn: () => Promise<T> | T) => Promise<T>
}

export interface SecurityGuardOptions {
  lockStore: DeviceLockStore
  getTrustedMainFrame: () => SenderFrameLike | null
  isPackaged: boolean
  devOrigin?: string | null
  packagedRendererRoot?: string | null
  initialPrivacyBlur?: boolean
  initialDbHealth?: DbHealthState
}

export class LockedMidFlightError extends Error {
  public readonly code = 'LOCKED' as const

  constructor(message = 'Session locked while operation was in flight') {
    super(message)
    this.name = 'LockedMidFlightError'
  }
}

export class GuardIpcError extends Error {
  public readonly code: IpcErrorCode
  public readonly details?: unknown

  constructor(code: IpcErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = 'GuardIpcError'
    this.code = code
    this.details = details
  }
}

function mapDbHealthToErrorCode(health: DbHealthState): IpcErrorCode {
  switch (health) {
    case 'file_locked':
      return 'DB_FILE_LOCKED'
    case 'schema_too_new':
      return 'DB_SCHEMA_TOO_NEW'
    case 'engine_unavailable':
      return 'DB_ENGINE_UNAVAILABLE'
    case 'corrupted_readonly':
    default:
      return 'DB_READONLY_CORRUPTED'
  }
}

function isLocalhostHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

export function isTrustedFrameOrigin(
  frameUrl: string,
  options: {
    isPackaged: boolean
    devOrigin?: string | null
    packagedRendererRoot?: string | null
  }
): boolean {
  let parsed: URL
  try {
    parsed = new URL(frameUrl)
  } catch {
    return false
  }

  if (options.isPackaged) {
    if (parsed.protocol !== 'file:' || parsed.host !== '') {
      return false
    }
    if (options.packagedRendererRoot) {
      try {
        const framePath = path.resolve(fileURLToPath(parsed))
        const allowedRoot = path.resolve(options.packagedRendererRoot)
        const normalizedFrame =
          process.platform === 'win32' ? framePath.toLowerCase() : framePath
        const normalizedRoot =
          process.platform === 'win32' ? allowedRoot.toLowerCase() : allowedRoot
        const prefix = normalizedRoot.endsWith(path.sep)
          ? normalizedRoot
          : `${normalizedRoot}${path.sep}`
        return normalizedFrame === normalizedRoot || normalizedFrame.startsWith(prefix)
      } catch {
        return false
      }
    }
    return true
  }

  // Development mode: strictly match configured local devOrigin when provided
  if (options.devOrigin) {
    let allowedDev: URL
    try {
      allowedDev = new URL(options.devOrigin)
    } catch {
      return false
    }
    if (
      (allowedDev.protocol !== 'http:' && allowedDev.protocol !== 'https:') ||
      !isLocalhostHost(allowedDev.hostname)
    ) {
      return false
    }
    return parsed.origin === allowedDev.origin
  }

  // Fallback dev mode without dev server (loaded via local file://)
  return parsed.protocol === 'file:' && parsed.host === ''
}

/**
 * Central Main-Process security & write-gate state machine (Spec §5.3).
 * Owns `isLocked`, `privacyBlur`, `dbHealth`, `writeGate`, and monotonic `sessionEpoch`.
 */
export class SecurityGuard implements WriteGateController {
  private readonly lockStore: DeviceLockStore
  private readonly getTrustedMainFrame: () => SenderFrameLike | null
  private readonly isPackaged: boolean
  private readonly devOrigin: string | null
  private readonly packagedRendererRoot: string | null

  private isLockedState: boolean
  private privacyBlurState: boolean
  private dbHealthState: DbHealthState
  private writeGateState: WriteGateState
  private sessionEpoch = 1
  private ledgerGeneration = 1
  private activeWriteCount = 0
  private drainWaiters: Array<() => void> = []

  private readonly lockListeners = new Set<(status: SecurityStatus) => void>()
  private readonly privacyListeners = new Set<(blur: boolean) => void>()

  constructor(options: SecurityGuardOptions) {
    this.lockStore = options.lockStore
    this.getTrustedMainFrame = options.getTrustedMainFrame
    this.isPackaged = options.isPackaged
    this.devOrigin = options.devOrigin ?? null
    this.packagedRendererRoot = options.packagedRendererRoot ?? null
    this.privacyBlurState = options.initialPrivacyBlur ?? false
    this.dbHealthState = options.initialDbHealth ?? 'healthy'
    this.writeGateState = this.dbHealthState === 'healthy' ? 'open' : 'frozen_readonly'

    const storeStatus = this.lockStore.getStatus()
    this.isLockedState =
      storeStatus.lockConfigState === 'active' ||
      storeStatus.lockConfigState === 'lock_config_corrupted'
  }

  public getEpoch(): number {
    return this.sessionEpoch
  }

  public getLedgerGeneration(): number {
    return this.ledgerGeneration
  }

  public bumpLedgerGeneration(): number {
    this.ledgerGeneration += 1
    return this.ledgerGeneration
  }

  public isLocked(): boolean {
    return this.isLockedState
  }

  public isPrivacyBlurred(): boolean {
    return this.privacyBlurState
  }

  public getDbHealth(): DbHealthState {
    return this.dbHealthState
  }

  public getWriteGate(): WriteGateState {
    return this.writeGateState
  }

  public getActiveWriteCount(): number {
    return this.activeWriteCount
  }

  public getStatus(): SecurityStatus {
    const storeStatus = this.lockStore.getStatus()
    // Defensive invariant: if lock-config.json became corrupted on disk, NEVER remain unlocked!
    if (storeStatus.lockConfigState === 'lock_config_corrupted' && !this.isLockedState) {
      this.isLockedState = true
      this.sessionEpoch += 1
    }
    return {
      lockConfigState: storeStatus.lockConfigState,
      isLockEnabled: storeStatus.isLockEnabled,
      isLocked: this.isLockedState,
      privacyBlur: this.privacyBlurState,
      sessionEpoch: this.sessionEpoch,
      failedAttempts: storeStatus.failedAttempts,
      lockedUntilIso: storeStatus.lockedUntilIso
    }
  }

  public onLockStateChanged(listener: (status: SecurityStatus) => void): () => void {
    this.lockListeners.add(listener)
    return () => {
      this.lockListeners.delete(listener)
    }
  }

  public onPrivacyBlurChanged(listener: (blur: boolean) => void): () => void {
    this.privacyListeners.add(listener)
    return () => {
      this.privacyListeners.delete(listener)
    }
  }

  private emitLockState(): void {
    const status = this.getStatus()
    for (const listener of this.lockListeners) {
      try {
        listener(status)
      } catch {
        // Isolate listener failures from main security transitions
      }
    }
  }

  private emitPrivacyBlur(): void {
    const blur = this.privacyBlurState
    for (const listener of this.privacyListeners) {
      try {
        listener(blur)
      } catch {
        // Isolate listener failures
      }
    }
  }

  public setDbHealth(nextHealth: DbHealthState): void {
    this.dbHealthState = nextHealth
    if (nextHealth !== 'healthy') {
      if (this.writeGateState !== 'draining') {
        this.writeGateState = 'frozen_readonly'
      }
    } else if (this.writeGateState === 'frozen_readonly') {
      this.writeGateState = 'open'
    }
  }

  public freezeReadOnly(): void {
    this.writeGateState = 'frozen_readonly'
  }

  /**
   * Enters `'draining'` state (rejecting all new writes) and resolves once all active writes finish.
   * Used by Task 6 drain-before-snapshot atomic restore (Spec §5.2).
   */
  public beginDrain(): Promise<void> {
    this.writeGateState = 'draining'
    if (this.activeWriteCount === 0) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve)
    })
  }

  public releaseWriteGate(): void {
    this.writeGateState = this.dbHealthState === 'healthy' ? 'open' : 'frozen_readonly'
  }

  private releaseActiveWriteSlot(): void {
    this.activeWriteCount = Math.max(0, this.activeWriteCount - 1)
    if (this.activeWriteCount === 0 && this.drainWaiters.length > 0) {
      const waiters = this.drainWaiters.splice(0, this.drainWaiters.length)
      for (const resolve of waiters) {
        resolve()
      }
    }
  }

  /**
   * Executes a background or main-process database write while honoring dbHealth & writeGate.
   */
  public async runWrite<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this.writeGateState === 'draining') {
      throw new GuardIpcError('WRITE_GATE_DRAINING', 'Database write gate is draining')
    }
    if (this.dbHealthState !== 'healthy') {
      throw new GuardIpcError(
        mapDbHealthToErrorCode(this.dbHealthState),
        `Database writes blocked while dbHealth=${this.dbHealthState}`
      )
    }
    if (this.writeGateState === 'frozen_readonly') {
      throw new GuardIpcError('DB_READONLY_CORRUPTED', 'Database write gate is frozen read-only')
    }

    this.activeWriteCount += 1
    try {
      return await fn()
    } finally {
      this.releaseActiveWriteSlot()
    }
  }

  /**
   * Locks the application immediately and increments `sessionEpoch` so any in-flight sensitive IPC
   * or export is intercepted before returning plaintext.
   * Only engages if a device PIN is enabled (or lock-config is corrupted), preventing accidental
   * unrecoverable lockout when lock is disabled (unless `force: true`).
   */
  public lock(options?: { force?: boolean }): SecurityStatus {
    const storeStatus = this.lockStore.getStatus()
    if (storeStatus.lockConfigState === 'disabled' && !options?.force) {
      return this.getStatus()
    }
    this.isLockedState = true
    this.sessionEpoch += 1
    this.emitLockState()
    return this.getStatus()
  }

  /**
   * Hook for Electron `powerMonitor` (`lock-screen` / `suspend`) or idle timeout.
   */
  public handleSystemLockOrSleep(lockOnSystemSleep: boolean): SecurityStatus {
    if (!lockOnSystemSleep) {
      return this.getStatus()
    }
    return this.lock()
  }

  public setPrivacyBlur(enabled: boolean): SecurityStatus {
    const next = Boolean(enabled)
    if (this.privacyBlurState !== next) {
      this.privacyBlurState = next
      this.emitPrivacyBlur()
    }
    return this.getStatus()
  }

  public async setupPin(pin: string): Promise<IpcResult<SecurityStatus>> {
    if (this.isLockedState) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Unlock the application before setting up a device PIN'
      }
    }
    const startEpoch = this.sessionEpoch
    const res = await this.lockStore.setupPin(pin, {
      beforeMutate: () => !this.isLockedState && this.sessionEpoch === startEpoch
    })
    if (this.isLockedState || this.sessionEpoch !== startEpoch) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked while setting up device PIN'
      }
    }
    if (!res.ok) {
      return { ok: false, error: res.error, message: res.message }
    }
    this.emitLockState()
    return { ok: true, data: this.getStatus(), epoch: this.sessionEpoch }
  }

  public async unlock(pin: string): Promise<IpcResult<SecurityStatus>> {
    // Capture epoch BEFORE async scrypt so a newer system lock during scrypt cannot be overwritten (Invariant:)
    const startEpoch = this.sessionEpoch
    const res = await this.lockStore.verifyPin(pin)
    if (this.sessionEpoch !== startEpoch) {
      this.isLockedState = true
      this.emitLockState()
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session was re-locked during PIN verification; please re-enter your PIN'
      }
    }
    if (!res.ok) {
      this.isLockedState = true
      this.emitLockState()
      return {
        ok: false,
        error: res.error,
        message: res.message,
        details: {
          failedAttempts: res.failedAttempts,
          lockedUntilIso: res.lockedUntilIso,
          retryAfterMs: res.retryAfterMs
        }
      }
    }

    this.isLockedState = false
    this.sessionEpoch += 1
    this.emitLockState()
    return { ok: true, data: this.getStatus(), epoch: this.sessionEpoch }
  }

  public async changePin(currentPin: string, newPin: string): Promise<IpcResult<SecurityStatus>> {
    if (this.isLockedState) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Unlock the application before changing the device PIN'
      }
    }
    const startEpoch = this.sessionEpoch
    const res = await this.lockStore.changePin(currentPin, newPin, {
      beforeMutate: () => !this.isLockedState && this.sessionEpoch === startEpoch
    })
    if (this.isLockedState || this.sessionEpoch !== startEpoch) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked while changing device PIN'
      }
    }
    if (!res.ok) {
      return { ok: false, error: res.error, message: res.message }
    }
    this.emitLockState()
    return { ok: true, data: this.getStatus(), epoch: this.sessionEpoch }
  }

  public async disablePin(currentPin: string): Promise<IpcResult<SecurityStatus>> {
    if (this.isLockedState) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Unlock the application before disabling the device PIN'
      }
    }
    const startEpoch = this.sessionEpoch
    const res = await this.lockStore.disablePin(currentPin, {
      beforeMutate: () => !this.isLockedState && this.sessionEpoch === startEpoch
    })
    if (this.isLockedState || this.sessionEpoch !== startEpoch) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked while disabling device PIN'
      }
    }
    if (!res.ok) {
      return { ok: false, error: res.error, message: res.message }
    }
    this.isLockedState = false
    this.emitLockState()
    return { ok: true, data: this.getStatus(), epoch: this.sessionEpoch }
  }

  public resetCorruptedLockConfig(confirmPhrase: string): IpcResult<SecurityStatus> {
    const res = this.lockStore.resetCorruptedConfig(confirmPhrase)
    if (!res.ok) {
      return { ok: false, error: res.error, message: res.message }
    }
    this.isLockedState = false
    this.sessionEpoch += 1
    this.emitLockState()
    return { ok: true, data: this.getStatus(), epoch: this.sessionEpoch }
  }

  public validateSender(event: IpcEventLike): { ok: true } | { ok: false; message: string } {
    const trustedFrame = this.getTrustedMainFrame()
    if (!trustedFrame || !event.senderFrame || event.senderFrame !== trustedFrame) {
      return { ok: false, message: 'IPC senderFrame does not match trusted mainFrame' }
    }

    const originOk = isTrustedFrameOrigin(event.senderFrame.url, {
      isPackaged: this.isPackaged,
      devOrigin: this.devOrigin,
      packagedRendererRoot: this.packagedRendererRoot
    })
    if (!originOk) {
      return { ok: false, message: 'IPC senderFrame URL does not match trusted app origin' }
    }

    return { ok: true }
  }

  /**
   * Central guarded IPC executor (Spec §5.3):
   * 1. Validates `event.senderFrame === trustedMainFrame` and trusted app origin.
   * 2. Captures `startEpoch` and checks `!isLocked` BEFORE execution.
   * 3. Checks `writeGate` & `dbHealth` (and tracks `activeWriteCount` for mutations).
   * 4. Re-checks `!isLocked && sessionEpoch === startEpoch` RIGHT BEFORE returning the result so
   *    plaintext NEVER crosses IPC if locked mid-flight!
   */
  public async runGuardedIpc<T>(
    event: IpcEventLike,
    opts: GuardedIpcOptions,
    handler: (ctx: GuardedIpcContext) => Promise<T> | T
  ): Promise<IpcResult<T>> {
    // 1. Trusted senderFrame & origin check ALWAYS runs first
    const senderCheck = this.validateSender(event)
    if (!senderCheck.ok) {
      return {
        ok: false,
        error: 'UNAUTHORIZED_SENDER',
        message: senderCheck.message
      }
    }

    const allowWhileLocked = opts.allowWhileLocked === true
    const requirePreSendCheck = opts.sensitive ?? !allowWhileLocked
    const allowLedgerGenerationChange = opts.allowLedgerGenerationChange === true
    const startEpoch = this.sessionEpoch
    const startLedgerGeneration = this.ledgerGeneration

    // 2. Pre-execution lock check
    if (!allowWhileLocked && this.isLockedState) {
      return {
        ok: false,
        error: 'LOCKED',
        message: `Channel "${opts.channel}" blocked while application is locked`
      }
    }

    // 2b. Caller-observed ledgerGeneration pre-execution fence (Hardening:)
    if (
      !allowLedgerGenerationChange &&
      opts.expectedLedgerGeneration !== undefined &&
      opts.expectedLedgerGeneration !== startLedgerGeneration
    ) {
      return {
        ok: false,
        error: 'STALE_GENERATION',
        message: `Stale ledger generation for "${opts.channel}" (expected=${opts.expectedLedgerGeneration}, current=${startLedgerGeneration})`
      }
    }

    // 3. DB Health & Write Gate checks
    if (opts.mutatesDb) {
      if (this.writeGateState === 'draining') {
        return {
          ok: false,
          error: 'WRITE_GATE_DRAINING',
          message: 'Database write gate is draining for backup/restore'
        }
      }
      if (this.dbHealthState !== 'healthy') {
        return {
          ok: false,
          error: mapDbHealthToErrorCode(this.dbHealthState),
          message: `Write blocked because database health is "${this.dbHealthState}"`
        }
      }
      if (this.writeGateState === 'frozen_readonly') {
        return {
          ok: false,
          error: 'DB_READONLY_CORRUPTED',
          message: 'Database write gate is frozen read-only'
        }
      }
    } else if (!opts.allowWhenDbUnhealthy && this.dbHealthState !== 'healthy') {
      return {
        ok: false,
        error: mapDbHealthToErrorCode(this.dbHealthState),
        message: `Operation blocked because database health is "${this.dbHealthState}"`
      }
    }

    const ctx: GuardedIpcContext = {
      startEpoch,
      startLedgerGeneration,
      isStillAuthorized: () =>
        !this.isLockedState &&
        this.sessionEpoch === startEpoch &&
        (allowLedgerGenerationChange || this.ledgerGeneration === startLedgerGeneration),
      assertStillAuthorized: () => {
        if (this.isLockedState || this.sessionEpoch !== startEpoch) {
          throw new LockedMidFlightError()
        }
        if (!allowLedgerGenerationChange && this.ledgerGeneration !== startLedgerGeneration) {
          throw new GuardIpcError(
            'CONFLICT',
            'Active ledger profile or database changed while operation was in flight'
          )
        }
      }
    }

    if (opts.mutatesDb) {
      this.activeWriteCount += 1
    }

    let result: T
    try {
      result = await handler(ctx)
    } catch (err) {
      // Invariant: enforce final session/epoch gate on error return path too so raw domain errors never leak after lock!
      if (requirePreSendCheck && (this.isLockedState || this.sessionEpoch !== startEpoch)) {
        return {
          ok: false,
          error: 'LOCKED',
          message: 'Session locked before response could be returned'
        }
      }
      if (
        requirePreSendCheck &&
        !allowLedgerGenerationChange &&
        this.ledgerGeneration !== startLedgerGeneration
      ) {
        return {
          ok: false,
          error: 'CONFLICT',
          message: 'Active ledger profile changed while request was in flight'
        }
      }
      if (err instanceof LockedMidFlightError) {
        return { ok: false, error: 'LOCKED', message: err.message }
      }
      if (err instanceof GuardIpcError) {
        return { ok: false, error: err.code, message: err.message, details: err.details }
      }
      if (isZodLikeError(err)) {
        return {
          ok: false,
          error: 'VALIDATION_ERROR',
          message: 'Invalid IPC request payload',
          details: err.issues
        }
      }
      if (hasErrorCode(err, 'OVERSELL_ERROR')) {
        return {
          ok: false,
          error: 'OVERSELL_ERROR',
          message: err instanceof Error ? err.message : 'Oversell rejected'
        }
      }
      return {
        ok: false,
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Unexpected IPC handler error'
      }
    } finally {
      if (opts.mutatesDb) {
        this.releaseActiveWriteSlot()
      }
    }

    // 4. Pre-send lock, sessionEpoch & ledgerGeneration re-check (Spec §5.3, Review Focus #5, Invariant:)
    if (requirePreSendCheck && (this.isLockedState || this.sessionEpoch !== startEpoch)) {
      return {
        ok: false,
        error: 'LOCKED',
        message: 'Session locked before response could be returned'
      }
    }
    if (
      requirePreSendCheck &&
      !allowLedgerGenerationChange &&
      this.ledgerGeneration !== startLedgerGeneration
    ) {
      return {
        ok: false,
        error: 'CONFLICT',
        message: 'Active ledger profile changed before response could be returned'
      }
    }

    return {
      ok: true,
      data: result,
      epoch: this.sessionEpoch
    }
  }
}

function isZodLikeError(err: unknown): err is { name: string; issues: unknown } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name: unknown }).name === 'ZodError' &&
    'issues' in err
  )
}

function hasErrorCode(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: unknown }).code === code
  )
}
