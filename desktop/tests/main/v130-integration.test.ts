import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS, type IpcResult } from '../../src/shared/types/ipc'
import type {
  Market,
  MarketBreadthAndSectorsSnapshot,
  OhlcvBarRecord,
  ProfileId,
  QuantBacktestResult,
  ScreeningFunnelResult
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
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

function makeTempDir(prefix = 'hf-v130-int-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeConfirmedBars(opts: {
  symbol: string
  market: Market
  currency: 'CNY' | 'USD'
  count: number
  startPrice: number
  driftPerBar: number
  oscillation?: number
  startDateIso?: string
  includeProvisionalLastBar?: boolean
}): OhlcvBarRecord[] {
  const bars: OhlcvBarRecord[] = []
  const start = new Date(`${opts.startDateIso ?? '2026-03-02'}T00:00:00.000Z`)
  let dayOffset = 0
  let px = opts.startPrice
  const osc = opts.oscillation ?? 0

  while (bars.length < opts.count) {
    const d = new Date(start.getTime() + dayOffset * 86_400_000)
    dayOffset += 1
    const dow = d.getUTCDay()
    if (dow === 0 || dow === 6) continue

    const idx = bars.length
    const wave = osc !== 0 ? Math.sin(idx * 0.35) * osc : 0
    px = Math.max(1, Number((px + opts.driftPerBar + wave).toFixed(3)))
    const open = Math.max(1, Number((px - opts.driftPerBar * 0.4).toFixed(3)))
    const high = Number((Math.max(open, px) * 1.015).toFixed(3))
    const low = Math.max(0.5, Number((Math.min(open, px) * 0.985).toFixed(3)))
    bars.push({
      symbol: opts.symbol,
      market: opts.market,
      barDate: d.toISOString().slice(0, 10),
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(px),
      adjCloseScaled: toScaledPrice(px),
      volume: 120_000 + idx * 500,
      turnoverMinor: null,
      turnoverRatePct: 1.5,
      adjMode: 'qfq',
      currency: opts.currency,
      source: 'mock_test',
      barStatus: 'confirmed',
      fetchedAt: FIXED_NOW.toISOString()
    })
  }

  if (opts.includeProvisionalLastBar) {
    const lastDate = new Date(`${bars[bars.length - 1].barDate}T00:00:00.000Z`)
    let nextDate = new Date(lastDate.getTime() + 86_400_000)
    while (nextDate.getUTCDay() === 0 || nextDate.getUTCDay() === 6) {
      nextDate = new Date(nextDate.getTime() + 86_400_000)
    }
    const spike = Number((px * 1.35).toFixed(3))
    bars.push({
      symbol: opts.symbol,
      market: opts.market,
      barDate: nextDate.toISOString().slice(0, 10),
      openScaled: toScaledPrice(spike),
      highScaled: toScaledPrice(spike),
      lowScaled: toScaledPrice(spike),
      closeScaled: toScaledPrice(spike),
      adjCloseScaled: toScaledPrice(spike),
      volume: 500_000,
      turnoverMinor: null,
      turnoverRatePct: 4.0,
      adjMode: 'qfq',
      currency: opts.currency,
      source: 'mock_test',
      barStatus: 'provisional',
      fetchedAt: FIXED_NOW.toISOString()
    })
  }

  return bars
}

