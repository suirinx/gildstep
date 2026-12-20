// LAN Direct Bidirectional Sync Transport & Reusable 7-Endpoint Mutual-Auth Direct HTTP Client.
// Enforces LocalLanPolicy (RFC1918/ULA only, zero system proxy, zero 0.0.0.0, mutual Ed25519/X25519 auth).

import crypto from 'node:crypto'
import type { ImmutableLedgerOperation } from '../../../../shared/engine/ledger'
import type { CheckpointService } from '../CheckpointService'
import type { DeviceRegistry, LocalDeviceIdentityState } from '../DeviceRegistry'
import {
  KeyManager,
  computePairingSessionAndSas,
  x25519SharedSecret,
  type EpochRotationBundle
} from '../KeyManager'
import type { MergeEngine } from '../MergeEngine'
import {
  assertPolicyOutboundUrl,
  createPolicyScopedFetch,
  type PolicyFetchFn,
  type PolicyValidationOptions
} from '../NetworkPolicies'
import type { ActorSeqRange, OperationStore } from '../OperationStore'
import type {
  DevicePairingQrPayload,
  DiscoveredChanges,
  DownloadedSyncObject,
  EncryptedProgressHead,
  EncryptedSyncObject,
  NetworkPolicyId,
  RemoteObjectRef,
  SyncRunSummary,
  SyncTransportCapabilities,
  SyncTransportId,
  TransportCursor,
  UploadReceipt
} from '../SyncContracts'
import type { DirectBidirectionalSyncTransport } from '../SyncCoordinator'
import {
  computeRequestMac,
  decryptBootstrapEnvelope,
  deriveDirectSessionKey,
  signHandshakeTranscript,
  verifyHandshakeTranscript,
  type VaultBootstrapPayload
} from '../SyncHttpServer'
import { SyncTransportError, sha256HexBytes } from '../SyncTransport'

function generateEphemeralX25519(): { privateRaw: Buffer; publicRaw: Buffer } {
  const kp = crypto.generateKeyPairSync('x25519')
  const privDer = kp.privateKey.export({ format: 'der', type: 'pkcs8' })
  const pubDer = kp.publicKey.export({ format: 'der', type: 'spki' })
  return {
    privateRaw: Buffer.from(privDer.subarray(privDer.length - 32)),
    publicRaw: Buffer.from(pubDer.subarray(pubDer.length - 32))
  }
}

export interface DirectHttpTransportOptions {
  baseUrl: string
  peerServerEd25519PublicKeyB64?: string
  localIdentity?: LocalDeviceIdentityState
  fetchFn?: PolicyFetchFn
  nowProvider?: () => Date
  policyValidationOptions?: PolicyValidationOptions
}

interface DirectSessionState {
  sessionId: string
  sessionKey: Buffer
  requestSeq: number
  serverDeviceId: string
  serverKeyEpoch: number
}

export class DirectHttpSyncClient implements DirectBidirectionalSyncTransport {
  public readonly id: SyncTransportId
  public readonly policy: NetworkPolicyId
  public readonly capabilities: SyncTransportCapabilities = {
    supportsIncrementalChangeFeed: false,
    supportsResumableUpload: false,
    supportsDirectBidirectionalHttp: true,
    supportsConditionalWrite: false,
    maxBatchBytes: 256 * 1024
  }

  protected readonly baseUrl: string
  protected readonly fetchFn: PolicyFetchFn
  protected readonly nowProvider: () => Date
  protected readonly policyValidationOptions?: PolicyValidationOptions
  protected peerServerEd25519PublicKeyB64?: string
  protected localIdentity?: LocalDeviceIdentityState
  protected session: DirectSessionState | null = null

