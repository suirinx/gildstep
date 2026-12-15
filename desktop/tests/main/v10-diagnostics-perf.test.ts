import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_APP_SETTINGS,
  type BootstrapState,
  type DbHealthStatus,
  type DetectedAgentProvider,
  type Market,
  type ProxyConfig,
  type QuoteRefreshResult,
  type ResearchArtifactPayload,
  type SecurityStatus
} from '../../src/shared/types/domain'
import type { FolioApi, IpcResult } from '../../src/shared/types/ipc'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { AgentResearchRepository, createRepositories } from '../../src/main/db/repositories'
import {
  DiagnosticsService,
  type QuoteProviderTelemetrySnapshot
} from '../../src/main/services/diagnostics/diagnosticsService'

interface MinimalStoreApi {
  getState: () => {
    snapshotRevision: number
    bootstrap: () => Promise<void>
    refreshQuotesNow: () => Promise<void>
    handleQuotesUpdated: (result: QuoteRefreshResult) => void
  }
}

async function loadCreateAppStore(): Promise<(apiProvider?: () => FolioApi | undefined) => MinimalStoreApi> {
  const rendererStoreModulePath = ['..', '..', 'src', 'renderer', 'stores', 'useAppStore'].join('/')
  const mod = (await import(rendererStoreModulePath)) as {
    createAppStore: (apiProvider?: () => FolioApi | undefined) => MinimalStoreApi
  }
  return mod.createAppStore
}

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v10-diag-'))
  tempDirs.push(dir)
  const storagePaths = resolveStoragePaths(dir)
  ensureStorageDirectories(storagePaths)
  const engine = new SqliteEngine(storagePaths.realDbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
  const repos = createRepositories(engine)
  const dbHealth: DbHealthStatus = {
    state: 'healthy',
    profile: 'real',
    dbPath: storagePaths.realDbPath,
    engineKind: 'node:sqlite',
    quarantineDir: null,
    writeGate: 'open',
    errorCode: null,
    message: null,
    detectedSchemaVersion: CURRENT_SCHEMA_VERSION,
    expectedSchemaVersion: CURRENT_SCHEMA_VERSION
  }
  return { dir, storagePaths, engine, repos, dbHealth }
}

afterEach(() => {
  while (openEngines.length > 0) {
    const e = openEngines.pop()
    try {
      e?.close()
    } catch {
      // ignore close errors during cleanup
    }
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) {
      try {
        fs.rmSync(d, { recursive: true, force: true })
      } catch {
        // ignore transient Windows cleanup locks
      }
    }
  }
  vi.restoreAllMocks()
})

