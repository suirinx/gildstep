import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { DesktopSyncRuntime, createElectronSecretProtector } from '../../src/main/ipc/syncRuntimeBridge'
import {
  FolderTransport,
  SYNC_GDRIVE_SESSION_PARTITION,
  SYNC_WEBDAV_SESSION_PARTITION,
  SyncTransportError,
  assertPolicyListenerBindAddress,
  assertPolicyOutboundUrl,
  computeWebDavCredentialBindingKey,
  createPolicyScopedFetch,
  isTailscaleIpv4,
  isWildcardBindAddress
} from '../../src/main/services/sync'
import { syncPullAndRestoreSchema, syncPushNowSchema } from '../../src/shared/schemas/ipc'
import type { SafeStorageLike } from '../../src/main/services/ocr/ocrService'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`dpapi-mock:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const str = buf.toString('utf-8')
      if (!str.startsWith('dpapi-mock:')) throw new Error('corrupt sealed secret')
      return str.slice('dpapi-mock:'.length)
    }
  }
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
      // ignore transient Windows cleanup lag
    }
  }
})

describe('Gildstep v1.0.0 Cross-Device Sync Security, Network Policies & Folder Transport', () => {
  it('enforces strict NetworkPolicies across GoogleDrive, WebDAV, Tailscale, and LocalLan', () => {
    expect(SYNC_GDRIVE_SESSION_PARTITION).toBe('persist:sync-gdrive')
    expect(SYNC_WEBDAV_SESSION_PARTITION).toBe('persist:sync-webdav')

    // 1. URL-embedded credentials forbidden across ALL policies
    expect(() =>
      assertPolicyOutboundUrl('WebDavPolicy', 'https://user:pass@dav.example.com/remote.php/dav')
    ).toThrow(SyncTransportError)
    expect(() =>
      assertPolicyOutboundUrl('GoogleDrivePolicy', 'https://user:pass@www.googleapis.com/drive/v3/files')
    ).toThrow(SyncTransportError)

    // 2. Cloud metadata / link-local IP (169.254.169.254) blocked across ALL policies
    for (const policy of ['WebDavPolicy', 'GoogleDrivePolicy', 'TailscalePolicy', 'LocalLanPolicy'] as const) {
      expect(() => assertPolicyOutboundUrl(policy, 'https://169.254.169.254/latest/meta-data')).toThrow(
        SyncTransportError
      )
    }

    // 3. WebDavPolicy blocks plaintext HTTP on public hosts, allows HTTPS public, and requires explicit opt-in for RFC1918 LAN HTTP
    expect(() => assertPolicyOutboundUrl('WebDavPolicy', 'http://dav.example.com/dav')).toThrow(
      SyncTransportError
    )
    expect(assertPolicyOutboundUrl('WebDavPolicy', 'https://dav.example.com/dav').hostname).toBe(
      'dav.example.com'
    )
    expect(() =>
      assertPolicyOutboundUrl('WebDavPolicy', 'http://192.168.1.50:5005/gildstep', {
        allowPlaintextLanHttp: false
      })
    ).toThrow(SyncTransportError)
    expect(
      assertPolicyOutboundUrl('WebDavPolicy', 'http://192.168.1.50:5005/gildstep', {
        allowPlaintextLanHttp: true
      }).hostname
    ).toBe('192.168.1.50')

    // 4. TailscalePolicy allows CGNAT 100.64.0.0/10 & *.ts.net and rejects public internet hosts
    expect(isTailscaleIpv4('100.100.12.34')).toBe(true)
    expect(isTailscaleIpv4('93.184.216.34')).toBe(false)
    expect(assertPolicyOutboundUrl('TailscalePolicy', 'http://100.88.12.34:47921/v1/sync').hostname).toBe(
      '100.88.12.34'
    )
    expect(assertPolicyOutboundUrl('TailscalePolicy', 'https://my-pc.tail1234.ts.net/v1/sync').hostname).toBe(
      'my-pc.tail1234.ts.net'
    )
    expect(() => assertPolicyOutboundUrl('TailscalePolicy', 'https://evil.example.com/v1/sync')).toThrow(
      SyncTransportError
    )

    // 5. LocalLanPolicy strictly accepts RFC1918 and blocks public/CGNAT
    expect(assertPolicyOutboundUrl('LocalLanPolicy', 'http://192.168.1.88:47921/v1/sync').hostname).toBe(
      '192.168.1.88'
    )
    expect(() => assertPolicyOutboundUrl('LocalLanPolicy', 'http://93.184.216.34:47921/v1/sync')).toThrow(
      SyncTransportError
    )

    // 6. Wildcard bind addresses (0.0.0.0 / ::) are strictly forbidden for direct sync listeners
    expect(isWildcardBindAddress('0.0.0.0')).toBe(true)
    expect(isWildcardBindAddress('::')).toBe(true)
    expect(() => assertPolicyListenerBindAddress('LocalLanPolicy', '0.0.0.0')).toThrow(SyncTransportError)
    expect(() => assertPolicyListenerBindAddress('TailscalePolicy', '::')).toThrow(SyncTransportError)
  })

  it('blocks HTTP redirects in policy-scoped fetch and scopes WebDAV credential binding keys strictly', async () => {
    const keyA = computeWebDavCredentialBindingKey('https://dav.example.com/vault', 'alice')
    const keyB = computeWebDavCredentialBindingKey('https://dav.example.com/vault', 'bob')
    const keyC = computeWebDavCredentialBindingKey('https://other.example.com/vault', 'alice')
    expect(keyA).not.toBe(keyB)
    expect(keyA).not.toBe(keyC)

    const scopedFetch = createPolicyScopedFetch('WebDavPolicy', async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://attacker.example.com/steal-auth' }
      })
    })
    await expect(scopedFetch('https://dav.example.com/remote.php/dav/test')).rejects.toThrow(
      SyncTransportError
    )
  })

  it('seals WebDAV & Google Drive BYO secrets with DPAPI protector (zero plaintext on disk) and enforces proxy fail-closed latch', async () => {
    const tmpRoot = makeTempDir('gs-v6-dpapi-')
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = new SqliteEngine(storagePaths.realDbPath)
    openEngines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real' })

    const safeStorage = createMockSafeStorage(true)
    const protector = createElectronSecretProtector(safeStorage)
    expect(protector.mechanism).toBe('dpapi')
    const rawSecret = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    const sealed = protector.protect(rawSecret)
    expect(Buffer.from(protector.unprotect(sealed))).toEqual(Buffer.from(rawSecret))

    const runtime = new DesktopSyncRuntime({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage,
      getEngine: () => engine,
      isLocked: () => false,
      isDbReadOnly: () => false,
      nowProvider: () => new Date('2026-12-16T08:00:00Z')
    })

    const secretPasswordCanary = 'SuperSecretDavPass-8362517!'
    const byoSecretCanary = 'synthetic-byo-secret-8362517'
    await runtime.updateLegacySettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/remote.php/dav/files/alice',
      webdavUsername: 'alice',
      webdavPassword: secretPasswordCanary
    })
    runtime.saveGoogleDriveByoCredentials({
      clientId: '1234567890-canary.apps.googleusercontent.com',
      clientSecret: byoSecretCanary
    })

    // Verify zero plaintext secret appears anywhere in securityDir files (all secrets sealed via DPAPI)
    const secFiles = fs
      .readdirSync(storagePaths.securityDir)
      .map((name) => path.join(storagePaths.securityDir, name))
      .filter((p) => fs.statSync(p).isFile())
    expect(secFiles.length).toBeGreaterThan(0)
    for (const filePath of secFiles) {
      const rawText = fs.readFileSync(filePath, 'utf-8')
      expect(rawText).not.toContain(secretPasswordCanary)
      expect(rawText).not.toContain(byoSecretCanary)
    }

    // Proxy outage latch blocks remote status cleanly
    runtime.setProxyOutageBlocked(true)
    expect(runtime.getSyncV1Status().proxyBlocked).toBe(true)
    runtime.setProxyOutageBlocked(false)
    expect(runtime.getSyncV1Status().proxyBlocked).toBe(false)

    // IPC schema guards still enforce strict forceOverwriteOnConflict & restore revision/SHA requirements
    expect(
      syncPushNowSchema.safeParse({ passphrase: 'strong-passphrase', forceOverwriteOnConflict: true }).success
    ).toBe(false)
    expect(
      syncPullAndRestoreSchema.safeParse({ passphrase: 'strong-passphrase', verifyOnly: false }).success
    ).toBe(false)
  })

  it('encrypts synced operations on disk via FolderTransport with strictly ZERO plaintext canary leakage', async () => {
    const tmpRoot = makeTempDir('gs-v6-folder-canary-')
    const syncDir = path.join(tmpRoot, 'shared-folder')
    fs.mkdirSync(syncDir, { recursive: true })
    const storagePaths = resolveStoragePaths(path.join(tmpRoot, 'userData'))
    ensureStorageDirectories(storagePaths)
    const engine = new SqliteEngine(storagePaths.realDbPath)
    openEngines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real' })

    const runtime = new DesktopSyncRuntime({
      securityDir: storagePaths.securityDir,
      storagePaths,
      safeStorage: createMockSafeStorage(true),
      getEngine: () => engine,
      isLocked: () => false,
      isDbReadOnly: () => false,
      nowProvider: () => new Date('2026-12-16T08:00:00Z')
    })

    await runtime.updateLegacySettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir
    })

    // Append a signed local operation containing privacy canary 8362517 and push via FolderTransport
    const bundle = runtime.getBundle()!
    const canaryText = 'SecretCanaryAccount-8362517'
    bundle.operationStore.createSignedLocalOperation({
      ledgerId: bundle.identity.ledgerId,
      actorId: bundle.identity.deviceId,
      actorEpoch: bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: bundle.keyManager,
      entityType: 'account',
      entityId: 'acc-canary-1',
      opType: 'UPSERT_ACCOUNT',
      businessDate: '2026-12-16',
      payload: {
        name: canaryText,
        balanceMinor: 8362517
      }
    })

    const summaries = await runtime.syncNow('folder_saf')
    expect(summaries).toHaveLength(1)
    expect(summaries[0].uploadedOps).toBeGreaterThanOrEqual(1)

    // Verify FolderTransport wrote encrypted objects and ZERO bytes in syncDir contain the plaintext canary!
    const transport = new FolderTransport({ rootDir: syncDir, ledgerId: bundle.identity.ledgerId })
    const discovered = await transport.discoverChanges({
      remoteChangeToken: null,
      knownVersionVector: {}
    })
    expect(discovered.refs.length).toBeGreaterThan(0)

    const walkFiles = (dir: string): string[] => {
      const out: string[] = []
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walkFiles(full))
        else out.push(full)
      }
      return out
    }
    const diskFiles = walkFiles(syncDir)
    expect(diskFiles.length).toBeGreaterThan(0)
    for (const f of diskFiles) {
      const raw = fs.readFileSync(f).toString('utf-8')
      expect(raw).not.toContain(canaryText)
      expect(raw).not.toContain('8362517')
    }
  })
})
