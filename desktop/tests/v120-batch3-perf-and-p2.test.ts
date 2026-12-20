import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { META_KEYS } from '../src/main/db/schema'
import {
  ProfileManager,
  ensureStorageDirectories,
  resolveStoragePaths
} from '../src/main/db/profiles'
import {
  GSBACKUP_HKDF_INFO,
  GSBACKUP_SCRYPT_N,
  decryptEncryptedBackupToFile,
  exportEncryptedBackup,
  parseEncryptedBackupHeader,
  verifyCandidateDatabase
} from '../src/main/db/backup'
import { PortfolioRepository } from '../src/main/db/repositories/portfolioRepo'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import { SecurityGuard } from '../src/main/security/guard'
import { createGuardWriteGateBridge } from '../src/main/ipc/registerIpc'
import { DesktopSyncRuntime } from '../src/main/ipc/syncRuntimeBridge'
import {
  SyncHttpServer,
  TailscaleTransport,
  WebDavTransport,
  computeWebDavCredentialBindingKey,
  computeWebDavDeliveryScope,
  createGildstepSyncEngine
} from '../src/main/services/sync'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../src/shared/engine/money'

const cleanupFns: Array<() => void | Promise<void>> = []

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()!()
  }
})

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

function derivePortableTestKey(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLen: number }
): Buffer {
  const normalized = Buffer.from(passphrase.normalize('NFC'), 'utf8')
  const kdfKey = crypto.scryptSync(normalized, salt, params.keyLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * 1024 * 1024
  })
  try {
    return Buffer.from(
      crypto.hkdfSync(
        'sha256',
        kdfKey,
        salt,
        Buffer.from(GSBACKUP_HKDF_INFO, 'utf8'),
        params.keyLen
      )
    )
  } finally {
    kdfKey.fill(0)
  }
}

function makeMemoryDevice(name: string, platform: 'windows' | 'android', ledgerId?: string) {
  const engine = new SqliteEngine(':memory:')
  cleanupFns.push(() => engine.close())
  initializeFreshDatabase(engine, { profile: 'real' })
  if (ledgerId) {
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      META_KEYS.LEDGER_ID,
      JSON.stringify(ledgerId),
      new Date().toISOString()
    )
  }
  const bundle = createGildstepSyncEngine({ engine, displayName: name, platform })
  return { engine, bundle }
}

function createRuntimeHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-b3-sync-'))
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () =>
      ({ id: 1, url: 'http://localhost:5173/' }) as unknown as Electron.WebFrameMain,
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
  cleanupFns.push(async () => {
    await runtime.dispose()
    profileManager.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, paths, profileManager, runtime }
}

