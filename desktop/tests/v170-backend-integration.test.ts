import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BrokerSyncPreviewResult,
  CustomStrategyBacktestResult,
  Market,
  OhlcvBarRecord
} from '../src/shared/types/domain'
import {
  IPC_CHANNELS,
  type GetCrossAssetContextResult,
  type IpcResult,
  type RunLocalAgentAnalysisResult
} from '../src/shared/types/ipc'
import { PRICE_SCALE, QTY_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../src/shared/engine/money'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../src/main/db/profiles'
import {
  buildAgentContextPackWithScopeMeta,
  createRepositories,
  summarizeContextPack,
  type DomainRepositories
} from '../src/main/db/repositories'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import {
  createLocalAgentService,
  type LocalAgentService,
  type SpawnLike
} from '../src/main/services/agent/localAgentService'
import { FundamentalsMacroService } from '../src/main/services/fundamentals/fundamentalsMacroService'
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
import { OhlcvService } from '../src/main/services/quotes/ohlcvService'
import { QuoteService } from '../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../src/main/services/quotes/sessionClient'
import {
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

function makeTempDir(prefix = 'hf-v170-backend-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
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

function buildOscillatingBars(params: {
  symbol: string
  market: Market
  count: number
  startPrice?: number
  includeProvisionalTail?: boolean
}): OhlcvBarRecord[] {
  const { symbol, market, count, startPrice = 100, includeProvisionalTail = false } = params
  const bars: OhlcvBarRecord[] = []
  const baseMs = Date.UTC(2026, 0, 2)
  let dayOffset = 0

  for (let i = 0; i < count; i += 1) {
    let dt = new Date(baseMs + dayOffset * 86_400_000)
    while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) {
      dayOffset += 1
      dt = new Date(baseMs + dayOffset * 86_400_000)
    }
    const barDate = dt.toISOString().slice(0, 10)
    dayOffset += 1

    // Smooth oscillating upward trend so MA5/MA20 crosses & RSI pullbacks trigger across IS and OOS
    const trend = startPrice + i * 0.35
    const wave = Math.sin(i / 5.5) * 9.5
    const close = Number(Math.max(10, trend + wave).toFixed(2))
    const open = Number(Math.max(10, close - Math.cos(i / 5.5) * 1.4).toFixed(2))
    const high = Number((Math.max(open, close) + 1.8).toFixed(2))
    const low = Number(Math.max(1, Math.min(open, close) - 1.6).toFixed(2))
    const volume = Math.round(1_200_000 + (i % 7 === 0 ? 1_400_000 : 150_000))

    bars.push({
      symbol,
      market,
      currency: market === 'US' ? 'USD' : 'CNY',
      adjMode: 'qfq',
      barDate,
      openScaled: Math.round(open * PRICE_SCALE),
      highScaled: Math.round(high * PRICE_SCALE),
      lowScaled: Math.round(low * PRICE_SCALE),
      closeScaled: Math.round(close * PRICE_SCALE),
      adjCloseScaled: Math.round(close * PRICE_SCALE),
      volume,
      turnoverMinor: Math.round(close * volume),
      source: 'test_seed',
      fetchedAt: FIXED_NOW.toISOString(),
      barStatus: 'confirmed'
    })
  }

  if (includeProvisionalTail) {
    const last = bars[bars.length - 1]
    bars.push({
      ...last,
      barDate: '2026-12-14',
      closeScaled: Math.round(999 * PRICE_SCALE),
      barStatus: 'provisional'
    })
  }

  return bars
}

function makeFakeSpawn(stdoutProvider: (stdinText: string) => string): {
  spawnImpl: SpawnLike
  capturedPrompts: string[]
} {
  const capturedPrompts: string[] = []
  const spawnImpl = ((_cmd: string, _args: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & {
      pid: number
      exitCode: number | null
      stdout: PassThrough
      stderr: PassThrough
      stdin: PassThrough
      kill: ReturnType<typeof vi.fn>
    }
    child.pid = 42420
    child.exitCode = null
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new PassThrough()
    child.kill = vi.fn(() => true)

    const chunks: Buffer[] = []
    child.stdin.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.stdin.on('finish', () => {
      const stdinText = Buffer.concat(chunks).toString('utf8')
      capturedPrompts.push(stdinText)
      const out = stdoutProvider(stdinText)
      queueMicrotask(() => {
        child.stdout.end(out)
        child.stderr.end('')
        child.exitCode = 0
        child.emit('close', 0)
      })
    })
    return child as unknown as ReturnType<SpawnLike>
  }) as SpawnLike

  return { spawnImpl, capturedPrompts }
}

interface V170HarnessOptions {
  quoteFetchImpl?: (url: string) => Promise<Response>
  catalystFetchImpl?: SymbolCatalystFetchImpl
  agentStdoutProvider?: (stdinText: string) => string
  nowProvider?: () => Date
}

async function createV170Harness(options: V170HarnessOptions = {}) {
  const nowProvider = options.nowProvider ?? (() => FIXED_NOW)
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
  const engine = openRes.engine!
  const repos = createRepositories(engine, {
    writeGate: writeGateBridge,
    nowProvider,
    getLedgerGeneration: () => guard.getLedgerGeneration()
  })

  const quoteFetchMock = vi.fn(async (url: string) => {
    if (options.quoteFetchImpl) {
      return options.quoteFetchImpl(url)
    }
    return new Response('{}', { status: 404 })
  })
  const quoteSessionMock: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: quoteFetchMock
  }
  const quoteSessionClient = new QuoteSessionClient({
    session: quoteSessionMock,
    initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })
  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => nowProvider().getTime()
  })

  const marketCacheDb = new MarketCacheDb(
    path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'),
    { nowProvider }
  )
  cacheDbsToClose.push(marketCacheDb)

  const ohlcvService = new OhlcvService({
    cacheDb: marketCacheDb,
    sessionClient: quoteSessionClient,
    nowProvider
  })
  const fundamentalsMacroService = new FundamentalsMacroService({
    sessionClient: quoteSessionClient,
    nowProvider
  })
  const symbolCatalystService = createSymbolCatalystService({
    fetchImpl: options.catalystFetchImpl ?? (async () => new Response('', { status: 404 })),
    nowProvider
  })

  let capturedAgentPrompts: string[] = []
  let customLocalAgentService: LocalAgentService | undefined
  if (options.agentStdoutProvider) {
    const trustedBinDir = path.join(tmpDir, 'trusted-bin')
    fs.mkdirSync(trustedBinDir, { recursive: true })
    const fakeClaudePath = path.join(trustedBinDir, 'claude.exe')
    fs.writeFileSync(fakeClaudePath, 'stub', 'utf8')

    const { spawnImpl, capturedPrompts } = makeFakeSpawn(options.agentStdoutProvider)
    capturedAgentPrompts = capturedPrompts

    customLocalAgentService = createLocalAgentService({
      securityDir: storagePaths.securityDir,
      tempRootDir: path.join(tmpDir, 'agent-tmp'),
      platform: 'win32',
      env: { PATH: trustedBinDir, SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' },
      fileExists: (p) => fs.existsSync(p),
      spawnImpl,
      now: nowProvider,
      captureRunContext: (runId) => ({
        runId,
        expectedProfile: profileManager.getActiveProfile(),
        startSessionEpoch: guard.getEpoch(),
        startLedgerGen: guard.getLedgerGeneration()
      }),
      buildPrompt: async (args) => {
        const { result: built, scopeBinding } = buildAgentContextPackWithScopeMeta(
          { ...repos, ohlcvService },
          {
            scope: args.scope,
            groupScopeKey: args.groupScopeKey,
            asOfDate: args.asOfDate,
            strategyLens: args.strategyLens,
            includeAmounts: args.includeAmounts,
            privacyRatioOnly: args.privacyRatioOnly,
            targetMode: args.targetMode,
            focusSymbols: args.focusSymbols,
            target: args.target
          },
          { now: nowProvider }
        )
        return {
          combinedPrompt: built.combinedPrompt,
          promptHash: built.promptHash,
          privacyMode: built.pack.privacyMode,
          asOfDate: built.pack.asOfDate,
          scope: built.pack.scope,
          groupScopeKey: built.pack.groupScopeKey,
          contextPackSummary: summarizeContextPack(built),
          scopeBinding
        }
      },
      persistResult: (args) =>
        repos.portfolio.agentResearch.saveAnalysisResult({
          ...args,
          scopeBinding: args.scopeBinding ?? null
        })
    })
  }

  const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
  const ipcMain: IpcMainRegistrarLike = {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel) => {
      handlers.delete(channel)
    }
  }

  const webContents: WebContentsSenderLike = {
    isDestroyed: () => false,
    send: vi.fn()
  }
  const broadcaster = createWindowEventBroadcaster(() => webContents)

  const dialogs: DesktopDialogsLike = {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showOpenDirectoryDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined }))
  }

  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => false,
      create: () => ({ show: () => undefined, on: () => undefined })
    }
  })

  const mcpService = new McpService({
    securityDir: storagePaths.securityDir,
    guard,
    nowProvider,
    withAuthorizedRepos: async (fn) =>
      fn({
        portfolio: repos.portfolio,
        obligations: repos.obligations,
        settingsAlerts: repos.settingsAlerts,
        dossier: repos.dossier,
        ohlcvService,
        fundamentalsMacroService,
        symbolCatalystService
      })
  })
  mcpServicesToStop.push(mcpService)

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.7.0-test',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteService,
    quoteSessionClient,
    marketCacheDb,
    ohlcvService,
    fundamentalsMacroService,
    symbolCatalystService,
    localAgentService: customLocalAgentService,
    notifier,
    broadcaster,
    dialogs,
    mcpService,
    nowProvider,
    openPathInOsExplorer: async () => '',
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(() => false),
      close: vi.fn(),
      isMaximized: vi.fn(() => false)
    }
  })
  runtimesToDispose.push(runtime)

  const ipcRenderer: IpcRendererLike = {
    invoke: async (channel, ...args) => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`No IPC handler registered for ${channel}`)
      return fn(trustedEvent, ...args)
    },
    on: vi.fn(),
    removeListener: vi.fn()
  }
  const folioApi = createFolioApi(ipcRenderer)

  const invoke = async <T = unknown>(channel: string, payload?: unknown): Promise<IpcResult<T>> => {
    const fn = handlers.get(channel)
    if (!fn) throw new Error(`No IPC handler registered for ${channel}`)
    return (await fn(trustedEvent, payload)) as IpcResult<T>
  }

  return {
    profileManager,
    guard,
    mcpService,
    folioApi,
    invoke,
    repos,
    engine,
    marketCacheDb,
    fundamentalsMacroService,
    symbolCatalystService,
    capturedAgentPrompts
  }
}

