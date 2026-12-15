import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_QUOTE_ALERT_FRESHNESS_MINUTES,
  buildQuoteAlertDedupeKey,
  evaluateAlertRules,
  isNotificationTextPrivacySafe,
  resolveQuoteAsOf
} from '../src/shared/engine/alerts'
import {
  buildCrossAssetContextPure,
  computeYieldChangeBps
} from '../src/shared/engine/crossAssetContext'
import {
  MIN_EQUITY_REGIME_COVERAGE_RATIO,
  MIN_EQUITY_REGIME_VALID_COUNT,
  computeMarketRegimeSnapshot,
  isPreciousMetalsSeries,
  type MarketRegimeIndexSeriesInput
} from '../src/shared/engine/marketRegime'
import { toScaledPrice, toScaledQty } from '../src/shared/engine/money'
import {
  FundamentalsMacroService
} from '../src/main/services/fundamentals/fundamentalsMacroService'
import {
  resolveYahooPreviousCloseScaled,
  yahooGoldIntlAdapter,
  yahooHkUsAdapter
} from '../src/main/services/quotes/adapters'
import {
  QuoteSessionClient,
  type ElectronSessionLike,
  type QuoteHttpResponse
} from '../src/main/services/quotes/sessionClient'
import { registerResearchAndExecutionIpcHandlers } from '../src/main/ipc/registerResearchAndExecutionIpc'
import { IPC_CHANNELS, type GetCrossAssetContextResult } from '../src/shared/types/ipc'
import type {
  AlertRuleRecord,
  AssetRecord,
  CurrencyCode,
  Market,
  OhlcvBarRecord,
  QuoteCacheRecord
} from '../src/shared/types/domain'

// ---------------------------------------------------------------------------
// Shared Fixture Helpers
// ---------------------------------------------------------------------------

function makeWeekdayDates(count: number, startIso = '2026-06-01'): string[] {
  const out: string[] = []
  let ms = Date.parse(`${startIso}T00:00:00.000Z`)
  while (out.length < count) {
    const dt = new Date(ms)
    const day = dt.getUTCDay()
    if (day !== 0 && day !== 6) {
      out.push(dt.toISOString().slice(0, 10))
    }
    ms += 86_400_000
  }
  return out
}

function makeOhlcvBar(
  barDate: string,
  close: number,
  opts: { market: Market; symbol: string; currency: CurrencyCode }
): OhlcvBarRecord {
  const scaled = toScaledPrice(close)
  return {
    market: opts.market,
    symbol: opts.symbol,
    adjMode: 'none',
    barDate,
    openScaled: scaled,
    highScaled: scaled,
    lowScaled: scaled,
    closeScaled: scaled,
    adjCloseScaled: null,
    volume: 1_000_000,
    turnoverMinor: null,
    turnoverRatePct: null,
    barStatus: 'confirmed',
    currency: opts.currency,
    source: 'test_fixture',
    fetchedAt: '2026-12-14T00:00:00.000Z'
  }
}

function makeSeries(params: {
  code: string
  name: string
  symbol: string
  market: Market
  currency: CurrencyCode
  dates: readonly string[]
  direction: 'up' | 'down' | 'flat' | 'empty'
}): MarketRegimeIndexSeriesInput {
  if (params.direction === 'empty') {
    return {
      code: params.code,
      name: params.name,
      symbol: params.symbol,
      market: params.market,
      currency: params.currency,
      bars: []
    }
  }
  const bars = params.dates.map((d, i) => {
    const close =
      params.direction === 'up'
        ? 1000 + i * 6
        : params.direction === 'down'
          ? 2000 - i * 8
          : 1500
    return makeOhlcvBar(d, close, {
      market: params.market,
      symbol: params.symbol,
      currency: params.currency
    })
  })
  return {
    code: params.code,
    name: params.name,
    symbol: params.symbol,
    market: params.market,
    currency: params.currency,
    bars
  }
}

function makeQuoteHttpResponse(payload: unknown, url: string, status = 200): QuoteHttpResponse {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
    finalUrl: url,
    bytes: new TextEncoder().encode(text),
    text: () => text,
    json: <T = unknown>() => JSON.parse(text) as T
  }
}

function makeAsset(overrides: Partial<AssetRecord> = {}): AssetRecord {
  return {
    id: 'asset-aapl',
    symbol: 'AAPL',
    market: 'US',
    assetClass: 'equity_us',
    name: 'Apple Inc.',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty('1'),
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 0,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    metadataJson: null,
    archived: false,
    ...overrides
  }
}

