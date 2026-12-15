import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COLOR_CONVENTIONS,
  MOBILE_DRAFT_KINDS,
  MOBILE_DRAFT_MAX_BYTES,
  MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS,
  MOBILE_PROJECTION_MANIFEST_FILENAME,
  type LanSyncDraftReceivedEvent,
  type MobileDraftPayloadV1,
  type MobileProjectionManifestV1
} from '../src/shared/types/domain'
import { IPC_CHANNELS, type IpcResult } from '../src/shared/types/ipc'
import {
  buildMobileDraftFileName,
  decodeHfproj,
  encodeHfdraft,
  parseLanSyncPairingUri
} from '../src/shared/engine/mobileSyncCodec'
import { detectUnmatchedTransferPairs } from '../src/shared/engine/transferMatching'
import { readZipArchiveEntries } from '../src/shared/engine/portableZipExport'
import { toScaledPrice, toScaledQty } from '../src/shared/engine/money'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import {
  ensureStorageDirectories,
  ProfileManager,
  resolveStoragePaths,
  type FolioStoragePaths
} from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import { SyncMirrorService } from '../src/main/services/sync/syncMirrorService'
import { LanSyncService } from '../src/main/services/sync/lanSyncService'
import { HealthCenterService } from '../src/main/services/diagnostics/healthCenterService'
import {
  MCP_BROKER_TRADE_TOOLS,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_WRITE_TOOLS,
  McpService
} from '../src/main/services/mcp/mcpService'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type RegisteredIpcRuntime
} from '../src/main/ipc/registerIpc'
import type { QuoteService } from '../src/main/services/quotes/quoteService'
import type { QuoteSessionClient } from '../src/main/services/quotes/sessionClient'
import type { PrivacyNotifier } from '../src/main/services/notifier'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const openLanServices: LanSyncService[] = []
const openRuntimes: RegisteredIpcRuntime[] = []
const openManagers: ProfileManager[] = []

function makeTempStorage(prefix = 'gildstep-v195-'): FolioStoragePaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(root)
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(async () => {
  while (openLanServices.length > 0) {
    const svc = openLanServices.pop()
    try {
      await svc?.stop()
    } catch {
      // ignore
    }
  }
  while (openRuntimes.length > 0) {
    const rt = openRuntimes.pop()
    try {
      rt?.dispose()
    } catch {
      // ignore
    }
  }
  while (openManagers.length > 0) {
    const pm = openManagers.pop()
    try {
      pm?.close()
    } catch {
      // ignore
    }
  }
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
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore transient Windows cleanup lag
    }
  }
})

function createMockIpcHarness(options?: {
  now?: Date
  profile?: 'real' | 'demo'
}) {
  const paths = makeTempStorage('gildstep-v195-ipc-')
  const nowDate = options?.now ?? new Date('2026-12-15T10:00:00Z')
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
  const openRes = profileManager.openProfile(options?.profile ?? 'real')
  guard.setDbHealth(openRes.health.state)

  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const s = buf.toString('utf-8')
      return s.startsWith('enc:') ? s.slice(4) : s
    }
  }

  const syncMirrorService = new SyncMirrorService({
    securityDir: paths.securityDir,
    storagePaths: paths,
    safeStorage: mockSafeStorage,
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

  const emittedEvents: Array<{ channel: string; payload: unknown }> = []
  const broadcaster = createWindowEventBroadcaster(() => ({
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      emittedEvents.push({ channel, payload })
    }
  }))

  const quoteSessionClient = {
    isProxyReady: () => true,
    applyProxyConfig: async () => undefined,
    testProxy: async () => ({ ok: true, latencyMs: 10, message: 'ok' })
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

  const notifier = {
    notify: () => undefined
  } as unknown as PrivacyNotifier

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.9.5',
    storagePaths: paths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    syncMirrorService,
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

  const fakeEvent = {
    senderFrame: fakeMainFrame
  } as unknown as IpcEventLike

  const invoke = async <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> => {
    const listener = handlers.get(channel)
    if (!listener) {
      throw new Error(`No IPC handler registered for ${channel}`)
    }
    return (await listener(fakeEvent, payload)) as IpcResult<T>
  }

  return {
    paths,
    guard,
    profileManager,
    syncMirrorService,
    runtime,
    emittedEvents,
    invoke
  }
}

function seedRichRealPortfolio(harness: ReturnType<typeof createMockIpcHarness>) {
  const repos = harness.runtime.getRepositories()!
  const defaultGroup = repos.portfolio.listGroups()[0]

  const usAccount = repos.portfolio.upsertAccount({
    name: 'Interactive Primary Vault',
    institution: 'IBKR Global',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: defaultGroup.id
  })

  const cnAccount = repos.portfolio.upsertAccount({
    name: 'CMB Treasury Cash',
    institution: 'China Merchants Bank',
    accountType: 'bank',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: defaultGroup.id
  })

  const aapl = repos.portfolio.upsertAsset({
    symbol: 'AAPL',
    market: 'US',
    assetClass: 'equity_us',
    name: 'Apple Inc.',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: usAccount.id,
    groupId: defaultGroup.id
  })

  repos.portfolio.saveFxBatch(
    [
      {
        pair: 'USD/CNY',
        rateMicros: 7_200_000,
        quoteAt: '2026-11-01T00:00:00Z',
        fetchedAt: '2026-11-01T00:00:00Z',
        source: 'test',
        manualOverrideMicros: null
      }
    ],
    '2026-11-01'
  )

  repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    eventDate: '2026-11-01',
    accountId: usAccount.id,
    linkCashAccount: true,
    grossAmountMinor: 50_000_00,
    currency: 'USD',
    txFxRateMicros: 7_200_000,
    note: 'USD brokerage funding'
  })

  const buyEv = repos.portfolio.recordTrade({
    eventType: 'BUY',
    eventDate: '2026-11-05',
    accountId: usAccount.id,
    assetId: aapl.id,
    linkCashAccount: true,
    quantityScaled: toScaledQty('100'),
    unitPriceScaled: toScaledPrice('200'),
    grossAmountMinor: 20_000_00,
    feeMinor: 5_00,
    taxMinor: 0,
    currency: 'USD',
    txFxRateMicros: 7_200_000,
    note: 'Initial AAPL buy'
  })

  repos.portfolio.saveQuotesBatch([
    {
      assetId: aapl.id,
      officialPriceScaled: toScaledPrice('225'),
      prevCloseScaled: toScaledPrice('220'),
      changeBps: 227,
      priceUnit: 'share',
      currency: 'USD',
      quoteAt: '2026-12-15T08:00:00Z',
      fetchedAt: '2026-12-15T08:00:00Z',
      source: 'test',
      manualOverridePriceScaled: null,
      manualOverrideAt: null,
      navDate: null
    }
  ])

  repos.portfolio.recordDailySnapshot('2026-11-05')
  repos.portfolio.recordDailySnapshot('2026-12-14')
  repos.portfolio.recordDailySnapshot('2026-12-15')

  const msftWl = repos.portfolio.addWatchlistItem({
    symbol: 'MSFT',
    market: 'US',
    name: 'Microsoft Corp.',
    currency: 'USD',
    priceUnit: 'share',
    assetClass: 'equity_us'
  })
  repos.portfolio.updateWatchlistItem({
    id: msftWl.id,
    latestPriceScaled: toScaledPrice('430')
  })

  repos.wealthPlanner.upsertGoal({
    name: 'Financial Independence Reserve',
    category: 'fire',
    targetAmountMinor: 5_000_000_00,
    currency: 'CNY',
    targetDate: '2035-12-31'
  })

  // Seed a research report with a personal monetary amount canary to verify strict redaction in GSPROJ v1.1!
  repos.portfolio.agentResearch.saveAnalysisResult({
    provider: 'manual_paste',
    modelLabel: 'manual',
    promptHash: 'manual',
    scope: 'investment',
    groupScopeKey: 'ALL',
    asOfDate: '2026-12-15',
    strategyLens: 'quality_growth',
    privacyMode: 'privacy_ratio_only',
    includeAmounts: false,
    rawResponseText: '{}',
    contextPackSummary: 'Test research context',
    warnings: [],
    payload: {
      schemaVersion: 1,
      title: 'Q4 Core Quality Review',
      summary:
        'Hold core quality position AAPL; canary amount $987,654.32 and CNY 123,456 in Interactive Primary Vault should be redacted.',
      marketRegime: 'neutral_constructive',
      portfolioDiagnosis: ['Core quality weight healthy'],
      actionPlan: ['Review next earnings'],
      riskWarnings: ['Valuation compression risk'],
      signals: [
        {
          symbol: 'AAPL',
          name: 'Apple Inc.',
          market: 'US',
          rawScore: 78,
          adjustedScore: 78,
          rawAction: 'watch',
          finalAction: 'watch',
          guardrailApplied: false,
          guardrailReason: null,
          confidence: 'high',
          thesis: 'Strong cash flow; ignore $987,654.32 figure',
          catalysts: ['Services growth'],
          risks: ['Valuation compression'],
          invalidationCondition: 'Gross margin falls below 40%',
          horizonDays: 30
        }
      ],
      disclaimer: 'For research purposes only.'
    }
  })

  return { repos, defaultGroup, usAccount, cnAccount, aapl, buyEv }
}