describe('Desktop Batch 3: Deferred P2 #1-#7, Zero-Clone ReadCache, Streaming .gsbackup & PRAGMA optimize', () => {
  it('P2 #1 & #2: clamps passive direct ACK appliedVector against local max and updates sync_outbox pending tracking without clobbering other destinations', async () => {
    const desktop = makeMemoryDevice('Desktop-B3', 'windows')
    const android = makeMemoryDevice('Android-B3', 'android')
    desktop.bundle.deviceRegistry.configureRecoveryPassphraseAdminRoot('Gildstep-B3-Test-Pass!')

    const server = new SyncHttpServer({
      policy: 'TailscalePolicy',
      transportId: 'tailscale',
      getLocalIdentity: () => desktop.bundle.identity,
      deviceRegistry: desktop.bundle.deviceRegistry,
      operationStore: desktop.bundle.operationStore,
      mergeEngine: desktop.bundle.mergeEngine,
      checkpointService: desktop.bundle.checkpointService,
      keyManager: desktop.bundle.keyManager,
      isLocked: () => false
    })
    cleanupFns.push(() => server.stop())

    const bound = await server.start({
      bindHost: '127.0.0.1',
      port: 0,
      bindValidation: { mode: 'serve_loopback' }
    })
    const baseUrl = `http://${bound.host}:${bound.port}`

    // Pair Android with Desktop via QR + SAS
    const qr = server.createPairingSession({ candidateAddresses: [baseUrl] })
    const pairingClient = new TailscaleTransport({ baseUrl, allowServeLoopback: true })
    const pairInit = await pairingClient.initiatePairing(qr, android.bundle.identity)
    server.confirmPairingSas(qr.randomPairingSessionId, pairInit.sasCode)
    const pairDone = await pairingClient.completePairingAfterSasConfirm({
      qr,
      localIdentity: android.bundle.identity,
      ephemeralPublicKeyRaw: pairInit.ephemeralPublicKeyRaw,
      sessionKey: pairInit.sessionKey,
      serverEd25519PubRaw: pairInit.serverEd25519PubRaw
    })
    await pairingClient.disconnect()

    // Adopt paired ledger identity on Android
    android.bundle.identity.ledgerId = pairDone.bootstrap.ledgerId

    // Emit 2 local operations on Desktop into ledger_operations + sync_outbox
    const ledgerId = desktop.bundle.identity.ledgerId
    const actorId = desktop.bundle.identity.deviceId
    const actorEpoch = desktop.bundle.identity.actorEpoch
    const actorKey = `${actorId}:${actorEpoch}`

    for (let seq = 1; seq <= 2; seq += 1) {
      desktop.bundle.operationStore.createSignedLocalOperation({
        ledgerId,
        actorId,
        actorEpoch,
        ed25519PrivateKeyRaw: desktop.bundle.identity.keys.ed25519PrivateKeyRaw,
        keyManager: desktop.bundle.keyManager,
        opType: 'DEPOSIT',
        entityType: 'ledger_event',
        entityId: `desk-dep-${seq}`,
        businessDate: '2026-12-20',
        payload: { accountId: `acc-${seq}`, grossAmount: `${seq * 1000}.00`, currency: 'CNY' }
      })
    }

    expect(desktop.bundle.operationStore.countPendingOutbox()).toBe(2)
    expect(desktop.bundle.operationStore.listUndelivered('webdav:other-scope', ledgerId).length).toBe(2)

    // Open authenticated permanent session and send a direct ACK claiming:
    // - ahead-of-local seq (999) for Desktop's actor (local max is 2 -> MUST clamp to 2!)
    // - unknown actor ('unknown-actor:1' -> MUST be rejected/ignored!)
    // - non-positive seq (0 -> MUST be rejected/ignored!)
    const dailyClient = new TailscaleTransport({
      baseUrl,
      peerServerEd25519PublicKeyB64: pairDone.bootstrap.serverDevice.ed25519PublicKeyB64,
      allowServeLoopback: true
    })
    await dailyClient.connect()
    await dailyClient.openPermanentSession(android.bundle.identity)
    const ackRes = await dailyClient.postAuthenticated('/v1/sync/ack', {
      protocolVersion: 1,
      ledgerId,
      appliedVector: {
        [actorKey]: 999,
        'unknown-actor:1': 50,
        'bad-zero:1': 0
      },
      acknowledgedCheckpointId: null
    })
    expect(ackRes.ok).toBe(true)
    await dailyClient.disconnect()

    // #1: Peer delivery watermark in local_preferences MUST be clamped to localMax (2) and omit unknown/zero entries
    const peerScope =
      'sync.delivery.' +
      crypto
        .createHash('sha256')
        .update(JSON.stringify([ledgerId, 'tailscale', `peer:${android.bundle.identity.deviceId}`]))
        .digest('hex')
    const rawWatermark = desktop.engine.get<{ value_json: string }>(
      'SELECT value_json FROM local_preferences WHERE key = ?',
      peerScope
    )
    expect(rawWatermark).toBeDefined()
    const storedWatermark = JSON.parse(rawWatermark!.value_json) as Record<string, number>
    expect(storedWatermark).toEqual({ [actorKey]: 2 })
    expect(storedWatermark['unknown-actor:1']).toBeUndefined()
    expect(storedWatermark['bad-zero:1']).toBeUndefined()

    // Cursor acknowledgedSeq MUST also be clamped to 2 (not 999)
    const cursor = desktop.bundle.operationStore.getCursor('tailscale', actorId, actorEpoch)
    expect(cursor?.acknowledgedSeq).toBe(2)

    // #2: sync_outbox pending count drops to 0 because sequences <= 2 were acknowledged
    expect(desktop.bundle.operationStore.countPendingOutbox()).toBe(0)
    // Other destinations still see all 2 undelivered operations independently!
    expect(desktop.bundle.operationStore.listUndelivered('webdav:other-scope', ledgerId).length).toBe(2)
  })

  it('P2 #4: hashes long non-ASCII Chinese WebDAV folder paths into a fixed 71-char ASCII deliveryScope within max(512)', () => {
    const longChineseSegment = '家庭资产账本自动同步备份目录_测试超长中文路径_'.repeat(12)
    const urlA = `https://dav.example.com/remote.php/dav/files/alice/${longChineseSegment}`
    const urlB = `https://dav.example.com/remote.php/dav/files/alice/${longChineseSegment}2`

    const transportA = new WebDavTransport({
      ledgerId: 'ledger-test-1',
      baseUrl: urlA,
      username: 'alice@example.com',
      password: 'secret-password'
    })
    const transportB = new WebDavTransport({
      ledgerId: 'ledger-test-1',
      baseUrl: urlB,
      username: 'alice@example.com',
      password: 'secret-password'
    })

    const rawBindingKey = computeWebDavCredentialBindingKey(urlA, 'alice@example.com')
    // Percent-encoded raw binding key far exceeds the 512-char IPC schema cap
    expect(rawBindingKey.length).toBeGreaterThan(512)

    // Deterministic fixed-length SHA-256 scope (`webdav:` + 64 hex chars = 71 chars)
    expect(transportA.deliveryScope).toBe(computeWebDavDeliveryScope(rawBindingKey))
    expect(transportA.deliveryScope).toMatch(/^webdav:[0-9a-f]{64}$/)
    expect(transportA.deliveryScope.length).toBe(71)
    expect(transportA.deliveryScope.length).toBeLessThanOrEqual(512)
    expect(transportA.deliveryScope).not.toBe(transportB.deliveryScope)
  })

  it('P2 #5: clears stale WebDAV error status when WebDAV password is cleared or target endpoint changes', async () => {
    const { profileManager, runtime } = createRuntimeHarness()
    const engine = profileManager.getCurrentEngine()!

    // Configure initial WebDAV endpoint + saved password
    runtime.updateLegacySettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav-old.example.com/gildstep',
      webdavUsername: 'alice',
      webdavRemoteDir: 'Gildstep-Sync',
      webdavPassword: 'initial-password-123'
    })

    // Seed a stale error on the WebDAV destination metadata row in local_preferences
    const initialStatus = runtime.getSyncV1Status()
    const webdavDest = initialStatus.destinations.find((d) => d.transportId === 'webdav')
    expect(webdavDest).toBeDefined()
    const ledgerId = runtime.getBundle()!.identity.ledgerId
    const staleMetaHash = crypto
      .createHash('sha256')
      .update(JSON.stringify([ledgerId, 'webdav', webdavDest!.deliveryScope]))
      .digest('hex')
    const staleMetaKey = `sync.dest.meta.${staleMetaHash}`
    engine.run(
      `INSERT OR REPLACE INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)`,
      staleMetaKey,
      JSON.stringify({ lastSuccessfulSyncAt: null, lastError: 'HTTP 401 Unauthorized (stale)' }),
      new Date().toISOString()
    )
    expect(
      runtime.getSyncV1Status().destinations.find((d) => d.transportId === 'webdav')?.lastError
    ).toBe('HTTP 401 Unauthorized (stale)')

    // 1. Clearing WebDAV password MUST clear stale WebDAV destination error metadata
    runtime.updateLegacySettings({ clearWebdavPassword: true })
    const afterClear = runtime.getSyncV1Status()
    const staleRowAfterClear = engine.get<{ value_json: string }>(
      `SELECT value_json FROM local_preferences WHERE key = ?`,
      staleMetaKey
    )
    expect(staleRowAfterClear).toBeUndefined()
    // Without password, stale HTTP 401 error text MUST be gone!
    const reauthRow = afterClear.destinations.find((d) => d.transportId === 'webdav')
    expect(reauthRow?.lastError ?? null).toBeNull()

    // 2. Re-set password, seed stale error again, then change target endpoint URL -> MUST clear stale error!
    runtime.updateLegacySettings({ webdavPassword: 'second-password-456' })
    engine.run(
      `INSERT OR REPLACE INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)`,
      staleMetaKey,
      JSON.stringify({ lastSuccessfulSyncAt: null, lastError: 'Old endpoint timeout error' }),
      new Date().toISOString()
    )
    runtime.updateLegacySettings({
      webdavUrl: 'https://dav-new.example.com/gildstep',
      webdavPassword: 'third-password-789'
    })
    const afterUrlChange = runtime.getSyncV1Status()
    const newWebdavDest = afterUrlChange.destinations.find((d) => d.transportId === 'webdav')
    expect(newWebdavDest?.lastError ?? null).toBeNull()
    expect(
      engine.get<{ value_json: string }>(
        `SELECT value_json FROM local_preferences WHERE key = ?`,
        staleMetaKey
      )
    ).toBeUndefined()
  })

  it('P2 #7: joins latest price_observations onto quotes_cache so priceType and isStale reflect observed freshness & manual fallback', () => {
    const engine = new SqliteEngine(':memory:')
    cleanupFns.push(() => engine.close())
    initializeFreshDatabase(engine, { profile: 'real' })

    const now = new Date('2026-12-20T08:00:00.000Z')
    const portfolio = new PortfolioRepository(engine, { nowProvider: () => now })

    const acc = portfolio.upsertAccount({
      name: 'Broker A',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: portfolio.listGroups()[0]!.id
    })
    const stock = portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id
    })
    const fund = portfolio.upsertAsset({
      symbol: '110022',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: 'Consumer Fund',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id
    })
    const staleStock = portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id
    })

    // Record positions so listPositions() exposes quote freshness metadata too
    portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      accountId: acc.id,
      assetId: stock.id,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(1500),
      grossAmountMinor: toMinorUnits(15000, 'CNY'),
      currency: 'CNY',
      linkCashAccount: false
    })
    portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      accountId: acc.id,
      assetId: fund.id,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      currency: 'CNY',
      linkCashAccount: false
    })
    portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      accountId: acc.id,
      assetId: staleStock.id,
      quantityScaled: toScaledQty(5),
      unitPriceScaled: toScaledPrice(200),
      grossAmountMinor: toMinorUnits(1000, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })

    // Save quotes with distinct priceType & freshness:
    // - stock: fresh 'close' observation
    // - fund: 'official_nav' explicitly flagged isStale: true
    // - staleStock: 'spot' observed 12 days ago (>7d stale threshold!)
    portfolio.saveQuotesBatch([
      {
        assetId: stock.id,
        officialPriceScaled: toScaledPrice(1600),
        prevCloseScaled: toScaledPrice(1580),
        changeBps: 126,
        currency: 'CNY',
        priceUnit: 'share',
        priceType: 'close',
        isStale: false,
        quoteAt: '2026-12-19T15:00:00.000Z',
        navDate: null,
        fetchedAt: '2026-12-19T15:05:00.000Z',
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: fund.id,
        officialPriceScaled: toScaledPrice(2.15),
        prevCloseScaled: toScaledPrice(2.12),
        changeBps: 141,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        priceType: 'official_nav',
        isStale: true,
        quoteAt: '2026-12-18T16:00:00.000Z',
        navDate: '2026-12-18',
        fetchedAt: '2026-12-19T02:00:00.000Z',
        source: 'tiantian',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: staleStock.id,
        officialPriceScaled: toScaledPrice(210),
        prevCloseScaled: toScaledPrice(208),
        changeBps: 96,
        currency: 'USD',
        priceUnit: 'share',
        priceType: 'spot',
        isStale: false,
        quoteAt: '2026-12-05T21:00:00.000Z',
        navDate: null,
        fetchedAt: '2026-12-05T21:05:00.000Z',
        source: 'yahoo',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    const quotes = new Map(portfolio.getQuotesCache().map((q) => [q.assetId, q]))
    expect(quotes.get(stock.id)?.priceType).toBe('close')
    expect(quotes.get(stock.id)?.isStale).toBe(false)
    expect(quotes.get(fund.id)?.priceType).toBe('official_nav')
    expect(quotes.get(fund.id)?.isStale).toBe(true)
    expect(quotes.get(staleStock.id)?.priceType).toBe('spot')
    expect(quotes.get(staleStock.id)?.isStale).toBe(true)

    const positions = new Map(
      portfolio.listPositions({ scope: 'net_worth' }).map((p) => [p.assetId, p])
    )
    expect(positions.get(stock.id)?.priceType).toBe('close')
    expect(positions.get(stock.id)?.isStale).toBe(false)
    expect(positions.get(fund.id)?.priceType).toBe('official_nav')
    expect(positions.get(fund.id)?.isStale).toBe(true)
    expect(positions.get(staleStock.id)?.priceType).toBe('spot')
    expect(positions.get(staleStock.id)?.isStale).toBe(true)

    // Manual override sets priceType='manual' & isStale=false; clearing it falls back to underlying 'close' observation!
    const overridden = portfolio.setManualQuoteOverride(stock.id, toScaledPrice(1700))
    expect(overridden.priceType).toBe('manual')
    expect(overridden.isStale).toBe(false)

    const cleared = portfolio.clearManualQuoteOverride(stock.id)
    expect(cleared.priceType).toBe('close')
    expect(cleared.isStale).toBe(false)
  })

  it('P2-1: ReadCache eliminates full-ledger structuredClone on cache hits while remaining mutation-safe under deepFreeze', () => {
    const engine = new SqliteEngine(':memory:')
    cleanupFns.push(() => engine.close())
    initializeFreshDatabase(engine, { profile: 'real' })
    const portfolio = new PortfolioRepository(engine, {
      nowProvider: () => new Date('2026-12-20T08:00:00.000Z')
    })

    const acc = portfolio.upsertAccount({
      name: 'Main Broker',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: portfolio.listGroups()[0]!.id
    })
    const asset = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'CSI 300 ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id
    })
    portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-10',
      accountId: acc.id,
      assetId: asset.id,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(4000, 'CNY'),
      currency: 'CNY',
      linkCashAccount: false
    })
    portfolio.saveQuotesBatch([
      {
        assetId: asset.id,
        officialPriceScaled: toScaledPrice(4.2),
        prevCloseScaled: toScaledPrice(4.15),
        changeBps: 120,
        currency: 'CNY',
        priceUnit: 'share',
        priceType: 'close',
        isStale: false,
        quoteAt: '2026-12-19T15:00:00.000Z',
        navDate: null,
        fetchedAt: '2026-12-19T15:05:00.000Z',
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // First load populates the read cache; verify identical reference is reused without structuredClone
    const loadInternal = (
      portfolio as unknown as { loadAllLedgerData: () => unknown }
    ).loadAllLedgerData.bind(portfolio)
    const snap1 = loadInternal()
    const snap2 = loadInternal()
    expect(snap2).toBe(snap1)
    expect(portfolio.getReadCacheStats().hits).toBeGreaterThanOrEqual(1)

    // Deep-freeze cached snapshot and run dashboard queries + caller mutation test + rebalance simulation
    deepFreeze(snap1)
    const overview = portfolio.getOverview({ scope: 'net_worth' })
    expect(overview.totalAssetsBaseMinor).toBeGreaterThan(0)
    const positions1 = portfolio.listPositions({ scope: 'net_worth' })
    expect(positions1.length).toBe(1)
    // External caller mutating returned ComputedPosition.asset MUST NOT throw or corrupt cache
    positions1[0].asset.name = 'CALLER_MUTATION'
    const positions2 = portfolio.listPositions({ scope: 'net_worth' })
    expect(positions2[0].asset.name).toBe('CSI 300 ETF')

    expect(portfolio.listCashBalances().length).toBeGreaterThanOrEqual(0)
    expect(portfolio.getRiskExposure({ scope: 'net_worth' }).flags.length).toBeGreaterThan(0)
    expect(portfolio.getFourBuckets().buckets.length).toBe(4)
    expect(
      portfolio.getWaterfallAndHealth({
        scope: 'investment',
        fromDate: '2026-12-01',
        toDate: '2026-12-20'
      })
    ).toBeDefined()
    expect(
      portfolio.simulateRebalance({
        groupScopeKey: 'ALL',
        mode: 'asset_class',
        fundingSource: 'external_cash',
        strategy: 'incremental_buy_only',
        deployableCashBaseMinor: toMinorUnits(1000, 'CNY'),
        targetWeightsBps: { etf: 10000 }
      })
    ).toBeDefined()

    // CSV import inside transaction also operates without mutating cached snapshot arrays
    const importRes = portfolio.commitCsvImport({
      rows: [
        {
          rowIndex: 0,
          eventType: 'OPENING_POSITION',
          eventDate: '2026-12-12',
          accountId: acc.id,
          accountName: 'Main Broker',
          institutionCode: 'broker',
          externalAccountRef: 'main-1',
          externalKey: 'ext-key-b3-1',
          symbol: '510300',
          market: 'CN_ETF',
          assetName: 'CSI 300 ETF',
          assetClass: 'etf',
          currency: 'CNY',
          quantityScaled: toScaledQty(100),
          unitPriceScaled: toScaledPrice(4.1),
          grossAmountMinor: toMinorUnits(410, 'CNY'),
          feeMinor: 0,
          taxMinor: 0,
          txFxRateMicros: 1_000_000,
          note: 'CSV batch3 test',
          contentFingerprint: 'fp-b3-csv-1',
          externalTxId: 'ext-b3-1'
        }
      ],
      linkCashAccount: false
    })
    expect(importRes.importedCount).toBe(1)
  })

  it('P2-7 & PRAGMA optimize: streams multi-chunk .gsbackup export/decrypt with bit-for-bit GSBACKUP v1 parity, rejects tamper/wrong-passphrase cleanly, and supports gzipped archives', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-b3-backup-'))
    cleanupFns.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const dbPath = path.join(tmpDir, 'live.db')
    const engine = new SqliteEngine(dbPath)
    cleanupFns.push(() => {
      if (engine.isOpen()) engine.close()
    })
    initializeFreshDatabase(engine, { profile: 'real' })
    const portfolio = new PortfolioRepository(engine)
    const acc = portfolio.upsertAccount({
      name: 'Streaming Vault',
      institution: 'Bank',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: portfolio.listGroups()[0]!.id
    })
    const asset = portfolio.upsertAsset({
      symbol: '000001',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Ping An Bank',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id
    })

    // Seed enough data to push SQLite DB well past >256 KiB (multiple 64 KiB streaming chunks!)
    const paddedNote = 'GILDSTEP_STREAMING_PAYLOAD_'.repeat(80)
    for (let i = 0; i < 160; i += 1) {
      portfolio.recordTrade({
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-15',
        accountId: acc.id,
        assetId: asset.id,
        quantityScaled: toScaledQty(1),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(10, 'CNY'),
        currency: 'CNY',
        linkCashAccount: false,
        note: `${paddedNote}#${i}`
      })
    }

    const outBackup = path.join(tmpDir, 'multi-chunk.gsbackup')
    const passphrase = 'Gildstep-Streaming-Passphrase-2026!'
    const exported = await exportEncryptedBackup(engine, outBackup, passphrase, {
      profile: 'real'
    })
    expect(exported.sizeBytes).toBeGreaterThan(256 * 1024)
    expect(exported.header.magic).toBe('GSBACKUP')
    expect(exported.header.version).toBe(1)

    // Verify clean close runs PRAGMA optimize + WAL checkpoint without error
    engine.close()

    // Verify header parsing & round-trip streaming decrypt
    const rawArchive = fs.readFileSync(outBackup)
    const parsedFrame = parseEncryptedBackupHeader(rawArchive)
    expect(parsedFrame.header.profile).toBe('real')

    const restoredDbPath = path.join(tmpDir, 'restored.db')
    const dec = decryptEncryptedBackupToFile(outBackup, passphrase, restoredDbPath, {
      expectedProfile: 'real'
    })
    expect(dec.header.profile).toBe('real')
    const check = verifyCandidateDatabase(restoredDbPath, { expectedProfile: 'real' })
    expect(check.ok).toBe(true)

    const reopened = new SqliteEngine(restoredDbPath, { readOnly: true })
    cleanupFns.push(() => reopened.close())
    const countRow = reopened.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')
    expect(countRow?.cnt).toBe(160)

    // Wrong passphrase MUST fail and leave NO file at destDbPath
    const badPassDest = path.join(tmpDir, 'bad-pass.db')
    expect(() =>
      decryptEncryptedBackupToFile(outBackup, 'Wrong-Passphrase-999!', badPassDest, {
        expectedProfile: 'real'
      })
    ).toThrow()
    expect(fs.existsSync(badPassDest)).toBe(false)

    // Tampered ciphertext byte MUST fail GCM auth and leave NO file at destDbPath
    const tamperedPath = path.join(tmpDir, 'tampered.gsbackup')
    const tamperedBytes = Buffer.from(rawArchive)
    tamperedBytes[parsedFrame.ciphertextOffset + 100] ^= 0xff
    fs.writeFileSync(tamperedPath, tamperedBytes)
    const tamperedDest = path.join(tmpDir, 'tampered.db')
    expect(() =>
      decryptEncryptedBackupToFile(tamperedPath, passphrase, tamperedDest, {
        expectedProfile: 'real'
      })
    ).toThrow()
    expect(fs.existsSync(tamperedDest)).toBe(false)

    // Profile mismatch MUST fail and leave NO file at destDbPath
    const wrongProfileDest = path.join(tmpDir, 'wrong-profile.db')
    expect(() =>
      decryptEncryptedBackupToFile(outBackup, passphrase, wrongProfileDest, {
        expectedProfile: 'demo'
      })
    ).toThrow()
    expect(fs.existsSync(wrongProfileDest)).toBe(false)

    // Gzip-compressed GSBACKUP v1 archive (cross-platform parity) MUST decrypt cleanly
    const plainDbBytes = fs.readFileSync(restoredDbPath)
    const gzPayload = zlib.gzipSync(plainDbBytes)
    const salt = crypto.randomBytes(16)
    const iv = crypto.randomBytes(12)
    const gzHeader = {
      appId: parsedFrame.header.appId,
      cipher: 'aes-256-gcm',
      compression: 'gzip',
      createdAt: '2026-12-20T08:00:00.000Z',
      ivBase64: iv.toString('base64'),
      kdf: 'scrypt',
      keyLen: 32,
      magic: 'GSBACKUP',
      profile: 'real',
      rulesVersion: 1,
      saltBase64: salt.toString('base64'),
      schemaVersion: parsedFrame.header.schemaVersion,
      scryptN: GSBACKUP_SCRYPT_N,
      scryptP: 1,
      scryptR: 8,
      syncProtocolVersion: 1,
      version: 1
    }
    const headerBuf = Buffer.from(JSON.stringify(gzHeader), 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(headerBuf.length, 0)
    const aad = Buffer.concat([Buffer.from('GSBACKUP', 'ascii'), lenBuf, headerBuf])
    const key = derivePortableTestKey(passphrase, salt, {
      N: GSBACKUP_SCRYPT_N,
      r: 8,
      p: 1,
      keyLen: 32
    })
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aad)
    const ct = Buffer.concat([cipher.update(gzPayload), cipher.final()])
    const tag = cipher.getAuthTag()
    const gzBackupPath = path.join(tmpDir, 'gzipped.gsbackup')
    fs.writeFileSync(gzBackupPath, Buffer.concat([aad, ct, tag]))

    const gzRestoredPath = path.join(tmpDir, 'gz-restored.db')
    const gzDec = decryptEncryptedBackupToFile(gzBackupPath, passphrase, gzRestoredPath, {
      expectedProfile: 'real'
    })
    expect(gzDec.header.profile).toBe('real')
    expect(verifyCandidateDatabase(gzRestoredPath, { expectedProfile: 'real' }).ok).toBe(true)
  })
})
