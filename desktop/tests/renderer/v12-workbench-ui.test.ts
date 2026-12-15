import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  EtfRotationResult,
  InstrumentDossierData,
  MarketCacheStatus,
  PreTradeImpactResult,
  QuantBacktestResult,
  QuantScreenerResult,
  TradingBehaviorReviewResult
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { INITIAL_SECURITY_STATUS, useAppStore } from '../../src/renderer/stores/useAppStore'
import { PreTradeSimulatorPanel } from '../../src/renderer/components/dossier/PreTradeSimulatorPanel'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { QuantLabPanel } from '../../src/renderer/components/quant/QuantLabPanel'
import { MarketIntelView } from '../../src/renderer/views/MarketIntelView'
import { TradingBehaviorPanel } from '../../src/renderer/components/journal/TradingBehaviorPanel'
import { JournalView } from '../../src/renderer/views/JournalView'
import { DataCapabilityCenterSection } from '../../src/renderer/components/settings/DataCapabilityCenterSection'

const originalStoreInitial = { ...useAppStore.getInitialState() }

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makePreTradeImpactWithCanary(): PreTradeImpactResult {
  return {
    symbol: 'AAPL',
    market: 'US',
    assetName: 'Apple Inc.',
    currency: 'USD',
    baseCurrency: 'CNY',
    action: 'buy',
    plannedAmountMinor: toMinorUnits(8362517, 'USD'),
    plannedAmountBaseMinor: toMinorUnits(8362517, 'CNY'),
    estimatedUnitPriceScaled: toScaledPrice(185.5),
    estimatedQuantityScaled: toScaledQty(45080.95),
    estimatedFeeBaseMinor: toMinorUnits(83625.17, 'CNY'),
    cashImpact: {
      availableCashBeforeBaseMinor: toMinorUnits(9000000, 'CNY'),
      availableCashAfterBaseMinor: toMinorUnits(637483, 'CNY'),
      realInvestableBeforeBaseMinor: toMinorUnits(8362517, 'CNY'),
      realInvestableAfterBaseMinor: 0,
      reserve30dBaseMinor: toMinorUnits(1200000, 'CNY'),
      breachesReserveRedline: true,
      shortfallDeltaBaseMinor: toMinorUnits(562517, 'CNY')
    },
    concentrationImpact: {
      symbolWeightBeforeBps: 1450,
      symbolWeightAfterBps: 3120,
      assetClass: 'equity_us',
      assetClassWeightBeforeBps: 3200,
      assetClassWeightAfterBps: 4850,
      marketWeightBeforeBps: 3400,
      marketWeightAfterBps: 5050,
      currencyWeightBeforeBps: 3600,
      currencyWeightAfterBps: 5200,
      maxDriftBeforeBps: 420,
      maxDriftAfterBps: 980
    },
    riskFlagChanges: [
      {
        id: 'single_concentration',
        statusBefore: 'normal',
        statusAfter: 'alert',
        metricBefore: '14.50%',
        metricAfter: '31.20%',
        escalated: true
      },
      {
        id: 'category_concentration',
        statusBefore: 'normal',
        statusAfter: 'warning',
        metricBefore: '32.00%',
        metricAfter: '48.50%',
        escalated: true
      }
    ],
    overlapHits: [
      {
        underlyingSymbol: 'AAPL',
        underlyingName: 'Apple Inc.',
        existingWeightBps: 650,
        projectedWeightBps: 910,
        deltaBps: 260,
        sharedByFunds: ['QQQ', 'SPY']
      }
    ],
    stressDeltas: [
      {
        scenarioId: 'us_tech_drawdown',
        scenarioName: 'US Tech -30% Selloff',
        lossBeforeMinor: -toMinorUnits(250000, 'CNY'),
        lossAfterMinor: -toMinorUnits(8362517, 'CNY'),
        lossDeltaMinor: -toMinorUnits(8112517, 'CNY'),
        drawdownBeforeBps: -820,
        drawdownAfterBps: -1640
      }
    ],
    technicalGuardrail: {
      available: true,
      biasMa5Pct: 6.4,
      overextendedAboveMa5: true,
      buyZoneSignal: 'overextended_chase_risk',
      maAlignment: 'bullish_aligned',
      recommendedTranches: [
        {
          index: 1,
          label: 'Tranche 1 (40%)',
          amountMinor: toMinorUnits(8362517, 'USD'),
          quantityScaled: toScaledQty(18000),
          suggestedPriceScaled: toScaledPrice(185.5),
          rationale: 'Initial entry sized down due to MA5 extension 8362517'
        },
        {
          index: 2,
          label: 'Tranche 2 (60%)',
          amountMinor: toMinorUnits(5000000, 'USD'),
          quantityScaled: toScaledQty(27000),
          suggestedPriceScaled: toScaledPrice(178.2),
          rationale: 'Add on pullback toward MA10 support'
        }
      ]
    },
    overallVerdict: 'blocked_recommended',
    warnings: ['Reserve redline breached by 8362517'],
    computedAt: '2026-12-13T10:00:00.000Z'
  }
}

