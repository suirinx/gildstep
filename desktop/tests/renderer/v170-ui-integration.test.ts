import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  type BootstrapState,
  type BrokerNormalizedOptionPosition,
  type BrokerSyncPreviewResult,
  type BrokerWatcherStatusSnapshot,
  type CustomStrategyBacktestResult,
  type CustomStrategyDefinition,
  type CustomStrategyListResult,
  type MultiLensSynthesis,
  type OhlcvBarRecord,
  type ResearchArtifactRecord,
  type SecurityStatus,
  type SymbolCatalystResponse
} from '../../src/shared/types/domain'
import type {
  FolioApi,
  GetCrossAssetContextResult,
  IpcResult,
  RunLocalAgentAnalysisResult
} from '../../src/shared/types/ipc'
import { evaluateMultiLensDisagreementAndRiskOverride } from '../../src/shared/engine/agentTrajectoryEval'
import { buildCrossAssetContextPure } from '../../src/shared/engine/crossAssetContext'
import { toScaledPrice } from '../../src/shared/engine/money'
import { runCustomStrategyBacktestPure } from '../../src/shared/engine/quantLab'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  mergeCustomStrategies
} from '../../src/shared/engine/strategyRegistry'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  EMPTY_SENSITIVE_SLICE,
  INITIAL_SECURITY_STATUS,
  RESET_ASYNC_BUSY_FLAGS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { DossierFundamentalsCatalystsPanel } from '../../src/renderer/components/dossier/DossierFundamentalsCatalystsPanel'
import { QuantLabPanel } from '../../src/renderer/components/quant/QuantLabPanel'
import { BrokerSyncSection } from '../../src/renderer/components/settings/BrokerSyncSection'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const FORBIDDEN_RE = new RegExp(
  `\\b(${['ast' + 'ra', 'ne' + 'on', 'smart' + 'screen'].join('|')})\\b|${'code'}[- ]?${'sign'}`,
  'i'
)

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 2,
  failedAttempts: 0,
  lockedUntilIso: null
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function setLocale(locale: 'zh-CN' | 'en'): void {
  applyStoreState({
    localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
  })
  setRendererLocale(locale)
}

function makeBootstrap(overrides?: Partial<BootstrapState>): BootstrapState {
  return {
    appVersion: '1.7.0',
    activeProfile: 'demo',
    ledgerGeneration: 2,
    dbHealth: {
      state: 'healthy',
      profile: 'demo',
      dbPath: 'data/demo.db',
      engineKind: 'node:sqlite',
      quarantineDir: null,
      writeGate: 'open',
      errorCode: null,
      message: null,
      detectedSchemaVersion: 10,
      expectedSchemaVersion: 10,
      ledgerGeneration: 2
    },
    security: UNLOCKED_SEC,
    settings: DEFAULT_APP_SETTINGS,
    dataSources: [],
    ...overrides
  }
}

function makeCustomStrategy(): CustomStrategyDefinition {
  return {
    strategyId: 'custom_rsi_swing',
    nameEn: 'RSI Swing Reversal',
    nameZh: 'RSI 波段反转策略',
    category: 'mean_reversion',
    minBars: 20,
    requiresFundamentals: false,
    enabled: true,
    descriptionEn: 'Enters when RSI14 <= 45 and exits on strength.',
    descriptionZh: 'RSI14 <= 45 分批介入并在超买区退出。',
    invalidationEn: 'Invalidated on sustained downtrend.',
    invalidationZh: '跌破趋势支撑失效。',
    ruleCombinator: 'all',
    rules: [{ metric: 'rsi14', operator: 'lte', value: 45, weight: 100 }]
  }
}

function makeSyntheticBars(count = 120): OhlcvBarRecord[] {
  const bars: OhlcvBarRecord[] = []
  const startMs = Date.UTC(2026, 0, 2)
  let price = 100
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i / 5) * 4.5 + i * 0.14
    const close = Math.max(50, Number((100 + wave).toFixed(2)))
    const open = i === 0 ? price : Number(((price + close) / 2).toFixed(2))
    const high = Number((Math.max(open, close) * 1.012).toFixed(2))
    const low = Number((Math.min(open, close) * 0.988).toFixed(2))
    const d = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10)
    bars.push({
      market: 'US',
      symbol: 'SPY',
      adjMode: 'qfq',
      barDate: d,
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(close),
      adjCloseScaled: toScaledPrice(close),
      volume: 1_200_000 + i * 1000,
      turnoverMinor: Math.round(close * 1_200_000 * 100),
      currency: 'USD',
      source: 'test_fixture',
      fetchedAt: '2026-12-14T00:00:00Z',
      barStatus: 'confirmed'
    })
    price = close
  }
  return bars
}

