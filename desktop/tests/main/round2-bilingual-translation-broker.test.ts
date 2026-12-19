// Round 2 Optimization Sprint Verification Suite (T21-T25):
// - Scheme A zh-CN bilingual purity & en 0-Han parity across all 28 namespaces
// - Authentic US stock/ETF official English naming (searchLocalSymbolCatalog + Yahoo-over-EastMoney merge)
// - Wave C localized Chinese/English fund names & Beijing timestamp formatting
// - 3-Layer Bidirectional Real-Time News Translation (L1 templates, L2 SQLite cache, L3 US anchor lock & kill-switch)
// - Dual-Broker Full API Parity: Order Limit = 0 default lock + Schwab extended/fundamental quotes & /pricehistory
//   + IBKR extended snapshot, /iserver/marketdata/history, & 4-step /secdef/strikes live option chain
// - Opt-In US Market Data Source Switcher (public default, schwab/ibkr opt-in with graceful public fallback)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resources } from '../../src/shared/i18n'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'
import type { AssetRecord, BrokerLiveQuote } from '../../src/shared/types/domain'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  LOCAL_SYMBOL_CATALOG,
  searchLocalSymbolCatalog,
  searchSymbolsUnified
} from '../../src/main/services/quotes/symbolSearchService'
import {
  CURATED_PUBLIC_FUND_CATALOG,
  CURATED_QDII_QUOTA_CATALOG,
  formatBeijingTimestamp
} from '../../src/main/services/quotes/wavecPublicMarketService'
import {
  createRealtimeTranslationService,
  createSqliteTranslationCache
} from '../../src/main/services/intel/realtimeTranslationService'
import { SchwabFullTraderClient } from '../../src/main/services/broker/schwabFullTraderClient'
import { IbkrClientPortalClient } from '../../src/main/services/broker/ibkrClientPortalClient'
import {
  BrokerLiveError,
  BrokerLiveHubService
} from '../../src/main/services/broker/brokerLiveHubService'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient } from '../../src/main/services/quotes/sessionClient'
import type { QuoteAdapter } from '../../src/main/services/quotes/adapters'

const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore Windows transient lock
    }
  }
})

