import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { SecurityGuard } from '../../src/main/security/guard'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import {
  FUNDAMENTALS_MACRO_TTL_MS,
  FundamentalsMacroService,
  classifyValuationBand
} from '../../src/main/services/fundamentals/fundamentalsMacroService'
import {
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  McpService,
  type McpReposAccess
} from '../../src/main/services/mcp/mcpService'
import {
  ALLOWED_QUOTE_HOSTS,
  QuoteFetchError,
  QuoteSessionClient,
  type ElectronSessionLike,
  type QuoteHttpResponse
} from '../../src/main/services/quotes/sessionClient'
import { fromScaledPrice, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import {
  parseOcrTextToCandidates,
  parseOcrWatchlistCandidates
} from '../../src/shared/engine/ocrParser'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'hf-v100-track1-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function makeQuoteHttpResponse(payload: unknown, url: string, status = 200): QuoteHttpResponse {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const bytes = new TextEncoder().encode(text)
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
    finalUrl: url,
    bytes,
    text: () => text,
    json: <T = unknown>() => JSON.parse(text) as T
  }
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

afterEach(async () => {
  while (activeMcps.length > 0) {
    await activeMcps.pop()!.stop()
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

describe('v1.0.0 classifyValuationBand', () => {
  it('classifies all 5 valuation bands accurately including boundary and override rules', () => {
    // 1. negative_earnings (takes precedence even when PB is low)
    expect(classifyValuationBand(-12.5, 1.1)).toBe('negative_earnings')
    expect(classifyValuationBand(-0.01, null)).toBe('negative_earnings')

    // 2. unavailable (both null or non-finite)
    expect(classifyValuationBand(null, null)).toBe('unavailable')
    expect(classifyValuationBand(Number.NaN, Number.POSITIVE_INFINITY)).toBe('unavailable')

    // 3. undervalued (PE <= 15 or PB <= 1.5, unless PE > 35)
    expect(classifyValuationBand(12.4, 2.5)).toBe('undervalued')
    expect(classifyValuationBand(15, 3.0)).toBe('undervalued')
    expect(classifyValuationBand(22.0, 1.2)).toBe('undervalued')
    expect(classifyValuationBand(null, 1.5)).toBe('undervalued')

    // 4. elevated (PE >= 35 or PB >= 5; PE > 35 overrides low PB)
    expect(classifyValuationBand(35, 3.2)).toBe('elevated')
    expect(classifyValuationBand(42.5, 1.1)).toBe('elevated')
    expect(classifyValuationBand(24.0, 5.0)).toBe('elevated')
    expect(classifyValuationBand(null, 6.2)).toBe('elevated')

    // 5. fair
    expect(classifyValuationBand(22.5, 2.8)).toBe('fair')
    expect(classifyValuationBand(15.1, 1.6)).toBe('fair')
    expect(classifyValuationBand(34.9, 4.9)).toBe('fair')
    expect(classifyValuationBand(20.0, null)).toBe('fair')
    expect(classifyValuationBand(null, 2.5)).toBe('fair')
  })
})

describe('v1.0.0 FundamentalsMacroService.getFundamentalsSnapshot', () => {
  it('parses EastMoney CN_A/HK payloads, handles "-" safely, caches for 15m, and supports forceRefresh', async () => {
    let nowMs = Date.parse('2026-12-13T10:00:00.000Z')
    const fetchedUrls: string[] = []
    let peRaw = 1420 // 14.20 -> undervalued

    const fetchMock = vi.fn(async (url: string) => {
      fetchedUrls.push(url)
      const parsed = new URL(url)
      expect(ALLOWED_QUOTE_HOSTS.has(parsed.hostname)).toBe(true)

      if (url.includes('secid=1.600519')) {
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '600519',
              f58: '贵州茅台',
              f162: peRaw,
              f167: 680, // 6.80
              f116: 2150000000000,
              f117: 2150000000000,
              f173: 31.45,
              f183: 150000000000,
              f184: 15.2
            }
          },
          url
        )
      }
      if (url.includes('secid=116.00700')) {
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '00700',
              f58: '腾讯控股',
              f162: 1850,
              f167: '-',
              f116: 3800000000000,
              f117: '-',
              f173: '-'
            }
          },
          url
        )
      }
      return makeQuoteHttpResponse({ data: null }, url)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date(nowMs)
    })

    expect(svc.getCachedFundamentals('SH600519', 'CN_A')).toBeNull()

    // First fetch -> live EastMoney hit
    const first = await svc.getFundamentalsSnapshot({ symbol: 'SH600519', market: 'CN_A' })
    expect(first).toMatchObject({
      symbol: '600519',
      market: 'CN_A',
      name: '贵州茅台',
      currency: 'CNY',
      peTtm: 14.2,
      pbRatio: 6.8,
      dividendYieldPct: null,
      roePct: 31.45,
      totalMarketCap: 2150000000000,
      floatMarketCap: 2150000000000,
      valuationBand: 'undervalued',
      source: 'eastmoney_push2',
      offlineFallback: false
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(svc.getCachedFundamentals('600519', 'CN_A')).toEqual(first)

    // Second fetch 5 minutes later -> served from 15m TTL cache without network hit
    nowMs += 5 * 60 * 1000
    peRaw = 3650 // would be 36.50 if re-fetched
    const cachedHit = await svc.getFundamentalsSnapshot({ symbol: '600519', market: 'CN_A' })
    expect(cachedHit.peTtm).toBe(14.2)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // forceRefresh: true bypasses TTL cache
    const forced = await svc.getFundamentalsSnapshot({
      symbol: '600519',
      market: 'CN_A',
      forceRefresh: true
    })
    expect(forced.peTtm).toBe(36.5)
    expect(forced.valuationBand).toBe('elevated')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // After 15m TTL expires -> automatic refresh
    nowMs += FUNDAMENTALS_MACRO_TTL_MS + 1_000
    peRaw = 2400
    const expiredRefresh = await svc.getFundamentalsSnapshot({ symbol: '600519', market: 'CN_A' })
    expect(expiredRefresh.peTtm).toBe(24)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // HK 5-digit canonical mapping & "-" handling as null
    const hk = await svc.getFundamentalsSnapshot({ symbol: '700.HK', market: 'HK' })
    expect(hk).toMatchObject({
      symbol: '00700',
      market: 'HK',
      name: '腾讯控股',
      currency: 'HKD',
      peTtm: 18.5,
      pbRatio: null,
      roePct: null,
      floatMarketCap: null,
      valuationBand: 'fair',
      source: 'eastmoney_push2',
      offlineFallback: false
    })
    expect(fetchedUrls.some((u) => u.includes('secid=116.00700'))).toBe(true)
  })

  it('falls back cleanly to Yahoo v8 for US/JP/KR or when EastMoney returns empty/errors', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url)
      expect(ALLOWED_QUOTE_HOSTS.has(parsed.hostname)).toBe(true)

      if (url.includes('push2.eastmoney.com')) {
        // Simulate EastMoney failure for US ticker -> triggers Yahoo fallback
        throw new QuoteFetchError('NETWORK_ERROR', 'EastMoney unreachable')
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/AAPL')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'AAPL',
                    shortName: 'Apple Inc.',
                    currency: 'USD',
                    regularMarketPrice: 228.5,
                    trailingPE: 31.2,
                    priceToBook: 45.0,
                    trailingAnnualDividendYield: 0.0048,
                    returnOnEquity: 1.47,
                    marketCap: 3450000000000
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/7203.T')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: '7203.T',
                    shortName: 'Toyota Motor Corp',
                    currency: 'JPY',
                    regularMarketPrice: 2850,
                    trailingPE: 9.8,
                    priceToBook: 1.12,
                    dividendYield: 0.0285,
                    marketCap: 42000000000000
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/005930.KS')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: '005930.KS',
                    shortName: 'Samsung Electronics',
                    currency: 'KRW',
                    regularMarketPrice: 72000,
                    trailingPE: 13.5,
                    priceToBook: 1.25
                  }
                }
              ]
            }
          },
          url
        )
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-13T10:00:00.000Z')
    })

    const us = await svc.getFundamentalsSnapshot({ symbol: 'AAPL', market: 'US' })
    expect(us).toMatchObject({
      symbol: 'AAPL',
      market: 'US',
      name: 'Apple Inc.',
      currency: 'USD',
      peTtm: 31.2,
      pbRatio: 45,
      dividendYieldPct: 0.48,
      roePct: 147,
      totalMarketCap: 3450000000000,
      valuationBand: 'elevated',
      source: 'yahoo_v8',
      offlineFallback: false
    })

    const jp = await svc.getFundamentalsSnapshot({ symbol: '7203.T', market: 'JP' })
    expect(jp).toMatchObject({
      symbol: '7203',
      market: 'JP',
      currency: 'JPY',
      peTtm: 9.8,
      pbRatio: 1.12,
      dividendYieldPct: 2.85,
      valuationBand: 'undervalued',
      source: 'yahoo_v8',
      offlineFallback: false
    })

    const kr = await svc.getFundamentalsSnapshot({ symbol: '005930.KS', market: 'KR' })
    expect(kr).toMatchObject({
      symbol: '005930.KS',
      market: 'KR',
      currency: 'KRW',
      peTtm: 13.5,
      pbRatio: 1.25,
      valuationBand: 'undervalued',
      source: 'yahoo_v8',
      offlineFallback: false
    })
  })

  it('never throws offline and returns cached fallback or graceful empty unavailable record', async () => {
    let failAll = false
    const fetchMock = vi.fn(async (url: string) => {
      if (failAll) {
        throw new QuoteFetchError('PROXY_UNREACHABLE', 'Proxy unreachable')
      }
      if (url.includes('secid=0.000001')) {
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '000001',
              f58: '平安银行',
              f162: 510,
              f167: 55,
              f116: 220000000000,
              f117: 220000000000,
              f173: 10.2
            }
          },
          url
        )
      }
      return makeQuoteHttpResponse({ data: null }, url)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-13T10:00:00.000Z')
    })

    // 1. Seed cache for 000001
    const live = await svc.getFundamentalsSnapshot({ symbol: '000001', market: 'CN_A' })
    expect(live.offlineFallback).toBe(false)
    expect(live.peTtm).toBe(5.1)

    // 2. Go offline -> forceRefresh on cached symbol returns cached values marked offlineFallback: true
    failAll = true
    const cachedFallback = await svc.getFundamentalsSnapshot({
      symbol: '000001',
      market: 'CN_A',
      forceRefresh: true
    })
    expect(cachedFallback.offlineFallback).toBe(true)
    expect(cachedFallback.peTtm).toBe(5.1)
    expect(cachedFallback.pbRatio).toBe(0.55)
    expect(cachedFallback.valuationBand).toBe('undervalued')

    // 3. Offline on uncached symbol -> graceful unavailable empty record (no throw!)
    const uncachedFallback = await svc.getFundamentalsSnapshot({ symbol: '300750', market: 'CN_A' })
    expect(uncachedFallback).toMatchObject({
      symbol: '300750',
      market: 'CN_A',
      name: null,
      currency: null,
      peTtm: null,
      pbRatio: null,
      dividendYieldPct: null,
      roePct: null,
      totalMarketCap: null,
      floatMarketCap: null,
      valuationBand: 'unavailable',
      source: null,
      offlineFallback: true
    })
  })
})