function makeQuoteCache(overrides: Partial<QuoteCacheRecord> = {}): QuoteCacheRecord {
  return {
    assetId: 'asset-aapl',
    officialPriceScaled: toScaledPrice('212.00'),
    prevCloseScaled: toScaledPrice('200.00'),
    changeBps: 600, // +6.00%
    currency: 'USD',
    priceUnit: 'share',
    quoteAt: '2026-12-10T21:00:00.000Z',
    fetchedAt: '2026-12-14T09:00:00.000Z',
    navDate: null,
    source: 'yahoo_v8',
    manualOverridePriceScaled: null,
    manualOverrideAt: null,
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// 1. Pure Equity Breadth vs Precious Metals Separation & Coverage Abstention
// ---------------------------------------------------------------------------

describe('v1.7.2 marketRegime — Pure Equity Breadth vs Precious Metals Separation', () => {
  const dates = makeWeekdayDates(65, '2026-06-01')
  const asOfDate = dates[dates.length - 1]

  it('excludes gold/precious-metals series (AU9999, GC=F, XAU, GOLD_CN, GOLD_INTL) from equity breadth (eliminating 83.33% distortion)', () => {
    expect(
      isPreciousMetalsSeries({ code: 'GOLD_CN', name: '上海金', symbol: 'AU9999', market: 'GOLD_CN' })
    ).toBe(true)
    expect(
      isPreciousMetalsSeries({ code: 'GOLD_INTL', name: 'London Gold', symbol: 'XAUUSD', market: 'GOLD_INTL' })
    ).toBe(true)
    expect(
      isPreciousMetalsSeries({ code: 'COMEX_GOLD', name: 'Gold Futures', symbol: 'GC=F', market: 'US' })
    ).toBe(true)
    expect(
      isPreciousMetalsSeries({ code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A' })
    ).toBe(false)
    expect(
      isPreciousMetalsSeries({ code: 'AUTO_IDX', name: 'Auto Index', symbol: 'AUTO', market: 'US' })
    ).toBe(false)

    // 4 valid equity indices (3 up, 1 down => 75.00%) + 2 empty equity indices + 2 gold uptrends.
    // Legacy bug mixed the 2 gold uptrends into equity breadth: (3 + 2) / (4 + 2) = 5/6 = 83.33%!
    const seriesByCode = new Map<string, MarketRegimeIndexSeriesInput>([
      ['CSI300', makeSeries({ code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A', currency: 'CNY', dates, direction: 'up' })],
      ['HSI', makeSeries({ code: 'HSI', name: 'Hang Seng', symbol: '^HSI', market: 'HK', currency: 'HKD', dates, direction: 'up' })],
      ['SP500', makeSeries({ code: 'SP500', name: 'S&P 500', symbol: '^GSPC', market: 'US', currency: 'USD', dates, direction: 'up' })],
      ['N225', makeSeries({ code: 'N225', name: 'Nikkei 225', symbol: '^N225', market: 'JP', currency: 'JPY', dates, direction: 'down' })],
      ['NDX100', makeSeries({ code: 'NDX100', name: 'NASDAQ 100', symbol: '^NDX', market: 'US', currency: 'USD', dates, direction: 'empty' })],
      ['KOSPI', makeSeries({ code: 'KOSPI', name: 'KOSPI', symbol: '^KS11', market: 'KR', currency: 'KRW', dates, direction: 'empty' })],
      ['GOLD_CN', makeSeries({ code: 'GOLD_CN', name: '上海金 Au99.99', symbol: 'AU9999', market: 'GOLD_CN', currency: 'CNY', dates, direction: 'up' })],
      ['GOLD_INTL', makeSeries({ code: 'GOLD_INTL', name: 'COMEX Gold', symbol: 'GC=F', market: 'GOLD_INTL', currency: 'USD', dates, direction: 'up' })]
    ])

    const snap = computeMarketRegimeSnapshot({ asOfDate, seriesByCode })

    // Strictly pure equity breadth = 3 / 4 = 75%, NEVER 83.33%!
    expect(snap.breadthPct).toBe(75)
    expect(snap.equityBreadth.breadthPct).toBe(75)
    expect(snap.equityBreadth.status).toBe('available')
    expect(snap.advancingCount).toBe(3)
    expect(snap.decliningCount).toBe(1)
    expect(snap.regime).toBe('risk_on')
    expect(snap.abstained).toBe(false)
    expect(snap.totalIndices).toBe(8)

    // Explicit non-breaking sample & coverage metadata
    expect(snap.equityValidCount).toBe(4)
    expect(snap.equityTotalCount).toBe(6)
    expect(snap.equityCoverageRatio).toBeCloseTo(4 / 6, 4)
    expect(snap.preciousMetalsValidCount).toBe(2)
    expect(snap.preciousMetalsState).toBe('uptrend')
    expect(snap.preciousMetalsTrend.breadthPct).toBe(100)
    expect(snap.preciousMetalsTrend.indices.map((i) => i.code)).toEqual(['GOLD_CN', 'GOLD_INTL'])
    expect(snap.equityBreadth.indices.map((i) => i.code)).not.toContain('GOLD_CN')
    expect(snap.equityBreadth.indices.map((i) => i.code)).not.toContain('GOLD_INTL')
  })

  it('prevents rallying gold from masking weak equity breadth (33.33% cautious stays cautious)', () => {
    const seriesByCode = new Map<string, MarketRegimeIndexSeriesInput>([
      ['CSI300', makeSeries({ code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A', currency: 'CNY', dates, direction: 'up' })],
      ['SP500', makeSeries({ code: 'SP500', name: 'S&P 500', symbol: '^GSPC', market: 'US', currency: 'USD', dates, direction: 'down' })],
      ['HSI', makeSeries({ code: 'HSI', name: 'Hang Seng', symbol: '^HSI', market: 'HK', currency: 'HKD', dates, direction: 'down' })],
      ['GOLD_CN', makeSeries({ code: 'GOLD_CN', name: 'Domestic Gold', symbol: 'AU9999', market: 'GOLD_CN', currency: 'CNY', dates, direction: 'up' })],
      ['XAU', makeSeries({ code: 'XAU', name: 'Spot Gold', symbol: 'XAU', market: 'GOLD_INTL', currency: 'USD', dates, direction: 'up' })]
    ])

    const snap = computeMarketRegimeSnapshot({ asOfDate, seriesByCode })
    expect(snap.breadthPct).toBe(33.33)
    expect(snap.regime).toBe('cautious')
    expect(snap.equityValidCount).toBe(3)
    expect(snap.equityTotalCount).toBe(3)
    expect(snap.equityCoverageRatio).toBe(1)
    expect(snap.preciousMetalsValidCount).toBe(2)
    expect(snap.preciousMetalsState).toBe('uptrend')
  })

  it('abstains cleanly with low confidence when equityValidCount < 2 or equity coverage < 40% even if gold is bullish', () => {
    expect(MIN_EQUITY_REGIME_VALID_COUNT).toBe(2)
    expect(MIN_EQUITY_REGIME_COVERAGE_RATIO).toBe(0.4)

    // Case A: Only 1 valid equity uptrend + 2 valid gold uptrends -> MUST abstain!
    const singleEquityWithGold = new Map<string, MarketRegimeIndexSeriesInput>([
      ['CSI300', makeSeries({ code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A', currency: 'CNY', dates, direction: 'up' })],
      ['HSI', makeSeries({ code: 'HSI', name: 'Hang Seng', symbol: '^HSI', market: 'HK', currency: 'HKD', dates, direction: 'empty' })],
      ['SP500', makeSeries({ code: 'SP500', name: 'S&P 500', symbol: '^GSPC', market: 'US', currency: 'USD', dates, direction: 'empty' })],
      ['NDX100', makeSeries({ code: 'NDX100', name: 'NASDAQ 100', symbol: '^NDX', market: 'US', currency: 'USD', dates, direction: 'empty' })],
      ['N225', makeSeries({ code: 'N225', name: 'Nikkei 225', symbol: '^N225', market: 'JP', currency: 'JPY', dates, direction: 'empty' })],
      ['KOSPI', makeSeries({ code: 'KOSPI', name: 'KOSPI', symbol: '^KS11', market: 'KR', currency: 'KRW', dates, direction: 'empty' })],
      ['GOLD_CN', makeSeries({ code: 'GOLD_CN', name: '上海金', symbol: 'AU9999', market: 'GOLD_CN', currency: 'CNY', dates, direction: 'up' })],
      ['GOLD_INTL', makeSeries({ code: 'GOLD_INTL', name: 'Spot Gold', symbol: 'XAU', market: 'GOLD_INTL', currency: 'USD', dates, direction: 'up' })]
    ])

    const abstainedSingle = computeMarketRegimeSnapshot({ asOfDate, seriesByCode: singleEquityWithGold })
    expect(abstainedSingle.regime).toBe('insufficient')
    expect(abstainedSingle.breadthPct).toBeNull()
    expect(abstainedSingle.abstained).toBe(true)
    expect(abstainedSingle.confidence).toBe('low')
    expect(abstainedSingle.equityBreadth.status).toBe('unavailable')
    expect(abstainedSingle.equityBreadth.sufficientCoverage).toBe(false)
    expect(abstainedSingle.equityValidCount).toBe(1)
    expect(abstainedSingle.equityTotalCount).toBe(6)
    expect(abstainedSingle.equityCoverageRatio).toBeCloseTo(1 / 6, 4)
    expect(abstainedSingle.preciousMetalsValidCount).toBe(2)
    expect(abstainedSingle.preciousMetalsState).toBe('uptrend')

    // Case B: 2 valid equity uptrends out of 6 equity benchmarks = 33.33% (< 40% coverage) -> MUST abstain!
    const lowCoverageMap = new Map<string, MarketRegimeIndexSeriesInput>([
      ['CSI300', makeSeries({ code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A', currency: 'CNY', dates, direction: 'up' })],
      ['SP500', makeSeries({ code: 'SP500', name: 'S&P 500', symbol: '^GSPC', market: 'US', currency: 'USD', dates, direction: 'up' })],
      ['HSI', makeSeries({ code: 'HSI', name: 'Hang Seng', symbol: '^HSI', market: 'HK', currency: 'HKD', dates, direction: 'empty' })],
      ['NDX100', makeSeries({ code: 'NDX100', name: 'NASDAQ 100', symbol: '^NDX', market: 'US', currency: 'USD', dates, direction: 'empty' })],
      ['N225', makeSeries({ code: 'N225', name: 'Nikkei 225', symbol: '^N225', market: 'JP', currency: 'JPY', dates, direction: 'empty' })],
      ['KOSPI', makeSeries({ code: 'KOSPI', name: 'KOSPI', symbol: '^KS11', market: 'KR', currency: 'KRW', dates, direction: 'empty' })],
      ['GOLD_CN', makeSeries({ code: 'GOLD_CN', name: '上海金', symbol: 'AU9999', market: 'GOLD_CN', currency: 'CNY', dates, direction: 'up' })]
    ])

    const abstainedCoverage = computeMarketRegimeSnapshot({ asOfDate, seriesByCode: lowCoverageMap })
    expect(abstainedCoverage.regime).toBe('insufficient')
    expect(abstainedCoverage.breadthPct).toBeNull()
    expect(abstainedCoverage.abstained).toBe(true)
    expect(abstainedCoverage.confidence).toBe('low')
    expect(abstainedCoverage.abstentionReason).toBe('insufficient_equity_coverage')
    expect(abstainedCoverage.equityValidCount).toBe(2)
    expect(abstainedCoverage.equityTotalCount).toBe(6)
    expect(abstainedCoverage.equityCoverageRatio).toBeCloseTo(2 / 6, 4)

    // Cross-asset engine also abstains when given only this abstained regime snapshot
    const crossAsset = buildCrossAssetContextPure({ marketRegimeSnapshot: abstainedCoverage })
    expect(crossAsset.macroRegime).toBe('unavailable')
    expect(crossAsset.factors.find((f) => f.id === 'equity_breadth')?.direction).toBe('unavailable')
  })
})

// ---------------------------------------------------------------------------
// 2. Full 6/6 Cross-Asset Factors (Gold + Oil) & Exact US10Y Bps Math
// ---------------------------------------------------------------------------

describe('v1.7.2 Cross-Asset 6/6 Factors (Gold + Oil) & Exact US10Y Bps Math', () => {
  it('computes exact US10Y yield bps from (current - previous) * 100: 4.00% -> 4.20% (+5.0% rel) = +20 bps, NOT +21 bps', () => {
    expect(computeYieldChangeBps({ currentYieldPct: 4.2, changePct: 5.0 })).toBe(20)
    expect(computeYieldChangeBps({ currentYieldPct: 3.8, changePct: -5.0 })).toBe(-20)
    expect(computeYieldChangeBps({ currentYieldPct: 4.2, changePct: 20.0 })).toBe(70)
    expect(computeYieldChangeBps({ currentYieldPct: 4.2, previousYieldPct: 4.0 })).toBe(20)
    expect(computeYieldChangeBps({ currentYieldPct: 4.2, changePct: -100 })).toBeNull()

    const ctx = buildCrossAssetContextPure({
      us10y: { value: 4.2, changePct: 5.0 },
      dxy: { value: 103.5, changePct: 0.4 }
    })
    const us10yFactor = ctx.factors.find((f) => f.id === 'us10y')
    expect(us10yFactor?.value).toBe(4.2)
    expect(us10yFactor?.changeBps).toBe(20)
    expect(us10yFactor?.changeBps).not.toBe(21)
  })

  it('wires Gold (GC=F + domestic AU9999 fallback) & Crude Oil (CL=F) into FundamentalsMacroService and unlocks 6/6 cross-asset IPC', async () => {
    const tsPrev = Math.floor(Date.parse('2026-12-11T21:00:00.000Z') / 1000)
    const tsCurr = Math.floor(Date.parse('2026-12-14T21:00:00.000Z') / 1000)
    let failInternationalGold = false

    const makeYahooPayload = (curr: number, prev: number) => ({
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: curr,
              regularMarketTime: tsCurr,
              chartPreviousClose: prev * 0.9
            },
            timestamp: [tsPrev, tsCurr],
            indicators: { quote: [{ close: [prev, curr] }] }
          }
        ]
      }
    })

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('%5EVIX')) return makeQuoteHttpResponse(makeYahooPayload(16.2, 16.8), url)
      if (url.includes('%5ETNX')) return makeQuoteHttpResponse(makeYahooPayload(42.0, 40.0), url) // 4.00% -> 4.20% (+5.0% rel => exact +20 bps!)
      if (url.includes('DX-Y.NYB')) return makeQuoteHttpResponse(makeYahooPayload(102.5, 102.0), url)
      if (url.includes('GC%3DF')) {
        if (failInternationalGold) return makeQuoteHttpResponse({}, url, 503)
        return makeQuoteHttpResponse(makeYahooPayload(2720.0, 2680.0), url)
      }
      if (url.includes('CL%3DF')) return makeQuoteHttpResponse(makeYahooPayload(74.5, 73.0), url)
      if (url.includes('secid=122.XAU')) {
        if (failInternationalGold) return makeQuoteHttpResponse({}, url, 503)
        return makeQuoteHttpResponse({ data: { f43: 2718.5, f57: 'XAU', f60: 2680.0, f86: tsCurr } }, url)
      }
      if (url.includes('secid=118.AU9999')) {
        return makeQuoteHttpResponse({ data: { f43: 626.5, f57: 'AU9999', f60: 618.0, f86: tsCurr } }, url)
      }
      if (url.includes('secid=1.000905')) {
        return makeQuoteHttpResponse({ data: { f43: 590000, f170: 85, f86: tsCurr } }, url)
      }
      if (url.includes('secid=0.399006')) {
        return makeQuoteHttpResponse({ data: { f43: 225000, f170: 110, f86: tsCurr } }, url)
      }
      if (url.includes('secid=1.000688')) {
        return makeQuoteHttpResponse({ data: { f43: 105000, f170: 95, f86: tsCurr } }, url)
      }
      return makeQuoteHttpResponse({}, url, 404)
    })

    const svc = new FundamentalsMacroService({
      sessionClient: { fetch: fetchMock },
      nowProvider: () => new Date('2026-12-14T21:05:00.000Z')
    })

    // 1. Default getMacroRiskIndicators() preserves strict 6-item backwards compatibility
    const legacyMacro = await svc.getMacroRiskIndicators(undefined, 'en')
    expect(legacyMacro.items).toHaveLength(6)
    expect(legacyMacro.totalCount).toBe(6)
    expect(legacyMacro.coverageCount).toBe(6)
    expect(fetchMock).toHaveBeenCalledTimes(6)

    // 2. Requesting with includeCrossAssetCommodities fetches Gold (GC=F) + Oil (CL=F)
    const fullMacro = await svc.getMacroRiskIndicators(
      { forceRefresh: true, includeCrossAssetCommodities: true },
      'en'
    )
    expect(fullMacro.items).toHaveLength(6)
    expect(fullMacro.totalCount).toBe(6)
    expect(fullMacro.crossAssetCommodities?.gold).toMatchObject({
      code: 'GOLD',
      symbol: 'GC=F',
      value: 2720,
      source: 'yahoo_v8',
      fallbackUsed: false
    })
    expect(fullMacro.crossAssetCommodities?.oil).toMatchObject({
      code: 'OIL',
      symbol: 'CL=F',
      value: 74.5,
      source: 'yahoo_v8',
      fallbackUsed: false
    })

    // 3. Pure cross-asset context automatically extracts all 6/6 factors + exact 20bp US10Y math
    const pureCtx = buildCrossAssetContextPure({
      macroSnapshot: fullMacro,
      market: 'US',
      sector: 'tech'
    })
    expect(pureCtx.availableCount).toBe(6)
    expect(pureCtx.totalFactors).toBe(6)
    expect(pureCtx.coverageRatio).toBe(1)
    expect(pureCtx.unavailableFactorIds).toEqual([])
    expect(pureCtx.factors.find((f) => f.id === 'us10y')?.changeBps).toBe(20)
    expect(pureCtx.factors.find((f) => f.id === 'gold')?.value).toBe(2720)
    expect(pureCtx.factors.find((f) => f.id === 'oil')?.value).toBe(74.5)

    // 4. Register IPC_CHANNELS.INTEL_GET_CROSS_ASSET_CONTEXT and verify full 6/6 end-to-end wiring
    const registered = new Map<string, (payload?: unknown, ctx?: unknown) => Promise<unknown> | unknown>()
    const dates = makeWeekdayDates(65, '2026-06-01')
    const regimeSnapshot = computeMarketRegimeSnapshot({
      asOfDate: '2026-12-14',
      seriesByCode: new Map([
        ['CSI300', makeSeries({ code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A', currency: 'CNY', dates, direction: 'up' })],
        ['SP500', makeSeries({ code: 'SP500', name: 'S&P 500', symbol: '^GSPC', market: 'US', currency: 'USD', dates, direction: 'up' })],
        ['HSI', makeSeries({ code: 'HSI', name: 'Hang Seng', symbol: '^HSI', market: 'HK', currency: 'HKD', dates, direction: 'up' })],
        ['N225', makeSeries({ code: 'N225', name: 'Nikkei 225', symbol: '^N225', market: 'JP', currency: 'JPY', dates, direction: 'down' })],
        ['GOLD_CN', makeSeries({ code: 'GOLD_CN', name: '上海金', symbol: 'AU9999', market: 'GOLD_CN', currency: 'CNY', dates, direction: 'up' })]
      ])
    })

    registerResearchAndExecutionIpcHandlers({
      register: (channel, _opts, handler) => {
        registered.set(channel, handler as (payload?: unknown, ctx?: unknown) => Promise<unknown> | unknown)
      },
      guard: { isLocked: () => false } as never,
      getRepositories: () =>
        ({
          portfolio: {
            getBenchmarkPointsMapForRegime: () => new Map()
          }
        }) as never,
      requireRepos: () => ({}) as never,
      requireHealthyEngine: () => ({}) as never,
      getProfile: () => 'real',
      getLedgerMutationRevision: () => 0,
      nowProvider: () => new Date('2026-12-14T21:05:00.000Z'),
      locale: () => 'en',
      dialogText: () => 'Quotes',
      assertProxyHealthyForOutbound: () => undefined,
      markLedgerMutated: () => undefined,
      diagnosticsService: {} as never,
      ohlcvService: {
        getMarketRegimeSnapshot: () => regimeSnapshot
      } as never,
      decisionWorkbenchService: {} as never,
      quantService: {} as never,
      shortTermDataService: {} as never,
      getAutoExecutionService: () => ({}) as never,
      fundamentalsMacroService: svc,
      marketBreadthService: {} as never,
      symbolCatalystService: {} as never,
      customStrategyStore: {} as never,
      brokerSyncService: {} as never,
      dialogs: {} as never,
      localAgentService: {} as never
    })

    const handler = registered.get(IPC_CHANNELS.INTEL_GET_CROSS_ASSET_CONTEXT)
    expect(handler).toBeDefined()

    const ipcCtx = (await handler!({
      market: 'US',
      sector: 'tech',
      forceRefresh: true
    })) as GetCrossAssetContextResult
    expect(ipcCtx.availableCount).toBe(6)
    expect(ipcCtx.totalFactors).toBe(6)
    expect(ipcCtx.coverageRatio).toBe(1)
    expect(ipcCtx.unavailableFactorIds).toEqual([])
    expect(ipcCtx.factors.find((f) => f.id === 'us10y')?.changeBps).toBe(20)
    expect(ipcCtx.factors.find((f) => f.id === 'gold')?.value).toBe(2720)
    expect(ipcCtx.factors.find((f) => f.id === 'oil')?.value).toBe(74.5)
    expect(ipcCtx.factors.find((f) => f.id === 'equity_breadth')?.value).toBe(75)

    // 5. Domestic Shanghai Gold (AU9999) fallback unlocks 6/6 when GC=F & 122.XAU are unavailable
    failInternationalGold = true
    const fallbackCtx = (await handler!({
      market: 'CN_A',
      forceRefresh: true
    })) as GetCrossAssetContextResult
    expect(fallbackCtx.availableCount).toBe(6)
    expect(fallbackCtx.coverageRatio).toBe(1)
    expect(fallbackCtx.unavailableFactorIds).toEqual([])
    expect(fallbackCtx.factors.find((f) => f.id === 'gold')?.value).toBe(626.5)
  })
})

// ---------------------------------------------------------------------------
// 3. Yahoo 5-Day `chartPreviousClose` Distortion Fix
// ---------------------------------------------------------------------------

describe('v1.7.2 quotes/adapters — Yahoo 5d chartPreviousClose distortion fix', () => {
  const tsDay1 = Math.floor(Date.parse('2026-12-08T21:00:00.000Z') / 1000)
  const tsDay2 = Math.floor(Date.parse('2026-12-09T21:00:00.000Z') / 1000)
  const tsDay3 = Math.floor(Date.parse('2026-12-10T21:00:00.000Z') / 1000)
  const tsDay4 = Math.floor(Date.parse('2026-12-11T21:00:00.000Z') / 1000)
  const tsDay5 = Math.floor(Date.parse('2026-12-14T21:00:00.000Z') / 1000)

  it('counterexample: 5d chartPreviousClose=100, prior session close=109, current=110 returns +0.92% (92 bps), NOT +10.00%', async () => {
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async () =>
        new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'AAPL',
                    currency: 'USD',
                    instrumentType: 'EQUITY',
                    regularMarketPrice: 110,
                    chartPreviousClose: 100, // 5-day-old reference — MUST NOT be used!
                    regularMarketTime: tsDay5,
                    gmtoffset: -18000
                  },
                  timestamp: [tsDay1, tsDay2, tsDay3, tsDay4, tsDay5],
                  indicators: {
                    quote: [{ close: [100, 103, 106, 109, 110] }]
                  }
                }
              ]
            }
          }),
          { status: 200 }
        )
      ),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const quote = await yahooHkUsAdapter.fetchAssetQuote(
      makeAsset({ symbol: 'AAPL', market: 'US' }),
      client,
      Date.parse('2026-12-14T21:05:00.000Z')
    )

    expect(quote).not.toBeNull()
    expect(quote!.officialPriceScaled).toBe(toScaledPrice(110))
    expect(quote!.prevCloseScaled).toBe(toScaledPrice(109))
    expect(quote!.changeBps).toBe(92) // +0.92%
    expect(quote!.changeBps).not.toBe(1000) // NOT +10.00%!
  })

  it('handles intraday (today bar not yet appended or null) and returns null when no prior session close exists', async () => {
    // Intraday: bars end on Day 4 (109), regularMarketTime is Day 5 (110)
    const intradayPrev = resolveYahooPreviousCloseScaled({
      meta: {
        regularMarketPrice: 110,
        chartPreviousClose: 100,
        regularMarketTime: tsDay5,
        gmtoffset: -18000
      },
      timestamp: [tsDay1, tsDay2, tsDay3, tsDay4],
      indicators: { quote: [{ close: [100, 103, 106, 109] }] }
    })
    expect(intradayPrev).toBe(toScaledPrice(109))

    // Trailing null close on Day 5
    const trailingNullPrev = resolveYahooPreviousCloseScaled({
      meta: {
        regularMarketPrice: 110,
        chartPreviousClose: 100,
        regularMarketTime: tsDay5,
        gmtoffset: -18000
      },
      timestamp: [tsDay3, tsDay4, tsDay5],
      indicators: { quote: [{ close: [106, 109, null] }] }
    })
    expect(trailingNullPrev).toBe(toScaledPrice(109))

    // Only chartPreviousClose=100 and a single current-session bar -> MUST return null (changeBps: null)
    const mockSessionNoPrior: ElectronSessionLike = {
      fetch: vi.fn(async () =>
        new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'AAPL',
                    currency: 'USD',
                    instrumentType: 'EQUITY',
                    regularMarketPrice: 110,
                    chartPreviousClose: 100,
                    regularMarketTime: tsDay5
                  },
                  timestamp: [tsDay5],
                  indicators: { quote: [{ close: [110] }] }
                }
              ]
            }
          }),
          { status: 200 }
        )
      ),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const clientNoPrior = new QuoteSessionClient({ session: mockSessionNoPrior })
    const quoteNoPrior = await yahooHkUsAdapter.fetchAssetQuote(
      makeAsset({ symbol: 'AAPL', market: 'US' }),
      clientNoPrior,
      Date.parse('2026-12-14T21:05:00.000Z')
    )
    expect(quoteNoPrior).not.toBeNull()
    expect(quoteNoPrior!.prevCloseScaled).toBeNull()
    expect(quoteNoPrior!.changeBps).toBeNull()

    // Yahoo GOLD_INTL adapter also rejects 5d chartPreviousClose fallback
    const mockGoldSession: ElectronSessionLike = {
      fetch: vi.fn(async () =>
        new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'XAUUSD=X',
                    currency: 'USD',
                    instrumentType: 'CURRENCY',
                    regularMarketPrice: 2700,
                    chartPreviousClose: 2500, // 5d reference — MUST NOT be used!
                    regularMarketTime: tsDay5
                  },
                  timestamp: [tsDay4, tsDay5],
                  indicators: { quote: [{ close: [2675, 2700] }] }
                }
              ]
            }
          }),
          { status: 200 }
        )
      ),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const goldClient = new QuoteSessionClient({ session: mockGoldSession })
    const goldQuote = await yahooGoldIntlAdapter.fetchAssetQuote(
      makeAsset({
        symbol: 'XAU',
        market: 'GOLD_INTL',
        assetClass: 'gold',
        currency: 'USD',
        priceUnit: 'oz'
      }),
      goldClient,
      Date.parse('2026-12-14T21:05:00.000Z')
    )
    expect(goldQuote).not.toBeNull()
    expect(goldQuote!.prevCloseScaled).toBe(toScaledPrice(2675))
    expect(goldQuote!.changeBps).toBe(93) // (2700-2675)/2675 = +0.9346% -> 93 bps (NOT +8.00%!)
  })
})

