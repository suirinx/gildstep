import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import { assertNotificationPrivacySafe } from '../../src/main/services/notifier'
import {
  canonicalizeSymbol,
  validateQuoteCompatibility,
  yahooHkUsAdapter
} from '../../src/main/services/quotes/adapters'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import { isNotificationTextPrivacySafe } from '../../src/shared/engine/alerts'
import { getBuiltinBenchmarkDefinitions } from '../../src/shared/engine/analytics'
import { normalizeInstrumentSymbol } from '../../src/shared/engine/checkin'
import { classifyCurrencyToken } from '../../src/shared/engine/importPresets'
import {
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorDecimals,
  currencyMinorFactor,
  currencySymbol,
  formatMoney,
  fromMinorUnits,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '../../src/shared/engine/money'
import { parseOcrTextToCandidates } from '../../src/shared/engine/ocrParser'
import { getMarketLabels } from '../../src/shared/engine/riskExposure'
import {
  assertShareCardHasNoMonetaryAmounts,
  buildShareCardWhitelistPayload
} from '../../src/shared/engine/shareCard'
import { getStressScenarioById } from '../../src/shared/engine/stressTest'
import type { AssetRecord, BenchmarkDefinitionRecord } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function makeResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: new Headers(init.headers)
  })
}

function makeAsset(overrides: Partial<AssetRecord>): AssetRecord {
  return {
    id: 'asset-1',
    symbol: '7203',
    market: 'JP',
    assetClass: 'equity_global',
    name: 'Toyota Motor',
    currency: 'JPY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(100),
    allowFractional: false,
    minTradeMinor: 0,
    defaultFeeBps: 5,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: null,
    metadataJson: null,
    archived: false,
    ...overrides
  }
}

