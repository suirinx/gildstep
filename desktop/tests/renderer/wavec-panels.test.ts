import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  QdiiReferenceBanner,
  type EstimateDeviationRecord,
  type QdiiReferenceEstimate
} from '../../src/renderer/components/wavec/QdiiReferenceBanner'
import {
  QdiiQuotaBoardPanel,
  type QdiiQuotaItem
} from '../../src/renderer/components/wavec/QdiiQuotaBoardPanel'
import {
  FundOverlapAndDiscoveryPanel,
  type FundDisclosureHoldingItem,
  type FundWithDisclosures
} from '../../src/renderer/components/wavec/FundOverlapAndDiscoveryPanel'
import {
  PortfolioHeatmapPanel,
  type HeatmapTileItem,
  type MarketSessionStatusItem
} from '../../src/renderer/components/wavec/PortfolioHeatmapPanel'
import { DcaBacktestPanel } from '../../src/renderer/components/wavec/DcaBacktestPanel'
import {
  MarketCalendarRelatedPanel,
  type MarketCalendarEventItem
} from '../../src/renderer/components/wavec/MarketCalendarRelatedPanel'
import { BatchOcrReconcileModal } from '../../src/renderer/components/wavec/BatchOcrReconcileModal'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'

interface WavecServiceModule {
  buildQdiiReferenceEstimate: (input: {
    fundCode: string
    fundName: string
    session: QdiiReferenceEstimate['session']
    prevOfficialNavScaled: number
    constituents: ReadonlyArray<{ symbol?: string; weightBps: number; changeBps: number }>
    fxPair?: string
    fxChangeBps?: number
    holdingValueMinor?: number
    sharesScaled?: number
    holdingReturnBps?: number
    ytdReturnBps?: number
    disclosureDate: string
    asOfBeijingTime?: string
    officialNavStatus?: 'pending' | 'updated'
  }) => QdiiReferenceEstimate
  computeEstimateDeviationStats: (records: readonly EstimateDeviationRecord[]) => {
    sampleCount: number
    maeBps: number
    biasBps: number
    within50BpsHitRatePct: number
    maxAbsDeviationBps: number
  }
  CURATED_QDII_QUOTA_CATALOG: readonly QdiiQuotaItem[]
  fetchQdiiQuotaBoard: (options?: {
    fetcher?: typeof fetch
    timeoutMs?: number
  }) => Promise<QdiiQuotaItem[]>
  computeQuarterlyHoldingsDiff: (
    current: readonly FundDisclosureHoldingItem[],
    previous: readonly FundDisclosureHoldingItem[]
  ) => Array<{
    symbol: string
    name: string
    currentWeightBps: number
    previousWeightBps: number
    deltaWeightBps: number
    changeTag: 'new' | 'increased' | 'decreased' | 'unchanged' | 'exited'
    liveChangeBps: number | null
  }>
  computeFundOverlapMatrix: (funds: readonly FundWithDisclosures[]) => {
    fundCodes: string[]
    matrixBps: Record<string, Record<string, number>>
    pairs: Array<{
      fundCodeA: string
      fundCodeB: string
      overlapBps: number
      sharedStocks: Array<{ symbol: string; minWeightBps: number }>
      coverageNoticeBps: number
    }>
    maxOverlapBps: number
  }
  CURATED_PUBLIC_FUND_CATALOG: ReadonlyArray<
    FundWithDisclosures & { themes: readonly string[]; oneYearReturnBps: number }
  >
  findFundsByTheme: (theme: string) => ReadonlyArray<{ fundCode: string }>
  findFundsByCompany: (
    query: string
  ) => ReadonlyArray<{ fund: { fundCode: string }; matchedHolding: { weightBps: number } }>
  computeDrawdownFromPeakBps: (current: number, peak: number) => number
  getMarketSessionStatuses: (now?: Date) => MarketSessionStatusItem[]
  buildHeatmapTiles: (
    inputs: ReadonlyArray<{
      symbol: string
      name: string
      scope: 'direct' | 'lookthrough' | 'market_sectors'
      marketValueMinor: number
      dailyChangeBps: number
      lastCloseChangeBps?: number
      cumulativeReturnBps: number
    }>
  ) => Array<HeatmapTileItem & { intensityLevel: number }>
  runDcaBacktest: (input: {
    initialLumpSumMinor: number
    periodicAmountMinor: number
    frequency: 'weekly' | 'biweekly' | 'monthly'
    years: 1 | 2 | 3 | 5 | 10
    priceSeries?: ReadonlyArray<{ date: string; price: number }>
    presetId?: string
  }) => {
    totalInvestedMinor: number
    endingValueMinor: number
    totalProfitMinor: number
    simpleReturnBps: number
    xirrAnnualizedBps: number
    maxDrawdownBps: number
    installmentCount: number
    curvePoints: Array<{ date: string; investedMinor: number; valueMinor: number }>
    isHistoricalSample: boolean
  }
  matchCalendarEventsToPortfolio: (
    events: readonly MarketCalendarEventItem[],
    directSymbols: readonly string[],
    fundDisclosures: readonly FundWithDisclosures[]
  ) => Array<{
    event: MarketCalendarEventItem
    isRelated: boolean
    isDirectMatch: boolean
    matchedViaFunds: Array<{ fundCode: string; fundName: string; weightBps: number }>
  }>
  exportCalendarEventsToIcs: (
    events: readonly MarketCalendarEventItem[],
    options?: { prodId?: string; dtStampUtc?: string }
  ) => string
}

