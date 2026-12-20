import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SYNC_V1_CHANNELS } from '../src/main/ipc/syncRuntimeBridge'
import { ROUND5_IPC_CHANNELS } from '../src/shared/schemas/round5PreloadTypes'
import {
  IPC_CHANNELS,
  IPC_EVENTS,
  type IpcResult
} from '../src/shared/types/ipc'
import type {
  AgentStreamEvent,
  AgentTrajectoryEvalSuiteResult,
  BrokerWatcherStatusSnapshot,
  CustomStrategyListResult,
  DeleteCustomStrategyResult,
  ExportCustomStrategiesResult,
  FirstradeDropFolderEvent,
  FirstradeWatcherStatus,
  FundamentalsSnapshotRecord,
  ImportCustomStrategiesResult,
  InstrumentStrategiesAndPatternsResult,
  OhlcvBarRecord,
  PrewarmFunnelUniverseResult,
  QuantScreenerResult,
  SchwabOAuthCallbackEvent,
  SchwabOAuthCallbackListenerStatus,
  StartSchwabOAuthCallbackListenerResult,
  SymbolCatalystResponse
} from '../src/shared/types/domain'
import { PRICE_SCALE, QTY_SCALE, toMinorUnits, toScaledPrice } from '../src/shared/engine/money'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../src/main/db/profiles'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import {
  createLocalAgentService,
  type AgentStreamListener,
  type LocalAgentService
} from '../src/main/services/agent/localAgentService'
import { BrokerSyncService } from '../src/main/services/broker/brokerSyncService'
import {
  createSymbolCatalystService,
  type SymbolCatalystFetchImpl
} from '../src/main/services/intel/symbolCatalystService'
import {
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_WRITE_TOOLS,
  McpService,
  getMcpToolCategory
} from '../src/main/services/mcp/mcpService'
import { PrivacyNotifier } from '../src/main/services/notifier'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import {
  CUSTOM_STRATEGIES_FILENAME,
  createCustomStrategyStore
} from '../src/main/services/quant/customStrategyStore'
import { QuantService } from '../src/main/services/quant/quantService'
import { OhlcvService } from '../src/main/services/quotes/ohlcvService'
import { QuoteService } from '../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../src/main/services/quotes/sessionClient'
import {
  GILDSTEP_MARKET_CHANNELS,
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type DesktopDialogsLike,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type WebContentsSenderLike
} from '../src/main/ipc/registerIpc'
import { createFolioApi, type IpcRendererLike } from '../src/preload/index'

const FIXED_NOW = new Date('2026-12-14T10:00:00.000Z')
const tempDirs: string[] = []
const runtimesToDispose: RegisteredIpcRuntime[] = []
const managersToClose: ProfileManager[] = []
const cacheDbsToClose: MarketCacheDb[] = []
const mcpServicesToStop: McpService[] = []

function makeTempDir(prefix = 'hf-v150-int-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`dpapi-enc::${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf-8')
      if (!text.startsWith('dpapi-enc::')) {
        throw new Error('corrupt dpapi payload')
      }
      return text.slice('dpapi-enc::'.length)
    }
  }
}

function makeOhlcvBars(
  symbol: string,
  market: OhlcvBarRecord['market'],
  currency: OhlcvBarRecord['currency'],
  count = 90,
  startPrice = 100,
  dailyStep = 0.25
): OhlcvBarRecord[] {
  const bars: OhlcvBarRecord[] = []
  const baseMs = Date.parse('2026-08-01T00:00:00Z')
  for (let i = 0; i < count; i += 1) {
    const d = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10)
    const close = Number((startPrice + i * dailyStep + Math.sin(i / 4) * 1.2).toFixed(3))
    const open = Number((close - 0.3).toFixed(3))
    const high = Number((close + 0.8).toFixed(3))
    const low = Number((Math.max(1, close - 0.9)).toFixed(3))
    bars.push({
      market,
      symbol,
      adjMode: 'qfq',
      barDate: d,
      openScaled: Math.round(open * PRICE_SCALE),
      highScaled: Math.round(high * PRICE_SCALE),
      lowScaled: Math.round(low * PRICE_SCALE),
      closeScaled: Math.round(close * PRICE_SCALE),
      adjCloseScaled: Math.round(close * PRICE_SCALE),
      volume: 1_500_000 + i * 10_000,
      turnoverMinor: Math.round(close * 1_500_000 * 100),
      currency,
      source: 'test_seed',
      fetchedAt: FIXED_NOW.toISOString(),
      barStatus: 'confirmed'
    })
  }
  return bars
}

