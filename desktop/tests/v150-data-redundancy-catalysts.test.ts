import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { FundamentalsMacroService } from '../src/main/services/fundamentals/fundamentalsMacroService'
import {
  ALLOWED_CATALYST_HOSTS,
  SYMBOL_CATALYST_TTL_MS,
  createSymbolCatalystService,
  validateAllowedCatalystUrl
} from '../src/main/services/intel/symbolCatalystService'
import {
  OhlcvService,
  computeOhlcvBarChangePct,
  isValidOhlcvBar,
  parseSafeOhlcvChangePct,
  parseSafeOhlcvVolume
} from '../src/main/services/quotes/ohlcvService'
import {
  ALLOWED_QUOTE_HOSTS,
  QuoteFetchError,
  QuoteSessionClient,
  type ElectronSessionLike,
  type QuoteHttpResponse
} from '../src/main/services/quotes/sessionClient'
import { toScaledPrice } from '../src/shared/engine/money'

const tempDirs: string[] = []
const openCaches: MarketCacheDb[] = []

function makeTempDir(prefix = 'hf-v150-data-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackCache(db: MarketCacheDb): MarketCacheDb {
  openCaches.push(db)
  return db
}

function makeQuoteHttpResponse(
  payload: unknown,
  url: string,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' }
): QuoteHttpResponse {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const bytes = new TextEncoder().encode(text)
  return {
    status,
    headers: new Headers(headers),
    finalUrl: url,
    bytes,
    text: () => text,
    json: <T = unknown>() => JSON.parse(text) as T
  }
}

function makeWebResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' }
): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return new Response(text, {
    status,
    headers: new Headers(headers)
  })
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

/**
 * Builds a realistic tilde-delimited Tencent Finance `qt.gtimg.cn` payload with exact field indices.
 */
function buildTencentPayload(
  querySymbol: string,
  overrides: Record<number, string>,
  totalFields = 66
): string {
  const fields = Array.from({ length: totalFields }, () => '')
  for (const [idxStr, val] of Object.entries(overrides)) {
    fields[Number(idxStr)] = val
  }
  return `v_${querySymbol}="${fields.join('~')}";`
}

