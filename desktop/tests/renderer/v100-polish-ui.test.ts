import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  FundamentalsSnapshotRecord,
  FundamentalsValuationBand,
  InstrumentDossierData,
  LocalAgentConfigRecord,
  MacroRiskIndicatorsSnapshot,
  OcrWatchlistCandidate,
  SymbolFollowUpResult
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
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'

const originalStoreInitial = { ...useAppStore.getInitialState() }

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeDossier(symbol = '600519', name = 'Kweichow Moutai'): InstrumentDossierData {
  return {
    symbol,
    name,
    market: 'CN_A',
    currency: 'CNY',
    priceUnit: 'share',
    assetClass: 'equity_cn',
    assetId: 'asset-600519',
    instrumentId: 'inst-600519',
    watchlistItem: null,
    positionSummary: null,
    assetReview: null,
    signals: [],
    reports: [],
    latestReportDiff: null,
    multiLensConsensus: {
      symbol,
      market: 'CN_A',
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
    pbRatio: 6.2,
    dividendYieldPct: 3.48,
    roePct: 31.25,
    totalMarketCap: 8362517,
    floatMarketCap: 8362517,
    valuationBand: 'undervalued',
    source: 'eastmoney_push2',
    offlineFallback: false,
    fetchedAt: '2026-12-13T08:00:00.000Z',
    ...overrides
  }
}

function makeFollowUpHistory(): SymbolFollowUpResult[] {
  return [
    {
      symbol: '600519',
      market: 'CN_A',
      question: 'Should I allocate 8362517 CNY if 600519 pulls back to MA20?',
      promptText: 'LOCKED_SYMBOL=600519 SECRET_PROMPT_8362517',
      answerText: 'Staged entry plan strictly for 600519; cap tranche below 8362517.',
      provider: 'custom_cli',
      privacyMode: 'privacy_ratio_only',
      lockedToSymbol: true,
      warnings: ['Warning canary 8362517 must remain blurred'],
      answeredAt: '2026-12-13T09:10:00.000Z'
    },
    {
      symbol: '600519',
      market: 'CN_A',
      question: 'Copy-only check for 600519?',
      promptText: 'COPY_ONLY_LOCKED_PROMPT_8362517',
      answerText: null,
      provider: 'copy_only',
      privacyMode: 'privacy_ratio_only',
      lockedToSymbol: true,
      warnings: [],
      answeredAt: '2026-12-13T09:00:00.000Z'
    },
    {
      symbol: 'AAPL',
      market: 'US',
      question: 'Unrelated symbol question SHOULD-NOT-APPEAR-IN-600519',
      promptText: 'UNRELATED_PROMPT',
      answerText: 'UNRELATED_ANSWER',
      provider: 'agy',
      privacyMode: 'privacy_ratio_only',
      lockedToSymbol: true,
      warnings: [],
      answeredAt: '2026-12-13T08:55:00.000Z'
    }
  ]
}

function makeMacroRiskSnapshot(): MacroRiskIndicatorsSnapshot {
  return {
    fetchedAt: '2026-12-13T08:00:00.000Z',
    offlineFallback: false,
    summaryLevel: 'elevated',
    items: [
      {
        code: 'STAR50',
        name: 'STAR 50',
        symbol: '000688',
        market: 'CN_A',
        value: 1025.4,
        changePct: 1.35,
        unit: 'index',
        stressLevel: 'calm',
        asOfDate: '2026-12-13',
        source: 'eastmoney_push2'
      },
      {
        code: 'VIX',
        name: 'CBOE VIX',
        symbol: '^VIX',
        market: 'US',
        value: 16.45,
        changePct: -2.1,
        unit: 'index',
        stressLevel: 'calm',
        asOfDate: '2026-12-13',
        source: 'yahoo_v8'
      },
      {
        code: 'US10Y',
        name: 'US 10Y Treasury Yield',
        symbol: '^TNX',
        market: 'US',
        value: 4.32,
        changePct: 0.85,
        unit: 'pct',
        stressLevel: 'elevated',
        asOfDate: '2026-12-13',
        source: 'yahoo_v8'
      },
      {
        code: 'DXY',
        name: 'US Dollar Index',
        symbol: 'DX-Y.NYB',
        market: 'US',
        value: 106.8,
        changePct: 0.62,
        unit: 'index',
        stressLevel: 'stress',
        asOfDate: '2026-12-13',
        source: 'yahoo_v8'
      },
      {
        code: 'CSI500',
        name: 'CSI 500',
        symbol: '000905',
        market: 'CN_A',
        value: 5820.15,
        changePct: 0.45,
        unit: 'index',
        stressLevel: 'calm',
        asOfDate: '2026-12-13',
        source: 'eastmoney_push2'
      },
      {
        code: 'CHINEXT',
        name: 'ChiNext',
        symbol: '399006',
        market: 'CN_A',
        value: 2210.5,
        changePct: -0.9,
        unit: 'index',
        stressLevel: 'elevated',
        asOfDate: '2026-12-13',
        source: 'eastmoney_push2'
      }
    ]
  }
}

function makeOcrCandidates(): OcrWatchlistCandidate[] {
  return [
    {
      symbol: '600519',
      market: 'CN_A',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      targetBuyPriceScaled: toScaledPrice(8362517),
      confidence: 'high',
      sourceLine: '600519 Kweichow Moutai 8362517'
    },
    {
      symbol: 'AAPL',
      market: 'US',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      targetBuyPriceScaled: toScaledPrice(185),
      confidence: 'medium',
      sourceLine: 'AAPL 185'
    }
  ]
}

describe('v1.0.0 Polish UI — Fundamentals, Locked Follow-Up Q&A, Macro Risk, Claude CLI & Watchlist OCR', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      security: INITIAL_SECURITY_STATUS,
      assetReviewAssetId: null,
      assetReviewData: null,
      instrumentDossierRequest: null,
      instrumentDossierData: null,
      instrumentFundamentals: null,
      symbolFollowUpHistory: [],
      macroRiskIndicators: null,
      benchmarkPulse: []
    })
  })

  it('AssetReviewDrawer renders Valuation & Fundamentals 5-cell strip, all valuation bands, and masks market cap canary 8362517 under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentFundamentals: makeFundamentals(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(unmaskedHtml).toContain('data-testid="dossier-fundamentals-card"')
    expect(unmaskedHtml).toContain('data-valuation-band="undervalued"')
    expect(unmaskedHtml).toContain('data-testid="refresh-fundamentals-btn"')
    expect(unmaskedHtml).toContain('Value / Low Band')
    expect(unmaskedHtml).toContain('18.45x')
    expect(unmaskedHtml).toContain('6.20x')
    expect(unmaskedHtml).toContain('3.48%')
    expect(unmaskedHtml).toContain('31.25%')
    expect(unmaskedHtml).toContain('CNY 8,362,517')

    // Privacy Blur ON: market cap canary must never leak
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(maskedHtml).toContain('data-testid="dossier-fundamentals-card"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')

    // Verify all 5 valuation bands render their locked labels
    const bandCases: Array<[FundamentalsValuationBand, string]> = [
      ['undervalued', 'Value / Low Band'],
      ['fair', 'Fair Band'],
      ['elevated', 'Elevated Band'],
      ['negative_earnings', 'Negative Earnings'],
      ['unavailable', 'Unavailable']
    ]
    for (const [band, label] of bandCases) {
      applyStoreState({
        instrumentFundamentals: makeFundamentals({ valuationBand: band }),
        security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
      })
      const bandHtml = renderToStaticMarkup(
        React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
      )
      expect(bandHtml).toContain(`data-valuation-band="${band}"`)
      expect(bandHtml).toContain(label)
    }
  })

  it('AssetReviewDrawer renders Locked-Symbol Follow-Up Q&A panel, filters strictly to active symbol, and masks 8362517 canary under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      symbolFollowUpHistory: makeFollowUpHistory(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(unmaskedHtml).toContain('data-testid="dossier-followup-panel"')
    expect(unmaskedHtml).toContain('data-testid="dossier-followup-input"')
    expect(unmaskedHtml).toContain('data-testid="dossier-followup-copy-btn"')
    expect(unmaskedHtml).toContain('data-testid="dossier-followup-ask-btn"')
    expect(unmaskedHtml).toContain('strictly about 600519')
    expect(unmaskedHtml).toContain('Copy Locked Prompt')
    expect(unmaskedHtml).toContain('Ask Local Agent')
    expect(unmaskedHtml).toContain('Staged entry plan strictly for 600519')
    expect(unmaskedHtml).toContain('COPY_ONLY_LOCKED_PROMPT_8362517')
    // Must not drift to another symbol's Q&A entry
    expect(unmaskedHtml).not.toContain('SHOULD-NOT-APPEAR-IN-600519')

    // Privacy Blur ON: zero leakage of 8362517 across question, answer, prompt, and warnings
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(maskedHtml).toContain('data-testid="dossier-followup-panel"')
    expect(maskedHtml).toContain('type="password"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('COPY_ONLY_LOCKED_PROMPT')
  })

  it('TodayFocusPanel renders Macro Risk & Broad Pulse strip with VIX, US10Y, DXY, CSI500, CHINEXT, STAR50 and color-coded stress levels', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      macroRiskIndicators: makeMacroRiskSnapshot(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(html).toContain('data-testid="macro-risk-strip"')
    expect(html).toContain('data-summary-stress="elevated"')
    expect(html).toContain('Macro Risk &amp; Broad Pulse')
    expect(html).toContain('data-macro-code="VIX"')
    expect(html).toContain('data-macro-code="US10Y"')
    expect(html).toContain('data-macro-code="DXY"')
    expect(html).toContain('data-macro-code="CSI500"')
    expect(html).toContain('data-macro-code="CHINEXT"')
    expect(html).toContain('data-macro-code="STAR50"')
    expect(html).toContain('data-stress-level="calm"')
    expect(html).toContain('data-stress-level="elevated"')
    expect(html).toContain('data-stress-level="stress"')
    expect(html).toContain('16.45')
    expect(html).toContain('4.32%')
    expect(html).toContain('106.80')
    expect(html).toContain('Calm')
    expect(html).toContain('Elevated')
    expect(html).toContain('Stress')

    // Deterministic ordering: VIX before US10Y before DXY before CSI500 before CHINEXT before STAR50
    const idxVix = html.indexOf('data-macro-code="VIX"')
    const idxUs10y = html.indexOf('data-macro-code="US10Y"')
    const idxDxy = html.indexOf('data-macro-code="DXY"')
    const idxCsi500 = html.indexOf('data-macro-code="CSI500"')
    const idxChinext = html.indexOf('data-macro-code="CHINEXT"')
    const idxStar50 = html.indexOf('data-macro-code="STAR50"')
    expect(idxVix).toBeLessThan(idxUs10y)
    expect(idxUs10y).toBeLessThan(idxDxy)
    expect(idxDxy).toBeLessThan(idxCsi500)
    expect(idxCsi500).toBeLessThan(idxChinext)
    expect(idxChinext).toBeLessThan(idxStar50)
  })

  it('AgentDecisionWorkbench renders Auto-Bind Claude CLI button next to Detect CLIs and store bindClaudeCli wires config refresh', async () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        configLoadedOverride: true,
        initialEngineConfigOpen: true
      })
    )
    expect(html).toContain('Detect CLIs')
    expect(html).toContain('data-testid="bind-claude-cli-btn"')
    expect(html).toContain('Auto-Bind Claude CLI')
    expect(html.indexOf('Detect CLIs')).toBeLessThan(
      html.indexOf('data-testid="bind-claude-cli-btn"')
    )

    // Store bindClaudeCli action updates agentConfig & re-runs provider detection
    const boundConfig: LocalAgentConfigRecord = {
      preferredProvider: 'custom_cli',
      defaultStrategyLens: 'rebalance_value',
      includeAmounts: false,
      privacyMode: 'privacy_ratio_only',
      marketCloseReminderEnabled: false,
      customCliConfigured: true,
      customCliLabel: 'claude (v1.0)',
      customCliArgsPreset: 'stdin_json',
      timeoutSeconds: 120,
      maxIntelHeadlines: 20,
      updatedAt: '2026-12-13T08:00:00.000Z'
    }
    const api = {
      bindClaudeCli: vi.fn(async () => ({
        ok: true,
        data: {
          detected: true,
          bound: true,
          label: 'claude (v1.0)',
          versionText: '1.0.0',
          config: boundConfig
        }
      })),
      detectAgentProviders: vi.fn(async () => ({ ok: true, data: [] }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const res = await store.getState().bindClaudeCli()
    expect(res?.ok).toBe(true)
    expect(store.getState().agentConfig?.customCliLabel).toBe('claude (v1.0)')
    expect(api.bindClaudeCli).toHaveBeenCalledOnce()
    expect(api.detectAgentProviders).toHaveBeenCalledOnce()
  })

  it('HoldingsView Watchlist header renders OCR Batch Import button + collapsible panel, masks 8362517 under Privacy Blur, and store importOcrWatchlistText refreshes watchlist on commit', async () => {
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
        initialOcrPanelOpen: true,
        initialOcrRawText: '600519 Kweichow Moutai 8362517\nAAPL 185',
        initialOcrCandidates: makeOcrCandidates()
      })
    )
    expect(unmaskedHtml).toContain('data-testid="watchlist-ocr-import-btn"')
    expect(unmaskedHtml).toContain('Batch Import from OCR / Text')
    expect(unmaskedHtml).toContain('data-testid="watchlist-ocr-panel"')
    expect(unmaskedHtml).toContain('data-testid="watchlist-ocr-textarea"')
    expect(unmaskedHtml).toContain('data-testid="watchlist-ocr-preview-btn"')
    expect(unmaskedHtml).toContain('Extract Tickers')
    expect(unmaskedHtml).toContain('data-testid="watchlist-ocr-commit-btn"')
    expect(unmaskedHtml).toContain('Add 2 to Watchlist')
    expect(unmaskedHtml).toContain('data-testid="watchlist-ocr-candidates"')
    expect(unmaskedHtml).toContain('CNY 8,362,517.00')

    // Privacy Blur ON: zero leakage of 8362517 in textarea or candidate target prices
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY',
        initialTab: 'watchlist',
        initialOcrPanelOpen: true,
        initialOcrRawText: '600519 Kweichow Moutai 8362517\nAAPL 185',
        initialOcrCandidates: makeOcrCandidates()
      })
    )
    expect(maskedHtml).toContain('data-testid="watchlist-ocr-panel"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')

    // Store importOcrWatchlistText triggers loadWatchlist only when commit: true
    const api = {
      importOcrWatchlistText: vi.fn(async (input: { rawText: string; commit?: boolean }) => ({
        ok: true,
        data: {
          extractedCount: 2,
          addedCount: input.commit ? 2 : 0,
          skippedDuplicatesCount: 0,
          candidates: makeOcrCandidates(),
          addedSymbols: input.commit ? ['600519', 'AAPL'] : []
        }
      })),
      listWatchlist: vi.fn(async () => ({ ok: true, data: [] }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    await store.getState().importOcrWatchlistText({ rawText: '600519\nAAPL', commit: false })
    expect(api.listWatchlist).not.toHaveBeenCalled()
    await store.getState().importOcrWatchlistText({ rawText: '600519\nAAPL', commit: true })
    expect(api.listWatchlist).toHaveBeenCalledOnce()
  })

  it('renders all v1.0.0 UI surfaces cleanly in English with zero Han characters or unresolved interpolation slots', () => {
    const han = /\p{Script=Han}/u
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentFundamentals: makeFundamentals(),
      symbolFollowUpHistory: makeFollowUpHistory(),
      macroRiskIndicators: makeMacroRiskSnapshot(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const surfaces = [
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' })),
      renderToStaticMarkup(React.createElement(TodayFocusPanel)),
      renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, {
          configLoadedOverride: true,
          initialEngineConfigOpen: true
        })
      ),
      renderToStaticMarkup(
        React.createElement(HoldingsView, {
          viewScope: 'net_worth',
          groupScopeKey: 'ALL',
          displayCurrency: 'CNY',
          initialTab: 'watchlist',
          initialOcrPanelOpen: true,
          initialOcrRawText: '600519\nAAPL',
          initialOcrCandidates: makeOcrCandidates()
        })
      )
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(han)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('Valuation &amp; Fundamentals')
    expect(surfaces[0]).toContain('Locked-Symbol Follow-Up Q&amp;A (Zero Drift)')
    expect(surfaces[1]).toContain('Macro Risk &amp; Broad Pulse')
    expect(surfaces[2]).toContain('Auto-Bind Claude CLI')
    expect(surfaces[3]).toContain('Batch Import from OCR / Text')
  })

  it('renders all v1.0.0 UI surfaces cleanly in zh-CN with zero unresolved interpolation slots', () => {
    applyStoreState({
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentFundamentals: makeFundamentals(),
      symbolFollowUpHistory: makeFollowUpHistory(),
      macroRiskIndicators: makeMacroRiskSnapshot(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('zh-CN')

    const surfaces = [
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' })),
      renderToStaticMarkup(React.createElement(TodayFocusPanel)),
      renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, {
          configLoadedOverride: true,
          initialEngineConfigOpen: true
        })
      ),
      renderToStaticMarkup(
        React.createElement(HoldingsView, {
          viewScope: 'net_worth',
          groupScopeKey: 'ALL',
          displayCurrency: 'CNY',
          initialTab: 'watchlist',
          initialOcrPanelOpen: true,
          initialOcrRawText: '600519\nAAPL',
          initialOcrCandidates: makeOcrCandidates()
        })
      )
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('估值与基本面快照')
    expect(surfaces[0]).toContain('单标的锁定追问（防上下文漂移）')
    expect(surfaces[1]).toContain('宏观风险与宽基补充')
    expect(surfaces[2]).toContain('一键探测并绑定 Claude 命令行')
    expect(surfaces[3]).toContain('截图识别 / 文本批量加自选')
  })
})
