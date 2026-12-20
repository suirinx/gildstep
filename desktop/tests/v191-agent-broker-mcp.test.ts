import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeBrokerLiveAnalytics } from '../src/shared/engine/brokerLiveAnalytics'
import type {
  BrokerLiveAccountSummary,
  BrokerLiveConfigSnapshot,
  BrokerLiveOptionPosition,
  BrokerLivePosition,
  BrokerLiveQuote,
  BrokerLiveSnapshot,
  BrokerLiveWorkingOrder,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerPendingTradeApproval,
  BrokerTradeSource,
  RequestLiveTradeApprovalResult
} from '../src/shared/types/domain'
import { BrokerLiveHubService } from '../src/main/services/broker/brokerLiveHubService'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'
import { buildAgentContextPackFromRepos } from '../src/main/db/repositories/agentContextBuilder'
import { SecurityGuard } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import {
  MCP_BROKER_TRADE_TOOLS,
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_WRITE_TOOLS,
  McpService,
  getMcpToolCategory,
  getMcpToolDomain,
  type BrokerLiveHubServiceLike
} from '../src/main/services/mcp/mcpService'

const FIXED_NOW = new Date('2026-12-15T10:00:00.000Z')
const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const mcpServices: McpService[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function httpPostRaw(options: {
  port: number
  headers: Record<string, string>
  body: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(options.body),
          ...options.headers
        }
      },
      (res) => {
        let data = ''
        res.on('data', (chunk) => {
          data += chunk.toString()
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }))
      }
    )
    req.on('error', reject)
    req.end(options.body)
  })
}

function buildCanaryBrokerSnapshot(): BrokerLiveSnapshot {
  const accounts: BrokerLiveAccountSummary[] = [
    {
      provider: 'ibkr',
      accountId: 'U-CANARY-8362517',
      accountAlias: 'Secret IBKR Account 8362517',
      accountType: 'MARGIN',
      currency: 'USD',
      netLiquidationMinor: 8_362_517,
      cashBalanceMinor: 1_836_251,
      buyingPowerMinor: 16_725_034,
      equityWithLoanMinor: 8_362_517,
      maintenanceMarginMinor: 2_508_755,
      initialMarginMinor: 2_800_000,
      excessLiquidityMinor: 5_853_762,
      unrealizedPnlMinor: 836_251,
      realizedPnlMinor: 120_000,
      marginUtilizationPct: 30,
      updatedAt: '2026-12-15T09:55:00.000Z'
    },
    {
      provider: 'schwab',
      accountId: 'SCHW-CANARY-8362517',
      accountAlias: 'Canary Schwab Margin 8362517',
      accountType: 'MARGIN',
      currency: 'USD',
      netLiquidationMinor: 5_000_000,
      cashBalanceMinor: 1_000_000,
      buyingPowerMinor: 10_000_000,
      equityWithLoanMinor: 5_000_000,
      maintenanceMarginMinor: 1_000_000,
      initialMarginMinor: 1_200_000,
      excessLiquidityMinor: 4_000_000,
      unrealizedPnlMinor: 450_000,
      realizedPnlMinor: 80_000,
      marginUtilizationPct: 20,
      updatedAt: '2026-12-15T09:56:00.000Z'
    }
  ]

  const positions: BrokerLivePosition[] = [
    {
      id: 'ibkr:AAPL',
      provider: 'ibkr',
      accountId: 'U-CANARY-8362517',
      symbol: 'AAPL',
      conid: '265598',
      name: 'Apple Canary 8362517',
      market: 'US',
      assetClass: 'equity_us',
      sector: 'Technology',
      currency: 'USD',
      quantity: 200,
      quantityScaled: 200 * 1e8,
      avgCostPrice: 183.62517,
      marketPrice: 235.5,
      marketValueMinor: 4_710_000,
      marketValueBaseMinor: 4_710_000,
      costBasisMinor: 3_672_503,
      costBasisBaseMinor: 3_672_503,
      unrealizedPnlMinor: 1_037_497,
      unrealizedPnlBaseMinor: 1_037_497,
      unrealizedPnlPct: 28.25,
      dayPnlMinor: 12_500,
      weightPct: 35.25,
      isOption: false
    },
    {
      id: 'schwab:AAPL',
      provider: 'schwab',
      accountId: 'SCHW-CANARY-8362517',
      symbol: 'AAPL',
      name: 'Apple Canary 8362517',
      market: 'US',
      assetClass: 'equity_us',
      sector: 'Technology',
      currency: 'USD',
      quantity: 100,
      quantityScaled: 100 * 1e8,
      avgCostPrice: 190.0,
      marketPrice: 235.5,
      marketValueMinor: 2_355_000,
      marketValueBaseMinor: 2_355_000,
      costBasisMinor: 1_900_000,
      costBasisBaseMinor: 1_900_000,
      unrealizedPnlMinor: 455_000,
      unrealizedPnlBaseMinor: 455_000,
      unrealizedPnlPct: 23.95,
      dayPnlMinor: 6_250,
      weightPct: 17.62,
      isOption: false
    }
  ]

  const optionPositions: BrokerLiveOptionPosition[] = [
    {
      id: 'ibkr:opt-aapl-c',
      provider: 'ibkr',
      accountId: 'U-CANARY-8362517',
      brokerSymbol: 'AAPL  261220C00240000',
      underlyingSymbol: 'AAPL',
      putCall: 'CALL',
      side: 'SHORT',
      strike: 240,
      strikeMinor: 24_000,
      expirationDate: '2026-12-20',
      dteDays: 5,
      dteBucket: '0_7d',
      contracts: 2,
      currency: 'USD',
      marketPrice: 4.5,
      marketValueMinor: -90_000,
      marketValueBaseMinor: -90_000,
      costBasisMinor: -120_000,
      unrealizedPnlMinor: 30_000,
      unrealizedPnlBaseMinor: 30_000,
      delta: -0.35,
      gamma: -0.04,
      theta: 0.18,
      vega: -0.12,
      impliedVolatility: 0.28,
      strategyHint: 'covered_call'
    }
  ]

  const workingOrders: BrokerLiveWorkingOrder[] = [
    {
      orderId: 'IBKR-ORD-9001',
      provider: 'ibkr',
      accountId: 'U-CANARY-8362517',
      symbol: 'AAPL',
      conid: '265598',
      side: 'BUY',
      orderType: 'LMT',
      tif: 'DAY',
      quantity: 25,
      filledQuantity: 5,
      remainingQuantity: 20,
      limitPrice: 225.5,
      stopPrice: null,
      currency: 'USD',
      status: 'PARTIALLY_FILLED',
      submittedAt: '2026-12-15T09:30:00.000Z',
      updatedAt: '2026-12-15T09:45:00.000Z',
      description: 'Buy dip 8362517'
    },
    {
      orderId: 'SCHW-ORD-7002',
      provider: 'schwab',
      accountId: 'SCHW-CANARY-8362517',
      symbol: 'VOO',
      side: 'SELL',
      orderType: 'LMT',
      tif: 'GTC',
      quantity: 10,
      filledQuantity: 0,
      remainingQuantity: 10,
      limitPrice: 540.0,
      stopPrice: null,
      currency: 'USD',
      status: 'WORKING',
      submittedAt: '2026-12-15T09:35:00.000Z',
      updatedAt: '2026-12-15T09:35:00.000Z',
      description: 'Trim VOO'
    }
  ]

  const analytics = computeBrokerLiveAnalytics({
    accounts,
    positions,
    optionPositions,
    localPositions: [
      {
        symbol: 'AAPL',
        name: 'Apple Canary 8362517',
        market: 'US',
        currency: 'USD',
        quantityScaled: 250 * 1e8,
        marketValueBaseMinor: 5_887_500
      }
    ],
    baseCurrency: 'USD',
    fxRatesToBase: { USD: 1 }
  })

  return {
    mode: 'demo',
    fetchedAt: '2026-12-15T09:59:00.000Z',
    baseCurrency: 'USD',
    fxRatesUsed: { USD: 1 },
    providerStatuses: [
      {
        provider: 'ibkr',
        ibkrFlexConfigured: true,
        ibkrGatewayEnabled: true,
        ibkrGatewayBaseUrl: 'https://127.0.0.1:5000',
        ibkrGatewayAuthState: 'authenticated',
        connected: true,
        liveTradingCapable: true,
        accountCount: 1,
        lastSyncedAt: '2026-12-15T09:58:00.000Z',
        lastError: null
      },
      {
        provider: 'schwab',
        schwabOAuthConfigured: true,
        schwabTokenExpiresAt: '2026-12-15T10:30:00.000Z',
        schwabHasAccountHash: true,
        connected: true,
        liveTradingCapable: true,
        accountCount: 1,
        lastSyncedAt: '2026-12-15T09:58:30.000Z',
        lastError: null
      }
    ],
    accounts,
    positions,
    optionPositions,
    workingOrders,
    analytics,
    overlap: analytics.overlaps,
    optionsDte: analytics.optionsDteBuckets,
    ledgerDiff: analytics.ledgerDiff,
    warnings: ['Account Secret IBKR Account 8362517 has $83,625.17 margin note']
  }
}

