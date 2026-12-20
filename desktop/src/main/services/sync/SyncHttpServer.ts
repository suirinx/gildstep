// 7-Endpoint Authenticated Bidirectional Sync HTTP Server + Permanent Noise-Style QR/SAS Pairing.
// Enforces all 7 per-request security checks, sliding-window rate limits, bounded streaming reads,
// immediate session invalidation on app lock, and ZERO 0.0.0.0 wildcard listener binds.

import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  canonicalJsonStringify,
  type ImmutableLedgerOperation
} from '../../../shared/engine/ledger'
import type { CheckpointService } from './CheckpointService'
import type { DeviceRegistry, LocalDeviceIdentityState } from './DeviceRegistry'
import {
  KeyManager,
  KeyManagerError,
  computeActorIdFromEd25519Pub,
  computePairingSessionAndSas,
  ed25519FromRawPrivate,
  ed25519FromRawPublic,
  x25519SharedSecret,
  type EpochRotationBundle
} from './KeyManager'
import type { MergeEngine } from './MergeEngine'
import {
  assertPolicyListenerBindAddress,
  type ListenerBindValidationOptions
} from './NetworkPolicies'
import type { ActorSeqRange, OperationStore } from './OperationStore'
import type { DevicePairingQrPayload, SyncTransportId, TrustedDeviceRecord } from './SyncContracts'

export const SYNC_HTTP_MAX_CONTROL_BYTES = 64 * 1024 // 64 KiB
export const SYNC_HTTP_MAX_PUSH_BYTES = 4 * 1024 * 1024 // 4 MiB
export const SYNC_HTTP_SESSION_TTL_MS = 10 * 60 * 1000 // 10 minutes
export const SYNC_HTTP_RATE_LIMIT_PER_MIN = 120
export const SYNC_HTTP_DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000 // 5 minutes
export const SYNC_HTTP_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000 // 5 minutes
export const SYNC_HTTP_MAX_SEEN_HANDSHAKE_NONCES = 10_000
export const SYNC_HTTP_PRUNE_INTERVAL_MS = 60 * 1000 // 1 minute

export interface ActiveSyncSession {
  sessionId: string
  deviceId: string
  ledgerId: string
  sessionKey: Buffer
  expiresAtMs: number
  lastRequestSeq: number
  seenNonces: Set<string>
  requestTimestampsMs: number[]
}

export interface PendingPairingSession {
  pairingSessionId: string
  ephemeralPrivateKeyRaw: Buffer
  ephemeralPublicKeyRaw: Buffer
  challengeRaw: Buffer
  candidateAddresses: string[]
  expiresAtMs: number
  /** Populated once peer sends initial pair handshake. */
  peerState?: {
    deviceId: string
    displayName: string
    platform: TrustedDeviceRecord['platform']
    ed25519PubRaw: Buffer
    x25519PubRaw: Buffer
    ephemeralX25519PubRaw: Buffer
    sessionKey: Buffer
    sasCode: string
    sasConfirmed: boolean
  }
}

export interface VaultBootstrapPayload {
  ledgerId: string
  adminRevocationPublicKeyB64: string | null
  adminRevocationSaltB64: string | null
  activeKeyEpoch: number
  keyRing: Array<{ keyEpoch: number; masterKeyBase64: string }>
  serverDevice: {
    deviceId: string
    displayName: string
    platform: TrustedDeviceRecord['platform']
    ed25519PublicKeyB64: string
    x25519PublicKeyB64: string
  }
}

function generateEphemeralX25519(): { privateRaw: Buffer; publicRaw: Buffer } {
  const kp = crypto.generateKeyPairSync('x25519')
  const privDer = kp.privateKey.export({ format: 'der', type: 'pkcs8' })
  const pubDer = kp.publicKey.export({ format: 'der', type: 'spki' })
  return {
    privateRaw: Buffer.from(privDer.subarray(privDer.length - 32)),
    publicRaw: Buffer.from(pubDer.subarray(pubDer.length - 32))
  }
}

export function signHandshakeTranscript(
  domain: string,
  payload: Record<string, unknown>,
  ed25519PrivateKeyRaw: Uint8Array
): string {
  const hash = crypto.createHash('sha256').update(canonicalJsonStringify(payload), 'utf8').digest()
  const msg = Buffer.concat([Buffer.from(domain, 'utf8'), hash])
  return crypto.sign(null, msg, ed25519FromRawPrivate(ed25519PrivateKeyRaw)).toString('base64')
}

export function verifyHandshakeTranscript(
  domain: string,
  payload: Record<string, unknown>,
  signatureB64: string,
  ed25519PublicKeyRaw: Uint8Array
): boolean {
  try {
    const sig = Buffer.from(signatureB64, 'base64')
    if (sig.length !== 64) return false
    const hash = crypto.createHash('sha256').update(canonicalJsonStringify(payload), 'utf8').digest()
    const msg = Buffer.concat([Buffer.from(domain, 'utf8'), hash])
    return crypto.verify(null, msg, ed25519FromRawPublic(ed25519PublicKeyRaw), sig)
  } catch {
    return false
  }
}

export function deriveDirectSessionKey(input: {
  sharedSecret: Uint8Array
  transcriptPayload: Record<string, unknown>
}): Buffer {
  const transcriptHash = crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(input.transcriptPayload), 'utf8')
    .digest()
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(input.sharedSecret),
      transcriptHash,
      Buffer.from('gildstep-v1-direct-session-key', 'utf8'),
      32
    )
  )
}

export function computeRequestMac(input: {
  sessionKey: Uint8Array
  method: string
  path: string
  nonce: string
  requestSeq: number
  rawBody: Uint8Array
}): string {
  const bodySha = crypto.createHash('sha256').update(input.rawBody).digest('hex')
  const canonical = `${input.method.toUpperCase()}\n${input.path}\n${input.nonce}\n${input.requestSeq}\n${bodySha}`
  return crypto
    .createHmac('sha256', Buffer.from(input.sessionKey))
    .update(canonical, 'utf8')
    .digest('hex')
}

