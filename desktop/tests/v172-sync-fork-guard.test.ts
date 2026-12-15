import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../src/main/db/profiles'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import {
  SYNC_MANIFEST_FILENAME,
  SyncMirrorService,
  buildSnapshotFileName,
  evaluateSyncState,
  normalizeHttpEtag,
  type WebdavFetchFn
} from '../src/main/services/sync/syncMirrorService'
import type { SyncManifestRecord } from '../src/shared/types/domain'

function createMockSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const str = buf.toString('utf-8')
      if (!str.startsWith('enc:')) throw new Error('corrupt')
      return str.slice(4)
    }
  }
}

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

function mutateRealDb(engine: SqliteEngine, markerValue: string): void {
  engine.run(
    `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('v172_sync_test_marker', ?, '2026-12-14T12:00:00.000Z')
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    JSON.stringify(markerValue)
  )
}

function makeManifest(overrides: Partial<SyncManifestRecord> = {}): SyncManifestRecord {
  const sha = overrides.sha256 ?? 'a'.repeat(64)
  return {
    formatVersion: 1,
    app: 'Gildstep',
    profile: 'real',
    schemaVersion: 10,
    revision: 8,
    deviceId: 'dev-remote-peer',
    deviceName: 'Desktop-BEEF',
    updatedAt: '2026-12-14T10:00:00.000Z',
    latestFile: `gildstep-sync-r000008-20261214-100000-${sha.slice(0, 12)}.gsbackup`,
    sha256: sha,
    sizeBytes: 4096,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    ...overrides
  }
}

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempRoot(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function openRealEngine(dbPath: string): SqliteEngine {
  const engine = new SqliteEngine(dbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, { profile: 'real' })
  return engine
}

afterEach(() => {
  while (openEngines.length > 0) {
    const eng = openEngines.pop()
    try {
      eng?.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('v1.7.2 Cross-Device Sync Fork Guard & WebDAV Conditional Writes', () => {
  it('evaluateSyncState enforces 3 distinct axes and catches same-revision SHA-256 divergence without ever returning in_sync', () => {
    const shaA = 'a'.repeat(64)
    const shaB = 'b'.repeat(64)

    // 1. Identical r8 + matching SHA-256 + no unpublished changes -> in_sync
    const synced = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaA }),
      lastSyncedRevision: 8,
      lastSyncedSha256: shaA,
      localSnapshotSha256: shaA,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: false
    })
    expect(synced.remoteStatus).toBe('in_sync')
    expect(synced.conflictReason).toBeNull()
    expect(synced.remoteRevision).toBe(8)
    expect(synced.lastSyncedRevision).toBe(8)
    expect(synced.hasLocalUnpublishedChanges).toBe(false)
    expect(synced.localUnpublishedChanges).toBe(false)
    expect(synced.remotePayloadSha256).toBe(shaA)
    expect(synced.lastSyncedSha256).toBe(shaA)

    // 2. Identical r8 + matching SHA-256 + unpublished local edits -> local_ahead (never silently in_sync)
    const localEdited = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaA }),
      lastSyncedRevision: 8,
      lastSyncedSha256: shaA,
      localSnapshotSha256: shaA,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: true
    })
    expect(localEdited.remoteStatus).toBe('local_ahead')
    expect(localEdited.conflictReason).toBeNull()
    expect(localEdited.hasLocalUnpublishedChanges).toBe(true)
    expect(localEdited.localUnpublishedChanges).toBe(true)

    // 3. Same revision r8 === r8 BUT remote SHA-256 !== lastSyncedSha256 -> conflict (same_revision_hash_divergence)
    const sameRevFork = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaB, deviceId: 'dev-device-a' }),
      lastSyncedRevision: 8,
      lastSyncedSha256: shaA,
      localSnapshotSha256: shaA,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: false
    })
    expect(sameRevFork.remoteStatus).toBe('conflict')
    expect(sameRevFork.conflictReason).toBe('same_revision_hash_divergence')
    expect(sameRevFork.remoteRevision).toBe(8)
    expect(sameRevFork.lastSyncedRevision).toBe(8)
    expect(sameRevFork.remotePayloadSha256).toBe(shaB)
    expect(sameRevFork.lastSyncedSha256).toBe(shaA)

    // 4. Same revision r8 === r8 with matching lastSyncedSha256 BUT localSnapshotSha256 differs -> conflict
    const localSnapDiverged = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaA }),
      lastSyncedRevision: 8,
      lastSyncedSha256: shaA,
      localSnapshotSha256: shaB,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: false
    })
    expect(localSnapDiverged.remoteStatus).toBe('conflict')
    expect(localSnapDiverged.conflictReason).toBe('same_revision_hash_divergence')

    // 5. Same revision r8 === r8 with missing lastSyncedSha256 -> NEVER in_sync
    const missingBaselineSha = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaA }),
      lastSyncedRevision: 8,
      lastSyncedSha256: null,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: false
    })
    expect(missingBaselineSha.remoteStatus).toBe('conflict')
    expect(missingBaselineSha.conflictReason).toBe('same_revision_hash_divergence')

    // 6. Remote ahead (r8 > r7) + local unpublished edits on different device -> divergent_local_and_remote conflict
    const bothEdited = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaB, deviceId: 'dev-device-b' }),
      lastSyncedRevision: 7,
      lastSyncedSha256: shaA,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: true
    })
    expect(bothEdited.remoteStatus).toBe('conflict')
    expect(bothEdited.conflictReason).toBe('divergent_local_and_remote')

    // 7. Remote ahead (r8 > r7) + clean local -> remote_ahead
    const cleanRemoteAhead = evaluateSyncState({
      remoteManifest: makeManifest({ revision: 8, sha256: shaB, deviceId: 'dev-device-b' }),
      lastSyncedRevision: 7,
      lastSyncedSha256: shaA,
      localDeviceId: 'dev-device-a',
      hasLocalUnpublishedChanges: false
    })
    expect(cleanRemoteAhead.remoteStatus).toBe('remote_ahead')
    expect(cleanRemoteAhead.conflictReason).toBeNull()

    // 8. ETag normalization preserves valid strong/weak ETags and rejects CRLF header injection
    expect(normalizeHttpEtag(' "etag-r8" ')).toBe('"etag-r8"')
    expect(normalizeHttpEtag('W/"etag-r8"')).toBe('W/"etag-r8"')
    expect(normalizeHttpEtag('"bad\r\nX-Injected: 1"')).toBeNull()
    expect(normalizeHttpEtag('')).toBeNull()
  })

  it('catches two devices diverging from r7 to different r8 payloads (shaA !== shaB) as same_revision_hash_divergence and blocks silent overwrite until resolved', async () => {
    const tmpRoot = makeTempRoot('hf-v172-fork-r7-r8-')
    const sharedSyncDir = path.join(tmpRoot, 'shared-sync')
    const isolatedDirB = path.join(tmpRoot, 'offline-sync-b')
    fs.mkdirSync(sharedSyncDir, { recursive: true })
    fs.mkdirSync(isolatedDirB, { recursive: true })

    const pathsA = resolveStoragePaths(path.join(tmpRoot, 'device-a'))
    const pathsB = resolveStoragePaths(path.join(tmpRoot, 'device-b'))
    ensureStorageDirectories(pathsA)
    ensureStorageDirectories(pathsB)

    const engineA = openRealEngine(pathsA.realDbPath)
    const engineB = openRealEngine(pathsB.realDbPath)

    const fixedNow = new Date('2026-12-14T12:00:00.000Z')
    const passphrase = 'fork-guard-passphrase-2026'

    const deviceA = new SyncMirrorService({
      securityDir: pathsA.securityDir,
      storagePaths: pathsA,
      safeStorage: createMockSafeStorage(),
      nowProvider: () => fixedNow
    })
    const deviceB = new SyncMirrorService({
      securityDir: pathsB.securityDir,
      storagePaths: pathsB,
      safeStorage: createMockSafeStorage(),
      nowProvider: () => fixedNow
    })

    await deviceA.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: sharedSyncDir,
      syncPassphrase: passphrase
    })

    // Advance Device A cleanly to r7 so both devices share exact r7 baseline
    let r7Manifest!: SyncManifestRecord
    for (let rev = 1; rev <= 7; rev += 1) {
      mutateRealDb(engineA, `shared-r${rev}`)
      const pushed = await deviceA.pushEncryptedMirror({ engine: engineA, activeProfile: 'real' })
      expect(pushed.status).toBe('pushed')
      expect(pushed.manifest?.revision).toBe(rev)
      r7Manifest = pushed.manifest!
    }
    expect(r7Manifest.revision).toBe(7)

    // Verify snapshot naming is content-addressed with 12-hex SHA-256 prefix
    expect(r7Manifest.latestFile).toBe(
      buildSnapshotFileName(7, fixedNow, r7Manifest.sha256)
    )

    // Sync Device B to exact r7 baseline via sharedSyncDir
    await deviceB.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: sharedSyncDir,
      syncPassphrase: passphrase
    })
    const restoreB = await deviceB.pullAndVerifyOrRestore({
      verifyOnly: false,
      expectedRevision: 7,
      expectedSha256: r7Manifest.sha256,
      restoreFile: async (verifiedDbPath) => {
        engineB.close()
        fs.copyFileSync(verifiedDbPath, pathsB.realDbPath)
        for (const ext of ['-wal', '-shm', '-journal']) {
          const companion = `${pathsB.realDbPath}${ext}`
          if (fs.existsSync(companion)) fs.rmSync(companion, { force: true })
        }
        return { ledgerGeneration: 2 }
      }
    })
    expect(restoreB.status).toBe('restored')

    // Reopen Device B engine on restored r7 DB and verify in_sync
    const engineBRestored = new SqliteEngine(pathsB.realDbPath)
    openEngines.push(engineBRestored)
    const statusBAtR7 = await deviceB.getStatus()
    expect(statusBAtR7.remoteStatus).toBe('in_sync')
    expect(statusBAtR7.remoteRevision).toBe(7)
    expect(statusBAtR7.lastSyncedRevision).toBe(7)
    expect(statusBAtR7.hasLocalUnpublishedChanges).toBe(false)

    // Copy r7 mirror to Device B's offline directory to simulate network partition at r7
    fs.copyFileSync(
      path.join(sharedSyncDir, SYNC_MANIFEST_FILENAME),
      path.join(isolatedDirB, SYNC_MANIFEST_FILENAME)
    )
    fs.copyFileSync(
      path.join(sharedSyncDir, r7Manifest.latestFile),
      path.join(isolatedDirB, r7Manifest.latestFile)
    )

    // Device A mutates locally and pushes r8 (shaA) at identical UTC second
    mutateRealDb(engineA, 'device-a-fork-r8-payload')
    const statusABeforePush = await deviceA.getStatus()
    expect(statusABeforePush.remoteStatus).toBe('local_ahead')
    expect(statusABeforePush.hasLocalUnpublishedChanges).toBe(true)
    expect(statusABeforePush.localUnpublishedChanges).toBe(true)

    const pushAR8 = await deviceA.pushEncryptedMirror({ engine: engineA, activeProfile: 'real' })
    expect(pushAR8.status).toBe('pushed')
    expect(pushAR8.manifest?.revision).toBe(8)
    const manifestA8 = pushAR8.manifest!

    // Immediately after push, Device A with matching r8 & SHA-256 MUST return in_sync
    const statusAAfterPush = await deviceA.getStatus()
    expect(statusAAfterPush.remoteStatus).toBe('in_sync')
    expect(statusAAfterPush.conflictReason).toBeNull()
    expect(statusAAfterPush.remoteRevision).toBe(8)
    expect(statusAAfterPush.lastSyncedRevision).toBe(8)
    expect(statusAAfterPush.hasLocalUnpublishedChanges).toBe(false)
    expect(statusAAfterPush.remotePayloadSha256).toBe(manifestA8.sha256)
    expect(statusAAfterPush.lastSyncedSha256).toBe(manifestA8.sha256)

    // Offline Device B (whose cursor is still at r7 in isolated copy) mutates differently and publishes its own r8 (shaB)
    const cfgBPath = path.join(pathsB.securityDir, 'sync-config.json')
    const rawCfgB = JSON.parse(fs.readFileSync(cfgBPath, 'utf-8')) as Record<string, unknown>
    fs.writeFileSync(
      cfgBPath,
      JSON.stringify({ ...rawCfgB, folderPath: isolatedDirB }, null, 2),
      'utf-8'
    )
    mutateRealDb(engineBRestored, 'device-b-fork-r8-payload')
    const pushBR8 = await deviceB.pushEncryptedMirror({
      engine: engineBRestored,
      activeProfile: 'real'
    })
    expect(pushBR8.status).toBe('pushed')
    expect(pushBR8.manifest?.revision).toBe(8)
    const manifestB8 = pushBR8.manifest!

    // Content-addressed filenames are distinct even at the EXACT same UTC timestamp!
    expect(manifestB8.sha256).not.toBe(manifestA8.sha256)
    expect(manifestB8.latestFile).not.toBe(manifestA8.latestFile)

    // Simulate cloud folder syncing B's r8 snapshot + manifest into sharedSyncDir (overwriting manifest with B's r8)
    fs.copyFileSync(
      path.join(isolatedDirB, manifestB8.latestFile),
      path.join(sharedSyncDir, manifestB8.latestFile)
    )
    fs.copyFileSync(
      path.join(isolatedDirB, SYNC_MANIFEST_FILENAME),
      path.join(sharedSyncDir, SYNC_MANIFEST_FILENAME)
    )

    // Device A checks status: r8 === r8 BUT shaB !== shaA -> MUST report conflict (same_revision_hash_divergence), NEVER in_sync!
    const forkStatus = await deviceA.getStatus()
    expect(forkStatus.remoteStatus).toBe('conflict')
    expect(forkStatus.remoteStatus).not.toBe('in_sync')
    expect(forkStatus.conflictReason).toBe('same_revision_hash_divergence')
    expect(forkStatus.remoteRevision).toBe(8)
    expect(forkStatus.lastSyncedRevision).toBe(8)
    expect(forkStatus.localUnpublishedChanges).toBe(false)
    expect(forkStatus.hasLocalUnpublishedChanges).toBe(false)
    expect(forkStatus.remotePayloadSha256).toBe(manifestB8.sha256)
    expect(forkStatus.lastSyncedSha256).toBe(manifestA8.sha256)
    expect(forkStatus.localSnapshotSha256).toBe(manifestA8.sha256)

    // Device A attempts normal push -> MUST be blocked with same_revision_hash_divergence without touching remote manifest!
    const blockedPush = await deviceA.pushEncryptedMirror({
      engine: engineA,
      activeProfile: 'real'
    })
    expect(blockedPush.status).toBe('conflict')
    expect(blockedPush.conflictReason).toBe('same_revision_hash_divergence')
    expect(blockedPush.remoteRevision).toBe(8)
    expect(blockedPush.lastSyncedRevision).toBe(8)
    expect(blockedPush.remotePayloadSha256).toBe(manifestB8.sha256)
    expect(blockedPush.lastSyncedSha256).toBe(manifestA8.sha256)

    // Remote manifest MUST STILL be Device B's r8 untouched
    const manifestAfterBlocked = JSON.parse(
      fs.readFileSync(path.join(sharedSyncDir, SYNC_MANIFEST_FILENAME), 'utf-8')
    ) as SyncManifestRecord
    expect(manifestAfterBlocked.revision).toBe(8)
    expect(manifestAfterBlocked.sha256).toBe(manifestB8.sha256)

    // Explicit resolution via triple-bound force overwrite succeeds, creates verified conflict copy of B's r8, and advances to r9
    const resolvedPush = await deviceA.pushEncryptedMirror({
      engine: engineA,
      activeProfile: 'real',
      forceOverwriteOnConflict: true,
      expectedTargetIdentity: blockedPush.targetIdentity ?? deviceA.getSettings().targetIdentity!,
      expectedRevision: manifestB8.revision,
      expectedSha256: manifestB8.sha256
    })
    expect(resolvedPush.status).toBe('pushed')
    expect(resolvedPush.manifest?.revision).toBe(9)
    expect(
      fs.existsSync(path.join(sharedSyncDir, `conflict-r000008-${manifestB8.latestFile}`))
    ).toBe(true)

    const postResolveStatus = await deviceA.getStatus()
    expect(postResolveStatus.remoteStatus).toBe('in_sync')
    expect(postResolveStatus.conflictReason).toBeNull()
    expect(postResolveStatus.remoteRevision).toBe(9)
    expect(postResolveStatus.lastSyncedRevision).toBe(9)
    expect(postResolveStatus.hasLocalUnpublishedChanges).toBe(false)
  })

  it('detects local snapshot SHA-256 divergence even when remoteManifest.sha256 equals lastSyncedSha256', async () => {
    const tmpRoot = makeTempRoot('hf-v172-local-snap-div-')
    const syncDir = path.join(tmpRoot, 'sync')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = openRealEngine(storagePaths.realDbPath)

    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage()
    })
    await svc.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir,
      syncPassphrase: 'local-snap-divergence-pass'
    })

    const push1 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(push1.status).toBe('pushed')
    expect((await svc.getStatus()).remoteStatus).toBe('in_sync')

    // Alter on-disk snapshot file while leaving manifest & sync-config untouched
    const snapPath = path.join(syncDir, push1.manifest!.latestFile)
    const tampered = Buffer.concat([fs.readFileSync(snapPath), Buffer.from('diverged')])
    fs.writeFileSync(snapPath, tampered)

    const status = await svc.getStatus()
    expect(status.remoteStatus).toBe('conflict')
    expect(status.conflictReason).toBe('same_revision_hash_divergence')
    expect(status.remotePayloadSha256).toBe(push1.manifest!.sha256)
    expect(status.lastSyncedSha256).toBe(push1.manifest!.sha256)
    expect(status.localSnapshotSha256).toBe(sha256Hex(tampered))
  })

  it('WebDAV publish writes immutable content-addressed snapshot FIRST, sends If-None-Match/If-Match, persists ETag, and converts HTTP 412 into safe non-destructive conflict preserving local changes', async () => {
    const tmpRoot = makeTempRoot('hf-v172-webdav-etag-412-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = openRealEngine(storagePaths.realDbPath)

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

    interface DavEntry {
      body: Buffer
      etag: string
    }
    const davStore = new Map<string, DavEntry>()
    let etagSeq = 0
    const requestLog: Array<{
      method: string
      url: string
      headers: Record<string, string>
      status: number
    }> = []

    // Hook to inject a concurrent peer manifest write right after Device A uploads its snapshot blob
    let injectPeerRaceOnNextSnapshotPut: (() => void) | null = null

    const mockWebdavFetch: WebdavFetchFn = async (url, init) => {
      const headers = init.headers ?? {}
      if (init.method === 'MKCOL') {
        requestLog.push({ method: 'MKCOL', url, headers, status: 201 })
        return {
          ok: true,
          status: 201,
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }

      if (init.method === 'GET') {
        const entry = davStore.get(url)
        if (!entry) {
          requestLog.push({ method: 'GET', url, headers, status: 404 })
          return {
            ok: false,
            status: 404,
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
        requestLog.push({ method: 'GET', url, headers, status: 200 })
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) => (name.toLowerCase() === 'etag' ? entry.etag : null)
          },
          text: async () => entry.body.toString('utf-8'),
          arrayBuffer: async () =>
            entry.body.buffer.slice(
              entry.body.byteOffset,
              entry.body.byteOffset + entry.body.byteLength
            ) as ArrayBuffer
        }
      }

      if (init.method === 'PUT') {
        const existing = davStore.get(url)
        const ifMatch = headers['If-Match']
        const ifNoneMatch = headers['If-None-Match']

        // Enforce RFC 9110 conditional headers strictly
        if (ifNoneMatch === '*' && existing) {
          requestLog.push({ method: 'PUT', url, headers, status: 412 })
          return {
            ok: false,
            status: 412,
            text: async () => 'Precondition Failed',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
        if (ifMatch !== undefined && (!existing || existing.etag !== ifMatch)) {
          requestLog.push({ method: 'PUT', url, headers, status: 412 })
          return {
            ok: false,
            status: 412,
            text: async () => 'Precondition Failed',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }

        const bodyBuf =
          typeof init.body === 'string'
            ? Buffer.from(init.body, 'utf-8')
            : Buffer.from(init.body ?? new Uint8Array())
        etagSeq += 1
        const nextEtag = `"etag-${etagSeq}"`
        davStore.set(url, { body: bodyBuf, etag: nextEtag })
        requestLog.push({ method: 'PUT', url, headers, status: 201 })

        if (url.endsWith('.gsbackup') && injectPeerRaceOnNextSnapshotPut) {
          const hook = injectPeerRaceOnNextSnapshotPut
          injectPeerRaceOnNextSnapshotPut = null
          hook()
        }

        return {
          ok: true,
          status: 201,
          headers: {
            get: (name: string) => (name.toLowerCase() === 'etag' ? nextEtag : null)
          },
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }

      requestLog.push({ method: init.method, url, headers, status: 405 })
      return {
        ok: false,
        status: 405,
        text: async () => '',
        arrayBuffer: async () => new ArrayBuffer(0)
      }
    }

    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(),
      dnsLookup: publicDns,
      webdavFetchImpl: mockWebdavFetch
    })

    await svc.updateSettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'app-password',
      webdavRemoteDir: 'Gildstep-Sync',
      syncPassphrase: 'webdav-etag-passphrase'
    })

    const manifestUrl = `https://dav.example.com/dav/Gildstep-Sync/${SYNC_MANIFEST_FILENAME}`

    // 1. Initial publish (r1): snapshot PUT MUST happen BEFORE manifest PUT, with If-None-Match: *
    requestLog.length = 0
    const push1 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(push1.status).toBe('pushed')
    expect(push1.manifest?.revision).toBe(1)

    const putReqs1 = requestLog.filter((r) => r.method === 'PUT')
    expect(putReqs1).toHaveLength(2)
    expect(putReqs1[0].url).toMatch(/gildstep-sync-r000001-\d{8}-\d{6}-[a-f0-9]{12}\.gsbackup$/)
    expect(putReqs1[0].url).toContain(push1.manifest!.sha256.slice(0, 12))
    expect(putReqs1[1].url).toBe(manifestUrl)
    expect(putReqs1[1].headers['If-None-Match']).toBe('*')
    expect(putReqs1[1].headers['If-Match']).toBeUndefined()

    const etag1 = davStore.get(manifestUrl)!.etag
    expect(push1.remoteEtag).toBe(etag1)
    expect(svc.getSettings().lastRemoteEtag).toBe(etag1)

    // Persisted in sync-config.json cleanly
    const persistedAfterPush1 = JSON.parse(
      fs.readFileSync(path.join(storagePaths.securityDir, 'sync-config.json'), 'utf-8')
    ) as { lastRemoteEtag?: string }
    expect(persistedAfterPush1.lastRemoteEtag).toBe(etag1)

    // 2. Second publish (r2): snapshot PUT first, manifest PUT attaches If-Match: <etag1>
    mutateRealDb(engine, 'webdav-local-edit-r2')
    requestLog.length = 0
    const push2 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(push2.status).toBe('pushed')
    expect(push2.manifest?.revision).toBe(2)

    const putReqs2 = requestLog.filter((r) => r.method === 'PUT')
    expect(putReqs2).toHaveLength(2)
    expect(putReqs2[0].url).toMatch(/\.gsbackup$/)
    expect(putReqs2[1].url).toBe(manifestUrl)
    expect(putReqs2[1].headers['If-Match']).toBe(etag1)
    expect(putReqs2[1].headers['If-None-Match']).toBeUndefined()

    const etag2 = davStore.get(manifestUrl)!.etag
    expect(etag2).not.toBe(etag1)
    expect(push2.remoteEtag).toBe(etag2)
    expect(svc.getSettings().lastRemoteEtag).toBe(etag2)

    // 3. Simulate concurrent writer race during push r3 -> HTTP 412 Precondition Failed!
    mutateRealDb(engine, 'webdav-local-unpublished-r3')
    expect(svc.getSettings().hasLocalUnpublishedChanges).toBe(true)

    const peerR3Sha = 'e'.repeat(64)
    const peerR3Manifest = makeManifest({
      revision: 3,
      deviceId: 'dev-peer-concurrent',
      deviceName: 'Desktop-CAFE',
      sha256: peerR3Sha
    })
    const peerEtag = '"etag-peer-r3"'

    // Inject peer's concurrent manifest update right AFTER Device A uploads its immutable snapshot blob
    injectPeerRaceOnNextSnapshotPut = () => {
      davStore.set(manifestUrl, {
        body: Buffer.from(JSON.stringify(peerR3Manifest, null, 2), 'utf-8'),
        etag: peerEtag
      })
    }

    requestLog.length = 0
    const racePush = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })

    // Verify snapshot blob was uploaded FIRST and manifest PUT sent If-Match: <etag2> and received 412 with ZERO retry!
    const putReqsRace = requestLog.filter((r) => r.method === 'PUT')
    expect(putReqsRace).toHaveLength(2)
    expect(putReqsRace[0].url).toMatch(/\.gsbackup$/)
    expect(putReqsRace[0].status).toBe(201)
    expect(putReqsRace[1].url).toBe(manifestUrl)
    expect(putReqsRace[1].headers['If-Match']).toBe(etag2)
    expect(putReqsRace[1].status).toBe(412)

    // Verify explicit safe conflict contract
    expect(racePush.status).toBe('conflict')
    expect(racePush.errorCode).toBe('CONFLICT_PRECONDITION_FAILED')
    expect(racePush.conflictReason).toBe('etag_mismatch')
    expect(racePush.expectedEtag).toBe(etag2)
    expect(racePush.remoteEtag).toBe(peerEtag)
    expect(racePush.remoteRevision).toBe(3)
    expect(racePush.lastSyncedRevision).toBe(2)
    expect(racePush.hasLocalUnpublishedChanges).toBe(true)
    expect(racePush.localUnpublishedChanges).toBe(true)
    expect(racePush.remotePayloadSha256).toBe(peerR3Sha)
    expect(racePush.lastSyncedSha256).toBe(push2.manifest!.sha256)
    expect(racePush.preservedSnapshotFile).toMatch(
      /^gildstep-sync-r000003-\d{8}-\d{6}-[a-f0-9]{12}\.gsbackup$/
    )

    // Verify peer's manifest is 100% intact AND Device A's uploaded immutable snapshot branch is preserved!
    expect(davStore.get(manifestUrl)?.etag).toBe(peerEtag)
    expect(JSON.parse(davStore.get(manifestUrl)!.body.toString('utf-8')).sha256).toBe(peerR3Sha)
    const preservedUrl = `https://dav.example.com/dav/Gildstep-Sync/${encodeURIComponent(racePush.preservedSnapshotFile!)}`
    expect(davStore.has(preservedUrl)).toBe(true)

    // Verify local cursor & local DB edits are 100% preserved!
    const settingsAfter412 = svc.getSettings()
    expect(settingsAfter412.lastSyncedRevision).toBe(2)
    expect(settingsAfter412.lastSyncedSha256).toBe(push2.manifest!.sha256)
    expect(settingsAfter412.lastRemoteEtag).toBe(etag2)
    expect(settingsAfter412.hasLocalUnpublishedChanges).toBe(true)
    const markerRow = engine.get<{ value_json: string }>(
      `SELECT value_json FROM app_meta WHERE key = 'v172_sync_test_marker'`
    )
    expect(markerRow?.value_json).toBe(JSON.stringify('webdav-local-unpublished-r3'))

    // Verify getStatus() now captures & persists peer's ETag while surfacing divergent conflict
    const statusAfterRace = await svc.getStatus()
    expect(statusAfterRace.remoteStatus).toBe('conflict')
    expect(statusAfterRace.conflictReason).toBe('divergent_local_and_remote')
    expect(statusAfterRace.remoteEtag).toBe(peerEtag)
    expect(statusAfterRace.settings.lastRemoteEtag).toBe(peerEtag)
    expect(svc.getSettings().lastRemoteEtag).toBe(peerEtag)
  })

  it('WebDAV initial create race sends If-None-Match: * and converts HTTP 412 into CONFLICT_PRECONDITION_FAILED without retrying', async () => {
    const tmpRoot = makeTempRoot('hf-v172-webdav-init-412-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = openRealEngine(storagePaths.realDbPath)

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    const manifestUrl = `https://dav.example.com/dav/Gildstep-Sync/${SYNC_MANIFEST_FILENAME}`
    const peerR1Manifest = makeManifest({
      revision: 1,
      deviceId: 'dev-peer-first',
      deviceName: 'Desktop-1111',
      sha256: 'c'.repeat(64)
    })

    let manifestPutCalls = 0
    let peerCreated = false
    const mockFetch: WebdavFetchFn = async (url, init) => {
      if (init.method === 'MKCOL') {
        return {
          ok: true,
          status: 201,
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }
      if (init.method === 'GET' && url === manifestUrl) {
        if (!peerCreated) {
          return {
            ok: false,
            status: 404,
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
        const peerBuf = Buffer.from(JSON.stringify(peerR1Manifest), 'utf-8')
        return {
          ok: true,
          status: 200,
          headers: { get: (n) => (n.toLowerCase() === 'etag' ? '"etag-peer-r1"' : null) },
          text: async () => peerBuf.toString('utf-8'),
          arrayBuffer: async () =>
            peerBuf.buffer.slice(
              peerBuf.byteOffset,
              peerBuf.byteOffset + peerBuf.byteLength
            ) as ArrayBuffer
        }
      }
      if (init.method === 'PUT' && url.endsWith('.gsbackup')) {
        // Peer creates r1 right after Device A finishes uploading its snapshot blob
        peerCreated = true
        return {
          ok: true,
          status: 201,
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }
      if (init.method === 'PUT' && url === manifestUrl) {
        manifestPutCalls += 1
        expect(init.headers?.['If-None-Match']).toBe('*')
        return {
          ok: false,
          status: 412,
          text: async () => 'Precondition Failed',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }
      return {
        ok: false,
        status: 405,
        text: async () => '',
        arrayBuffer: async () => new ArrayBuffer(0)
      }
    }

    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(),
      dnsLookup: publicDns,
      webdavFetchImpl: mockFetch
    })
    await svc.updateSettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'app-password',
      syncPassphrase: 'init-race-passphrase'
    })

    const res = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(manifestPutCalls).toBe(1)
    expect(res.status).toBe('conflict')
    expect(res.errorCode).toBe('CONFLICT_PRECONDITION_FAILED')
    expect(res.conflictReason).toBe('etag_mismatch')
    expect(res.remoteRevision).toBe(1)
    expect(res.lastSyncedRevision).toBe(0)
    expect(res.remoteEtag).toBe('"etag-peer-r1"')
    expect(svc.getSettings().lastSyncedRevision).toBe(0)
  })

  it('WebDAV same-revision r8 fork is caught by getStatus and pushEncryptedMirror, and explicit force overwrite still protects via If-Match', async () => {
    const tmpRoot = makeTempRoot('hf-v172-webdav-r8-fork-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = openRealEngine(storagePaths.realDbPath)

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    const manifestUrl = `https://dav.example.com/dav/Gildstep-Sync/${SYNC_MANIFEST_FILENAME}`

    const davStore = new Map<string, { body: Buffer; etag: string }>()
    let etagSeq = 0
    const seenIfMatchHeaders: Array<string | undefined> = []

    const mockFetch: WebdavFetchFn = async (url, init) => {
      if (init.method === 'MKCOL') {
        return {
          ok: true,
          status: 201,
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }
      if (init.method === 'GET') {
        const entry = davStore.get(url)
        if (!entry) {
          return {
            ok: false,
            status: 404,
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
        return {
          ok: true,
          status: 200,
          headers: { get: (n) => (n.toLowerCase() === 'etag' ? entry.etag : null) },
          text: async () => entry.body.toString('utf-8'),
          arrayBuffer: async () =>
            entry.body.buffer.slice(
              entry.body.byteOffset,
              entry.body.byteOffset + entry.body.byteLength
            ) as ArrayBuffer
        }
      }
      if (init.method === 'PUT') {
        const existing = davStore.get(url)
        if (url === manifestUrl) {
          seenIfMatchHeaders.push(init.headers?.['If-Match'])
        }
        const ifMatch = init.headers?.['If-Match']
        if (ifMatch !== undefined && (!existing || existing.etag !== ifMatch)) {
          return {
            ok: false,
            status: 412,
            text: async () => 'Precondition Failed',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
        const bodyBuf =
          typeof init.body === 'string'
            ? Buffer.from(init.body, 'utf-8')
            : Buffer.from(init.body ?? new Uint8Array())
        etagSeq += 1
        const nextEtag = `"etag-w-${etagSeq}"`
        davStore.set(url, { body: bodyBuf, etag: nextEtag })
        return {
          ok: true,
          status: 201,
          headers: { get: (n) => (n.toLowerCase() === 'etag' ? nextEtag : null) },
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }
      return {
        ok: false,
        status: 405,
        text: async () => '',
        arrayBuffer: async () => new ArrayBuffer(0)
      }
    }

    const svc = new SyncMirrorService({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(),
      dnsLookup: publicDns,
      webdavFetchImpl: mockFetch
    })
    await svc.updateSettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'app-password',
      syncPassphrase: 'webdav-r8-fork-pass'
    })

    // Publish r1..r8 cleanly
    let localR8!: SyncManifestRecord
    for (let r = 1; r <= 8; r += 1) {
      mutateRealDb(engine, `webdav-r${r}`)
      const pushed = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(pushed.status).toBe('pushed')
      localR8 = pushed.manifest!
    }
    expect((await svc.getStatus()).remoteStatus).toBe('in_sync')

    // Peer overwrites remote WebDAV manifest with a divergent r8 (shaB !== shaA) & new ETag
    const remoteR8ShaB = 'd'.repeat(64)
    const peerR8 = makeManifest({
      revision: 8,
      deviceId: 'dev-other-webdav',
      deviceName: 'Desktop-D00D',
      sha256: remoteR8ShaB
    })
    davStore.set(manifestUrl, {
      body: Buffer.from(JSON.stringify(peerR8), 'utf-8'),
      etag: '"etag-peer-r8b"'
    })

    // getStatus MUST flag same_revision_hash_divergence (NEVER in_sync) and capture peer ETag
    const status = await svc.getStatus()
    expect(status.remoteStatus).toBe('conflict')
    expect(status.conflictReason).toBe('same_revision_hash_divergence')
    expect(status.remoteRevision).toBe(8)
    expect(status.lastSyncedRevision).toBe(8)
    expect(status.remotePayloadSha256).toBe(remoteR8ShaB)
    expect(status.lastSyncedSha256).toBe(localR8.sha256)
    expect(status.remoteEtag).toBe('"etag-peer-r8b"')
    expect(status.settings.lastRemoteEtag).toBe('"etag-peer-r8b"')

    // Normal push MUST be blocked as same_revision_hash_divergence
    const blocked = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
    expect(blocked.status).toBe('conflict')
    expect(blocked.conflictReason).toBe('same_revision_hash_divergence')

    // Explicit force overwrite attaches If-Match: "etag-peer-r8b" and advances cleanly to r9
    seenIfMatchHeaders.length = 0
    const forced = await svc.pushEncryptedMirror({
      engine,
      activeProfile: 'real',
      forceOverwriteOnConflict: true,
      expectedTargetIdentity: blocked.targetIdentity ?? svc.getSettings().targetIdentity!,
      expectedRevision: 8,
      expectedSha256: remoteR8ShaB
    })
    expect(forced.status).toBe('pushed')
    expect(forced.manifest?.revision).toBe(9)
    expect(seenIfMatchHeaders).toEqual(['"etag-peer-r8b"'])
    expect((await svc.getStatus()).remoteStatus).toBe('in_sync')
  })
})
