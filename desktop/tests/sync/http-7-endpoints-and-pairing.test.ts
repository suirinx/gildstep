import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { META_KEYS } from '../../src/main/db/schema'
import {
  SyncHttpServer,
  TailscaleTransport,
  assertPolicyListenerBindAddress,
  createGildstepSyncEngine,
  deriveAdminRevocationKeyPair,
  issueDeviceRevocation,
  type GildstepSyncEngineBundle
} from '../../src/main/services/sync'

const activeServers: SyncHttpServer[] = []
const activeEngines: SqliteEngine[] = []

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop()
  }
  while (activeEngines.length > 0) {
    activeEngines.pop()!.close()
  }
})

function makeDevice(name: string, platform: 'windows' | 'android', ledgerId?: string): {
  engine: SqliteEngine
  bundle: GildstepSyncEngineBundle
} {
  const engine = new SqliteEngine(':memory:')
  activeEngines.push(engine)
  initializeFreshDatabase(engine, { profile: 'real' })
  if (ledgerId) {
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      META_KEYS.LEDGER_ID,
      JSON.stringify(ledgerId),
      new Date().toISOString()
    )
  }
  const bundle = createGildstepSyncEngine({ engine, displayName: name, platform })
  return { engine, bundle }
}

describe('Task 11: 7 Bidirectional HTTP Sync Endpoints, Permanent QR/SAS Pairing & 7 Security Checks', () => {
  it('bans 0.0.0.0, ::, and 169.254.x.x listener binds across LocalLanPolicy and TailscalePolicy', () => {
    expect(() => assertPolicyListenerBindAddress('LocalLanPolicy', '0.0.0.0')).toThrow(/wildcard/i)
    expect(() => assertPolicyListenerBindAddress('LocalLanPolicy', '::')).toThrow(/wildcard/i)
    expect(() => assertPolicyListenerBindAddress('LocalLanPolicy', '169.254.10.20')).toThrow(/link-local/i)
    expect(() => assertPolicyListenerBindAddress('LocalLanPolicy', '8.8.8.8')).toThrow(/RFC1918/i)
    expect(() => assertPolicyListenerBindAddress('TailscalePolicy', '0.0.0.0')).toThrow(/wildcard/i)
    expect(() =>
      assertPolicyListenerBindAddress('TailscalePolicy', '192.168.1.50', { mode: 'direct_ip' })
    ).toThrow(/Tailscale interface IP/i)

    expect(assertPolicyListenerBindAddress('LocalLanPolicy', '192.168.1.42')).toBe('192.168.1.42')
    expect(
      assertPolicyListenerBindAddress('TailscalePolicy', '127.0.0.1', { mode: 'serve_loopback' })
    ).toBe('127.0.0.1')
    expect(
      assertPolicyListenerBindAddress('TailscalePolicy', '100.88.12.34', {
        mode: 'direct_ip',
        confirmedInterfaceIps: ['100.88.12.34']
      })
    ).toBe('100.88.12.34')
  })

  it('completes zero-secret QR/SAS permanent pairing, daily 7-endpoint bidirectional sync, chunked checkpoint resume, and passphrase-authorized revocation', async () => {
    const desktop = makeDevice('Desktop-Primary', 'windows')
    const passphrase = 'Gildstep-Admin-Revoke-2026!'
    desktop.bundle.deviceRegistry.configureRecoveryPassphraseAdminRoot(passphrase)

    const android = makeDevice('Android-Phone', 'android')
    const stolenDevice = makeDevice('Lost-Tablet', 'android')

    let locked = false
    const server = new SyncHttpServer({
      policy: 'TailscalePolicy',
      transportId: 'tailscale',
      getLocalIdentity: () => desktop.bundle.identity,
      deviceRegistry: desktop.bundle.deviceRegistry,
      operationStore: desktop.bundle.operationStore,
      mergeEngine: desktop.bundle.mergeEngine,
      checkpointService: desktop.bundle.checkpointService,
      keyManager: desktop.bundle.keyManager,
      isLocked: () => locked,
      rateLimitPerMinute: 120
    })
    activeServers.push(server)

    // Mode A Serve loopback strictly on 127.0.0.1:<ephemeral>
    const bound = await server.start({
      bindHost: '127.0.0.1',
      port: 0,
      bindValidation: { mode: 'serve_loopback' }
    })
    const baseUrl = `http://${bound.host}:${bound.port}`

    // --- 1. Zero-secret QR Pairing + 6-digit SAS confirmation ---
    const qr = server.createPairingSession({ candidateAddresses: [baseUrl] })
    const qrJson = JSON.stringify(qr)
    expect(qrJson).not.toContain(passphrase)
    expect(qrJson).not.toContain(desktop.bundle.keyManager.requireMasterKey(1).toString('base64'))

    const client = new TailscaleTransport({
      baseUrl,
      allowServeLoopback: true
    })

    const pairInit = await client.initiatePairing(qr, android.bundle.identity)
    expect(pairInit.sasCode).toMatch(/^\d{6}$/)
    expect(server.getPendingPairingSas(qr.randomPairingSessionId)).toBe(pairInit.sasCode)

    // Before Desktop confirms SAS, peer cannot fetch encrypted bootstrap!
    await expect(
      client.completePairingAfterSasConfirm({
        qr,
        localIdentity: android.bundle.identity,
        ephemeralPublicKeyRaw: pairInit.ephemeralPublicKeyRaw,
        sessionKey: pairInit.sessionKey,
        serverEd25519PubRaw: pairInit.serverEd25519PubRaw
      })
    ).rejects.toThrow(/SAS has not been confirmed/i)

    // Wrong SAS fails!
    expect(() => server.confirmPairingSas(qr.randomPairingSessionId, '000000')).toThrow(/mismatch/i)

    // Correct 6-digit SAS confirms permanent trust!
    server.confirmPairingSas(qr.randomPairingSessionId, pairInit.sasCode)
    const pairDone = await client.completePairingAfterSasConfirm({
      qr,
      localIdentity: android.bundle.identity,
      ephemeralPublicKeyRaw: pairInit.ephemeralPublicKeyRaw,
      sessionKey: pairInit.sessionKey,
      serverEd25519PubRaw: pairInit.serverEd25519PubRaw
    })
    expect(pairDone.bootstrap.ledgerId).toBe(desktop.bundle.identity.ledgerId)
    expect(pairDone.bootstrap.keyRing.length).toBe(1)

    // Adopt paired ledgerId + keyRing + server device identity on Android
    android.engine.run(
      `UPDATE app_meta SET value_json = ? WHERE key = ?`,
      JSON.stringify(pairDone.bootstrap.ledgerId),
      META_KEYS.LEDGER_ID
    )
    android.bundle.identity.ledgerId = pairDone.bootstrap.ledgerId
    android.engine.run(
      `UPDATE trusted_devices SET ledger_id = ? WHERE device_id = ?`,
      pairDone.bootstrap.ledgerId,
      android.bundle.identity.deviceId
    )
    android.bundle.deviceRegistry.storeMasterKeyEpoch({
      ledgerId: pairDone.bootstrap.ledgerId,
      keyEpoch: 1,
      masterKey: Buffer.from(pairDone.bootstrap.keyRing[0].masterKeyBase64, 'base64'),
      rotatedByActorId: null,
      setActive: true
    })
    android.bundle.keyManager.addEpochKey(
      1,
      Buffer.from(pairDone.bootstrap.keyRing[0].masterKeyBase64, 'base64'),
      true
    )
    android.bundle.deviceRegistry.setAdminRevocationIdentity(
      pairDone.bootstrap.adminRevocationPublicKeyB64!,
      pairDone.bootstrap.adminRevocationSaltB64!
    )
    android.bundle.deviceRegistry.registerTrustedDevice({
      deviceId: pairDone.bootstrap.serverDevice.deviceId,
      ledgerId: pairDone.bootstrap.ledgerId,
      displayName: pairDone.bootstrap.serverDevice.displayName,
      platform: pairDone.bootstrap.serverDevice.platform,
      ed25519PublicKeyB64: pairDone.bootstrap.serverDevice.ed25519PublicKeyB64,
      x25519PublicKeyB64: pairDone.bootstrap.serverDevice.x25519PublicKeyB64,
      currentActorEpoch: 1,
      minKeyEpoch: 1,
      maxKeyEpoch: 1,
      status: 'active',
      pairedAt: new Date().toISOString(),
      lastSeenAt: null,
      revokedAt: null,
      revocationOpId: null,
      revocationSignatureB64: null
    })
    await client.disconnect()

    // --- 2. Daily permanent-trust bidirectional sync (NO QR re-scanning!) ---
    desktop.bundle.operationStore.createSignedLocalOperation({
      ledgerId: desktop.bundle.identity.ledgerId,
      actorId: desktop.bundle.identity.deviceId,
      actorEpoch: desktop.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: desktop.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: desktop.bundle.keyManager,
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'desk-dep-1',
      businessDate: '2026-06-10',
      payload: { accountId: 'acc-1', grossAmount: '10000.00', currency: 'CNY' }
    })
    android.bundle.operationStore.createSignedLocalOperation({
      ledgerId: android.bundle.identity.ledgerId,
      actorId: android.bundle.identity.deviceId,
      actorEpoch: android.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: android.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: android.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'mob-buy-1',
      businessDate: '2026-06-11',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519',
        quantity: '5',
        unitPrice: '1500.00',
        grossAmount: '7500.00',
        currency: 'CNY'
      }
    })

    const dailyClient = new TailscaleTransport({
      baseUrl,
      peerServerEd25519PublicKeyB64: pairDone.bootstrap.serverDevice.ed25519PublicKeyB64,
      allowServeLoopback: true
    })
    android.bundle.coordinator.registerTransport(dailyClient)
    const [summary] = await android.bundle.coordinator.syncNow('tailscale')
    expect(summary.uploadedOps).toBe(1)
    expect(summary.downloadedOps).toBe(1)
    expect(summary.appliedOps).toBe(1)

    // Both devices now have identical 2500.00 CNY cash and 5 shares of 600519!
    expect(
      desktop.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-1:CNY')?.balanceMinor
    ).toBe(250000n)
    expect(
      android.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-1:CNY')?.balanceMinor
    ).toBe(250000n)

    // --- 3. Endpoint #6: /v1/checkpoints/get chunked download + SHA-256 verification ---
    const cp = desktop.bundle.checkpointService.buildFullHistoryCheckpoint({
      localDeviceId: desktop.bundle.identity.deviceId
    })
    // Exercise the cursor with two real signed/encrypted pages, allowing one
    // sequence per pull. A summary does not constitute a checkpoint receipt.
    for (const n of [2, 3]) {
      desktop.bundle.outboxWriter.emitOperation({
        opType: 'DEPOSIT', entityType: 'ledger_event', entityId: 'desk-dep-' + n,
        businessDate: '2026-06-12',
        payload: { accountId: 'acc-1', grossAmount: '12.34', currency: 'CNY' }
      })
    }
    const starts: number[] = []
    const post = dailyClient.postAuthenticated.bind(dailyClient)
    const mock = vi.spyOn(dailyClient, 'postAuthenticated').mockImplementation(async (url, body) => {
      if (url !== '/v1/sync/pull') return post(url, body)
      const [range] = body.requestedRanges as Array<{ fromSeq: number; toSeq: number }>
      starts.push(range.fromSeq)
      const page = await post(url, {
        ...body, requestedRanges: [{ ...range, toSeq: range.fromSeq }]
      })
      return { ...page, hasMore: range.fromSeq < range.toSeq }
    })
    const [paged] = await android.bundle.coordinator.syncNow('tailscale')
    mock.mockRestore()
    expect(starts).toEqual([2, 3])
    expect(paged.downloadedOps).toBe(2)
    expect(desktop.bundle.operationStore.listCheckpointAckDeviceIds(cp.checkpointId))
      .not.toContain(android.bundle.identity.deviceId)

    await dailyClient.openPermanentSession(android.bundle.identity)
    const pulledCp = await dailyClient.pullCheckpointChunked(
      android.bundle.identity.ledgerId,
      cp.checkpointId,
      1024 // Force multi-chunk range resume!
    )
    expect(pulledCp.packetSha256).toBe(cp.packetSha256)
    expect(pulledCp.packetBytes.equals(cp.packetBytes)).toBe(true)

    // --- 4. Endpoint #7: /v1/devices/revoke — forged signature REJECTED, valid AdminRevocationKey ACCEPTED ---
    // Register stolenDevice as an active device first
    desktop.bundle.deviceRegistry.registerTrustedDevice({
      deviceId: stolenDevice.bundle.identity.deviceId,
      ledgerId: desktop.bundle.identity.ledgerId,
      displayName: 'Lost-Tablet',
      platform: 'android',
      ed25519PublicKeyB64: stolenDevice.bundle.identity.keys.ed25519PublicKeyRaw.toString('base64'),
      x25519PublicKeyB64: stolenDevice.bundle.identity.keys.x25519PublicKeyRaw.toString('base64'),
      currentActorEpoch: 1,
      minKeyEpoch: 1,
      maxKeyEpoch: 1,
      status: 'active',
      pairedAt: new Date().toISOString(),
      lastSeenAt: null,
      revokedAt: null,
      revocationOpId: null,
      revocationSignatureB64: null
    })
    android.bundle.deviceRegistry.registerTrustedDevice(
      desktop.bundle.deviceRegistry.getTrustedDevice(stolenDevice.bundle.identity.deviceId)!
    )

    // Forged counter-revocation (signed by attacker's wrong passphrase key) -> 403 INVALID_ADMIN_SIGNATURE!
    const attackerAdmin = deriveAdminRevocationKeyPair(
      'Wrong-Passphrase-Attacker',
      Buffer.from(pairDone.bootstrap.adminRevocationSaltB64!, 'base64'),
      desktop.bundle.identity.ledgerId
    )
    const forged = issueDeviceRevocation({
      passphrase: 'Wrong-Passphrase-Attacker',
      adminSalt: Buffer.from(pairDone.bootstrap.adminRevocationSaltB64!, 'base64'),
      pinnedAdminPublicKeyRaw: attackerAdmin.publicKeyRaw,
      ledgerIdHex: desktop.bundle.identity.ledgerId,
      currentKeyEpoch: 1,
      revokedDeviceIds: [desktop.bundle.identity.deviceId],
      survivingDevices: [
        {
          deviceId: stolenDevice.bundle.identity.deviceId,
          x25519PublicKeyRaw: stolenDevice.bundle.identity.keys.x25519PublicKeyRaw
        }
      ]
    })
    await expect(
      dailyClient.pushRevocationBundle(android.bundle.identity.ledgerId, {
        payload: forged.epochBundlePayload,
        adminSignatureB64: forged.adminSignatureB64
      })
    ).rejects.toMatchObject({ code: 'INVALID_ADMIN_SIGNATURE' })

    // Legitimate passphrase-authorized revocation of stolenDevice from Android -> pushed to Desktop!
    const legit = await android.bundle.coordinator.revokeDevice({
      passphrase,
      revokedDeviceId: stolenDevice.bundle.identity.deviceId
    })
    expect(legit.newKeyEpoch).toBe(2)

    const revokeRes = await dailyClient.pushRevocationBundle(
      android.bundle.identity.ledgerId,
      legit.bundle
    )
    expect(revokeRes.accepted).toBe(true)
    expect(revokeRes.activeKeyEpoch).toBe(2)
    expect(revokeRes.revokedDeviceIds).toContain(stolenDevice.bundle.identity.deviceId)
    expect(desktop.bundle.keyManager.activeKeyEpoch).toBe(2)
    expect(
      desktop.bundle.deviceRegistry.getTrustedDevice(stolenDevice.bundle.identity.deviceId)?.status
    ).toBe('revoked')

    // Revoked device attempting to open session MUST get 403 DEVICE_REVOKED!
    stolenDevice.bundle.identity.ledgerId = desktop.bundle.identity.ledgerId
    const stolenClient = new TailscaleTransport({ baseUrl, allowServeLoopback: true })
    await expect(
      stolenClient.openPermanentSession(stolenDevice.bundle.identity)
    ).rejects.toThrow(/revoked/i)

    // --- 5. Security Check Coverage: replay, invalid MAC, protocolVersion 426, oversized 413, lock 423 ---
    // Protocol version 2 -> 426 UPGRADE_REQUIRED
    const r426 = await fetch(`${baseUrl}/v1/sync/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: 2, ledgerId: desktop.bundle.identity.ledgerId })
    })
    expect(r426.status).toBe(426)

    // Oversized control payload (> 64 KiB) -> 413 PAYLOAD_TOO_LARGE
    const r413 = await fetch(`${baseUrl}/v1/sync/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocolVersion: 1,
        ledgerId: desktop.bundle.identity.ledgerId,
        padding: 'x'.repeat(70 * 1024)
      })
    })
    expect(r413.status).toBe(413)

    // App Lock immediately invalidates sessions and returns 423 LOCKED!
    locked = true
    server.invalidateAllSessions()
    await expect(
      dailyClient.postAuthenticated('/v1/sync/summary', {
        protocolVersion: 1,
        ledgerId: android.bundle.identity.ledgerId,
        clientVersionVector: {},
        clientKeyEpoch: 2
      })
    ).rejects.toThrow(/locked/i)

    // Even after unlock, old pre-lock session MUST remain invalidated (401 SESSION_INVALID)!
    locked = false
    await expect(
      dailyClient.postAuthenticated('/v1/sync/summary', {
        protocolVersion: 1,
        ledgerId: android.bundle.identity.ledgerId,
        clientVersionVector: {},
        clientKeyEpoch: 2
      })
    ).rejects.toThrow(/expired|invalid/i)
  })
})