function makeSampleCustomBacktest(locale: 'zh-CN' | 'en'): CustomStrategyBacktestResult {
  const strategy = makeCustomStrategy()
  return runCustomStrategyBacktestPure({
    strategy,
    symbol: 'SPY',
    market: 'US',
    bars: makeSyntheticBars(120),
    stopLossPct: 8,
    takeProfitPct: 18,
    executionMode: 'next_open',
    locale,
    nowIso: '2026-12-14T12:00:00Z'
  })
}

function makeSampleCrossAssetContext(): GetCrossAssetContextResult {
  const base = buildCrossAssetContextPure({
    asOfDate: '2026-12-14',
    us10y: { value: 4.62, changeBps: 11 },
    dxy: { value: 105.4, changeBps: 75 },
    vix: { value: 23.1, changeBps: 620 },
    gold: { value: 2680, changeBps: 170 },
    oil: { value: 78.5, changeBps: -40 },
    equityBreadthPct: 44,
    market: 'US',
    sector: 'tech'
  })
  return {
    ...base,
    marketNewsflash: [
      {
        id: 'nf-1',
        title: 'Treasury yields climb after macro inflation release',
        publishedAt: '2026-12-14T07:30:00Z',
        source: 'yahoo_market_rss',
        region: 'global',
        url: 'https://finance.yahoo.com/example',
        category: 'news',
        sentimentHint: 'caution'
      }
    ]
  }
}

function makeSampleMultiLensVeto(): MultiLensSynthesis {
  return evaluateMultiLensDisagreementAndRiskOverride({
    symbol: 'NVDA',
    proposedAction: 'strong_buy',
    proposedConfidence: 'high',
    bullLens: {
      stance: 'bullish',
      score: 84,
      keyArguments: ['AI datacenter demand acceleration', 'Gross margin expansion above 72%']
    },
    bearLens: {
      stance: 'bearish',
      score: 28,
      keyRisks: ['Elevated valuation multiple sensitivity to US10Y', 'Customer capex digestion risk']
    },
    reserveRedlineBreached: true,
    singlePositionWeightPct: 31.5,
    concentrationLimitPct: 25,
    dataConfidence: 'medium',
    degradedDataSources: ['fundamentals_fallback'],
    isExistingHolding: true
  })
}

function makeSampleReport(): ResearchArtifactRecord {
  return {
    id: 'rep-v170',
    profile: 'real',
    provider: 'claude',
    modelLabel: 'claude-local',
    strategyLens: 'rebalance_value',
    scope: 'net_worth',
    groupScopeKey: 'ALL',
    privacyMode: 'privacy_ratio_only',
    asOfDate: '2026-12-14',
    title: 'NVDA Multi-Lens Review',
    summary: 'Cross-asset tightening with reserve redline veto.',
    payload: {
      schemaVersion: 1,
      title: 'NVDA Multi-Lens Review',
      summary: 'Cross-asset tightening with reserve redline veto.',
      marketRegime: 'Tightening',
      portfolioDiagnosis: ['High single-name concentration'],
      actionPlan: ['Hold position until reserve buffer restores'],
      riskWarnings: ['Reserve redline active'],
      signals: [],
      disclaimer: 'For research reference only.'
    },
    rawResponseText: null,
    promptHash: 'hash-v170',
    signalCount: 0,
    createdAt: '2026-12-14T08:00:00Z'
  }
}

function makeOptionPositions(): BrokerNormalizedOptionPosition[] {
  return [
    {
      brokerSymbol: 'AAPL  270115C00230000',
      underlyingSymbol: 'AAPL',
      putCall: 'CALL',
      strikeMinor: 23000,
      expirationDate: '2027-01-15',
      contracts: 2,
      side: 'SHORT',
      strategyHint: 'covered_call',
      marketValueMinor: -124500,
      costBasisMinor: -150000,
      unrealizedPnlMinor: 25500,
      currency: 'USD',
      dteDays: 32
    },
    {
      brokerSymbol: 'MSFT  261218P00400000',
      underlyingSymbol: 'MSFT',
      putCall: 'PUT',
      strikeMinor: 40000,
      expirationDate: '2026-12-18',
      contracts: 1,
      side: 'SHORT',
      strategyHint: 'cash_secured_put',
      marketValueMinor: -42000,
      costBasisMinor: -38000,
      unrealizedPnlMinor: -4000,
      currency: 'USD',
      dteDays: 4
    }
  ]
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
  vi.restoreAllMocks()
})