describe('v0.10.0 DiagnosticsService (Data Capability Center & System Doctor)', () => {
  it('reports market coverage including JP/KR, FX freshness, DB/Agent/MCP summary and leaks zero paths, secrets or balances', async () => {
    const { storagePaths, engine, repos, dbHealth } = makeTempLedger()
    const fixedNow = new Date('2026-12-15T08:00:00.000Z')

    const group = repos.portfolio.listGroups()[0]
    const cnyAcc = repos.portfolio.upsertAccount({
      name: 'Sensitive Secret Bank 8888',
      institution: 'CMB',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })
    const jpAcc = repos.portfolio.upsertAccount({
      name: 'Tokyo Equity Broker',
      institution: 'SBI',
      accountType: 'broker',
      defaultCurrency: 'JPY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: group.id
    })

    // Seed a distinctive balance (987654.32 CNY = 98765432 minor) that must NEVER leak into Doctor output
    repos.portfolio.recordCashCheckpoint({
      accountId: cnyAcc.id,
      currency: 'CNY',
      observedDate: '2026-12-14',
      observedTotalBalanceMinor: 98_765_432,
      frozenBalanceMinor: 0,
      note: 'Canary balance'
    })

    // Assets across CN_A (fresh), CN_OTC_FUND (9d = fresh <= 10d), JP (fresh), KR (missing), US (stale > 7d)
    const cnAsset = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: cnyAcc.id
    })
    const otcAsset = repos.portfolio.upsertAsset({
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: 'E-Fund Blue Chip',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: cnyAcc.id
    })
    const jpAsset = repos.portfolio.upsertAsset({
      symbol: '7203.T',
      market: 'JP',
      assetClass: 'equity_global',
      name: 'Toyota Motor',
      currency: 'JPY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: jpAcc.id
    })
    repos.portfolio.upsertAsset({
      symbol: '005930.KS',
      market: 'KR',
      assetClass: 'equity_global',
      name: 'Samsung Electronics',
      currency: 'KRW',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: jpAcc.id
    })
    const usAsset = repos.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: cnyAcc.id
    })

    // Watchlist item in JP with a fresh quote
    const wlJp = repos.portfolio.addWatchlistItem({
      market: 'JP',
      symbol: '6758.T',
      name: 'Sony Group',
      currency: 'JPY',
      priceUnit: 'share',
      assetClass: 'equity_global'
    })
    repos.portfolio.saveWatchlistQuotesBatch([
      {
        itemId: wlJp.id,
        instrumentId: wlJp.instrumentId,
        priceScaled: 32_000_000,
        quoteAt: '2026-12-14T06:00:00.000Z',
        fetchedAt: '2026-12-14T06:05:00.000Z',
        source: 'yahoo_v8'
      }
    ])

    repos.portfolio.saveQuotesBatch([
      {
        assetId: cnAsset.id,
        officialPriceScaled: 15_000_000_000,
        prevCloseScaled: 14_900_000_000,
        changeBps: 67,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00.000Z',
        fetchedAt: '2026-12-14T07:05:00.000Z',
        navDate: null,
        source: 'eastmoney_push2',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: otcAsset.id,
        officialPriceScaled: 21_000_000,
        prevCloseScaled: null,
        changeBps: null,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteAt: '2026-12-06T16:00:00.000Z',
        fetchedAt: '2026-12-06T16:10:00.000Z',
        navDate: '2026-12-06', // 9 days old -> still fresh for CN_OTC_FUND (<= 10d)
        source: 'eastmoney_otc_nav',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: jpAsset.id,
        officialPriceScaled: 28_500_000,
        prevCloseScaled: 28_000_000,
        changeBps: 178,
        currency: 'JPY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T06:00:00.000Z',
        fetchedAt: '2026-12-14T06:05:00.000Z',
        navDate: null,
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: usAsset.id,
        officialPriceScaled: 2_300_000_000,
        prevCloseScaled: 2_280_000_000,
        changeBps: 88,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-12-01T21:00:00.000Z', // 14 days old -> stale (> 7d)
        fetchedAt: '2026-12-01T21:05:00.000Z',
        navDate: null,
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // FX: USD/CNY fresh, JPY/CNY stale (12 days old), HKD/CNY & KRW/CNY missing
    repos.portfolio.saveFxBatch([
      {
        pair: 'USD/CNY',
        rateMicros: 7_240_000,
        quoteAt: '2026-12-14T08:00:00.000Z',
        fetchedAt: '2026-12-14T08:05:00.000Z',
        source: 'eastmoney_push2',
        manualOverrideMicros: null
      },
      {
        pair: 'JPY/CNY',
        rateMicros: 47_500,
        quoteAt: '2026-12-03T08:00:00.000Z',
        fetchedAt: '2026-12-03T08:05:00.000Z',
        source: 'frankfurter',
        manualOverrideMicros: null
      }
    ])

    const telemetry = new Map<Market, QuoteProviderTelemetrySnapshot>([
      [
        'JP',
        {
          market: 'JP',
          lastSuccessAt: '2026-12-14T06:05:00.000Z',
          lastSourceUsed: 'yahoo_v8',
          lastFallbackReason: null,
          lastErrorAt: null
        }
      ],
      [
        'US',
        {
          market: 'US',
          lastSuccessAt: '2026-12-01T21:05:00.000Z',
          lastSourceUsed: 'yahoo_v8',
          lastFallbackReason: 'primary failed near C:\\Users\\Alice\\secret.log with Bearer tok_secret_99999999',
          lastErrorAt: '2026-12-14T05:00:00.000Z'
        }
      ]
    ])

    const mockProviders: DetectedAgentProvider[] = [
      {
        provider: 'agy',
        displayName: 'Antigravity CLI (agy)',
        available: true,
        executablePath: 'C:\\Users\\Alice\\AppData\\Local\\agy\\bin\\agy.exe',
        versionText: '1.5.28',
        supportsJsonSchema: true,
        reason: 'Detected at C:\\Users\\Alice\\AppData\\Local\\agy\\bin\\agy.exe'
      },
      {
        provider: 'codex',
        displayName: 'Codex CLI',
        available: false,
        executablePath: null,
        versionText: null,
        supportsJsonSchema: true,
        reason: 'Bearer very_secret_bearer_token_abcdef12345'
      }
    ]

    const testProxySpy = vi.fn(async (_cfg: ProxyConfig) => ({
      reachable: true,
      latencyMs: 42,
      message: 'Proxy reachable (HTTP 200, 42ms)'
    }))

    const diagnostics = new DiagnosticsService({
      getEngine: () => engine,
      getRepos: () => repos,
      getDbHealth: () => dbHealth,
      getStoragePaths: () => storagePaths,
      getQuoteService: () => ({
        getProviderTelemetry: () => telemetry
      }),
      getAgentService: () => ({
        getConfig: () => ({
          preferredProvider: 'agy',
          includeAmounts: false,
          privacyMode: 'privacy_ratio_only',
          defaultStrategyLens: 'rebalance_value',
          customCliLabel: null,
          customCliConfigured: false,
          customCliArgsPreset: 'stdin_json',
          marketCloseReminderEnabled: false,
          timeoutSeconds: 180,
          maxIntelHeadlines: 15,
          updatedAt: '2026-12-15T00:00:00.000Z'
        }),
        detectProviders: async () => mockProviders
      }),
      getMcpService: () => ({
        getSettings: () => ({
          enabled: false,
          accessMode: 'privacy_ratio_only',
          httpEnabled: false,
          httpPort: 19450,
          hasHttpToken: true,
          permissionEpoch: 1,
          stdioBridgeCommand: 'node "C:\\Users\\Alice\\AppData\\mcp-stdio-bridge.js"',
          stdioBridgeAvailable: true,
          offlineBoundaryNote: 'read-only'
        }),
        getStatus: () => ({
          enabled: false,
          runningHttp: false,
          httpUrl: null,
          accessMode: 'privacy_ratio_only',
          permissionEpoch: 1,
          activeRequests: 0,
          lastRequestAt: null,
          blockedByLockCount: 0
        })
      }),
      testProxy: testProxySpy,
      nowProvider: () => fixedNow
    })

    // 1. Local Doctor (no network probes)
    const report = await diagnostics.runSystemDoctor({
      includeNetworkProbes: false,
      locale: 'en'
    })
    expect(testProxySpy).not.toHaveBeenCalled()
    expect(report.checks.map((c) => c.category)).toEqual([
      'database',
      'proxy',
      'quotes',
      'fx',
      'intel',
      'agent',
      'mcp'
    ])

    const dbCheck = report.checks.find((c) => c.category === 'database')
    expect(dbCheck?.status).toBe('ok')
    expect(report.capabilityOverview.dbSummary.state).toBe('healthy')
    expect(report.capabilityOverview.dbSummary.tableCount).toBeGreaterThan(10)
    expect(report.capabilityOverview.dbSummary.dbSizeBytes).toBeGreaterThan(0)
    expect(report.capabilityOverview.dbSummary.walSizeBytes).toBeGreaterThanOrEqual(0)

    // Verify market matrix includes JP and KR with exact counts
    const marketByCode = new Map(report.capabilityOverview.markets.map((m) => [m.market, m]))
    expect(marketByCode.has('JP')).toBe(true)
    expect(marketByCode.has('KR')).toBe(true)
    expect(marketByCode.get('CN_A')).toMatchObject({
      trackedAssetCount: 1,
      freshCount: 1,
      staleCount: 0,
      missingCount: 0,
      status: 'ok'
    })
    expect(marketByCode.get('CN_OTC_FUND')).toMatchObject({
      trackedAssetCount: 1,
      freshCount: 1,
      staleCount: 0,
      missingCount: 0,
      status: 'ok'
    })
    expect(marketByCode.get('JP')).toMatchObject({
      trackedAssetCount: 1,
      watchlistCount: 1,
      freshCount: 2,
      staleCount: 0,
      missingCount: 0,
      lastSourceUsed: 'yahoo_v8',
      status: 'ok'
    })
    expect(marketByCode.get('KR')).toMatchObject({
      trackedAssetCount: 1,
      freshCount: 0,
      missingCount: 1,
      status: 'missing'
    })
    expect(marketByCode.get('US')).toMatchObject({
      trackedAssetCount: 1,
      staleCount: 1,
      status: 'degraded'
    })
    expect(marketByCode.get('CRYPTO')?.status).toBe('idle')

    // Verify FX matrix
    const fxByPair = new Map(report.capabilityOverview.fxPairs.map((f) => [f.pair, f]))
    expect(fxByPair.get('USD/CNY')).toMatchObject({ status: 'ok', isStale: false })
    expect(fxByPair.get('JPY/CNY')).toMatchObject({ status: 'stale', isStale: true })
    expect(fxByPair.get('KRW/CNY')).toMatchObject({ status: 'missing', rateMicros: null })
    expect(fxByPair.get('HKD/CNY')).toMatchObject({ status: 'missing', rateMicros: null })

    // Verify Agent & MCP summaries
    expect(report.capabilityOverview.agentSummary.availableCliCount).toBe(1)
    expect(report.capabilityOverview.agentSummary.detectedProviders.every((p) => p.executablePath === null)).toBe(true)
    expect(report.capabilityOverview.mcpSummary).toEqual({
      enabled: false,
      running: false,
      accessMode: 'privacy_ratio_only',
      toolCount: 46,
      bridgeAvailable: true
    })

    // Privacy & security canary: ZERO raw paths, bearer tokens, account names, or monetary balances
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain(storagePaths.userDataDir)
    expect(serialized).not.toContain(storagePaths.realDbPath)
    expect(serialized).not.toContain('gildstep.db')
    expect(serialized).not.toContain('C:\\Users\\Alice')
    expect(serialized).not.toContain('mcp-stdio-bridge.js')
    expect(serialized).not.toContain('tok_secret_99999999')
    expect(serialized).not.toContain('very_secret_bearer_token_abcdef12345')
    expect(serialized).not.toContain('987654')
    expect(serialized).not.toContain('98,765')
    expect(serialized).not.toContain('Sensitive Secret Bank 8888')

    // 2. Doctor with network probes invokes testProxy
    const netReport = await diagnostics.runSystemDoctor({
      includeNetworkProbes: true,
      locale: 'en'
    })
    expect(testProxySpy).toHaveBeenCalledTimes(1)
    const proxyCheck = netReport.checks.find((c) => c.category === 'proxy')
    expect(proxyCheck?.status).toBe('ok')
    expect(proxyCheck?.latencyMs).toBe(42)

    // 3. Invalid custom proxy fails closed and NEVER calls testProxy even with includeNetworkProbes=true
    testProxySpy.mockClear()
    repos.portfolio.updateSettings({
      proxy: { mode: 'custom', protocol: 'http', host: '', port: 0 }
    })
    const invalidProxyReport = await diagnostics.runSystemDoctor({
      includeNetworkProbes: true,
      locale: 'en'
    })
    expect(testProxySpy).not.toHaveBeenCalled()
    expect(invalidProxyReport.checks.find((c) => c.category === 'proxy')?.status).toBe('error')
    expect(invalidProxyReport.overallStatus).toBe('error')
  })
})

