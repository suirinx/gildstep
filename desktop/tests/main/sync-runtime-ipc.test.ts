import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS, type IpcResult } from '../../src/shared/types/ipc'
import { createGildstepSyncApi, type IpcRendererLike } from '../../src/preload/index'
import {
  ProfileManager,
  ensureStorageDirectories,
  resolveStoragePaths
} from '../../src/main/db/profiles'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type RegisteredIpcRuntime
} from '../../src/main/ipc/registerIpc'
import {
  DesktopSyncRuntime,
  SYNC_V1_CHANNELS,
  type DesktopSyncV1Status
} from '../../src/main/ipc/syncRuntimeBridge'
import type { SyncConflictRecord, TrustedDeviceRecord } from '../../src/main/services/sync'
import type { QuoteService } from '../../src/main/services/quotes/quoteService'
import type { QuoteSessionClient } from '../../src/main/services/quotes/sessionClient'
import type { PrivacyNotifier } from '../../src/main/services/notifier'
import type { HealthCenterSummary } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openRuntimes: RegisteredIpcRuntime[] = []
const openManagers: ProfileManager[] = []

function createIntegrationHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-sync-runtime-ipc-'))
  tempDirs.push(root)
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)

  const nowDate = new Date('2026-12-16T08:00:00.000Z')
  const nowProvider = () => nowDate

  const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
  const fakeMainFrame = { id: 1, url: 'http://localhost:5173/' }
  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => fakeMainFrame as unknown as Electron.WebFrameMain,
    isPackaged: false,
    devOrigin: 'http://localhost:5173',
    packagedRendererRoot: null
  })
  const writeGateBridge = createGuardWriteGateBridge(guard)
  const profileManager = new ProfileManager(paths, writeGateBridge)
  openManagers.push(profileManager)
  const opened = profileManager.openProfile('real')
  guard.setDbHealth(opened.health.state)

  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`dpapi:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const s = buf.toString('utf-8')
      if (!s.startsWith('dpapi:')) throw new Error('corrupt sealed buffer')
      return s.slice('dpapi:'.length)
    }
  }

  const syncRuntime = new DesktopSyncRuntime({
    securityDir: paths.securityDir,
    storagePaths: paths,
    safeStorage: mockSafeStorage,
    getEngine: () => profileManager.getCurrentEngine(),
    isLocked: () => guard.isLocked(),
    isDbReadOnly: () => guard.getWriteGate() === 'frozen_readonly',
    nowProvider
  })

  const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
  const ipcMain = {
    handle: (channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, listener)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    }
  }

  const broadcaster = createWindowEventBroadcaster(() => ({
    isDestroyed: () => false,
    send: () => undefined
  }))

  const quoteSessionClient = {
    isProxyReady: () => true,
    applyProxyConfig: async () => undefined,
    testProxy: async () => ({ ok: true, latencyMs: 5, message: 'ok' })
  } as unknown as QuoteSessionClient

  const quoteService = {
    refreshQuotes: async () => ({
      quotes: [],
      fxRates: [],
      result: {
        updatedCount: 0,
        fxUpdatedCount: 0,
        failedCount: 0,
        refreshedAt: nowDate.toISOString(),
        errors: []
      },
      cancelled: false
    })
  } as unknown as QuoteService

  const notifier = { notify: () => undefined } as unknown as PrivacyNotifier

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.0.0',
    storagePaths: paths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    syncRuntime,
    notifier,
    dialogs: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showOpenDirectoryDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true })
    },
    windowControls: {
      minimize: () => undefined,
      toggleMaximize: () => false,
      close: () => undefined,
      isMaximized: () => false
    },
    openPathInOsExplorer: async () => '',
    broadcaster,
    nowProvider
  })
  openRuntimes.push(runtime)

  const trustedEvent = { senderFrame: fakeMainFrame } as unknown as IpcEventLike
  const mockIpc: IpcRendererLike = {
    invoke: async (channel, ...args) => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Missing handler for ${channel}`)
      return fn(trustedEvent, ...args)
    },
    on: () => undefined,
    removeListener: () => undefined
  }
  const syncApi = createGildstepSyncApi(mockIpc)
  const invoke = <T>(channel: string, payload?: unknown) =>
    mockIpc.invoke(channel, payload) as Promise<IpcResult<T>>

  return {
    root,
    paths,
    guard,
    profileManager,
    syncRuntime,
    runtime,
    handlers,
    syncApi,
    invoke
  }
}