export function encryptBootstrapEnvelope(
  sessionKey: Uint8Array,
  pairingSessionId: string,
  bootstrap: VaultBootstrapPayload
): string {
  const iv = crypto.randomBytes(12)
  const aad = Buffer.from(`gildstep-v1-pairing-bootstrap:${pairingSessionId}`, 'utf8')
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(sessionKey), iv)
  cipher.setAAD(aad)
  const pt = Buffer.from(JSON.stringify(bootstrap), 'utf8')
  const ct = Buffer.concat([cipher.update(pt), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, ct, tag]).toString('base64')
}

export function decryptBootstrapEnvelope(
  sessionKey: Uint8Array,
  pairingSessionId: string,
  envelopeB64: string
): VaultBootstrapPayload {
  const buf = Buffer.from(envelopeB64, 'base64')
  if (buf.length < 12 + 16) {
    throw new KeyManagerError('DECRYPT_FAILED', 'Vault bootstrap envelope truncated')
  }
  const iv = buf.subarray(0, 12)
  const tag = buf.subarray(buf.length - 16)
  const ct = buf.subarray(12, buf.length - 16)
  const aad = Buffer.from(`gildstep-v1-pairing-bootstrap:${pairingSessionId}`, 'utf8')
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(sessionKey), iv)
  decipher.setAAD(aad)
  decipher.setAuthTag(tag)
  const pt = Buffer.concat([decipher.update(ct), decipher.final()])
  return JSON.parse(pt.toString('utf8')) as VaultBootstrapPayload
}

export interface SyncHttpServerDeps {
  policy: 'LocalLanPolicy' | 'TailscalePolicy'
  transportId: SyncTransportId
  getLocalIdentity: () => LocalDeviceIdentityState
  deviceRegistry: DeviceRegistry
  operationStore: OperationStore
  mergeEngine: MergeEngine
  checkpointService: CheckpointService
  keyManager: KeyManager
  isLocked?: () => boolean
  isDbReadOnly?: () => boolean
  nowProvider?: () => Date
  rateLimitPerMinute?: number
  pruneIntervalMs?: number
  maxSeenHandshakeNonces?: number
  getEpochBundleByEpoch?: (epoch: number) => EpochRotationBundle | null
}

