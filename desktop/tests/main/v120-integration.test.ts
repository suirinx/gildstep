import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS, IPC_EVENTS, type IpcResult } from '../../src/shared/types/ipc'
import type {
  InstrumentStrategiesAndPatternsResult,
  McpActionAuditRecord,
  McpPendingApprovalRecord,
  OhlcvBarRecord,
  ProfileId,
  ResearchSessionDetail,
  ResearchSessionRecord,
  StrategyCalibrationAndReassessmentResult,
  SymbolFollowUpResult
} from '../../src/shared/types/domain'
import { CURRENT_SCHEMA_VERSION, STRATEGY_LENS_IDS } from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { createVerifiedBackup, verifyCandidateDatabase } from '../../src/main/db/backup'
import { openProfileDatabaseWithGuard } from '../../src/main/db/guard'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { McpService } from '../../src/main/services/mcp/mcpService'
import { PrivacyNotifier } from '../../src/main/services/notifier'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type WebContentsSenderLike
} from '../../src/main/ipc/registerIpc'

const FIXED_NOW = new Date('2026-12-14T10:00:00.000Z')
const tempDirs: string[] = []
const runtimesToDispose: RegisteredIpcRuntime[] = []
const managersToClose: ProfileManager[] = []
const mcpServicesToStop: McpService[] = []

function makeTempDir(prefix = 'hf-v120-int-'): string {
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

async function createV120Harness(
  options: {
    nowProvider?: () => Date
    fetchHandler?: (url: string) => Promise<Response> | Response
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

  const mockSession: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async (url: string) => {
      if (options.fetchHandler) {
        return options.fetchHandler(url)
      }
      return new Response('{}', { status: 404 })
    })
  }
  const quoteSessionClient = new QuoteSessionClient({
    session: mockSession,
    initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })

  const nowFn = options.nowProvider ?? (() => FIXED_NOW)
  const quoteService = new QuoteService({
    sessionClient: quoteSessionClient,
    nowProvider: () => nowFn().getTime()
  })

  const notifier = new PrivacyNotifier({
    getActiveProfile: () => profileManager.getActiveProfile(),
    notificationFactory: {
      isSupported: () => false,
      create: () => ({ show: vi.fn() })
    }
  })

  const sentEvents: Array<{ channel: string; payload: unknown }> = []
  const mockWebContents: WebContentsSenderLike = {
    isDestroyed: () => false,
    send: (channel, ...args) => {
      sentEvents.push({ channel, payload: args[0] })
    }
  }
  const broadcaster = createWindowEventBroadcaster(() => mockWebContents)

  let runtimeRef: RegisteredIpcRuntime | null = null
  const mcpService = new McpService({
    securityDir: storagePaths.securityDir,
    appVersion: '1.2.0',
    guard,
    nowProvider: nowFn,
    approvalTimeoutMs: 5_000,
    onApprovalRequested: (approval) => {
      broadcaster.sendMcpApprovalRequested?.(approval)
    },
    withAuthorizedRepos: (fn) => {
      const repos = runtimeRef?.getRepositories()
      if (!repos) throw new Error('Repositories unavailable')
      return fn({
        ...repos,
        ohlcvService: runtimeRef?.getOhlcvService() ?? null,
        diagnosticsService: runtimeRef?.getDiagnosticsService() ?? null,
        decisionWorkbenchService: runtimeRef?.getDecisionWorkbenchService() ?? null,
        quantService: runtimeRef?.getQuantService() ?? null,
        shortTermDataService: runtimeRef?.getShortTermDataService() ?? null,
        fundamentalsMacroService: runtimeRef?.getFundamentalsMacroService() ?? null,
        autoExecutionService: runtimeRef?.getAutoExecutionService() ?? null,
        createVerifiedBackup: async () => {
          const eng = profileManager.getCurrentEngine()!
          return createVerifiedBackup(eng, storagePaths.autoBackupsDir, 'auto', { now: nowFn() })
        },
        createPreWriteBackup: async () => {
          const eng = profileManager.getCurrentEngine()!
          return createVerifiedBackup(eng, storagePaths.autoBackupsDir, 'auto', { now: nowFn() })
        }
      })
    }
  })
  mcpServicesToStop.push(mcpService)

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

  const marketCacheDb = new MarketCacheDb(
    storagePaths.marketCacheDbPath ?? path.join(storagePaths.userDataDir, 'cache', 'market-cache.db')
  )

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.2.0',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    marketCacheDb,
    mcpService,
    notifier,
    dialogs: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true })
    },
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: () => false,
      close: vi.fn(),
      isMaximized: () => false
    },
    openPathInOsExplorer: async () => '',
    broadcaster,
    nowProvider: nowFn
  })
  runtimeRef = runtime
  runtimesToDispose.push(runtime)

  const invoke = async <T = unknown>(
    channel: string,
    payload?: unknown,
    clientContext?: { expectedProfile?: ProfileId; expectedGeneration?: number }
  ): Promise<IpcResult<T>> => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`IPC channel not registered: ${channel}`)
    return (await handler(trustedEvent, payload, clientContext)) as IpcResult<T>
  }

  const repos = createRepositories(openRes.engine!, { nowProvider: nowFn })

  return {
    tmpDir,
    storagePaths,
    guard,
    profileManager,
    repos,
    marketCacheDb,
    mcpService,
    runtime,
    invoke,
    sentEvents
  }
}