afterEach(async () => {
  while (openRuntimes.length > 0) {
    try {
      openRuntimes.pop()?.dispose()
    } catch {
      // ignore
    }
  }
  while (openManagers.length > 0) {
    try {
      openManagers.pop()?.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore transient Windows unlock lag
    }
  }
})

describe('Wave 2 Integration — DesktopSyncRuntime, All 15 syncV1:* Channels, Lock Invalidation & Health Center Check #9', () => {
  it('registers all 15 SYNC_V1_CHANNELS and routes every createGildstepSyncApi method cleanly', async () => {
    const h = createIntegrationHarness()
    const all15 = Object.values(SYNC_V1_CHANNELS)
    expect(all15).toHaveLength(15)
    for (const channel of all15) {
      expect(h.handlers.has(channel)).toBe(true)
    }

    // Spy-verify exact channel dispatch for every single preload method on window.gildstepSync
    const dispatched: string[] = []
    const spyIpc: IpcRendererLike = {
      invoke: async (ch) => {
        dispatched.push(ch)
        return { ok: true, data: {} }
      },
      on: () => undefined,
      removeListener: () => undefined
    }
    const api = createGildstepSyncApi(spyIpc)
    await api.getStatus()
    await api.syncNow({ transportId: 'folder_saf' })
    await api.listConflicts()
    await api.resolveConflict({ conflictId: 'c1', action: 'keep_local', winningOpIds: ['op1'] })
    await api.listTrustedDevices()
    await api.revokeDevice({ passphrase: 'strong-passphrase', revokedDeviceId: 'dev-lost' })
    await api.probeTailscale()
    await api.startTailscalePairing({ preferredMode: 'direct_ip' })
    await api.getPairingSas({ pairingSessionId: 'sess-1' })
    await api.confirmPairingSas({ pairingSessionId: 'sess-1', sasCode: '123456' })
    await api.stopDirectServer()
    await api.getGdriveStatus()
    await api.saveGdriveByo({ clientId: 'cid-1234', clientSecret: 'csec-1234' })
    await api.clearGdriveByo()
    await api.migrateGdriveByo({
      clientId: 'cid-1234',
      clientSecret: 'csec-1234',
      recoveryPassphrase: 'strong-passphrase'
    })

    expect(dispatched).toEqual(all15)
  })

  it('seals Google Drive BYO credentials via DPAPI, runs FolderTransport sync, and exposes trusted devices through syncV1:*', async () => {
    const h = createIntegrationHarness()

    const initStatus = (await h.syncApi.getStatus()) as IpcResult<DesktopSyncV1Status>
    expect(initStatus.ok).toBe(true)
    if (!initStatus.ok) return
    expect(initStatus.data.ledgerId).toBeTruthy()
    expect(initStatus.data.activeKeyEpoch).toBe(1)
    expect(initStatus.data.googleDrive.credentialSource).toBe('none')

    // Trusted devices includes local desktop platform
    const devicesRes = (await h.syncApi.listTrustedDevices()) as IpcResult<TrustedDeviceRecord[]>
    expect(devicesRes.ok).toBe(true)
    if (devicesRes.ok) {
      expect(devicesRes.data.length).toBeGreaterThanOrEqual(1)
      const expectedPlatform =
        process.platform === 'darwin'
          ? 'macos'
          : process.platform === 'linux'
            ? 'linux'
            : 'windows'
      expect(devicesRes.data[0].platform).toBe(expectedPlatform)
    }

    // Save BYO Google Drive credentials -> sealed via DPAPI, zero plaintext in securityDir
    const byoSecretCanary = 'synthetic-byo-8362517-secret'
    const saveRes = (await h.syncApi.saveGdriveByo({
      clientId: '999999-gildstep.apps.googleusercontent.com',
      clientSecret: byoSecretCanary
    })) as IpcResult<DesktopSyncV1Status['googleDrive']>
    expect(saveRes.ok).toBe(true)
    if (saveRes.ok) {
      expect(saveRes.data.hasCredentials).toBe(true)
      expect(saveRes.data.credentialSource).toBe('byo')
    }

    for (const entry of fs.readdirSync(h.paths.securityDir)) {
      const full = path.join(h.paths.securityDir, entry)
      if (fs.statSync(full).isFile()) {
        expect(fs.readFileSync(full, 'utf-8')).not.toContain(byoSecretCanary)
      }
    }

    const gdriveStatus = (await h.syncApi.getGdriveStatus()) as IpcResult<
      DesktopSyncV1Status['googleDrive']
    >
    expect(gdriveStatus.ok).toBe(true)
    if (gdriveStatus.ok) {
      expect(gdriveStatus.data.credentialSource).toBe('byo')
    }

    const cleared = (await h.syncApi.clearGdriveByo()) as IpcResult<DesktopSyncV1Status['googleDrive']>
    expect(cleared.ok).toBe(true)
    if (cleared.ok) {
      expect(cleared.data.hasCredentials).toBe(false)
      expect(cleared.data.credentialSource).toBe('none')
    }

    // FolderTransport end-to-end encrypted op sync with privacy canary 8362517
    const syncDir = path.join(h.root, 'folder-sync')
    fs.mkdirSync(syncDir, { recursive: true })
    await h.syncRuntime.updateLegacySettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir
    })
    const bundle = h.syncRuntime.getBundle()!
    bundle.operationStore.createSignedLocalOperation({
      ledgerId: bundle.identity.ledgerId,
      actorId: bundle.identity.deviceId,
      actorEpoch: bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-sync-ipc-canary',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519.SH',
        quantity: '100',
        unitPrice: '1500.00',
        grossAmount: '8362517',
        fee: '0.00',
        tax: '0.00',
        currency: 'CNY'
      }
    })

    const syncRes = (await h.syncApi.syncNow({ transportId: 'folder_saf' })) as IpcResult<
      Array<{ transportId: string; uploadedOps: number }>
    >
    expect(syncRes.ok).toBe(true)
    if (syncRes.ok) {
      expect(syncRes.data[0].uploadedOps).toBeGreaterThanOrEqual(1)
    }

    // Zero plaintext canary in sync folder!
    const walkFiles = (dir: string): string[] => {
      const out: string[] = []
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) out.push(...walkFiles(full))
        else out.push(full)
      }
      return out
    }
    for (const f of walkFiles(syncDir)) {
      expect(fs.readFileSync(f).toString('utf-8')).not.toContain('8362517')
    }
  })

  it('surfaces live sync conflicts in Health Center Check #9 and clears them after syncV1:resolveConflict', async () => {
    const h = createIntegrationHarness()
    const bundle = h.syncRuntime.getBundle()!

    // Generate a real MergeEngine conflict (contradictory brokerOrderId)
    const opA = bundle.operationStore.createSignedLocalOperation({
      ledgerId: bundle.identity.ledgerId,
      actorId: bundle.identity.deviceId,
      actorEpoch: bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-hc9-a',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'AAPL',
        brokerOrderId: 'ORD-HC9-CONFLICT',
        quantity: '5',
        unitPrice: '230.00',
        grossAmount: '1150.00',
        fee: '0.00',
        tax: '0.00',
        currency: 'USD'
      }
    })
    bundle.operationStore.createSignedLocalOperation({
      ledgerId: bundle.identity.ledgerId,
      actorId: bundle.identity.deviceId,
      actorEpoch: bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-hc9-b',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'AAPL',
        brokerOrderId: 'ORD-HC9-CONFLICT',
        quantity: '5',
        unitPrice: '240.00',
        grossAmount: '1200.00',
        fee: '0.00',
        tax: '0.00',
        currency: 'USD'
      }
    })
    bundle.mergeEngine.rebuildStateAndPersist()

    // Live Health Center Check #9 MUST surface the open sync conflict!
    const hcBefore = await h.invoke<HealthCenterSummary>(IPC_CHANNELS.DIAGNOSTICS_GET_HEALTH_CENTER)
    expect(hcBefore.ok).toBe(true)
    if (!hcBefore.ok) return
    const syncIssueBefore = hcBefore.data.issues.find((i) => i.id === 'sync:conflicts:open')
    expect(syncIssueBefore).toBeDefined()
    expect(syncIssueBefore?.severity).toBe('critical')
    expect(syncIssueBefore?.params?.checkKind).toBe('sync_conflicts')

    // List & resolve conflict via preload syncApi
    const conflictsRes = (await h.syncApi.listConflicts()) as IpcResult<SyncConflictRecord[]>
    expect(conflictsRes.ok).toBe(true)
    if (!conflictsRes.ok) return
    const conflict = conflictsRes.data.find((c) => c.status === 'open')!
    expect(conflict).toBeDefined()

    const resolveRes = (await h.syncApi.resolveConflict({
      conflictId: conflict.conflictId,
      action: 'keep_local',
      winningOpIds: [opA.operationId],
      rationale: 'Verified fill confirmation'
    })) as IpcResult<{ resolved: boolean; operationId: string }>
    expect(resolveRes.ok).toBe(true)

    // Health Center Check #9 MUST now be clear!
    const hcAfter = await h.invoke<HealthCenterSummary>(IPC_CHANNELS.DIAGNOSTICS_GET_HEALTH_CENTER)
    expect(hcAfter.ok).toBe(true)
    if (hcAfter.ok) {
      expect(hcAfter.data.issues.some((i) => i.id === 'sync:conflicts:open')).toBe(false)
    }
  })

  it('invalidates all SyncHttpServer sessions & stops direct server on device lock and blocks all syncV1:* channels fail-closed', async () => {
    const h = createIntegrationHarness()

    const started = (await h.syncApi.startTailscalePairing({
      preferredMode: 'direct_ip',
      port: 0
    })) as IpcResult<{
      qrPayload: { randomPairingSessionId: string; candidateAddresses: string[] }
      advertisedBaseUrl: string
    }>
    // Note: if host has no Tailscale interface, fall back cleanly to LocalLanPolicy on loopback
    let activeBaseUrl: string | null = null
    let sessionId: string | null = null
    if (started.ok) {
      activeBaseUrl = started.data.advertisedBaseUrl
      sessionId = started.data.qrPayload.randomPairingSessionId
    } else {
      const lanStarted = await h.invoke<{
        qrPayload: { randomPairingSessionId: string }
        advertisedBaseUrl: string
      }>(SYNC_V1_CHANNELS.START_TAILSCALE_PAIRING, {
        policy: 'LocalLanPolicy',
        bindHost: '127.0.0.1',
        port: 0
      })
      expect(lanStarted.ok).toBe(true)
      if (!lanStarted.ok) return
      activeBaseUrl = lanStarted.data.advertisedBaseUrl
      sessionId = lanStarted.data.qrPayload.randomPairingSessionId
    }

    expect(activeBaseUrl).toBeTruthy()
    expect(sessionId).toBeTruthy()
    expect(h.syncRuntime.getSyncV1Status().directServer.running).toBe(true)

    const sasRes = await h.syncApi.getPairingSas({ pairingSessionId: sessionId! })
    expect(sasRes.ok).toBe(true)

    // Spy on onDeviceLockedOrSleep & lock device -> registerIpc automatically stops direct server & invalidates all sessions!
    const lockSpy = vi.spyOn(h.syncRuntime, 'onDeviceLockedOrSleep')
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '224466' })).ok).toBe(true)
    h.guard.lock()
    expect(lockSpy).toHaveBeenCalled()
    expect(h.syncRuntime.getSyncV1Status().directServer.running).toBe(false)

    // Every single syncV1:* channel MUST reject with LOCKED when locked!
    const lockedCalls: Array<Promise<IpcResult<unknown>>> = [
      h.syncApi.getStatus(),
      h.syncApi.syncNow({ transportId: 'folder_saf' }),
      h.syncApi.listConflicts(),
      h.syncApi.resolveConflict({ conflictId: 'c1', action: 'keep_local', winningOpIds: ['op1'] }),
      h.syncApi.listTrustedDevices(),
      h.syncApi.revokeDevice({ passphrase: 'strong-passphrase', revokedDeviceId: 'dev-1' }),
      h.syncApi.probeTailscale(),
      h.syncApi.startTailscalePairing({ preferredMode: 'direct_ip' }),
      h.syncApi.getPairingSas({ pairingSessionId: sessionId! }),
      h.syncApi.confirmPairingSas({ pairingSessionId: sessionId!, sasCode: '123456' }),
      h.syncApi.stopDirectServer(),
      h.syncApi.getGdriveStatus(),
      h.syncApi.saveGdriveByo({ clientId: 'cid-1234', clientSecret: 'csec-1234' }),
      h.syncApi.clearGdriveByo(),
      h.syncApi.migrateGdriveByo({
        clientId: 'cid-1234',
        clientSecret: 'csec-1234',
        recoveryPassphrase: 'strong-passphrase'
      })
    ]
    for (const p of lockedCalls) {
      expect(await p).toMatchObject({ ok: false, error: 'LOCKED' })
    }
  })
})