  constructor(
    id: SyncTransportId,
    policy: 'LocalLanPolicy' | 'TailscalePolicy',
    options: DirectHttpTransportOptions
  ) {
    this.id = id
    this.policy = policy
    this.policyValidationOptions = options.policyValidationOptions
    const validated = assertPolicyOutboundUrl(policy, options.baseUrl, options.policyValidationOptions)
    this.baseUrl = validated.toString().replace(/\/+$/, '')
    this.peerServerEd25519PublicKeyB64 = options.peerServerEd25519PublicKeyB64
    this.localIdentity = options.localIdentity
    this.fetchFn = createPolicyScopedFetch(policy, options.fetchFn, options.policyValidationOptions)
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public get deliveryScope(): string {
    return `${this.baseUrl}|${this.peerServerEd25519PublicKeyB64 ?? ''}`
  }

  public async connect(): Promise<void> {
    assertPolicyOutboundUrl(this.policy, this.baseUrl, this.policyValidationOptions)
  }

  public async disconnect(): Promise<void> {
    if (this.session) {
      this.session.sessionKey.fill(0)
      this.session = null
    }
  }

  /**
   * Step 1 of QR/SAS Permanent Pairing: exchanges ephemeral X25519 + signed challenge
   * and returns the 6-digit SAS code for visual confirmation on both devices.
   */
  public async initiatePairing(
    qr: DevicePairingQrPayload,
    localIdentity: LocalDeviceIdentityState
  ): Promise<{
    sasCode: string
    ephemeralPrivateKeyRaw: Buffer
    ephemeralPublicKeyRaw: Buffer
    serverEd25519PubRaw: Buffer
    serverX25519PubRaw: Buffer
    serverDeviceId: string
    sessionKey: Buffer
  }> {
    const eph = generateEphemeralX25519()
    const clientNonceB64 = crypto.randomBytes(16).toString('base64')
    const timestampUtc = this.nowProvider().toISOString()
    const edPubB64 = localIdentity.keys.ed25519PublicKeyRaw.toString('base64')
    const xPubB64 = localIdentity.keys.x25519PublicKeyRaw.toString('base64')
    const ephPubB64 = eph.publicRaw.toString('base64')

    const sig = signHandshakeTranscript(
      'gildstep-handshake-pair-v1:',
      {
        protocolVersion: 1,
        mode: 'pair',
        pairingSessionId: qr.randomPairingSessionId,
        deviceId: localIdentity.deviceId,
        ed25519PubB64: edPubB64,
        x25519PubB64: xPubB64,
        ephemeralX25519PubB64: ephPubB64,
        clientNonceB64,
        timestampUtc,
        challengeB64: qr.oneTimeRandomChallenge
      },
      localIdentity.keys.ed25519PrivateKeyRaw
    )

    const resp = await this.postRawJson('/v1/handshake', {
      protocolVersion: 1,
      mode: 'pair',
      pairingSessionId: qr.randomPairingSessionId,
      deviceId: localIdentity.deviceId,
      displayName: localIdentity.displayName,
      platform: localIdentity.platform,
      ed25519PubB64: edPubB64,
      x25519PubB64: xPubB64,
      ephemeralX25519PubB64: ephPubB64,
      clientNonceB64,
      timestampUtc,
      signatureB64: sig
    })

    const serverEdPubRaw = Buffer.from(String(resp.serverEd25519PubB64), 'base64')
    const serverXPubRaw = Buffer.from(String(resp.serverX25519PubB64), 'base64')
    const serverEphPubRaw = Buffer.from(qr.ephemeralPairingPublicKey, 'base64')

    const { signatureB64, ...respWithoutSig } = resp
    const sigOk = verifyHandshakeTranscript(
      'gildstep-handshake-resp-v1:',
      respWithoutSig,
      String(signatureB64 ?? ''),
      serverEdPubRaw
    )
    if (!sigOk) {
      throw new SyncTransportError('AUTH_REQUIRED', 'Server pairing response signature invalid', {
        retryable: false
      })
    }

    const pairingCrypto = computePairingSessionAndSas({
      pairingSessionId: qr.randomPairingSessionId,
      challengeB64: qr.oneTimeRandomChallenge,
      localEphemeralX25519PrivRaw: eph.privateRaw,
      remoteEphemeralX25519PubRaw: serverEphPubRaw,
      initiatorEd25519PubRaw: serverEdPubRaw,
      initiatorX25519EphPubRaw: serverEphPubRaw,
      responderEd25519PubRaw: localIdentity.keys.ed25519PublicKeyRaw,
      responderX25519EphPubRaw: eph.publicRaw
    })

    return {
      sasCode: pairingCrypto.sasCode,
      ephemeralPrivateKeyRaw: eph.privateRaw,
      ephemeralPublicKeyRaw: eph.publicRaw,
      serverEd25519PubRaw: serverEdPubRaw,
      serverX25519PubRaw: serverXPubRaw,
      serverDeviceId: String(resp.serverDeviceId),
      sessionKey: pairingCrypto.sessionKey
    }
  }

  /**
   * Step 2 of QR/SAS Pairing: after both screens confirm the 6-digit SAS code,
   * retrieves and decrypts the VaultBootstrapPayload containing ledgerId + active vault_key_ring.
   */
  public async completePairingAfterSasConfirm(input: {
    qr: DevicePairingQrPayload
    localIdentity: LocalDeviceIdentityState
    ephemeralPublicKeyRaw: Buffer
    sessionKey: Buffer
    serverEd25519PubRaw: Buffer
  }): Promise<{ sessionId: string; bootstrap: VaultBootstrapPayload }> {
    const clientNonceB64 = crypto.randomBytes(16).toString('base64')
    const timestampUtc = this.nowProvider().toISOString()
    const edPubB64 = input.localIdentity.keys.ed25519PublicKeyRaw.toString('base64')
    const xPubB64 = input.localIdentity.keys.x25519PublicKeyRaw.toString('base64')
    const ephPubB64 = input.ephemeralPublicKeyRaw.toString('base64')

    const sig = signHandshakeTranscript(
      'gildstep-handshake-pair-v1:',
      {
        protocolVersion: 1,
        mode: 'pair_confirm',
        pairingSessionId: input.qr.randomPairingSessionId,
        deviceId: input.localIdentity.deviceId,
        ed25519PubB64: edPubB64,
        x25519PubB64: xPubB64,
        ephemeralX25519PubB64: ephPubB64,
        clientNonceB64,
        timestampUtc,
        challengeB64: input.qr.oneTimeRandomChallenge
      },
      input.localIdentity.keys.ed25519PrivateKeyRaw
    )

    const resp = await this.postRawJson('/v1/handshake', {
      protocolVersion: 1,
      mode: 'pair_confirm',
      pairingSessionId: input.qr.randomPairingSessionId,
      deviceId: input.localIdentity.deviceId,
      displayName: input.localIdentity.displayName,
      platform: input.localIdentity.platform,
      ed25519PubB64: edPubB64,
      x25519PubB64: xPubB64,
      ephemeralX25519PubB64: ephPubB64,
      clientNonceB64,
      timestampUtc,
      signatureB64: sig
    })

    const { signatureB64, ...respWithoutSig } = resp
    if (
      !verifyHandshakeTranscript(
        'gildstep-handshake-resp-v1:',
        respWithoutSig,
        String(signatureB64 ?? ''),
        input.serverEd25519PubRaw
      )
    ) {
      throw new SyncTransportError('AUTH_REQUIRED', 'Server pairing confirm signature invalid', {
        retryable: false
      })
    }

    const encryptedBootstrap = String(resp.encryptedVaultBootstrapB64 ?? '')
    if (!encryptedBootstrap) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Pairing SAS has not been confirmed on the peer device yet',
        { retryable: false }
      )
    }