const wavecServiceUrl = new URL(
  '../../src/main/services/quotes/wavecPublicMarketService.ts',
  import.meta.url
).href
const wavecService = (await import(wavecServiceUrl)) as WavecServiceModule
const {
  buildHeatmapTiles,
  buildQdiiReferenceEstimate,
  computeDrawdownFromPeakBps,
  computeEstimateDeviationStats,
  computeFundOverlapMatrix,
  computeQuarterlyHoldingsDiff,
  CURATED_PUBLIC_FUND_CATALOG,
  CURATED_QDII_QUOTA_CATALOG,
  exportCalendarEventsToIcs,
  fetchQdiiQuotaBoard,
  findFundsByCompany,
  findFundsByTheme,
  getMarketSessionStatuses,
  matchCalendarEventsToPortfolio,
  runDcaBacktest
} = wavecService

const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_FORMATTED = '83,625.17'
const PRIVACY_CANARY_DECIMAL = '83625.17'
const PRIVACY_CANARY_NUM = 8_362_517
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u

const originalStoreInitial = { ...useAppStore.getInitialState() }

function resetStore(privacyBlur: boolean) {
  const next = {
    ...originalStoreInitial,
    security: {
      ...originalStoreInitial.security,
      privacyBlur
    },
    localeState: {
      preference: 'en' as const,
      resolvedLocale: 'en' as const,
      systemLocale: 'en' as const
    }
  }
  Object.assign(useAppStore.getInitialState(), next)
  useAppStore.setState(next, true)
  setRendererLocale('en')
}

function assertZeroCanaryLeak(html: string, label: string) {
  expect(html, `${label} leaked raw canary`).not.toContain(PRIVACY_CANARY)
  expect(html, `${label} leaked formatted canary`).not.toContain(PRIVACY_CANARY_FORMATTED)
  expect(html, `${label} leaked decimal canary`).not.toContain(PRIVACY_CANARY_DECIMAL)
  expect(html, `${label} should render masked dots`).toContain('••••••')
}