function makeMacroQuoteFetchMock(): (url: string) => Promise<Response> {
  return async (url: string) => {
    const makeYahooChart = (curr: number, prev: number) =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: {
                  regularMarketPrice: curr,
                  previousClose: prev,
                  regularMarketTime: Math.floor(FIXED_NOW.getTime() / 1000)
                },
                timestamp: [
                  Math.floor(FIXED_NOW.getTime() / 1000) - 86_400,
                  Math.floor(FIXED_NOW.getTime() / 1000)
                ],
                indicators: { quote: [{ close: [prev, curr] }] }
              }
            ]
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    if (url.includes('%5EVIX') || url.includes('^VIX')) {
      return makeYahooChart(29.4, 24.0)
    }
    if (url.includes('%5ETNX') || url.includes('^TNX')) {
      return makeYahooChart(47.2, 45.8) // ^TNX scaled x10 -> 4.72%
    }
    if (url.includes('DX-Y.NYB')) {
      return makeYahooChart(107.6, 106.2)
    }
    if (url.includes('push2.eastmoney.com/api/qt/stock/get')) {
      return new Response(
        JSON.stringify({
          rc: 0,
          data: { f43: 582000, f60: 591000, f170: -152, f86: Math.floor(FIXED_NOW.getTime() / 1000) }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }
    return new Response('{}', { status: 404 })
  }
}

function seedPrivacyCanaryPortfolio(repos: DomainRepositories) {
  const groups = repos.portfolio.listGroups()
  const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
  const account = repos.portfolio.upsertAccount({
    name: 'Secret Account 8362517',
    institution: 'Canary Broker 8362517',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: invGroup.id
  })
  repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    eventDate: '2026-01-10',
    accountId: account.id,
    grossAmountMinor: 8362517,
    currency: 'CNY',
    linkCashAccount: false
  })
  return { invGroup, account }
}