describe('v1.0.0 FundamentalsMacroService.getMacroRiskIndicators', () => {
  it('fetches all 6 macro indicators, normalizes ^TNX (43.2 -> 4.32%), classifies stress, localizes en/zh-CN, and caches', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url)
      expect(ALLOWED_QUOTE_HOSTS.has(parsed.hostname)).toBe(true)

      if (url.includes('%5EVIX')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 16.4, // < 18 -> calm
                    previousClose: 17.0,
                    regularMarketTime: 1765584000
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('%5ETNX')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 43.2, // > 20 -> 4.32% -> elevated (< 4.75)
                    previousClose: 42.0,
                    regularMarketTime: 1765584000
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('DX-Y.NYB')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 108.1, // >= 107 -> stress
                    previousClose: 107.2,
                    regularMarketTime: 1765584000
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('secid=1.000905')) {
        return makeQuoteHttpResponse(
          { data: { f43: 582345, f170: -215, f86: 1765584000 } }, // -2.15% -> stress
          url
        )
      }
      if (url.includes('secid=0.399006')) {
        return makeQuoteHttpResponse(
          { data: { f43: 218050, f170: -105, f86: 1765584000 } }, // -1.05% -> elevated
          url
        )
      }
      if (url.includes('secid=1.000688')) {
        return makeQuoteHttpResponse(
          { data: { f43: 102000, f170: 125, f86: 1765584000 } }, // +1.25% -> calm
          url
        )
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-13T10:00:00.000Z')
    })

    const snapEn = await svc.getMacroRiskIndicators(undefined, 'en')
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect(snapEn.offlineFallback).toBe(false)
    expect(snapEn.summaryLevel).toBe('stress')
    expect(snapEn.items).toHaveLength(6)

    const byCode = Object.fromEntries(snapEn.items.map((item) => [item.code, item]))
    expect(byCode.VIX).toMatchObject({ value: 16.4, unit: 'index', stressLevel: 'calm', source: 'yahoo_v8' })
    expect(byCode.US10Y).toMatchObject({
      value: 4.32,
      changePct: 2.86,
      unit: 'pct',
      stressLevel: 'elevated',
      source: 'yahoo_v8'
    })
    expect(byCode.DXY).toMatchObject({ value: 108.1, unit: 'index', stressLevel: 'stress', source: 'yahoo_v8' })
    expect(byCode.CSI500).toMatchObject({
      value: 5823.45,
      changePct: -2.15,
      unit: 'index',
      stressLevel: 'stress',
      source: 'eastmoney_push2'
    })
    expect(byCode.CHINEXT).toMatchObject({
      value: 2180.5,
      changePct: -1.05,
      stressLevel: 'elevated',
      source: 'eastmoney_push2'
    })
    expect(byCode.STAR50).toMatchObject({
      value: 1020,
      changePct: 1.25,
      stressLevel: 'calm',
      source: 'eastmoney_push2'
    })

    // English copy contains zero Han chars and zero Emoji
    const hanRe = /[\u4e00-\u9fff]/
    const emojiRe = /\p{Extended_Pictographic}/u
    for (const item of snapEn.items) {
      expect(hanRe.test(item.name)).toBe(false)
      expect(emojiRe.test(item.name)).toBe(false)
    }

    // Subsequent call in zh-CN hits 15m TTL cache (0 extra fetches) yet localizes display names cleanly!
    const snapZh = await svc.getMacroRiskIndicators(undefined, 'zh-CN')
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect(snapZh.items.find((i) => i.code === 'CSI500')?.name).toBe('中证500')
    expect(snapZh.items.find((i) => i.code === 'CHINEXT')?.name).toBe('创业板指')
    expect(snapZh.items.find((i) => i.code === 'STAR50')?.name).toBe('科创50')
    for (const item of snapZh.items) {
      expect(hanRe.test(item.name)).toBe(true)
      expect(emojiRe.test(item.name)).toBe(false)
    }
  })

  it('returns graceful offlineFallback snapshot when all 6 macro fetches fail (fresh & cached)', async () => {
    let failAll = true
    const fetchMock = vi.fn(async (url: string) => {
      if (failAll) {
        throw new QuoteFetchError('NETWORK_ERROR', 'Offline')
      }
      if (url.includes('%5EVIX')) {
        return makeQuoteHttpResponse(
          { chart: { result: [{ meta: { regularMarketPrice: 14.5, previousClose: 15.0 } }] } },
          url
        )
      }
      return makeQuoteHttpResponse({}, url, 503)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-13T10:00:00.000Z')
    })

    // 1. Fresh offline -> all 6 items unavailable, offlineFallback: true, summaryLevel: 'unavailable'
    const offlineFresh = await svc.getMacroRiskIndicators(undefined, 'en')
    expect(offlineFresh.offlineFallback).toBe(true)
    expect(offlineFresh.summaryLevel).toBe('unavailable')
    expect(offlineFresh.items).toHaveLength(6)
    for (const item of offlineFresh.items) {
      expect(item.value).toBeNull()
      expect(item.stressLevel).toBe('unavailable')
      expect(item.source).toBeNull()
    }

    // 2. Partial online fetch (1/6 VIX only) succeeds -> P1-19 withholds false 'calm' summaryLevel
    failAll = false
    const partialLive = await svc.getMacroRiskIndicators({ forceRefresh: true }, 'en')
    expect(partialLive.offlineFallback).toBe(false)
    expect(partialLive.summaryLevel).toBe('unavailable')
    expect(partialLive.coverageCount).toBe(1)
    expect(partialLive.totalCount).toBe(6)
    expect(partialLive.dataQuality?.status).toBe('partial')
    expect(partialLive.items.find((i) => i.code === 'VIX')?.value).toBe(14.5)

    // 3. Offline again with forceRefresh -> returns cached snapshot marked offlineFallback: true
    failAll = true
    const offlineCached = await svc.getMacroRiskIndicators({ forceRefresh: true }, 'zh-CN')
    expect(offlineCached.offlineFallback).toBe(true)
    expect(offlineCached.summaryLevel).toBe('unavailable')
    expect(offlineCached.coverageCount).toBe(1)
    expect(offlineCached.dataQuality?.status).toBe('stale')
    expect(offlineCached.items.find((i) => i.code === 'VIX')?.value).toBe(14.5)
    expect(offlineCached.items.find((i) => i.code === 'VIX')?.name).toBe('恐慌指数 VIX')
  })
})