describe('Gildstep v1.9.5 Wave 1A — Color Convention, GSPROJ/GSDRAFT v1.1, LAN Sync, Transfers, ZIP, Health, Time Machine & MCP', () => {
  it('supports kr_red_blue color convention across domain types, settings IPC, and MCP preferences', async () => {
    expect(COLOR_CONVENTIONS).toContain('kr_red_blue')
    expect(MOBILE_DRAFT_KINDS).toContain('edit_activity_draft')
    expect(MOBILE_DRAFT_KINDS).toContain('reverse_activity_draft')

    const harness = createMockIpcHarness()
    const updated = await harness.invoke<{ colorConvention: string }>(
      IPC_CHANNELS.APP_UPDATE_SETTINGS,
      { colorConvention: 'kr_red_blue' }
    )
    expect(updated.ok).toBe(true)
    if (updated.ok) {
      expect(updated.data.colorConvention).toBe('kr_red_blue')
    }
  })

  it('publishes GSPROJ v1.1 (payloadVersion=2) with all 8 rich mobile fields, strictly zero personal amounts in briefs, and 16-key zero-amount manifest', async () => {
    const harness = createMockIpcHarness()
    seedRichRealPortfolio(harness)

    const syncDir = path.join(harness.paths.userDataDir, 'sync-folder')
    fs.mkdirSync(syncDir, { recursive: true })
    const passphrase = 'v195-strong-sync-passphrase!'

    await harness.syncMirrorService.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir,
      publishMobileProjection: true,
      syncPassphrase: passphrase
    })

    const pubRes = await harness.invoke<{
      status: string
      fileName: string
      manifest: MobileProjectionManifestV1
    }>(IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION, { passphrase })

    expect(pubRes.ok).toBe(true)
    if (!pubRes.ok) return
    expect(pubRes.data.status).toBe('published')

    // Verify 16-key zero-amount manifest invariant
    const manifestKeys = Object.keys(pubRes.data.manifest).sort()
    expect(manifestKeys).toEqual([...MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS].sort())

    // Read encrypted .gsproj frame from disk & decrypt
    const projPath = path.join(syncDir, 'mobile', pubRes.data.fileName)
    expect(fs.existsSync(projPath)).toBe(true)
    const rawFrame = new Uint8Array(fs.readFileSync(projPath))
    const decoded = decodeHfproj(rawFrame, passphrase)

    expect(decoded.payload.payloadVersion).toBe(2)
    expect(decoded.payload.returnCalendar?.months).toBeDefined()
    expect(Array.isArray(decoded.payload.performanceSeries)).toBe(true)
    expect((decoded.payload.performanceSeries?.length ?? 0)).toBeGreaterThanOrEqual(2)
    expect(decoded.payload.annualAttribution).toBeDefined()
    expect(decoded.payload.annualAttribution?.year).toBe('2026')
    expect((decoded.payload.recentActivities?.length ?? 0)).toBeGreaterThanOrEqual(2)
    expect(decoded.payload.watchlist?.some((w) => w.symbol === 'MSFT')).toBe(true)
    expect(decoded.payload.goalsSummary?.some((g) => g.name.includes('Independence'))).toBe(true)
    expect(decoded.payload.xraySummary).toBeDefined()
    expect(typeof decoded.payload.xraySummary?.score).toBe('number')
    expect((decoded.payload.latestResearchBriefs?.length ?? 0)).toBeGreaterThanOrEqual(1)

    // Privacy canary: strictly ZERO personal monetary figures or account names in latestResearchBriefs!
    const briefsJson = JSON.stringify(decoded.payload.latestResearchBriefs)
    expect(briefsJson).not.toContain('987,654')
    expect(briefsJson).not.toContain('123,456')
    expect(briefsJson).not.toContain('Interactive Primary Vault')
  })

  it('enforces STRICT HUMAN REVIEW for GSDRAFT v1.1 edit_activity_draft & reverse_activity_draft, commits atomically with backup + immediate .gsproj republish acknowledging draftIds', async () => {
    const harness = createMockIpcHarness()
    const { repos, usAccount, aapl, buyEv } = seedRichRealPortfolio(harness)

    const syncDir = path.join(harness.paths.userDataDir, 'sync-review')
    fs.mkdirSync(path.join(syncDir, 'inbox'), { recursive: true })
    const passphrase = 'v195-review-passphrase!'

    await harness.syncMirrorService.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir,
      publishMobileProjection: true,
      syncPassphrase: passphrase
    })

    // First publish baseline projection r1
    const basePub = await harness.invoke<{ manifest: MobileProjectionManifestV1 }>(
      IPC_CHANNELS.SYNC_PUBLISH_MOBILE_PROJECTION,
      { passphrase }
    )
    expect(basePub.ok).toBe(true)
    const baseRev = basePub.ok ? basePub.data.manifest.revision : 1

    // Add a second BUY event that we will reverse via mobile draft
    const buyToReverse = repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-11-10',
      accountId: usAccount.id,
      assetId: aapl.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('10'),
      unitPriceScaled: toScaledPrice('210'),
      grossAmountMinor: 2_100_00,
      feeMinor: 1_00,
      taxMinor: 0,
      currency: 'USD',
      txFxRateMicros: 7_200_000,
      note: 'Accidental duplicate buy'
    })

    const editDraftId = '11111111-2222-4333-8444-555555555551'
    const reverseDraftId = '11111111-2222-4333-8444-555555555552'

    const editEnvelope: MobileDraftPayloadV1 = {
      draftId: editDraftId,
      idempotencyKey: 'idem-edit-v195-1',
      deviceId: 'android01',
      createdAt: '2026-12-15T09:00:00.000Z',
      baseLedgerRevision: baseRev,
      draftKind: 'edit_activity_draft',
      payload: {
        targetEventId: buyEv.event.id,
        eventDate: '2026-11-06',
        quantityScaled: toScaledQty('110'),
        priceScaled: toScaledPrice('202'),
        amountMinor: 22_220_00,
        feeMinor: 6_00,
        taxMinor: 0,
        currency: 'USD',
        note: 'Corrected fill via mobile',
        reason: 'Fixed share count'
      }
    }

    const reverseEnvelope: MobileDraftPayloadV1 = {
      draftId: reverseDraftId,
      idempotencyKey: 'idem-reverse-v195-2',
      deviceId: 'android01',
      createdAt: '2026-12-15T09:01:00.000Z',
      baseLedgerRevision: baseRev,
      draftKind: 'reverse_activity_draft',
      payload: {
        targetEventId: buyToReverse.event.id,
        eventDate: '2026-11-10',
        currency: 'USD',
        amountMinor: 0,
        reason: 'Duplicate entry from phone'
      }
    }

    const writeDraftToInbox = (envelope: MobileDraftPayloadV1, seq: number) => {
      const encoded = encodeHfdraft({
        payload: envelope,
        passphrase,
        seq
      })
      const fileName = buildMobileDraftFileName(envelope.deviceId, seq, encoded.sha256)
      fs.writeFileSync(path.join(syncDir, 'inbox', fileName), encoded.frame)
      return fileName
    }

    writeDraftToInbox(editEnvelope, 1)
    writeDraftToInbox(reverseEnvelope, 2)

    // 1. Scanning inbox MUST ONLY stage for human review — NEVER auto-commit!
    const scanRes = await harness.invoke<{
      pendingCount: number
      items: Array<{ draftId: string; draftKind: string; status: string }>
    }>(IPC_CHANNELS.SYNC_SCAN_MOBILE_DRAFT_INBOX, { passphrase })

    expect(scanRes.ok).toBe(true)
    if (!scanRes.ok) return
    expect(scanRes.data.pendingCount).toBe(2)
    expect(scanRes.data.items.map((i) => i.draftKind)).toEqual([
      'edit_activity_draft',
      'reverse_activity_draft'
    ])

    // Verify ledger was NOT silently mutated during scan! (100 + 10 = 110 shares before commit)
    const qtyBefore = repos.portfolio.listPositions({ scope: 'investment' })[0].quantityScaled
    expect(qtyBefore).toBe(toScaledQty('110'))

    // 2. Explicit human confirmation commits both atomically + creates pre-write backup + republishes .gsproj!
    const commitRes = await harness.invoke<{
      committedCount: number
      skippedDuplicateCount: number
      acknowledgedDraftIds: string[]
      preWriteBackupPath: string | null
      republishedProjection: {
        status: string
        fileName: string
        manifest: MobileProjectionManifestV1
        acknowledgedDraftCount: number
      } | null
    }>(IPC_CHANNELS.SYNC_COMMIT_MOBILE_DRAFT_INBOX, {
      draftIds: [editDraftId, reverseDraftId],
      passphrase
    })

    expect(commitRes.ok).toBe(true)
    if (!commitRes.ok) return
    expect(commitRes.data.committedCount).toBe(2)
    expect(commitRes.data.preWriteBackupPath).toBeTruthy()
    expect(fs.existsSync(commitRes.data.preWriteBackupPath!)).toBe(true)
    expect(commitRes.data.acknowledgedDraftIds).toContain(editDraftId)
    expect(commitRes.data.acknowledgedDraftIds).toContain(reverseDraftId)

    // Verify immediate .gsproj republish converged with acknowledgedDraftIds!
    expect(commitRes.data.republishedProjection).toBeTruthy()
    expect(commitRes.data.republishedProjection!.manifest.revision).toBeGreaterThan(baseRev)
    const republishedPath = path.join(
      syncDir,
      'mobile',
      commitRes.data.republishedProjection!.fileName
    )
    const decodedAfter = decodeHfproj(new Uint8Array(fs.readFileSync(republishedPath)), passphrase)
    expect(decodedAfter.payload.acknowledgedDraftIds).toContain(editDraftId)
    expect(decodedAfter.payload.acknowledgedDraftIds).toContain(reverseDraftId)

    // Verify ledger state: original 100 edited to 110, duplicate 10 reversed -> exact 110 shares!
    const qtyAfter = repos.portfolio.listPositions({ scope: 'investment' })[0].quantityScaled
    expect(qtyAfter).toBe(toScaledQty('110'))
    const activitiesAfter = repos.wealthPlanner.listLedgerActivities({
      limit: 50,
      includeReversed: true
    }).items
    expect(activitiesAfter.some((a) => a.note === 'Corrected fill via mobile')).toBe(true)
    const reversedOriginal = activitiesAfter.find((a) => a.eventId === buyToReverse.event.id)
    expect(reversedOriginal?.isReversed).toBe(true)
  })

  it('supports opt-in debounced autoPublishMobileProjection (strictly OFF by default)', async () => {
    const harness = createMockIpcHarness()
    seedRichRealPortfolio(harness)

    const syncDir = path.join(harness.paths.userDataDir, 'sync-autopub')
    fs.mkdirSync(syncDir, { recursive: true })
    const passphrase = 'v195-autopub-passphrase!'

    // Default MUST be false
    expect(harness.syncMirrorService.getSettings().autoPublishMobileProjection).toBe(false)

    await harness.syncMirrorService.updateSettings({
      enabled: true,
      mode: 'folder',
      folderPath: syncDir,
      publishMobileProjection: true,
      autoPublishMobileProjection: false,
      syncPassphrase: passphrase
    })

    // While OFF, scheduling returns false
    const skipped = harness.syncMirrorService.scheduleAutoPublishMobileProjection({
      getEngine: () => harness.profileManager.getCurrentEngine(),
      getActiveProfile: () => harness.profileManager.getActiveProfile(),
      debounceMs: 25
    })
    expect(skipped).toBe(false)

    // Turn opt-in ON -> schedules debounced publish cleanly
    await harness.syncMirrorService.updateSettings({ autoPublishMobileProjection: true })
    let publishedCount = 0
    const donePromise = new Promise<void>((resolve, reject) => {
      const scheduled = harness.syncMirrorService.scheduleAutoPublishMobileProjection({
        getEngine: () => harness.profileManager.getCurrentEngine(),
        getActiveProfile: () => harness.profileManager.getActiveProfile(),
        debounceMs: 30,
        onPublished: () => {
          publishedCount += 1
          resolve()
        },
        onError: reject
      })
      expect(scheduled).toBe(true)
    })

    await donePromise
    expect(publishedCount).toBe(1)
    expect(fs.existsSync(path.join(syncDir, 'mobile', MOBILE_PROJECTION_MANIFEST_FILENAME))).toBe(
      true
    )
  })

  it('runs opt-in LAN Wi-Fi two-way sync server with Bearer token, 304 ETag, encrypted draft intake (human review only), rate limiting, and demo/lock blocks', async () => {
    const harness = createMockIpcHarness()
    const { usAccount } = seedRichRealPortfolio(harness)

    const passphrase = 'v195-lan-sync-passphrase!'
    await harness.syncMirrorService.updateSettings({
      enabled: true,
      mode: 'folder',
      publishMobileProjection: true,
      syncPassphrase: passphrase
    })

    const receivedEvents: LanSyncDraftReceivedEvent[] = []
    let activeProfile: 'real' | 'demo' = 'real'
    let locked = false

    const lan = new LanSyncService({
      syncMirrorService: harness.syncMirrorService,
      getActiveProfile: () => activeProfile,
      getEngine: () => harness.profileManager.getCurrentEngine(),
      isLocked: () => locked,
      onDraftReceived: (ev) => receivedEvents.push(ev),
      rateLimitPerMinute: 8,
      resolveLanIp: () => '192.168.1.42'
    })
    openLanServices.push(lan)

    // Strictly OFF by default
    expect(lan.getStatus().running).toBe(false)

    // Start on loopback + ephemeral port for hermetic testing
    const started = await lan.start({ bindHost: '127.0.0.1', port: 0, idleTimeoutMs: 60_000 })
    expect(started.running).toBe(true)
    expect(started.port).toBeGreaterThan(0)
    expect(started.pairingUri).toBeTruthy()
    expect(started.qrMatrix).toBeTruthy()

    // Pairing QR URI MUST carry lanToken & lanUrl, and NEVER carry the sync passphrase!
    expect(started.pairingUri!).not.toContain(passphrase)
    const parsedUri = parseLanSyncPairingUri(started.pairingUri!)
    expect(parsedUri.channel).toBe('lan')
    expect(parsedUri.lanToken.length).toBeGreaterThanOrEqual(32)
    expect(parsedUri.passphraseRequiredOnDevice).toBe(true)

    const baseUrl = `http://127.0.0.1:${started.port}`
    const authHeaders = { Authorization: `Bearer ${parsedUri.lanToken}` }

    // 1. Missing/wrong Bearer rejected with 401
    const unauthRes = await fetch(`${baseUrl}/api/v1/projection/manifest`)
    expect(unauthRes.status).toBe(401)
    const wrongTokRes = await fetch(`${baseUrl}/api/v1/projection/manifest`, {
      headers: { Authorization: 'Bearer wrong-token' }
    })
    expect(wrongTokRes.status).toBe(401)

    // 2. GET /api/v1/projection/manifest returns manifest + ETag, and If-None-Match -> 304!
    const manRes = await fetch(`${baseUrl}/api/v1/projection/manifest`, { headers: authHeaders })
    expect(manRes.status).toBe(200)
    const etag = manRes.headers.get('etag')
    expect(etag).toBeTruthy()
    const manifestJson = (await manRes.json()) as MobileProjectionManifestV1
    expect(manifestJson.profile).toBe('real')

    const notModRes = await fetch(`${baseUrl}/api/v1/projection/manifest`, {
      headers: { ...authHeaders, 'If-None-Match': etag! }
    })
    expect(notModRes.status).toBe(304)

    // 3. GET /api/v1/projection/latest serves decryptable GSPROJ v1.1 ciphertext!
    const latestRes = await fetch(`${baseUrl}/api/v1/projection/latest`, { headers: authHeaders })
    expect(latestRes.status).toBe(200)
    const projBytes = new Uint8Array(await latestRes.arrayBuffer())
    const decodedProj = decodeHfproj(projBytes, passphrase)
    expect(decodedProj.payload.payloadVersion).toBe(2)

    // 4. POST /api/v1/inbox/draft accepts valid .gsdraft, queues for human review (NEVER auto-commits!)
    const lanDraftId = '22222222-3333-4444-8555-666666666661'
    const lanDraftEnvelope: MobileDraftPayloadV1 = {
      draftId: lanDraftId,
      idempotencyKey: 'idem-lan-buy-1',
      deviceId: 'pixel9pro',
      createdAt: '2026-12-15T10:05:00.000Z',
      baseLedgerRevision: manifestJson.revision,
      draftKind: 'transaction_draft',
      payload: {
        eventType: 'BUY',
        eventDate: '2026-12-15',
        accountRefId: usAccount.id,
        symbol: 'AAPL',
        market: 'US',
        quantityScaled: toScaledQty('5'),
        priceScaled: toScaledPrice('225'),
        amountMinor: 1_125_00,
        currency: 'USD',
        note: 'Phone LAN draft buy'
      }
    }
    const encodedDraft = encodeHfdraft({
      payload: lanDraftEnvelope,
      passphrase,
      seq: 1
    })
    const draftFileName = buildMobileDraftFileName('pixel9pro', 1, encodedDraft.sha256)

    const postRes = await fetch(`${baseUrl}/api/v1/inbox/draft`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/octet-stream',
        'X-Gildstep-Draft-Filename': draftFileName
      },
      body: encodedDraft.frame
    })
    expect(postRes.status).toBe(201)
    expect(receivedEvents).toHaveLength(1)
    expect(receivedEvents[0].draftId).toBe(lanDraftId)

    // Verify NOT auto-committed (still 100 AAPL shares!)
    expect(
      harness.runtime.getRepositories()!.portfolio.listPositions({ scope: 'investment' })[0]
        .quantityScaled
    ).toBe(toScaledQty('100'))

    // Verify scanMobileDraftInbox finds the LAN draft for human review!
    const scannedLan = await harness.syncMirrorService.scanMobileDraftInbox({
      activeProfile: 'real',
      passphrase
    })
    expect(scannedLan.items.some((i) => i.draftId === lanDraftId)).toBe(true)

    // 5. Oversize (> 256 KiB) draft rejected with 413
    const hugeBody = new Uint8Array(MOBILE_DRAFT_MAX_BYTES + 1024)
    const oversizeRes = await fetch(`${baseUrl}/api/v1/inbox/draft`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'X-Gildstep-Draft-Filename': draftFileName
      },
      body: hugeBody
    })
    expect(oversizeRes.status).toBe(413)

    // 6. Rate limiting triggers 429 after 8 requests in window
    let got429 = false
    for (let i = 0; i < 6; i += 1) {
      const r = await fetch(`${baseUrl}/api/v1/projection/manifest`, { headers: authHeaders })
      if (r.status === 429) {
        got429 = true
        break
      }
    }
    expect(got429).toBe(true)

    // 7. Locking or switching to demo profile blocks LAN sync (403) and cannot start in demo
    await lan.stop()
    activeProfile = 'demo'
    await expect(lan.start({ bindHost: '127.0.0.1', port: 0 })).rejects.toThrow()
    activeProfile = 'real'
    locked = true
    await expect(lan.start({ bindHost: '127.0.0.1', port: 0 })).rejects.toThrow()
  })

  it('detects unmatched cross-account transfers deterministically and links them atomically preserving cash balances & net external cashflow', async () => {
    // 1. Pure engine matching rules
    const pairs = detectUnmatchedTransferPairs(
      [
        {
          eventId: 'out-1',
          eventType: 'WITHDRAW',
          eventDate: '2026-12-10',
          accountId: 'acc-bank',
          accountName: 'Bank',
          currency: 'CNY',
          amountMinor: 100_000_00,
          note: 'Bank wire transfer out'
        },
        {
          eventId: 'in-1',
          eventType: 'DEPOSIT',
          eventDate: '2026-12-11',
          accountId: 'acc-broker',
          accountName: 'Broker',
          currency: 'CNY',
          amountMinor: 100_000_00,
          note: 'Brokerage transfer in'
        },
        // Same-account pair must be ignored
        {
          eventId: 'out-same',
          eventType: 'WITHDRAW',
          eventDate: '2026-12-10',
          accountId: 'acc-bank',
          currency: 'USD',
          amountMinor: 5_000_00
        },
        {
          eventId: 'in-same',
          eventType: 'DEPOSIT',
          eventDate: '2026-12-10',
          accountId: 'acc-bank',
          currency: 'USD',
          amountMinor: 5_000_00
        },
        // > 3 days apart must be ignored
        {
          eventId: 'out-far',
          eventType: 'WITHDRAW',
          eventDate: '2026-12-01',
          accountId: 'acc-bank',
          currency: 'HKD',
          amountMinor: 20_000_00
        },
        {
          eventId: 'in-far',
          eventType: 'DEPOSIT',
          eventDate: '2026-12-08',
          accountId: 'acc-broker',
          currency: 'HKD',
          amountMinor: 20_000_00
        }
      ],
      { maxDayGap: 3 }
    )

    expect(pairs).toHaveLength(1)
    expect(pairs[0].outflowLeg.eventId).toBe('out-1')
    expect(pairs[0].inflowLeg.eventId).toBe('in-1')
    expect(pairs[0].dayGap).toBe(1)
    expect(pairs[0].confidenceScore).toBeGreaterThanOrEqual(80)

    // 2. End-to-end SQLite IPC scan + atomic linkTransferPairs
    const harness = createMockIpcHarness()
    const { repos, usAccount, cnAccount } = seedRichRealPortfolio(harness)

    // Seed initial CNY cash in cnAccount
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-01',
      accountId: cnAccount.id,
      linkCashAccount: true,
      grossAmountMinor: 200_000_00,
      currency: 'CNY',
      note: 'Salary deposit'
    })

    // Record unlinked external withdraw from cnAccount + external deposit into usAccount (CNY) 1 day later
    const outEv = repos.portfolio.recordTrade({
      eventType: 'WITHDRAW',
      eventDate: '2026-12-10',
      accountId: cnAccount.id,
      linkCashAccount: true,
      grossAmountMinor: 50_000_00,
      currency: 'CNY',
      note: 'Transfer to broker'
    })
    const inEv = repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-11',
      accountId: usAccount.id,
      linkCashAccount: true,
      grossAmountMinor: 50_000_00,
      currency: 'CNY',
      note: 'Transfer from bank'
    })

    const cashBefore = new Map(
      repos.portfolio.listCashBalances().map((c) => [`${c.accountId}:${c.currency}`, c.totalMinor])
    )

    const scanRes = await harness.invoke<{ pairs: Array<{ outflowLeg: { eventId: string }; inflowLeg: { eventId: string } }> }>(
      IPC_CHANNELS.WEALTH_SCAN_UNMATCHED_TRANSFERS,
      { maxDayGap: 3 }
    )
    expect(scanRes.ok).toBe(true)
    if (!scanRes.ok) return
    expect(scanRes.data.pairs).toHaveLength(1)
    expect(scanRes.data.pairs[0].outflowLeg.eventId).toBe(outEv.event.id)
    expect(scanRes.data.pairs[0].inflowLeg.eventId).toBe(inEv.event.id)

    const linkRes = await harness.invoke<{
      linkedCount: number
      preWriteBackupPath: string | null
      receipts: Array<{ transferEventId: string; transferPairId: string }>
    }>(IPC_CHANNELS.WEALTH_LINK_TRANSFER_PAIRS, {
      pairs: [{ outflowEventId: outEv.event.id, inflowEventId: inEv.event.id }]
    })
    expect(linkRes.ok).toBe(true)
    if (!linkRes.ok) return
    expect(linkRes.data.linkedCount).toBe(1)
    expect(linkRes.data.preWriteBackupPath).toBeTruthy()
    expect(fs.existsSync(linkRes.data.preWriteBackupPath!)).toBe(true)

    // Cash balances MUST stay 100% identical before & after linking!
    const cashAfter = new Map(
      repos.portfolio.listCashBalances().map((c) => [`${c.accountId}:${c.currency}`, c.totalMinor])
    )
    expect(cashAfter.get(`${cnAccount.id}:CNY`)).toBe(cashBefore.get(`${cnAccount.id}:CNY`))
    expect(cashAfter.get(`${usAccount.id}:CNY`)).toBe(cashBefore.get(`${usAccount.id}:CNY`))

    // Re-scanning now yields 0 unmatched transfer pairs!
    const rescan = await harness.invoke<{ pairs: unknown[] }>(
      IPC_CHANNELS.WEALTH_SCAN_UNMATCHED_TRANSFERS,
      { maxDayGap: 3 }
    )
    expect(rescan.ok).toBe(true)
    if (rescan.ok) {
      expect(rescan.data.pairs).toHaveLength(0)
    }
  })

  it('exports a valid zero-dependency portable readable ZIP bundle containing all 7 files and strictly ZERO secrets', async () => {
    const harness = createMockIpcHarness()
    seedRichRealPortfolio(harness)

    // Inject proxy config canary to prove preferences.json never leaks proxy/credentials/PINs/passphrases!
    const repos = harness.runtime.getRepositories()!
    repos.portfolio.updateSettings({
      colorConvention: 'kr_red_blue',
      proxy: {
        mode: 'custom',
        protocol: 'http',
        host: '198.51.100.77',
        port: 7890
      }
    })

    const outZipPath = path.join(harness.paths.userDataDir, 'exports', 'portable-v195.zip')
    const exportRes = await harness.invoke<{
      filePath: string
      sizeBytes: number
      entryCount: number
      entries: string[]
      exportedAt: string
    }>(IPC_CHANNELS.BACKUP_EXPORT_PORTABLE_DATA_BUNDLE, { outputPath: outZipPath })

    expect(exportRes.ok).toBe(true)
    if (!exportRes.ok) return
    expect(exportRes.data.filePath).toBe(path.resolve(outZipPath))
    expect(exportRes.data.entryCount).toBe(7)
    expect(exportRes.data.entries).toEqual([
      'manifest.json',
      'accounts.csv',
      'assets.csv',
      'ledger_events.csv',
      'goals.json',
      'watchlist.json',
      'preferences.json'
    ])

    const zipBytes = new Uint8Array(fs.readFileSync(outZipPath))
    expect(exportRes.data.sizeBytes).toBe(zipBytes.byteLength)
    // Valid PKZIP local file header signature PK\x03\x04
    expect(zipBytes[0]).toBe(0x50)
    expect(zipBytes[1]).toBe(0x4b)
    expect(zipBytes[2]).toBe(0x03)
    expect(zipBytes[3]).toBe(0x04)

    // Verify valid SHA-256 non-empty output
    const actualHash = crypto.createHash('sha256').update(zipBytes).digest('hex')
    expect(actualHash).toMatch(/^[0-9a-f]{64}$/)

    // Extract & inspect every file via pure CRC32+inflate reader
    const entries = readZipArchiveEntries(zipBytes)
    expect(entries.size).toBe(7)
    const decodeUtf8 = (name: string) => new TextDecoder('utf-8').decode(entries.get(name)!)

    const manifest = JSON.parse(decodeUtf8('manifest.json')) as { counts: { accounts: number; assets: number } }
    expect(manifest.counts.accounts).toBeGreaterThanOrEqual(2)
    expect(manifest.counts.assets).toBeGreaterThanOrEqual(1)
    expect(decodeUtf8('accounts.csv')).toContain('Interactive Primary Vault')
    expect(decodeUtf8('assets.csv')).toContain('AAPL')
    expect(decodeUtf8('ledger_events.csv')).toContain('BUY')
    expect(decodeUtf8('goals.json')).toContain('Financial Independence Reserve')
    expect(decodeUtf8('watchlist.json')).toContain('MSFT')

    const prefs = JSON.parse(decodeUtf8('preferences.json')) as Record<string, unknown>
    expect(prefs.colorConvention).toBe('kr_red_blue')
    // STRICTLY ZERO proxy host/port, PINs, passphrases, or tokens!
    const allExtractedText = Array.from(entries.keys())
      .map((k) => decodeUtf8(k))
      .join('\n')
    expect(allExtractedText).not.toContain('198.51.100.77')
    expect(allExtractedText).not.toContain('"proxy"')
    expect(allExtractedText).not.toContain('passphrase')
  })

  it('persists Saved Custom CSV Mapping Profiles CRUD in app_meta', async () => {
    const harness = createMockIpcHarness()

    const listEmpty = await harness.invoke<unknown[]>(IPC_CHANNELS.IMPORT_LIST_CUSTOM_MAPPINGS)
    expect(listEmpty.ok).toBe(true)
    if (listEmpty.ok) expect(listEmpty.data).toEqual([])

    const saved = await harness.invoke<{ id: string; name: string; defaultCurrency: string }>(
      IPC_CHANNELS.IMPORT_SAVE_CUSTOM_MAPPING,
      {
        name: 'Custom Broker Export',
        mapping: {
          eventDateCol: 0,
          eventTypeCol: 1,
          symbolCol: 2,
          quantityCol: 3,
          unitPriceCol: 4,
          feeCol: 5
        },
        feeHandling: 'source_included',
        defaultCurrency: 'HKD'
      }
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.data.name).toBe('Custom Broker Export')
    expect(saved.data.defaultCurrency).toBe('HKD')

    // Update existing profile by ID
    const updated = await harness.invoke<{ id: string; name: string }>(
      IPC_CHANNELS.IMPORT_SAVE_CUSTOM_MAPPING,
      {
        id: saved.data.id,
        name: 'Custom Broker Export v2',
        mapping: {
          eventDateCol: 0,
          symbolCol: 1,
          grossAmountCol: 2
        },
        feeHandling: 'rule_added_bps',
        defaultCurrency: 'USD'
      }
    )
    expect(updated.ok).toBe(true)
    if (updated.ok) expect(updated.data.name).toBe('Custom Broker Export v2')

    const listOne = await harness.invoke<Array<{ id: string; name: string }>>(
      IPC_CHANNELS.IMPORT_LIST_CUSTOM_MAPPINGS
    )
    expect(listOne.ok).toBe(true)
    if (listOne.ok) {
      expect(listOne.data).toHaveLength(1)
      expect(listOne.data[0].name).toBe('Custom Broker Export v2')
    }

    const del = await harness.invoke<{ deleted: boolean }>(
      IPC_CHANNELS.IMPORT_DELETE_CUSTOM_MAPPING,
      { id: saved.data.id }
    )
    expect(del.ok).toBe(true)
    if (del.ok) expect(del.data.deleted).toBe(true)

    const listAfter = await harness.invoke<unknown[]>(IPC_CHANNELS.IMPORT_LIST_CUSTOM_MAPPINGS)
    expect(listAfter.ok).toBe(true)
    if (listAfter.ok) expect(listAfter.data).toEqual([])
  })

  it('aggregates Unified Health Center issues across all 5 categories with persistent dismiss/restore', async () => {
    const harness = createMockIpcHarness({ now: new Date('2026-12-15T10:00:00Z') })
    const { repos, defaultGroup, usAccount, cnAccount } = seedRichRealPortfolio(harness)

    // 1. Trigger `prices` issue: add a held HK stock with NO quote
    const hkAsset = repos.portfolio.upsertAsset({
      symbol: '00700',
      market: 'HK',
      assetClass: 'equity_hk',
      name: 'Tencent Holdings',
      currency: 'HKD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: usAccount.id,
      groupId: defaultGroup.id
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      accountId: usAccount.id,
      assetId: hkAsset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty('50'),
      unitPriceScaled: toScaledPrice('400'),
      grossAmountMinor: 20_000_00,
      currency: 'HKD',
      txFxRateMicros: 920_000
    })
    // Notice HKD/CNY FX rate is also missing -> triggers `fx` issue!

    // 2. Trigger `transfers` issue: unmatched same-currency transfer legs
    repos.portfolio.recordTrade({
      eventType: 'WITHDRAW',
      eventDate: '2026-12-10',
      accountId: cnAccount.id,
      linkCashAccount: true,
      grossAmountMinor: 10_000_00,
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-11',
      accountId: usAccount.id,
      linkCashAccount: true,
      grossAmountMinor: 10_000_00,
      currency: 'CNY'
    })
    // Also cnAccount now has negative cash (-10,000 CNY) -> triggers `accounts` issue!

    const summaryRes = await harness.invoke<{
      totalActiveCount: number
      dismissedCount: number
      countsByCategory: Record<string, number>
      issues: Array<{ id: string; category: string; dismissed: boolean }>
    }>(IPC_CHANNELS.DIAGNOSTICS_GET_HEALTH_CENTER)

    expect(summaryRes.ok).toBe(true)
    if (!summaryRes.ok) return
    expect(summaryRes.data.countsByCategory.prices).toBeGreaterThanOrEqual(1)
    expect(summaryRes.data.countsByCategory.fx).toBeGreaterThanOrEqual(1)
    expect(summaryRes.data.countsByCategory.transfers).toBeGreaterThanOrEqual(1)
    expect(summaryRes.data.countsByCategory.accounts).toBeGreaterThanOrEqual(1)
    expect(summaryRes.data.totalActiveCount).toBeGreaterThanOrEqual(4)

    // Dismiss one issue and verify persistence across a fresh HealthCenterService instance
    const targetIssue = summaryRes.data.issues.find((i) => i.category === 'prices')!
    const dismissedRes = await harness.invoke<{
      dismissedCount: number
      issues: Array<{ id: string; dismissed: boolean }>
    }>(IPC_CHANNELS.DIAGNOSTICS_DISMISS_HEALTH_ISSUE, { issueId: targetIssue.id })

    expect(dismissedRes.ok).toBe(true)
    if (!dismissedRes.ok) return
    expect(dismissedRes.data.dismissedCount).toBe(1)
    expect(dismissedRes.data.issues.find((i) => i.id === targetIssue.id)?.dismissed).toBe(true)

    const freshService = new HealthCenterService({
      getEngine: () => harness.profileManager.getCurrentEngine(),
      getRepos: () => harness.runtime.getRepositories(),
      nowProvider: () => new Date('2026-12-15T10:00:00Z')
    })
    expect(freshService.getHealthCenter().dismissedCount).toBe(1)

    // Restore issue
    const restoredRes = await harness.invoke<{
      dismissedCount: number
      issues: Array<{ id: string; dismissed: boolean }>
    }>(IPC_CHANNELS.DIAGNOSTICS_RESTORE_HEALTH_ISSUE, { issueId: targetIssue.id })
    expect(restoredRes.ok).toBe(true)
    if (restoredRes.ok) {
      expect(restoredRes.data.dismissedCount).toBe(0)
      expect(restoredRes.data.issues.find((i) => i.id === targetIssue.id)?.dismissed).toBe(false)
    }
  })

  it('replays historical Portfolio Time Machine holdings accurately as of any past date with zero fabricated prices', async () => {
    const harness = createMockIpcHarness()
    const { repos, defaultGroup, usAccount, aapl } = seedRichRealPortfolio(harness)

    // Add a second stock bought later (2026-12-01) with NO historical price on 2026-12-05
    const nvda = repos.portfolio.upsertAsset({
      symbol: 'NVDA',
      market: 'US',
      assetClass: 'equity_us',
      name: 'NVIDIA Corp.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: usAccount.id,
      groupId: defaultGroup.id
    })

    // Partial sell of 40 AAPL on 2026-12-02 (leaves 60 AAPL)
    repos.portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-12-02',
      accountId: usAccount.id,
      assetId: aapl.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('40'),
      unitPriceScaled: toScaledPrice('215'),
      grossAmountMinor: 8_600_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Buy 20 NVDA on 2026-12-03
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-03',
      accountId: usAccount.id,
      assetId: nvda.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('20'),
      unitPriceScaled: toScaledPrice('140'),
      grossAmountMinor: 2_800_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Record historical price observation for AAPL on 2026-11-20 ($210)
    const aaplLatest = repos.portfolio.getAssetById(aapl.id)!
    repos.portfolio.recordPriceObservation({
      instrumentId: aaplLatest.instrumentId!,
      tradeDate: '2026-11-20',
      observedAt: '2026-11-20T16:00:00Z',
      firstAvailableAt: '2026-11-20T16:00:00Z',
      priceScaled: toScaledPrice('210'),
      currency: 'USD',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'hist'
    })

    // Date 1: 2026-11-02 (BEFORE AAPL buy -> 0 holdings, $50k cash)
    const beforeBuy = await harness.invoke<{
      asOfDate: string
      holdings: unknown[]
      totalCashBaseMinor: number
    }>(IPC_CHANNELS.PORTFOLIO_GET_HOLDINGS_AS_OF_DATE, {
      asOfDate: '2026-11-02',
      scope: 'net_worth'
    })
    expect(beforeBuy.ok).toBe(true)
    if (beforeBuy.ok) {
      expect(beforeBuy.data.holdings).toHaveLength(0)
      expect(beforeBuy.data.totalCashBaseMinor).toBeGreaterThan(0)
    }

    // Date 2: 2026-11-25 (100 AAPL held, NO NVDA yet!)
    const nov25 = await harness.invoke<{
      holdings: Array<{
        symbol: string
        quantityScaled: number
        marketPriceScaled: number | null
        missingPrice: boolean
      }>
    }>(IPC_CHANNELS.PORTFOLIO_GET_HOLDINGS_AS_OF_DATE, {
      asOfDate: '2026-11-25',
      scope: 'investment'
    })
    expect(nov25.ok).toBe(true)
    if (nov25.ok) {
      expect(nov25.data.holdings).toHaveLength(1)
      expect(nov25.data.holdings[0].symbol).toBe('AAPL')
      expect(nov25.data.holdings[0].quantityScaled).toBe(toScaledQty('100'))
      expect(nov25.data.holdings[0].marketPriceScaled).toBe(toScaledPrice('210'))
      expect(nov25.data.holdings[0].missingPrice).toBe(false)
    }

    // Date 3: 2026-12-05 (60 AAPL + 20 NVDA; NVDA has NO observation -> missingPrice=true, zero fabricated valuation!)
    const dec05 = await harness.invoke<{
      missingPriceCount: number
      holdings: Array<{
        symbol: string
        quantityScaled: number
        missingPrice: boolean
        marketValueBaseMinor: number | null
      }>
    }>(IPC_CHANNELS.PORTFOLIO_GET_HOLDINGS_AS_OF_DATE, {
      asOfDate: '2026-12-05',
      scope: 'investment'
    })
    expect(dec05.ok).toBe(true)
    if (dec05.ok) {
      expect(dec05.data.holdings).toHaveLength(2)
      const aaplRow = dec05.data.holdings.find((h) => h.symbol === 'AAPL')!
      const nvdaRow = dec05.data.holdings.find((h) => h.symbol === 'NVDA')!
      expect(aaplRow.quantityScaled).toBe(toScaledQty('60'))
      expect(nvdaRow.quantityScaled).toBe(toScaledQty('20'))
      expect(nvdaRow.missingPrice).toBe(true)
      expect(nvdaRow.marketValueBaseMinor).toBeNull()
      expect(dec05.data.missingPriceCount).toBe(1)
    }
  })

  it('upgrades MCP manage_asset_or_account (dryRun + batchItems) and get_data_diagnostics (Health Center + unmatched transfers) while keeping exact 46-tool contract', async () => {
    // Exact MCP tool count contract: 46 = 32 read + 10 write + 2 destructive + 2 broker_trade
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(32)
    expect(MCP_WRITE_TOOLS).toHaveLength(10)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_BROKER_TRADE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(46)

    const paths = makeTempStorage('gildstep-v195-mcp-')
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const nowDate = new Date('2026-12-15T10:00:00Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_200_000,
          quoteAt: '2026-12-01T00:00:00Z',
          fetchedAt: '2026-12-01T00:00:00Z',
          source: 'test',
          manualOverrideMicros: null
        }
      ],
      '2026-12-01'
    )
    const healthCenterService = new HealthCenterService({
      getEngine: () => engine,
      getRepos: () => repos,
      nowProvider: () => nowDate
    })

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => null,
      isPackaged: false,
      devOrigin: 'http://localhost:5173',
      packagedRendererRoot: null
    })
    guard.setDbHealth('healthy')

    const backupSpy = vi.fn(async () => ({ backupPath: path.join(paths.userDataDir, 'mock-backup.db') }))

    const mcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '1.9.5',
      guard,
      nowProvider: () => nowDate,
      withAuthorizedRepos: (fn) =>
        fn({
          ...repos,
          healthCenterService,
          createPreWriteBackup: backupSpy
        })
    })

    await mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      httpEnabled: false
    })

    const accountsBefore = repos.portfolio.listAccounts({ includeArchived: true }).length
    const assetsBefore = repos.portfolio.listAssets({ includeArchived: true }).length

    // 1. Batch onboarding with dryRun: true -> ZERO DB mutations & ZERO pre-write backup!
    const batchArgs = {
      dryRun: true,
      batchItems: [
        {
          entityKind: 'account',
          refKey: 'schwab-main',
          name: 'Schwab Main',
          institution: 'Charles Schwab',
          accountType: 'broker',
          defaultCurrency: 'USD'
        },
        {
          entityKind: 'asset',
          accountRef: 'schwab-main',
          symbol: 'VOO',
          market: 'US',
          name: 'Vanguard S&P 500 ETF',
          currency: 'USD',
          openingQuantityScaled: toScaledQty('15'),
          openingUnitPriceScaled: toScaledPrice('520'),
          openingAmountMinor: 7_800_00,
          openingDate: '2026-12-10'
        }
      ]
    }

    const dryRes = await mcp.handleToolCall('manage_asset_or_account', batchArgs, {
      callerAuthOk: true
    })
    expect(dryRes.ok).toBe(true)
    if (dryRes.ok) {
      expect(dryRes.data.dryRun).toBe(true)
      expect(dryRes.data.batch).toBe(true)
      expect(dryRes.data.summaryCounts).toMatchObject({
        totalItems: 2,
        wouldCreateAccounts: 1,
        wouldCreateAssets: 1,
        wouldRecordOpeningHoldings: 1
      })
      expect(dryRes.data.backupPath).toBeNull()
    }
    expect(backupSpy).not.toHaveBeenCalled()
    expect(repos.portfolio.listAccounts({ includeArchived: true }).length).toBe(accountsBefore)
    expect(repos.portfolio.listAssets({ includeArchived: true }).length).toBe(assetsBefore)

    // 2. Real batch commit (dryRun: false) creates account + asset + OPENING_POSITION trade!
    const commitRes = await mcp.handleToolCall(
      'manage_asset_or_account',
      { ...batchArgs, dryRun: false },
      { callerAuthOk: true }
    )
    if (!commitRes.ok) {
      throw new Error(`commitRes failed: ${JSON.stringify(commitRes)}`)
    }
    expect(commitRes.ok).toBe(true)
    if (commitRes.ok) {
      expect(commitRes.data.dryRun).toBe(false)
      expect(commitRes.data.summaryCounts).toMatchObject({
        createdAccounts: 1,
        createdAssets: 1,
        recordedOpeningHoldings: 1
      })
    }
    expect(backupSpy).toHaveBeenCalledTimes(1)
    expect(repos.portfolio.listAccounts({ includeArchived: true }).length).toBe(accountsBefore + 1)
    expect(repos.portfolio.listAssets({ includeArchived: true }).length).toBe(assetsBefore + 1)
    const positions = repos.portfolio.listPositions({ scope: 'investment' })
    expect(positions.some((p) => p.asset.symbol === 'VOO' && p.quantityScaled === toScaledQty('15'))).toBe(
      true
    )

    // 3. get_data_diagnostics returns unified healthCenterSummary & unmatchedTransferCount
    const diagRes = await mcp.handleToolCall('get_data_diagnostics', {}, { callerAuthOk: true })
    expect(diagRes.ok).toBe(true)
    if (diagRes.ok) {
      const hc = diagRes.data.healthCenterSummary as {
        totalActiveCount: number
        countsByCategory: Record<string, number>
      }
      expect(hc).toBeTruthy()
      expect(hc.countsByCategory.prices).toBeGreaterThanOrEqual(1) // VOO has no quote yet
      expect(typeof diagRes.data.unmatchedTransferCount).toBe('number')
    }

    // 4. Privacy mode strips sensitive params from healthCenterSummary
    await mcp.updateSettings({ accessMode: 'privacy_ratio_only' })
    const privDiagRes = await mcp.handleToolCall('get_data_diagnostics', {}, { callerAuthOk: true })
    expect(privDiagRes.ok).toBe(true)
    if (privDiagRes.ok) {
      const hc = privDiagRes.data.healthCenterSummary as {
        topIssues: Array<Record<string, unknown>>
      }
      expect(hc.topIssues.length).toBeGreaterThan(0)
      expect(hc.topIssues[0].params).toBeUndefined()
    }
  })
})
