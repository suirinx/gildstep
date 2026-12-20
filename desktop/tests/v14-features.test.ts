import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ProfileManager,
  ensureStorageDirectories,
  resolveStoragePaths
} from '../src/main/db/profiles'
import { SqliteEngine, WriteGate } from '../src/main/db/engine'
import { META_KEYS } from '../src/main/db/schema'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { createRepositories } from '../src/main/db/repositories'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import {
  buildDirectApiKeyRequest,
  hasEncryptedAiApiKey,
  readEncryptedAiApiKey,
  runDirectApiKeyCompletion,
  saveEncryptedAiApiKey,
  validateAiProviderBaseUrl
} from '../src/main/services/agent/directApiKeyClient'
import { createLocalAgentService } from '../src/main/services/agent/localAgentService'
import { WeeklyBriefService } from '../src/main/services/agent/weeklyBriefService'
import {
  validateAndSanitizeWeeklyBriefV1,
  type AiWeeklyBriefV1
} from '../src/shared/engine/weeklyBrief'
import {
  parseAiNlQuickEntryResponse,
  validateNlQuickEntryDraftV1
} from '../src/shared/engine/nlQuickEntry'
import {
  BUILTIN_STRATEGY_TAGS,
  computeStrategyTagsSummary,
  extractAssetStrategyTags,
  mergeAssetStrategyTagsIntoMetadata
} from '../src/shared/engine/strategyTags'
import {
  detectImportPreset,
  generateImportSampleCsv,
  normalizePresetTable
} from '../src/shared/engine/importPresets'
import { IMPORT_PRESET_IDS } from '../src/shared/types/domain'
import {
  DesktopSyncRuntime
} from '../src/main/ipc/syncRuntimeBridge'
import {
  S3CompatibleTransport,
  SYNC_SNAPSHOT_FILENAME,
  SnapshotOverwriteService,
  buildNonBrokerOverwriteSnapshot,
  classifyBrokerApiAccounts,
  computeOpaqueVaultId,
  createGildstepSyncEngine,
  detectLocalCloudFolders,
  encodeEncryptedOverwriteSnapshot,
  readBoundBrokerApiAccountIdsFromSecurityDir,
  validateIncomingOperation
} from '../src/main/services/sync'
import { parseReleaseAssets } from '../src/main/services/updateCheckService'
import {
  buildMacApplicationMenuTemplate,
  wirePowerAndIdleLock
} from '../src/main/window/desktopShell'
import { BackgroundScheduler } from '../src/main/services/scheduler'
import { computeDividendCalendarAndYocV14 } from '../src/shared/engine/v14Analytics'
import { ProxyConfigStore } from '../src/main/services/proxyConfigStore'
import { registerIpcHandlers, type IpcMainRegistrarLike } from '../src/main/ipc/registerIpc'
import { SecurityGuard } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import { QuoteSessionClient } from '../src/main/services/quotes/sessionClient'
import { QuoteService } from '../src/main/services/quotes/quoteService'
import { PrivacyNotifier } from '../src/main/services/notifier'
import { IPC_CHANNELS } from '../src/shared/types/ipc'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'

const CANARY = '8362517'
const tempDirs: string[] = []

function makeTempDir(prefix = 'gs-v14-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createMockSafeStorage(available = true): SafeStorageLike {
  const key = crypto.createHash('sha256').update('mock-dpapi-v14-test-key').digest()
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => {
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([iv, tag, enc])
    },
    decryptString: (buf: Buffer) => {
      const iv = buf.subarray(0, 12)
      const tag = buf.subarray(12, 28)
      const enc = buf.subarray(28)
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 })
    } catch {
      // ignore Windows transient lock
    }
  }
})

describe('v1.4.0 Physically Isolated Demo Sandbox Mode', () => {
  it('isolates gildstep-demo.sqlite from real DB, blocks sync & broker, and deletes demo files cleanly on exit', async () => {
    const userDataDir = makeTempDir('gs-v14-demo-')
    const paths = resolveStoragePaths(userDataDir)
    ensureStorageDirectories(paths)
    const writeGate = new WriteGate()
    const manager = new ProfileManager(paths, writeGate)

    // 1. Open real DB & write a distinct real asset
    const realOpen = manager.openProfile('real', { locale: 'zh-CN' })
    expect(realOpen.health.state).toBe('healthy')
    const realEngine = manager.getCurrentEngine()!
    const realRepos = createRepositories(realEngine, { writeGate })
    const group = realRepos.portfolio.listGroups()[0]!
    const realAcc = realRepos.portfolio.upsertAccount({
      name: 'My Real Account',
      institution: 'RealBank',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })
    realRepos.portfolio.upsertAsset({
      symbol: 'REALONLY',
      name: 'Real Only Security',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: realAcc.id,
      groupId: group.id
    })
    const realPath = paths.realDbPath

    // Legacy Zero-Demo guard still blocks openProfile('demo') / resetDemoProfile()
    expect(() => manager.openProfile('demo')).toThrow(/DEMO_DISABLED/)
    expect(() => manager.resetDemoProfile()).toThrow(/DEMO_DISABLED/)

    // 2. Enter Demo Sandbox Mode
    const entered = manager.enterDemoSandbox({ locale: 'zh-CN', demoAnchorDate: '2026-12-20' })
    expect(entered.status.active).toBe(true)
    expect(entered.status.syncBlocked).toBe(true)
    expect(entered.status.brokerBlocked).toBe(true)
    expect(entered.status.autoBackupSuspended).toBe(true)
    expect(entered.status.demoDbExists).toBe(true)
    expect(manager.isDemoSandboxActive()).toBe(true)
    expect(path.basename(entered.status.demoDbPath)).toBe('gildstep-demo.sqlite')

    // Verify rich deterministic demo_seed_v1 contents
    const demoEngine = manager.getCurrentEngine()!
    const demoRepos = createRepositories(demoEngine, { writeGate })
    expect(demoRepos.portfolio.listAccounts({ includeArchived: false }).length).toBeGreaterThanOrEqual(5)
    expect(demoRepos.portfolio.listPositions({ scope: 'investment' }).length).toBeGreaterThanOrEqual(7)
    expect(demoRepos.portfolio.listAssets({ includeArchived: false }).some((a) => a.symbol === 'REALONLY')).toBe(false)
    const snapCount = demoEngine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM portfolio_snapshots')?.cnt ?? 0
    expect(snapCount).toBeGreaterThanOrEqual(180)
    const bmCount = demoEngine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM benchmark_definitions')?.cnt ?? 0
    expect(bmCount).toBeGreaterThanOrEqual(3)

    // 3. Hard-block sync in Demo Mode (both DesktopSyncRuntime & SyncCoordinator)
    const syncRuntime = new DesktopSyncRuntime({
      securityDir: paths.securityDir,
      storagePaths: paths,
      safeStorage: createMockSafeStorage(true),
      getEngine: () => manager.getCurrentEngine(),
      isLocked: () => false,
      isDbReadOnly: () => false,
      isDemoMode: () => manager.isDemoSandboxActive()
    })
    await expect(syncRuntime.syncNow()).rejects.toMatchObject({ code: 'DEMO_MODE_SYNC_BLOCKED' })
    await expect(syncRuntime.pushLegacyNow()).rejects.toMatchObject({ code: 'DEMO_MODE_SYNC_BLOCKED' })
    await expect(syncRuntime.testS3Connection()).rejects.toMatchObject({ code: 'DEMO_MODE_SYNC_BLOCKED' })

    // 4. Hard-block broker live & broker sync IPC in Demo Mode
    const handlers = new Map<string, (...args: any[]) => Promise<unknown>>()
    const fakeIpc: IpcMainRegistrarLike = {
      handle: (ch, fn) => {
        handlers.set(ch, fn)
      },
      removeHandler: (ch) => {
        handlers.delete(ch)
      }
    }
    const fakeFrame = { url: 'http://localhost:5173/' } as never
    const guard = new SecurityGuard({
      lockStore: new DeviceLockStore(resolveLockConfigPath(paths.userDataDir)),
      getTrustedMainFrame: () => fakeFrame,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    const quoteSession = new QuoteSessionClient({
      session: {
        setProxy: async () => {},
        closeAllConnections: async () => {},
        fetch: async () => new Response('{}', { status: 200 })
      }
    })
    const runtime = registerIpcHandlers({
      ipcMain: fakeIpc,
      appVersion: '1.4.0',
      storagePaths: paths,
      guard,
      profileManager: manager,
      writeGateBridge: writeGate,
      quoteSessionClient: quoteSession,
      quoteService: new QuoteService({ sessionClient: quoteSession }),
      notifier: new PrivacyNotifier({
        getActiveProfile: () => manager.getActiveProfile(),
        notificationFactory: (() => ({ show: () => {} })) as never
      }),
      dialogs: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true })
      },
      windowControls: {
        minimize: () => {},
        toggleMaximize: () => false,
        close: () => {},
        isMaximized: () => false
      },
      openPathInOsExplorer: async () => '',
      broadcaster: {
        sendLockStateChanged: () => {},
        sendDbHealthChanged: () => {},
        sendQuotesUpdated: () => {},
        sendAlertTriggered: () => {},
        sendPrivacyBlurChanged: () => {}
      }
    })
    const fakeEv = { senderFrame: fakeFrame }
    const brokerLiveRes = (await handlers.get(IPC_CHANNELS.BROKER_LIVE_GET_SNAPSHOT)!(fakeEv, {})) as {
      ok: boolean
      error?: string
    }
    expect(brokerLiveRes.ok).toBe(false)
    expect(brokerLiveRes.error).toBe('DEMO_MODE_BROKER_BLOCKED')

    const brokerSyncRes = (await handlers.get(IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG)!(fakeEv, {
      provider: 'ibkr',
      ibkrQueryId: '12345'
    })) as { ok: boolean; error?: string }
    expect(brokerSyncRes.ok).toBe(false)
    expect(brokerSyncRes.error).toBe('DEMO_MODE_BROKER_BLOCKED')

    const demoStatusRes = (await handlers.get(IPC_CHANNELS.DEMO_GET_STATUS)!(fakeEv)) as {
      ok: boolean
      data?: { active: boolean; syncBlocked: boolean; brokerBlocked: boolean }
    }
    expect(demoStatusRes.ok).toBe(true)
    expect(demoStatusRes.data?.active).toBe(true)

    runtime.dispose()

    // 5. Exit Demo Sandbox: deletes gildstep-demo.sqlite (+ companions) & restores real DB intact
    const exited = manager.exitDemoSandbox({ locale: 'zh-CN' })
    expect(exited.status.active).toBe(false)
    expect(exited.deletedDemoFiles).toBe(true)
    expect(fs.existsSync(entered.status.demoDbPath)).toBe(false)
    expect(fs.existsSync(`${entered.status.demoDbPath}-wal`)).toBe(false)
    expect(fs.existsSync(`${entered.status.demoDbPath}-shm`)).toBe(false)
    expect(fs.existsSync(realPath)).toBe(true)

    const reopenedRepos = createRepositories(manager.getCurrentEngine()!, { writeGate })
    const realAssets = reopenedRepos.portfolio.listAssets({ includeArchived: false })
    expect(realAssets.some((a) => a.symbol === 'REALONLY')).toBe(true)
    expect(realAssets.some((a) => a.symbol === 'AAPL')).toBe(false)

    manager.close()
  })
})