describe('v0.10.0 AgentResearchRepository.listReports raw_response_text optimization (P1-09)', () => {
  it('omits rawResponseText by default in listReports, preserves it in getReport and includeRawResponse:true', () => {
    const { engine } = makeTempLedger()
    const repo = new AgentResearchRepository(engine)

    const payload: ResearchArtifactPayload = {
      schemaVersion: 1,
      title: 'Quarterly Portfolio Audit',
      summary: 'Balanced risk allocation',
      marketRegime: 'Range-bound',
      portfolioDiagnosis: ['Adequate liquidity'],
      actionPlan: ['Maintain target weights'],
      riskWarnings: ['FX drift watch'],
      signals: [],
      disclaimer: 'For informational use only'
    }
    const largeRaw = `RAW_AGENT_TRANSCRIPT_${'X'.repeat(8192)}`
    const saved = repo.saveAnalysisResult({
      payload,
      warnings: [],
      provider: 'manual_paste',
      modelLabel: 'manual',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-14',
      rawResponseText: largeRaw,
      promptHash: 'hash-v10-test',
      contextPackSummary: { holdings: 3 }
    })

    const listedDefault = repo.listReports()
    expect(listedDefault).toHaveLength(1)
    expect(listedDefault[0].id).toBe(saved.report.id)
    expect(listedDefault[0].title).toBe('Quarterly Portfolio Audit')
    expect(listedDefault[0].rawResponseText).toBeNull()

    const listedWithRaw = repo.listReports({ includeRawResponse: true })
    expect(listedWithRaw).toHaveLength(1)
    expect(listedWithRaw[0].rawResponseText).toBe(largeRaw)

    const fullReport = repo.getReport(saved.report.id)
    expect(fullReport).not.toBeNull()
    expect(fullReport?.rawResponseText).toBe(largeRaw)
  })
})

