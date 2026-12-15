import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SqliteEngine, getProfileStagingDir } from '../../src/main/db/engine'
import { GSBACKUP_MAX_FILE_BYTES, exportEncryptedBackup, hasSqliteMagicHeader } from '../../src/main/db/backup'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  SYNC_MANIFEST_FILENAME,
  SYNC_MANIFEST_MAX_BYTES,
  SyncMirrorError,
  SyncMirrorService,
  parseSyncManifestJson,
  validateWebdavEndpointUrl,
  type WebdavFetchFn
} from '../../src/main/services/sync/syncMirrorService'
import { syncPullAndRestoreSchema, syncPushNowSchema } from '../../src/shared/schemas/ipc'
import type { SafeStorageLike } from '../../src/main/services/ocr/ocrService'
import type { ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const str = buf.toString('utf-8')
      if (!str.startsWith('enc:')) throw new Error('corrupt')
      return str.slice(4)
    }
  }
}

describe('v0.6.0 Cross-Device Encrypted Sync Mirror (Folder + WebDAV + Conflict Guard)', () => {
  const validManifest = {
    formatVersion: 1,
    app: 'Gildstep',
    profile: 'real',
    schemaVersion: 7,
    revision: 1,
    deviceId: 'dev-1',
    deviceName: 'Desktop-1234',
    updatedAt: '2026-12-12T00:00:00Z',
    latestFile: 'gildstep-sync-r000001-20261212-000000.gsbackup',
    sha256: 'a'.repeat(64),
    sizeBytes: GSBACKUP_MAX_FILE_BYTES,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm'
  }

  const invalidFields: Array<[string, unknown]> = [
    ['kdf', undefined], ['kdf', 'pbkdf2'], ['kdf', 'scrypt-16384-8-1'],
    ['cipher', undefined], ['cipher', 'AES-256-GCM'], ['cipher', 'aes-128-gcm'],
    ['schemaVersion', 0], ['schemaVersion', '7'], ['schemaVersion', 7.5],
    ['schemaVersion', Number.MAX_SAFE_INTEGER + 1], ['revision', Number.MAX_SAFE_INTEGER + 1],
    ['sizeBytes', '128'], ['sizeBytes', 0], ['sizeBytes', 123.5],
    ['sizeBytes', GSBACKUP_MAX_FILE_BYTES + 1]
  ]
  it.each(invalidFields)('rejects invalid manifest %s = %s', (field, value) => {
    expect(parseSyncManifestJson(JSON.stringify(validManifest))).toEqual(validManifest)
    expect(() => parseSyncManifestJson(JSON.stringify({ ...validManifest, [field]: value }))).toThrow(SyncMirrorError)
  })

  it('prunes generated regular files by numeric revision while preserving manual copies, conflicts and links', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-prune-'))
    const syncDir = path.join(tmpRoot, 'sync')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = new SqliteEngine(storagePaths.realDbPath)
    try {
      initializeFreshDatabase(engine, { profile: 'real' })
      const service = new SyncMirrorService({
        securityDir: storagePaths.securityDir, storagePaths, safeStorage: createMockSafeStorage()
      })
      await service.updateSettings({
        enabled: true, mode: 'folder', folderPath: syncDir, maxSnapshots: 3, syncPassphrase: 'hf-prune-copy'
      })
      fs.mkdirSync(syncDir, { recursive: true })
      const file = (rev: string, suffix = '') =>
        path.join(syncDir, `gildstep-sync-r${rev}-20261212-100000${suffix}.gsbackup`)
      const manual = file('000003', ' - Copy')
      const cloud = file('000004', '.sync-conflict-20261213-010101-ABCDE')
      for (const p of [manual, cloud, file('999998'), file('999999'), file('1000000')]) {
        fs.writeFileSync(p, 'keep')
      }
      fs.mkdirSync(file('000005'))
      fs.symlinkSync(file('000005'), file('000006'), process.platform === 'win32' ? 'junction' : 'dir')
      const pushed = await service.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(fs.existsSync(path.join(syncDir, pushed.manifest!.latestFile))).toBe(true)
      expect(fs.existsSync(file('999998'))).toBe(false)
      for (const p of [manual, cloud, file('999999'), file('1000000')]) {
        expect(fs.readFileSync(p, 'utf8')).toBe('keep')
      }
      expect(fs.lstatSync(file('000005')).isDirectory()).toBe(true)
      expect(fs.lstatSync(file('000006')).isSymbolicLink()).toBe(true)
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('binds verify and restore to the actual length and authenticated profile/schema, clearing staged plaintext', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-pull-'))
    const syncDir = path.join(tmpRoot, 'sync')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = new SqliteEngine(storagePaths.realDbPath)
    const demo = new SqliteEngine(storagePaths.demoDbPath)
    try {
      initializeFreshDatabase(engine, { profile: 'real' })
      initializeFreshDatabase(demo, { profile: 'demo' })
      const service = new SyncMirrorService({
        securityDir: storagePaths.securityDir, storagePaths, safeStorage: createMockSafeStorage()
      })
      const passphrase = 'hf-pull-metadata'
      await service.updateSettings({ enabled: true, mode: 'folder', folderPath: syncDir, syncPassphrase: passphrase })
      const pushed = await service.pushEncryptedMirror({ engine, activeProfile: 'real' })
      const original = pushed.manifest!
      expect(original).toMatchObject({ kdf: 'scrypt', cipher: 'aes-256-gcm' })
      const staging = getProfileStagingDir(storagePaths, 'real')
      const manifestPath = path.join(syncDir, SYNC_MANIFEST_FILENAME)
      const demoFile = 'foreign.gsbackup'
      const foreign = await exportEncryptedBackup(demo, path.join(syncDir, demoFile), passphrase, {
        profile: 'demo', paths: storagePaths
      })
      let restoreCalls = 0
      const restoreFile = async () => {
        restoreCalls += 1
        return {}
      }
      const foreignSha = createHash('sha256').update(fs.readFileSync(foreign.filePath)).digest('hex')
      for (const changed of [
        { ...original, sizeBytes: original.sizeBytes + 1 },
        { ...original, schemaVersion: original.schemaVersion + 1 },
        { ...original, latestFile: demoFile, sizeBytes: foreign.sizeBytes, sha256: foreignSha }
      ]) {
        fs.writeFileSync(manifestPath, JSON.stringify(changed))
        for (const verifyOnly of [true, false]) {
          await expect(service.pullAndVerifyOrRestore({
            verifyOnly, expectedRevision: changed.revision, expectedSha256: changed.sha256, restoreFile
          })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
          expect(fs.readdirSync(staging)).toEqual([])
        }
      }
      fs.writeFileSync(manifestPath, JSON.stringify(original))
      await expect(service.pullAndVerifyOrRestore({
        expectedRevision: original.revision,
        expectedSha256: original.sha256,
        restoreFile,
        beforeRestoreCheck: () => {
          if (fs.readdirSync(staging).some((name) => name.startsWith('pull-'))) throw new Error('cancelled')
        }
      })).rejects.toThrow('cancelled')
      expect(restoreCalls).toBe(0)
      expect(fs.readdirSync(staging)).toEqual([])
    } finally {
      demo.close()
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('pushes encrypted .gsbackup + zero-amount manifest to folder, detects cross-device conflict, preserves conflict copy on force overwrite, prunes old snapshots, and verifies SHA-256', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sync-folder-'))
    const syncDir = path.join(tmpRoot, 'GoogleDrive-Sync')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const engine = new SqliteEngine(storagePaths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })

    try {
      const service = new SyncMirrorService({
        securityDir: storagePaths.securityDir,
        storagePaths,
        safeStorage: createMockSafeStorage(true)
      })

      await service.updateSettings({
        enabled: true,
        mode: 'folder',
        folderPath: syncDir,
        maxSnapshots: 3,
        deviceName: 'Win-Desktop',
        syncPassphrase: 'my-strong-sync-passphrase'
      })

      // Demo profile MUST be refused
      await expect(
        service.pushEncryptedMirror({ engine, activeProfile: 'demo' })
      ).rejects.toThrow(SyncMirrorError)

      // 1. Push revision 1
      const push1 = await service.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(push1.status).toBe('pushed')
      expect(push1.manifest?.revision).toBe(1)
      expect(fs.existsSync(path.join(syncDir, SYNC_MANIFEST_FILENAME))).toBe(true)
      expect(fs.existsSync(path.join(syncDir, push1.manifest!.latestFile))).toBe(true)

      // Manifest must NEVER leak plaintext DB bytes or sensitive fields
      const rawManifest = fs.readFileSync(path.join(syncDir, SYNC_MANIFEST_FILENAME), 'utf-8')
      expect(rawManifest).not.toContain('SQLite format 3')
      expect(rawManifest).not.toContain('my-strong-sync-passphrase')

      // Verify-only pull succeeds with exact SHA-256 & SQLite integrity check
      const verified = await service.pullAndVerifyOrRestore({ verifyOnly: true })
      expect(verified.status).toBe('verified_only')
      expect(verified.sha256Verified).toBe(true)
      expect(verified.manifest?.revision).toBe(1)

      // 2. Simulate Android device publishing revision 2 into the same Google Drive / Syncthing folder
      const remoteR2File = 'gildstep-sync-r000002-20261212-100000.gsbackup'
      fs.copyFileSync(path.join(syncDir, push1.manifest!.latestFile), path.join(syncDir, remoteR2File))
      fs.writeFileSync(
        path.join(syncDir, SYNC_MANIFEST_FILENAME),
        JSON.stringify({
          ...push1.manifest!,
          revision: 2,
          deviceId: 'dev-android-pixel-9',
          deviceName: 'Pixel-9-Android',
          latestFile: remoteR2File
        })
      )

      // Normal push MUST be intercepted as CONFLICT (never silently overwrite Android!)
      const conflictRes = await service.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(conflictRes.status).toBe('conflict')
      expect(conflictRes.remoteManifest?.deviceName).toBe('Pixel-9-Android')
      expect(conflictRes.remoteManifest?.revision).toBe(2)

      // Explicit force overwrite advances to r3 AND preserves remote r2 as conflict-r000002-* copy!
      const forced = await service.pushEncryptedMirror({
        engine,
        activeProfile: 'real',
        forceOverwriteOnConflict: true,
        expectedTargetIdentity: conflictRes.targetIdentity ?? service.getSettings().targetIdentity!,
        expectedRevision: conflictRes.remoteManifest!.revision,
        expectedSha256: conflictRes.remoteManifest!.sha256
      })
      expect(forced.status).toBe('pushed')
      expect(forced.manifest?.revision).toBe(3)
      expect(fs.existsSync(path.join(syncDir, `conflict-r000002-${remoteR2File}`))).toBe(true)

      // Push r4 and r5 to verify pruning keeps maxSnapshots=3 and preserves conflict-* copy
      await service.pushEncryptedMirror({ engine, activeProfile: 'real' })
      await service.pushEncryptedMirror({ engine, activeProfile: 'real' })
      const syncFiles = fs
        .readdirSync(syncDir)
        .filter((f) => f.startsWith('gildstep-sync-r') && f.endsWith('.gsbackup'))
      expect(syncFiles.length).toBeLessThanOrEqual(3)
      expect(fs.existsSync(path.join(syncDir, `conflict-r000002-${remoteR2File}`))).toBe(true)

      // Tampering with encrypted snapshot MUST trigger SHA256_MISMATCH on pull
      const latestPath = path.join(syncDir, service.getSettings().lastSyncedFile!)
      const buf = fs.readFileSync(latestPath)
      buf[buf.length - 1] ^= 0xff
      fs.writeFileSync(latestPath, buf)
      await expect(service.pullAndVerifyOrRestore({ verifyOnly: true })).rejects.toMatchObject({
        code: 'SHA256_MISMATCH'
      })
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('supports isolated WebDAV push/pull, blocks SSRF/HTTP-to-public/redirects/path-traversal, and refuses storing secrets when safeStorage is unavailable', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sync-webdav-'))
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const engine = new SqliteEngine(storagePaths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })

    // In-memory mock WebDAV store
    const davFiles = new Map<string, Buffer>()
    const mockFetch: WebdavFetchFn = async (url, init) => {
      if (url.includes('redirect.example')) {
        return { ok: false, status: 302, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'MKCOL') {
        return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'PUT') {
        const bodyBuf =
          typeof init.body === 'string'
            ? Buffer.from(init.body, 'utf-8')
            : Buffer.from(init.body ?? new Uint8Array())
        davFiles.set(url, bodyBuf)
        return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'GET') {
        const found = davFiles.get(url)
        if (!found) {
          return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
        return {
          ok: true,
          status: 200,
          text: async () => found.toString('utf-8'),
          arrayBuffer: async () =>
            found.buffer.slice(found.byteOffset, found.byteOffset + found.byteLength) as ArrayBuffer
        }
      }
      return { ok: false, status: 405, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    const lanDns = async () => [{ address: '192.168.1.50', family: 4 }]
    const metadataDns = async () => [{ address: '169.254.169.254', family: 4 }]

    try {
      // SSRF & URL safety checks
      await expect(
        validateWebdavEndpointUrl('http://dav.jianguoyun.com/dav', false, publicDns)
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
      await expect(
        validateWebdavEndpointUrl('https://user:secret@dav.jianguoyun.com/dav', false, publicDns)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        validateWebdavEndpointUrl('http://192.168.1.50:5005/dav', false, lanDns)
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
      // Explicit allowLocalHttpWebdav permits LAN NAS, still blocks cloud metadata 169.254.169.254!
      await expect(
        validateWebdavEndpointUrl('http://192.168.1.50:5005/dav', true, lanDns)
      ).resolves.toBeInstanceOf(URL)
      await expect(
        validateWebdavEndpointUrl('http://169.254.169.254/latest', true, metadataDns)
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

      // Path-traversal manifest filename MUST be rejected
      expect(() =>
        parseSyncManifestJson(
          JSON.stringify({
            ...validManifest,
            latestFile: '../../etc/passwd.gsbackup'
          })
        )
      ).toThrow(SyncMirrorError)

      // safeStorage unavailable refuses storing secrets
      const noSafeService = new SyncMirrorService({
        securityDir: path.join(tmpRoot, 'no-safe-sec'),
        storagePaths,
        safeStorage: createMockSafeStorage(false),
        webdavFetchImpl: mockFetch,
        dnsLookup: publicDns
      })
      await expect(
        noSafeService.updateSettings({ syncPassphrase: 'very-strong-password' })
      ).rejects.toMatchObject({ code: 'SAFE_STORAGE_UNAVAILABLE' })

      // Full WebDAV push + verify round-trip
      const davService = new SyncMirrorService({
        securityDir: storagePaths.securityDir,
        storagePaths,
        safeStorage: createMockSafeStorage(true),
        webdavFetchImpl: mockFetch,
        dnsLookup: publicDns
      })

      await davService.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/dav',
        webdavUsername: 'alice@example.com',
        webdavPassword: 'app-specific-password',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'webdav-sync-passphrase'
      })

      const settings = davService.getSettings()
      expect(settings.deviceName).toMatch(/^Desktop-[A-F0-9]{4}$/)

      // Custom local device note stays strictly local and must NEVER enter published manifest JSON
      await davService.updateSettings({ deviceName: 'MyPrivateName-WorkPC' })
      expect(davService.getSettings().deviceName).toBe('MyPrivateName-WorkPC')

      const testRes = await davService.testConnection()
      expect(testRes.ok).toBe(true)

      const pushed = await davService.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(pushed.status).toBe('pushed')
      expect(pushed.manifest?.revision).toBe(1)
      expect(pushed.manifest?.deviceName).toMatch(/^Desktop-[A-F0-9]{4}$/)
      expect(pushed.manifest?.deviceName).not.toContain('MyPrivateName')

      const verified = await davService.pullAndVerifyOrRestore({ verifyOnly: true })
      expect(verified.status).toBe('verified_only')
      expect(verified.sha256Verified).toBe(true)

      // Redirect response MUST be blocked to prevent Basic Auth credential leak
      await davService.updateSettings({ webdavUrl: 'https://redirect.example/dav' })
      await expect(davService.testConnection()).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('P0-02: binds saved WebDAV password to target identity, refuses sending old password on unsaved URL/protocol/port/user/path changes, and resets cursor on target change', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sync-p0-02-'))
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const engine = new SqliteEngine(storagePaths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })

    const capturedRequests: Array<{ url: string; method: string; auth?: string }> = []
    const davFiles = new Map<string, Buffer>()
    const mockFetch: WebdavFetchFn = async (url, init) => {
      capturedRequests.push({ url, method: init.method, auth: init.headers?.Authorization })
      if (init.method === 'MKCOL') {
        return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'PUT') {
        const bodyBuf =
          typeof init.body === 'string'
            ? Buffer.from(init.body, 'utf-8')
            : Buffer.from(init.body ?? new Uint8Array())
        davFiles.set(url, bodyBuf)
        return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'GET') {
        const found = davFiles.get(url)
        if (!found) {
          return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
        return {
          ok: true,
          status: 200,
          text: async () => found.toString('utf-8'),
          arrayBuffer: async () =>
            found.buffer.slice(found.byteOffset, found.byteOffset + found.byteLength) as ArrayBuffer
        }
      }
      return { ok: false, status: 405, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }

    const dnsLookup = async (host: string) =>
      host.startsWith('192.168.') || host === 'nas.local'
        ? [{ address: '192.168.1.50', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }]

    try {
      const svc = new SyncMirrorService({
        securityDir: storagePaths.securityDir,
        storagePaths,
        safeStorage: createMockSafeStorage(true),
        webdavFetchImpl: mockFetch,
        dnsLookup
      })

      await svc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/dav',
        webdavUsername: 'alice',
        webdavPassword: 'OLD-SECRET-DAV-PASSWORD',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'strong-sync-passphrase'
      })

      const push1 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(push1.status).toBe('pushed')
      expect(svc.getSettings().lastSyncedRevision).toBe(1)

      capturedRequests.length = 0

      // 1. Unsaved new host during testConnection MUST refuse reusing old server's password!
      await expect(
        svc.testConnection({ webdavUrl: 'https://evil.example.com/dav' })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      // 2. HTTPS -> HTTP downgrade during testConnection MUST refuse reusing old password!
      await expect(
        svc.testConnection({
          webdavUrl: 'http://nas.local/dav',
          allowLocalHttpWebdav: true
        })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      // 3. Port change MUST refuse!
      await expect(
        svc.testConnection({ webdavUrl: 'https://dav.example.com:8443/dav' })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      // 4. Username change MUST refuse!
      await expect(
        svc.testConnection({ webdavUsername: 'bob' })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      // 5. Base path change MUST refuse!
      await expect(
        svc.testConnection({ webdavUrl: 'https://dav.example.com/other-base' })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

      // Zero outbound requests were sent with the old password!
      expect(capturedRequests).toHaveLength(0)

      // 6. Updating saved WebDAV URL without new password clears old saved password AND resets sync cursor
      const updated = await svc.updateSettings({ webdavUrl: 'https://new-dav.example.com/dav' })
      expect(updated.hasSavedWebdavPassword).toBe(false)
      expect(updated.lastSyncedRevision).toBe(0)
      expect(updated.lastSyncedSha256).toBeNull()
      expect(updated.lastSyncedFile).toBeNull()

      // 7. Folder path change also resets sync cursor
      const dirA = path.join(tmpRoot, 'sync-a')
      const dirB = path.join(tmpRoot, 'sync-b')
      await svc.updateSettings({ mode: 'folder', folderPath: dirA })
      await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(svc.getSettings().lastSyncedRevision).toBe(1)
      const afterFolderChange = await svc.updateSettings({ folderPath: dirB })
      expect(afterFolderChange.lastSyncedRevision).toBe(0)
      expect(afterFolderChange.lastSyncedFile).toBeNull()
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('P1-06: auto-anonymizes legacy pre-v2 deviceName, surfaces safeStorage decryption failure without blank-password fallback, enforces expectedRevision/expectedSha256 match, and enforces manifest size cap & body timeout', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sync-p1-06-'))
    const syncDir = path.join(tmpRoot, 'sync-folder')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const engine = new SqliteEngine(storagePaths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })

    try {
      // 1. Legacy pre-v2 sync-config.json with OS hostname & no configVersion -> auto-anonymized to Desktop-XXXX
      const legacyConfigPath = path.join(storagePaths.securityDir, 'sync-config.json')
      fs.writeFileSync(
        legacyConfigPath,
        JSON.stringify({
          enabled: true,
          mode: 'folder',
          folderPath: syncDir,
          deviceId: 'dev-12345678abcd',
          deviceName: 'ALICE-SECRET-HOSTNAME'
        }),
        'utf-8'
      )

      const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
      const svc = new SyncMirrorService({
        securityDir: storagePaths.securityDir,
        storagePaths,
        safeStorage: createMockSafeStorage(true),
        dnsLookup: publicDns
      })
      const migrated = svc.getSettings()
      expect(migrated.deviceName).toBe('Desktop-ABCD')
      const rawDiskCfg = fs.readFileSync(legacyConfigPath, 'utf-8')
      expect(rawDiskCfg).not.toContain('ALICE-SECRET-HOSTNAME')
      expect(JSON.parse(rawDiskCfg).configVersion).toBe(2)

      // 2. Push r1 and verify expectedRevision / expectedSha256 mismatch rejects with SYNC_SNAPSHOT_CHANGED
      await svc.updateSettings({ syncPassphrase: 'passphrase-for-restore-check' })
      const push1 = await svc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(push1.status).toBe('pushed')

      let restoreCalled = 0
      await expect(
        svc.pullAndVerifyOrRestore({
          verifyOnly: false,
          expectedRevision: 99,
          expectedSha256: push1.manifest!.sha256,
          restoreFile: async () => {
            restoreCalled += 1
            return { ledgerGeneration: 2 }
          }
        })
      ).rejects.toMatchObject({ code: 'SYNC_SNAPSHOT_CHANGED' })
      expect(restoreCalled).toBe(0)

      await expect(
        svc.pullAndVerifyOrRestore({
          verifyOnly: false,
          expectedRevision: push1.manifest!.revision,
          expectedSha256: '0'.repeat(64),
          restoreFile: async () => {
            restoreCalled += 1
            return { ledgerGeneration: 2 }
          }
        })
      ).rejects.toMatchObject({ code: 'SYNC_SNAPSHOT_CHANGED' })
      expect(restoreCalled).toBe(0)

      let candidatePath = ''
      const matchingRestore = await svc.pullAndVerifyOrRestore({
        verifyOnly: false,
        expectedRevision: push1.manifest!.revision,
        expectedSha256: push1.manifest!.sha256,
        restoreFile: async (verifiedDbPath) => {
          candidatePath = verifiedDbPath
          expect(hasSqliteMagicHeader(candidatePath)).toBe(true)
          restoreCalled += 1
          return { ledgerGeneration: 3 }
        }
      })
      expect(matchingRestore.status).toBe('restored')
      expect(fs.existsSync(candidatePath)).toBe(false)
      expect(restoreCalled).toBe(1)

      // 3. safeStorage decrypt failure NEVER falls back to blank password and exposes credentialState/secretError
      const fetchCallsAfterCorrupt: string[] = []
      await svc.updateSettings({
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/dav',
        webdavUsername: 'alice',
        webdavPassword: 'real-dav-password'
      })

      const brokenDecryptStorage: SafeStorageLike = {
        isEncryptionAvailable: () => true,
        encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf-8'),
        decryptString: () => {
          throw new Error('DPAPI key mismatch')
        }
      }
      const brokenSvc = new SyncMirrorService({
        securityDir: storagePaths.securityDir,
        storagePaths,
        safeStorage: brokenDecryptStorage,
        dnsLookup: publicDns,
        webdavFetchImpl: async (url) => {
          fetchCallsAfterCorrupt.push(url)
          return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
      })

      const brokenSettings = brokenSvc.getSettings()
      expect(brokenSettings.credentialState).toBe('decryption_failed')
      expect(brokenSettings.webdavPasswordCredentialState).toBe('decryption_failed')
      expect(brokenSettings.passphraseCredentialState).toBe('decryption_failed')
      expect(brokenSettings.secretError).toBeTruthy()

      await expect(brokenSvc.testConnection()).rejects.toMatchObject({
        code: 'SAFE_STORAGE_UNAVAILABLE'
      })
      expect(fetchCallsAfterCorrupt).toHaveLength(0)

      // 4. WebDAV oversized manifest (> 64 KiB) rejected before parsing & hanging body read honors timeout
      const oversizedSvc = new SyncMirrorService({
        securityDir: path.join(tmpRoot, 'sec-timeout'),
        storagePaths,
        safeStorage: createMockSafeStorage(true),
        dnsLookup: publicDns,
        webdavTimeoutMs: 60,
        webdavFetchImpl: async (url) => {
          if (url.includes('oversized.example')) {
            const huge = new Uint8Array(SYNC_MANIFEST_MAX_BYTES + 128)
            return {
              ok: true,
              status: 200,
              headers: { get: (name) => (name.toLowerCase() === 'content-length' ? String(huge.byteLength) : null) },
              text: async () => Buffer.from(huge).toString('utf-8'),
              arrayBuffer: async () => huge.buffer
            }
          }
          // Simulate response headers arriving immediately while body read hangs forever
          return {
            ok: true,
            status: 200,
            text: () => new Promise<string>(() => {}),
            arrayBuffer: () => new Promise<ArrayBuffer>(() => {})
          }
        }
      })

      await oversizedSvc.updateSettings({
        mode: 'webdav',
        webdavUrl: 'https://oversized.example/dav',
        webdavUsername: 'alice'
      })
      const oversizedStatus = await oversizedSvc.getStatus()
      expect(oversizedStatus.remoteStatus).toBe('unreachable')
      expect(oversizedStatus.statusMessage).toContain('超出安全上限')

      await oversizedSvc.updateSettings({
        mode: 'webdav',
        webdavUrl: 'https://hanging.example/dav',
        webdavUsername: 'alice'
      })
      const hangingStatus = await oversizedSvc.getStatus()
      expect(hangingStatus.remoteStatus).toBe('unreachable')
      expect(hangingStatus.statusMessage).toMatch(/超时|中止/)
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('P0-02-B, P0-03-A/B/C & P1: enforces reauth for unbound legacy WebDAV password, fails closed on secret unlink error, requires expectedRevision+expectedSha256 on real restore, serializes concurrent sync writes, rejects WebDAV query/fragment URLs, and blocks WebDAV on proxy outage', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sync-r2-'))
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)

    const engine = new SqliteEngine(storagePaths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

    try {
      // 1. P0-03-A: Tightened Zod schema requires BOTH expectedRevision & expectedSha256 for real restore
      expect(syncPullAndRestoreSchema.safeParse({}).success).toBe(false)
      expect(syncPullAndRestoreSchema.safeParse({ expectedRevision: 1 }).success).toBe(false)
      expect(syncPullAndRestoreSchema.safeParse({ expectedSha256: 'a'.repeat(64) }).success).toBe(false)
      expect(syncPullAndRestoreSchema.safeParse({ verifyOnly: false }).success).toBe(false)
      expect(syncPullAndRestoreSchema.safeParse({ verifyOnly: true }).success).toBe(true)
      expect(
        syncPullAndRestoreSchema.safeParse({
          verifyOnly: false,
          expectedRevision: 1,
          expectedSha256: 'a'.repeat(64)
        }).success
      ).toBe(true)

      // Service-level real restore also mandates BOTH expectedRevision & expectedSha256
      const restoreSyncDir = path.join(tmpRoot, 'restore-sync')
      const restoreSvc = new SyncMirrorService({
        securityDir: path.join(tmpRoot, 'sec-restore'),
        storagePaths,
        safeStorage: createMockSafeStorage(true),
        dnsLookup: publicDns
      })
      await restoreSvc.updateSettings({
        enabled: true,
        mode: 'folder',
        folderPath: restoreSyncDir,
        syncPassphrase: 'strong-restore-passphrase'
      })
      const r1 = await restoreSvc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(r1.status).toBe('pushed')

      let restoreInvocations = 0
      const fakeRestore = async () => {
        restoreInvocations += 1
        return { ledgerGeneration: 9 }
      }
      await expect(
        restoreSvc.pullAndVerifyOrRestore({ verifyOnly: false, restoreFile: fakeRestore })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        restoreSvc.pullAndVerifyOrRestore({
          verifyOnly: false,
          expectedRevision: r1.manifest!.revision,
          restoreFile: fakeRestore
        })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        restoreSvc.pullAndVerifyOrRestore({
          verifyOnly: false,
          expectedSha256: r1.manifest!.sha256,
          restoreFile: fakeRestore
        })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(restoreInvocations).toBe(0)

      // 2. P0-02-B: Legacy WebDAV password WITHOUT webdavPasswordTargetKey -> reauth_required & zero outbound requests
      const secLegacyDav = path.join(tmpRoot, 'sec-legacy-dav')
      fs.mkdirSync(secLegacyDav, { recursive: true })
      fs.writeFileSync(
        path.join(secLegacyDav, 'sync-config.json'),
        JSON.stringify({
          configVersion: 2,
          enabled: true,
          mode: 'webdav',
          folderPath: '',
          webdavUrl: 'https://dav.example.com/dav',
          webdavUsername: 'alice',
          webdavRemoteDir: 'Gildstep-Sync',
          allowLocalHttpWebdav: false,
          maxSnapshots: 15,
          deviceId: 'dev-legacy1234',
          deviceName: 'Desktop-1234',
          deviceNameCustomized: false,
          lastSyncedRevision: 0,
          lastSyncedAt: null,
          lastSyncedSha256: null,
          lastSyncedFile: null
        }),
        'utf-8'
      )
      const mockStorage = createMockSafeStorage(true)
      fs.writeFileSync(
        path.join(secLegacyDav, 'sync-secrets.enc.json'),
        JSON.stringify({
          webdavPasswordBase64: mockStorage.encryptString('legacy-unbound-dav-pw').toString('base64')
        }),
        'utf-8'
      )
      const legacyFetchUrls: string[] = []
      const legacyDavSvc = new SyncMirrorService({
        securityDir: secLegacyDav,
        storagePaths,
        safeStorage: mockStorage,
        dnsLookup: publicDns,
        webdavFetchImpl: async (url) => {
          legacyFetchUrls.push(url)
          return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
      })
      const legacyDavSettings = legacyDavSvc.getSettings()
      expect(legacyDavSettings.hasSavedWebdavPassword).toBe(false)
      expect(legacyDavSettings.webdavPasswordCredentialState).toBe('reauth_required')
      expect(legacyDavSettings.secretError).toBeTruthy()
      await expect(legacyDavSvc.testConnection()).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(legacyFetchUrls).toHaveLength(0)

      // 3. P0-02-B: Unlink failure while clearing sole WebDAV password on target change MUST throw IO_ERROR & preserve old config!
      const secUnlinkDav = path.join(tmpRoot, 'sec-unlink-dav')
      const unlinkDavSvc = new SyncMirrorService({
        securityDir: secUnlinkDav,
        storagePaths,
        safeStorage: mockStorage,
        dnsLookup: publicDns,
        unlinkFileImpl: () => {
          throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' })
        }
      })
      await unlinkDavSvc.updateSettings({
        mode: 'webdav',
        webdavUrl: 'https://orig-dav.example.com/dav',
        webdavUsername: 'alice',
        webdavPassword: 'only-secret-in-file'
      })
      await expect(
        unlinkDavSvc.updateSettings({
          webdavUrl: 'https://moved-dav.example.com/dav'
        })
      ).rejects.toMatchObject({ code: 'IO_ERROR' })
      const persistedDavCfg = JSON.parse(
        fs.readFileSync(path.join(secUnlinkDav, 'sync-config.json'), 'utf-8')
      ) as { webdavUrl: string }
      expect(persistedDavCfg.webdavUrl).toBe('https://orig-dav.example.com/dav')

      // 4. P0-03-C: Reject WebDAV ?query and #fragment URLs + verify clean URL.pathname join without double slashes
      await expect(
        validateWebdavEndpointUrl('https://dav.example.com/dav?token=abc', false, publicDns)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        validateWebdavEndpointUrl('https://dav.example.com/dav#frag', false, publicDns)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        validateWebdavEndpointUrl('https://dav.example.com/dav?', false, publicDns)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        validateWebdavEndpointUrl('https://dav.example.com/dav#', false, publicDns)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

      // 5. P0-03-B: Concurrent dual-push serialized by write mutex (second rejects immediately with SYNC_IN_PROGRESS)
      //    + clean URL join on root https://dav.example.com
      const recordedUrls: string[] = []
      const davStore = new Map<string, Buffer>()
      let releaseFirstPut!: () => void
      let firstPutEntered!: () => void
      const firstPutEnteredPromise = new Promise<void>((resolve) => {
        firstPutEntered = resolve
      })
      const firstPutGate = new Promise<void>((resolve) => {
        releaseFirstPut = resolve
      })
      let pausedOnce = false

      const mutexSvc = new SyncMirrorService({
        securityDir: path.join(tmpRoot, 'sec-mutex'),
        storagePaths,
        safeStorage: mockStorage,
        dnsLookup: publicDns,
        webdavFetchImpl: async (url, init) => {
          recordedUrls.push(url)
          if (init.method === 'MKCOL') {
            return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
          }
          if (init.method === 'PUT') {
            if (!pausedOnce) {
              pausedOnce = true
              firstPutEntered()
              await firstPutGate
            }
            const bodyBuf =
              typeof init.body === 'string'
                ? Buffer.from(init.body, 'utf-8')
                : Buffer.from(init.body ?? new Uint8Array())
            davStore.set(url, bodyBuf)
            return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
          }
          if (init.method === 'GET') {
            const found = davStore.get(url)
            if (!found) {
              return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
            }
            return {
              ok: true,
              status: 200,
              text: async () => found.toString('utf-8'),
              arrayBuffer: async () =>
                found.buffer.slice(found.byteOffset, found.byteOffset + found.byteLength) as ArrayBuffer
            }
          }
          return { ok: false, status: 405, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
      })

      await mutexSvc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com',
        webdavUsername: 'alice',
        webdavPassword: 'dav-password',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'mutex-sync-passphrase'
      })

      const p1 = mutexSvc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      await firstPutEnteredPromise
      await expect(
        mutexSvc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      ).rejects.toMatchObject({ code: 'SYNC_IN_PROGRESS' })
      releaseFirstPut()
      const res1 = await p1
      expect(res1.status).toBe('pushed')
      expect(res1.manifest?.revision).toBe(1)

      // Subsequent push after lock release succeeds cleanly
      const res2 = await mutexSvc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(res2.status).toBe('pushed')
      expect(res2.manifest?.revision).toBe(2)

      // Clean URL.pathname join has ZERO double slashes after https://
      expect(recordedUrls.length).toBeGreaterThan(0)
      for (const u of recordedUrls) {
        expect(u.replace(/^https:\/\//, '')).not.toContain('//')
      }

      // 6. P1: WebDAV proxy failure fails closed with PROXY_UNREACHABLE and zero outbound fetches
      const proxyFetchUrls: string[] = []
      let failProxy = true
      const proxySession: ElectronSessionLike = {
        setProxy: async () => {
          if (failProxy) throw new Error('proxy setup failed')
        },
        closeAllConnections: async () => undefined,
        fetch: async () => new Response('', { status: 200 })
      }
      const proxyDavSvc = new SyncMirrorService({
        securityDir: path.join(tmpRoot, 'sec-proxy-dav'),
        storagePaths,
        safeStorage: mockStorage,
        webdavSession: proxySession,
        dnsLookup: publicDns,
        webdavFetchImpl: async (url, init) => {
          proxyFetchUrls.push(url)
          if (init.method === 'MKCOL') {
            return { ok: true, status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
          }
          return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        }
      })
      await proxyDavSvc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/dav',
        webdavUsername: 'alice',
        webdavPassword: 'dav-password',
        syncPassphrase: 'proxy-sync-passphrase'
      })
      await expect(
        proxyDavSvc.updateProxyConfig({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 7890 })
      ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
      await expect(proxyDavSvc.testConnection()).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
      await expect(
        proxyDavSvc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
      expect(proxyFetchUrls).toHaveLength(0)

      // Recovery unblocks WebDAV
      failProxy = false
      await proxyDavSvc.updateProxyConfig({ mode: 'direct', protocol: 'http', host: '', port: 0 })
      const okConn = await proxyDavSvc.testConnection()
      expect(okConn.ok).toBe(true)
      expect(proxyFetchUrls.length).toBeGreaterThan(0)

      // 7. P0-03-B (Audit): Force-overwrite triple-binding schema/service enforcement,
      //    pre-publish re-verify race rejection, and fail-closed folder conflict copy verification!
      expect(syncPushNowSchema.safeParse({ forceOverwriteOnConflict: true }).success).toBe(false)
      expect(
        syncPushNowSchema.safeParse({
          forceOverwriteOnConflict: true,
          expectedTargetIdentity: 'folder:c:/sync',
          expectedRevision: 2
        }).success
      ).toBe(false)
      expect(
        syncPushNowSchema.safeParse({
          forceOverwriteOnConflict: true,
          expectedTargetIdentity: 'folder:c:/sync',
          expectedRevision: 2,
          expectedSha256: 'a'.repeat(64)
        }).success
      ).toBe(true)

      const fcDir = path.join(tmpRoot, 'force-conflict-folder')
      const fcSvc = new SyncMirrorService({
        securityDir: path.join(tmpRoot, 'sec-fc'),
        storagePaths,
        safeStorage: mockStorage,
        dnsLookup: publicDns
      })
      await fcSvc.updateSettings({
        enabled: true,
        mode: 'folder',
        folderPath: fcDir,
        syncPassphrase: 'force-conflict-passphrase'
      })
      const basePush = await fcSvc.pushEncryptedMirror({ engine, activeProfile: 'real' })
      expect(basePush.status).toBe('pushed')

      const remoteR2File = 'gildstep-sync-r000002-20261212-120000.gsbackup'
      const remoteR2Manifest = {
        ...basePush.manifest!,
        revision: 2,
        deviceId: 'dev-remote-peer',
        deviceName: 'Peer-Device',
        latestFile: remoteR2File
      }
      // Write r2 manifest WITHOUT the r2 .gsbackup file yet (simulating partial cloud sync)
      fs.writeFileSync(path.join(fcDir, SYNC_MANIFEST_FILENAME), JSON.stringify(remoteR2Manifest), 'utf-8')
      const fcTargetId = fcSvc.getSettings().targetIdentity!

      // Missing binding fields -> VALIDATION_ERROR
      await expect(
        fcSvc.pushEncryptedMirror({
          engine,
          activeProfile: 'real',
          forceOverwriteOnConflict: true
        })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

      // Wrong targetIdentity -> SYNC_SNAPSHOT_CHANGED
      await expect(
        fcSvc.pushEncryptedMirror({
          engine,
          activeProfile: 'real',
          forceOverwriteOnConflict: true,
          expectedTargetIdentity: 'folder:c:/wrong-dir',
          expectedRevision: 2,
          expectedSha256: remoteR2Manifest.sha256
        })
      ).rejects.toMatchObject({ code: 'SYNC_SNAPSHOT_CHANGED' })

      // Folder mode with missing remote snapshot file MUST abort with IO_ERROR instead of skipping conflict copy!
      await expect(
        fcSvc.pushEncryptedMirror({
          engine,
          activeProfile: 'real',
          forceOverwriteOnConflict: true,
          expectedTargetIdentity: fcTargetId,
          expectedRevision: 2,
          expectedSha256: remoteR2Manifest.sha256
        })
      ).rejects.toMatchObject({ code: 'IO_ERROR' })
      expect(
        JSON.parse(fs.readFileSync(path.join(fcDir, SYNC_MANIFEST_FILENAME), 'utf-8')).revision
      ).toBe(2)

      // Corrupted remote snapshot file (SHA-256 mismatch) MUST abort with SHA256_MISMATCH!
      fs.writeFileSync(path.join(fcDir, remoteR2File), Buffer.from('corrupted-partial-bytes'))
      await expect(
        fcSvc.pushEncryptedMirror({
          engine,
          activeProfile: 'real',
          forceOverwriteOnConflict: true,
          expectedTargetIdentity: fcTargetId,
          expectedRevision: 2,
          expectedSha256: remoteR2Manifest.sha256
        })
      ).rejects.toMatchObject({ code: 'SHA256_MISMATCH' })
      expect(
        JSON.parse(fs.readFileSync(path.join(fcDir, SYNC_MANIFEST_FILENAME), 'utf-8')).revision
      ).toBe(2)

      // Restore valid r2 bytes, then simulate remote updating to r3 mid-export -> pre-publish re-verify MUST reject SYNC_SNAPSHOT_CHANGED!
      fs.copyFileSync(path.join(fcDir, basePush.manifest!.latestFile), path.join(fcDir, remoteR2File))
      let mutatedMidFlight = false
      await expect(
        fcSvc.pushEncryptedMirror({
          engine,
          activeProfile: 'real',
          forceOverwriteOnConflict: true,
          expectedTargetIdentity: fcTargetId,
          expectedRevision: 2,
          expectedSha256: remoteR2Manifest.sha256,
          beforePublishCheck: () => {
            if (!mutatedMidFlight) {
              mutatedMidFlight = true
              fs.writeFileSync(
                path.join(fcDir, SYNC_MANIFEST_FILENAME),
                JSON.stringify({ ...remoteR2Manifest, revision: 3 }),
                'utf-8'
              )
            }
          }
        })
      ).rejects.toMatchObject({ code: 'SYNC_SNAPSHOT_CHANGED' })
      expect(
        JSON.parse(fs.readFileSync(path.join(fcDir, SYNC_MANIFEST_FILENAME), 'utf-8')).revision
      ).toBe(3)
    } finally {
      engine.close()
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