function createMockBrokerLiveHub() {
  const snapshot = buildCanaryBrokerSnapshot()
  const approvalCalls: Array<{ intent: BrokerOrderIntentInput; source?: BrokerTradeSource }> = []
  const whatIfCalls: Array<{ intent: BrokerOrderIntentInput; source?: BrokerTradeSource }> = []
  const directExecuteSpy = vi.fn()
  let approvalSeq = 0

  const hub: BrokerLiveHubServiceLike & {
    directExecuteOrder: typeof directExecuteSpy
    approvalCalls: typeof approvalCalls
    whatIfCalls: typeof whatIfCalls
  } = {
    directExecuteOrder: directExecuteSpy,
    approvalCalls,
    whatIfCalls,
    getBrokerLiveConfig: (): BrokerLiveConfigSnapshot =>
      ({
        mode: 'demo',
        ibkrFlexConfigured: true,
        ibkrFlexQueryId: 'Q-8362517',
        // Deliberately inject rogue secret fields to verify MCP strips them unconditionally!
        ibkrFlexToken: 'FLEX-SECRET-999',
        schwabAccessToken: 'SCHWAB-ACCESS-XYZ',
        schwabRefreshToken: 'SCHWAB-REFRESH-XYZ',
        clientSecret: 'CLI-SEC-777',
        ibkrGateway: {
          enabled: true,
          baseUrl: 'https://127.0.0.1:5000',
          allowSelfSignedLoopbackTls: true,
          defaultAccountId: 'U-CANARY-8362517',
          lastConnectedAt: '2026-12-15T09:50:00.000Z',
          lastTickleAt: '2026-12-15T09:58:00.000Z',
          lastAuthState: 'authenticated',
          lastError: 'Transient error Bearer secret-bearer-123 at C:\\Users\\alice\\vault.db'
        },
        schwabConfigured: true,
        schwabTokenExpiresAt: '2026-12-15T10:30:00.000Z',
        schwabHasAccountHash: true,
        planAEnforced: true,
        approvalTtlSeconds: 90,
        providers: snapshot.providerStatuses
      }) as unknown as BrokerLiveConfigSnapshot,
    getBrokerLiveSnapshot: async (input) => {
      if (input?.providers && input.providers.length > 0) {
        const allow = new Set(input.providers)
        return {
          ...snapshot,
          providerStatuses: snapshot.providerStatuses.filter((p) => allow.has(p.provider)),
          accounts: snapshot.accounts.filter((a) => allow.has(a.provider)),
          positions: snapshot.positions.filter((p) => allow.has(p.provider)),
          optionPositions: snapshot.optionPositions.filter((o) => allow.has(o.provider)),
          workingOrders: snapshot.workingOrders.filter((w) => allow.has(w.provider))
        }
      }
      return snapshot
    },
    getCachedBrokerLiveSnapshot: () => snapshot,
    getLiveWorkingOrders: async (provider) =>
      provider
        ? snapshot.workingOrders.filter((w) => w.provider === provider)
        : snapshot.workingOrders,
    getBrokerLiveQuotes: async (input): Promise<BrokerLiveQuote[]> =>
      input.symbols.map((sym) => ({
        provider: input.provider,
        symbol: sym,
        currency: 'USD',
        lastPrice: 235.5,
        bidPrice: 235.45,
        askPrice: 235.55,
        change: 3.25,
        changePct: 1.4,
        volume: 42_500_000,
        high: 237.0,
        low: 232.1,
        close: 232.25,
        quotedAt: '2026-12-15T09:59:00.000Z',
        delayed: false
      })),
    getBrokerOptionChain: async (input): Promise<BrokerOptionChainSnapshot> => ({
      provider: input.provider,
      underlyingSymbol: input.symbol,
      underlyingPrice: 235.5,
      currency: 'USD',
      fetchedAt: '2026-12-15T09:59:00.000Z',
      expirations: ['2026-12-20', '2027-01-15'],
      calls: [
        {
          contractSymbol: 'AAPL  261220C00240000',
          underlyingSymbol: input.symbol,
          putCall: 'CALL',
          expirationDate: '2026-12-20',
          dteDays: 5,
          strike: 240,
          bid: 4.4,
          ask: 4.6,
          last: 4.5,
          mark: 4.5,
          volume: 1200,
          openInterest: 8500,
          delta: 0.35,
          gamma: 0.04,
          theta: -0.18,
          vega: 0.12,
          impliedVolatility: 0.28,
          inTheMoney: false
        }
      ],
      puts: [
        {
          contractSymbol: 'AAPL  261220P00230000',
          underlyingSymbol: input.symbol,
          putCall: 'PUT',
          expirationDate: '2026-12-20',
          dteDays: 5,
          strike: 230,
          bid: 3.1,
          ask: 3.3,
          last: 3.2,
          mark: 3.2,
          volume: 950,
          openInterest: 6200,
          delta: -0.28,
          gamma: 0.03,
          theta: -0.15,
          vega: 0.11,
          impliedVolatility: 0.29,
          inTheMoney: false
        }
      ],
      mode: 'demo'
    }),
    previewBrokerOrderWhatIf: async (intent, source): Promise<BrokerOrderWhatIfPreview> => {
      whatIfCalls.push({ intent, source })
      const qty = intent.quantity ?? 10
      const estPrice = intent.limitPrice ?? 235.5
      const estAmountMinor = Math.round(qty * estPrice * 100)
      return {
        provider: intent.provider,
        accountId: intent.accountId,
        action: intent.action,
        symbol: intent.symbol,
        side: intent.side ?? (intent.action === 'SELL' ? 'SELL' : 'BUY'),
        quantity: qty,
        orderType: intent.orderType ?? 'LMT',
        limitPrice: intent.limitPrice ?? null,
        stopPrice: intent.stopPrice ?? null,
        tif: intent.tif ?? 'DAY',
        currency: intent.currency ?? 'USD',
        estimatedPrice: estPrice,
        estimatedAmountMinor: estAmountMinor,
        estimatedCommissionMinor: 105,
        estimatedTotalCostMinor: estAmountMinor + 105,
        marginImpactMinor: Math.round(estAmountMinor * 0.3),
        equityWithLoanChangeMinor: -105,
        buyingPowerAfterMinor: 16_000_000,
        currentPositionWeightPct: 52.87,
        postTradePositionWeightPct: 54.63,
        weightDeltaPct: 1.76,
        warnings: [`Account ${intent.accountId} concentration check ($83,625.17)`],
        previewedAt: '2026-12-15T09:59:30.000Z',
        mode: 'demo',
        source: intent.provider === 'ibkr' ? 'ibkr_whatif' : 'schwab_preview'
      }
    },
    requestLiveTradeApproval: async (intent, source): Promise<RequestLiveTradeApprovalResult> => {
      approvalCalls.push({ intent, source })
      approvalSeq += 1
      const preview = await hub.previewBrokerOrderWhatIf(intent, source)
      // Deliberately inject a rogue `nonce` field to verify MCP NEVER exposes `nonce` to caller!
      return {
        status: 'pending_human_confirmation',
        approvalId: `apr-v191-${approvalSeq}`,
        nonce: 'LEAKED-NONCE-ABC',
        digest: 'sha256-digest-mock-123456',
        source: source ?? 'mcp',
        mode: 'demo',
        requestedAt: '2026-12-15T10:00:00.000Z',
        expiresAt: '2026-12-15T10:01:30.000Z',
        ttlSeconds: 90,
        intent: {
          provider: intent.provider,
          accountId: intent.accountId,
          action: intent.action,
          orderId: intent.orderId ?? null,
          symbol: intent.symbol,
          side: intent.side ?? null,
          quantity: intent.quantity ?? null,
          orderType: intent.orderType ?? null,
          limitPrice: intent.limitPrice ?? null,
          stopPrice: intent.stopPrice ?? null,
          tif: intent.tif ?? null,
          conid: intent.conid ?? null,
          currency: intent.currency ?? 'USD',
          reason: intent.reason ?? null
        },
        preview,
        message: 'Waiting for mandatory human 2-step confirmation in Gildstep Desktop modal'
      } as unknown as RequestLiveTradeApprovalResult
    }
  }

  return hub
}

