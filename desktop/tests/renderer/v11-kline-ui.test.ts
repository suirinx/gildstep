import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AssetReviewTradeMarker,
  DecisionSignalRecord,
  DecisionSignalStatsResult,
  InstrumentDossierData,
  MarketCacheStatus,
  MarketRegimeSnapshot,
  OhlcvWithIndicatorsResult,
  ResearchMemoryRecord,
  TechnicalIndicatorSeriesPoint
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { INITIAL_SECURITY_STATUS, useAppStore } from '../../src/renderer/stores/useAppStore'
import { KlineOverlayChart } from '../../src/renderer/components/dossier/KlineOverlayChart'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { TodayFocusPanel } from '../../src/renderer/components/overview/TodayFocusPanel'
import { DataCapabilityCenterSection } from '../../src/renderer/components/settings/DataCapabilityCenterSection'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'

function makeSampleOhlcv(): OhlcvWithIndicatorsResult {
  const series: TechnicalIndicatorSeriesPoint[] = []
  for (let i = 0; i < 65; i++) {
    const day = String((i % 28) + 1).padStart(2, '0')
    const month = String(10 + Math.floor(i / 28)).padStart(2, '0')
    const barDate = `2026-${month}-${day}`
    const base = 100 + i * 0.6
    const open = Number(base.toFixed(2))
    const close = Number((base + (i % 3 === 0 ? -0.9 : 1.1)).toFixed(2))
    const high = Number((Math.max(open, close) + 1.4).toFixed(2))
    const low = Number((Math.min(open, close) - 1.2).toFixed(2))
    series.push({
      barDate,
      open,
      high,
      low,
      close,
      volume: 1_200_000 + i * 15_000,
      ma5: i >= 4 ? Number((base - 0.5).toFixed(2)) : null,
      ma10: i >= 9 ? Number((base - 1.2).toFixed(2)) : null,
      ma20: i >= 19 ? Number((base - 2.5).toFixed(2)) : null,
      ma60: i >= 59 ? Number((base - 5.0).toFixed(2)) : null,
      rsi14: i >= 14 ? 56.4 : null,
      macdDif: i >= 26 ? 0.85 : null,
      macdDea: i >= 26 ? 0.62 : null,
      macdHist: i >= 26 ? 0.46 : null,
      bollUpper: i >= 19 ? Number((base + 6).toFixed(2)) : null,
      bollMid: i >= 19 ? Number((base - 2.5).toFixed(2)) : null,
      bollLower: i >= 19 ? Number((base - 11).toFixed(2)) : null,
      atr14: i >= 14 ? 2.15 : null
    })
  }

  return {
    symbol: 'AAPL',
    market: 'US',
    currency: 'USD',
    adjMode: 'qfq',
    bars: series.map((pt) => ({
      market: 'US',
      symbol: 'AAPL',
      adjMode: 'qfq',
      barDate: pt.barDate,
      openScaled: toScaledPrice(pt.open),
      highScaled: toScaledPrice(pt.high),
      lowScaled: toScaledPrice(pt.low),
      closeScaled: toScaledPrice(pt.close),
      adjCloseScaled: toScaledPrice(pt.close),
      volume: pt.volume,
      turnoverMinor: null,
      currency: 'USD',
      source: 'yahoo_v8',
      fetchedAt: '2026-12-12T08:00:00.000Z'
    })),
    series,
    snapshot: {
      symbol: 'AAPL',
      market: 'US',
      adjMode: 'qfq',
      barCount: series.length,
      asOfDate: series[series.length - 1].barDate,
      latestClose: series[series.length - 1].close,
      ma5: 137.9,
      ma10: 137.2,
      ma20: 135.9,
      ma60: 133.4,
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 1.45,
      biasMa20Pct: 3.12,
      overextendedAboveMa5: false,
      rsi14: 56.4,
      rsiZone: 'neutral',
      macdDif: 0.85,
      macdDea: 0.62,
      macdHist: 0.46,
      macdCross: 'golden_cross',
      bollUpper: 144.4,
      bollMid: 135.9,
      bollLower: 127.4,
      bollPositionPct: 68.2,
      atr14: 2.15,
      atrPct: 1.54,
      volumeRatio5d: 1.28,
      volumeRatio20d: 1.12,
      support60d: 102.5,
      resistance60d: 142.8,
      high180d: 148.0,
      low180d: 98.5,
      drawdownFrom180dHighPct: -5.85,
      buyZoneSignal: 'trend_pullback'
    },
    lastSyncedAt: '2026-12-12T08:00:00.000Z',
    source: 'yahoo_v8'
  }
}