function makeQuantScreenerResult(): QuantScreenerResult {
  return {
    strategyId: 'quality_value',
    universeCount: 18,
    qualifiedCount: 12,
    insufficientDataCount: 6,
    items: [
      {
        symbol: '510300',
        market: 'CN_ETF',
        name: 'CSI 300 ETF',
        sourceBucket: 'holding',
        score: 84,
        rank: 1,
        factorScores: {
          trendScore: 82,
          volatilityScore: 88,
          pullbackScore: 86,
          liquidityScore: 90,
          incomeOrYieldScore: 74
        },
        metrics: {
          return20dBps: 340,
          return60dBps: 780,
          annualizedVolBps: 1450,
          drawdown180dPct: -6.2,
          biasMa5Pct: 0.8,
          rsi14: 54.2,
          buyZoneSignal: 'trend_pullback'
        },
        whySelected: ['Healthy pullback near MA20', 'Low realized volatility'],
        whyCaution: ['Watch macro volume'],
        barCount: 180,
        asOfDate: '2026-12-12'
      }
    ],
    computedAt: '2026-12-13T10:00:00.000Z'
  }
}

function makeEtfRotationResult(regimeMode: EtfRotationResult['regimeMode'] = 'invested'): EtfRotationResult {
  return {
    regimeMode,
    topN: 2,
    lookbackShortDays: 20,
    lookbackLongDays: 60,
    absMomentumThresholdBps: 0,
    roundTripCostBps: 30,
    candidates: [
      {
        symbol: 'QQQ',
        market: 'US',
        name: 'Invesco QQQ Trust',
        isHeld: true,
        shortReturnBps: 420,
        longReturnBps: 980,
        compositeScoreBps: 756,
        absMomentumPass: true,
        annualizedVolBps: 1820,
        targetWeightBps: regimeMode === 'invested' ? 5000 : 0,
        currentWeightBps: 2500,
        rank: 1,
        barCount: 180,
        asOfDate: '2026-12-12'
      },
      {
        symbol: 'GLD',
        market: 'US',
        name: 'SPDR Gold Shares',
        isHeld: false,
        shortReturnBps: 210,
        longReturnBps: 640,
        compositeScoreBps: 468,
        absMomentumPass: true,
        annualizedVolBps: 1210,
        targetWeightBps: regimeMode === 'invested' ? 5000 : 0,
        currentWeightBps: 0,
        rank: 2,
        barCount: 180,
        asOfDate: '2026-12-12'
      }
    ],
    recommendedSymbols: regimeMode === 'invested' ? ['QQQ', 'GLD'] : [],
    estimatedTurnoverBps: 7500,
    estimatedSwitchCostBps: 23,
    netExpectedEdgeNote: 'Momentum spread exceeds estimated 23 bps switch cost.',
    computedAt: '2026-12-13T10:00:00.000Z'
  }
}