class HttpRequestError extends Error {
  public readonly status: number
  public readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export class SyncHttpServer {
  private readonly deps: SyncHttpServerDeps
  private readonly nowProvider: () => Date
  private readonly rateLimitPerMin: number
  private readonly pruneIntervalMs: number
  private readonly maxSeenHandshakeNonces: number
  private readonly sessions = new Map<string, ActiveSyncSession>()
  private readonly pairingSessions = new Map<string, PendingPairingSession>()
  private readonly seenHandshakeNonces = new Map<string, number>()
  private readonly epochBundles = new Map<number, EpochRotationBundle>()
  private server: http.Server | null = null
  private boundAddress: { host: string; port: number } | null = null
  private pruneTimer: ReturnType<typeof setInterval> | null = null

  constructor(deps: SyncHttpServerDeps) {
    this.deps = deps
    this.nowProvider = deps.nowProvider ?? (() => new Date())
    this.rateLimitPerMin = deps.rateLimitPerMinute ?? SYNC_HTTP_RATE_LIMIT_PER_MIN
    this.pruneIntervalMs = Math.max(100, deps.pruneIntervalMs ?? SYNC_HTTP_PRUNE_INTERVAL_MS)
    this.maxSeenHandshakeNonces = Math.max(
      1,
      deps.maxSeenHandshakeNonces ?? SYNC_HTTP_MAX_SEEN_HANDSHAKE_NONCES
    )
  }

  /**
   * Prunes expired handshake nonces (older than clock-skew replay window, plus max-cap eviction),
   * expired authenticated sessions (zeroing session keys), and expired pairing sessions.
   */
  public pruneExpiredState(): {
    prunedNonces: number
    prunedSessions: number
    prunedPairingSessions: number
  } {
    const nowMs = this.nowProvider().getTime()
    let prunedNonces = 0
    let prunedSessions = 0
    let prunedPairingSessions = 0

    for (const [nonce, expiresAtMs] of this.seenHandshakeNonces.entries()) {
      if (nowMs > expiresAtMs) {
        this.seenHandshakeNonces.delete(nonce)
        prunedNonces += 1
      }
    }
    while (this.seenHandshakeNonces.size > this.maxSeenHandshakeNonces) {
      const oldest = this.seenHandshakeNonces.keys().next().value
      if (oldest === undefined) break
      this.seenHandshakeNonces.delete(oldest)
      prunedNonces += 1
    }

    for (const [sid, session] of this.sessions.entries()) {
      if (nowMs > session.expiresAtMs) {
        session.sessionKey.fill(0)
        this.sessions.delete(sid)
        prunedSessions += 1
      }
    }

    for (const [pid, ps] of this.pairingSessions.entries()) {
      if (nowMs > ps.expiresAtMs) {
        ps.ephemeralPrivateKeyRaw.fill(0)
        ps.peerState?.sessionKey.fill(0)
        this.pairingSessions.delete(pid)
        prunedPairingSessions += 1
      }
    }

    return { prunedNonces, prunedSessions, prunedPairingSessions }
  }

  public getStateCounts(): {
    activeSessions: number
    pendingPairingSessions: number
    seenHandshakeNonces: number
  } {
    return {
      activeSessions: this.sessions.size,
      pendingPairingSessions: this.pairingSessions.size,
      seenHandshakeNonces: this.seenHandshakeNonces.size
    }
  }

  public registerEpochBundle(bundle: EpochRotationBundle): void {
    this.epochBundles.set(bundle.payload.keyEpoch, bundle)
  }

  /**
   * Immediately wipes all active Noise-style sessions (MUST be called on app lock).
   */
  public invalidateAllSessions(): void {
    for (const s of this.sessions.values()) {
      s.sessionKey.fill(0)
    }
    this.sessions.clear()
  }

  public invalidateDeviceSessions(deviceId: string): void {
    for (const [sid, s] of this.sessions.entries()) {
      if (s.deviceId === deviceId) {
        s.sessionKey.fill(0)
        this.sessions.delete(sid)
      }
    }
  }

  /**
   * Creates a short-lived QR pairing session (TTL 5 min).
   * QR payload carries ZERO Recovery Passphrase, ZERO VaultMasterKey, ZERO financial data!
   */
  public createPairingSession(input: {
    candidateAddresses: string[]
    ttlMs?: number
  }): DevicePairingQrPayload {
    this.pruneExpiredState()
    const ttlMs = input.ttlMs ?? SYNC_HTTP_DEFAULT_PAIRING_TTL_MS
    const pairingSessionId = crypto.randomUUID()
    const eph = generateEphemeralX25519()
    const challengeRaw = crypto.randomBytes(16)
    const expiresAtMs = this.nowProvider().getTime() + ttlMs

    this.pairingSessions.set(pairingSessionId, {
      pairingSessionId,
      ephemeralPrivateKeyRaw: eph.privateRaw,
      ephemeralPublicKeyRaw: eph.publicRaw,
      challengeRaw,
      candidateAddresses: [...input.candidateAddresses],
      expiresAtMs
    })

    return {
      protocolVersion: 1,
      randomPairingSessionId: pairingSessionId,
      ephemeralPairingPublicKey: eph.publicRaw.toString('base64'),
      oneTimeRandomChallenge: challengeRaw.toString('base64'),
      candidateAddresses: [...input.candidateAddresses],
      expiresAt: new Date(expiresAtMs).toISOString()
    }
  }

  public getPendingPairingSas(pairingSessionId: string): string | null {
    return this.pairingSessions.get(pairingSessionId)?.peerState?.sasCode ?? null
  }

  /**
   * User confirms the 6-digit SAS code on Desktop, authorizing permanent device registration
   * and releasing the encrypted vault key ring bootstrap on the peer's confirmation call.
   */
  public confirmPairingSas(pairingSessionId: string, expectedSasCode: string): TrustedDeviceRecord {
    const ps = this.pairingSessions.get(pairingSessionId)
    if (!ps || !ps.peerState) {
      throw new Error('Pairing session not found or peer handshake has not arrived yet')
    }
    if (this.nowProvider().getTime() > ps.expiresAtMs) {
      this.pairingSessions.delete(pairingSessionId)
      throw new Error('Pairing session expired')
    }
    if (ps.peerState.sasCode !== expectedSasCode) {
      throw new Error('6-digit SAS code mismatch; pairing aborted')
    }

    const identity = this.deps.getLocalIdentity()
    const nowIso = this.nowProvider().toISOString()
    const record: TrustedDeviceRecord = {
      deviceId: ps.peerState.deviceId,
      ledgerId: identity.ledgerId,
      displayName: ps.peerState.displayName,
      platform: ps.peerState.platform,
      ed25519PublicKeyB64: ps.peerState.ed25519PubRaw.toString('base64'),
      x25519PublicKeyB64: ps.peerState.x25519PubRaw.toString('base64'),
      currentActorEpoch: 1,
      minKeyEpoch: 1,
      maxKeyEpoch: this.deps.keyManager.activeKeyEpoch,
      status: 'active',
      pairedAt: nowIso,
      lastSeenAt: nowIso,
      revokedAt: null,
      revocationOpId: null,
      revocationSignatureB64: null
    }
    this.deps.deviceRegistry.registerTrustedDevice(record)
    ps.peerState.sasConfirmed = true
    return record
  }

  public async start(input: {
    bindHost: string
    port?: number
    bindValidation?: ListenerBindValidationOptions
  }): Promise<{ host: string; port: number }> {
    if (this.server) {
      await this.stop()
    }
    // Hard Policy Redline: NEVER bind 0.0.0.0, ::, or outside policy!
    const validatedHost = assertPolicyListenerBindAddress(
      this.deps.policy,
      input.bindHost,
      input.bindValidation
    )
    const port = input.port ?? 0

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(port, validatedHost, () => {
        srv.removeListener('error', reject)
        resolve()
      })
    })

