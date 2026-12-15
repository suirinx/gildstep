import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SCREENING_FUNNEL_TIERS,
  US_SECTOR_PRESETS,
  type MarketBreadthAndSectorsSnapshot,
  type QuantBacktestResult,
  type ScreeningFunnelResult,
  type WalkForwardSplitSummary,
  type WatchlistItemRecord
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { toMinorUnits } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { MarketBreadthPanel } from '../../src/renderer/components/v13/MarketBreadthPanel'
import { MarketIntelView } from '../../src/renderer/views/MarketIntelView'
import { QuantLabPanel } from '../../src/renderer/components/quant/QuantLabPanel'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeMarketBreadthSnapshot(
  overrides: Partial<MarketBreadthAndSectorsSnapshot> = {}
): MarketBreadthAndSectorsSnapshot {
  return {
    fetchedAt: '2026-12-14T06:15:00.000Z',
    offlineFallback: false,
    breadth: [
      {
        market: 'CN_A',
        risingCount: 3120,
        fallingCount: 1840,
        flatCount: 160,
        aboveMa20Pct: 62.5,
        aboveMa60Pct: 54.2,
        newHigh60dCount: 148,
        newLow60dCount: 39,
        breadthScore: 71,
        regimeNote: 'Broad participation above MA20 and MA60 across A-shares.'
      },
      {
        market: 'US',
        risingCount: 2890,
        fallingCount: 2110,
        flatCount: 95,
        aboveMa20Pct: 58.4,
        aboveMa60Pct: 61.8,
        newHigh60dCount: 212,
        newLow60dCount: 64,
        breadthScore: 66,
        regimeNote: 'US megacap and equal-weight breadth remain constructive.'
      }
    ],
    sectors: [
      {
        code: 'BK0475',
        name: 'Semiconductors',
        kind: 'industry',
        changePct: 2.84,
        mainNetInflow: 8362517,
        leadingStockName: 'SMIC',
        leadingStockSymbol: '688981',
        risingCount: 92,
        fallingCount: 14,
        userExposureBps: 1450,
        userDirectSymbols: ['600519', '688981'],
        userLookThroughOverlap: true
      },
      {
        code: 'BK0428',
        name: 'Utilities',
        kind: 'industry',
        changePct: -0.65,
        mainNetInflow: -1250000,
        leadingStockName: 'Yangtze Power',
        leadingStockSymbol: '600900',
        risingCount: 18,
        fallingCount: 41,
        userExposureBps: 0,
        userDirectSymbols: [],
        userLookThroughOverlap: false
      }
    ],
    concepts: [
      {
        code: 'BK1040',
        name: 'AI Computing',
        kind: 'concept',
        changePct: 3.42,
        mainNetInflow: 4820000,
        leadingStockName: 'Cambricon',
        leadingStockSymbol: '688256',
        risingCount: 64,
        fallingCount: 9,
        userExposureBps: 820,
        userDirectSymbols: ['510300'],
        userLookThroughOverlap: true
      }
    ],
    dataQuality: {
      source: 'eastmoney_boards',
      identityKey: 'market:breadth_sectors',
      asOfDate: '2026-12-14',
      fetchedAt: '2026-12-14T06:15:00.000Z',
      lastSuccessAt: '2026-12-14T06:15:00.000Z',
      status: 'fresh',
      coveragePct: 96,
      warnings: ['Ref canary 8362517 delayed board feed notice']
    },
    ...overrides
  }
}