    const bootstrap = decryptBootstrapEnvelope(
      input.sessionKey,
      input.qr.randomPairingSessionId,
      encryptedBootstrap
    )
    const sessionId = String(resp.sessionId)
    this.peerServerEd25519PublicKeyB64 = bootstrap.serverDevice.ed25519PublicKeyB64
    this.session = {
      sessionId,
      sessionKey: Buffer.from(input.sessionKey),
      requestSeq: 0,
      serverDeviceId: bootstrap.serverDevice.deviceId,
      serverKeyEpoch: Number(resp.keyEpoch ?? 1)
    }

    return { sessionId, bootstrap }
  }

  /**
   * Establishes a daily permanent-trust session using mutual Ed25519 signatures + ephemeral X25519.
   * Zero QR scanning needed once paired!
   */
  public async openPermanentSession(
    localIdentity: LocalDeviceIdentityState,
    expectedServerEd25519PubB64?: string
  ): Promise<DirectSessionState> {
    const eph = generateEphemeralX25519()
    const clientNonceB64 = crypto.randomBytes(16).toString('base64')
    const timestampUtc = this.nowProvider().toISOString()
    const ephPubB64 = eph.publicRaw.toString('base64')

    const sig = signHandshakeTranscript(
      'gildstep-handshake-session-v1:',
      {
        protocolVersion: 1,
        mode: 'session',
        ledgerId: localIdentity.ledgerId,
        deviceId: localIdentity.deviceId,
        ephemeralX25519PubB64: ephPubB64,
        clientNonceB64,
        timestampUtc
      },
      localIdentity.keys.ed25519PrivateKeyRaw
    )

    const resp = await this.postRawJson('/v1/handshake', {
      protocolVersion: 1,
      mode: 'session',
      ledgerId: localIdentity.ledgerId,
      deviceId: localIdentity.deviceId,
      ephemeralX25519PubB64: ephPubB64,
      clientNonceB64,
      timestampUtc,
      signatureB64: sig
    })

    const pinnedPubB64 = expectedServerEd25519PubB64 ?? this.peerServerEd25519PublicKeyB64
    const serverEdPubB64 = String(resp.serverEd25519PubB64 ?? '')
    if (pinnedPubB64 && serverEdPubB64 !== pinnedPubB64) {
      throw new SyncTransportError(
        'AUTH_REQUIRED',
        'Server Ed25519 public key does not match pinned trusted device',
        { retryable: false }
      )
    }
    const serverEdPubRaw = Buffer.from(serverEdPubB64, 'base64')
    const { signatureB64, ...respWithoutSig } = resp
    if (
      !verifyHandshakeTranscript(
        'gildstep-handshake-resp-v1:',
        respWithoutSig,
        String(signatureB64 ?? ''),
        serverEdPubRaw
      )
    ) {
      throw new SyncTransportError('AUTH_REQUIRED', 'Server session handshake signature invalid', {
        retryable: false
      })
    }

    const serverEphPubRaw = Buffer.from(String(resp.serverEphemeralX25519PubB64), 'base64')
    const sharedSecret = x25519SharedSecret(eph.privateRaw, serverEphPubRaw)
    const sessionKey = deriveDirectSessionKey({
      sharedSecret,
      transcriptPayload: {
        ledgerId: localIdentity.ledgerId,
        clientDeviceId: localIdentity.deviceId,
        serverDeviceId: String(resp.serverDeviceId),
        clientEphemeralX25519PubB64: ephPubB64,
        serverEphemeralX25519PubB64: String(resp.serverEphemeralX25519PubB64),
        clientNonceB64,
        serverNonceB64: String(resp.serverNonceB64)
      }
    })

    this.session = {
      sessionId: String(resp.sessionId),
      sessionKey,
      requestSeq: 0,
      serverDeviceId: String(resp.serverDeviceId),
      serverKeyEpoch: Number(resp.keyEpoch ?? 1)
    }
    return this.session
  }

  public async postAuthenticated(
    endpointPath: string,
    payload: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (!this.session) {
      throw new SyncTransportError('AUTH_REQUIRED', 'No active sync session; run handshake first', {
        retryable: false
      })
    }
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8')
    const nonce = crypto.randomBytes(16).toString('hex')
    const requestSeq = ++this.session.requestSeq
    const mac = computeRequestMac({
      sessionKey: this.session.sessionKey,
      method: 'POST',
      path: endpointPath,
      nonce,
      requestSeq,
      rawBody
    })

    const resp = await this.fetchFn(`${this.baseUrl}${endpointPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Gildstep-Session-Id': this.session.sessionId,
        'X-Gildstep-Nonce': nonce,
        'X-Gildstep-Request-Seq': String(requestSeq),
        'X-Gildstep-Mac': mac
      },
      body: rawBody
    })

    const text = await resp.text()
    let json: Record<string, unknown> = {}
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    } catch {
      json = { raw: text }
    }
    if (!resp.ok) {
      throw this.mapHttpError(resp.status, String(json.error ?? ''), String(json.message ?? text))
    }
    return json
  }

  public async pushRevocationBundle(
    ledgerId: string,
    bundle: EpochRotationBundle
  ): Promise<{ accepted: boolean; activeKeyEpoch: number; revokedDeviceIds: string[] }> {
    const resp = await this.postAuthenticated('/v1/devices/revoke', {
      protocolVersion: 1,
      ledgerId,
      epochBundlePayload: bundle.payload,
      adminSignatureB64: bundle.adminSignatureB64
    })
    return {
      accepted: Boolean(resp.accepted),
      activeKeyEpoch: Number(resp.activeKeyEpoch),
      revokedDeviceIds: Array.isArray(resp.revokedDeviceIds)
        ? resp.revokedDeviceIds.map(String)
        : []
    }
  }

  public async pullCheckpointChunked(
    ledgerId: string,
    checkpointId: string,
    chunkBytes = 256 * 1024
  ): Promise<{ checkpointId: string; packetBytes: Buffer; packetSha256: string }> {
    const chunks: Buffer[] = []
    let byteOffset = 0
    let resolvedId = checkpointId
    let expectedSha = ''

    while (true) {
      const resp = await this.postAuthenticated('/v1/checkpoints/get', {
        protocolVersion: 1,
        ledgerId,
        checkpointId: resolvedId,
        byteOffset,
        maxBytes: chunkBytes
      })
      resolvedId = String(resp.checkpointId)
      expectedSha = String(resp.packetSha256)
      const chunk = Buffer.from(String(resp.chunkBase64), 'base64')
      chunks.push(chunk)
      byteOffset += chunk.byteLength
      if (resp.eof === true || chunk.byteLength === 0) break
    }

    const packetBytes = Buffer.concat(chunks)
    if (sha256HexBytes(packetBytes) !== expectedSha) {
      throw new SyncTransportError('INTEGRITY_ERROR', 'Downloaded checkpoint SHA-256 mismatch', {
        retryable: true
      })
    }
    return { checkpointId: resolvedId, packetBytes, packetSha256: expectedSha }
  }

  public async runDirectBidirectionalSync(context: {
    operationStore: OperationStore
    mergeEngine: MergeEngine
    checkpointService: CheckpointService
    deviceRegistry: DeviceRegistry
    keyManager: KeyManager
    localIdentity: LocalDeviceIdentityState
  }): Promise<SyncRunSummary> {
    await this.connect()
    try {
      if (!this.session) {
        await this.openPermanentSession(context.localIdentity)
      }
      const ledgerId = context.localIdentity.ledgerId

      // 1. Exchange Summary
      const summary = await this.postAuthenticated('/v1/sync/summary', {
        protocolVersion: 1,
        ledgerId,
        clientVersionVector: context.operationStore.getVersionVector(),
        clientKeyEpoch: context.keyManager.activeKeyEpoch,
        knownCheckpointId: context.operationStore.getLatestCheckpoint()?.checkpointId ?? null
      })

      const missingForServer = (summary.missingForServer ?? []) as ActorSeqRange[]
      const availableForClient = (summary.availableForClient ?? []) as ActorSeqRange[]
      const epochBundlesRequired = (summary.epochBundlesRequired ?? []) as number[]

      // 2. Push local operations missing on server
      let uploadedOps = 0
      if (missingForServer.length > 0) {
        const opsToPush = context.operationStore.listOperationsByRanges(missingForServer)
        if (opsToPush.length > 0) {
          const packet = context.keyManager.encodePacket({
            kind: 'op_batch',
            keyEpoch: context.keyManager.activeKeyEpoch,
            plaintext: Buffer.from(JSON.stringify({ operations: opsToPush }), 'utf8'),
            compression: 'gzip'
          })
          const packetHash = sha256HexBytes(packet)
          const pushResp = await this.postAuthenticated('/v1/sync/push', {
            protocolVersion: 1,
            ledgerId,
            batches: [
              {
                packetHash,
                keyEpoch: context.keyManager.activeKeyEpoch,
                packetBase64: packet.toString('base64')
              }
            ]
          })
          const rejected = Array.isArray(pushResp.rejected) ? pushResp.rejected : []
          if (rejected.length > 0) {
            throw new SyncTransportError(
              'SERVER_ERROR',
              `Peer rejected pushed batch: ${JSON.stringify(rejected)}`,
              { retryable: true }
            )
          }
          const accepted = [pushResp.acceptedHashes, pushResp.duplicateHashes]
            .some((hashes) => Array.isArray(hashes) && hashes.includes(packetHash))
          if (!accepted) throw new SyncTransportError('INTEGRITY_ERROR', 'Missing packet confirmation')
          const serverReceived = (pushResp.serverReceivedVector ?? {}) as Record<string, number>
          const acceptedIds = opsToPush
            .filter((o) => (serverReceived[`${o.actorId}:${o.actorEpoch}`] ?? 0) >= o.actorSequence)
            .map((o) => o.operationId)
          if (acceptedIds.length > 0) {
            context.operationStore.markOutboxAcked(acceptedIds)
          }
          if (acceptedIds.length < opsToPush.length) {
            throw new SyncTransportError(
              'SERVER_ERROR',
              `Peer did not confirm all pushed sequences (${acceptedIds.length}/${opsToPush.length})`,
              { retryable: true }
            )
          }
          uploadedOps = acceptedIds.length
        }
      }

      // 3. Pull missing operations & epoch bundles from server
      let downloadedOps = 0
      let appliedOps = 0
      let pendingOps = 0
      let quarantinedConflicts = 0

      if (availableForClient.length > 0 || epochBundlesRequired.length > 0) {
        const incomingOps: ImmutableLedgerOperation[] = []
        const remaining = new Map(availableForClient.map((r) => [r.actorId + ':' + r.actorEpoch, { ...r }]))
        let epochs = epochBundlesRequired
        do {
          const before = incomingOps.length
          const pullResp = await this.postAuthenticated('/v1/sync/pull', {
            protocolVersion: 1,
            ledgerId,
            requestedRanges: [...remaining.values()],
            requestedEpochBundles: epochs,
            maxBytes: 2 * 1024 * 1024
          })

          // Apply epoch bundles first so newer key epochs decrypt seamlessly
          const epochBundles = (pullResp.epochBundles ?? []) as Array<{
            keyEpoch: number
            bundleJson: EpochRotationBundle
          }>
          for (const eb of epochBundles) {
            context.deviceRegistry.applySignedEpochBundle({
              bundle: eb.bundleJson,
              localDeviceId: context.localIdentity.deviceId,
              localX25519PrivateKeyRaw: context.localIdentity.keys.x25519PrivateKeyRaw,
              keyManager: context.keyManager
            })
          }

          const batches = (pullResp.batches ?? []) as Array<{
            packetHash: string
            keyEpoch: number
            packetBase64: string
          }>
          epochs = []
          for (const batch of batches) {
            const bytes = Buffer.from(batch.packetBase64, 'base64')
            if (sha256HexBytes(bytes) !== batch.packetHash) {
              throw new SyncTransportError('INTEGRITY_ERROR', 'Pulled batch hash mismatch', {
                retryable: true
              })
            }
            const decoded = context.keyManager.decodePacket(bytes)
            const parsed = JSON.parse(decoded.plaintext.toString('utf8')) as {
              operations?: ImmutableLedgerOperation[]
            }
            if (decoded.header.kind !== 'op_batch' || !Array.isArray(parsed.operations)) {
              throw new SyncTransportError('INTEGRITY_ERROR', 'Operation batch expected')
            }
            for (const op of parsed.operations) {
              const key = op.actorId + ':' + op.actorEpoch
              const range = remaining.get(key)
              if (!range || op.actorSequence !== range.fromSeq) {
                throw new SyncTransportError('INTEGRITY_ERROR', 'Unexpected operation sequence')
              }
              if (++range.fromSeq > range.toSeq) remaining.delete(key)
              incomingOps.push(op)
            }
          }
          if (remaining.size && (pullResp.hasMore !== true || before === incomingOps.length)) {
            throw new SyncTransportError('NETWORK_ERROR', 'Incomplete operation range', { retryable: true })
          }
        } while (remaining.size)
        downloadedOps = incomingOps.length

        if (incomingOps.length > 0) {
          const mergeOutcome = context.mergeEngine.ingestOperations(incomingOps, {
            transportId: this.id,
            remoteObjectRefPrefix: `${this.id}-pull`
          })
          if (mergeOutcome.rejectedOperationIds.length) {
            throw new SyncTransportError('INTEGRITY_ERROR', 'Some operations could not be applied')
          }
          appliedOps = mergeOutcome.appliedOperationIds.length
          pendingOps = mergeOutcome.pendingOperationIds.length
          quarantinedConflicts = mergeOutcome.quarantinedConflictIds.length
        }
      }

      // 4. Send ACK with updated applied version vector
      // A checkpoint advertised in a summary has not necessarily been received.
      const latestCp = summary.latestCheckpoint as { checkpointId?: string; packetSha256?: string } | null
      const localCp = latestCp?.checkpointId ? context.operationStore.getCheckpointRecord(latestCp.checkpointId) : null
      await this.postAuthenticated('/v1/sync/ack', {
        protocolVersion: 1,
        ledgerId,
        appliedVector: context.operationStore.getVersionVector(),
        acknowledgedCheckpointId: localCp && localCp.packetSha256 === latestCp?.packetSha256 ? localCp.checkpointId : null
      })

      return {
        transportId: this.id,
        uploadedOps,
        downloadedOps,
        appliedOps,
        pendingOps,
        quarantinedConflicts,
        activeKeyEpoch: context.keyManager.activeKeyEpoch,
        completedAtUtc: this.nowProvider().toISOString()
      }
    } finally {
      await this.disconnect()
    }
  }

  // Standard SyncTransport interface methods (delegated cleanly for interface uniformity)
  public async discoverChanges(_cursor: TransportCursor): Promise<DiscoveredChanges> {
    return { refs: [], nextChangeToken: null, fullRescanPerformed: false }
  }

  public async upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]> {
    if (!this.session || !this.localIdentity) {
      throw new SyncTransportError('AUTH_REQUIRED', 'Direct transport requires an active session')
    }
    const batches = objects.map((o) => ({
      packetHash: o.packetSha256,
      keyEpoch: o.keyEpoch,
      packetBase64: Buffer.from(o.bytes).toString('base64')
    }))
    const resp = await this.postAuthenticated('/v1/sync/push', {
      protocolVersion: 1,
      ledgerId: this.localIdentity.ledgerId,
      batches
    })
    const dupSet = new Set((resp.duplicateHashes ?? []) as string[])
    return objects.map((o) => ({
      objectId: o.packetSha256,
      objectName: o.objectName,
      packetSha256: o.packetSha256,
      alreadyExisted: dupSet.has(o.packetSha256)
    }))
  }

  public async download(_refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]> {
    return []
  }

  public async publishProgress(_progress: EncryptedProgressHead): Promise<void> {
    // Handled via /v1/sync/ack on direct HTTP transports
  }

  private async postRawJson(
    endpointPath: string,
    payload: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const resp = await this.fetchFn(`${this.baseUrl}${endpointPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload)
    })
    const text = await resp.text()
    let json: Record<string, unknown> = {}
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    } catch {
      json = { raw: text }
    }
    if (!resp.ok) {
      throw this.mapHttpError(resp.status, String(json.error ?? ''), String(json.message ?? text))
    }
    return json
  }

  private mapHttpError(status: number, code: string, message: string): SyncTransportError {
    if (status === 403 && code === 'DEVICE_REVOKED') {
      return new SyncTransportError('DEVICE_REVOKED', message, { httpStatus: 403, retryable: false })
    }
    if (status === 403 && code === 'INVALID_ADMIN_SIGNATURE') {
      return new SyncTransportError('INVALID_ADMIN_SIGNATURE', message, {
        httpStatus: 403,
        retryable: false
      })
    }
    if (status === 401 && code === 'REPLAY_DETECTED') {
      return new SyncTransportError('REPLAY_DETECTED', message, { httpStatus: 401, retryable: false })
    }
    if (status === 401 || status === 403) {
      return new SyncTransportError('AUTH_REQUIRED', message, { httpStatus: status, retryable: false })
    }
    if (status === 413) {
      return new SyncTransportError('PAYLOAD_TOO_LARGE', message, { httpStatus: 413, retryable: false })
    }
    if (status === 423) {
      return new SyncTransportError('LOCKED', message, { httpStatus: 423, retryable: false })
    }
    if (status === 426) {
      return new SyncTransportError('UPGRADE_REQUIRED', message, { httpStatus: 426, retryable: false })
    }
    if (status === 429) {
      return new SyncTransportError('RATE_LIMITED', message, { httpStatus: 429, retryable: true })
    }
    return new SyncTransportError('SERVER_ERROR', message, {
      httpStatus: status,
      retryable: status >= 500
    })
  }
}

export class LanTransport extends DirectHttpSyncClient {
  constructor(options: DirectHttpTransportOptions) {
    super('lan', 'LocalLanPolicy', options)
  }
}
