import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AnnualAttributionReport } from '../src/shared/types/domain'
import { IPC_CHANNELS, type IpcResult } from '../src/shared/types/ipc'
import {
  ANNUAL_ATTRIBUTION_PRIVACY_MASK,
  formatAnnualAttributionCsv,
  formatAnnualAttributionMarkdown
} from '../src/shared/engine/annualAttribution'
import { FX_SCALE, PRICE_SCALE, QTY_SCALE } from '../src/shared/engine/money'
import type { SqliteEngine } from '../src/main/db/engine'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../src/main/db/profiles'
import { createRepositories, type DomainRepositories } from '../src/main/db/repositories'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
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

function makeTempDir(prefix = 'hf-v160-attr-'): string {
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

async function createV160Harness(nowProvider: () => Date = () => FIXED_NOW) {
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
    nowProvider: () => nowProvider().getTime()
  })

  const marketCacheDb = new MarketCacheDb(
    path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'),
    { nowProvider }
  )
  cacheDbsToClose.push(marketCacheDb)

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
        dossier: repos.dossier
      })
  })
  mcpServicesToStop.push(mcpService)

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.6.0-test',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteService,
    quoteSessionClient,
    notifier,
    broadcaster,
    dialogs,
    mcpService,
    marketCacheDb,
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
    engine
  }
}

