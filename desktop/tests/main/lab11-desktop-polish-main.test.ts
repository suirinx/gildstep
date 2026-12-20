import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BrokerSyncService } from '../../src/main/services/broker/brokerSyncService'
import { BrokerLiveHubService } from '../../src/main/services/broker/brokerLiveHubService'
import {
  ProfileManager,
  ensureStorageDirectories,
  resolveStoragePaths
} from '../../src/main/db/profiles'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  GILDSTEP_MARKET_CHANNELS,
  registerIpcHandlers,
  type RegisteredIpcRuntime
} from '../../src/main/ipc/registerIpc'
import { IPC_CHANNELS } from '../../src/shared/types/ipc'
import type { IpcEventLike } from '../../src/main/security/guard'
import { DesktopSyncRuntime } from '../../src/main/ipc/syncRuntimeBridge'
import {
  FolderTransport,
  GoogleDriveTransport,
  SyncTransportError,
  type DirectBidirectionalSyncTransport,
  type SyncRunSummary
} from '../../src/main/services/sync'

const PRIVACY_CANARY = '8362517'
const cleanupFns: Array<() => void> = []

afterEach(() => {
  while (cleanupFns.length) {
    cleanupFns.pop()!()
  }
})

function createSyncHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-sync-r1-'))
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => ({ id: 1, url: 'http://localhost:5173/' }) as unknown as Electron.WebFrameMain,
    isPackaged: false,
    devOrigin: 'http://localhost:5173',
    packagedRendererRoot: null
  })
  const profileManager = new ProfileManager(paths, createGuardWriteGateBridge(guard))
  const opened = profileManager.openProfile('real')
  guard.setDbHealth(opened.health.state)
  const runtime = new DesktopSyncRuntime({
    securityDir: paths.securityDir,
    storagePaths: paths,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`dpapi:${plain}`, 'utf-8'),
      decryptString: (buf) => buf.toString('utf-8').replace(/^dpapi:/, '')
    },
    getEngine: () => profileManager.getCurrentEngine(),
    isLocked: () => guard.isLocked(),
    isDbReadOnly: () => guard.getWriteGate() === 'frozen_readonly'
  })
  cleanupFns.push(() => {
    profileManager.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, paths, profileManager, runtime }
}