describe('v1.0.0 parseOcrWatchlistCandidates (Multi-Market Watchlist Batch Extractor)', () => {
  it('extracts CN_A, CN_ETF, HK, US, JP (.T), KR (.KS/.KQ), target buy prices, confidence, and preserves legacy parseOcrTextToCandidates', () => {
    // Legacy export sanity check
    const legacy = parseOcrTextToCandidates('贵州茅台 600519 100 1500.00 150000.00', '2026-12-13')
    expect(legacy.candidates).toHaveLength(1)
    expect(legacy.candidates[0].symbol).toBe('600519')

    const rawText = `
名称 代码 目标价
1. 贵州茅台 600519 目标价 1,450.50
2. 沪深300ETF 510300 <= 3.85
3. 创业板ETF 159915 2026-12-13 +2.4%
4. 腾讯控股 00700.HK 买 360
5. 阿里巴巴 09988 85.20
6. AAPL target 185.25
7. BRK.B @ $410.50
8. US:NVDA <= 115
9. 7203.T Toyota Motor 2850
10. 005930.KS 三星电子 目标 72,000
11. 035420.KQ NAVER 195000
12. BUY SELL USD CNY ETF TARGET PRICE
`
    const items = parseOcrWatchlistCandidates(rawText)
    expect(items).toHaveLength(11)

    expect(items[0]).toMatchObject({
      symbol: '600519',
      market: 'CN_A',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      targetBuyPriceScaled: toScaledPrice('1450.50'),
      confidence: 'high'
    })
    expect(fromScaledPrice(items[0].targetBuyPriceScaled!, 2)).toBe('1450.50')

    expect(items[1]).toMatchObject({
      symbol: '510300',
      market: 'CN_ETF',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'etf',
      targetBuyPriceScaled: toScaledPrice('3.85'),
      confidence: 'high'
    })

    // Date and percentage ignored; "300" inside "沪深300ETF" never mistaken for target price; "159915" has no price
    expect(items[2]).toMatchObject({
      symbol: '159915',
      market: 'CN_ETF',
      targetBuyPriceScaled: null,
      confidence: 'high'
    })

    expect(items[3]).toMatchObject({
      symbol: '00700',
      market: 'HK',
      name: '腾讯控股',
      currency: 'HKD',
      assetClass: 'equity_hk',
      targetBuyPriceScaled: toScaledPrice('360'),
      confidence: 'high'
    })

    expect(items[4]).toMatchObject({
      symbol: '09988',
      market: 'HK',
      currency: 'HKD',
      targetBuyPriceScaled: toScaledPrice('85.20'),
      confidence: 'high'
    })

    expect(items[5]).toMatchObject({
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      assetClass: 'equity_us',
      targetBuyPriceScaled: toScaledPrice('185.25'),
      confidence: 'medium'
    })

    expect(items[6]).toMatchObject({
      symbol: 'BRK.B',
      market: 'US',
      currency: 'USD',
      targetBuyPriceScaled: toScaledPrice('410.50'),
      confidence: 'medium'
    })

    expect(items[7]).toMatchObject({
      symbol: 'NVDA',
      market: 'US',
      currency: 'USD',
      targetBuyPriceScaled: toScaledPrice('115'),
      confidence: 'high'
    })

    expect(items[8]).toMatchObject({
      symbol: '7203.T',
      market: 'JP',
      name: 'Toyota Motor',
      currency: 'JPY',
      assetClass: 'equity_global',
      targetBuyPriceScaled: toScaledPrice('2850'),
      confidence: 'high'
    })

    expect(items[9]).toMatchObject({
      symbol: '005930.KS',
      market: 'KR',
      name: '三星电子',
      currency: 'KRW',
      assetClass: 'equity_global',
      targetBuyPriceScaled: toScaledPrice('72000'),
      confidence: 'high'
    })

    expect(items[10]).toMatchObject({
      symbol: '035420.KQ',
      market: 'KR',
      currency: 'KRW',
      assetClass: 'equity_global',
      targetBuyPriceScaled: toScaledPrice('195000'),
      confidence: 'high'
    })
  })

  it('deduplicates by market:symbol preserving first occurrence, ignores out-of-range prices, and enforces 50-item cap', () => {
    const dupText = `
腾讯控股 00700.HK 目标 350
00700 目标 380
贵州茅台 600519 0.002
宁德时代 300750 2500000
沪深300ETF 510300
SH510300 4.10
`
    const deduped = parseOcrWatchlistCandidates(dupText)
    expect(deduped.map((d) => `${d.market}:${d.symbol}`)).toEqual([
      'HK:00700',
      'CN_A:600519',
      'CN_A:300750',
      'CN_ETF:510300'
    ])
    // First occurrence wins for HK:00700
    expect(deduped[0].targetBuyPriceScaled).toBe(toScaledPrice('350'))
    // Out-of-range prices (< 0.01 and > 1_000_000) ignored
    expect(deduped[1].targetBuyPriceScaled).toBeNull()
    expect(deduped[2].targetBuyPriceScaled).toBeNull()
    // Embedded "300" inside "沪深300ETF" is NOT misread as target price
    expect(deduped[3].targetBuyPriceScaled).toBeNull()

    // 50-item hard cap test (65 unique CN_A codes -> capped at 50)
    const manyLines = Array.from({ length: 65 }, (_, i) => `60${String(1000 + i)}`).join('\n')
    const capped = parseOcrWatchlistCandidates(manyLines)
    expect(capped).toHaveLength(50)
    expect(capped[0].symbol).toBe('601000')
    expect(capped[49].symbol).toBe('601049')
  })
})