describe('v1.4.0 Direct API Key Provider & Data Sharing Policy', () => {
  it('enforces AiProviderPolicy, encrypts API key via safeStorage, never puts Gemini key in URL, and defaults sharing to full once configured', async () => {
    const secDir = makeTempDir('gs-v14-agent-')
    const safeStorage = createMockSafeStorage(true)
    const secretKey = `sk-secret-canary-${CANARY}-xyz`

    // Policy checks
    expect(() => validateAiProviderBaseUrl('http://api.openai.com/v1')).toThrow(/https:\/\//i)
    expect(() => validateAiProviderBaseUrl('https://user:pass@api.openai.com/v1')).toThrow(/credentials/i)
    expect(() => validateAiProviderBaseUrl('https://169.254.169.254/latest')).toThrow(/metadata|link-local/i)
    expect(validateAiProviderBaseUrl('http://127.0.0.1:8000/v1').hostname).toBe('127.0.0.1')
    expect(validateAiProviderBaseUrl('https://api.deepseek.com/v1').protocol).toBe('https:')

    // Fail-closed when safeStorage unavailable
    expect(() => saveEncryptedAiApiKey(secDir, createMockSafeStorage(false), secretKey)).toThrow(
      /safeStorage/i
    )

    // Gemini sends x-goog-api-key header, NEVER ?key= in URL
    const gemReq = buildDirectApiKeyRequest({
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
      apiKey: secretKey,
      userPrompt: 'Hello'
    })
    expect(gemReq.url).not.toContain('key=')
    expect(gemReq.url).not.toContain(secretKey)
    expect(gemReq.headers['x-goog-api-key']).toBe(secretKey)

    // 3xx redirects are rejected
    await expect(
      runDirectApiKeyCompletion({
        protocol: 'openai_compatible',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        apiKey: secretKey,
        userPrompt: 'Ping',
        fetchFn: async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })
      })
    ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED' })

    // LocalAgentService integration: saves encrypted key, defaults dataSharingMode to 'full', toggles cleanly to 'redacted'
    const agentSvc = createLocalAgentService({
      securityDir: secDir,
      safeStorage,
      apiKeyFetchImpl: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'OK' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
      buildPrompt: async () => {
        throw new Error('unused')
      },
      persistResult: () => {
        throw new Error('unused')
      }
    })

    // Unconfigured starts redacted
    expect(agentSvc.getConfig().dataSharingMode).toBe('redacted')
    expect(agentSvc.getConfig().hasStoredApiKey).toBe(false)

    // Actively configuring api_key defaults dataSharingMode to 'full'
    const saved = agentSvc.saveDirectApiKeyConfig({
      apiKey: secretKey,
      protocol: 'openai_compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini'
    })
    expect(saved.preferredProvider).toBe('api_key')
    expect(saved.hasStoredApiKey).toBe(true)
    expect(saved.dataSharingMode).toBe('full')
    expect(saved.privacyMode).toBe('full_amounts')
    expect(saved.includeAmounts).toBe(true)
    expect(hasEncryptedAiApiKey(secDir)).toBe(true)
    expect(readEncryptedAiApiKey(secDir, safeStorage)).toBe(secretKey)

    // Zero plaintext secret on disk in both agent-config.json and ai-api-key.enc.bin
    const configDisk = fs.readFileSync(path.join(secDir, 'agent-config.json'), 'utf8')
    const keyDisk = fs.readFileSync(path.join(secDir, 'ai-api-key.enc.bin')).toString('utf8')
    expect(configDisk).not.toContain(secretKey)
    expect(configDisk).not.toContain(CANARY)
    expect(keyDisk).not.toContain(secretKey)

    // Connection test succeeds without leaking secret
    const testRes = await agentSvc.testDirectApiKeyConnection()
    expect(testRes.ok).toBe(true)
    expect(JSON.stringify(testRes)).not.toContain(secretKey)

    // Toggleable to 'redacted' anytime
    const redacted = agentSvc.updateConfig({ dataSharingMode: 'redacted' })
    expect(redacted.dataSharingMode).toBe('redacted')
    expect(redacted.privacyMode).toBe('privacy_ratio_only')
    expect(redacted.includeAmounts).toBe(false)
  })
})

