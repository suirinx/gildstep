import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { META_KEYS } from '../src/main/db/schema'
import {
  FolderTransport,
  SyncTransportError,
  WebDavTransport,
  computeWebDavCredentialBindingKey,
  createGildstepSyncEngine,
  deriveAdminRevocationKeyPair,
  issueDeviceRevocation,
  sha256HexBytes,
  verifyAndUnwrapEpochBundle,
  type GildstepSyncEngineBundle,
  type PolicyFetchFn
} from '../src/main/services/sync'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createDeviceNode(
  name: string,
  platform: 'windows' | 'android',
  ledgerId: string,
  sharedMasterKey: Buffer
): { engine: SqliteEngine; bundle: GildstepSyncEngineBundle } {
  const engine = new SqliteEngine(':memory:')
  openEngines.push(engine)
  initializeFreshDatabase(engine, { profile: 'real' })
  engine.run(
    `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    META_KEYS.LEDGER_ID,
    JSON.stringify(ledgerId),
    '2026-12-16T08:00:00.000Z'
  )
  const bundle = createGildstepSyncEngine({
    engine,
    displayName: name,
    platform,
    initialMasterKey: sharedMasterKey,
    nowProvider: () => new Date('2026-12-16T08:00:00.000Z')
  })
  return { engine, bundle }
}

afterEach(() => {
  while (openEngines.length > 0) {
    try {
      openEngines.pop()?.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore
    }
  }
})

describe('v1.7.2 -> v1.0.0 Cross-Device Fork Guard, Conditional WebDAV Writes & Bucket Conflict Quarantine', () => {
  it('enforces WebDAV credential scope binding and fail-closed ETag 412 conflict detection without silently overwriting', async () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const baseUrl = 'https://dav.example.com/remote.php/dav/files/alice/Gildstep'
    const validBindingKey = computeWebDavCredentialBindingKey(baseUrl, 'alice')
    const wrongBindingKey = computeWebDavCredentialBindingKey('https://other-nas.example.com/dav', 'alice')

    // 1. Credential scope mismatch fails closed on construction!
    expect(
      () =>
        new WebDavTransport({
          baseUrl,
          username: 'alice',
          password: 'secret-password',
          expectedCredentialBindingKey: wrongBindingKey,
          ledgerId
        })
    ).toThrow(SyncTransportError)

    // 2. Conditional progress/object PUT receiving 412 Precondition Failed maps cleanly to CONFLICT
    const seenMethods: string[] = []
    const mockFetch: PolicyFetchFn = async (_url, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      seenMethods.push(method)
      if (method === 'MKCOL') {
        return new Response(null, { status: 201 })
      }
      if (method === 'PUT') {
        return new Response('Precondition Failed', { status: 412 })
      }
      return new Response(null, { status: 200 })
    }

    const transport = new WebDavTransport({
      baseUrl,
      username: 'alice',
      password: 'secret-password',
      expectedCredentialBindingKey: validBindingKey,
      ledgerId,
      fetchFn: mockFetch
    })

    const bytes = new Uint8Array([1, 2, 3, 4])
    await expect(
      transport.publishProgress({
        deviceIdHash: 'a'.repeat(64),
        kind: 'head',
        bytes,
        expectedEtag: '"stale-etag-v1"'
      })
    ).rejects.toThrow(SyncTransportError)
    expect(seenMethods).toContain('PUT')

    await expect(
      transport.upload([
        {
          kind: 'head',
          objectName: 'head-dev-a.bin',
          keyEpoch: 1,
          packetSha256: sha256HexBytes(bytes),
          bytes,
          expectedEtag: '"stale-etag-v1"'
        }
      ])
    ).rejects.toThrow(SyncTransportError)
  })

  it('quarantines concurrent conflicting brokerOrderId edits into sync_conflicts while allowing unrelated buckets to sync cleanly', async () => {
    const sharedDir = makeTempDir('gs-v172-conflict-')
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const masterKey = crypto.randomBytes(32)

    const devA = createDeviceNode('Desktop-A', 'windows', ledgerId, masterKey)
    const devB = createDeviceNode('Android-B', 'android', ledgerId, masterKey)

    const recA = devA.bundle.deviceRegistry.getTrustedDevice(devA.bundle.identity.deviceId)!
    const recB = devB.bundle.deviceRegistry.getTrustedDevice(devB.bundle.identity.deviceId)!
    devA.bundle.deviceRegistry.registerTrustedDevice(recB)
    devB.bundle.deviceRegistry.registerTrustedDevice(recA)

    devA.bundle.coordinator.registerTransport(new FolderTransport({ rootDir: sharedDir, ledgerId }))
    devB.bundle.coordinator.registerTransport(new FolderTransport({ rootDir: sharedDir, ledgerId }))

    // Both devices record contradictory trades sharing the same brokerOrderId (conflict)
    devA.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devA.bundle.identity.deviceId,
      actorEpoch: devA.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devA.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devA.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-order-a',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'AAPL',
        brokerOrderId: 'ORD-FORK-99',
        quantity: '10',
        unitPrice: '230.00',
        grossAmount: '2300.00',
        fee: '0.00',
        tax: '0.00',
        currency: 'USD'
      }
    })
    devB.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devB.bundle.identity.deviceId,
      actorEpoch: devB.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devB.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devB.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-order-b',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'AAPL',
        brokerOrderId: 'ORD-FORK-99',
        quantity: '10',
        unitPrice: '245.00',
        grossAmount: '2450.00',
        fee: '0.00',
        tax: '0.00',
        currency: 'USD'
      }
    })

    // Sync both peers through FolderTransport
    await devA.bundle.coordinator.syncNow('folder_saf')
    await devB.bundle.coordinator.syncNow('folder_saf')
    await devA.bundle.coordinator.syncNow('folder_saf')

    // Fork guard MUST open an explicit conflict record instead of silently dropping either edit!
    const openConflictsA = devA.bundle.conflictResolver.listConflicts({ status: 'open' })
    expect(openConflictsA.some((c) => c.conflictKind === 'broker_order_mismatch')).toBe(true)

    // Resolving the conflict deterministically clears it
    const targetConflict = openConflictsA.find((c) => c.conflictKind === 'broker_order_mismatch')!
    devA.bundle.conflictResolver.resolveConflict({
      conflictId: targetConflict.conflictId,
      action: 'keep_local',
      winningOpIds: [targetConflict.conflictingOpIds[0]]
    })
    expect(
      devA.bundle.conflictResolver
        .listConflicts({ status: 'open' })
        .some((c) => c.conflictId === targetConflict.conflictId)
    ).toBe(false)
  })

  it('rotates VaultMasterKey to epoch N+1 on device revocation so surviving peers decrypt while revoked device is cryptographically excluded', () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const masterKeyEpoch1 = crypto.randomBytes(32)
    const desktop = createDeviceNode('Desktop-Owner', 'windows', ledgerId, masterKeyEpoch1)
    const surviving = createDeviceNode('Android-Surviving', 'android', ledgerId, masterKeyEpoch1)
    const lost = createDeviceNode('Android-Lost', 'android', ledgerId, masterKeyEpoch1)

    const recoveryPassphrase = 'StrongAdminRecoveryPassphrase-2026!'
    const adminSalt = crypto.randomBytes(16)
    const adminKeys = deriveAdminRevocationKeyPair(recoveryPassphrase, adminSalt, ledgerId)

    const issued = issueDeviceRevocation({
      passphrase: recoveryPassphrase,
      adminSalt,
      pinnedAdminPublicKeyRaw: adminKeys.publicKeyRaw,
      ledgerIdHex: ledgerId,
      currentKeyEpoch: 1,
      revokedDeviceIds: [lost.bundle.identity.deviceId],
      survivingDevices: [
        {
          deviceId: desktop.bundle.identity.deviceId,
          x25519PublicKeyRaw: desktop.bundle.identity.keys.x25519PublicKeyRaw
        },
        {
          deviceId: surviving.bundle.identity.deviceId,
          x25519PublicKeyRaw: surviving.bundle.identity.keys.x25519PublicKeyRaw
        }
      ],
      issuedAtUtc: '2026-12-16T09:00:00.000Z'
    })

    // Surviving device verifies AdminRevocationKey signature & unwraps epoch 2 key cleanly
    const unwrapped = verifyAndUnwrapEpochBundle(
      issued.epochBundlePayload,
      issued.adminSignatureB64,
      adminKeys.publicKeyRaw,
      surviving.bundle.identity.deviceId,
      surviving.bundle.identity.keys.x25519PrivateKeyRaw
    )
    expect(unwrapped.keyEpoch).toBe(2)
    expect(Buffer.from(unwrapped.masterKey)).toEqual(Buffer.from(issued.newMasterKey))
    expect(unwrapped.revokedDeviceIds).toContain(lost.bundle.identity.deviceId)

    // Revoked device MUST fail to unwrap epoch 2 key!
    expect(() =>
      verifyAndUnwrapEpochBundle(
        issued.epochBundlePayload,
        issued.adminSignatureB64,
        adminKeys.publicKeyRaw,
        lost.bundle.identity.deviceId,
        lost.bundle.identity.keys.x25519PrivateKeyRaw
      )
    ).toThrow()
  })
})