function makeQuantBacktestResult(): QuantBacktestResult {
  return {
    strategyId: 'etf_dual_momentum',
    status: 'ok',
    startDate: '2026-01-05',
    endDate: '2026-12-12',
    tradingDays: 235,
    totalReturnBps: 1840,
    cagrBps: 1960,
    benchmarkReturnBps: 1120,
    excessReturnBps: 720,
    maxDrawdownBps: -680,
    annualizedVolBps: 1240,
    sharpeRatio: 1.42,
    winRateBps: 5850,
    tradeCount: 9,
    totalCostBps: 45,
    equityCurve: [
      { date: '2026-01-05', strategyNav: 1.0, benchmarkNav: 1.0, drawdownBps: 0 },
      { date: '2026-04-01', strategyNav: 1.06, benchmarkNav: 1.03, drawdownBps: -180 },
      { date: '2026-07-01', strategyNav: 1.11, benchmarkNav: 1.07, drawdownBps: -680 },
      { date: '2026-10-01', strategyNav: 1.15, benchmarkNav: 1.09, drawdownBps: -210 },
      { date: '2026-12-12', strategyNav: 1.184, benchmarkNav: 1.112, drawdownBps: 0 }
    ],
    parameterStability: [
      { paramLabel: '10d / 40d', paramValueA: 10, paramValueB: 40, cagrBps: 1520, sharpeRatio: 1.12, maxDrawdownBps: -820 },
      { paramLabel: '10d / 60d', paramValueA: 10, paramValueB: 60, cagrBps: 1680, sharpeRatio: 1.24, maxDrawdownBps: -740 },
      { paramLabel: '10d / 80d', paramValueA: 10, paramValueB: 80, cagrBps: 1410, sharpeRatio: 1.05, maxDrawdownBps: -890 },
      { paramLabel: '20d / 40d', paramValueA: 20, paramValueB: 40, cagrBps: 1790, sharpeRatio: 1.31, maxDrawdownBps: -710 },
      { paramLabel: '20d / 60d', paramValueA: 20, paramValueB: 60, cagrBps: 1960, sharpeRatio: 1.42, maxDrawdownBps: -680 },
      { paramLabel: '20d / 80d', paramValueA: 20, paramValueB: 80, cagrBps: 1720, sharpeRatio: 1.28, maxDrawdownBps: -750 },
      { paramLabel: '30d / 40d', paramValueA: 30, paramValueB: 40, cagrBps: 1380, sharpeRatio: 0.98, maxDrawdownBps: -910 },
      { paramLabel: '30d / 60d', paramValueA: 30, paramValueB: 60, cagrBps: 1640, sharpeRatio: 1.18, maxDrawdownBps: -790 },
      { paramLabel: '30d / 80d', paramValueA: 30, paramValueB: 80, cagrBps: -240, sharpeRatio: -0.15, maxDrawdownBps: -1140 }
    ],
    disclaimer: 'Historical backtest is for deterministic rule research only.',
    computedAt: '2026-12-13T10:00:00.000Z'
  }
}