afterEach(() => {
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

async function createV130Harness(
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

  let fetchCalls = 0
  const mockSession: ElectronSessionLike = {
    setProxy: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async (url: string) => {
      fetchCalls += 1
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

  const mockWebContents: WebContentsSenderLike = {
    isDestroyed: () => false,
    send: vi.fn()
  }
  const broadcaster = createWindowEventBroadcaster(() => mockWebContents)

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
    storagePaths.marketCacheDbPath ?? path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'),
    { nowProvider: nowFn }
  )

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.3.0',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
    marketCacheDb,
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
    guard,
    profileManager,
    repos,
    marketCacheDb,
    quoteSessionClient,
    runtime,
    invoke,
    getFetchCalls: () => fetchCalls
  }
}

describe('Gildstep v1.3.0 End-to-End IPC Integration: Market Breadth & Sectors, 5-Tier Screening Funnel & Walk-Forward Backtesting', () => {
  it('wires MARKET_BREADTH_SECTORS_GET with EastMoney boards, cached OHLCV CN/US breadth, personal direct+lookthrough overlay, proxy guard & lock guard', async () => {
    let nowMs = FIXED_NOW.getTime()
    const h = await createV130Harness({
      nowProvider: () => new Date(nowMs),
      fetchHandler: (url) => {
        if (url.includes('fs=m:90+t:2+f:!50')) {
          return new Response(
            JSON.stringify({
              rc: 0,
              data: {
                total: 2,
                diff: [
                  {
                    f12: 'BK1036',
                    f14: '半导体',
                    f3: 3.42,
                    f62: 2_850_000_000,
                    f104: 92,
                    f105: 18,
                    f128: '中芯国际',
                    f140: '688981'
                  },
                  {
                    f12: 'BK0477',
                    f14: '酿酒行业',
                    f3: 1.25,
                    f62: 910_000_000,
                    f104: 28,
                    f105: 10,
                    f128: '贵州茅台',
                    f140: '600519'
                  }
                ]
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url.includes('fs=m:90+t:3+f:!50')) {
          return new Response(
            JSON.stringify({
              rc: 0,
              data: {
                total: 1,
                diff: [
                  {
                    f12: 'BK0800',
                    f14: '算力芯片概念',
                    f3: 4.15,
                    f62: 3_400_000_000,
                    f104: 75,
                    f105: 12,
                    f128: '中芯国际',
                    f140: '688981'
                  }
                ]
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response('{}', { status: 404 })
      }
    })

    expect(h.runtime.getMarketBreadthService()).toBeDefined()

    // Seed direct holding (600519) + broad ETF (510300) disclosing 688981 for look-through overlap
    const group = h.repos.portfolio.listGroups()[0]!
    const acc = h.repos.portfolio.upsertAccount({
      name: 'CN Broker',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: group.id
    })
    const moutai = h.repos.portfolio.upsertAsset({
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
      groupId: group.id
    })
    const etf300 = h.repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: group.id
    })
    h.repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: acc.id,
      assetId: moutai.id,
      quantityScaled: toScaledQty(20),
      unitPriceScaled: toScaledPrice(1500),
      grossAmountMinor: toMinorUnits(30_000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkCashAccount: false
    })
    h.repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: acc.id,
      assetId: etf300.id,
      quantityScaled: toScaledQty(10_000),
      unitPriceScaled: toScaledPrice(7),
      grossAmountMinor: toMinorUnits(70_000, 'CNY'),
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
        prevCloseScaled: toScaledPrice(1480),
        changeBps: 135,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00Z',
        fetchedAt: '2026-12-14T07:05:00Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etf300.id,
        officialPriceScaled: toScaledPrice(7),
        prevCloseScaled: toScaledPrice(6.95),
        changeBps: 72,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00Z',
        fetchedAt: '2026-12-14T07:05:00Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    h.repos.portfolio.importFundDisclosure({
      fundSymbol: '510300',
      fundName: '沪深300ETF',
      reportPeriod: '2026Q3',
      disclosedAt: '2026-10-25',
      holdings: [
        {
          rank: 1,
          underlyingSymbol: '688981',
          underlyingName: '中芯国际',
          market: 'CN_A',
          weightBps: 1000
        }
      ]
    })

    // Seed confirmed cached OHLCV bars for CN_A and US breadth stats
    h.marketCacheDb.upsertBars([
      ...makeConfirmedBars({
        symbol: '600519',
        market: 'CN_A',
        currency: 'CNY',
        count: 65,
        startPrice: 1350,
        driftPerBar: 2.5
      }),
      ...makeConfirmedBars({
        symbol: 'NVDA',
        market: 'US',
        currency: 'USD',
        count: 65,
        startPrice: 110,
        driftPerBar: 0.6
      }),
      ...makeConfirmedBars({
        symbol: 'LLY',
        market: 'US',
        currency: 'USD',
        count: 65,
        startPrice: 920,
        driftPerBar: -1.8
      })
    ])

    // 1. Live IPC call -> parses industry & concept boards + personal direct & look-through overlays + CN/US breadth
    const firstRes = await h.invoke<MarketBreadthAndSectorsSnapshot>(
      IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET,
      {}
    )
    expect(firstRes.ok).toBe(true)
    if (!firstRes.ok) return
    expect(firstRes.data.offlineFallback).toBe(false)
    expect(firstRes.data.sectors).toHaveLength(2)
    expect(firstRes.data.concepts).toHaveLength(1)
    expect(h.getFetchCalls()).toBe(2)

    const baijiu = firstRes.data.sectors.find((s) => s.code === 'BK0477')!
    expect(baijiu.userDirectSymbols).toContain('600519')
    expect(baijiu.userExposureBps).toBe(3000) // 30k / 100k = 30%

    const semi = firstRes.data.sectors.find((s) => s.code === 'BK1036')!
    expect(semi.userLookThroughOverlap).toBe(true)
    expect(semi.userExposureBps).toBe(700) // 70% ETF * 10% weight = 7%

    const cnBreadth = firstRes.data.breadth.find((b) => b.market === 'CN_A')!
    const usBreadth = firstRes.data.breadth.find((b) => b.market === 'US')!
    expect(cnBreadth.aboveMa20Pct).toBe(100)
    expect(cnBreadth.aboveMa60Pct).toBe(100)
    expect(cnBreadth.newHigh60dCount).toBe(1)
    expect(cnBreadth.risingCount).toBe(120) // 92 + 28
    expect(usBreadth.aboveMa20Pct).toBe(50)
    expect(usBreadth.aboveMa60Pct).toBe(50)
    expect(usBreadth.newHigh60dCount).toBe(1)
    expect(usBreadth.newLow60dCount).toBe(1)

    // 2. Break proxy readiness: cached read within 15m TTL MUST still succeed with 0 extra fetches;
    //    forceRefresh: true MUST fail closed with PROXY_UNREACHABLE!
    await expect(
      h.quoteSessionClient.applyProxyConfig({ mode: 'custom', protocol: 'http', host: '', port: 0 })
    ).rejects.toThrow()
    expect(h.quoteSessionClient.isProxyReady()).toBe(false)

    const cachedRes = await h.invoke<MarketBreadthAndSectorsSnapshot>(
      IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET,
      { forceRefresh: false }
    )
    expect(cachedRes.ok).toBe(true)
    expect(h.getFetchCalls()).toBe(2)

    const forcedWhileBroken = await h.invoke<MarketBreadthAndSectorsSnapshot>(
      IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET,
      { forceRefresh: true }
    )
    expect(forcedWhileBroken.ok).toBe(false)
    if (!forcedWhileBroken.ok) {
      expect(forcedWhileBroken.error).toBe('PROXY_UNREACHABLE')
    }

    // 3. Restore proxy, advance clock past 15m TTL -> refetches cleanly
    await h.quoteSessionClient.applyProxyConfig({
      mode: 'direct',
      protocol: 'http',
      host: '',
      port: 0
    })
    nowMs += 16 * 60_000
    const refreshed = await h.invoke<MarketBreadthAndSectorsSnapshot>(
      IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET
    )
    expect(refreshed.ok).toBe(true)
    expect(h.getFetchCalls()).toBe(4)

    // 4. Locking the vault blocks both v1.3.0 IPC channels
    await h.guard.setupPin('123456')
    h.guard.lock()
    const lockedBreadth = await h.invoke(IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET)
    const lockedFunnel = await h.invoke(IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL, {})
    expect(lockedBreadth.ok).toBe(false)
    expect(lockedFunnel.ok).toBe(false)
    if (!lockedBreadth.ok) expect(lockedBreadth.error).toBe('LOCKED')
    if (!lockedFunnel.ok) expect(lockedFunnel.error).toBe('LOCKED')
  })

  it('wires QUANT_RUN_SCREENING_FUNNEL across L1–L4 tiers with US sector presets, look-through overlap, and real obligation-reserve safety', async () => {
    const h = await createV130Harness()
    const group = h.repos.portfolio.listGroups()[0]!

    // Cash account with 10,000 CNY deposit + credit card bill of 4,000 CNY due in 10 days => 6,000 CNY investable
    const cashAcc = h.repos.portfolio.upsertAccount({
      name: 'CMB Bank',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: group.id
    })
    const cardAcc = h.repos.portfolio.upsertAccount({
      name: 'CMB Credit',
      institution: 'CMB',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: group.id
    })
    const brokerAcc = h.repos.portfolio.upsertAccount({
      name: 'Broker Account',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: group.id
    })

    h.repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: cashAcc.id,
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkCashAccount: true
    })

    const card = h.repos.obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: 'CMB Visa',
      issuer: 'CMB',
      last4: '4321',
      creditLimitMinor: toMinorUnits(50_000, 'CNY'),
      currency: 'CNY',
      calendarTz: 'Asia/Shanghai',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 24,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: cashAcc.id,
      repayMode: 'manual',
      remindDays: [3],
      remindTimeHhmm: '09:00',
      active: true
    })
    h.repos.obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-12',
      statementDate: '2026-12-05',
      dueDate: '2026-12-24',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: cashAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(4_000, 'CNY'),
      adjustmentsMinor: 0,
      unbilledAmountMinor: 0
    })

    // Holdings: 600519 (40%) + 510300 ETF (60%) with disclosure holding 688981 (20% of ETF => 12% look-through!)
    const moutai = h.repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerAcc.id,
      groupId: group.id
    })
    const etf300 = h.repos.portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerAcc.id,
      groupId: group.id
    })
    h.repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: brokerAcc.id,
      assetId: moutai.id,
      quantityScaled: toScaledQty(40),
      unitPriceScaled: toScaledPrice(1000),
      grossAmountMinor: toMinorUnits(40_000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkCashAccount: false
    })
    h.repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-10-01',
      accountId: brokerAcc.id,
      assetId: etf300.id,
      quantityScaled: toScaledQty(15_000),
      unitPriceScaled: toScaledPrice(4),
      grossAmountMinor: toMinorUnits(60_000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkCashAccount: false
    })
    h.repos.portfolio.saveQuotesBatch([
      {
        assetId: moutai.id,
        officialPriceScaled: toScaledPrice(1000),
        prevCloseScaled: toScaledPrice(995),
        changeBps: 50,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00Z',
        fetchedAt: '2026-12-14T07:05:00Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etf300.id,
        officialPriceScaled: toScaledPrice(4),
        prevCloseScaled: toScaledPrice(3.98),
        changeBps: 50,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T07:00:00Z',
        fetchedAt: '2026-12-14T07:05:00Z',
        navDate: null,
        source: 'mock',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    h.repos.portfolio.importFundDisclosure({
      fundSymbol: '510300',
      fundName: '沪深300ETF',
      reportPeriod: '2026Q3',
      disclosedAt: '2026-10-25',
      holdings: [
        {
          rank: 1,
          underlyingSymbol: '688981',
          underlyingName: '中芯国际',
          market: 'CN_A',
          weightBps: 2000
        }
      ]
    })

    // Watchlist item (L2)
    h.repos.portfolio.addWatchlistItem({
      symbol: 'AAPL',
      market: 'US',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })

    // Seed confirmed OHLCV bars (+ 1 provisional bar on NVDA to confirm exclusion!)
    h.marketCacheDb.upsertBars([
      ...makeConfirmedBars({
        symbol: '600519',
        market: 'CN_A',
        currency: 'CNY',
        count: 65,
        startPrice: 950,
        driftPerBar: 1.2
      }),
      ...makeConfirmedBars({
        symbol: '510300',
        market: 'CN_ETF',
        currency: 'CNY',
        count: 65,
        startPrice: 3.6,
        driftPerBar: 0.01
      }),
      ...makeConfirmedBars({
        symbol: 'AAPL',
        market: 'US',
        currency: 'USD',
        count: 65,
        startPrice: 195,
        driftPerBar: 0.45
      }),
      ...makeConfirmedBars({
        symbol: 'NVDA',
        market: 'US',
        currency: 'USD',
        count: 65,
        startPrice: 120,
        driftPerBar: 0.55,
        includeProvisionalLastBar: true
      }),
      ...makeConfirmedBars({
        symbol: '688981',
        market: 'CN_A',
        currency: 'CNY',
        count: 65,
        startPrice: 65,
        driftPerBar: 0.35
      }),
      ...makeConfirmedBars({
        symbol: 'LLY',
        market: 'US',
        currency: 'USD',
        count: 65,
        startPrice: 800,
        driftPerBar: 0.9
      })
    ])

    // 1. Tech/Semi preset with safe planned amount (2,000 CNY <= 60% of 6,000 CNY)
    const techSafeRes = await h.invoke<ScreeningFunnelResult>(
      IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL,
      {
        tiers: ['L1_holdings', 'L2_watchlist', 'L3_core_etfs', 'L4_cn_us_sectors'],
        usSector: 'tech_semi',
        plannedAmountBaseMinor: toMinorUnits(2_000, 'CNY')
      }
    )
    expect(techSafeRes.ok).toBe(true)
    if (!techSafeRes.ok) return

    const r = techSafeRes.data
    expect(r.usSector).toBe('tech_semi')
    expect(r.reserveWindowDays).toBe(30)
    expect(r.personalRealInvestableBaseMinor).toBe(toMinorUnits(6_000, 'CNY'))
    expect(r.coveredWithBarsCount + r.skippedInsufficientCount).toBe(r.totalUniverseCount)
    expect(r.coveragePct).toBe(Math.round((r.coveredWithBarsCount / r.totalUniverseCount) * 100))
    expect(r.degradedNotes.length).toBeGreaterThan(0)

    const candSymbols = r.candidates.map((c) => c.symbol)
    expect(candSymbols).toContain('600519')
    expect(candSymbols).toContain('510300')
    expect(candSymbols).toContain('AAPL')
    expect(candSymbols).toContain('NVDA')
    expect(candSymbols).toContain('688981')
    expect(candSymbols).not.toContain('LLY')

    const moutaiCand = r.candidates.find((c) => c.symbol === '600519')!
    expect(moutaiCand.tier).toBe('L1_holdings')
    expect(moutaiCand.userAlreadyHeld).toBe(true)
    expect(moutaiCand.userWeightBps).toBe(4000)
    expect(moutaiCand.reserveSafetyStatus).toBe('safe')

    const smicCand = r.candidates.find((c) => c.symbol === '688981')!
    expect(smicCand.tier).toBe('L4_cn_us_sectors')
    expect(smicCand.userAlreadyHeld).toBe(false)
    expect(smicCand.lookThroughOverlapBps).toBe(1200) // 60% ETF * 20% = 12%

    const nvdaCand = r.candidates.find((c) => c.symbol === 'NVDA')!
    expect(nvdaCand.cautions.some((c) => /provisional|盘中未收盘/i.test(c))).toBe(true)

    // 2. Caution (>60% of 6,000 CNY) and Shortfall (>6,000 CNY) reserve safety transitions
    const cautionRes = await h.invoke<ScreeningFunnelResult>(
      IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL,
      {
        tiers: ['L4_cn_us_sectors'],
        usSector: 'healthcare',
        plannedAmountBaseMinor: toMinorUnits(4_500, 'CNY')
      }
    )
    expect(cautionRes.ok).toBe(true)
    if (!cautionRes.ok) return
    expect(cautionRes.data.candidates.map((c) => c.symbol)).toEqual(['LLY'])
    expect(cautionRes.data.candidates[0].reserveSafetyStatus).toBe('caution')

    const shortfallRes = await h.invoke<ScreeningFunnelResult>(
      IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL,
      {
        tiers: ['L4_cn_us_sectors'],
        usSector: 'healthcare',
        plannedAmountBaseMinor: toMinorUnits(7_500, 'CNY')
      }
    )
    expect(shortfallRes.ok).toBe(true)
    if (!shortfallRes.ok) return
    expect(shortfallRes.data.candidates[0].reserveSafetyStatus).toBe('shortfall')
  })

  it('wires QUANT_RUN_BACKTEST with enableWalkForward: true end-to-end across sufficient (>=120 bars) and insufficient (<120 bars) OHLCV series', async () => {
    const h = await createV130Harness()

    // Seed 200 confirmed daily bars + 1 provisional bar for 510300, and only 70 bars for 510500
    h.marketCacheDb.upsertBars([
      ...makeConfirmedBars({
        symbol: '510300',
        market: 'CN_ETF',
        currency: 'CNY',
        count: 200,
        startPrice: 3.5,
        driftPerBar: 0.008,
        oscillation: 0.03,
        startDateIso: '2026-01-05',
        includeProvisionalLastBar: true
      }),
      ...makeConfirmedBars({
        symbol: '510500',
        market: 'CN_ETF',
        currency: 'CNY',
        count: 70,
        startPrice: 5.2,
        driftPerBar: 0.01,
        startDateIso: '2026-08-03'
      })
    ])

    // 1. enableWalkForward: true with >= 120 confirmed bars -> computes 70/30 IS/OOS split & robustness verdict
    const wfRes = await h.invoke<QuantBacktestResult>(IPC_CHANNELS.QUANT_RUN_BACKTEST, {
      strategyId: 'ma_trend_filter',
      symbol: '510300',
      market: 'CN_ETF',
      fastMa: 10,
      slowMa: 30,
      enableWalkForward: true
    })
    expect(wfRes.ok).toBe(true)
    if (!wfRes.ok) return
    expect(wfRes.data.walkForward).toBeDefined()
    expect(wfRes.data.walkForward).not.toBeNull()
    const wf = wfRes.data.walkForward!
    expect(wf.splitDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(Number.isFinite(wf.inSampleReturnBps)).toBe(true)
    expect(Number.isFinite(wf.outOfSampleReturnBps)).toBe(true)
    expect(wf.outOfSampleMaxDrawdownBps).toBeLessThanOrEqual(0)
    expect(['robust', 'moderate', 'overfit_risk']).toContain(wf.robustnessVerdict)

    // 2. enableWalkForward: true with < 120 bars -> honestly returns 'insufficient'
    const shortWfRes = await h.invoke<QuantBacktestResult>(IPC_CHANNELS.QUANT_RUN_BACKTEST, {
      strategyId: 'ma_trend_filter',
      symbol: '510500',
      market: 'CN_ETF',
      enableWalkForward: true
    })
    expect(shortWfRes.ok).toBe(true)
    if (!shortWfRes.ok) return
    expect(shortWfRes.data.walkForward).not.toBeNull()
    expect(shortWfRes.data.walkForward!.robustnessVerdict).toBe('insufficient')

    // 3. enableWalkForward omitted / false -> walkForward is null/undefined
    const plainRes = await h.invoke<QuantBacktestResult>(IPC_CHANNELS.QUANT_RUN_BACKTEST, {
      strategyId: 'ma_trend_filter',
      symbol: '510300',
      market: 'CN_ETF',
      enableWalkForward: false
    })
    expect(plainRes.ok).toBe(true)
    if (!plainRes.ok) return
    expect(plainRes.data.walkForward ?? null).toBeNull()
  })
})