describe('Wave C Public Market Service & Analytics Engine', () => {
  it('1. QDII reference estimate strictly isolates from official NAV and computes deviation stats', () => {
    const est = buildQdiiReferenceEstimate({
      fundCode: '270042',
      fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
      session: 'overnight',
      prevOfficialNavScaled: 4_000_000, // 4.0000
      constituents: [
        { symbol: 'AAPL', weightBps: 3000, changeBps: 200 },
        { symbol: 'NVDA', weightBps: 3000, changeBps: 400 }
      ],
      fxPair: 'USD/CNY',
      fxChangeBps: 50,
      holdingValueMinor: 1_000_000,
      holdingReturnBps: 1850,
      ytdReturnBps: 2480,
      disclosureDate: '2026-09-30',
      asOfBeijingTime: '2026-12-16 08:15 BJT',
      officialNavStatus: 'pending'
    })

    expect(est.isOfficialNav).toBe(false)
    expect(est.quoteKind).toBe('reference_estimate')
    expect(est.coverageBps).toBe(6000)
    // Equity avg = +300bps, FX = +50bps -> (1.03 * 1.005 - 1) = 351.5bps -> 352bps
    expect(est.estimatedChangeBps).toBe(352)
    expect(est.estimatedNavScaled).toBe(4_140_800)
    expect(est.estimatedHoldingPnlMinor).toBe(35_200)
    expect(est.officialNavStatus).toBe('pending')

    const stats = computeEstimateDeviationStats([
      {
        fundCode: '270042',
        tradeDate: '2026-12-12',
        session: 'close_estimate',
        estimatedChangeBps: 120,
        officialChangeBps: 100
      },
      {
        fundCode: '270042',
        tradeDate: '2026-12-13',
        session: 'close_estimate',
        estimatedChangeBps: -80,
        officialChangeBps: -110
      },
      {
        fundCode: '270042',
        tradeDate: '2026-12-14',
        session: 'overnight',
        estimatedChangeBps: 210,
        officialChangeBps: 130
      }
    ])
    // Deviations: +20, +30, +80 -> MAE = 43.33 -> 43, Bias = +43, within50 = 2/3 = 66.7%
    expect(stats.sampleCount).toBe(3)
    expect(stats.maeBps).toBe(43)
    expect(stats.biasBps).toBe(43)
    expect(stats.within50BpsHitRatePct).toBe(66.7)
    expect(stats.maxAbsDeviationBps).toBe(80)
  })

  it('2. QDII quota board falls back gracefully offline and parses live EastMoney responses cleanly', async () => {
    const requestedUrls: string[] = []
    const offlineItems = await fetchQdiiQuotaBoard({
      fetcher: (async (url: string | URL | Request) => {
        requestedUrls.push(String(url))
        throw new Error('Network offline')
      }) as typeof fetch,
      timeoutMs: 1000
    })

    expect(offlineItems.length).toBe(CURATED_QDII_QUOTA_CATALOG.length)
    expect(offlineItems.every((i) => i.isLive === false)).toBe(true)
    const categories = new Set(offlineItems.map((i) => i.category))
    expect(categories).toEqual(new Set(['nasdaq100', 'sp500', 'tech', 'global', 'gold']))
    expect(requestedUrls.every((u) => !u.includes('fundgz.1234567.com.cn'))).toBe(true)

    const liveItems = await fetchQdiiQuotaBoard({
      fetcher: (async () =>
        new Response(
          '<html><body><div>交易状态：限制大额申购，单日累计申购上限 500 元</div></body></html>',
          { status: 200 }
        )) as typeof fetch,
      timeoutMs: 1000
    })
    expect(liveItems[0].isLive).toBe(true)
    expect(liveItems[0].status).toBe('limited')
    expect(liveItems[0].dailyLimitMinor).toBe(50_000)
  })

  it('3. Fund Top-10 QoQ diff, Overlap Matrix (sum min), and Fund Discovery', () => {
    const diff = computeQuarterlyHoldingsDiff(
      [
        { symbol: 'NVDA', name: 'NVIDIA', weightBps: 900, liveChangeBps: 210 },
        { symbol: 'AAPL', name: 'Apple', weightBps: 700, liveChangeBps: 50 },
        { symbol: 'MSFT', name: 'Microsoft', weightBps: 600, liveChangeBps: 100 },
        { symbol: 'AVGO', name: 'Broadcom', weightBps: 450, liveChangeBps: 140 }
      ],
      [
        { symbol: 'NVDA', name: 'NVIDIA', weightBps: 750 },
        { symbol: 'AAPL', name: 'Apple', weightBps: 850 },
        { symbol: 'MSFT', name: 'Microsoft', weightBps: 600 },
        { symbol: 'INTC', name: 'Intel', weightBps: 300 }
      ]
    )

    const bySymbol = new Map(diff.map((r) => [r.symbol, r]))
    expect(bySymbol.get('AVGO')?.changeTag).toBe('new')
    expect(bySymbol.get('NVDA')?.changeTag).toBe('increased')
    expect(bySymbol.get('NVDA')?.deltaWeightBps).toBe(150)
    expect(bySymbol.get('AAPL')?.changeTag).toBe('decreased')
    expect(bySymbol.get('AAPL')?.deltaWeightBps).toBe(-150)
    expect(bySymbol.get('MSFT')?.changeTag).toBe('unchanged')
    expect(bySymbol.get('INTC')?.changeTag).toBe('exited')

    const matrix = computeFundOverlapMatrix([
      {
        fundCode: 'F1',
        fundName: 'Fund One',
        disclosureDate: '2026-09-30',
        holdings: [
          { symbol: 'AAPL', name: 'Apple', weightBps: 800 },
          { symbol: 'NVDA', name: 'NVIDIA', weightBps: 600 },
          { symbol: 'TSLA', name: 'Tesla', weightBps: 400 }
        ]
      },
      {
        fundCode: 'F2',
        fundName: 'Fund Two',
        disclosureDate: '2026-09-30',
        holdings: [
          { symbol: 'AAPL', name: 'Apple', weightBps: 500 },
          { symbol: 'NVDA', name: 'NVIDIA', weightBps: 700 },
          { symbol: 'JPM', name: 'JPMorgan', weightBps: 300 }
        ]
      }
    ])

    // Overlap = min(800, 500) + min(600, 700) = 500 + 600 = 1100 bps
    expect(matrix.matrixBps['F1']['F2']).toBe(1100)
    expect(matrix.matrixBps['F2']['F1']).toBe(1100)
    expect(matrix.pairs).toHaveLength(1)
    expect(matrix.pairs[0].overlapBps).toBe(1100)
    expect(matrix.pairs[0].sharedStocks.map((s) => s.symbol)).toEqual(['NVDA', 'AAPL'])
    expect(matrix.pairs[0].coverageNoticeBps).toBe(1500)

    expect(CURATED_PUBLIC_FUND_CATALOG.length).toBeGreaterThanOrEqual(18)
    const aiFunds = findFundsByTheme('ai_tech')
    expect(aiFunds.length).toBeGreaterThanOrEqual(5)
    const nvdaFunds = findFundsByCompany('NVDA')
    expect(nvdaFunds.length).toBeGreaterThanOrEqual(5)
    expect(nvdaFunds[0].matchedHolding.weightBps).toBeGreaterThanOrEqual(
      nvdaFunds[1].matchedHolding.weightBps
    )
  })

  it('4. Index drawdown from peak, global market session statuses, and heatmap tiles', () => {
    expect(computeDrawdownFromPeakBps(80, 100)).toBe(-2000)
    expect(computeDrawdownFromPeakBps(105, 100)).toBe(0)
    expect(computeDrawdownFromPeakBps(100, 0)).toBe(0)

    // Wednesday 2026-12-16 02:00 UTC -> 10:00 BJT (CN/HK open), 11:00 JST/KST (JP/KR open), 21:00 EST (US closed)
    const weekdaySessions = getMarketSessionStatuses(new Date('2026-12-16T02:00:00Z'))
    expect(weekdaySessions.map((s) => s.region)).toEqual(['CN', 'HK', 'US', 'JP', 'KR'])
    const byRegion = new Map(weekdaySessions.map((s) => [s.region, s]))
    expect(byRegion.get('CN')?.phase).toBe('open')
    expect(byRegion.get('HK')?.phase).toBe('open')
    expect(byRegion.get('JP')?.phase).toBe('open')
    expect(byRegion.get('KR')?.phase).toBe('open')
    expect(byRegion.get('US')?.phase).toBe('closed')

    const weekendSessions = getMarketSessionStatuses(new Date('2026-12-19T12:00:00Z'))
    expect(weekendSessions.every((s) => s.phase === 'weekend')).toBe(true)

    const built = buildHeatmapTiles([
      {
        symbol: 'NVDA',
        name: 'NVIDIA',
        scope: 'direct',
        marketValueMinor: 600_000,
        dailyChangeBps: 340,
        cumulativeReturnBps: 4200
      },
      {
        symbol: 'AAPL',
        name: 'Apple',
        scope: 'direct',
        marketValueMinor: 400_000,
        dailyChangeBps: -150,
        cumulativeReturnBps: 1800
      }
    ])
    expect(built[0].weightBps).toBe(6000)
    expect(built[0].intensityLevel).toBe(3)
    expect(built[1].weightBps).toBe(4000)
    expect(built[1].intensityLevel).toBe(-2)
  })

  it('5. DCA historical backtest computes exact totals, XIRR, and max drawdown', () => {
    const customRes = runDcaBacktest({
      initialLumpSumMinor: 100_000,
      periodicAmountMinor: 100_000,
      frequency: 'monthly',
      years: 1,
      priceSeries: [
        { date: '2025-01-01', price: 100 },
        { date: '2025-07-01', price: 50 },
        { date: '2026-01-01', price: 100 }
      ]
    })

    // Jan: 100k lump + 100k periodic @100 = 2000 shares-minor (200k invested)
    // Jul: 100k periodic @50 = +2000 shares-minor (300k invested, value = 4000*50 = 200k -> multiple 0.6667 -> -3333bps dd)
    // Jan next: 100k periodic @100 = +1000 shares-minor (400k invested, ending value = 5000*100 = 500k)
    expect(customRes.isHistoricalSample).toBe(false)
    expect(customRes.totalInvestedMinor).toBe(400_000)
    expect(customRes.endingValueMinor).toBe(500_000)
    expect(customRes.totalProfitMinor).toBe(100_000)
    expect(customRes.simpleReturnBps).toBe(2500)
    expect(customRes.installmentCount).toBe(3)
    expect(customRes.maxDrawdownBps).toBe(-3333)
    expect(customRes.xirrAnnualizedBps).toBeGreaterThan(2500)
    expect(customRes.curvePoints).toHaveLength(3)

    const sampleRes = runDcaBacktest({
      initialLumpSumMinor: 1_000_000,
      periodicAmountMinor: 200_000,
      frequency: 'monthly',
      years: 5,
      presetId: 'nasdaq100'
    })
    expect(sampleRes.isHistoricalSample).toBe(true)
    expect(sampleRes.installmentCount).toBeGreaterThanOrEqual(55)
    expect(sampleRes.totalInvestedMinor).toBeGreaterThan(10_000_000)
    expect(sampleRes.endingValueMinor).toBeGreaterThan(sampleRes.totalInvestedMinor)
    expect(sampleRes.maxDrawdownBps).toBeLessThan(0)
  })

  it('6. RFC 5545 .ics export format and Related-to-Me portfolio matching', () => {
    const events = [
      {
        id: 'ev-nvda-q3',
        title: 'NVIDIA Q3 Earnings; Call, Live',
        date: '2026-11-20',
        startTimeUtc: '21:00',
        endTimeUtc: '22:00',
        kind: 'earnings' as const,
        symbol: 'NVDA',
        description: 'Line 1\nLine 2, watch AI guidance; margins'
      },
      {
        id: 'ev-aapl-div',
        title: 'Apple Ex-Dividend Date',
        date: '2026-11-25',
        kind: 'ex_dividend' as const,
        symbol: 'AAPL'
      },
      {
        id: 'ev-fomc',
        title: 'FOMC Rate Decision',
        date: '2026-12-18',
        kind: 'macro' as const
      }
    ]

    const matched = matchCalendarEventsToPortfolio(
      events,
      ['AAPL.US'],
      [
        {
          fundCode: '270042',
          fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
          disclosureDate: '2026-09-30',
          holdings: [
            { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 810 },
            { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 890 }
          ]
        }
      ]
    )

    expect(matched[0].isRelated).toBe(true)
    expect(matched[0].isDirectMatch).toBe(false)
    expect(matched[0].matchedViaFunds[0].fundCode).toBe('270042')

    expect(matched[1].isRelated).toBe(true)
    expect(matched[1].isDirectMatch).toBe(true)
    expect(matched[1].matchedViaFunds[0].fundCode).toBe('270042')

    expect(matched[2].isRelated).toBe(false)

    const ics = exportCalendarEventsToIcs(events, { dtStampUtc: '20261216T000000Z' })
    expect(ics).toContain('BEGIN:VCALENDAR\r\n')
    expect(ics).toContain('VERSION:2.0\r\n')
    expect(ics).toContain('PRODID:-//Gildstep//Market Calendar//EN\r\n')
    expect(ics).toContain('BEGIN:VEVENT\r\n')
    expect(ics).toContain('DTSTART:20261120T210000Z\r\n')
    expect(ics).toContain('DTSTART;VALUE=DATE:20261125\r\n')
    expect(ics).toContain('DTEND;VALUE=DATE:20261126\r\n')
    expect(ics).toContain('SUMMARY:[NVDA] NVIDIA Q3 Earnings\\; Call\\, Live\r\n')
    expect(ics).toContain('Line 1\\nLine 2\\, watch AI guidance\\; margins')
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })
})