function makeTradingBehaviorReviewWithCanary(): TradingBehaviorReviewResult {
  return {
    asOfDate: '2026-12-12',
    scope: 'investment',
    baseCurrency: 'CNY',
    buyOutcomes: {
      '5d': {
        horizon: '5d',
        sampleCount: 10,
        evaluatedCount: 9,
        avgReturnBps: 145,
        winRateBps: 6667,
        chaseEntryCount: 3,
        chaseAvgReturnBps: -210
      },
      '20d': {
        horizon: '20d',
        sampleCount: 10,
        evaluatedCount: 8,
        avgReturnBps: 380,
        winRateBps: 6250,
        chaseEntryCount: 3,
        chaseAvgReturnBps: -340
      },
      '60d': {
        horizon: '60d',
        sampleCount: 10,
        evaluatedCount: 6,
        avgReturnBps: 690,
        winRateBps: 8333,
        chaseEntryCount: 2,
        chaseAvgReturnBps: 110
      }
    },
    sellRegretOutcomes: {
      '5d': {
        horizon: '5d',
        sampleCount: 5,
        evaluatedCount: 5,
        avgReturnBps: 85,
        winRateBps: 4000,
        chaseEntryCount: 0,
        chaseAvgReturnBps: null
      },
      '20d': {
        horizon: '20d',
        sampleCount: 5,
        evaluatedCount: 4,
        avgReturnBps: 410,
        winRateBps: 2500,
        chaseEntryCount: 0,
        chaseAvgReturnBps: null
      },
      '60d': {
        horizon: '60d',
        sampleCount: 5,
        evaluatedCount: 3,
        avgReturnBps: 520,
        winRateBps: 3333,
        chaseEntryCount: 0,
        chaseAvgReturnBps: null
      }
    },
    tagMatrix: [
      {
        emotionTag: 'Calm and on plan',
        strategyTag: 'Core holding',
        tradeCount: 6,
        buyCount: 5,
        sellCount: 1,
        evaluated20dCount: 5,
        avg20dReturnBps: 520,
        winRate20dBps: 8000
      },
      {
        emotionTag: 'Chasing gains (FOMO)',
        strategyTag: 'Grid trading',
        tradeCount: 3,
        buyCount: 3,
        sellCount: 0,
        evaluated20dCount: 3,
        avg20dReturnBps: -390,
        winRate20dBps: 3333
      }
    ],
    frictionAudit: {
      totalTrades: 15,
      buyCount: 10,
      sellCount: 5,
      journalCoveragePct: 80,
      totalFeeAndTaxBaseMinor: toMinorUnits(8362517, 'CNY'),
      feeDragBps: 28,
      chaseBuyRatioPct: 30,
      soldEarlyRatioPct: 25,
      avgHoldingDaysEstimate: 42
    },
    topInsights: [
      'Calm entries outperformed FOMO chase buys by +9.10% over 20 trading days.',
      'Cumulative friction 8362517 highlights frequent short-term rebalancing.'
    ],
    computedAt: '2026-12-13T10:00:00.000Z'
  }
}