afterEach(() => {
  while (openEngines.length > 0) {
    const e = openEngines.pop()!
    try {
      e.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('v0.10.0 JP/KR Markets, KRW Money Math & Privacy Guards', () => {
  it('handles KRW 0-decimal money math, formatting, and cross-currency FX conversions', () => {
    expect(currencyMinorDecimals('KRW')).toBe(0)
    expect(currencyMinorFactor('KRW')).toBe(1)
    expect(currencySymbol('KRW')).toBe('₩')

    expect(toMinorUnits('75000', 'KRW')).toBe(75_000)
    expect(toMinorUnits('75000.5', 'KRW')).toBe(75_000) // Half-Even
    expect(toMinorUnits('75001.5', 'KRW')).toBe(75_002) // Half-Even
    expect(fromMinorUnits(75_000, 'KRW')).toBe('75000')
    expect(formatMoney(75_000, 'KRW')).toBe('₩75,000')

    // 10 shares @ ₩75,000 = ₩750,000 (0-decimal minor units)
    expect(calcGrossMinor(toScaledQty(10), toScaledPrice(75_000), 'KRW')).toBe(750_000)

    // 1,000,000 KRW -> CNY @ 0.005200 = ¥5,200.00 (520,000 fen)
    expect(convertMinorCurrency(1_000_000, 'KRW', 'CNY', toFxMicros('0.0052'))).toBe(520_000)
    // ¥5,200.00 (520,000 fen) -> KRW @ 192.307692 = 1,000,000 KRW
    expect(convertMinorCurrency(520_000, 'CNY', 'KRW', toFxMicros('192.307692'))).toBe(1_000_000)
    // 10,000 JPY (0-dec) -> KRW (0-dec) @ 9.25 = 92,500 KRW
    expect(convertMinorCurrency(10_000, 'JPY', 'KRW', toFxMicros('9.25'))).toBe(92_500)
  })

  it('normalizes JP/KR symbols, recognizes KRW aliases & stress shocks, and masks KRW/₩ in privacy guards', () => {
    expect(normalizeInstrumentSymbol('JP', '7203.T')).toBe('7203')
    expect(normalizeInstrumentSymbol('JP', 'JP:7203')).toBe('7203')
    expect(normalizeInstrumentSymbol('JP', 'TYO:285A')).toBe('285A')
    expect(normalizeInstrumentSymbol('JP', '^N225')).toBe('^N225')

    expect(normalizeInstrumentSymbol('KR', '005930')).toBe('005930')
    expect(normalizeInstrumentSymbol('KR', 'KR:005930.KS')).toBe('005930.KS')
    expect(normalizeInstrumentSymbol('KR', 'KRX:247540.KQ')).toBe('247540.KQ')
    expect(normalizeInstrumentSymbol('KR', '^KS11')).toBe('^KS11')

    expect(canonicalizeSymbol('TYO:7203.T', 'JP')).toBe('7203')
    expect(canonicalizeSymbol('^N225', 'JP')).toBe('^N225')
    expect(canonicalizeSymbol('KRX:005930', 'KR')).toBe('005930')
    expect(canonicalizeSymbol('KR:247540.KQ', 'KR')).toBe('247540.KQ')
    expect(canonicalizeSymbol('^KS11', 'KR')).toBe('^KS11')

    expect(classifyCurrencyToken('KRW')).toEqual({ kind: 'fiat', currency: 'KRW' })
    expect(classifyCurrencyToken('韩元')).toEqual({ kind: 'fiat', currency: 'KRW' })
    expect(classifyCurrencyToken('韩币')).toEqual({ kind: 'fiat', currency: 'KRW' })
    expect(classifyCurrencyToken('₩')).toEqual({ kind: 'fiat', currency: 'KRW' })

    const ocr = parseOcrTextToCandidates('三星电子 005930.KS 买入 10 75000 ₩750000', '2026-12-13')
    expect(ocr.candidates[0]?.currencyGuess).toBe('KRW')

    // Privacy notification & share-card guards catch KRW / ₩
    expect(isNotificationTextPrivacySafe('Alert triggered KRW')).toBe(false)
    expect(isNotificationTextPrivacySafe('Alert triggered ₩')).toBe(false)
    expect(() =>
      assertNotificationPrivacySafe({ title: 'Notice', body: 'Balance in KRW' })
    ).toThrow()
    expect(() =>
      assertNotificationPrivacySafe({ title: 'Notice', body: 'Amount ₩' })
    ).toThrow()

    const sharePayload = buildShareCardWhitelistPayload({
      generatedDate: '2026-12-13',
      scopeLabel: 'Investment',
      portfolioReturnPct: 12.5,
      xirrPct: 10.2,
      maxDrawdownPct: -5.1,
      rawNavPoints: [{ date: '2026-12-13', portfolioValue: 100 }],
      rawAllocations: [{ label: 'Global', valueBaseMinor: 100_000, color: '#2563EB' }],
      customNote: 'Bought ₩75000 Samsung'
    })
    expect(() => assertShareCardHasNoMonetaryAmounts(sharePayload, [75000_00])).toThrow()

    // Market labels & stress test presets include JP / KR / KRW
    expect(getMarketLabels('en').JP).toBe('Japan stocks')
    expect(getMarketLabels('en').KR).toBe('South Korea stocks')
    expect(getMarketLabels('zh-CN').JP).toBe('日股')
    expect(getMarketLabels('zh-CN').KR).toBe('韩股')

    const fxUp = getStressScenarioById('fx_cny_appreciate', 'en')
    const fxDown = getStressScenarioById('fx_cny_depreciate', 'en')
    const usTech = getStressScenarioById('us_tech_drawdown', 'en')
    expect(fxUp.fxShockBpsByCurrency?.KRW).toBe(-800)
    expect(fxDown.fxShockBpsByCurrency?.KRW).toBe(800)
    expect(usTech.marketShockBps?.JP).toBeLessThan(0)
    expect(usTech.marketShockBps?.KR).toBeLessThan(0)
  })
})

describe('v0.10.0 Yahoo v8 JP/KR Quotes, Fail-Closed Indices & Provider Telemetry', () => {
  it('fetches ^N225 (JPY) and ^KS11 (KRW) indices and fails closed for unmapped JP/KR indices', async () => {
    const requestedUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined),
      fetch: vi.fn(async (url: string) => {
        requestedUrls.push(url)
        if (url.includes('finance/chart/%5EN225')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '^N225',
                      currency: 'JPY',
                      instrumentType: 'INDEX',
                      regularMarketPrice: 39450.25,
                      previousClose: 39100.0,
                      regularMarketTime: Math.floor(Date.parse('2026-12-13T06:00:00Z') / 1000)
                    }
                  }
                ]
              }
            })
          )
        }
        if (url.includes('finance/chart/%5EKS11')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '^KS11',
                      currency: 'KRW',
                      instrumentType: 'INDEX',
                      regularMarketPrice: 2512.4,
                      previousClose: 2490.0,
                      regularMarketTime: Math.floor(Date.parse('2026-12-13T06:30:00Z') / 1000)
                    }
                  }
                ]
              }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      })
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-13T08:00:00Z')
    })

    const builtins = getBuiltinBenchmarkDefinitions('en')
    const n225 = builtins.find((b) => b.id === 'bm-n225')!
    const kospi = builtins.find((b) => b.id === 'bm-kospi')!
    expect(n225).toBeDefined()
    expect(kospi).toBeDefined()

    const res = await service.refreshBenchmarks([n225, kospi])
    expect(res.points).toHaveLength(2)
    expect(res.failedIds).toHaveLength(0)

    const ptN225 = res.points.find((p) => p.benchmarkId === 'bm-n225')!
    const ptKospi = res.points.find((p) => p.benchmarkId === 'bm-kospi')!
    expect(ptN225.valueScaled).toBe(toScaledPrice(39450.25))
    expect(ptN225.currency).toBe('JPY')
    expect(ptN225.source).toBe('yahoo_v8')
    expect(ptKospi.valueScaled).toBe(toScaledPrice(2512.4))
    expect(ptKospi.currency).toBe('KRW')
    expect(ptKospi.source).toBe('yahoo_v8')
    expect(requestedUrls.some((u) => u.includes('%5EN225.T'))).toBe(false)
    expect(requestedUrls.some((u) => u.includes('%5EKS11.KS'))).toBe(false)

    // Unmapped JP/KR indices MUST fail closed with ZERO outbound fetches
    const unmappedJp: BenchmarkDefinitionRecord = {
      ...n225,
      id: 'bm-topix-unmapped',
      code: 'TOPIX',
      symbol: '^TOPIX'
    }
    const unmappedKr: BenchmarkDefinitionRecord = {
      ...kospi,
      id: 'bm-kq11-unmapped',
      code: 'KOSDAQ',
      symbol: '^KQ11'
    }
    const countBefore = requestedUrls.length
    const unmappedRes = await service.refreshBenchmarks([unmappedJp, unmappedKr])
    expect(unmappedRes.points).toHaveLength(0)
    expect(unmappedRes.failedIds).toEqual(['bm-topix-unmapped', 'bm-kq11-unmapped'])
    expect(requestedUrls.slice(countBefore)).toEqual([])

    // Reject mismatched currency or EQUITY instrumentType on index
    const badMetaClient = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async () =>
          makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '^N225',
                      currency: 'USD', // wrong currency for JP
                      instrumentType: 'INDEX',
                      regularMarketPrice: 39450,
                      previousClose: 39100,
                      regularMarketTime: 1765612800
                    }
                  }
                ]
              }
            })
          )
      }
    })
    const n225Asset = makeAsset({ symbol: '^N225', market: 'JP', currency: 'JPY' })
    expect(
      await yahooHkUsAdapter.fetchAssetQuote(n225Asset, badMetaClient, Date.parse('2026-12-13T08:00:00Z'), {
        instrumentType: 'index',
        yahooSymbol: '^N225'
      })
    ).toBeNull()
  })

  it('fetches JP (.T) and KR (.KS / .KQ) equities with strict currency/suffix validation and FX fallback for KRW/CNY', async () => {
    const requestedUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined),
      fetch: vi.fn(async (url: string) => {
        requestedUrls.push(url)
        if (url.includes('finance/chart/7203.T')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '7203.T',
                      currency: 'JPY',
                      instrumentType: 'EQUITY',
                      regularMarketPrice: 2850,
                      previousClose: 2800,
                      regularMarketTime: Math.floor(Date.parse('2026-12-13T06:00:00Z') / 1000)
                    }
                  }
                ]
              }
            })
          )
        }
        if (url.includes('finance/chart/005930.KS')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '005930.KS',
                      currency: 'KRW',
                      instrumentType: 'EQUITY',
                      regularMarketPrice: 74800,
                      previousClose: 74000,
                      regularMarketTime: Math.floor(Date.parse('2026-12-13T06:30:00Z') / 1000)
                    }
                  }
                ]
              }
            })
          )
        }
        if (url.includes('finance/chart/247540.KQ')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '247540.KQ',
                      currency: 'KRW',
                      instrumentType: 'EQUITY',
                      regularMarketPrice: 162500,
                      previousClose: 160000,
                      regularMarketTime: Math.floor(Date.parse('2026-12-13T06:30:00Z') / 1000)
                    }
                  }
                ]
              }
            })
          )
        }
        if (url.includes('api.frankfurter.app/latest?from=KRW&to=CNY')) {
          return makeResponse(
            JSON.stringify({
              base: 'KRW',
              date: '2026-12-12',
              rates: { CNY: 0.005215 }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      })
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-13T08:00:00Z')
    })

    const toyota = makeAsset({
      id: 'jp-7203',
      symbol: 'JP:7203',
      market: 'JP',
      assetClass: 'equity_global',
      name: 'Toyota',
      currency: 'JPY'
    })
    const samsung = makeAsset({
      id: 'kr-005930',
      symbol: '005930',
      market: 'KR',
      assetClass: 'equity_global',
      name: 'Samsung Electronics',
      currency: 'KRW'
    })
    const ecopro = makeAsset({
      id: 'kr-247540',
      symbol: '247540.KQ',
      market: 'KR',
      assetClass: 'equity_global',
      name: 'EcoPro BM',
      currency: 'KRW'
    })

    const { quotes, fxRates, result } = await service.refreshQuotes(
      [toyota, samsung, ecopro],
      ['KRW/CNY']
    )
    expect(result.updatedCount).toBe(3)
    expect(result.failedCount).toBe(0)
    expect(result.fxUpdatedCount).toBe(1)

    expect(quotes.find((q) => q.assetId === 'jp-7203')).toMatchObject({
      officialPriceScaled: toScaledPrice(2850),
      currency: 'JPY',
      source: 'yahoo_v8'
    })
    expect(quotes.find((q) => q.assetId === 'kr-005930')).toMatchObject({
      officialPriceScaled: toScaledPrice(74800),
      currency: 'KRW',
      source: 'yahoo_v8'
    })
    expect(quotes.find((q) => q.assetId === 'kr-247540')).toMatchObject({
      officialPriceScaled: toScaledPrice(162500),
      currency: 'KRW',
      source: 'yahoo_v8'
    })
    expect(fxRates[0]).toMatchObject({
      pair: 'KRW/CNY',
      rateMicros: toFxMicros('0.005215'),
      source: 'frankfurter'
    })
    expect(requestedUrls.some((u) => u.includes('247540.KQ'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('247540.KS'))).toBe(false)

    // Strict KR .KS vs .KQ isolation in validateQuoteCompatibility
    expect(
      validateQuoteCompatibility(ecopro, {
        source: 'yahoo_v8',
        market: 'KR',
        canonicalSymbol: '247540.KS',
        currency: 'KRW',
        priceUnit: 'share',
        priceType: 'spot',
        officialPriceScaled: toScaledPrice(162500),
        prevCloseScaled: null,
        changeBps: null,
        quoteAt: '2026-12-13T06:30:00Z',
        fetchedAt: '2026-12-13T08:00:00Z',
        navDate: null
      }).ok
    ).toBe(false)
    expect(
      validateQuoteCompatibility(samsung, {
        source: 'yahoo_v8',
        market: 'KR',
        canonicalSymbol: '005930.KQ',
        currency: 'KRW',
        priceUnit: 'share',
        priceType: 'spot',
        officialPriceScaled: toScaledPrice(74800),
        prevCloseScaled: null,
        changeBps: null,
        quoteAt: '2026-12-13T06:30:00Z',
        fetchedAt: '2026-12-13T08:00:00Z',
        navDate: null
      }).ok
    ).toBe(false)
  })

  it('tracks per-market provider telemetry across primary success, fallback reason, and failures', async () => {
    let nowMs = Date.parse('2026-12-13T08:00:00Z')
    const mockSession: ElectronSessionLike = {
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined),
      fetch: vi.fn(async (url: string) => {
        if (url.includes('push2.eastmoney.com')) {
          return makeResponse('Too Many Requests', { status: 429, headers: { 'retry-after': '30' } })
        }
        if (url.includes('qt.gtimg.cn/q=sh600519')) {
          const fields = new Array(35).fill('0')
          fields[0] = '1'
          fields[1] = '贵州茅台'
          fields[2] = '600519'
          fields[3] = '1520.00'
          fields[4] = '1500.00'
          fields[30] = '20261213150000'
          return makeResponse(`v_sh600519="${fields.join('~')}";`)
        }
        if (url.includes('finance/chart/7203.T')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '7203.T',
                      currency: 'JPY',
                      instrumentType: 'EQUITY',
                      regularMarketPrice: 2850,
                      previousClose: 2800,
                      regularMarketTime: Math.floor(Date.parse('2026-12-13T06:00:00Z') / 1000)
                    }
                  }
                ]
              }
            })
          )
        }
        return makeResponse('{}', { status: 503 })
      })
    }

    const client = new QuoteSessionClient({ session: mockSession, nowProvider: () => nowMs })
    const service = new QuoteService({ sessionClient: client, nowProvider: () => nowMs })

    await service.refreshQuotes(
      [
        makeAsset({ id: 'cn-1', symbol: '600519', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY' }),
        makeAsset({ id: 'jp-1', symbol: '7203', market: 'JP', assetClass: 'equity_global', currency: 'JPY' }),
        makeAsset({ id: 'kr-1', symbol: '005930', market: 'KR', assetClass: 'equity_global', currency: 'KRW' })
      ],
      []
    )

    const telemetry = service.getProviderTelemetry()
    expect(telemetry.get('CN_A')).toMatchObject({
      market: 'CN_A',
      lastSuccessAt: '2026-12-13T08:00:00.000Z',
      lastSourceUsed: 'tencent_qt',
      lastFallbackReason: 'eastmoney_push2: RATE_LIMITED',
      lastErrorAt: null
    })
    expect(telemetry.get('JP')).toMatchObject({
      market: 'JP',
      lastSuccessAt: '2026-12-13T08:00:00.000Z',
      lastSourceUsed: 'yahoo_v8',
      lastFallbackReason: null,
      lastErrorAt: null
    })
    expect(telemetry.get('KR')).toMatchObject({
      market: 'KR',
      lastSuccessAt: null,
      lastSourceUsed: null,
      lastFallbackReason: 'yahoo_v8: QUOTE_UNAVAILABLE',
      lastErrorAt: '2026-12-13T08:00:00.000Z'
    })

    // Returned map must be an isolated snapshot
    const jpEntry = telemetry.get('JP')!
    jpEntry.lastSourceUsed = 'mutated'
    expect(service.getProviderTelemetry().get('JP')?.lastSourceUsed).toBe('yahoo_v8')

    // Watchlist refresh failure updates lastErrorAt while preserving prior lastSuccessAt
    nowMs = Date.parse('2026-12-13T09:00:00Z')
    await service.refreshWatchlistQuotes([
      {
        id: 'wl-jp-fail',
        instrumentId: null,
        market: 'JP',
        symbol: '9984', // 503 from mock
        name: 'SoftBank',
        currency: 'JPY',
        priceUnit: 'share',
        assetClass: 'equity_global',
        targetBuyPriceScaled: null,
        drawdownFromHighBps: null,
        high52wPriceScaled: null,
        thesisNote: null,
        strategyTag: null,
        latestPriceScaled: null,
        latestQuoteAt: null,
        latestQuoteSource: null,
        alertRuleId: null,
        triggerStatus: 'watching',
        createdAt: '2026-12-13T00:00:00Z',
        updatedAt: '2026-12-13T00:00:00Z'
      }
    ])
    const afterWlFail = service.getProviderTelemetry().get('JP')!
    expect(afterWlFail.lastSuccessAt).toBe('2026-12-13T08:00:00.000Z')
    expect(afterWlFail.lastSourceUsed).toBe('yahoo_v8')
    expect(afterWlFail.lastErrorAt).toBe('2026-12-13T09:00:00.000Z')
  })
})