describe('Wave C React Panels SSR & Privacy Canary 8362517 Zero-Leak Verification', () => {
  beforeEach(() => {
    resetStore(false)
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  it('7. QdiiReferenceBanner renders multi-session badges, deviation review, and masks canary 8362517', () => {
    const estimate = buildQdiiReferenceEstimate({
      fundCode: '270042',
      fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
      session: 'overnight',
      prevOfficialNavScaled: 4_000_000,
      constituents: [{ weightBps: 10_000, changeBps: 100 }],
      disclosureDate: '2026-09-30',
      asOfBeijingTime: '2026-12-16 09:00 BJT',
      officialNavStatus: 'pending'
    })
    estimate.estimatedHoldingPnlMinor = PRIVACY_CANARY_NUM

    const deviations = [
      {
        fundCode: '270042',
        tradeDate: '2026-12-15',
        session: 'close_estimate' as const,
        estimatedChangeBps: 115,
        officialChangeBps: 100
      }
    ]

    const unmasked = renderToStaticMarkup(
      React.createElement(QdiiReferenceBanner, {
        estimates: [estimate],
        deviations,
        enabled: true,
        privacyBlur: false,
        onToggleEnabled: () => {},
        currency: 'CNY',
        defaultDeviationOpen: true
      })
    )
    expect(unmasked).toContain('data-testid="qdii-reference-banner"')
    expect(unmasked).toContain('data-testid="qdii-ledger-isolation-disclaimer"')
    expect(unmasked).toContain('data-testid="qdii-deviation-table-wrap"')
    expect(unmasked).toContain(PRIVACY_CANARY_FORMATTED)

    resetStore(true)
    const masked = renderToStaticMarkup(
      React.createElement(QdiiReferenceBanner, {
        estimates: [estimate],
        deviations,
        enabled: true,
        privacyBlur: true,
        onToggleEnabled: () => {},
        currency: 'CNY',
        defaultDeviationOpen: true
      })
    )
    assertZeroCanaryLeak(masked, 'QdiiReferenceBanner')
  })

  it('8. QdiiQuotaBoardPanel renders category tabs, status pills, alert button, and masks canary 8362517', () => {
    const items = [
      {
        ...CURATED_QDII_QUOTA_CATALOG[0],
        status: 'limited' as const,
        isLive: true,
        dailyLimitMinor: PRIVACY_CANARY_NUM
      },
      CURATED_QDII_QUOTA_CATALOG[4]
    ]

    const unmasked = renderToStaticMarkup(
      React.createElement(QdiiQuotaBoardPanel, {
        items,
        heldFundCodes: ['270042'],
        alertFundCodes: ['270042'],
        loading: false,
        privacyBlur: false,
        onRefresh: () => {},
        onToggleQuotaAlert: () => {}
      })
    )
    expect(unmasked).toContain('data-testid="qdii-quota-board-panel"')
    expect(unmasked).toContain('data-testid="qdii-quota-cat-my_holdings"')
    expect(unmasked).toContain('data-testid="qdii-quota-alert-btn-270042"')
    expect(unmasked).toContain(PRIVACY_CANARY_FORMATTED)

    resetStore(true)
    const masked = renderToStaticMarkup(
      React.createElement(QdiiQuotaBoardPanel, {
        items,
        heldFundCodes: ['270042'],
        alertFundCodes: ['270042'],
        loading: false,
        privacyBlur: true,
        onRefresh: () => {},
        onToggleQuotaAlert: () => {}
      })
    )
    assertZeroCanaryLeak(masked, 'QdiiQuotaBoardPanel')
  })

  it('9. FundOverlapAndDiscoveryPanel renders all 3 sub-tabs and masks canary 8362517', () => {
    const funds = [
      {
        fundCode: '270042',
        fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
        disclosureDate: '2026-09-30',
        holdingValueMinor: PRIVACY_CANARY_NUM,
        currency: 'CNY' as const,
        holdings: CURATED_PUBLIC_FUND_CATALOG[0].holdings,
        previousHoldings: CURATED_PUBLIC_FUND_CATALOG[0].holdings.slice(1)
      },
      {
        fundCode: '050025',
        fundName: 'Bosera S&P 500 ETF Feeder (QDII) A',
        disclosureDate: '2026-09-30',
        holdings: CURATED_PUBLIC_FUND_CATALOG[1].holdings
      }
    ]

    const discHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds,
        privacyBlur: false,
        initialTab: 'disclosures'
      })
    )
    expect(discHtml).toContain('data-testid="fund-disclosures-view"')
    expect(discHtml).toContain(PRIVACY_CANARY_FORMATTED)

    resetStore(true)
    const maskedDiscHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds,
        privacyBlur: true,
        initialTab: 'disclosures'
      })
    )
    assertZeroCanaryLeak(maskedDiscHtml, 'FundOverlapAndDiscoveryPanel')

    const overlapHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds,
        privacyBlur: true,
        initialTab: 'overlap'
      })
    )
    expect(overlapHtml).toContain('data-testid="fund-overlap-matrix-view"')
    expect(overlapHtml).toContain('data-testid="overlap-cell-270042-050025"')

    const discoveryHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds,
        privacyBlur: true,
        initialTab: 'discovery'
      })
    )
    expect(discoveryHtml).toContain('data-testid="fund-discovery-view"')
    expect(discoveryHtml).toContain('data-testid="discovery-company-search"')
  })

  it('10. PortfolioHeatmapPanel renders index drawdown strip, sessions, tiles, and masks canary 8362517', () => {
    const tiles = buildHeatmapTiles([
      {
        symbol: 'NVDA',
        name: 'NVIDIA Corp.',
        scope: 'direct',
        marketValueMinor: PRIVACY_CANARY_NUM,
        dailyChangeBps: 265,
        cumulativeReturnBps: 4520
      }
    ])
    const sessions = getMarketSessionStatuses(new Date('2026-12-16T02:00:00Z'))
    const indices = [
      {
        symbol: 'NDX',
        name: 'Nasdaq 100',
        priceLabel: '21,420.50',
        dailyChangeBps: 120,
        drawdownFromPeakBps: -450
      }
    ]

    const unmasked = renderToStaticMarkup(
      React.createElement(PortfolioHeatmapPanel, {
        tiles,
        sectorTiles: [],
        indices,
        marketSessions: sessions,
        privacyBlur: false
      })
    )
    expect(unmasked).toContain('data-testid="portfolio-heatmap-panel"')
    expect(unmasked).toContain('data-testid="index-drawdown-strip"')
    expect(unmasked).toContain('data-testid="heatmap-tile-NVDA"')
    expect(unmasked).toContain(PRIVACY_CANARY_FORMATTED)

    resetStore(true)
    const masked = renderToStaticMarkup(
      React.createElement(PortfolioHeatmapPanel, {
        tiles,
        sectorTiles: [],
        indices,
        marketSessions: sessions,
        privacyBlur: true
      })
    )
    assertZeroCanaryLeak(masked, 'PortfolioHeatmapPanel')
  })

  it('11. DcaBacktestPanel renders form, KPI strip, SVG curve on real bars, and masks canary 8362517 in KPIs, inputs & SVG', () => {
    const sampleRealSeries = {
      ok: true,
      symbol: '000300.SS',
      benchmarkCurrency: 'CNY' as const,
      baseCurrency: 'CNY' as const,
      source: 'yahoo_v8',
      dataQuality: 'CONFIRMED' as const,
      bars: [
        { date: '2025-01-02', close: 3800 },
        { date: '2025-06-02', close: 4020 },
        { date: '2025-12-01', close: 4310 }
      ]
    }
    const unmasked = renderToStaticMarkup(
      React.createElement(DcaBacktestPanel, {
        privacyBlur: false,
        baseCurrency: 'CNY',
        initialLumpSumMinor: PRIVACY_CANARY_NUM,
        initialPeriodicMinor: 0,
        initialSeries: sampleRealSeries
      })
    )
    expect(unmasked).toContain('data-testid="dca-backtest-panel"')
    expect(unmasked).toContain('data-testid="dca-kpi-strip"')
    expect(unmasked).toContain('data-testid="dca-curve-svg"')
    expect(unmasked).toContain(PRIVACY_CANARY_FORMATTED)

    resetStore(true)
    const masked = renderToStaticMarkup(
      React.createElement(DcaBacktestPanel, {
        privacyBlur: true,
        baseCurrency: 'CNY',
        initialLumpSumMinor: PRIVACY_CANARY_NUM,
        initialPeriodicMinor: 0,
        initialSeries: sampleRealSeries
      })
    )
    assertZeroCanaryLeak(masked, 'DcaBacktestPanel')
  })

  it('12. MarketCalendarRelatedPanel renders Related-to-Me chips and Export .ics action', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarketCalendarRelatedPanel, {
        events: [
          {
            id: 'ev-nvda',
            title: 'NVIDIA Earnings Release',
            date: '2026-11-20',
            kind: 'earnings',
            symbol: 'NVDA'
          },
          {
            id: 'ev-macro',
            title: 'Global PMI Print',
            date: '2026-11-21',
            kind: 'macro'
          }
        ],
        directSymbols: ['NVDA'],
        fundDisclosures: [
          {
            fundCode: '270042',
            fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
            holdings: [{ symbol: 'NVDA', weightBps: 810 }]
          }
        ],
        initialRelatedOnly: true
      })
    )
    expect(html).toContain('data-testid="market-calendar-related-panel"')
    expect(html).toContain('data-testid="calendar-related-toggle"')
    expect(html).toContain('data-testid="calendar-export-ics-btn"')
    expect(html).toContain('data-testid="calendar-event-row-ev-nvda"')
    expect(html).not.toContain('data-testid="calendar-event-row-ev-macro"')
    expect(html).toContain('Direct')
    expect(html).toContain('Via Fund: GF Nasdaq-100 ETF Feeder (QDII) A')
  })

  it('13. BatchOcrReconcileModal renders diff rows and masks canary 8362517 across inputs & current qty', () => {
    const props = {
      open: true,
      onClose: () => {},
      accounts: [{ id: 'acc-1', name: 'Main Brokerage', currency: 'CNY' as const }],
      existingPositions: [
        { accountId: 'acc-1', symbol: 'AAPL', quantity: 83625.17, avgCost: 190 },
        { accountId: 'acc-1', symbol: 'MSFT', quantity: 100, avgCost: 410 }
      ],
      onPickScreenshots: () => [],
      onCommitBatch: () => {},
      initialExtractedRows: [
        { id: 'r1', symbol: 'AAPL', quantity: 83625.17, avgCost: 83625.17 },
        { id: 'r2', symbol: 'MSFT', quantity: 120, avgCost: 415 },
        { id: 'r3', symbol: 'NVDA', quantity: 50, avgCost: 135 }
      ]
    }

    const unmasked = renderToStaticMarkup(
      React.createElement(BatchOcrReconcileModal, { ...props, privacyBlur: false })
    )
    expect(unmasked).toContain('data-testid="batch-ocr-reconcile-modal"')
    expect(unmasked).toContain('data-testid="batch-ocr-row-r1"')
    expect(unmasked).toContain('data-testid="batch-ocr-row-r2"')
    expect(unmasked).toContain('data-testid="batch-ocr-row-r3"')
    expect(unmasked).toContain(PRIVACY_CANARY_DECIMAL)

    resetStore(true)
    const masked = renderToStaticMarkup(
      React.createElement(BatchOcrReconcileModal, { ...props, privacyBlur: true })
    )
    expect(masked).toContain('data-testid="batch-ocr-privacy-banner"')
    assertZeroCanaryLeak(masked, 'BatchOcrReconcileModal')
  })
})

