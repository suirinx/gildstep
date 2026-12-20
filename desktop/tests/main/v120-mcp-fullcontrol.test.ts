import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { PaperTradingDb, resolvePaperTradingDbPath } from '../../src/main/db/paperTradingDb'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { SecurityGuard } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { AutoExecutionService } from '../../src/main/services/execution/autoExecutionService'
import { FundamentalsMacroService } from '../../src/main/services/fundamentals/fundamentalsMacroService'
import {
  MCP_ACTION_AUDIT_FILE_NAME,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_WRITE_TOOLS,
  McpService,
  getMcpToolCategory,
  type McpReposAccess,
  type ResearchSessionsRepoLike
} from '../../src/main/services/mcp/mcpService'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import { toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import type { McpPendingApprovalRecord } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const openPaperDbs: PaperTradingDb[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'hf-v120-mcp-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function trackPaperDb(db: PaperTradingDb): PaperTradingDb {
  openPaperDbs.push(db)
  return db
}

function makeMockSession(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response
): ElectronSessionLike {
  return {
    fetch: vi.fn(async (url: string, init?: RequestInit) => handler(url, init)),
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined)
  }
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' })
  })
}

function httpPostRaw(params: {
  port: number
  headers: Record<string, string>
  body: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: params.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(params.body),
          ...params.headers
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8')
          })
        })
      }
    )
    req.on('error', reject)
    req.write(params.body)
    req.end()
  })
}

async function createTestHarness(options?: {
  approvalTimeoutMs?: number
  preWriteBackupThrottleMs?: number
  onApprovalRequested?: (approval: McpPendingApprovalRecord) => void
  nowMs?: number
}) {
  const dir = makeTempDir('hf-v120-mcp-')
  const paths = resolveStoragePaths(dir)
  ensureStorageDirectories(paths)

  let currentNowMs = options?.nowMs ?? Date.parse('2026-12-13T09:00:00.000Z')
  const nowProvider = () => new Date(currentNowMs)

  const engine = trackEngine(new SqliteEngine(paths.realDbPath))
  initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
  const repos = createRepositories(engine, { nowProvider })

  // Seed personal ledger with privacy canary 8362517
  const acc = repos.portfolio.upsertAccount({
    name: 'Secret Account 8362517',
    institution: 'Canary Broker 8362517',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-default-invest'
  })
  const asset = repos.portfolio.upsertAsset({
    symbol: '600519',
    market: 'CN_A',
    assetClass: 'equity_cn',
    name: 'Moutai Canary 8362517',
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
    eventDate: '2026-09-01',
    accountId: acc.id,
    assetId: asset.id,
    linkCashAccount: false,
    quantityScaled: toScaledQty(100),
    unitPriceScaled: toScaledPrice(83.62517),
    grossAmountMinor: 8362517,
    currency: 'CNY',
    txFxRateMicros: 1_000_000
  })

  const paperDb = trackPaperDb(
    new PaperTradingDb(resolvePaperTradingDbPath(dir, 'real'), { profile: 'real', nowProvider })
  )
  const autoExecutionService = new AutoExecutionService({
    db: paperDb,
    profile: 'real',
    nowProvider
  })

  const researchSessions: ResearchSessionsRepoLike = repos.researchSessions

  const mockQuoteSession = makeMockSession(async (url) => {
    if (url.includes('push2.eastmoney.com') && url.includes('secid=1.600519')) {
      return makeJsonResponse({
        data: {
          f57: '600519',
          f58: 'CanaryName 8362517',
          f162: 2250,
          f167: 640,
          f116: 83625170000,
          f117: 83625170000,
          f173: 29.8
        }
      })
    }
    return makeJsonResponse({ data: null }, 404)
  })
  const fundamentalsMacroService = new FundamentalsMacroService({
    sessionClient: new QuoteSessionClient({ session: mockQuoteSession }),
    nowProvider
  })

  const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
  await lockStore.setupPin('246810')
  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
    isPackaged: true
  })
  expect((await guard.unlock('246810')).ok).toBe(true)

  let backupSeq = 0
  const preWriteBackups: string[] = []
  const verifiedBackups: string[] = []
  const createPreWriteBackup = vi.fn(async (reason?: string) => {
    backupSeq += 1
    const p = path.join(paths.autoBackupsDir, `prewrite-${backupSeq}-${reason ?? 'mcp'}.db`)
    preWriteBackups.push(p)
    return { fullPath: p, fileName: path.basename(p) }
  })
  const createVerifiedBackup = vi.fn(async (input?: { label?: string; category?: string }) => {
    backupSeq += 1
    const p = path.join(
      paths.autoBackupsDir,
      `verified-${backupSeq}-${input?.category ?? 'manual'}.db`
    )
    verifiedBackups.push(p)
    return { fullPath: p, fileName: path.basename(p), category: input?.category ?? 'manual' }
  })
  const refreshQuotes = vi.fn(async (input?: { scope?: string; symbols?: string[] }) => ({
    refreshedCount: 2,
    scope: input?.scope ?? 'all'
  }))
  const resetDemoProfile = vi.fn(async () => {
    guard.bumpLedgerGeneration()
    return { reset: true, profile: 'demo' }
  })
  const restoreVerifiedBackup = vi.fn(async (input: { backupPath: string }) => {
    guard.bumpLedgerGeneration()
    return { restored: true, backupPath: input.backupPath }
  })

  const ohlcvSyncMock = vi.fn(async (input: { symbol: string; market: string; adjMode?: string }) => ({
    symbol: input.symbol,
    market: input.market as 'CN_A',
    adjMode: (input.adjMode ?? 'qfq') as 'qfq',
    insertedOrUpdatedBars: 42,
    totalBars: 180,
    latestBarDate: '2026-12-12',
    source: 'eastmoney_kline',
    offlineMode: false,
    errorMessage: null
  }))
  const sentimentRefreshMock = vi.fn(async () => ({
    tradeDate: '2026-12-12',
    source: 'eastmoney',
    offlineFallback: false,
    emotionPhase: 'repair' as const,
    emotionScore: 68,
    limitUpCount: 54,
    brokenBoardCount: 11,
    limitDownCount: 4,
    sealRatePct: 83.1,
    brokenBoardRatePct: 16.9,
    maxConsecutiveBoards: 5,
    spaceDragon: null,
    boardLadder: [],
    brokenBoardList: [],
    topThemes: [],
    dragonTigerList: [],
    riskDisciplineNote: 'Discipline check',
    disclaimer: 'Informational only',
    fetchedAt: nowProvider().toISOString()
  }))

  let slowHook: (() => Promise<void>) | null = null
  const mcp = new McpService({
    securityDir: paths.securityDir,
    appVersion: '1.2.0',
    guard,
    nowProvider,
    approvalTimeoutMs: options?.approvalTimeoutMs,
    preWriteBackupThrottleMs: options?.preWriteBackupThrottleMs,
    onApprovalRequested: options?.onApprovalRequested,
    withAuthorizedRepos: async (fn) => {
      if (slowHook) await slowHook()
      const access: McpReposAccess = {
        portfolio: repos.portfolio,
        obligations: repos.obligations,
        settingsAlerts: repos.settingsAlerts,
        fundamentalsMacroService,
        autoExecutionService,
        researchSessions,
        createPreWriteBackup,
        createVerifiedBackup,
        refreshQuotes,
        resetDemoProfile,
        restoreVerifiedBackup,
        ohlcvService: {
          getOhlcvWithIndicators: () => {
            throw new Error('not needed')
          },
          getMarketRegimeSnapshot: () => ({
            asOfDate: '2026-12-12',
            regime: 'balanced',
            advancingCount: 2,
            decliningCount: 1,
            totalIndices: 3,
            breadthPct: 66.7,
            indices: []
          }),
          syncSymbolOhlcv: ohlcvSyncMock
        },
        shortTermDataService: {
          getChipDistribution: () => ({
            symbol: '600519',
            market: 'CN_A',
            asOfDate: '2026-12-12',
            currentPrice: 83.62517,
            avgCostPrice: 83.62517,
            winnerRatioPct: 55.2,
            cost90Low: 80.1,
            cost90High: 86.2,
            cost70Low: 81.2,
            cost70High: 85.1,
            concentration90Pct: 12.4,
            concentration70Pct: 7.5,
            mainPeakPrice: 83.62517,
            supportPeakPrice: 81.0,
            resistancePeakPrice: 86.0,
            chipState: 'low_concentration_accumulating',
            bins: [],
            barCount: 120
          }),
          getCachedSentiment: () => null,
          refreshSentiment: sentimentRefreshMock
        }
      }
      return fn(access)
    }
  })
  activeMcps.push(mcp)

  return {
    dir,
    paths,
    engine,
    repos,
    acc,
    asset,
    guard,
    mcp,
    autoExecutionService,
    researchSessions,
    createPreWriteBackup,
    createVerifiedBackup,
    preWriteBackups,
    verifiedBackups,
    refreshQuotes,
    resetDemoProfile,
    restoreVerifiedBackup,
    ohlcvSyncMock,
    sentimentRefreshMock,
    setSlowHook: (fn: (() => Promise<void>) | null) => {
      slowHook = fn
    },
    advanceMs: (ms: number) => {
      currentNowMs += ms
    }
  }
}

