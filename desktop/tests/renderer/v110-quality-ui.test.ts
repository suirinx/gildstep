import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CapitalFlowSnapshot,
  ChipDistributionResult,
  FundamentalsSnapshotRecord,
  InstrumentDataQualityCard,
  InstrumentDossierData,
  MacroRiskIndicatorsSnapshot,
  OhlcvWithIndicatorsResult,
  ResolvedInstrumentMatch,
  ShortTermSentimentSnapshot,
  TechnicalIndicatorSeriesPoint
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { toScaledPrice } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { TodayFocusPanel } from '../../src/renderer/components/overview/TodayFocusPanel'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { ShortTermTradingView } from '../../src/renderer/views/ShortTermTradingView'

const originalStoreInitial = { ...useAppStore.getInitialState() }

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeDossier(overrides: Partial<InstrumentDossierData> = {}): InstrumentDossierData {
  const symbol = overrides.symbol ?? '600519'
  const market = overrides.market ?? 'CN_A'
  return {
    symbol,
    name: overrides.name ?? 'Kweichow Moutai',
    market,
    currency: overrides.currency ?? (market === 'JP' ? 'JPY' : 'CNY'),
    priceUnit: 'share',
    assetClass: market === 'JP' ? 'equity_global' : 'equity_cn',
    assetId: `asset-${symbol}`,
    instrumentId: `inst-${symbol}`,
    watchlistItem: null,
    positionSummary: null,
    assetReview: null,
    signals: [],
    reports: [],
    latestReportDiff: null,
    multiLensConsensus: {
      symbol,
      market,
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
    matchedIntelItems: [],
    ...overrides
  }
}

function makeFundamentals(
  overrides: Partial<FundamentalsSnapshotRecord> = {}
): FundamentalsSnapshotRecord {
  return {
    symbol: '600519',
    market: 'CN_A',
    name: 'Kweichow Moutai',
    currency: 'CNY',
    peTtm: 18.45,
    peDynamic: 16.8,
    pbRatio: 6.2,
    dividendYieldPct: 3.48,
    roePct: 31.25,
    totalMarketCap: 1_900_000_000_000,
    floatMarketCap: 1_900_000_000_000,
    valuationBand: 'undervalued',
    source: 'eastmoney_push2',
    offlineFallback: false,
    fetchedAt: '2026-12-14T04:00:00.000Z',
    ...overrides
  }
}

function makeDataQualityCard(
  overrides: Partial<InstrumentDataQualityCard> = {}
): InstrumentDataQualityCard {
  return {
    symbol: '600519',
    market: 'CN_A',
    identityKey: 'CN_A:SH:stock:600519',
    quoteStatus: 'fresh',
    quoteAsOf: '2026-12-14',
    ohlcvConfirmedCount: 180,
    ohlcvProvisionalExcluded: 1,
    ohlcvAdjMode: 'qfq',
    ohlcvSplitJumpClean: true,
    fundamentalsCoverage: '5/5',
    fundamentalsStatus: 'fresh',
    capitalFlowStatus: 'available',
    overallConfidence: 'high',
    warnings: [],
    generatedAt: '2026-12-14T04:00:00.000Z',
    ...overrides
  }
}

function makeCapitalFlow(
  overrides: Partial<CapitalFlowSnapshot> = {}
): CapitalFlowSnapshot {
  return {
    symbol: '600519',
    market: 'CN_A',
    asOfDate: '2026-12-14',
    mainNetInflow: 8362517,
    superLargeNetInflow: -8362517,
    largeNetInflow: 16725034,
    mainNetInflowPct: 12.45,
    status: 'available',
    reason: null,
    source: 'eastmoney_push2',
    fetchedAt: '2026-12-14T04:00:00.000Z',
    ...overrides
  }
}

function makeSampleOhlcv(symbol: string, market: 'CN_A' | 'JP'): OhlcvWithIndicatorsResult {
  const currency = market === 'JP' ? 'JPY' : 'CNY'
  const series: TechnicalIndicatorSeriesPoint[] = []
  for (let i = 0; i < 20; i++) {
    const day = String((i % 28) + 1).padStart(2, '0')
    const barDate = `2026-11-${day}`
    const base = 2500 + i * 10
    series.push({
      barDate,
      open: base,
      high: base + 25,
      low: base - 20,
      close: base + 12,
      volume: 1_200_000 + i * 15_000,
      ma5: i >= 4 ? base - 5 : null,
      ma10: i >= 9 ? base - 15 : null,
      ma20: null,
      ma60: null,
      rsi14: i >= 14 ? 58.2 : null,
      macdDif: null,
      macdDea: null,
      macdHist: null,
      bollUpper: null,
      bollMid: null,
      bollLower: null,
      atr14: i >= 14 ? 42.5 : null
    })
  }
  return {
    symbol,
    market,
    currency,
    adjMode: 'qfq',
    bars: series.map((pt) => ({
      market,
      symbol,
      adjMode: 'qfq',
      barDate: pt.barDate,
      openScaled: toScaledPrice(pt.open),
      highScaled: toScaledPrice(pt.high),
      lowScaled: toScaledPrice(pt.low),
      closeScaled: toScaledPrice(pt.close),
      adjCloseScaled: toScaledPrice(pt.close),
      volume: pt.volume,
      turnoverMinor: null,
      currency,
      source: 'yahoo_v8',
      fetchedAt: '2026-12-14T04:00:00.000Z'
    })),
    series,
    snapshot: {
      symbol,
      market,
      adjMode: 'qfq',
      barCount: series.length,
      asOfDate: series[series.length - 1].barDate,
      latestClose: series[series.length - 1].close,
      ma5: 2680,
      ma10: 2650,
      ma20: null,
      ma60: null,
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 0.85,
      biasMa20Pct: null,
      overextendedAboveMa5: false,
      rsi14: 58.2,
      rsiZone: 'neutral',
      macdDif: null,
      macdDea: null,
      macdHist: null,
      macdCross: 'none',
      bollUpper: null,
      bollMid: null,
      bollLower: null,
      bollPositionPct: null,
      atr14: 42.5,
      atrPct: 1.6,
      volumeRatio5d: 1.12,
      volumeRatio20d: 1.05,
      support60d: 2480,
      resistance60d: 2740,
      high180d: 2740,
      low180d: 2480,
      drawdownFrom180dHighPct: -1.35,
      buyZoneSignal: 'trend_pullback'
    },
    lastSyncedAt: '2026-12-14T04:00:00.000Z',
    source: 'yahoo_v8'
  }
}

function makeSampleChip(
  symbol: string,
  market: 'CN_A' | 'JP',
  overrides: Partial<ChipDistributionResult> = {}
): ChipDistributionResult {
  return {
    symbol,
    market,
    asOfDate: '2026-12-14',
    currentPrice: 2700,
    winnerRatioPct: 78.4,
    avgCostPrice: 2620,
    cost90Low: 2510,
    cost90High: 2730,
    concentration90Pct: 8.4,
    cost70Low: 2550,
    cost70High: 2700,
    concentration70Pct: 5.7,
    mainPeakPrice: 2640,
    supportPeakPrice: 2540,
    resistancePeakPrice: 2720,
    chipState: 'low_concentration_accumulating',
    bins: [
      { price: 2540, chipPct: 22.0, isProfit: true },
      { price: 2640, chipPct: 56.4, isProfit: true },
      { price: 2720, chipPct: 21.6, isProfit: false }
    ],
    barCount: 20,
    turnoverSource: 'exchange_turnover',
    zeroVolumeSkippedBars: 2,
    ...overrides
  }
}

function makePartialMacroSnapshot(
  overrides: Partial<MacroRiskIndicatorsSnapshot> = {}
): MacroRiskIndicatorsSnapshot {
  return {
    fetchedAt: '2026-12-14T04:00:00.000Z',
    offlineFallback: false,
    summaryLevel: 'elevated',
    coverageCount: 2,
    totalCount: 6,
    dataQuality: {
      source: 'yahoo_v8',
      identityKey: 'MACRO:GLOBAL:index:RISK_BUNDLE',
      asOfDate: '2026-12-14',
      fetchedAt: '2026-12-14T04:00:00.000Z',
      lastSuccessAt: '2026-12-14T04:00:00.000Z',
      status: 'partial',
      coveragePct: 33.3,
      warnings: []
    },
    items: [
      {
        code: 'VIX',
        name: 'CBOE VIX',
        symbol: '^VIX',
        market: 'US',
        value: 19.25,
        changePct: 3.1,
        unit: 'index',
        stressLevel: 'elevated',
        asOfDate: '2026-12-14',
        source: 'yahoo_v8'
      },
      {
        code: 'US10Y',
        name: 'US 10Y Treasury Yield',
        symbol: '^TNX',
        market: 'US',
        value: 4.38,
        changePct: 0.45,
        unit: 'pct',
        stressLevel: 'elevated',
        asOfDate: '2026-12-14',
        source: 'yahoo_v8'
      },
      {
        code: 'DXY',
        name: 'US Dollar Index',
        symbol: 'DX-Y.NYB',
        market: 'US',
        value: null,
        changePct: null,
        unit: 'index',
        stressLevel: 'unavailable',
        asOfDate: null,
        source: null
      },
      {
        code: 'CSI500',
        name: 'CSI 500',
        symbol: '000905',
        market: 'CN_A',
        value: null,
        changePct: null,
        unit: 'index',
        stressLevel: 'unavailable',
        asOfDate: null,
        source: null
      },
      {
        code: 'CHINEXT',
        name: 'ChiNext',
        symbol: '399006',
        market: 'CN_A',
        value: null,
        changePct: null,
        unit: 'index',
        stressLevel: 'unavailable',
        asOfDate: null,
        source: null
      },
      {
        code: 'STAR50',
        name: 'STAR 50',
        symbol: '000688',
        market: 'CN_A',
        value: null,
        changePct: null,
        unit: 'index',
        stressLevel: 'unavailable',
        asOfDate: null,
        source: null
      }
    ],
    ...overrides
  }
}

function makeResolverCandidates(): ResolvedInstrumentMatch[] {
  return [
    {
      symbol: '600519',
      canonicalSymbol: '600519',
      market: 'CN_A',
      exchange: 'SH',
      instrumentType: 'stock',
      name: '贵州茅台',
      nameEn: 'Kweichow Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      confidence: 'high',
      matchedBy: 'builtin_catalog'
    },
    {
      symbol: '7203.T',
      canonicalSymbol: '7203',
      market: 'JP',
      exchange: 'TSE',
      instrumentType: 'stock',
      name: '丰田汽车',
      nameEn: 'Toyota Motor',
      currency: 'JPY',
      priceUnit: 'share',
      assetClass: 'equity_global',
      confidence: 'high',
      matchedBy: 'builtin_catalog'
    },
    {
      symbol: '999001',
      canonicalSymbol: '999001',
      market: 'CN_A',
      exchange: 'SH',
      instrumentType: 'stock',
      name: 'Private Holding 8362517',
      nameEn: 'Private Holding 8362517',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      confidence: 'high',
      matchedBy: 'local_asset'
    }
  ]
}

function makePartialSentiment(
  overrides: Partial<ShortTermSentimentSnapshot> = {}
): ShortTermSentimentSnapshot {
  return {
    tradeDate: '2026-12-14',
    source: 'eastmoney_public',
    offlineFallback: false,
    emotionPhase: 'repair',
    emotionScore: 58,
    limitUpCount: 36,
    brokenBoardCount: 9,
    limitDownCount: 4,
    sealRatePct: 80.0,
    brokenBoardRatePct: 20.0,
    maxConsecutiveBoards: 4,
    spaceDragon: null,
    boardLadder: [],
    brokenBoardList: [],
    topThemes: [],
    dragonTigerList: [],
    riskDisciplineNote: 'Monitor breadth before scaling risk.',
    disclaimer: 'Public research telemetry only.',
    fetchedAt: '2026-12-14T04:00:00.000Z',
    partialSourceFailure: true,
    ...overrides
  }
}

describe('v1.1.0 Wave 2 Track D — Quality Card, Capital Flow, JP Identity Parity, Partial Warnings & Bilingual Resolver', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      ...originalStoreInitial,
      security: INITIAL_SECURITY_STATUS
    })
  })

  it('AssetReviewDrawer renders Data Confidence & Quality card with confidence badges, confirmed bars, intraday filter notice, split indicator, and PE TTM/Dynamic labels', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentFundamentals: makeFundamentals({ peTtm: 18.45, peDynamic: 16.8 }),
      instrumentDataQuality: makeDataQualityCard({
        overallConfidence: 'high',
        ohlcvConfirmedCount: 180,
        ohlcvProvisionalExcluded: 1,
        ohlcvSplitJumpClean: true,
        fundamentalsCoverage: '5/5'
      }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const highHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(highHtml).toContain('data-testid="dossier-data-quality-card"')
    expect(highHtml).toContain('data-confidence="high"')
    expect(highHtml).toContain('data-split-clean="true"')
    expect(highHtml).toContain('Data Quality &amp; Source Confidence')
    expect(highHtml).toContain('High Confidence')
    expect(highHtml).toContain('Confirmed Daily Bars')
    expect(highHtml).toContain('180')
    expect(highHtml).toContain('data-testid="dossier-intraday-filtered-badge"')
    expect(highHtml).toContain('Intraday Bar Filtered')
    expect(highHtml).toContain('Split Continuity Clean')
    expect(highHtml).toContain('Fundamentals Coverage')
    expect(highHtml).toContain('5/5')
    expect(highHtml).toContain('P/E (TTM)')
    expect(highHtml).toContain('data-testid="dossier-pe-dynamic-sublabel"')
    expect(highHtml).toContain('P/E (Dynamic) 16.80x')

    // Medium / Low confidence + split-like jump warning + no provisional bars excluded
    applyStoreState({
      instrumentDataQuality: makeDataQualityCard({
        overallConfidence: 'low',
        ohlcvConfirmedCount: 45,
        ohlcvProvisionalExcluded: 0,
        ohlcvSplitJumpClean: false,
        fundamentalsCoverage: '2/5'
      })
    })
    const warnHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(warnHtml).toContain('data-confidence="low"')
    expect(warnHtml).toContain('data-split-clean="false"')
    expect(warnHtml).toContain('Low Confidence')
    expect(warnHtml).toContain('Split-Like Jump Detected')
    expect(warnHtml).toContain('2/5')
    expect(warnHtml).not.toContain('data-testid="dossier-intraday-filtered-badge"')

    applyStoreState({
      instrumentDataQuality: makeDataQualityCard({ overallConfidence: 'medium' })
    })
    const medHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(medHtml).toContain('Medium Confidence')
  })

  it('AssetReviewDrawer renders Capital Flow strip, strictly masks 8362517 canary under Privacy Blur, and shows explicit unsupported/unavailable states', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentCapitalFlow: makeCapitalFlow(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(unmaskedHtml).toContain('data-testid="dossier-capital-flow-card"')
    expect(unmaskedHtml).toContain('data-capital-flow-status="available"')
    expect(unmaskedHtml).toContain('Main Capital Flow')
    expect(unmaskedHtml).toContain('Main Net Inflow')
    expect(unmaskedHtml).toContain('Super-Large Order Net')
    expect(unmaskedHtml).toContain('Main Net Inflow %')
    expect(unmaskedHtml).toContain('+CNY 8,362,517')
    expect(unmaskedHtml).toContain('-CNY 8,362,517')
    expect(unmaskedHtml).toContain('+12.45%')

    // Privacy Blur ON: zero leakage of 8362517 / 8,362,517 in Capital Flow strip
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(maskedHtml).toContain('data-testid="dossier-capital-flow-card"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')

    // Unsupported state (non-CN market)
    applyStoreState({
      instrumentCapitalFlow: makeCapitalFlow({
        status: 'unsupported',
        mainNetInflow: null,
        superLargeNetInflow: null,
        mainNetInflowPct: null
      }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const unsupportedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(unsupportedHtml).toContain('data-testid="dossier-capital-flow-unsupported"')
    expect(unsupportedHtml).toContain('A-share equities and ETFs only')

    // Unavailable / fetch_failed state
    applyStoreState({
      instrumentCapitalFlow: makeCapitalFlow({
        status: 'fetch_failed',
        mainNetInflow: null,
        superLargeNetInflow: null,
        mainNetInflowPct: null
      })
    })
    const unavailableHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(unavailableHtml).toContain('data-testid="dossier-capital-flow-unavailable"')
    expect(unavailableHtml).toContain('temporarily unavailable or offline')
  })

  it('AssetReviewDrawer matches JP 7203.T dossier seamlessly against canonical 7203 fundamentals, OHLCV, CYQ chips, quality card, and capital flow via areSameInstrument', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: null, symbol: '7203.T', market: 'JP', currency: 'JPY' },
      instrumentDossierData: makeDossier({
        symbol: '7203.T',
        name: 'Toyota Motor',
        market: 'JP',
        currency: 'JPY',
        assetId: null
      }),
      instrumentFundamentals: makeFundamentals({
        symbol: '7203',
        market: 'JP',
        name: 'Toyota Motor',
        currency: 'JPY',
        peTtm: 11.25,
        peDynamic: 10.4,
        pbRatio: 1.15,
        dividendYieldPct: 2.85,
        roePct: 14.2,
        totalMarketCap: 42_000_000_000_000,
        valuationBand: 'undervalued'
      }),
      instrumentDataQuality: makeDataQualityCard({
        symbol: '7203',
        market: 'JP',
        identityKey: 'JP:TSE:stock:7203',
        ohlcvConfirmedCount: 120,
        ohlcvProvisionalExcluded: 0,
        ohlcvSplitJumpClean: true,
        fundamentalsCoverage: '4/5',
        capitalFlowStatus: 'unsupported',
        overallConfidence: 'high'
      }),
      instrumentCapitalFlow: makeCapitalFlow({
        symbol: '7203',
        market: 'JP',
        status: 'unsupported',
        mainNetInflow: null,
        superLargeNetInflow: null,
        mainNetInflowPct: null,
        source: null
      }),
      instrumentOhlcv: makeSampleOhlcv('7203', 'JP'),
      instrumentChipDistribution: makeSampleChip('7203', 'JP', {
        turnoverSource: 'exchange_turnover',
        zeroVolumeSkippedBars: 2
      }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const overviewHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(overviewHtml).toContain('7203.T')
    expect(overviewHtml).toContain('11.25x')
    expect(overviewHtml).toContain('P/E (Dynamic) 10.40x')
    expect(overviewHtml).toContain('1.15x')
    expect(overviewHtml).toContain('data-testid="dossier-data-quality-card"')
    expect(overviewHtml).toContain('120')
    expect(overviewHtml).toContain('4/5')
    expect(overviewHtml).toContain('data-testid="dossier-capital-flow-unsupported"')

    const klineHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'kline' })
    )
    expect(klineHtml).toContain('data-testid="kline-svg-chart"')
    expect(klineHtml).toContain('data-testid="cyq-chip-panel"')
    expect(klineHtml).toContain('data-testid="dossier-cyq-quality-strip"')
    expect(klineHtml).toContain('Exchange Turnover Rate')
    expect(klineHtml).toContain('Zero-volume / halted sessions frozen (2 bars skipped)')

    // Negative check: US symbol '7203' must NOT match JP '7203.T'
    applyStoreState({
      instrumentFundamentals: makeFundamentals({
        symbol: '7203',
        market: 'US',
        peTtm: 99.99
      })
    })
    const mismatchHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(mismatchHtml).not.toContain('99.99x')
  })

  it('TodayFocusPanel renders partial coverage badge (2/6) when macroRiskIndicators has coverageCount < totalCount or status === partial, and hides it when complete', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      macroRiskIndicators: makePartialMacroSnapshot(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const partialHtml = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(partialHtml).toContain('data-testid="macro-risk-strip"')
    expect(partialHtml).toContain('data-testid="macro-partial-badge"')
    expect(partialHtml).toContain('data-coverage-count="2"')
    expect(partialHtml).toContain('data-total-count="6"')
    expect(partialHtml).toContain('Partial Coverage')
    expect(partialHtml).toContain('Coverage 2/6')

    // Triggers cleanly via dataQuality.status === 'partial' even without explicit coverageCount/totalCount
    const fallbackPartial = makePartialMacroSnapshot()
    delete fallbackPartial.coverageCount
    delete fallbackPartial.totalCount
    applyStoreState({ macroRiskIndicators: fallbackPartial })
    const statusPartialHtml = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(statusPartialHtml).toContain('data-testid="macro-partial-badge"')
    expect(statusPartialHtml).toContain('Coverage 2/6')

    // Full coverage hides the partial badge
    applyStoreState({
      macroRiskIndicators: makePartialMacroSnapshot({
        coverageCount: 6,
        totalCount: 6,
        dataQuality: {
          source: 'yahoo_v8',
          identityKey: 'MACRO:GLOBAL:index:RISK_BUNDLE',
          asOfDate: '2026-12-14',
          fetchedAt: '2026-12-14T04:00:00.000Z',
          lastSuccessAt: '2026-12-14T04:00:00.000Z',
          status: 'fresh',
          coveragePct: 100,
          warnings: []
        }
      })
    })
    const completeHtml = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(completeHtml).toContain('data-testid="macro-risk-strip"')
    expect(completeHtml).not.toContain('data-testid="macro-partial-badge"')
  })

  it('HoldingsView Watchlist tab renders bilingual Name/Symbol Quick Resolver, matched candidates (600519 · CN_A, 7203.T · JP), empty state, prefilled dialog, and masks local asset canary 8362517 under Privacy Blur', async () => {
    const candidates = makeResolverCandidates()
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY',
        initialTab: 'watchlist',
        initialResolverQuery: 'Toyota',
        initialResolverCandidates: candidates
      })
    )
    expect(unmaskedHtml).toContain('data-testid="watchlist-name-resolver-panel"')
    expect(unmaskedHtml).toContain('data-testid="watchlist-name-resolver-input"')
    expect(unmaskedHtml).toContain('Search by ticker or Chinese/English name')
    expect(unmaskedHtml).toContain('data-testid="watchlist-resolver-candidates"')
    expect(unmaskedHtml).toContain('600519 · CN_A')
    expect(unmaskedHtml).toContain('Kweichow Moutai')
    expect(unmaskedHtml).toContain('7203.T · JP')
    expect(unmaskedHtml).toContain('Toyota Motor')
    expect(unmaskedHtml).toContain('Private Holding 8362517')

    // Privacy Blur ON: custom local asset name and input query canary MUST NOT leak
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY',
        initialTab: 'watchlist',
        initialResolverQuery: 'SecretQuery 8362517',
        initialResolverCandidates: candidates
      })
    )
    expect(maskedHtml).toContain('data-testid="watchlist-name-resolver-input"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('Private Holding')
    expect(maskedHtml).not.toContain('SecretQuery')

    // Empty search result renders resolveNoMatch message cleanly
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const emptyHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY',
        initialTab: 'watchlist',
        initialResolverQuery: 'ZZZUNKNOWN',
        initialResolverCandidates: []
      })
    )
    expect(emptyHtml).toContain('data-testid="watchlist-resolver-empty"')
    expect(emptyHtml).toContain('No matching instrument found')

    // Pre-filled Quick-Add Watchlist dialog carries resolved candidate cleanly
    const dialogHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY',
        initialTab: 'watchlist',
        initialQuickWatchDialogOpen: true,
        initialQuickWatchCandidate: candidates[1]
      })
    )
    expect(dialogHtml).toContain('data-testid="quick-resolver-watchlist-form"')
    expect(dialogHtml).toMatch(/data-testid="quick-wl-symbol-input"[^>]*value="7203\.T"/)
    expect(dialogHtml).toMatch(/data-testid="quick-wl-name-input"[^>]*value="Toyota Motor"/)

    // Store resolveInstrumentQuery action wires IPC cleanly
    const api = {
      resolveInstrumentQuery: vi.fn(async () => ({
        ok: true as const,
        data: [candidates[1]]
      }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const res = await store.getState().resolveInstrumentQuery({ query: 'Toyota', limit: 8 })
    expect(res?.ok && res.data[0].symbol).toBe('7203.T')
    expect(api.resolveInstrumentQuery).toHaveBeenCalledWith({ query: 'Toyota', limit: 8 })
  })

  it('ShortTermTradingView renders amber partialSourceFailure warning banner when partialSourceFailure is true or dataQuality.status is partial', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      shortTermSentiment: makePartialSentiment({ partialSourceFailure: true }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const partialHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
    )
    expect(partialHtml).toContain('data-testid="shortterm-partial-warning"')
    expect(partialHtml).toContain(
      'Some upstream telemetry sources failed to respond; figures shown reflect partial coverage only.'
    )

    // Also triggers via dataQuality.status === 'partial'
    applyStoreState({
      shortTermSentiment: makePartialSentiment({
        partialSourceFailure: false,
        dataQuality: {
          source: 'eastmoney_public',
          identityKey: 'CN_A:SH:index:SHORTTERM',
          asOfDate: '2026-12-14',
          fetchedAt: '2026-12-14T04:00:00.000Z',
          lastSuccessAt: '2026-12-14T04:00:00.000Z',
          status: 'partial',
          coveragePct: 50,
          warnings: []
        }
      })
    })
    const qualityPartialHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
    )
    expect(qualityPartialHtml).toContain('data-testid="shortterm-partial-warning"')

    // Full healthy sentiment hides warning banner
    applyStoreState({
      shortTermSentiment: makePartialSentiment({
        partialSourceFailure: false,
        dataQuality: {
          source: 'eastmoney_public',
          identityKey: 'CN_A:SH:index:SHORTTERM',
          asOfDate: '2026-12-14',
          fetchedAt: '2026-12-14T04:00:00.000Z',
          lastSuccessAt: '2026-12-14T04:00:00.000Z',
          status: 'fresh',
          coveragePct: 100,
          warnings: []
        }
      })
    })
    const cleanHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
    )
    expect(cleanHtml).not.toContain('data-testid="shortterm-partial-warning"')
  })

  it('Store loadInstrumentCapitalFlow and loadInstrumentDataQuality wire IPC and populate state cleanly', async () => {
    const flow = makeCapitalFlow()
    const quality = makeDataQualityCard()
    const api = {
      getCapitalFlowSnapshot: vi.fn(async () => ({ ok: true as const, data: flow })),
      getInstrumentDataQuality: vi.fn(async () => ({ ok: true as const, data: quality }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const flowRes = await store
      .getState()
      .loadInstrumentCapitalFlow({ symbol: '600519', market: 'CN_A' })
    const qualityRes = await store
      .getState()
      .loadInstrumentDataQuality({ symbol: '600519', market: 'CN_A' })
    expect(flowRes?.ok && flowRes.data.mainNetInflow).toBe(8362517)
    expect(qualityRes?.ok && qualityRes.data.overallConfidence).toBe('high')
    expect(store.getState().instrumentCapitalFlow?.symbol).toBe('600519')
    expect(store.getState().instrumentDataQuality?.ohlcvConfirmedCount).toBe(180)
  })

  it('renders all v1.1.0 UI surfaces cleanly in English with zero Han characters or unresolved interpolation slots', () => {
    const han = /\p{Script=Han}/u
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentFundamentals: makeFundamentals(),
      instrumentDataQuality: makeDataQualityCard(),
      instrumentCapitalFlow: makeCapitalFlow(),
      instrumentOhlcv: makeSampleOhlcv('600519', 'CN_A'),
      instrumentChipDistribution: makeSampleChip('600519', 'CN_A', {
        turnoverSource: 'relative_volume',
        zeroVolumeSkippedBars: 3
      }),
      macroRiskIndicators: makePartialMacroSnapshot(),
      shortTermSentiment: makePartialSentiment(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const surfaces = [
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' })),
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'kline' })),
      renderToStaticMarkup(React.createElement(TodayFocusPanel)),
      renderToStaticMarkup(
        React.createElement(HoldingsView, {
          viewScope: 'net_worth',
          groupScopeKey: 'ALL',
          displayCurrency: 'CNY',
          initialTab: 'watchlist',
          initialResolverQuery: 'Moutai',
          initialResolverCandidates: makeResolverCandidates()
        })
      ),
      renderToStaticMarkup(
        React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
      )
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(han)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('Data Quality &amp; Source Confidence')
    expect(surfaces[0]).toContain('Main Capital Flow')
    expect(surfaces[1]).toContain('Relative Volume Estimate')
    expect(surfaces[1]).toContain('Zero-volume / halted sessions frozen (3 bars skipped)')
    expect(surfaces[2]).toContain('Partial Coverage')
    expect(surfaces[2]).toContain('Coverage 2/6')
    expect(surfaces[3]).toContain('Kweichow Moutai')
    expect(surfaces[3]).toContain('Toyota Motor')
    expect(surfaces[4]).toContain('Some upstream telemetry sources failed to respond')
  })

  it('renders all v1.1.0 UI surfaces cleanly in zh-CN with zero unresolved interpolation slots', () => {
    applyStoreState({
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier({ name: '贵州茅台' }),
      instrumentFundamentals: makeFundamentals(),
      instrumentDataQuality: makeDataQualityCard(),
      instrumentCapitalFlow: makeCapitalFlow(),
      instrumentOhlcv: makeSampleOhlcv('600519', 'CN_A'),
      instrumentChipDistribution: makeSampleChip('600519', 'CN_A', {
        turnoverSource: 'exchange_turnover',
        zeroVolumeSkippedBars: 2
      }),
      macroRiskIndicators: makePartialMacroSnapshot(),
      shortTermSentiment: makePartialSentiment(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('zh-CN')

    const surfaces = [
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' })),
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'kline' })),
      renderToStaticMarkup(React.createElement(TodayFocusPanel)),
      renderToStaticMarkup(
        React.createElement(HoldingsView, {
          viewScope: 'net_worth',
          groupScopeKey: 'ALL',
          displayCurrency: 'CNY',
          initialTab: 'watchlist',
          initialResolverQuery: '茅台',
          initialResolverCandidates: makeResolverCandidates()
        })
      ),
      renderToStaticMarkup(
        React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
      )
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('数据质量与信源可信度')
    expect(surfaces[0]).toContain('主力资金流向')
    expect(surfaces[0]).toContain('滚动市盈率 PE(TTM)')
    expect(surfaces[0]).toContain('动态市盈率 PE(动)')
    expect(surfaces[1]).toContain('交易所真实换手率')
    expect(surfaces[1]).toContain('零成交/停牌交易日筹码已冻结（跳过 2 根 K 线）')
    expect(surfaces[2]).toContain('部分覆盖')
    expect(surfaces[2]).toContain('覆盖 2/6')
    expect(surfaces[3]).toContain('贵州茅台')
    expect(surfaces[3]).toContain('丰田汽车')
    expect(surfaces[4]).toContain('部分公开数据源响应失败')
  })
})
