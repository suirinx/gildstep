import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IPC_CHANNELS,
  type BenchmarkRefreshResult,
  type FundDisclosureRefreshResult,
  type ImportBenchmarkPointsResult,
  type IpcResult,
  type McpGetStatusResponse,
  type McpRotateTokenResult,
  type PickAndPreviewCsvResponse,
  type PreviewPasteCsvResponse,
  type Refresh13fResult,
  type RefreshIntelFeedsResult,
  type RevalidateCsvPreviewResponse,
  type VerifyEmergencyKitResult,
  type WatchlistRefreshResult
} from '../../src/shared/types/ipc'
import type {
  AlertEventRecord,
  AssetReviewDrawerData,
  AssetTaxonomyAssignmentRecord,
  BenchmarkComparisonResult,
  BenchmarkDefinitionRecord,
  BootstrapState,
  BuyAndHoldComparisonResult,
  DbHealthStatus,
  EmergencyKitExportResult,
  FundDisclosureRecord,
  HeatmapAndRiskResult,
  HoldingContributionResult,
  ImportRuleRecord,
  IncomeAnnouncementRecord,
  IncomeCalendarResult,
  InstrumentRecord,
  IntelFeedSourceRecord,
  IntelItemRecord,
  KolPortfolioRecord,
  KolSimulationResult,
  LedgerEventWithEntries,
  LookthroughResult,
  OcrParseResult,
  OcrSettingsRecord,
  PendingFundSubscriptionItem,
  PortfolioSummary,
  PriceObservationRecord,
  QuickCheckinCommitResult,
  QuickCheckinDraft,
  QuoteRefreshResult,
  SankeyAndXrayResult,
  SecurityStatus,
  ShareCardWhitelistPayload,
  StatementRemainingInfo,
  StressAndCorrelationBundle,
  SyncPullResult,
  TaxonomyBreakdownResult,
  TaxonomyDimensionRecord,
  TaxonomyNodeRecord,
  TaxonomyOverviewResult,
  TaxonomyRebalanceResult,
  WatchlistItemRecord
} from '../../src/shared/types/domain'
import { ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import {
  SecurityGuard,
  type IpcEventLike,
  type SenderFrameLike
} from '../../src/main/security/guard'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { IntelService } from '../../src/main/services/intel/intelService'
import { OcrService } from '../../src/main/services/ocr/ocrService'
import { McpService } from '../../src/main/services/mcp/mcpService'
import { EmergencyKitService } from '../../src/main/services/emergency/emergencyKitService'
import { SyncMirrorService, type WebdavFetchFn } from '../../src/main/services/sync/syncMirrorService'
import { PrivacyNotifier } from '../../src/main/services/notifier'
import {
  createGuardWriteGateBridge,
  registerIpcHandlers,
  type DesktopDialogsLike,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type RendererEventBroadcaster
} from '../../src/main/ipc/registerIpc'

interface TestHarness {
  tmpDir: string
  trustedEvent: IpcEventLike
  guard: SecurityGuard
  profileManager: ProfileManager
  runtime: RegisteredIpcRuntime
  quoteService: QuoteService
  intelService: IntelService
  ocrService: OcrService
  mcpService: McpService
  emergencyKitService: EmergencyKitService
  syncMirrorService: SyncMirrorService
  handlers: Map<
    string,
    (event: IpcEventLike, payload?: unknown, clientContext?: unknown) => Promise<IpcResult<unknown>>
  >
  invoke: <T = unknown>(
    channel: string,
    payload?: unknown,
    event?: IpcEventLike,
    clientContext?: { expectedProfile?: 'real' | 'demo'; expectedGeneration?: number }
  ) => Promise<IpcResult<T>>
  emitted: {
    lock: SecurityStatus[]
    dbHealth: DbHealthStatus[]
    quotes: QuoteRefreshResult[]
    alerts: AlertEventRecord[]
    privacy: boolean[]
  }
  shownNotifications: Array<{ title: string; body: string }>
  openedExplorerPaths: string[]
  setDialogs: (overrides: Partial<DesktopDialogsLike>) => void
  cleanup: () => void
}

function createHarness(options?: {
  sessionFetch?: ElectronSessionLike['fetch']
  sessionSetProxy?: ElectronSessionLike['setProxy']
  intelSessionFetch?: ElectronSessionLike['fetch']
  byokSessionFetch?: ElectronSessionLike['fetch']
  webdavFetchImpl?: WebdavFetchFn
  initialProfile?: 'real' | 'demo'
}): TestHarness {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-ipc-test-'))
  const storagePaths = resolveStoragePaths(tmpDir)
  const lockStore = new DeviceLockStore(resolveLockConfigPath(storagePaths.userDataDir))

  const trustedFrame: SenderFrameLike = {
    url: 'http://localhost:5173/index.html',
    processId: 1,
    routingId: 1
  }
  const trustedEvent: IpcEventLike = { senderFrame: trustedFrame }

  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => trustedFrame,
    isPackaged: false,
    devOrigin: 'http://localhost:5173'
  })

  const writeGateBridge = createGuardWriteGateBridge(guard)
  const profileManager = new ProfileManager(storagePaths, writeGateBridge)
  const openRes = profileManager.openProfile(options?.initialProfile ?? 'real', {
    demoAnchorDate: '2026-12-11'
  })
  guard.setDbHealth(openRes.health.state)

  const mockSession: ElectronSessionLike = {
    fetch:
      options?.sessionFetch ??
      vi.fn(async () => new Response(JSON.stringify({ data: { f43: 1520.0, f57: '600519', f60: 1500.0, f86: 1796958000 } }), { status: 200 })),
    setProxy: options?.sessionSetProxy ?? vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
  const quoteSessionClient = new QuoteSessionClient({ session: mockSession })
  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => Date.parse('2026-12-11T04:00:00.000Z')
  })

  const mockIntelSession: ElectronSessionLike = {
    fetch:
      options?.intelSessionFetch ??
      vi.fn(async () => new Response('<rss><channel></channel></rss>', { status: 200 })),
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
  const intelService = new IntelService({
    session: mockIntelSession,
    nowProvider: () => new Date('2026-12-11T04:00:00.000Z'),
    secMinIntervalMs: 0
  })

  const mockByokSession: ElectronSessionLike = {
    fetch:
      options?.byokSessionFetch ??
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
  const ocrService = new OcrService({
    securityDir: storagePaths.securityDir,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf-8'),
      decryptString: (b: Buffer) => b.toString('utf-8').replace(/^enc:/, '')
    },
    byokSession: mockByokSession,
    nowProvider: () => new Date('2026-12-11T04:00:00.000Z')
  })

  let runtimeRef: RegisteredIpcRuntime | null = null
  const mcpService = new McpService({
    securityDir: storagePaths.securityDir,
    guard,
    withAuthorizedRepos: (fn) => {
      const repos = runtimeRef?.getRepositories()
      if (!repos) {
        throw new Error('Active database repositories are unavailable')
      }
      return fn(repos)
    },
    nowProvider: () => new Date('2026-12-11T04:00:00.000Z')
  })

  const emergencyKitService = new EmergencyKitService({
    kdfIterations: 10_000,
    nowProvider: () => new Date('2026-12-11T04:00:00.000Z')
  })

  const syncMirrorService = new SyncMirrorService({
    securityDir: storagePaths.securityDir,
    storagePaths,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf-8'),
      decryptString: (b: Buffer) => b.toString('utf-8').replace(/^enc:/, '')
    },
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    webdavFetchImpl: options?.webdavFetchImpl,
    nowProvider: () => new Date('2026-12-11T04:00:00.000Z')
  })

  const shownNotifications: Array<{ title: string; body: string }> = []
  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => true,
      create: (opts) => {
        shownNotifications.push({ title: opts.title, body: opts.body })
        return { show: vi.fn() }
      }
    }
  })

  const emitted = {
    lock: [] as SecurityStatus[],
    dbHealth: [] as DbHealthStatus[],
    quotes: [] as QuoteRefreshResult[],
    alerts: [] as AlertEventRecord[],
    privacy: [] as boolean[]
  }

  const broadcaster: RendererEventBroadcaster = {
    sendLockStateChanged: (s) => emitted.lock.push(s),
    sendDbHealthChanged: (h) => emitted.dbHealth.push(h),
    sendQuotesUpdated: (q) => emitted.quotes.push(q),
    sendAlertTriggered: (a) => emitted.alerts.push(a),
    sendPrivacyBlurChanged: (b) => emitted.privacy.push(b)
  }

  const handlers = new Map<
    string,
    (event: IpcEventLike, payload?: unknown, clientContext?: unknown) => Promise<IpcResult<unknown>>
  >()
  const ipcMain: IpcMainRegistrarLike = {
    handle: (channel, listener) => {
      handlers.set(
        channel,
        listener as (
          event: IpcEventLike,
          payload?: unknown,
          clientContext?: unknown
        ) => Promise<IpcResult<unknown>>
      )
    },
    removeHandler: (channel) => {
      handlers.delete(channel)
    }
  }

  let currentDialogs: DesktopDialogsLike = {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true })
  }

  const openedExplorerPaths: string[] = []
  let maximized = false

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '0.1.0-test',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    intelService,
    ocrService,
    mcpService,
    emergencyKitService,
    syncMirrorService,
    notifier,
    dialogs: {
      showOpenDialog: (opts) => currentDialogs.showOpenDialog(opts),
      showSaveDialog: (opts) => currentDialogs.showSaveDialog(opts)
    },
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: () => {
        maximized = !maximized
        return maximized
      },
      close: vi.fn(),
      isMaximized: () => maximized
    },
    openPathInOsExplorer: async (dirPath) => {
      openedExplorerPaths.push(dirPath)
      return ''
    },
    broadcaster,
    nowProvider: () => new Date('2026-12-11T04:00:00.000Z')
  })
  runtimeRef = runtime

  const invoke = async <T = unknown>(
    channel: string,
    payload?: unknown,
    event: IpcEventLike = trustedEvent,
    clientContext?: { expectedProfile?: 'real' | 'demo'; expectedGeneration?: number }
  ): Promise<IpcResult<T>> => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`IPC channel not registered: ${channel}`)
    }
    return (await handler(event, payload, clientContext)) as IpcResult<T>
  }

  return {
    tmpDir,
    trustedEvent,
    guard,
    profileManager,
    runtime,
    quoteService,
    intelService,
    ocrService,
    mcpService,
    emergencyKitService,
    syncMirrorService,
    handlers,
    invoke,
    emitted,
    shownNotifications,
    openedExplorerPaths,
    setDialogs: (overrides) => {
      currentDialogs = { ...currentDialogs, ...overrides }
    },
    cleanup: () => {
      void mcpService.stop()
      runtime.dispose()
      profileManager.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

describe('IPC Router end-to-end (registerIpcHandlers + SqliteEngine + SecurityGuard)', () => {
  const harnesses: TestHarness[] = []

  const track = (h: TestHarness): TestHarness => {
    harnesses.push(h)
    return h
  }

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.cleanup()
    }
  })

  it('registers EVERY SINGLE channel in IPC_CHANNELS (0 missing) and rejects untrusted senders', async () => {
    const h = track(createHarness())

    const expectedChannels = Object.values(IPC_CHANNELS)
    for (const ch of expectedChannels) {
      expect(h.handlers.has(ch)).toBe(true)
    }
    expect(h.handlers.size).toBe(expectedChannels.length)

    // Untrusted frame rejected even on ping & security:getStatus
    const untrusted: IpcEventLike = { senderFrame: { url: 'https://evil.example.com' } }
    expect(await h.invoke(IPC_CHANNELS.APP_PING, undefined, untrusted)).toMatchObject({
      ok: false,
      error: 'UNAUTHORIZED_SENDER'
    })
    expect(await h.invoke(IPC_CHANNELS.SECURITY_GET_STATUS, undefined, untrusted)).toMatchObject({
      ok: false,
      error: 'UNAUTHORIZED_SENDER'
    })

    expect(await h.invoke(IPC_CHANNELS.APP_GET_LOCALE, undefined, untrusted)).toMatchObject({
      ok: false, error: 'UNAUTHORIZED_SENDER'
    })
    expect(await h.invoke(IPC_CHANNELS.APP_SET_LOCALE, 'en', untrusted)).toMatchObject({
      ok: false, error: 'UNAUTHORIZED_SENDER'
    })
    expect(await h.invoke(IPC_CHANNELS.APP_SET_LOCALE, { preference: 'en' })).toMatchObject({
      ok: false, error: 'VALIDATION_ERROR'
    })
    expect(await h.invoke(IPC_CHANNELS.APP_SET_LOCALE, 'fr')).toMatchObject({
      ok: false, error: 'VALIDATION_ERROR'
    })
    expect(await h.invoke(IPC_CHANNELS.APP_SET_LOCALE, 'en')).toMatchObject({
      ok: true, data: { preference: 'en', resolvedLocale: 'en' }
    })
    h.guard.setDbHealth('corrupted_readonly')
    expect(await h.invoke(IPC_CHANNELS.APP_GET_LOCALE)).toMatchObject({
      ok: true, data: { resolvedLocale: 'en' }
    })
    h.guard.setDbHealth('healthy')
    expect((await h.invoke(IPC_CHANNELS.APP_SET_LOCALE, 'zh-CN')).ok).toBe(true)

    // Trusted ping succeeds
    expect(await h.invoke(IPC_CHANNELS.APP_PING)).toMatchObject({ ok: true, data: 'pong' })
  })

  it('runs complete vertical spine: bootstrap -> trade -> overview -> card repayment -> auto backup -> lock gate -> .gsbackup export & restore reconciliation', async () => {
    const h = track(createHarness())

    // 1. Bootstrap (unlocked)
    const boot = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_GET_BOOTSTRAP)
    expect(boot.ok).toBe(true)
    if (!boot.ok) return
    expect(boot.data.dbHealth.state).toBe('healthy')
    expect(boot.data.settings?.baseCurrency).toBe('CNY')
    expect(boot.data.dataSources.some((d) => d.id === 'exchangerate_api')).toBe(true)

    // 2. Get default investment group & create broker account + stock asset
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!
    expect(invGroup).toBeDefined()

    const accRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '招商证券主户',
      institution: '招商证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(accRes.ok).toBe(true)
    if (!accRes.ok) return
    const accountId = accRes.data.id

    const assetRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 10_000_000_000,
      allowFractional: false,
      includeInInvestment: true,
      accountId
    })
    expect(assetRes.ok).toBe(true)
    if (!assetRes.ok) return
    const assetId = assetRes.data.id

    // 3. Deposit 10,000 CNY -> BUY 3,000 + fee 5 (1000 shares @ 3.00)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'DEPOSIT',
          eventDate: '2026-12-01',
          accountId,
          cashAccountId: accountId,
          linkCashAccount: true,
          grossAmountMinor: 1_000_000,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)

    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'BUY',
          eventDate: '2026-12-02',
          accountId,
          assetId,
          cashAccountId: accountId,
          linkCashAccount: true,
          quantityScaled: 100_000_000_000, // 1000 shares
          unitPriceScaled: 3_000_000, // 3.00 CNY
          grossAmountMinor: 300_000,
          feeMinor: 500,
          taxMinor: 0,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)

    // Set manual quote = 3.00 so overview values cleanly
    expect(
      (
        await h.invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, {
          assetId,
          priceScaled: 3_000_000
        })
      ).ok
    ).toBe(true)

    const ov1 = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    expect(ov1.ok).toBe(true)
    if (!ov1.ok) return
    expect(ov1.data.cashTotalBaseMinor).toBe(699_500) // 6,995.00
    expect(ov1.data.netWorthBaseMinor).toBe(999_500) // 9,995.00

    // 4. Credit card statement 1,000 -> pay 400 -> remaining 600, cash 6,595, net worth 8,995
    const cardAccRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '招行信用卡',
      institution: '招商银行',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: invGroup.id
    })
    expect(cardAccRes.ok).toBe(true)
    if (!cardAccRes.ok) return

    const cardRes = await h.invoke<{ id: string }>(IPC_CHANNELS.OBLIGATIONS_UPSERT_CARD, {
      accountId: cardAccRes.data.id,
      cardName: '招行经典白',
      issuer: '招商银行',
      last4: '8888',
      creditLimitMinor: 10_000_000,
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: accountId,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })
    expect(cardRes.ok).toBe(true)
    if (!cardRes.ok) return

    const stmtRes = await h.invoke<{ id: string }>(IPC_CHANNELS.OBLIGATIONS_UPSERT_STATEMENT, {
      cardId: cardRes.data.id,
      cycleKey: '2026-12',
      statementDate: '2026-12-05',
      dueDate: '2026-12-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: accountId,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 100_000,
      adjustmentsMinor: 0,
      unbilledAmountMinor: 0
    })
    expect(stmtRes.ok).toBe(true)
    if (!stmtRes.ok) return

    const repayRes = await h.invoke(IPC_CHANNELS.OBLIGATIONS_RECORD_REPAYMENT, {
      targetKind: 'card_statement',
      cardId: cardRes.data.id,
      statementId: stmtRes.data.id,
      cashAccountId: accountId,
      billCurrency: 'CNY',
      billOffsetMinor: 40_000,
      cashCurrency: 'CNY',
      cashDeductedMinor: 40_000,
      fxRateMicros: 1_000_000,
      paidDate: '2026-12-10',
      idempotencyKey: 'ipc-repay-001'
    })
    expect(repayRes.ok).toBe(true)

    const ovAfterRepay = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    expect(ovAfterRepay.ok).toBe(true)
    if (!ovAfterRepay.ok) return
    expect(ovAfterRepay.data.cashTotalBaseMinor).toBe(659_500) // 6,995 - 400
    expect(ovAfterRepay.data.creditCardDebtBaseMinor).toBe(60_000) // 1,000 - 400
    expect(ovAfterRepay.data.netWorthBaseMinor).toBe(899_500) // 6,595 + 3,000 - 600

    // 5. Auto VACUUM INTO backup
    const snapBackup = await h.invoke<{ fileName: string; fullPath: string }>(
      IPC_CHANNELS.BACKUP_CREATE_AUTO
    )
    expect(snapBackup.ok).toBe(true)

    // 6. Setup PIN -> Lock -> Bootstrap strips settings, Overview returns LOCKED!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })).ok).toBe(true)
    expect((await h.invoke(IPC_CHANNELS.SECURITY_LOCK)).ok).toBe(true)

    expect((await h.invoke(IPC_CHANNELS.APP_GET_LOCALE)).ok).toBe(true)
    expect(await h.invoke(IPC_CHANNELS.APP_SET_LOCALE, 'en')).toMatchObject({
      ok: false, error: 'LOCKED'
    })
    const lockedBoot = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_GET_BOOTSTRAP)
    expect(lockedBoot.ok).toBe(true)
    if (lockedBoot.ok) {
      expect(lockedBoot.data.security.isLocked).toBe(true)
      expect(lockedBoot.data.settings).toBeNull() // ZERO settings/financial metadata while locked!
    }

    const lockedOverview = await h.invoke(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth'
    })
    expect(lockedOverview).toMatchObject({ ok: false, error: 'LOCKED' })
    expect('data' in lockedOverview).toBe(false)

    // 7. Unlock -> Export encrypted .gsbackup -> mutate ledger -> Restore .gsbackup -> exact reconciliation!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)

    const encryptedPath = path.join(h.tmpDir, 'export.gsbackup')
    h.setDialogs({
      showSaveDialog: async () => ({ canceled: false, filePath: encryptedPath })
    })
    const exportRes = await h.invoke<{ filePath: string; sizeBytes: number }>(
      IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED,
      { passphrase: 'StrongPassword!2026' }
    )
    expect(exportRes.ok).toBe(true)
    expect(fs.existsSync(encryptedPath)).toBe(true)

    // Mutate ledger AFTER backup (withdraw 2,000)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'WITHDRAW',
          eventDate: '2026-12-11',
          accountId,
          cashAccountId: accountId,
          linkCashAccount: true,
          grossAmountMinor: 200_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)

    const ovMutated = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    expect(ovMutated.ok).toBe(true)
    if (ovMutated.ok) {
      expect(ovMutated.data.cashTotalBaseMinor).toBe(459_500)
    }

    // Restore from encrypted .gsbackup -> reverts cleanly back to 659,500 cash & 60,000 debt!
    const restoreRes = await h.invoke<BootstrapState>(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: encryptedPath,
      passphrase: 'StrongPassword!2026'
    })
    expect(restoreRes.ok).toBe(true)

    const ovRestored = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    expect(ovRestored.ok).toBe(true)
    if (ovRestored.ok) {
      expect(ovRestored.data.cashTotalBaseMinor).toBe(659_500)
      expect(ovRestored.data.creditCardDebtBaseMinor).toBe(60_000)
      expect(ovRestored.data.netWorthBaseMinor).toBe(899_500)
    }
  })

  it('aborts monthly report, encrypted backup, and CSV ledger exports WITHOUT creating any file if locked mid-flight (Review Focus #5)', async () => {
    const h = track(createHarness())
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '135790' })).ok).toBe(true)

    const reportPath = path.join(h.tmpDir, 'should-not-exist-report.md')
    const hfbackupPath = path.join(h.tmpDir, 'should-not-exist.gsbackup')
    const csvPath = path.join(h.tmpDir, 'should-not-exist.csv')

    // Case 1: Lock happens while Monthly Report save dialog is awaiting user
    h.setDialogs({
      showSaveDialog: async () => {
        h.guard.lock()
        return { canceled: false, filePath: reportPath }
      }
    })
    const reportRes = await h.invoke(IPC_CHANNELS.BACKUP_EXPORT_MONTHLY_REPORT, {
      scope: 'net_worth',
      periodLabel: '2026-12',
      privacyBlur: false
    })
    expect(reportRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect('data' in reportRes).toBe(false)
    expect(fs.existsSync(reportPath)).toBe(false)

    // Unlock and test Case 2: Encrypted backup export locked mid-flight
    await h.guard.unlock('135790')
    h.setDialogs({
      showSaveDialog: async () => {
        h.guard.lock()
        return { canceled: false, filePath: hfbackupPath }
      }
    })
    const fvRes = await h.invoke(IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED, {
      passphrase: 'StrongPassword!2026'
    })
    expect(fvRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(fs.existsSync(hfbackupPath)).toBe(false)

    // Unlock and test Case 3: CSV export locked mid-flight
    await h.guard.unlock('135790')
    h.setDialogs({
      showSaveDialog: async () => {
        h.guard.lock()
        return { canceled: false, filePath: csvPath }
      }
    })
    const csvRes = await h.invoke(IPC_CHANNELS.CSV_EXPORT_LEDGER, {})
    expect(csvRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(fs.existsSync(csvPath)).toBe(false)
  })

  it('switches profiles cleanly, suppresses OS notifications in demo, and refreshes quotes/alerts through quotesSession', async () => {
    const h = track(createHarness({ initialProfile: 'demo' }))

    // Verify demo profile seeded cleanly and has assets
    const demoAssets = await h.invoke<Array<{ id: string; symbol: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_ASSETS
    )
    expect(demoAssets.ok).toBe(true)
    if (demoAssets.ok) {
      expect(demoAssets.data.length).toBeGreaterThan(0)
    }

    // Trigger alerts in demo profile -> OS notifications MUST be suppressed!
    await h.invoke(IPC_CHANNELS.ALERTS_EVALUATE_NOW)
    expect(h.shownNotifications).toHaveLength(0)

    // Switch to real profile cleanly
    const switched = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')
    expect(switched.ok).toBe(true)
    if (switched.ok) {
      expect(switched.data.activeProfile).toBe('real')
      expect(switched.data.dbHealth.state).toBe('healthy')
    }

    // Open whitelisted backups folder succeeds
    const openOk = await h.invoke(IPC_CHANNELS.WINDOW_OPEN_PATH, { target: 'backups' })
    expect(openOk.ok).toBe(true)
    expect(h.openedExplorerPaths).toHaveLength(1)

    // Real profile: add CN_A asset + price_above alert rule -> quotes:refreshNow persists quote,
    // broadcasts QUOTES_UPDATED & ALERT_TRIGGERED, and sends amount-free OS notification!
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!
    const accRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '股票账户',
      institution: '华泰证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(accRes.ok).toBe(true)
    if (!accRes.ok) return

    const assetRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accRes.data.id
    })
    expect(assetRes.ok).toBe(true)
    if (!assetRes.ok) return

    const ruleRes = await h.invoke(IPC_CHANNELS.ALERTS_UPSERT_RULE, {
      name: '茅台突破1500',
      kind: 'price_above',
      assetId: assetRes.data.id,
      thresholdValue: 1_500_000_000,
      cooldownMinutes: 60,
      enabled: true
    })
    expect(ruleRes.ok).toBe(true)

    const quoteRefresh = await h.invoke<QuoteRefreshResult>(IPC_CHANNELS.QUOTES_REFRESH_NOW)
    expect(quoteRefresh.ok).toBe(true)
    if (quoteRefresh.ok) {
      expect(quoteRefresh.data.updatedCount).toBe(1)
    }
    expect(h.emitted.quotes.length).toBeGreaterThanOrEqual(1)
    expect(h.emitted.alerts.length).toBe(1)
    expect(h.shownNotifications).toHaveLength(1)
    expect(`${h.shownNotifications[0].title} ${h.shownNotifications[0].body}`).not.toMatch(
      /[¥￥$€£]|1520|1500/
    )
  })

  it('requires device lock unlock before recovery restore even when DB is corrupted_readonly', async () => {
    const h = track(createHarness())

    // Create a clean auto backup first, then enable PIN
    const snap = await h.invoke<{ fullPath: string }>(IPC_CHANNELS.BACKUP_CREATE_AUTO)
    expect(snap.ok).toBe(true)
    if (!snap.ok) return

    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '987654' })).ok).toBe(true)

    // Simulate corrupted_readonly state while locked
    h.guard.setDbHealth('corrupted_readonly')
    h.guard.lock()

    // Recovery restore MUST still fail with LOCKED while locked
    const blockedRestore = await h.invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: snap.data.fullPath
    })
    expect(blockedRestore).toMatchObject({ ok: false, error: 'LOCKED' })

    // Unlock with PIN -> recovery restore succeeds & transitions dbHealth back to healthy!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '987654' })).ok).toBe(true)
    const okRestore = await h.invoke<BootstrapState>(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: snap.data.fullPath
    })
    expect(okRestore.ok).toBe(true)
    if (okRestore.ok) {
      expect(okRestore.data.dbHealth.state).toBe('healthy')
      expect(h.guard.getDbHealth()).toBe('healthy')
    }
  })

  it('suppresses quote/alert IPC pushes when locked, aborts cross-profile in-flight quote writes, and lists inactive cards/recurring rules', async () => {
    let pendingGate: Promise<void> | null = null
    const gateResolvers: Array<() => void> = []
    const controlledFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (pendingGate) {
        const gate = pendingGate
        pendingGate = null
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => reject(new DOMException('Aborted', 'AbortError'))
          if (init?.signal?.aborted) {
            onAbort()
            return
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true })
          void gate.then(() => {
            init?.signal?.removeEventListener('abort', onAbort)
            resolve()
          })
        })
      }
      return new Response(
        JSON.stringify({ data: { f43: 1550.0, f57: '600519', f60: 1500.0, f86: 1765436400 } }),
        { status: 200 }
      )
    })

    const h = track(createHarness({ sessionFetch: controlledFetch }))

    // Setup account, CN_A asset, alert rule, inactive credit card, and inactive recurring obligation
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

    const cashAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '主账户',
      institution: '招商银行',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const cardAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '停用信用卡户',
      institution: '招商银行',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: invGroup.id
    })
    expect(cashAcc.ok && cardAcc.ok).toBe(true)
    if (!cashAcc.ok || !cardAcc.ok) return

    const asset = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: cashAcc.data.id
    })
    expect(asset.ok).toBe(true)
    if (!asset.ok) return

    // Paused (active: false) card & recurring obligation MUST remain visible in list IPCs
    expect(
      (
        await h.invoke(IPC_CHANNELS.OBLIGATIONS_UPSERT_CARD, {
          accountId: cardAcc.data.id,
          cardName: '已停用测试卡',
          issuer: '招商银行',
          last4: '1111',
          creditLimitMinor: 5_000_000,
          currency: 'CNY',
          statementDay: 5,
          dueDayType: 'fixed_day',
          dueDayValue: 25,
          dueMonthOffset: 'same_month',
          defaultCashAccountId: cashAcc.data.id,
          repayMode: 'manual',
          remindDays: [3],
          remindTimeHhmm: '09:00',
          active: false
        })
      ).ok
    ).toBe(true)

    expect(
      (
        await h.invoke(IPC_CHANNELS.OBLIGATIONS_UPSERT_RECURRING, {
          name: '已停用定投',
          kind: 'dca',
          linkedCashAccountId: cashAcc.data.id,
          amountMinor: 100_000,
          currency: 'CNY',
          dayOfMonth: 10,
          repayMode: 'manual',
          remindDays: [1],
          remindTimeHhmm: '09:00',
          active: false
        })
      ).ok
    ).toBe(true)

    const cardsList = await h.invoke<Array<{ cardName: string; active: boolean }>>(
      IPC_CHANNELS.OBLIGATIONS_LIST_CARDS
    )
    expect(cardsList.ok).toBe(true)
    if (cardsList.ok) {
      expect(cardsList.data.some((c) => c.cardName === '已停用测试卡' && !c.active)).toBe(true)
    }

    const recurringList = await h.invoke<Array<{ name: string; active: boolean }>>(
      IPC_CHANNELS.OBLIGATIONS_LIST_RECURRING
    )
    expect(recurringList.ok).toBe(true)
    if (recurringList.ok) {
      expect(recurringList.data.some((r) => r.name === '已停用定投' && !r.active)).toBe(true)
    }

    // Add price alert rule, lock the app, then run background refresh -> ZERO IPC quote/alert pushes while locked!
    expect(
      (
        await h.invoke(IPC_CHANNELS.ALERTS_UPSERT_RULE, {
          name: '茅台突破1500',
          kind: 'price_above',
          assetId: asset.data.id,
          thresholdValue: 1_500_000_000,
          cooldownMinutes: 60,
          enabled: true
        })
      ).ok
    ).toBe(true)

    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '556677' })).ok).toBe(true)
    h.guard.lock()
    h.emitted.quotes.length = 0
    h.emitted.alerts.length = 0

    await h.runtime.refreshQuotesAndEvaluateAlerts()
    expect(h.emitted.quotes).toHaveLength(0)
    expect(h.emitted.alerts).toHaveLength(0)

    // Unlock and verify cross-profile abort: switch profile while quote fetch is paused in flight
    await h.guard.unlock('556677')
    h.emitted.quotes.length = 0
    pendingGate = new Promise<void>((resolve) => {
      gateResolvers.push(resolve)
    })
    const inFlightRefresh = h.runtime.refreshQuotesAndEvaluateAlerts()

    // Switch from 'real' to 'demo' while real's quote HTTP request is still awaiting
    const switchRes = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(switchRes.ok).toBe(true)

    // Release the old 'real' quote HTTP response -> must NOT overwrite demo quotes or broadcast!
    for (const resolve of gateResolvers) resolve()
    await inFlightRefresh
    expect(h.emitted.quotes).toHaveLength(0)
    const demoQuotes = await h.invoke<Array<{ assetId: string }>>(IPC_CHANNELS.QUOTES_LIST)
    expect(demoQuotes.ok).toBe(true)
    if (demoQuotes.ok) {
      expect(demoQuotes.data.some((q) => q.assetId === asset.data.id)).toBe(false)
    }
  })

  it('enforces unified DB lifecycle mutex, file_locked refusal, and post-drain lock abort (Invariant:)', async () => {
    const h = track(createHarness())
    const snap = await h.invoke<{ fullPath: string }>(IPC_CHANNELS.BACKUP_CREATE_AUTO)
    expect(snap.ok).toBe(true)
    if (!snap.ok) return

    // 1. Invariant: Refuses restore when dbHealth === 'file_locked'
    h.guard.setDbHealth('file_locked')
    vi.spyOn(h.profileManager, 'getCurrentHealth').mockReturnValue({
      state: 'file_locked',
      profile: 'real',
      dbPath: h.profileManager.paths.realDbPath,
      engineKind: 'node:sqlite',
      quarantineDir: null,
      writeGate: 'frozen_readonly',
      errorCode: 'DB_FILE_LOCKED',
      message: 'Locked by AV',
      detectedSchemaVersion: 1,
      expectedSchemaVersion: 1
    })
    const lockedFileRestore = await h.invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: snap.data.fullPath
    })
    expect(lockedFileRestore).toMatchObject({ ok: false, error: 'DB_FILE_LOCKED' })
    vi.restoreAllMocks()
    h.guard.setDbHealth('healthy')

    // 2. Invariant: Unified lifecycle mutex acquired BEFORE openDialog blocks double restore AND concurrent retryOpen
    let releasePicker!: () => void
    const pickerGate = new Promise<void>((resolve) => {
      releasePicker = resolve
    })
    h.setDialogs({
      showOpenDialog: async () => {
        await pickerGate
        return { canceled: true, filePaths: [] }
      }
    })

    const firstRestore = h.invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {})
    const secondRestore = await h.invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: snap.data.fullPath
    })
    const concurrentRetry = await h.invoke(IPC_CHANNELS.BACKUP_RETRY_OPEN)
    expect(secondRestore).toMatchObject({ ok: false, error: 'CONFLICT' })
    expect(concurrentRetry).toMatchObject({ ok: false, error: 'CONFLICT' })

    releasePicker()
    expect(await firstRestore).toMatchObject({ ok: false, error: 'CANCELLED' })

    // 3. Invariant: System lock during enterDraining() aborts restore BEFORE closing/swapping live DB!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })).ok).toBe(true)
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!
    const postSnapAccount = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: 'PostBackupLiveAccount',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(postSnapAccount.ok).toBe(true)

    // Hold an active write slot so enterDraining() waits, then lock mid-drain!
    let releaseActiveWrite!: () => void
    const activeWritePromise = h.guard.runWrite(
      () =>
        new Promise<void>((resolve) => {
          releaseActiveWrite = resolve
        })
    )

    const restoreWhileDraining = h.invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: snap.data.fullPath
    })
    // Wait a tick for restore to enter enterDraining()
    await new Promise((r) => setTimeout(r, 25))
    expect(h.guard.getWriteGate()).toBe('draining')
    h.guard.lock()
    releaseActiveWrite()
    await activeWritePromise

    expect(await restoreWhileDraining).toMatchObject({ ok: false, error: 'LOCKED' })

    // Unlock and confirm live DB was NOT replaced (PostBackupLiveAccount still exists!)
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)
    const liveAccounts = await h.invoke<Array<{ name: string }>>(IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS)
    expect(liveAccounts.ok).toBe(true)
    if (liveAccounts.ok) {
      expect(liveAccounts.data.some((a) => a.name === 'PostBackupLiveAccount')).toBe(true)
    }

    // 4. Invariant: Lock AFTER Phase 4 closes `startEngine` (aborting in beforeSwapCommitCheck)
    // MUST reopen `startProfile` so `profileManager` NEVER stays stuck with a closed DB handle!
    const liveEngineBeforeClose = h.profileManager.getCurrentEngine()!
    const origClose = liveEngineBeforeClose.close.bind(liveEngineBeforeClose)
    let lockedOnClose = false
    liveEngineBeforeClose.close = () => {
      origClose()
      if (!lockedOnClose) {
        lockedOnClose = true
        h.guard.lock()
      }
    }
    const postPhase4Aborted = await h.invoke(IPC_CHANNELS.BACKUP_RESTORE_FROM_FILE, {
      filePath: snap.data.fullPath
    })
    expect(lockedOnClose).toBe(true)
    expect(postPhase4Aborted).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(h.profileManager.getCurrentEngine()?.isOpen()).toBe(true)
    expect(h.guard.getDbHealth()).toBe('healthy')
    expect(h.guard.getWriteGate()).toBe('open')

    // Unlock and verify the reopened DB handle is immediately queryable without app restart!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)
    const accountsAfterReopen = await h.invoke<Array<{ name: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS
    )
    expect(accountsAfterReopen.ok).toBe(true)
    if (accountsAfterReopen.ok) {
      expect(accountsAfterReopen.data.some((a) => a.name === 'PostBackupLiveAccount')).toBe(true)
    }
  })

  it('enforces opaque CSV file handles, bound one-time preview tokens, and revokes on lock/profile switch (Invariant:)', async () => {
    const h = track(createHarness())
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '123456' })).ok).toBe(true)

    // 1. Arbitrary renderer filePath MUST be rejected by strict schema!
    const badPathAttempt = await h.invoke(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {
      filePath: path.join(h.tmpDir, 'secret.csv')
    })
    expect(badPathAttempt).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    // Prepare account + asset + sample CSV
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!
    const accA = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '账户A',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const accB = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '账户B',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(accA.ok && accB.ok).toBe(true)
    if (!accA.ok || !accB.ok) return

    const csvFilePath = path.join(h.tmpDir, 'trades.csv')
    fs.writeFileSync(
      csvFilePath,
      'date,type,symbol,qty,price,amount,txid\n2026-12-01,DEPOSIT,,0,0,1000.00,TX001\n',
      'utf-8'
    )
    h.setDialogs({
      showOpenDialog: async () => ({ canceled: false, filePaths: [csvFilePath] })
    })

    // 2. Native pick returns opaque fileHandle
    const picked = await h.invoke<PickAndPreviewCsvResponse>(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {})
    expect(picked.ok).toBe(true)
    if (!picked.ok) return
    expect(picked.data.fileHandle.length).toBeGreaterThan(8)
    expect(picked.data.fileName).toBe('trades.csv')

    // 3. Remap using opaque fileHandle issues bound previewToken
    const mapped = await h.invoke<PickAndPreviewCsvResponse>(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {
      fileHandle: picked.data.fileHandle,
      mapping: {
        eventDateCol: 0,
        eventTypeCol: 1,
        symbolCol: 2,
        quantityCol: 3,
        unitPriceCol: 4,
        grossAmountCol: 5,
        externalTxIdCol: 6,
        institutionCode: 'HTSC',
        externalAccountRef: 'A001',
        targetAccountId: accA.data.id,
        defaultCurrency: 'CNY'
      }
    })
    expect(mapped.ok).toBe(true)
    if (!mapped.ok) return
    expect(mapped.data.previewToken.length).toBeGreaterThan(8)
    expect(mapped.data.preview.validRows).toHaveLength(1)

    // 4. Invariant: Tampering target accountId (stale mapping) MUST fail with INVALID_PREVIEW_TOKEN!
    const tamperedCommit = await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: mapped.data.previewToken,
      rows: [{ ...mapped.data.preview.validRows[0], accountId: accB.data.id }],
      linkCashAccount: true
    })
    expect(tamperedCommit).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })

    // Missing previewToken also rejected
    const noTokenCommit = await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      rows: mapped.data.preview.validRows,
      linkCashAccount: true
    })
    expect(noTokenCommit).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })

    // 5. Valid commit succeeds and consumes one-time previewToken (replay rejected!)
    const okCommit = await h.invoke<{ importedCount: number }>(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: mapped.data.previewToken,
      rows: mapped.data.preview.validRows,
      linkCashAccount: true
    })
    expect(okCommit).toMatchObject({ ok: true, data: { importedCount: 1 } })

    const replayCommit = await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: mapped.data.previewToken,
      rows: mapped.data.preview.validRows,
      linkCashAccount: true
    })
    expect(replayCommit).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })

    // 6. Lock revokes opaque fileHandle so post-unlock reuse fails with INVALID_FILE_HANDLE!
    h.guard.lock()
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '123456' })).ok).toBe(true)
    const staleHandle = await h.invoke(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {
      fileHandle: picked.data.fileHandle
    })
    expect(staleHandle).toMatchObject({ ok: false, error: 'INVALID_FILE_HANDLE' })
  })

  it('re-checks privacyBlur & ledgerGeneration on report export, preserves existing .gsbackup on abort, exposes pending funds & statementsWithRemaining, and exports >500 ledger rows without truncation (Invariant:)', async () => {
    const h = track(createHarness())
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!
    const acc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '全量导出户',
      institution: '招商银行',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(acc.ok).toBe(true)
    if (!acc.ok) return

    // Deposit 50,000 CNY + create an unsettled OTC fund pending subscription
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'DEPOSIT',
          eventDate: '2026-12-01',
          accountId: acc.data.id,
          cashAccountId: acc.data.id,
          linkCashAccount: true,
          grossAmountMinor: 5_000_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)

    const fundAsset = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '005827',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达蓝筹',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.data.id
    })
    expect(fundAsset.ok).toBe(true)
    if (!fundAsset.ok) return

    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'FUND_SUBSCRIBE_PENDING',
          eventDate: '2026-12-05',
          accountId: acc.data.id,
          assetId: fundAsset.data.id,
          cashAccountId: acc.data.id,
          linkCashAccount: true,
          grossAmountMinor: 100_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)

    // Invariant: LEDGER_LIST_PENDING_FUNDS lists unsettled subscription
    const pendingRes = await h.invoke<PendingFundSubscriptionItem[]>(
      IPC_CHANNELS.LEDGER_LIST_PENDING_FUNDS
    )
    expect(pendingRes.ok).toBe(true)
    if (pendingRes.ok) {
      expect(pendingRes.data).toHaveLength(1)
      expect(pendingRes.data[0].assetId).toBe(fundAsset.data.id)
    }

    // Invariant: OBLIGATIONS_LIST_STATEMENTS_WITH_REMAINING returns cleanly
    const stRemRes = await h.invoke<StatementRemainingInfo[]>(
      IPC_CHANNELS.OBLIGATIONS_LIST_STATEMENTS_WITH_REMAINING,
      {}
    )
    expect(stRemRes.ok).toBe(true)

    // Invariant: Report export privacy race — blur turns ON while save dialog is open!
    const reportPath = path.join(h.tmpDir, 'privacy-race-report.md')
    h.setDialogs({
      showSaveDialog: async () => {
        h.guard.setPrivacyBlur(true)
        return { canceled: false, filePath: reportPath }
      }
    })
    const reportRes = await h.invoke<{ filePath: string; markdown: string }>(
      IPC_CHANNELS.BACKUP_EXPORT_MONTHLY_REPORT,
      { scope: 'net_worth', periodLabel: '2026-12', privacyBlur: false }
    )
    expect(reportRes.ok).toBe(true)
    if (reportRes.ok) {
      const diskMd = fs.readFileSync(reportPath, 'utf-8')
      expect(diskMd).toContain('••••••')
      expect(diskMd).not.toContain('50,000')
      expect(diskMd).not.toContain('49,000')
      expect(reportRes.data.markdown).toContain('••••••')
      expect(reportRes.data.markdown).not.toContain('50,000')
    }
    h.guard.setPrivacyBlur(false)

    // Invariant: Profile switch while save dialog is open aborts report export with CONFLICT (no file created!)
    const staleProfileReport = path.join(h.tmpDir, 'stale-profile-report.md')
    h.setDialogs({
      showSaveDialog: async () => {
        await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
        return { canceled: false, filePath: staleProfileReport }
      }
    })
    const staleExport = await h.invoke(IPC_CHANNELS.BACKUP_EXPORT_MONTHLY_REPORT, {
      scope: 'net_worth',
      periodLabel: '2026-12',
      privacyBlur: false
    })
    expect(staleExport).toMatchObject({ ok: false, error: 'CONFLICT' })
    expect(fs.existsSync(staleProfileReport)).toBe(false)

    // Switch back to real profile for invariant verification
    expect((await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')).ok).toBe(true)

    // Invariant: Pre-existing .gsbackup remains intact if locked mid-flight during overwrite export!
    const existingArchivePath = path.join(h.tmpDir, 'existing-archive.gsbackup')
    h.setDialogs({
      showSaveDialog: async () => ({ canceled: false, filePath: existingArchivePath })
    })
    expect(
      (
        await h.invoke(IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED, {
          passphrase: 'OriginalPassword!1'
        })
      ).ok
    ).toBe(true)
    const originalArchiveBytes = fs.readFileSync(existingArchivePath)

    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '334455' })).ok).toBe(true)
    h.setDialogs({
      showSaveDialog: async () => {
        h.guard.lock()
        return { canceled: false, filePath: existingArchivePath }
      }
    })
    const abortedOverwrite = await h.invoke(IPC_CHANNELS.BACKUP_EXPORT_ENCRYPTED, {
      passphrase: 'NewPassword!2'
    })
    expect(abortedOverwrite).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(fs.readFileSync(existingArchivePath).equals(originalArchiveBytes)).toBe(true)
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '334455' })).ok).toBe(true)

    // Invariant: Bulk insert 505 events + cash checkpoint -> CSV export MUST export ALL > 505 rows (zero 200/500 truncation!)
    const engine = h.profileManager.getCurrentEngine()!
    engine.transaction(() => {
      for (let i = 1; i <= 505; i++) {
        const evId = `bulk-evt-${i}`
        engine.run(
          `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
           VALUES (?, 'DEPOSIT', '2026-12-06', ?, 'manual', ?, '2026-12-06T00:00:00.000Z')`,
          evId,
          i,
          `fp-bulk-${i}`
        )
        engine.run(
          `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
           VALUES (?, ?, ?, ?, 1, 'CNY', 100, 1000000, 100, 'settled', 'deposit_withdraw')`,
          `bulk-ce-${i}`,
          evId,
          acc.data.id,
          invGroup.id
        )
      }
    })

    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, {
          accountId: acc.data.id,
          currency: 'CNY',
          observedDate: '2026-12-10',
          observedTotalBalanceMinor: 5_000_000,
          frozenBalanceMinor: 100_000
        })
      ).ok
    ).toBe(true)

    const fullCsvPath = path.join(h.tmpDir, 'full-ledger.csv')
    h.setDialogs({
      showSaveDialog: async () => ({ canceled: false, filePath: fullCsvPath })
    })
    const exportedCsv = await h.invoke<{ filePath: string; rowCount: number }>(
      IPC_CHANNELS.CSV_EXPORT_LEDGER,
      {}
    )
    expect(exportedCsv.ok).toBe(true)
    if (exportedCsv.ok) {
      expect(exportedCsv.data.rowCount).toBeGreaterThanOrEqual(508)
      const csvText = fs.readFileSync(fullCsvPath, 'utf-8')
      expect(csvText).toContain('bulk-evt-505')
      expect(csvText).toContain('cash_checkpoint')
      expect(csvText).toContain('50000.00')
      expect(csvText).toContain('1000.00')
      expect(csvText).toContain('1.00')
    }

    // Invariant: evaluateAlertsAndNotify wires accountDefaultCurrencyById for legacy thresholdCurrency == null rules
    const usdAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '美股现金账户',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(usdAcc.ok).toBe(true)
    if (usdAcc.ok) {
      expect(
        (
          await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
            eventType: 'DEPOSIT',
            eventDate: '2026-12-10',
            accountId: usdAcc.data.id,
            cashAccountId: usdAcc.data.id,
            linkCashAccount: true,
            grossAmountMinor: 1_000, // $10.00
            currency: 'USD',
            txFxRateMicros: 7_200_000
          })
        ).ok
      ).toBe(true)
      const legacyRule = await h.invoke<{ id: string }>(IPC_CHANNELS.ALERTS_UPSERT_RULE, {
        name: '美元现金低于 $50',
        kind: 'low_balance',
        accountId: usdAcc.data.id,
        thresholdValue: 5_000, // $50.00 (legacy null thresholdCurrency resolves via USD account defaultCurrency!)
        thresholdCurrency: null,
        cooldownMinutes: 60,
        enabled: true
      })
      expect(legacyRule.ok).toBe(true)
      const evalRes = await h.runtime.evaluateAlertsAndNotify()
      expect(evalRes.triggeredCount).toBe(1)
      expect(evalRes.events[0].ruleId).toBe(legacyRule.ok ? legacyRule.data.id : '')
    }
  })

  it('blocks stale-UI writes while switchProfile awaits proxy AND after switch via expectedProfile/expectedGeneration (Hardening:)', async () => {
    let proxyEntered!: () => void
    const proxyEnteredPromise = new Promise<void>((resolve) => {
      proxyEntered = resolve
    })
    let releaseProxy!: () => void
    let suspendNextProxy = false
    const sessionSetProxy = vi.fn(async () => {
      if (!suspendNextProxy) return
      suspendNextProxy = false
      proxyEntered()
      await new Promise<void>((resolve) => {
        releaseProxy = resolve
      })
    })

    const h = track(createHarness({ sessionSetProxy }))
    const startGen = h.guard.getLedgerGeneration()
    expect(h.profileManager.getActiveProfile()).toBe('real')

    // Suspend applyProxyConfig during switchProfile('demo')
    suspendNextProxy = true
    const switchPromise = h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    await proxyEnteredPromise

    // WriteGate MUST still be closed ('draining') while proxy is applying!
    expect(h.guard.getWriteGate()).toBe('draining')

    // Old UI submits writes BOTH without clientContext AND with old (real, startGen)
    const writeNoCtx = await h.invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, {
      name: 'LeakedGroupNoCtx',
      scope: 'investment',
      color: '#ff0000'
    })
    expect(writeNoCtx.ok).toBe(false)

    const writeOldSettings = await h.invoke(
      IPC_CHANNELS.APP_UPDATE_SETTINGS,
      { displayCurrency: 'USD' },
      h.trustedEvent,
      { expectedProfile: 'real', expectedGeneration: startGen }
    )
    expect(writeOldSettings.ok).toBe(false)

    // Release proxy -> switch completes cleanly
    releaseProxy()
    const switchRes = await switchPromise
    expect(switchRes.ok).toBe(true)
    if (!switchRes.ok) return
    expect(switchRes.data.activeProfile).toBe('demo')
    expect(switchRes.data.ledgerGeneration).toBe(startGen + 1)
    expect(h.guard.getWriteGate()).toBe('open')

    // Even AFTER switch finishes, an old-UI write carrying (real, startGen) MUST be rejected with STALE_GENERATION!
    const postSwitchStaleWrite = await h.invoke(
      IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP,
      { name: 'StalePostSwitchGroup', scope: 'investment', color: '#00ff00' },
      h.trustedEvent,
      { expectedProfile: 'real', expectedGeneration: startGen }
    )
    expect(postSwitchStaleWrite).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

    // Verify DEMO has ZERO leaked groups and untouched settings
    const demoGroups = await h.invoke<Array<{ name: string }>>(IPC_CHANNELS.PORTFOLIO_LIST_GROUPS)
    expect(demoGroups.ok).toBe(true)
    if (demoGroups.ok) {
      expect(demoGroups.data.some((g) => g.name.includes('Leaked') || g.name.includes('Stale'))).toBe(
        false
      )
    }

    // Switch back to REAL and verify REAL also has ZERO leaked writes & displayCurrency stays CNY
    expect((await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')).ok).toBe(true)
    const realGroups = await h.invoke<Array<{ name: string }>>(IPC_CHANNELS.PORTFOLIO_LIST_GROUPS)
    expect(realGroups.ok).toBe(true)
    if (realGroups.ok) {
      expect(realGroups.data.some((g) => g.name.includes('Leaked') || g.name.includes('Stale'))).toBe(
        false
      )
    }
    const realSettings = await h.invoke<{ displayCurrency: string }>(IPC_CHANNELS.APP_GET_SETTINGS)
    expect(realSettings.ok).toBe(true)
    if (realSettings.ok) {
      expect(realSettings.data.displayCurrency).toBe('CNY')
    }
  })

  it('prevents slow quote batches from pushing across lock/unlock, tags ledgerGeneration, refreshes today snapshot, and collects JPY/EUR cash+card FX (Hardening:)', async () => {
    let priceToReturn = 100.0
    const requestedUrls: string[] = []
    let slowGate: Promise<void> | null = null
    let releaseSlowGate!: () => void

    const controlledFetch = vi.fn(async (url: string, init?: RequestInit) => {
      requestedUrls.push(url)
      if (slowGate) {
        const gate = slowGate
        slowGate = null
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => reject(new DOMException('Aborted', 'AbortError'))
          if (init?.signal?.aborted) {
            onAbort()
            return
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true })
          void gate.then(() => {
            init?.signal?.removeEventListener('abort', onAbort)
            resolve()
          })
        })
      }
      if (url.includes('1.600519')) {
        return new Response(
          JSON.stringify({
            data: { f43: priceToReturn, f57: '600519', f60: 100.0, f86: 1765436400 }
          }),
          { status: 200 }
        )
      }
      if (url.includes('119.JPYCNY')) {
        return new Response(
          JSON.stringify({ data: { f43: 0.048, f57: 'JPYCNY', f86: 1765436400 } }),
          { status: 200 }
        )
      }
      if (url.includes('119.EURCNY')) {
        return new Response(
          JSON.stringify({ data: { f43: 7.85, f57: 'EURCNY', f86: 1765436400 } }),
          { status: 200 }
        )
      }
      if (url.includes('119.USDCNY')) {
        return new Response(
          JSON.stringify({ data: { f43: 7.2, f57: 'USDCNY', f86: 1765436400 } }),
          { status: 200 }
        )
      }
      if (url.includes('119.HKDCNY')) {
        return new Response(
          JSON.stringify({ data: { f43: 0.92, f57: 'HKDCNY', f86: 1765436400 } }),
          { status: 200 }
        )
      }
      return new Response('{}', { status: 404 })
    })

    const h = track(createHarness({ sessionFetch: controlledFetch }))
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '778899' })).ok).toBe(true)

    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

    const cnAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '股票户',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const jpyAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '日元现金户',
      institution: 'SMBC',
      accountType: 'bank',
      defaultCurrency: 'JPY',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: invGroup.id
    })
    const eurCardAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '欧元信用卡',
      institution: '招行',
      accountType: 'credit_card',
      defaultCurrency: 'EUR',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: invGroup.id
    })
    expect(cnAcc.ok && jpyAcc.ok && eurCardAcc.ok).toBe(true)
    if (!cnAcc.ok || !jpyAcc.ok || !eurCardAcc.ok) return

    const stock = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: cnAcc.data.id
    })
    expect(stock.ok).toBe(true)
    if (!stock.ok) return

    // Deposit CNY, buy 10 shares @ 100 (= 1,000), deposit 10,000 JPY (no JPY asset!), add unpaid EUR statement
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'DEPOSIT',
          eventDate: '2026-12-10',
          accountId: cnAcc.data.id,
          cashAccountId: cnAcc.data.id,
          linkCashAccount: true,
          grossAmountMinor: 100_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'BUY',
          eventDate: '2026-12-10',
          accountId: cnAcc.data.id,
          assetId: stock.data.id,
          cashAccountId: cnAcc.data.id,
          linkCashAccount: true,
          quantityScaled: 1_000_000_000, // 10 shares (QTY_SCALE = 10^8)
          unitPriceScaled: 100_000_000, // ¥100.00
          grossAmountMinor: 100_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'DEPOSIT',
          eventDate: '2026-12-10',
          accountId: jpyAcc.data.id,
          cashAccountId: jpyAcc.data.id,
          linkCashAccount: true,
          grossAmountMinor: 10_000, // ¥10,000 JPY
          currency: 'JPY',
          txFxRateMicros: 48_000
        })
      ).ok
    ).toBe(true)
    const eurCard = await h.invoke<{ id: string }>(IPC_CHANNELS.OBLIGATIONS_UPSERT_CARD, {
      accountId: eurCardAcc.data.id,
      cardName: '欧洲卡',
      issuer: '招行',
      last4: '4321',
      creditLimitMinor: 500_000,
      currency: 'EUR',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: cnAcc.data.id,
      repayMode: 'manual',
      remindDays: [3],
      remindTimeHhmm: '09:00',
      active: true
    })
    expect(eurCard.ok).toBe(true)
    if (!eurCard.ok) return
    expect(
      (
        await h.invoke(IPC_CHANNELS.OBLIGATIONS_UPSERT_STATEMENT, {
          cardId: eurCard.data.id,
          cycleKey: '2026-12',
          statementDate: '2026-12-05',
          dueDate: '2026-12-25',
          currency: 'EUR',
          linkedCashAccountIdSnapshot: cnAcc.data.id,
          priorBalanceCarriedMinor: 0,
          newChargesMinor: 10_000 // €100.00
        })
      ).ok
    ).toBe(true)

    // 1. Hardening: Slow quote batch started at epoch N -> lock (N+1) -> unlock (N+2) MUST NOT push!
    h.emitted.quotes.length = 0
    slowGate = new Promise<void>((resolve) => {
      releaseSlowGate = resolve
    })
    const slowRefresh = h.runtime.refreshQuotesAndEvaluateAlerts()
    await new Promise((r) => setTimeout(r, 15))
    h.guard.lock()
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '778899' })).ok).toBe(true)
    releaseSlowGate()
    await slowRefresh
    expect(h.emitted.quotes).toHaveLength(0)

    // 2. Normal refresh at price 100 -> collects JPY/CNY & EUR/CNY (Hardening:) + tags ledgerGeneration + writes today snapshot
    requestedUrls.length = 0
    h.emitted.quotes.length = 0
    priceToReturn = 100.0
    const refresh1 = await h.invoke<QuoteRefreshResult & { ledgerGeneration?: number }>(
      IPC_CHANNELS.QUOTES_REFRESH_NOW
    )
    expect(refresh1.ok).toBe(true)
    expect(requestedUrls.some((u) => u.includes('119.JPYCNY'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('119.EURCNY'))).toBe(true)
    expect(h.emitted.quotes).toHaveLength(1)
    expect(
      (h.emitted.quotes[0] as QuoteRefreshResult & { ledgerGeneration?: number }).ledgerGeneration
    ).toBe(h.guard.getLedgerGeneration())

    const engine = h.profileManager.getCurrentEngine()!
    const snapBefore = engine.get<{ net_worth_minor: number }>(
      "SELECT net_worth_minor FROM portfolio_snapshots WHERE snapshot_date = '2026-12-11' AND scope = 'investment' AND group_scope_key = 'ALL'"
    )
    expect(snapBefore?.net_worth_minor).toBe(100_000) // 10 shares * ¥100

    // 3. Hardening: Quote price rises to 200 -> refreshQuotes automatically updates today's snapshot close value to 200,000!
    priceToReturn = 200.0
    expect((await h.invoke(IPC_CHANNELS.QUOTES_REFRESH_NOW)).ok).toBe(true)
    const snapAfter = engine.get<{ net_worth_minor: number }>(
      "SELECT net_worth_minor FROM portfolio_snapshots WHERE snapshot_date = '2026-12-11' AND scope = 'investment' AND group_scope_key = 'ALL'"
    )
    expect(snapAfter?.net_worth_minor).toBe(200_000) // 10 shares * ¥200
  })

  it('keeps strictly ONE active previewToken per fileHandle so stale preview A cannot commit after preview B (Hardening:)', async () => {
    const h = track(createHarness())
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

    const accA = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '账户A-R2',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const accB = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '账户B-R2',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(accA.ok && accB.ok).toBe(true)
    if (!accA.ok || !accB.ok) return

    const csvPath = path.join(h.tmpDir, 'r2-single-token.csv')
    fs.writeFileSync(
      csvPath,
      'date,type,symbol,qty,price,amount,txid\n2026-12-01,DEPOSIT,,0,0,500.00,R2TX01\n',
      'utf-8'
    )
    h.setDialogs({
      showOpenDialog: async () => ({ canceled: false, filePaths: [csvPath] })
    })

    const picked = await h.invoke<PickAndPreviewCsvResponse>(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {})
    expect(picked.ok).toBe(true)
    if (!picked.ok) return
    const fileHandle = picked.data.fileHandle

    const baseMapping = {
      eventDateCol: 0,
      eventTypeCol: 1,
      symbolCol: 2,
      quantityCol: 3,
      unitPriceCol: 4,
      grossAmountCol: 5,
      externalTxIdCol: 6,
      institutionCode: 'HTSC',
      externalAccountRef: 'ACCT-R2',
      defaultCurrency: 'CNY' as const
    }

    // Preview for Account A -> receives tokenA
    const prevA = await h.invoke<PickAndPreviewCsvResponse>(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {
      fileHandle,
      mapping: { ...baseMapping, targetAccountId: accA.data.id }
    })
    expect(prevA.ok).toBe(true)
    if (!prevA.ok) return
    const tokenA = prevA.data.previewToken
    expect(prevA.data.preview.validRows).toHaveLength(1)

    // Preview for Account B on the SAME fileHandle -> invalidates tokenA and issues tokenB!
    const prevB = await h.invoke<PickAndPreviewCsvResponse>(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {
      fileHandle,
      mapping: { ...baseMapping, targetAccountId: accB.data.id }
    })
    expect(prevB.ok).toBe(true)
    if (!prevB.ok) return
    const tokenB = prevB.data.previewToken
    expect(tokenB).not.toBe(tokenA)

    // Attempting to commit stale tokenA + A's valid rows MUST FAIL with INVALID_PREVIEW_TOKEN!
    const staleCommitA = await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: tokenA,
      rows: prevA.data.preview.validRows,
      linkCashAccount: true
    })
    expect(staleCommitA).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })

    // Committing current tokenB succeeds cleanly into Account B (and Account A stays empty!)
    const commitB = await h.invoke<{ importedCount: number }>(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: tokenB,
      rows: prevB.data.preview.validRows,
      linkCashAccount: true
    })
    expect(commitB).toMatchObject({ ok: true, data: { importedCount: 1 } })

    const cashBalances = await h.invoke<Array<{ accountId: string; totalMinor: number }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_CASH_BALANCES
    )
    expect(cashBalances.ok).toBe(true)
    if (cashBalances.ok) {
      expect(cashBalances.data.find((b) => b.accountId === accA.data.id)?.totalMinor ?? 0).toBe(0)
      expect(cashBalances.data.find((b) => b.accountId === accB.data.id)?.totalMinor).toBe(50_000)
    }
  })

  it('supports v0.2 csv:previewPaste, csv:revalidatePreview (token invalidation & re-issuance, rejecting missing_historical_fx), size bounds, and paste purge on commit/lock', async () => {
    const h = track(createHarness())
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '123456' })).ok).toBe(true)

    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

    const usdAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: 'IBKR美股户',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(usdAcc.ok).toBe(true)
    if (!usdAcc.ok) return

    // 1. Oversize paste (> 4 MiB) MUST be rejected with VALIDATION_ERROR
    const oversizePaste = await h.invoke(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: 'a'.repeat(4 * 1024 * 1024 + 1024),
      targetAccountId: usdAcc.data.id
    })
    expect(oversizePaste).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    // 2. Paste TSV with foreign currency (USD) and no historical FX -> missing_historical_fx flagged!
    const tsv = [
      '日期\t操作\t代码\t数量\t价格\t金额\t币种\t流水号\t备注',
      '2025-05-10\tDEPOSIT\t\t0\t0\t500.00\tUSD\tPASTE-USD-1\t银行电汇入金'
    ].join('\n')

    const pasted = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: tsv,
      targetAccountId: usdAcc.data.id,
      defaultCurrency: 'USD',
      institutionCode: 'IBKR',
      externalAccountRef: 'U12345'
    })
    expect(pasted.ok).toBe(true)
    if (!pasted.ok) return
    expect(pasted.data.fileHandle.length).toBeGreaterThan(8)
    expect(pasted.data.previewToken.length).toBeGreaterThan(8)
    expect(pasted.data.preview.sourceOrigin).toBe('paste')
    expect(pasted.data.preview.validRows).toHaveLength(1)
    expect(pasted.data.preview.validRows[0].fxStatus).toBe('missing_historical_fx')
    expect(pasted.data.preview.missingFxRowIndices).toEqual([0])

    // 3. Committing while a non-skipped row has missing_historical_fx MUST fail with MISSING_HISTORICAL_FX!
    const missingFxCommit = await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: pasted.data.previewToken,
      rows: pasted.data.preview.validRows,
      linkCashAccount: true
    })
    expect(missingFxCommit).toMatchObject({ ok: false, error: 'MISSING_HISTORICAL_FX' })

    // 4. Revalidate with rowOverrides providing txFxRateMicros -> invalidates old token & issues new token!
    const oldToken = pasted.data.previewToken
    const revalidated = await h.invoke<RevalidateCsvPreviewResponse>(
      IPC_CHANNELS.CSV_REVALIDATE_PREVIEW,
      {
        previewToken: oldToken,
        fileHandle: pasted.data.fileHandle,
        rowOverrides: [{ rowIndex: 0, txFxRateMicros: 7_240_000 }]
      }
    )
    expect(revalidated.ok).toBe(true)
    if (!revalidated.ok) return
    expect(revalidated.data.previewToken).not.toBe(oldToken)
    expect(revalidated.data.preview.validRows[0].fxStatus).toBe('row_explicit')
    expect(revalidated.data.preview.validRows[0].txFxRateMicros).toBe(7_240_000)
    expect(revalidated.data.preview.missingFxRowIndices).toEqual([])

    // Old previewToken MUST now be invalid for both revalidate and commit!
    expect(
      await h.invoke(IPC_CHANNELS.CSV_REVALIDATE_PREVIEW, { previewToken: oldToken })
    ).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })
    expect(
      await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
        previewToken: oldToken,
        rows: pasted.data.preview.validRows,
        linkCashAccount: true
      })
    ).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })

    // 5. Commit with fresh revalidated token succeeds, bumps ledgerGeneration, and purges paste handle!
    const genBeforeCommit = h.guard.getLedgerGeneration()
    const committed = await h.invoke<{ importedCount: number; skippedCount: number }>(
      IPC_CHANNELS.CSV_COMMIT_IMPORT,
      {
        previewToken: revalidated.data.previewToken,
        rows: revalidated.data.preview.validRows,
        linkCashAccount: true
      }
    )
    expect(committed).toMatchObject({ ok: true, data: { importedCount: 1, skippedCount: 0 } })
    expect(h.guard.getLedgerGeneration()).toBe(genBeforeCommit + 1)

    // Paste handle is purged immediately after commit
    const reusedAfterCommit = await h.invoke(IPC_CHANNELS.CSV_PICK_AND_PREVIEW, {
      fileHandle: pasted.data.fileHandle
    })
    expect(reusedAfterCommit).toMatchObject({ ok: false, error: 'INVALID_FILE_HANDLE' })

    // 6. Lock purges staged paste handle immediately
    const paste2 = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: tsv,
      targetAccountId: usdAcc.data.id,
      defaultCurrency: 'USD'
    })
    expect(paste2.ok).toBe(true)
    if (!paste2.ok) return
    h.guard.lock()
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '123456' })).ok).toBe(true)
    expect(
      await h.invoke(IPC_CHANNELS.CSV_REVALIDATE_PREVIEW, {
        previewToken: paste2.data.previewToken
      })
    ).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })
  })

  it('supports v0.2 importRules CRUD, rule matching during preview, lock gate, and generation fence', async () => {
    const h = track(createHarness())
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '123456' })).ok).toBe(true)

    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!
    const accRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '规则测试户',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(accRes.ok).toBe(true)
    if (!accRes.ok) return

    // Create rule
    const created = await h.invoke<ImportRuleRecord>(IPC_CHANNELS.IMPORT_RULES_CREATE, {
      name: '红利税归类为费用',
      enabled: true,
      priority: 10,
      matchField: 'note',
      matchOperator: 'contains',
      pattern: '红利税补缴',
      actionEventType: 'FEE',
      actionNoteAppend: '[自动规则]'
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.data.version).toBe(1)

    // List all & enabledOnly
    const listed = await h.invoke<ImportRuleRecord[]>(IPC_CHANNELS.IMPORT_RULES_LIST, {
      enabledOnly: true
    })
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      expect(listed.data.some((r) => r.id === created.data.id)).toBe(true)
    }

    // Rule applies during csv:previewPaste
    const pasteWithRule = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: '日期\t操作\t代码\t数量\t价格\t金额\t币种\t备注\n2026-12-01\tWITHDRAW\t\t0\t0\t12.50\tCNY\t红利税补缴扣款',
      targetAccountId: accRes.data.id,
      defaultCurrency: 'CNY',
      applyRules: true
    })
    expect(pasteWithRule.ok).toBe(true)
    if (pasteWithRule.ok) {
      expect(pasteWithRule.data.preview.ruleMatchCount).toBe(1)
      expect(pasteWithRule.data.preview.validRows[0].eventType).toBe('FEE')
      expect(pasteWithRule.data.preview.validRows[0].matchedRuleId).toBe(created.data.id)
    }

    // Update rule (bumps version & disables)
    const updated = await h.invoke<ImportRuleRecord>(IPC_CHANNELS.IMPORT_RULES_UPDATE, {
      id: created.data.id,
      enabled: false,
      priority: 20
    })
    expect(updated.ok).toBe(true)
    if (updated.ok) {
      expect(updated.data.enabled).toBe(false)
      expect(updated.data.version).toBeGreaterThanOrEqual(2)
    }

    const enabledOnlyAfterDisable = await h.invoke<ImportRuleRecord[]>(
      IPC_CHANNELS.IMPORT_RULES_LIST,
      { enabledOnly: true }
    )
    expect(enabledOnlyAfterDisable.ok).toBe(true)
    if (enabledOnlyAfterDisable.ok) {
      expect(enabledOnlyAfterDisable.data.some((r) => r.id === created.data.id)).toBe(false)
    }

    // Generation fence rejects stale update
    const staleUpdate = await h.invoke(
      IPC_CHANNELS.IMPORT_RULES_UPDATE,
      { id: created.data.id, enabled: true },
      h.trustedEvent,
      { expectedProfile: 'real', expectedGeneration: h.guard.getLedgerGeneration() + 99 }
    )
    expect(staleUpdate).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

    // Lock gate blocks reads & writes
    h.guard.lock()
    expect(await h.invoke(IPC_CHANNELS.IMPORT_RULES_LIST)).toMatchObject({
      ok: false,
      error: 'LOCKED'
    })
    expect(
      await h.invoke(IPC_CHANNELS.IMPORT_RULES_DELETE, { id: created.data.id })
    ).toMatchObject({ ok: false, error: 'LOCKED' })

    // Unlock & delete
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '123456' })).ok).toBe(true)
    const deleted = await h.invoke<{ deleted: boolean }>(IPC_CHANNELS.IMPORT_RULES_DELETE, {
      id: created.data.id
    })
    expect(deleted).toMatchObject({ ok: true, data: { deleted: true } })
  })

  it('supports v0.2 checkin:getDraft, checkin:commitBatch (lock gate, generation fence, idempotent replay), and instruments read handlers', async () => {
    const h = track(createHarness())
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '654321' })).ok).toBe(true)

    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

    const bankAcc = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '盘点活期户',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(bankAcc.ok).toBe(true)
    if (!bankAcc.ok) return

    const stockAsset = await h.invoke<{ id: string; instrumentId?: string | null }>(
      IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET,
      {
        symbol: '600519',
        market: 'CN_A',
        assetClass: 'equity_cn',
        name: '贵州茅台',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: bankAcc.data.id
      }
    )
    expect(stockAsset.ok).toBe(true)
    if (!stockAsset.ok) return

    // Record a manual quote override so forward price_observations has an entry
    expect(
      (
        await h.invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, {
          assetId: stockAsset.data.id,
          priceScaled: 1_550_000_000
        })
      ).ok
    ).toBe(true)

    // 1. Instruments & observations read handlers
    const instrumentsRes = await h.invoke<InstrumentRecord[]>(IPC_CHANNELS.INSTRUMENTS_LIST, {
      market: 'CN_A',
      search: '600519'
    })
    expect(instrumentsRes.ok).toBe(true)
    if (!instrumentsRes.ok) return
    expect(instrumentsRes.data.length).toBeGreaterThanOrEqual(1)
    const instId = instrumentsRes.data[0].id

    const obsByInst = await h.invoke<PriceObservationRecord[]>(
      IPC_CHANNELS.INSTRUMENTS_LIST_OBSERVATIONS,
      { instrumentId: instId, limit: 10 }
    )
    expect(obsByInst.ok).toBe(true)
    if (obsByInst.ok) {
      expect(obsByInst.data.length).toBeGreaterThanOrEqual(1)
    }

    const obsByAsset = await h.invoke<PriceObservationRecord[]>(
      IPC_CHANNELS.INSTRUMENTS_LIST_OBSERVATIONS,
      { assetId: stockAsset.data.id, limit: 10 }
    )
    expect(obsByAsset.ok).toBe(true)
    if (obsByAsset.ok) {
      expect(obsByAsset.data.length).toBeGreaterThanOrEqual(1)
    }

    // 2. Quick Check-in draft
    const draftRes = await h.invoke<QuickCheckinDraft>(IPC_CHANNELS.CHECKIN_GET_DRAFT, {
      asOfDate: '2026-12-11'
    })
    expect(draftRes.ok).toBe(true)
    if (!draftRes.ok) return
    expect(draftRes.data.asOfDate).toBe('2026-12-11')
    expect(draftRes.data.baseGeneration).toBe(h.guard.getLedgerGeneration())
    const cashItem = draftRes.data.cashItems.find((c) => c.accountId === bankAcc.data.id)
    expect(cashItem).toBeDefined()
    if (!cashItem) return

    const commitPayload = {
      asOfDate: '2026-12-11',
      expectedGeneration: draftRes.data.baseGeneration,
      idempotencyKey: 'checkin-2026-12-11-001',
      cashUpdates: [
        {
          accountId: bankAcc.data.id,
          currency: 'CNY' as const,
          unchanged: false,
          observedTotalMinor: 800_000,
          frozenBalanceMinor: 50_000,
          expectedPriorTotalMinor: cashItem.expectedPriorTotalMinor,
          expectedPriorFrozenMinor: cashItem.expectedPriorFrozenMinor,
          note: '月底盘点'
        }
      ],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: true
    }

    // Stale expectedGeneration in payload MUST be rejected with STALE_GENERATION
    const stalePayloadCommit = await h.invoke(IPC_CHANNELS.CHECKIN_COMMIT_BATCH, {
      ...commitPayload,
      expectedGeneration: draftRes.data.baseGeneration + 5
    })
    expect(stalePayloadCommit).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

    // Stale expectedProfile in clientContext MUST be rejected with STALE_GENERATION
    const staleProfileCommit = await h.invoke(
      IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
      commitPayload,
      h.trustedEvent,
      { expectedProfile: 'demo', expectedGeneration: draftRes.data.baseGeneration }
    )
    expect(staleProfileCommit).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

    // Lock gate blocks both checkin & instruments handlers
    h.guard.lock()
    expect(await h.invoke(IPC_CHANNELS.CHECKIN_GET_DRAFT)).toMatchObject({
      ok: false,
      error: 'LOCKED'
    })
    expect(await h.invoke(IPC_CHANNELS.CHECKIN_COMMIT_BATCH, commitPayload)).toMatchObject({
      ok: false,
      error: 'LOCKED'
    })
    expect(await h.invoke(IPC_CHANNELS.INSTRUMENTS_LIST)).toMatchObject({
      ok: false,
      error: 'LOCKED'
    })

    // Unlock -> commit succeeds, bumps ledgerGeneration!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '654321' })).ok).toBe(true)
    const genBefore = h.guard.getLedgerGeneration()
    const commitRes = await h.invoke<QuickCheckinCommitResult>(
      IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
      commitPayload,
      h.trustedEvent,
      { expectedProfile: 'real', expectedGeneration: genBefore }
    )
    expect(commitRes.ok).toBe(true)
    if (!commitRes.ok) return
    expect(commitRes.data.idempotentReplay).toBe(false)
    expect(commitRes.data.cashUpdatedCount).toBe(1)
    expect(commitRes.data.ledgerGeneration).toBe(genBefore + 1)
    expect(h.guard.getLedgerGeneration()).toBe(genBefore + 1)

    // Idempotent replay with same idempotencyKey returns cached result & does NOT bump generation again!
    const replayRes = await h.invoke<QuickCheckinCommitResult>(
      IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
      commitPayload
    )
    expect(replayRes.ok).toBe(true)
    if (replayRes.ok) {
      expect(replayRes.data.idempotentReplay).toBe(true)
      expect(replayRes.data.batchId).toBe(commitRes.data.batchId)
    }
    expect(h.guard.getLedgerGeneration()).toBe(genBefore + 1)

    // Verify SecurityGuard & PortfolioRepository ledgerGeneration stay in lockstep after profile switch!
    const swDemo = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(swDemo.ok).toBe(true)
    const demoGen = h.guard.getLedgerGeneration()
    expect(demoGen).toBeGreaterThan(genBefore + 1)
    const demoDraft = await h.invoke<QuickCheckinDraft>(IPC_CHANNELS.CHECKIN_GET_DRAFT, {
      asOfDate: '2026-12-11'
    })
    expect(demoDraft.ok).toBe(true)
    if (!demoDraft.ok) return
    expect(demoDraft.data.baseGeneration).toBe(demoGen)
    const demoCommit = await h.invoke<QuickCheckinCommitResult>(
      IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
      {
        asOfDate: '2026-12-11',
        expectedGeneration: demoGen,
        idempotencyKey: 'checkin-demo-lockstep-001',
        cashUpdates: [],
        calibrationUpdates: [],
        cardUpdates: [],
        takeSnapshotAfter: false
      },
      h.trustedEvent,
      { expectedProfile: 'demo', expectedGeneration: demoGen }
    )
    expect(demoCommit.ok).toBe(true)
    if (demoCommit.ok) {
      expect(demoCommit.data.ledgerGeneration).toBe(demoGen + 1)
    }
  })

  it('supports v0.3 benchmarks CRUD, point import, refresh mid-flight lock/profile guards, all 6 analytics endpoints, and lock/stale-context fences', async () => {
    let pendingGate: Promise<void> | null = null
    const gateResolvers: Array<() => void> = []
    const controlledFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (pendingGate) {
        const gate = pendingGate
        pendingGate = null
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => reject(new DOMException('Aborted', 'AbortError'))
          if (init?.signal?.aborted) {
            onAbort()
            return
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true })
          void gate.then(() => {
            init?.signal?.removeEventListener('abort', onAbort)
            resolve()
          })
        })
      }
      return new Response(
        JSON.stringify({ data: { f43: 3950.25, f57: '000300', f60: 3920.0, f86: 1765436400 } }),
        { status: 200 }
      )
    })

    const h = track(createHarness({ initialProfile: 'demo', sessionFetch: controlledFetch }))
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })).ok).toBe(true)

    // 1. benchmarks:list returns all 8 seeded builtins and supports kind filter
    const allBenchmarks = await h.invoke<BenchmarkDefinitionRecord[]>(IPC_CHANNELS.BENCHMARKS_LIST)
    expect(allBenchmarks.ok).toBe(true)
    if (!allBenchmarks.ok) return
    expect(allBenchmarks.data.length).toBeGreaterThanOrEqual(8)

    const cpiBenchmarks = await h.invoke<BenchmarkDefinitionRecord[]>(IPC_CHANNELS.BENCHMARKS_LIST, {
      kind: 'cpi_monthly'
    })
    expect(cpiBenchmarks.ok).toBe(true)
    if (!cpiBenchmarks.ok) return
    expect(cpiBenchmarks.data.length).toBeGreaterThanOrEqual(1)
    expect(cpiBenchmarks.data.every((b) => b.kind === 'cpi_monthly')).toBe(true)

    const indexBenchmarks = allBenchmarks.data.filter(
      (b) => b.isBuiltin && b.kind !== 'cpi_monthly' && b.kind !== 'custom_blend'
    )
    expect(indexBenchmarks.length).toBeGreaterThanOrEqual(2)
    const bmA = indexBenchmarks[0]
    const bmB = indexBenchmarks[1]
    const cpiBm = cpiBenchmarks.data[0]

    // 2. benchmarks:createBlend enforces Zod 10,000 bps sum & unique components
    const badSumBlend = await h.invoke(IPC_CHANNELS.BENCHMARKS_CREATE_BLEND, {
      name: 'Invalid Sum',
      currency: 'CNY',
      components: [
        { benchmarkId: bmA.id, weightBps: 5000 },
        { benchmarkId: bmB.id, weightBps: 4000 }
      ],
      rebalanceFreq: 'quarterly'
    })
    expect(badSumBlend).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const dupCompBlend = await h.invoke(IPC_CHANNELS.BENCHMARKS_CREATE_BLEND, {
      name: 'Duplicate Component',
      currency: 'CNY',
      components: [
        { benchmarkId: bmA.id, weightBps: 5000 },
        { benchmarkId: bmA.id, weightBps: 5000 }
      ],
      rebalanceFreq: 'quarterly'
    })
    expect(dupCompBlend).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const createdBlend = await h.invoke<BenchmarkDefinitionRecord>(
      IPC_CHANNELS.BENCHMARKS_CREATE_BLEND,
      {
        name: '60/40 核心混合基准',
        currency: 'CNY',
        components: [
          { benchmarkId: bmA.id, weightBps: 6000 },
          { benchmarkId: bmB.id, weightBps: 4000 }
        ],
        rebalanceFreq: 'quarterly'
      }
    )
    expect(createdBlend.ok).toBe(true)
    if (!createdBlend.ok) return
    expect(createdBlend.data.kind).toBe('custom_blend')
    expect(createdBlend.data.isBuiltin).toBe(false)

    // 3. benchmarks:delete blocks deleting builtin benchmarks, allows deleting custom blend
    const deleteBuiltin = await h.invoke(IPC_CHANNELS.BENCHMARKS_DELETE, { id: bmA.id })
    expect(deleteBuiltin.ok).toBe(false)

    const deleteCustom = await h.invoke<{ deleted: boolean }>(IPC_CHANNELS.BENCHMARKS_DELETE, {
      id: createdBlend.data.id
    })
    expect(deleteCustom).toMatchObject({ ok: true, data: { deleted: true } })

    // 4. benchmarks:importPoints validates payload and upserts manual points
    const invalidImport = await h.invoke(IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS, {
      benchmarkId: cpiBm.id,
      points: []
    })
    expect(invalidImport).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const imported = await h.invoke<ImportBenchmarkPointsResult>(
      IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS,
      {
        benchmarkId: cpiBm.id,
        points: [
          { pointDate: '2026-10-31', valueScaled: 101_200_000, source: 'manual_nbs' },
          { pointDate: '2026-11-30', valueScaled: 101_450_000, source: 'manual_nbs' }
        ]
      }
    )
    expect(imported.ok).toBe(true)
    if (imported.ok) {
      expect(imported.data.benchmarkId).toBe(cpiBm.id)
      expect(imported.data.importedCount + imported.data.updatedCount).toBe(2)
    }

    // 5. All 6 analytics:* endpoints work end-to-end on seeded demo data
    const demoAssets = await h.invoke<Array<{ id: string; symbol: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_ASSETS
    )
    expect(demoAssets.ok).toBe(true)
    if (!demoAssets.ok || demoAssets.data.length === 0) return
    const firstAssetId = demoAssets.data[0].id

    const compRes = await h.invoke<BenchmarkComparisonResult>(
      IPC_CHANNELS.ANALYTICS_GET_BENCHMARK_COMPARISON,
      { benchmarkId: bmA.id, scope: 'investment', groupScopeKey: 'ALL' }
    )
    expect(compRes.ok).toBe(true)
    if (compRes.ok) {
      expect(compRes.data.benchmarkId).toBe(bmA.id)
      expect(Array.isArray(compRes.data.points)).toBe(true)
    }

    const bhRes = await h.invoke<BuyAndHoldComparisonResult>(
      IPC_CHANNELS.ANALYTICS_GET_BUY_AND_HOLD,
      { scope: 'investment', groupScopeKey: 'ALL' }
    )
    expect(bhRes.ok).toBe(true)
    if (bhRes.ok) {
      expect(Array.isArray(bhRes.data.points)).toBe(true)
    }

    const heatmapRes = await h.invoke<HeatmapAndRiskResult>(
      IPC_CHANNELS.ANALYTICS_GET_HEATMAP_AND_RISK,
      { scope: 'investment', riskFreeRateAnnualBps: 200 }
    )
    expect(heatmapRes.ok).toBe(true)
    if (heatmapRes.ok) {
      expect(Array.isArray(heatmapRes.data.heatmap.cells)).toBe(true)
      expect(Array.isArray(heatmapRes.data.underwater.points)).toBe(true)
      expect(typeof heatmapRes.data.risk.completeMonthCount).toBe('number')
    }

    const contribRes = await h.invoke<HoldingContributionResult>(
      IPC_CHANNELS.ANALYTICS_GET_CONTRIBUTIONS,
      { scope: 'investment', groupScopeKey: 'ALL' }
    )
    expect(contribRes.ok).toBe(true)
    if (contribRes.ok) {
      expect(Array.isArray(contribRes.data.items)).toBe(true)
    }

    const sankeyRes = await h.invoke<SankeyAndXrayResult>(
      IPC_CHANNELS.ANALYTICS_GET_SANKEY_AND_XRAY,
      { scope: 'net_worth', asOfDate: '2026-12-11' }
    )
    expect(sankeyRes.ok).toBe(true)
    if (sankeyRes.ok) {
      expect(Array.isArray(sankeyRes.data.sankey.nodes)).toBe(true)
      expect(Array.isArray(sankeyRes.data.xrayChecks)).toBe(true)
      expect(typeof sankeyRes.data.feeDrag.totalExplicitFrictionMinor).toBe('number')
    }

    const reviewRes = await h.invoke<AssetReviewDrawerData>(
      IPC_CHANNELS.ANALYTICS_GET_ASSET_REVIEW,
      { assetId: firstAssetId, splitAdjusted: true }
    )
    expect(reviewRes.ok).toBe(true)
    if (reviewRes.ok) {
      expect(reviewRes.data.assetId).toBe(firstAssetId)
      expect(Array.isArray(reviewRes.data.priceSeries)).toBe(true)
      expect(Array.isArray(reviewRes.data.tradeMarkers)).toBe(true)
    }

    // 6. benchmarks:refresh succeeds normally, blocks when writeGate is frozen, and aborts cleanly on mid-flight lock / profile switch
    const refreshOk = await h.invoke<BenchmarkRefreshResult>(IPC_CHANNELS.BENCHMARKS_REFRESH, {
      benchmarkIds: [bmA.id]
    })
    expect(refreshOk.ok).toBe(true)
    if (refreshOk.ok) {
      expect(typeof refreshOk.data.updatedCount).toBe('number')
      expect(typeof refreshOk.data.refreshedAt).toBe('string')
    }

    // Frozen read-only writeGate rejects benchmarks:refresh before fetching
    const fetchCallsBeforeFrozen = controlledFetch.mock.calls.length
    h.guard.freezeReadOnly()
    const frozenRefresh = await h.invoke(IPC_CHANNELS.BENCHMARKS_REFRESH, {
      benchmarkIds: [bmA.id]
    })
    expect(frozenRefresh).toMatchObject({ ok: false, error: 'DB_READONLY_CORRUPTED' })
    expect(controlledFetch.mock.calls.length).toBe(fetchCallsBeforeFrozen)
    h.guard.releaseWriteGate()

    // Mid-flight lock during benchmarks:refresh returns LOCKED cleanly
    pendingGate = new Promise<void>((resolve) => {
      gateResolvers.push(resolve)
    })
    const midFlightLockPromise = h.invoke(IPC_CHANNELS.BENCHMARKS_REFRESH, {
      benchmarkIds: [bmA.id]
    })
    await Promise.resolve()
    await Promise.resolve()
    h.guard.lock()
    for (const r of gateResolvers.splice(0)) r()
    const midFlightLockRes = await midFlightLockPromise
    expect(midFlightLockRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect('data' in midFlightLockRes).toBe(false)

    // 7. Lock gate rejects ALL 11 new v0.3 channels while locked
    const all11Calls: Array<[string, unknown?]> = [
      [IPC_CHANNELS.BENCHMARKS_LIST],
      [
        IPC_CHANNELS.BENCHMARKS_CREATE_BLEND,
        {
          name: 'Locked Blend',
          currency: 'CNY',
          components: [
            { benchmarkId: bmA.id, weightBps: 5000 },
            { benchmarkId: bmB.id, weightBps: 5000 }
          ],
          rebalanceFreq: 'none'
        }
      ],
      [IPC_CHANNELS.BENCHMARKS_DELETE, { id: bmA.id }],
      [
        IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS,
        {
          benchmarkId: cpiBm.id,
          points: [{ pointDate: '2026-12-01', valueScaled: 102_000_000 }]
        }
      ],
      [IPC_CHANNELS.BENCHMARKS_REFRESH, { benchmarkIds: [bmA.id] }],
      [IPC_CHANNELS.ANALYTICS_GET_BENCHMARK_COMPARISON, { benchmarkId: bmA.id }],
      [IPC_CHANNELS.ANALYTICS_GET_BUY_AND_HOLD],
      [IPC_CHANNELS.ANALYTICS_GET_HEATMAP_AND_RISK],
      [IPC_CHANNELS.ANALYTICS_GET_CONTRIBUTIONS],
      [IPC_CHANNELS.ANALYTICS_GET_SANKEY_AND_XRAY],
      [IPC_CHANNELS.ANALYTICS_GET_ASSET_REVIEW, { assetId: firstAssetId }]
    ]
    for (const [channel, payload] of all11Calls) {
      const res = await h.invoke(channel, payload)
      expect(res).toMatchObject({ ok: false, error: 'LOCKED' })
      expect('data' in res).toBe(false)
    }

    // Unlock and test stale expectedProfile & expectedGeneration rejection across ALL 11 new channels!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)
    const curGen = h.guard.getLedgerGeneration()
    for (const [channel, payload] of all11Calls) {
      const staleProfileRes = await h.invoke(channel, payload, h.trustedEvent, {
        expectedProfile: 'real', // currently on 'demo'
        expectedGeneration: curGen
      })
      expect(staleProfileRes).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

      const staleGenRes = await h.invoke(channel, payload, h.trustedEvent, {
        expectedProfile: 'demo',
        expectedGeneration: curGen + 42
      })
      expect(staleGenRes).toMatchObject({ ok: false, error: 'STALE_GENERATION' })
    }

    // 8. Mid-flight profile switch during benchmarks:refresh returns CONFLICT and never deadlocks drain
    pendingGate = new Promise<void>((resolve) => {
      gateResolvers.push(resolve)
    })
    const midFlightSwitchRefresh = h.invoke(IPC_CHANNELS.BENCHMARKS_REFRESH, {
      benchmarkIds: [bmA.id]
    })
    await Promise.resolve()
    await Promise.resolve()
    const switchRes = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')
    expect(switchRes.ok).toBe(true)
    for (const r of gateResolvers.splice(0)) r()
    const midFlightSwitchOut = await midFlightSwitchRefresh
    expect(midFlightSwitchOut).toMatchObject({ ok: false, error: 'CONFLICT' })
    expect('data' in midFlightSwitchOut).toBe(false)
  })

  it('supports v0.4 income calendar/announcements/tax-adjustment, taxonomy CRUD/breakdown/rebalance, watchlist CRUD/refresh, lookthrough import/refresh/compute, and lock/stale-context fences across all 19 channels', async () => {
    let pendingGate: Promise<void> | null = null
    const gateResolvers: Array<() => void> = []
    const controlledFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (pendingGate) {
        const gate = pendingGate
        pendingGate = null
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => reject(new DOMException('Aborted', 'AbortError'))
          if (init?.signal?.aborted) {
            onAbort()
            return
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true })
          void gate.then(() => {
            init?.signal?.removeEventListener('abort', onAbort)
            resolve()
          })
        })
      }
      return new Response(
        JSON.stringify({ data: { f43: 1380.0, f57: '600519', f60: 1450.0, f86: 1765436400 } }),
        { status: 200 }
      )
    })

    const h = track(createHarness({ initialProfile: 'real', sessionFetch: controlledFetch }))
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '135790' })).ok).toBe(true)

    // Bootstrap base account + direct stock + ETF holding for full v0.4 e2e flow
    const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
      IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
    )
    expect(groupsRes.ok).toBe(true)
    if (!groupsRes.ok) return
    const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

    const accRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: 'v04主账户',
      institution: '招商证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    expect(accRes.ok).toBe(true)
    if (!accRes.ok) return
    const accountId = accRes.data.id

    const stockRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 10_000_000_000,
      allowFractional: false,
      includeInInvestment: true,
      accountId
    })
    const etfRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 10_000_000_000,
      allowFractional: false,
      includeInInvestment: true,
      accountId
    })
    expect(stockRes.ok && etfRes.ok).toBe(true)
    if (!stockRes.ok || !etfRes.ok) return
    const stockId = stockRes.data.id
    const etfId = etfRes.data.id

    // Deposit 100,000 CNY, buy 100 shares 600519 @ 100.00 (10,000), buy 10,000 shares 510300 @ 4.00 (40,000)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'DEPOSIT',
          eventDate: '2026-06-01',
          accountId,
          cashAccountId: accountId,
          linkCashAccount: true,
          grossAmountMinor: 10_000_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'BUY',
          eventDate: '2026-06-02',
          accountId,
          assetId: stockId,
          cashAccountId: accountId,
          linkCashAccount: true,
          quantityScaled: 10_000_000_000,
          unitPriceScaled: 100_000_000,
          grossAmountMinor: 1_000_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
          eventType: 'BUY',
          eventDate: '2026-06-02',
          accountId,
          assetId: etfId,
          cashAccountId: accountId,
          linkCashAccount: true,
          quantityScaled: 1_000_000_000_000,
          unitPriceScaled: 4_000_000,
          grossAmountMinor: 4_000_000,
          currency: 'CNY'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await h.invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, {
          assetId: stockId,
          priceScaled: 100_000_000
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await h.invoke(IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, {
          assetId: etfId,
          priceScaled: 4_000_000
        })
      ).ok
    ).toBe(true)

    // Record a DIVIDEND event (gross 100.00, tax 10.00 -> net 90.00)
    const divEv = await h.invoke<LedgerEventWithEntries>(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DIVIDEND',
      eventDate: '2026-09-15',
      accountId,
      assetId: stockId,
      cashAccountId: accountId,
      linkCashAccount: true,
      grossAmountMinor: 10_000,
      taxMinor: 1_000,
      feeMinor: 0,
      currency: 'CNY'
    })
    expect(divEv.ok).toBe(true)
    if (!divEv.ok) return
    const originalDividendEventId = divEv.data.event.id

    // -----------------------------------------------------------------------
    // 1. Income: createAnnouncement -> getCalendar -> recordTaxAdjustment (gen bump + DB_HEALTH_CHANGED) -> deleteAnnouncement
    // -----------------------------------------------------------------------
    const createdAnn = await h.invoke<IncomeAnnouncementRecord>(
      IPC_CHANNELS.INCOME_CREATE_ANNOUNCEMENT,
      {
        assetId: stockId,
        kind: 'dividend',
        exDate: '2027-01-10',
        payDate: '2027-01-20',
        estimatedTotalGrossMinor: 12_000,
        currency: 'CNY',
        isSpecial: false,
        source: 'manual',
        note: '2026年度预计派息'
      }
    )
    expect(createdAnn.ok).toBe(true)
    if (!createdAnn.ok) return

    const genBeforeTaxAdj = h.guard.getLedgerGeneration()
    const healthEventsBefore = h.emitted.dbHealth.length
    const taxAdjRes = await h.invoke<LedgerEventWithEntries>(
      IPC_CHANNELS.INCOME_RECORD_TAX_ADJUSTMENT,
      {
        originalDividendEventId,
        eventDate: '2026-10-05',
        adjustmentKind: 'refund',
        amountMinor: 200, // +2.00 refund -> 100 - 10 + 2 = 92.00 net
        currency: 'CNY',
        txFxRateMicros: 1_000_000,
        linkedCashAccountId: accountId,
        note: '退回多扣红利税'
      },
      h.trustedEvent,
      { expectedProfile: 'real', expectedGeneration: genBeforeTaxAdj }
    )
    expect(taxAdjRes.ok).toBe(true)
    if (!taxAdjRes.ok) return
    expect(taxAdjRes.data.event.eventType).toBe('DIVIDEND_TAX_ADJUSTMENT')
    expect(h.guard.getLedgerGeneration()).toBe(genBeforeTaxAdj + 1)
    expect(h.emitted.dbHealth.length).toBeGreaterThan(healthEventsBefore)
    expect(h.emitted.dbHealth[h.emitted.dbHealth.length - 1].ledgerGeneration).toBe(
      genBeforeTaxAdj + 1
    )

    const calendarRes = await h.invoke<IncomeCalendarResult>(IPC_CHANNELS.INCOME_GET_CALENDAR, {
      asOfDate: '2026-12-11',
      scope: 'investment'
    })
    expect(calendarRes.ok).toBe(true)
    if (!calendarRes.ok) return
    expect(calendarRes.data.totalReceived12mBaseMinor).toBe(9_200) // 100.00 - 10.00 + 2.00 = 92.00
    expect(calendarRes.data.entries.some((e) => e.status === 'announced')).toBe(true)

    const delAnnRes = await h.invoke<{ deleted: boolean }>(
      IPC_CHANNELS.INCOME_DELETE_ANNOUNCEMENT,
      { id: createdAnn.data.id }
    )
    expect(delAnnRes).toMatchObject({ ok: true, data: { deleted: true } })

    // -----------------------------------------------------------------------
    // 2. Taxonomy: list -> createDimension -> createNode -> setAssignments -> getBreakdown -> simulateRebalance
    // -----------------------------------------------------------------------
    const taxListRes = await h.invoke<TaxonomyOverviewResult>(IPC_CHANNELS.TAXONOMY_LIST)
    expect(taxListRes.ok).toBe(true)
    if (!taxListRes.ok) return
    expect(taxListRes.data.dimensions.length).toBeGreaterThanOrEqual(4)

    const customDimRes = await h.invoke<TaxonomyDimensionRecord>(
      IPC_CHANNELS.TAXONOMY_CREATE_DIMENSION,
      {
        code: 'risk_bucket',
        name: '风险分层',
        kind: 'allocation',
        description: '自定义风险桶'
      }
    )
    expect(customDimRes.ok).toBe(true)
    if (!customDimRes.ok) return
    const dimId = customDimRes.data.id

    const nodeCore = await h.invoke<TaxonomyNodeRecord>(IPC_CHANNELS.TAXONOMY_CREATE_NODE, {
      dimensionId: dimId,
      code: 'core',
      name: '核心底仓',
      color: '#1d4ed8'
    })
    const nodeSat = await h.invoke<TaxonomyNodeRecord>(IPC_CHANNELS.TAXONOMY_CREATE_NODE, {
      dimensionId: dimId,
      code: 'satellite',
      name: '卫星增强',
      color: '#0f766e'
    })
    expect(nodeCore.ok && nodeSat.ok).toBe(true)
    if (!nodeCore.ok || !nodeSat.ok) return

    // Assign ETF split 60% core / 40% satellite, Stock 100% satellite
    const assignEtf = await h.invoke<AssetTaxonomyAssignmentRecord[]>(
      IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS,
      {
        assetId: etfId,
        dimensionId: dimId,
        assignments: [
          { nodeId: nodeCore.data.id, weightBps: 6000 },
          { nodeId: nodeSat.data.id, weightBps: 4000 }
        ]
      }
    )
    const assignStock = await h.invoke<AssetTaxonomyAssignmentRecord[]>(
      IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS,
      {
        assetId: stockId,
        dimensionId: dimId,
        assignments: [{ nodeId: nodeSat.data.id, weightBps: 10_000 }]
      }
    )
    expect(assignEtf.ok && assignStock.ok).toBe(true)

    const breakdownRes = await h.invoke<TaxonomyBreakdownResult>(
      IPC_CHANNELS.TAXONOMY_GET_BREAKDOWN,
      { dimensionId: dimId, scope: 'investment', asOfDate: '2026-12-11' }
    )
    expect(breakdownRes.ok).toBe(true)
    if (!breakdownRes.ok) return
    expect(breakdownRes.data.conservationDeltaMinor).toBe(0)
    expect(breakdownRes.data.dimensionId).toBe(dimId)

    // Invalid rebalance target weights sum != 10,000 bps rejected by Zod
    const badTaxReb = await h.invoke(IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE, {
      dimensionId: dimId,
      targetWeightsBps: { [nodeCore.data.id]: 5000, [nodeSat.data.id]: 3000 },
      fundingMode: 'portfolio_cash'
    })
    expect(badTaxReb).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const taxRebRes = await h.invoke<TaxonomyRebalanceResult>(
      IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE,
      {
        dimensionId: dimId,
        scope: 'investment',
        targetWeightsBps: { [nodeCore.data.id]: 7000, [nodeSat.data.id]: 3000 },
        fundingMode: 'portfolio_cash',
        asOfDate: '2026-12-11'
      }
    )
    expect(taxRebRes.ok).toBe(true)
    if (taxRebRes.ok) {
      expect(taxRebRes.data.dimensionId).toBe(dimId)
      expect(taxRebRes.data.diagnostics.length).toBeGreaterThanOrEqual(2)
    }

    // -----------------------------------------------------------------------
    // 3. Watchlist: add -> list -> update -> refreshQuotes (incl. frozen & mid-flight lock/switch) -> remove
    // -----------------------------------------------------------------------
    const ovBeforeWatchlist = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    expect(ovBeforeWatchlist.ok).toBe(true)
    if (!ovBeforeWatchlist.ok) return

    const wlAdded = await h.invoke<WatchlistItemRecord>(IPC_CHANNELS.WATCHLIST_ADD, {
      market: 'CN_A',
      symbol: '600519',
      name: '贵州茅台(观察)',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      targetBuyPriceScaled: 1_400_000_000,
      thesisNote: '跌破1400分批建仓'
    })
    expect(wlAdded.ok).toBe(true)
    if (!wlAdded.ok) return
    const wlId = wlAdded.data.id

    const wlUpdated = await h.invoke<WatchlistItemRecord>(IPC_CHANNELS.WATCHLIST_UPDATE, {
      id: wlId,
      targetBuyPriceScaled: 1_420_000_000,
      strategyTag: '消费龙头'
    })
    expect(wlUpdated.ok).toBe(true)
    if (wlUpdated.ok) {
      expect(wlUpdated.data.targetBuyPriceScaled).toBe(1_420_000_000)
    }

    const wlRefresh = await h.invoke<WatchlistRefreshResult>(IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, {
      ids: [wlId]
    })
    expect(wlRefresh.ok).toBe(true)
    if (wlRefresh.ok) {
      expect(wlRefresh.data.updatedCount).toBe(1)
      expect(wlRefresh.data.triggeredCount).toBeGreaterThanOrEqual(1) // 1380 <= 1420 -> target_hit!
    }

    const wlListed = await h.invoke<WatchlistItemRecord[]>(IPC_CHANNELS.WATCHLIST_LIST)
    expect(wlListed.ok).toBe(true)
    if (wlListed.ok) {
      const found = wlListed.data.find((w) => w.id === wlId)
      expect(found?.triggerStatus).toBe('target_hit')
    }

    // Watchlist MUST have ZERO impact on net worth
    const ovAfterWatchlist = await h.invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    expect(ovAfterWatchlist.ok).toBe(true)
    if (ovAfterWatchlist.ok) {
      expect(ovAfterWatchlist.data.netWorthBaseMinor).toBe(
        ovBeforeWatchlist.data.netWorthBaseMinor
      )
    }

    // Frozen read-only writeGate rejects watchlist:refreshQuotes BEFORE fetching
    const fetchCallsBeforeWlFrozen = controlledFetch.mock.calls.length
    h.guard.freezeReadOnly()
    const wlFrozenRes = await h.invoke(IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, { ids: [wlId] })
    expect(wlFrozenRes).toMatchObject({ ok: false, error: 'DB_READONLY_CORRUPTED' })
    expect(controlledFetch.mock.calls.length).toBe(fetchCallsBeforeWlFrozen)
    h.guard.releaseWriteGate()

    // Mid-flight lock during watchlist:refreshQuotes returns LOCKED cleanly
    pendingGate = new Promise<void>((resolve) => {
      gateResolvers.push(resolve)
    })
    const wlMidLock = h.invoke(IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, { ids: [wlId] })
    await Promise.resolve()
    await Promise.resolve()
    h.guard.lock()
    for (const r of gateResolvers.splice(0)) r()
    const wlMidLockRes = await wlMidLock
    expect(wlMidLockRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect('data' in wlMidLockRes).toBe(false)

    // Unlock to continue
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '135790' })).ok).toBe(true)

    // -----------------------------------------------------------------------
    // 4. Look-Through: importDisclosure -> listDisclosures -> computeLookthrough -> refreshFund
    // -----------------------------------------------------------------------
    const importedDisc = await h.invoke<FundDisclosureRecord>(
      IPC_CHANNELS.LOOKTHROUGH_IMPORT_DISCLOSURE,
      {
        fundSymbol: '510300',
        fundName: '沪深300ETF',
        reportPeriod: '2026Q3',
        disclosedAt: '2026-10-25',
        weightDenominator: 'nav',
        sourceName: 'manual_test',
        holdings: [
          {
            rank: 1,
            underlyingSymbol: '600519',
            underlyingName: '贵州茅台',
            market: 'CN_A',
            weightBps: 800 // 8.00%
          },
          {
            rank: 2,
            underlyingSymbol: '300750',
            underlyingName: '宁德时代',
            market: 'CN_A',
            weightBps: 500 // 5.00%
          }
        ]
      }
    )
    expect(importedDisc.ok).toBe(true)
    if (!importedDisc.ok) return
    expect(importedDisc.data.coverageBps).toBe(1300)

    const listedDiscs = await h.invoke<FundDisclosureRecord[]>(
      IPC_CHANNELS.LOOKTHROUGH_LIST_DISCLOSURES,
      { fundSymbol: '510300' }
    )
    expect(listedDiscs.ok).toBe(true)
    if (listedDiscs.ok) {
      expect(listedDiscs.data.length).toBeGreaterThanOrEqual(1)
    }

    const ltRes = await h.invoke<LookthroughResult>(IPC_CHANNELS.LOOKTHROUGH_COMPUTE, {
      scope: 'investment',
      asOfDate: '2026-12-11'
    })
    expect(ltRes.ok).toBe(true)
    if (ltRes.ok) {
      // Direct 600519 (10k/50k = 20%) + indirect via 510300 (40k/50k = 80% * 8% = 6.4%) = 26.4% (2640 bps)
      const moutai = ltRes.data.items.find((i) => i.underlyingKey === '600519')
      expect(moutai).toBeDefined()
      expect(moutai!.directWeightBps).toBe(2000)
      expect(moutai!.indirectWeightBps).toBe(640)
      expect(moutai!.totalKnownWeightBps).toBe(2640)
      // Undisclosed portion of 510300 (80% * 87% = 69.6%) MUST remain unknown, NEVER renormalized to 100%
      expect(ltRes.data.unknownUndisclosedBps).toBeGreaterThan(0)
      expect(ltRes.data.knownDisclosedBps + ltRes.data.unknownUndisclosedBps).toBe(10_000)
    }

    // lookthrough:refreshFund rejects when writeGate frozen, and executes gracefully when open
    h.guard.freezeReadOnly()
    const ltFrozen = await h.invoke(IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND, { assetId: etfId })
    expect(ltFrozen).toMatchObject({ ok: false, error: 'DB_READONLY_CORRUPTED' })
    h.guard.releaseWriteGate()

    const ltRefreshRes = await h.invoke<FundDisclosureRefreshResult>(
      IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND,
      { assetId: etfId }
    )
    expect(ltRefreshRes.ok).toBe(true)
    if (ltRefreshRes.ok) {
      expect(typeof ltRefreshRes.data.updated).toBe('boolean')
      expect(typeof ltRefreshRes.data.message).toBe('string')
    }

    // -----------------------------------------------------------------------
    // 5. Lock gate & stale expectedProfile/expectedGeneration fences across ALL 19 v0.4 channels!
    // -----------------------------------------------------------------------
    const all19Calls: Array<[string, unknown?]> = [
      [IPC_CHANNELS.INCOME_GET_CALENDAR, { asOfDate: '2026-12-11' }],
      [
        IPC_CHANNELS.INCOME_CREATE_ANNOUNCEMENT,
        {
          assetId: stockId,
          kind: 'dividend',
          payDate: '2027-02-01',
          estimatedTotalGrossMinor: 5000,
          currency: 'CNY'
        }
      ],
      [IPC_CHANNELS.INCOME_DELETE_ANNOUNCEMENT, { id: 'nonexistent' }],
      [
        IPC_CHANNELS.INCOME_RECORD_TAX_ADJUSTMENT,
        {
          originalDividendEventId,
          eventDate: '2026-10-10',
          adjustmentKind: 'supplement',
          amountMinor: 100,
          currency: 'CNY',
          txFxRateMicros: 1_000_000,
          linkedCashAccountId: accountId
        }
      ],
      [IPC_CHANNELS.TAXONOMY_LIST],
      [
        IPC_CHANNELS.TAXONOMY_CREATE_DIMENSION,
        { code: 'locked_dim', name: 'Locked', kind: 'free_tag' }
      ],
      [
        IPC_CHANNELS.TAXONOMY_CREATE_NODE,
        { dimensionId: dimId, code: 'locked_n', name: 'LockedN', color: '#000000' }
      ],
      [
        IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS,
        { assetId: stockId, dimensionId: dimId, assignments: [{ nodeId: nodeCore.data.id, weightBps: 10_000 }] }
      ],
      [IPC_CHANNELS.TAXONOMY_GET_BREAKDOWN, { dimensionId: dimId }],
      [
        IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE,
        {
          dimensionId: dimId,
          targetWeightsBps: { [nodeCore.data.id]: 10_000 },
          fundingMode: 'portfolio_cash'
        }
      ],
      [IPC_CHANNELS.WATCHLIST_LIST],
      [
        IPC_CHANNELS.WATCHLIST_ADD,
        {
          market: 'CN_A',
          symbol: '000001',
          name: '平安银行',
          currency: 'CNY',
          priceUnit: 'share',
          assetClass: 'equity_cn'
        }
      ],
      [IPC_CHANNELS.WATCHLIST_UPDATE, { id: wlId, strategyTag: 'locked' }],
      [IPC_CHANNELS.WATCHLIST_REMOVE, { id: wlId }],
      [IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, { ids: [wlId] }],
      [IPC_CHANNELS.LOOKTHROUGH_LIST_DISCLOSURES, { fundSymbol: '510300' }],
      [
        IPC_CHANNELS.LOOKTHROUGH_IMPORT_DISCLOSURE,
        {
          fundSymbol: '510300',
          fundName: '沪深300ETF',
          reportPeriod: '2026Q4',
          disclosedAt: '2027-01-20',
          holdings: [
            {
              rank: 1,
              underlyingSymbol: '600519',
              underlyingName: '贵州茅台',
              market: 'CN_A',
              weightBps: 800
            }
          ]
        }
      ],
      [IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND, { fundSymbol: '510300' }],
      [IPC_CHANNELS.LOOKTHROUGH_COMPUTE, { scope: 'investment' }]
    ]
    expect(all19Calls).toHaveLength(19)

    // Lock gate blocks ALL 19 channels without leaking data
    h.guard.lock()
    for (const [channel, payload] of all19Calls) {
      const res = await h.invoke(channel, payload)
      expect(res).toMatchObject({ ok: false, error: 'LOCKED' })
      expect('data' in res).toBe(false)
    }

    // Unlock and verify stale expectedProfile & stale expectedGeneration rejection on ALL 19 channels
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '135790' })).ok).toBe(true)
    const curGen = h.guard.getLedgerGeneration()
    for (const [channel, payload] of all19Calls) {
      const staleProfile = await h.invoke(channel, payload, h.trustedEvent, {
        expectedProfile: 'demo', // currently on 'real'
        expectedGeneration: curGen
      })
      expect(staleProfile).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

      const staleGen = await h.invoke(channel, payload, h.trustedEvent, {
        expectedProfile: 'real',
        expectedGeneration: curGen + 77
      })
      expect(staleGen).toMatchObject({ ok: false, error: 'STALE_GENERATION' })
    }

    // Mid-flight profile switch during watchlist:refreshQuotes returns CONFLICT and never deadlocks drain
    pendingGate = new Promise<void>((resolve) => {
      gateResolvers.push(resolve)
    })
    const wlMidSwitch = h.invoke(IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES, { ids: [wlId] })
    await Promise.resolve()
    await Promise.resolve()
    const swDemo = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(swDemo.ok).toBe(true)
    for (const r of gateResolvers.splice(0)) r()
    const wlMidSwitchOut = await wlMidSwitch
    expect(wlMidSwitchOut).toMatchObject({ ok: false, error: 'CONFLICT' })
    expect('data' in wlMidSwitchOut).toBe(false)

    // Switch back to real and test watchlist:remove cleanly
    expect((await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')).ok).toBe(true)
    const wlRemoved = await h.invoke<{ deleted: boolean }>(IPC_CHANNELS.WATCHLIST_REMOVE, {
      id: wlId
    })
    expect(wlRemoved).toMatchObject({ ok: true, data: { deleted: true } })
  })

  it('registers and enforces all 20 v0.5 channels (Intel/13F/KOL/ShareCard/OCR/MCP/EmergencyKit) + lock & stale-generation fences', async () => {
    const h = track(createHarness({ initialProfile: 'demo' }))

    // Setup PIN for lock-gate testing
    expect((await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })).ok).toBe(true)

    // -----------------------------------------------------------------------
    // 1. Market Intel: listFeeds -> addCustomFeed (SSRF gate) -> toggle -> refresh -> listItems -> delete
    // -----------------------------------------------------------------------
    const builtinFeeds = await h.invoke<IntelFeedSourceRecord[]>(IPC_CHANNELS.INTEL_LIST_FEEDS)
    expect(builtinFeeds.ok).toBe(true)
    if (!builtinFeeds.ok) return
    expect(builtinFeeds.data.length).toBeGreaterThanOrEqual(1)
    const builtinFeedId = builtinFeeds.data[0].id

    // Reject http:// / SSRF custom feed URLs BEFORE hitting DB
    const badHttp = await h.invoke(IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED, {
      name: 'Insecure Local',
      url: 'http://127.0.0.1/rss.xml',
      region: 'global'
    })
    expect(badHttp).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const ssrfPrivate = await h.invoke(IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED, {
      name: 'Private IP',
      url: 'https://127.0.0.1/rss.xml',
      region: 'global'
    })
    expect(ssrfPrivate).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    // Allow custom feed when validateSafeCustomFeedUrl succeeds
    const validateSpy = vi
      .spyOn(h.intelService, 'validateSafeCustomFeedUrl')
      .mockResolvedValue({
        url: new URL('https://feeds.example.org/market.xml'),
        resolvedAddresses: ['93.184.216.34']
      })

    const addedFeed = await h.invoke<IntelFeedSourceRecord>(IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED, {
      name: 'Example Market RSS',
      url: 'https://feeds.example.org/market.xml',
      region: 'global',
      licenseNote: 'Public RSS'
    })
    expect(addedFeed.ok).toBe(true)
    if (!addedFeed.ok) return
    expect(validateSpy).toHaveBeenCalledTimes(1)
    const customFeedId = addedFeed.data.id

    const toggled = await h.invoke<IntelFeedSourceRecord>(IPC_CHANNELS.INTEL_TOGGLE_FEED, {
      id: customFeedId,
      enabled: false
    })
    expect(toggled.ok).toBe(true)
    if (toggled.ok) {
      expect(toggled.data.enabled).toBe(false)
    }

    // Cannot delete builtin feed, CAN delete custom feed
    const delBuiltin = await h.invoke(IPC_CHANNELS.INTEL_DELETE_FEED, { id: builtinFeedId })
    expect(delBuiltin.ok).toBe(false)

    const delCustom = await h.invoke<{ deleted: boolean }>(IPC_CHANNELS.INTEL_DELETE_FEED, {
      id: customFeedId
    })
    expect(delCustom).toMatchObject({ ok: true, data: { deleted: true } })
    validateSpy.mockRestore()

    // Mock refreshFeeds to verify persistence + listItems
    const refreshFeedsSpy = vi.spyOn(h.intelService, 'refreshFeeds').mockResolvedValue({
      refreshedCount: 1,
      newItemCount: 1,
      failedCount: 0,
      offlineMode: false,
      errors: [],
      refreshedAt: '2026-12-11T04:00:00.000Z',
      feedUpdates: [
        {
          feedId: builtinFeedId,
          etag: '"etag-v5"',
          lastModified: null,
          lastSuccessAt: '2026-12-11T04:00:00.000Z',
          pausedUntil: null,
          lastError: null,
          items: [
            {
              id: 'item-v5-1',
              feedId: builtinFeedId,
              feedName: builtinFeeds.data[0].name,
              region: 'cn',
              title: '贵州茅台发布年度分红公告',
              summaryText: '分红稳定增长',
              linkUrl: 'https://example.org/news/1',
              publishedAt: '2026-12-11T03:00:00.000Z',
              fetchedAt: '2026-12-11T04:00:00.000Z',
              matchedSymbols: []
            }
          ]
        }
      ]
    })

    const refreshIntelRes = await h.invoke<RefreshIntelFeedsResult>(
      IPC_CHANNELS.INTEL_REFRESH_FEEDS,
      { feedIds: [builtinFeedId], force: true }
    )
    expect(refreshIntelRes.ok).toBe(true)
    if (refreshIntelRes.ok) {
      expect(refreshIntelRes.data.refreshedCount).toBe(1)
      expect(refreshIntelRes.data.newItemCount).toBeGreaterThanOrEqual(1)
    }
    refreshFeedsSpy.mockRestore()

    const intelItemsRes = await h.invoke<IntelItemRecord[]>(IPC_CHANNELS.INTEL_LIST_ITEMS, {
      limit: 20
    })
    expect(intelItemsRes.ok).toBe(true)
    if (intelItemsRes.ok) {
      expect(intelItemsRes.data.some((i) => i.title.includes('贵州茅台'))).toBe(true)
    }

    // -----------------------------------------------------------------------
    // 2. SEC 13F & KOL Sandbox: importCustom -> list -> simulate -> refresh13f -> delete
    // -----------------------------------------------------------------------
    const importedKol = await h.invoke<KolPortfolioRecord>(IPC_CHANNELS.KOL_IMPORT_CUSTOM, {
      name: '测试价值组合',
      rawText: '600519,贵州茅台,60%\n00700,腾讯控股,40%'
    })
    expect(importedKol.ok).toBe(true)
    if (!importedKol.ok) return
    const customKolId = importedKol.data.id

    const kolList = await h.invoke<KolPortfolioRecord[]>(IPC_CHANNELS.KOL_LIST_PORTFOLIOS)
    expect(kolList.ok).toBe(true)
    if (kolList.ok) {
      expect(kolList.data.some((p) => p.id === customKolId)).toBe(true)
    }

    const simRes = await h.invoke<KolSimulationResult>(IPC_CHANNELS.KOL_SIMULATE, {
      kolPortfolioId: customKolId,
      budgetBaseMinor: 10_000_000,
      feeBps: 10
    })
    expect(simRes.ok).toBe(true)
    if (simRes.ok) {
      expect(simRes.data.kolPortfolioId).toBe(customKolId)
      expect(simRes.data.frozenBudgetBaseMinor).toBe(10_000_000)
    }

    const refresh13fSpy = vi.spyOn(h.intelService, 'refreshSec13f').mockResolvedValue({
      updatedCount: 1,
      failedCount: 0,
      offlineMode: false,
      fetchedPortfolios: [
        {
          name: 'Berkshire Hathaway Inc.',
          sourceKind: 'sec_13f',
          cik: '0001067983',
          reportPeriod: '2026Q3',
          accessionNo: '0000950123-26-009999',
          amendmentType: null,
          disclosedAt: '2026-11-14',
          weightScopeNote: '仅覆盖 SEC 13F 披露的美股多头仓位',
          sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1067983',
          holdings: [
            {
              symbol: 'AAPL',
              name: 'APPLE INC',
              market: 'US',
              cusip: '037833100',
              weightBps: 3000,
              changeKind: 'unchanged',
              weightNote: null
            }
          ]
        }
      ],
      errors: [],
      refreshedAt: '2026-12-11T04:00:00.000Z'
    })

    const ref13fRes = await h.invoke<Refresh13fResult>(IPC_CHANNELS.KOL_REFRESH_13F, {
      ciks: ['0001067983']
    })
    expect(ref13fRes.ok).toBe(true)
    if (ref13fRes.ok) {
      expect(ref13fRes.data.updatedCount).toBe(1)
      expect(ref13fRes.data.portfolios).toHaveLength(1)
    }
    refresh13fSpy.mockRestore()

    const delKolRes = await h.invoke<{ deleted: boolean }>(IPC_CHANNELS.KOL_DELETE_PORTFOLIO, {
      id: customKolId
    })
    expect(delKolRes).toMatchObject({ ok: true, data: { deleted: true } })

    // -----------------------------------------------------------------------
    // 3. Privacy-Safe Share Card Whitelist Payload
    // -----------------------------------------------------------------------
    const shareRes = await h.invoke<ShareCardWhitelistPayload>(
      IPC_CHANNELS.SHARE_GET_CARD_PAYLOAD,
      { title: '我的年度复盘', scope: 'investment' }
    )
    expect(shareRes.ok).toBe(true)
    if (shareRes.ok) {
      expect(shareRes.data.title).toBe('我的年度复盘')
      expect(Array.isArray(shareRes.data.allocationSlices)).toBe(true)
    }

    // -----------------------------------------------------------------------
    // 4. OCR Settings & Pick/Parse (NEVER auto-commits to ledger!)
    // -----------------------------------------------------------------------
    const ocrSettings = await h.invoke<OcrSettingsRecord>(IPC_CHANNELS.OCR_GET_SETTINGS)
    expect(ocrSettings.ok).toBe(true)
    if (ocrSettings.ok) {
      expect(ocrSettings.data.engineMode).toBe('local_tesseract')
    }

    const ocrUpdated = await h.invoke<OcrSettingsRecord>(IPC_CHANNELS.OCR_UPDATE_SETTINGS, {
      tesseractLang: 'chi_sim+eng'
    })
    expect(ocrUpdated.ok).toBe(true)

    // Dialog canceled -> CANCELLED
    h.setDialogs({ showOpenDialog: async () => ({ canceled: true, filePaths: [] }) })
    const ocrCancelled = await h.invoke(IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE, {})
    expect(ocrCancelled).toMatchObject({ ok: false, error: 'CANCELLED' })

    // Selected image parsed via OcrService -> returns preview rows, ledger event count unchanged
    const fakeImgPath = path.join(h.tmpDir, 'sample-ocr.png')
    fs.writeFileSync(fakeImgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    h.setDialogs({ showOpenDialog: async () => ({ canceled: false, filePaths: [fakeImgPath] }) })

    const beforeEvents = await h.invoke<LedgerEventWithEntries[]>(IPC_CHANNELS.LEDGER_LIST_EVENTS)
    const beforeCount = beforeEvents.ok ? beforeEvents.data.length : 0

    const ocrParseSpy = vi.spyOn(h.ocrService, 'parseImageFile').mockResolvedValue({
      engineUsed: 'local_tesseract',
      status: 'ok',
      message: 'Parsed 1 row',
      rawTextPreview: '600519 贵州茅台 100 1500.00',
      candidates: [
        {
          rowIndex: 0,
          symbol: '600519',
          name: '贵州茅台',
          quantityText: '100',
          priceText: '1500.00',
          amountText: '150000.00',
          eventTypeGuess: 'BUY',
          currencyGuess: 'CNY',
          confidence: 'high',
          rawLine: '600519 贵州茅台 100 1500.00'
        }
      ],
      csvTextForPreview: 'symbol,name,quantity,price\n600519,贵州茅台,100,1500.00',
      externalHostUsed: null
    })

    const ocrParsed = await h.invoke<OcrParseResult>(IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE, {
      engineMode: 'local_tesseract'
    })
    expect(ocrParsed.ok).toBe(true)
    if (ocrParsed.ok) {
      expect(ocrParsed.data.candidates).toHaveLength(1)
    }
    ocrParseSpy.mockRestore()

    const afterEvents = await h.invoke<LedgerEventWithEntries[]>(IPC_CHANNELS.LEDGER_LIST_EVENTS)
    expect(afterEvents.ok ? afterEvents.data.length : -1).toBe(beforeCount)

    // -----------------------------------------------------------------------
    // 5. Local Read-Only MCP + Revocation & Proxy Sync Hooks
    // -----------------------------------------------------------------------
    const mcpInit = await h.invoke<McpGetStatusResponse>(IPC_CHANNELS.MCP_GET_STATUS)
    expect(mcpInit.ok).toBe(true)
    if (mcpInit.ok) {
      expect(mcpInit.data.settings.enabled).toBe(false)
    }

    const mcpEnabled = await h.invoke<McpGetStatusResponse>(IPC_CHANNELS.MCP_UPDATE_SETTINGS, {
      enabled: true,
      accessMode: 'privacy_ratio_only',
      httpEnabled: false
    })
    expect(mcpEnabled.ok).toBe(true)
    if (mcpEnabled.ok) {
      expect(mcpEnabled.data.settings.enabled).toBe(true)
    }

    const rotated = await h.invoke<McpRotateTokenResult>(IPC_CHANNELS.MCP_ROTATE_TOKEN)
    expect(rotated.ok).toBe(true)
    if (rotated.ok) {
      expect(rotated.data.token.length).toBeGreaterThanOrEqual(16)
      expect(rotated.data.permissionEpoch).toBeGreaterThanOrEqual(2)
    }

    // Proxy update in app:updateSettings syncs intelService.updateProxyConfig
    const intelProxySpy = vi.spyOn(h.intelService, 'updateProxyConfig')
    const proxyUpd = await h.invoke(IPC_CHANNELS.APP_UPDATE_SETTINGS, {
      proxy: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    expect(proxyUpd.ok).toBe(true)
    expect(intelProxySpy).toHaveBeenCalledTimes(1)
    intelProxySpy.mockRestore()

    // Lock triggers mcpService.revokeAllInFlight
    const revokeSpy = vi.spyOn(h.mcpService, 'revokeAllInFlight')
    await h.invoke(IPC_CHANNELS.SECURITY_LOCK)
    expect(revokeSpy).toHaveBeenCalledWith('app_locked')
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)
    revokeSpy.mockRestore()

    // -----------------------------------------------------------------------
    // 6. Encrypted Personal Asset Emergency Kit: exportKit -> verifyKit
    // -----------------------------------------------------------------------
    const kitPath = path.join(h.tmpDir, 'Gildstep-EmergencyKit.html')
    h.setDialogs({
      showSaveDialog: async () => ({ canceled: false, filePath: kitPath }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [kitPath] })
    })

    const exportedKit = await h.invoke<EmergencyKitExportResult>(
      IPC_CHANNELS.EMERGENCY_EXPORT_KIT,
      {
        passphrase: 'family-kit-passphrase-2026',
        ownerDisplayName: 'Alex Chen',
        contacts: [{ role: '配偶', name: 'Jamie', note: '见家里保险箱说明' }],
        includeHoldingsSummary: true,
        includeCreditCards: true
      }
    )
    expect(exportedKit.ok).toBe(true)
    if (!exportedKit.ok) return
    expect(exportedKit.data.filePath).toBe(kitPath)
    expect(fs.existsSync(kitPath)).toBe(true)
    // Verify passphrase & owner plaintext never appear unencrypted in the HTML file
    const rawHtml = fs.readFileSync(kitPath, 'utf-8')
    expect(rawHtml).not.toContain('family-kit-passphrase-2026')
    expect(rawHtml).not.toContain('见家里保险箱说明')

    const verifiedOk = await h.invoke<VerifyEmergencyKitResult>(IPC_CHANNELS.EMERGENCY_VERIFY_KIT, {
      passphrase: 'family-kit-passphrase-2026'
    })
    expect(verifiedOk.ok).toBe(true)
    if (verifiedOk.ok) {
      expect(verifiedOk.data.valid).toBe(true)
      expect(verifiedOk.data.ownerDisplayName).toBe('Alex Chen')
    }

    const verifiedBad = await h.invoke<VerifyEmergencyKitResult>(
      IPC_CHANNELS.EMERGENCY_VERIFY_KIT,
      { filePath: kitPath, passphrase: 'wrong-passphrase-9999' }
    )
    expect(verifiedBad.ok).toBe(true)
    if (verifiedBad.ok) {
      expect(verifiedBad.data.valid).toBe(false)
    }

    // -----------------------------------------------------------------------
    // 7. Lock Gate & Stale expectedProfile / expectedGeneration Fences on ALL 20 v0.5 channels!
    // -----------------------------------------------------------------------
    const all20V5Calls: Array<[string, unknown?]> = [
      [IPC_CHANNELS.INTEL_LIST_FEEDS],
      [
        IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED,
        { name: 'Locked Feed', url: 'https://feeds.example.org/locked.xml' }
      ],
      [IPC_CHANNELS.INTEL_TOGGLE_FEED, { id: builtinFeedId, enabled: true }],
      [IPC_CHANNELS.INTEL_DELETE_FEED, { id: 'custom-none' }],
      [IPC_CHANNELS.INTEL_REFRESH_FEEDS, { feedIds: [builtinFeedId] }],
      [IPC_CHANNELS.INTEL_LIST_ITEMS, { limit: 10 }],
      [IPC_CHANNELS.KOL_LIST_PORTFOLIOS],
      [IPC_CHANNELS.KOL_IMPORT_CUSTOM, { name: 'Locked KOL', rawText: 'AAPL Apple 100%' }],
      [IPC_CHANNELS.KOL_DELETE_PORTFOLIO, { id: 'kol-none' }],
      [IPC_CHANNELS.KOL_REFRESH_13F, { ciks: ['0001067983'] }],
      [IPC_CHANNELS.KOL_SIMULATE, { kolPortfolioId: 'kol-none', budgetBaseMinor: 100_000 }],
      [IPC_CHANNELS.SHARE_GET_CARD_PAYLOAD, { title: 'Locked' }],
      [IPC_CHANNELS.OCR_GET_SETTINGS],
      [IPC_CHANNELS.OCR_UPDATE_SETTINGS, { tesseractLang: 'eng' }],
      [IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE, { filePath: fakeImgPath }],
      [IPC_CHANNELS.MCP_GET_STATUS],
      [IPC_CHANNELS.MCP_UPDATE_SETTINGS, { enabled: false }],
      [IPC_CHANNELS.MCP_ROTATE_TOKEN],
      [
        IPC_CHANNELS.EMERGENCY_EXPORT_KIT,
        { passphrase: 'locked-passphrase-123', ownerDisplayName: 'Locked' }
      ],
      [IPC_CHANNELS.EMERGENCY_VERIFY_KIT, { filePath: kitPath, passphrase: 'locked-passphrase-123' }]
    ]
    expect(all20V5Calls).toHaveLength(20)

    // Lock gate blocks ALL 20 channels without leaking data
    h.guard.lock()
    for (const [channel, payload] of all20V5Calls) {
      const res = await h.invoke(channel, payload)
      expect(res).toMatchObject({ ok: false, error: 'LOCKED' })
      expect('data' in res).toBe(false)
    }

    // Unlock and verify stale expectedProfile & stale expectedGeneration rejection on ALL 20 channels
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)
    const curGen = h.guard.getLedgerGeneration()
    for (const [channel, payload] of all20V5Calls) {
      const staleProfile = await h.invoke(channel, payload, h.trustedEvent, {
        expectedProfile: 'real', // currently on 'demo'
        expectedGeneration: curGen
      })
      expect(staleProfile).toMatchObject({ ok: false, error: 'STALE_GENERATION' })

      const staleGen = await h.invoke(channel, payload, h.trustedEvent, {
        expectedProfile: 'demo',
        expectedGeneration: curGen + 55
      })
      expect(staleGen).toMatchObject({ ok: false, error: 'STALE_GENERATION' })
    }
  })

  it('[P1-01/02/03/04/05 & Hardening] enforces stress-test inverse/cross FX + scope reserves + liability zero-shock, CSV reversed re-import & mutation-revision staleness, future-date rejection, fail-closed proxy partial failure, quote refresh coalescing, MCP context token invalidation & sync expectedRevision/expectedSha256', async () => {
    const h = createHarness()
    harnesses.push(h)

    // Setup investment account & non-investment bank account
    const groupRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, {
      name: '全球权益',
      scope: 'investment',
      color: '#2563eb'
    })
    expect(groupRes.ok).toBe(true)
    if (!groupRes.ok) return

    const cashGroupRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, {
      name: '日常现金',
      scope: 'net_worth_only',
      color: '#10b981'
    })
    expect(cashGroupRes.ok).toBe(true)
    if (!cashGroupRes.ok) return

    const brokerRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '美股券商',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groupRes.data.id
    })
    expect(brokerRes.ok).toBe(true)
    if (!brokerRes.ok) return

    const bankRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '日常银行卡',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: cashGroupRes.data.id
    })
    expect(bankRes.ok).toBe(true)
    if (!bankRes.ok) return

    // Seed inverse FX ONLY (CNY/USD = 0.125 -> USD/CNY = 8.00) so direct pair USD/CNY does NOT exist
    const repos = h.runtime.getRepositories()!
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'CNY/USD',
          rateMicros: 125_000, // 0.125 -> inverse USD/CNY = 8.000000
          quoteAt: '2026-12-10T08:00:00Z',
          fetchedAt: '2026-12-10T08:00:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-12-10'
    )

    // Deposit $1,000 USD cash into investment account (should value at ¥8,000 via inverse FX, NOT ¥1,000 1:1!)
    const depUsd = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DEPOSIT',
      eventDate: '2026-12-10',
      accountId: brokerRes.data.id,
      linkCashAccount: true,
      grossAmountMinor: 100_000, // $1,000.00
      currency: 'USD'
    })
    expect(depUsd.ok).toBe(true)

    // Deposit ¥50,000 CNY into broker and create a positive-valued liability holding (¥10,000)
    const depCny = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DEPOSIT',
      eventDate: '2026-12-10',
      accountId: brokerRes.data.id,
      linkCashAccount: true,
      grossAmountMinor: 5_000_000,
      currency: 'CNY'
    })
    expect(depCny.ok).toBe(true)

    const etfAssetRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 100_000_000,
      allowFractional: false,
      includeInInvestment: true,
      accountId: brokerRes.data.id,
      groupId: groupRes.data.id
    })
    expect(etfAssetRes.ok).toBe(true)

    const liabAssetRes = await h.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, {
      symbol: 'LOAN-1',
      market: 'NON_STANDARD',
      assetClass: 'liability',
      name: '消费分期',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      lotSizeScaled: 1_000_000,
      allowFractional: true,
      includeInInvestment: false,
      accountId: bankRes.data.id,
      groupId: cashGroupRes.data.id
    })
    expect(liabAssetRes.ok).toBe(true)
    if (!liabAssetRes.ok) return

    const calLiab = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_CALIBRATION, {
      assetId: liabAssetRes.data.id,
      observedDate: '2026-12-10',
      entryKind: 'VALUATION',
      observedBalanceMinor: 1_000_000, // ¥10,000 liability
      principalCostMinor: 1_000_000
    })
    expect(calLiab.ok).toBe(true)

    // Add a non-investment credit card statement (¥3,000 due within window) linked to bankRes (non-investment)
    const cardRes = await h.invoke<{ id: string }>(IPC_CHANNELS.OBLIGATIONS_UPSERT_CARD, {
      accountId: bankRes.data.id,
      cardName: '招行经典白',
      issuer: 'CMB',
      last4: '8888',
      creditLimitMinor: 5_000_000,
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bankRes.data.id,
      repayMode: 'manual',
      remindDays: [3, 1],
      remindTimeHhmm: '09:00',
      active: true
    })
    expect(cardRes.ok).toBe(true)
    if (!cardRes.ok) return

    const stmtRes = await h.invoke(IPC_CHANNELS.OBLIGATIONS_UPSERT_STATEMENT, {
      cardId: cardRes.data.id,
      cycleKey: '2026-12',
      statementDate: '2026-12-05',
      dueDate: '2026-12-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: bankRes.data.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 300_000, // ¥3,000
      adjustmentsMinor: 0
    })
    expect(stmtRes.ok).toBe(true)

    // 1. [P1-01 & P1-02] Stress Test: inverse FX (¥8,000 not ¥1,000), liability 0%-shock invariant, scope-consistent reserves
    const zeroShockScenario = {
      scenarioId: 'custom' as const,
      name: '零冲击校验',
      description: '0% shock invariant',
      assetClassShockBps: {},
      fxShockBpsByCurrency: {}
    }
    const nwStress = await h.invoke<StressAndCorrelationBundle>(
      IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION,
      { scope: 'net_worth', asOfDate: '2026-12-10', customScenario: zeroShockScenario }
    )
    expect(nwStress.ok).toBe(true)
    if (nwStress.ok) {
      // Cash = ¥50,000 CNY + $1,000 * 8 = ¥58,000 (5,800,000 minor); Liabilities = ¥10,000 + ¥3,000 card = ¥13,000
      expect(nwStress.data.stressResult.currentAvailableCashBaseMinor).toBe(5_800_000)
      expect(nwStress.data.stressResult.mandatoryReservedBaseMinor).toBe(300_000)
      expect(nwStress.data.stressResult.shockedNetWorthBaseMinor).toBe(
        nwStress.data.stressResult.currentNetWorthBaseMinor
      )
      expect(nwStress.data.stressResult.netWorthDeltaBaseMinor).toBe(0)
    }

    const invStress = await h.invoke<StressAndCorrelationBundle>(
      IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION,
      { scope: 'investment', asOfDate: '2026-12-10', customScenario: zeroShockScenario }
    )
    expect(invStress.ok).toBe(true)
    if (invStress.ok) {
      // Investment scope excludes non-investment bank card reserve!
      expect(invStress.data.stressResult.mandatoryReservedBaseMinor).toBe(0)
      expect(invStress.data.stressResult.netWorthDeltaBaseMinor).toBe(0)
    }

    // 2. [P1-05] Future-dated actual trade MUST be rejected with VALIDATION_ERROR (today is 2026-12-11)
    const futureTrade = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DEPOSIT',
      eventDate: '2026-12-12',
      accountId: brokerRes.data.id,
      linkCashAccount: true,
      grossAmountMinor: 100_000,
      currency: 'CNY'
    })
    expect(futureTrade).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    // 3. [P1-04] Unified ledger mutation revision invalidates stale CSV preview tokens after a manual trade
    const csvSample1 = [
      'date,type,symbol,quantity,price,amount,currency,fee,external_tx_id',
      '2026-12-10,BUY,510300,100,4.00,400.00,CNY,1.00,IPC-REV-001'
    ].join('\n')
    const preview1 = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: csvSample1,
      targetAccountId: brokerRes.data.id,
      defaultCurrency: 'CNY',
      institutionCode: 'IBKR',
      externalAccountRef: 'U999'
    })
    expect(preview1.ok).toBe(true)
    if (!preview1.ok) return
    expect(preview1.data.preview.validRows).toHaveLength(1)

    // Perform an intervening manual ledger mutation (does NOT disturb guard.getLedgerGeneration())
    const genBeforeTrade = h.guard.getLedgerGeneration()
    const interveningTrade = await h.invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DEPOSIT',
      eventDate: '2026-12-10',
      accountId: brokerRes.data.id,
      linkCashAccount: true,
      grossAmountMinor: 10_000,
      currency: 'CNY'
    })
    expect(interveningTrade.ok).toBe(true)
    expect(h.guard.getLedgerGeneration()).toBe(genBeforeTrade)

    // Committing the pre-trade previewToken MUST fail with INVALID_PREVIEW_TOKEN!
    const staleCsvCommit = await h.invoke(IPC_CHANNELS.CSV_COMMIT_IMPORT, {
      previewToken: preview1.data.previewToken,
      rows: preview1.data.preview.validRows,
      linkCashAccount: true
    })
    expect(staleCsvCommit).toMatchObject({ ok: false, error: 'INVALID_PREVIEW_TOKEN' })

    // 4. [P1-03] Fresh preview -> commit -> reverse -> re-preview marks reversed duplicate cleanly (no UNIQUE crash!)
    const preview2 = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: csvSample1,
      targetAccountId: brokerRes.data.id,
      defaultCurrency: 'CNY',
      institutionCode: 'IBKR',
      externalAccountRef: 'U999'
    })
    expect(preview2.ok).toBe(true)
    if (!preview2.ok) return

    const commit2 = await h.invoke<{ importedCount: number; skippedCount: number }>(
      IPC_CHANNELS.CSV_COMMIT_IMPORT,
      {
        previewToken: preview2.data.previewToken,
        rows: preview2.data.preview.validRows,
        linkCashAccount: true
      }
    )
    expect(commit2).toMatchObject({ ok: true, data: { importedCount: 1, skippedCount: 0 } })

    const eventsAfterCommit = await h.invoke<LedgerEventWithEntries[]>(IPC_CHANNELS.LEDGER_LIST_EVENTS)
    expect(eventsAfterCommit.ok).toBe(true)
    if (!eventsAfterCommit.ok) return
    const importedEv = eventsAfterCommit.data.find((e) => e.event.externalTxId === 'IPC-REV-001')!
    const revRes = await h.invoke(IPC_CHANNELS.LEDGER_REVERSE_EVENT, {
      eventId: importedEv.event.id,
      note: 'Undo CSV fill'
    })
    expect(revRes.ok).toBe(true)

    const preview3 = await h.invoke<PreviewPasteCsvResponse>(IPC_CHANNELS.CSV_PREVIEW_PASTE, {
      rawText: csvSample1,
      targetAccountId: brokerRes.data.id,
      defaultCurrency: 'CNY',
      institutionCode: 'IBKR',
      externalAccountRef: 'U999'
    })
    expect(preview3.ok).toBe(true)
    if (preview3.ok) {
      expect(preview3.data.preview.validRows).toHaveLength(0)
      expect(preview3.data.preview.duplicateExactRows).toHaveLength(1)
      expect(preview3.data.preview.duplicateExactRows[0].reason).toContain('已冲正')
    }

    // 5. [Task 6a] Partial proxy failure across sessions blocks ALL outbound fail-closed until a clean update succeeds
    const failIntelProxy = vi
      .spyOn(h.intelService, 'updateProxyConfig')
      .mockRejectedValueOnce(new Error('intel session setProxy failed'))
    const partialProxyRes = await h.invoke(IPC_CHANNELS.APP_UPDATE_SETTINGS, {
      proxy: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    expect(partialProxyRes).toMatchObject({ ok: false, error: 'PROXY_UNREACHABLE' })
    failIntelProxy.mockRestore()

    const blockedQuotes = await h.invoke(IPC_CHANNELS.QUOTES_REFRESH_NOW)
    expect(blockedQuotes).toMatchObject({ ok: false, error: 'PROXY_UNREACHABLE' })
    const blockedIntel = await h.invoke(IPC_CHANNELS.INTEL_REFRESH_FEEDS)
    expect(blockedIntel).toMatchObject({ ok: false, error: 'PROXY_UNREACHABLE' })

    // WebDAV SYNC_GET_STATUS MUST also be blocked fail-closed while proxy outage latch is active!
    const prevSyncMode = await h.invoke(IPC_CHANNELS.SYNC_UPDATE_SETTINGS, {
      mode: 'webdav',
      webdavUrl: 'https://dav.example.com/remote.php/dav/files/test',
      webdavUsername: 'test'
    })
    expect(prevSyncMode.ok).toBe(true)
    const blockedSyncStatus = await h.invoke(IPC_CHANNELS.SYNC_GET_STATUS)
    expect(blockedSyncStatus).toMatchObject({ ok: false, error: 'PROXY_UNREACHABLE' })
    expect(
      (await h.invoke(IPC_CHANNELS.SYNC_UPDATE_SETTINGS, { mode: 'folder' })).ok
    ).toBe(true)

    // Applying a valid proxy across ALL sessions clears the outage latch
    const recoveredProxy = await h.invoke(IPC_CHANNELS.APP_UPDATE_SETTINGS, {
      proxy: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    expect(recoveredProxy.ok).toBe(true)

    // 6. [Task 6b] Concurrent quote refreshes coalesce cleanly (single refreshQuotes call, no duplicate snapshot work)
    let resolveDelayed!: (val: Awaited<ReturnType<QuoteService['refreshQuotes']>>) => void
    const delayedRefresh = new Promise<Awaited<ReturnType<QuoteService['refreshQuotes']>>>(
      (resolve) => {
        resolveDelayed = resolve
      }
    )
    const refreshSpy = vi.spyOn(h.quoteService, 'refreshQuotes').mockReturnValueOnce(delayedRefresh)
    const p1 = h.invoke<QuoteRefreshResult>(IPC_CHANNELS.QUOTES_REFRESH_NOW)
    const p2 = h.invoke<QuoteRefreshResult>(IPC_CHANNELS.QUOTES_REFRESH_NOW)
    resolveDelayed({
      quotes: [],
      fxRates: [],
      cancelled: false,
      result: {
        updatedCount: 0,
        failedCount: 0,
        fxUpdatedCount: 0,
        offlineMode: false,
        proxyMode: 'direct',
        refreshedAt: '2026-12-11T04:00:00.000Z',
        errors: []
      }
    })
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(refreshSpy).toHaveBeenCalledTimes(1)
    refreshSpy.mockRestore()

    // 7. [Task 6c] MCP token invalidation on accessMode change & profile switch
    const invalidateSpy = vi.spyOn(h.mcpService, 'invalidateTokensOnContextChange')
    const mcpChange = await h.invoke<McpGetStatusResponse>(IPC_CHANNELS.MCP_UPDATE_SETTINGS, {
      enabled: true,
      accessMode: 'full_amounts'
    })
    expect(mcpChange.ok).toBe(true)
    expect(invalidateSpy).toHaveBeenCalledWith('access_level_change')

    const switched = await h.invoke<BootstrapState>(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(switched.ok).toBe(true)
    expect(invalidateSpy).toHaveBeenCalledWith('profile_switch')
    invalidateSpy.mockRestore()

    // Switch back to real for sync pass-through test
    expect((await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')).ok).toBe(true)

    // 8. [Task 6d] SYNC_PULL_AND_RESTORE forwards expectedRevision & expectedSha256 and maps SYNC_SNAPSHOT_CHANGED cleanly
    const expectedSha = 'a'.repeat(64)
    const pullSpy = vi.spyOn(h.syncMirrorService, 'pullAndVerifyOrRestore').mockResolvedValueOnce({
      status: 'verified_only',
      manifest: null,
      sha256Verified: true,
      message: 'ok'
    })
    const verifyRes = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
      passphrase: 'test-passphrase-1234',
      verifyOnly: true,
      expectedRevision: 7,
      expectedSha256: expectedSha
    })
    expect(verifyRes.ok).toBe(true)
    expect(pullSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        verifyOnly: true,
        expectedRevision: 7,
        expectedSha256: expectedSha
      })
    )

    const changedErr = Object.assign(new Error('remote manifest changed'), {
      code: 'SYNC_SNAPSHOT_CHANGED'
    })
    pullSpy.mockRejectedValueOnce(changedErr)
    const conflictRes = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
      passphrase: 'test-passphrase-1234',
      verifyOnly: false,
      expectedRevision: 7,
      expectedSha256: expectedSha
    })
    expect(conflictRes).toMatchObject({ ok: false, error: 'SYNC_SNAPSHOT_CHANGED' })
    pullSpy.mockRestore()

    // 9. [P0-03-A] Real sync restore (!verifyOnly) MUST reject missing expectedRevision or expectedSha256 with VALIDATION_ERROR
    const pullSpyGuard = vi.spyOn(h.syncMirrorService, 'pullAndVerifyOrRestore')
    const missingBoth = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
      passphrase: 'test-passphrase-1234',
      verifyOnly: false
    })
    expect(missingBoth).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const missingSha = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
      passphrase: 'test-passphrase-1234',
      expectedRevision: 1
    })
    expect(missingSha).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })

    const missingRev = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
      passphrase: 'test-passphrase-1234',
      expectedSha256: expectedSha
    })
    expect(missingRev).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })
    expect(pullSpyGuard).not.toHaveBeenCalled()
    pullSpyGuard.mockRestore()

    // 10. [P1-01] Split-rounded FX cash (rate=7.6, avail=1c, frozen=1c -> total=2c => 15c) yields exact 0-cent delta at 0% shock via IPC
    const hRound = createHarness()
    harnesses.push(hRound)
    const gRound = await hRound.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, {
      name: '外币现金',
      scope: 'investment',
      color: '#0ea5e9'
    })
    expect(gRound.ok).toBe(true)
    if (!gRound.ok) return
    const accRound = await hRound.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: 'USD账户',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: gRound.data.id
    })
    expect(accRound.ok).toBe(true)
    if (!accRound.ok) return
    hRound.runtime.getRepositories()!.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_600_000, // 7.6 -> 1c=8c, 1c=8c, total 2c=15c
          quoteAt: '2026-12-11T04:00:00Z',
          fetchedAt: '2026-12-11T04:00:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-12-11'
    )
    const cpRound = await hRound.invoke(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, {
      accountId: accRound.data.id,
      currency: 'USD',
      observedDate: '2026-12-11',
      observedTotalBalanceMinor: 2, // 2 cents total
      frozenBalanceMinor: 1 // 1 cent frozen + 1 cent available
    })
    expect(cpRound.ok).toBe(true)
    const roundStress = await hRound.invoke<StressAndCorrelationBundle>(
      IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION,
      { scope: 'investment', asOfDate: '2026-12-11', customScenario: zeroShockScenario }
    )
    expect(roundStress.ok).toBe(true)
    if (roundStress.ok) {
      expect(roundStress.data.stressResult.currentNetWorthBaseMinor).toBe(15)
      expect(roundStress.data.stressResult.shockedNetWorthBaseMinor).toBe(15)
      expect(roundStress.data.stressResult.netWorthDeltaBaseMinor).toBe(0)
    }

    // 11. [P1] Negative cash (+100 & -80 across two accounts -> net +20) yields exact 0 delta at 0% shock
    const hNeg = createHarness()
    harnesses.push(hNeg)
    const gNeg = await hNeg.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, {
      name: '融资融券组合',
      scope: 'investment',
      color: '#6366f1'
    })
    expect(gNeg.ok).toBe(true)
    if (!gNeg.ok) return
    const accPos = await hNeg.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '正现金账户',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: gNeg.data.id
    })
    const accNeg = await hNeg.invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '融资透支账户',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: gNeg.data.id
    })
    expect(accPos.ok && accNeg.ok).toBe(true)
    if (!accPos.ok || !accNeg.ok) return
    expect(
      (
        await hNeg.invoke(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, {
          accountId: accPos.data.id,
          currency: 'CNY',
          observedDate: '2026-12-11',
          observedTotalBalanceMinor: 100,
          frozenBalanceMinor: 0
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await hNeg.invoke(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, {
          accountId: accNeg.data.id,
          currency: 'CNY',
          observedDate: '2026-12-11',
          observedTotalBalanceMinor: -80,
          frozenBalanceMinor: 0
        })
      ).ok
    ).toBe(true)
    const negStress = await hNeg.invoke<StressAndCorrelationBundle>(
      IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION,
      { scope: 'investment', asOfDate: '2026-12-11', customScenario: zeroShockScenario }
    )
    expect(negStress.ok).toBe(true)
    if (negStress.ok) {
      expect(negStress.data.stressResult.currentNetWorthBaseMinor).toBe(20)
      expect(negStress.data.stressResult.shockedNetWorthBaseMinor).toBe(20)
      expect(negStress.data.stressResult.netWorthDeltaBaseMinor).toBe(0)
    }

    // 12. [P0-03-B & SYNC_IN_PROGRESS] forceOverwriteOnConflict requires (expectedTargetIdentity, expectedRevision, expectedSha256), forwards them, and maps SYNC_IN_PROGRESS cleanly
    const pushSpy = vi.spyOn(h.syncMirrorService, 'pushEncryptedMirror')
    const badForcePush = await h.invoke(IPC_CHANNELS.SYNC_PUSH_NOW, {
      passphrase: 'test-passphrase-1234',
      forceOverwriteOnConflict: true
    })
    expect(badForcePush).toMatchObject({ ok: false, error: 'VALIDATION_ERROR' })
    expect(pushSpy).not.toHaveBeenCalled()

    pushSpy.mockResolvedValueOnce({
      status: 'pushed',
      manifest: null,
      remoteManifest: null,
      prunedCount: 0,
      message: 'ok'
    })
    const validForcePush = await h.invoke(IPC_CHANNELS.SYNC_PUSH_NOW, {
      passphrase: 'test-passphrase-1234',
      forceOverwriteOnConflict: true,
      expectedTargetIdentity: 'folder:/tmp/sync-target',
      expectedRevision: 5,
      expectedSha256: expectedSha
    })
    expect(validForcePush.ok).toBe(true)
    expect(pushSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        forceOverwriteOnConflict: true,
        expectedTargetIdentity: 'folder:/tmp/sync-target',
        expectedRevision: 5,
        expectedSha256: expectedSha
      })
    )

    const inProgressErr = Object.assign(new Error('sync already in progress'), {
      code: 'SYNC_IN_PROGRESS'
    })
    pushSpy.mockRejectedValueOnce(inProgressErr)
    const busyPush = await h.invoke(IPC_CHANNELS.SYNC_PUSH_NOW, {
      passphrase: 'test-passphrase-1234'
    })
    expect(busyPush).toMatchObject({ ok: false, error: 'SYNC_IN_PROGRESS' })
    pushSpy.mockRestore()
  })

  it('[P1-03] SYNC_PULL_AND_RESTORE real IPC restore succeeds across Folder & WebDAV without self-aborting while preserving external abort protection', async () => {
    const syncPassphrase = 'StrongIpcRestorePass!2026'

    // 1. Folder channel: push -> local drift -> real IPC restore -> verify status, cursor & ledger content
    {
      const h = createHarness()
      harnesses.push(h)
      const syncFolder = path.join(h.tmpDir, 'sync-folder')
      fs.mkdirSync(syncFolder, { recursive: true })

      const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
        IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
      )
      expect(groupsRes.ok).toBe(true)
      if (!groupsRes.ok) return
      const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

      expect(
        (
          await h.invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
            name: 'Folder Sentinel Account',
            institution: 'Sentinel',
            accountType: 'broker',
            defaultCurrency: 'CNY',
            isLiquidCash: true,
            includeInInvestment: true,
            groupId: invGroup.id
          })
        ).ok
      ).toBe(true)

      await h.syncMirrorService.updateSettings({
        enabled: true,
        mode: 'folder',
        folderPath: syncFolder,
        syncPassphrase
      })

      const pushRes = await h.invoke<{
        status: string
        manifest: { revision: number; sha256: string } | null
      }>(IPC_CHANNELS.SYNC_PUSH_NOW, { passphrase: syncPassphrase })
      expect(pushRes.ok).toBe(true)
      if (!pushRes.ok || !pushRes.data.manifest) return
      const pushedRev = pushRes.data.manifest.revision
      const pushedSha = pushRes.data.manifest.sha256

      // Introduce local drift after push
      expect(
        (
          await h.invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
            name: 'Folder Local Drift Account',
            institution: 'Drift',
            accountType: 'broker',
            defaultCurrency: 'CNY',
            isLiquidCash: true,
            includeInInvestment: true,
            groupId: invGroup.id
          })
        ).ok
      ).toBe(true)

      const genBefore = h.guard.getLedgerGeneration()
      const restoreRes = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
        passphrase: syncPassphrase,
        verifyOnly: false,
        expectedRevision: pushedRev,
        expectedSha256: pushedSha
      })
      expect(restoreRes.ok).toBe(true)
      if (!restoreRes.ok) return
      expect(restoreRes.data.status).toBe('restored')
      expect(restoreRes.data.ledgerGeneration).toBe(genBefore + 1)
      expect(h.syncMirrorService.getSettings().lastSyncedRevision).toBe(pushedRev)

      const accountsAfter = h.runtime.getRepositories()!.portfolio.listAccounts({ includeArchived: true })
      const namesAfter = accountsAfter.map((a) => a.name)
      expect(namesAfter).toContain('Folder Sentinel Account')
      expect(namesAfter).not.toContain('Folder Local Drift Account')
    }

    // 2. WebDAV channel: push -> local drift -> real IPC restore -> verify status, cursor & ledger content
    //    plus external abortAllInFlight() during WebDAV snapshot GET still aborts cleanly
    {
      const davStore = new Map<string, Buffer>()
      let abortNextSnapshotGet = false
      let harnessRef: TestHarness | null = null

      const h = createHarness({
        webdavFetchImpl: async (url, init) => {
          if (init.method === 'MKCOL') {
            return {
              ok: false,
              status: 405,
              statusText: 'Method Not Allowed',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          if (init.method === 'PUT') {
            const bodyBuf =
              typeof init.body === 'string'
                ? Buffer.from(init.body, 'utf-8')
                : Buffer.from(init.body ?? new Uint8Array())
            davStore.set(url, bodyBuf)
            return {
              ok: true,
              status: 201,
              statusText: 'Created',
              text: async () => '',
              arrayBuffer: async () => new ArrayBuffer(0)
            }
          }
          if (init.method === 'GET') {
            if (abortNextSnapshotGet && url.endsWith('.gsbackup')) {
              abortNextSnapshotGet = false
              harnessRef?.syncMirrorService.abortAllInFlight()
            }
            const found = davStore.get(url)
            if (!found) {
              return {
                ok: false,
                status: 404,
                statusText: 'Not Found',
                text: async () => '',
                arrayBuffer: async () => new ArrayBuffer(0)
              }
            }
            return {
              ok: true,
              status: 200,
              statusText: 'OK',
              text: async () => found.toString('utf-8'),
              arrayBuffer: async () =>
                found.buffer.slice(found.byteOffset, found.byteOffset + found.byteLength) as ArrayBuffer
            }
          }
          return {
            ok: false,
            status: 405,
            statusText: 'Method Not Allowed',
            text: async () => '',
            arrayBuffer: async () => new ArrayBuffer(0)
          }
        }
      })
      harnessRef = h
      harnesses.push(h)

      const groupsRes = await h.invoke<Array<{ id: string; scope: string }>>(
        IPC_CHANNELS.PORTFOLIO_LIST_GROUPS
      )
      expect(groupsRes.ok).toBe(true)
      if (!groupsRes.ok) return
      const invGroup = groupsRes.data.find((g) => g.scope === 'investment')!

      expect(
        (
          await h.invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
            name: 'WebDAV Sentinel Account',
            institution: 'Sentinel',
            accountType: 'broker',
            defaultCurrency: 'USD',
            isLiquidCash: true,
            includeInInvestment: true,
            groupId: invGroup.id
          })
        ).ok
      ).toBe(true)

      await h.syncMirrorService.updateSettings({
        enabled: true,
        mode: 'webdav',
        webdavUrl: 'https://dav.example.com/remote.php/dav/files/u',
        webdavUsername: 'u',
        webdavPassword: 'pw',
        webdavRemoteDir: 'Gildstep-Sync',
        syncPassphrase
      })

      const pushRes = await h.invoke<{
        status: string
        manifest: { revision: number; sha256: string } | null
      }>(IPC_CHANNELS.SYNC_PUSH_NOW, { passphrase: syncPassphrase })
      expect(pushRes.ok).toBe(true)
      if (!pushRes.ok || !pushRes.data.manifest) return
      const pushedRev = pushRes.data.manifest.revision
      const pushedSha = pushRes.data.manifest.sha256

      // Introduce local drift
      expect(
        (
          await h.invoke(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
            name: 'WebDAV Local Drift Account',
            institution: 'Drift',
            accountType: 'broker',
            defaultCurrency: 'USD',
            isLiquidCash: true,
            includeInInvestment: true,
            groupId: invGroup.id
          })
        ).ok
      ).toBe(true)

      // 2a. External abortAllInFlight during snapshot GET MUST fail cleanly without swapping DB
      const genBeforeAbort = h.guard.getLedgerGeneration()
      abortNextSnapshotGet = true
      const abortedRes = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
        passphrase: syncPassphrase,
        verifyOnly: false,
        expectedRevision: pushedRev,
        expectedSha256: pushedSha
      })
      expect(abortedRes.ok).toBe(false)
      expect(h.guard.getLedgerGeneration()).toBe(genBeforeAbort)
      expect(
        h.runtime
          .getRepositories()!
          .portfolio.listAccounts({ includeArchived: true })
          .map((a) => a.name)
      ).toContain('WebDAV Local Drift Account')

      // 2b. Clean WebDAV IPC restore succeeds without self-aborting, updates cursor & restores DB
      const genBeforeRestore = h.guard.getLedgerGeneration()
      const restoreRes = await h.invoke<SyncPullResult>(IPC_CHANNELS.SYNC_PULL_AND_RESTORE, {
        passphrase: syncPassphrase,
        verifyOnly: false,
        expectedRevision: pushedRev,
        expectedSha256: pushedSha
      })
      expect(restoreRes.ok).toBe(true)
      if (!restoreRes.ok) return
      expect(restoreRes.data.status).toBe('restored')
      expect(restoreRes.data.ledgerGeneration).toBe(genBeforeRestore + 1)
      expect(h.syncMirrorService.getSettings().lastSyncedRevision).toBe(pushedRev)

      const namesAfter = h.runtime
        .getRepositories()!
        .portfolio.listAccounts({ includeArchived: true })
        .map((a) => a.name)
      expect(namesAfter).toContain('WebDAV Sentinel Account')
      expect(namesAfter).not.toContain('WebDAV Local Drift Account')
    }
  })

  it('[v0.9.2 #9 & R4-B] manual_paste prompt binding fails closed after lock/eviction/ambiguity and enforces authoritative promptRef metadata', async () => {
    const h = createHarness()
    const repos = h.runtime.getRepositories()!
    const groups = repos.portfolio.listGroups()
    const invGroup = groups.find((g) => g.scope === 'investment')!
    repos.portfolio.addWatchlistItem({
      symbol: 'AAA',
      name: 'US Triple A',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })

    // 1. Copy prompt scoped strictly to US:AAA
    const packRes = await h.invoke<{ promptHash: string; combinedPrompt: string }>(
      IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK,
      {
        scope: 'investment',
        groupScopeKey: invGroup.id,
        asOfDate: '2026-12-11',
        strategyLens: 'rebalance_value',
        targetMode: 'watchlist_batch',
        focusSymbols: ['AAA'],
        privacyRatioOnly: true
      }
    )
    expect(packRes.ok).toBe(true)
    if (!packRes.ok) return
    const aaaRef = packRes.data.promptHash
    expect(aaaRef).toMatch(/^req-[0-9a-f]{16}$/)
    expect(packRes.data.combinedPrompt).toContain(`"promptRef": "${aaaRef}"`)

    const makeJson = (symbol: string, market?: string, promptRef?: string) =>
      JSON.stringify({
        schemaVersion: 1,
        ...(promptRef ? { promptRef } : {}),
        title: `Analysis ${symbol}`,
        summary: 'Summary',
        marketRegime: 'neutral',
        portfolioDiagnosis: ['ok'],
        actionPlan: ['ok'],
        riskWarnings: [],
        disclaimer: 'For reference only',
        signals: [
          {
            symbol,
            name: symbol,
            ...(market ? { market } : {}),
            rawScore: 70,
            adjustedScore: 70,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'Thesis',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          }
        ]
      })

    // Lock and unlock -> prompt binding MUST be cleared and fail closed with CONFLICT (NEVER unconstrained!)
    const setPin = await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })
    expect(setPin.ok).toBe(true)
    const lockRes = await h.invoke(IPC_CHANNELS.SECURITY_LOCK)
    expect(lockRes.ok).toBe(true)
    const unlockRes = await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })
    expect(unlockRes.ok).toBe(true)

    const afterLockImport = await h.invoke(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('BBB', 'US'),
      promptHash: aaaRef,
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    expect(afterLockImport.ok).toBe(false)
    if (!afterLockImport.ok) {
      expect(afterLockImport.error).toBe('CONFLICT')
    }

    // 2. Copy Prompt A (CUSTOM-A -> FOCUS-1, investment/invGroup/full_amounts=false) then
    //    Copy Prompt B (CUSTOM-B -> FOCUS-1, net_worth/ALL/privacy_ratio_only)
    const packA = await h.invoke<{ promptHash: string; combinedPrompt: string }>(
      IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK,
      {
        scope: 'investment',
        groupScopeKey: invGroup.id,
        asOfDate: '2026-12-10',
        strategyLens: 'quality_growth',
        targetMode: 'single_symbol',
        focusSymbols: ['CUSTOM-A'],
        privacyRatioOnly: true
      }
    )
    expect(packA.ok).toBe(true)
    if (!packA.ok) return
    const packB = await h.invoke<{ promptHash: string; combinedPrompt: string }>(
      IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK,
      {
        scope: 'net_worth',
        groupScopeKey: 'ALL',
        asOfDate: '2026-12-11',
        strategyLens: 'rebalance_value',
        targetMode: 'single_symbol',
        focusSymbols: ['CUSTOM-B'],
        privacyRatioOnly: true
      }
    )
    expect(packB.ok).toBe(true)
    if (!packB.ok) return
    expect(packA.data.promptHash).not.toBe(packB.data.promptHash)

    // 2a. Pasting Prompt A's result WITHOUT promptRef while UI holds Prompt B's promptHash MUST FAIL CLOSED
    //     (never silently misattribute CUSTOM-A's FOCUS-1 to CUSTOM-B!)
    const ambigPaste = await h.invoke(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('FOCUS-1'),
      promptHash: packB.data.promptHash,
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    expect(ambigPaste.ok).toBe(false)
    if (!ambigPaste.ok) {
      expect(ambigPaste.error).toBe('CONFLICT')
    }

    // 2b. Pasting Prompt A's result WITH promptRef = packA.promptHash (even while caller passes Prompt B's UI state!)
    //     resolves CUSTOM-A AND binds authoritative metadata (investment / invGroup.id / 2026-12-10 / growth_momentum)!
    const boundPaste = await h.invoke<{
      report: {
        scope: string
        groupScopeKey: string
        asOfDate: string
        strategyLens: string
        privacyMode: string
      }
      signals: Array<{ symbol: string }>
    }>(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('FOCUS-1', undefined, packA.data.promptHash),
      promptHash: packB.data.promptHash,
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'full_amounts',
      includeAmounts: true
    })
    expect(boundPaste.ok).toBe(true)
    if (!boundPaste.ok) return
    expect(boundPaste.data.signals.map((s) => s.symbol)).toEqual(['CUSTOM-A'])
    expect(boundPaste.data.report.scope).toBe('investment')
    expect(boundPaste.data.report.groupScopeKey).toBe(invGroup.id)
    expect(boundPaste.data.report.asOfDate).toBe('2026-12-10')
    expect(boundPaste.data.report.strategyLens).toBe('quality_growth')
    expect(boundPaste.data.report.privacyMode).toBe('privacy_ratio_only')

    // 3. P2-02: Embedded JSON schema in Copy Prompt for BOTH manual_paste and custom_cli MUST declare
    //    required `promptRef: { type: 'string', const: promptHash }` (zero conflict with additionalProperties: false!)
    for (const copyTarget of ['manual_paste', 'custom_cli'] as const) {
      const schemaPack = await h.invoke<{ promptHash: string; combinedPrompt: string }>(
        IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK,
        {
          scope: 'investment',
          groupScopeKey: invGroup.id,
          asOfDate: '2026-12-11',
          strategyLens: 'rebalance_value',
          targetMode: 'single_symbol',
          focusSymbols: ['CUSTOM-SCHEMA'],
          privacyRatioOnly: true,
          target: copyTarget
        }
      )
      expect(schemaPack.ok).toBe(true)
      if (!schemaPack.ok) return
      const jsonBlocks = Array.from(schemaPack.data.combinedPrompt.matchAll(/```json\n([\s\S]*?)\n```/g)).map(
        (m) => m[1]
      )
      const embeddedSchema = JSON.parse(jsonBlocks[jsonBlocks.length - 1]!)
      expect(embeddedSchema.additionalProperties).toBe(false)
      expect(embeddedSchema.required).toContain('promptRef')
      expect(embeddedSchema.properties.promptRef).toEqual({
        type: 'string',
        const: schemaPack.data.promptHash
      })
    }

    // 4. P1-04 Counterexample B: Unbound manual_paste (promptHash omitted / 'manual', e.g. after remount)
    //    with an active session anonymized token FOCUS-1 MUST FAIL CLOSED with CONFLICT (never save literal FOCUS-1!)
    const unboundOpaque = await h.invoke(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('FOCUS-1'),
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    expect(unboundOpaque.ok).toBe(false)
    if (!unboundOpaque.ok) {
      expect(unboundOpaque.error).toBe('CONFLICT')
    }

    // 5. P1-04 Counterexample A: Copy Prompt for literal HK:ITEM-1 then Copy Prompt for opaque HK:^HSI (-> ITEM-1).
    //    Pasting ITEM-1 WITHOUT promptRef while UI holds B's promptHash MUST FAIL CLOSED with CONFLICT
    //    (NEVER misattribute literal HK:ITEM-1 to HK:^HSI!), while explicit promptRef resolves each accurately!
    repos.portfolio.addWatchlistItem({
      symbol: 'ITEM-1',
      name: 'Literal Item One',
      market: 'HK',
      currency: 'HKD',
      priceUnit: 'share',
      assetClass: 'equity_hk'
    })
    repos.portfolio.addWatchlistItem({
      symbol: '^HSI',
      name: 'Hang Seng Index',
      market: 'HK',
      currency: 'HKD',
      priceUnit: 'share',
      assetClass: 'equity_hk'
    })
    const litPack = await h.invoke<{ promptHash: string }>(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, {
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      strategyLens: 'rebalance_value',
      targetMode: 'single_symbol',
      focusSymbols: ['ITEM-1'],
      privacyRatioOnly: true
    })
    const opaquePack = await h.invoke<{ promptHash: string }>(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, {
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      strategyLens: 'rebalance_value',
      targetMode: 'single_symbol',
      focusSymbols: ['^HSI'],
      privacyRatioOnly: true
    })
    expect(litPack.ok && opaquePack.ok).toBe(true)
    if (!litPack.ok || !opaquePack.ok) return

    const litVsOpaqueAmbig = await h.invoke(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('ITEM-1'),
      promptHash: opaquePack.data.promptHash,
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    expect(litVsOpaqueAmbig.ok).toBe(false)
    if (!litVsOpaqueAmbig.ok) {
      expect(litVsOpaqueAmbig.error).toBe('CONFLICT')
    }

    const litResolved = await h.invoke<{ signals: Array<{ market: string | null; symbol: string }> }>(
      IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT,
      {
        rawText: makeJson('ITEM-1', undefined, litPack.data.promptHash),
        promptHash: opaquePack.data.promptHash,
        strategyLens: 'rebalance_value',
        scope: 'investment',
        groupScopeKey: 'ALL',
        asOfDate: '2026-12-11',
        privacyMode: 'privacy_ratio_only',
        includeAmounts: false
      }
    )
    expect(litResolved.ok).toBe(true)
    if (litResolved.ok) {
      expect(litResolved.data.signals.map((s) => `${s.market}:${s.symbol}`)).toEqual(['HK:ITEM-1'])
    }

    const opaqueResolved = await h.invoke<{ signals: Array<{ market: string | null; symbol: string }> }>(
      IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT,
      {
        rawText: makeJson('ITEM-1', undefined, opaquePack.data.promptHash),
        promptHash: litPack.data.promptHash,
        strategyLens: 'rebalance_value',
        scope: 'investment',
        groupScopeKey: 'ALL',
        asOfDate: '2026-12-11',
        privacyMode: 'privacy_ratio_only',
        includeAmounts: false
      }
    )
    expect(opaqueResolved.ok).toBe(true)
    if (opaqueResolved.ok) {
      expect(opaqueResolved.data.signals.map((s) => `${s.market}:${s.symbol}`)).toEqual(['HK:^HSI'])
    }

    // 6. P1-04 (R6): Fresh unlocked session — copy single-symbol Prompt A (CUSTOM-SOLO -> FOCUS-1),
    //    then copy unrelated portfolio Prompt B (only AAA, NO FOCUS-1 in reverseSymbolMap).
    //    Pasting A's FOCUS-1 WITHOUT promptRef while UI holds B's valid promptHash MUST FAIL CLOSED with CONFLICT
    //    (NEVER persist literal [null, 'FOCUS-1'] under Prompt B's metadata!), while explicit promptRef succeeds!
    expect((await h.invoke(IPC_CHANNELS.SECURITY_LOCK)).ok).toBe(true)
    expect((await h.invoke(IPC_CHANNELS.SECURITY_VERIFY_PIN, { pin: '246810' })).ok).toBe(true)
    const soloA = await h.invoke<{ promptHash: string }>(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, {
      scope: 'investment',
      groupScopeKey: invGroup.id,
      asOfDate: '2026-12-10',
      strategyLens: 'quality_growth',
      targetMode: 'single_symbol',
      focusSymbols: ['CUSTOM-SOLO'],
      privacyRatioOnly: true
    })
    const portfolioB = await h.invoke<{ promptHash: string }>(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, {
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      strategyLens: 'rebalance_value',
      targetMode: 'portfolio',
      privacyRatioOnly: true
    })
    expect(soloA.ok && portfolioB.ok).toBe(true)
    if (!soloA.ok || !portfolioB.ok) return

    const wrongBindingPaste = await h.invoke(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('FOCUS-1'),
      promptHash: portfolioB.data.promptHash,
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    expect(wrongBindingPaste.ok).toBe(false)
    if (!wrongBindingPaste.ok) {
      expect(wrongBindingPaste.error).toBe('CONFLICT')
    }

    const explicitSoloPaste = await h.invoke<{
      report: { scope: string; strategyLens: string }
      signals: Array<{ symbol: string }>
    }>(IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT, {
      rawText: makeJson('FOCUS-1', undefined, soloA.data.promptHash),
      promptHash: portfolioB.data.promptHash,
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    expect(explicitSoloPaste.ok).toBe(true)
    if (explicitSoloPaste.ok) {
      expect(explicitSoloPaste.data.signals.map((s) => s.symbol)).toEqual(['CUSTOM-SOLO'])
      expect(explicitSoloPaste.data.report.scope).toBe('investment')
      expect(explicitSoloPaste.data.report.strategyLens).toBe('quality_growth')
    }
  })
})