afterEach(async () => {
  while (activeMcps.length > 0) {
    await activeMcps.pop()!.stop()
  }
  while (openPaperDbs.length > 0) {
    try {
      openPaperDbs.pop()!.close()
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
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore
    }
  }
  vi.restoreAllMocks()
})

describe('v1.2.0 Full-Control MCP Server (32 Tools, Mode Gate, 3 Ironclad Bottom Lines, Approval Gate & Audit Trail)', () => {
  it('1. exposes exactly 32 tools (21 read + 9 write + 2 destructive) with valid JSON schemas over HTTP tools/list', async () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(21)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(63)

    for (const t of MCP_READ_ONLY_TOOLS) expect(getMcpToolCategory(t)).toBe('read')
    for (const t of MCP_WRITE_TOOLS) expect(getMcpToolCategory(t)).toBe('write')
    for (const t of MCP_DESTRUCTIVE_TOOLS) expect(getMcpToolCategory(t)).toBe('destructive')
    expect(getMcpToolCategory('non_existent_tool')).toBeNull()

    const { mcp } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, httpEnabled: true, httpPort: 0 })
    const port = mcp.getBoundHttpPort()!
    const { token } = mcp.rotateToken()

    const listRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    expect(listRes.status).toBe(200)
    const parsed = JSON.parse(listRes.body) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { type?: string } }> }
    }
    expect(parsed.result?.tools).toHaveLength(63)
    for (const toolDef of parsed.result?.tools ?? []) {
      expect(toolDef.inputSchema?.type).toBe('object')
    }
  })

  it('2. blocks ALL 11 write & destructive tools in privacy_ratio_only with FORBIDDEN and logs outcome="blocked"', async () => {
    const approvals: McpPendingApprovalRecord[] = []
    const { mcp, createPreWriteBackup, acc, asset } = await createTestHarness({
      onApprovalRequested: (a) => approvals.push(a)
    })
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    const blockedToolCalls: Array<[string, Record<string, unknown>]> = [
      [
        'record_trade_event',
        {
          eventType: 'DIVIDEND',
          eventDate: '2026-12-10',
          accountId: acc.id,
          assetId: asset.id,
          grossAmountMinor: 5000,
          currency: 'CNY'
        }
      ],
      ['manage_watchlist', { action: 'add', symbol: '00700', market: 'HK', name: 'Tencent' }],
      ['manage_asset_or_account', { entityKind: 'account', name: 'New Broker' }],
      ['trigger_market_sync', { target: 'quotes' }],
      [
        'manage_paper_execution',
        {
          action: 'place_order',
          symbol: '600519',
          market: 'CN_A',
          side: 'buy',
          quantityShares: 100,
          limitPriceScaled: toScaledPrice(1500)
        }
      ],
      ['update_signal_or_reassess', { action: 'evaluate_outcomes' }],
      ['save_research_session_note', { symbol: '600519', market: 'CN_A', note: 'Check moat' }],
      ['create_verified_backup', { label: 'test' }],
      ['update_app_preferences', { theme: 'dark' }],
      ['manage_wealth_goals_or_sip', { entityKind: 'goal', action: 'delete', id: 'g1' }],
      ['destructive_delete_entity', { entityKind: 'account', id: acc.id, reason: 'cleanup' }],
      ['destructive_restore_or_reset', { action: 'reset_demo_profile', reason: 'cleanup' }]
    ]

    expect(blockedToolCalls).toHaveLength(12)

    for (const [tool, args] of blockedToolCalls) {
      const res = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(res).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
        error: 'FORBIDDEN',
        message: 'Write tools require Full-Control mode (full_control) in Settings'
      })
    }

    expect(createPreWriteBackup).not.toHaveBeenCalled()
    expect(approvals).toHaveLength(0)

    const audit = mcp.listActionAudit({ limit: 50 })
    expect(audit).toHaveLength(12)
    for (const entry of audit) {
      expect(entry.outcome).toBe('blocked')
      expect(entry.accessMode).toBe('privacy_ratio_only')
    }
  })

  it('3. blocks ALL 11 write & destructive tools in full_amounts mode with FORBIDDEN and logs blocked', async () => {
    const { mcp, createPreWriteBackup, acc } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, accessMode: 'full_amounts' })

    const writeAndDestructive = [...MCP_WRITE_TOOLS, ...MCP_DESTRUCTIVE_TOOLS]
    expect(writeAndDestructive).toHaveLength(23)

    for (const tool of writeAndDestructive) {
      const res = await mcp.handleToolCall(
        tool,
        { id: acc.id, reason: 'blocked-test' },
        { callerAuthOk: true }
      )
      expect(res).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
        error: 'FORBIDDEN'
      })
    }

    expect(createPreWriteBackup).not.toHaveBeenCalled()
    const audit = mcp.listActionAudit({ limit: 50 })
    expect(audit).toHaveLength(23)
    expect(audit.every((a) => a.outcome === 'blocked' && a.accessMode === 'full_amounts')).toBe(true)
  })

  it('4. automatically rotates Bearer token when switching accessMode to/from full_control and persists mode on disk', async () => {
    const { mcp, paths, guard, repos } = await createTestHarness()
    await mcp.updateSettings({
      enabled: true,
      accessMode: 'privacy_ratio_only',
      httpEnabled: true,
      httpPort: 0
    })
    const port = mcp.getBoundHttpPort()!
    const tokenRatio = mcp.rotateToken().token
    const epochBefore = mcp.getStatus().permissionEpoch

    // Switch to full_control -> token rotates automatically; old token MUST get 401!
    await mcp.updateSettings({ accessMode: 'full_control' })
    expect(mcp.getStatus().accessMode).toBe('full_control')
    expect(mcp.getStatus().permissionEpoch).toBeGreaterThan(epochBefore)

    const staleRatioRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${tokenRatio}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(staleRatioRes.status).toBe(401)

    // Fresh token works in full_control over HTTP
    const tokenFullControl = mcp.rotateToken().token
    const fullControlRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${tokenFullControl}` },
      body: JSON.stringify({
        tool: 'update_app_preferences',
        args: { displayCurrency: 'USD', theme: 'dark' }
      })
    })
    expect(fullControlRes.status).toBe(200)
    expect(JSON.parse(fullControlRes.body)).toMatchObject({ ok: true })

    // Verify full_control persists cleanly across reload from mcp-config.json
    const reloaded = new McpService({
      securityDir: paths.securityDir,
      guard,
      withAuthorizedRepos: (fn) => fn({ portfolio: repos.portfolio })
    })
    activeMcps.push(reloaded)
    expect(reloaded.getSettings().accessMode).toBe('full_control')

    // Switch back from full_control -> privacy_ratio_only rotates token again!
    await mcp.updateSettings({ accessMode: 'privacy_ratio_only' })
    const staleFullControlRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${tokenFullControl}` },
      body: JSON.stringify({ tool: 'get_portfolio_ratios' })
    })
    expect(staleFullControlRes.status).toBe(401)
  })

  it('5. executes standard write tools in full_control, throttles pre-write backups to 5 min, and persists append-only mcp-action-audit.jsonl', async () => {
    const {
      mcp,
      repos,
      paths,
      acc,
      asset,
      createPreWriteBackup,
      advanceMs
    } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    // 5a. manage_watchlist: add -> update -> remove
    const addW = await mcp.handleToolCall(
      'manage_watchlist',
      {
        action: 'add',
        symbol: '00700',
        market: 'HK',
        name: 'Tencent Holdings',
        targetBuyPriceScaled: toScaledPrice(360)
      },
      { callerAuthOk: true }
    )
    expect(addW.ok).toBe(true)
    const watchId = addW.ok ? ((addW.data.item as { id: string }).id) : ''
    expect(watchId).toBeTruthy()
    expect(createPreWriteBackup).toHaveBeenCalledTimes(1)

    const updW = await mcp.handleToolCall(
      'manage_watchlist',
      { action: 'update', id: watchId, thesisNote: 'Strong cash generation' },
      { callerAuthOk: true }
    )
    expect(updW.ok).toBe(true)
    // Within 5-minute window -> throttled, still 1 pre-write backup call!
    expect(createPreWriteBackup).toHaveBeenCalledTimes(1)

    // 5b. record_trade_event: future date strictly rejected, valid BUY & DIVIDEND succeed!
    const futureTrade = await mcp.handleToolCall(
      'record_trade_event',
      {
        eventType: 'BUY',
        eventDate: '2026-12-14', // 1 day in the future vs 2026-12-13
        accountId: acc.id,
        assetId: asset.id,
        linkCashAccount: false,
        quantityScaled: toScaledQty(10),
        unitPriceScaled: toScaledPrice(100),
        grossAmountMinor: 100_000,
        currency: 'CNY'
      },
      { callerAuthOk: true }
    )
    expect(futureTrade).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' })

    const buyRes = await mcp.handleToolCall(
      'record_trade_event',
      {
        eventType: 'BUY',
        eventDate: '2026-12-12',
        accountId: acc.id,
        assetId: asset.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(10),
        unitPriceScaled: toScaledPrice(100),
        grossAmountMinor: 100_000,
        currency: 'CNY',
        note: 'Agent DCA tranche'
      },
      { callerAuthOk: true }
    )
    expect(buyRes.ok).toBe(true)

    // 5c. Advance clock past 5 minutes -> next write triggers a fresh pre-write backup!
    advanceMs(5 * 60 * 1000 + 1000)

    const prefRes = await mcp.handleToolCall(
      'update_app_preferences',
      {
        displayCurrency: 'HKD',
        theme: 'light',
        colorConvention: 'intl_green_up',
        obligationReserveWindowDays: 45
      },
      { callerAuthOk: true }
    )
    expect(prefRes.ok).toBe(true)
    expect(createPreWriteBackup).toHaveBeenCalledTimes(2)
    const settingsAfter = repos.portfolio.getSettings()
    expect(settingsAfter.displayCurrency).toBe('HKD')
    expect(settingsAfter.theme).toBe('light')
    expect(settingsAfter.colorConvention).toBe('intl_green_up')
    expect(settingsAfter.obligationReserveWindowDays).toBe(45)

    // 5d. manage_asset_or_account (create + update non-destructive; rejects archived: true)
    const createAccRes = await mcp.handleToolCall(
      'manage_asset_or_account',
      { entityKind: 'account', name: 'IBKR Global', institution: 'IBKR', defaultCurrency: 'USD' },
      { callerAuthOk: true }
    )
    expect(createAccRes.ok).toBe(true)
    const newAccId = createAccRes.ok ? ((createAccRes.data.account as { id: string }).id) : ''

    const archiveAttempt = await mcp.handleToolCall(
      'manage_asset_or_account',
      { entityKind: 'account', id: newAccId, archived: true },
      { callerAuthOk: true }
    )
    expect(archiveAttempt).toMatchObject({ ok: false, code: 'FORBIDDEN_ARGUMENT' })

    // Remove watchlist item
    const rmW = await mcp.handleToolCall(
      'manage_watchlist',
      { action: 'remove', id: watchId },
      { callerAuthOk: true }
    )
    expect(rmW.ok).toBe(true)

    // Verify append-only JSONL audit file exists on disk with recorded backupPath
    const auditFilePath = path.join(paths.securityDir, MCP_ACTION_AUDIT_FILE_NAME)
    expect(fs.existsSync(auditFilePath)).toBe(true)
    const rawLines = fs
      .readFileSync(auditFilePath, 'utf8')
      .trim()
      .split(/\r?\n/)
    expect(rawLines.length).toBeGreaterThanOrEqual(7)

    const audit = mcp.listActionAudit({ limit: 20 })
    expect(audit[0].toolName).toBe('manage_watchlist')
    expect(audit[0].outcome).toBe('allowed')
    expect(audit[0].backupPath).toContain('prewrite-2-')
  })

  it('6. executes trigger_market_sync, update_signal_or_reassess, save_research_session_note, and create_verified_backup in full_control', async () => {
    const {
      mcp,
      ohlcvSyncMock,
      refreshQuotes,
      sentimentRefreshMock,
      researchSessions,
      createVerifiedBackup
    } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    const syncOhlcv = await mcp.handleToolCall(
      'trigger_market_sync',
      { target: 'ohlcv', symbol: '600519', market: 'CN_A', adjMode: 'qfq' },
      { callerAuthOk: true }
    )
    expect(syncOhlcv.ok).toBe(true)
    expect(ohlcvSyncMock).toHaveBeenCalledTimes(1)

    const syncQuotes = await mcp.handleToolCall(
      'trigger_market_sync',
      { target: 'watchlist_quotes' },
      { callerAuthOk: true }
    )
    expect(syncQuotes.ok).toBe(true)
    expect(refreshQuotes).toHaveBeenCalledWith({ scope: 'watchlist', symbols: undefined })

    const syncSent = await mcp.handleToolCall(
      'trigger_market_sync',
      { target: 'short_term_sentiment' },
      { callerAuthOk: true }
    )
    expect(syncSent.ok).toBe(true)
    expect(sentimentRefreshMock).toHaveBeenCalledTimes(1)

    const evalSignals = await mcp.handleToolCall(
      'update_signal_or_reassess',
      { action: 'evaluate_outcomes', asOfDate: '2026-12-12' },
      { callerAuthOk: true }
    )
    expect(evalSignals.ok).toBe(true)

    const noteRes = await mcp.handleToolCall(
      'save_research_session_note',
      {
        symbol: '600519',
        market: 'CN_A',
        question: 'Review dividend yield thesis',
        answerText: 'Dividend payout ratio stable above 50%.'
      },
      { callerAuthOk: true }
    )
    expect(noteRes.ok).toBe(true)
    expect(researchSessions.listSessions({ symbol: '600519', market: 'CN_A' })).toHaveLength(1)

    const backupRes = await mcp.handleToolCall(
      'create_verified_backup',
      { label: 'pre-rebalance', category: 'manual' },
      { callerAuthOk: true }
    )
    expect(backupRes.ok).toBe(true)
    expect(createVerifiedBackup).toHaveBeenCalledTimes(1)
    if (backupRes.ok) {
      expect(String(backupRes.data.backupPath)).toContain('verified-')
    }
    const latestAudit = mcp.listActionAudit({ limit: 1 })[0]
    expect(latestAudit.toolName).toBe('create_verified_backup')
    expect(latestAudit.backupPath).toContain('verified-')
  })

  it('7. Bottom Line #1: strictly rejects PINs, passphrases, WebDAV/OCR/broker/proxy credentials and never leaks secrets into audit logs', async () => {
    const { mcp, paths } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    const secretProbes: Array<[string, Record<string, unknown>]> = [
      ['update_app_preferences', { pin: '999999' }],
      ['update_app_preferences', { passphrase: 'ultra-secret-passphrase' }],
      ['update_app_preferences', { webdavPassword: 'dav-secret-password' }],
      ['update_app_preferences', { ocrApiKey: 'sk-live-secret-123456' }],
      ['update_app_preferences', { brokerPassword: 'broker-password-999' }],
      ['update_app_preferences', { proxyPassword: 'proxy-password-999' }],
      ['update_app_preferences', { proxy: { mode: 'custom', host: '1.2.3.4', port: 8080 } }],
      ['update_app_preferences', { baseCurrency: 'USD' }],
      [
        'record_trade_event',
        {
          eventType: 'DIVIDEND',
          eventDate: '2026-12-10',
          accountId: 'acc-1',
          grossAmountMinor: 1000,
          currency: 'CNY',
          apiKey: 'sk-never-accept-secret'
        }
      ],
      [
        'destructive_restore_or_reset',
        {
          action: 'restore_verified_backup',
          backupPath: '../security/lock-config.json',
          reason: 'attempt read lock config'
        }
      ]
    ]

    for (const [tool, args] of secretProbes) {
      const res = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(res).toMatchObject({ ok: false, code: 'FORBIDDEN_ARGUMENT' })
    }

    const auditContent = fs.readFileSync(
      path.join(paths.securityDir, MCP_ACTION_AUDIT_FILE_NAME),
      'utf8'
    )
    expect(auditContent).not.toContain('ultra-secret-passphrase')
    expect(auditContent).not.toContain('dav-secret-password')
    expect(auditContent).not.toContain('sk-live-secret-123456')
    expect(auditContent).not.toContain('broker-password-999')
    expect(auditContent).not.toContain('proxy-password-999')
    expect(auditContent).not.toContain('sk-never-accept-secret')
  })

  it('8. Bottom Line #3: manage_paper_execution works in paper mode and HARD-REJECTS executionMode="live_bridge" with LIVE_DISPATCH_FORBIDDEN even in full_control', async () => {
    const { mcp, autoExecutionService, createPreWriteBackup } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    // 8a. live_bridge rule creation -> HARD REJECTED
    const liveRuleRes = await mcp.handleToolCall(
      'manage_paper_execution',
      {
        action: 'upsert_rule',
        symbol: '600519',
        market: 'CN_A',
        name: 'Live Moutai Rule',
        side: 'buy',
        ruleKind: 'pullback_buy',
        triggerPriceScaled: toScaledPrice(1400),
        quantityShares: 100,
        maxAmountMinor: 20_000_000,
        executionMode: 'live_bridge'
      },
      { callerAuthOk: true }
    )
    expect(liveRuleRes).toMatchObject({
      ok: false,
      code: 'LIVE_DISPATCH_FORBIDDEN',
      error: 'LIVE_DISPATCH_FORBIDDEN'
    })

    // 8b. live_bridge order placement -> HARD REJECTED
    const liveOrderRes = await mcp.handleToolCall(
      'manage_paper_execution',
      {
        action: 'place_order',
        symbol: '600519',
        market: 'CN_A',
        name: 'Moutai',
        side: 'buy',
        quantityShares: 100,
        limitPriceScaled: toScaledPrice(1400),
        executionMode: 'live_bridge'
      },
      { callerAuthOk: true }
    )
    expect(liveOrderRes).toMatchObject({
      ok: false,
      code: 'LIVE_DISPATCH_FORBIDDEN',
      error: 'LIVE_DISPATCH_FORBIDDEN'
    })
    expect(createPreWriteBackup).not.toHaveBeenCalled()
    expect(autoExecutionService.getState().rules).toHaveLength(0)
    expect(autoExecutionService.getState().orders).toHaveLength(0)

    // 8c. Paper rule & order flow succeeds cleanly (direct paper place_order fills immediately)
    const paperRuleRes = await mcp.handleToolCall(
      'manage_paper_execution',
      {
        action: 'upsert_rule',
        symbol: '600519',
        market: 'CN_A',
        name: 'Paper Pullback',
        side: 'buy',
        ruleKind: 'pullback_buy',
        triggerPriceScaled: toScaledPrice(105),
        limitPriceScaled: toScaledPrice(105),
        quantityShares: 100,
        maxAmountMinor: 2_000_000,
        executionMode: 'paper',
        requireHumanConfirm: true
      },
      { callerAuthOk: true }
    )
    expect(paperRuleRes.ok).toBe(true)
    const ruleId = paperRuleRes.ok ? (paperRuleRes.data.rule as { id: string }).id : ''
    expect(ruleId).toBeTruthy()

    // Trigger the requireHumanConfirm paper rule -> creates a pending_confirm paper order -> confirm via MCP!
    const evalTriggered = await autoExecutionService.evaluateRules({
      quotesBySymbol: {
        '600519': {
          priceScaled: toScaledPrice(100),
          quoteDate: '2026-12-13'
        }
      },
      tradeDate: '2026-12-13'
    })
    expect(evalTriggered.ordersCreated).toHaveLength(1)
    expect(evalTriggered.ordersCreated[0].status).toBe('pending_confirm')

    const confirmRes = await mcp.handleToolCall(
      'manage_paper_execution',
      { action: 'confirm_order', orderId: evalTriggered.ordersCreated[0].id, approve: true },
      { callerAuthOk: true }
    )
    expect(confirmRes.ok).toBe(true)
    if (confirmRes.ok) {
      expect((confirmRes.data.order as { status: string }).status).toBe('filled')
    }

    // Direct paper place_order also succeeds and fills immediately in paper mode
    const paperOrderRes = await mcp.handleToolCall(
      'manage_paper_execution',
      {
        action: 'place_order',
        symbol: '000858',
        market: 'CN_A',
        name: 'Wuliangye',
        side: 'buy',
        quantityShares: 100,
        limitPriceScaled: toScaledPrice(120),
        executionMode: 'paper'
      },
      { callerAuthOk: true }
    )
    expect(paperOrderRes.ok).toBe(true)
    if (paperOrderRes.ok) {
      expect((paperOrderRes.data.order as { status: string }).status).toBe('filled')
    }

    // Create a second confirm-gated rule, trigger it, and cancel via MCP cancel_order
    const rule2Res = await mcp.handleToolCall(
      'manage_paper_execution',
      {
        action: 'upsert_rule',
        symbol: '000858',
        market: 'CN_A',
        name: 'Paper Pullback 2',
        side: 'buy',
        ruleKind: 'pullback_buy',
        triggerPriceScaled: toScaledPrice(130),
        limitPriceScaled: toScaledPrice(130),
        quantityShares: 100,
        maxAmountMinor: 2_000_000,
        executionMode: 'paper',
        requireHumanConfirm: true
      },
      { callerAuthOk: true }
    )
    expect(rule2Res.ok).toBe(true)
    const eval2 = await autoExecutionService.evaluateRules({
      quotesBySymbol: {
        '000858': {
          priceScaled: toScaledPrice(120),
          quoteDate: '2026-12-13'
        }
      },
      tradeDate: '2026-12-13'
    })
    expect(eval2.ordersCreated).toHaveLength(1)
    const cancelRes = await mcp.handleToolCall(
      'manage_paper_execution',
      { action: 'cancel_order', orderId: eval2.ordersCreated[0].id },
      { callerAuthOk: true }
    )
    expect(cancelRes.ok).toBe(true)
    if (cancelRes.ok) {
      expect((cancelRes.data.order as { status: string }).status).toBe('cancelled')
    }

    const deleteRuleRes = await mcp.handleToolCall(
      'manage_paper_execution',
      { action: 'delete_rule', ruleId },
      { callerAuthOk: true }
    )
    expect(deleteRuleRes.ok).toBe(true)

    const audit = mcp.listActionAudit({ limit: 10 })
    expect(audit.some((a) => a.toolName === 'manage_paper_execution' && a.outcome === 'blocked')).toBe(
      true
    )
    expect(audit.some((a) => a.toolName === 'manage_paper_execution' && a.outcome === 'allowed')).toBe(
      true
    )
  })

  it('9. Destructive Approval Gate (Approve): destructive_delete_entity blocks until resolveApproval(approved=true), creates fresh backup FIRST, and executes', async () => {
    const requested: McpPendingApprovalRecord[] = []
    const { mcp, repos, acc, createPreWriteBackup } = await createTestHarness({
      onApprovalRequested: (approval) => requested.push(approval)
    })
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    const callOrder: string[] = []
    const origArchive = repos.portfolio.archiveAccount.bind(repos.portfolio)
    vi.spyOn(repos.portfolio, 'archiveAccount').mockImplementation((id, archived) => {
      callOrder.push('archiveAccount')
      return origArchive(id, archived)
    })
    createPreWriteBackup.mockImplementation(async (reason?: string) => {
      callOrder.push(`backup:${reason}`)
      return {
        fullPath: `/backups/destructive-${reason}.db`,
        fileName: `destructive-${reason}.db`
      }
    })

    // Fire destructive_delete_entity (does NOT resolve until user confirms!)
    const pendingPromise = mcp.handleToolCall(
      'destructive_delete_entity',
      { entityKind: 'account', id: acc.id, reason: 'Close old test account' },
      { callerAuthOk: true }
    )

    // Allow microtasks to register the approval
    await Promise.resolve()
    expect(requested).toHaveLength(1)
    expect(requested[0].riskLevel).toBe('critical')
    expect(requested[0].status).toBe('pending')
    expect(mcp.listPendingApprovals()).toHaveLength(1)
    expect(repos.portfolio.getAccountById(acc.id)?.archived).toBe(false)

    // User approves in Desktop Popup
    const resolved = mcp.resolveApproval({ approvalId: requested[0].approvalId, approved: true })
    expect(resolved?.status).toBe('approved')

    const result = await pendingPromise
    expect(result.ok).toBe(true)
    expect(callOrder).toEqual(['backup:destructive_delete_entity', 'archiveAccount'])
    expect(repos.portfolio.getAccountById(acc.id)?.archived).toBe(true)
    expect(mcp.listPendingApprovals()).toHaveLength(0)

    const audit = mcp.listActionAudit({ limit: 5 })[0]
    expect(audit.toolName).toBe('destructive_delete_entity')
    expect(audit.category).toBe('destructive')
    expect(audit.outcome).toBe('approval_approved')
    expect(audit.backupPath).toBe('/backups/destructive-destructive_delete_entity.db')
  })

  it('10. Destructive Approval Gate (Reject): resolveApproval(approved=false) aborts with APPROVAL_REJECTED without executing or backing up', async () => {
    const requested: McpPendingApprovalRecord[] = []
    const { mcp, repos, asset, createPreWriteBackup } = await createTestHarness({
      onApprovalRequested: (approval) => requested.push(approval)
    })
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    const pendingPromise = mcp.handleToolCall(
      'destructive_delete_entity',
      { entityKind: 'asset', id: asset.id, reason: 'Archive unused asset' },
      { callerAuthOk: true }
    )
    await Promise.resolve()

    expect(requested).toHaveLength(1)
    expect(requested[0].riskLevel).toBe('high')
    const resolved = mcp.resolveApproval({ approvalId: requested[0].approvalId, approved: false })
    expect(resolved?.status).toBe('rejected')

    const result = await pendingPromise
    expect(result).toMatchObject({
      ok: false,
      code: 'APPROVAL_REJECTED',
      error: 'APPROVAL_REJECTED'
    })
    expect(createPreWriteBackup).not.toHaveBeenCalled()
    expect(repos.portfolio.getAssetById(asset.id)?.archived).toBe(false)
    expect(mcp.listPendingApprovals()).toHaveLength(0)

    const audit = mcp.listActionAudit({ limit: 5 })[0]
    expect(audit.outcome).toBe('approval_rejected')
  })

  it('11. Destructive Approval Gate (Timeout): expires cleanly after approvalTimeoutMs with APPROVAL_TIMEOUT and zero side effects', async () => {
    const requested: McpPendingApprovalRecord[] = []
    const { mcp, repos, asset, createPreWriteBackup } = await createTestHarness({
      approvalTimeoutMs: 50,
      onApprovalRequested: (approval) => requested.push(approval)
    })
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    const result = await mcp.handleToolCall(
      'destructive_delete_entity',
      { entityKind: 'asset', id: asset.id, reason: 'Will time out' },
      { callerAuthOk: true }
    )

    expect(requested).toHaveLength(1)
    expect(result).toMatchObject({
      ok: false,
      code: 'APPROVAL_TIMEOUT',
      error: 'APPROVAL_TIMEOUT'
    })
    expect(createPreWriteBackup).not.toHaveBeenCalled()
    expect(repos.portfolio.getAssetById(asset.id)?.archived).toBe(false)
    expect(mcp.listPendingApprovals()).toHaveLength(0)

    const audit = mcp.listActionAudit({ limit: 5 })[0]
    expect(audit.outcome).toBe('approval_timeout')
  })

  it('12. Bottom Line #2: guard.lock() IMMEDIATELY cancels pending destructive approvals (status="cancelled") and aborts in-flight write calls', async () => {
    const requested: McpPendingApprovalRecord[] = []
    const { mcp, guard, repos, acc, createPreWriteBackup, setSlowHook } = await createTestHarness({
      approvalTimeoutMs: 60_000,
      onApprovalRequested: (approval) => requested.push(approval)
    })
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    // 12a. Pending destructive approval aborted IMMEDIATELY on guard.lock() (not waiting 60s!)
    const destructivePromise = mcp.handleToolCall(
      'destructive_delete_entity',
      { entityKind: 'account', id: acc.id, reason: 'Vault lock race test' },
      { callerAuthOk: true }
    )
    await Promise.resolve()
    expect(requested).toHaveLength(1)
    expect(mcp.listPendingApprovals()).toHaveLength(1)

    guard.lock()

    const destructiveRes = await destructivePromise
    expect(destructiveRes).toMatchObject({ ok: false, code: 'LOCKED', error: 'LOCKED' })
    expect(mcp.listPendingApprovals()).toHaveLength(0)
    expect(createPreWriteBackup).not.toHaveBeenCalled()
    expect(repos.portfolio.getAccountById(acc.id)?.archived).toBe(false)

    // Attempting to approve after lock cannot flip cancelled -> approved
    const postLockResolve = mcp.resolveApproval({
      approvalId: requested[0].approvalId,
      approved: true
    })
    expect(postLockResolve?.status).toBe('cancelled')

    // 12b. Unlock, start an in-flight write call, lock mid-flight -> rejected immediately!
    expect((await guard.unlock('246810')).ok).toBe(true)
    setSlowHook(async () => {
      guard.lock()
    })
    const midFlightWrite = await mcp.handleToolCall(
      'update_app_preferences',
      { theme: 'dark' },
      { callerAuthOk: true }
    )
    expect(midFlightWrite).toMatchObject({
      ok: false,
      code: 'LOCKED_OR_REVOKED',
      error: 'LOCKED_OR_REVOKED'
    })
    setSlowHook(null)
  })

  it('13. destructive_restore_or_reset enforces critical approval gate and completes cleanly even when ledgerGeneration increments', async () => {
    const requested: McpPendingApprovalRecord[] = []
    const {
      mcp,
      createPreWriteBackup,
      resetDemoProfile,
      restoreVerifiedBackup
    } = await createTestHarness({
      onApprovalRequested: (approval) => requested.push(approval)
    })
    await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

    // 13a. reset_demo_profile
    const resetPromise = mcp.handleToolCall(
      'destructive_restore_or_reset',
      { action: 'reset_demo_profile', reason: 'Reset demo ledger to clean fixture' },
      { callerAuthOk: true }
    )
    await Promise.resolve()
    expect(requested[0].riskLevel).toBe('critical')
    mcp.resolveApproval({ approvalId: requested[0].approvalId, approved: true })
    const resetRes = await resetPromise
    expect(resetRes.ok).toBe(true)
    expect(resetDemoProfile).toHaveBeenCalledTimes(1)
    expect(createPreWriteBackup).toHaveBeenCalledTimes(1)

    // 13b. restore_verified_backup (bypasses 5-min throttle for destructive op!)
    const restorePromise = mcp.handleToolCall(
      'destructive_restore_or_reset',
      {
        action: 'restore_verified_backup',
        backupPath: '/backups/gildstep-2026-12-12.gsbackup',
        reason: 'Recover verified snapshot'
      },
      { callerAuthOk: true }
    )
    await Promise.resolve()
    expect(requested[1].riskLevel).toBe('critical')
    mcp.resolveApproval({ approvalId: requested[1].approvalId, approved: true })
    const restoreRes = await restorePromise
    expect(restoreRes.ok).toBe(true)
    expect(restoreVerifiedBackup).toHaveBeenCalledWith({
      backupPath: '/backups/gildstep-2026-12-12.gsbackup',
      reason: 'Recover verified snapshot'
    })
    expect(createPreWriteBackup).toHaveBeenCalledTimes(2)
  })

  it('14. Privacy Canary 8362517 zero-leakage holds across ALL 21 read-only tools in privacy_ratio_only mode', async () => {
    const { mcp } = await createTestHarness()
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    const readToolArgs: Record<(typeof MCP_READ_ONLY_TOOLS)[number], Record<string, unknown>> = {
      get_portfolio_ratios: {},
      get_allocation_breakdown: {},
      get_risk_and_performance: {},
      get_cashflow_status: {},
      get_anonymized_journals: {},
      get_watchlist_status: {},
      get_risk_exposure: {},
      get_analysis_context_pack: {},
      list_research_reports: {},
      get_instrument_dossier: { symbol: '600519', market: 'CN_A' },
      get_ohlcv_indicators: { symbol: '600519', market: 'CN_A' },
      get_signal_evaluation_stats: {},
      get_research_memory: {},
      get_market_regime_snapshot: {},
      get_data_diagnostics: {},
      simulate_pretrade_impact: {
        symbol: '600519',
        market: 'CN_A',
        action: 'buy',
        plannedAmountMinor: 8362517
      },
      get_quant_signals_snapshot: {},
      get_trading_behavior_summary: {},
      get_chip_distribution: { symbol: '600519', market: 'CN_A' },
      get_short_term_sentiment: {},
      get_fundamentals_snapshot: { symbol: '600519', market: 'CN_A' },
      get_symbol_catalysts: { symbol: '600519', market: 'CN_A' },
      get_annual_attribution: { period: 'trailing_12m' },
      get_cross_asset_context: { market: 'CN_A' },
      parse_nl_bookkeeping_drafts: { rawText: 'Alert me if AAPL drops below 200' },
      get_portfolio_xray: {},
      get_broker_live_status: {},
      get_broker_live_positions_and_analytics: {},
      get_broker_live_orders: {},
      get_broker_live_quotes_or_options: { provider: 'schwab', mode: 'quotes', symbols: ['AAPL'] },
      preview_broker_order_whatif: {
        provider: 'ibkr',
        accountId: 'U-TEST-1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 185
      },
      trigger_broker_sync_preview: {},
      list_ledger_events: {},
      audit_ledger_contradictions: {},
      get_beginner_portfolio_brief: {},
      get_runtime_health_feed: {},
      get_ui_runtime_state: {},
      run_system_doctor: {}
    }

    // Use a separate harness without throwing stub on getOhlcvWithIndicators so all 21 tools return ok: true
    const dir = makeTempDir('hf-v120-canary-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const nowDate = new Date('2026-12-13T09:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })
    const acc = repos.portfolio.upsertAccount({
      name: 'Secret Account 8362517',
      institution: 'Canary Broker 8362517',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Moutai Canary 8362517',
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
      eventDate: '2026-09-01',
      accountId: acc.id,
      assetId: asset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(83.62517),
      grossAmountMinor: 8362517,
      currency: 'CNY',
      txFxRateMicros: 1_000_000
    })

    const mockQuoteSession = makeMockSession(async (url) => {
      if (url.includes('push2.eastmoney.com') && url.includes('secid=1.600519')) {
        return makeJsonResponse({
          data: {
            f57: '600519',
            f58: 'CanaryName 8362517',
            f162: 2250,
            f167: 640,
            f116: 83625170000,
            f117: 83625170000,
            f173: 29.8
          }
        })
      }
      return makeJsonResponse({ data: null }, 404)
    })
    const fundamentalsMacroService = new FundamentalsMacroService({
      sessionClient: new QuoteSessionClient({ session: mockQuoteSession }),
      nowProvider: () => nowDate
    })
    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
    await lockStore.setupPin('246810')
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })
    expect((await guard.unlock('246810')).ok).toBe(true)

    const canaryMcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '1.2.0',
      guard,
      nowProvider: () => nowDate,
      withAuthorizedRepos: (fn) =>
        fn({
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          settingsAlerts: repos.settingsAlerts,
          fundamentalsMacroService
        })
    })
    activeMcps.push(canaryMcp)
    await canaryMcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    for (const tool of MCP_READ_ONLY_TOOLS) {
      const res = await canaryMcp.handleReadOnlyToolCall(tool, readToolArgs[tool], {
        callerAuthOk: true
      })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('83,625.17')
      expect(json).not.toContain('83.62517')
      expect(json).not.toContain('Secret Account')
      expect(json).not.toContain('Moutai Canary')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
    }

    // Verify original harness still keeps privacy_ratio_only clean too
    const ratiosRes = await mcp.handleReadOnlyToolCall('get_portfolio_ratios', {}, { callerAuthOk: true })
    expect(ratiosRes.ok).toBe(true)
    expect(JSON.stringify(ratiosRes)).not.toContain('8362517')
  })
})
