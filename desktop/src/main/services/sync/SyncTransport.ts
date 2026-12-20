// Unified SyncTransport abstractions, opaque identifiers, error semantics, and retry utilities.
// Zero financial semantics: moves only opaque encrypted binary blobs and progress heads.

import crypto from 'node:crypto'
import type {
  DiscoveredChanges,
  DownloadedSyncObject,
  EncryptedProgressHead,
  EncryptedSyncObject,
  NetworkPolicyId,
  RemoteObjectRef,
  SyncTransport,
  SyncTransportCapabilities,
  SyncTransportId,
  TransportCursor,
  UploadReceipt
} from './SyncContracts'

export type {
  DiscoveredChanges,
  DownloadedSyncObject,
  EncryptedProgressHead,
  EncryptedSyncObject,
  NetworkPolicyId,
  RemoteObjectRef,
  SyncTransport,
  SyncTransportCapabilities,
  SyncTransportId,
  TransportCursor,
  UploadReceipt
}

export type SyncTransportErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_REVOKED'
  | 'DEVICE_REVOKED'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'CONFLICT_412'
  | 'TOKEN_EXPIRED'
  | 'POLICY_VIOLATION'
  | 'REDIRECT_BLOCKED'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR'
  | 'NOT_FOUND'
  | 'PAYLOAD_TOO_LARGE'
  | 'INTEGRITY_ERROR'
  | 'UPGRADE_REQUIRED'
  | 'REPLAY_DETECTED'
  | 'INVALID_ADMIN_SIGNATURE'
  | 'LOCKED'
  | 'DB_READONLY'
  | 'DEMO_MODE_SYNC_BLOCKED'

export class SyncTransportError extends Error {
  public readonly code: SyncTransportErrorCode
  public readonly httpStatus?: number
  public readonly retryAfterMs?: number
  public readonly retryable: boolean

  constructor(
    code: SyncTransportErrorCode,
    message: string,
    options?: {
      httpStatus?: number
      retryAfterMs?: number
      retryable?: boolean
      cause?: unknown
    }
  ) {
    super(message)
    this.name = 'SyncTransportError'
    this.code = code
    this.httpStatus = options?.httpStatus
    this.retryAfterMs = options?.retryAfterMs
    this.retryable =
      options?.retryable ??
      (code === 'RATE_LIMITED' || code === 'NETWORK_ERROR' || code === 'SERVER_ERROR')
    if (options?.cause !== undefined) {
      ;(this as { cause?: unknown }).cause = options.cause
    }
  }
}

export const OPAQUE_OBJECT_FOLDERS = {
  bootstrap: 'bootstrap',
  checkpoint: 'checkpoints',
  op_batch: 'operations',
  head: 'heads',
  ack: 'acknowledgements'
} as const satisfies Record<RemoteObjectRef['kind'], string>

/**
 * Computes a zero-metadata opaque vault folder name (32 hex chars).
 * Reveals neither ledgerId nor user identity on cloud/WebDAV/folder storage.
 */
export function computeOpaqueVaultId(
  ledgerId: string,
  domain = 'gildstep-gdrive-vault'
): string {
  return crypto
    .createHash('sha256')
    .update(`${domain}:${ledgerId}`, 'utf8')
    .digest('hex')
    .slice(0, 32)
}

/**
 * Computes a zero-metadata opaque per-device filename stem (32 hex chars).
 * Reveals neither device hostname nor raw deviceId.
 */
export function computeOpaqueDeviceId(deviceId: string, ledgerId: string): string {
  return crypto
    .createHash('sha256')
    .update(`gildstep-opaque-device:${ledgerId}:${deviceId}`, 'utf8')
    .digest('hex')
    .slice(0, 32)
}

export function sha256HexBytes(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

export interface RetryBackoffOptions {
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  sleepFn?: (ms: number) => Promise<void>
  randomFn?: () => number
  shouldRetry?: (err: unknown, attempt: number) => boolean
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export async function withExponentialBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options?: RetryBackoffOptions
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4)
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 250)
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 10_000)
  const sleepFn = options?.sleepFn ?? defaultSleep
  const randomFn = options?.randomFn ?? Math.random

  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation(attempt)
    } catch (err) {
      lastError = err
      const retryable =
        options?.shouldRetry?.(err, attempt) ??
        (err instanceof SyncTransportError ? err.retryable : false)
      if (!retryable || attempt >= maxAttempts) {
        throw err
      }
      const explicitWait = err instanceof SyncTransportError ? err.retryAfterMs : undefined
      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1))
      const jitter = Math.floor(expDelay * 0.25 * randomFn())
      const delayMs = explicitWait !== undefined ? Math.min(maxDelayMs, Math.max(0, explicitWait)) : expDelay + jitter
      await sleepFn(delayMs)
    }
  }
  throw lastError
}
