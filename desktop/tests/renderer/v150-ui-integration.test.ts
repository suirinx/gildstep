import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentRunTelemetry,
  AgentStreamEvent,
  BrokerWatcherStatusSnapshot,
  CustomStrategyDefinition,
  CustomStrategyListResult,
  FirstradeDropFolderEvent,
  FundamentalsSnapshotRecord,
  InstrumentDossierData,
  InstrumentStrategiesAndPatternsResult,
  PrewarmFunnelUniverseResult,
  QuantScreenerResult,
  SchwabOAuthCallbackEvent,
  SymbolCatalystResponse
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { runAgentTrajectoryEvalSuite } from '../../src/shared/engine/agentTrajectoryEval'
import { BUILTIN_DECLARATIVE_STRATEGIES, mergeCustomStrategies } from '../../src/shared/engine/strategyRegistry'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  symbolCatalystKey,
  useAppStore,
  type AgentStreamState
} from '../../src/renderer/stores/useAppStore'
import { BrokerDropFolderBanner } from '../../src/renderer/App'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { QuantLabPanel } from '../../src/renderer/components/quant/QuantLabPanel'
import { BrokerSyncSection } from '../../src/renderer/components/settings/BrokerSyncSection'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u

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

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
})

function makeCustomStrategy(): CustomStrategyDefinition {
  return {
    strategyId: 'custom_quality_dip',
    nameEn: 'Quality Dip Watch',
    nameZh: '高质量回踩观察',
    category: 'fundamental',
    minBars: 20,
    requiresFundamentals: true,
    enabled: true,
    descriptionEn: 'Screens quality equities with RSI14 <= 42 and ROE >= 15%.',
    descriptionZh: '筛选 RSI14 <= 42 且 ROE >= 15% 的高质量标的。',
    invalidationEn: 'Invalidated if ROE drops below 10%.',
    invalidationZh: 'ROE 跌破 10% 时失效。',
    ruleCombinator: 'all',
    rules: [
      { metric: 'rsi14', operator: 'lte', value: 42, weight: 50 },
      { metric: 'roe_pct', operator: 'gte', value: 15, weight: 50 }
    ]
  }
}