function seedMultiCurrencyAttributionScenario(repos: DomainRepositories, engine: SqliteEngine) {
  const portfolio = repos.portfolio
  const groups = portfolio.listGroups()
  const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]

  const usAccount = portfolio.upsertAccount({
    name: 'Secret Brokerage 8362517',
    institution: 'Canary Broker 8362517',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: invGroup.id
  })

  const hkAccount = portfolio.upsertAccount({
    name: 'HK Cash Broker',
    institution: 'HK Securities',
    accountType: 'broker',
    defaultCurrency: 'HKD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: invGroup.id
  })

  const aapl = portfolio.upsertAsset({
    symbol: 'AAPL',
    market: 'US',
    assetClass: 'equity_us',
    name: 'Canary US Stock',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'manual',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: usAccount.id,
    groupId: invGroup.id
  })

  const tencent = portfolio.upsertAsset({
    symbol: '00700',
    market: 'HK',
    assetClass: 'equity_hk',
    name: 'Tencent Holdings',
    currency: 'HKD',
    priceUnit: 'share',
    quoteMode: 'manual',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: hkAccount.id,
    groupId: invGroup.id
  })

  // Seed historical FX rates: USD/CNY moves 7.00 -> 7.20; HKD/CNY moves 0.90 -> 0.92
  engine.run(
    `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source) VALUES
      ('USD/CNY', '2024-06-01', ?, 'test_seed'),
      ('USD/CNY', '2025-12-31', ?, 'test_seed'),
      ('USD/CNY', '2026-06-10', ?, 'test_seed'),
      ('USD/CNY', '2026-12-14', ?, 'test_seed'),
      ('HKD/CNY', '2025-12-31', ?, 'test_seed'),
      ('HKD/CNY', '2026-12-14', ?, 'test_seed')`,
    Math.round(7.0 * FX_SCALE),
    Math.round(7.0 * FX_SCALE),
    Math.round(7.1 * FX_SCALE),
    Math.round(7.2 * FX_SCALE),
    Math.round(0.9 * FX_SCALE),
    Math.round(0.92 * FX_SCALE)
  )

  portfolio.setManualFxOverride('USD/CNY', Math.round(7.2 * FX_SCALE))
  portfolio.setManualFxOverride('HKD/CNY', Math.round(0.92 * FX_SCALE))

  // Seed 2024 opening deposit + long-term HK lot (held > 365 days)
  portfolio.recordTrade({
    eventType: 'DEPOSIT',
    eventDate: '2024-06-01',
    accountId: usAccount.id,
    linkCashAccount: true,
    grossAmountMinor: 8_362_517, // USD 83,625.17 canary amount!
    currency: 'USD',
    txFxRateMicros: Math.round(7.0 * FX_SCALE)
  })
  portfolio.recordTrade({
    eventType: 'DEPOSIT',
    eventDate: '2024-06-01',
    accountId: hkAccount.id,
    linkCashAccount: true,
    grossAmountMinor: 10_000_000, // HKD 100,000.00
    currency: 'HKD',
    txFxRateMicros: Math.round(0.9 * FX_SCALE)
  })

  // Long-term HK buy in 2024: 100 shares @ HKD 300
  portfolio.recordTrade({
    eventType: 'BUY',
    eventDate: '2024-06-05',
    accountId: hkAccount.id,
    assetId: tencent.id,
    linkCashAccount: true,
    quantityScaled: 100 * QTY_SCALE,
    unitPriceScaled: 300 * PRICE_SCALE,
    grossAmountMinor: 3_000_000,
    feeMinor: 10_000,
    currency: 'HKD',
    txFxRateMicros: Math.round(0.9 * FX_SCALE)
  })

  // US stock AAPL buy on 2026-02-01: 100 shares @ USD 200.00
  portfolio.recordTrade({
    eventType: 'BUY',
    eventDate: '2026-02-01',
    accountId: usAccount.id,
    assetId: aapl.id,
    linkCashAccount: true,
    quantityScaled: 100 * QTY_SCALE,
    unitPriceScaled: 200 * PRICE_SCALE,
    grossAmountMinor: 2_000_000,
    feeMinor: 500,
    currency: 'USD',
    txFxRateMicros: Math.round(7.05 * FX_SCALE)
  })

  // US stock AAPL loss sale on 2026-06-10: 50 shares @ USD 180.00 (short-term loss)
  portfolio.recordTrade({
    eventType: 'SELL',
    eventDate: '2026-06-10',
    accountId: usAccount.id,
    assetId: aapl.id,
    linkCashAccount: true,
    quantityScaled: 50 * QTY_SCALE,
    unitPriceScaled: 180 * PRICE_SCALE,
    grossAmountMinor: 900_000,
    feeMinor: 500,
    currency: 'USD',
    txFxRateMicros: Math.round(7.1 * FX_SCALE)
  })

  // US stock AAPL replacement buy 12 days later on 2026-06-22 -> triggers US 30-day Wash Sale Flag!
  portfolio.recordTrade({
    eventType: 'BUY',
    eventDate: '2026-06-22',
    accountId: usAccount.id,
    assetId: aapl.id,
    linkCashAccount: true,
    quantityScaled: 50 * QTY_SCALE,
    unitPriceScaled: 182 * PRICE_SCALE,
    grossAmountMinor: 910_000,
    feeMinor: 500,
    currency: 'USD',
    txFxRateMicros: Math.round(7.1 * FX_SCALE)
  })

  // Long-term HK partial sell on 2026-08-15 (held > 365 days): 50 shares @ HKD 420
  portfolio.recordTrade({
    eventType: 'SELL',
    eventDate: '2026-08-15',
    accountId: hkAccount.id,
    assetId: tencent.id,
    linkCashAccount: true,
    quantityScaled: 50 * QTY_SCALE,
    unitPriceScaled: 420 * PRICE_SCALE,
    grossAmountMinor: 2_100_000,
    feeMinor: 8_000,
    currency: 'HKD',
    txFxRateMicros: Math.round(0.91 * FX_SCALE)
  })

  // US Dividend without explicit tax -> triggers informational 10% US dividend withholding estimate
  portfolio.recordTrade({
    eventType: 'DIVIDEND',
    eventDate: '2026-09-01',
    accountId: usAccount.id,
    assetId: aapl.id,
    linkCashAccount: true,
    grossAmountMinor: 50_000, // USD 500.00
    taxMinor: 0,
    currency: 'USD',
    txFxRateMicros: Math.round(7.15 * FX_SCALE)
  })

  // Recent rebalance buy within 30d of 2026-12-14 -> tracked in rebalance execution progress
  portfolio.recordTrade({
    eventType: 'BUY',
    eventDate: '2026-12-01',
    accountId: usAccount.id,
    assetId: aapl.id,
    linkCashAccount: true,
    quantityScaled: 20 * QTY_SCALE,
    unitPriceScaled: 210 * PRICE_SCALE,
    grossAmountMinor: 420_000,
    feeMinor: 200,
    currency: 'USD',
    txFxRateMicros: Math.round(7.2 * FX_SCALE),
    note: 'Rebalance buy'
  })

  // Opening close quote on 2025-12-31 for Tencent (held since 2024-06-05)
  portfolio.recordPriceObservation({
    instrumentId: tencent.instrumentId!,
    tradeDate: '2025-12-31',
    observedAt: '2025-12-31T08:00:00.000Z',
    priceScaled: 300 * PRICE_SCALE,
    currency: 'HKD',
    priceUnit: 'share',
    priceType: 'close',
    source: 'test_seed'
  })

  // Current prices on 2026-12-14
  portfolio.setManualQuoteOverride(aapl.id, 225 * PRICE_SCALE)
  portfolio.setManualQuoteOverride(tencent.id, 450 * PRICE_SCALE)

  // Save asset_class rebalance target (50% US, 20% HK, 30% Cash)
  portfolio.saveRebalanceTarget({
    groupScopeKey: 'ALL',
    targetLevel: 'asset_class',
    templateName: 'Global Balanced',
    targetWeightsBps: {
      equity_us: 5000,
      equity_hk: 2000,
      cash: 3000
    },
    driftThresholdBps: 200,
    minTradeMinor: 100_000
  })

  // Seed clean snapshots for TWR & XIRR calculation across 2026 (aligned to actual holdings + cash)
  // 2025-12-31: USD cash 8,362,517 * 7.0 (58,537,619) + HKD cash 6,990,000 * 0.9 (6,291,000) + 100 * 00700 @ 300 * 0.9 (2,700,000) = 67,528,619
  // 2026-12-14: USD cash 5,980,817 * 7.2 (43,061,882) + 120 * AAPL @ 225 * 7.2 (19,440,000) + HKD cash 9,082,000 * 0.92 (8,355,440) + 50 * 00700 @ 450 * 0.92 (2,070,000) = 72,927,322
  const snapRows = [
    {
      id: 'snap-2025-12-31',
      date: '2025-12-31',
      nw: 67_528_619,
      cf: 0,
      usdFx: 7.0,
      hkdFx: 0.9,
      prices: { [tencent.id]: 300 * PRICE_SCALE }
    },
    {
      id: 'snap-2026-06-30',
      date: '2026-06-30',
      nw: 70_200_000,
      cf: 0,
      usdFx: 7.1,
      hkdFx: 0.91,
      prices: {}
    },
    {
      id: 'snap-2026-12-14',
      date: '2026-12-14',
      nw: 72_927_322,
      cf: 0,
      usdFx: 7.2,
      hkdFx: 0.92,
      prices: { [aapl.id]: 225 * PRICE_SCALE, [tencent.id]: 450 * PRICE_SCALE }
    }
  ]
  for (const s of snapRows) {
    engine.run(
      `INSERT OR REPLACE INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version,
        valuation_as_of, total_assets_minor, total_liabilities_minor,
        net_worth_minor, bod_external_cashflow_minor, nav_unit_micros,
        recalc_dirty, valuation_audit_json
      ) VALUES (?, 'investment', 'ALL', ?, 'CNY', 1, ?, ?, 0, ?, ?, NULL, 0, ?)`,
      s.id,
      s.date,
      `${s.date}T16:00:00.000Z`,
      s.nw,
      s.nw,
      s.cf,
      JSON.stringify({
        assetPricesScaled: s.prices,
        fxRatesMicros: {
          'USD/CNY': Math.round(s.usdFx * FX_SCALE),
          'HKD/CNY': Math.round(s.hkdFx * FX_SCALE)
        }
      })
    )
  }

  return { usAccount, hkAccount, aapl, tencent }
}