describe('v0.10.0 useAppStore snapshotRevision reactivity on quote & FX updates', () => {
  const UNLOCKED_SEC: SecurityStatus = {
    lockConfigState: 'disabled',
    isLockEnabled: false,
    isLocked: false,
    privacyBlur: false,
    sessionEpoch: 1,
    failedAttempts: 0,
    lockedUntilIso: null
  }

  function makeBootstrap(gen = 1): BootstrapState {
    return {
      appVersion: '0.10.0',
      activeProfile: 'real',
      ledgerGeneration: gen,
      dbHealth: {
        state: 'healthy',
        profile: 'real',
        dbPath: 'data/gildstep.db',
        engineKind: 'node:sqlite',
        quarantineDir: null,
        writeGate: 'open',
        errorCode: null,
        message: null,
        detectedSchemaVersion: CURRENT_SCHEMA_VERSION,
        expectedSchemaVersion: CURRENT_SCHEMA_VERSION
      },
      security: UNLOCKED_SEC,
      settings: DEFAULT_APP_SETTINGS,
      dataSources: []
    }
  }

  it('bumps snapshotRevision on refreshQuotesNow and handleQuotesUpdated when quotes or FX change', async () => {
    let nextRefreshResult: QuoteRefreshResult = {
      updatedCount: 2,
      failedCount: 0,
      fxUpdatedCount: 0,
      offlineMode: false,
      proxyMode: 'system',
      refreshedAt: '2026-12-15T08:00:00.000Z',
      errors: [],
      ledgerGeneration: 1
    }

    const mockApi = {
      getBootstrapState: vi.fn(async (): Promise<IpcResult<BootstrapState>> => ({
        ok: true,
        data: makeBootstrap(1)
      })),
      refreshQuotesNow: vi.fn(async (): Promise<IpcResult<QuoteRefreshResult>> => ({
        ok: true,
        data: nextRefreshResult
      })),
      getOverview: vi.fn(async () => ({ ok: false as const, error: 'NOT_FOUND' as const, message: '' }))
    } as unknown as FolioApi

    const createAppStore = await loadCreateAppStore()
    const store = createAppStore(() => mockApi)
    await store.getState().bootstrap()
    const rev0 = store.getState().snapshotRevision

    // Updated quotes -> bumps snapshotRevision
    await store.getState().refreshQuotesNow()
    expect(store.getState().snapshotRevision).toBe(rev0 + 1)

    // Zero quote & zero FX updates -> does NOT bump snapshotRevision
    nextRefreshResult = {
      ...nextRefreshResult,
      updatedCount: 0,
      fxUpdatedCount: 0
    }
    await store.getState().refreshQuotesNow()
    expect(store.getState().snapshotRevision).toBe(rev0 + 1)

    // Main-process push event with FX update -> bumps snapshotRevision
    store.getState().handleQuotesUpdated({
      updatedCount: 0,
      failedCount: 0,
      fxUpdatedCount: 1,
      offlineMode: false,
      proxyMode: 'system',
      refreshedAt: '2026-12-15T08:05:00.000Z',
      errors: [],
      ledgerGeneration: 1
    })
    expect(store.getState().snapshotRevision).toBe(rev0 + 2)

    // Stale ledgerGeneration broadcast -> ignored
    store.getState().handleQuotesUpdated({
      updatedCount: 5,
      failedCount: 0,
      fxUpdatedCount: 2,
      offlineMode: false,
      proxyMode: 'system',
      refreshedAt: '2026-12-15T08:06:00.000Z',
      errors: [],
      ledgerGeneration: 999
    })
    expect(store.getState().snapshotRevision).toBe(rev0 + 2)
  })
})