function makeSignalWithCanary(barDate: string): DecisionSignalRecord {
  const pending = (horizon: '3d' | '7d' | '30d' | '60d', targetDate: string) => ({
    horizon,
    targetDate,
    observedDate: null,
    observedPriceScaled: null,
    returnBps: null,
    verdict: 'pending' as const,
    evaluatedAt: null
  })
  return {
    id: 'sig-v11-1',
    reportId: 'rep-v11-1',
    assetId: 'asset-aapl',
    symbol: 'AAPL',
    name: 'Apple Inc.',
    market: 'US',
    currency: 'USD',
    priceUnit: 'share',
    strategyLens: 'trend_anti_chase',
    rawScore: 78,
    adjustedScore: 78,
    rawAction: 'buy',
    finalAction: 'buy',
    guardrailApplied: false,
    guardrailReason: null,
    confidence: 'high',
    thesis: 'Pullback above MA20 with improving volume ratio',
    invalidationCondition: 'Close below 60D support',
    status: 'active',
    statusReason: null,
    supersededBySignalId: null,
    entryDate: barDate,
    entryPriceScaled: toScaledPrice(136.5),
    targetPriceScaled: toScaledPrice(8362517),
    stopLossPriceScaled: toScaledPrice(8362517 / 2),
    expiresAtDate: '2027-01-31',
    outcomes: {
      '3d': pending('3d', '2026-12-15'),
      '7d': pending('7d', '2026-12-19'),
      '30d': pending('30d', '2027-01-11'),
      '60d': pending('60d', '2027-02-10')
    },
    createdAt: '2026-12-12T08:00:00.000Z',
    updatedAt: '2026-12-12T08:00:00.000Z'
  }
}

const originalStoreInitial = { ...useAppStore.getInitialState() }

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