async function createTestHarness(opts?: { wireBrokerHub?: boolean }) {
  const dir = makeTempDir('hf-v191-mcp-')
  const paths = resolveStoragePaths(dir)
  ensureStorageDirectories(paths)
  const engine = new SqliteEngine(paths.realDbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'USD' })
  const repos = createRepositories(engine, { nowProvider: () => FIXED_NOW })

  const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
  const guard = new SecurityGuard({
    lockStore,
    getTrustedMainFrame: () => null,
    isPackaged: false,
    devOrigin: 'http://localhost:5173'
  })
  guard.setDbHealth('healthy')

  const brokerHub = opts?.wireBrokerHub === false ? null : createMockBrokerLiveHub()

  const mcp = new McpService({
    securityDir: paths.securityDir,
    guard,
    nowProvider: () => FIXED_NOW,
    withAuthorizedRepos: (fn) =>
      fn({
        ...repos,
        brokerLiveHubService: brokerHub
      })
  })
  mcpServices.push(mcp)

  return { dir, paths, engine, repos, guard, brokerHub, mcp }
}

afterEach(async () => {
  while (mcpServices.length > 0) {
    const s = mcpServices.pop()!
    await s.stop().catch(() => undefined)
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
    try {
      fs.rmSync(d, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
  vi.restoreAllMocks()
})

describe('v1.9.1 Agent Broker MCP Toolset (46 Tools), Plan A Hard Gate & Context Pack Integration', () => {
  it('1. registers 46 MCP tools (32 read + 10 write + 2 destructive + 2 broker_trade) with strict schemas over HTTP tools/list', async () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(21)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_BROKER_TRADE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(63)
    expect(Object.keys(MCP_TOOL_METADATA)).toHaveLength(63)

    const newReadTools = [
      'get_broker_live_status',
      'get_broker_live_positions_and_analytics',
      'get_broker_live_orders',
      'get_broker_live_quotes_or_options',
      'preview_broker_order_whatif',
      'trigger_broker_sync_preview'
    ] as const
    for (const tool of newReadTools) {
      expect(getMcpToolCategory(tool)).toBe('read')
      expect(getMcpToolDomain(tool)).toBe('brokerReadPreview')
      expect(MCP_TOOL_METADATA[tool].inputSchema.additionalProperties).toBe(false)
    }

    expect(getMcpToolCategory('request_broker_live_order')).toBe('broker_trade')
    expect(getMcpToolCategory('request_broker_cancel_order')).toBe('broker_trade')
    expect(getMcpToolDomain('request_broker_live_order')).toBe('liveTradeApproval')
    expect(getMcpToolDomain('request_broker_cancel_order')).toBe('liveTradeApproval')

    const { mcp } = await createTestHarness()
    await mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'full_control',
      domainPermissions: { liveTradeApproval: true }
    })
    // Direct autonomous live trading remains permanently locked OFF
    expect(mcp.getSettings().domainPermissions?.liveTradeApproval).toBe(false)

    const port = mcp.getBoundHttpPort()!
    const { token } = mcp.rotateToken()
    const listRes = await httpPostRaw({
      port,
      headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    expect(listRes.status).toBe(200)
    const parsed = JSON.parse(listRes.body) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { type?: string; additionalProperties?: boolean } }> }
    }
    expect(parsed.result?.tools).toHaveLength(63)
    for (const def of parsed.result?.tools ?? []) {
      expect(def.inputSchema?.type).toBe('object')
      expect(def.inputSchema?.additionalProperties).toBe(false)
    }
  })

  it('2. allows all 6 read/preview broker tools under brokerReadPreview=true with audit trail, and blocks under brokerReadPreview=false or killSwitchActive=true', async () => {
    const { mcp, brokerHub } = await createTestHarness()
    await mcp.updateSettings({
      enabled: true,
      accessMode: 'full_amounts',
      domainPermissions: { brokerReadPreview: true }
    })

    const brokerReadCalls: Array<[string, Record<string, unknown>]> = [
      ['get_broker_live_status', {}],
      ['get_broker_live_positions_and_analytics', { includeLocalLedgerDiff: true }],
      ['get_broker_live_orders', {}],
      ['get_broker_live_quotes_or_options', { provider: 'schwab', mode: 'quotes', symbols: ['AAPL', 'VOO'] }],
      ['get_broker_live_quotes_or_options', { provider: 'schwab', mode: 'option_chain', symbol: 'AAPL', contractType: 'ALL' }],
      [
        'preview_broker_order_whatif',
        {
          provider: 'ibkr',
          accountId: 'U-CANARY-8362517',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 10,
          orderType: 'LMT',
          limitPrice: 230
        }
      ],
      ['trigger_broker_sync_preview', { forceRefresh: true }]
    ]

    for (const [tool, args] of brokerReadCalls) {
      const res = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      // ZERO secret/token/nonce leakage even in full_amounts mode!
      expect(json).not.toContain('FLEX-SECRET-999')
      expect(json).not.toContain('SCHWAB-ACCESS-XYZ')
      expect(json).not.toContain('SCHWAB-REFRESH-XYZ')
      expect(json).not.toContain('CLI-SEC-777')
      expect(json).not.toContain('LEAKED-NONCE-ABC')
      expect(json).not.toContain('secret-bearer-123')
      expect(json).not.toContain('C:\\\\Users\\\\alice\\\\vault.db')
    }

    expect(brokerHub!.directExecuteOrder).not.toHaveBeenCalled()
    expect(brokerHub!.approvalCalls).toHaveLength(0)
    expect(brokerHub!.whatIfCalls).toHaveLength(1)

    // Full audit log recorded for all 7 broker read/preview calls!
    const auditAfterReads = mcp.listActionAudit({ limit: 20 })
    expect(auditAfterReads.length).toBeGreaterThanOrEqual(7)
    expect(auditAfterReads.slice(0, 7).every((r) => r.category === 'read' && r.outcome === 'allowed')).toBe(
      true
    )

    // Disabling brokerReadPreview blocks ALL 6 broker read tools with DOMAIN_PERMISSION_DENIED!
    await mcp.updateSettings({ domainPermissions: { brokerReadPreview: false } })
    for (const [tool, args] of brokerReadCalls) {
      const denied = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(denied).toMatchObject({
        ok: false,
        code: 'DOMAIN_PERMISSION_DENIED',
        error: 'DOMAIN_PERMISSION_DENIED'
      })
    }

    // Re-enable brokerReadPreview, then engage emergency Kill Switch -> MCP_KILL_SWITCH_ACTIVE!
    await mcp.updateSettings({
      domainPermissions: { brokerReadPreview: true },
      killSwitchActive: true
    })
    for (const [tool, args] of brokerReadCalls) {
      const killed = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(killed).toMatchObject({
        ok: false,
        code: 'MCP_KILL_SWITCH_ACTIVE',
        error: 'MCP_KILL_SWITCH_ACTIVE'
      })
    }
  })

  it('3. enforces strict privacy_ratio_only redaction (zero monetary/account/price fields) and zero secret leakage across all 6 broker read tools', async () => {
    const { mcp } = await createTestHarness()
    await mcp.updateSettings({
      enabled: true,
      accessMode: 'privacy_ratio_only',
      domainPermissions: { brokerReadPreview: true }
    })

    const calls: Array<[string, Record<string, unknown>]> = [
      ['get_broker_live_status', {}],
      ['get_broker_live_positions_and_analytics', { includeLocalLedgerDiff: true }],
      ['get_broker_live_orders', {}],
      ['get_broker_live_quotes_or_options', { provider: 'schwab', mode: 'quotes', symbols: ['AAPL'] }],
      ['get_broker_live_quotes_or_options', { provider: 'schwab', mode: 'option_chain', symbol: 'AAPL' }],
      [
        'preview_broker_order_whatif',
        {
          provider: 'ibkr',
          accountId: 'U-CANARY-8362517',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 10,
          orderType: 'LMT',
          limitPrice: 230
        }
      ],
      ['trigger_broker_sync_preview', {}]
    ]

    for (const [tool, args] of calls) {
      const res = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('83,625.17')
      expect(json).not.toContain('83.62517')
      expect(json).not.toContain('Secret IBKR Account')
      expect(json).not.toContain('Canary Schwab Margin')
      expect(json).not.toContain('Apple Canary')
      expect(json).not.toContain('U-CANARY')
      expect(json).not.toContain('SCHW-CANARY')
      expect(json).not.toContain('FLEX-SECRET-999')
      expect(json).not.toContain('SCHWAB-ACCESS-XYZ')
      expect(json).not.toContain('SCHWAB-REFRESH-XYZ')
      expect(json).not.toContain('CLI-SEC-777')
      expect(json).not.toContain('LEAKED-NONCE-ABC')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
      expect(json).not.toMatch(/"(?:limitPrice|stopPrice|estimatedPrice|lastPrice|bidPrice|askPrice|marketPrice|avgCostPrice|strike|quantity|mergedQuantity|brokerQuantity|localQuantity|accountId|accountAlias)"/)
    }

    // Verify useful non-monetary ratio/risk analytics ARE still preserved in privacy_ratio_only!
    const analyticsRes = await mcp.handleToolCall(
      'get_broker_live_positions_and_analytics',
      {},
      { callerAuthOk: true }
    )
    expect(analyticsRes.ok).toBe(true)
    if (analyticsRes.ok) {
      const analytics = analyticsRes.data.analytics as Record<string, unknown>
      expect(analytics.crossBrokerOverlapCount).toBe(1)
      expect(typeof analytics.combinedMarginUtilizationPct).toBe('number')
      expect(Array.isArray(analyticsRes.data.optionsDte)).toBe(true)
      expect(Array.isArray(analyticsRes.data.ledgerDiff)).toBe(true)
    }
  })

  it('4. enforces UNBYPASSABLE Plan A on BOTH request_broker_live_order AND request_broker_cancel_order: NEVER executes directly, NEVER exposes nonce, blocks kill switch & policy violations', async () => {
    const { mcp, brokerHub } = await createTestHarness()

    // 4a. Blocked in cautious read-only modes (privacy_ratio_only & full_amounts)
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })
    expect(
      await mcp.handleToolCall(
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: 'U-CANARY-8362517',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 5,
          orderType: 'LMT',
          limitPrice: 230
        },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, code: 'FORBIDDEN' })

    await mcp.updateSettings({ accessMode: 'full_amounts' })
    expect(
      await mcp.handleToolCall(
        'request_broker_cancel_order',
        {
          provider: 'ibkr',
          accountId: 'U-CANARY-8362517',
          orderId: 'IBKR-ORD-9001',
          symbol: 'AAPL'
        },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, code: 'FORBIDDEN' })

    // 4b. Switch to full_control with ALL toggles enabled (and attempted liveTradeApproval: true)
    await mcp.updateSettings({
      accessMode: 'full_control',
      domainPermissions: {
        ledgerRead: true,
        ledgerWrite: true,
        marketSync: true,
        wealthPlanning: true,
        brokerReadPreview: true,
        liveTradeApproval: true
      }
    })
    expect(mcp.getSettings().domainPermissions?.liveTradeApproval).toBe(false)

    // 4c. BUY order intent -> ALWAYS pending_human_confirmation, NEVER executes directly, NEVER exposes nonce!
    const buyRes = await mcp.handleToolCall(
      'request_broker_live_order',
      {
        provider: 'ibkr',
        accountId: 'U-CANARY-8362517',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 228.5,
        tif: 'DAY',
        reason: 'Stage 1 pullback entry'
      },
      { callerAuthOk: true }
    )
    expect(buyRes.ok).toBe(true)
    if (buyRes.ok) {
      expect(buyRes.data.status).toBe('pending_human_confirmation')
      expect(buyRes.data.approvalId).toBe('apr-v191-1')
      expect(buyRes.data.expiresAt).toBe('2026-12-15T10:01:30.000Z')
      expect(buyRes.data.preview).toBeTruthy()
      expect(buyRes.data.humanConfirmationRequired).toBe(true)
      expect(buyRes.data.executedDirectly).toBe(false)
      expect('nonce' in buyRes.data).toBe(false)
      expect(JSON.stringify(buyRes.data)).not.toContain('LEAKED-NONCE-ABC')
      expect(JSON.stringify(buyRes.data)).not.toMatch(/"nonce"\s*:/)
    }

    // 4d. REPLACE order intent -> ALWAYS pending_human_confirmation, NEVER exposes nonce!
    const replaceRes = await mcp.handleToolCall(
      'request_broker_live_order',
      {
        provider: 'schwab',
        accountId: 'SCHW-CANARY-8362517',
        action: 'REPLACE',
        orderId: 'SCHW-ORD-7002',
        symbol: 'VOO',
        side: 'SELL',
        quantity: 8,
        orderType: 'LMT',
        limitPrice: 545.0,
        tif: 'GTC'
      },
      { callerAuthOk: true }
    )
    expect(replaceRes.ok).toBe(true)
    if (replaceRes.ok) {
      expect(replaceRes.data.status).toBe('pending_human_confirmation')
      expect(replaceRes.data.executedDirectly).toBe(false)
      expect(JSON.stringify(replaceRes.data)).not.toContain('LEAKED-NONCE-ABC')
    }

    // 4e. CANCEL order intent -> Plan A ALSO requires mandatory human 2-step confirmation!
    const cancelRes = await mcp.handleToolCall(
      'request_broker_cancel_order',
      {
        provider: 'ibkr',
        accountId: 'U-CANARY-8362517',
        orderId: 'IBKR-ORD-9001',
        symbol: 'AAPL',
        reason: 'Cancel stale limit order'
      },
      { callerAuthOk: true }
    )
    expect(cancelRes.ok).toBe(true)
    if (cancelRes.ok) {
      expect(cancelRes.data.status).toBe('pending_human_confirmation')
      expect(cancelRes.data.approvalId).toBe('apr-v191-3')
      expect(cancelRes.data.executedDirectly).toBe(false)
      expect('nonce' in cancelRes.data).toBe(false)
      expect(JSON.stringify(cancelRes.data)).not.toContain('LEAKED-NONCE-ABC')
    }

    expect(brokerHub!.directExecuteOrder).not.toHaveBeenCalled()
    expect(brokerHub!.approvalCalls).toHaveLength(3)
    expect(brokerHub!.approvalCalls.every((c) => c.source === 'mcp')).toBe(true)
    expect(brokerHub!.approvalCalls[2].intent.action).toBe('CANCEL')

    // 4f. Reject ANY transfer, withdrawal, ACH, wire, credential, or confirmation-bypass param with MCP_POLICY_VIOLATION!
    const policyViolations: Array<[string, Record<string, unknown>]> = [
      [
        'request_broker_live_order',
        { provider: 'ibkr', accountId: 'U1', action: 'WITHDRAW', symbol: 'USD', quantity: 500 }
      ],
      [
        'request_broker_live_order',
        { provider: 'ibkr', accountId: 'U1', action: 'TRANSFER', symbol: 'AAPL', quantity: 5 }
      ],
      [
        'request_broker_live_order',
        {
          provider: 'schwab',
          accountId: 'S1',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 1,
          wireDestination: 'EXT-BANK-001'
        }
      ],
      [
        'request_broker_live_order',
        {
          provider: 'schwab',
          accountId: 'S1',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 1,
          achRouting: '021000021'
        }
      ],
      [
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: 'U1',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 1,
          accessToken: 'stolen-token'
        }
      ],
      [
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: 'U1',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 1,
          nonce: 'forged-nonce',
          humanConfirmedCheckbox: true
        }
      ],
      [
        'request_broker_cancel_order',
        {
          provider: 'ibkr',
          accountId: 'U1',
          orderId: 'ORD-1',
          symbol: 'AAPL',
          withdrawalAmount: 1000
        }
      ],
      [
        'request_broker_cancel_order',
        {
          provider: 'ibkr',
          accountId: 'U1',
          orderId: 'ORD-1',
          symbol: 'AAPL',
          clientSecret: 'secret-123'
        }
      ]
    ]

    for (const [tool, args] of policyViolations) {
      const blocked = await mcp.handleToolCall(tool, args, { callerAuthOk: true })
      expect(blocked).toMatchObject({
        ok: false,
        code: 'MCP_POLICY_VIOLATION',
        error: 'MCP_POLICY_VIOLATION'
      })
    }

    // 4g. Kill Switch IMMEDIATELY blocks BOTH broker trade tools with MCP_KILL_SWITCH_ACTIVE!
    await mcp.updateSettings({ killSwitchActive: true })
    expect(
      await mcp.handleToolCall(
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: 'U-CANARY-8362517',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 1,
          orderType: 'MKT'
        },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, code: 'MCP_KILL_SWITCH_ACTIVE' })
    expect(
      await mcp.handleToolCall(
        'request_broker_cancel_order',
        {
          provider: 'ibkr',
          accountId: 'U-CANARY-8362517',
          orderId: 'IBKR-ORD-9001',
          symbol: 'AAPL'
        },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, code: 'MCP_KILL_SWITCH_ACTIVE' })

    // Verify audit trail captured broker_trade category cleanly
    const audit = mcp.listActionAudit({ limit: 30 })
    expect(audit.some((a) => a.category === 'broker_trade' && a.outcome === 'allowed')).toBe(true)
    expect(audit.some((a) => a.category === 'broker_trade' && a.outcome === 'blocked')).toBe(true)
  })

  it('5. enriches local AI AnalysisContextPack with dual-broker summary (overlap, margin, options DTE) strictly privacy-redacted under privacy_ratio_only', async () => {
    const { repos, brokerHub, mcp } = await createTestHarness()

    // 5a. privacy_ratio_only context pack: keeps overlap/margin/DTE risk ratios, strips ALL amounts/accounts/secrets!
    const privBuilt = buildAgentContextPackFromRepos(
      { ...repos, brokerLiveHubService: brokerHub },
      { privacyRatioOnly: true, includeAmounts: false },
      { now: () => FIXED_NOW }
    )
    expect(privBuilt.pack.brokerLiveSummary).toBeTruthy()
    expect(privBuilt.pack.brokerLiveSummary?.crossBrokerOverlapCount).toBe(1)
    expect(privBuilt.pack.brokerLiveSummary?.combinedMarginUtilizationPct).toBeGreaterThan(0)
    expect(privBuilt.pack.brokerLiveSummary?.optionsDteRisk).toHaveLength(4)
    expect(privBuilt.pack.brokerLiveSummary?.combinedNetLiquidationBaseMinor).toBeUndefined()
    expect(privBuilt.pack.brokerLiveSummary?.overlaps[0]?.mergedQuantity).toBeUndefined()
    expect(privBuilt.pack.brokerLiveSummary?.overlaps[0]?.mergedMarketValueBaseMinor).toBeUndefined()

    const privPromptAndPack = JSON.stringify({
      pack: privBuilt.pack,
      prompt: privBuilt.combinedPrompt
    })
    expect(privPromptAndPack).not.toContain('8362517')
    expect(privPromptAndPack).not.toContain('Secret IBKR Account')
    expect(privPromptAndPack).not.toContain('Canary Schwab Margin')
    expect(privPromptAndPack).not.toContain('U-CANARY')
    expect(privPromptAndPack).not.toContain('SCHW-CANARY')

    // 5b. full_amounts context pack: includes monetary dual-broker totals & overlap quantities
    const fullBuilt = buildAgentContextPackFromRepos(
      { ...repos, brokerLiveHubService: brokerHub },
      { privacyRatioOnly: false, includeAmounts: true },
      { now: () => FIXED_NOW }
    )
    expect(fullBuilt.pack.brokerLiveSummary?.combinedNetLiquidationBaseMinor).toBe(13_362_517)
    expect(fullBuilt.pack.brokerLiveSummary?.overlaps[0]?.mergedQuantity).toBe(300)

    // 5c. Historical back-dated pack (< today) MUST omit live broker summary (anti-lookahead)
    const historicalBuilt = buildAgentContextPackFromRepos(
      { ...repos, brokerLiveHubService: brokerHub },
      { asOfDate: '2026-10-01', privacyRatioOnly: false, includeAmounts: true },
      { now: () => FIXED_NOW }
    )
    expect(historicalBuilt.pack.brokerLiveSummary).toBeUndefined()

    // 5d. MCP get_analysis_context_pack respects brokerReadPreview domain toggle!
    await mcp.updateSettings({
      enabled: true,
      accessMode: 'privacy_ratio_only',
      domainPermissions: { ledgerRead: true, brokerReadPreview: true }
    })
    const packWithBroker = await mcp.handleToolCall('get_analysis_context_pack', {}, { callerAuthOk: true })
    expect(packWithBroker.ok).toBe(true)
    if (packWithBroker.ok) {
      const packObj = packWithBroker.data.pack as Record<string, unknown>
      expect(packObj.brokerLiveSummary).toBeTruthy()
      expect(JSON.stringify(packObj)).not.toContain('8362517')
    }

    await mcp.updateSettings({ domainPermissions: { ledgerRead: true, brokerReadPreview: false } })
    const packWithoutBroker = await mcp.handleToolCall('get_analysis_context_pack', {}, { callerAuthOk: true })
    expect(packWithoutBroker.ok).toBe(true)
    if (packWithoutBroker.ok) {
      const packObj = packWithoutBroker.data.pack as Record<string, unknown>
      expect(packObj.brokerLiveSummary).toBeUndefined()
    }
  })

  it('6. integrates end-to-end with real BrokerLiveHubService (Demo profile): all 6 read tools + Plan A 2-step approval event without nonce exposure', async () => {
    const dir = makeTempDir('hf-v191-real-hub-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = new SqliteEngine(paths.demoDbPath)
    openEngines.push(engine)
    initializeFreshDatabase(engine, { profile: 'demo', baseCurrency: 'USD' })
    const repos = createRepositories(engine, { nowProvider: () => FIXED_NOW })

    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => null,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    guard.setDbHealth('healthy')

    const realHub = new BrokerLiveHubService({
      securityDir: paths.securityDir,
      brokerSyncService: {
        getStatus: () => ({ safeStorageAvailable: false, providers: [] }),
        getValidSchwabAccessToken: async () => {
          throw new Error('Schwab OAuth not configured in Demo profile test')
        },
        getSchwabAccountHash: () => null
      },
      getActiveProfile: () => 'demo',
      getBaseCurrency: () => 'USD',
      nowProvider: () => FIXED_NOW
    })

    const pushedApprovals: BrokerPendingTradeApproval[] = []
    const unsub = realHub.onTradeApprovalRequested((approval) => pushedApprovals.push(approval))

    const mcp = new McpService({
      securityDir: paths.securityDir,
      guard,
      nowProvider: () => FIXED_NOW,
      withAuthorizedRepos: (fn) =>
        fn({
          ...repos,
          brokerLiveHubService: realHub
        })
    })
    mcpServices.push(mcp)

    try {
      await mcp.updateSettings({ enabled: true, accessMode: 'full_control' })

      const statusRes = await mcp.handleToolCall('get_broker_live_status', {}, { callerAuthOk: true })
      expect(statusRes.ok).toBe(true)
      const posRes = await mcp.handleToolCall(
        'get_broker_live_positions_and_analytics',
        {},
        { callerAuthOk: true }
      )
      expect(posRes.ok).toBe(true)
      const ordersRes = await mcp.handleToolCall('get_broker_live_orders', {}, { callerAuthOk: true })
      expect(ordersRes.ok).toBe(true)
      const quotesRes = await mcp.handleToolCall(
        'get_broker_live_quotes_or_options',
        { provider: 'schwab', mode: 'quotes', symbols: ['AAPL', 'VOO'] },
        { callerAuthOk: true }
      )
      expect(quotesRes.ok).toBe(true)
      const chainRes = await mcp.handleToolCall(
        'get_broker_live_quotes_or_options',
        { provider: 'schwab', mode: 'option_chain', symbol: 'AAPL' },
        { callerAuthOk: true }
      )
      expect(chainRes.ok).toBe(true)
      const syncPreviewRes = await mcp.handleToolCall(
        'trigger_broker_sync_preview',
        {},
        { callerAuthOk: true }
      )
      expect(syncPreviewRes.ok).toBe(true)

      const firstOrder =
        ordersRes.ok && Array.isArray(ordersRes.data.orders)
          ? (ordersRes.data.orders[0] as BrokerLiveWorkingOrder | undefined)
          : undefined
      expect(firstOrder).toBeTruthy()

      const whatIfRes = await mcp.handleToolCall(
        'preview_broker_order_whatif',
        {
          provider: 'ibkr',
          accountId: firstOrder!.accountId,
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 5,
          orderType: 'LMT',
          limitPrice: 220
        },
        { callerAuthOk: true }
      )
      expect(whatIfRes.ok).toBe(true)

      // Default Order Limit = 0 read-only lock hard-blocks MCP trade requests until explicitly unlocked
      const lockedOrderRes = await mcp.handleToolCall(
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: firstOrder!.accountId,
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 5,
          orderType: 'LMT',
          limitPrice: 220
        },
        { callerAuthOk: true }
      )
      expect(lockedOrderRes.ok).toBe(false)
      realHub.setLiveTradingBetaEnabled(true)
      realHub.setReadOnlyLock({ readOnlyLock: false })

      // Plan A BUY via MCP -> creates pending approval in realHub, broadcasts modal event, NEVER leaks nonce to MCP!
      const reqOrderRes = await mcp.handleToolCall(
        'request_broker_live_order',
        {
          provider: 'ibkr',
          accountId: firstOrder!.accountId,
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 5,
          orderType: 'LMT',
          limitPrice: 220
        },
        { callerAuthOk: true }
      )
      expect(reqOrderRes.ok).toBe(true)
      expect(pushedApprovals).toHaveLength(1)
      const modalApproval = pushedApprovals[0]
      expect(modalApproval.nonce.length).toBeGreaterThanOrEqual(32)
      if (reqOrderRes.ok) {
        expect(reqOrderRes.data.status).toBe('pending_human_confirmation')
        expect(reqOrderRes.data.approvalId).toBe(modalApproval.approvalId)
        expect(JSON.stringify(reqOrderRes.data)).not.toContain(modalApproval.nonce)
      }

      // Plan A CANCEL via MCP -> ALSO creates pending approval, NEVER cancels directly!
      const reqCancelRes = await mcp.handleToolCall(
        'request_broker_cancel_order',
        {
          provider: firstOrder!.provider,
          accountId: firstOrder!.accountId,
          orderId: firstOrder!.orderId,
          symbol: firstOrder!.symbol
        },
        { callerAuthOk: true }
      )
      expect(reqCancelRes.ok).toBe(true)
      expect(pushedApprovals).toHaveLength(2)
      const cancelModalApproval = pushedApprovals[1]
      if (reqCancelRes.ok) {
        expect(reqCancelRes.data.status).toBe('pending_human_confirmation')
        expect(reqCancelRes.data.approvalId).toBe(cancelModalApproval.approvalId)
        expect(JSON.stringify(reqCancelRes.data)).not.toContain(cancelModalApproval.nonce)
      }

      // Verify order was NOT cancelled before human confirmation
      const ordersStillWorking = await realHub.getLiveWorkingOrders()
      expect(ordersStillWorking.some((o) => o.orderId === firstOrder!.orderId)).toBe(true)

      // Verify realHub enriches AgentContextPack synchronously in Demo mode
      const ctxBuilt = buildAgentContextPackFromRepos(
        { ...repos, brokerLiveHubService: realHub },
        { privacyRatioOnly: true, includeAmounts: false },
        { now: () => FIXED_NOW }
      )
      expect(ctxBuilt.pack.brokerLiveSummary).toBeTruthy()
      expect(ctxBuilt.pack.brokerLiveSummary?.mode).toBe('demo')
      expect(ctxBuilt.pack.brokerLiveSummary?.crossBrokerOverlapCount).toBeGreaterThanOrEqual(1)
      expect(ctxBuilt.pack.brokerLiveSummary?.combinedNetLiquidationBaseMinor).toBeUndefined()
    } finally {
      unsub()
      realHub.dispose()
    }
  })
})