describe('Lab 1.1 Main-Process Polish & Security Hardening', () => {
  it('1. [P0] enforces fail-closed Beta gate on legacy configs, rejects plain unlock without Beta opt-in, and keeps readOnlyLock=true when enabling Beta', async () => {
    const securityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-beta-legacy-'))
    // Simulate a legacy persisted config where readOnlyLock=false existed WITHOUT liveTradingBetaEnabled
    fs.writeFileSync(
      path.join(securityDir, 'broker-live-config.json'),
      JSON.stringify({
        version: 1,
        readOnlyLock: false,
        ibkrGateway: {
          enabled: true,
          baseUrl: 'https://127.0.0.1:5000',
          allowSelfSignedLoopbackTls: true
        }
      }),
      'utf8'
    )
    const sync = new BrokerSyncService({ securityDir })
    const hub = new BrokerLiveHubService({
      securityDir,
      brokerSyncService: sync,
      ibkrTransportImpl: async () => ({ ok: true, status: 200, text: '[]' })
    })
    cleanupFns.push(() => {
      hub.dispose()
      sync.dispose()
      fs.rmSync(securityDir, { recursive: true, force: true })
    })

    // Legacy config without liveTradingBetaEnabled=true MUST fail-closed to locked
    expect(hub.getLiveTradingBetaEnabled()).toBe(false)
    expect(hub.getReadOnlyLock()).toBe(true)

    // First-time plain unlock attempt without explicit Beta opt-in MUST be rejected
    expect(() => hub.setReadOnlyLock({ readOnlyLock: false })).toThrow()
    expect(hub.getReadOnlyLock()).toBe(true)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U1088421',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 1,
        orderType: 'LMT',
        limitPrice: 100
      })
    ).rejects.toMatchObject({ code: 'ORDER_LIMIT_ZERO_LOCKED' })

    // Explicit Beta opt-in MUST keep readOnlyLock=true (requiring separate explicit unlock afterwards)
    const afterBetaOn = hub.setLiveTradingBetaEnabled(true)
    expect(afterBetaOn.liveTradingBetaEnabled).toBe(true)
    expect(afterBetaOn.readOnlyLock).toBe(true)
    expect(hub.getReadOnlyLock()).toBe(true)

    // Even passing { readOnlyLock: false, liveTradingBetaEnabled: true } in one call keeps readOnlyLock=true
    const afterCombinedCall = hub.setReadOnlyLock({
      readOnlyLock: false,
      liveTradingBetaEnabled: true
    })
    expect(afterCombinedCall.liveTradingBetaEnabled).toBe(true)
    expect(afterCombinedCall.readOnlyLock).toBe(true)

    // Separate explicit unlock succeeds once Beta is ON and pending checks are empty
    const unlockedCfg = hub.setReadOnlyLock({ readOnlyLock: false })
    expect(unlockedCfg.liveTradingBetaEnabled).toBe(true)
    expect(unlockedCfg.readOnlyLock).toBe(false)
  })

  it('2. [P1] blocks unlock whenever pendingOrderChecks exist (both pre- and post-restart) and keeps readOnlyLock=true after acknowledging', async () => {
    const securityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-pending-restart-'))
    const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) })
    const makeHub = () => {
      const sync = new BrokerSyncService({ securityDir })
      const hub = new BrokerLiveHubService({
        securityDir,
        brokerSyncService: sync,
        ibkrTransportImpl: async (req) => {
          if (req.url.endsWith('/portfolio/accounts')) return ok([{ id: `U${PRIVACY_CANARY}` }])
          if (req.url.includes('/secdef/search')) {
            return ok([{ conid: 42, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
          }
          if (req.url.includes('/orders/whatif')) return ok({ amount: { amount: '100 USD' } })
          if (req.url.endsWith('/summary')) return ok({ netliquidation: { amount: 2000, currency: 'USD' } })
          if (req.method !== 'GET' && !req.url.endsWith('/iserver/account')) {
            throw new Error('simulated network timeout after submit')
          }
          return ok([])
        }
      })
      cleanupFns.push(() => {
        hub.dispose()
        sync.dispose()
      })
      return hub
    }
    cleanupFns.push(() => {
      fs.rmSync(securityDir, { recursive: true, force: true })
    })

    const hub1 = makeHub()
    hub1.updateIbkrGatewayConfig({ enabled: true })
    hub1.setLiveTradingBetaEnabled(true)
    hub1.setReadOnlyLock({ readOnlyLock: false })

    await hub1.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: `U${PRIVACY_CANARY}`,
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 1,
      orderType: 'LMT',
      limitPrice: 100,
      conid: '42'
    })
    const pendingApproval = hub1.listPendingTradeApprovals()[0]
    const receipt = await hub1.resolveLiveTradeApproval({
      approvalId: pendingApproval.approvalId,
      nonce: pendingApproval.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(receipt.status).toBe('unverified_reconcile_required')
    expect(hub1.getReadOnlyLock()).toBe(true)

    const checksPreRestart = hub1.getBrokerLiveConfig().pendingOrderChecks ?? []
    expect(checksPreRestart).toHaveLength(1)
    const checkId = checksPreRestart[0].id
    expect(checksPreRestart[0].maskedAccountSuffix).toBe('****2517')
    expect(checksPreRestart[0].maskedAccountSuffix).not.toContain(PRIVACY_CANARY)

    // Pre-restart: unlock MUST be rejected while pendingOrderChecks is non-empty
    expect(() => hub1.setReadOnlyLock({ readOnlyLock: false })).toThrow()
    expect(hub1.getReadOnlyLock()).toBe(true)

    // Cold restart: new instance reading persisted config MUST STILL be locked and reject unlock
    const hub2 = makeHub()
    expect(hub2.getBrokerLiveConfig().pendingOrderChecks).toHaveLength(1)
    expect(hub2.getReadOnlyLock()).toBe(true)
    expect(() => hub2.setReadOnlyLock({ readOnlyLock: false })).toThrow()

    // Acknowledge exact item ID: MUST keep readOnlyLock=true so user still explicitly unlocks separately
    const afterAck = hub2.setReadOnlyLock({
      readOnlyLock: false,
      acknowledgePendingCheckId: checkId
    })
    expect(afterAck.pendingOrderChecks).toEqual([])
    expect(afterAck.readOnlyLock).toBe(true)
    expect(hub2.getReadOnlyLock()).toBe(true)

    // Separate explicit unlock now succeeds
    const afterExplicitUnlock = hub2.setReadOnlyLock({ readOnlyLock: false })
    expect(afterExplicitUnlock.readOnlyLock).toBe(false)
  })

  it('3. [P1] NEVER slices Schwab opaque accountHash to impersonate account last-4 in Pending Order Checks', async () => {
    const securityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-schwab-mask-'))
    const sync = new BrokerSyncService({ securityDir })
    const opaqueHash = 'HASH_OPAQUE_9999888877771234'
    const hub = new BrokerLiveHubService({
      securityDir,
      brokerSyncService: sync,
      ibkrTransportImpl: async () => ({ ok: true, status: 200, text: '[]' })
    })
    cleanupFns.push(() => {
      hub.dispose()
      sync.dispose()
      fs.rmSync(securityDir, { recursive: true, force: true })
    })

    // Trigger Schwab pauseAfterUnknownWrite without verified alias mapping -> MUST be '****', NEVER '****1234'
    const priv = hub as unknown as {
      publishVerifiedAccounts: (
        provider: 'schwab',
        verified: Set<string>,
        labels?: Map<string, string>
      ) => void
      pauseAfterUnknownWrite: (meta: {
        provider: 'schwab'
        accountId: string
        symbol: string
        side: 'BUY'
        action: 'BUY'
      }) => void
    }
    priv.pauseAfterUnknownWrite({
      provider: 'schwab',
      accountId: opaqueHash,
      symbol: 'MSFT',
      side: 'BUY',
      action: 'BUY'
    })
    const checksUnmapped = hub.getBrokerLiveConfig().pendingOrderChecks ?? []
    expect(checksUnmapped[0].maskedAccountSuffix).toBe('****')
    expect(checksUnmapped[0].maskedAccountSuffix).not.toContain('1234')

    // With verified Schwab accountAlias ('Charles Schwab (***8841)'), resolves exact masked alias '****8841'
    priv.publishVerifiedAccounts(
      'schwab',
      new Set([opaqueHash]),
      new Map([[opaqueHash, 'Charles Schwab (***8841)']])
    )
    priv.pauseAfterUnknownWrite({
      provider: 'schwab',
      accountId: opaqueHash,
      symbol: 'NVDA',
      side: 'BUY',
      action: 'BUY'
    })
    const checksMapped = hub.getBrokerLiveConfig().pendingOrderChecks ?? []
    expect(checksMapped[0].maskedAccountSuffix).toBe('****8841')
  })

  it('4. [P1] unregisters WebDAV transport when password is missing or when URL/username changes without re-entering password', async () => {
    const { runtime } = createSyncHarness()
    await runtime.updateLegacySettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'secret-password-1',
      webdavRemoteDir: 'Gildstep-Sync'
    })

    const initialStatus = runtime.getSyncV1Status()
    expect(initialStatus.destinations.some((d) => d.transportId === 'webdav')).toBe(true)

    // Changing WebDAV URL without supplying a new password invalidates credential binding -> MUST unregister & mark reauth_required
    await runtime.updateLegacySettings({
      webdavUrl: 'https://other-dav.example.com/dav'
    })
    expect(runtime.getBundle()?.coordinator.getRegisteredTransport('webdav')).toBeNull()
    const afterTargetChange = runtime.getSyncV1Status()
    const webdavRowAfterChange = afterTargetChange.destinations.find((d) => d.transportId === 'webdav')
    expect(webdavRowAfterChange?.status).toBe('reauth_required')
    expect(webdavRowAfterChange?.canRetry).toBe(false)

    // Re-saving password for new URL re-registers cleanly, then clearing password unregisters cleanly
    await runtime.updateLegacySettings({
      webdavPassword: 'secret-password-2'
    })
    expect(runtime.getSyncV1Status().destinations.some((d) => d.transportId === 'webdav')).toBe(true)

    await runtime.updateLegacySettings({ clearWebdavPassword: true })
    expect(runtime.getSyncV1Status().destinations.some((d) => d.transportId === 'webdav')).toBe(false)
  })

  it('5. [P1/P2] tracks Direct sync acked pending counts, reuses Google Drive deliveryScope, isolates per-target timestamps/errors, and omits global conflicts per row', async () => {
    const { root, runtime } = createSyncHarness()
    const bundle = runtime.getBundle()!

    // Emit 1 local op so pending uploads are non-zero before sync
    bundle.outboxWriter.emitOperation({
      opType: 'account.create',
      entityType: 'account',
      entityId: 'acc-lab11-sync-1',
      businessDate: '2026-12-20',
      payload: { name: 'Lab11 Sync Test Account', currency: 'USD' }
    })

    // (a) Direct transport: before first confirmed sync -> pendingUploadCount is null & status is 'not_synced'
    const fakeDirectTransport: DirectBidirectionalSyncTransport = {
      id: 'tailscale',
      policy: 'TailscalePolicy',
      deliveryScope: 'https://peer-a.ts.net|PUBKEY_A',
      capabilities: {
        supportsIncrementalChangeFeed: false,
        supportsResumableUpload: false,
        supportsDirectBidirectionalHttp: true,
        supportsConditionalWrite: false,
        maxBatchBytes: 256 * 1024
      },
      connect: async () => {},
      disconnect: async () => {},
      discoverChanges: async () => ({ refs: [], nextChangeToken: null, fullRescanPerformed: true }),
      download: async () => [],
      upload: async () => [],
      publishProgress: async () => {},
      runDirectBidirectionalSync: async (): Promise<SyncRunSummary> => ({
        transportId: 'tailscale',
        uploadedOps: 1,
        downloadedOps: 0,
        appliedOps: 0,
        pendingOps: 0,
        quarantinedConflicts: 0,
        activeKeyEpoch: 1,
        completedAtUtc: '2026-12-20T10:00:00.000Z'
      })
    }
    bundle.coordinator.registerTransport(fakeDirectTransport)

    const beforeDirect = bundle.coordinator.getStatus().destinations.find((d) => d.transportId === 'tailscale')!
    expect(beforeDirect.status).toBe('not_synced')
    expect(beforeDirect.lastSyncedAt).toBeNull()
    expect(beforeDirect.pendingUploadCount).toBeNull()
    // Global openConflicts must NOT be copied onto destination rows
    expect('openConflicts' in beforeDirect).toBe(false)

    // After confirmed direct sync -> pendingUploadCount drops to 0 and status becomes 'synced'
    await bundle.coordinator.syncNow('tailscale')
    const afterDirect = bundle.coordinator.getStatus().destinations.find((d) => d.transportId === 'tailscale')!
    expect(afterDirect.status).toBe('synced')
    expect(afterDirect.lastSyncedAt).toBe('2026-12-20T10:00:00.000Z')
    expect(afterDirect.pendingUploadCount).toBe(0)

    // New local op increments pendingUploadCount to 1 -> status becomes 'pending'
    bundle.outboxWriter.emitOperation({
      opType: 'account.update',
      entityType: 'account',
      entityId: 'acc-lab11-sync-1',
      businessDate: '2026-12-20',
      payload: { name: 'Lab11 Sync Test Account Updated' }
    })
    const afterNewOp = bundle.coordinator.getStatus().destinations.find((d) => d.transportId === 'tailscale')!
    expect(afterNewOp.pendingUploadCount).toBe(1)
    expect(afterNewOp.status).toBe('pending')

    // (b) Folder transport A vs Folder transport B: B must NOT borrow A's timestamp; failed sync sets status='error'
    const dirA = path.join(root, 'sync-folder-a')
    const dirB = path.join(root, 'sync-folder-b')
    fs.mkdirSync(dirA, { recursive: true })
    fs.mkdirSync(dirB, { recursive: true })

    bundle.coordinator.registerTransport(new FolderTransport({ rootDir: dirA, ledgerId: bundle.identity.ledgerId }))
    await bundle.coordinator.syncNow('folder_saf')
    const folderAStatus = bundle.coordinator.getStatus().destinations.find((d) => d.transportId === 'folder_saf')!
    expect(folderAStatus.status).toBe('synced')
    expect(folderAStatus.lastSyncedAt).not.toBeNull()
    expect(folderAStatus.pendingUploadCount).toBe(0)

    // Switch to a DIFFERENT folder target B -> MUST show not_synced & lastSyncedAt=null (never inherit A's timestamp!)
    bundle.coordinator.registerTransport(new FolderTransport({ rootDir: dirB, ledgerId: bundle.identity.ledgerId }))
    const folderBStatus = bundle.coordinator.getStatus().destinations.find((d) => d.transportId === 'folder_saf')!
    expect(folderBStatus.status).toBe('not_synced')
    expect(folderBStatus.lastSyncedAt).toBeNull()

    // Failed sync records status='error' & lastError
    const failingTransport: DirectBidirectionalSyncTransport = {
      ...fakeDirectTransport,
      deliveryScope: 'https://peer-err.ts.net|PUBKEY_ERR',
      runDirectBidirectionalSync: async () => {
        throw new SyncTransportError('NETWORK_ERROR', 'peer unreachable', { retryable: true })
      }
    }
    bundle.coordinator.registerTransport(failingTransport)
    await expect(bundle.coordinator.syncNow('tailscale')).rejects.toThrow()
    const errorStatus = bundle.coordinator.getStatus().destinations.find((d) => d.transportId === 'tailscale')!
    expect(errorStatus.status).toBe('error')
    expect(errorStatus.lastError).toContain('peer unreachable')

    // (c) GoogleDriveTransport initialized with persisted vaultFolderId preserves exact deliveryScope across status refreshes
    const gdriveTransport = new GoogleDriveTransport({
      oauth: {} as never,
      ledgerId: bundle.identity.ledgerId,
      initialVaultFolderId: 'drive-folder-persisted-99'
    })
    expect(gdriveTransport.deliveryScope).toBe('drive-folder-persisted-99')
  })

  it('6. [P0] blocks generic SETTINGS_UPDATE({ brokerReadOnlyLock: false }) IPC when Beta is OFF', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-ipc-settings-lock-'))
    const paths = resolveStoragePaths(root)
    ensureStorageDirectories(paths)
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
    const opened = profileManager.openProfile('real')
    guard.setDbHealth(opened.health.state)

    const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
    const ipcMain = {
      handle: (channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, listener)
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel)
      }
    }
    const runtime: RegisteredIpcRuntime = registerIpcHandlers({
      ipcMain,
      appVersion: '1.1.0',
      guard,
      profileManager,
      writeGateBridge,
      storagePaths: paths,
      quoteService: {} as never,
      quoteSessionClient: {
        isProxyReady: () => true,
        applyProxyConfig: async () => undefined
      } as never,
      notifier: { notify: () => {} } as never,
      broadcaster: createWindowEventBroadcaster(() => ({
        isDestroyed: () => false,
        send: () => undefined
      })),
      dialogs: {} as never,
      windowControls: {} as never,
      openPathInOsExplorer: async () => ''
    })
    cleanupFns.push(() => {
      runtime.dispose()
      profileManager.close()
      fs.rmSync(root, { recursive: true, force: true })
    })

    const settingsUpdateHandler = handlers.get(IPC_CHANNELS.APP_UPDATE_SETTINGS)!
    expect(settingsUpdateHandler).toBeDefined()
    const event = { senderFrame: fakeMainFrame } as unknown as IpcEventLike
    const res = (await settingsUpdateHandler(event, { brokerReadOnlyLock: false })) as {
      ok: boolean
      error?: string
      message?: string
    }
    expect(res.ok).toBe(false)
    expect(res.error).toBe('VALIDATION_ERROR')
    expect(res.message).toMatch(/dedicated broker lock/i)
    // Verify DB settings were NOT mutated when unlock was rejected
    const getSettingsHandler = handlers.get(IPC_CHANNELS.APP_GET_SETTINGS)!
    const current = (await getSettingsHandler(event)) as {
      ok: boolean
      data?: { brokerReadOnlyLock?: boolean }
    }
    expect(current.ok).toBe(true)
    expect(current.data?.brokerReadOnlyLock).toBe(true)
  })

  it('7. [P1] preserves in-memory pending checks on write failure, aborts live HTTP if pre-send marker fails, and rejects >16 silent truncation', async () => {
    const securityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-r2-broker-'))
    const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) })
    let httpWrites = 0
    const makeHub = () => {
      const sync = new BrokerSyncService({ securityDir })
      const hub = new BrokerLiveHubService({
        securityDir,
        brokerSyncService: sync,
        ibkrTransportImpl: async (req) => {
          if (req.url.endsWith('/portfolio/accounts')) return ok([{ id: 'U1088421' }])
          if (req.url.includes('/secdef/search')) {
            return ok([{ conid: 42, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
          }
          if (req.url.includes('/orders/whatif')) return ok({ amount: { amount: '100 USD' } })
          if (req.url.endsWith('/summary')) return ok({ netliquidation: { amount: 2000, currency: 'USD' } })
          if (req.method !== 'GET' && !req.url.endsWith('/iserver/account')) {
            httpWrites += 1
            return ok([{ order_id: '777', order_status: 'Submitted' }])
          }
          return ok([])
        }
      })
      cleanupFns.push(() => {
        hub.dispose()
        sync.dispose()
      })
      return hub
    }
    cleanupFns.push(() => {
      fs.rmSync(securityDir, { recursive: true, force: true })
    })

    const hub = makeHub()
    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // (a) Pre-send durable marker failure MUST abort BEFORE sending any HTTP mutation
    await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U1088421',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 1,
      orderType: 'LMT',
      limitPrice: 100,
      conid: '42'
    })
    const appr = hub.listPendingTradeApprovals()[0]
    const hubAny = hub as unknown as {
      writePersistedConfig: (...args: unknown[]) => void
      pauseAfterUnknownWrite: (meta: {
        provider: 'ibkr'
        accountId: string
        symbol: string
        side: 'BUY'
        action: 'BUY'
      }) => void
    }
    const origWrite = hubAny.writePersistedConfig.bind(hub)
    hubAny.writePersistedConfig = () => {
      throw new Error('EACCES disk full')
    }
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: appr.approvalId,
        nonce: appr.nonce,
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
    expect(httpWrites).toBe(0)
    hubAny.writePersistedConfig = origWrite

    // (b) >16 pending checks MUST NOT be silently truncated (both in-memory and post-restart)
    for (let i = 1; i <= 20; i += 1) {
      hubAny.pauseAfterUnknownWrite({
        provider: 'ibkr',
        accountId: 'U1088421',
        symbol: `SYM${i}`,
        side: 'BUY',
        action: 'BUY'
      })
    }
    const all20 = hub.getBrokerLiveConfig().pendingOrderChecks ?? []
    expect(all20).toHaveLength(20)

    const restartedHub = makeHub()
    expect(restartedHub.getBrokerLiveConfig().pendingOrderChecks).toHaveLength(20)

    // (c) Rejects 'all' and unknown IDs
    expect(() =>
      hub.setReadOnlyLock({ readOnlyLock: true, acknowledgePendingCheckId: 'all' })
    ).toThrow()
    expect(() =>
      hub.setReadOnlyLock({ readOnlyLock: true, acknowledgePendingCheckId: 'non-existent-id' })
    ).toThrow()

    // (d) Consecutive persistence failure during acknowledge MUST NOT clear in-memory checks or unlock
    const targetId = all20[0].id
    hubAny.writePersistedConfig = () => {
      throw new Error('EIO write failure')
    }
    expect(() =>
      hub.setReadOnlyLock({ readOnlyLock: true, acknowledgePendingCheckId: targetId })
    ).toThrow()
    expect(hub.getBrokerLiveConfig().pendingOrderChecks).toHaveLength(20)
    expect(hub.getReadOnlyLock()).toBe(true)
    hubAny.writePersistedConfig = origWrite
  })

  it('8. [P1] enforces server-side privacyBlur guard on pending check acknowledge and blocks APP_UPDATE_SETTINGS unlock even with Beta ON', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-r2-ipc-guard-'))
    const paths = resolveStoragePaths(root)
    ensureStorageDirectories(paths)
    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
    const fakeMainFrame = { id: 1, url: 'http://localhost:5173/' }
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => fakeMainFrame as unknown as Electron.WebFrameMain,
      isPackaged: false,
      devOrigin: 'http://localhost:5173',
      packagedRendererRoot: null,
      initialPrivacyBlur: true
    })
    const writeGateBridge = createGuardWriteGateBridge(guard)
    const profileManager = new ProfileManager(paths, writeGateBridge)
    const opened = profileManager.openProfile('real')
    guard.setDbHealth(opened.health.state)

    const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
    const ipcMain = {
      handle: (channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, listener)
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel)
      }
    }
    const runtime: RegisteredIpcRuntime = registerIpcHandlers({
      ipcMain,
      appVersion: '1.1.0',
      guard,
      profileManager,
      writeGateBridge,
      storagePaths: paths,
      quoteService: {} as never,
      quoteSessionClient: {
        isProxyReady: () => true,
        applyProxyConfig: async () => undefined
      } as never,
      notifier: { notify: () => {} } as never,
      broadcaster: createWindowEventBroadcaster(() => ({
        isDestroyed: () => false,
        send: () => undefined
      })),
      dialogs: {} as never,
      windowControls: {} as never,
      openPathInOsExplorer: async () => ''
    })
    cleanupFns.push(() => {
      runtime.dispose()
      profileManager.close()
      fs.rmSync(root, { recursive: true, force: true })
    })

    const event = { senderFrame: fakeMainFrame } as unknown as IpcEventLike
    const brokerLockHandler = handlers.get(GILDSTEP_MARKET_CHANNELS.BROKER_LIVE_SET_READ_ONLY_LOCK)!
    const settingsUpdateHandler = handlers.get(IPC_CHANNELS.APP_UPDATE_SETTINGS)!

    // Enable Beta explicitly via dedicated broker lock IPC
    const betaRes = (await brokerLockHandler(event, {
      readOnlyLock: true,
      liveTradingBetaEnabled: true
    })) as { ok: boolean }
    expect(betaRes.ok).toBe(true)

    // APP_UPDATE_SETTINGS({ brokerReadOnlyLock: false }) MUST STILL be rejected even when Beta is ON!
    const unlockViaSettings = (await settingsUpdateHandler(event, {
      brokerReadOnlyLock: false
    })) as { ok: boolean; error?: string }
    expect(unlockViaSettings.ok).toBe(false)
    expect(unlockViaSettings.error).toBe('VALIDATION_ERROR')

    // Server-side privacyBlur guard MUST reject acknowledgePendingCheckId when privacyBlur is active
    const ackWhileBlurred = (await brokerLockHandler(event, {
      readOnlyLock: true,
      acknowledgePendingCheckId: 'chk-123'
    })) as { ok: boolean; error?: string }
    expect(ackWhileBlurred.ok).toBe(false)
    expect(ackWhileBlurred.error).toBe('VALIDATION_ERROR')

    // Reject 'all' at Zod schema boundary too
    const ackAll = (await brokerLockHandler(event, {
      readOnlyLock: true,
      acknowledgePendingCheckId: 'all'
    })) as { ok: boolean }
    expect(ackAll.ok).toBe(false)
  })

  it('9. [P1/P2] enforces WebDAV reauth_required without binding key, passive server ACK per-peer rows, deliveryScope-bound Retry, blank Drive token guard, and atomic Drive connect error scope', async () => {
    const { root, paths, runtime } = createSyncHarness()
    const bundle = runtime.getBundle()!

    // (a) Legacy WebDAV password on disk WITHOUT webdavCredentialBindingKey -> reauth_required, NOT registered, NOT retryable
    fs.writeFileSync(
      path.join(paths.securityDir, 'sync-webdav.bin'),
      Buffer.from('dpapi:legacy-pass', 'utf8').toString('base64'),
      'utf8'
    )
    await runtime.updateLegacySettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://legacy-dav.example.com/dav',
      webdavUsername: 'bob',
      webdavRemoteDir: 'Gildstep-Sync'
    })
    const legacyV1 = runtime.getSyncV1Status()
    const webdavDest = legacyV1.destinations.find((d) => d.transportId === 'webdav')
    expect(webdavDest).toBeDefined()
    expect(webdavDest?.status).toBe('reauth_required')
    expect(webdavDest?.canRetry).toBe(false)
    const legacyStatus = runtime.getLegacyStatus()
    expect(legacyStatus.settings.webdavPasswordCredentialState).toBe('reauth_required')
    expect(legacyStatus.remoteStatus).not.toBe('in_sync')

    // (b) deliveryScope-bound Retry rejects stale scope mismatch
    const dirA = path.join(root, 'scope-dir-a')
    fs.mkdirSync(dirA, { recursive: true })
    await runtime.updateLegacySettings({
      mode: 'folder',
      folderPath: dirA,
      webdavUrl: '',
      clearWebdavPassword: true
    })
    await expect(
      runtime.syncNow('folder_saf', 'stale-different-folder-scope')
    ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' })

    // (c) Passive SyncHttpServer ACK persists per-peer progress -> getSyncV1Status() exposes active trusted peer row with canRetry=false
    const peerDeviceId = 'android-peer-01'
    bundle.deviceRegistry.registerTrustedDevice({
      deviceId: peerDeviceId,
      ledgerId: bundle.identity.ledgerId,
      displayName: 'Pixel 9 Pro',
      platform: 'android',
      ed25519PublicKeyB64: Buffer.alloc(32, 7).toString('base64'),
      x25519PublicKeyB64: Buffer.alloc(32, 8).toString('base64'),
      currentActorEpoch: 1,
      minKeyEpoch: 1,
      maxKeyEpoch: 1,
      status: 'active',
      pairedAt: '2026-12-20T10:00:00.000Z',
      lastSeenAt: '2026-12-20T11:00:00.000Z',
      revokedAt: null,
      revocationOpId: null,
      revocationSignatureB64: null
    })
    bundle.outboxWriter.emitOperation({
      opType: 'account.create',
      entityType: 'account',
      entityId: 'acc-peer-sync-1',
      businessDate: '2026-12-20',
      payload: { name: 'Peer Ack Test', currency: 'USD' }
    })
    const localVec = bundle.operationStore.getVersionVector()
    const peerScope =
      'sync.delivery.' +
      (await import('node:crypto'))
        .createHash('sha256')
        .update(JSON.stringify([bundle.identity.ledgerId, 'lan', `peer:${peerDeviceId}`]))
        .digest('hex')
    bundle.operationStore.recordDeliveryVector(peerScope, localVec, '2026-12-20T11:30:00.000Z')

    const statusWithPeer = runtime.getSyncV1Status()
    const peerRow = statusWithPeer.destinations.find((d) => d.id === `peer:lan:${peerDeviceId}`)
    expect(peerRow).toBeDefined()
    expect(peerRow?.label).toBe('Pixel 9 Pro (LAN)')
    expect(peerRow?.lastSyncedAt).toBe('2026-12-20T11:30:00.000Z')
    expect(peerRow?.pendingUploadCount).toBe(0)
    expect(peerRow?.status).toBe('synced')
    expect(peerRow?.canRetry).toBe(false)

    // (d) GoogleDriveTransport: root resolves OK then subfolder fails -> vaultFolderId NOT prematurely published & error lands on same scope getStatus() reads!
    let driveCallCount = 0
    const failingDriveTransport = new GoogleDriveTransport({
      oauth: {
        getValidAccessToken: async () => 'valid-token-123'
      } as never,
      ledgerId: bundle.identity.ledgerId,
      accountBindingKey: 'acct-hash-1',
      fetchFn: async () => {
        driveCallCount += 1
        if (driveCallCount === 1) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ files: [{ id: 'root-folder-1', name: 'vault' }] })
          } as unknown as Response
        }
        return {
          ok: false,
          status: 503,
          text: async () => 'service unavailable'
        } as unknown as Response
      }
    })
    const scopeBeforeFail = failingDriveTransport.deliveryScope
    expect(scopeBeforeFail).toContain('acct-hash-1')
    bundle.coordinator.registerTransport(failingDriveTransport)
    await expect(bundle.coordinator.syncNow('google_drive')).rejects.toThrow()
    // Root folder ID must NOT have been published after subfolder failure, so scope stayed consistent!
    expect(failingDriveTransport.deliveryScope).toBe(scopeBeforeFail)
    const driveStatusAfterFail = bundle.coordinator
      .getStatus()
      .destinations.find((d) => d.transportId === 'google_drive')
    expect(driveStatusAfterFail?.status).toBe('error')
    expect(driveStatusAfterFail?.lastError).toBeTruthy()
  })

  it('10. [P1] keeps readOnlyLock=true & pending check intact when marker cleanup fails after accepted broker order or IBKR reply (never falls into trade-failure catch)', async () => {
    const securityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-r3-cleanup-'))
    const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) })
    let mode: 'direct_submit' | 'reply_challenge' = 'direct_submit'
    let replyCalls = 0
    const sync = new BrokerSyncService({ securityDir })
    const hub = new BrokerLiveHubService({
      securityDir,
      brokerSyncService: sync,
      ibkrTransportImpl: async (req) => {
        if (req.url.endsWith('/portfolio/accounts')) return ok([{ id: 'U1088421' }])
        if (req.url.includes('/secdef/search')) {
          return ok([{ conid: 42, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
        }
        if (req.url.includes('/orders/whatif')) return ok({ amount: { amount: '100 USD' } })
        if (req.url.endsWith('/summary')) return ok({ netliquidation: { amount: 2000, currency: 'USD' } })
        if (req.url.includes('/iserver/reply/')) {
          replyCalls += 1
          return ok([{ order_id: '999', order_status: 'Submitted' }])
        }
        if (req.method !== 'GET' && !req.url.endsWith('/iserver/account')) {
          if (mode === 'reply_challenge') {
            return ok([{ id: 'rpl-1', message: ['Confirm order warning'] }])
          }
          return ok([{ order_id: '555', order_status: 'Submitted' }])
        }
        return ok([])
      }
    })
    cleanupFns.push(() => {
      hub.dispose()
      sync.dispose()
      fs.rmSync(securityDir, { recursive: true, force: true })
    })

    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // (a) Normal order path: pre-send marker succeeds, broker accepts order, then cleanup persistence fails!
    await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U1088421',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 1,
      orderType: 'LMT',
      limitPrice: 100,
      conid: '42'
    })
    const appr1 = hub.listPendingTradeApprovals()[0]
    const hubAny = hub as unknown as {
      writePersistedConfig: (...args: unknown[]) => void
    }
    const origWrite = hubAny.writePersistedConfig.bind(hub)
    let writesRemainingBeforeFail = 1 // Allow pre-send marker write, fail cleanup write!
    hubAny.writePersistedConfig = (...args: unknown[]) => {
      if (writesRemainingBeforeFail > 0) {
        writesRemainingBeforeFail -= 1
        return origWrite(...args)
      }
      throw new Error('EIO cleanup write failed')
    }
    const res1 = await hub.resolveLiveTradeApproval({
      approvalId: appr1.approvalId,
      nonce: appr1.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(res1.status).toBe('unverified_reconcile_required')
    expect(res1.brokerOrderId).toBe('555')
    expect(hub.getReadOnlyLock()).toBe(true)
    expect(hub.getBrokerLiveConfig().pendingOrderChecks?.length).toBeGreaterThanOrEqual(1)

    // Restore disk writes, acknowledge check, and re-unlock for IBKR reply path test
    hubAny.writePersistedConfig = origWrite
    for (const chk of hub.getBrokerLiveConfig().pendingOrderChecks ?? []) {
      hub.setReadOnlyLock({ readOnlyLock: true, acknowledgePendingCheckId: chk.id })
    }
    hub.setReadOnlyLock({ readOnlyLock: false })

    // (b) IBKR reply path: challenge succeeds, reply pre-send marker succeeds, broker accepts reply, then cleanup fails!
    mode = 'reply_challenge'
    await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U1088421',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 1,
      orderType: 'LMT',
      limitPrice: 100,
      conid: '42'
    })
    const appr2 = hub.listPendingTradeApprovals()[0]
    const step1 = await hub.resolveLiveTradeApproval({
      approvalId: appr2.approvalId,
      nonce: appr2.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(step1.status).toBe('confirmation_required')
    const challenge = hub.listPendingIbkrReplies()[0]

    writesRemainingBeforeFail = 1 // Allow reply pre-send marker, fail post-accept cleanup!
    hubAny.writePersistedConfig = (...args: unknown[]) => {
      if (writesRemainingBeforeFail > 0) {
        writesRemainingBeforeFail -= 1
        return origWrite(...args)
      }
      throw new Error('EIO reply cleanup write failed')
    }
    const replyRes = await hub.resolveIbkrOrderReply({
      approvalId: challenge.approvalId,
      replyId: challenge.replyId,
      nonce: challenge.nonce,
      decision: 'confirm',
      humanConfirmedCheckbox: true
    })
    expect(replyCalls).toBe(1)
    expect(replyRes.status).toBe('unverified_reconcile_required')
    expect(replyRes.brokerOrderId).toBe('999')
    expect(hub.getReadOnlyLock()).toBe(true)
    expect(hub.getBrokerLiveConfig().pendingOrderChecks?.length).toBeGreaterThanOrEqual(1)
    hubAny.writePersistedConfig = origWrite
  })

  it('11. [P1] blocks acknowledging or unlocking while an in-flight pre-send marker is active, and allows acknowledging persisted crash-recovery markers after restart', async () => {
    const securityDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lab11-r3-inflight-'))
    const ok = (body: unknown) => ({ ok: true, status: 200, text: JSON.stringify(body) })
    let releaseOrder!: () => void
    const waitingOrder = new Promise<void>((res) => {
      releaseOrder = res
    })
    const sync = new BrokerSyncService({ securityDir })
    const hub = new BrokerLiveHubService({
      securityDir,
      brokerSyncService: sync,
      ibkrTransportImpl: async (req) => {
        if (req.url.endsWith('/portfolio/accounts')) return ok([{ id: 'U1088421' }])
        if (req.url.includes('/secdef/search')) {
          return ok([{ conid: 42, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
        }
        if (req.url.includes('/orders/whatif')) return ok({ amount: { amount: '100 USD' } })
        if (req.url.endsWith('/summary')) return ok({ netliquidation: { amount: 2000, currency: 'USD' } })
        if (req.method !== 'GET' && !req.url.endsWith('/iserver/account')) {
          await waitingOrder
          return ok([{ order_id: 'ORD-888', order_status: 'Submitted' }])
        }
        return ok([])
      }
    })
    cleanupFns.push(() => {
      hub.dispose()
      sync.dispose()
      fs.rmSync(securityDir, { recursive: true, force: true })
    })

    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U1088421',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 1,
      orderType: 'LMT',
      limitPrice: 100,
      conid: '42'
    })
    const appr = hub.listPendingTradeApprovals()[0]

    // Start order mutation and pause while HTTP is in flight
    const inFlightPromise = hub.resolveLiveTradeApproval({
      approvalId: appr.approvalId,
      nonce: appr.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    await Promise.resolve()

    const checksDuringFlight = hub.getBrokerLiveConfig().pendingOrderChecks ?? []
    expect(checksDuringFlight).toHaveLength(1)
    expect(checksDuringFlight[0].inFlight).toBe(true)

    // Both acknowledging the active in-flight marker AND unlocking MUST be rejected!
    expect(() =>
      hub.setReadOnlyLock({
        readOnlyLock: true,
        acknowledgePendingCheckId: checksDuringFlight[0].id
      })
    ).toThrow()
    expect(() => hub.setReadOnlyLock({ readOnlyLock: false })).toThrow()

    // Simulate crash/restart reading the same persisted config while marker was on disk:
    const syncRestart = new BrokerSyncService({ securityDir })
    const restartedHub = new BrokerLiveHubService({
      securityDir,
      brokerSyncService: syncRestart,
      ibkrTransportImpl: async () => ok([])
    })
    cleanupFns.push(() => {
      restartedHub.dispose()
      syncRestart.dispose()
    })
    const crashChecks = restartedHub.getBrokerLiveConfig().pendingOrderChecks ?? []
    expect(crashChecks).toHaveLength(1)
    expect(crashChecks[0].inFlight).toBe(false)
    expect(restartedHub.getReadOnlyLock()).toBe(true)
    // After restart, persisted crash-recovery check CAN be acknowledged!
    const afterAck = restartedHub.setReadOnlyLock({
      readOnlyLock: true,
      acknowledgePendingCheckId: crashChecks[0].id
    })
    expect(afterAck.pendingOrderChecks).toEqual([])

    // Release the original in-flight HTTP promise cleanly
    releaseOrder()
    await inFlightPromise
  })

  it('12. [P1] enforces atomic WebDAV credential+binding payload & re-checks expectedDeliveryScope inside SyncCoordinator mutex on queued target switch', async () => {
    const { root, paths, runtime } = createSyncHarness()
    const bundle = runtime.getBundle()!

    // (a) Interrupted-save recovery: atomic credential file written for Server B while config still points to Server A -> MUST fail closed to reauth_required!
    await runtime.updateLegacySettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://server-a.example.com/dav',
      webdavUsername: 'alice',
      webdavPassword: 'password-for-a',
      webdavRemoteDir: 'VaultA'
    })
    expect(bundle.coordinator.getRegisteredTransport('webdav')).not.toBeNull()

    // Overwrite config file back to a different remoteDir (simulating interrupted multi-file save)
    const cfgPath = path.join(paths.securityDir, 'sync-v1-config.json')
    const cfgRaw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
    cfgRaw.webdavRemoteDir = 'VaultB'
    fs.writeFileSync(cfgPath, JSON.stringify(cfgRaw, null, 2), 'utf8')
    // Reload runtime from disk
    const runtime2 = new DesktopSyncRuntime({
      securityDir: paths.securityDir,
      storagePaths: paths,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (plain) => Buffer.from(`dpapi:${plain}`, 'utf-8'),
        decryptString: (buf) => buf.toString('utf-8').replace(/^dpapi:/, '')
      },
      getEngine: () => bundle.deviceRegistry['engine' as never],
      isLocked: () => false,
      isDbReadOnly: () => false
    })
    const statusReloaded = runtime2.getSyncV1Status()
    const webdavRow = statusReloaded.destinations.find((d) => d.transportId === 'webdav')
    expect(webdavRow?.status).toBe('reauth_required')
    expect(webdavRow?.canRetry).toBe(false)

    // (b) Queued-sync target switch inside SyncCoordinator mutex:
    // Sync #1 holds mutex; Sync #2 is queued for scope 'dir-a'; while queued, transport swaps to 'dir-b' -> Sync #2 MUST reject with POLICY_VIOLATION and never touch 'dir-b'!
    let releaseFirstSync!: () => void
    const holdFirstSync = new Promise<void>((res) => {
      releaseFirstSync = res
    })
    let dirBTouched = false
    const slowTransportA: DirectBidirectionalSyncTransport = {
      id: 'tailscale',
      policy: 'TailscalePolicy',
      deliveryScope: 'https://peer-a.ts.net|KEY_A',
      capabilities: {
        supportsIncrementalChangeFeed: false,
        supportsResumableUpload: false,
        supportsDirectBidirectionalHttp: true,
        supportsConditionalWrite: false,
        maxBatchBytes: 256 * 1024
      },
      connect: async () => {},
      disconnect: async () => {},
      discoverChanges: async () => ({ refs: [], nextChangeToken: null, fullRescanPerformed: true }),
      download: async () => [],
      upload: async () => [],
      publishProgress: async () => {},
      runDirectBidirectionalSync: async () => {
        await holdFirstSync
        return {
          transportId: 'tailscale',
          uploadedOps: 0,
          downloadedOps: 0,
          appliedOps: 0,
          pendingOps: 0,
          quarantinedConflicts: 0,
          activeKeyEpoch: 1,
          completedAtUtc: '2026-12-20T12:00:00.000Z'
        }
      }
    }
    const transportB: DirectBidirectionalSyncTransport = {
      ...slowTransportA,
      deliveryScope: 'https://peer-b.ts.net|KEY_B',
      runDirectBidirectionalSync: async () => {
        dirBTouched = true
        return {
          transportId: 'tailscale',
          uploadedOps: 0,
          downloadedOps: 0,
          appliedOps: 0,
          pendingOps: 0,
          quarantinedConflicts: 0,
          activeKeyEpoch: 1,
          completedAtUtc: '2026-12-20T12:01:00.000Z'
        }
      }
    }

    bundle.coordinator.registerTransport(slowTransportA)
    const firstRun = bundle.coordinator.syncNow('tailscale', {
      expectedLedgerId: bundle.identity.ledgerId,
      expectedDeliveryScope: 'https://peer-a.ts.net|KEY_A'
    })
    // Allow firstRun to enter SyncCoordinator mutex and park inside slowTransportA
    await new Promise((r) => setTimeout(r, 15))

    // Queue second sync expecting Peer A while first sync holds the mutex; attach catch before releasing
    const queuedResultPromise = bundle.coordinator
      .syncNow('tailscale', {
        expectedLedgerId: bundle.identity.ledgerId,
        expectedDeliveryScope: 'https://peer-a.ts.net|KEY_A'
      })
      .then(
        () => ({ ok: true as const }),
        (err: unknown) => ({ ok: false as const, err })
      )
    // Swap transport to Peer B while queuedRun is still waiting on the mutex
    bundle.coordinator.registerTransport(transportB)
    releaseFirstSync()

    await firstRun
    const queuedRes = await queuedResultPromise
    expect(queuedRes.ok).toBe(false)
    if (!queuedRes.ok) {
      expect(queuedRes.err).toMatchObject({ code: 'POLICY_VIOLATION' })
    }
    expect(dirBTouched).toBe(false)
    void root
  })
})