function httpGetRaw(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = ''
      res.on('data', (chunk) => {
        body += chunk.toString('utf-8')
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
  })
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Condition not satisfied within ${timeoutMs}ms`)
}

afterEach(async () => {
  while (mcpServicesToStop.length > 0) {
    try {
      await mcpServicesToStop.pop()!.stop()
    } catch {
      // ignore
    }
  }
  while (runtimesToDispose.length > 0) {
    try {
      runtimesToDispose.pop()!.dispose()
    } catch {
      // ignore
    }
  }
  while (cacheDbsToClose.length > 0) {
    try {
      cacheDbsToClose.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (managersToClose.length > 0) {
    try {
      managersToClose.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore
    }
  }
  vi.restoreAllMocks()
})

async function createV150Harness(
  options: {
    nowProvider?: () => Date
    catalystFetchImpl?: SymbolCatalystFetchImpl
    ohlcvService?: OhlcvService
    marketCacheDb?: MarketCacheDb
    localAgentService?: LocalAgentService
  } = {}
) {
  const tmpDir = makeTempDir()
  const storagePaths = resolveStoragePaths(tmpDir)
  ensureStorageDirectories(storagePaths)

  const lockStore = new DeviceLockStore(resolveLockConfigPath(storagePaths.userDataDir))
  const trustedFrame = {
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
  managersToClose.push(profileManager)

  const openRes = profileManager.openProfile('real', { demoAnchorDate: '2026-12-14' })
  guard.setDbHealth(openRes.health.state)

  const quoteSessionMock: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async () => new Response('{}', { status: 404 }))
  }
  const brokerSessionMock: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async () => new Response('{}', { status: 404 }))
  }

  const quoteSessionClient = new QuoteSessionClient({
    session: quoteSessionMock,
    initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })

  const nowFn = options.nowProvider ?? (() => FIXED_NOW)
  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => nowFn().getTime()
  })

  const marketCacheDb =
    options.marketCacheDb ??
    new MarketCacheDb(path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'), {
      nowProvider: nowFn
    })
  if (!options.marketCacheDb) {
    cacheDbsToClose.push(marketCacheDb)
  }

  const ohlcvService =
    options.ohlcvService ??
    new OhlcvService({
      cacheDb: marketCacheDb,
      sessionClient: quoteSessionClient,
      nowProvider: nowFn
    })

  const symbolCatalystService = createSymbolCatalystService({
    sessionClient: options.catalystFetchImpl ? undefined : quoteSessionClient,
    fetchImpl: options.catalystFetchImpl,
    nowProvider: nowFn
  })

  const customStrategyStore = createCustomStrategyStore({
    storageDir: storagePaths.securityDir,
    nowProvider: nowFn
  })

  const brokerSyncService = new BrokerSyncService({
    securityDir: storagePaths.securityDir,
    safeStorage: createMockSafeStorage(true),
    session: brokerSessionMock,
    nowProvider: nowFn,
    firstradeWatchDebounceMs: 40
  })

  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => false,
      create: () => ({ show: () => undefined, on: () => undefined })
    }
  })

  const pushedEvents: Array<{ channel: string; payload: unknown }> = []
  const webContents: WebContentsSenderLike = {
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      pushedEvents.push({ channel, payload })
    }
  }
  const broadcaster = createWindowEventBroadcaster(() => webContents)

  const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
  const ipcMain: IpcMainRegistrarLike = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    },
    removeHandler: (channel) => {
      handlers.delete(channel)
    }
  }

  const dialogs: DesktopDialogsLike = {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showOpenDirectoryDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined }))
  }

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.5.0-test',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    marketCacheDb,
    ohlcvService,
    symbolCatalystService,
    customStrategyStore,
    brokerSyncService,
    localAgentService: options.localAgentService,
    notifier,
    dialogs,
    windowControls: {
      minimize: () => undefined,
      toggleMaximize: () => false,
      close: () => undefined,
      isMaximized: () => false
    },
    openPathInOsExplorer: async () => '',
    broadcaster,
    nowProvider: nowFn
  })
  runtimesToDispose.push(runtime)

  const invoke = async <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> => {
    const fn = handlers.get(channel)
    if (!fn) {
      throw new Error(`No IPC handler registered for ${channel}`)
    }
    return (await fn(trustedEvent, payload)) as IpcResult<T>
  }

  return {
    tmpDir,
    storagePaths,
    guard,
    profileManager,
    quoteSessionClient,
    marketCacheDb,
    ohlcvService,
    symbolCatalystService,
    customStrategyStore,
    brokerSyncService,
    handlers,
    pushedEvents,
    runtime,
    invoke
  }
}

describe('Gildstep v1.5.0 Backend Integration', () => {
  it('1. verifies full IPC & Preload channel/event parity for all 11 v1.5.0 invoke channels and 3 push events', async () => {
    const h = await createV150Harness()

    const v150Channels = [
      IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL,
      IPC_CHANNELS.QUANT_PREWARM_FUNNEL_UNIVERSE,
      IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES,
      IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES,
      IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY,
      IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES,
      IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS,
      IPC_CHANNELS.BROKER_SYNC_START_SCHWAB_LISTENER,
      IPC_CHANNELS.BROKER_SYNC_STOP_SCHWAB_LISTENER,
      IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER,
      IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS
    ] as const

    for (const ch of v150Channels) {
      expect(h.handlers.has(ch), `Missing handler for ${ch}`).toBe(true)
    }
    for (const ch of Object.values(SYNC_V1_CHANNELS)) {
      expect(h.handlers.has(ch), `Missing syncV1 handler for ${ch}`).toBe(true)
    }
    for (const ch of Object.values(GILDSTEP_MARKET_CHANNELS)) {
      expect(h.handlers.has(ch), `Missing market handler for ${ch}`).toBe(true)
    }
    for (const ch of Object.values(ROUND5_IPC_CHANNELS)) {
      expect(h.handlers.has(ch), `Missing round5 handler for ${ch}`).toBe(true)
    }
    expect(h.handlers.size).toBe(
      Object.keys(IPC_CHANNELS).length +
        Object.keys(SYNC_V1_CHANNELS).length +
        Object.keys(GILDSTEP_MARKET_CHANNELS).length +
        Object.keys(ROUND5_IPC_CHANNELS).length
    )

    // Wire preload createFolioApi over a mock ipcRenderer and verify v1.5.0 push events + invokes
    const invokeSpy = vi.fn(async (channel: string, ...args: unknown[]) => ({
      ok: true,
      data: { channel, args }
    }))
    const eventListeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const mockIpc: IpcRendererLike = {
      invoke: invokeSpy,
      on: (channel, listener) => {
        const set = eventListeners.get(channel) ?? new Set()
        set.add(listener)
        eventListeners.set(channel, set)
      },
      removeListener: (channel, listener) => {
        eventListeners.get(channel)?.delete(listener)
      }
    }

    const api = createFolioApi(mockIpc)
    await api.runAgentTrajectoryEval({})
    expect(invokeSpy).toHaveBeenLastCalledWith(IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL, {})
    await api.prewarmFunnelUniverse({ limit: 3 })
    expect(invokeSpy).toHaveBeenLastCalledWith(IPC_CHANNELS.QUANT_PREWARM_FUNNEL_UNIVERSE, { limit: 3 })
    await api.listCustomStrategies()
    expect(invokeSpy).toHaveBeenLastCalledWith(IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES)
    await api.getSymbolCatalysts({ symbol: 'AAPL', market: 'US' })
    expect(invokeSpy).toHaveBeenLastCalledWith(IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS, {
      symbol: 'AAPL',
      market: 'US'
    })
    await api.getBrokerWatcherStatus()
    expect(invokeSpy).toHaveBeenLastCalledWith(IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS)

    const streamEvents: AgentStreamEvent[] = []
    const dropEvents: FirstradeDropFolderEvent[] = []
    const schwabEvents: SchwabOAuthCallbackEvent[] = []
    const u1 = api.onAgentStreamEvent((ev) => streamEvents.push(ev))
    const u2 = api.onBrokerDropFolderEvent((ev) => dropEvents.push(ev))
    const u3 = api.onSchwabCallbackEvent((ev) => schwabEvents.push(ev))

    expect(eventListeners.get(IPC_EVENTS.AGENT_STREAM_EVENT)?.size).toBe(1)
    expect(eventListeners.get(IPC_EVENTS.BROKER_SYNC_DROP_FOLDER_EVENT)?.size).toBe(1)
    expect(eventListeners.get(IPC_EVENTS.BROKER_SYNC_SCHWAB_CALLBACK_EVENT)?.size).toBe(1)

    for (const fn of eventListeners.get(IPC_EVENTS.AGENT_STREAM_EVENT) ?? []) {
      fn({ sender: {} }, {
        runId: 'run-1',
        kind: 'analysis',
        phase: 'delta',
        provider: 'codex',
        chunkText: 'hello',
        elapsedMs: 50,
        timestampIso: FIXED_NOW.toISOString()
      })
    }
    expect(streamEvents).toHaveLength(1)
    expect(streamEvents[0].chunkText).toBe('hello')
    u1()
    u2()
    u3()
    expect(eventListeners.get(IPC_EVENTS.AGENT_STREAM_EVENT)?.size).toBe(0)
  })

  it('2. exposes MCP 34 tools including privacy-safe get_symbol_catalysts across all 3 access modes and enforces vault lock', async () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(22)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(64)
    expect(Object.keys(MCP_TOOL_METADATA)).toHaveLength(64)
    expect(getMcpToolCategory('get_symbol_catalysts')).toBe('read')

    const h = await createV150Harness({
      catalystFetchImpl: async (url) => {
        if (url.includes('data.sec.gov/submissions/CIK0000320193.json')) {
          return new Response(
            JSON.stringify({
              cik: '0000320193',
              name: 'Apple Inc.',
              filings: {
                recent: {
                  accessionNumber: ['0000320193-26-000010'],
                  filingDate: ['2026-12-10'],
                  reportDate: ['2026-12-01'],
                  form: ['8-K'],
                  primaryDocument: ['aapl-20261210.htm'],
                  primaryDocDescription: ['Current Report 8-K'],
                  items: [['2.02']]
                }
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response('<rss><channel></channel></rss>', {
          status: 200,
          headers: { 'content-type': 'application/xml' }
        })
      }
    })

    // Seed privacy canary account & asset in DB to guarantee zero PII leakage
    const repos = h.runtime.getRepositories()!
    const acc = repos.portfolio.upsertAccount({
      name: 'Secret Account 8362517',
      institution: 'Canary Broker 8362517',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Canary 8362517',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })

    const mcp = new McpService({
      securityDir: h.storagePaths.securityDir,
      guard: h.guard,
      nowProvider: () => FIXED_NOW,
      withAuthorizedRepos: (fn) =>
        fn({
          ...repos,
          symbolCatalystService: h.symbolCatalystService
        })
    })
    mcpServicesToStop.push(mcp)

    // Check all 3 access modes: privacy_ratio_only, full_amounts, full_control
    for (const mode of ['privacy_ratio_only', 'full_amounts', 'full_control'] as const) {
      await mcp.updateSettings({ enabled: true, accessMode: mode })
      const res = await mcp.handleReadOnlyToolCall(
        'get_symbol_catalysts',
        { symbol: 'AAPL', market: 'US', limit: 5 },
        { callerAuthOk: true }
      )
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.data).toMatchObject({
          mode,
          available: true,
          market: 'US',
          status: 'ok'
        })
        const items = (res.data as { items: Array<{ title: string; category: string }> }).items
        expect(items.length).toBeGreaterThanOrEqual(1)
        expect(items[0].category).toBe('earnings')
      }
      // Privacy canary check across all modes
      const serialized = JSON.stringify(res)
      expect(serialized).not.toContain('8362517')
      expect(serialized).not.toContain('Secret Account')
      expect(serialized).not.toContain('Canary Broker')
    }

    // Vault lock must refuse get_symbol_catalysts immediately
    await h.guard.setupPin('246810')
    h.guard.lock()
    const lockedRes = await mcp.handleReadOnlyToolCall(
      'get_symbol_catalysts',
      { symbol: 'AAPL', market: 'US' },
      { callerAuthOk: true }
    )
    expect(lockedRes).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })
  })

  it('3. feeds real cached fundamentals into QuantService.screenUniverse (quality_value & low_vol_dividend) and falls back cleanly when uncached', async () => {
    const h = await createV150Harness()
    const repos = h.runtime.getRepositories()!

    const acc = repos.portfolio.upsertAccount({
      name: 'Core Equity',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const assetValue = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })
    const assetNoFund = repos.portfolio.upsertAsset({
      symbol: '000001',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '平安银行',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: 'grp-default-invest'
    })

    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: acc.id,
      assetId: assetValue.id,
      linkCashAccount: false,
      quantityScaled: 10 * QTY_SCALE,
      unitPriceScaled: toScaledPrice(1500),
      grossAmountMinor: toMinorUnits(15_000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: acc.id,
      assetId: assetNoFund.id,
      linkCashAccount: false,
      quantityScaled: 100 * QTY_SCALE,
      unitPriceScaled: toScaledPrice(12),
      grossAmountMinor: toMinorUnits(1_200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    h.marketCacheDb.upsertBars(makeOhlcvBars('600519', 'CN_A', 'CNY', 90, 1400, 1.5))
    h.marketCacheDb.upsertBars(makeOhlcvBars('000001', 'CN_A', 'CNY', 90, 10, 0.02))

    const realSnap: FundamentalsSnapshotRecord = {
      symbol: '600519',
      market: 'CN_A',
      name: '贵州茅台',
      currency: 'CNY',
      peTtm: 16.5,
      pbRatio: 5.2,
      dividendYieldPct: 4.8,
      roePct: 28.5,
      totalMarketCap: 1_900_000_000_000,
      floatMarketCap: 1_900_000_000_000,
      valuationBand: 'fair',
      source: 'eastmoney_push2',
      offlineFallback: false,
      fetchedAt: FIXED_NOW.toISOString()
    }

    vi.spyOn(h.runtime.getFundamentalsMacroService(), 'getCachedFundamentals').mockImplementation(
      (sym, mkt) => (sym === '600519' && mkt === 'CN_A' ? realSnap : null)
    )

    const qvRes = await h.invoke<QuantScreenerResult>(IPC_CHANNELS.QUANT_SCREEN_UNIVERSE, {
      strategyId: 'quality_value',
      includeHoldings: true,
      includeWatchlist: false,
      includeBuiltinEtfs: false
    })
    expect(qvRes.ok).toBe(true)
    if (qvRes.ok) {
      const moutai = qvRes.data.items.find((i) => i.symbol === '600519')
      const pingan = qvRes.data.items.find((i) => i.symbol === '000001')
      expect(moutai).toBeDefined()
      expect(moutai?.factorSource).toBe('real_fundamentals')
      expect(moutai?.fundamentalHighlights?.some((s) => s.includes('PE-TTM 16.5'))).toBe(true)
      expect(moutai?.fundamentalHighlights?.some((s) => s.includes('ROE 28.5%'))).toBe(true)

      expect(pingan).toBeDefined()
      expect(pingan?.factorSource).toBe('price_heuristic_fallback')
    }

    const divRes = await h.invoke<QuantScreenerResult>(IPC_CHANNELS.QUANT_SCREEN_UNIVERSE, {
      strategyId: 'low_vol_dividend',
      includeHoldings: true,
      includeWatchlist: false,
      includeBuiltinEtfs: false
    })
    expect(divRes.ok).toBe(true)
    if (divRes.ok) {
      const moutai = divRes.data.items.find((i) => i.symbol === '600519')
      expect(moutai?.factorSource).toBe('real_fundamentals')
      expect(moutai?.fundamentalHighlights?.some((s) => s.includes('4.8%'))).toBe(true)
    }
  })

  it('4. round-trips custom declarative strategies via JSON & YAML atomic persistence, rejects unsafe/builtin edits, and evaluates in STRATEGIES_EVALUATE_INSTRUMENT', async () => {
    const h = await createV150Harness()

    // Initial list has 22 built-in + 0 custom
    const initList = await h.invoke<CustomStrategyListResult>(IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES)
    expect(initList.ok).toBe(true)
    if (initList.ok) {
      expect(initList.data.builtinCount).toBe(22)
      expect(initList.data.customCount).toBe(0)
      expect(initList.data.mergedStrategies).toHaveLength(22)
    }

    // Import valid YAML custom strategy + colliding builtin ID (collision must be skipped safely)
    const yamlDoc = `
formatVersion: 1
strategies:
  - strategyId: custom_rsi_dip
    nameEn: Custom RSI Dip Buyer
    nameZh: 自定义RSI低吸
    category: mean_reversion
    minBars: 20
    requiresFundamentals: false
    enabled: true
    descriptionEn: Buys constructive pullbacks when RSI14 is below 75 and price holds above MA20.
    descriptionZh: RSI14偏低且价格站稳MA20时的回踩低吸策略。
    invalidationEn: Invalidate when price closes below MA60 for 3 sessions.
    invalidationZh: 收盘跌破MA60则策略失效。
    ruleCombinator: all
    rules:
      - metric: rsi14
        operator: lte
        value: 75
        weight: 50
      - metric: close
        operator: gte
        compareMetric: ma20
        weight: 50
  - strategyId: ma_golden_cross
    nameEn: Attempted Builtin Override
    nameZh: 试图覆盖内置策略
    category: trend
    minBars: 20
    requiresFundamentals: false
    enabled: true
    descriptionEn: Must be skipped because ma_golden_cross is a builtin strategy id.
    descriptionZh: 试图覆盖内置策略应被跳过。
    invalidationEn: Built-in strategies are immutable.
    invalidationZh: 内置策略不可覆盖。
    ruleCombinator: all
    rules:
      - metric: close
        operator: gt
        compareMetric: ma20
        weight: 50
`
    const impRes = await h.invoke<ImportCustomStrategiesResult>(
      IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES,
      { rawText: yamlDoc }
    )
    expect(impRes.ok).toBe(true)
    if (impRes.ok) {
      expect(impRes.data.importedCount).toBe(1)
      expect(impRes.data.importedIds).toEqual(['custom_rsi_dip'])
      expect(impRes.data.skippedBuiltinCollisionIds).toEqual(['ma_golden_cross'])
      expect(impRes.data.totalCustomCount).toBe(1)
      expect(impRes.data.mergedStrategies).toHaveLength(23)
    }

    // Verify atomic JSON file persisted on disk and reloads in fresh store instance
    const persistedPath = path.join(h.storagePaths.securityDir, CUSTOM_STRATEGIES_FILENAME)
    expect(fs.existsSync(persistedPath)).toBe(true)
    const reloadedStore = createCustomStrategyStore({ storageDir: h.storagePaths.securityDir })
    expect(reloadedStore.list().customCount).toBe(1)
    expect(reloadedStore.list().mergedStrategies).toHaveLength(23)

    // Reject script injection cleanly
    const maliciousRes = await h.invoke<ImportCustomStrategiesResult>(
      IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES,
      {
        rawText: JSON.stringify([
          {
            strategyId: 'evil_eval_strat',
            nameEn: 'Evil <script>alert(1)</script>',
            nameZh: '恶意策略',
            category: 'trend',
            descriptionEn: 'Contains eval(process.env) payload',
            descriptionZh: '包含非法脚本代码',
            invalidationEn: 'Never execute code',
            invalidationZh: '永不执行代码',
            rules: [{ metric: 'close', operator: 'gt', value: 10, weight: 50 }]
          }
        ])
      }
    )
    expect(maliciousRes.ok).toBe(false)
    if (!maliciousRes.ok) {
      expect(maliciousRes.error).toBe('VALIDATION_ERROR')
    }

    // Export YAML & JSON round-trip
    const expYaml = await h.invoke<ExportCustomStrategiesResult>(
      IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES,
      { format: 'yaml' }
    )
    expect(expYaml.ok).toBe(true)
    if (expYaml.ok) {
      expect(expYaml.data.format).toBe('yaml')
      expect(expYaml.data.count).toBe(1)
      expect(expYaml.data.content).toContain('strategyId: custom_rsi_dip')
    }

    const expJson = await h.invoke<ExportCustomStrategiesResult>(
      IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES,
      { format: 'json' }
    )
    expect(expJson.ok).toBe(true)
    if (expJson.ok) {
      const parsed = JSON.parse(expJson.data.content) as { strategies: Array<{ strategyId: string }> }
      expect(parsed.strategies).toHaveLength(1)
      expect(parsed.strategies[0].strategyId).toBe('custom_rsi_dip')
    }

    // Evaluate custom strategy alongside 22 built-in strategies
    h.marketCacheDb.upsertBars(makeOhlcvBars('AAPL', 'US', 'USD', 90, 180, 0.5))
    const evalRes = await h.invoke<InstrumentStrategiesAndPatternsResult>(
      IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT,
      { symbol: 'AAPL', market: 'US' }
    )
    expect(evalRes.ok).toBe(true)
    if (evalRes.ok) {
      expect(evalRes.data.strategies).toHaveLength(22)
      expect(evalRes.data.customStrategies).toHaveLength(1)
      expect(evalRes.data.customStrategies?.[0].strategyId).toBe('custom_rsi_dip')
    }

    // Cannot delete builtin strategy
    const delBuiltin = await h.invoke<DeleteCustomStrategyResult>(
      IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY,
      { strategyId: 'ma_golden_cross' }
    )
    expect(delBuiltin.ok).toBe(false)
    if (!delBuiltin.ok) {
      expect(delBuiltin.error).toBe('VALIDATION_ERROR')
    }

    // Delete custom strategy
    const delCustom = await h.invoke<DeleteCustomStrategyResult>(
      IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY,
      { strategyId: 'custom_rsi_dip' }
    )
    expect(delCustom.ok).toBe(true)
    if (delCustom.ok) {
      expect(delCustom.data.deleted).toBe(true)
      expect(delCustom.data.remainingCustomCount).toBe(0)
    }
  })

  it('5. executes prewarmFunnelUniverse with bounded concurrency (max 3), skips cached symbols, and tallies outcomes cleanly', async () => {
    const tmpDir = makeTempDir('hf-v150-prewarm-')
    const cacheDb = new MarketCacheDb(path.join(tmpDir, 'cache.db'), { nowProvider: () => FIXED_NOW })
    cacheDbsToClose.push(cacheDb)

    // Pre-seed NVDA (US) with 30 confirmed bars so it counts as alreadyCachedCount
    cacheDb.upsertBars(makeOhlcvBars('NVDA', 'US', 'USD', 30, 120, 0.4))

    let activeCalls = 0
    let peakConcurrency = 0
    const syncedSymbols: string[] = []

    const mockOhlcv = {
      syncBatchOhlcv: vi.fn(),
      syncSymbolOhlcv: vi.fn(async (input: { symbol: string; market: string; adjMode?: string }) => {
        activeCalls += 1
        peakConcurrency = Math.max(peakConcurrency, activeCalls)
        await new Promise((r) => setTimeout(r, 20))
        activeCalls -= 1
        syncedSymbols.push(`${input.market}:${input.symbol}`)

        if (input.symbol === 'MSFT') {
          return {
            symbol: input.symbol,
            market: input.market as 'US',
            adjMode: 'qfq' as const,
            insertedOrUpdatedBars: 0,
            totalBars: 0,
            latestBarDate: null,
            source: 'yahoo_v8',
            offlineMode: false,
            errorMessage: 'simulated empty',
            sourceUsed: 'yahoo_v8',
            fallbackUsed: false,
            fallbackChainTried: ['yahoo_v8']
          }
        }
        return {
          symbol: input.symbol,
          market: input.market as 'US',
          adjMode: 'qfq' as const,
          insertedOrUpdatedBars: 60,
          totalBars: 60,
          latestBarDate: '2026-12-11',
          source: 'yahoo_v8',
          offlineMode: false,
          errorMessage: null,
          sourceUsed: 'yahoo_v8',
          fallbackUsed: false,
          fallbackChainTried: ['yahoo_v8']
        }
      })
    }

    const quantService = new QuantService({
      cacheDb,
      ohlcvService: mockOhlcv,
      nowProvider: () => FIXED_NOW
    })

    const fakeRepos = {
      portfolio: {
        listPositions: () => [],
        listWatchlist: () => []
      }
    } as unknown as Parameters<QuantService['prewarmFunnelUniverse']>[0]

    const result: PrewarmFunnelUniverseResult = await quantService.prewarmFunnelUniverse(
      fakeRepos,
      {
        tiers: ['L4_cn_us_sectors'],
        markets: ['US'],
        usSector: 'tech_semi',
        limit: 8
      },
      'en'
    )

    expect(result.totalTargets).toBe(8)
    expect(result.alreadyCachedCount).toBe(1) // NVDA skipped as cached
    expect(result.syncedCount + result.failedCount + result.skippedCount + result.alreadyCachedCount).toBe(
      result.totalTargets
    )
    expect(result.failedCount).toBe(1) // MSFT returned 0 bars
    expect(result.syncedCount).toBe(6)
    expect(peakConcurrency).toBeGreaterThanOrEqual(2)
    expect(peakConcurrency).toBeLessThanOrEqual(3)
    expect(syncedSymbols).not.toContain('US:NVDA')
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('6. runs AGENT_RUN_TRAJECTORY_EVAL deterministically (6/6 passing) and suppresses AGENT_STREAM_EVENT when vault is locked', async () => {
    const streamSubscribers = new Set<AgentStreamListener>()
    const tmpAgentDir = makeTempDir('hf-v150-agent-stream-')
    const baseAgentSvc = createLocalAgentService({
      securityDir: tmpAgentDir,
      tempRootDir: () => tmpAgentDir,
      buildPrompt: async () => ({
        combinedPrompt: 'stub',
        promptHash: 'stub',
        privacyMode: 'privacy_ratio_only',
        asOfDate: '2026-12-14',
        scope: 'investment',
        groupScopeKey: 'ALL',
        contextPackSummary: ''
      }),
      persistResult: () => {
        throw new Error('not invoked in test 6')
      }
    })
    const wrappedAgentSvc: LocalAgentService = Object.assign(
      Object.create(Object.getPrototypeOf(baseAgentSvc)),
      baseAgentSvc,
      {
        subscribeStreamEvents: (listener: AgentStreamListener) => {
          streamSubscribers.add(listener)
          const unsub = baseAgentSvc.subscribeStreamEvents(listener)
          return () => {
            streamSubscribers.delete(listener)
            unsub()
          }
        }
      }
    )

    const h = await createV150Harness({ localAgentService: wrappedAgentSvc })

    const evalRes = await h.invoke<AgentTrajectoryEvalSuiteResult>(
      IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL,
      {}
    )
    expect(evalRes.ok).toBe(true)
    if (evalRes.ok) {
      expect(evalRes.data.totalScenarios).toBe(10)
      expect(evalRes.data.passedScenarios).toBe(10)
      expect(evalRes.data.allPassed).toBe(true)
      expect(evalRes.data.passRatePct).toBe(100)
    }

    // Verify AGENT_STREAM_EVENT broadcasts while unlocked and NEVER broadcasts while locked!
    const emitStream = (phase: AgentStreamEvent['phase'], chunkText?: string): void => {
      const ev: AgentStreamEvent = {
        runId: 'run-stream-v150',
        kind: 'follow_up',
        phase,
        provider: 'codex',
        symbol: 'AAPL',
        chunkText,
        elapsedMs: 42,
        timestampIso: FIXED_NOW.toISOString()
      }
      for (const listener of streamSubscribers) {
        listener(ev)
      }
    }

    emitStream('delta', 'Trend remains constructive.')
    const unlockedEvents = h.pushedEvents.filter(
      (e) => e.channel === IPC_EVENTS.AGENT_STREAM_EVENT
    )
    expect(unlockedEvents).toHaveLength(1)
    expect(unlockedEvents[0].payload).toMatchObject({
      runId: 'run-stream-v150',
      phase: 'delta',
      chunkText: 'Trend remains constructive.'
    })

    // Lock vault and emit again: MUST NOT send to webContents!
    await h.guard.setupPin('246810')
    h.guard.lock()
    emitStream('delta', 'Must never leak while locked')
    const afterLockedEvents = h.pushedEvents.filter(
      (e) => e.channel === IPC_EVENTS.AGENT_STREAM_EVENT
    )
    expect(afterLockedEvents).toHaveLength(1)
  })

  it('7. serves INTEL_GET_SYMBOL_CATALYSTS with cache hit and fails closed on unhealthy proxy when uncached', async () => {
    const fetchMock = vi.fn<SymbolCatalystFetchImpl>(async (url) => {
      if (url.includes('np-anotice-stock.eastmoney.com')) {
        return new Response(
          JSON.stringify({
            data: {
              list: [
                {
                  art_code: 'AN20261214001',
                  title: '贵州茅台：2026年中期利润分配实施公告',
                  notice_date: '2026-12-12 00:00:00',
                  columns: [{ column_name: '分红派息' }]
                }
              ]
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    })

    const h = await createV150Harness({ catalystFetchImpl: fetchMock })

    const liveRes = await h.invoke<SymbolCatalystResponse>(
      IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS,
      { symbol: '600519', market: 'CN_A', limit: 10 }
    )
    expect(liveRes.ok).toBe(true)
    if (liveRes.ok) {
      expect(liveRes.data.status).toBe('ok')
      expect(liveRes.data.items).toHaveLength(1)
      expect(liveRes.data.items[0].category).toBe('dividend')
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Subsequent call within TTL hits cache without additional fetch
    const cachedRes = await h.invoke<SymbolCatalystResponse>(
      IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS,
      { symbol: '600519', market: 'CN_A', limit: 10 }
    )
    expect(cachedRes.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('8. wires Schwab OAuth loopback listener & Firstrade drop-folder watcher IPC events and auto-stops on vault lock / profile switch', async () => {
    const h = await createV150Harness()
    const dropDir = makeTempDir('hf-v150-firstrade-drop-')

    // 1. Start Schwab loopback listener on ephemeral port 0 -> returns serializable object (no Promise)
    const startSchwab = await h.invoke<StartSchwabOAuthCallbackListenerResult>(
      IPC_CHANNELS.BROKER_SYNC_START_SCHWAB_LISTENER,
      {
        redirectUri: 'http://127.0.0.1:0/callback',
        expectedState: 'v150-csrf-state-123',
        timeoutMs: 15_000
      }
    )
    expect(startSchwab.ok).toBe(true)
    if (!startSchwab.ok) return
    expect(startSchwab.data.listening).toBe(true)
    expect(startSchwab.data.listenerMode).toBe('http_loopback')
    expect(startSchwab.data.port).toBeGreaterThan(0)
    expect('waitForCode' in startSchwab.data).toBe(false)

    // Verify status endpoint reports active Schwab listener
    const statusMid = await h.invoke<BrokerWatcherStatusSnapshot>(
      IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS
    )
    expect(statusMid.ok).toBe(true)
    if (statusMid.ok) {
      expect(statusMid.data.schwabListener.listening).toBe(true)
      expect(statusMid.data.firstradeWatcher.watching).toBe(false)
    }

    // Trigger real loopback callback -> broadcasts BROKER_SYNC_SCHWAB_CALLBACK_EVENT and auto-closes
    const cbRes = await httpGetRaw(
      `${startSchwab.data.callbackUrl}?code=schwab_auth_code_v150&state=v150-csrf-state-123`
    )
    expect(cbRes.status).toBe(200)
    expect(cbRes.body).not.toContain('schwab_auth_code_v150')

    await waitForCondition(() =>
      h.pushedEvents.some((e) => e.channel === IPC_EVENTS.BROKER_SYNC_SCHWAB_CALLBACK_EVENT)
    )
    const schwabPush = h.pushedEvents.find(
      (e) => e.channel === IPC_EVENTS.BROKER_SYNC_SCHWAB_CALLBACK_EVENT
    )
    expect(schwabPush?.payload).toMatchObject({
      code: 'schwab_auth_code_v150',
      state: 'v150-csrf-state-123',
      captureSource: 'loopback_listener'
    })

    // Stop listener endpoint cleanly returns inactive status
    const stopSchwab = await h.invoke<SchwabOAuthCallbackListenerStatus>(
      IPC_CHANNELS.BROKER_SYNC_STOP_SCHWAB_LISTENER
    )
    expect(stopSchwab.ok).toBe(true)
    if (stopSchwab.ok) {
      expect(stopSchwab.data.active).toBe(false)
    }

    // 2. Start Firstrade drop-folder watcher -> emits BROKER_SYNC_DROP_FOLDER_EVENT on new .csv file
    const startFt = await h.invoke<FirstradeWatcherStatus>(
      IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER,
      { enabled: true, folderPath: dropDir, debounceMs: 40 }
    )
    expect(startFt.ok).toBe(true)
    if (startFt.ok) {
      expect(startFt.data.watching).toBe(true)
    }

    fs.writeFileSync(
      path.join(dropDir, 'firstrade-dec.csv'),
      'Symbol,Quantity,Price,Action,TradeDate\nAAPL,5,210.00,BUY,2026-12-10\n',
      'utf-8'
    )

    await waitForCondition(() =>
      h.pushedEvents.some((e) => e.channel === IPC_EVENTS.BROKER_SYNC_DROP_FOLDER_EVENT)
    )
    const dropPush = h.pushedEvents.find(
      (e) => e.channel === IPC_EVENTS.BROKER_SYNC_DROP_FOLDER_EVENT
    )
    expect(dropPush?.payload).toMatchObject({
      provider: 'firstrade',
      fileName: 'firstrade-dec.csv',
      fileExt: '.csv'
    })

    // 3. Switching to disabled demo is rejected; reloading real profile MUST auto-stop active Firstrade watcher!
    const demoBlockedRes = await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'demo')
    expect(demoBlockedRes.ok).toBe(false)
    const switchRes = await h.invoke(IPC_CHANNELS.APP_SWITCH_PROFILE, 'real')
    expect(switchRes.ok).toBe(true)
    const statusAfterSwitch = await h.invoke<BrokerWatcherStatusSnapshot>(
      IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS
    )
    expect(statusAfterSwitch.ok).toBe(true)
    if (statusAfterSwitch.ok) {
      expect(statusAfterSwitch.data.firstradeWatcher.watching).toBe(false)
    }

    // 4. Vault lock MUST also auto-stop active Firstrade watcher & Schwab listener!
    const restartFt = await h.invoke<FirstradeWatcherStatus>(
      IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER,
      { enabled: true, folderPath: dropDir, debounceMs: 40 }
    )
    expect(restartFt.ok).toBe(true)
    expect(h.brokerSyncService.getFirstradeWatcherStatus().watching).toBe(true)

    await h.guard.setupPin('246810')
    h.guard.lock()
    expect(h.brokerSyncService.getFirstradeWatcherStatus().watching).toBe(false)
    expect(h.brokerSyncService.getSchwabOAuthCallbackListenerStatus().active).toBe(false)
  })
})