describe('Round 2 Stream 1: Scheme A Bilingual Purity & Authentic US Stock Naming (T21-T23)', () => {
  it('verifies 0 Han characters across all 28 en/*.json namespaces and purified Scheme A zh-CN brand/nav strings', () => {
    const enCatalog = resources.en as Record<string, unknown>
    const zhCatalog = resources['zh-CN'] as Record<string, unknown>

    const collectStrings = (node: unknown, out: string[] = []): string[] => {
      if (typeof node === 'string') {
        out.push(node)
      } else if (Array.isArray(node)) {
        for (const item of node) collectStrings(item, out)
      } else if (node && typeof node === 'object') {
        for (const val of Object.values(node as Record<string, unknown>)) {
          collectStrings(val, out)
        }
      }
      return out
    }

    const enStrings = collectStrings(enCatalog)
    expect(enStrings.length).toBeGreaterThan(2000)
    const hanLeaks = enStrings.filter((s) => HAN_RE.test(s))
    expect(hanLeaks).toEqual([])

    // Key Scheme A zh-CN brand & nav purity checks
    const zhV1 = zhCatalog.v1 as {
      nav: Record<string, string>
      translation: Record<string, string>
      brokerData: Record<string, string>
    }
    expect(zhV1.nav.brandShort).toBe('星阶')
    expect(zhV1.nav.brandFull).toBe('星阶')
    expect(zhV1.nav.brandSub).toBe('资产工作台')
    expect(zhV1.translation.viewOriginal).toBe('查看原文')
    expect(zhV1.brokerData.sourcePublic).toBe('自动选择（默认）')
  })

  it('keeps authentic official English names for all US stocks/ETFs while matching Chinese/pinyin search aliases', async () => {
    // 1. Every US entry in LOCAL_SYMBOL_CATALOG MUST have 0 Han characters in `name`
    const usSeeds = LOCAL_SYMBOL_CATALOG.filter((e) => e.market === 'US')
    expect(usSeeds.length).toBeGreaterThanOrEqual(20)
    for (const seed of usSeeds) {
      expect(HAN_RE.test(seed.name), `US seed ${seed.symbol} has Han in name: ${seed.name}`).toBe(
        false
      )
    }

    // 2. Searching Chinese / pinyin / ticker resolves official English US names
    const nvdaByZh = searchLocalSymbolCatalog('英伟达', [])
    expect(nvdaByZh[0]?.symbol).toBe('NVDA')
    expect(nvdaByZh[0]?.name).toBe('NVIDIA Corp.')

    const nvdaByPinyin = searchLocalSymbolCatalog('ywd', [])
    expect(nvdaByPinyin[0]?.symbol).toBe('NVDA')
    expect(nvdaByPinyin[0]?.name).toBe('NVIDIA Corp.')

    const aaplByZh = searchLocalSymbolCatalog('苹果', [])
    expect(aaplByZh[0]?.symbol).toBe('AAPL')
    expect(aaplByZh[0]?.name).toBe('Apple Inc.')

    // 3. In `en` locale, CN A-shares & HK stocks display clean English `nameEn` (0 Han)
    const moutaiEn = searchLocalSymbolCatalog('600519', [], 10, 'en')
    expect(moutaiEn[0]?.symbol).toBe('600519')
    expect(moutaiEn[0]?.name).toBe('Kweichow Moutai')
    expect(HAN_RE.test(moutaiEn[0]?.name ?? '')).toBe(false)

    // 4. Online merge: Yahoo official English ALWAYS beats EastMoney Chinese-translated US stock name
    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('searchapi.eastmoney.com')) {
        return new Response(
          JSON.stringify({
            QuotationCodeTable: {
              Data: [
                {
                  Code: 'SNOW',
                  Name: '雪花公司',
                  MktNum: '106',
                  SecurityTypeName: '美股',
                  PinYin: 'XHGS'
                }
              ]
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.includes('query1.finance.yahoo.com')) {
        return new Response(
          JSON.stringify({
            quotes: [
              {
                symbol: 'SNOW',
                shortname: 'Snowflake Inc.',
                quoteType: 'EQUITY',
                exchange: 'NYQ'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const res = await searchSymbolsUnified({
      query: 'SNOW',
      localAssets: [],
      allowOnline: true,
      locale: 'zh-CN',
      fetcher: mockFetch as unknown as typeof fetch
    })
    const snow = res.merged.find((item) => item.symbol === 'SNOW' && item.market === 'US')
    expect(snow).toBeDefined()
    expect(snow?.name).toBe('Snowflake Inc.')
    expect(HAN_RE.test(snow?.name ?? '')).toBe(false)
  })

  it('provides localized zh-CN and en fund names across Wave C QDII & Public Fund catalogs plus Beijing timestamp', () => {
    expect(CURATED_QDII_QUOTA_CATALOG).toHaveLength(52)
    for (const item of CURATED_QDII_QUOTA_CATALOG) {
      expect(HAN_RE.test(item.fundNameZh), `${item.fundCode} missing zh name`).toBe(true)
      expect(HAN_RE.test(item.fundNameEn), `${item.fundCode} has Han in en name`).toBe(false)
    }

    expect(CURATED_PUBLIC_FUND_CATALOG).toHaveLength(20)
    for (const fund of CURATED_PUBLIC_FUND_CATALOG) {
      expect(fund.fundNameZh).toBeTruthy()
      expect(fund.fundNameEn).toBeTruthy()
      expect(HAN_RE.test(fund.fundNameEn ?? '')).toBe(false)
      if (fund.market === 'US') {
        expect(HAN_RE.test(fund.fundNameZh ?? '')).toBe(false)
      }
    }

    const fixedDate = new Date('2026-12-16T06:30:00Z') // 14:30 BJT
    expect(formatBeijingTimestamp(fixedDate, 'zh-CN')).toBe('北京时间 14:30')
    expect(formatBeijingTimestamp(fixedDate, 'en')).toBe('2026-12-16 14:30 BJT')
  })
})

describe('Round 2 Stream 2: 3-Layer Bidirectional Real-Time News Translation (T24)', () => {
  it('executes L1 offline templates, L2 SQLite persistent cache, L3 US anchor lock, and respects Settings kill-switch', async () => {
    const dir = makeTempDir('gildstep-r2-tr-')
    const engine = new SqliteEngine(path.join(dir, 'gildstep.db'))
    initializeFreshDatabase(engine, { profile: 'real' })

    try {
      const fetchCalls: string[] = []
      const mockFetcher = vi.fn(async (input: string | URL) => {
        const url = String(input)
        fetchCalls.push(url)
        // Simulate MyMemory translating text around protected __GSUS0__ / __GSUS1__ tokens
        if (url.includes('api.mymemory.translated.net')) {
          const parsed = new URL(url)
          const q = parsed.searchParams.get('q') ?? ''
          const langpair = parsed.searchParams.get('langpair') ?? ''
          if (langpair === 'en|zh-CN') {
            return new Response(
              JSON.stringify({
                responseStatus: 200,
                responseData: {
                  translatedText: q
                    .replace('reports record data center revenue', '公布创纪录的数据中心营收')
                    .replace('unveils new flagship chips', '发布新一代旗舰芯片')
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          return new Response(
            JSON.stringify({
              responseStatus: 200,
              responseData: {
                translatedText: q.replace('发布最新季度回购计划', 'announced its latest quarterly buyback plan')
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response('not found', { status: 404 })
      })

      const svc = createRealtimeTranslationService({
        cacheStore: createSqliteTranslationCache(engine),
        fetcher: mockFetcher as unknown as typeof fetch
      })

      // 1. L1 Deterministic Offline Template (0 outbound network calls!)
      const l1 = await svc.translateText('NVIDIA Corp. Form 8-K - Item 2.02', 'zh-CN', {
        enabled: false
      })
      expect(l1.status).toBe('l1_template')
      expect(l1.translatedText).toContain('NVIDIA Corp.')
      expect(l1.translatedText).toContain('SEC 8-K')
      expect(fetchCalls).toHaveLength(0)

      // 2. Settings kill-switch (`enabled: false`) skips L3 outbound network completely
      const killed = await svc.translateText(
        'NVIDIA Corp. reports record data center revenue',
        'zh-CN',
        { enabled: false }
      )
      expect(killed.status).toBe('untranslated')
      expect(fetchCalls).toHaveLength(0)

      // 3. L3 EN -> ZH with US stock anchor protection (`NVIDIA Corp.` & `NVDA` preserved verbatim!)
      const l3Zh = await svc.translateText(
        'NVIDIA Corp. (NVDA) reports record data center revenue',
        'zh-CN',
        { enabled: true }
      )
      expect(l3Zh.status).toBe('translated')
      expect(l3Zh.translatedText).toContain('NVIDIA Corp.')
      expect(l3Zh.translatedText).toContain('NVDA')
      expect(l3Zh.translatedText).toContain('公布创纪录的数据中心营收')
      // Verify the outbound query NEVER sent raw "NVIDIA Corp." unmasked (it sent __GSUS tokens!)
      expect(decodeURIComponent(fetchCalls[0])).toContain('__GSUS')
      expect(decodeURIComponent(fetchCalls[0])).not.toContain('NVIDIA Corp.')
      expect(fetchCalls).toHaveLength(1)

      // 4. L2 Persistent SQLite cache hit (0 additional network calls!)
      const l2Hit = await svc.translateText(
        'NVIDIA Corp. (NVDA) reports record data center revenue',
        'zh-CN',
        { enabled: true }
      )
      expect(l2Hit.status).toBe('cached')
      expect(l2Hit.translatedText).toBe(l3Zh.translatedText)
      expect(fetchCalls).toHaveLength(1)

      // 5. L3 ZH -> EN bidirectional translation preserving Apple Inc. verbatim
      const l3En = await svc.translateText('Apple Inc. 发布最新季度回购计划', 'en', {
        enabled: true
      })
      expect(l3En.status).toBe('translated')
      expect(l3En.translatedText).toContain('Apple Inc.')
      expect(l3En.translatedText).toContain('quarterly buyback plan')
      expect(HAN_RE.test(l3En.translatedText)).toBe(false)
    } finally {
      engine.close()
    }
  })
})

describe('Round 2 Stream 3: Dual-Broker Full API Parity, Order Limit = 0 & Opt-In Quote Switch (T25)', () => {
  it('Schwab client parses extended + fundamental quotes and multi-timeframe /pricehistory bars', async () => {
    const requestedUrls: string[] = []
    const client = new SchwabFullTraderClient({
      tokenProvider: {
        getValidSchwabAccessToken: async () => ({
          accessToken: 'tok-test',
          expiresAt: '2099-01-01T00:00:00Z',
          accountHash: 'HASH123'
        }),
        getSchwabAccountHash: () => 'HASH123'
      },
      nowProvider: () => new Date('2026-12-16T22:00:00Z'), // after-hours UTC
      fetchImpl: async (url) => {
        requestedUrls.push(url)
        if (url.includes('/marketdata/v1/quotes')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () =>
              JSON.stringify({
                NVDA: {
                  realtime: true,
                  quote: {
                    lastPrice: 138.5,
                    bidPrice: 138.48,
                    askPrice: 138.52,
                    netChange: 3.1,
                    netPercentChange: 2.29,
                    totalVolume: 48_200_000,
                    highPrice: 139.2,
                    lowPrice: 135.0,
                    closePrice: 135.4
                  },
                  extended: {
                    lastPrice: 140.1,
                    markPercentChange: 3.47
                  },
                  fundamental: {
                    peRatio: 54.2,
                    divYield: 0.03,
                    high52: 149.77,
                    low52: 75.6,
                    eps: 2.55,
                    marketCap: 3_400_000_000_000
                  }
                }
              })
          }
        }
        if (url.includes('/marketdata/v1/pricehistory')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () =>
              JSON.stringify({
                symbol: 'NVDA',
                candles: [
                  {
                    datetime: 1765843200000,
                    open: 135.2,
                    high: 137.0,
                    low: 134.8,
                    close: 136.5,
                    volume: 1_200_000
                  },
                  {
                    datetime: 1765844100000,
                    open: 136.5,
                    high: 138.9,
                    low: 136.1,
                    close: 138.5,
                    volume: 1_450_000
                  }
                ]
              })
          }
        }
        return { ok: false, status: 404, headers: { get: () => null }, text: async () => '{}' }
      }
    })

    const quotes = await client.getLiveQuotes(['NVDA'])
    expect(requestedUrls[0]).toContain('fields=quote%2Creference%2Cextended%2Cfundamental')
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({
      provider: 'schwab',
      symbol: 'NVDA',
      lastPrice: 138.5,
      afterHoursPrice: 140.1,
      peRatio: 54.2,
      divYield: 0.03,
      week52High: 149.77,
      week52Low: 75.6,
      eps: 2.55
    })

    const history = await client.getPriceHistory({
      provider: 'schwab',
      symbol: 'NVDA',
      interval: '15m',
      includeExtendedHours: true
    })
    expect(requestedUrls[1]).toContain('/marketdata/v1/pricehistory')
    expect(requestedUrls[1]).toContain('frequencyType=minute')
    expect(requestedUrls[1]).toContain('frequency=15')
    expect(history.bars).toHaveLength(2)
    expect(history.bars[1].close).toBe(138.5)
  })

  it('IBKR client supports extended snapshot, /iserver/marketdata/history, and 4-step /secdef/strikes option chain', async () => {
    const client = new IbkrClientPortalClient({
      nowProvider: () => new Date('2026-12-16T15:00:00Z'),
      transportImpl: async (req) => {
        if (req.url.includes('/iserver/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 265598,
                symbol: 'AAPL',
                listingExchange: 'NASDAQ',
                currency: 'USD',
                sections: [{ secType: 'STK' }, { secType: 'OPT', months: 'JAN27;FEB27' }]
              }
            ])
          }
        }
        if (req.url.includes('/iserver/secdef/strikes')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ call: [220, 230], put: [220, 230] })
          }
        }
        if (req.url.includes('/iserver/secdef/info')) {
          const parsed = new URL(req.url)
          const strike = parsed.searchParams.get('strike') ?? '230'
          const right = parsed.searchParams.get('right') ?? 'C'
          const conid = right === 'C' ? Number(`900${strike}`) : Number(`910${strike}`)
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid,
                localSymbol: `AAPL 270115${right}${strike}`,
                maturityDate: '20270115',
                strike: Number(strike)
              }
            ])
          }
        }
        if (req.url.includes('/iserver/marketdata/snapshot')) {
          const parsed = new URL(req.url)
          const conids = parsed.searchParams.get('conids') ?? ''
          if (conids === '265598') {
            return {
              status: 200,
              ok: true,
              text: JSON.stringify([
                {
                  conid: 265598,
                  '31': '229.50',
                  '84': '229.45',
                  '86': '229.55',
                  '87': '25000000',
                  '7295': '227.00',
                  '7290': '34.5',
                  '7291': '0.45%',
                  '7293': '237.49',
                  '7294': '164.08'
                }
              ])
            }
          }
          const rows = conids.split(',').map((id) => ({
            conid: Number(id),
            '31': '6.20',
            '84': '6.10',
            '86': '6.30',
            '87': '420',
            '7308': id.startsWith('900') ? '0.52' : '-0.48',
            '7309': '0.031',
            '7310': '-0.09',
            '7311': '0.24',
            '7633': '28.5%',
            '7638': '3100'
          }))
          return { status: 200, ok: true, text: JSON.stringify(rows) }
        }
        if (req.url.includes('/iserver/marketdata/history')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              data: [
                { t: 1765756800000, o: 226.0, h: 228.5, l: 225.5, c: 227.8, v: 41000000 },
                { t: 1765843200000, o: 228.0, h: 230.2, l: 227.4, c: 229.5, v: 39000000 }
              ]
            })
          }
        }
        return { status: 404, ok: false, text: '{}' }
      }
    })

    const quotes = await client.getLiveQuote(['AAPL'])
    expect(quotes[0]).toMatchObject({
      provider: 'ibkr',
      symbol: 'AAPL',
      lastPrice: 229.5,
      peRatio: 34.5,
      divYield: 0.45,
      week52High: 237.49,
      week52Low: 164.08
    })

    const hist = await client.getPriceHistory({
      provider: 'ibkr',
      symbol: 'AAPL',
      interval: '1d'
    })
    expect(hist.bars).toHaveLength(2)
    expect(hist.bars[1].close).toBe(229.5)

    const chain = await client.getOptionChain({
      provider: 'ibkr',
      symbol: 'AAPL',
      contractType: 'ALL',
      strikeCount: 2
    })
    expect(chain.provider).toBe('ibkr')
    expect(chain.underlyingPrice).toBe(229.5)
    expect(chain.expirations).toEqual(['2027-01-15'])
    expect(chain.calls).toHaveLength(2)
    expect(chain.puts).toHaveLength(2)
    expect(chain.calls[0]).toMatchObject({
      delta: 0.52,
      gamma: 0.031,
      theta: -0.09,
      vega: 0.24,
      impliedVolatility: 0.285,
      openInterest: 3100
    })
  })

  it('enforces default Order Limit = 0 read-only lock while keeping What-If/history/chain enabled, and routes opt-in US quotes in QuoteService', async () => {
    const dir = makeTempDir('gildstep-r2-hub-')
    const hub = new BrokerLiveHubService({
      securityDir: dir,
      getActiveProfile: () => 'real',
      brokerSyncService: {
        getStatus: () =>
          ({
            safeStorageAvailable: true,
            providers: [],
            activeWatchers: { schwabListenerActive: false, firstradeWatcherActive: false }
          }) as unknown as ReturnType<
            import('../../src/main/services/broker/brokerSyncService').BrokerSyncService['getStatus']
          >,
        getValidSchwabAccessToken: async () => ({
          accessToken: 'tok',
          expiresAt: '2099-01-01T00:00:00Z',
          accountHash: 'HASH123'
        }),
        getSchwabAccountHash: () => 'HASH123'
      }
    })

    expect(hub.getReadOnlyLock()).toBe(true)
    expect(hub.getBrokerLiveConfig().readOnlyLock).toBe(true)

    try {
      await hub.requestLiveTradeApproval(
        {
          provider: 'schwab',
          accountId: 'HASH123',
          action: 'BUY',
          symbol: 'NVDA',
          quantity: 1,
          orderType: 'LMT',
          limitPrice: 135,
          tif: 'DAY'
        },
        'ui'
      )
      expect.unreachable('Expected ORDER_LIMIT_ZERO_LOCKED')
    } catch (err) {
      expect(err).toBeInstanceOf(BrokerLiveError)
      expect((err as BrokerLiveError).code).toBe('ORDER_LIMIT_ZERO_LOCKED')
    }

    // Opt-in QuoteService US market data routing test
    const usAsset: AssetRecord = {
      id: 'asset-nvda',
      symbol: 'NVDA',
      name: 'NVIDIA Corp.',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: QTY_SCALE,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'acct-us',
      groupId: 'grp-default-invest',
      metadataJson: null,
      archived: false
    }

    const publicAdapter: QuoteAdapter = {
      id: 'public_us_mock',
      supportedMarkets: ['US'],
      fetchAssetQuote: vi.fn(async (asset) => ({
        assetId: asset.id,
        canonicalSymbol: asset.symbol,
        officialPriceScaled: 130 * PRICE_SCALE,
        prevCloseScaled: 128 * PRICE_SCALE,
        changeBps: 156,
        currency: 'USD' as const,
        priceUnit: 'share' as const,
        quoteAt: '2026-12-16T15:00:00Z',
        fetchedAt: '2026-12-16T15:00:00Z',
        observedAt: '2026-12-16T15:00:00Z',
        navDate: null,
        source: 'yahoo_public',
        market: 'US' as const,
        priceType: 'spot' as const
      }))
    }

    const brokerFetcher = vi.fn(async (provider: 'schwab' | 'ibkr'): Promise<BrokerLiveQuote[]> => [
      {
        provider,
        symbol: 'NVDA',
        currency: 'USD',
        lastPrice: 141.25,
        bidPrice: 141.2,
        askPrice: 141.3,
        change: 3.25,
        changePct: 2.35,
        volume: 1000000,
        high: 142,
        low: 138,
        close: 138,
        quotedAt: '2026-12-16T15:05:00Z',
        delayed: false
      }
    ])

    const quoteService = new QuoteService({
      sessionClient: new QuoteSessionClient({
        session: {
          setProxy: async () => undefined,
          closeAllConnections: async () => undefined,
          fetch: async () =>
            ({
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () => ''
            }) as unknown as ReturnType<
              import('../../src/main/services/quotes/sessionClient').ElectronSessionLike['fetch']
            >
        }
      }),
      adapters: [publicAdapter],
      fxAdapters: [],
      usBrokerQuoteFetcher: brokerFetcher
    })

    // 1. Default ('public') NEVER invokes brokerFetcher
    const pubRes = await quoteService.refreshQuotes([usAsset], [])
    expect(brokerFetcher).not.toHaveBeenCalled()
    expect(pubRes.quotes[0]?.source).toBe('yahoo_public')
    expect(pubRes.quotes[0]?.officialPriceScaled).toBe(130 * PRICE_SCALE)

    // 2. Explicit opt-in ('schwab') routes US asset to Schwab official source
    const schwabRes = await quoteService.refreshQuotes([usAsset], [], {
      usMarketDataSource: 'schwab'
    })
    expect(brokerFetcher).toHaveBeenCalledWith('schwab', ['NVDA'])
    expect(schwabRes.quotes[0]?.source).toBe('schwab_official')
    expect(schwabRes.quotes[0]?.officialPriceScaled).toBe(141.25 * PRICE_SCALE)

    // Mismatched replies must never populate another asset or convert currencies implicitly.
    const valid = (await brokerFetcher('schwab'))[0]
    for (const invalid of [
      { ...valid, symbol: 'MSFT' }, { ...valid, currency: 'EUR' as const },
      { ...valid, provider: 'ibkr' as const }, { ...valid, lastPrice: 0.0000001 },
      { ...valid, lastPrice: Number.MAX_VALUE }, { ...valid, quotedAt: 'not-a-date' }
    ]) {
      brokerFetcher.mockResolvedValueOnce([invalid])
      const batch = await quoteService.refreshQuotes([usAsset], [], { usMarketDataSource: 'schwab' })
      expect(batch.quotes[0]?.source).toBe('yahoo_public')
      brokerFetcher.mockResolvedValueOnce([invalid])
      const one = await quoteService.fetchSingleQuote({ symbol: 'NVDA', market: 'US', baseCurrency: 'USD', usMarketDataSource: 'schwab' })
      expect(one.isOfficialBroker).toBe(false)
      expect(one.priceScaled).not.toBe(141.25 * PRICE_SCALE)
    }
    // 3. Disconnected/failing broker gracefully falls back to public source
    brokerFetcher.mockRejectedValueOnce(new Error('SCHWAB_TOKEN_EXPIRED'))
    const fallbackRes = await quoteService.refreshQuotes([usAsset], [], {
      usMarketDataSource: 'schwab'
    })
    expect(fallbackRes.quotes[0]?.source).toBe('yahoo_public')
    expect(fallbackRes.quotes[0]?.officialPriceScaled).toBe(130 * PRICE_SCALE)
  })
})