afterEach(() => {
  while (openCaches.length > 0) {
    try {
      openCaches.pop()!.close()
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

// ---------------------------------------------------------------------------
// A) Multi-Source Fundamentals Redundancy & Provenance
// ---------------------------------------------------------------------------

describe('v1.5.0 FundamentalsMacroService multi-source redundancy & provenance', () => {
  it('falls back to Tencent qt.gtimg.cn for CN_A when EastMoney fails and attaches exact provenance', async () => {
    const requestedUrls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url)
      expect(ALLOWED_QUOTE_HOSTS.has(new URL(url).hostname)).toBe(true)

      if (url.includes('push2.eastmoney.com')) {
        throw new QuoteFetchError('NETWORK_ERROR', 'EastMoney timeout')
      }
      if (url.includes('qt.gtimg.cn/q=sh600519')) {
        const body = buildTencentPayload('sh600519', {
          0: '1',
          1: '贵州茅台',
          2: '600519',
          3: '1520.00',
          4: '1500.00',
          39: '21.85', // PE-TTM
          44: '19080.50', // Float Market Cap (亿元)
          45: '19100.00', // Total Market Cap (亿元)
          46: '6.42', // PB ratio
          52: '20.10', // PE Dynamic
          53: '22.30', // PE Static
          64: '3.18' // Dividend yield %
        })
        return makeQuoteHttpResponse(body, url, 200, { 'content-type': 'text/plain; charset=gbk' })
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-14T08:00:00.000Z')
    })

    const snap = await svc.getFundamentalsSnapshot({ symbol: 'SH600519', market: 'CN_A' })
    expect(snap).toMatchObject({
      symbol: '600519',
      market: 'CN_A',
      name: '贵州茅台',
      currency: 'CNY',
      peTtm: 21.85,
      peDynamic: 20.1,
      peStatic: 22.3,
      pbRatio: 6.42,
      dividendYieldPct: 3.18,
      totalMarketCap: 1_910_000_000_000,
      floatMarketCap: 1_908_050_000_000,
      valuationBand: 'elevated',
      source: 'tencent_qt',
      offlineFallback: false,
      fallbackUsed: true,
      fallbackChainTried: ['eastmoney_push2', 'tencent_qt']
    })
    expect(snap.degradedReason).toContain('eastmoney_push2')
    expect(snap.degradedReason).toContain('tencent_qt')
    expect(requestedUrls.some((u) => u.includes('qt.gtimg.cn/q=sh600519'))).toBe(true)
  })

  it('fills incomplete CN_A / HK EastMoney fields from Tencent without overwriting already-valid primary fields', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('secid=0.000001')) {
        // Primary has peTtm = 0 (legitimate 0!) and totalMarketCap, but misses pbRatio
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '000001',
              f58: '平安银行',
              f164: 0, // legitimate 0.00 PE-TTM -> MUST NOT be overwritten!
              f167: '-', // missing PB
              f116: 220_000_000_000,
              f117: '-',
              f173: 10.5
            }
          },
          url
        )
      }
      if (url.includes('qt.gtimg.cn/q=sz000001')) {
        const body = buildTencentPayload('sz000001', {
          0: '51',
          1: '平安银行',
          2: '000001',
          39: '7.25', // MUST NOT overwrite primary's legitimate 0!
          44: '2150.00',
          45: '2300.00', // MUST NOT overwrite primary's 220B!
          46: '0.58', // Fills missing PB!
          64: '0.00' // Legitimate 0 dividend yield preserved!
        })
        return makeQuoteHttpResponse(body, url)
      }
      if (url.includes('secid=116.00700')) {
        // HK EastMoney primary has peTtm & totalMarketCap, misses pbRatio
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '00700',
              f58: '腾讯控股',
              f164: 1850, // 18.50
              f167: '-', // missing PB
              f116: 3_800_000_000_000
            }
          },
          url
        )
      }
      if (url.includes('qt.gtimg.cn/q=hk00700')) {
        // Real Tencent HK format: fields[46] is English name 'TENCENT', fields[58] is PB ratio!
        const body = buildTencentPayload(
          'hk00700',
          {
            0: '100',
            1: '腾讯控股',
            2: '00700',
            39: '20.10', // MUST NOT overwrite primary's 18.50!
            44: '37000.00',
            45: '39000.00', // MUST NOT overwrite primary's 3.8T!
            46: 'TENCENT', // English name — MUST be ignored for PB!
            58: '3.65' // True HK PB index -> fills missing PB!
          },
          78
        )
        return makeQuoteHttpResponse(body, url)
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-14T08:00:00.000Z')
    })

    const cn = await svc.getFundamentalsSnapshot({ symbol: '000001', market: 'CN_A' })
    expect(cn.peTtm).toBe(0) // Primary's legitimate 0 preserved!
    expect(cn.pbRatio).toBe(0.58) // Filled from Tencent!
    expect(cn.totalMarketCap).toBe(220_000_000_000) // Primary preserved!
    expect(cn.floatMarketCap).toBe(215_000_000_000) // Filled from Tencent!
    expect(cn.dividendYieldPct).toBe(0) // Legitimate 0 preserved from Tencent!
    expect(cn.source).toBe('eastmoney_push2+tencent_qt')
    expect(cn.fallbackUsed).toBe(true)
    expect(cn.fallbackChainTried).toEqual(['eastmoney_push2', 'tencent_qt'])
    expect(cn.degradedReason).toContain('pbRatio')

    const hk = await svc.getFundamentalsSnapshot({ symbol: '700.HK', market: 'HK' })
    expect(hk.peTtm).toBe(18.5) // Primary preserved!
    expect(hk.pbRatio).toBe(3.65) // Parsed from Tencent HK fields[58]!
    expect(hk.totalMarketCap).toBe(3_800_000_000_000) // Primary preserved!
    expect(hk.source).toBe('eastmoney_push2+tencent_qt')
    expect(hk.fallbackUsed).toBe(true)
    expect(hk.fallbackChainTried).toEqual(['eastmoney_push2', 'tencent_qt'])
  })

  it('rejects NaN/Infinity/invalid Tencent values while preserving legitimate 0 metrics and rejecting spoofed codes', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('push2.eastmoney.com')) {
        return makeQuoteHttpResponse({ data: null }, url, 503)
      }
      if (url.includes('qt.gtimg.cn/q=sz300750')) {
        const body = buildTencentPayload('sz300750', {
          0: '51',
          1: '宁德时代',
          2: '300750',
          39: '0.00', // Legitimate 0 PE -> preserved as 0
          44: 'NaN', // Invalid -> null
          45: 'Infinity', // Invalid -> null
          46: '0', // Legitimate 0 PB -> preserved as 0
          52: '-Infinity', // Invalid -> null
          64: '0.00' // Legitimate 0 dividend yield -> preserved as 0
        })
        return makeQuoteHttpResponse(body, url)
      }
      if (url.includes('qt.gtimg.cn/q=sh601318')) {
        // Spoofed stock code mismatch (asked 601318, returned 600000) -> MUST be rejected!
        const body = buildTencentPayload('sh601318', {
          0: '1',
          1: '浦发银行',
          2: '600000',
          39: '6.50',
          45: '3000.00',
          46: '0.50'
        })
        return makeQuoteHttpResponse(body, url)
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-14T08:00:00.000Z')
    })

    const zeroMetrics = await svc.getFundamentalsSnapshot({ symbol: '300750', market: 'CN_A' })
    expect(zeroMetrics.source).toBe('tencent_qt')
    expect(zeroMetrics.peTtm).toBe(0)
    expect(zeroMetrics.pbRatio).toBe(0)
    expect(zeroMetrics.dividendYieldPct).toBe(0)
    expect(zeroMetrics.peDynamic).toBeNull()
    expect(zeroMetrics.totalMarketCap).toBeNull()
    expect(zeroMetrics.floatMarketCap).toBeNull()
    expect(zeroMetrics.fallbackUsed).toBe(true)

    const spoofed = await svc.getFundamentalsSnapshot({ symbol: '601318', market: 'CN_A' })
    expect(spoofed.source).toBeNull()
    expect(spoofed.valuationBand).toBe('unavailable')
    expect(spoofed.fallbackUsed).toBe(false)
  })

  it('falls back from Yahoo primary to EastMoney overseas (105./106./107. for US, 116. for HK) and fills missing fields cleanly', async () => {
    const requestedUrls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url)

      // Scenario 1: US BABA — Yahoo fails (503), EastMoney 105 misses, 106 (NYSE) succeeds!
      if (url.includes('/v8/finance/chart/BABA')) {
        return makeQuoteHttpResponse({}, url, 503)
      }
      if (url.includes('secid=105.BABA')) {
        return makeQuoteHttpResponse({ data: null }, url)
      }
      if (url.includes('secid=106.BABA')) {
        return makeQuoteHttpResponse(
          {
            data: {
              f57: 'BABA',
              f58: 'Alibaba Group',
              f164: 1520, // 15.20
              f167: 165, // 1.65
              f116: 210_000_000_000,
              f117: 210_000_000_000,
              f173: 9.8
            }
          },
          url
        )
      }

      // Scenario 2: US NVDA — Yahoo returns partial (peTtm & dividendYieldPct=0), EastMoney 105 fills pbRatio & marketCap!
      if (url.includes('/v8/finance/chart/NVDA')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'NVDA',
                    shortName: 'NVIDIA Corp',
                    currency: 'USD',
                    trailingPE: 46.5,
                    dividendYieldPct: 0 // legitimate 0
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('secid=105.NVDA')) {
        return makeQuoteHttpResponse(
          {
            data: {
              f57: 'NVDA',
              f58: '英伟达',
              f164: 5200, // 52.00 — MUST NOT overwrite Yahoo's 46.5!
              f167: 4120, // 41.20 -> fills missing pbRatio!
              f116: 3_200_000_000_000 // fills missing totalMarketCap!
            }
          },
          url
        )
      }

      // Scenario 3: HK 09988 with Yahoo primary -> EastMoney 116.09988 enrichment
      if (url.includes('/v8/finance/chart/9988.HK')) {
        return makeQuoteHttpResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: '9988.HK',
                    shortName: 'ALIBABA-W',
                    currency: 'HKD',
                    trailingPE: 14.8
                  }
                }
              ]
            }
          },
          url
        )
      }
      if (url.includes('secid=116.09988')) {
        return makeQuoteHttpResponse(
          {
            data: {
              f57: '09988',
              f58: '阿里巴巴-W',
              f164: 1620, // MUST NOT overwrite Yahoo's 14.8!
              f167: 155, // 1.55 -> fills pbRatio
              f116: 1_650_000_000_000 // fills totalMarketCap
            }
          },
          url
        )
      }

      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-14T08:00:00.000Z')
    })

    const baba = await svc.getFundamentalsSnapshot({ symbol: 'BABA', market: 'US' })
    expect(baba).toMatchObject({
      symbol: 'BABA',
      market: 'US',
      peTtm: 15.2,
      pbRatio: 1.65,
      totalMarketCap: 210_000_000_000,
      source: 'eastmoney_push2',
      fallbackUsed: true,
      fallbackChainTried: ['yahoo_v8', 'eastmoney_push2']
    })
    expect(requestedUrls.some((u) => u.includes('secid=105.BABA'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('secid=106.BABA'))).toBe(true)

    const nvda = await svc.getFundamentalsSnapshot({ symbol: 'NVDA', market: 'US' })
    expect(nvda.peTtm).toBe(46.5) // Yahoo primary preserved!
    expect(nvda.dividendYieldPct).toBe(0) // Legitimate 0 preserved!
    expect(nvda.pbRatio).toBe(41.2) // Filled by EastMoney 105!
    expect(nvda.totalMarketCap).toBe(3_200_000_000_000) // Filled by EastMoney 105!
    expect(nvda.source).toBe('yahoo_v8+eastmoney_push2')
    expect(nvda.fallbackUsed).toBe(true)
    expect(nvda.fallbackChainTried).toEqual(['yahoo_v8', 'eastmoney_push2'])

    const hkEnriched = await svc.getFundamentalsSnapshot({
      symbol: '09988',
      market: 'HK',
      providerOrder: ['yahoo_v8', 'eastmoney_push2']
    })
    expect(hkEnriched.peTtm).toBe(14.8) // Yahoo primary preserved!
    expect(hkEnriched.pbRatio).toBe(1.55) // Filled by EastMoney 116.09988!
    expect(hkEnriched.totalMarketCap).toBe(1_650_000_000_000)
    expect(hkEnriched.source).toBe('yahoo_v8+eastmoney_push2')
    expect(hkEnriched.fallbackUsed).toBe(true)
    expect(hkEnriched.fallbackChainTried).toEqual(['yahoo_v8', 'eastmoney_push2'])
  })
})