describe('v1.5.0 Store Lifecycle, Push Events & Lock/Profile Purge', () => {
  it('accumulates agent stream events, runs eval/prewarm/custom strategies/catalysts/watchers, and purges cleanly on lock & switchProfile', async () => {
    const evalSuite = runAgentTrajectoryEvalSuite()
    const customDef = makeCustomStrategy()
    const customList: CustomStrategyListResult = {
      builtinCount: BUILTIN_DECLARATIVE_STRATEGIES.length,
      customCount: 1,
      customStrategies: [customDef],
      mergedStrategies: mergeCustomStrategies([customDef])
    }
    const prewarmRes: PrewarmFunnelUniverseResult = {
      totalTargets: 12,
      alreadyCachedCount: 4,
      syncedCount: 7,
      failedCount: 1,
      skippedCount: 0,
      durationMs: 1250
    }
    const catalystRes: SymbolCatalystResponse = {
      symbol: 'AAPL',
      market: 'US',
      status: 'ok',
      items: [
        {
          id: 'cat-1',
          title: 'SEC Form 10-Q Quarterly Report Filed',
          publishedAt: '2026-12-14T08:00:00Z',
          source: 'sec_edgar',
          category: 'filing',
          url: 'https://www.sec.gov/example',
          sentimentHint: 'positive'
        }
      ],
      sourcesTried: ['sec_edgar'],
      degradedReason: null,
      fetchedAt: '2026-12-14T08:05:00Z'
    }
    const watcherSnap: BrokerWatcherStatusSnapshot = {
      schwabListener: {
        active: true,
        listening: true,
        listenerMode: 'http_loopback',
        bindHost: '127.0.0.1',
        port: 8182,
        callbackUrl: 'http://127.0.0.1:8182/callback',
        manualPasteFallbackAvailable: true,
        notice: null,
        startedAt: '2026-12-14T09:00:00Z',
        expiresAt: '2026-12-14T09:03:00Z'
      },
      firstradeWatcher: {
        watching: true,
        folderPath: 'D:\\Exports\\Firstrade',
        debounceMs: 800,
        startedAt: '2026-12-14T09:00:00Z',
        lastEventAt: null,
        lastDetectedFileName: null,
        eventsEmittedCount: 0,
        lastError: null
      }
    }

    const api = {
      runAgentTrajectoryEval: vi.fn(async () => ({ ok: true as const, data: evalSuite })),
      prewarmFunnelUniverse: vi.fn(async () => ({ ok: true as const, data: prewarmRes })),
      listCustomStrategies: vi.fn(async () => ({ ok: true as const, data: customList })),
      importCustomStrategies: vi.fn(async () => ({
        ok: true as const,
        data: {
          importedCount: 1,
          updatedCount: 0,
          skippedBuiltinCollisionIds: [],
          importedIds: [customDef.strategyId],
          totalCustomCount: 1,
          customStrategies: [customDef],
          mergedStrategies: customList.mergedStrategies
        }
      })),
      deleteCustomStrategy: vi.fn(async () => ({
        ok: true as const,
        data: { deleted: true, strategyId: customDef.strategyId, remainingCustomCount: 0 }
      })),
      exportCustomStrategies: vi.fn(async () => ({
        ok: true as const,
        data: {
          format: 'yaml' as const,
          content: 'formatVersion: 1\nstrategies: []\n',
          count: 1,
          exportedAt: '2026-12-14T09:05:00Z'
        }
      })),
      getSymbolCatalysts: vi.fn(async () => ({ ok: true as const, data: catalystRes })),
      getBrokerWatcherStatus: vi.fn(async () => ({ ok: true as const, data: watcherSnap })),
      startSchwabListener: vi.fn(async () => ({
        ok: true as const,
        data: {
          listening: true,
          listenerMode: 'http_loopback' as const,
          bindHost: '127.0.0.1' as const,
          port: 8182,
          callbackUrl: 'http://127.0.0.1:8182/callback',
          manualPasteFallbackAvailable: true,
          notice: 'Loopback active',
          startedAt: '2026-12-14T09:00:00Z',
          expiresAt: '2026-12-14T09:03:00Z'
        }
      })),
      stopSchwabListener: vi.fn(async () => ({
        ok: true as const,
        data: { ...watcherSnap.schwabListener, active: false, listening: false }
      })),
      setFirstradeWatcher: vi.fn(async () => ({
        ok: true as const,
        data: watcherSnap.firstradeWatcher
      })),
      switchProfile: vi.fn(async () => ({
        ok: true as const,
        data: {
          appVersion: '1.5.0',
          activeProfile: 'demo' as const,
          ledgerGeneration: 2,
          settings: null,
          security: INITIAL_SECURITY_STATUS,
          dbHealth: {
            state: 'healthy' as const,
            profile: 'demo' as const,
            ledgerGeneration: 2,
            dbPath: '',
            schemaVersion: 10,
            writeGate: 'open' as const,
            quarantineDir: null,
            details: null
          },
          dataSources: []
        }
      }))
    } as unknown as FolioApi

    const store = createAppStore(() => api)

    const ev1: AgentStreamEvent = {
      runId: 'run-1',
      kind: 'analysis',
      phase: 'starting',
      provider: 'claude',
      symbol: 'AAPL',
      elapsedMs: 120,
      timestampIso: '2026-12-14T09:00:00Z'
    }
    const ev2: AgentStreamEvent = {
      runId: 'run-1',
      kind: 'analysis',
      phase: 'delta',
      provider: 'claude',
      chunkText: 'Checking fundamentals... ',
      toolName: 'get_symbol_catalysts',
      elapsedMs: 850,
      degradedReasons: ['quotes:fallback_used'],
      timestampIso: '2026-12-14T09:00:01Z'
    }
    const ev3: AgentStreamEvent = {
      runId: 'run-1',
      kind: 'analysis',
      phase: 'delta',
      provider: 'claude',
      chunkText: 'Done.',
      elapsedMs: 1200,
      timestampIso: '2026-12-14T09:00:02Z'
    }

    store.getState().handleAgentStreamEvent(ev1)
    store.getState().handleAgentStreamEvent(ev2)
    store.getState().handleAgentStreamEvent(ev3)

    expect(store.getState().agentStreamState).toMatchObject({
      activeRunId: 'run-1',
      kind: 'analysis',
      phase: 'delta',
      provider: 'claude',
      symbol: 'AAPL',
      liveText: 'Checking fundamentals... Done.',
      toolCalls: ['get_symbol_catalysts'],
      degradedReasons: ['quotes:fallback_used'],
      elapsedMs: 1200
    })

    await store.getState().runAgentTrajectoryEval()
    await store.getState().prewarmFunnelUniverse({ tiers: ['L1_holdings', 'L4_cn_us_sectors'] })
    await store.getState().loadCustomStrategies()
    await store.getState().loadSymbolCatalysts('AAPL', 'US')
    await store.getState().loadBrokerWatcherStatus()

    const dropEv: FirstradeDropFolderEvent = {
      provider: 'firstrade',
      fileName: 'FT_20261214.csv',
      detectedAt: '2026-12-14T09:01:00Z',
      fileSizeBytes: 2048,
      fileExt: '.csv'
    }
    const schwabCb: SchwabOAuthCallbackEvent = {
      code: 'AUTH_CODE_123',
      state: 'STATE_XYZ',
      callbackUrl: 'http://127.0.0.1:8182/callback?code=AUTH_CODE_123&state=STATE_XYZ',
      capturedAt: '2026-12-14T09:02:00Z',
      captureSource: 'loopback_listener'
    }
    store.getState().handleBrokerDropFolderEvent(dropEv)
    store.getState().handleSchwabCallbackEvent(schwabCb)

    expect(store.getState().agentTrajectoryEval?.totalScenarios).toBe(10)
    expect(store.getState().funnelPrewarmState.lastResult?.syncedCount).toBe(7)
    expect(store.getState().customStrategies?.customCount).toBe(1)
    expect(store.getState().symbolCatalystsByKey[symbolCatalystKey('AAPL', 'US')]?.status).toBe('ok')
    expect(store.getState().latestDropFolderEvent?.fileName).toBe('FT_20261214.csv')
    expect(store.getState().latestSchwabCallback?.code).toBe('AUTH_CODE_123')
    expect(store.getState().brokerWatcherStatus?.schwabListener.listening).toBe(false)

    // Profile reload / ledgerGeneration switch must purge all v1.5.0 transient state
    await store.getState().switchProfile('real')
    expect(store.getState().agentStreamState.activeRunId).toBeNull()
    expect(store.getState().agentStreamState.liveText).toBe('')
    expect(store.getState().agentTrajectoryEval).toBeNull()
    expect(store.getState().funnelPrewarmState.lastResult).toBeNull()
    expect(store.getState().customStrategies).toBeNull()
    expect(store.getState().symbolCatalystsByKey).toEqual({})
    expect(store.getState().brokerWatcherStatus).toBeNull()
    expect(store.getState().latestDropFolderEvent).toBeNull()
    expect(store.getState().latestSchwabCallback).toBeNull()

    // Re-populate and verify lock purges cleanly + blocks incoming push events while locked
    store.getState().handleAgentStreamEvent(ev2)
    store.getState().handleBrokerDropFolderEvent(dropEv)
    store.getState().handleSchwabCallbackEvent(schwabCb)
    store.getState().handleLockStateChanged({
      ...INITIAL_SECURITY_STATUS,
      isLockEnabled: true,
      isLocked: true,
      sessionEpoch: 2
    })

    expect(store.getState().agentStreamState.liveText).toBe('')
    expect(store.getState().latestDropFolderEvent).toBeNull()
    expect(store.getState().latestSchwabCallback).toBeNull()

    // Push events arriving while locked must be strictly dropped
    store.getState().handleAgentStreamEvent(ev2)
    store.getState().handleBrokerDropFolderEvent(dropEv)
    store.getState().handleSchwabCallbackEvent(schwabCb)
    expect(store.getState().agentStreamState.liveText).toBe('')
    expect(store.getState().latestDropFolderEvent).toBeNull()
    expect(store.getState().latestSchwabCallback).toBeNull()
  })
})