describe('v1.0.0 Guarded Read-Only MCP Server (21 Tools, get_fundamentals_snapshot, Privacy Canary 8362517 & Lock Revocation)', () => {
  it('exposes 21 read-only tools, enforces privacy canary 8362517 zero-leakage, handles full_amounts/offline degradation, and enforces vault lock + token revocation', async () => {
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(63)
    expect(MCP_SUPPORTED_TOOLS).toContain('get_fundamentals_snapshot')

    const dir = makeTempDir('hf-v100-mcp-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const nowDate = new Date('2026-12-13T09:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })

    // Seed personal ledger with canary 8362517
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

    // Fundamentals service backed by mock session whose name & caps even include canary 8362517 to prove privacy_ratio_only redaction!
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

    let slowHook: (() => Promise<void>) | null = null
    let wireFundamentals = true
    const mcp = new McpService({
      securityDir: paths.securityDir,
      appVersion: '1.0.0',
      guard,
      withAuthorizedRepos: async (fn) => {
        if (slowHook) await slowHook()
        const access: McpReposAccess = {
          portfolio: repos.portfolio,
          obligations: repos.obligations,
          settingsAlerts: repos.settingsAlerts,
          ...(wireFundamentals ? { fundamentalsMacroService } : {})
        }
        return fn(access)
      }
    })
    activeMcps.push(mcp)

    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    // 1. Vault locked refusal on get_fundamentals_snapshot
    expect(guard.isLocked()).toBe(true)
    expect(
      await mcp.handleReadOnlyToolCall(
        'get_fundamentals_snapshot',
        { symbol: '600519', market: 'CN_A' },
        { callerAuthOk: true }
      )
    ).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })

    // 2. Unlock and verify ALL 21 tools pass in privacy_ratio_only with ZERO 8362517 canary leakage!
    expect((await guard.unlock('246810')).ok).toBe(true)

    const allToolArgs: Record<(typeof MCP_READ_ONLY_TOOLS)[number], Record<string, unknown>> = {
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

    for (const tool of MCP_READ_ONLY_TOOLS) {
      const res = await mcp.handleReadOnlyToolCall(tool, allToolArgs[tool], { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toContain('8362517')
      expect(json).not.toContain('83,625.17')
      expect(json).not.toContain('83.62517')
      expect(json).not.toContain('Secret Account')
      expect(json).not.toContain('Moutai Canary')
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
    }

    // 3. Structural check on get_fundamentals_snapshot in privacy_ratio_only
    const privRes = await mcp.handleReadOnlyToolCall(
      'get_fundamentals_snapshot',
      { symbol: '600519', market: 'CN_A' },
      { callerAuthOk: true }
    )
    expect(privRes.ok).toBe(true)
    if (privRes.ok) {
      expect(privRes.data).toMatchObject({
        mode: 'privacy_ratio_only',
        available: true,
        symbol: '600519',
        market: 'CN_A',
        peTtm: 22.5,
        pbRatio: 6.4,
        roePct: 29.8,
        totalMarketCap: null,
        floatMarketCap: null,
        valuationBand: 'elevated',
        source: 'eastmoney_push2',
        offlineFallback: false
      })
      expect(privRes.data.name).toBeUndefined()
    }

    // 4. full_amounts mode preserves name and market caps
    await mcp.updateSettings({ accessMode: 'full_amounts' })
    const fullRes = await mcp.handleReadOnlyToolCall(
      'get_fundamentals_snapshot',
      { symbol: '600519', market: 'CN_A' },
      { callerAuthOk: true }
    )
    expect(fullRes.ok).toBe(true)
    if (fullRes.ok) {
      expect(fullRes.data.mode).toBe('full_amounts')
      expect(fullRes.data.name).toBe('CanaryName 8362517')
      expect(fullRes.data.totalMarketCap).toBe(83625170000)
      expect(fullRes.data.floatMarketCap).toBe(83625170000)
    }

    // 5. Graceful unavailable fallback when fundamentalsMacroService is not wired
    wireFundamentals = false
    const unwiredRes = await mcp.handleReadOnlyToolCall(
      'get_fundamentals_snapshot',
      { symbol: '600519', market: 'CN_A' },
      { callerAuthOk: true }
    )
    expect(unwiredRes.ok).toBe(true)
    if (unwiredRes.ok) {
      expect(unwiredRes.data.available).toBe(false)
      expect(unwiredRes.data.valuationBand).toBe('unavailable')
      expect(unwiredRes.data.offlineFallback).toBe(true)
    }
    wireFundamentals = true

    // 6. Mid-flight revocation suppresses response
    slowHook = async () => {
      mcp.revokeAllInFlight('midflight_v100')
    }
    const revokedRes = await mcp.handleReadOnlyToolCall(
      'get_fundamentals_snapshot',
      { symbol: '600519', market: 'CN_A' },
      { callerAuthOk: true }
    )
    slowHook = null
    expect(revokedRes).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })

    // 7. Loopback HTTP JSON-RPC exposes all 21 tools & enforces auth/lock revocation
    await mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'privacy_ratio_only'
    })
    const { token } = mcp.rotateToken()
    const port = mcp.getBoundHttpPort()!

    const sendRpc = (
      body: string,
      headers: Record<string, string>
    ): Promise<{ status: number; text: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/mcp',
            method: 'POST',
            headers
          },
          (res) => {
            let buf = ''
            res.on('data', (c) => {
              buf += c.toString()
            })
            res.on('end', () => resolve({ status: res.statusCode ?? 0, text: buf }))
          }
        )
        req.on('error', reject)
        req.end(body)
      })

    const listRes = await sendRpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      Host: `127.0.0.1:${port}`,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    })
    expect(listRes.status).toBe(200)
    const parsedList = JSON.parse(listRes.text) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { type?: string } }> }
    }
    expect(parsedList.result?.tools).toHaveLength(63)
    expect(parsedList.result?.tools?.map((t) => t.name)).toContain('get_fundamentals_snapshot')

    const callRes = await sendRpc(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'get_fundamentals_snapshot',
          arguments: { symbol: '600519', market: 'CN_A' }
        }
      }),
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    )
    expect(callRes.status).toBe(200)
    expect(callRes.text).not.toContain('8362517')
    const parsedCall = JSON.parse(callRes.text) as {
      result?: { structuredContent?: { peTtm?: number; valuationBand?: string } }
    }
    expect(parsedCall.result?.structuredContent?.peTtm).toBe(22.5)
    expect(parsedCall.result?.structuredContent?.valuationBand).toBe('elevated')

    // Lock vault -> HTTP call blocked with 423; invalidateTokensOnContextChange('lock') -> old token returns 401!
    guard.lock()
    const lockedHttp = await sendRpc(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_fundamentals_snapshot',
          arguments: { symbol: '600519', market: 'CN_A' }
        }
      }),
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    )
    expect(lockedHttp.status).toBe(423)

    mcp.invalidateTokensOnContextChange('lock')
    const revokedTokenHttp = await sendRpc(
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    )
    expect(revokedTokenHttp.status).toBe(401)
  })
})