describe('v0.10.0 PortfolioRepository Benchmark Pulse & Hardened Watchlist Quotes', () => {
  it('returns prioritized Benchmark Pulse with Nikkei 225 & KOSPI, exact changeBps, localization & staleness', () => {
    const dir = makeTempDir('hf-v10-pulse-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const repo = new PortfolioRepository(engine, {
      nowProvider: () => new Date('2026-12-14T08:00:00.000Z')
    })

    // Fresh Schema v8 DB seeds all 10 built-in benchmarks including Nikkei 225 & KOSPI
    expect(repo.listBenchmarks()).toHaveLength(10)

    repo.saveBenchmarkPointsBatch([
      {
        benchmarkId: 'bm-n225',
        pointDate: '2026-12-11',
        valueScaled: toScaledPrice(39000),
        currency: 'JPY',
        source: 'yahoo_v8',
        isManual: false,
        firstAvailableAt: '2026-12-11T08:00:00Z'
      },
      {
        benchmarkId: 'bm-n225',
        pointDate: '2026-12-12',
        valueScaled: toScaledPrice(39780), // +2.00% = +200 bps
        currency: 'JPY',
        source: 'yahoo_v8',
        isManual: false,
        firstAvailableAt: '2026-12-12T08:00:00Z'
      },
      {
        benchmarkId: 'bm-kospi',
        pointDate: '2026-12-01',
        valueScaled: toScaledPrice(2500),
        currency: 'KRW',
        source: 'yahoo_v8',
        isManual: false,
        firstAvailableAt: '2026-12-01T08:00:00Z'
      },
      {
        benchmarkId: 'bm-kospi',
        pointDate: '2026-12-05', // 9 calendar days before 2026-12-14 -> stale (> 7 days)
        valueScaled: toScaledPrice(2450), // -2.00% = -200 bps
        currency: 'KRW',
        source: 'yahoo_v8',
        isManual: false,
        firstAvailableAt: '2026-12-05T08:00:00Z'
      }
    ])

    const pulseEn = repo.getBenchmarkPulse('en')
    expect(pulseEn.slice(0, 6).map((p) => p.id)).toEqual([
      'bm-csi300',
      'bm-hsi',
      'bm-sp500',
      'bm-ndx100',
      'bm-n225',
      'bm-kospi'
    ])

    const n225En = pulseEn.find((p) => p.id === 'bm-n225')!
    expect(n225En).toMatchObject({
      code: 'N225',
      name: 'Nikkei 225',
      symbol: '^N225',
      market: 'JP',
      currency: 'JPY',
      latestDate: '2026-12-12',
      latestValueScaled: toScaledPrice(39780),
      prevDate: '2026-12-11',
      prevValueScaled: toScaledPrice(39000),
      changeBps: 200,
      source: 'yahoo_v8',
      isStale: false,
      pointCount: 2
    })

    const kospiEn = pulseEn.find((p) => p.id === 'bm-kospi')!
    expect(kospiEn).toMatchObject({
      code: 'KOSPI',
      name: 'KOSPI',
      symbol: '^KS11',
      market: 'KR',
      currency: 'KRW',
      latestDate: '2026-12-05',
      latestValueScaled: toScaledPrice(2450),
      prevDate: '2026-12-01',
      prevValueScaled: toScaledPrice(2500),
      changeBps: -200,
      source: 'yahoo_v8',
      isStale: true,
      pointCount: 2
    })

    const pulseZh = repo.getBenchmarkPulse('zh-CN')
    expect(pulseZh.find((p) => p.id === 'bm-n225')?.name).toBe('日经 225')
    expect(pulseZh.find((p) => p.id === 'bm-kospi')?.name).toBe('韩国综合指数 (KOSPI)')
  })

  it('persists latestQuoteSource and rejects stale/older incoming quotes in saveWatchlistQuotesBatch (P1-08)', () => {
    const dir = makeTempDir('hf-v10-watchlist-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })

    const repo = new PortfolioRepository(engine, {
      nowProvider: () => new Date('2026-12-14T08:00:00.000Z')
    })

    const item = repo.addWatchlistItem({
      market: 'KR',
      symbol: '005930',
      name: 'Samsung Electronics',
      currency: 'KRW',
      priceUnit: 'share',
      assetClass: 'equity_global',
      targetBuyPriceScaled: toScaledPrice(75000)
    })
    expect(item.latestQuoteSource).toBeNull()

    // 1. Save fresh quote at 2026-12-13T06:30:00Z
    const first = repo.saveWatchlistQuotesBatch([
      {
        itemId: item.id,
        instrumentId: item.instrumentId,
        priceScaled: toScaledPrice(74500),
        quoteAt: '2026-12-13T06:30:00.000Z',
        fetchedAt: '2026-12-13T07:00:00.000Z',
        source: 'yahoo_v8'
      }
    ])
    expect(first.updatedCount).toBe(1)
    expect(first.triggeredCount).toBe(1)
    expect(first.items[0].latestQuoteSource).toBe('yahoo_v8')
    expect(first.items[0].latestPriceScaled).toBe(toScaledPrice(74500))

    // 2. Attempt to overwrite with an OLDER quoteAt (2026-12-12T06:30:00Z) -> MUST be rejected!
    const staleAttempt = repo.saveWatchlistQuotesBatch([
      {
        itemId: item.id,
        instrumentId: item.instrumentId,
        priceScaled: toScaledPrice(71000),
        quoteAt: '2026-12-12T06:30:00.000Z',
        fetchedAt: '2026-12-14T08:00:00.000Z',
        source: 'stale_backup'
      }
    ])
    expect(staleAttempt.updatedCount).toBe(0)
    expect(staleAttempt.items).toHaveLength(0)

    const afterStale = repo.listWatchlist().find((w) => w.id === item.id)!
    expect(afterStale.latestPriceScaled).toBe(toScaledPrice(74500))
    expect(afterStale.latestQuoteAt).toBe('2026-12-13T06:30:00.000Z')
    expect(afterStale.latestQuoteSource).toBe('yahoo_v8')

    // 3. In-batch out-of-order: newer quote followed by older quote -> keeps newer quote!
    const newerThenOlder = repo.saveWatchlistQuotesBatch([
      {
        itemId: item.id,
        instrumentId: item.instrumentId,
        priceScaled: toScaledPrice(76000),
        quoteAt: '2026-12-14T06:30:00.000Z',
        fetchedAt: '2026-12-14T07:00:00.000Z',
        source: 'yahoo_v8'
      },
      {
        itemId: item.id,
        instrumentId: item.instrumentId,
        priceScaled: toScaledPrice(73000),
        quoteAt: '2026-12-13T12:00:00.000Z',
        fetchedAt: '2026-12-14T07:01:00.000Z',
        source: 'delayed_feed'
      }
    ])
    expect(newerThenOlder.updatedCount).toBe(1)
    const finalRow = repo.listWatchlist().find((w) => w.id === item.id)!
    expect(finalRow.latestPriceScaled).toBe(toScaledPrice(76000))
    expect(finalRow.latestQuoteAt).toBe('2026-12-14T06:30:00.000Z')
    expect(finalRow.latestQuoteSource).toBe('yahoo_v8')
  })
})
