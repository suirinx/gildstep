import crypto from 'node:crypto'
import http from 'node:http'
import os from 'node:os'
import {
  LAN_SYNC_DEFAULT_PORT,
  LAN_SYNC_IDLE_TIMEOUT_MS,
  MOBILE_CRYPTO_APP_ID,
  MOBILE_CRYPTO_SPEC_LABEL,
  MOBILE_DRAFT_MAX_BYTES,
  type LanSyncDraftReceivedEvent,
  type LanSyncStartInput,
  type LanSyncStatus,
  type ProfileId
} from '../../../shared/types/domain'
import {
  MobileSyncCodecError,
  buildLanSyncPairingUri,
  buildMobileDraftFileName,
  inspectHfdraftHeader,
  isValidMobileDraftFileName
} from '../../../shared/engine/mobileSyncCodec'
import { generateQrMatrix } from '../../../shared/engine/qrMatrix'
import type { SqliteEngine } from '../../db/engine'
import { SyncMirrorError, type SyncMirrorService } from './syncMirrorService'

export const LAN_SYNC_RATE_LIMIT_PER_MINUTE = 60
const LAN_SYNC_RATE_WINDOW_MS = 60_000

export interface LanSyncServiceOptions {
  syncMirrorService: SyncMirrorService
  getActiveProfile: () => ProfileId
  getEngine: () => SqliteEngine | null
  isLocked: () => boolean
  onDraftReceived?: (event: LanSyncDraftReceivedEvent) => void
  onStatusChanged?: (status: LanSyncStatus) => void
  rateLimitPerMinute?: number
  nowProvider?: () => Date
  resolveLanIp?: () => string
}

function isRfc1918Ipv4(ip: string): boolean {
  if (ip.startsWith('192.168.')) return true
  if (ip.startsWith('10.')) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true
  return false
}