describe('v0.12 Pre-Trade Simulator, Zero-LLM Quant Lab, Behavior Review & Batch OHLCV UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      security: INITIAL_SECURITY_STATUS,
      preTradeImpact: null,
      simulatingPreTrade: false,
      quantScreener: null,
      etfRotation: null,
      quantBacktest: null,
      tradingBehaviorReview: null,
      loadingBehaviorReview: false,
      syncingBatchOhlcv: false,
      marketCacheStatus: null,
      marketIntelInitialTab: null,
      assetReviewAssetId: null,
      assetReviewData: null,
      instrumentDossierRequest: null,
      instrumentDossierData: null
    })
  })

  it('PreTradeSimulatorPanel renders full simulation diagnostics and strictly masks 8362517 canary under Privacy Blur', () => {
    // Empty state before simulation
    applyStoreState({
      preTradeImpact: null,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const emptyHtml = renderToStaticMarkup(
      React.createElement(PreTradeSimulatorPanel, {
        symbol: 'AAPL',
        market: 'US',
        assetId: 'asset-aapl',
        currency: 'USD'
      })
    )
    expect(emptyHtml).toContain('data-testid="pretrade-simulator-panel"')
    expect(emptyHtml).toContain('data-testid="pretrade-empty-state"')
    expect(emptyHtml).toContain('data-testid="pretrade-run-btn"')

    // Populated state unmasked
    const impact = makePreTradeImpactWithCanary()
    applyStoreState({
      preTradeImpact: impact,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(PreTradeSimulatorPanel, {
        symbol: 'AAPL',
        market: 'US',
        assetId: 'asset-aapl',
        currency: 'USD'
      })
    )
    expect(unmaskedHtml).toContain('data-testid="pretrade-verdict-banner"')
    expect(unmaskedHtml).toContain('data-verdict="blocked_recommended"')
    expect(unmaskedHtml).toContain('data-testid="pretrade-carry-trade-btn"')
    expect(unmaskedHtml).toContain('data-testid="pretrade-cash-card"')
    expect(unmaskedHtml).toContain('data-testid="pretrade-concentration-grid"')
    expect(unmaskedHtml).toContain('data-testid="pretrade-overlap-card"')
    expect(unmaskedHtml).toContain('QQQ')
    expect(unmaskedHtml).toContain('data-testid="pretrade-stress-table"')
    expect(unmaskedHtml).toContain('US Tech -30% Selloff')
    expect(unmaskedHtml).toContain('data-testid="pretrade-risk-changes"')
    expect(unmaskedHtml).toContain('data-risk-escalated="true"')
    expect(unmaskedHtml).toContain('data-testid="pretrade-tranches-card"')
    expect(unmaskedHtml).toContain('data-testid="pretrade-antichase-banner"')
    expect(unmaskedHtml).toContain('6.4')
    expect(unmaskedHtml).toContain('8,362,517')
    expect(unmaskedHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Privacy Blur ON: zero leakage of synthetic canary 8362517 across every card, table, and warning
    applyStoreState({
      preTradeImpact: impact,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(PreTradeSimulatorPanel, {
        symbol: 'AAPL',
        market: 'US',
        assetId: 'asset-aapl',
        currency: 'USD'
      })
    )
    expect(maskedHtml).toContain('type="password"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
  })

  it('AssetReviewDrawer exposes 6th tab data-dossier-tab="pretrade" and mounts PreTradeSimulatorPanel when active', () => {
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

    applyStoreState({
      instrumentDossierRequest: { assetId: 'asset-aapl', symbol: 'AAPL', market: 'US' },
      instrumentDossierData: dossierData
    })

    const defaultHtml = renderToStaticMarkup(React.createElement(AssetReviewDrawer))
    expect(defaultHtml).toContain('data-dossier-tab="pretrade"')

    const pretradeHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'pretrade' })
    )
    expect(pretradeHtml).toContain('data-dossier-tab="pretrade"')
    expect(pretradeHtml).toContain('data-testid="pretrade-simulator-panel"')
  })

  it('QuantLabPanel renders Screener, ETF Dual-Momentum Rotation, and Backtest SVG + 3x3 Stability Heatmap, and integrates with MarketIntelView', () => {
    applyStoreState({
      quantScreener: makeQuantScreenerResult(),
      etfRotation: makeEtfRotationResult('invested'),
      quantBacktest: makeQuantBacktestResult(),
      marketIntelInitialTab: 'quant'
    })

    // 1. Screener sub-tab
    const screenerHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'screener' })
    )
    expect(screenerHtml).toContain('data-testid="quant-lab-panel"')
    expect(screenerHtml).toContain('data-testid="quant-batch-sync-btn"')
    expect(screenerHtml).toContain('data-screener-strategy="quality_value"')
    expect(screenerHtml).toContain('data-screener-strategy="low_vol_dividend"')
    expect(screenerHtml).toContain('data-screener-strategy="momentum_anti_chase"')
    expect(screenerHtml).toContain('data-testid="quant-universe-summary"')
    expect(screenerHtml).toContain('510300')
    expect(screenerHtml).toContain('Healthy pullback near MA20')
    expect(screenerHtml).toContain('data-testid="quant-open-dossier-510300"')

    // 2. ETF Dual-Momentum Rotation sub-tab
    const rotationHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'rotation' })
    )
    expect(rotationHtml).toContain('data-testid="quant-rotation-panel"')
    expect(rotationHtml).toContain('data-testid="quant-rotation-regime"')
    expect(rotationHtml).toContain('data-regime="invested"')
    expect(rotationHtml).toContain('QQQ')
    expect(rotationHtml).toContain('GLD')
    expect(rotationHtml).toContain('75.00%')

    // Defensive cash regime check
    applyStoreState({ etfRotation: makeEtfRotationResult('defensive_cash') })
    const defensiveHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'rotation' })
    )
    expect(defensiveHtml).toContain('data-regime="defensive_cash"')

    // 3. Backtest sub-tab: 6-KPI strip, SVG equity curve viewBox="0 0 760 220", 3x3 heatmap
    const backtestHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
    )
    expect(backtestHtml).toContain('data-testid="quant-backtest-panel"')
    expect(backtestHtml).toContain('data-backtest-strategy="etf_dual_momentum"')
    expect(backtestHtml).toContain('data-backtest-strategy="ma_trend_filter"')
    expect(backtestHtml).toContain('data-backtest-strategy="dca_periodic"')
    expect(backtestHtml).toContain('data-testid="quant-backtest-kpis"')
    expect(backtestHtml).toContain('viewBox="0 0 760 220"')
    expect(backtestHtml).toContain('data-backtest-series="strategy"')
    expect(backtestHtml).toContain('data-backtest-series="benchmark"')
    expect(backtestHtml).toContain('data-testid="quant-stability-heatmap"')
    expect(backtestHtml).toContain('data-stability-cell="10d / 40d"')
    expect(backtestHtml).toContain('data-stability-cell="20d / 60d"')
    expect(backtestHtml).toContain('data-stability-cell="30d / 80d"')
    expect(backtestHtml).toContain('1.42')

    // 4. MarketIntelView wires quant tab cleanly
    const intelHtml = renderToStaticMarkup(
      React.createElement(MarketIntelView, {
        viewScope: 'investment',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY'
      })
    )
    expect(intelHtml).toContain('data-intel-tab="quant"')
    expect(intelHtml).toContain('data-testid="quant-lab-panel"')
  })

  it('TradingBehaviorPanel renders 5D/20D/60D buy & sell-regret outcomes, Emotion x Strategy matrix, insights, and masks 8362517 fee canary under Privacy Blur', () => {
    const review = makeTradingBehaviorReviewWithCanary()
    applyStoreState({
      tradingBehaviorReview: review,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(TradingBehaviorPanel, {
        viewScope: 'investment',
        groupScopeKey: 'ALL'
      })
    )
    expect(unmaskedHtml).toContain('data-testid="trading-behavior-panel"')
    expect(unmaskedHtml).toContain('data-testid="behavior-friction-strip"')
    expect(unmaskedHtml).toContain('data-testid="behavior-buy-outcomes"')
    expect(unmaskedHtml).toContain('data-buy-horizon="5d"')
    expect(unmaskedHtml).toContain('data-buy-horizon="20d"')
    expect(unmaskedHtml).toContain('data-buy-horizon="60d"')
    expect(unmaskedHtml).toContain('data-testid="behavior-sell-outcomes"')
    expect(unmaskedHtml).toContain('data-sell-horizon="5d"')
    expect(unmaskedHtml).toContain('data-sell-horizon="20d"')
    expect(unmaskedHtml).toContain('data-sell-horizon="60d"')
    expect(unmaskedHtml).toContain('data-testid="behavior-tag-matrix"')
    expect(unmaskedHtml).toContain('Calm and on plan')
    expect(unmaskedHtml).toContain('Chasing gains (FOMO)')
    expect(unmaskedHtml).toContain('data-testid="behavior-insights"')
    expect(unmaskedHtml).toContain('8,362,517')
    expect(unmaskedHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Privacy Blur ON: fee & tax canary 8362517 is completely masked
    applyStoreState({
      tradingBehaviorReview: review,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(TradingBehaviorPanel, {
        viewScope: 'investment',
        groupScopeKey: 'ALL'
      })
    )
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
  })

  it('JournalView exposes sub-view toggle data-journal-tab="behavior" and mounts TradingBehaviorPanel when selected', () => {
    const props = { viewScope: 'investment' as const, groupScopeKey: 'ALL', displayCurrency: 'CNY' as const }
    const defaultHtml = renderToStaticMarkup(React.createElement(JournalView, props))
    expect(defaultHtml).toContain('data-journal-tab="journals"')
    expect(defaultHtml).toContain('data-journal-tab="behavior"')

    applyStoreState({ tradingBehaviorReview: makeTradingBehaviorReviewWithCanary() })
    const behaviorHtml = renderToStaticMarkup(
      React.createElement(JournalView, { ...props, initialSubView: 'behavior' })
    )
    expect(behaviorHtml).toContain('data-testid="trading-behavior-panel"')
  })

  it('DataCapabilityCenterSection renders Sync All Daily K-Lines button inside market-cache-card', () => {
    const cacheStatus: MarketCacheStatus = {
      healthy: true,
      schemaVersion: 1,
      symbolCount: 15,
      totalBars: 2700,
      calendarDaysCount: 365,
      cacheSizeBytes: 786_432,
      walSizeBytes: 0,
      latestSyncedAt: '2026-12-13T08:00:00.000Z',
      rebuiltAt: null,
      symbols: []
    }
    applyStoreState({ marketCacheStatus: cacheStatus, syncingBatchOhlcv: false })
    const html = renderToStaticMarkup(React.createElement(DataCapabilityCenterSection))
    expect(html).toContain('data-testid="market-cache-card"')
    expect(html).toContain('data-testid="market-cache-batch-sync-btn"')
    expect(html).toContain('data-testid="rebuild-market-cache-btn"')
  })

  it('renders all v0.12 UI surfaces cleanly in English with zero Han characters or unresolved interpolation slots', () => {
    const han = /\p{Script=Han}/u
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      preTradeImpact: makePreTradeImpactWithCanary(),
      quantScreener: makeQuantScreenerResult(),
      etfRotation: makeEtfRotationResult('invested'),
      quantBacktest: makeQuantBacktestResult(),
      tradingBehaviorReview: makeTradingBehaviorReviewWithCanary(),
      marketIntelInitialTab: 'quant',
      marketCacheStatus: {
        healthy: true,
        schemaVersion: 1,
        symbolCount: 8,
        totalBars: 1440,
        calendarDaysCount: 180,
        cacheSizeBytes: 524_288,
        walSizeBytes: 0,
        latestSyncedAt: '2026-12-13T08:00:00.000Z',
        rebuiltAt: null,
        symbols: []
      }
    })
    setRendererLocale('en')

    const props = { viewScope: 'investment' as const, groupScopeKey: 'ALL', displayCurrency: 'CNY' as const }
    const surfaces = [
      renderToStaticMarkup(
        React.createElement(PreTradeSimulatorPanel, {
          symbol: 'AAPL',
          market: 'US',
          assetId: 'asset-aapl',
          currency: 'USD'
        })
      ),
      renderToStaticMarkup(React.createElement(QuantLabPanel, { initialSubTab: 'screener' })),
      renderToStaticMarkup(React.createElement(QuantLabPanel, { initialSubTab: 'rotation' })),
      renderToStaticMarkup(React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })),
      renderToStaticMarkup(React.createElement(MarketIntelView, props)),
      renderToStaticMarkup(
        React.createElement(TradingBehaviorPanel, { viewScope: 'investment', groupScopeKey: 'ALL' })
      ),
      renderToStaticMarkup(React.createElement(JournalView, { ...props, initialSubView: 'behavior' })),
      renderToStaticMarkup(React.createElement(DataCapabilityCenterSection))
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(han)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('Pre-Trade Simulator')
    expect(surfaces[0]).toContain('Carry into New Trade')
    expect(surfaces[1]).toContain('Zero-LLM Deterministic Quant Workbench')
    expect(surfaces[2]).toContain('Invested Mode (Momentum Positive)')
    expect(surfaces[3]).toContain('Parameter Stability Heatmap (Overfit Check)')
    expect(surfaces[5]).toContain('Personal Trading Behavior Review')
    expect(surfaces[7]).toContain('Sync All Daily K-Lines')
  })
})