// ---------------------------------------------------------------------------
// 4. Stale Quote Alert Re-Firing Rejection & (ruleId, symbol, quoteAsOf) Deduplication
// ---------------------------------------------------------------------------

describe('v1.7.2 alerts — quoteAsOf freshness rejection & (ruleId, symbol, quoteAsOf) deduplication', () => {
  const dailyMoveRule: AlertRuleRecord = {
    id: 'rule-daily-6pct',
    name: 'AAPL Daily Move >= 5%',
    kind: 'daily_change_pct',
    assetId: 'asset-aapl',
    accountId: null,
    groupScopeKey: null,
    thresholdValue: 500, // 5.00%
    cooldownMinutes: 60,
    enabled: true,
    createdAt: '2026-12-01T00:00:00.000Z'
  }

  const priceAboveRule: AlertRuleRecord = {
    id: 'rule-price-205',
    name: 'AAPL Above 205',
    kind: 'price_above',
    assetId: 'asset-aapl',
    accountId: null,
    groupScopeKey: null,
    thresholdValue: toScaledPrice('205.00'),
    cooldownMinutes: 60,
    enabled: true,
    createdAt: '2026-12-01T00:00:00.000Z'
  }

  it('NEVER triggers a fresh Dec 14 alert from a stale Dec 10 +6% cached quote after cooldown expires (even with fresh fetchedAt)', () => {
    expect(DEFAULT_QUOTE_ALERT_FRESHNESS_MINUTES).toBe(1440)

    const staleDec10Quote = makeQuoteCache({
      assetId: 'asset-aapl',
      officialPriceScaled: toScaledPrice('212.00'),
      prevCloseScaled: toScaledPrice('200.00'),
      changeBps: 600, // +6.00%
      quoteAt: '2026-12-10T21:00:00.000Z', // Actual quote trade timestamp: Dec 10!
      fetchedAt: '2026-12-14T09:00:00.000Z' // Cache refreshed on Dec 14, but quote is STILL Dec 10!
    })

    const resolved = resolveQuoteAsOf(staleDec10Quote)
    expect(resolved?.quoteAsOf).toBe('2026-12-10T21:00:00.000Z')
    expect(resolved?.quoteAsOfDate).toBe('2026-12-10')

    // Case 1: Evaluated on Dec 14 after cooldown expired on Dec 10 -> MUST NOT re-fire!
    const afterCooldownDec14 = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [staleDec10Quote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {
        [dailyMoveRule.id]: '2026-12-10T21:05:00.000Z',
        [priceAboveRule.id]: '2026-12-10T21:05:00.000Z'
      },
      nowIso: '2026-12-14T09:00:00.000Z'
    })
    expect(afterCooldownDec14).toHaveLength(0)

    // Case 2: Even with empty lastFiredMap, a Dec 10 cached quote evaluated on Dec 14 is stale -> MUST NOT fire!
    const freshEvalOnStaleQuote = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [staleDec10Quote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {},
      nowIso: '2026-12-14T09:00:00.000Z'
    })
    expect(freshEvalOnStaleQuote).toHaveLength(0)

    // Case 3: OTC fund whose navDate is Dec 10 even though quoteAt/fetchedAt were stamped Dec 14 -> MUST NOT fire!
    const staleNavQuote = makeQuoteCache({
      assetId: 'asset-aapl',
      navDate: '2026-12-10',
      quoteAt: '2026-12-14T08:00:00.000Z',
      fetchedAt: '2026-12-14T08:00:00.000Z',
      changeBps: 600
    })
    expect(resolveQuoteAsOf(staleNavQuote)?.quoteAsOfDate).toBe('2026-12-10')
    const staleNavAlerts = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [staleNavQuote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      lastFiredMap: {},
      nowIso: '2026-12-14T09:00:00.000Z'
    })
    expect(staleNavAlerts).toHaveLength(0)
  })

  it('distinguishes quoteAsOf from evaluatedAt/fetchedAt and deduplicates by (ruleId, symbol, quoteAsOf)', () => {
    const freshDec14Quote = makeQuoteCache({
      assetId: 'asset-aapl',
      officialPriceScaled: toScaledPrice('212.00'),
      prevCloseScaled: toScaledPrice('200.00'),
      changeBps: 600,
      quoteAt: '2026-12-14T08:00:00.000Z',
      fetchedAt: '2026-12-14T08:02:00.000Z'
    })

    // First run on fresh Dec 14 quote -> triggers BOTH rules with explicit quoteAsOf vs evaluatedAt vs fetchedAt
    const firstRun = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [freshDec14Quote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {},
      nowIso: '2026-12-14T08:05:00.000Z'
    })
    expect(firstRun).toHaveLength(2)
    for (const ev of firstRun) {
      expect(ev.metrics.symbol).toBe('AAPL')
      expect(ev.metrics.quoteAsOf).toBe('2026-12-14T08:00:00.000Z')
      expect(ev.metrics.quoteAsOfDate).toBe('2026-12-14')
      expect(ev.metrics.fetchedAt).toBe('2026-12-14T08:02:00.000Z')
      expect(ev.metrics.evaluatedAt).toBe('2026-12-14T08:05:00.000Z')
      expect(ev.metrics.dedupeKey).toBe(
        buildQuoteAlertDedupeKey({
          ruleId: ev.ruleId,
          symbol: 'AAPL',
          quoteAsOf: '2026-12-14T08:00:00.000Z'
        })
      )
      expect(isNotificationTextPrivacySafe(ev.safeNotificationTitle)).toBe(true)
      expect(isNotificationTextPrivacySafe(ev.safeNotificationBody)).toBe(true)
    }

    // Second run 2 hours later (cooldown expired, still within 24h freshness window) on SAME quoteAsOf
    // Passing previousAlertEvents deduplicates BOTH rules cleanly!
    const dedupedViaEvents = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [freshDec14Quote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {
        [dailyMoveRule.id]: '2026-12-14T08:05:00.000Z',
        [priceAboveRule.id]: '2026-12-14T08:05:00.000Z'
      },
      previousAlertEvents: firstRun,
      nowIso: '2026-12-14T10:15:00.000Z'
    })
    expect(dedupedViaEvents).toHaveLength(0)

    // Passing persisted metricsJson events also deduplicates cleanly
    const dedupedViaMetricsJson = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [freshDec14Quote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {},
      previousAlertEvents: firstRun.map((ev) => ({
        ruleId: ev.ruleId,
        kind: ev.kind,
        metricsJson: JSON.stringify(ev.metrics)
      })),
      nowIso: '2026-12-14T10:15:00.000Z'
    })
    expect(dedupedViaMetricsJson).toHaveLength(0)

    // Even WITHOUT previousAlertEvents, daily_change_pct suppresses re-fire when lastFiredAt >= quoteAsOf
    const dailySuppressedByLastFired = evaluateAlertRules({
      rules: [dailyMoveRule],
      quotes: [freshDec14Quote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: { [dailyMoveRule.id]: '2026-12-14T08:05:00.000Z' },
      nowIso: '2026-12-14T10:15:00.000Z'
    })
    expect(dailySuppressedByLastFired).toHaveLength(0)

    // A genuinely NEW quote tick on the same day triggers price_above after cooldown,
    // while daily_change_pct remains deduplicated for the same quoteAsOfDate (2026-12-14)
    const newerIntradayQuote = makeQuoteCache({
      assetId: 'asset-aapl',
      officialPriceScaled: toScaledPrice('215.00'),
      prevCloseScaled: toScaledPrice('200.00'),
      changeBps: 750,
      quoteAt: '2026-12-14T10:10:00.000Z',
      fetchedAt: '2026-12-14T10:11:00.000Z'
    })
    const newerIntradayResult = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [newerIntradayQuote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {
        [dailyMoveRule.id]: '2026-12-14T08:05:00.000Z',
        [priceAboveRule.id]: '2026-12-14T08:05:00.000Z'
      },
      previousAlertEvents: firstRun,
      nowIso: '2026-12-14T10:15:00.000Z'
    })
    expect(newerIntradayResult.map((r) => r.ruleId)).toEqual([priceAboveRule.id])

    // Next trading day (Dec 15) fresh +6% quote fires daily_change_pct cleanly
    const nextDayQuote = makeQuoteCache({
      assetId: 'asset-aapl',
      officialPriceScaled: toScaledPrice('228.00'),
      prevCloseScaled: toScaledPrice('215.00'),
      changeBps: 605,
      quoteAt: '2026-12-15T08:00:00.000Z',
      fetchedAt: '2026-12-15T08:01:00.000Z'
    })
    const nextDayResult = evaluateAlertRules({
      rules: [dailyMoveRule],
      quotes: [nextDayQuote],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: { [dailyMoveRule.id]: '2026-12-14T08:05:00.000Z' },
      previousAlertEvents: firstRun,
      nowIso: '2026-12-15T08:05:00.000Z'
    })
    expect(nextDayResult).toHaveLength(1)
    expect(nextDayResult[0].metrics.quoteAsOfDate).toBe('2026-12-15')
  })

  it('uses fresh manualOverrideAt over stale official quoteAt and fails closed when quoteAt is missing/invalid', () => {
    const freshOverrideOnStaleOfficial = makeQuoteCache({
      assetId: 'asset-aapl',
      officialPriceScaled: toScaledPrice('195.00'),
      manualOverridePriceScaled: toScaledPrice('215.00'),
      manualOverrideAt: '2026-12-14T08:50:00.000Z',
      quoteAt: '2026-12-10T21:00:00.000Z',
      fetchedAt: '2026-12-14T08:50:00.000Z'
    })
    const overrideRes = evaluateAlertRules({
      rules: [priceAboveRule],
      quotes: [freshOverrideOnStaleOfficial],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      symbolByAssetId: { 'asset-aapl': 'AAPL' },
      lastFiredMap: {},
      nowIso: '2026-12-14T09:00:00.000Z'
    })
    expect(overrideRes).toHaveLength(1)
    expect(overrideRes[0].metrics.quoteAsOf).toBe('2026-12-14T08:50:00.000Z')

    // Missing/unparseable quoteAt + no navDate -> NEVER silently substitutes fetchedAt/evaluatedAt
    const invalidQuoteAt = makeQuoteCache({
      assetId: 'asset-aapl',
      quoteAt: '',
      navDate: null,
      fetchedAt: '2026-12-14T09:00:00.000Z'
    })
    expect(resolveQuoteAsOf(invalidQuoteAt)).toBeNull()
    const failClosedRes = evaluateAlertRules({
      rules: [dailyMoveRule, priceAboveRule],
      quotes: [invalidQuoteAt],
      positions: [],
      cashBalances: [],
      shortfalls: [],
      lastFiredMap: {},
      nowIso: '2026-12-14T09:00:00.000Z'
    })
    expect(failClosedRes).toHaveLength(0)
  })
})