function makeScreeningFunnelResult(
  overrides: Partial<ScreeningFunnelResult> = {}
): ScreeningFunnelResult {
  return {
    executedAt: '2026-12-14T06:20:00.000Z',
    tiersIncluded: [...SCREENING_FUNNEL_TIERS],
    usSector: 'tech_semi',
    strategyFilter: 'all',
    totalUniverseCount: 50,
    coveredWithBarsCount: 38,
    coveragePct: 76.0,
    skippedInsufficientCount: 12,
    reserveWindowDays: 30,
    personalRealInvestableBaseMinor: toMinorUnits(8362517, 'CNY'),
    degradedNotes: [
      '12 symbols lacked 60 confirmed daily bars; personal buffer ref 8362517'
    ],
    candidates: [
      {
        symbol: 'NVDA',
        market: 'US',
        name: 'NVIDIA Corp.',
        sectorTag: 'tech_semi',
        tier: 'L4_cn_us_sectors',
        strategyScore: 86,
        matchedStrategies: ['ma_golden_cross', 'vcp_breakout'],
        buyZoneSignal: 'trend_pullback',
        latestClose: 142.5,
        rsi14: 56.4,
        userAlreadyHeld: true,
        userWeightBps: 1230,
        lookThroughOverlapBps: 620,
        reserveSafetyStatus: 'safe',
        dataDate: '2026-12-13',
        reasons: ['Confirmed VCP pullback; canary 8362517'],
        cautions: ['High beta vs SPX; ref 8362517']
      },
      {
        symbol: 'AVGO',
        market: 'US',
        name: 'Broadcom Inc.',
        sectorTag: 'tech_semi',
        tier: 'L4_cn_us_sectors',
        strategyScore: 74,
        matchedStrategies: ['growth_quality'],
        buyZoneSignal: 'breakout_watch',
        latestClose: 188.2,
        rsi14: 61.2,
        userAlreadyHeld: false,
        userWeightBps: 0,
        lookThroughOverlapBps: 0,
        reserveSafetyStatus: 'caution',
        dataDate: '2026-12-13',
        reasons: ['Steady free-cash-flow margin'],
        cautions: []
      },
      {
        symbol: '510300',
        market: 'CN_ETF',
        name: 'CSI 300 ETF',
        sectorTag: 'broad_index',
        tier: 'L3_core_etfs',
        strategyScore: 68,
        matchedStrategies: ['low_vol_dividend'],
        buyZoneSignal: 'neutral',
        latestClose: 4.12,
        rsi14: 49.8,
        userAlreadyHeld: false,
        userWeightBps: 0,
        lookThroughOverlapBps: 0,
        reserveSafetyStatus: 'shortfall',
        dataDate: '2026-12-13',
        reasons: ['Low realized volatility'],
        cautions: []
      }
    ],
    ...overrides
  }
}

function makeWalkForward(
  overrides: Partial<WalkForwardSplitSummary> = {}
): WalkForwardSplitSummary {
  return {
    splitDate: '2026-08-20',
    inSampleReturnBps: 1420,
    inSampleSharpe: 1.48,
    outOfSampleReturnBps: 610,
    outOfSampleSharpe: 1.22,
    outOfSampleMaxDrawdownBps: -435,
    degradationRatio: 0.82,
    robustnessVerdict: 'robust',
    ...overrides
  }
}

function makeQuantBacktestWithWalkForward(
  walkForward: WalkForwardSplitSummary | null = makeWalkForward()
): QuantBacktestResult {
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
      { date: '2026-06-01', strategyNav: 1.09, benchmarkNav: 1.05, drawdownBps: -210 },
      { date: '2026-08-20', strategyNav: 1.142, benchmarkNav: 1.078, drawdownBps: -120 },
      { date: '2026-12-12', strategyNav: 1.184, benchmarkNav: 1.112, drawdownBps: 0 }
    ],
    parameterStability: [
      {
        paramLabel: '20d / 60d',
        paramValueA: 20,
        paramValueB: 60,
        cagrBps: 1960,
        sharpeRatio: 1.42,
        maxDrawdownBps: -680
      }
    ],
    walkForward,
    disclaimer: 'Historical backtest is for deterministic rule research only.',
    computedAt: '2026-12-14T06:25:00.000Z'
  }
}