describe('v1.6.0 Annual Portfolio Attribution, Tax P&L, Wash Sale & Rebalance Progress Integration', () => {
  it('1. computes DB -> attribution helper -> IPC -> preload folioApi end-to-end with reconciliation, FX, FIFO, wash sale & rebalance progress', async () => {
    const h = await createV160Harness()
    seedMultiCurrencyAttributionScenario(h.repos, h.engine)

    // Invoke via sandboxed preload bridge
    const res = await h.folioApi.getAnnualAttribution({
      period: 2026,
      scope: 'investment',
      groupScopeKey: 'ALL',
      usDividendWithholdingRateBps: 1000,
      rebalanceLookbackDays: 30
    })

    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('expected ok')
    const report = res.data

    expect(report.period).toBe(2026)
    expect(report.periodStartDate).toBe('2026-01-01')
    expect(report.periodEndDate).toBe('2026-12-14')
    expect(report.baseCurrency).toBe('CNY')
    expect(report.reconcilesExactly).toBe(true)
    expect(
      report.marketPriceContributionMinor +
        report.fxCurrencyContributionMinor +
        report.dividendInterestMinor +
        report.feesAndWithholdingTaxMinor +
        report.reconciliationResidualMinor
    ).toBe(report.totalGainMinor)

    // TWR & XIRR computed from clean 2026 snapshots; zero external cashflow in 2026 => 0 bps timing gap
    expect(report.twrBps).not.toBeNull()
    expect(report.xirrBps).not.toBeNull()
    expect(report.periodMwrBps).toBe(report.twrBps)
    expect(report.timingCashflowGapBps).toBe(0)

    // Multi-currency FX breakdown includes USD and HKD with positive FX gains
    const usdFx = report.fxBreakdown.find((f) => f.currency === 'USD')
    const hkdFx = report.fxBreakdown.find((f) => f.currency === 'HKD')
    expect(usdFx).toBeDefined()
    expect(hkdFx).toBeDefined()
    expect(usdFx!.fxGainMinor).toBeGreaterThan(0)
    expect(hkdFx!.fxGainMinor).toBeGreaterThan(0)

    // Realized P&L by market: US short-term loss + HK long-term gain
    const usRealized = report.realizedPnl.byMarketMap.US
    const hkRealized = report.realizedPnl.byMarketMap.HK
    expect(usRealized.closedLotsCount).toBe(1)
    expect(usRealized.shortTermGainMinor).toBeLessThan(0)
    expect(usRealized.longTermGainMinor).toBe(0)
    expect(usRealized.grossDividendsMinor).toBeGreaterThan(0)
    expect(usRealized.estimatedWithholdingTaxMinor).toBeGreaterThan(0)
    expect(report.estimatedUsWithholdingTaxMinor).toBe(usRealized.estimatedWithholdingTaxMinor)

    expect(hkRealized.closedLotsCount).toBe(1)
    expect(hkRealized.longTermGainMinor).toBeGreaterThan(0)
    expect(hkRealized.shortTermGainMinor).toBe(0)

    // US 30-day Wash Sale Flag detected for AAPL (+12d replacement buy)
    expect(report.washSaleFlags).toHaveLength(1)
    expect(report.washSaleFlags[0].symbol).toBe('AAPL')
    expect(report.washSaleFlags[0].saleDate).toBe('2026-06-10')
    expect(report.washSaleFlags[0].replacementBuyDate).toBe('2026-06-22')
    expect(report.washSaleFlags[0].daysApart).toBe(12)
    expect(report.washSaleFlags[0].windowDirection).toBe('post_sale')
    expect(report.washSaleFlags[0].estimatedDisallowedLossMinor).toBeGreaterThan(0)
    expect(report.taxDisclaimer.en).toContain('NOT tax')
    expect(report.taxDisclaimer.zh).toContain('不构成税务')

    // Rebalance execution progress attached from saved asset_class targets
    expect(report.rebalanceProgress).toBeDefined()
    expect(report.rebalanceProgress!.alignmentScore).toBeGreaterThanOrEqual(0)
    expect(report.rebalanceProgress!.alignmentScore).toBeLessThanOrEqual(100)
    expect(report.rebalanceProgress!.totalRecentRebalanceTradesCount).toBeGreaterThanOrEqual(1)
    const usBucket = report.rebalanceProgress!.buckets.find((b) => b.bucketKey === 'equity_us')
    expect(usBucket).toBeDefined()
    expect(usBucket!.recentRebalanceTradesCount).toBeGreaterThanOrEqual(1)

    // Also supports trailing_12m & all_time periods and rejects invalid Zod input
    const ttmRes = await h.invoke<AnnualAttributionReport>(
      IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION,
      { period: 'trailing_12m' }
    )
    expect(ttmRes.ok).toBe(true)

    const allTimeRes = await h.invoke<AnnualAttributionReport>(
      IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION,
      { period: 'all_time' }
    )
    expect(allTimeRes.ok).toBe(true)

    const invalidRes = await h.invoke(IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION, {
      period: 1800
    })
    expect(invalidRes.ok).toBe(false)
    if (!invalidRes.ok) {
      expect(invalidRes.error).toBe('VALIDATION_ERROR')
    }
  })

  it('2. registers MCP tool #34 get_annual_attribution across all 3 access modes with strict privacy_ratio_only zero-amount canary and lock gate', async () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(21)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(63)
    expect(Object.keys(MCP_TOOL_METADATA)).toHaveLength(63)
    expect(getMcpToolCategory('get_annual_attribution')).toBe('read')

    const h = await createV160Harness()
    seedMultiCurrencyAttributionScenario(h.repos, h.engine)

    // Mode 1: privacy_ratio_only -> ZERO *Minor fields, ZERO canary amounts/names, keeps bps/counts/alignmentScore/washSale symbols & daysApart
    await h.mcpService.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })
    const privRes = await h.mcpService.handleReadOnlyToolCall(
      'get_annual_attribution',
      { period: 2026, rebalanceLookbackDays: 30 },
      { callerAuthOk: true }
    )
    expect(privRes.ok).toBe(true)
    if (!privRes.ok) throw new Error('expected ok')

    const privJson = JSON.stringify(privRes.data)
    expect(privJson).not.toMatch(/Minor"|Scaled"|Micros"/)
    expect(privJson).not.toContain('8362517')
    expect(privJson).not.toContain('83,625.17')
    expect(privJson).not.toContain('Secret Brokerage')
    expect(privJson).not.toContain('Canary Broker')
    expect(privJson).not.toContain('Canary US Stock')
    expect(privJson).not.toContain('affectedQuantity')

    expect(privRes.data.mode).toBe('privacy_ratio_only')
    expect(typeof privRes.data.twrBps).toBe('number')
    expect(typeof privRes.data.xirrBps).toBe('number')
    expect(privRes.data.reconcilesExactly).toBe(true)
    const privWashSales = privRes.data.washSaleFlags as Array<Record<string, unknown>>
    expect(privWashSales).toHaveLength(1)
    expect(privWashSales[0].symbol).toBe('AAPL')
    expect(privWashSales[0].daysApart).toBe(12)
    expect(privWashSales[0].realizedLossMinor).toBeUndefined()
    expect(privWashSales[0].estimatedDisallowedLossMinor).toBeUndefined()
    const privRebal = privRes.data.rebalanceProgress as Record<string, unknown>
    expect(typeof privRebal.alignmentScore).toBe('number')
    expect(privRebal.totalPortfolioValueMinor).toBeUndefined()

    // Mode 2: full_amounts -> includes monetary minor units
    await h.mcpService.updateSettings({ enabled: true, accessMode: 'full_amounts' })
    const fullRes = await h.mcpService.handleReadOnlyToolCall(
      'get_annual_attribution',
      { period: 2026 },
      { callerAuthOk: true }
    )
    expect(fullRes.ok).toBe(true)
    if (!fullRes.ok) throw new Error('expected ok')
    expect(typeof fullRes.data.totalGainMinor).toBe('number')
    expect(typeof fullRes.data.endNetWorthMinor).toBe('number')

    // Mode 3: full_control -> allowed as read tool without approval gate
    await h.mcpService.updateSettings({ enabled: true, accessMode: 'full_control' })
    const ctrlRes = await h.mcpService.handleToolCall(
      'get_annual_attribution',
      { period: 2026 },
      { callerAuthOk: true }
    )
    expect(ctrlRes.ok).toBe(true)

    // Vault lock enforcement (both IPC and MCP must reject with LOCKED)
    await h.invoke(IPC_CHANNELS.SECURITY_SETUP_PIN, { pin: '246810' })
    await h.invoke(IPC_CHANNELS.SECURITY_LOCK)
    const lockedIpc = await h.folioApi.getAnnualAttribution({ period: 2026 })
    expect(lockedIpc.ok).toBe(false)
    if (!lockedIpc.ok) {
      expect(lockedIpc.error).toBe('LOCKED')
    }
    const lockedMcp = await h.mcpService.handleToolCall(
      'get_annual_attribution',
      { period: 2026 },
      { callerAuthOk: true }
    )
    expect(lockedMcp.ok).toBe(false)
    if (!lockedMcp.ok) {
      expect(lockedMcp.code).toBe('LOCKED_OR_REVOKED')
    }
  })

  it('3. produces privacy-safe CSV and Markdown exports with zero monetary digit leakage when privacyMask=true', async () => {
    const h = await createV160Harness()
    seedMultiCurrencyAttributionScenario(h.repos, h.engine)
    const res = await h.folioApi.getAnnualAttribution({ period: 2026 })
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('expected ok')
    const report = res.data

    for (const locale of ['zh-CN', 'en'] as const) {
      const maskedCsv = formatAnnualAttributionCsv(report, locale, {
        privacyMask: true,
        includeUtf8Bom: true
      })
      const unmaskedCsv = formatAnnualAttributionCsv(report, locale, { privacyMask: false })
      const maskedMd = formatAnnualAttributionMarkdown(report, locale, { privacyMask: true })
      const unmaskedMd = formatAnnualAttributionMarkdown(report, locale, { privacyMask: false })

      expect(maskedCsv.startsWith('\uFEFF')).toBe(true)
      expect(maskedCsv).toContain(ANNUAL_ATTRIBUTION_PRIVACY_MASK)
      expect(maskedCsv).toContain('AAPL')
      expect(maskedCsv).toContain('+12d')
      expect(maskedCsv).not.toContain('729273.22')
      expect(maskedCsv).not.toContain('729,273.22')

      expect(maskedMd).toContain(ANNUAL_ATTRIBUTION_PRIVACY_MASK)
      expect(maskedMd).toContain('AAPL')
      expect(maskedMd).toContain('+12d')
      expect(maskedMd).not.toContain('729,273.22')
      expect(maskedMd).not.toContain('675,286.19')

      expect(unmaskedCsv).toContain('729273.22')
      expect(unmaskedMd).toContain('729,273.22')
    }
  })
})