export function detectLocalLanIpv4(): string {
  const ifaces = os.networkInterfaces()
  const candidates: Array<{ ip: string; score: number }> = []
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue
    const lowerName = name.toLowerCase()
    const isVirtual =
      lowerName.includes('vethernet') ||
      lowerName.includes('wsl') ||
      lowerName.includes('docker') ||
      lowerName.includes('vmware') ||
      lowerName.includes('virtualbox') ||
      lowerName.includes('loopback') ||
      lowerName.includes('tailscale')
    for (const info of list) {
      if (!info || info.internal || info.family !== 'IPv4') continue
      if (!isRfc1918Ipv4(info.address)) continue
      let score = isVirtual ? 10 : 100
      if (info.address.startsWith('192.168.')) score += 30
      else if (info.address.startsWith('10.')) score += 20
      else score += 10
      candidates.push({ ip: info.address, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.ip.localeCompare(b.ip))
  return candidates[0]?.ip ?? '127.0.0.1'
}

function timingSafeBearerEquals(authHeader: string | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== 'string' || !expectedToken) return false
  const trimmed = authHeader.trim()
  if (!trimmed.toLowerCase().startsWith('bearer ')) return false
  const provided = trimmed.slice(7).trim()
  if (!provided) return false
  // Hash both sides to fixed 32-byte digests so timingSafeEqual never leaks length
  const a = crypto.createHash('sha256').update(provided, 'utf-8').digest()
  const b = crypto.createHash('sha256').update(expectedToken, 'utf-8').digest()
  return crypto.timingSafeEqual(a, b)
}

function matchesIfNoneMatch(headerVal: string | undefined, currentEtag: string): boolean {
  if (!headerVal || !currentEtag) return false
  const normalizedTarget = currentEtag.replace(/^W\//i, '').trim()
  for (const rawPart of headerVal.split(',')) {
    const part = rawPart.trim()
    if (!part) continue
    if (part === '*') return true
    if (part.replace(/^W\//i, '').trim() === normalizedTarget) return true
  }
  return false
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf-8')
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders ?? {})
  })
  res.end(payload)
}

/**
 * Opt-in LAN Wi-Fi 1-Tap Two-Way Sync HTTP server (v1.9.5).
 * - Strictly OFF by default until the user explicitly starts a session.
 * - Fresh per-session 32-byte ephemeral `lanToken` (timing-safe Bearer auth).
 * - Pairing QR URI carries `channel=lan`, `lanUrl`, and `lanToken` — NEVER the sync passphrase.
 * - Auto-stops after 15 minutes of idle inactivity OR immediately on app lock / profile switch.
 * - Strictly `profile === 'real'` only; incoming `.gsdraft` envelopes are queued for human review
 *   and NEVER auto-committed.
 */
export class LanSyncService {
  private readonly syncMirrorService: SyncMirrorService
  private readonly getActiveProfile: () => ProfileId
  private readonly getEngine: () => SqliteEngine | null
  private readonly isLocked: () => boolean
  private readonly onDraftReceived?: (event: LanSyncDraftReceivedEvent) => void
  private readonly onStatusChanged?: (status: LanSyncStatus) => void
  private readonly rateLimitPerMinute: number
  private readonly nowProvider: () => Date
  private readonly resolveLanIp: () => string

  private server: http.Server | null = null
  private lanToken: string | null = null
  private lanIp: string | null = null
  private port: number = LAN_SYNC_DEFAULT_PORT
  private pairingUri: string | null = null
  private qrMatrix: LanSyncStatus['qrMatrix'] = null
  private startedAt: string | null = null
  private expiresAt: string | null = null
  private idleTimeoutMs: number = LAN_SYNC_IDLE_TIMEOUT_MS
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private requestsServed = 0
  private draftsReceivedCount = 0
  private lastActivityAt: string | null = null
  private readonly rateWindowTimestamps: number[] = []
  private readonly draftListeners = new Set<(event: LanSyncDraftReceivedEvent) => void>()

  constructor(options: LanSyncServiceOptions) {
    this.syncMirrorService = options.syncMirrorService
    this.getActiveProfile = options.getActiveProfile
    this.getEngine = options.getEngine
    this.isLocked = options.isLocked
    this.onDraftReceived = options.onDraftReceived
    this.onStatusChanged = options.onStatusChanged
    this.rateLimitPerMinute =
      typeof options.rateLimitPerMinute === 'number' && options.rateLimitPerMinute > 0
        ? Math.trunc(options.rateLimitPerMinute)
        : LAN_SYNC_RATE_LIMIT_PER_MINUTE
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.resolveLanIp = options.resolveLanIp ?? detectLocalLanIpv4
  }

  public subscribeDraftReceived(listener: (event: LanSyncDraftReceivedEvent) => void): () => void {
    this.draftListeners.add(listener)
    return () => {
      this.draftListeners.delete(listener)
    }
  }

  public getStatus(): LanSyncStatus {
    const running = this.server !== null && this.server.listening
    return {
      running,
      lanUrl: running && this.lanIp ? `http://${this.lanIp}:${this.port}` : null,
      lanIp: running ? this.lanIp : null,
      port: this.port,
      pairingUri: running ? this.pairingUri : null,
      qrMatrix: running ? this.qrMatrix : null,
      startedAt: running ? this.startedAt : null,
      expiresAt: running ? this.expiresAt : null,
      idleTimeoutMs: this.idleTimeoutMs,
      requestsServed: this.requestsServed,
      draftsReceivedCount: this.draftsReceivedCount,
      lastActivityAt: this.lastActivityAt
    }
  }

  /** Test/internal accessor for the current ephemeral session token (never persisted to disk). */
  public getActiveSessionToken(): string | null {
    return this.server && this.server.listening ? this.lanToken : null
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer()
    const now = this.nowProvider()
    this.lastActivityAt = now.toISOString()
    this.expiresAt = new Date(now.getTime() + this.idleTimeoutMs).toISOString()
    this.idleTimer = setTimeout(() => {
      void this.stop()
    }, this.idleTimeoutMs)
    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref()
    }
  }

  private checkRateLimit(): { allowed: boolean; retryAfterSec: number } {
    const nowMs = this.nowProvider().getTime()
    const cutoff = nowMs - LAN_SYNC_RATE_WINDOW_MS
    while (this.rateWindowTimestamps.length > 0 && this.rateWindowTimestamps[0] <= cutoff) {
      this.rateWindowTimestamps.shift()
    }
    if (this.rateWindowTimestamps.length >= this.rateLimitPerMinute) {
      const oldestMs = this.rateWindowTimestamps[0] ?? nowMs
      const retryAfterSec = Math.max(1, Math.ceil((oldestMs + LAN_SYNC_RATE_WINDOW_MS - nowMs) / 1000))
      return { allowed: false, retryAfterSec }
    }
    this.rateWindowTimestamps.push(nowMs)
    return { allowed: true, retryAfterSec: 0 }
  }

  public async start(input: LanSyncStartInput = {}): Promise<LanSyncStatus> {
    if (this.isLocked()) {
      throw new SyncMirrorError('VALIDATION_ERROR', 'Cannot start LAN sync while vault is locked')
    }
    if (this.getActiveProfile() !== 'real') {
      throw new SyncMirrorError(
        'VALIDATION_ERROR',
        'LAN Wi-Fi sync is strictly limited to the real profile (demo profile blocked)'
      )
    }
    const engine = this.getEngine()
    if (!engine || !engine.isOpen()) {
      throw new SyncMirrorError('VALIDATION_ERROR', 'Active real database is unavailable')
    }

    // Ensure any previous session is cleanly torn down so a fresh 32-byte token is generated
    if (this.server) {
      await this.stop()
    }

    const requestedPort =
      typeof input.port === 'number' && Number.isInteger(input.port) && input.port >= 0 && input.port <= 65535
        ? input.port
        : LAN_SYNC_DEFAULT_PORT
    const bindHost =
      typeof input.bindHost === 'string' && input.bindHost.trim().length > 0
        ? input.bindHost.trim()
        : '0.0.0.0'
    const idleTimeoutMs =
      typeof input.idleTimeoutMs === 'number' && Number.isSafeInteger(input.idleTimeoutMs) && input.idleTimeoutMs >= 100
        ? input.idleTimeoutMs
        : LAN_SYNC_IDLE_TIMEOUT_MS

    const token = crypto.randomBytes(32).toString('base64url')
    const detectedIp = bindHost === '127.0.0.1' || bindHost === 'localhost' ? '127.0.0.1' : this.resolveLanIp()

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        srv.off('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        srv.off('error', onError)
        resolve()
      }
      srv.once('error', onError)
      srv.once('listening', onListening)
      srv.listen(requestedPort, bindHost)
    })

    const addr = srv.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort
    const lanUrl = `http://${detectedIp}:${actualPort}`
    const deviceName = this.syncMirrorService.getAnonymousDeviceName()
    const uri = buildLanSyncPairingUri({
      protocolVersion: 1,
      appId: MOBILE_CRYPTO_APP_ID,
      channel: 'lan',
      deviceName,
      lanUrl,
      lanToken: token,
      cryptoSpec: MOBILE_CRYPTO_SPEC_LABEL,
      passphraseRequiredOnDevice: true
    })

    this.server = srv
    this.lanToken = token
    this.lanIp = detectedIp
    this.port = actualPort
    this.pairingUri = uri
    this.qrMatrix = generateQrMatrix(uri, 'M')
    this.idleTimeoutMs = idleTimeoutMs
    this.requestsServed = 0
    this.draftsReceivedCount = 0
    this.rateWindowTimestamps.length = 0
    const nowIso = this.nowProvider().toISOString()
    this.startedAt = nowIso
    this.resetIdleTimer()

    const status = this.getStatus()
    this.onStatusChanged?.(status)
    return status
  }

  public async stop(): Promise<LanSyncStatus> {
    this.clearIdleTimer()
    const srv = this.server
    this.server = null
    this.lanToken = null
    this.lanIp = null
    this.pairingUri = null
    this.qrMatrix = null
    this.startedAt = null
    this.expiresAt = null
    this.rateWindowTimestamps.length = 0

    if (srv) {
      await new Promise<void>((resolve) => {
        try {
          if (typeof srv.closeAllConnections === 'function') {
            srv.closeAllConnections()
          }
          srv.close(() => resolve())
        } catch {
          resolve()
        }
      })
    }

    const status = this.getStatus()
    this.onStatusChanged?.(status)
    return status
  }

  private async readBodyBounded(
    req: http.IncomingMessage,
    maxBytes: number
  ): Promise<{ ok: true; body: Buffer } | { ok: false; statusCode: number; message: string }> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      let total = 0
      let finished = false

      const done = (
        result: { ok: true; body: Buffer } | { ok: false; statusCode: number; message: string }
      ): void => {
        if (finished) return
        finished = true
        resolve(result)
      }

      req.on('data', (chunk: Buffer | string) => {
        if (finished) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.length
        if (total > maxBytes) {
          req.destroy()
          done({
            ok: false,
            statusCode: 413,
            message: `Draft payload exceeds maximum ${maxBytes} byte limit`
          })
          return
        }
        chunks.push(buf)
      })
      req.on('end', () => {
        done({ ok: true, body: Buffer.concat(chunks, total) })
      })
      req.on('error', () => {
        done({ ok: false, statusCode: 400, message: 'Failed to read request body' })
      })
    })
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    try {
      // 1. Fail-closed vault lock & real-profile gate
      if (this.isLocked() || this.getActiveProfile() !== 'real') {
        sendJson(res, 403, { error: 'FORBIDDEN', message: 'LAN sync requires unlocked real profile' })
        void this.stop()
        return
      }

      // 2. Sliding-window rate limit check (BEFORE auth/crypto work to defend against brute force)
      const rate = this.checkRateLimit()
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          { error: 'RATE_LIMITED', message: 'Too many LAN sync requests; retry later' },
          { 'Retry-After': String(rate.retryAfterSec) }
        )
        return
      }

      // 3. Strict timing-safe Bearer token verification
      if (!this.lanToken || !timingSafeBearerEquals(req.headers.authorization, this.lanToken)) {
        sendJson(
          res,
          401,
          { error: 'UNAUTHORIZED', message: 'Valid Bearer lanToken is required' },
          { 'WWW-Authenticate': 'Bearer realm="Gildstep-LAN-Sync"' }
        )
        return
      }

      // Authenticated request resets the 15-minute idle timer
      this.resetIdleTimer()
      this.requestsServed += 1

      const method = (req.method ?? 'GET').toUpperCase()
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = parsedUrl.pathname

      if (pathname === '/api/v1/projection/manifest') {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET' }, { Allow: 'GET' })
          return
        }
        const engine = this.getEngine()
        if (!engine || !engine.isOpen()) {
          sendJson(res, 503, { error: 'UNAVAILABLE', message: 'Active real database unavailable' })
          return
        }
        const artifacts = this.syncMirrorService.getLanProjectionArtifacts({
          engine,
          activeProfile: this.getActiveProfile()
        })
        if (matchesIfNoneMatch(req.headers['if-none-match'], artifacts.etag)) {
          res.writeHead(304, {
            ETag: artifacts.etag,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
          })
          res.end()
          return
        }
        sendJson(res, 200, artifacts.manifest as unknown as Record<string, unknown>, {
          ETag: artifacts.etag
        })
        return
      }

      if (pathname === '/api/v1/projection/latest') {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET' }, { Allow: 'GET' })
          return
        }
        const engine = this.getEngine()
        if (!engine || !engine.isOpen()) {
          sendJson(res, 503, { error: 'UNAVAILABLE', message: 'Active real database unavailable' })
          return
        }
        const artifacts = this.syncMirrorService.getLanProjectionArtifacts({
          engine,
          activeProfile: this.getActiveProfile()
        })
        if (matchesIfNoneMatch(req.headers['if-none-match'], artifacts.etag)) {
          res.writeHead(304, {
            ETag: artifacts.etag,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
          })
          res.end()
          return
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(artifacts.frame.length),
          ETag: artifacts.etag,
          'X-Gildstep-FileName': artifacts.manifest.latestFile,
          'X-Gildstep-Sha256': artifacts.manifest.sha256,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        })
        res.end(artifacts.frame)
        return
      }

      if (pathname === '/api/v1/inbox/draft') {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST' }, { Allow: 'POST' })
          return
        }
        const contentLenHeader = req.headers['content-length']
        if (contentLenHeader) {
          const declaredLen = Number(contentLenHeader)
          if (Number.isFinite(declaredLen) && declaredLen > MOBILE_DRAFT_MAX_BYTES) {
            sendJson(res, 413, {
              error: 'FILE_TOO_LARGE',
              message: `Draft payload exceeds maximum ${MOBILE_DRAFT_MAX_BYTES} byte limit`
            })
            return
          }
        }
        const bodyRes = await this.readBodyBounded(req, MOBILE_DRAFT_MAX_BYTES)
        if (!bodyRes.ok) {
          sendJson(res, bodyRes.statusCode, { error: 'INVALID_BODY', message: bodyRes.message })
          return
        }
        if (bodyRes.body.length === 0) {
          sendJson(res, 400, { error: 'INVALID_PAYLOAD', message: 'Empty draft body' })
          return
        }

        const headerNameRaw = req.headers['x-gildstep-draft-filename']
        const explicitFileName =
          typeof headerNameRaw === 'string' && headerNameRaw.trim().length > 0
            ? headerNameRaw.trim()
            : (parsedUrl.searchParams.get('fileName')?.trim() ?? '')

        let targetFileName = explicitFileName
        if (targetFileName) {
          if (!isValidMobileDraftFileName(targetFileName)) {
            sendJson(res, 400, {
              error: 'INVALID_FILENAME',
              message: `Invalid draft filename: ${targetFileName}`
            })
            return
          }
        } else {
          const inspected = inspectHfdraftHeader(bodyRes.body)
          targetFileName = buildMobileDraftFileName(
            inspected.header.deviceId,
            inspected.header.seq,
            inspected.sha256
          )
        }

        const queued = this.syncMirrorService.enqueueLanDraftFrame({
          fileName: targetFileName,
          frame: bodyRes.body,
          activeProfile: this.getActiveProfile()
        })

        this.draftsReceivedCount += queued.alreadyExists ? 0 : 1
        const receivedAt = this.nowProvider().toISOString()
        const event: LanSyncDraftReceivedEvent = {
          fileName: queued.fileName,
          draftId: queued.draftId,
          deviceId: queued.deviceId,
          seq: queued.seq,
          sizeBytes: queued.sizeBytes,
          receivedAt,
          pendingReviewCount: queued.pendingFileCount
        }
        this.onDraftReceived?.(event)
        for (const listener of this.draftListeners) {
          try {
            listener(event)
          } catch {
            // Ignore listener errors
          }
        }

        sendJson(res, queued.alreadyExists ? 200 : 201, {
          status: 'queued_for_human_review',
          alreadyExists: queued.alreadyExists,
          fileName: queued.fileName,
          draftId: queued.draftId,
          sha256: queued.sha256,
          sizeBytes: queued.sizeBytes,
          pendingReviewCount: queued.pendingFileCount
        })
        return
      }

      sendJson(res, 404, { error: 'NOT_FOUND', message: 'Unknown LAN sync endpoint' })
    } catch (err) {
      if (err instanceof MobileSyncCodecError) {
        const statusCode = err.code === 'FILE_TOO_LARGE' ? 413 : 400
        sendJson(res, statusCode, { error: err.code, message: err.message })
        return
      }
      if (err instanceof SyncMirrorError) {
        const statusCode = err.code === 'VALIDATION_ERROR' || err.code === 'SHA256_MISMATCH' ? 400 : 500
        sendJson(res, statusCode, { error: err.code, message: err.message })
        return
      }
      sendJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Unexpected LAN sync error'
      })
    }
  }
}