describe('Gildstep v1.7.0 Backend Integration (IPC, Preload, MCP #35, Broker Options & Agent Synthesis)', () => {
  it('1. executes custom strategy backtest IPC end-to-end for built-in 10 and imported YAML strategies with walk-forward diagnostics', async () => {
    const h = await createV170Harness()

    const bars = buildOscillatingBars({
      symbol: '600519',
      market: 'CN_A',
      count: 120,
      startPrice: 120,
      includeProvisionalTail: true
    })
    h.marketCacheDb.upsertBars(bars)

    // 1a. Built-in declarative strategy (`ma_golden_cross`) via preload folioApi
    const builtinRes = await h.folioApi.runCustomStrategyBacktest({
      strategyId: 'ma_golden_cross',
      symbol: '600519',
      market: 'CN_A',
      commissionBps: 5,
      slippageBps: 5,
      stopLossPct: 8,
      takeProfitPct: 20,
      executionMode: 'next_open'
    })
    expect(builtinRes.ok).toBe(true)
    if (!builtinRes.ok) throw new Error(builtinRes.message)

    const builtinData: CustomStrategyBacktestResult = builtinRes.data
    expect(builtinData.strategyId).toBe('ma_golden_cross')
    expect(builtinData.symbol).toBe('600519')
    expect(builtinData.market).toBe('CN_A')
    expect(builtinData.insufficientData).toBe(false)
    expect(builtinData.barCount).toBe(120) // provisional tail strictly excluded
    expect(builtinData.equityCurve).toHaveLength(120)
    expect(builtinData.executionMode).toBe('next_open')
    expect(builtinData.walkForward.inSampleRatio).toBe(0.7)
    expect(builtinData.walkForward.splitDate).toBeTruthy()
    expect(Number.isNaN(builtinData.summary.totalReturnBps)).toBe(false)
    expect(Number.isNaN(builtinData.summary.maxDrawdownBps)).toBe(false)

    // 1b. Import custom YAML strategy with explicit v1.7.0 exitRules & new OHLCV metric, then backtest it
    const customYaml = [
      'strategies:',
      '  - strategyId: custom_v170_yaml_trend',
      '    nameEn: Custom YAML Momentum Cross',
      '    nameZh: 自定义 YAML 均线动能',
      '    category: trend',
      '    minBars: 25',
      '    requiresFundamentals: false',
      '    enabled: true',
      '    descriptionEn: Enters on MA5 above MA20 with positive 20-day breakout structure.',
      '    descriptionZh: 当 MA5 高于 MA20 时触发趋势入场，跌破 MA20 时离场。',
      '    invalidationEn: Invalidated when close falls below MA20.',
      '    invalidationZh: 当收盘跌破 MA20 时策略失效。',
      '    ruleCombinator: all',
      '    rules:',
      '      - metric: ma5',
      '        operator: gt',
      '        compareMetric: ma20',
      '        weight: 60',
      '      - metric: rsi14',
      '        operator: gte',
      '        value: 45',
      '        weight: 40',
      '    exitRuleCombinator: any',
      '    exitRules:',
      '      - metric: ma5',
      '        operator: lt',
      '        compareMetric: ma20',
      '        weight: 100'
    ].join('\n')

    const importRes = await h.folioApi.importCustomStrategies({
      rawText: customYaml,
      replaceExisting: true
    })
    expect(importRes.ok).toBe(true)
    if (!importRes.ok) throw new Error(importRes.message)
    expect(importRes.data.importedIds).toContain('custom_v170_yaml_trend')

    const customBtRes = await h.folioApi.runCustomStrategyBacktest({
      strategyId: 'custom_v170_yaml_trend',
      symbol: '600519',
      market: 'CN_A',
      initialCapitalMinor: 200_000_00,
      positionSizePct: 80
    })
    expect(customBtRes.ok).toBe(true)
    if (!customBtRes.ok) throw new Error(customBtRes.message)
    expect(customBtRes.data.strategyId).toBe('custom_v170_yaml_trend')
    expect(customBtRes.data.insufficientData).toBe(false)
    expect(customBtRes.data.summary.tradesCount).toBeGreaterThanOrEqual(2)
    expect(customBtRes.data.trades.length).toBe(customBtRes.data.summary.tradesCount)
    expect(customBtRes.data.walkForward.inSample.barCount).toBeGreaterThan(50)
    expect(customBtRes.data.walkForward.outOfSample.barCount).toBeGreaterThan(20)
    expect(customBtRes.data.walkForward.verdict.length).toBeGreaterThan(10)

    // 1c. Unknown strategy -> NOT_FOUND, invalid schema -> VALIDATION_ERROR, locked vault -> LOCKED
    const missingRes = await h.folioApi.runCustomStrategyBacktest({
      strategyId: 'nonexistent_strategy_xyz',
      symbol: '600519',
      market: 'CN_A'
    })
    expect(missingRes.ok).toBe(false)
    if (!missingRes.ok) expect(missingRes.error).toBe('NOT_FOUND')

    const invalidRes = await h.invoke(IPC_CHANNELS.QUANT_RUN_CUSTOM_STRATEGY_BACKTEST, {
      strategyId: 'x',
      symbol: '600519',
      market: 'CN_A',
      commissionBps: 9999
    })
    expect(invalidRes.ok).toBe(false)
    if (!invalidRes.ok) expect(invalidRes.error).toBe('VALIDATION_ERROR')

    await h.guard.setupPin('246810')
    h.guard.lock()
    const lockedRes = await h.folioApi.runCustomStrategyBacktest({
      strategyId: 'ma_golden_cross',
      symbol: '600519',
      market: 'CN_A'
    })
    expect(lockedRes.ok).toBe(false)
    if (!lockedRes.ok) expect(lockedRes.error).toBe('LOCKED')
  })

  it('2. exposes getCrossAssetContext IPC + MCP #35 across all 3 access modes with zero PII and fail-open newsflash', async () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(22)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(64)
    expect(Object.keys(MCP_TOOL_METADATA)).toHaveLength(64)
    expect(getMcpToolCategory('get_cross_asset_context')).toBe('read')

    let failNewsflash = false
    const catalystFetchImpl: SymbolCatalystFetchImpl = async (url) => {
      if (failNewsflash) {
        return new Response('Too Many Requests', { status: 429 })
      }
      if (url.includes('np-listapi.eastmoney.com')) {
        return new Response(
          JSON.stringify({
            data: {
              fastNewsList: [
                {
                  code: 'nf-1',
                  title: '央行开展逆回购操作维护流动性稳定',
                  digest: '市场资金面保持均衡。',
                  showTime: '2026-12-14 09:30:00',
                  url: 'https://finance.eastmoney.com/a/20261214001.html',
                  important: 1
                }
              ]
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.includes('finance.yahoo.com')) {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><item><title>US Treasury yields rise ahead of Fed decision</title><link>https://finance.yahoo.com/news/fed-yields-1.html</link><pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate><description>Long-end yields climb as dollar strengthens.</description></item></channel></rss>`,
          { status: 200, headers: { 'Content-Type': 'application/xml' } }
        )
      }
      return new Response('', { status: 404 })
    }

    const h = await createV170Harness({
      quoteFetchImpl: makeMacroQuoteFetchMock(),
      catalystFetchImpl
    })
    seedPrivacyCanaryPortfolio(h.repos)

    // 2a. IPC call with live macro fetch + newsflash enrichment
    const ipcRes = await h.folioApi.getCrossAssetContext({
      market: 'US',
      sector: 'tech',
      includeNewsflash: true,
      newsflashScope: 'all',
      newsflashLimit: 5
    })
    expect(ipcRes.ok).toBe(true)
    if (!ipcRes.ok) throw new Error(ipcRes.message)

    const ctxData: GetCrossAssetContextResult = ipcRes.data
    expect(ctxData.macroRegime).not.toBe('unavailable')
    expect(ctxData.factors).toHaveLength(6)
    expect(ctxData.availableCount).toBeGreaterThanOrEqual(3)
    expect(ctxData.targetMarket).toBe('US')
    expect(ctxData.targetSector).toBe('tech')
    expect(ctxData.transmissionSummaryBilingual.en.length).toBeGreaterThan(20)
    expect(ctxData.transmissionSummaryBilingual.zh.length).toBeGreaterThan(10)
    expect(ctxData.marketNewsflash?.length).toBeGreaterThanOrEqual(1)

    // 2b. Fail-open newsflash degradation (HTTP 429) NEVER breaks getCrossAssetContext
    failNewsflash = true
    const degradedRes = await h.folioApi.getCrossAssetContext({
      market: 'CN_A',
      includeNewsflash: true,
      forceRefresh: true,
      newsflashScope: 'cn'
    })
    expect(degradedRes.ok).toBe(true)
    if (!degradedRes.ok) throw new Error(degradedRes.message)
    expect(degradedRes.data.macroRegime).not.toBe('unavailable')
    expect(degradedRes.data.factors).toHaveLength(6)
    expect(Array.isArray(degradedRes.data.marketNewsflash)).toBe(true)
    failNewsflash = false

    // 2c. MCP Tool #35 (`get_cross_asset_context`) succeeds across ALL 3 access modes with ZERO PII
    for (const mode of ['privacy_ratio_only', 'full_amounts', 'full_control'] as const) {
      await h.mcpService.updateSettings({ enabled: true, accessMode: mode })
      const mcpRes = await h.mcpService.handleReadOnlyToolCall(
        'get_cross_asset_context',
        { market: 'US', sector: 'tech', includeNewsflash: true, newsflashLimit: 5 },
        { callerAuthOk: true }
      )
      expect(mcpRes.ok).toBe(true)
      if (!mcpRes.ok) throw new Error(mcpRes.message)

      const json = JSON.stringify(mcpRes.data)
      expect(mcpRes.data.mode).toBe(mode)
      expect(mcpRes.data.macroRegime).not.toBe('unavailable')
      expect(Array.isArray(mcpRes.data.factors)).toBe(true)
      expect((mcpRes.data.factors as unknown[]).length).toBe(6)
      expect(Array.isArray(mcpRes.data.marketNewsflash)).toBe(true)
      // Zero personal PII / canary leaks across ALL modes
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('Secret Account')
      expect(json).not.toContain('Canary Broker')
    }

    // 2d. Vault lock blocks both IPC and MCP #35
    await h.guard.setupPin('246810')
    h.guard.lock()
    const lockedIpc = await h.folioApi.getCrossAssetContext({ market: 'US' })
    expect(lockedIpc.ok).toBe(false)
    if (!lockedIpc.ok) expect(lockedIpc.error).toBe('LOCKED')

    const lockedMcp = await h.mcpService.handleReadOnlyToolCall(
      'get_cross_asset_context',
      { market: 'US' },
      { callerAuthOk: true }
    )
    expect(lockedMcp.ok).toBe(false)
    if (!lockedMcp.ok) expect(lockedMcp.code).toBe('LOCKED_OR_REVOKED')
  })

  it('3. surfaces read-only optionPositions on broker sync preview with zero SQLite spot ledger mutation', async () => {
    const h = await createV170Harness()
    const groups = h.repos.portfolio.listGroups()
    const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
    const usBroker = h.repos.portfolio.upsertAccount({
      name: 'IBKR US Broker',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })

    // Seed USD/CNY FX rate + USD cash so spot BUY commits cleanly
    h.repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_200_000,
          manualOverrideMicros: null,
          source: 'test_seed',
          quoteAt: '2026-11-01T00:00:00.000Z',
          fetchedAt: '2026-11-01T00:00:00.000Z'
        }
      ],
      '2026-11-01'
    )
    h.repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-01',
      accountId: usBroker.id,
      grossAmountMinor: toMinorUnits(50_000, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000,
      linkCashAccount: false
    })

    const ibkrFlexXml = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="v170-options-test" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U1234567" fromDate="20261201" toDate="20261214">
      <OpenPositions>
        <OpenPosition symbol="AAPL" description="APPLE INC" assetCategory="STK" currency="USD" position="200" markPrice="230.00" positionValue="46000.00" costBasisPrice="195.00" />
        <OpenPosition symbol="AAPL  270115C00250000" description="AAPL 15JAN27 250 C" assetCategory="OPT" putCall="C" strike="250" expiry="20270115" currency="USD" position="-1" markPrice="6.50" positionValue="-650.00" costBasisMoney="-820.00" fifoPnlUnrealized="170.00" />
        <OpenPosition symbol="MSFT  270115P00400000" description="MSFT 15JAN27 400 P" assetCategory="OPT" putCall="P" strike="400" expiry="20270115" currency="USD" position="-1" markPrice="9.00" positionValue="-900.00" costBasisMoney="-1100.00" fifoPnlUnrealized="200.00" />
      </OpenPositions>
      <Trades>
        <Trade tradeID="T-SPOT-1" symbol="AAPL" description="APPLE INC" assetCategory="STK" currency="USD" tradeDate="20261210" buySell="BUY" quantity="10" tradePrice="225.00" proceeds="-2250.00" ibCommission="-1.00" taxes="0" />
        <Trade tradeID="T-OPT-1" symbol="AAPL  270115C00250000" description="AAPL 15JAN27 250 C" assetCategory="OPT" currency="USD" tradeDate="20261210" buySell="SELL" quantity="-1" tradePrice="8.20" proceeds="820.00" ibCommission="-0.65" taxes="0" />
      </Trades>
      <CashReport>
        <CashReportCurrency currency="USD" endingCash="47749.00" />
      </CashReport>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const previewRes = await h.folioApi.fetchBrokerSyncPreview({
      provider: 'ibkr',
      targetAccountId: usBroker.id,
      rawContent: ibkrFlexXml,
      fileName: 'ibkr-options-v170.xml'
    })
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) throw new Error(previewRes.message)

    const preview: BrokerSyncPreviewResult = previewRes.data
    expect(preview.optionPositions).toBeDefined()
    expect(preview.optionPositions).toHaveLength(2)

    const coveredCall = preview.optionPositions!.find((o) => o.underlyingSymbol === 'AAPL')
    const csp = preview.optionPositions!.find((o) => o.underlyingSymbol === 'MSFT')
    expect(coveredCall).toMatchObject({
      underlyingSymbol: 'AAPL',
      putCall: 'CALL',
      side: 'SHORT',
      contracts: 1,
      strikeMinor: 250_00,
      expirationDate: '2027-01-15',
      strategyHint: 'covered_call',
      currency: 'USD'
    })
    expect(typeof coveredCall?.dteDays).toBe('number')
    expect(coveredCall!.dteDays!).toBeGreaterThan(0)

    expect(csp).toMatchObject({
      underlyingSymbol: 'MSFT',
      putCall: 'PUT',
      side: 'SHORT',
      contracts: 1,
      strikeMinor: 400_00,
      expirationDate: '2027-01-15',
      strategyHint: 'cash_secured_put',
      currency: 'USD'
    })

    // Spot transactions strictly exclude option trades
    expect(preview.transactions).toHaveLength(1)
    expect(preview.transactions[0].tx.symbol).toBe('AAPL')

    // Commit spot preview -> SQLite ledger receives ONLY spot AAPL BUY and ZERO option records
    const commitRes = await h.folioApi.commitBrokerSyncPreview({
      previewToken: preview.previewToken,
      selectedTxIndices: [0],
      applyCashCalibration: false
    })
    expect(commitRes.ok).toBe(true)
    if (!commitRes.ok) throw new Error(commitRes.message)
    expect(commitRes.data.importedTxCount).toBe(1)

    const allAssets = h.repos.portfolio.listAssets({ includeArchived: true })
    expect(allAssets.some((a) => a.symbol === 'AAPL')).toBe(true)
    expect(allAssets.some((a) => a.symbol.includes('270115'))).toBe(false)
    expect(allAssets.some((a) => a.symbol === 'MSFT')).toBe(false)

    const events = h.repos.portfolio.listEvents({ accountId: usBroker.id })
    expect(events.some((e) => e.event.note?.includes('270115'))).toBe(false)
  })

  it('4. attaches crossAssetContext & multiLensSynthesis on Agent analysis with deterministic Risk Veto and Concentration Downgrade', async () => {
    const bullishConflictedArtifact = {
      schemaVersion: 1,
      title: 'Kweichow Moutai Multi-Lens Review',
      summary: 'Strong cashflow moat with rising macro rate pressure.',
      marketRegime: 'Volatile tightening regime',
      portfolioDiagnosis: [
        'Bullish: Core brand pricing power and high ROE continue to anchor long-term earnings.',
        'Bearish: Elevated US10Y yields and weak broad equity breadth weigh on valuation multiples.'
      ],
      actionPlan: ['Accumulate selectively only within personal risk limits.'],
      riskWarnings: [
        'Risk: Consumer demand recovery remains uneven and macro tightening could compress PE.'
      ],
      signals: [
        {
          symbol: '600519',
          name: 'Kweichow Moutai',
          market: 'CN_A',
          rawAction: 'strong_buy',
          finalAction: 'strong_buy',
          rawScore: 86,
          adjustedScore: 86,
          confidence: 'high',
          horizonDays: 30,
          thesis: 'Strong earnings resilience and pullback support.',
          invalidationCondition: 'Close below 1400',
          catalysts: ['Dividend payout increase', 'Channel inventory stabilization'],
          risks: ['Macro consumption slowdown', 'Valuation multiple compression']
        }
      ],
      disclaimer: 'For research only, not investment advice.'
    }

    const h = await createV170Harness({
      quoteFetchImpl: makeMacroQuoteFetchMock(),
      agentStdoutProvider: () =>
        JSON.stringify({
          type: 'result',
          is_error: false,
          structured_output: bullishConflictedArtifact
        })
    })

    // Warm the cached macro risk indicators so AGENT_RUN_LOCAL_ANALYSIS consumes live cached macro context
    const macroWarm = await h.fundamentalsMacroService.getMacroRiskIndicators(
      { forceRefresh: true },
      'en'
    )
    expect(macroWarm.coverageCount).toBeGreaterThanOrEqual(3)

    // Seed portfolio with heavy concentration in 600519 (100% of equity) + small cash + large upcoming credit card bill -> reserve redline breached!
    const groups = h.repos.portfolio.listGroups()
    const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
    const cashAcc = h.repos.portfolio.upsertAccount({
      name: 'Main CN Cash & Broker',
      institution: 'Demo Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: invGroup.id
    })
    const cardAcc = h.repos.portfolio.upsertAccount({
      name: 'Reserve Test Card Account',
      institution: 'Demo Bank',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: invGroup.id
    })

    // Deposit 100,000 CNY, invest 95,000 CNY into 600519 -> leaves 5,000 CNY cash
    h.repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-01',
      accountId: cashAcc.id,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY',
      linkCashAccount: false
    })
    const moutai = h.repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 100 * QTY_SCALE,
      allowFractional: false,
      minTradeMinor: 0,
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: cashAcc.id,
      groupId: invGroup.id
    })
    h.repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-11-05',
      accountId: cashAcc.id,
      assetId: moutai.id,
      cashAccountId: cashAcc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(950),
      grossAmountMinor: toMinorUnits(95_000, 'CNY'),
      currency: 'CNY'
    })

    // Create a credit card statement due in 10 days for 20,000 CNY (> 5,000 CNY cash) -> breaches reserve redline!
    const card = h.repos.obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: 'Test Visa',
      issuer: 'Demo Bank',
      last4: '4321',
      creditLimitMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY',
      statementDay: 1,
      dueDayType: 'fixed_day',
      dueDayValue: 24,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: cashAcc.id,
      repayMode: 'manual',
      remindDays: [3],
      remindTimeHhmm: '09:00',
      active: true
    })
    const stmt = h.repos.obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-12',
      statementDate: '2026-12-01',
      dueDate: '2026-12-24',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: cashAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(20_000, 'CNY'),
      adjustmentsMinor: 0,
      unbilledAmountMinor: 0
    })

    // Case A: Reserve redline breached -> deterministic VETO downgrades strong_buy -> hold/watch
    const vetoRes = await h.folioApi.runLocalAgentAnalysis({
      provider: 'claude',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      targetMode: 'single_symbol',
      focusSymbols: ['600519'],
      privacyRatioOnly: true
    })
    expect(vetoRes.ok).toBe(true)
    if (!vetoRes.ok) throw new Error(vetoRes.message)

    const vetoData: RunLocalAgentAnalysisResult = vetoRes.data
    expect(vetoData.crossAssetContext).toBeDefined()
    expect(vetoData.crossAssetContext!.macroRegime).not.toBe('unavailable')
    expect(vetoData.crossAssetContext!.factors).toHaveLength(6)
    expect(vetoData.multiLensSynthesis).toBeDefined()
    expect(vetoData.multiLensSynthesis!.riskOverride.triggered).toBe(true)
    expect(vetoData.multiLensSynthesis!.riskOverride.severity).toBe('veto')
    expect(vetoData.multiLensSynthesis!.riskOverride.rulesTriggered).toContain(
      'reserve_redline_breach'
    )
    expect(vetoData.multiLensSynthesis!.canonicalFinalAction).toBe('watch')
    expect(vetoData.signals).toHaveLength(1)
    expect(vetoData.signals[0].finalAction).toBe('watch')
    expect(vetoData.signals[0].guardrailApplied).toBe(true)

    // Privacy guarantee: prompt sent to CLI in privacy_ratio_only MUST NOT contain raw cash/amount numbers
    expect(h.capturedAgentPrompts).toHaveLength(1)
    expect(h.capturedAgentPrompts[0]).not.toContain('95,000')
    expect(h.capturedAgentPrompts[0]).not.toContain('20,000')

    // Case B: Fund cash so reserve is SAFE, but keep single-position concentration = 100% (> 25%) -> deterministic DOWNGRADE
    h.repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-12',
      accountId: cashAcc.id,
      grossAmountMinor: toMinorUnits(50_000, 'CNY'),
      currency: 'CNY',
      linkCashAccount: false
    })
    // Also mark statement repaid by updating charges to 0 for clean reserve-safe state
    h.repos.obligations.upsertStatement({
      id: stmt.id,
      cardId: card.id,
      cycleKey: '2026-12',
      statementDate: '2026-12-01',
      dueDate: '2026-12-24',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: cashAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 0,
      adjustmentsMinor: 0,
      unbilledAmountMinor: 0
    })

    const concRes = await h.folioApi.runLocalAgentAnalysis({
      provider: 'claude',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      targetMode: 'single_symbol',
      focusSymbols: ['600519'],
      privacyRatioOnly: true
    })
    expect(concRes.ok).toBe(true)
    if (!concRes.ok) throw new Error(concRes.message)
    expect(concRes.data.crossAssetContext).toBeDefined()
    expect(concRes.data.multiLensSynthesis).toBeDefined()
    expect(concRes.data.multiLensSynthesis!.riskLens.reserveSafe).toBe(true)
    expect(concRes.data.multiLensSynthesis!.riskLens.concentrationPct).toBeGreaterThan(25)
    expect(concRes.data.multiLensSynthesis!.riskOverride.triggered).toBe(true)
    expect(concRes.data.multiLensSynthesis!.riskOverride.severity).toBe('downgrade')
    expect(concRes.data.multiLensSynthesis!.riskOverride.rulesTriggered).toContain(
      'single_position_concentration'
    )
    expect(concRes.data.multiLensSynthesis!.canonicalFinalAction).toBe('watch')

    // Case C: Manual JSON import ALSO attaches crossAssetContext & multiLensSynthesis
    const manualRes = await h.folioApi.importManualAgentResult({
      strategyLens: 'rebalance_value',
      scope: 'investment',
      rawText: JSON.stringify(bullishConflictedArtifact)
    })
    expect(manualRes.ok).toBe(true)
    if (!manualRes.ok) throw new Error(manualRes.message)
    expect(manualRes.data.crossAssetContext).toBeDefined()
    expect(manualRes.data.multiLensSynthesis).toBeDefined()
  })
})