// ---------------------------------------------------------------------------
// B) OHLCV Redundancy Provenance & Zero-Metric Guard
// ---------------------------------------------------------------------------

describe('v1.5.0 OhlcvService redundancy provenance & zero-metric guard', () => {
  it('verifies pure zero-metric preservation and NaN/Infinity/non-positive rejection helpers', () => {
    // Legitimate zeros MUST be preserved as 0 (never null!)
    expect(parseSafeOhlcvVolume(0)).toBe(0)
    expect(parseSafeOhlcvVolume('0')).toBe(0)
    expect(parseSafeOhlcvVolume('0.00')).toBe(0)
    expect(Object.is(parseSafeOhlcvVolume(-0), 0)).toBe(true)

    expect(parseSafeOhlcvChangePct(0)).toBe(0)
    expect(parseSafeOhlcvChangePct('0')).toBe(0)
    expect(parseSafeOhlcvChangePct('-0.00')).toBe(0)
    expect(parseSafeOhlcvChangePct(-3.45)).toBe(-3.45)

    // Flat day close === prevClose -> strictly 0!
    expect(computeOhlcvBarChangePct(toScaledPrice(100), toScaledPrice(100))).toBe(0)
    expect(computeOhlcvBarChangePct(toScaledPrice(105), toScaledPrice(100))).toBe(5)

    // NaN / Infinity / negative volume / non-positive close / coerced objects MUST be rejected
    expect(parseSafeOhlcvVolume(Number.NaN)).toBeNull()
    expect(parseSafeOhlcvVolume(Number.POSITIVE_INFINITY)).toBeNull()
    expect(parseSafeOhlcvVolume(-1)).toBeNull()
    expect(parseSafeOhlcvVolume('NaN')).toBeNull()
    expect(parseSafeOhlcvVolume([])).toBeNull()

    expect(parseSafeOhlcvChangePct(Number.NaN)).toBeNull()
    expect(parseSafeOhlcvChangePct(Number.NEGATIVE_INFINITY)).toBeNull()
    expect(parseSafeOhlcvChangePct('Infinity')).toBeNull()
    expect(parseSafeOhlcvChangePct('--')).toBeNull()

    expect(computeOhlcvBarChangePct(0, toScaledPrice(100))).toBeNull()
    expect(computeOhlcvBarChangePct(toScaledPrice(100), 0)).toBeNull()
    expect(computeOhlcvBarChangePct(Number.NaN, toScaledPrice(100))).toBeNull()
    expect(computeOhlcvBarChangePct(Number.POSITIVE_INFINITY, toScaledPrice(100))).toBeNull()

    expect(
      isValidOhlcvBar({
        barDate: '2026-12-10',
        openScaled: toScaledPrice(10),
        highScaled: toScaledPrice(11),
        lowScaled: toScaledPrice(9),
        closeScaled: toScaledPrice(10)
      })
    ).toBe(true)
    expect(
      isValidOhlcvBar({
        barDate: '2026-12-10',
        openScaled: toScaledPrice(10),
        highScaled: toScaledPrice(11),
        lowScaled: toScaledPrice(9),
        closeScaled: 0
      })
    ).toBe(false)
    expect(
      isValidOhlcvBar({
        barDate: '2026-12-10',
        openScaled: toScaledPrice(10),
        highScaled: toScaledPrice(11),
        lowScaled: toScaledPrice(9),
        closeScaled: Number.NaN
      })
    ).toBe(false)
  })

  it('tracks exact fallback provenance across Yahoo query1 -> query2 -> EastMoney and CN EastMoney -> Yahoo', async () => {
    const dir = makeTempDir('hf-v150-ohlcv-prov-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-14T10:00:00.000Z')
    const ts1 = Date.UTC(2026, 11, 10) / 1000
    const ts2 = Date.UTC(2026, 11, 11) / 1000

    const session = makeMockSession((url) => {
      // 1. US MSFT: query1 fails (503), query2 fails (503), EastMoney 105.MSFT succeeds!
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/MSFT')) {
        return makeWebResponse({}, 503)
      }
      if (url.includes('query2.finance.yahoo.com/v8/finance/chart/MSFT')) {
        return makeWebResponse({}, 503)
      }
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=105.MSFT')) {
        return makeWebResponse({
          data: {
            code: 'MSFT',
            market: 105,
            klines: [
              '2026-12-10,420.00,425.00,426.00,419.00,15000000,6375000000,1.67,1.19,5.00,0.20',
              '2026-12-11,425.00,425.00,427.00,423.00,0,0,0.94,0.00,0.00,0.00'
            ]
          }
        })
      }

      // 2. JP 7203: query1 fails (429/500), query2 succeeds!
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/7203.T')) {
        return makeWebResponse({}, 503)
      }
      if (url.includes('query2.finance.yahoo.com/v8/finance/chart/7203.T')) {
        return makeWebResponse({
          chart: {
            result: [
              {
                meta: { symbol: '7203.T', currency: 'JPY', instrumentType: 'EQUITY', gmtoffset: 32400 },
                timestamp: [ts1, ts2],
                indicators: {
                  quote: [
                    {
                      open: [2800, 2820],
                      high: [2840, 2840],
                      low: [2790, 2810],
                      close: [2820, 2820],
                      volume: [1_000_000, 0]
                    }
                  ],
                  adjclose: [{ adjclose: [2820, 2820] }]
                }
              }
            ]
          }
        })
      }

      // 3. CN_A 600519: EastMoney fails (502), Yahoo 600519.SS succeeds!
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=1.600519')) {
        return makeWebResponse({}, 502)
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/600519.SS')) {
        return makeWebResponse({
          chart: {
            result: [
              {
                meta: { symbol: '600519.SS', currency: 'CNY', instrumentType: 'EQUITY', gmtoffset: 28800 },
                timestamp: [ts1, ts2],
                indicators: {
                  quote: [
                    {
                      open: [1500, 1520],
                      high: [1530, 1525],
                      low: [1495, 1510],
                      close: [1520, 1520],
                      volume: [20_000, 0]
                    }
                  ],
                  adjclose: [{ adjclose: [1520, 1520] }]
                }
              }
            ]
          }
        })
      }

      return makeWebResponse({}, 404)
    })

    const svc = new OhlcvService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session }),
      nowProvider: () => fixedNow
    })

    // 1. US MSFT fell back query1 -> query2 -> eastmoney_kline
    const msftSync = await svc.syncSymbolOhlcv({ symbol: 'MSFT', market: 'US' })
    expect(msftSync.errorMessage).toBeNull()
    expect(msftSync.sourceUsed).toBe('eastmoney_kline')
    expect(msftSync.fallbackUsed).toBe(true)
    expect(msftSync.fallbackChainTried).toEqual(['yahoo_v8', 'yahoo_v8_query2', 'eastmoney_kline'])

    const msftInd = svc.getOhlcvWithIndicators({ symbol: 'MSFT', market: 'US' })
    expect(msftInd.sourceUsed).toBe('eastmoney_kline')
    expect(msftInd.fallbackUsed).toBe(true)
    expect(msftInd.fallbackChainTried).toEqual(['yahoo_v8', 'yahoo_v8_query2', 'eastmoney_kline'])
    // Flat day (425 -> 425) with zero volume/turnover strictly preserves 0!
    expect(msftInd.latestChangePct).toBe(0)
    expect(msftInd.bars[1].volume).toBe(0)
    expect(msftInd.bars[1].turnoverMinor).toBe(0)
    expect(msftInd.bars[1].turnoverRatePct).toBe(0)

    // 2. JP 7203 fell back query1 -> query2
    const jpSync = await svc.syncSymbolOhlcv({ symbol: '7203', market: 'JP' })
    expect(jpSync.errorMessage).toBeNull()
    expect(jpSync.sourceUsed).toBe('yahoo_v8_query2')
    expect(jpSync.fallbackUsed).toBe(true)
    expect(jpSync.fallbackChainTried).toEqual(['yahoo_v8', 'yahoo_v8_query2'])
    const jpInd = svc.getOhlcvWithIndicators({ symbol: '7203', market: 'JP' })
    expect(jpInd.bars[1].volume).toBe(0)
    expect(jpInd.latestChangePct).toBe(0)

    // 3. CN_A 600519 fell back eastmoney_kline -> yahoo_v8
    const cnSync = await svc.syncSymbolOhlcv({ symbol: '600519', market: 'CN_A' })
    expect(cnSync.errorMessage).toBeNull()
    expect(cnSync.sourceUsed).toBe('yahoo_v8')
    expect(cnSync.fallbackUsed).toBe(true)
    expect(cnSync.fallbackChainTried).toEqual(['eastmoney_kline', 'yahoo_v8'])
  })

  it('rejects NaN, Infinity, and non-positive close bars while retaining legitimate zero-volume flat bars', async () => {
    const dir = makeTempDir('hf-v150-ohlcv-zero-')
    const cacheDb = trackCache(new MarketCacheDb(path.join(dir, 'market-cache.db')))
    const fixedNow = new Date('2026-12-14T10:00:00.000Z')
    const ts1 = Date.UTC(2026, 11, 7) / 1000
    const ts2 = Date.UTC(2026, 11, 8) / 1000
    const ts3 = Date.UTC(2026, 11, 9) / 1000
    const ts4 = Date.UTC(2026, 11, 10) / 1000
    const ts5 = Date.UTC(2026, 11, 11) / 1000

    const session = makeMockSession((url) => {
      if (url.includes('push2his.eastmoney.com') && url.includes('secid=0.000001')) {
        return makeWebResponse({
          data: {
            code: '000001',
            market: 0,
            klines: [
              '2026-12-07,10.00,10.00,10.10,9.90,50000,500000,2.0,0.0,0.0,0.50',
              // Bad bars: non-positive close, NaN, Infinity — ALL MUST be rejected!
              '2026-12-08,10.00,0,10.10,9.90,1000,10000,0,0,0,0',
              '2026-12-09,10.00,-5.00,10.10,9.90,1000,10000,0,0,0,0',
              '2026-12-10,10.00,NaN,10.10,9.90,1000,10000,0,0,0,0',
              '2026-12-11,10.00,Infinity,10.10,9.90,1000,10000,0,0,0,0',
              // Valid suspended/flat day with volume=0, turnover=0, changePct=0 — MUST be preserved!
              '2026-12-12,10.00,10.00,10.00,10.00,0,0,0.00,0.00,0.00,0.00'
            ]
          }
        })
      }
      if (url.includes('query1.finance.yahoo.com/v8/finance/chart/AAPL')) {
        return makeWebResponse({
          chart: {
            result: [
              {
                meta: { symbol: 'AAPL', currency: 'USD', instrumentType: 'EQUITY', gmtoffset: 0 },
                timestamp: [ts1, ts2, ts3, ts4, ts5],
                indicators: {
                  quote: [
                    {
                      open: [220, 220, 220, 220, 220],
                      high: [222, 222, 222, 222, 220],
                      low: [219, 219, 219, 219, 220],
                      // ts2=0, ts3=-1, ts4=null (JSON doesn't carry NaN/Infinity; non-positive & null rejected)
                      close: [220, 0, -1, null, 220],
                      volume: [1_000_000, 100, 100, 100, 0]
                    }
                  ],
                  adjclose: [{ adjclose: [220, 0, -1, null, 220] }]
                }
              }
            ]
          }
        })
      }
      return makeWebResponse({}, 404)
    })

    const svc = new OhlcvService({
      cacheDb,
      sessionClient: new QuoteSessionClient({ session }),
      nowProvider: () => fixedNow
    })

    const cnSync = await svc.syncSymbolOhlcv({ symbol: '000001', market: 'CN_A' })
    expect(cnSync.errorMessage).toBeNull()
    expect(cnSync.insertedOrUpdatedBars).toBe(2)
    expect(cnSync.sourceUsed).toBe('eastmoney_kline')
    expect(cnSync.fallbackUsed).toBe(false)

    const cnInd = svc.getOhlcvWithIndicators({ symbol: '000001', market: 'CN_A' })
    expect(cnInd.bars.map((b) => b.barDate)).toEqual(['2026-12-07', '2026-12-12'])
    expect(cnInd.bars[1].volume).toBe(0)
    expect(cnInd.bars[1].turnoverMinor).toBe(0)
    expect(cnInd.bars[1].turnoverRatePct).toBe(0)
    expect(cnInd.latestChangePct).toBe(0)

    const usSync = await svc.syncSymbolOhlcv({ symbol: 'AAPL', market: 'US' })
    expect(usSync.errorMessage).toBeNull()
    expect(usSync.insertedOrUpdatedBars).toBe(2)
    const usInd = svc.getOhlcvWithIndicators({ symbol: 'AAPL', market: 'US' })
    expect(usInd.bars.map((b) => b.barDate)).toEqual(['2026-12-07', '2026-12-11'])
    expect(usInd.bars[1].volume).toBe(0)
    expect(usInd.latestChangePct).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// C) Zero-API-Key Symbol-Targeted Announcements & Catalyst Aggregator
// ---------------------------------------------------------------------------

describe('v1.5.0 SymbolCatalystService announcements, SEC EDGAR, Yahoo RSS & resilience', () => {
  it('enforces strict HTTPS host allowlist, blocks SSRF/disallowed redirects, and rejects XXE/non-RSS HTML payloads', async () => {
    expect(ALLOWED_CATALYST_HOSTS.has('np-anotice-stock.eastmoney.com')).toBe(true)
    expect(ALLOWED_CATALYST_HOSTS.has('data.sec.gov')).toBe(true)
    expect(ALLOWED_CATALYST_HOSTS.has('feeds.finance.yahoo.com')).toBe(true)

    expect(() =>
      validateAllowedCatalystUrl('http://np-anotice-stock.eastmoney.com/api/security/ann')
    ).toThrow(/HTTPS/i)
    expect(() => validateAllowedCatalystUrl('https://127.0.0.1/internal')).toThrow(/allowlist/i)
    expect(() => validateAllowedCatalystUrl('https://evil.example.com/rss')).toThrow(/allowlist/i)
    expect(() => validateAllowedCatalystUrl('https://user:pass@data.sec.gov/submissions/CIK0000320193.json')).toThrow(
      /Credentials/i
    )
    expect(() => validateAllowedCatalystUrl('https://data.sec.gov:8443/submissions/CIK0000320193.json')).toThrow(
      /443/i
    )

    // 1. Disallowed redirect hop MUST be blocked -> source_failed (NEVER empty_confirmed!)
    const redirectSvc = createSymbolCatalystService({
      fetchImpl: vi.fn(async () =>
        makeWebResponse('', 302, { location: 'https://evil.example.com/phish' })
      )
    })
    const redirectRes = await redirectSvc.getSymbolCatalysts({ symbol: '00700', market: 'HK' })
    expect(redirectRes.status).toBe('source_failed')
    expect(redirectRes.items).toEqual([])
    expect(redirectRes.degradedReason).toContain('allowlist')

    // 2. XXE payload in RSS XML MUST be rejected -> source_failed!
    const xxeSvc = createSymbolCatalystService({
      fetchImpl: vi.fn(async () =>
        makeWebResponse(
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&xxe;</title></item></channel></rss>',
          200,
          { 'content-type': 'application/xml' }
        )
      )
    })
    const xxeRes = await xxeSvc.getSymbolCatalysts({ symbol: '00700', market: 'HK' })
    expect(xxeRes.status).toBe('source_failed')
    expect(xxeRes.degradedReason).toContain('XXE')

    // 3. HTML error page returned with HTTP 200 on Yahoo RSS MUST be rejected -> source_failed (NEVER empty_confirmed!)
    const htmlSvc = createSymbolCatalystService({
      fetchImpl: vi.fn(async () =>
        makeWebResponse('<html><body><h1>Rate Limited</h1></body></html>', 200, {
          'content-type': 'text/html'
        })
      )
    })
    const htmlRes = await htmlSvc.getSymbolCatalysts({ symbol: '7203', market: 'JP' })
    expect(htmlRes.status).toBe('source_failed')
    expect(htmlRes.items).toEqual([])
    expect(htmlRes.degradedReason).toContain('RSS/Atom')
  })

  it('aggregates CN_A EastMoney official announcements, classifies categories/sentiment, confirms empty, and falls back safely', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('np-anotice-stock.eastmoney.com') && url.includes('stock_list=600519')) {
        return makeWebResponse({
          success: 1,
          error: '',
          data: {
            list: [
              {
                art_code: 'AN202612130001',
                title: '贵州茅台:2026年半年度权益分派实施公告',
                notice_date: '2026-12-13 00:00:00',
                display_time: '2026-12-13 18:30:00:000',
                columns: [{ column_name: '权益分派' }],
                codes: [{ stock_code: '600519', short_name: '贵州茅台' }]
              },
              {
                art_code: 'AN202612120002',
                title: '贵州茅台:2026年第三季度报告',
                notice_date: '2026-12-12 00:00:00',
                display_time: '2026-12-12 17:00:00:000',
                columns: [{ column_name: '三季报' }],
                codes: [{ stock_code: '600519' }]
              },
              {
                art_code: 'AN202612110003',
                title: '贵州茅台:关于以集中竞价交易方式回购公司股份进展的公告',
                notice_date: '2026-12-11 00:00:00',
                columns: [{ column_name: '股份回购' }],
                codes: [{ stock_code: '600519' }]
              },
              {
                art_code: 'AN202612100004',
                title: '贵州茅台:关于子公司重大诉讼风险提示公告',
                notice_date: '2026-12-10 00:00:00',
                columns: [{ column_name: '风险提示' }],
                codes: [{ stock_code: '600519' }]
              }
            ],
            total_hits: 4
          }
        })
      }
      if (url.includes('np-anotice-stock.eastmoney.com') && url.includes('stock_list=601988')) {
        // Genuine confirmed 0 announcements!
        return makeWebResponse({ success: 1, error: '', data: { list: [], total_hits: 0 } })
      }
      if (url.includes('np-anotice-stock.eastmoney.com') && url.includes('stock_list=000858')) {
        // Primary fails -> triggers Yahoo RSS safe fallback
        return makeWebResponse({ success: 0, error: 'upstream overloaded' }, 503)
      }
      if (url.includes('feeds.finance.yahoo.com/rss/2.0/headline?s=000858.SZ')) {
        return makeWebResponse(
          `<?xml version="1.0" encoding="UTF-8"?>
          <rss version="2.0"><channel>
            <item>
              <title>Wuliangye raises dividend payout ratio for shareholders</title>
              <link>https://finance.yahoo.com/news/wuliangye-dividend-000858.html</link>
              <pubDate>Sun, 13 Dec 2026 12:00:00 GMT</pubDate>
              <description>Strong cash flow supports higher payout.</description>
            </item>
          </channel></rss>`,
          200,
          { 'content-type': 'application/rss+xml' }
        )
      }
      if (url.includes('np-anotice-stock.eastmoney.com') && url.includes('stock_list=000002')) {
        return makeWebResponse({}, 503)
      }
      if (url.includes('feeds.finance.yahoo.com/rss/2.0/headline?s=000002.SZ')) {
        // Fallback returns 0 items while primary failed -> MUST NOT report empty_confirmed!
        return makeWebResponse(
          '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel></channel></rss>',
          200,
          { 'content-type': 'application/rss+xml' }
        )
      }
      return makeWebResponse({}, 404)
    })

    const svc = createSymbolCatalystService({
      fetchImpl: fetchMock,
      nowProvider: () => new Date('2026-12-14T02:00:00.000Z')
    })

    // 1. Official EastMoney filings with category & sentiment classification
    const mt = await svc.getSymbolCatalysts({ symbol: 'SH600519', market: 'CN_A' })
    expect(mt.status).toBe('ok')
    expect(mt.sourcesTried).toEqual(['eastmoney_ann'])
    expect(mt.degradedReason).toBeNull()
    expect(mt.items).toHaveLength(4)
    expect(mt.items[0]).toMatchObject({
      id: 'em-ann-AN202612130001',
      source: 'eastmoney_ann',
      category: 'dividend',
      sentimentHint: 'positive',
      url: 'https://data.eastmoney.com/notices/detail/600519/AN202612130001.html'
    })
    expect(mt.items[1].category).toBe('earnings')
    expect(mt.items[2]).toMatchObject({ category: 'filing', sentimentHint: 'positive' })
    expect(mt.items[3]).toMatchObject({ category: 'risk_notice', sentimentHint: 'caution' })

    // 2. Confirmed 0 results -> empty_confirmed
    const emptyCn = await svc.getSymbolCatalysts({ symbol: '601988', market: 'CN_A' })
    expect(emptyCn.status).toBe('empty_confirmed')
    expect(emptyCn.items).toEqual([])
    expect(emptyCn.degradedReason).toBeNull()

    // 3. Primary failed -> Yahoo RSS fallback returned item -> status 'ok' with degradedReason
    const fallbackCn = await svc.getSymbolCatalysts({ symbol: '000858', market: 'CN_A' })
    expect(fallbackCn.status).toBe('ok')
    expect(fallbackCn.sourcesTried).toEqual(['eastmoney_ann', 'yahoo_rss'])
    expect(fallbackCn.items).toHaveLength(1)
    expect(fallbackCn.items[0]).toMatchObject({
      source: 'yahoo_rss',
      category: 'dividend',
      sentimentHint: 'positive'
    })
    expect(fallbackCn.degradedReason).toContain('eastmoney_ann')

    // 4. Primary failed + fallback empty -> MUST report 'source_failed', NEVER falsely 'empty_confirmed'!
    const failedPrimaryEmptyFallback = await svc.getSymbolCatalysts({
      symbol: '000002',
      market: 'CN_A'
    })
    expect(failedPrimaryEmptyFallback.status).toBe('source_failed')
    expect(failedPrimaryEmptyFallback.degradedReason).toContain('eastmoney_ann')
  })

  it('aggregates US SEC EDGAR filings (builtin + dynamic CIK lookup) + Yahoo RSS and distinguishes partial/empty/failed', async () => {
    const requestedUrls: string[] = []
    const fetchMock = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      requestedUrls.push(url)

      if (url.includes('data.sec.gov/submissions/CIK0000320193.json')) {
        // SEC requests MUST include descriptive project User-Agent!
        expect(init?.headers?.['User-Agent']).toContain('Gildstep/')
        return makeWebResponse({
          cik: '0000320193',
          name: 'Apple Inc.',
          filings: {
            recent: {
              form: ['4', '8-K', '10-Q', '10-K', '8-K'],
              accessionNumber: [
                '0000320193-26-000099',
                '0000320193-26-000088',
                '0000320193-26-000077',
                '0000320193-26-000066',
                '0000320193-26-000055'
              ],
              filingDate: ['2026-12-13', '2026-12-12', '2026-11-01', '2026-10-20', '2026-09-15'],
              reportDate: ['2026-12-13', '2026-12-12', '2026-09-30', '2026-09-30', '2026-09-14'],
              primaryDocument: ['form4.xml', 'aapl-8k.htm', 'aapl-10q.htm', 'aapl-10k.htm', 'aapl-restat.htm'],
              primaryDocDescription: ['FORM 4', '', '10-Q', '10-K', ''],
              items: [[], ['2.02'], [], [], ['4.02']]
            }
          }
        })
      }
      if (url.includes('feeds.finance.yahoo.com/rss/2.0/headline?s=AAPL')) {
        return makeWebResponse(
          `<?xml version="1.0" encoding="UTF-8"?>
          <rss version="2.0"><channel>
            <item>
              <title>Apple beats quarterly revenue estimates on record services growth</title>
              <link>https://finance.yahoo.com/news/apple-beats-revenue.html</link>
              <pubDate>Sun, 13 Dec 2026 14:00:00 GMT</pubDate>
              <description>&lt;p&gt;Apple reported record quarterly sales.&lt;/p&gt;</description>
            </item>
          </channel></rss>`,
          200,
          { 'content-type': 'application/rss+xml' }
        )
      }

      // Dynamic CIK lookup for non-builtin US ticker (SHOP -> 0001594805, foreign issuer 6-K & 20-F)
      if (url === 'https://www.sec.gov/files/company_tickers.json') {
        return makeWebResponse({
          '0': { cik_str: 1594805, ticker: 'SHOP', title: 'SHOPIFY INC.' },
          '1': { cik_str: 1999999, ticker: 'QUIET', title: 'QUIET CORP' }
        })
      }
      if (url.includes('data.sec.gov/submissions/CIK0001594805.json')) {
        return makeWebResponse({
          cik: '0001594805',
          name: 'SHOPIFY INC.',
          filings: {
            recent: {
              form: ['6-K', '20-F'],
              accessionNumber: ['0001594805-26-000010', '0001594805-26-000002'],
              filingDate: ['2026-12-10', '2026-02-15'],
              reportDate: ['2026-12-10', '2025-12-31'],
              primaryDocument: ['shop-6k.htm', 'shop-20f.htm'],
              primaryDocDescription: ['Report of Foreign Private Issuer', 'Annual Report']
            }
          }
        })
      }
      if (url.includes('feeds.finance.yahoo.com/rss/2.0/headline?s=SHOP')) {
        // Simulate Yahoo RSS failing while SEC EDGAR succeeds -> partial degradation, status still 'ok'
        return makeWebResponse('Service Unavailable', 503)
      }

      // Confirmed empty US ticker: both SEC and Yahoo RSS succeed with 0 items
      if (url.includes('data.sec.gov/submissions/CIK0001999999.json')) {
        return makeWebResponse({
          cik: '0001999999',
          name: 'QUIET CORP',
          filings: { recent: { form: ['4'], accessionNumber: ['0001999999-26-000001'], filingDate: ['2026-12-01'] } }
        })
      }
      if (url.includes('feeds.finance.yahoo.com/rss/2.0/headline?s=QUIET')) {
        return makeWebResponse(
          '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel></channel></rss>',
          200,
          { 'content-type': 'application/rss+xml' }
        )
      }

      return makeWebResponse({}, 404)
    })

    const svc = createSymbolCatalystService({
      fetchImpl: fetchMock,
      nowProvider: () => new Date('2026-12-14T02:00:00.000Z')
    })

    // 1. AAPL merges SEC EDGAR (ignoring Form 4!) + Yahoo RSS sorted newest-first
    const aapl = await svc.getSymbolCatalysts({ symbol: 'AAPL', market: 'US' })
    expect(aapl.status).toBe('ok')
    expect(aapl.sourcesTried).toEqual(['sec_edgar', 'yahoo_rss'])
    expect(aapl.degradedReason).toBeNull()
    expect(aapl.items).toHaveLength(5) // 1 Yahoo RSS + 4 material SEC filings (Form 4 excluded!)
    expect(aapl.items[0]).toMatchObject({
      source: 'yahoo_rss',
      category: 'earnings',
      sentimentHint: 'positive'
    })
    expect(aapl.items[1]).toMatchObject({
      source: 'sec_edgar',
      category: 'earnings', // 8-K item 2.02
      url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000088/aapl-8k.htm'
    })
    expect(aapl.items[4]).toMatchObject({
      source: 'sec_edgar',
      category: 'risk_notice', // 8-K item 4.02 non-reliance!
      sentimentHint: 'caution'
    })

    // 2. SHOP uses dynamic company_tickers.json -> parses 6-K & 20-F even when Yahoo RSS fails
    const shop = await svc.getSymbolCatalysts({ symbol: 'SHOP', market: 'US' })
    expect(shop.status).toBe('ok')
    expect(shop.items).toHaveLength(2)
    expect(shop.items[0].title).toContain('6-K')
    expect(shop.items[1].category).toBe('earnings') // 20-F
    expect(shop.degradedReason).toContain('yahoo_rss')
    expect(requestedUrls.includes('https://www.sec.gov/files/company_tickers.json')).toBe(true)

    // 3. QUIET reuses cached company_tickers.json (no 2nd fetch!) and confirms empty across both sources
    const tickerFetchCountBefore = requestedUrls.filter((u) => u.includes('company_tickers.json')).length
    const quiet = await svc.getSymbolCatalysts({ symbol: 'QUIET', market: 'US' })
    const tickerFetchCountAfter = requestedUrls.filter((u) => u.includes('company_tickers.json')).length
    expect(tickerFetchCountAfter).toBe(tickerFetchCountBefore)
    expect(quiet.status).toBe('empty_confirmed')
    expect(quiet.items).toEqual([])
    expect(quiet.degradedReason).toBeNull()
  })

  it('normalizes HK (.HK), JP (.T), and KR (.KS/.KQ) Yahoo RSS tickers, caches for 15m, serves offline_cache, and bounds concurrency', async () => {
    let nowMs = Date.parse('2026-12-14T02:00:00.000Z')
    let failAll = false
    const requestedUrls: string[] = []
    let activeInFlight = 0
    let peakInFlight = 0

    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url)
      activeInFlight += 1
      peakInFlight = Math.max(peakInFlight, activeInFlight)
      try {
        await new Promise((resolve) => setTimeout(resolve, 15))
        if (failAll) {
          throw new Error('Network unreachable')
        }
        const ticker = new URL(url).searchParams.get('s') ?? 'UNKNOWN'
        return makeWebResponse(
          `<?xml version="1.0" encoding="UTF-8"?>
          <rss version="2.0"><channel>
            <item>
              <title>${ticker} quarterly update</title>
              <link>https://finance.yahoo.com/news/${encodeURIComponent(ticker)}.html</link>
              <pubDate>Sun, 13 Dec 2026 10:00:00 GMT</pubDate>
              <description>Headline for ${ticker}</description>
            </item>
          </channel></rss>`,
          200,
          { 'content-type': 'application/rss+xml' }
        )
      } finally {
        activeInFlight -= 1
      }
    })

    const svc = createSymbolCatalystService({
      fetchImpl: fetchMock,
      maxConcurrency: 2,
      nowProvider: () => new Date(nowMs)
    })

    // Fire 6 parallel requests across HK, JP, KR -> concurrency MUST NOT exceed 2!
    const [hk, jp, krKs, krKq, hk2, jp2] = await Promise.all([
      svc.getSymbolCatalysts({ symbol: '700', market: 'HK' }),
      svc.getSymbolCatalysts({ symbol: '7203', market: 'JP' }),
      svc.getSymbolCatalysts({ symbol: '005930', market: 'KR' }),
      svc.getSymbolCatalysts({ symbol: '247540.KQ', market: 'KR' }),
      svc.getSymbolCatalysts({ symbol: '09988', market: 'HK' }),
      svc.getSymbolCatalysts({ symbol: '6758.T', market: 'JP' })
    ])

    expect(peakInFlight).toBeLessThanOrEqual(2)
    expect(hk.status).toBe('ok')
    expect(jp.status).toBe('ok')
    expect(krKs.status).toBe('ok')
    expect(krKq.status).toBe('ok')
    expect(hk2.status).toBe('ok')
    expect(jp2.status).toBe('ok')

    expect(requestedUrls.some((u) => u.includes('s=0700.HK'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('s=9988.HK'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('s=7203.T'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('s=6758.T'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('s=005930.KS'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('s=247540.KQ'))).toBe(true)

    // 15m TTL cache hit: zero extra network requests
    const callsAfterBatch = fetchMock.mock.calls.length
    nowMs += 5 * 60 * 1000
    const cachedHk = await svc.getSymbolCatalysts({ symbol: '00700', market: 'HK' })
    expect(cachedHk.status).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterBatch)

    // After 15m TTL expires & upstream goes offline -> serves offline_cache (NOT empty_confirmed!)
    nowMs += SYMBOL_CATALYST_TTL_MS + 1_000
    failAll = true
    const offlineHk = await svc.getSymbolCatalysts({ symbol: '00700', market: 'HK' })
    expect(offlineHk.status).toBe('offline_cache')
    expect(offlineHk.items).toHaveLength(1)
    expect(offlineHk.degradedReason).toContain('Network unreachable')

    // Uncached symbol when offline -> source_failed (NEVER empty_confirmed!)
    const uncachedOffline = await svc.getSymbolCatalysts({ symbol: '00005', market: 'HK' })
    expect(uncachedOffline.status).toBe('source_failed')
    expect(uncachedOffline.items).toEqual([])
    expect(uncachedOffline.degradedReason).toContain('Network unreachable')

    // Electron session custom proxy guard: unconfirmed custom proxy refuses outbound request with 0 session fetches!
    const guardedSession = makeMockSession(() => makeWebResponse('', 200))
    const proxyGuardedSvc = createSymbolCatalystService({
      session: guardedSession,
      initialProxyConfig: { mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 19999 }
    })
    const blockedRes = await proxyGuardedSvc.getSymbolCatalysts({ symbol: '00700', market: 'HK' })
    expect(blockedRes.status).toBe('source_failed')
    expect(blockedRes.degradedReason).toContain('not confirmed active')
    expect(guardedSession.fetch).not.toHaveBeenCalled()
  })
})
