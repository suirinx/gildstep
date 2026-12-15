import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVerifiedBackupSync } from '../../src/main/db/backup'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { buildAgentContextPackFromRepos } from '../../src/main/db/repositories/agentContextBuilder'
import { McpService } from '../../src/main/services/mcp/mcpService'
import {
  SyncMirrorService,
  parseSyncManifestJson
} from '../../src/main/services/sync/syncMirrorService'
import { containsEmergencyKitSecret } from '../../src/shared/engine/emergencyKit'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(async () => {
  while (activeMcps.length > 0) {
    const svc = activeMcps.pop()!
    await svc.stop()
  }
  while (openEngines.length > 0) {
    const e = openEngines.pop()!
    try {
      e.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('v0.9.1 final pre-release audit closure', () => {
  it('[P1-01] MCP get_analysis_context_pack isolates slash tickers (BRK/B) and rejects invalid/empty focusSymbols without widening to full portfolio', async () => {
    const dir = makeTempDir('hf-v091-mcp-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const repos = createRepositories(engine)
    const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!

    const accA = repos.portfolio.upsertAccount({
      name: 'Broker Alpha Secret',
      accountType: 'broker',
      institution: 'Alpha',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const accB = repos.portfolio.upsertAccount({
      name: 'Broker Beta Secret',
      accountType: 'broker',
      institution: 'Beta',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const brk = repos.portfolio.upsertAsset({
      accountId: accA.id,
      groupId: investGroup.id,
      symbol: 'BRK/B',
      name: 'Berkshire Hathaway B',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const msft = repos.portfolio.upsertAsset({
      accountId: accB.id,
      groupId: investGroup.id,
      symbol: 'MSFT',
      name: 'Microsoft Corp',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      assetId: brk.id,
      accountId: accA.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(450),
      grossAmountMinor: toMinorUnits(4500, 'USD'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 7_200_000,
      currency: 'USD'
    })
    repos.portfolio.recordTrade({
      assetId: msft.id,
      accountId: accB.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(5),
      unitPriceScaled: toScaledPrice(420),
      grossAmountMinor: toMinorUnits(2100, 'USD'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 7_200_000,
      currency: 'USD'
    })

    const mcp = new McpService({
      securityDir: paths.securityDir,
      guard: {
        isLocked: () => false,
        getEpoch: () => 1,
        getLedgerGeneration: () => 1,
        getDbHealth: () => 'healthy'
      },
      withAuthorizedRepos: (fn) => fn(repos as never),
      contextPackBuilder: (r, opts) =>
        buildAgentContextPackFromRepos(r as never, opts, { locale: 'en' })
    })
    activeMcps.push(mcp)
    await mcp.updateSettings({ enabled: true, accessMode: 'full_amounts' })

    // 1. Slash ticker BRK/B MUST stay scoped strictly to BRK/B (never leak MSFT or Broker Beta Secret)
    const slashRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { focusSymbols: ['BRK/B'] },
      { callerAuthOk: true }
    )
    expect(slashRes.ok).toBe(true)
    if (slashRes.ok) {
      const json = JSON.stringify(slashRes.data)
      expect(json).toContain('BRK/B')
      expect(json).toContain('Broker Alpha Secret')
      expect(json).not.toContain('MSFT')
      expect(json).not.toContain('Broker Beta Secret')
    }

    // 2. Explicit invalid symbol MUST fail cleanly and NEVER widen to full portfolio
    const invalidRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { focusSymbols: ['BAD$SYMBOL!'] },
      { callerAuthOk: true }
    )
    expect(invalidRes.ok).toBe(false)

    // 3. Explicit empty array MUST also fail cleanly and NEVER widen to full portfolio
    const emptyRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { focusSymbols: [] },
      { callerAuthOk: true }
    )
    expect(emptyRes.ok).toBe(false)

    // 4. Explicit null MUST fail cleanly and NEVER widen to full portfolio
    const nullRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { focusSymbols: null },
      { callerAuthOk: true }
    )
    expect(nullRes.ok).toBe(false)

    // 5. Arrays exceeding 20 items (even with 20 valid + 1 invalid or 21 valid) MUST fail without silent truncation
    const twentyValid = Array.from({ length: 20 }, (_, i) => `SYM${i + 1}`)
    const twentyPlusInvalidRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { focusSymbols: [...twentyValid, 'BAD$'] },
      { callerAuthOk: true }
    )
    expect(twentyPlusInvalidRes.ok).toBe(false)

    const twentyOneValidRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { focusSymbols: [...twentyValid, 'SYM21'] },
      { callerAuthOk: true }
    )
    expect(twentyOneValidRes.ok).toBe(false)

    // 6. Omitting focusSymbols cleanly returns portfolio scope
    const omittedRes = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      {},
      { callerAuthOk: true }
    )
    expect(omittedRes.ok).toBe(true)
    if (omittedRes.ok) {
      const json = JSON.stringify(omittedRes.data)
      expect(json).toContain('BRK/B')
      expect(json).toContain('MSFT')
    }
  })

  it('[P1-02] createVerifiedBackupSync enforces backup size limit before publish/rotation and preserves existing recoverable auto-backups', () => {
    const dir = makeTempDir('hf-v091-autosize-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    // First auto backup succeeds normally under standard cap
    const initial = createVerifiedBackupSync(engine, paths.autoBackupsDir, 'auto', {
      now: new Date('2026-12-13T01:00:00.000Z'),
      maxAutoBackups: 2
    })
    expect(fs.existsSync(initial.fullPath)).toBe(true)

    // Repeated oversized candidates (tight maxFileBytes) MUST fail without publishing or evicting `initial`
    for (let i = 1; i <= 4; i++) {
      expect(() =>
        createVerifiedBackupSync(engine, paths.autoBackupsDir, 'auto', {
          now: new Date(`2026-12-13T0${i + 1}:00:00.000Z`),
          maxAutoBackups: 2,
          maxFileBytes: 1024 // smaller than SQLite DB bytes
        })
      ).toThrow(/Backup size .* outside 1\.\.1024 bytes/i)
    }

    const remaining = fs.readdirSync(paths.autoBackupsDir).filter((f) => f.endsWith('.db'))
    expect(remaining).toEqual([initial.fileName])
  })

  it('[P1-03] WebDAV push aborts cleanly when abortAllInFlight fires during MKCOL and never executes PUT snapshot or PUT manifest', async () => {
    const dir = makeTempDir('hf-v091-webdav-abort-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    const methodsCalled: string[] = []
    let svcRef: SyncMirrorService | null = null

    const svc = new SyncMirrorService({
      securityDir: paths.securityDir,
      storagePaths: paths,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s: string) => Buffer.from(s, 'utf-8'),
        decryptString: (b: Buffer) => b.toString('utf-8')
      },
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      webdavFetchImpl: async (_url, init) => {
        methodsCalled.push(init.method)
        if (init.method === 'GET') {
          return {
            ok: false,
            status: 404,
            statusText: 'Not Found',
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
        if (init.method === 'MKCOL') {
          // Simulate OS lock/suspend aborting in-flight sync during MKCOL
          svcRef?.abortAllInFlight()
          const abortErr = new Error('The operation was aborted')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        return {
          ok: true,
          status: 201,
          statusText: 'Created',
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0)
        }
      }
    })
    svcRef = svc

    await svc.updateSettings({
      enabled: true,
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/remote.php/dav/files/u',
      webdavUsername: 'u',
      webdavPassword: 'pw',
      webdavRemoteDir: 'Gildstep-Sync',
      syncPassphrase: 'StrongSyncPass!2026'
    })

    await expect(
      svc.pushEncryptedMirror({
        engine,
        activeProfile: 'real',
        passphrase: 'StrongSyncPass!2026'
      })
    ).rejects.toThrow()

    expect(methodsCalled).toContain('MKCOL')
    expect(methodsCalled).not.toContain('PUT')
    expect(svc.getSettings().lastSyncedRevision).toBe(0)
  })

  it('[P1-03b] WebDAV push aborts on initial DNS cancellation and fails closed on MKCOL timeout/403/500 while accepting 405', async () => {
    const dir = makeTempDir('hf-v091-webdav-edges-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    const makeSafeStorage = () => ({
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from(s, 'utf-8'),
      decryptString: (b: Buffer) => b.toString('utf-8')
    })

    // Case 1: abortAllInFlight fires during initial DNS resolution (before first GET / MKCOL / PUT)
    {
      const methods: string[] = []
      let svcRef: SyncMirrorService | null = null
      const svc = new SyncMirrorService({
        securityDir: path.join(dir, 'sec-dns-abort'),
        storagePaths: paths,
        safeStorage: makeSafeStorage(),
        dnsLookup: async () => {
          svcRef?.abortAllInFlight()
          return [{ address: '93.184.216.34', family: 4 }]
        },
        webdavFetchImpl: async (_url, init) => {
          methods.push(init.method)
          return {
            ok: true,
            status: 201,
            statusText: 'Created',
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
      })
      svcRef = svc
      await svc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/remote.php/dav/files/u',
        webdavUsername: 'u',
        webdavPassword: 'pw',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'StrongSyncPass!2026'
      })
      await expect(
        svc.pushEncryptedMirror({ engine, activeProfile: 'real', passphrase: 'StrongSyncPass!2026' })
      ).rejects.toThrow()
      expect(methods).toEqual([])
      expect(svc.getSettings().lastSyncedRevision).toBe(0)
    }

    // Case 2: MKCOL timeout (without abortAllInFlight) MUST abort push and NEVER execute PUT
    {
      const methods: string[] = []
      const svc = new SyncMirrorService({
        securityDir: path.join(dir, 'sec-mkcol-timeout'),
        storagePaths: paths,
        safeStorage: makeSafeStorage(),
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        webdavTimeoutMs: 40,
        webdavFetchImpl: async (_url, init) => {
          methods.push(init.method)
          if (init.method === 'GET') {
            return {
              ok: false,
              status: 404,
              statusText: 'Not Found',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          if (init.method === 'MKCOL') {
            return await new Promise((_resolve, reject) => {
              init.signal?.addEventListener(
                'abort',
                () => {
                  const err = new Error('Request timed out')
                  err.name = 'AbortError'
                  reject(err)
                },
                { once: true }
              )
            })
          }
          return {
            ok: true,
            status: 201,
            statusText: 'Created',
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
      })
      await svc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/remote.php/dav/files/u',
        webdavUsername: 'u',
        webdavPassword: 'pw',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'StrongSyncPass!2026'
      })
      await expect(
        svc.pushEncryptedMirror({ engine, activeProfile: 'real', passphrase: 'StrongSyncPass!2026' })
      ).rejects.toMatchObject({ code: 'WEBDAV_ERROR' })
      expect(methods).toContain('MKCOL')
      expect(methods).not.toContain('PUT')
      expect(svc.getSettings().lastSyncedRevision).toBe(0)
    }

    // Case 3: MKCOL returning 403 or 500 MUST abort push; MKCOL returning 405 (dir exists) MUST succeed
    for (const status of [403, 500]) {
      const methods: string[] = []
      const svc = new SyncMirrorService({
        securityDir: path.join(dir, `sec-mkcol-${status}`),
        storagePaths: paths,
        safeStorage: makeSafeStorage(),
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        webdavFetchImpl: async (_url, init) => {
          methods.push(init.method)
          if (init.method === 'GET') {
            return {
              ok: false,
              status: 404,
              statusText: 'Not Found',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          if (init.method === 'MKCOL') {
            return {
              ok: false,
              status,
              statusText: status === 403 ? 'Forbidden' : 'Internal Server Error',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          return {
            ok: true,
            status: 201,
            statusText: 'Created',
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
      })
      await svc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/remote.php/dav/files/u',
        webdavUsername: 'u',
        webdavPassword: 'pw',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'StrongSyncPass!2026'
      })
      await expect(
        svc.pushEncryptedMirror({ engine, activeProfile: 'real', passphrase: 'StrongSyncPass!2026' })
      ).rejects.toMatchObject({ code: 'WEBDAV_ERROR' })
      expect(methods).not.toContain('PUT')
      expect(svc.getSettings().lastSyncedRevision).toBe(0)
    }

    // Case 4: MKCOL returning 405 (collection already exists) proceeds to PUT snapshot & manifest
    {
      const methods: string[] = []
      const svc = new SyncMirrorService({
        securityDir: path.join(dir, 'sec-mkcol-405'),
        storagePaths: paths,
        safeStorage: makeSafeStorage(),
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        webdavFetchImpl: async (_url, init) => {
          methods.push(init.method)
          if (init.method === 'GET') {
            return {
              ok: false,
              status: 404,
              statusText: 'Not Found',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          if (init.method === 'MKCOL') {
            return {
              ok: false,
              status: 405,
              statusText: 'Method Not Allowed',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          return {
            ok: true,
            status: 201,
            statusText: 'Created',
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
      })
      await svc.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/remote.php/dav/files/u',
        webdavUsername: 'u',
        webdavPassword: 'pw',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase: 'StrongSyncPass!2026'
      })
      const pushed = await svc.pushEncryptedMirror({
        engine,
        activeProfile: 'real',
        passphrase: 'StrongSyncPass!2026'
      })
      expect(pushed.status).toBe('pushed')
      expect(methods.filter((m) => m === 'PUT')).toHaveLength(2)
      expect(svc.getSettings().lastSyncedRevision).toBe(1)
    }
  })

  it('[P2-02] emergencyKit secret guard blocks Chinese PIN forms and Recovery phrase while allowing normal text', () => {
    expect(containsEmergencyKitSecret('银行卡PIN码：1234', '')).toBe(true)
    expect(containsEmergencyKitSecret('PIN 码：1234', '')).toBe(true)
    expect(containsEmergencyKitSecret('Recovery phrase: alpha beta gamma', '')).toBe(true)
    expect(containsEmergencyKitSecret('Keep shipping address updated with branch.', '')).toBe(false)
    expect(containsEmergencyKitSecret('请先联系银行客户经理核实账户状态。', '')).toBe(false)
  })

  it('[P2-03] parseSyncManifestJson rejects empty deviceName, non-existent calendar dates/invalid updatedAt, and unknown extra fields', () => {
    const valid = {
      formatVersion: 1,
      app: 'Gildstep',
      profile: 'real',
      schemaVersion: 7,
      revision: 1,
      deviceId: 'dev-1',
      deviceName: 'Desktop-1234',
      updatedAt: '2026-12-13T08:00:00.000Z',
      latestFile: 'gildstep-sync-r000001-20261213-080000.gsbackup',
      sha256: 'a'.repeat(64),
      sizeBytes: 4096,
      kdf: 'scrypt',
      cipher: 'aes-256-gcm'
    }
    expect(parseSyncManifestJson(JSON.stringify(valid)).deviceName).toBe('Desktop-1234')
    expect(parseSyncManifestJson(JSON.stringify({ ...valid, updatedAt: '2024-02-29T08:00:00Z' })).updatedAt).toBe(
      '2024-02-29T08:00:00Z'
    )
    expect(parseSyncManifestJson(JSON.stringify({ ...valid, updatedAt: '2026-12-13T16:00:00+08:00' })).updatedAt).toBe(
      '2026-12-13T16:00:00+08:00'
    )
    expect(() => parseSyncManifestJson(JSON.stringify({ ...valid, deviceName: '   ' }))).toThrow()
    expect(() => parseSyncManifestJson(JSON.stringify({ ...valid, updatedAt: 'not-a-date' }))).toThrow()
    for (const badDate of [
      '2026-02-29T08:00:00Z',
      '2026-02-31T08:00:00Z',
      '2026-04-31T08:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-01-01T24:00:00Z',
      '2026-01-01T08:00:00+25:00'
    ]) {
      expect(() => parseSyncManifestJson(JSON.stringify({ ...valid, updatedAt: badDate }))).toThrow()
    }
    expect(() => parseSyncManifestJson(JSON.stringify({ ...valid, extraField: 'unexpected' }))).toThrow()
  })
})
