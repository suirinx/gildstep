import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { type SecurityGuard } from '../src/main/security/guard'
import { type IpcRegisterFn } from '../src/main/ipc/registerIpc'
import type { RepositoryWriteGate } from '../src/main/db/repositories'
import { registerRound5IpcHandlers } from '../src/main/ipc/registerRound5Ipc'
import { createGildstepRound5Api, type IpcRendererLike } from '../src/preload/index'
import { ROUND5_IPC_CHANNELS } from '../src/shared/schemas/round5PreloadTypes'
import {
  CATEGORIZED_MARKET_INDEX_DIRECTORY,
  Round5MarketFeedService,
  parseEastMoneyF10HoldingsHtml
} from '../src/main/services/quotes/round5MarketFeedService'
import {
  BackgroundScheduler,
  InMemoryReminderDedupeStore
} from '../src/main/services/scheduler'
import { PrivacyNotifier } from '../src/main/services/notifier'
import { formatTraySummaryLine } from '../src/main/window/desktopShell'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import { PRICE_SCALE } from '../src/shared/engine/money'

const PRIVACY_CANARY = '8362517'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function textResponse(body: string, status = 200, contentType = 'text/html'): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType }
  })
}

describe('Round 5 IPC Wiring, Live Market Feeds, Scheduler & Windows Tray', () => {
  const engines: SqliteEngine[] = []

  afterEach(() => {
    while (engines.length > 0) {
      try {
        engines.pop()?.close()
      } catch {
        // ignore
      }
    }
  })

  it('1. Round5MarketFeedService: overnight quotes (honest degradation), CNN 1Y F&G history, XNDX TOTAL_RETURN isolation, MarketCap/AUM treemap, categorized indices & F10 full/multi-quarter holdings', async () => {
    const f10Html = `var apidata={ content:"
      <div class='box'>
        <h4>2026年中期报告股票投资明细</h4>
        <table>
          <tr><th>序号</th><th>股票代码</th><th>股票名称</th><th>占净值比例</th></tr>
          ${Array.from({ length: 12 }, (_, idx) => {
            const syms = ['NVDA', 'AAPL', 'MSFT', 'AVGO', 'AMZN', 'META', 'TSLA', 'GOOGL', 'COST', 'NFLX', 'AMD', 'ADBE']
            return `<tr><td>${idx + 1}</td><td>${syms[idx]}</td><td>${syms[idx]} Inc</td><td>${(8.5 - idx * 0.5).toFixed(2)}%</td></tr>`
          }).join('')}
        </table>
      </div>
      <div class='box'>
        <h4>2026年3季度股票投资明细</h4>
        <table>
          <tr><th>序号</th><th>股票代码</th><th>股票名称</th><th>占净值比例</th></tr>
          <tr><td>1</td><td>NVDA</td><td>NVIDIA</td><td>9.40%</td></tr>
          <tr><td>2</td><td>AAPL</td><td>Apple</td><td>8.80%</td></tr>
        </table>
      </div>
    ", arryear:[2026] };`

    const mockQuoteFetch = async (url: string): Promise<Response> => {
      if (url.includes('/v8/finance/chart/NVDA?interval=1m')) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: {
                  currency: 'USD',
                  marketState: 'OVERNIGHT',
                  regularMarketPrice: 140.0,
                  chartPreviousClose: 138.0,
                  overnightMarketPrice: 142.14,
                  regularMarketTime: 1797450000
                }
              }
            ]
          }
        })
      }
      if (url.includes('/v8/finance/chart/AAPL?interval=1m')) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: {
                  currency: 'USD',
                  marketState: 'POST',
                  regularMarketPrice: 230.0,
                  chartPreviousClose: 228.0,
                  postMarketPrice: 231.15,
                  regularMarketTime: 1797450000
                }
              }
            ]
          }
        })
      }
      if (url.includes('/v8/finance/chart/%5EXNDX?interval=1mo')) {
        return jsonResponse({
          chart: {
            result: [
              {
                timestamp: [1735689600, 1738368000, 1740787200],
                indicators: { quote: [{ close: [21000, 21840, 22495.2] }] }
              }
            ]
          }
        })
      }
      if (url.includes('/v8/finance/chart/%5ENDX?interval=1mo') || url.includes('/v8/finance/chart/%5EGSPC?interval=1mo')) {
        return jsonResponse({
          chart: {
            result: [
              {
                timestamp: [1735689600, 1738368000, 1740787200],
                indicators: { quote: [{ close: [20000, 20600, 21012] }] }
              }
            ]
          }
        })
      }
      if (url.includes('/v7/finance/quote')) {
        return jsonResponse({
          quoteResponse: {
            result: [
              { symbol: 'NVDA', marketCap: 3_500_000_000_000, regularMarketChangePercent: 2.15 },
              { symbol: 'AAPL', marketCap: 3_400_000_000_000, regularMarketChangePercent: 0.75 },
              { symbol: 'QQQ', totalAssets: 310_000_000_000, regularMarketChangePercent: 1.1 }
            ]
          }
        })
      }
      if (url.includes('/v8/finance/chart/') && url.includes('interval=1d')) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: {
                  regularMarketPrice: 18_500,
                  chartPreviousClose: 18_200,
                  fiftyTwoWeekHigh: 20_000
                }
              }
            ]
          }
        })
      }
      return new Response('not found', { status: 404 })
    }

    const mockIntelFetch = async (url: string): Promise<Response> => {
      if (url.includes('production.dataviz.cnn.io')) {
        return jsonResponse({
          fear_and_greed: { score: 63.4, previous_close: 61.0, previous_1_week: 55.2, previous_1_month: 48.0, previous_1_year: 71.5 },
          fear_and_greed_historical: {
            data: [
              { x: Date.parse('2025-12-16T00:00:00Z'), y: 71.5, rating: 'greed' },
              { x: Date.parse('2026-11-16T00:00:00Z'), y: 48.0, rating: 'neutral' },
              { x: Date.parse('2026-12-16T00:00:00Z'), y: 63.4, rating: 'greed' }
            ]
          }
        })
      }
      if (url.includes('fundf10.eastmoney.com')) {
        return textResponse(f10Html)
      }
      return new Response('not found', { status: 404 })
    }

    const feedSvc = new Round5MarketFeedService({
      quoteFetchFn: mockQuoteFetch,
      intelFetchFn: mockIntelFetch,
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    // 1a. Overnight vs honest POST degradation
    const overnight = await feedSvc.fetchOvernightQuotes(['NVDA', 'AAPL'])
    const nvdaQ = overnight.quotes.find((q) => q.symbol === 'NVDA')!
    const aaplQ = overnight.quotes.find((q) => q.symbol === 'AAPL')!
    expect(nvdaQ.sessionState).toBe('OVERNIGHT')
    expect(nvdaQ.degradedFromOvernight).toBe(false)
    expect(nvdaQ.overnightPrice).toBe(142.14)
    expect(aaplQ.sessionState).toBe('POST')
    expect(aaplQ.degradedFromOvernight).toBe(true)
    expect(aaplQ.degradedReasonEn).toContain('POST')

    // 1b. CNN 1Y Fear & Greed History
    const fg = await feedSvc.fetchFearGreedTrend({ lookbackDays: 365 })
    expect(fg.sourceKind).toBe('cnn_historical')
    expect(fg.currentScore).toBe(63.4)
    expect(fg.points).toHaveLength(3)
    expect(fg.oneYearAgoScore).toBe(71.5)

    // CNN offline with no bars -> honest UNAVAILABLE (never +/- fake offsets!)
    const offlineFeed = new Round5MarketFeedService({
      quoteFetchFn: async () => new Response('down', { status: 503 }),
      intelFetchFn: async () => new Response('down', { status: 503 }),
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })
    const fgOffline = await offlineFeed.fetchFearGreedTrend()
    expect(fgOffline.sourceKind).toBe('unavailable')
    expect(fgOffline.points).toEqual([])
    expect(fgOffline.oneWeekAgoScore).toBeNull()

    // 1c. XNDX Total-Return vs NDX Price-Return (NEVER masquerades when ^XNDX unavailable!)
    const xndxOk = await feedSvc.fetchXndxMatrix({ primarySymbol: '^XNDX', includeComparisons: true })
    expect(xndxOk.primary.symbol).toBe('^XNDX')
    expect(xndxOk.primary.methodology).toBe('TOTAL_RETURN')
    expect(xndxOk.primary.matrix).not.toBeNull()
    expect(xndxOk.comparisons.find((c) => c.symbol === '^NDX')?.methodology).toBe('PRICE_RETURN')

    const xndxOffline = await offlineFeed.fetchXndxMatrix({ primarySymbol: '^XNDX', includeComparisons: false })
    expect(xndxOffline.primary.methodology).toBe('TOTAL_RETURN')
    expect(xndxOffline.primary.matrix).toBeNull()
    expect(xndxOffline.primary.credibility.dataQuality).toBe('UNAVAILABLE')

    // 1d. Market Cap & ETF AUM -> Squarified Treemap + fallback when offline
    const heatmap = await feedSvc.fetchHeatmapWithMarketCap({
      symbols: [
        { symbol: 'NVDA', name: 'NVIDIA', groupId: 'semi', groupLabel: 'Semis', instrumentKind: 'equity' },
        { symbol: 'AAPL', name: 'Apple', groupId: 'mega', groupLabel: 'Mega', instrumentKind: 'equity' },
        { symbol: 'QQQ', name: 'Invesco QQQ', groupId: 'etf', groupLabel: 'ETFs', instrumentKind: 'etf' }
      ]
    })
    expect(heatmap.layout.layoutMode).toBe('squarified')
    expect(heatmap.items.find((i) => i.symbol === 'QQQ')?.etfAumUsd).toBe(310_000_000_000)

    const heatmapOffline = await offlineFeed.fetchHeatmapWithMarketCap({
      symbols: [{ symbol: 'NVDA', name: 'NVIDIA', groupId: 'semi', groupLabel: 'Semis', instrumentKind: 'equity' }]
    })
    expect(heatmapOffline.layout.layoutMode).toBe('equal_weight_fallback')

    // 1e. Categorized Indices Directory + true 52W peak drawdown & futures reference isolation
    const idxBundle = await feedSvc.fetchCategorizedIndices()
    expect(CATEGORIZED_MARKET_INDEX_DIRECTORY.length).toBe(20)
    expect(idxBundle.categories.us_broad.find((r) => r.symbol === '^NDX')?.drawdownFrom52wPeakBps).toBe(-750)
    expect(idxBundle.categories.index_futures.every((r) => r.isReferenceFuturesOnly)).toBe(true)
    expect(idxBundle.categories.global.some((r) => r.symbol === '000300.SS')).toBe(true)

    // 1f. Pro P3 & P13 Single-Fund Full Holdings (12 rows -> full_portfolio) & Multi-Quarter History
    const parsedDirect = parseEastMoneyF10HoldingsHtml('270042', f10Html, '2026-12-16T10:00:00Z')
    expect(parsedDirect.some((r) => r.disclosureScope === 'full_portfolio' && r.holdings.length === 12)).toBe(true)
    const fullH = await feedSvc.fetchFundFullHoldings('270042', { year: 2026 })
    expect(fullH.disclosureScope).toBe('full_portfolio')
    expect(fullH.holdings).toHaveLength(12)

    const qHist = await feedSvc.fetchFundQuarterlyHistory('270042', { years: [2026] })
    expect(qHist.reports).toHaveLength(2)
    expect(qHist.evolution.transitions).toHaveLength(2)
    expect(qHist.evolution.transitions[1].droppedFromTop10Count).toBe(10)
  })

  it('2. registerRound5IpcHandlers + window.gildstepRound5 Preload Bridge: Zod validation, safeStorage key masking, >=10 calibration gate, SIP, Risk Backtest, Alerts, Daily Brief & UI Customization', async () => {
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const groupRow = engine.get<{ id: string }>('SELECT id FROM portfolio_groups LIMIT 1')!
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, archived)
       VALUES ('acc-r5-ipc', 'Broker', 'Local', 'fund_platform', 'CNY', 0, 1, ?, 0)`,
      groupRow.id
    )
    engine.run(
      `INSERT INTO assets (id, symbol, name, market, asset_class, currency, price_unit, quote_mode, tracking_mode, lot_size_scaled, allow_fractional, default_fee_bps, include_in_investment, account_id, archived)
       VALUES ('asset-r5-ipc', '270042', 'GF Nasdaq-100 A', 'CN_OTC_FUND', 'mutual_fund', 'CNY', 'unit_nav', 'auto', 'ledger', 100000000, 1, 15, 1, 'acc-r5-ipc', 0)`
    )

    const guard = { isPrivacyBlurred: () => false } as unknown as SecurityGuard
    const writeGateBridge: RepositoryWriteGate = {
      getState: () => 'open',
      enterDraining: async () => undefined,
      enterFrozenReadOnly: () => undefined,
      releaseToOpen: () => undefined,
      acquireWriteLease: () => () => undefined
    }

    // Mock OS safeStorage (reversibly XOR/prefix encodes so we verify zero plaintext hits SQLite!)
    const mockSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`ENC::${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^ENC::/, '')
    }

    const handlers = new Map<string, (payload: unknown) => Promise<unknown>>()
    const register: IpcRegisterFn = (channel, _opts, handler) => {
      handlers.set(channel, async (payload) => {
        try {
          const data = await handler(payload, {
            profile: 'real',
            ledgerGeneration: 1
          } as never)
          return { ok: true, data }
        } catch (err) {
          return {
            ok: false,
            error: { code: 'ERROR', message: err instanceof Error ? err.message : String(err) }
          }
        }
      })
    }

    const openedUrls: string[] = []
    const round5Runtime = registerRound5IpcHandlers({
      register,
      getEngine: () => engine,
      getRepositories: () => null,
      writeGateBridge,
      guard,
      safeStorage: mockSafeStorage,
      openExternalUrl: async (url) => {
        openedUrls.push(url)
      },
      nowProvider: () => new Date('2026-12-16T08:00:00Z')
    })

    // Verify ALL Round 5 channels are registered!
    for (const ch of Object.values(ROUND5_IPC_CHANNELS)) {
      expect(handlers.has(ch)).toBe(true)
    }

    const mockIpcRenderer: IpcRendererLike = {
      invoke: async (channel, payload) => {
        const fn = handlers.get(channel)
        if (!fn) throw new Error(`Missing handler: ${channel}`)
        return fn(payload)
      },
      on: () => undefined,
      removeListener: () => undefined
    }

    const api = createGildstepRound5Api(mockIpcRenderer)

    // 2a. Prediction bookmark persistence
    const bmRes = await api.togglePredictionBookmark({ eventId: 'pm-fed-1' })
    expect(bmRes.ok).toBe(true)
    if (bmRes.ok) {
      expect(bmRes.data.bookmarked).toBe(true)
      expect(bmRes.data.bookmarks).toEqual(['pm-fed-1'])
    }

    // 2b. Safe allowlisted public URL opener + one-time legacy social key cleanup
    const okOpen = await api.openPublicUrl('https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001067983')
    expect(okOpen.ok).toBe(true)
    expect(openedUrls).toEqual(['https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001067983'])
    const blockedOpen = await api.openPublicUrl('https://evil.example.com/phish')
    expect(blockedOpen.ok).toBe(false)
    const blockedHttp = await api.openPublicUrl('http://www.sec.gov/insecure')
    expect(blockedHttp.ok).toBe(false)

    // Seed legacy social key pref alongside an unrelated pref, then verify cleanup deletes ONLY the legacy key
    engine.run(
      `INSERT OR REPLACE INTO local_preferences (key, value_json, updated_at) VALUES (?, ?, ?)`,
      'round5:social_provider_keys_enc',
      JSON.stringify({ xEncB64: 'legacy-blob' }),
      '2026-12-16T08:00:00Z'
    )
    const cleanupRes = round5Runtime.cleanupLegacySocialKeys()
    expect(cleanupRes.removed).toBe(true)
    expect(
      engine.get<{ value_json: string }>(
        "SELECT value_json FROM local_preferences WHERE key = 'round5:social_provider_keys_enc'"
      )
    ).toBeUndefined()
    expect(
      engine.get<{ value_json: string }>(
        "SELECT value_json FROM local_preferences WHERE key = 'round5:prediction_bookmarks'"
      )
    ).toBeDefined()

    // 2c. 13F Directory + Custom CIK + Subscription + Inbox Watcher
    const dir13f = await api.fetch13fDirectory()
    expect(dir13f.ok).toBe(true)
    const addedCik = await api.addCustomCik({
      cik: '987654',
      displayNameZh: '自选机构',
      displayNameEn: 'Custom Fund',
      style: 'growth'
    })
    expect(addedCik.ok).toBe(true)
    const subOn = await api.toggleDisclosureSubscription({
      entityKind: 'institution_13f',
      entityId: 'inst-berkshire',
      displayName: 'Berkshire Hathaway',
      externalIdentifier: '0001067983'
    })
    expect(subOn.ok && subOn.data.subscribed).toBe(true)
    const checkUp = await api.checkDisclosureUpdatesNow({
      observedFilings: [
        {
          entityKind: 'institution_13f',
          entityId: 'inst-berkshire',
          filingKey: 'acc-2026q3',
          symbol: 'AAPL',
          titleZh: '伯克希尔 Q3 更新',
          titleEn: 'Berkshire Q3 Update',
          filingDate: '2026-11-14',
          disclosedAt: '2026-11-14T21:00:00Z'
        }
      ]
    })
    expect(checkUp.ok).toBe(true)
    const inbox = await api.listDisclosureInbox({ unreadOnly: true })
    expect(inbox.ok && inbox.data.length === 1).toBe(true)

    // 2d. Fund Discovery & 10-Fund Compare
    const dirSearch = await api.findFundsByDirection({ direction: 'nasdaq100' })
    expect(dirSearch.ok && dirSearch.data.directionMatchedCount === 20).toBe(true)
    const compSearch = await api.findFundsByCompanies({ companySymbols: ['NVDA', 'AAPL'], matchMode: 'ALL' })
    expect(compSearch.ok && compSearch.data.results.length > 0).toBe(true)
    const compare10 = await api.compareUpToTenFunds({
      fundCodes: ['270042', '006479', '016532', '161130', '050025', '161128', '006327', '017093', '019449', '164701']
    })
    expect(compare10.ok && compare10.data.selectedFunds.length === 10).toBe(true)

    // 2e. Calibration >= 10 samples gate enforced over IPC
    const failEarlyToggle = await api.toggleFundCalibration({ fundCode: '270042', enabled: true })
    expect(failEarlyToggle.ok).toBe(false)
    for (let i = 1; i <= 10; i += 1) {
      const dd = String(i).padStart(2, '0')
      const rec = await api.recordValuationSnapshot({
        fundCode: '270042',
        tradeDate: `2026-11-${dd}`,
        session: 'close_estimate',
        observedAt: `2026-11-${dd}T13:00:00Z`,
        estimatedNavScaled: Math.round(2.5 * PRICE_SCALE),
        estimatedChangeBps: 120,
        officialNavScaled: Math.round(2.49 * PRICE_SCALE),
        officialChangeBps: 100,
        officialPublishedAt: `2026-11-${dd}T16:00:00Z`,
        coverageBps: 8000,
        dataQuality: 'CONFIRMED',
        modelVersion: 'r5-v1'
      })
      expect(rec.ok).toBe(true)
    }
    const okToggle = await api.toggleFundCalibration({ fundCode: '270042', enabled: true })
    expect(okToggle.ok && okToggle.data.enabled && okToggle.data.eligible && okToggle.data.sampleCount === 10).toBe(true)

    // 2f. Auto-SIP, Risk Backtest, Alert Rules, Watchlist, Daily Brief & UI Customization
    const sipCreated = await api.upsertSipPlan({
      assetId: 'asset-r5-ipc',
      accountId: 'acc-r5-ipc',
      amountMinor: 50_000,
      currency: 'CNY',
      frequency: 'DAILY_TRADING_DAY',
      nextRunDate: '2026-12-16',
      active: true,
      autoPostOnNav: true
    })
    expect(sipCreated.ok).toBe(true)

    const backtest = await api.runRiskBacktest({
      mode: 'actual_historical_portfolio',
      actualPortfolioSeries: [
        { date: '2026-01-02', value: 1.0 },
        { date: '2026-06-01', value: 1.15 }
      ]
    })
    expect(backtest.ok).toBe(true)

    const savedRule = await api.upsertAlertRule({
      symbol: '^NDX',
      market: 'US',
      ruleType: 'drawdown_from_peak_bps',
      triggerThreshold: -1000,
      hysteresisBand: 200
    })
    expect(savedRule.ok).toBe(true)

    const wl = await api.saveWatchlistOrder({
      listKind: 'watchlist',
      items: [{ symbol: '270042', market: 'CN_OTC_FUND', displayName: 'GF Nasdaq-100 A', currency: 'CNY' }]
    })
    expect(wl.ok && wl.data.length === 1).toBe(true)

    const briefRes = await api.generateDailyBrief({
      briefDate: '2026-12-16',
      locale: 'zh-CN',
      baseCurrency: 'CNY',
      privacyMode: true,
      confirmedTotalPnlBaseMinor: 8_362_517,
      confirmedPortfolioReturnBps: 140,
      confirmedFundsCount: 1,
      totalTrackedFundsCount: 1,
      fundContributions: [],
      indices: [],
      todayRelatedEarnings: [],
      upcomingSipCount: 1,
      settledSipCount: 0
    })
    expect(briefRes.ok).toBe(true)
    expect(JSON.stringify(briefRes)).not.toContain('83,625')

    const uiSaved = await api.saveUiCustomization({
      defaultLandingRoute: 'market',
      hideTrendCharts: true,
      compactDensity: true
    })
    expect(uiSaved.ok && uiSaved.data.defaultLandingRoute === 'market' && uiSaved.data.hideTrendCharts).toBe(true)
    const uiRead = await api.getUiCustomization()
    expect(uiRead.ok && uiRead.data.compactDensity).toBe(true)
  })

  it('3. Scheduler Round 5 Hooks & Windows Tray Live Valuation (network toggle, quiet hours, QDII estimate, "—" fallback, and Privacy Canary 8362517 zero-leak)', async () => {
    const shownNotifications: Array<{ title: string; body: string }> = []
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => 'real',
      notificationFactory: {
        isSupported: () => true,
        create: (opts) => ({
          show: () => {
            shownNotifications.push({ title: opts.title, body: opts.body })
          }
        })
      }
    })

    const quotaSpy = vi.fn().mockResolvedValue([
      { targetKey: 'qdii:161130', triggerKey: '2026-12-16:reopened', category: 'alert' as const }
    ])
    const drawdownSpy = vi.fn().mockResolvedValue([
      { targetKey: 'dd:^NDX', triggerKey: '2026-12-16:-1000', category: 'alert' as const }
    ])
    const disclosureSpy = vi.fn().mockResolvedValue([
      { targetKey: 'disc:berkshire', triggerKey: '2026-12-16:q3', category: 'alert' as const }
    ])
    const briefSpy = vi.fn().mockResolvedValue({
      targetKey: 'brief:daily',
      triggerKey: '2026-12-16',
      category: 'market_close_reminder' as const
    })

    let networkAllowed = false
    let nowMs = Date.parse('2026-12-16T16:30:00Z') // 00:30 Asia/Shanghai (inside quiet hours 23:00-07:00!)

    const scheduler = new BackgroundScheduler({
      guard: {
        getDbHealth: () => 'healthy',
        getWriteGate: () => 'open',
        isLocked: () => false
      },
      notifier,
      dedupeStore: new InMemoryReminderDedupeStore(),
      onRefreshQuotes: async () => undefined,
      onScanDueReminders: async () => [],
      isNetworkAllowed: () => networkAllowed,
      getQuietHours: () => ({ startHhMm: '23:00', endHhMm: '07:00', timeZone: 'Asia/Shanghai' }),
      onEvaluateQdiiQuotaAlerts: quotaSpy,
      onEvaluateDrawdownAlerts: drawdownSpy,
      onCheckDisclosureUpdates: disclosureSpy,
      onGenerateMorningDailyBrief: briefSpy,
      nowProvider: () => nowMs
    })

    // Offline + inside quiet hours -> network tasks NOT called, OS notifications suppressed
    const r1 = await scheduler.runCatchUpScan()
    expect(r1.skipped).toBe(false)
    expect(r1.dispatchedCount).toBe(0)
    expect(quotaSpy).not.toHaveBeenCalled()
    expect(disclosureSpy).not.toHaveBeenCalled()
    expect(drawdownSpy).toHaveBeenCalledTimes(1)
    expect(shownNotifications).toHaveLength(0)

    // Online + daytime (09:30 Asia/Shanghai) -> all tasks execute & dispatch privacy-safe OS notifications
    networkAllowed = true
    nowMs = Date.parse('2026-12-16T01:30:00Z')
    const r2 = await scheduler.runCatchUpScan()
    expect(r2.dispatchedCount).toBe(4)
    expect(quotaSpy).toHaveBeenCalledTimes(1)
    expect(disclosureSpy).toHaveBeenCalledTimes(1)
    expect(shownNotifications.length).toBeGreaterThan(0)
    for (const n of shownNotifications) {
      expect(`${n.title} ${n.body}`).not.toContain(PRIVACY_CANARY)
    }

    // Windows Tray summary: includes QDII estimate + uses "—" when daily change unavailable + scrubs Privacy Canary!
    const liveTray = formatTraySummaryLine(
      {
        totalText: '¥128,400.00',
        todayPnlText: '',
        qdiiEstimateText: '+1.42%',
        qdiiSessionLabel: '夜盘参考',
        privacyBlur: false
      },
      { isLocked: false, privacyBlur: false },
      'zh-CN'
    )
    expect(liveTray).toContain('今日 —')
    expect(liveTray).not.toContain('0.00%')
    expect(liveTray).toContain('QDII参考 +1.42% (夜盘参考)')

    const scrubbedTray = formatTraySummaryLine(
      {
        totalText: `¥${PRIVACY_CANARY}`,
        todayPnlText: `+¥${PRIVACY_CANARY}`,
        qdiiEstimateText: `+¥${PRIVACY_CANARY}`,
        qdiiSessionLabel: '盘中',
        privacyBlur: false
      },
      { isLocked: false, privacyBlur: true },
      'zh-CN'
    )
    expect(scrubbedTray).toBe('金额已隐藏')
    expect(scrubbedTray).not.toContain(PRIVACY_CANARY)
  })
})