describe('v0.11 K-Line Overlay, Research Memory, Regime, Cache DB & Resumable Batch UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      security: INITIAL_SECURITY_STATUS,
      instrumentOhlcv: null,
      instrumentMemory: [],
      marketRegime: null,
      marketCacheStatus: null,
      resumableAgentBatch: null,
      assetReviewAssetId: null,
      assetReviewData: null,
      instrumentDossierRequest: null,
      instrumentDossierData: null,
      benchmarkPulse: [],
      decisionSignals: []
    })
  })

  it('KlineOverlayChart renders empty state when uncached, SVG candlesticks + MA paths + indicators when populated, and masks 8362517 under Privacy Blur', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: null,
        loading: false,
        syncing: false,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(emptyHtml).toContain('data-testid="kline-empty-state"')
    expect(emptyHtml).toContain('data-testid="kline-sync-btn"')

    const ohlcv = makeSampleOhlcv()
    const buyDate = ohlcv.series[ohlcv.series.length - 4].barDate
    const sellDate = ohlcv.series[ohlcv.series.length - 2].barDate
    const divDate = ohlcv.series[ohlcv.series.length - 1].barDate
    const tradeMarkers: AssetReviewTradeMarker[] = [
      {
        eventId: 'evt-buy-1',
        eventDate: buyDate,
        eventType: 'BUY',
        quantityScaled: toScaledQty(8362517),
        unitPriceScaled: toScaledPrice(135.2),
        amountMinor: toMinorUnits(8362517, 'USD'),
        currency: 'USD',
        journal: null
      },
      {
        eventId: 'evt-sell-1',
        eventDate: sellDate,
        eventType: 'SELL',
        quantityScaled: toScaledQty(50),
        unitPriceScaled: toScaledPrice(139.0),
        amountMinor: toMinorUnits(6950, 'USD'),
        currency: 'USD',
        journal: null
      },
      {
        eventId: 'evt-div-1',
        eventDate: divDate,
        eventType: 'DIVIDEND',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: null,
        amountMinor: toMinorUnits(250, 'USD'),
        currency: 'USD',
        journal: null
      }
    ]
    const signals = [makeSignalWithCanary(sellDate)]

    // Unmasked renders candlesticks, all 4 MA paths, indicators, and AI/trade figures
    applyStoreState({ security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false } })
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        tradeMarkers,
        signals,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(unmaskedHtml).toContain('viewBox="0 0 860 320"')
    expect(unmaskedHtml).toContain('data-kline-candles="true"')
    expect(unmaskedHtml).toContain('data-kline-ma="ma5"')
    expect(unmaskedHtml).toContain('data-kline-ma="ma10"')
    expect(unmaskedHtml).toContain('data-kline-ma="ma20"')
    expect(unmaskedHtml).toContain('data-kline-ma="ma60"')
    expect(unmaskedHtml).toContain('var(--chart-primary)')
    expect(unmaskedHtml).toContain('var(--chart-series-2)')
    expect(unmaskedHtml).toContain('var(--chart-series-3)')
    expect(unmaskedHtml).toContain('var(--chart-series-4)')
    expect(unmaskedHtml).toContain('data-kline-level="entry"')
    expect(unmaskedHtml).toContain('data-kline-level="target"')
    expect(unmaskedHtml).toContain('data-kline-level="stop"')
    expect(unmaskedHtml).toContain('data-kline-trade="BUY"')
    expect(unmaskedHtml).toContain('data-kline-trade="SELL"')
    expect(unmaskedHtml).toContain('data-kline-trade="DIVIDEND"')
    expect(unmaskedHtml).toContain('data-testid="kline-indicators-grid"')
    expect(unmaskedHtml).toContain('56.4')
    expect(unmaskedHtml).toContain('8,362,517')
    expect(unmaskedHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Privacy Blur ON: zero leakage of synthetic canary 8362517 in SVG labels, tooltips, or readout badges
    applyStoreState({ security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true } })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        tradeMarkers,
        signals,
        privacyBlur: true,
        onSync: () => {}
      })
    )
    expect(maskedHtml).toContain('viewBox="0 0 860 320"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
  })

  it('AssetReviewDrawer exposes data-dossier-tab="kline" and renders research memory entries with Privacy Blur masking', () => {
    const dossierData: InstrumentDossierData = {
      symbol: 'AAPL',
      name: 'Apple Inc.',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      assetId: 'asset-aapl',
      instrumentId: 'inst-aapl',
      watchlistItem: null,
      positionSummary: null,
      assetReview: null,
      signals: [],
      reports: [],
      latestReportDiff: null,
      multiLensConsensus: {
        symbol: 'AAPL',
        market: 'US',
        lensCount: 0,
        consensusState: 'none',
        buyCount: 0,
        watchCount: 0,
        sellCount: 0,
        avgScore: null,
        minScore: null,
        maxScore: null,
        scoreSpread: null,
        signals: []
      },
      matchedIntelItems: []
    }

    const memoryEntries: ResearchMemoryRecord[] = [
      {
        id: 'mem-1',
        symbol: 'AAPL',
        market: 'US',
        strategyLens: 'quality_growth',
        reportId: 'rep-1',
        signalId: 'sig-1',
        asOfDate: '2026-11-10',
        action: 'buy',
        adjustedScore: 82,
        thesisSummary: 'SECRET-MEMORY-THESIS-8362517 services expansion and buybacks',
        invalidationCondition: 'SECRET-INVALIDATION-8362517 gross margin drops below 40%',
        keyRisks: ['Supply chain'],
        keyCatalysts: ['Services growth'],
        technicalRegime: 'bullish_aligned',
        outcome30dVerdict: 'hit',
        outcome30dReturnBps: 425,
        createdAt: '2026-11-10T09:00:00.000Z'
      }
    ]

    // Unmasked shows K-Line tab and research memory text + 30d outcome
    applyStoreState({
      instrumentDossierRequest: { assetId: 'asset-aapl', symbol: 'AAPL', market: 'US' },
      instrumentDossierData: dossierData,
      instrumentMemory: memoryEntries,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const unmaskedHtml = renderToStaticMarkup(React.createElement(AssetReviewDrawer))
    expect(unmaskedHtml).toContain('data-dossier-tab="kline"')
    expect(unmaskedHtml).toContain('data-testid="dossier-research-memory"')
    expect(unmaskedHtml).toContain('data-memory-id="mem-1"')
    expect(unmaskedHtml).toContain('SECRET-MEMORY-THESIS-8362517')
    expect(unmaskedHtml).toContain('SECRET-INVALIDATION-8362517')
    expect(unmaskedHtml).toContain('+4.25%')

    // Privacy Blur ON masks sensitive thesis and invalidation text completely
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(React.createElement(AssetReviewDrawer))
    expect(maskedHtml).toContain('data-dossier-tab="kline"')
    expect(maskedHtml).toContain('data-testid="dossier-research-memory"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('SECRET-MEMORY-THESIS')
    expect(maskedHtml).not.toContain('SECRET-INVALIDATION')
    expect(maskedHtml).not.toContain('8362517')
  })

  it('TodayFocusPanel renders deterministic Macro Regime badge for populated and insufficient states', () => {
    // Insufficient fallback when marketRegime is null
    applyStoreState({ marketRegime: null })
    const emptyHtml = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(emptyHtml).toContain('data-testid="macro-regime-badge"')
    expect(emptyHtml).toContain('data-market-regime="insufficient"')

    // Populated risk_on snapshot
    const regime: MarketRegimeSnapshot = {
      asOfDate: '2026-12-12',
      regime: 'risk_on',
      advancingCount: 5,
      decliningCount: 1,
      totalIndices: 6,
      breadthPct: 83.3,
      indices: []
    }
    applyStoreState({ marketRegime: regime })
    const riskOnHtml = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(riskOnHtml).toContain('data-testid="macro-regime-badge"')
    expect(riskOnHtml).toContain('data-market-regime="risk_on"')
    expect(riskOnHtml).toContain('83%')
  })

  it('DataCapabilityCenterSection renders Independent Market Cache DB card and Rebuild Cache button', () => {
    const cacheStatus: MarketCacheStatus = {
      healthy: true,
      schemaVersion: 1,
      symbolCount: 12,
      totalBars: 2160,
      calendarDaysCount: 365,
      cacheSizeBytes: 524_288,
      walSizeBytes: 0,
      latestSyncedAt: '2026-12-12T08:00:00.000Z',
      rebuiltAt: null,
      symbols: []
    }
    applyStoreState({ marketCacheStatus: cacheStatus })
    const html = renderToStaticMarkup(React.createElement(DataCapabilityCenterSection))
    expect(html).toContain('data-testid="market-cache-card"')
    expect(html).toContain('data-testid="rebuild-market-cache-btn"')
    expect(html).toContain('12')
    expect(html).toContain('2160')
    expect(html).toContain('512.0 KB')
    expect(html).toContain('market-cache.db')
  })

  it('AgentDecisionWorkbench renders Resumable Batch amber banner and 60D auditable stats metrics', () => {
    const emptyBucket = (key: string) => ({
      key,
      totalSignals: 0,
      evaluatedCount: 0,
      hitCount: 0,
      missCount: 0,
      neutralCount: 0,
      pendingCount: 0,
      hitRateBps: null,
      avgReturnBps: null
    })
    const stats: DecisionSignalStatsResult = {
      totalSignals: 6,
      activeCount: 4,
      byHorizon: {
        '3d': {
          ...emptyBucket('3d'),
          totalSignals: 6,
          evaluatedCount: 6,
          hitCount: 4,
          hitRateBps: 6667,
          avgReturnBps: 185,
          avgExcessReturnBps: 95,
          avgMfeBps: 420,
          avgMaeBps: -130,
          sampleSufficient: false
        },
        '7d': emptyBucket('7d'),
        '30d': emptyBucket('30d'),
        '60d': {
          ...emptyBucket('60d'),
          totalSignals: 6,
          evaluatedCount: 5,
          hitCount: 4,
          hitRateBps: 8000,
          avgReturnBps: 640,
          avgExcessReturnBps: 215,
          avgMfeBps: 910,
          avgMaeBps: -240,
          sampleSufficient: false
        }
      },
      byAction: {
        strong_buy: emptyBucket('strong_buy'),
        buy: emptyBucket('buy'),
        watch: emptyBucket('watch'),
        reduce: emptyBucket('reduce'),
        sell: emptyBucket('sell')
      },
      byStrategyLens: {
        rebalance_value: emptyBucket('rebalance_value'),
        quality_growth: emptyBucket('quality_growth'),
        trend_anti_chase: emptyBucket('trend_anti_chase'),
        crisis_hedge: emptyBucket('crisis_hedge'),
        dividend_cashflow: emptyBucket('dividend_cashflow')
      }
    }

    applyStoreState({
      resumableAgentBatch: {
        remainingSymbols: ['NVDA', 'MSFT', 'GOOGL'],
        completedSymbols: 5,
        totalSymbols: 8,
        provider: 'agy',
        strategyLens: 'quality_growth',
        scope: 'investment',
        groupScopeKey: 'ALL',
        includeAmounts: false,
        privacyRatioOnly: true
      }
    })

    const html = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [],
        signalsOverride: [],
        statsOverride: stats,
        configLoadedOverride: true
      })
    )

    expect(html).toContain('data-testid="agent-resumable-batch-banner"')
    expect(html).toContain('data-testid="agent-resume-batch-btn"')
    expect(html).toContain('data-testid="agent-discard-batch-btn"')
    expect(html).toContain('5/8')
    expect(html).toContain('3')
    expect(html).toContain('data-stats-bucket="60d"')
    expect(html).toContain('+2.15%')
    expect(html).toContain('+9.10%')
    expect(html).toContain('-2.40%')
    expect(html).not.toMatch(/\{\{[^}]+\}\}/)
  })

  it('renders all v0.11 UI surfaces cleanly in English with zero Han characters or unresolved interpolation slots', () => {
    const han = /\p{Script=Han}/u
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      marketRegime: {
        asOfDate: '2026-12-12',
        regime: 'balanced',
        advancingCount: 3,
        decliningCount: 3,
        totalIndices: 6,
        breadthPct: 50,
        indices: []
      },
      marketCacheStatus: {
        healthy: true,
        schemaVersion: 1,
        symbolCount: 4,
        totalBars: 720,
        calendarDaysCount: 180,
        cacheSizeBytes: 262_144,
        walSizeBytes: 0,
        latestSyncedAt: '2026-12-12T08:00:00.000Z',
        rebuiltAt: null,
        symbols: []
      },
      resumableAgentBatch: {
        remainingSymbols: ['AAPL', 'MSFT'],
        completedSymbols: 3,
        totalSymbols: 5,
        provider: 'agy',
        strategyLens: 'rebalance_value',
        scope: 'investment',
        groupScopeKey: 'ALL',
        includeAmounts: false,
        privacyRatioOnly: true
      }
    })
    setRendererLocale('en')

    const ohlcv = makeSampleOhlcv()
    const klineHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        signals: [makeSignalWithCanary(ohlcv.series[ohlcv.series.length - 1].barDate)],
        privacyBlur: false,
        onSync: () => {}
      })
    )
    const regimeHtml = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    const cacheHtml = renderToStaticMarkup(React.createElement(DataCapabilityCenterSection))
    const workbenchHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [],
        signalsOverride: [],
        statsOverride: null,
        configLoadedOverride: true
      })
    )

    for (const html of [klineHtml, regimeHtml, cacheHtml, workbenchHtml]) {
      expect(html).not.toMatch(han)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }
    expect(regimeHtml).toContain('Macro Regime: Balanced (50%)')
    expect(cacheHtml).toContain('Market Cache DB')
    expect(cacheHtml).toContain('Rebuild Cache')
    expect(workbenchHtml).toContain('Paused watchlist batch (3/5 done · 2 remaining)')
    expect(workbenchHtml).toContain('Resume Remaining (2)')
    expect(workbenchHtml).toContain('Discard Queue')
  })
})