describe('Gildstep v1.2.0 Integration: Persistent Sessions, Declarative Strategies, Calibration/Reassessment, MCP Approval/Audit & Schema v10 Backup Guard', () => {
  it('persists multi-turn AGENT_ASK_SYMBOL_FOLLOWUP into research_sessions, injects redacted history digest, and supports RESEARCH_SESSIONS_* CRUD', async () => {
    const h = await createV120Harness()

    // Turn 1: creates a persistent session and stores user turn (copyOnly -> answerText: null)
    const turn1 = await h.invoke<SymbolFollowUpResult>(IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, {
      symbol: '600519',
      market: 'CN_A',
      question: 'Check valuation trend vs 8362517 yuan budget and MA20 support.',
      privacyRatioOnly: true,
      copyOnly: true,
      persistSession: true
    })
    expect(turn1.ok).toBe(true)
    if (!turn1.ok) return
    expect(typeof turn1.data.sessionId).toBe('string')
    const sessionId = turn1.data.sessionId!

    // List sessions for 600519
    const listed = await h.invoke<ResearchSessionRecord[]>(IPC_CHANNELS.RESEARCH_SESSIONS_LIST, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.data).toHaveLength(1)
    expect(listed.data[0].id).toBe(sessionId)
    expect(listed.data[0].messageCount).toBe(1)

    // Turn 2 on the same sessionId: injects redacted history digest (canary 8362517 MUST be redacted!)
    const turn2 = await h.invoke<SymbolFollowUpResult>(IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, {
      symbol: '600519',
      market: 'CN_A',
      sessionId,
      question: 'Follow up on dividend payout resilience.',
      privacyRatioOnly: true,
      copyOnly: true,
      persistSession: true
    })
    expect(turn2.ok).toBe(true)
    if (!turn2.ok) return
    expect(turn2.data.sessionId).toBe(sessionId)
    expect(turn2.data.promptText).toContain('Prior Research Session Context')
    expect(turn2.data.promptText).not.toContain('8362517')

    // Get session detail -> 2 messages persisted
    const detail = await h.invoke<ResearchSessionDetail | null>(IPC_CHANNELS.RESEARCH_SESSIONS_GET, {
      sessionId
    })
    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    expect(detail.data).not.toBeNull()
    expect(detail.data!.messages).toHaveLength(2)

    // Turn with persistSession: false does NOT mutate session messages
    const ephemeral = await h.invoke<SymbolFollowUpResult>(IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, {
      symbol: '600519',
      market: 'CN_A',
      sessionId,
      question: 'Ephemeral question not saved to DB',
      privacyRatioOnly: true,
      copyOnly: true,
      persistSession: false
    })
    expect(ephemeral.ok).toBe(true)
    const detailAfterEphemeral = await h.invoke<ResearchSessionDetail | null>(
      IPC_CHANNELS.RESEARCH_SESSIONS_GET,
      { sessionId }
    )
    expect(detailAfterEphemeral.ok && detailAfterEphemeral.data?.messages).toHaveLength(2)

    // Delete session -> CASCADE deletes messages and GET returns null
    const deleted = await h.invoke<{ deleted: boolean }>(IPC_CHANNELS.RESEARCH_SESSIONS_DELETE, {
      sessionId
    })
    expect(deleted).toMatchObject({ ok: true, data: { deleted: true } })
    const afterDelete = await h.invoke<ResearchSessionDetail | null>(
      IPC_CHANNELS.RESEARCH_SESSIONS_GET,
      { sessionId }
    )
    expect(afterDelete).toMatchObject({ ok: true, data: null })
  })

  it('evaluates all 10 declarative strategies & confirmed patterns via STRATEGIES_EVALUATE_INSTRUMENT using cached OHLCV, fundamentals & holding target weights', async () => {
    const h = await createV120Harness({
      fetchHandler: (url) => {
        if (url.includes('push2.eastmoney.com')) {
          return new Response(
            JSON.stringify({
              rc: 0,
              data: {
                f57: '600519',
                f58: '贵州茅台',
                f162: 2050,
                f163: 2100,
                f164: 2150,
                f167: 720,
                f116: 1_900_000_000_000,
                f37: 28.5
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response('{}', { status: 404 })
      }
    })

    // Seed an account, 2 assets, positions, quotes, and holding-level rebalance target
    const defaultGroup = h.repos.portfolio.listGroups()[0]!
    const acc = h.repos.portfolio.upsertAccount({
      name: 'Main Broker',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: defaultGroup.id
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
      includeInInvestment: true,
      accountId: acc.id,
      groupId: defaultGroup.id
    })
    const csi300 = h.repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'CSI 300 ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: defaultGroup.id
    })
    h.repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-15',
      accountId: acc.id,
      assetId: moutai.id,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(1500),
      grossAmountMinor: toMinorUnits(15000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkCashAccount: false
    })
    h.repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-15',
      accountId: acc.id,
      assetId: csi300.id,
      quantityScaled: toScaledQty(20000),
      unitPriceScaled: toScaledPrice(4.25),
      grossAmountMinor: toMinorUnits(85000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkCashAccount: false
    })
    h.repos.portfolio.saveQuotesBatch([
      {
        assetId: moutai.id,
        officialPriceScaled: toScaledPrice(1500),
        prevCloseScaled: toScaledPrice(1490),
        changeBps: 67,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-11T07:00:00.000Z',
        fetchedAt: '2026-12-11T07:05:00.000Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: csi300.id,
        officialPriceScaled: toScaledPrice(4.25),
        prevCloseScaled: toScaledPrice(4.2),
        changeBps: 119,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-11T07:00:00.000Z',
        fetchedAt: '2026-12-11T07:05:00.000Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // Target Moutai at 35% (3500 bps) vs actual 15% (1500 bps) -> -20% underweight drift triggers portfolio_rebalance!
    h.repos.portfolio.saveRebalanceTarget({
      groupScopeKey: 'ALL',
      targetLevel: 'holding',
      targetWeightsBps: {
        [moutai.id]: 3500,
        [csi300.id]: 6500
      },
      driftThresholdBps: 200,
      minTradeMinor: 10000
    })

    // Seed 65 confirmed OHLCV bars in MarketCacheDb
    const bars: OhlcvBarRecord[] = []
    const start = new Date('2026-09-01T00:00:00.000Z')
    let px = 1400
    for (let i = 0; bars.length < 65; i += 1) {
      const d = new Date(start.getTime() + i * 86_400_000)
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
      const barDate = d.toISOString().slice(0, 10)
      px = Number((px + 1.5).toFixed(2))
      bars.push({
        symbol: '600519',
        market: 'CN_A',
        barDate,
        openScaled: toScaledPrice(px - 2),
        highScaled: toScaledPrice(px + 4),
        lowScaled: toScaledPrice(px - 5),
        closeScaled: toScaledPrice(px),
        adjCloseScaled: toScaledPrice(px),
        volume: 25000 + i * 100,
        turnoverMinor: null,
        turnoverRatePct: null,
        adjMode: 'qfq',
        currency: 'CNY',
        source: 'mock',
        barStatus: 'confirmed',
        fetchedAt: FIXED_NOW.toISOString()
      })
    }
    h.marketCacheDb.upsertBars(bars)

    // Populate FundamentalsMacroService cache via IPC_CHANNELS.FUNDAMENTALS_GET
    const fundRes = await h.invoke(IPC_CHANNELS.FUNDAMENTALS_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(fundRes.ok).toBe(true)

    const evalRes = await h.invoke<InstrumentStrategiesAndPatternsResult>(
      IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT,
      { symbol: '600519', market: 'CN_A', assetId: moutai.id }
    )
    expect(evalRes.ok).toBe(true)
    if (!evalRes.ok) return
    expect(evalRes.data.confirmedBarCount).toBe(65)
    expect(evalRes.data.fundamentalsUsed).toBe(true)
    expect(evalRes.data.strategies).toHaveLength(22)
    const rebal = evalRes.data.strategies.find((s) => s.strategyId === 'portfolio_rebalance')!
    expect(rebal.triggered).toBe(true)
    expect(rebal.missingDataNotes).toHaveLength(0)

    // Cold symbol without bars/fundamentals honestly discloses missing data and never fabricates triggers
    const coldRes = await h.invoke<InstrumentStrategiesAndPatternsResult>(
      IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT,
      { symbol: 'ZZZZ', market: 'US' }
    )
    expect(coldRes.ok).toBe(true)
    if (!coldRes.ok) return
    expect(coldRes.data.confirmedBarCount).toBe(0)
    expect(coldRes.data.fundamentalsUsed).toBe(false)
    expect(coldRes.data.strategies).toHaveLength(22)
    expect(coldRes.data.strategies.every((s) => !s.triggered)).toBe(true)
  })

  it('computes Bayesian strategy credibility & active signal reassessments via STRATEGIES_GET_CALIBRATION_AND_REASSESS', async () => {
    const h = await createV120Harness()
    const defaultGroup = h.repos.portfolio.listGroups()[0]!
    const acc = h.repos.portfolio.upsertAccount({
      name: 'Equity Account',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const assetA = h.repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: defaultGroup.id
    })
    const assetB = h.repos.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: defaultGroup.id
    })

    // Quotes: 600519 fell below stop-loss (1300 <= 1350); AAPL reached target (255 >= 250)
    h.repos.portfolio.saveQuotesBatch([
      {
        assetId: assetA.id,
        officialPriceScaled: toScaledPrice(1300),
        prevCloseScaled: toScaledPrice(1400),
        changeBps: -714,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00.000Z',
        fetchedAt: '2026-12-14T07:05:00.000Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: assetB.id,
        officialPriceScaled: toScaledPrice(255),
        prevCloseScaled: toScaledPrice(240),
        changeBps: 625,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00.000Z',
        fetchedAt: '2026-12-14T07:05:00.000Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Insert 1 research report + 2 active decision signals directly via active engine
    const eng = h.profileManager.getCurrentEngine()!
    eng.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, target_type, symbol, asset_name, strategy_lens, provider, model_label,
        scope, group_scope_key, privacy_mode, include_amounts, as_of_date, title, summary,
        artifact_json, prompt_hash, signal_count, created_at
      ) VALUES (
        'rep-v120-1', 'real', 'portfolio', NULL, NULL, 'rebalance_value', 'claude', 'claude-sonnet',
        'investment', 'ALL', 'privacy_ratio_only', 0, '2026-12-01', 'Rebalance Review', 'Summary',
        '{}', 'hash-1', 2, '2026-12-01T08:00:00.000Z'
      )`
    )
    eng.run(
      `INSERT INTO decision_signals (
        id, report_id, asset_id, symbol, asset_name, market, currency, price_unit,
        strategy_lens, raw_score, adjusted_score, raw_action, final_action,
        guardrail_applied, confidence, thesis, status, horizon_days, entry_date,
        entry_price_scaled, entry_currency, target_price_scaled, stop_loss_price_scaled,
        created_at, updated_at
      ) VALUES
      (
        'sig-stop-1', 'rep-v120-1', ?, '600519', 'Moutai', 'CN_A', 'CNY', 'share',
        'rebalance_value', 75, 75, 'buy', 'buy',
        0, 'high', 'Support thesis', 'active', 30, '2026-12-01',
        ?, 'CNY', ?, ?,
        '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z'
      ),
      (
        'sig-target-1', 'rep-v120-1', ?, 'AAPL', 'Apple', 'US', 'USD', 'share',
        'quality_growth', 82, 82, 'buy', 'buy',
        0, 'high', 'Growth thesis', 'active', 30, '2026-12-01',
        ?, 'USD', ?, ?,
        '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z'
      )`,
      assetA.id,
      toScaledPrice(1500),
      toScaledPrice(1700),
      toScaledPrice(1350),
      assetB.id,
      toScaledPrice(220),
      toScaledPrice(250),
      toScaledPrice(200)
    )

    const res = await h.invoke<StrategyCalibrationAndReassessmentResult>(
      IPC_CHANNELS.STRATEGIES_GET_CALIBRATION_AND_REASSESS
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.credibility.resetSupported).toBe(true)
    expect(res.data.credibility.buckets).toHaveLength(STRATEGY_LENS_IDS.length)
    for (const bucket of res.data.credibility.buckets) {
      expect(bucket.isSampleSufficient).toBe(false)
      expect(bucket.suggestedWeight).toBe(1)
    }

    const stopItem = res.data.reassessments.find((r) => r.signalId === 'sig-stop-1')
    const targetItem = res.data.reassessments.find((r) => r.signalId === 'sig-target-1')
    expect(stopItem).toMatchObject({
      symbol: '600519',
      recommendedStatus: 'stop_breached',
      currentPrice: 1300
    })
    expect(targetItem).toMatchObject({
      symbol: 'AAPL',
      recommendedStatus: 'target_reached',
      currentPrice: 255
    })
  })

  it('wires MCP_LIST_PENDING_APPROVALS, MCP_RESOLVE_APPROVAL, MCP_LIST_ACTION_AUDIT, and IPC_EVENTS.MCP_APPROVAL_REQUESTED end-to-end', async () => {
    const h = await createV120Harness()

    // Seed a research session to delete via destructive MCP tool
    const createdSession = h.repos.researchSessions.createSession({
      symbol: '510300',
      market: 'CN_ETF',
      title: 'Session pending destructive delete',
      privacyMode: 'privacy_ratio_only'
    })

    // Enable MCP in full_control mode via IPC
    const updateRes = await h.invoke(IPC_CHANNELS.MCP_UPDATE_SETTINGS, {
      enabled: true,
      accessMode: 'full_control'
    })
    expect(updateRes.ok).toBe(true)

    // Execute a standard write tool first -> creates pre-write backup + audit entry
    const writeRes = await h.mcpService.handleReadOnlyToolCall(
      'manage_watchlist',
      {
        action: 'add',
        symbol: '510300',
        market: 'CN_ETF',
        name: 'CSI 300 ETF',
        currency: 'CNY',
        priceUnit: 'share',
        assetClass: 'etf'
      },
      { callerAuthOk: true }
    )
    expect(writeRes.ok).toBe(true)

    // Launch destructive_delete_entity (awaits desktop confirmation via IPC_CHANNELS.MCP_RESOLVE_APPROVAL)
    const destructivePromise = h.mcpService.handleReadOnlyToolCall(
      'destructive_delete_entity',
      {
        entityKind: 'research_session',
        id: createdSession.id,
        reason: 'User confirmed cleanup of obsolete session'
      },
      { callerAuthOk: true }
    )

    // Wait a tick for approval registration & broadcaster emission
    await new Promise((r) => setTimeout(r, 20))

    // Verify broadcaster emitted IPC_EVENTS.MCP_APPROVAL_REQUESTED
    const approvalEvents = h.sentEvents.filter(
      (e) => e.channel === IPC_EVENTS.MCP_APPROVAL_REQUESTED
    )
    expect(approvalEvents).toHaveLength(1)
    const emittedApproval = approvalEvents[0].payload as McpPendingApprovalRecord
    expect(emittedApproval.toolName).toBe('destructive_delete_entity')
    expect(emittedApproval.status).toBe('pending')

    // List pending approvals via IPC
    const pendingRes = await h.invoke<McpPendingApprovalRecord[]>(
      IPC_CHANNELS.MCP_LIST_PENDING_APPROVALS
    )
    expect(pendingRes.ok).toBe(true)
    if (!pendingRes.ok) return
    expect(pendingRes.data).toHaveLength(1)
    expect(pendingRes.data[0].approvalId).toBe(emittedApproval.approvalId)

    // Resolving unknown approvalId returns NOT_FOUND
    const missingRes = await h.invoke(IPC_CHANNELS.MCP_RESOLVE_APPROVAL, {
      approvalId: 'non-existent-approval-id',
      approved: true
    })
    expect(missingRes.ok).toBe(false)
    if (!missingRes.ok) {
      expect(missingRes.error).toBe('NOT_FOUND')
    }

    // Approve via IPC -> destructive tool completes and deletes session!
    const resolveRes = await h.invoke<McpPendingApprovalRecord>(IPC_CHANNELS.MCP_RESOLVE_APPROVAL, {
      approvalId: emittedApproval.approvalId,
      approved: true
    })
    expect(resolveRes.ok).toBe(true)
    if (resolveRes.ok) {
      expect(resolveRes.data.status).toBe('approved')
    }

    const destructiveResult = await destructivePromise
    expect(destructiveResult.ok).toBe(true)
    expect(h.repos.researchSessions.getSession(createdSession.id)).toBeNull()

    // Pending approvals is now empty
    const pendingAfter = await h.invoke<McpPendingApprovalRecord[]>(
      IPC_CHANNELS.MCP_LIST_PENDING_APPROVALS
    )
    expect(pendingAfter).toMatchObject({ ok: true, data: [] })

    // Audit trail contains both manage_watchlist (allowed) and destructive_delete_entity (approval_approved)
    const auditRes = await h.invoke<McpActionAuditRecord[]>(IPC_CHANNELS.MCP_LIST_ACTION_AUDIT, {
      limit: 20
    })
    expect(auditRes.ok).toBe(true)
    if (!auditRes.ok) return
    expect(auditRes.data.some((a) => a.toolName === 'manage_watchlist' && a.outcome === 'allowed')).toBe(
      true
    )
    expect(
      auditRes.data.some(
        (a) => a.toolName === 'destructive_delete_entity' && a.outcome === 'approval_approved'
      )
    ).toBe(true)
  })

  it('enforces Schema v10 research_sessions & research_messages tables and FK verification in backup.ts and guard.ts', async () => {
    const h = await createV120Harness()
    h.repos.researchSessions.appendTurn({
      symbol: 'AAPL',
      market: 'US',
      privacyMode: 'privacy_ratio_only',
      question: 'Check margin trend',
      answerText: 'Margins remain resilient.',
      provider: 'claude'
    })

    const engine = h.profileManager.getCurrentEngine()!
    const backup = await createVerifiedBackup(engine, h.storagePaths.autoBackupsDir, 'auto', {
      now: FIXED_NOW
    })

    // Valid latest-schema backup passes full verification
    const validCheck = verifyCandidateDatabase(backup.fullPath, { expectedProfile: 'real' })
    expect(validCheck.ok).toBe(true)
    expect(validCheck.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)

    // Tampered Schema v10 copy missing research_messages is rejected by BOTH verifyCandidateDatabase & guard.ts!
    const tamperedDir = makeTempDir('hf-v120-tamper-')
    const tamperedPaths = resolveStoragePaths(tamperedDir)
    ensureStorageDirectories(tamperedPaths)
    fs.copyFileSync(backup.fullPath, tamperedPaths.realDbPath)

    const rawDb = new DatabaseSync(tamperedPaths.realDbPath)
    try {
      rawDb.exec('DROP TABLE research_messages;')
    } finally {
      rawDb.close()
    }

    const tamperedCheck = verifyCandidateDatabase(tamperedPaths.realDbPath, {
      expectedProfile: 'real'
    })
    expect(tamperedCheck.ok).toBe(false)
    expect(tamperedCheck.errors.some((e) => e.includes('research_messages'))).toBe(true)

    const guardRes = openProfileDatabaseWithGuard(tamperedPaths, 'real')
    expect(guardRes.health.state).toBe('corrupted_readonly')
    expect(guardRes.diagnostics.errors.some((e) => e.includes('research_messages'))).toBe(true)
  })
})