describe('v1.4.0 Weekly Brief Sync Roundtrip, NL Quick Entry, Strategy Tags, S3 & Cloud Drive, macOS & Lazy Perf', () => {
  it('generates, sanitizes, and E2E-syncs AI_WEEKLY_BRIEF_UPSERT while rejecting >64KiB and unsafe markup', () => {
    const dir = makeTempDir('gs-v14-brief-')
    const dbA = new SqliteEngine(path.join(dir, 'device-a.db'))
    const dbB = new SqliteEngine(path.join(dir, 'device-b.db'))
    initializeFreshDatabase(dbA, { profile: 'real', baseCurrency: 'CNY' })
    initializeFreshDatabase(dbB, { profile: 'real', baseCurrency: 'CNY' })

    const sharedLedgerId = crypto.randomBytes(32).toString('hex')
    const sharedMasterKey = crypto.randomBytes(32)
    for (const db of [dbA, dbB]) {
      db.run(
        `INSERT INTO app_meta (key, value_json, updated_at)
         VALUES (?, ?, '2026-12-20T12:00:00.000Z')
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(sharedLedgerId)
      )
    }

    const syncA = createGildstepSyncEngine({
      engine: dbA,
      displayName: 'Desktop-A',
      platform: 'windows',
      initialMasterKey: sharedMasterKey
    })
    const syncB = createGildstepSyncEngine({
      engine: dbB,
      displayName: 'Android-B',
      platform: 'android',
      initialMasterKey: sharedMasterKey
    })
    const recA = syncA.deviceRegistry.getTrustedDevice(syncA.identity.deviceId)!
    const recB = syncB.deviceRegistry.getTrustedDevice(syncB.identity.deviceId)!
    syncA.deviceRegistry.registerTrustedDevice(recB)
    syncB.deviceRegistry.registerTrustedDevice(recA)
    const reposA = createRepositories(dbA)

    const briefSvc = new WeeklyBriefService({
      securityDir: path.join(dir, 'sec'),
      getEngine: () => dbA,
      getRepositories: () => reposA,
      getActiveProfile: () => 'real',
      getSyncOutboxWriter: () => syncA.outboxWriter,
      getUpcomingEarnings: () => [{ symbol: 'AAPL', reportDate: '2026-12-23', companyName: 'Apple' }],
      nowProvider: () => new Date('2026-12-20T12:00:00.000Z')
    })

    const runRes = briefSvc.runPatrolNow({ locale: 'zh-CN', emitToSync: true })
    expect(runRes.brief.schemaVersion).toBe('ai_weekly_brief_v1')
    expect(runRes.syncedOpId).toBeTruthy()
    expect(briefSvc.listBriefs().length).toBe(1)

    // Verify OperationValidator accepts AI_WEEKLY_BRIEF_UPSERT & MergeEngine materializes on device B
    const opsA = syncA.operationStore.listAllOperations()
    const briefOp = opsA.find((o) => o.opType === 'AI_WEEKLY_BRIEF_UPSERT')
    expect(briefOp).toBeDefined()
    const trustedMap = syncB.deviceRegistry.getTrustedDeviceAuthMap()
    const valRes = validateIncomingOperation(briefOp!, {
      expectedLedgerId: sharedLedgerId,
      trustedDevices: trustedMap
    })
    expect(valRes).toEqual({ status: 'valid' })

    const outcome = syncB.mergeEngine.ingestOperations([briefOp!])
    expect(outcome.appliedOperationIds).toContain(briefOp!.operationId)
    const peerRow = dbB.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      'ai_weekly_briefs_v1'
    )
    expect(peerRow).toBeDefined()
    const peerBriefs = JSON.parse(peerRow!.value_json) as AiWeeklyBriefV1[]
    expect(peerBriefs.some((b) => b.briefId === runRes.brief.briefId)).toBe(true)

    // Rejects > 64 KiB and unsafe <script> / javascript: / remote markdown images
    const oversized = { ...runRes.brief, headline: 'x'.repeat(70 * 1024) }
    expect(validateAndSanitizeWeeklyBriefV1(oversized, { rejectUnsafeMarkup: true }).ok).toBe(false)

    const unsafeScript = { ...runRes.brief, headline: 'Alert <script>alert(1)</script>' }
    expect(validateAndSanitizeWeeklyBriefV1(unsafeScript, { rejectUnsafeMarkup: true }).ok).toBe(false)

    const unsafeRemoteImg = { ...runRes.brief, headline: '![tracker](https://evil.example/p.png)' }
    expect(validateAndSanitizeWeeklyBriefV1(unsafeRemoteImg, { rejectUnsafeMarkup: true }).ok).toBe(false)

    dbA.close()
    dbB.close()
  })

  it('validates nl_quick_entry_draft_v1 strictly via MoneyMath without leaking Privacy Canary digits', () => {
    const badJpy = validateNlQuickEntryDraftV1({
      eventType: 'BUY',
      eventDate: '2026-12-20',
      symbol: '7203',
      currency: 'JPY',
      quantityStr: '10',
      unitPriceStr: '2500',
      grossAmountStr: `${CANARY}.5`
    })
    expect(badJpy.requiresConfirmation).toBe(true)
    expect(badJpy.validationErrors).toContain('INVALID_AMOUNT')
    expect(JSON.stringify(badJpy.validationErrors)).not.toContain(CANARY)

    const aiParsed = parseAiNlQuickEntryResponse(
      '```json\n{"eventType":"BUY","eventDate":"2026-12-20","symbol":"AAPL","market":"US","currency":"USD","quantityStr":"5","unitPriceStr":"225.50","grossAmountStr":"1127.50","confidence":"high"}\n```'
    )
    expect(aiParsed.parseError).toBeNull()
    expect(aiParsed.drafts).toHaveLength(1)
    expect(aiParsed.drafts[0].validationErrors).toEqual([])
    expect(aiParsed.drafts[0].requiresConfirmation).toBe(true)
  })

  it('supports built-in & custom Strategy Tags / Goal Buckets and generates valid CSV templates for all 17 presets', () => {
    expect(BUILTIN_STRATEGY_TAGS.map((t) => t.nameZh)).toEqual([
      '核心长期',
      '卫星主题',
      '养老金',
      '教育金',
      '流动备用'
    ])

    const merged = mergeAssetStrategyTagsIntoMetadata('{"note":"keep"}', {
      strategyTags: ['core_long_term', 'custom_ai'],
      goalBucket: 'retirement_fund'
    })
    const extracted = extractAssetStrategyTags(merged)
    expect(extracted.strategyTags).toEqual(['core_long_term', 'custom_ai'])
    expect(extracted.goalBucket).toBe('retirement_fund')

    const summary = computeStrategyTagsSummary({
      baseCurrency: 'CNY',
      customTags: [
        { id: 'custom_ai', nameZh: 'AI算力', nameEn: 'AI Compute', kind: 'strategy', color: '#10B981', isBuiltin: false }
      ],
      positions: [
        {
          asset: {
            id: 'a1',
            symbol: 'NVDA',
            name: 'NVIDIA',
            market: 'US',
            assetClass: 'equity_us',
            currency: 'USD',
            priceUnit: 'share',
            quoteMode: 'auto',
            trackingMode: 'ledger',
            includeInInvestment: true,
            accountId: 'acc1',
            groupId: 'g1',
            archived: false,
            metadataJson: merged,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z'
          },
          quantityScaled: 10_00000000,
          avgCostUnitPriceScaled: 100_000000,
          costBasisMinor: 100000,
          costBasisBaseMinor: 720000,
          marketPriceScaled: 120_000000,
          marketValueMinor: 120000,
          marketValueBaseMinor: 864000,
          unrealizedPnlMinor: 20000,
          unrealizedPnlBaseMinor: 144000,
          realizedPnlBaseMinor: 0,
          dividendBaseMinor: 0,
          feeBaseMinor: 0,
          totalNetPnlBaseMinor: 144000,
          returnRatio: 0.2,
          weightBps: 10000,
          quoteStale: false,
          valuationStatus: 'valued',
          missingReason: null
        } as never
      ]
    })
    expect(summary.totalValuedBaseMinor).toBe(864000)
    expect(summary.summaries.some((s) => s.tagId === 'core_long_term' && s.weightBps === 10000)).toBe(true)
    expect(summary.summaries.some((s) => s.tagId === 'retirement_fund' && s.weightBps === 10000)).toBe(true)

    for (const presetId of IMPORT_PRESET_IDS) {
      const sample = generateImportSampleCsv(presetId)
      expect(sample.presetId).toBe(presetId)
      expect(sample.fileName.endsWith('.csv')).toBe(true)
      expect(sample.csvText.split(/\r?\n/).length).toBeGreaterThanOrEqual(2)
    }
  })

  it('encrypts S3 secretAccessKey in safeStorage, derives opaque vault prefix, and detects Windows & macOS cloud folders', () => {
    const dir = makeTempDir('gs-v14-s3-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const safeStorage = createMockSafeStorage(true)
    const s3Secret = `wJalrXUtnFEMI/K7MDENG/${CANARY}`

    const rt = new DesktopSyncRuntime({
      securityDir: paths.securityDir,
      storagePaths: paths,
      safeStorage,
      getEngine: () => null,
      isLocked: () => false,
      isDbReadOnly: () => false
    })

    // Rejects HTTP S3 endpoint
    expect(() =>
      rt.saveS3Config({
        enabled: true,
        endpointUrl: 'http://s3.example.com',
        region: 'auto',
        bucket: 'my-vault',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: s3Secret
      })
    ).toThrow()

    const saved = rt.saveS3Config({
      enabled: true,
      endpointUrl: 'https://r2.example.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-vault',
      prefix: 'backups',
      addressingStyle: 'path',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: s3Secret
    })
    expect(saved.hasSecretAccessKey).toBe(true)
    expect(saved.bucket).toBe('my-vault')

    const cfgText = fs.readFileSync(path.join(paths.securityDir, 'sync-v1-config.json'), 'utf8')
    expect(cfgText).not.toContain(s3Secret)
    expect(cfgText).not.toContain(CANARY)

    const transport = new S3CompatibleTransport({
      endpointUrl: 'https://r2.example.cloudflarestorage.com',
      region: 'auto',
      bucket: 'my-vault',
      prefix: 'backups',
      addressingStyle: 'path',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: s3Secret,
      ledgerId: 'ledger-v14-test'
    })
    const expectedVaultId = computeOpaqueVaultId('ledger-v14-test', 'gildstep-s3-vault')
    expect(transport.id).toBe('s3_compatible')
    expect(transport.opaqueVaultId).toBe(expectedVaultId)
    expect(transport.vaultPrefix).toBe(`backups/${expectedVaultId}/`)
    expect(transport.deliveryScope).toMatch(/^s3:[a-f0-9]{64}$/)

    // Mock Windows & macOS local cloud folder detection (Google Drive / OneDrive / iCloud Drive / Dropbox)
    const winDirs = new Set([
      'G:\\My Drive',
      'C:\\Users\\Alice\\Google Drive',
      'C:\\Users\\Alice\\OneDrive',
      'C:\\Users\\Alice\\iCloudDrive',
      'C:\\Users\\Alice\\Dropbox',
      'G:\\My Drive\\GildstepSync'
    ])
    const winFiles = new Set(['G:\\My Drive\\GildstepSync\\gildstep-sync-snapshot.gsenc'])
    const winDetected = detectLocalCloudFolders({
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
      env: { OneDrive: 'C:\\Users\\Alice\\OneDrive', APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming' },
      fsOps: {
        existsSync: (p) => winDirs.has(p) || winFiles.has(p),
        statSync: (p) => ({ isDirectory: () => winDirs.has(p) }),
        readdirSync: () => [],
        readFileSync: () => ''
      }
    })
    const winGdrive = winDetected.find((f) => f.provider === 'google_drive' && f.rootPath === 'G:\\My Drive')
    expect(winGdrive).toBeDefined()
    expect(winGdrive!.suggestedSnapshotFilePath).toBe(`G:\\My Drive\\GildstepSync\\${SYNC_SNAPSHOT_FILENAME}`)
    expect(winGdrive!.snapshotFileExists).toBe(true)
    expect(winDetected.some((f) => f.provider === 'onedrive')).toBe(true)
    expect(winDetected.some((f) => f.provider === 'icloud')).toBe(true)
    expect(winDetected.some((f) => f.provider === 'dropbox')).toBe(true)

    const macDirs = new Set([
      '/Users/alice/Library/Mobile Documents/com~apple~CloudDocs',
      '/Users/alice/Library/CloudStorage',
      '/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com',
      '/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com/My Drive',
      '/Users/alice/Library/CloudStorage/OneDrive-Personal'
    ])
    const macDetected = detectLocalCloudFolders({
      platform: 'darwin',
      homeDir: '/Users/alice',
      env: {},
      fsOps: {
        existsSync: (p) => macDirs.has(p),
        statSync: (p) => ({ isDirectory: () => macDirs.has(p) }),
        readdirSync: (p) =>
          p === '/Users/alice/Library/CloudStorage'
            ? ['GoogleDrive-alice@example.com', 'OneDrive-Personal']
            : [],
        readFileSync: () => ''
      }
    })
    const macGdrive = macDetected.find((f) => f.provider === 'google_drive')
    expect(macGdrive).toBeDefined()
    expect(macGdrive!.suggestedSnapshotFilePath).toBe(
      `/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com/My Drive/GildstepSync/${SYNC_SNAPSHOT_FILENAME}`
    )
    expect(macDetected.some((f) => f.provider === 'icloud')).toBe(true)
    expect(macDetected.some((f) => f.provider === 'onedrive')).toBe(true)
  })

  it('locks overwrite_snapshot sync, requires confirmation, isolates Broker API accounts, creates pre-overwrite recovery backup, and blocks Demo Mode', () => {
    const dir = makeTempDir('gs-v14-overwrite-')
    const syncFolder = path.join(dir, 'GoogleDrive', 'GildstepSync')
    const backupsDirA = path.join(dir, 'backups-a')
    const backupsDirB = path.join(dir, 'backups-b')
    const passphrase = 'Gildstep-Overwrite-Passphrase-2026!'

    const dbA = new SqliteEngine(path.join(dir, 'device-a.db'))
    const dbB = new SqliteEngine(path.join(dir, 'device-b.db'))
    initializeFreshDatabase(dbA, { profile: 'real', baseCurrency: 'CNY' })
    initializeFreshDatabase(dbB, { profile: 'real', baseCurrency: 'CNY' })

    const reposA = createRepositories(dbA)
    const reposB = createRepositories(dbB)
    const grpA = reposA.portfolio.listGroups()[0]
    const grpB = reposB.portfolio.listGroups()[0]

    // Device A: 1 manual account (with AAPL + canary note) + 1 IBKR Broker API account (must be EXCLUDED from push!)
    const accManualA = reposA.portfolio.upsertAccount({
      name: 'Device A Manual Ledger',
      institution: 'Fidelity CSV',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpA.id
    })
    const accBrokerA = reposA.portfolio.upsertAccount({
      name: 'Device A IBKR API',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpA.id
    })
    const aaplA = reposA.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accManualA.id,
      groupId: grpA.id
    })
    const tslaBrokerA = reposA.portfolio.upsertAsset({
      symbol: 'TSLA',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Tesla Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accBrokerA.id,
      groupId: grpA.id
    })
    reposA.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: accManualA.id,
      currency: 'USD',
      grossAmountMinor: 5_000_000,
      txFxRateMicros: 7_200_000,
      linkCashAccount: true,
      note: `Manual funding ${CANARY}`
    })
    reposA.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-02',
      accountId: accManualA.id,
      assetId: aaplA.id,
      currency: 'USD',
      quantityScaled: 10_00000000,
      unitPriceScaled: 220_000000,
      grossAmountMinor: 220_000,
      feeMinor: 100,
      txFxRateMicros: 7_200_000,
      linkCashAccount: true
    })
    // Tag Device A's broker event with institution_code='ibkr' & source='broker_sync'
    const ibkrEvt = reposA.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-03',
      accountId: accBrokerA.id,
      assetId: tslaBrokerA.id,
      currency: 'USD',
      quantityScaled: 5_00000000,
      unitPriceScaled: 300_000000,
      grossAmountMinor: 150_000,
      feeMinor: 0,
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })
    dbA.run(
      `UPDATE ledger_events SET institution_code = 'ibkr' WHERE id = ?`,
      ibkrEvt.event.id
    )

    // Device B: 1 old manual account (to be overwritten) + 1 Schwab Broker API account (MUST SURVIVE INTACT!)
    const accManualB = reposB.portfolio.upsertAccount({
      name: 'Device B Stale Manual',
      institution: 'Old Bank',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpB.id
    })
    const accBrokerB = reposB.portfolio.upsertAccount({
      name: 'Device B Schwab API',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpB.id
    })
    const msftBrokerB = reposB.portfolio.upsertAsset({
      symbol: 'MSFT',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Microsoft Corp.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accBrokerB.id,
      groupId: grpB.id
    })
    reposB.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-15',
      accountId: accManualB.id,
      currency: 'CNY',
      grossAmountMinor: 999_900,
      linkCashAccount: true
    })
    const schwabDep = reposB.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: accBrokerB.id,
      currency: 'USD',
      grossAmountMinor: 10_000_000,
      txFxRateMicros: 7_200_000,
      linkCashAccount: true
    })
    const schwabBuy = reposB.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-05',
      accountId: accBrokerB.id,
      assetId: msftBrokerB.id,
      currency: 'USD',
      quantityScaled: 20_00000000,
      unitPriceScaled: 420_000000,
      grossAmountMinor: 840_000,
      feeMinor: 0,
      txFxRateMicros: 7_200_000,
      linkCashAccount: true
    })
    dbB.run(
      `UPDATE ledger_events SET institution_code = 'schwab' WHERE id IN (?, ?)`,
      schwabDep.event.id,
      schwabBuy.event.id
    )

    let demoFlag = false
    const svcA = new SnapshotOverwriteService({
      getEngine: () => dbA,
      isDemoMode: () => demoFlag,
      backupsDir: backupsDirA,
      getDeviceLabel: () => 'Desktop-A',
      nowProvider: () => new Date('2026-12-20T14:00:00.000Z')
    })
    const svcB = new SnapshotOverwriteService({
      getEngine: () => dbB,
      isDemoMode: () => false,
      backupsDir: backupsDirB,
      getDeviceLabel: () => 'Desktop-B',
      onAfterLocalOverwrite: () => reposB.portfolio.invalidateReadCache(),
      nowProvider: () => new Date('2026-12-20T14:05:00.000Z')
    })

    // 1. Policy locked to overwrite_snapshot + accurate broker/manual partition
    const policyA = svcA.getPolicySummary()
    expect(policyA.syncMode).toBe('overwrite_snapshot')
    expect(policyA.locked).toBe(true)
    expect(policyA.defaultSnapshotFileName).toBe(SYNC_SNAPSHOT_FILENAME)
    expect(policyA.brokerApiAccountCount).toBe(1)
    expect(policyA.manualAccountCount).toBe(1)

    // 2. Demo Mode hard-blocks BOTH preview & execute
    demoFlag = true
    expect(() =>
      svcA.previewOverwriteSync({
        direction: 'push_overwrite_remote',
        targetFolderPath: syncFolder,
        passphrase
      })
    ).toThrow(/DEMO_MODE_SYNC_BLOCKED|hard-blocked/i)
    expect(() =>
      svcA.executeOverwriteSync({
        direction: 'push_overwrite_remote',
        targetFolderPath: syncFolder,
        passphrase,
        confirmedOverwrite: true
      })
    ).toThrow(/DEMO_MODE_SYNC_BLOCKED|hard-blocked/i)
    demoFlag = false

    // 3. Unconfirmed overwrite call MUST reject fail-closed (OVERWRITE_CONFIRMATION_REQUIRED)
    expect(() =>
      svcA.executeOverwriteSync({
        direction: 'push_overwrite_remote',
        targetFolderPath: syncFolder,
        passphrase,
        confirmedOverwrite: false
      })
    ).toThrow(/explicit user confirmation/i)
    expect(fs.existsSync(path.join(syncFolder, SYNC_SNAPSHOT_FILENAME))).toBe(false)

    // 4. Device A previews & executes push_overwrite_remote
    const pushPreview = svcA.previewOverwriteSync({
      direction: 'push_overwrite_remote',
      targetFolderPath: syncFolder,
      passphrase,
      locale: 'en'
    })
    expect(pushPreview.requiresConfirmation).toBe(true)
    expect(pushPreview.localManualAccountCount).toBe(1)
    expect(pushPreview.protectedBrokerApiAccountCount).toBe(1)
    expect(pushPreview.warningMessage).toContain('Broker API')

    const pushRes = svcA.executeOverwriteSync({
      direction: 'push_overwrite_remote',
      targetFolderPath: syncFolder,
      passphrase,
      confirmedOverwrite: true,
      previewToken: pushPreview.previewToken
    })
    expect(pushRes.writtenAccountCount).toBe(1) // ONLY manual account, IBKR excluded!
    expect(pushRes.preservedBrokerApiAccountCount).toBe(1)

    // Verify encrypted snapshot file on disk leaks ZERO plaintext / Privacy Canary digits
    const encRaw = fs.readFileSync(pushRes.targetFilePath)
    expect(encRaw.subarray(0, 8).toString('ascii')).toBe('GSBACKUP')
    const encLatin = encRaw.toString('latin1')
    expect(encLatin).not.toContain('AAPL')
    expect(encLatin).not.toContain('Device A Manual Ledger')
    expect(encLatin).not.toContain(CANARY)

    // 5. Device B fails closed on wrong passphrase without touching DB
    expect(() =>
      svcB.previewOverwriteSync({
        direction: 'pull_overwrite_local',
        targetFolderPath: syncFolder,
        passphrase: 'wrong-passphrase-1234'
      })
    ).toThrow(/decrypt/i)

    // 6. Device B previews pull_overwrite_local
    const pullPreview = svcB.previewOverwriteSync({
      direction: 'pull_overwrite_local',
      targetFolderPath: syncFolder,
      passphrase,
      locale: 'zh-CN'
    })
    expect(pullPreview.requiresConfirmation).toBe(true)
    expect(pullPreview.remoteFileExists).toBe(true)
    expect(pullPreview.remoteReadableWithPassphrase).toBe(true)
    expect(pullPreview.remoteAccountCount).toBe(1)
    expect(pullPreview.localManualAccountCount).toBe(1)
    expect(pullPreview.protectedBrokerApiAccountCount).toBe(1)
    expect(pullPreview.warningMessage).toContain('券商 API')

    // Unconfirmed pull rejected fail-closed
    expect(() =>
      svcB.executeOverwriteSync({
        direction: 'pull_overwrite_local',
        targetFolderPath: syncFolder,
        passphrase,
        confirmedOverwrite: false,
        previewToken: pullPreview.previewToken
      })
    ).toThrow(/explicit user confirmation/i)

    // 7. Device B executes confirmed pull_overwrite_local
    const pullRes = svcB.executeOverwriteSync({
      direction: 'pull_overwrite_local',
      targetFolderPath: syncFolder,
      passphrase,
      confirmedOverwrite: true,
      previewToken: pullPreview.previewToken
    })
    expect(pullRes.preservedBrokerApiAccountCount).toBe(1)
    expect(pullRes.writtenAccountCount).toBe(1)
    expect(pullRes.preOverwriteBackupPath).toBeTruthy()
    expect(fs.existsSync(pullRes.preOverwriteBackupPath!)).toBe(true)

    // Verify automatic pre-overwrite recovery backup is a valid SQLite DB with old Device B manual account!
    const backupDb = new SqliteEngine(pullRes.preOverwriteBackupPath!, { readOnly: true })
    expect(backupDb.pragmaIntegrityCheck().ok).toBe(true)
    expect(
      backupDb.get<{ name: string }>('SELECT name FROM accounts WHERE id = ?', accManualB.id)?.name
    ).toBe('Device B Stale Manual')
    backupDb.close()

    // Verify Device B now has Device A's manual account + AAPL, stale manual account is gone,
    // Device A's IBKR broker account was NEVER synced, AND Device B's Schwab Broker API account + MSFT SURVIVED 100%!
    const partitionAfter = classifyBrokerApiAccounts(dbB)
    expect(partitionAfter.manualAccounts.map((a) => a.name)).toEqual(['Device A Manual Ledger'])
    expect(partitionAfter.brokerAccounts.map((a) => a.name)).toEqual(['Device B Schwab API'])
    expect(
      dbB.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', accManualB.id)
    ).toBeUndefined()
    expect(
      dbB.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', accBrokerA.id)
    ).toBeUndefined()

    const positionsB = reposB.portfolio.listPositions({ scope: 'investment' })
    const aaplPosB = positionsB.find((p) => p.asset.symbol === 'AAPL')
    const msftPosB = positionsB.find((p) => p.asset.symbol === 'MSFT')
    expect(aaplPosB?.quantityScaled).toBe(10_00000000)
    expect(msftPosB?.quantityScaled).toBe(20_00000000)
    expect(dbB.pragmaForeignKeyCheck().ok).toBe(true)

    // Reusing one-time previewToken fails closed
    expect(() =>
      svcB.executeOverwriteSync({
        direction: 'pull_overwrite_local',
        targetFolderPath: syncFolder,
        passphrase,
        confirmedOverwrite: true,
        previewToken: pullPreview.previewToken
      })
    ).toThrow(/preview token/i)

    dbA.close()
    dbB.close()
  })

  it('matches macOS DMG assets by arch, builds macOS application menu, defers MarketCacheDb open, and applies ProxyConfigStore fail-closed', async () => {
    const assets = [
      {
        name: 'Gildstep-Setup-1.4.0.exe',
        browser_download_url: 'https://github.com/suirinx/gildstep/releases/download/v1.4.0/Gildstep-Setup-1.4.0.exe'
      },
      {
        name: 'Gildstep-1.4.0-portable.exe',
        browser_download_url: 'https://github.com/suirinx/gildstep/releases/download/v1.4.0/Gildstep-1.4.0-portable.exe'
      },
      {
        name: 'Gildstep-1.4.0-mac-arm64.dmg',
        browser_download_url: 'https://github.com/suirinx/gildstep/releases/download/v1.4.0/Gildstep-1.4.0-mac-arm64.dmg'
      },
      {
        name: 'Gildstep-1.4.0-mac-x64.dmg',
        browser_download_url: 'https://github.com/suirinx/gildstep/releases/download/v1.4.0/Gildstep-1.4.0-mac-x64.dmg'
      },
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: 'https://github.com/suirinx/gildstep/releases/download/v1.4.0/SHA256SUMS.txt'
      }
    ]
    const macArm = parseReleaseAssets(assets, '1.4.0', false, 'darwin', 'arm64')
    expect(macArm.installerAssetName).toBe('Gildstep-1.4.0-mac-arm64.dmg')
    expect(macArm.portableAssetName).toBeNull()
    expect(macArm.sha256SumsUrl).toContain('SHA256SUMS.txt')

    const macX64 = parseReleaseAssets(assets, '1.4.0', false, 'darwin', 'x64')
    expect(macX64.installerAssetName).toBe('Gildstep-1.4.0-mac-x64.dmg')

    const win = parseReleaseAssets(assets, '1.4.0', false, 'win32', 'x64')
    expect(win.installerAssetName).toBe('Gildstep-Setup-1.4.0.exe')
    expect(win.portableAssetName).toBe('Gildstep-1.4.0-portable.exe')

    // macOS menu template
    const menu = buildMacApplicationMenuTemplate({
      locale: 'en',
      onOpenSettings: () => {},
      onRequestQuit: () => {}
    })
    const flatItems = menu.flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : []))
    expect(flatItems.some((i) => i.accelerator === 'Command+,')).toBe(true)
    expect(flatItems.some((i) => i.accelerator === 'Command+Q')).toBe(true)
    expect(flatItems.some((i) => i.accelerator === 'Command+W')).toBe(true)

    // Lazy MarketCacheDb: does NOT open or touch disk until first query
    const cacheDir = makeTempDir('gs-v14-cache-')
    const cachePath = path.join(cacheDir, 'market-cache.db')
    const lazyCache = new MarketCacheDb(cachePath, { lazyOpen: true })
    expect(lazyCache.isConnectionOpen()).toBe(false)
    expect(fs.existsSync(cachePath)).toBe(false)
    lazyCache.shrinkMemoryIfOpen() // must NOT open DB
    expect(lazyCache.isConnectionOpen()).toBe(false)
    expect(lazyCache.getBars({ market: 'US', symbol: 'AAPL' })).toEqual([])
    expect(lazyCache.isConnectionOpen()).toBe(true)
    expect(fs.existsSync(cachePath)).toBe(true)
    lazyCache.close()

    // ProxyConfigStore fail-closed propagation to newly-materialized service + markOutageBlocked (R1 P1 #3)
    const store = new ProxyConfigStore({ mode: 'system', protocol: 'http', host: '', port: 0 })
    const applied: string[] = []
    await store.applyAll({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 7890 })
    await store.applyToNewTarget({
      name: 'lazy-s3',
      updateProxyConfig: async (cfg) => {
        applied.push(`${cfg.mode}:${cfg.host}:${cfg.port}`)
      }
    })
    expect(applied).toEqual(['custom:127.0.0.1:7890'])

    store.markOutageBlocked(true)
    expect(store.isOutageBlocked()).toBe(true)
    let lateOutageFlag = false
    await store.applyToNewTarget({
      name: 'late-lazy-service',
      updateProxyConfig: async () => {},
      setProxyOutageBlocked: (blocked) => {
        lateOutageFlag = blocked
      }
    })
    expect(lateOutageFlag).toBe(true)
  })
})

describe('v1.4.0 Round 1 Adversarial Audit Regression Guards (#391/#392)', () => {
  it('P0 #1 + P0 #3 + P1 #4 + P2 #4: imports Android-shaped snapshot cleanly, cleans optional child FKs, distinguishes manual CSV vs Broker API accounts, and clears empty ai_weekly_briefs', () => {
    const dir = makeTempDir('gs-v14-r1-interop-')
    const syncFolder = path.join(dir, 'CloudDrive', 'GildstepSync')
    const backupsDir = path.join(dir, 'backups')
    const secDir = path.join(dir, 'security')
    fs.mkdirSync(secDir, { recursive: true })
    const passphrase = 'CrossPlatform-Interop-Passphrase-2026!'

    const db = new SqliteEngine(path.join(dir, 'desktop.db'))
    initializeFreshDatabase(db, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(db)
    const grp = repos.portfolio.listGroups()[0]

    // 1. P1 #4: Manual IBKR CSV account (import_preset_id='ibkr_activity', source='csv') MUST remain manual (NOT broker-API excluded)
    const accIbkrCsv = repos.portfolio.upsertAccount({
      name: 'IBKR Manual CSV',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grp.id
    })
    const aaplCsv = repos.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accIbkrCsv.id,
      groupId: grp.id
    })
    const csvEvt = repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      accountId: accIbkrCsv.id,
      assetId: aaplCsv.id,
      currency: 'USD',
      quantityScaled: 5_00000000,
      unitPriceScaled: 200_000000,
      grossAmountMinor: 100_000,
      feeMinor: 0,
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })
    db.run(
      `UPDATE ledger_events SET source = 'csv', institution_code = 'IBKR', import_preset_id = 'ibkr_activity' WHERE id = ?`,
      csvEvt.event.id
    )

    // 2. P1 #4: Empty newly-bound Schwab API account in broker-sync-config.json MUST be protected as Broker API
    const accSchwabEmpty = repos.portfolio.upsertAccount({
      name: 'Schwab API Fresh',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grp.id
    })
    fs.writeFileSync(
      path.join(secDir, 'broker-sync-config.json'),
      JSON.stringify({
        version: 1,
        providers: {
          schwab: { targetAccountId: accSchwabEmpty.id, schwabAccountHash: 'hash-123' }
        }
      }),
      'utf8'
    )
    const boundIds = readBoundBrokerApiAccountIdsFromSecurityDir(secDir)
    expect(boundIds).toContain(accSchwabEmpty.id)
    const partition = classifyBrokerApiAccounts(db, boundIds)
    expect(partition.manualAccountIds.has(accIbkrCsv.id)).toBe(true)
    expect(partition.brokerApiAccountIds.has(accSchwabEmpty.id)).toBe(true)

    // 3. P0 #1 Export check: Desktop export emits Android-compatible canonical aliases + position_entries.instrument_id
    const exported = buildNonBrokerOverwriteSnapshot(db, { extraBrokerAccountIds: boundIds })
    expect(exported.tables.instruments.every((i) => typeof i.identity_key === 'string' && typeof i.standard_symbol === 'string' && typeof i.quote_unit === 'string')).toBe(true)
    expect(exported.tables.assets.every((a) => typeof a.instrument_id === 'string' && typeof a.quote_unit === 'string')).toBe(true)
    expect(exported.tables.position_entries.every((p) => typeof p.instrument_id === 'string')).toBe(true)
    expect(exported.tables.ledger_events.every((e) => typeof e.business_date === 'string' && typeof e.recorded_at_utc === 'string')).toBe(true)

    // 4. P0 #3: Populate optional child tables referencing non-broker rows (`trade_journals`, `recurring_obligations`, `obligation_instances`, `alert_rules`, `import_rules`, `price_observations`, `watchlist`)
    db.run(
      `INSERT INTO trade_journals (id, event_id, thesis) VALUES ('tj-1', ?, 'Long term core')`,
      csvEvt.event.id
    )
    const obl = repos.obligations.upsertRecurringObligation({
      name: 'Monthly DCA',
      kind: 'dca',
      targetAssetId: aaplCsv.id,
      linkedCashAccountId: accIbkrCsv.id,
      amountMinor: 100_000,
      currency: 'USD',
      dayOfMonth: 15,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00',
      active: true
    })
    repos.obligations.ensureMonthlyInstances('2026-12-20')
    expect(obl.id).toBeTruthy()
    // Seed stale local weekly brief so we verify P2 #4 clearing when incoming `ai_weekly_briefs: []`
    db.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('ai_weekly_briefs_v1', ?, '2026-12-20T00:00:00Z')
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      JSON.stringify([{ briefId: 'stale-brief' }])
    )

    // 5. P0 #1: Build authentic Android-exported snapshot (`identity_key`, `standard_symbol`, `quote_unit`, `tracking_mode_override`, `business_date`, `recorded_at_utc`, `intraday_sequence`, `source='ocr'|'nl'|'sync'`, `event_type='HOLDINGS_SNAPSHOT'|'CORPORATE_ACTION'|'ADJUSTMENT'`)
    const androidSnapshot = {
      schemaVersion: 'gildstep_overwrite_snapshot_v1' as const,
      syncMode: 'overwrite_snapshot' as const,
      snapshotId: 'snap-android-1',
      exportedAt: '2026-12-20T18:00:00.000Z',
      sourceDeviceName: 'Pixel-9-Android',
      sourcePlatform: 'android' as const,
      baseCurrency: 'CNY' as const,
      nonBrokerOnly: true as const,
      excludedBrokerAccountCount: 0,
      counts: { accounts: 1, assets: 1, transactions: 3, weeklyBriefs: 0 },
      tables: {
        portfolio_groups: [
          { id: 'grp-and-1', name: 'Android Core', scope: 'investment', color: '#2563EB', sort_order: 0, created_at: '2026-12-01T00:00:00Z' }
        ],
        accounts: [
          {
            id: 'acc-and-1',
            name: 'Android Cash Broker',
            institution: 'Futu',
            account_type: 'broker',
            default_currency: 'USD',
            default_tracking_mode: 'transactions_full',
            is_liquid_cash: 1,
            include_in_investment: 1,
            group_id: 'grp-and-1',
            archived: 0
          }
        ],
        instruments: [
          {
            id: 'inst-and-nvda',
            identity_key: 'US:NASDAQ:stock:NVDA',
            market: 'US',
            exchange: 'NASDAQ',
            standard_symbol: 'NVDA',
            display_symbol: 'NVDA',
            asset_type: 'stock',
            name: 'NVIDIA Corp.',
            currency: 'USD',
            quote_unit: 'share',
            asset_class: 'equity_us'
          }
        ],
        assets: [
          {
            id: 'asset-and-nvda',
            instrument_id: 'inst-and-nvda',
            account_id: 'acc-and-1',
            group_id: 'grp-and-1',
            symbol: 'NVDA',
            market: 'US',
            asset_class: 'equity_us',
            name: 'NVIDIA Corp.',
            currency: 'USD',
            quote_unit: 'share',
            quote_mode: 'auto',
            tracking_mode_override: 'transactions_full',
            include_in_investment: 1,
            archived: 0
          }
        ],
        ledger_events: [
          {
            id: 'ev-and-1',
            event_type: 'OPENING_POSITION',
            business_date: '2026-12-10',
            intraday_sequence: 1,
            recorded_at_utc: '2026-12-10T10:00:00Z',
            source: 'ocr',
            content_fingerprint: 'fp-and-1'
          },
          {
            id: 'ev-and-2',
            event_type: 'HOLDINGS_SNAPSHOT',
            business_date: '2026-12-12',
            intraday_sequence: 2,
            recorded_at_utc: '2026-12-12T10:00:00Z',
            source: 'nl',
            content_fingerprint: 'fp-and-2'
          },
          {
            id: 'ev-and-3',
            event_type: 'ADJUSTMENT',
            business_date: '2026-12-14',
            intraday_sequence: 3,
            recorded_at_utc: '2026-12-14T10:00:00Z',
            source: 'sync',
            content_fingerprint: 'fp-and-3'
          }
        ],
        position_entries: [
          {
            id: 'pe-and-1',
            event_id: 'ev-and-1',
            asset_id: 'asset-and-nvda',
            instrument_id: 'inst-and-nvda',
            account_id: 'acc-and-1',
            quantity_delta_scaled: 12_00000000,
            unit_price_scaled: 135_000000,
            gross_amount_minor: 162_000,
            fee_minor: 100,
            tax_minor: 0,
            currency: 'USD',
            tx_fx_rate_micros: 7_200_000
          }
        ],
        cash_entries: [],
        cash_checkpoints: [
          {
            id: 'cc-and-1',
            account_id: 'acc-and-1',
            currency: 'USD',
            business_date: '2026-12-15',
            intraday_sequence: 1,
            observed_balance_minor: 500_000
          }
        ],
        calibration_entries: [],
        fx_rates: [],
        quotes_cache: [],
        ai_weekly_briefs: [],
        custom_strategy_tags: []
      }
    }

    fs.mkdirSync(syncFolder, { recursive: true })
    const encoded = encodeEncryptedOverwriteSnapshot(androidSnapshot, passphrase)
    fs.writeFileSync(path.join(syncFolder, SYNC_SNAPSHOT_FILENAME), encoded.frame)

    const svc = new SnapshotOverwriteService({
      getEngine: () => db,
      isDemoMode: () => false,
      backupsDir,
      getExtraBrokerAccountIds: () => readBoundBrokerApiAccountIdsFromSecurityDir(secDir)
    })

    const res = svc.executeOverwriteSync({
      direction: 'pull_overwrite_local',
      targetFolderPath: syncFolder,
      passphrase,
      confirmedOverwrite: true
    })
    expect(res.writtenAccountCount).toBe(1)
    expect(res.writtenAssetCount).toBe(1)
    expect(res.writtenTransactionCount).toBe(3)
    expect(res.preservedBrokerApiAccountCount).toBe(1)
    expect(db.pragmaForeignKeyCheck().ok).toBe(true)

    // Verify Android NVDA position imported, Schwab API empty account survived, manual IBKR CSV replaced, and stale weekly briefs cleared to [] (P2 #4)
    expect(db.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', accSchwabEmpty.id)).toBeDefined()
    expect(db.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', accIbkrCsv.id)).toBeUndefined()
    expect(db.get<{ symbol: string }>('SELECT symbol FROM assets WHERE id = ?', 'asset-and-nvda')?.symbol).toBe('NVDA')
    const briefsAfter = db.get<{ value_json: string }>(
      "SELECT value_json FROM app_meta WHERE key = 'ai_weekly_briefs_v1'"
    )
    expect(JSON.parse(briefsAfter!.value_json)).toEqual([])

    db.close()
  })

  it('P0 #4 + P0 #5 + P1 #1 + P1 #6 + P1 #7 + P1 #8: verifies USD/JPY FX math, split-adjusted dividends + income_announcements + currency, strategy tag SQL, NL fail-closed, Demo mutators, S3 unchecked test, 2 MiB AI cap, lazy MCP lock, patrol scheduler & 18 schwab_csv preset', async () => {
    const dir = makeTempDir('gs-v14-r1-ipc-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const writeGate = new WriteGate()
    const manager = new ProfileManager(paths, writeGate)
    manager.openProfile('real')

    const handlers = new Map<string, (...args: any[]) => Promise<unknown>>()
    const fakeIpc: IpcMainRegistrarLike = {
      handle: (ch, fn) => {
        handlers.set(ch, fn)
      },
      removeHandler: (ch) => {
        handlers.delete(ch)
      }
    }
    const fakeFrame = { url: 'http://localhost:5173/' } as never
    const guard = new SecurityGuard({
      lockStore: new DeviceLockStore(resolveLockConfigPath(paths.userDataDir)),
      getTrustedMainFrame: () => fakeFrame,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    const quoteSession = new QuoteSessionClient({
      session: {
        setProxy: async () => {},
        closeAllConnections: async () => {},
        fetch: async () => new Response('{}', { status: 200 })
      }
    })
    const runtime = registerIpcHandlers({
      ipcMain: fakeIpc,
      appVersion: '1.4.0',
      storagePaths: paths,
      guard,
      profileManager: manager,
      writeGateBridge: writeGate,
      quoteSessionClient: quoteSession,
      quoteService: new QuoteService({ sessionClient: quoteSession }),
      notifier: new PrivacyNotifier({
        getActiveProfile: () => manager.getActiveProfile(),
        notificationFactory: (() => ({ show: () => {} })) as never
      }),
      dialogs: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true })
      },
      windowControls: {
        minimize: () => {},
        toggleMaximize: () => false,
        close: () => {},
        isMaximized: () => false
      },
      openPathInOsExplorer: async () => '',
      broadcaster: {
        sendLockStateChanged: () => {},
        sendDbHealthChanged: () => {},
        sendQuotesUpdated: () => {},
        sendAlertTriggered: () => {},
        sendPrivacyBlurChanged: () => {}
      }
    })
    const fakeEv = { senderFrame: fakeFrame }
    const repos = runtime.getRepositories()!
    const engine = manager.getCurrentEngine()!
    const grp = repos.portfolio.listGroups()[0]

    // Seed FX: USD/CNY = 7.20, JPY/CNY = 0.05 (50,000 micros)
    repos.portfolio.saveFxBatch([
      { pair: 'USD/CNY', rateMicros: 7_200_000, quoteAt: '2026-12-20T00:00:00Z', fetchedAt: '2026-12-20T00:00:00Z', source: 'test', manualOverrideMicros: null },
      { pair: 'JPY/CNY', rateMicros: 50_000, quoteAt: '2026-12-20T00:00:00Z', fetchedAt: '2026-12-20T00:00:00Z', source: 'test', manualOverrideMicros: null }
    ])

    const accUs = repos.portfolio.upsertAccount({
      name: 'US Account',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grp.id
    })
    const accJp = repos.portfolio.upsertAccount({
      name: 'JP Cash',
      institution: 'JP Bank',
      accountType: 'bank',
      defaultCurrency: 'JPY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grp.id
    })
    const schd = repos.portfolio.upsertAsset({
      symbol: 'SCHD',
      market: 'US',
      assetClass: 'etf',
      name: 'Schwab US Div ETF',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accUs.id,
      groupId: grp.id
    })

    // Buy 100 SCHD -> regular dividend $75 (before 2:1 split) -> 2:1 split (now 200 shares) -> special dividend $50 -> future income_announcement
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-01-10',
      accountId: accUs.id,
      assetId: schd.id,
      currency: 'USD',
      quantityScaled: 100_00000000,
      unitPriceScaled: 70_000000,
      grossAmountMinor: 700_000,
      feeMinor: 0,
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })
    repos.portfolio.recordTrade({
      eventType: 'DIVIDEND',
      eventDate: '2026-03-20',
      accountId: accUs.id,
      assetId: schd.id,
      currency: 'USD',
      grossAmountMinor: 7_500,
      taxMinor: 750,
      feeMinor: 0,
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })
    repos.portfolio.recordTrade({
      eventType: 'SPLIT',
      eventDate: '2026-05-01',
      accountId: accUs.id,
      assetId: schd.id,
      currency: 'USD',
      grossAmountMinor: 0,
      splitRatioNumerator: 2,
      splitRatioDenominator: 1,
      txFxRateMicros: 7_200_000,
      note: '2:1 split',
      linkCashAccount: false
    })
    const spDiv = repos.portfolio.recordTrade({
      eventType: 'DIVIDEND',
      eventDate: '2026-08-15',
      accountId: accUs.id,
      assetId: schd.id,
      currency: 'USD',
      grossAmountMinor: 5_000,
      taxMinor: 500,
      feeMinor: 0,
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })
    engine.run('UPDATE ledger_events SET is_special_distribution = 1 WHERE id = ?', spDiv.event.id)
    // Add regular + special income_announcements rows
    engine.run(
      `INSERT INTO income_announcements (id, asset_id, kind, pay_date, per_unit_gross_scaled, estimated_total_gross_minor, currency, is_special, source, created_at)
       VALUES ('ann-reg', ?, 'dividend', '2026-12-28', 400000, 8000, 'USD', 0, 'test', '2026-12-15T00:00:00Z')`,
      schd.id
    )
    engine.run(
      `INSERT INTO income_announcements (id, asset_id, kind, pay_date, per_unit_gross_scaled, estimated_total_gross_minor, currency, is_special, source, created_at)
       VALUES ('ann-spec', ?, 'dividend', '2027-01-15', 500000, 10000, 'USD', 1, 'test', '2026-12-15T00:00:00Z')`,
      schd.id
    )

    // P0 #4 + P1 #6 + P1 #8: Dividend calendar IPC
    const divRes = (await handlers.get(IPC_CHANNELS.ANALYTICS_GET_DIVIDEND_CALENDAR_V14)!(fakeEv, {
      asOfDate: '2026-12-15'
    })) as { ok: boolean; data?: any }
    expect(divRes.ok).toBe(true)
    // Received: ($67.50 regular + $45.00 special) * 7.20 = 48600 + 32400 = 81000 CNY minor (NOT 0!)
    expect(divRes.data.totalReceived12mBaseMinor).toBe(81_000)
    // Regular split-adjusted projection: 100 pre-split * 2.0 = 200 split-adj qty -> current 200 qty => $75 gross (NOT halved to $37.50!)
    const schdYoc = divRes.data.yocSummaries.find((y: any) => y.symbol === 'SCHD')
    expect(schdYoc.currency).toBe('USD')
    expect(schdYoc.forward12mEstimatedGrossMinor).toBe(7_500)
    // Special announcement (`ann-spec`) MUST be excluded from forecast; same-month regular `ann-reg` (2026-12-28) MUST be included in BOTH total & forwardActiveMonthBuckets!
    expect(divRes.data.forwardActiveMonthBuckets.some((b: any) => b.monthKey === '2026-12')).toBe(true)
    expect(divRes.data.forwardActiveMonthBuckets.some((b: any) => b.monthKey === '2027-01')).toBe(false)

    // P0 #5: JPY 0-decimal cash conversion in What-If Stress Test (100,000 JPY * 0.05 CNY/JPY = ¥5,000 CNY = 500,000 CNY minor, NOT 5,000 CNY minor!)
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: accJp.id,
      currency: 'JPY',
      grossAmountMinor: 100_000, // ¥100,000 JPY (0-decimal!)
      txFxRateMicros: 50_000,
      linkCashAccount: true
    })
    const stressRes = (await handlers.get(IPC_CHANNELS.ANALYTICS_RUN_WHAT_IF_STRESS)!(fakeEv, {
      scenario: { scenarioId: 'flat', fxShockBpsByCurrency: { JPY: 0 } }
    })) as { ok: boolean; data?: any }
    expect(stressRes.ok).toBe(true)
    // 100,000 JPY = 5,000.00 CNY = 500,000 CNY minor
    expect(stressRes.data.currentAvailableCashBaseMinor).toBe(500_000)

    // P1 #1: Strategy Tag Save MUST NOT fail with `no such column: updated_at`
    const tagRes = (await handlers.get(IPC_CHANNELS.PORTFOLIO_SET_ASSET_STRATEGY_TAGS)!(fakeEv, {
      assetId: schd.id,
      strategyTags: ['core_long_term'],
      goalBucket: 'retirement_fund'
    })) as { ok: boolean; data?: any }
    expect(tagRes.ok).toBe(true)
    expect(tagRes.data.strategyTags).toEqual(['core_long_term'])
    expect(tagRes.data.goalBucket).toBe('retirement_fund')

    // P1 #7: NL Quick Entry MUST reject unmatched DIVIDEND and incomplete TRANSFER_INTERNAL (NEVER fabricate DEPOSIT)
    const badDivNl = (await handlers.get(IPC_CHANNELS.AGENT_CONFIRM_NL_QUICK_ENTRY)!(fakeEv, {
      accountId: accUs.id,
      draft: validateNlQuickEntryDraftV1({
        eventType: 'DIVIDEND',
        eventDate: '2026-12-15',
        symbol: 'NO_SUCH_TICKER',
        currency: 'USD',
        grossAmountStr: '50.00'
      })
    })) as { ok: boolean; error?: string }
    expect(badDivNl.ok).toBe(false)
    expect(badDivNl.error).toBe('VALIDATION_ERROR')

    const badXferNl = (await handlers.get(IPC_CHANNELS.AGENT_CONFIRM_NL_QUICK_ENTRY)!(fakeEv, {
      accountId: accUs.id,
      draft: validateNlQuickEntryDraftV1({
        eventType: 'TRANSFER_INTERNAL',
        eventDate: '2026-12-15',
        currency: 'USD',
        grossAmountStr: '100.00'
      })
    })) as { ok: boolean; error?: string }
    expect(badXferNl.ok).toBe(false)
    expect(badXferNl.error).toBe('VALIDATION_ERROR')

    // P1 #2: Lazy McpService OS lock revocation via getter
    let lazyMcpInstance: { invalidateTokensOnContextChange: (r: 'lock') => void } | null = null
    let mcpRevokedCount = 0
    const fakePmListeners = new Map<string, () => void>()
    const disposeLock = wirePowerAndIdleLock({
      guard,
      mcpService: null,
      getMcpService: () => lazyMcpInstance,
      getSettings: () => ({ lockOnSystemSleep: false, autoLockIdleMinutes: 0 }),
      powerMonitor: {
        on: (ev, cb) => fakePmListeners.set(ev, cb),
        removeListener: (ev) => fakePmListeners.delete(ev),
        getSystemIdleTime: () => 0
      }
    })
    lazyMcpInstance = {
      invalidateTokensOnContextChange: () => {
        mcpRevokedCount += 1
      }
    }
    fakePmListeners.get('lock-screen')?.()
    expect(mcpRevokedCount).toBe(1)
    disposeLock()

    // P1 #5: BackgroundScheduler calls onCheckWeeklyPatrol when unlocked
    let patrolChecked = 0
    const sched = new BackgroundScheduler({
      guard,
      notifier: new PrivacyNotifier({
        getActiveProfile: () => 'real',
        notificationFactory: (() => ({ show: () => {} })) as never
      }),
      dedupeStore: {
        hasDispatched: async () => false,
        recordDispatched: async () => {}
      },
      onRefreshQuotes: async () => {},
      onScanDueReminders: async () => [],
      onCheckWeeklyPatrol: async () => {
        patrolChecked += 1
      }
    })
    await sched.runCatchUpScan()
    expect(patrolChecked).toBe(1)

    // P1 #8: Demo Mode blocks ALL sync mutators + S3 testS3Connection works even when s3Enabled=false
    let demoActive = true
    const safeStorage = createMockSafeStorage(true)
    const syncRt = new DesktopSyncRuntime({
      securityDir: paths.securityDir,
      storagePaths: paths,
      safeStorage,
      getEngine: () => engine,
      isLocked: () => false,
      isDbReadOnly: () => false,
      isDemoMode: () => demoActive,
      s3Session: {
        setProxy: async () => {},
        closeAllConnections: async () => {},
        fetch: async () =>
          new Response(
            '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>',
            { status: 200, headers: { 'content-type': 'application/xml' } }
          )
      }
    })
    expect(() =>
      syncRt.saveS3Config({
        enabled: false,
        endpointUrl: 'https://r2.example.cloudflarestorage.com',
        bucket: 'vault',
        accessKeyId: 'AKIA123',
        secretAccessKey: 'secret123456'
      })
    ).toThrow(/DEMO_MODE_SYNC_BLOCKED|hard-blocked/i)
    expect(() => syncRt.clearS3Config()).toThrow(/DEMO_MODE_SYNC_BLOCKED|hard-blocked/i)
    await expect(syncRt.updateLegacySettings({ enabled: true })).rejects.toThrow(
      /DEMO_MODE_SYNC_BLOCKED|hard-blocked/i
    )
    await expect(syncRt.startLegacyLanServer()).rejects.toThrow(/DEMO_MODE_SYNC_BLOCKED|hard-blocked/i)

    demoActive = false
    syncRt.saveS3Config({
      enabled: false, // unchecked!
      endpointUrl: 'https://r2.example.cloudflarestorage.com',
      region: 'auto',
      bucket: 'vault-test',
      accessKeyId: 'AKIA123',
      secretAccessKey: 'secret123456'
    })
    // Should construct ephemeral transport and attempt connect instead of saying "Configure ... first"
    const s3TestRes = await syncRt.testS3Connection()
    expect(s3TestRes.message).not.toContain('Configure HTTPS S3 endpoint')

    // P1 #8: Bounded 2 MiB AI provider response cap
    const hugeBody = JSON.stringify({ choices: [{ message: { content: 'A'.repeat(2_200_000) } }] })
    await expect(
      runDirectApiKeyCompletion({
        protocol: 'openai_compatible',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        apiKey: 'sk-test-cap',
        userPrompt: 'ping',
        fetchFn: async () => new Response(hugeBody, { status: 200 })
      })
    ).rejects.toThrow(/2 MiB|cap/i)

    // P1 #8: Pure engine open holding with 0 trailing payouts returns null forecast
    const emptyTrailDiv = computeDividendCalendarAndYocV14({
      asOfDate: '2026-12-15',
      baseCurrency: 'USD',
      fxRatesMicros: { 'USD/USD': 1_000_000 },
      holdings: [
        {
          assetId: 'a-nodiv',
          symbol: 'AMZN',
          currency: 'USD',
          currentQtyScaled: 10_00000000,
          costBasisMinor: 100_000,
          taxWithholdingBps: 1000,
          trailingPayouts: [],
          announcements: []
        }
      ]
    })
    expect(emptyTrailDiv.yocSummaries[0].currency).toBe('USD')
    expect(emptyTrailDiv.yocSummaries[0].forward12mEstimatedNetMinor).toBeNull()

    // P2 #5: 18 CSV presets including schwab_csv + sample CSV + MM/DD/YYYY + option fail-closed
    expect(IMPORT_PRESET_IDS).toHaveLength(18)
    expect(IMPORT_PRESET_IDS).toContain('schwab_csv')
    const schwabSample = generateImportSampleCsv('schwab_csv')
    expect(schwabSample.fileName).toBe('gildstep-sample-schwab_csv.csv')
    const detectedSchwab = detectImportPreset(schwabSample.headers)
    expect(detectedSchwab.presetId).toBe('schwab_csv')
    const parsedSchwab = normalizePresetTable(
      'schwab_csv',
      ['Date', 'Action', 'Symbol', 'Description', 'Quantity', 'Price', 'Fees & Comm', 'Amount'],
      [
        ['10/15/2026', 'Buy', 'VOO', 'VANGUARD S&P 500 ETF', '5', '$530.20', '$0.00', '-$2,651.00'],
        ['10/20/2026', 'Buy to Open', 'AAPL 01/17/2027 200.00 C', 'CALL OPTION', '1', '$5.00', '$0.65', '-$500.65']
      ],
      { targetAccountId: accUs.id, defaultCurrency: 'USD' }
    )
    expect(parsedSchwab.normalizedRows).toHaveLength(1)
    expect(parsedSchwab.normalizedRows[0].eventDate).toBe('2026-10-15')
    expect(parsedSchwab.normalizedRows[0].grossAmountMinor).toBe(265_100)
    expect(parsedSchwab.rejectedRows).toHaveLength(1)
    expect(parsedSchwab.rejectedRows[0].errorCode).toBe('UNSUPPORTED_ASSET')

    runtime.dispose()
    manager.close()
  })

  it('R2 P1 #2: preserves protected Broker API cash_checkpoints, calibration_entries (+ reversal chain), shared portfolio_groups & instruments on pull-overwrite without FK or ON DELETE SET NULL regressions', () => {
    const dir = makeTempDir('gs-v14-r2-broker-fk-')
    const db = new SqliteEngine(path.join(dir, 'local.sqlite'))
    initializeFreshDatabase(db, { profile: 'real' })
    const repos = createRepositories(db, { writeGate: new WriteGate() })
    const syncFolder = path.join(dir, 'cloud-drive')
    const backupsDir = path.join(dir, 'backups')
    const secDir = path.join(dir, 'security')
    fs.mkdirSync(secDir, { recursive: true })
    const passphrase = 'r2-broker-fk-passphrase-2026'

    const sharedGroup = repos.portfolio.listGroups()[0]

    // Link a wealth_goal to the shared group so any accidental DELETE via `INSERT OR REPLACE`
    // on `portfolio_groups` would fire `ON DELETE SET NULL` and wipe `linked_group_id`!
    db.run(
      `INSERT INTO wealth_goals
         (id, name, category, target_amount_minor, currency, target_date, linked_group_id, created_at, updated_at)
       VALUES ('goal-r2', 'Retirement Target', 'fire', 500000000, 'CNY', '2035-12-31', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      sharedGroup.id
    )

    // Protected Broker API account (bound via broker-connections.json, sharing `sharedGroup.id`)
    const accBroker = repos.portfolio.upsertAccount({
      name: 'Schwab Protected API',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: sharedGroup.id
    })
    fs.writeFileSync(
      path.join(secDir, 'broker-sync-config.json'),
      JSON.stringify({
        providers: {
          schwab: { targetAccountId: accBroker.id, schwabAccountHash: 'hash-schwab-r2' }
        }
      }),
      'utf8'
    )

    // Manual account to be replaced by incoming snapshot
    const accManualStale = repos.portfolio.upsertAccount({
      name: 'Local Stale Manual',
      institution: 'Old Local Bank',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: sharedGroup.id
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-01',
      accountId: accManualStale.id,
      currency: 'CNY',
      grossAmountMinor: 100_000,
      linkCashAccount: true
    })

    // Shared instrument referenced by protected broker asset AND updated in incoming snapshot
    const sharedInstId = 'inst-shared-us-voo'
    db.run(
      `INSERT INTO instruments
         (id, canonical_key, market, symbol, name, currency, price_unit, asset_class, created_at, updated_at)
       VALUES (?, 'US:VOO:USD', 'US', 'VOO', 'Vanguard S&P 500 Old Name', 'USD', 'share', 'etf', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
      sharedInstId
    )
    const brokerAsset = repos.portfolio.upsertAsset({
      symbol: 'VOO',
      market: 'US',
      assetClass: 'etf',
      name: 'Vanguard S&P 500 ETF',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'calibration',
      includeInInvestment: true,
      accountId: accBroker.id,
      groupId: sharedGroup.id
    })
    db.run('UPDATE assets SET instrument_id = ? WHERE id = ?', sharedInstId, brokerAsset.id)

    // 1) Broker cash_checkpoint backed by a `source='manual'`, `institution_code=NULL` ledger_event
    // (can ONLY survive if `collectBrokerProtectedIds` collects `cash_checkpoints.event_id`!)
    db.run(
      `INSERT INTO ledger_events
         (id, event_type, event_date, seq_in_day, source, content_fingerprint, note, created_at)
       VALUES ('ev-broker-cc', 'CALIBRATION', '2026-12-10', 1, 'manual', 'fp-broker-cc', 'Broker cash checkpoint', '2026-12-10T00:00:00Z')`
    )
    db.run(
      `INSERT INTO cash_checkpoints
         (id, event_id, account_id, currency, observed_total_balance_minor, frozen_balance_minor, observed_date, seq_in_day, note)
       VALUES ('cc-broker-1', 'ev-broker-cc', ?, 'USD', 250000, 0, '2026-12-10', 1, 'Verified balance')`,
      accBroker.id
    )

    // 2) Broker calibration_entry backed by a `source='manual'`, `institution_code=NULL` ledger_event
    // PLUS a reversing event (`reverses_event_id = 'ev-broker-cal'`) to prove closure runs AFTER collection!
    db.run(
      `INSERT INTO ledger_events
         (id, event_type, event_date, seq_in_day, source, content_fingerprint, note, created_at)
       VALUES ('ev-broker-cal', 'CALIBRATION', '2026-12-11', 1, 'manual', 'fp-broker-cal', 'Broker NAV calibration', '2026-12-11T00:00:00Z')`
    )
    db.run(
      `INSERT INTO ledger_events
         (id, event_type, event_date, seq_in_day, reverses_event_id, source, content_fingerprint, note, created_at)
       VALUES ('ev-broker-cal-rev', 'REVERSAL', '2026-12-12', 1, 'ev-broker-cal', 'manual', 'fp-broker-cal-rev', 'Reversal linked to broker calibration', '2026-12-12T00:00:00Z')`
    )
    db.run(
      `INSERT INTO calibration_entries
         (id, event_id, asset_id, entry_kind, observed_date, seq_in_day, observed_balance_minor, principal_cost_minor, linked_cash_account_id, note)
       VALUES ('cal-broker-1', 'ev-broker-cal', ?, 'CALIBRATION', '2026-12-11', 1, 1500000, 1200000, ?, 'Broker asset balance')`,
      brokerAsset.id,
      accBroker.id
    )

    // Verify PUSH excludes broker cash_checkpoint, calibration_entry, AND their ledger_events!
    const pushedSnap = buildNonBrokerOverwriteSnapshot(db, {
      extraBrokerAccountIds: readBoundBrokerApiAccountIdsFromSecurityDir(secDir),
      nowIso: '2026-12-20T18:00:00.000Z'
    })
    expect(pushedSnap.tables.cash_checkpoints.some((c) => c.id === 'cc-broker-1')).toBe(false)
    expect(pushedSnap.tables.calibration_entries.some((c) => c.id === 'cal-broker-1')).toBe(false)
    expect(pushedSnap.tables.ledger_events.some((e) => e.id === 'ev-broker-cc')).toBe(false)
    expect(pushedSnap.tables.ledger_events.some((e) => e.id === 'ev-broker-cal')).toBe(false)
    expect(pushedSnap.tables.ledger_events.some((e) => e.id === 'ev-broker-cal-rev')).toBe(false)

    // Build incoming snapshot sharing the EXACT SAME `portfolio_groups.id` & `instruments.id`
    const incomingSnapshot = {
      schemaVersion: 'gildstep_overwrite_snapshot_v1' as const,
      syncMode: 'overwrite_snapshot' as const,
      nonBrokerOnly: true as const,
      snapshotId: 'snap-r2-shared-parent-1',
      exportedAt: '2026-12-20T18:05:00.000Z',
      sourceDeviceName: 'Remote-Mac',
      sourcePlatform: 'macos' as const,
      baseCurrency: 'CNY' as const,
      excludedBrokerAccountCount: 0,
      counts: { accounts: 1, assets: 1, transactions: 1, weeklyBriefs: 0 },
      tables: {
        portfolio_groups: [
          {
            id: sharedGroup.id,
            name: 'Updated Shared Core Group',
            scope: 'investment',
            color: '#10B981',
            sort_order: 0,
            is_default: 1
          }
        ],
        instruments: [
          {
            id: sharedInstId,
            canonical_key: 'US:VOO:USD',
            market: 'US',
            symbol: 'VOO',
            name: 'Vanguard S&P 500 ETF (Updated)',
            currency: 'USD',
            price_unit: 'share',
            asset_class: 'etf',
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-20T18:05:00Z'
          }
        ],
        accounts: [
          {
            id: 'acc-remote-manual-1',
            name: 'Remote Manual Broker',
            institution: 'Fidelity Manual',
            account_type: 'broker',
            default_currency: 'USD',
            is_liquid_cash: 1,
            include_in_investment: 1,
            group_id: sharedGroup.id,
            archived: 0
          }
        ],
        assets: [
          {
            id: 'asset-remote-voo',
            symbol: 'VOO',
            market: 'US',
            asset_class: 'etf',
            name: 'Vanguard S&P 500 ETF',
            currency: 'USD',
            price_unit: 'share',
            quote_mode: 'auto',
            tracking_mode: 'ledger',
            include_in_investment: 1,
            account_id: 'acc-remote-manual-1',
            group_id: sharedGroup.id,
            instrument_id: sharedInstId,
            archived: 0
          }
        ],
        ledger_events: [
          {
            id: 'ev-remote-buy-1',
            event_type: 'BUY',
            event_date: '2026-12-15',
            seq_in_day: 1,
            source: 'manual',
            content_fingerprint: 'fp-remote-buy-1',
            created_at: '2026-12-15T00:00:00Z'
          }
        ],
        position_entries: [
          {
            id: 'pe-remote-buy-1',
            event_id: 'ev-remote-buy-1',
            asset_id: 'asset-remote-voo',
            account_id: 'acc-remote-manual-1',
            group_id_snapshot: sharedGroup.id,
            include_in_investment_snapshot: 1,
            quantity_delta_scaled: 5_00000000,
            unit_price_scaled: 530_000000,
            gross_amount_minor: 265_000,
            fee_minor: 0,
            tax_minor: 0,
            currency: 'USD',
            tx_fx_rate_micros: 7_200_000,
            base_amount_minor: 1_908_000,
            pending_status: 'settled'
          }
        ],
        cash_entries: [],
        cash_checkpoints: [],
        calibration_entries: [],
        fx_rates: [],
        quotes_cache: [],
        ai_weekly_briefs: [],
        custom_strategy_tags: []
      }
    }

    fs.mkdirSync(syncFolder, { recursive: true })
    const encoded = encodeEncryptedOverwriteSnapshot(incomingSnapshot, passphrase)
    fs.writeFileSync(path.join(syncFolder, SYNC_SNAPSHOT_FILENAME), encoded.frame)

    const svc = new SnapshotOverwriteService({
      getEngine: () => db,
      isDemoMode: () => false,
      backupsDir,
      getExtraBrokerAccountIds: () => readBoundBrokerApiAccountIdsFromSecurityDir(secDir)
    })

    const pullRes = svc.executeOverwriteSync({
      direction: 'pull_overwrite_local',
      targetFolderPath: syncFolder,
      passphrase,
      confirmedOverwrite: true
    })

    expect(pullRes.preservedBrokerApiAccountCount).toBe(1)
    expect(pullRes.writtenAccountCount).toBe(1)
    expect(db.pragmaForeignKeyCheck().ok).toBe(true)

    // Both protected broker cash_checkpoint & calibration_entry AND their ledger_events (+ reversal) survived intact!
    expect(
      db.get<{ id: string; observed_total_balance_minor: number }>(
        'SELECT id, observed_total_balance_minor FROM cash_checkpoints WHERE id = ?',
        'cc-broker-1'
      )
    ).toEqual({ id: 'cc-broker-1', observed_total_balance_minor: 250000 })
    expect(
      db.get<{ id: string; observed_balance_minor: number }>(
        'SELECT id, observed_balance_minor FROM calibration_entries WHERE id = ?',
        'cal-broker-1'
      )
    ).toEqual({ id: 'cal-broker-1', observed_balance_minor: 1500000 })
    expect(db.get<{ id: string }>('SELECT id FROM ledger_events WHERE id = ?', 'ev-broker-cc')).toBeDefined()
    expect(db.get<{ id: string }>('SELECT id FROM ledger_events WHERE id = ?', 'ev-broker-cal')).toBeDefined()
    expect(db.get<{ id: string }>('SELECT id FROM ledger_events WHERE id = ?', 'ev-broker-cal-rev')).toBeDefined()

    // Shared portfolio_groups updated IN-PLACE without wiping `wealth_goals.linked_group_id` via ON DELETE SET NULL!
    expect(
      db.get<{ name: string; color: string }>(
        'SELECT name, color FROM portfolio_groups WHERE id = ?',
        sharedGroup.id
      )
    ).toEqual({ name: 'Updated Shared Core Group', color: '#10B981' })
    expect(
      db.get<{ linked_group_id: string | null }>(
        'SELECT linked_group_id FROM wealth_goals WHERE id = ?',
        'goal-r2'
      )?.linked_group_id
    ).toBe(sharedGroup.id)

    // Shared instrument updated IN-PLACE while protected broker asset & remote manual asset both remain valid
    expect(
      db.get<{ name: string }>('SELECT name FROM instruments WHERE id = ?', sharedInstId)?.name
    ).toBe('Vanguard S&P 500 ETF (Updated)')
    expect(
      db.get<{ instrument_id: string }>('SELECT instrument_id FROM assets WHERE id = ?', brokerAsset.id)
        ?.instrument_id
    ).toBe(sharedInstId)
    expect(
      db.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', accManualStale.id)
    ).toBeUndefined()
    expect(
      db.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', 'acc-remote-manual-1')
    ).toBeDefined()

    db.close()
  })
})