describe('Wave C Static Redline & Zero-Han i18n Audit', () => {
  const desktopRoot = resolve(__dirname, '../..')
  const rendererFiles = [
    'src/renderer/components/wavec/QdiiReferenceBanner.tsx',
    'src/renderer/components/wavec/QdiiQuotaBoardPanel.tsx',
    'src/renderer/components/wavec/FundOverlapAndDiscoveryPanel.tsx',
    'src/renderer/components/wavec/PortfolioHeatmapPanel.tsx',
    'src/renderer/components/wavec/DcaBacktestPanel.tsx',
    'src/renderer/components/wavec/MarketCalendarRelatedPanel.tsx',
    'src/renderer/components/wavec/BatchOcrReconcileModal.tsx'
  ]
  const allSourceFiles = [
    'src/main/services/quotes/wavecPublicMarketService.ts',
    ...rendererFiles
  ]

  const forbiddenTerms = [
    ['wealth', 'folio'].join(''),
    ['ghost', 'folio'].join(''),
    ['actual ', 'budget'].join(''),
    ['portfolio ', 'performance'].join(''),
    ['with', 'lees'].join(''),
    ['heng', 'folio'].join(''),
    ['as', 'tra'].join(''),
    ['co', 'dex'].join(''),
    ['clau', 'de'].join(''),
    ['gpt', '-6'].join(''),
    ['ne', 'on'].join(''),
    ['fund', 'gz.1234567.com.cn'].join('')
  ]

  it('14. ZERO hardcoded Han characters anywhere in created renderer TSX files', () => {
    for (const relPath of rendererFiles) {
      const content = readFileSync(resolve(desktopRoot, relPath), 'utf8')
      expect(content, `${relPath} contains Han characters`).not.toMatch(HAN_RE)
      expect(content, `${relPath} uses v1 namespace`).toContain("useTranslation('v1')")
    }
  })

  it('15. ZERO forbidden names, legacy identifiers, internal codenames, fundgz URL, or Emoji UI icons', () => {
    for (const relPath of allSourceFiles) {
      const content = readFileSync(resolve(desktopRoot, relPath), 'utf8')
      const lower = content.toLowerCase()
      for (const term of forbiddenTerms) {
        expect(lower, `${relPath} contains forbidden term "${term}"`).not.toContain(term)
      }
      expect(content, `${relPath} contains Emoji icon`).not.toMatch(EMOJI_RE)
    }
  })
})