describe('v1.7.0 Store Slices — Actions, Stale Guards & Lock/Profile Purge', () => {
  it('wires runCustomStrategyBacktest, loadCrossAssetContext, multiLensSynthesis population, and purges cleanly on lock & profile switch', async () => {
    const btResult = makeSampleCustomBacktest('en')
    const crossAsset = makeSampleCrossAssetContext()
    const multiLens = makeSampleMultiLensVeto()
    const agentResult: RunLocalAgentAnalysisResult = {
      report: makeSampleReport(),
      signals: [],
      invalidatedSignalIds: [],
      warnings: [],
      durationMs: 420,
      multiLensSynthesis: multiLens,
      crossAssetContext: crossAsset
    }

    const firstCross = createDeferred<IpcResult<GetCrossAssetContextResult>>()
    const secondCross = createDeferred<IpcResult<GetCrossAssetContextResult>>()
    let crossCalls = 0

    const mockApi = {
      runCustomStrategyBacktest: vi.fn(async () => ({ ok: true as const, data: btResult })),
      getCrossAssetContext: vi.fn(() => {
        crossCalls += 1
        return crossCalls === 1 ? firstCross.promise : secondCross.promise
      }),
      runLocalAgentAnalysis: vi.fn(async () => ({ ok: true as const, data: agentResult })),
      importManualAgentResult: vi.fn(async () => ({ ok: true as const, data: agentResult })),
      listResearchReports: vi.fn(async () => ({ ok: true as const, data: [agentResult.report] })),
      listDecisionSignals: vi.fn(async () => ({ ok: true as const, data: [] })),
      getDecisionSignalStats: vi.fn(async () => ({ ok: true as const, data: null as never })),
      getRiskExposure: vi.fn(async () => ({ ok: true as const, data: null as never })),
      getWatchlistNextActions: vi.fn(async () => ({ ok: true as const, data: [] })),
      lock: vi.fn(async () => ({
        ok: true as const,
        data: { ...UNLOCKED_SEC, isLocked: true, sessionEpoch: 3 }
      })),
      switchProfile: vi.fn(async () => ({ ok: true as const, data: makeBootstrap() }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({ security: UNLOCKED_SEC })

    // 1. Custom strategy backtest action
    const btRes = await store.getState().runCustomStrategyBacktest({
      strategyId: 'custom_rsi_swing',
      symbol: 'SPY',
      market: 'US',
      executionMode: 'next_open'
    })
    expect(btRes?.ok).toBe(true)
    expect(store.getState().customStrategyBacktest).toEqual(btResult)
    expect(store.getState().runningCustomStrategyBacktest).toBe(false)
    expect(store.getState().customStrategyBacktestError).toBeNull()

    // 2. Overlapping loadCrossAssetContext: newer reply wins, stale reply returns null
    const p1 = store.getState().loadCrossAssetContext({ includeNewsflash: true })
    const p2 = store.getState().loadCrossAssetContext({ includeNewsflash: true })
    secondCross.resolve({ ok: true, data: crossAsset })
    expect((await p2)?.ok).toBe(true)
    expect(store.getState().crossAssetContext).toEqual(crossAsset)

    const staleCross: GetCrossAssetContextResult = {
      ...crossAsset,
      macroRegime: 'risk_on'
    }
    firstCross.resolve({ ok: true, data: staleCross })
    expect(await p1).toBeNull()
    expect(store.getState().crossAssetContext?.macroRegime).toBe(crossAsset.macroRegime)
    expect(store.getState().loadingCrossAssetContext).toBe(false)

    // 3. runLocalAgentAnalysis populates latestMultiLensSynthesis & crossAssetContext
    store.setState({ latestMultiLensSynthesis: null, crossAssetContext: null })
    const runRes = await store.getState().runLocalAgentAnalysis({
      provider: 'claude',
      strategyLens: 'rebalance_value'
    })
    expect(runRes?.ok).toBe(true)
    expect(store.getState().latestMultiLensSynthesis).toEqual(multiLens)
    expect(store.getState().crossAssetContext).toEqual(crossAsset)

    // 4. importManualAgentResult also populates latestMultiLensSynthesis & crossAssetContext
    store.setState({ latestMultiLensSynthesis: null, crossAssetContext: null })
    const impRes = await store.getState().importManualAgentResult({
      rawText: '{}',
      strategyLens: 'rebalance_value'
    })
    expect(impRes?.ok).toBe(true)
    expect(store.getState().latestMultiLensSynthesis).toEqual(multiLens)
    expect(store.getState().crossAssetContext).toEqual(crossAsset)

    // 5. Lock purge clears all v1.7.0 sensitive slices & busy flags
    store.setState({
      runningCustomStrategyBacktest: true,
      loadingCrossAssetContext: true,
      customStrategyBacktestError: 'err'
    })
    await store.getState().lockApp()
    const lockedState = store.getState()
    expect(lockedState.customStrategyBacktest).toBeNull()
    expect(lockedState.customStrategyBacktestError).toBeNull()
    expect(lockedState.crossAssetContext).toBeNull()
    expect(lockedState.latestMultiLensSynthesis).toBeNull()
    expect(lockedState.runningCustomStrategyBacktest).toBe(false)
    expect(lockedState.loadingCrossAssetContext).toBe(false)
    expect(EMPTY_SENSITIVE_SLICE.customStrategyBacktest).toBeNull()
    expect(EMPTY_SENSITIVE_SLICE.crossAssetContext).toBeNull()
    expect(EMPTY_SENSITIVE_SLICE.latestMultiLensSynthesis).toBeNull()
    expect(RESET_ASYNC_BUSY_FLAGS.runningCustomStrategyBacktest).toBe(false)
    expect(RESET_ASYNC_BUSY_FLAGS.loadingCrossAssetContext).toBe(false)

    // 6. Profile switch purges all v1.7.0 sensitive slices & busy flags
    store.setState({
      security: UNLOCKED_SEC,
      customStrategyBacktest: btResult,
      customStrategyBacktestError: 'stale err',
      crossAssetContext: crossAsset,
      latestMultiLensSynthesis: multiLens,
      runningCustomStrategyBacktest: true,
      loadingCrossAssetContext: true
    })
    await store.getState().switchProfile('real')
    const switchedState = store.getState()
    expect(switchedState.customStrategyBacktest).toBeNull()
    expect(switchedState.customStrategyBacktestError).toBeNull()
    expect(switchedState.crossAssetContext).toBeNull()
    expect(switchedState.latestMultiLensSynthesis).toBeNull()
    expect(switchedState.runningCustomStrategyBacktest).toBe(false)
    expect(switchedState.loadingCrossAssetContext).toBe(false)
  })
})

describe('v1.7.0 Renderer UI Surfaces — Bilingual, Privacy Mask & Zero-Emoji Gates', () => {
  it.each(['zh-CN', 'en'] as const)(
    'renders Custom Strategy Backtest panel with all 10+ strategies, Recharts dual-line chart, KPIs, walk-forward overfit pill, and privacy mask in %s',
    (locale) => {
      const customDef = makeCustomStrategy()
      const customList: CustomStrategyListResult = {
        builtinCount: BUILTIN_DECLARATIVE_STRATEGIES.length,
        customCount: 1,
        customStrategies: [customDef],
        mergedStrategies: mergeCustomStrategies([customDef])
      }
      const backtest = makeSampleCustomBacktest(locale)

      setLocale(locale)
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false },
        customStrategies: customList,
        customStrategyBacktest: backtest
      })

      const html = renderToStaticMarkup(
        React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
      )

      expect(html).toContain('data-testid="custom-strategy-backtest-panel"')
      expect(html).toContain('data-testid="run-custom-backtest-btn"')
      expect(html).toContain('data-testid="custom-bt-strategy-select"')
      expect(html).toContain('custom_rsi_swing')
      expect(html).toContain('ma_golden_cross')
      expect(html).toContain('data-testid="custom-bt-kpis"')
      expect(html).toContain('data-testid="custom-bt-chart"')
      expect(html).toContain('data-testid="custom-bt-walk-forward"')
      expect(html).toContain('data-testid="custom-bt-overfit-risk"')
      expect(html).toContain(`data-overfit-risk="${backtest.walkForward.overfitRisk}"`)
      expect(html).toContain('data-testid="custom-bt-wf-verdict"')
      expect(html).toContain('SPY')
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(FORBIDDEN_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
        expect(html).toContain('Run Historical + Out-of-Sample Backtest')
      } else {
        expect(html).toContain('运行历史 + 样本外回测')
      }

      // Privacy mask verification
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
      })
      const maskedHtml = renderToStaticMarkup(
        React.createElement(QuantLabPanel, { initialSubTab: 'backtest' })
      )
      expect(maskedHtml).toContain('type="password"')
      expect(maskedHtml).not.toContain('data-testid="custom-bt-quick-pick"')
      expect(maskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(maskedHtml).not.toMatch(HAN_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    'renders Cross-Asset Macro Context card and Multi-Lens Disagreement & Risk Override card in %s with privacy mask compliance',
    (locale) => {
      const crossAsset = makeSampleCrossAssetContext()
      const multiLens = makeSampleMultiLensVeto()

      setLocale(locale)
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false },
        crossAssetContext: crossAsset,
        latestMultiLensSynthesis: multiLens
      })

      const html = renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, {
          reportsOverride: [],
          signalsOverride: [],
          statsOverride: null,
          calibrationOverride: null,
          providersOverride: [],
          configLoadedOverride: true,
          initialNewsflashOpen: true
        })
      )

      // Cross-Asset card assertions
      expect(html).toContain('data-testid="cross-asset-context-card"')
      expect(html).toContain('data-testid="cross-asset-refresh-btn"')
      expect(html).toContain('data-testid="cross-asset-regime-badge"')
      for (const factorId of ['us10y', 'dxy', 'vix', 'gold', 'oil', 'equity_breadth']) {
        expect(html).toContain(`data-testid="cross-asset-factor-${factorId}"`)
      }
      expect(html).toContain('data-testid="cross-asset-transmission-summary"')
      expect(html).toContain('data-testid="cross-asset-newsflash-list"')
      expect(html).toContain('Treasury yields climb after macro inflation release')

      // Multi-Lens Disagreement & Risk Override assertions
      expect(html).toContain('data-testid="multi-lens-synthesis-card"')
      expect(html).toContain('data-testid="multi-lens-disagreement-badge"')
      expect(html).toContain('data-disagreement-level="sharp_conflict"')
      expect(html).toContain('data-testid="multi-lens-risk-override-banner"')
      expect(html).toContain('data-override-severity="veto"')
      expect(html).toContain('data-testid="multi-lens-override-transition"')
      expect(html).toContain('data-testid="multi-lens-bull-card"')
      expect(html).toContain('data-testid="multi-lens-bear-card"')
      expect(html).toContain('data-testid="multi-lens-risk-card"')
      expect(html).toContain('data-testid="multi-lens-disagreement-points"')
      expect(html).toContain('NVDA')
      expect(html).toContain('31.5%')
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(FORBIDDEN_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
        expect(html).toContain('RISK VETO ACTIVE')
      } else {
        expect(html).toContain('风控一票否决已生效')
      }

      // Privacy mask hides personal symbol, concentration %, free-text arguments/reasons & newsflash title
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
      })
      const maskedHtml = renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, {
          reportsOverride: [],
          signalsOverride: [],
          statsOverride: null,
          calibrationOverride: null,
          providersOverride: [],
          configLoadedOverride: true,
          initialNewsflashOpen: true
        })
      )
      expect(maskedHtml).not.toContain('NVDA')
      expect(maskedHtml).not.toContain('31.5%')
      expect(maskedHtml).not.toContain('AI datacenter demand acceleration')
      expect(maskedHtml).not.toContain('Treasury yields climb after macro inflation release')
      expect(maskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(maskedHtml).not.toMatch(HAN_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    'surfaces catalystSentimentSummary tone pill and counts cleanly in DossierFundamentalsCatalystsPanel in %s',
    (locale) => {
      setLocale(locale)
      const catalysts: SymbolCatalystResponse = {
        symbol: 'AAPL',
        market: 'US',
        status: 'ok',
        items: [
          {
            id: 'c1',
            title: 'Quarterly earnings beat consensus',
            publishedAt: '2026-12-10T12:00:00Z',
            source: 'sec_edgar',
            category: 'earnings',
            url: 'https://www.sec.gov/example',
            sentimentHint: 'positive'
          }
        ],
        sourcesTried: ['sec_edgar'],
        degradedReason: null,
        fetchedAt: '2026-12-14T08:00:00Z',
        catalystSentimentSummary: {
          positiveCount: 3,
          cautionCount: 1,
          neutralCount: 2,
          overallTone: 'mixed'
        }
      }

      const html = renderToStaticMarkup(
        React.createElement(DossierFundamentalsCatalystsPanel, {
          locale,
          resolvedSymbol: 'AAPL',
          resolvedMarket: 'US',
          resolvedCurrency: 'USD',
          baseCurrency: 'CNY',
          privacyBlur: false,
          fundamentals: null,
          loadingFundamentals: false,
          onRefreshFundamentals: () => {},
          dataQuality: null,
          ohlcv: null,
          capitalFlow: null,
          catalysts,
          loadingCatalysts: false,
          askingSymbolFollowUp: false,
          onVerifyCatalystsWithAgent: () => {},
          onRefreshCatalysts: () => {},
          quoteSource: (s) => s
        })
      )

      expect(html).toContain('data-testid="dossier-catalysts-sentiment-summary"')
      expect(html).toContain('data-sentiment-tone="mixed"')
      expect(html).toContain('3')
      expect(html).toContain('1')
      expect(html).toContain('2')
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(FORBIDDEN_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
        expect(html).toContain('Tone: Mixed')
      } else {
        expect(html).toContain('催化情绪：多空交织')
      }
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    'renders Schwab https_loopback_self_signed live badge and privacy-masked Read-Only US Options table in %s',
    (locale) => {
      const watcherStatus: BrokerWatcherStatusSnapshot = {
        schwabListener: {
          active: true,
          listening: true,
          listenerMode: 'https_loopback_self_signed',
          bindHost: '127.0.0.1',
          port: 8182,
          callbackUrl: 'https://127.0.0.1:8182/callback',
          manualPasteFallbackAvailable: true,
          notice: null,
          startedAt: '2026-12-14T09:00:00Z',
          expiresAt: '2026-12-14T09:05:00Z'
        },
        firstradeWatcher: {
          watching: false,
          folderPath: null,
          debounceMs: 800,
          startedAt: null,
          lastEventAt: null,
          lastDetectedFileName: null,
          eventsEmittedCount: 0,
          lastError: null
        }
      }

      const preview: BrokerSyncPreviewResult = {
        previewToken: 'tok-v170',
        provider: 'schwab',
        sourceLabel: 'Schwab Trader API',
        targetAccountId: 'acc-1',
        fetchedAt: '2026-12-14T09:01:00Z',
        totalTransactionsParsed: 0,
        newTransactionsCount: 0,
        duplicateTransactionsCount: 0,
        transactions: [],
        positionDiffs: [],
        cashDiffs: [],
        optionPositions: makeOptionPositions(),
        warnings: []
      }

      setLocale(locale)
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false },
        brokerWatcherStatus: watcherStatus,
        brokerSyncPreview: preview
      })

      const html = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'schwab' })
      )

      expect(html).toContain('data-testid="broker-schwab-https-live-badge"')
      expect(html).toContain('data-testid="broker-schwab-manual-fallback-badge"')
      expect(html).toContain('data-listener-mode="https_loopback_self_signed"')
      expect(html).toContain('data-testid="broker-options-readonly-table"')
      expect(html).toContain('data-testid="broker-options-readonly-badge"')
      expect(html).toContain('AAPL')
      expect(html).toContain('MSFT')
      expect(html).toContain(locale === 'en' ? 'Covered Call' : '备兑看涨')
      expect(html).toContain(locale === 'en' ? 'Cash-Secured Put' : '现金担保看跌')
      expect(html).toContain('1,245.00')
      expect(html).toContain('255.00')
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(FORBIDDEN_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
        expect(html).toContain('Read-Only Reference')
      } else {
        expect(html).toContain('只读参考 · 不写入现货账本')
      }

      // Privacy mode strictly masks Market Value & Unrealized P&L with ***
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
      })
      const maskedHtml = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'schwab' })
      )
      expect(maskedHtml).toContain('***')
      expect(maskedHtml).not.toContain('1,245.00')
      expect(maskedHtml).not.toContain('255.00')
      expect(maskedHtml).not.toContain('420.00')
      expect(maskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(maskedHtml).not.toMatch(HAN_RE)
    }
  )
})