describe('v1.5.0 Renderer Components Bilingual & Privacy Verification', () => {
  it.each(['zh-CN', 'en'] as const)(
    'renders BrokerDropFolderBanner cleanly in %s and masks filename in privacy mode',
    (locale) => {
      setLocale(locale)
      applyStoreState({
        latestDropFolderEvent: {
          provider: 'firstrade',
          fileName: 'Firstrade_Canary_918273.csv',
          detectedAt: '2026-12-14T09:05:00Z',
          fileSizeBytes: 4096,
          fileExt: '.csv'
        }
      })

      const normalHtml = renderToStaticMarkup(React.createElement(BrokerDropFolderBanner))
      expect(normalHtml).toContain('broker-drop-folder-banner')
      expect(normalHtml).toContain('Firstrade_Canary_918273.csv')
      expect(normalHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(normalHtml).not.toMatch(HAN_RE)

      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
      })
      const blurredHtml = renderToStaticMarkup(React.createElement(BrokerDropFolderBanner))
      expect(blurredHtml).not.toContain('Firstrade_Canary_918273.csv')
      expect(blurredHtml).not.toMatch(EMOJI_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    'renders AgentDecisionWorkbench live stream, telemetry bar and 6-scenario eval summary in %s',
    (locale) => {
      setLocale(locale)
      const evalSuite = runAgentTrajectoryEvalSuite()
      const telemetry: AgentRunTelemetry = {
        runId: 'run-v150',
        provider: 'claude',
        durationMs: 2450,
        streamChunksCount: 14,
        toolCallsCount: 3,
        toolFailuresCount: 0,
        retriesCount: 1,
        degradedDataSources: ['fundamentals:fallback_tencent'],
        guardrailConsistency: 'adjusted',
        guardrailNote: 'Guardrail adjusted: NVDA strong_buy -> buy',
        privacyMode: 'privacy_ratio_only'
      }
      const streamState: AgentStreamState = {
        activeRunId: 'run-v150',
        kind: 'analysis',
        phase: 'delta',
        provider: 'claude',
        symbol: 'NVDA',
        liveText: 'Analyzing NVDA technicals and verified filings...',
        toolCalls: ['get_symbol_catalysts', 'get_fundamentals_snapshot'],
        degradedReasons: ['fundamentals:fallback_tencent'],
        elapsedMs: 1800,
        lastTelemetry: telemetry
      }

      const html = renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, {
          reportsOverride: [],
          signalsOverride: [],
          statsOverride: null,
          calibrationOverride: null,
          providersOverride: [],
          configLoadedOverride: true,
          streamStateOverride: streamState,
          trajectoryEvalOverride: evalSuite
        })
      )

      expect(html).toContain('agent-live-stream-panel')
      expect(html).toContain('agent-run-telemetry-bar')
      expect(html).toContain('data-guardrail-consistency="adjusted"')
      expect(html).toContain('agent-trajectory-eval-panel')
      expect(html).toContain('eval-scenario-bullish_alignment')
      expect(html).toContain('eval-scenario-privacy_ratio_zero_leaks')
      expect(html).toContain('eval-scenario-bounded_tool_retry_guardrail')
      expect(html).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(html).not.toMatch(HAN_RE)
    }
  )

  it.each(['ok', 'empty_confirmed', 'source_failed', 'offline_cache'] as const)(
    'renders AssetReviewDrawer catalysts status "%s" distinctly plus fundamentals provenance',
    (catalystStatus) => {
      setLocale('zh-CN')
      const fundamentals: FundamentalsSnapshotRecord = {
        symbol: 'AAPL',
        market: 'US',
        name: 'Apple Inc.',
        currency: 'USD',
        peTtm: 29.4,
        pbRatio: 38.2,
        dividendYieldPct: 0.45,
        roePct: 145.0,
        totalMarketCap: 3_400_000_000_000,
        floatMarketCap: 3_350_000_000_000,
        valuationBand: 'fair',
        source: 'yahoo_finance',
        offlineFallback: false,
        fetchedAt: '2026-12-14T08:00:00Z',
        fallbackUsed: true,
        fallbackChainTried: ['eastmoney_us', 'yahoo_finance'],
        degradedReason: null
      }
      const strategies: InstrumentStrategiesAndPatternsResult = {
        symbol: 'AAPL',
        market: 'US',
        asOfDate: '2026-12-14',
        confirmedBarCount: 120,
        strategies: [],
        customStrategies: [
          {
            strategyId: 'custom_quality_dip',
            name: 'Quality Dip Watch',
            category: 'fundamental',
            source: 'custom',
            triggered: true,
            score: 88,
            confidence: 'high',
            evidence: ['rsi14=38 lte 42 -> PASS'],
            invalidation: 'ROE < 10%',
            missingDataNotes: []
          }
        ],
        patterns: [],
        fundamentalsUsed: true,
        generatedAt: '2026-12-14T08:00:00Z'
      }
      const dossier: InstrumentDossierData = {
        symbol: 'AAPL',
        market: 'US',
        name: 'Apple Inc.',
        currency: 'USD',
        priceUnit: 'share',
        assetClass: 'equity_us',
        instrumentId: null,
        assetId: null,
        positionSummary: null,
        watchlistItem: null,
        assetReview: null,
        signals: [],
        reports: [],
        matchedIntelItems: [],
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
        latestReportDiff: null
      }

      const catalysts: SymbolCatalystResponse = {
        symbol: 'AAPL',
        market: 'US',
        status: catalystStatus,
        items:
          catalystStatus === 'ok' || catalystStatus === 'offline_cache'
            ? [
                {
                  id: 'cat-sec-1',
                  title: 'Form 8-K Dividend Announcement',
                  publishedAt: '2026-12-14T07:00:00Z',
                  source: 'sec_edgar',
                  category: 'dividend',
                  url: 'https://www.sec.gov/example',
                  sentimentHint: 'positive'
                }
              ]
            : [],
        sourcesTried: ['sec_edgar', 'eastmoney_notice'],
        degradedReason: catalystStatus === 'source_failed' ? 'HTTP 503 timeout' : null,
        fetchedAt: '2026-12-14T08:00:00Z'
      }

      applyStoreState({
        instrumentDossierRequest: { symbol: 'AAPL', market: 'US' },
        instrumentDossierData: dossier,
        instrumentFundamentals: fundamentals,
        instrumentStrategies: strategies,
        askingSymbolFollowUp: true,
        agentStreamState: {
          activeRunId: 'fu-1',
          kind: 'follow_up',
          phase: 'delta',
          provider: 'claude',
          symbol: 'AAPL',
          liveText: 'Verifying dividend catalyst...',
          toolCalls: ['get_symbol_catalysts'],
          degradedReasons: [],
          elapsedMs: 650,
          lastTelemetry: null
        },
        symbolCatalystsByKey: {
          [symbolCatalystKey('AAPL', 'US')]: catalysts
        }
      })

      const html = renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' }))
      expect(html).toContain('dossier-fundamentals-provenance')
      expect(html).toContain('eastmoney_us -&gt; yahoo_finance')
      expect(html).toContain(`data-catalyst-status="${catalystStatus}"`)
      expect(html).toContain('dossier-catalysts-verify-agent-btn')
      expect(html).toContain('dossier-followup-live-stream')
      expect(html).toContain('dossier-strategy-item-custom_quality_dip')
      if (catalystStatus === 'source_failed') {
        expect(html).toContain('dossier-catalysts-source-failed')
      }
      if (catalystStatus === 'empty_confirmed') {
        expect(html).toContain('dossier-catalysts-empty-confirmed')
      }
      expect(html).not.toMatch(EMOJI_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    'renders QuantLabPanel real factor badges, L4 prewarm summary and custom strategy library in %s',
    (locale) => {
      setLocale(locale)
      const customDef = makeCustomStrategy()
      const screener: QuantScreenerResult = {
        strategyId: 'quality_value',
        universeCount: 2,
        qualifiedCount: 2,
        insufficientDataCount: 0,
        computedAt: '2026-12-14T09:00:00Z',
        items: [
          {
            symbol: '600519',
            market: 'CN_A',
            name: 'Kweichow Moutai',
            sourceBucket: 'holding',
            score: 86,
            rank: 1,
            factorScores: {
              trendScore: 80,
              volatilityScore: 85,
              pullbackScore: 82,
              liquidityScore: 90,
              incomeOrYieldScore: 88
            },
            metrics: {
              return20dBps: 450,
              return60dBps: 900,
              annualizedVolBps: 1900,
              drawdown180dPct: -8.5,
              biasMa5Pct: 1.2,
              rsi14: 48,
              buyZoneSignal: 'trend_pullback'
            },
            whySelected: ['ROE strong'],
            whyCaution: [],
            barCount: 180,
            asOfDate: '2026-12-14',
            factorSource: 'real_fundamentals',
            fundamentalHighlights: ['PE-TTM 21.4', 'ROE 31.2%', 'Yield 3.1%']
          },
          {
            symbol: '510300',
            market: 'CN_ETF',
            name: 'CSI 300 ETF',
            sourceBucket: 'builtin_etf',
            score: 71,
            rank: 2,
            factorScores: {
              trendScore: 72,
              volatilityScore: 74,
              pullbackScore: 69,
              liquidityScore: 88,
              incomeOrYieldScore: 60
            },
            metrics: {
              return20dBps: 120,
              return60dBps: 310,
              annualizedVolBps: 1500,
              drawdown180dPct: -5.0,
              biasMa5Pct: 0.4,
              rsi14: 51,
              buyZoneSignal: 'neutral'
            },
            whySelected: ['Liquid ETF'],
            whyCaution: [],
            barCount: 180,
            asOfDate: '2026-12-14',
            factorSource: 'price_heuristic_fallback'
          }
        ]
      }

      applyStoreState({
        quantScreener: screener,
        funnelPrewarmState: {
          loading: false,
          lastResult: {
            totalTargets: 15,
            alreadyCachedCount: 5,
            syncedCount: 9,
            failedCount: 1,
            skippedCount: 0,
            durationMs: 2200
          },
          error: null
        },
        customStrategies: {
          builtinCount: BUILTIN_DECLARATIVE_STRATEGIES.length,
          customCount: 1,
          customStrategies: [customDef],
          mergedStrategies: mergeCustomStrategies([customDef])
        }
      })

      const screenerHtml = renderToStaticMarkup(
        React.createElement(QuantLabPanel, {
          initialSubTab: 'screener',
          initialCustomStrategiesOpen: true
        })
      )
      expect(screenerHtml).toContain('quant-factor-source-600519')
      expect(screenerHtml).toContain('data-factor-source="real_fundamentals"')
      expect(screenerHtml).toContain('quant-fundamental-highlights-600519')
      expect(screenerHtml).toContain('PE-TTM 21.4')
      expect(screenerHtml).toContain('data-factor-source="price_heuristic_fallback"')
      expect(screenerHtml).toContain('custom-strategies-panel')
      expect(screenerHtml).toContain('strategy-lib-item-ma_golden_cross')
      expect(screenerHtml).toContain('strategy-lib-item-custom_quality_dip')
      expect(screenerHtml).toContain('custom-strat-delete-custom_quality_dip')
      expect(screenerHtml).not.toContain('custom-strat-delete-ma_golden_cross')
      expect(screenerHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(screenerHtml).not.toMatch(HAN_RE)

      const funnelHtml = renderToStaticMarkup(
        React.createElement(QuantLabPanel, { initialSubTab: 'funnel' })
      )
      expect(funnelHtml).toContain('funnel-prewarm-btn')
      expect(funnelHtml).toContain('funnel-prewarm-summary')
      expect(funnelHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(funnelHtml).not.toMatch(HAN_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    'renders BrokerSyncSection Schwab loopback listener + auto-filled callback URL and Firstrade watcher cleanly in %s',
    (locale) => {
      setLocale(locale)
      applyStoreState({
        brokerWatcherStatus: {
          schwabListener: {
            active: true,
            listening: true,
            listenerMode: 'http_loopback',
            bindHost: '127.0.0.1',
            port: 8182,
            callbackUrl: 'http://127.0.0.1:8182/callback',
            manualPasteFallbackAvailable: true,
            notice: 'Listening on loopback',
            startedAt: '2026-12-14T09:00:00Z',
            expiresAt: '2026-12-14T09:03:00Z'
          },
          firstradeWatcher: {
            watching: true,
            folderPath: 'D:\\Exports\\Firstrade',
            debounceMs: 800,
            startedAt: '2026-12-14T09:00:00Z',
            lastEventAt: '2026-12-14T09:04:00Z',
            lastDetectedFileName: 'FT_Drop_Canary_7722.csv',
            eventsEmittedCount: 1,
            lastError: null
          }
        },
        latestSchwabCallback: {
          code: 'SCHWAB_SECRET_CODE_9988',
          state: 'STATE_9988',
          callbackUrl: 'http://127.0.0.1:8182/callback?code=SCHWAB_SECRET_CODE_9988&state=STATE_9988',
          capturedAt: '2026-12-14T09:02:00Z',
          captureSource: 'loopback_listener'
        },
        latestDropFolderEvent: {
          provider: 'firstrade',
          fileName: 'FT_Drop_Canary_7722.csv',
          detectedAt: '2026-12-14T09:04:00Z',
          fileSizeBytes: 1024,
          fileExt: '.csv'
        }
      })

      const schwabHtml = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'schwab' })
      )
      expect(schwabHtml).toContain('broker-schwab-listener-toggle-btn')
      expect(schwabHtml).toContain('broker-schwab-listener-status')
      expect(schwabHtml).toContain('data-listening="true"')
      expect(schwabHtml).toContain('broker-schwab-callback-url-input')
      expect(schwabHtml).toContain('SCHWAB_SECRET_CODE_9988')
      expect(schwabHtml).toContain('broker-schwab-callback-captured-badge')
      expect(schwabHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(schwabHtml).not.toMatch(HAN_RE)

      const firstradeHtml = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' })
      )
      expect(firstradeHtml).toContain('broker-firstrade-watcher-toggle')
      expect(firstradeHtml).toContain('data-watching="true"')
      expect(firstradeHtml).toContain('broker-firstrade-detected-event')
      expect(firstradeHtml).toContain('FT_Drop_Canary_7722.csv')
      expect(firstradeHtml).toContain('broker-firstrade-instant-preview-btn')
      expect(firstradeHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(firstradeHtml).not.toMatch(HAN_RE)

      // Privacy blur must hide both Schwab callback secret URL and Firstrade filename
      applyStoreState({
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
      })
      const blurredSchwab = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'schwab' })
      )
      expect(blurredSchwab).toContain('broker-schwab-callback-url-masked')
      expect(blurredSchwab).not.toContain('SCHWAB_SECRET_CODE_9988')

      const blurredFirstrade = renderToStaticMarkup(
        React.createElement(BrokerSyncSection, { initialProvider: 'firstrade' })
      )
      expect(blurredFirstrade).not.toContain('FT_Drop_Canary_7722.csv')
    }
  )
})