describe('v1.3.0 Wave 2 Track C — Market Breadth & Sector Exposure, 5-Tier Screening Funnel & Walk-Forward Backtest UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      ...originalStoreInitial,
      security: INITIAL_SECURITY_STATUS
    })
  })

  it('MarketBreadthPanel renders CN_A & US breadth stats, side-by-side Industry & Concept tables, personal exposure & look-through badges, and wires store refresh IPC', async () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      marketBreadthSectors: null,
      loadingBreadthSectors: false,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const emptyHtml = renderToStaticMarkup(React.createElement(MarketBreadthPanel))
    expect(emptyHtml).toContain('data-testid="market-breadth-panel"')
    expect(emptyHtml).toContain('data-testid="market-breadth-empty"')
    expect(emptyHtml).toContain('data-testid="market-breadth-refresh-btn"')

    const snapshot = makeMarketBreadthSnapshot({ offlineFallback: true })
    applyStoreState({ marketBreadthSectors: snapshot })

    const html = renderToStaticMarkup(React.createElement(MarketBreadthPanel))
    expect(html).toContain('data-testid="market-breadth-stats"')
    expect(html).toContain('data-testid="market-breadth-card-CN_A"')
    expect(html).toContain('data-testid="market-breadth-card-US"')
    expect(html).toContain('62.50%')
    expect(html).toContain('54.20%')
    expect(html).toContain('148')
    expect(html).toContain('39')
    expect(html).toContain('3,120')
    expect(html).toContain('1,840')
    expect(html).toContain('71/100')
    expect(html).toContain('66/100')
    expect(html).toContain('data-testid="sector-rankings-grid"')
    expect(html).toContain('data-testid="sector-table-industry"')
    expect(html).toContain('data-testid="sector-table-concept"')
    expect(html).toContain('Industry Sectors')
    expect(html).toContain('Concept Themes')
    expect(html).toContain('Semiconductors')
    expect(html).toContain('AI Computing')
    expect(html).toContain('688981')
    expect(html).toContain('data-testid="sector-exposure-badge-BK0475"')
    expect(html).toContain('14.50%')
    expect(html).toContain('data-testid="sector-lookthrough-badge-BK0475"')
    expect(html).toContain('Look-Through')
    expect(html).toContain('Degraded')

    // Store IPC wiring for forceRefresh
    const api = {
      getMarketBreadthAndSectors: vi.fn(async () => ({ ok: true as const, data: snapshot }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const res = await store.getState().loadMarketBreadthSectors({ forceRefresh: true })
    expect(res?.ok).toBe(true)
    expect(api.getMarketBreadthAndSectors).toHaveBeenCalledWith({ forceRefresh: true })
    expect(store.getState().marketBreadthSectors?.sectors).toHaveLength(2)
  })

  it('MarketBreadthPanel strictly masks 8362517 inflow canary, personal exposure %, direct symbols, and warning canaries under Privacy Blur', () => {
    const snapshot = makeMarketBreadthSnapshot()
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      marketBreadthSectors: snapshot,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(React.createElement(MarketBreadthPanel))
    expect(unmaskedHtml).toContain('8,362,517')
    expect(unmaskedHtml).toContain('14.50%')
    expect(unmaskedHtml).toContain('600519')
    expect(unmaskedHtml).toContain('8362517')

    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(React.createElement(MarketBreadthPanel))
    expect(maskedHtml).toContain('data-testid="market-breadth-stats"')
    expect(maskedHtml).toContain('data-testid="sector-rankings-grid"')
    expect(maskedHtml).toContain('Look-Through')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
    expect(maskedHtml).not.toContain('14.50%')
    expect(maskedHtml).not.toContain('8.20%')
    expect(maskedHtml).not.toContain('600519')
  })

  it('MarketIntelView exposes Sectors & Breadth tab alongside existing tabs and mounts MarketBreadthPanel cleanly', () => {
    const props = {
      viewScope: 'investment' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      marketBreadthSectors: makeMarketBreadthSnapshot(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const defaultHtml = renderToStaticMarkup(React.createElement(MarketIntelView, props))
    // Progressive disclosure: quant tab is hidden by default when advancedModules.quantLab=false
    expect(defaultHtml).not.toContain('data-intel-tab="quant"')
    expect(defaultHtml).toContain('data-intel-tab="breadth"')
    expect(defaultHtml).toContain('Sectors &amp; Breadth')

    // Enabling advancedModules.quantLab reveals the Quant Lab tab immediately
    applyStoreState({
      advancedModules: {
        quantLab: true,
        shortTerm: false,
        kol13f: false,
        alertsJournalNav: false
      }
    })
    const quantEnabledHtml = renderToStaticMarkup(React.createElement(MarketIntelView, props))
    expect(quantEnabledHtml).toContain('data-intel-tab="quant"')
    expect(quantEnabledHtml).toContain('data-intel-tab="breadth"')

    const breadthHtml = renderToStaticMarkup(
      React.createElement(MarketIntelView, { ...props, initialTab: 'breadth' })
    )
    expect(breadthHtml).toContain('data-intel-tab="breadth"')
    expect(breadthHtml).toContain('data-testid="market-breadth-panel"')
    expect(breadthHtml).toContain('data-testid="sector-rankings-grid"')
  })

  it('QuantLabPanel 5-Tier Controlled Screening Funnel renders tier checkboxes, US sector presets, coverage disclosure, overlap/reserve badges, and 1-click Add to Watchlist wiring', async () => {
    const existingWatch: WatchlistItemRecord = {
      id: 'wl-avgo',
      instrumentId: null,
      market: 'US',
      symbol: 'AVGO',
      name: 'Broadcom Inc.',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      triggerStatus: 'watching',
      latestPriceScaled: null,
      targetBuyPriceScaled: null,
      latestQuoteAt: null,
      drawdownFromHighBps: null,
      high52wPriceScaled: null,
      thesisNote: null,
      strategyTag: null,
      alertRuleId: null,
      createdAt: '2026-12-14',
      updatedAt: '2026-12-14'
    }

    const funnel = makeScreeningFunnelResult()
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      screeningFunnelResult: funnel,
      watchlistItems: [existingWatch],
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'funnel' })
    )
    expect(html).toContain('data-quant-tab="funnel"')
    expect(html).toContain('data-testid="screening-funnel-panel"')
    for (const tier of SCREENING_FUNNEL_TIERS) {
      expect(html).toContain(`data-testid="funnel-tier-${tier}"`)
    }
    expect(html).toContain('data-testid="funnel-us-sector-select"')
    for (const preset of US_SECTOR_PRESETS) {
      expect(html).toContain(`value="${preset}"`)
    }
    expect(html).toContain('data-testid="funnel-run-btn"')
    expect(html).toContain('data-testid="funnel-coverage-bar"')
    expect(html).toContain('38 / 50')
    expect(html).toContain('76.0%')
    expect(html).toContain('data-testid="funnel-degraded-notes"')
    expect(html).toContain('data-testid="funnel-candidates-table"')
    expect(html).toContain('data-testid="funnel-row-NVDA"')
    expect(html).toContain('data-testid="funnel-overlap-NVDA"')
    expect(html).toContain('18.50%')
    expect(html).toContain('data-testid="funnel-lookthrough-NVDA"')
    expect(html).toContain('6.20%')
    expect(html).toContain('data-testid="funnel-reserve-NVDA"')
    expect(html).toContain('data-reserve-status="safe"')
    expect(html).toContain('Reserve Safe')
    expect(html).toContain('data-reserve-status="caution"')
    expect(html).toContain('Reserve Caution')
    expect(html).toContain('data-reserve-status="shortfall"')
    expect(html).toContain('Reserve Shortfall')
    expect(html).toContain('data-testid="funnel-add-watchlist-NVDA"')
    expect(html).toContain('Add to Watchlist')
    expect(html).toContain('data-testid="funnel-open-dossier-NVDA"')
    // AVGO is already in watchlist -> button disabled with Watchlist label
    expect(html).toMatch(/data-testid="funnel-add-watchlist-AVGO"[^>]*disabled=""/)

    // Store IPC wiring for runScreeningFunnel & addWatchlistItem
    const createdWatch: WatchlistItemRecord = {
      ...existingWatch,
      id: 'wl-nvda',
      symbol: 'NVDA',
      name: 'NVIDIA Corp.'
    }
    const api = {
      runScreeningFunnel: vi.fn(async () => ({ ok: true as const, data: funnel })),
      addWatchlistItem: vi.fn(async () => ({ ok: true as const, data: createdWatch }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const runRes = await store.getState().runScreeningFunnel({
      tiers: ['L1_holdings', 'L4_cn_us_sectors'],
      usSector: 'tech_semi'
    })
    expect(runRes?.ok).toBe(true)
    expect(api.runScreeningFunnel).toHaveBeenCalledWith({
      tiers: ['L1_holdings', 'L4_cn_us_sectors'],
      usSector: 'tech_semi'
    })
    expect(store.getState().screeningFunnelResult?.candidates).toHaveLength(3)

    const addRes = await store.getState().addWatchlistItem({
      market: 'US',
      symbol: 'NVDA',
      name: 'NVIDIA Corp.',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })
    expect(addRes?.ok).toBe(true)
    expect(store.getState().watchlistItems.some((w) => w.symbol === 'NVDA')).toBe(true)
  })

  it('QuantLabPanel 5-Tier Screening Funnel masks 8362517 investable cash, overlap weights, and note canaries under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      screeningFunnelResult: makeScreeningFunnelResult(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'funnel' })
    )
    expect(unmaskedHtml).toContain('8,362,517')
    expect(unmaskedHtml).toContain('18.50%')
    expect(unmaskedHtml).toContain('6.20%')

    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'funnel' })
    )
    expect(maskedHtml).toContain('data-testid="funnel-coverage-bar"')
    expect(maskedHtml).toContain('38 / 50')
    expect(maskedHtml).toContain('Reserve Safe')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
    expect(maskedHtml).not.toContain('18.50%')
    expect(maskedHtml).not.toContain('6.20%')
  })

  it('QuantLabPanel Backtest renders Walk-Forward Out-of-Sample toggle & Robustness Card for robust, moderate, and overfit verdicts and wires enableWalkForward IPC', async () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      quantBacktest: makeQuantBacktestWithWalkForward(makeWalkForward({ robustnessVerdict: 'robust' })),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const robustHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
    )
    expect(robustHtml).toContain('data-testid="walk-forward-toggle"')
    expect(robustHtml).toContain('Enable Walk-Forward Out-of-Sample Check')
    expect(robustHtml).toContain('data-testid="walk-forward-card"')
    expect(robustHtml).toContain('data-testid="walk-forward-split-date"')
    expect(robustHtml).toContain('2026-08-20')
    expect(robustHtml).toContain('data-testid="walk-forward-in-sample"')
    expect(robustHtml).toContain('+14.20%')
    expect(robustHtml).toContain('1.48')
    expect(robustHtml).toContain('data-testid="walk-forward-out-sample"')
    expect(robustHtml).toContain('+6.10%')
    expect(robustHtml).toContain('1.22')
    expect(robustHtml).toContain('-4.35%')
    expect(robustHtml).toContain('data-verdict="robust"')
    expect(robustHtml).toContain('Robust')

    // Moderate verdict
    applyStoreState({
      quantBacktest: makeQuantBacktestWithWalkForward(
        makeWalkForward({ robustnessVerdict: 'moderate', degradationRatio: 0.52 })
      )
    })
    const moderateHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
    )
    expect(moderateHtml).toContain('data-verdict="moderate"')
    expect(moderateHtml).toContain('Moderate Degradation')

    // Overfit risk verdict
    applyStoreState({
      quantBacktest: makeQuantBacktestWithWalkForward(
        makeWalkForward({
          robustnessVerdict: 'overfit_risk',
          outOfSampleReturnBps: -310,
          outOfSampleSharpe: -0.25,
          degradationRatio: 0.12
        })
      )
    })
    const overfitHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
    )
    expect(overfitHtml).toContain('data-verdict="overfit_risk"')
    expect(overfitHtml).toContain('Overfit Risk')

    // Absent walkForward hides card cleanly while keeping toggle visible
    applyStoreState({ quantBacktest: makeQuantBacktestWithWalkForward(null) })
    const noWfHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
    )
    expect(noWfHtml).toContain('data-testid="walk-forward-toggle"')
    expect(noWfHtml).not.toContain('data-testid="walk-forward-card"')

    // Store IPC wiring passes enableWalkForward
    const btWithWf = makeQuantBacktestWithWalkForward(makeWalkForward())
    const api = {
      runQuantBacktest: vi.fn(async () => ({ ok: true as const, data: btWithWf }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const btRes = await store.getState().runQuantBacktest({
      strategyId: 'etf_dual_momentum',
      commissionBps: 10,
      slippageBps: 5,
      enableWalkForward: true
    })
    expect(btRes?.ok).toBe(true)
    expect(api.runQuantBacktest).toHaveBeenCalledWith(
      expect.objectContaining({ enableWalkForward: true })
    )
    expect(store.getState().quantBacktest?.walkForward?.splitDate).toBe('2026-08-20')
  })

  it('renders all v1.3.0 Discovery UI surfaces cleanly in English with zero Han characters, zero Emoji icons, and zero unresolved interpolation slots', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      marketBreadthSectors: makeMarketBreadthSnapshot(),
      screeningFunnelResult: makeScreeningFunnelResult(),
      quantBacktest: makeQuantBacktestWithWalkForward(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const props = {
      viewScope: 'investment' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }

    const surfaces = [
      renderToStaticMarkup(React.createElement(MarketBreadthPanel)),
      renderToStaticMarkup(React.createElement(MarketIntelView, { ...props, initialTab: 'breadth' })),
      renderToStaticMarkup(React.createElement(QuantLabPanel, { initialSubTab: 'funnel' })),
      renderToStaticMarkup(React.createElement(QuantLabPanel, { initialSubTab: 'backtest' }))
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(HAN_RE)
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('Sector Board Rankings &amp; Market Breadth')
    expect(surfaces[1]).toContain('Sectors &amp; Breadth')
    expect(surfaces[2]).toContain('5-Tier Controlled Screening Funnel')
    expect(surfaces[2]).toContain('Tech &amp; Semiconductors')
    expect(surfaces[3]).toContain('Walk-Forward Out-of-Sample Validation')
  })

  it('renders all v1.3.0 Discovery UI surfaces cleanly in Simplified Chinese with zero Emoji icons and zero unresolved slots', () => {
    applyStoreState({
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' },
      marketBreadthSectors: makeMarketBreadthSnapshot(),
      screeningFunnelResult: makeScreeningFunnelResult(),
      quantBacktest: makeQuantBacktestWithWalkForward(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('zh-CN')

    const props = {
      viewScope: 'investment' as const,
      groupScopeKey: 'ALL',
      displayCurrency: 'CNY' as const
    }

    const breadthHtml = renderToStaticMarkup(
      React.createElement(MarketIntelView, { ...props, initialTab: 'breadth' })
    )
    const funnelHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'funnel' })
    )
    const backtestHtml = renderToStaticMarkup(
      React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
    )

    for (const html of [breadthHtml, funnelHtml, backtestHtml]) {
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(breadthHtml).toContain('板块与市场宽度')
    expect(breadthHtml).toContain('板块涨跌榜与市场结构宽度')
    expect(breadthHtml).toContain('行业板块')
    expect(breadthHtml).toContain('概念题材')
    expect(breadthHtml).toContain('我的敞口')
    expect(breadthHtml).toContain('穿透重叠')
    expect(funnelHtml).toContain('五层受控筛选漏斗')
    expect(funnelHtml).toContain('美股行业过滤')
    expect(funnelHtml).toContain('预留安全')
    expect(funnelHtml).toContain('加入观察池')
    expect(backtestHtml).toContain('Walk-Forward 样本外稳健性校验')
    expect(backtestHtml).toContain('稳健')
  })
})
