import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS, type IpcResult } from '../../src/shared/types/ipc'
import type {
  CapitalFlowSnapshot,
  FundamentalsSnapshotRecord,
  InstrumentDataQualityCard,
  InstrumentType,
  Market,
  ProfileId,
  ResolvedInstrumentMatch
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { MarketCacheDb } from '../../src/main/db/marketCacheDb'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { PrivacyNotifier } from '../../src/main/services/notifier'
import { QuantService } from '../../src/main/services/quant/quantService'
import { OhlcvService } from '../../src/main/services/quotes/ohlcvService'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import {
  createGuardWriteGateBridge,
  registerIpcHandlers,
  type IpcMainRegistrarLike,
  type RegisteredIpcRuntime,
  type RendererEventBroadcaster
} from '../../src/main/ipc/registerIpc'

// Monday 2026-12-14 06:00 UTC = 14:00 Asia/Shanghai (CN market still intraday -> 2026-12-14 bar is provisional!)
const FIXED_NOW = new Date('2026-12-14T06:00:00.000Z')
const tempDirs: string[] = []
const runtimesToDispose: RegisteredIpcRuntime[] = []
const managersToClose: ProfileManager[] = []
const cacheDbsToClose: MarketCacheDb[] = []

function makeTempDir(prefix = 'hf-v110-int-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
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

interface V110HarnessOptions {
  proxyFail?: boolean
  nowProvider?: () => Date
  fetchHandler?: (url: string) => Promise<Response> | Response
}

async function createV110Harness(options: V110HarnessOptions = {}) {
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

  const requestedUrls: string[] = []
  const mockSession: ElectronSessionLike = {
    setProxy: vi.fn(async () => {
      if (options.proxyFail) {
        throw new Error('Mock proxy failure')
      }
    }),
    closeAllConnections: vi.fn(async () => undefined),
    fetch: vi.fn(async (url: string) => {
      requestedUrls.push(url)
      if (options.fetchHandler) {
        return options.fetchHandler(url)
      }
      return new Response('{}', { status: 404 })
    })
  }

  const quoteSessionClient = new QuoteSessionClient({
    session: mockSession,
    initialProxyConfig: options.proxyFail
      ? { mode: 'custom', protocol: 'http', host: '', port: 0 }
      : { mode: 'direct', protocol: 'http', host: '', port: 0 }
  })
  if (options.proxyFail) {
    await quoteSessionClient
      .applyProxyConfig({ mode: 'custom', protocol: 'http', host: '', port: 0 })
      .catch(() => undefined)
  }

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

  const broadcaster: RendererEventBroadcaster = {
    sendLockStateChanged: vi.fn(),
    sendDbHealthChanged: vi.fn(),
    sendQuotesUpdated: vi.fn(),
    sendAlertTriggered: vi.fn(),
    sendPrivacyBlurChanged: vi.fn()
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

  const runtime = registerIpcHandlers({
    ipcMain,
    appVersion: '1.1.0',
    storagePaths,
    guard,
    profileManager,
    writeGateBridge,
    quoteSessionClient,
    quoteService,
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
    tmpDir,
    storagePaths,
    guard,
    profileManager,
    repos,
    runtime,
    invoke,
    requestedUrls
  }
}

function buildEastMoneyKlineStrings(
  count: number,
  options?: {
    startPrice?: number
    includeIntradayDate?: string
    injectSplitJumpAtIndex?: number
  }
): string[] {
  const lines: string[] = []
  const baseDate = new Date('2026-10-01T00:00:00.000Z')
  let price = options?.startPrice ?? 1500
  let generated = 0
  let offset = 0
  while (generated < count) {
    const d = new Date(baseDate.getTime() + offset * 86_400_000)
    offset += 1
    const dow = d.getUTCDay()
    if (dow === 0 || dow === 6) continue
    const iso = d.toISOString().slice(0, 10)
    if (iso >= '2026-12-14') break
    if (options?.injectSplitJumpAtIndex === generated) {
      price = Number((price * 0.48).toFixed(2))
    } else {
      price = Number((price * (1 + ((generated % 5) - 2) * 0.004)).toFixed(2))
    }
    const open = Number((price * 0.995).toFixed(2))
    const high = Number((price * 1.012).toFixed(2))
    const low = Number((price * 0.988).toFixed(2))
    const volume = 12_500 + generated * 120
    const turnover = Number((volume * price * 100).toFixed(2))
    const turnoverRate = 0.85
    lines.push(
      `${iso},${open},${price},${high},${low},${volume},${turnover},2.4,0.35,5.2,${turnoverRate}`
    )
    generated += 1
  }
  if (options?.includeIntradayDate) {
    const p = Number((price * 1.005).toFixed(2))
    lines.push(
      `${options.includeIntradayDate},${price},${p},${p},${price},9000,${p * 900000},1.0,0.5,7.5,0.42`
    )
  }
  return lines
}

describe('Gildstep v1.1.0 Integration: Capital Flow, Bilingual Resolver, Data Quality Card & P1-14 Batch Dedupe', () => {
  it('registers CAPITAL_FLOW_GET with proxy health enforcement, 15m TTL caching, and explicit unsupported status', async () => {
    // 1. Proxy-unhealthy harness rejects CN_A outbound capital flow fetch with PROXY_UNREACHABLE
    //    while returning explicit `unsupported` for US with zero network calls
    const badProxy = await createV110Harness({ proxyFail: true })
    const blockedCn = await badProxy.invoke<CapitalFlowSnapshot>(IPC_CHANNELS.CAPITAL_FLOW_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(blockedCn.ok).toBe(false)
    if (!blockedCn.ok) {
      expect(blockedCn.error).toBe('PROXY_UNREACHABLE')
    }

    const unsupportedUs = await badProxy.invoke<CapitalFlowSnapshot>(IPC_CHANNELS.CAPITAL_FLOW_GET, {
      symbol: 'AAPL',
      market: 'US'
    })
    expect(unsupportedUs.ok).toBe(true)
    if (unsupportedUs.ok) {
      expect(unsupportedUs.data.status).toBe('unsupported')
      expect(unsupportedUs.data.mainNetInflow).toBeNull()
    }
    expect(badProxy.requestedUrls).toHaveLength(0)

    // 2. Healthy proxy fetches EastMoney f62/f66/f72/f184 and caches for 15m TTL
    const h = await createV110Harness({
      fetchHandler: async (url) => {
        if (url.includes('push2.eastmoney.com') && url.includes('secid=1.600519')) {
          return new Response(
            JSON.stringify({
              rc: 0,
              data: {
                f57: '600519',
                f58: '贵州茅台',
                f62: 185_420_000,
                f66: 120_300_000,
                f72: 65_120_000,
                f184: 482
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response('{}', { status: 404 })
      }
    })

    const liveRes = await h.invoke<CapitalFlowSnapshot>(IPC_CHANNELS.CAPITAL_FLOW_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(liveRes.ok).toBe(true)
    if (liveRes.ok) {
      expect(liveRes.data.status).toBe('available')
      expect(liveRes.data.symbol).toBe('600519')
      expect(liveRes.data.mainNetInflow).toBe(185_420_000)
      expect(liveRes.data.superLargeNetInflow).toBe(120_300_000)
      expect(liveRes.data.largeNetInflow).toBe(65_120_000)
      expect(liveRes.data.mainNetInflowPct).toBe(4.82)
      expect(liveRes.data.source).toBe('eastmoney_push2')
    }
    expect(h.requestedUrls).toHaveLength(1)

    // Second call hits 15m cache without outbound fetch
    const cachedRes = await h.invoke<CapitalFlowSnapshot>(IPC_CHANNELS.CAPITAL_FLOW_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(cachedRes.ok).toBe(true)
    expect(h.requestedUrls).toHaveLength(1)

    // forceRefresh triggers fresh fetch
    const refreshedRes = await h.invoke<CapitalFlowSnapshot>(IPC_CHANNELS.CAPITAL_FLOW_GET, {
      symbol: '600519',
      market: 'CN_A',
      forceRefresh: true
    })
    expect(refreshedRes.ok).toBe(true)
    expect(h.requestedUrls).toHaveLength(2)
  })

  it('registers INSTRUMENTS_RESOLVE_QUERY matching Chinese ("茅台"), English ("Toyota"), and ranking local holdings/watchlist first', async () => {
    const h = await createV110Harness()

    // Seed a local holding for Toyota (`7203.T`) and local watchlist item for a custom alias
    const investGroup = h.repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const jpAcc = h.repos.portfolio.upsertAccount({
      name: 'JP Broker',
      accountType: 'broker',
      institution: 'SBI',
      defaultCurrency: 'JPY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    h.repos.portfolio.upsertAsset({
      accountId: jpAcc.id,
      groupId: investGroup.id,
      symbol: '7203',
      name: '丰田汽车',
      market: 'JP',
      assetClass: 'equity_global',
      currency: 'JPY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true
    })
    h.repos.portfolio.addWatchlistItem({
      symbol: '600519',
      market: 'CN_A',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      thesisNote: 'Core consumer staple'
    })

    // Query Chinese "茅台" -> resolves 600519 CN_A, promoted by local_watchlist and deduped with builtin catalog
    const moutaiRes = await h.invoke<ResolvedInstrumentMatch[]>(
      IPC_CHANNELS.INSTRUMENTS_RESOLVE_QUERY,
      { query: '茅台', limit: 5 }
    )
    expect(moutaiRes.ok).toBe(true)
    if (moutaiRes.ok) {
      expect(moutaiRes.data.length).toBeGreaterThanOrEqual(1)
      expect(moutaiRes.data[0].symbol).toBe('600519')
      expect(moutaiRes.data[0].market).toBe('CN_A')
      expect(moutaiRes.data[0].name).toContain('茅台')
      expect(moutaiRes.data[0].nameEn).toBe('Kweichow Moutai')
      expect(moutaiRes.data[0].matchedBy).toBe('local_watchlist')
      // Deduplicated by identityKey (only one 600519)
      expect(moutaiRes.data.filter((m) => m.canonicalSymbol === '600519')).toHaveLength(1)
    }

    // Query English "Toyota" -> resolves 7203.T JP (canonical '7203'), with nameEn preserved
    const toyotaRes = await h.invoke<ResolvedInstrumentMatch[]>(
      IPC_CHANNELS.INSTRUMENTS_RESOLVE_QUERY,
      { query: 'Toyota', market: 'JP', limit: 5 }
    )
    expect(toyotaRes.ok).toBe(true)
    if (toyotaRes.ok) {
      expect(toyotaRes.data.length).toBe(1)
      expect(toyotaRes.data[0].symbol).toBe('7203.T')
      expect(toyotaRes.data[0].canonicalSymbol).toBe('7203')
      expect(toyotaRes.data[0].market).toBe('JP')
      expect(toyotaRes.data[0].exchange).toBe('TSE')
      expect(toyotaRes.data[0].nameEn).toBe('Toyota Motor')
    }
  })

  it('registers MARKET_DATA_QUALITY_GET returning accurate InstrumentDataQualityCard across cold, high-confidence, provisional-filtered, and split-jump states', async () => {
    let splitMode = false
    const h = await createV110Harness({
      fetchHandler: async (url) => {
        if (url.includes('push2his.eastmoney.com') && url.includes('secid=1.600519')) {
          const klines = buildEastMoneyKlineStrings(28, {
            startPrice: 1520,
            includeIntradayDate: '2026-12-14',
            injectSplitJumpAtIndex: splitMode ? 18 : undefined
          })
          return new Response(
            JSON.stringify({
              data: {
                code: '600519',
                market: 1,
                name: '贵州茅台',
                klines
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url.includes('push2.eastmoney.com') && url.includes('f164')) {
          return new Response(
            JSON.stringify({
              rc: 0,
              data: {
                f57: '600519',
                f58: '贵州茅台',
                f162: 1890,
                f163: 1950,
                f164: 2040,
                f167: 685,
                f116: 1_910_000_000_000,
                f117: 1_910_000_000_000,
                f173: 3120,
                f183: 120_000_000_000,
                f184: 345
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url.includes('push2.eastmoney.com') && url.includes('f62')) {
          return new Response(
            JSON.stringify({
              rc: 0,
              data: {
                f57: '600519',
                f58: '贵州茅台',
                f62: 52_000_000,
                f66: 31_000_000,
                f72: 21_000_000,
                f184: 215
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response('{}', { status: 404 })
      }
    })

    // 1. Cold state (no quote, no OHLCV, no fundamentals, no capital flow) -> overallConfidence = 'low'
    const coldRes = await h.invoke<InstrumentDataQualityCard>(IPC_CHANNELS.MARKET_DATA_QUALITY_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(coldRes.ok).toBe(true)
    if (coldRes.ok) {
      expect(coldRes.data.identityKey).toBe('CN_A:SH:stock:600519')
      expect(coldRes.data.quoteStatus).toBe('unavailable')
      expect(coldRes.data.ohlcvConfirmedCount).toBe(0)
      expect(coldRes.data.ohlcvProvisionalExcluded).toBe(0)
      expect(coldRes.data.fundamentalsCoverage).toBe('0/5')
      expect(coldRes.data.capitalFlowStatus).toBe('empty')
      expect(coldRes.data.overallConfidence).toBe('low')
    }

    // 2. Seed fresh quote, sync clean OHLCV (+1 intraday provisional bar), load fundamentals & capital flow -> 'high'
    const investGroup = h.repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const cnAcc = h.repos.portfolio.upsertAccount({
      name: 'CN Broker',
      accountType: 'broker',
      institution: 'CITIC',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const moutai = h.repos.portfolio.upsertAsset({
      accountId: cnAcc.id,
      groupId: investGroup.id,
      symbol: '600519',
      name: '贵州茅台',
      market: 'CN_A',
      assetClass: 'equity_cn',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true
    })
    h.repos.portfolio.saveQuotesBatch([
      {
        assetId: moutai.id,
        officialPriceScaled: toScaledPrice(1532.5),
        prevCloseScaled: toScaledPrice(1520),
        changeBps: 82,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-14T05:55:00.000Z',
        fetchedAt: '2026-12-14T05:56:00.000Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    const syncRes = await h.invoke(IPC_CHANNELS.MARKET_CACHE_SYNC_SYMBOL, {
      symbol: '600519',
      market: 'CN_A',
      adjMode: 'qfq'
    })
    expect(syncRes.ok).toBe(true)

    const fundRes = await h.invoke<FundamentalsSnapshotRecord>(IPC_CHANNELS.FUNDAMENTALS_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(fundRes.ok).toBe(true)
    if (fundRes.ok) {
      // P1-17: EastMoney f164 maps to true PE-TTM (20.40) while f162 maps to PE-Dynamic (18.90)
      expect(fundRes.data.peTtm).toBe(20.4)
      expect(fundRes.data.peDynamic).toBe(18.9)
      expect(fundRes.data.peStatic).toBe(19.5)
    }

    const flowRes = await h.invoke<CapitalFlowSnapshot>(IPC_CHANNELS.CAPITAL_FLOW_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(flowRes.ok).toBe(true)

    const highRes = await h.invoke<InstrumentDataQualityCard>(IPC_CHANNELS.MARKET_DATA_QUALITY_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(highRes.ok).toBe(true)
    if (highRes.ok) {
      expect(highRes.data.identityKey).toBe('CN_A:SH:stock:600519')
      expect(highRes.data.quoteStatus).toBe('fresh')
      expect(highRes.data.quoteAsOf).toBe('2026-12-14')
      expect(highRes.data.ohlcvConfirmedCount).toBeGreaterThanOrEqual(20)
      expect(highRes.data.ohlcvProvisionalExcluded).toBe(1)
      expect(highRes.data.ohlcvAdjMode).toBe('qfq')
      expect(highRes.data.ohlcvSplitJumpClean).toBe(true)
      // EastMoney push2 provides 4/5 core display metrics (peTtm, pbRatio, roePct, totalMarketCap; dividendYieldPct is null)
      expect(highRes.data.fundamentalsCoverage).toBe('4/5')
      expect(highRes.data.fundamentalsStatus).toBe('fresh')
      expect(highRes.data.capitalFlowStatus).toBe('available')
      expect(highRes.data.overallConfidence).toBe('high')
    }

    // 3. Re-sync with an unadjusted -52% split-like jump -> overallConfidence drops to 'low' with split warning
    splitMode = true
    await h.invoke(IPC_CHANNELS.MARKET_CACHE_REBUILD)
    await h.invoke(IPC_CHANNELS.MARKET_CACHE_SYNC_SYMBOL, {
      symbol: '600519',
      market: 'CN_A',
      adjMode: 'qfq'
    })
    const jumpRes = await h.invoke<InstrumentDataQualityCard>(IPC_CHANNELS.MARKET_DATA_QUALITY_GET, {
      symbol: '600519',
      market: 'CN_A'
    })
    expect(jumpRes.ok).toBe(true)
    if (jumpRes.ok) {
      expect(jumpRes.data.ohlcvSplitJumpClean).toBe(false)
      expect(jumpRes.data.overallConfidence).toBe('low')
      expect(jumpRes.data.warnings.some((w) => /split jump/i.test(w))).toBe(true)
    }

    // 4. US symbol card reports capitalFlowStatus === 'unsupported'
    const usCard = await h.invoke<InstrumentDataQualityCard>(IPC_CHANNELS.MARKET_DATA_QUALITY_GET, {
      symbol: 'AAPL',
      market: 'US'
    })
    expect(usCard.ok).toBe(true)
    if (usCard.ok) {
      expect(usCard.data.identityKey).toBe('US:US:stock:AAPL')
      expect(usCard.data.capitalFlowStatus).toBe('unsupported')
    }
  })

  it('[P1-14] QuantService.syncBatchOhlcv isolates CN_A stock 000922 from built-in index 000922 in both dedupe & MarketCacheDb storage', async () => {
    const tmpDir = makeTempDir('hf-v110-quant-p114-')
    const storagePaths = resolveStoragePaths(tmpDir)
    ensureStorageDirectories(storagePaths)

    const profileManager = new ProfileManager(storagePaths)
    managersToClose.push(profileManager)
    const openRes = profileManager.openProfile('real', { demoAnchorDate: '2026-12-14' })
    const repos = createRepositories(openRes.engine!, {
      nowProvider: () => FIXED_NOW
    })

    // Hold CN_A stock 000922 (佳电股份, SZ) AND also add 000922 to watchlist (stock+watchlist should dedupe!)
    const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = repos.portfolio.upsertAccount({
      name: 'A-Share Broker',
      accountType: 'broker',
      institution: 'GTJA',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const stock000922 = repos.portfolio.upsertAsset({
      accountId: acc.id,
      groupId: investGroup.id,
      symbol: '000922',
      name: '佳电股份',
      market: 'CN_A',
      assetClass: 'equity_cn',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      assetId: stock000922.id,
      accountId: acc.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice(11.5),
      grossAmountMinor: toMinorUnits(11_500, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    repos.portfolio.addWatchlistItem({
      symbol: '000922',
      market: 'CN_A',
      name: '佳电股份',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn'
    })

    const cacheDb = new MarketCacheDb(path.join(storagePaths.userDataDir, 'cache', 'market-cache.db'))
    cacheDbsToClose.push(cacheDb)

    // Part A: Spy on targets passed to ohlcvService.syncBatchOhlcv
    const capturedTargets: Array<{
      symbol: string
      market: Market
      isIndex?: boolean
      instrumentType?: InstrumentType
    }> = []
    const spyQuant = new QuantService({
      cacheDb,
      ohlcvService: {
        syncBatchOhlcv: vi.fn(async (targets) => {
          capturedTargets.push(...targets)
          return {
            requestedCount: targets.length,
            succeededCount: targets.length,
            failedCount: 0,
            skippedCount: 0,
            totalBarsUpserted: 0,
            offlineAborted: false,
            items: [],
            completedAt: FIXED_NOW.toISOString()
          }
        })
      },
      nowProvider: () => FIXED_NOW
    })

    await spyQuant.syncBatchOhlcv(repos, {
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinBenchmarks: true
    })

    const targets000922 = capturedTargets.filter(
      (t) => t.market === 'CN_A' && t.symbol === '000922'
    )
    // Exactly 2 distinct targets: 1 stock (holding+watchlist deduped) and 1 built-in index (`000922` CSI Dividend)!
    expect(targets000922).toHaveLength(2)
    expect(targets000922).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          symbol: '000922',
          market: 'CN_A',
          isIndex: false,
          instrumentType: undefined
        }),
        expect.objectContaining({
          symbol: '000922',
          market: 'CN_A',
          isIndex: true,
          instrumentType: 'index'
        })
      ])
    )

    // Part B: End-to-end with real OhlcvService — stock fetches `0.000922` (~12 CNY) and index fetches `1.000922` (~5200 pts) without overwriting!
    const fetchedSecids: string[] = []
    const sessionClient = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async (url) => {
          const secidMatch = /secid=([^&]+)/.exec(url)
          const secid = secidMatch ? decodeURIComponent(secidMatch[1]) : ''
          fetchedSecids.push(secid)
          if (secid === '0.000922') {
            return new Response(
              JSON.stringify({
                data: {
                  code: '000922',
                  market: 0,
                  name: '佳电股份',
                  klines: ['2026-12-10,11.40,11.80,11.95,11.30,45000,53000000,5.6,3.5,0.40,1.25']
                }
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            )
          }
          if (secid === '1.000922') {
            return new Response(
              JSON.stringify({
                data: {
                  code: '000922',
                  market: 1,
                  name: '中证红利',
                  klines: ['2026-12-10,5180.00,5210.50,5230.00,5165.00,1200000,6200000000,1.2,0.58,30.5,0.65']
                }
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            )
          }
          return new Response(JSON.stringify({ data: null }), { status: 200 })
        }
      },
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })

    const realOhlcv = new OhlcvService({
      cacheDb,
      sessionClient,
      nowProvider: () => FIXED_NOW
    })
    const realQuant = new QuantService({
      cacheDb,
      ohlcvService: realOhlcv,
      nowProvider: () => FIXED_NOW
    })

    await realQuant.syncBatchOhlcv(repos, {
      includeHoldings: true,
      includeWatchlist: true,
      includeBuiltinBenchmarks: true,
      maxSymbols: 20
    })

    expect(fetchedSecids).toContain('0.000922')
    expect(fetchedSecids).toContain('1.000922')

    const stockBars = cacheDb.getBars({ market: 'CN_A', symbol: '000922', adjMode: 'qfq' })
    const indexBars = cacheDb.getBars({
      market: 'CN_A',
      symbol: '000922',
      adjMode: 'qfq',
      instrumentType: 'index'
    })
    expect(stockBars).toHaveLength(1)
    expect(indexBars).toHaveLength(1)
    expect(stockBars[0].closeScaled).toBe(toScaledPrice(11.8))
    expect(indexBars[0].closeScaled).toBe(toScaledPrice(5210.5))
    expect(indexBars[0].instrumentType).toBe('index')
  })
})
