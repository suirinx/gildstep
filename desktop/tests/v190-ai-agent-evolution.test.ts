import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseNaturalLanguageActions } from '../src/shared/engine/nlActionParser'
import { parseAndValidateResearchArtifact } from '../src/shared/engine/agentContext'
import { IPC_CHANNELS, type IpcResult } from '../src/shared/types/ipc'
import type {
  ExecuteNlDraftActionsResult,
  ParseNlActionsResult,
  ResearchArtifactPayload,
  SymbolThesisDriftResult
} from '../src/shared/types/domain'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import {
  OllamaLocalError,
  listLocalOllamaModels,
  runOllamaCompletion,
  validateLoopbackOllamaBaseUrl,
  type LoopbackHttpRequestFn
} from '../src/main/services/agent/ollamaLocalClient'
import {
  RedactedWebhookError,
  createRedactedWebhookService,
  sanitizeWebhookPayload,
  validateAllowedWebhookUrl
} from '../src/main/services/agent/redactedWebhookService'
import {
  createLocalAgentService,
  type LocalAgentServiceDeps
} from '../src/main/services/agent/localAgentService'
import {
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_WRITE_TOOLS,
  McpService,
  getMcpToolDomain
} from '../src/main/services/mcp/mcpService'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import { PrivacyNotifier } from '../src/main/services/notifier'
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

const FIXED_NOW = new Date('2026-12-14T08:00:00.000Z')
const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const openManagers: ProfileManager[] = []
const runtimes: RegisteredIpcRuntime[] = []
const mcpServices: McpService[] = []

function makeTempDir(prefix = 'hf-v190-agent-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc::${plain}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8')
      if (!s.startsWith('enc::')) throw new Error('bad cipher')
      return s.slice(5)
    }
  }
}