    const addr = srv.address() as AddressInfo
    this.server = srv
    this.boundAddress = { host: addr.address, port: addr.port }
    this.pruneTimer = setInterval(() => {
      this.pruneExpiredState()
    }, this.pruneIntervalMs)
    this.pruneTimer.unref?.()
    return this.boundAddress
  }

  public getBoundAddress(): { host: string; port: number } | null {
    return this.boundAddress
  }

  public async stop(): Promise<void> {
    if (this.pruneTimer !== null) {
      clearInterval(this.pruneTimer)
      this.pruneTimer = null
    }
    this.invalidateAllSessions()
    const srv = this.server
    this.server = null
    this.boundAddress = null
    if (!srv) return
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
    })
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (this.deps.isLocked?.()) {
        throw new HttpRequestError(423, 'LOCKED', 'Vault is locked')
      }

      const method = (req.method ?? 'GET').toUpperCase()
      const urlPath = (req.url ?? '/').split('?')[0]
      if (method !== 'POST') {
        throw new HttpRequestError(405, 'METHOD_NOT_ALLOWED', 'Only POST is supported on /v1/*')
      }

      const maxBytes =
        urlPath === '/v1/sync/push' ? SYNC_HTTP_MAX_PUSH_BYTES : SYNC_HTTP_MAX_CONTROL_BYTES
      const rawBody = await this.readBoundedBody(req, maxBytes)

      let parsedBody: Record<string, unknown>
      try {
        const parsed = JSON.parse(rawBody.toString('utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('JSON body must be an object')
        }
        parsedBody = parsed as Record<string, unknown>
      } catch {
        throw new HttpRequestError(400, 'INVALID_JSON', 'Request body must be valid JSON')
      }

      // Check #7: Protocol version compatibility
      if (parsedBody.protocolVersion !== 1) {
        throw new HttpRequestError(426, 'UPGRADE_REQUIRED', 'Unsupported sync protocolVersion')
      }

      // Endpoint #1: Handshake (pairing or permanent session establishment)
      if (urlPath === '/v1/handshake') {
        const result = this.handleHandshake(parsedBody)
        this.sendJson(res, 200, result)
        return
      }

      // Endpoints #2 - #7 require all 7 mandatory per-request security checks!
      const session = this.authenticateSessionRequest(req, method, urlPath, rawBody, parsedBody)

      if (urlPath === '/v1/sync/summary') {
        this.sendJson(res, 200, this.handleSummary(parsedBody))
        return
      }
      if (urlPath === '/v1/sync/push') {
        this.sendJson(res, 200, this.handlePush(parsedBody, session))
        return
      }
      if (urlPath === '/v1/sync/pull') {
        this.sendJson(res, 200, this.handlePull(parsedBody))
        return
      }
      if (urlPath === '/v1/sync/ack') {
        this.sendJson(res, 200, this.handleAck(parsedBody, session))
        return
      }
      if (urlPath === '/v1/checkpoints/get') {
        this.sendJson(res, 200, this.handleCheckpointsGet(parsedBody))
        return
      }
      if (urlPath === '/v1/devices/revoke') {
        this.sendJson(res, 200, this.handleDevicesRevoke(parsedBody))
        return
      }

      throw new HttpRequestError(404, 'NOT_FOUND', `Unknown sync endpoint: ${urlPath}`)
    } catch (err) {
      if (err instanceof HttpRequestError) {
        this.sendJson(res, err.status, { error: err.code, message: err.message })
        return
      }
      this.sendJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Internal sync server error'
      })
    }
  }

  private readBoundedBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      let failed = false

      req.on('data', (chunk: Buffer) => {
        if (failed) return
        total += chunk.length
        if (total > maxBytes) {
          failed = true
          req.pause()
          reject(
            new HttpRequestError(
              413,
              'PAYLOAD_TOO_LARGE',
              `Request body exceeds ${maxBytes} bytes limit`
            )
          )
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (!failed) resolve(Buffer.concat(chunks))
      })
      req.on('error', (err) => {
        if (!failed) {
          failed = true
          reject(err)
        }
      })
    })
  }

  private authenticateSessionRequest(
    req: http.IncomingMessage,
    method: string,
    urlPath: string,
    rawBody: Buffer,
    parsedBody: Record<string, unknown>
  ): ActiveSyncSession {
    const nowMs = this.nowProvider().getTime()
    const sessionId = String(req.headers['x-gildstep-session-id'] ?? '')
    const nonce = String(req.headers['x-gildstep-nonce'] ?? '')
    const reqSeqRaw = String(req.headers['x-gildstep-request-seq'] ?? '')
    const macHex = String(req.headers['x-gildstep-mac'] ?? '')

    const session = this.sessions.get(sessionId)
    if (!session || nowMs > session.expiresAtMs) {
      if (session) this.sessions.delete(sessionId)
      throw new HttpRequestError(401, 'SESSION_INVALID', 'Missing or expired sync session')
    }

    // Check #6: Sliding-window rate limit (120 req/min per session)
    const windowCutoff = nowMs - 60_000
    session.requestTimestampsMs = session.requestTimestampsMs.filter((t) => t > windowCutoff)
    if (session.requestTimestampsMs.length >= this.rateLimitPerMin) {
      throw new HttpRequestError(429, 'RATE_LIMITED', 'Session rate limit exceeded')
    }
    session.requestTimestampsMs.push(nowMs)

    // Check #2: Active device membership (re-checked on EVERY request!)
    const device = this.deps.deviceRegistry.getTrustedDevice(session.deviceId)
    if (!device || device.status !== 'active') {
      this.invalidateDeviceSessions(session.deviceId)
      throw new HttpRequestError(403, 'DEVICE_REVOKED', 'Device is revoked or untrusted')
    }

    // Check #1: Ledger identity match
    const localLedgerId = this.deps.getLocalIdentity().ledgerId
    if (parsedBody.ledgerId !== localLedgerId || session.ledgerId !== localLedgerId) {
      throw new HttpRequestError(403, 'LEDGER_MISMATCH', 'Ledger identity mismatch')
    }

    // Check #4: Replay defense (unique nonce + strictly monotonic request sequence)
    const reqSeq = Number.parseInt(reqSeqRaw, 10)
    if (
      nonce.length < 16 ||
      !Number.isSafeInteger(reqSeq) ||
      reqSeq <= session.lastRequestSeq ||
      session.seenNonces.has(nonce)
    ) {
      throw new HttpRequestError(401, 'REPLAY_DETECTED', 'Replayed nonce or non-monotonic request seq')
    }

    // Check #3: HMAC-SHA256 authenticity under ephemeral Noise-style session key
    const expectedMac = computeRequestMac({
      sessionKey: session.sessionKey,
      method,
      path: urlPath,
      nonce,
      requestSeq: reqSeq,
      rawBody
    })
    const providedBuf = Buffer.from(macHex, 'hex')
    const expectedBuf = Buffer.from(expectedMac, 'hex')
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new HttpRequestError(401, 'INVALID_MAC', 'Invalid session request MAC')
    }

    session.lastRequestSeq = reqSeq
    session.seenNonces.add(nonce)
    this.deps.deviceRegistry.touchDeviceLastSeen(session.deviceId)
    return session
  }

  private handleHandshake(body: Record<string, unknown>): Record<string, unknown> {
    this.pruneExpiredState()
    const mode = String(body.mode ?? '')
    const nowMs = this.nowProvider().getTime()
    const identity = this.deps.getLocalIdentity()

    if (mode === 'pair' || mode === 'pair_confirm') {
      const pairingSessionId = String(body.pairingSessionId ?? '')
      const ps = this.pairingSessions.get(pairingSessionId)
      if (!ps || nowMs > ps.expiresAtMs) {
        if (ps) this.pairingSessions.delete(pairingSessionId)
        throw new HttpRequestError(401, 'PAIRING_EXPIRED', 'Pairing session invalid or expired')
      }

      const deviceId = String(body.deviceId ?? '')
      const displayName = String(body.displayName ?? 'Peer Device')
      const platform = (String(body.platform ?? 'android') as TrustedDeviceRecord['platform'])
      const ed25519PubB64 = String(body.ed25519PubB64 ?? '')
      const x25519PubB64 = String(body.x25519PubB64 ?? '')
      const ephemeralX25519PubB64 = String(body.ephemeralX25519PubB64 ?? '')
      const clientNonceB64 = String(body.clientNonceB64 ?? '')
      const timestampUtc = String(body.timestampUtc ?? '')
      const signatureB64 = String(body.signatureB64 ?? '')

      const edPubRaw = Buffer.from(ed25519PubB64, 'base64')
      const xPubRaw = Buffer.from(x25519PubB64, 'base64')
      const ephPubRaw = Buffer.from(ephemeralX25519PubB64, 'base64')
      if (edPubRaw.length !== 32 || xPubRaw.length !== 32 || ephPubRaw.length !== 32) {
        throw new HttpRequestError(400, 'INVALID_KEY', 'Peer keys must be raw 32-byte base64')
      }
      if (computeActorIdFromEd25519Pub(edPubRaw) !== deviceId) {
        throw new HttpRequestError(400, 'INVALID_DEVICE_ID', 'deviceId must equal SHA-256(ed25519Pub)')
      }

      const verifyOk = verifyHandshakeTranscript(
        'gildstep-handshake-pair-v1:',
        {
          protocolVersion: 1,
          mode,
          pairingSessionId,
          deviceId,
          ed25519PubB64,
          x25519PubB64,
          ephemeralX25519PubB64,
          clientNonceB64,
          timestampUtc,
          challengeB64: ps.challengeRaw.toString('base64')
        },
        signatureB64,
        edPubRaw
      )
      if (!verifyOk) {
        throw new HttpRequestError(401, 'INVALID_SIGNATURE', 'Pairing signature verification failed')
      }

      const pairingCrypto = computePairingSessionAndSas({
        pairingSessionId,
        challengeB64: ps.challengeRaw.toString('base64'),
        localEphemeralX25519PrivRaw: ps.ephemeralPrivateKeyRaw,
        remoteEphemeralX25519PubRaw: ephPubRaw,
        initiatorEd25519PubRaw: identity.keys.ed25519PublicKeyRaw,
        initiatorX25519EphPubRaw: ps.ephemeralPublicKeyRaw,
        responderEd25519PubRaw: edPubRaw,
        responderX25519EphPubRaw: ephPubRaw
      })

      if (!ps.peerState) {
        ps.peerState = {
          deviceId,
          displayName,
          platform,
          ed25519PubRaw: edPubRaw,
          x25519PubRaw: xPubRaw,
          ephemeralX25519PubRaw: ephPubRaw,
          sessionKey: pairingCrypto.sessionKey,
          sasCode: pairingCrypto.sasCode,
          sasConfirmed: false
        }
      }

      const serverNonceB64 = crypto.randomBytes(16).toString('base64')
      let sessionId = ''
      let encryptedVaultBootstrapB64: string | undefined

      if (ps.peerState.sasConfirmed) {
        // User confirmed 6-digit SAS! Transfer encrypted vault_key_ring and issue permanent session
        const admin = this.deps.deviceRegistry.getAdminRevocationIdentity()
        const keyRing = this.deps.keyManager.listKeyEpochs().map((epoch) => ({
          keyEpoch: epoch,
          masterKeyBase64: this.deps.keyManager.requireMasterKey(epoch).toString('base64')
        }))
        const bootstrap: VaultBootstrapPayload = {
          ledgerId: identity.ledgerId,
          adminRevocationPublicKeyB64: admin.adminPublicKeyB64,
          adminRevocationSaltB64: admin.adminSaltB64,
          activeKeyEpoch: this.deps.keyManager.activeKeyEpoch,
          keyRing,
          serverDevice: {
            deviceId: identity.deviceId,
            displayName: identity.displayName,
            platform: identity.platform,
            ed25519PublicKeyB64: identity.keys.ed25519PublicKeyRaw.toString('base64'),
            x25519PublicKeyB64: identity.keys.x25519PublicKeyRaw.toString('base64')
          }
        }
        encryptedVaultBootstrapB64 = encryptBootstrapEnvelope(
          ps.peerState.sessionKey,
          pairingSessionId,
          bootstrap
        )
        sessionId = crypto.randomUUID()
        this.sessions.set(sessionId, {
          sessionId,
          deviceId,
          ledgerId: identity.ledgerId,
          sessionKey: Buffer.from(ps.peerState.sessionKey),
          expiresAtMs: nowMs + SYNC_HTTP_SESSION_TTL_MS,
          lastRequestSeq: 0,
          seenNonces: new Set<string>(),
          requestTimestampsMs: []
        })
        // Pairing session is single-use once completed!
        this.pairingSessions.delete(pairingSessionId)
      }

      const respCore: Record<string, unknown> = {
        protocolVersion: 1,
        sessionId,
        ledgerId: ps.peerState?.sasConfirmed ? identity.ledgerId : '',
        serverDeviceId: identity.deviceId,
        serverEd25519PubB64: identity.keys.ed25519PublicKeyRaw.toString('base64'),
        serverX25519PubB64: identity.keys.x25519PublicKeyRaw.toString('base64'),
        serverEphemeralX25519PubB64: ps.ephemeralPublicKeyRaw.toString('base64'),
        serverNonceB64,
        keyEpoch: this.deps.keyManager.activeKeyEpoch,
        pairingSasRequired: !ps.peerState?.sasConfirmed
      }
      if (encryptedVaultBootstrapB64) {
        respCore.encryptedVaultBootstrapB64 = encryptedVaultBootstrapB64
      }
      const serverSig = signHandshakeTranscript(
        'gildstep-handshake-resp-v1:',
        respCore,
        identity.keys.ed25519PrivateKeyRaw
      )
      return { ...respCore, signatureB64: serverSig }
    }

    if (mode === 'session') {
      const ledgerId = String(body.ledgerId ?? '')
      const deviceId = String(body.deviceId ?? '')
      const ephemeralX25519PubB64 = String(body.ephemeralX25519PubB64 ?? '')
      const clientNonceB64 = String(body.clientNonceB64 ?? '')
      const timestampUtc = String(body.timestampUtc ?? '')
      const signatureB64 = String(body.signatureB64 ?? '')

      if (ledgerId !== identity.ledgerId) {
        throw new HttpRequestError(403, 'LEDGER_MISMATCH', 'Ledger identity mismatch')
      }

      const device = this.deps.deviceRegistry.getTrustedDevice(deviceId)
      if (!device || device.status !== 'active') {
        throw new HttpRequestError(403, 'DEVICE_REVOKED', 'Device is revoked or not paired')
      }

      const parsedTs = Date.parse(timestampUtc)
      if (!Number.isFinite(parsedTs) || Math.abs(nowMs - parsedTs) > SYNC_HTTP_MAX_CLOCK_SKEW_MS) {
        throw new HttpRequestError(401, 'CLOCK_SKEW', 'Handshake timestamp outside 5-minute window')
      }
      if (clientNonceB64.length < 16 || this.seenHandshakeNonces.has(clientNonceB64)) {
        throw new HttpRequestError(401, 'REPLAY_DETECTED', 'Handshake nonce invalid or replayed')
      }

      const clientEdPub = Buffer.from(device.ed25519PublicKeyB64, 'base64')
      const clientEphPub = Buffer.from(ephemeralX25519PubB64, 'base64')
      if (clientEphPub.length !== 32) {
        throw new HttpRequestError(400, 'INVALID_KEY', 'ephemeralX25519PubB64 must be 32 bytes')
      }

      const ok = verifyHandshakeTranscript(
        'gildstep-handshake-session-v1:',
        {
          protocolVersion: 1,
          mode: 'session',
          ledgerId,
          deviceId,
          ephemeralX25519PubB64,
          clientNonceB64,
          timestampUtc
        },
        signatureB64,
        clientEdPub
      )
      if (!ok) {
        throw new HttpRequestError(401, 'INVALID_SIGNATURE', 'Session handshake signature invalid')
      }
      this.seenHandshakeNonces.set(clientNonceB64, parsedTs + SYNC_HTTP_MAX_CLOCK_SKEW_MS)
      if (this.seenHandshakeNonces.size > this.maxSeenHandshakeNonces) {
        this.pruneExpiredState()
      }

      const serverEph = generateEphemeralX25519()
      const serverNonceB64 = crypto.randomBytes(16).toString('base64')
      const sharedSecret = x25519SharedSecret(serverEph.privateRaw, clientEphPub)
      const sessionKey = deriveDirectSessionKey({
        sharedSecret,
        transcriptPayload: {
          ledgerId,
          clientDeviceId: deviceId,
          serverDeviceId: identity.deviceId,
          clientEphemeralX25519PubB64: ephemeralX25519PubB64,
          serverEphemeralX25519PubB64: serverEph.publicRaw.toString('base64'),
          clientNonceB64,
          serverNonceB64
        }
      })

      const sessionId = crypto.randomUUID()
      this.sessions.set(sessionId, {
        sessionId,
        deviceId,
        ledgerId,
        sessionKey,
        expiresAtMs: nowMs + SYNC_HTTP_SESSION_TTL_MS,
        lastRequestSeq: 0,
        seenNonces: new Set<string>(),
        requestTimestampsMs: []
      })
      this.deps.deviceRegistry.touchDeviceLastSeen(deviceId)

      const respCore: Record<string, unknown> = {
        protocolVersion: 1,
        sessionId,
        ledgerId: identity.ledgerId,
        serverDeviceId: identity.deviceId,
        serverEd25519PubB64: identity.keys.ed25519PublicKeyRaw.toString('base64'),
        serverX25519PubB64: identity.keys.x25519PublicKeyRaw.toString('base64'),
        serverEphemeralX25519PubB64: serverEph.publicRaw.toString('base64'),
        serverNonceB64,
        keyEpoch: this.deps.keyManager.activeKeyEpoch
      }
      const serverSig = signHandshakeTranscript(
        'gildstep-handshake-resp-v1:',
        respCore,
        identity.keys.ed25519PrivateKeyRaw
      )
      return { ...respCore, signatureB64: serverSig }
    }

    throw new HttpRequestError(400, 'INVALID_MODE', `Unsupported handshake mode: ${mode}`)
  }

  private handleSummary(body: Record<string, unknown>): Record<string, unknown> {
    const clientVector = (body.clientVersionVector ?? {}) as Record<string, number>
    const clientKeyEpoch = Number(body.clientKeyEpoch ?? 1)
    const serverVector = this.deps.operationStore.getVersionVector()
    const { missingForLocal, availableForRemote } =
      this.deps.operationStore.computeMissingRanges(clientVector)
    const serverKeyEpoch = this.deps.keyManager.activeKeyEpoch
    const epochBundlesRequired: number[] = []
    for (let ep = clientKeyEpoch + 1; ep <= serverKeyEpoch; ep++) {
      epochBundlesRequired.push(ep)
    }

    return {
      serverVersionVector: serverVector,
      serverKeyEpoch,
      missingForServer: missingForLocal,
      availableForClient: availableForRemote,
      latestCheckpoint: this.deps.operationStore.getLatestCheckpoint(),
      epochBundlesRequired
    }
  }

  private handlePush(
    body: Record<string, unknown>,
    session: ActiveSyncSession
  ): Record<string, unknown> {
    if (this.deps.isDbReadOnly?.()) {
      throw new HttpRequestError(503, 'DB_READONLY', 'Local ledger is in read-only recovery mode')
    }
    const batches = Array.isArray(body.batches)
      ? (body.batches as Array<{ packetHash: string; keyEpoch: number; packetBase64: string }>)
      : []

    const acceptedHashes: string[] = []
    const duplicateHashes: string[] = []
    const rejected: Array<{ packetHash: string; code: string }> = []
    const incomingOps: ImmutableLedgerOperation[] = []

    for (const batch of batches) {
      try {
        const packetBytes = Buffer.from(batch.packetBase64, 'base64')
        const actualHash = crypto.createHash('sha256').update(packetBytes).digest('hex')
        if (actualHash !== batch.packetHash) {
          rejected.push({ packetHash: batch.packetHash, code: 'PACKET_HASH_MISMATCH' })
          continue
        }
        const decoded = this.deps.keyManager.decodePacket(packetBytes)
        if (decoded.header.kind !== 'op_batch') {
          rejected.push({ packetHash: batch.packetHash, code: 'INVALID_PACKET_KIND' })
          continue
        }
        const parsed = JSON.parse(decoded.plaintext.toString('utf8')) as {
          operations?: ImmutableLedgerOperation[]
        }
        const ops = Array.isArray(parsed.operations) ? parsed.operations : []
        if (!ops.length) {
          rejected.push({ packetHash: batch.packetHash, code: 'EMPTY_BATCH' })
          continue
        }
        let allDuplicates = true
        for (const op of ops) {
          if (!this.deps.operationStore.getOperationById(op.operationId)) {
            allDuplicates = false
          }
          incomingOps.push(op)
        }
        if (allDuplicates) {
          duplicateHashes.push(batch.packetHash)
        } else {
          acceptedHashes.push(batch.packetHash)
        }
      } catch (err) {
        rejected.push({
          packetHash: batch.packetHash ?? 'unknown',
          code: err instanceof KeyManagerError ? err.code : 'DECODE_FAILED'
        })
      }
    }

    if (incomingOps.length > 0) {
      const result = this.deps.mergeEngine.ingestOperations(incomingOps, {
        transportId: this.deps.transportId,
        remoteObjectRefPrefix: `http-push:${session.deviceId}`
      })
      if (result.rejectedOperationIds.length || incomingOps.some(
        (op) => this.deps.operationStore.getOperationById(op.operationId)?.operationHash !== op.operationHash
      )) {
        for (const packetHash of [...acceptedHashes, ...duplicateHashes]) {
          rejected.push({ packetHash, code: 'INCOMPLETE_MERGE' })
        }
        acceptedHashes.length = 0
        duplicateHashes.length = 0
      }
    }

    return {
      acceptedHashes,
      duplicateHashes,
      rejected,
      serverReceivedVector: this.deps.operationStore.getVersionVector()
    }
  }

  private handlePull(body: Record<string, unknown>): Record<string, unknown> {
    const requestedRanges = Array.isArray(body.requestedRanges)
      ? (body.requestedRanges as ActorSeqRange[])
      : []
    const requestedEpochBundles = Array.isArray(body.requestedEpochBundles)
      ? (body.requestedEpochBundles as number[])
      : []
    const maxBytes = Math.min(
      SYNC_HTTP_MAX_PUSH_BYTES,
      Math.max(16 * 1024, Number(body.maxBytes ?? 256 * 1024))
    )

    const ops = this.deps.operationStore.listOperationsByRanges(requestedRanges)
    const batches: Array<{ packetHash: string; keyEpoch: number; packetBase64: string }> = []
    let totalBytes = 0
    let hasMore = false

    // Pack into ~64-256 KiB GSOP1 op_batch chunks by keyEpoch
    let currentChunk: ImmutableLedgerOperation[] = []
    let currentEpoch = this.deps.keyManager.activeKeyEpoch

    const flushChunk = (): boolean => {
      if (currentChunk.length === 0) return true
      const packet = this.deps.keyManager.encodePacket({
        kind: 'op_batch',
        keyEpoch: currentEpoch,
        plaintext: Buffer.from(JSON.stringify({ operations: currentChunk }), 'utf8'),
        compression: 'gzip'
      })
      if (totalBytes > 0 && totalBytes + packet.byteLength > maxBytes) {
        hasMore = true
        return false
      }
      const packetHash = crypto.createHash('sha256').update(packet).digest('hex')
      batches.push({
        packetHash,
        keyEpoch: currentEpoch,
        packetBase64: packet.toString('base64')
      })
      totalBytes += packet.byteLength
      currentChunk = []
      return true
    }

    for (const op of ops) {
      const targetEpoch = this.deps.keyManager.hasEpochKey(op.keyEpoch)
        ? op.keyEpoch
        : this.deps.keyManager.activeKeyEpoch
      if (currentChunk.length > 0 && (targetEpoch !== currentEpoch || currentChunk.length >= 100)) {
        if (!flushChunk()) break
      }
      currentEpoch = targetEpoch
      currentChunk.push(op)
    }
    if (!hasMore) {
      flushChunk()
    }

    const epochBundles: Array<{ keyEpoch: number; bundleJson: EpochRotationBundle }> = []
    for (const ep of requestedEpochBundles) {
      const bundle = this.epochBundles.get(ep) ?? this.deps.getEpochBundleByEpoch?.(ep) ?? null
      if (bundle) {
        epochBundles.push({ keyEpoch: ep, bundleJson: bundle })
      }
    }

    return {
      batches,
      epochBundles,
      hasMore,
      nextCursor: null
    }
  }

  private handleAck(
    body: Record<string, unknown>,
    session: ActiveSyncSession
  ): Record<string, unknown> {
    const rawAppliedVector = (body.appliedVector ?? {}) as Record<string, unknown>
    const localVector = this.deps.operationStore.getVersionVector()
    const clampedVector: Record<string, number> = {}

    for (const [key, rawSeq] of Object.entries(rawAppliedVector)) {
      const sep = key.lastIndexOf(':')
      if (sep <= 0 || typeof rawSeq !== 'number' || !Number.isSafeInteger(rawSeq) || rawSeq <= 0) {
        continue
      }
      const epoch = Number.parseInt(key.slice(sep + 1), 10)
      if (!Number.isSafeInteger(epoch) || epoch < 1) continue
      // Clamp remote ACK strictly against locally known contiguous sequence for each actor:epoch
      const localMax = localVector[key]
      if (typeof localMax !== 'number' || !Number.isSafeInteger(localMax) || localMax <= 0) {
        continue
      }
      clampedVector[key] = Math.min(rawSeq, localMax)
    }

    const checkpoint = typeof body.acknowledgedCheckpointId === 'string'
      ? this.deps.operationStore.getCheckpointRecord(body.acknowledgedCheckpointId) : null
    const acknowledgedCheckpointId = checkpoint && Object.entries(checkpoint.versionVector).every(
      ([actor, seq]) => Number.isSafeInteger(clampedVector[actor]) && clampedVector[actor] >= seq
    ) ? checkpoint.checkpointId : null

    for (const [key, seq] of Object.entries(clampedVector)) {
      const sep = key.lastIndexOf(':')
      if (sep <= 0) continue
      const actorId = key.slice(0, sep)
      const epoch = Number.parseInt(key.slice(sep + 1), 10)
      if (!Number.isSafeInteger(epoch) || epoch < 1) continue
      this.deps.operationStore.markCursorAcknowledged(
        this.deps.transportId,
        actorId,
        epoch,
        seq,
        acknowledgedCheckpointId
      )
    }

    if (acknowledgedCheckpointId) {
      this.deps.operationStore.recordCheckpointAck(acknowledgedCheckpointId, session.deviceId)
    }

    const serverAcknowledgedAtUtc = this.nowProvider().toISOString()
    const ledgerId = this.deps.deviceRegistry.getLedgerId()
    const peerScope =
      'sync.delivery.' +
      crypto
        .createHash('sha256')
        .update(JSON.stringify([ledgerId, this.deps.transportId, `peer:${session.deviceId}`]))
        .digest('hex')
    this.deps.operationStore.recordDeliveryVector(
      peerScope,
      clampedVector,
      serverAcknowledgedAtUtc,
      ledgerId
    )

    return {
      ok: true,
      serverAcknowledgedAtUtc
    }
  }

  private handleCheckpointsGet(body: Record<string, unknown>): Record<string, unknown> {
    const checkpointId = String(body.checkpointId ?? '')
    const byteOffset = Math.max(0, Number.parseInt(String(body.byteOffset ?? 0), 10) || 0)
    const maxBytes = Math.min(
      4 * 1024 * 1024,
      Math.max(1024, Number.parseInt(String(body.maxBytes ?? 512 * 1024), 10) || 512 * 1024)
    )

    let packetBytes = this.deps.checkpointService.getCheckpointPacketBytes(checkpointId)
    const meta = this.deps.operationStore.getCheckpointRecord(checkpointId)
    if (!packetBytes && checkpointId === 'latest') {
      const built = this.deps.checkpointService.buildFullHistoryCheckpoint({
        localDeviceId: this.deps.getLocalIdentity().deviceId
      })
      packetBytes = built.packetBytes
      const end = Math.min(packetBytes.byteLength, byteOffset + maxBytes)
      const slice = packetBytes.subarray(byteOffset, end)
      return {
        checkpointId: built.checkpointId,
        keyEpoch: built.keyEpoch,
        totalBytes: packetBytes.byteLength,
        byteOffset,
        chunkBase64: slice.toString('base64'),
        packetSha256: built.packetSha256,
        eof: end >= packetBytes.byteLength
      }
    }

    if (!packetBytes || !meta) {
      throw new HttpRequestError(404, 'CHECKPOINT_NOT_FOUND', `Checkpoint ${checkpointId} not found`)
    }

    const end = Math.min(packetBytes.byteLength, byteOffset + maxBytes)
    const slice = packetBytes.subarray(byteOffset, end)
    return {
      checkpointId: meta.checkpointId,
      keyEpoch: meta.keyEpoch,
      totalBytes: packetBytes.byteLength,
      byteOffset,
      chunkBase64: slice.toString('base64'),
      packetSha256: meta.packetSha256,
      eof: end >= packetBytes.byteLength
    }
  }

  private handleDevicesRevoke(body: Record<string, unknown>): Record<string, unknown> {
    const payload = body.epochBundlePayload as EpochRotationBundle['payload'] | undefined
    const adminSignatureB64 = String(body.adminSignatureB64 ?? '')
    if (!payload || !adminSignatureB64) {
      throw new HttpRequestError(400, 'INVALID_PAYLOAD', 'epochBundlePayload and adminSignatureB64 required')
    }

    const bundle: EpochRotationBundle = { payload, adminSignatureB64 }
    const identity = this.deps.getLocalIdentity()

    try {
      const applied = this.deps.deviceRegistry.applySignedEpochBundle({
        bundle,
        localDeviceId: identity.deviceId,
        localX25519PrivateKeyRaw: identity.keys.x25519PrivateKeyRaw,
        keyManager: this.deps.keyManager
      })
      this.registerEpochBundle(bundle)
      for (const revId of applied.revokedDeviceIds) {
        this.invalidateDeviceSessions(revId)
      }
      return {
        accepted: true,
        activeKeyEpoch: this.deps.keyManager.activeKeyEpoch,
        revokedDeviceIds: applied.revokedDeviceIds
      }
    } catch (err) {
      if (err instanceof KeyManagerError) {
        throw new HttpRequestError(403, err.code, err.message)
      }
      throw err
    }
  }

  private sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>): void {
    const json = Buffer.from(JSON.stringify(body), 'utf8')
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(json.byteLength),
      'Cache-Control': 'no-store'
    }
    if (status === 413) {
      headers.Connection = 'close'
    }
    res.writeHead(status, headers)
    res.end(json)
  }
}