afterEach(async () => {
  while (mcpServices.length > 0) {
    try {
      await mcpServices.pop()!.stop()
    } catch {
      // ignore
    }
  }
  while (runtimes.length > 0) {
    try {
      runtimes.pop()!.dispose()
    } catch {
      // ignore
    }
  }
  while (openManagers.length > 0) {
    try {
      openManagers.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (openEngines.length > 0) {
    try {
      openEngines.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// 1. Natural Language Bookkeeping & Action Draft Parser
// ---------------------------------------------------------------------------

describe('v1.9.0 Natural Language Bookkeeping & Action Draft Parser', () => {
  const sampleAccounts = [
    { id: 'acc-cmb', name: '招商银行', institution: 'CMB', accountType: 'bank' as const, defaultCurrency: 'CNY' as const },
    { id: 'acc-schwab', name: 'Charles Schwab', institution: 'Schwab', accountType: 'broker' as const, defaultCurrency: 'USD' as const }
  ]
  const sampleAssets = [
    {
      id: 'ast-aapl',
      accountId: 'acc-schwab',
      symbol: 'AAPL',
      name: 'Apple',
      market: 'US' as const,
      assetClass: 'equity_us' as const,
      currency: 'USD' as const,
      priceUnit: 'share' as const
    }
  ]

  it('parses all bilingual Chinese & English trades, cashflows, openings, alerts, SIPs, and goals deterministically', () => {
    const input = [
      '昨天在招行买入 100 股腾讯 410 港币',
      'Buy 20 AAPL at 240 USD yesterday fee 1',
      '卖出 500 股 510300.SH 价格 4.12',
      '招行卡转入 50000 元',
      'Deposit 10000 USD into Schwab',
      '目前持有 200 股茅台 成本 1480',
      '给 AAPL 设置跌破 200 美元预警',
      'Alert me if 600519.SH goes above 1800',
      '每月定投 3000 元 510300.SH',
      '新建目标 应急金 10 万元'
    ].join('\n')

    const res = parseNaturalLanguageActions(input, {
      referenceDate: '2026-12-14',
      defaultCurrency: 'CNY',
      accounts: sampleAccounts,
      assets: sampleAssets
    })

    expect(res.unmatchedLines).toEqual([])
    expect(res.drafts).toHaveLength(10)

    // 1. 昨天在招行买入 100 股腾讯 410 港币 (must disambiguate account 招行 vs stock 腾讯 00700!)
    expect(res.drafts[0]).toMatchObject({
      kind: 'record_trade',
      side: 'BUY',
      eventDate: '2026-12-13',
      accountId: 'acc-cmb',
      symbol: '00700',
      market: 'HK',
      quantity: 100,
      unitPrice: 410,
      amount: 41000,
      currency: 'HKD',
      suggestCreateAsset: true
    })

    // 2. Buy 20 AAPL at 240 USD yesterday fee 1
    expect(res.drafts[1]).toMatchObject({
      kind: 'record_trade',
      side: 'BUY',
      eventDate: '2026-12-13',
      assetId: 'ast-aapl',
      symbol: 'AAPL',
      market: 'US',
      quantity: 20,
      unitPrice: 240,
      amount: 4800,
      fee: 1,
      currency: 'USD',
      suggestCreateAsset: false
    })

    // 3. 卖出 500 股 510300.SH 价格 4.12
    expect(res.drafts[2]).toMatchObject({
      kind: 'record_trade',
      side: 'SELL',
      eventDate: '2026-12-14',
      symbol: '510300',
      market: 'CN_ETF',
      quantity: 500,
      unitPrice: 4.12,
      amount: 2060,
      currency: 'CNY'
    })

    // 4. 招行卡转入 50000 元
    expect(res.drafts[3]).toMatchObject({
      kind: 'cash_deposit',
      accountId: 'acc-cmb',
      amount: 50000,
      currency: 'CNY'
    })

    // 5. Deposit 10000 USD into Schwab
    expect(res.drafts[4]).toMatchObject({
      kind: 'cash_deposit',
      accountId: 'acc-schwab',
      amount: 10000,
      currency: 'USD'
    })

    // 6. 目前持有 200 股茅台 成本 1480
    expect(res.drafts[5]).toMatchObject({
      kind: 'holding_opening',
      symbol: '600519',
      market: 'CN_A',
      quantity: 200,
      unitPrice: 1480,
      amount: 296000,
      currency: 'CNY'
    })

    // 7. 给 AAPL 设置跌破 200 美元预警
    expect(res.drafts[6]).toMatchObject({
      kind: 'create_alert',
      assetId: 'ast-aapl',
      symbol: 'AAPL',
      alertDirection: 'below',
      alertThresholdPrice: 200,
      currency: 'USD'
    })

    // 8. Alert me if 600519.SH goes above 1800
    expect(res.drafts[7]).toMatchObject({
      kind: 'create_alert',
      symbol: '600519',
      market: 'CN_A',
      alertDirection: 'above',
      alertThresholdPrice: 1800,
      currency: 'CNY'
    })

    // 9. 每月定投 3000 元 510300.SH
    expect(res.drafts[8]).toMatchObject({
      kind: 'create_sip',
      symbol: '510300',
      market: 'CN_ETF',
      sipFrequency: 'monthly',
      sipDayOfPeriod: 1,
      amount: 3000,
      currency: 'CNY'
    })

    // 10. 新建目标 应急金 10 万元
    expect(res.drafts[9]).toMatchObject({
      kind: 'create_goal',
      goalName: '应急金',
      goalCategory: 'emergency',
      amount: 100000,
      currency: 'CNY'
    })
  })

  it('commits approved NL drafts atomically via IPC after taking a verified pre-write SQLite backup', async () => {
    const tmpDir = makeTempDir('hf-v190-ipc-nl-')
    const storagePaths = resolveStoragePaths(tmpDir)
    ensureStorageDirectories(storagePaths)

    const lockStore = new DeviceLockStore(resolveLockConfigPath(storagePaths.userDataDir))
    const trustedFrame = { url: 'http://localhost:5173/index.html', processId: 1, routingId: 1 }
    const trustedEvent: IpcEventLike = { senderFrame: trustedFrame }
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    const writeGateBridge = createGuardWriteGateBridge(guard)
    const profileManager = new ProfileManager(storagePaths, writeGateBridge)
    openManagers.push(profileManager)
    const openRes = profileManager.openProfile('real', { demoAnchorDate: '2026-12-14' })
    guard.setDbHealth(openRes.health.state)

    const quoteSessionMock: ElectronSessionLike = {
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined),
      fetch: vi.fn(async () => new Response('{}', { status: 404 }))
    }
    const quoteSessionClient = new QuoteSessionClient({
      session: quoteSessionMock,
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    const quoteService = new QuoteService({
      sessionClient: quoteSessionClient,
      nowProvider: () => FIXED_NOW.getTime()
    })
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => profileManager.getActiveProfile(),
      notificationFactory: {
        isSupported: () => false,
        create: () => ({ show: () => undefined, on: () => undefined })
      }
    })

    const handlers = new Map<string, (e: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
    const ipcMain: IpcMainRegistrarLike = {
      handle: (ch, fn) => {
        handlers.set(ch, fn)
      },
      removeHandler: (ch) => {
        handlers.delete(ch)
      }
    }
    const dialogs: DesktopDialogsLike = {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true })
    }
    const wc: WebContentsSenderLike = { send: vi.fn(), isDestroyed: () => false }

    const runtime = registerIpcHandlers({
      ipcMain,
      appVersion: '1.9.0-test',
      storagePaths,
      guard,
      profileManager,
      writeGateBridge,
      quoteSessionClient,
      quoteService,
      notifier,
      dialogs,
      windowControls: { minimize: () => {}, toggleMaximize: () => false, close: () => {}, isMaximized: () => false },
      openPathInOsExplorer: async () => '',
      broadcaster: createWindowEventBroadcaster(() => wc),
      safeStorage: makeMockSafeStorage(true),
      nowProvider: () => FIXED_NOW
    })
    runtimes.push(runtime)

    const call = async <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Missing IPC handler for ${channel}`)
      return (await fn(trustedEvent, payload)) as IpcResult<T>
    }

    const parseRes = await call<ParseNlActionsResult>(IPC_CHANNELS.AGENT_PARSE_NL_ACTIONS, {
      rawText: [
        '招行卡转入 50000 元',
        '昨天在招行买入 100 股 510300.SH 价格 4.00',
        '目前持有 200 股茅台 成本 1480',
        '给 600519.SH 设置高于 1800 元预警',
        '每月定投 3000 元 510300.SH',
        '新建目标 应急金 10 万元'
      ].join('\n'),
      referenceDate: '2026-12-14'
    })
    expect(parseRes.ok).toBe(true)
    if (!parseRes.ok) throw new Error(parseRes.message)
    expect(parseRes.data.drafts).toHaveLength(6)

    const execRes = await call<ExecuteNlDraftActionsResult>(IPC_CHANNELS.AGENT_EXECUTE_NL_DRAFTS, {
      drafts: parseRes.data.drafts
    })
    expect(execRes.ok).toBe(true)
    if (!execRes.ok) throw new Error(execRes.message)
    expect(execRes.data.committedCount).toBe(6)
    expect(execRes.data.failedCount).toBe(0)
    expect(execRes.data.backupPath).toBeTruthy()
    expect(fs.existsSync(execRes.data.backupPath!)).toBe(true)
    expect(execRes.data.createdAccounts.length).toBeGreaterThanOrEqual(1)
    expect(execRes.data.createdAssets.length).toBeGreaterThanOrEqual(2)

    const repos = runtime.getRepositories()!
    expect(repos.settingsAlerts.listAlertRules().length).toBe(1)
    expect(repos.wealthPlanner.listGoals().length).toBe(1)
    expect(repos.wealthPlanner.listSipPlans().length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 2. Local 127.0.0.1 Ollama Client & LocalAgentService Integration
// ---------------------------------------------------------------------------

describe('v1.9.0 Local 127.0.0.1 Ollama Client, Model Override & Bull/Bear Debate Mode', () => {
  it('enforces strict loopback-only SSRF_BLOCKED validation on all non-loopback hosts', async () => {
    const blockedUrls = [
      'http://192.168.1.50:11434',
      'http://10.0.0.5:11434',
      'http://169.254.169.254/latest/meta-data',
      'https://api.openai.com',
      'http://0.0.0.0:11434',
      'http://127.0.0.1.evil.com:11434',
      'http://user:pass@127.0.0.1:11434',
      'file:///C:/Windows/win.ini'
    ]
    for (const bad of blockedUrls) {
      expect(() => validateLoopbackOllamaBaseUrl(bad)).toThrow(OllamaLocalError)
      await expect(listLocalOllamaModels(bad)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
      await expect(
        runOllamaCompletion({ baseUrl: bad, model: 'qwen2.5:7b', userPrompt: 'hi' })
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
    }

    expect(validateLoopbackOllamaBaseUrl('http://127.0.0.1:11434/').origin).toBe('http://127.0.0.1:11434')
    expect(validateLoopbackOllamaBaseUrl('http://localhost:1234').origin).toBe('http://localhost:1234')
  })

  it('discovers models via /api/tags, falls back to /v1/models, and returns clean offline empty list', async () => {
    const mockOllamaTags: LoopbackHttpRequestFn = async ({ url }) => {
      if (url.pathname === '/api/tags') {
        return {
          statusCode: 200,
          body: JSON.stringify({
            models: [
              { name: 'qwen2.5:14b', size: 8_000_000_000, details: { family: 'qwen2', parameter_size: '14B' } }
            ]
          })
        }
      }
      return { statusCode: 404, body: '' }
    }
    const okRes = await listLocalOllamaModels('http://127.0.0.1:11434', {
      requestImpl: mockOllamaTags,
      nowProvider: () => FIXED_NOW
    })
    expect(okRes.reachable).toBe(true)
    expect(okRes.models).toHaveLength(1)
    expect(okRes.models[0].name).toBe('qwen2.5:14b')

    const mockLmStudio: LoopbackHttpRequestFn = async ({ url }) => {
      if (url.pathname === '/api/tags') return { statusCode: 404, body: 'not found' }
      if (url.pathname === '/v1/models') {
        return { statusCode: 200, body: JSON.stringify({ data: [{ id: 'deepseek-r1-distill-qwen-14b' }] }) }
      }
      return { statusCode: 404, body: '' }
    }
    const lmRes = await listLocalOllamaModels('http://localhost:1234', {
      requestImpl: mockLmStudio,
      nowProvider: () => FIXED_NOW
    })
    expect(lmRes.reachable).toBe(true)
    expect(lmRes.models[0].name).toBe('deepseek-r1-distill-qwen-14b')

    const mockOffline: LoopbackHttpRequestFn = async () => {
      throw new OllamaLocalError('UNREACHABLE', 'connect ECONNREFUSED 127.0.0.1:11434')
    }
    const offRes = await listLocalOllamaModels('http://127.0.0.1:11434', {
      requestImpl: mockOffline,
      nowProvider: () => FIXED_NOW
    })
    expect(offRes.reachable).toBe(false)
    expect(offRes.models).toEqual([])
    expect(offRes.errorMessage).toContain('ECONNREFUSED')
  })

  it('executes LocalAgentService with ollama provider, modelOverride, and structured Bull/Bear Debate Mode + invalidationTriggers', async () => {
    const secDir = makeTempDir('hf-v190-ollama-svc-')
    const capturedPrompts: string[] = []
    let capturedModel = ''

    const debatePayload = {
      schemaVersion: 1,
      title: 'Debate Review: AAPL',
      summary: 'Balanced Bull vs Bear assessment on AAPL.',
      marketRegime: 'Neutral',
      portfolioDiagnosis: ['Core US tech weight manageable'],
      actionPlan: ['Wait for pullback near support'],
      riskWarnings: ['Valuation multiple elevated'],
      signals: [
        {
          symbol: 'AAPL',
          name: 'Apple',
          market: 'US',
          rawScore: 76,
          rawAction: 'buy',
          confidence: 'medium',
          horizonDays: 30,
          thesis: 'Services margin expansion supports durable cashflows.',
          catalysts: ['Services growth', 'On-device AI upgrade cycle'],
          risks: ['Hardware cyclicality', 'Regulatory scrutiny'],
          invalidationCondition: 'Close below 195 USD',
          entryPriceScaled: 225_000_000,
          targetPriceScaled: 260_000_000,
          stopLossPriceScaled: 195_000_000
        }
      ],
      debate: {
        bullCase: ['Services margin expanding', 'Strong buyback floor'],
        bearCase: ['Elevated forward PE multiple', 'China smartphone headwinds'],
        riskOfficerVeto: null,
        synthesisConclusion: 'Staged accumulation preferred over chasing.'
      },
      invalidationTriggers: [
        {
          symbol: 'AAPL',
          market: 'US',
          direction: 'below',
          price: 195,
          currency: 'USD',
          conditionText: 'Break below 195 USD invalidates bullish thesis'
        }
      ],
      disclaimer: 'For informational use only.'
    }

    const mockOllamaHttp: LoopbackHttpRequestFn = async ({ url, bodyJson }) => {
      if (url.pathname === '/api/tags') {
        return { statusCode: 200, body: JSON.stringify({ models: [{ name: 'qwen2.5:14b' }] }) }
      }
      if (url.pathname === '/api/chat') {
        const req = JSON.parse(bodyJson ?? '{}') as { model: string; messages: Array<{ content: string }> }
        capturedModel = req.model
        capturedPrompts.push(req.messages.map((m) => m.content).join('\n'))
        return {
          statusCode: 200,
          body: JSON.stringify({
            model: req.model,
            message: { role: 'assistant', content: JSON.stringify(debatePayload) }
          })
        }
      }
      return { statusCode: 404, body: '' }
    }

    const persistedPayloads: ResearchArtifactPayload[] = []
    const deps: LocalAgentServiceDeps = {
      securityDir: secDir,
      now: () => FIXED_NOW,
      ollamaRequestImpl: mockOllamaHttp,
      buildPrompt: async (args) => ({
        combinedPrompt: `Prompt for ${args.target}`,
        promptHash: 'hash-123',
        privacyMode: 'privacy_ratio_only',
        asOfDate: '2026-12-14',
        scope: args.scope,
        groupScopeKey: args.groupScopeKey,
        contextPackSummary: {}
      }),
      persistResult: (args) => {
        persistedPayloads.push(args.payload)
        return {
          report: {
            id: 'rep-ollama-1',
            profile: 'real',
            provider: args.provider,
            modelLabel: args.modelLabel,
            strategyLens: args.strategyLens,
            scope: args.scope,
            groupScopeKey: args.groupScopeKey,
            privacyMode: args.privacyMode,
            asOfDate: args.asOfDate,
            title: args.payload.title,
            summary: args.payload.summary,
            payload: args.payload,
            rawResponseText: args.rawResponseText,
            promptHash: args.promptHash,
            signalCount: args.payload.signals.length,
            createdAt: FIXED_NOW.toISOString()
          },
          signals: [],
          invalidatedSignalIds: [],
          warnings: args.warnings
        }
      }
    }

    const svc = createLocalAgentService(deps)
    expect(() => svc.updateConfig({ ollamaBaseUrl: 'http://192.168.1.9:11434' })).toThrow(OllamaLocalError)

    const detected = await svc.detectProviders()
    const ollamaDet = detected.find((p) => p.provider === 'ollama')
    expect(ollamaDet?.available).toBe(true)
    expect(ollamaDet?.versionText).toContain('qwen2.5:14b')

    const res = await svc.runLocalAnalysis({
      provider: 'ollama',
      modelOverride: 'llama3.3:70b',
      debateMode: true,
      focusSymbols: ['AAPL']
    })

    expect(capturedModel).toBe('llama3.3:70b')
    expect(capturedPrompts[0]).toContain('Debate Mode')
    expect(res.report.provider).toBe('ollama')
    expect(res.report.modelLabel).toBe('Ollama (llama3.3:70b)')
    expect(persistedPayloads[0].debateMode).toBe(true)
    expect(persistedPayloads[0].debate?.bullCase).toHaveLength(2)
    expect(persistedPayloads[0].debate?.bearCase).toHaveLength(2)
    expect(persistedPayloads[0].invalidationTriggers).toHaveLength(1)
    expect(persistedPayloads[0].invalidationTriggers?.[0]).toMatchObject({
      symbol: 'AAPL',
      direction: 'below',
      price: 195
    })

    // Legacy non-debate payload parses cleanly without debate fields
    const legacyParsed = parseAndValidateResearchArtifact(
      JSON.stringify({
        schemaVersion: 1,
        title: 'Legacy',
        summary: 'Legacy summary',
        marketRegime: 'Neutral',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [],
        disclaimer: 'Info only'
      })
    )
    expect(legacyParsed.ok).toBe(true)
    if (legacyParsed.ok) {
      expect(legacyParsed.payload.debateMode).toBeUndefined()
      expect(legacyParsed.payload.debate).toBeUndefined()
    }
  })
})

// ---------------------------------------------------------------------------
// 3. Symbol Thesis Drift (Chronological Stance & 3d/7d/30d Accuracy)
// ---------------------------------------------------------------------------

describe('v1.9.0 AgentResearchRepository.getSymbolThesisDrift', () => {
  it('tracks chronological stances, score delta vs prior report, flip count, and 3d/7d/30d realized accuracy', () => {
    const dir = makeTempDir('hf-v190-drift-')
    const dbPath = path.join(dir, 'test.db')
    const engine = new SqliteEngine(dbPath)
    openEngines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(engine, { nowProvider: () => FIXED_NOW })

    const makeReportPayload = (score: number, action: 'buy' | 'watch' | 'reduce', thesis: string): ResearchArtifactPayload => ({
      schemaVersion: 1,
      title: `Report ${score}`,
      summary: thesis,
      marketRegime: 'Neutral',
      portfolioDiagnosis: [],
      actionPlan: [],
      riskWarnings: [],
      signals: [
        {
          symbol: '600519',
          name: '贵州茅台',
          market: 'CN_A',
          rawScore: score,
          adjustedScore: score,
          rawAction: action,
          finalAction: action,
          guardrailApplied: false,
          guardrailReason: null,
          confidence: score >= 75 ? 'high' : 'medium',
          horizonDays: 30,
          thesis,
          catalysts: [],
          risks: [],
          invalidationCondition: 'Close below 1400',
          entryPriceScaled: 1500_000_000,
          targetPriceScaled: 1800_000_000,
          stopLossPriceScaled: 1400_000_000
        }
      ],
      disclaimer: 'Info only'
    })

    const r1 = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: makeReportPayload(80, 'buy', 'Initial bullish thesis'),
      warnings: [],
      provider: 'ollama',
      modelLabel: 'Ollama (qwen2.5:14b)',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-10-01',
      rawResponseText: null,
      promptHash: 'h1',
      contextPackSummary: {}
    })
    const r2 = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: makeReportPayload(62, 'watch', 'Valuation normalized; hold & watch'),
      warnings: [],
      provider: 'agy',
      modelLabel: 'agy',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-11-01',
      rawResponseText: null,
      promptHash: 'h2',
      contextPackSummary: {}
    })
    const r3 = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: makeReportPayload(35, 'reduce', 'Margin pressure triggered reduce stance'),
      warnings: [],
      provider: 'claude',
      modelLabel: 'Claude Code',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-01',
      rawResponseText: null,
      promptHash: 'h3',
      contextPackSummary: {}
    })

    // Seed realized outcome verdicts on r1 and r2
    engine.run(
      `UPDATE decision_signal_outcomes SET outcome_status = 'hit', return_bps = 450 WHERE signal_id = ? AND horizon = '3d'`,
      r1.signals[0].id
    )
    engine.run(
      `UPDATE decision_signal_outcomes SET outcome_status = 'hit', return_bps = 820 WHERE signal_id = ? AND horizon = '30d'`,
      r1.signals[0].id
    )
    engine.run(
      `UPDATE decision_signal_outcomes SET outcome_status = 'miss', return_bps = -210 WHERE signal_id = ? AND horizon = '3d'`,
      r2.signals[0].id
    )
    engine.run(
      `UPDATE decision_signal_outcomes SET outcome_status = 'hit', return_bps = 310 WHERE signal_id = ? AND horizon = '7d'`,
      r2.signals[0].id
    )
    expect(r3.signals[0].symbol).toBe('600519')

    const drift: SymbolThesisDriftResult = repos.portfolio.agentResearch.getSymbolThesisDrift('600519')
    expect(drift.symbol).toBe('600519')
    expect(drift.totalReports).toBe(3)
    expect(drift.latestAction).toBe('reduce')
    expect(drift.latestScore).toBe(35)
    expect(drift.netScoreChange).toBe(-45)
    expect(drift.stanceFlipCount).toBe(2)

    expect(drift.points.map((p) => p.asOfDate)).toEqual(['2026-10-01', '2026-11-01', '2026-12-01'])
    expect(drift.points[0].scoreDeltaVsPrior).toBeNull()
    expect(drift.points[1].scoreDeltaVsPrior).toBe(-18)
    expect(drift.points[1].actionChangedVsPrior).toBe(true)
    expect(drift.points[2].scoreDeltaVsPrior).toBe(-27)
    expect(drift.points[2].actionChangedVsPrior).toBe(true)

    expect(drift.realizedAccuracy['3d']).toMatchObject({
      evaluatedCount: 2,
      hitCount: 1,
      missCount: 1,
      hitRatePct: 50,
      avgReturnBps: 120
    })
    expect(drift.realizedAccuracy['7d']).toMatchObject({
      evaluatedCount: 1,
      hitCount: 1,
      hitRatePct: 100,
      avgReturnBps: 310
    })
    expect(drift.realizedAccuracy['30d']).toMatchObject({
      evaluatedCount: 1,
      hitCount: 1,
      hitRatePct: 100,
      avgReturnBps: 820
    })
  })
})

// ---------------------------------------------------------------------------
// 4. Zero-Amount Redacted Webhook Push
// ---------------------------------------------------------------------------

describe('v1.9.0 Zero-Amount Redacted Webhook Push', () => {
  it('enforces OFF-by-default, strict HTTPS official host allowlist, safeStorage encryption, and hard zero-amount sanitizer', async () => {
    // Allowlist enforcement
    expect(validateAllowedWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abc123').inferredProvider).toBe('feishu')
    expect(validateAllowedWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xyz').inferredProvider).toBe('wecom')
    expect(validateAllowedWebhookUrl('https://api.telegram.org/bot123/sendMessage').inferredProvider).toBe('telegram')
    expect(validateAllowedWebhookUrl('https://discord.com/api/webhooks/1/tok').inferredProvider).toBe('discord')
    expect(validateAllowedWebhookUrl('https://hooks.slack.com/services/T0/B0/XX').inferredProvider).toBe('slack')

    for (const badUrl of [
      'http://open.feishu.cn/open-apis/bot/v2/hook/abc',
      'https://evil.example.com/webhook',
      'https://open.feishu.cn.evil.com/hook',
      'https://open.feishu.cn:8443/hook',
      'https://user:pass@open.feishu.cn/hook'
    ]) {
      expect(() => validateAllowedWebhookUrl(badUrl)).toThrow(RedactedWebhookError)
    }

    // Hard sanitizer rejects raw monetary/account object keys!
    expect(() =>
      sanitizeWebhookPayload({
        title: 'Brief',
        conclusion: 'Holding steady',
        netWorthBaseMinor: 999_999
      })
    ).toThrow(RedactedWebhookError)

    expect(() =>
      sanitizeWebhookPayload({
        title: 'Brief',
        conclusion: 'Holding steady',
        accountName: 'My Private Bank'
      })
    ).toThrow(RedactedWebhookError)

    // Hard sanitizer strips currency symbols, amounts, quantities, and account names from text!
    const clean = sanitizeWebhookPayload(
      {
        title: '招行私行组合复盘 ¥850,000',
        tickers: ['AAPL', '600519'],
        marketTags: ['US', 'CN_A'],
        signalDirection: 'watch',
        confidence: 'medium',
        conclusion: '持有 200 股，市值 $50,000 在 招行私行 账户中保持中性观望。'
      },
      { forbiddenAccountNames: ['招行私行'], nowProvider: () => FIXED_NOW }
    )
    const serialized = JSON.stringify(clean)
    expect(serialized).not.toContain('850,000')
    expect(serialized).not.toContain('50,000')
    expect(serialized).not.toContain('200 股')
    expect(serialized).not.toContain('招行私行')
    expect(serialized).not.toMatch(/[¥$]/)
    expect(clean.tickers).toEqual(['AAPL', '600519'])

    // Service persistence: OFF by default, encrypted via safeStorage (zero plaintext on disk)
    const secDir = makeTempDir('hf-v190-webhook-')
    const sentBodies: string[] = []
    const svc = createRedactedWebhookService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage(true),
      nowProvider: () => FIXED_NOW,
      getForbiddenAccountNames: () => ['CMB Secret Vault'],
      httpPostImpl: async ({ bodyJson }) => {
        sentBodies.push(bodyJson)
        return { statusCode: 200, body: '{"ok":true}' }
      }
    })

    expect(svc.getConfig().enabled).toBe(false)
    expect(svc.getConfig().autoPostMarketReview).toBe(false)

    // Cannot send real brief while disabled
    await expect(
      svc.sendRedactedBriefWebhook({ title: 'Daily', conclusion: 'Neutral' })
    ).rejects.toMatchObject({ code: 'WEBHOOK_DISABLED' })

    const secretUrl = 'https://open.feishu.cn/open-apis/bot/v2/hook/super-secret-token-9999'
    const updated = svc.updateConfig({
      webhookUrl: secretUrl,
      enabled: true,
      autoPostMarketReview: true
    })
    expect(updated.enabled).toBe(true)
    expect(updated.hasWebhookUrl).toBe(true)
    expect(updated.autoPostMarketReview).toBe(true)
    expect(updated.maskedEndpoint).toContain('open.feishu.cn')
    expect(updated.maskedEndpoint).not.toContain('super-secret-token')

    // On-disk config MUST NOT contain plaintext secret URL!
    const rawDisk = fs.readFileSync(path.join(secDir, 'redacted-webhook-config.json'), 'utf8')
    expect(rawDisk).not.toContain('super-secret-token-9999')

    const testRes = await svc.testRedactedWebhook()
    expect(testRes.sent).toBe(true)
    expect(testRes.endpointHost).toBe('open.feishu.cn')

    const briefRes = await svc.sendRedactedBriefWebhook({
      title: 'Post-Market Review',
      tickers: ['AAPL'],
      marketTags: ['US'],
      signalDirection: 'buy',
      confidence: 'high',
      conclusion: 'Momentum healthy on AAPL; CMB Secret Vault holds $123,456.'
    })
    expect(briefRes.sent).toBe(true)
    expect(sentBodies[sentBodies.length - 1]).not.toContain('CMB Secret Vault')
    expect(sentBodies[sentBodies.length - 1]).not.toContain('123,456')
    expect(sentBodies[sentBodies.length - 1]).not.toContain('$')
  })
})

// ---------------------------------------------------------------------------
// 5. MCP Domain Permissions + Emergency Kill Switch + 3 New Tools
// ---------------------------------------------------------------------------

describe('v1.9.0 MCP Fine-Grained Domain Permissions, Kill Switch & 3 New Tools', () => {
  it('exposes 38 tools, enforces MCP_KILL_SWITCH_ACTIVE, per-domain toggles, locked liveTradeApproval, and 3 new tools', async () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(21)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(63)
    expect(getMcpToolDomain('parse_nl_bookkeeping_drafts')).toBe('ledgerRead')
    expect(getMcpToolDomain('get_portfolio_xray')).toBe('wealthPlanning')
    expect(getMcpToolDomain('manage_wealth_goals_or_sip')).toBe('wealthPlanning')
    expect(getMcpToolDomain('trigger_market_sync')).toBe('marketSync')

    const dir = makeTempDir('hf-v190-mcp-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = new SqliteEngine(paths.realDbPath)
    openEngines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(engine, { nowProvider: () => FIXED_NOW })

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => null,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    guard.setDbHealth('healthy')

    const mcp = new McpService({
      securityDir: paths.securityDir,
      guard,
      nowProvider: () => FIXED_NOW,
      withAuthorizedRepos: (fn) => fn(repos)
    })
    mcpServices.push(mcp)

    // liveTradeApproval MUST remain permanently locked false even if caller attempts to enable it!
    await mcp.updateSettings({
      enabled: true,
      accessMode: 'full_control',
      domainPermissions: { liveTradeApproval: true }
    })
    expect(mcp.getSettings().domainPermissions?.liveTradeApproval).toBe(false)
    expect(mcp.getSettings().killSwitchActive).toBe(false)

    // 1. New read tools work cleanly
    const nlRes = await mcp.handleToolCall(
      'parse_nl_bookkeeping_drafts',
      { rawText: '每月定投 3000 元 510300.SH', referenceDate: '2026-12-14' },
      { callerAuthOk: true }
    )
    expect(nlRes.ok).toBe(true)
    if (nlRes.ok) {
      expect(nlRes.data.draftCount).toBe(1)
    }

    const xrayRes = await mcp.handleToolCall('get_portfolio_xray', {}, { callerAuthOk: true })
    expect(xrayRes.ok).toBe(true)
    if (xrayRes.ok) {
      expect(typeof xrayRes.data.score).toBe('number')
    }

    // 2. New write tool manage_wealth_goals_or_sip works in full_control + wealthPlanning=true
    const goalRes = await mcp.handleToolCall(
      'manage_wealth_goals_or_sip',
      {
        entityKind: 'goal',
        action: 'upsert',
        name: 'Emergency Buffer',
        category: 'emergency',
        targetAmountMinor: 10_000_000,
        currency: 'CNY',
        targetDate: '2028-12-31'
      },
      { callerAuthOk: true }
    )
    expect(goalRes.ok).toBe(true)
    expect(repos.wealthPlanner.listGoals()).toHaveLength(1)

    // 3. Disabling wealthPlanning domain blocks BOTH get_portfolio_xray AND manage_wealth_goals_or_sip!
    await mcp.updateSettings({ domainPermissions: { wealthPlanning: false } })
    expect(
      await mcp.handleToolCall('get_portfolio_xray', {}, { callerAuthOk: true })
    ).toMatchObject({ ok: false, error: 'DOMAIN_PERMISSION_DENIED' })
    expect(
      await mcp.handleToolCall(
        'manage_wealth_goals_or_sip',
        { entityKind: 'goal', action: 'delete', id: 'g1' },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, error: 'DOMAIN_PERMISSION_DENIED' })
    // ledgerRead still works when only wealthPlanning is disabled!
    expect(
      await mcp.handleToolCall('get_portfolio_ratios', {}, { callerAuthOk: true })
    ).toMatchObject({ ok: true })

    // 4. Emergency Kill Switch IMMEDIATELY blocks ALL MCP tools with MCP_KILL_SWITCH_ACTIVE!
    await mcp.updateSettings({ killSwitchActive: true })
    expect(mcp.getStatus().killSwitchActive).toBe(true)
    expect(
      await mcp.handleToolCall('get_portfolio_ratios', {}, { callerAuthOk: true })
    ).toMatchObject({ ok: false, error: 'MCP_KILL_SWITCH_ACTIVE' })
    expect(
      await mcp.handleToolCall('parse_nl_bookkeeping_drafts', { rawText: 'Buy 10 AAPL at 200' }, { callerAuthOk: true })
    ).toMatchObject({ ok: false, error: 'MCP_KILL_SWITCH_ACTIVE' })
    expect(
      await mcp.handleToolCall('update_app_preferences', { theme: 'dark' }, { callerAuthOk: true })
    ).toMatchObject({ ok: false, error: 'MCP_KILL_SWITCH_ACTIVE' })

    // Releasing kill switch restores permitted tools cleanly
    await mcp.updateSettings({ killSwitchActive: false })
    expect(
      await mcp.handleToolCall('get_portfolio_ratios', {}, { callerAuthOk: true })
    ).toMatchObject({ ok: true })
  })
})
