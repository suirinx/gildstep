import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  type AccountRecord,
  type CashAccountBalance,
  type CashMetricsSummary,
  type ComputedPosition,
  type FxRateRecord,
  type PortfolioSummary,
  type ResearchArtifactRecord,
  type SecurityStatus,
  type SymbolFollowUpResult
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { FX_SCALE, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  DEFAULT_ADVANCED_MODULES,
  DEFAULT_UI_THEME_FALLBACK
} from '../../src/renderer/stores/slices/sharedTypes'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { HoldingsInsightsBoard } from '../../src/renderer/components/holdings/HoldingsInsightsBoard'
import { AiCopilotDrawer } from '../../src/renderer/components/layout/AiCopilotDrawer'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 2,
  failedAttempts: 0,
  lockedUntilIso: null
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

function makeInsightsFixtures(): {
  accounts: AccountRecord[]
  positions: ComputedPosition[]
  cashBalances: CashAccountBalance[]
  fxRates: FxRateRecord[]
} {
  const accounts: AccountRecord[] = [
    {
      id: 'acc-cn',
      name: 'Private Custody Vault 8362517',
      institution: 'CMB',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'core',
      notes: null,
      archived: false
    },
    {
      id: 'acc-us',
      name: 'Offshore Broker Secret 919283',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'core',
      notes: null,
      archived: false
    }
  ]

  const positions: ComputedPosition[] = [
    {
      assetId: 'asset-510300',
      accountId: 'acc-cn',
      effectiveGroupId: 'core',
      includeInInvestment: true,
      asset: {
        id: 'asset-510300',
        symbol: '510300',
        name: 'CSI 300 ETF',
        market: 'CN_ETF',
        assetClass: 'etf',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(100),
        allowFractional: false,
        minTradeMinor: 0,
        defaultFeeBps: 3,
        includeInInvestment: true,
        accountId: 'acc-cn',
        groupId: 'core',
        metadataJson: null,
        archived: false
      },
      quantityScaled: toScaledQty(10000),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(4.0),
      costBasisMinor: 4_000_000,
      costBasisBaseMinor: 4_000_000,
      marketPriceScaled: toScaledPrice(4.6),
      priceSource: 'eastmoney_push2',
      priceUnit: 'share',
      quoteAt: '2026-12-14',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: 8_362_517,
      marketValueBaseMinor: 8_362_517,
      fxRateToBaseMicros: FX_SCALE,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: 4_362_517,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      interestBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: 4_362_517,
      totalNetPnlBaseMinor: 4_362_517,
      returnRatio: 0.15
    },
    {
      assetId: 'asset-aapl',
      accountId: 'acc-us',
      effectiveGroupId: 'core',
      includeInInvestment: true,
      asset: {
        id: 'asset-aapl',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        assetClass: 'equity_us',
        currency: 'USD',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(1),
        allowFractional: true,
        minTradeMinor: 0,
        defaultFeeBps: 0,
        includeInInvestment: true,
        accountId: 'acc-us',
        groupId: 'core',
        metadataJson: null,
        archived: false
      },
      quantityScaled: toScaledQty(200),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(210.0),
      costBasisMinor: 4_200_000,
      costBasisBaseMinor: 30_240_000,
      marketPriceScaled: toScaledPrice(195.0),
      priceSource: 'yahoo',
      priceUnit: 'share',
      quoteAt: '2026-12-14',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: 3_900_000,
      marketValueBaseMinor: 28_080_000,
      fxRateToBaseMicros: 7_200_000,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: -2_160_000,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      interestBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: -2_160_000,
      totalNetPnlBaseMinor: -2_160_000,
      returnRatio: -0.0714
    }
  ]

  const cashBalances: CashAccountBalance[] = [
    {
      accountId: 'acc-cn',
      groupId: 'core',
      includeInInvestment: true,
      isLiquidCash: true,
      currency: 'CNY',
      totalMinor: 5_000_000,
      frozenMinor: 500_000,
      availableMinor: 4_500_000,
      latestCheckpointDate: '2026-12-14',
      reconciliationDiscrepancyMinor: 0
    }
  ]

  const fxRates: FxRateRecord[] = [
    {
      pair: 'USD/CNY',
      rateMicros: 7_200_000,
      source: 'open_er_api',
      quoteAt: '2026-12-14',
      fetchedAt: '2026-12-14T08:00:00Z',
      manualOverrideMicros: null
    }
  ]

  return { accounts, positions, cashBalances, fxRates }
}

function makeOverviewFixture(): PortfolioSummary {
  return {
    scope: 'net_worth',
    groupScopeKey: 'ALL',
    baseCurrency: 'CNY',
    displayCurrency: 'CNY',
    displayFxRateMicros: FX_SCALE,
    displayFxMissing: false,
    missingFxCurrencies: [],
    asOf: '2026-12-14',
    totalAssetsBaseMinor: 42_000_000,
    totalLiabilitiesBaseMinor: 1_000_000,
    netWorthBaseMinor: 41_000_000,
    cashTotalBaseMinor: 8_362_517,
    cashFrozenBaseMinor: 500_000,
    cashAvailableBaseMinor: 7_862_517,
    creditCardDebtBaseMinor: 1_000_000,
    otherLiabilitiesBaseMinor: 0,
    dailyChangeBaseMinor: 120_000,
    dailyChangeRatio: 0.003,
    dailyChangeIsStale: false,
    dailyChangeFromDate: '2026-12-13',
    dailyChangeToDate: '2026-12-14',
    attribution: {
      pricePnlBaseMinor: 2_200_000,
      fxPnlBaseMinor: 100_000,
      dividendBaseMinor: 50_000,
      interestBaseMinor: 12_000,
      uncapitalizedFeeBaseMinor: 10_000,
      totalNetPnlBaseMinor: 2_352_000
    },
    xirr: { status: 'ok', rate: 0.124 },
    twr: {
      points: [],
      cumulativeTwr: 0.185,
      maxDrawdown: -0.062,
      hasBreaks: false
    },
    assetClassBreakdown: [],
    currencyExposure: []
  }
}

function makeCashMetricsFixture(): CashMetricsSummary {
  return {
    totalMandatoryReservedBaseMinor: 1_200_000,
    mandatoryReservedBaseMinorNullable: 1_200_000,
    obligationFxComplete: true,
    missingObligationFxCurrencies: [],
    personalRealInvestableBaseMinor: 6_662_517,
    familyRealInvestableBaseMinor: 6_662_517,
    accountShortfalls: [],
    reservedByAccountCurrency: {}
  }
}

function makeResearchBriefFixture(): ResearchArtifactRecord {
  return {
    id: 'rep-v180-1',
    profile: 'demo',
    provider: 'codex',
    modelLabel: 'local-codex',
    strategyLens: 'rebalance_value',
    scope: 'net_worth',
    groupScopeKey: 'ALL',
    privacyMode: 'privacy_ratio_only',
    asOfDate: '2026-12-14',
    title: 'Q4 Secret Allocation Review 8362517',
    summary: 'Core equity overweight by 4.2%; cash reserve 8362517 remains above target floor.',
    payload: {
      schemaVersion: 1,
      title: 'Q4 Secret Allocation Review 8362517',
      summary: 'Core equity overweight by 4.2%; cash reserve 8362517 remains above target floor.',
      marketRegime: 'Neutral',
      portfolioDiagnosis: ['Balanced'],
      actionPlan: ['Hold core'],
      riskWarnings: [],
      signals: [],
      disclaimer: 'For information only.'
    },
    rawResponseText: null,
    promptHash: 'hash-v180',
    signalCount: 2,
    createdAt: '2026-12-14T09:30:00.000Z'
  }
}

function makeFollowUpFixture(): SymbolFollowUpResult {
  return {
    sessionId: 'fu-1',
    symbol: 'AAPL',
    market: 'US',
    provider: 'codex',
    privacyMode: 'privacy_ratio_only',
    lockedToSymbol: true,
    question: 'Check valuation?',
    promptText: 'Prompt for AAPL',
    answerText: 'Confidential valuation reply 8362517: P/E remains within historical band.',
    answeredAt: '2026-12-14T10:00:00.000Z',
    warnings: []
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('zh-CN')
})

describe('v1.8.0 N1 Redesign UI & Store Integration', () => {
  it('defaults theme fallback to dark, accentPreset to brass with switching, and clears aiDrawerOpen on lockApp()', async () => {
    expect(DEFAULT_UI_THEME_FALLBACK).toBe('dark')
    expect(DEFAULT_ADVANCED_MODULES).toEqual({
      quantLab: false,
      shortTerm: false,
      kol13f: false,
      alertsJournalNav: false
    })

    const lockedSec: SecurityStatus = {
      ...UNLOCKED_SEC,
      isLocked: true,
      sessionEpoch: 3
    }
    const api = {
      lock: vi.fn(async () => ({ ok: true as const, data: lockedSec }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    store.setState({ security: UNLOCKED_SEC })

    // Initial v1.8.0 defaults
    expect(store.getState().themeMode).toBe('dark')
    expect(store.getState().resolvedTheme).toBe('dark')
    expect(store.getState().accentPreset).toBe('brass')
    expect(store.getState().aiDrawerOpen).toBe(false)

    // Switch through all 4 accent presets
    store.getState().setAccentPreset('slate')
    expect(store.getState().accentPreset).toBe('slate')
    store.getState().setAccentPreset('lavender')
    expect(store.getState().accentPreset).toBe('lavender')
    store.getState().setAccentPreset('stone')
    expect(store.getState().accentPreset).toBe('stone')
    store.getState().setAccentPreset('brass')
    expect(store.getState().accentPreset).toBe('brass')

    // Toggle AI drawer open, then verify lockApp() clears it cleanly
    store.getState().toggleAiDrawer()
    expect(store.getState().aiDrawerOpen).toBe(true)

    await store.getState().lockApp()
    expect(api.lock).toHaveBeenCalledOnce()
    expect(store.getState().security.isLocked).toBe(true)
    expect(store.getState().aiDrawerOpen).toBe(false)
  })

  it('HoldingsInsightsBoard renders 3 SVG arc gauges + portfolio heatmap treemap and masks monetary & account labels under privacyBlur=true', () => {
    setLocale('en')
    const { accounts, positions, cashBalances, fxRates } = makeInsightsFixtures()

    // Unmasked: renders all 3 SVG gauges, treemap, and full account / monetary labels
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(HoldingsInsightsBoard, {
        positions,
        cashBalances,
        accounts,
        fxRates,
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        baseCurrency: 'CNY',
        requestedDisplayCurrency: 'CNY',
        shownCurrency: 'CNY',
        displayFxRateMicros: FX_SCALE,
        displayFxMissing: false,
        privacyBlur: false,
        onSelectAsset: () => undefined
      })
    )
    expect(unmaskedHtml).toContain('data-testid="holdings-insights-board"')
    expect(unmaskedHtml).toContain('data-testid="insights-gauge-currency"')
    expect(unmaskedHtml).toContain('data-testid="insights-gauge-account"')
    expect(unmaskedHtml).toContain('data-testid="insights-gauge-class"')
    expect(unmaskedHtml).toContain('data-testid="holdings-heatmap-treemap"')
    expect(unmaskedHtml).toContain('data-testid="heatmap-tile-510300"')
    expect(unmaskedHtml).toContain('data-testid="heatmap-tile-AAPL"')
    expect((unmaskedHtml.match(/<svg\b/g) ?? []).length).toBeGreaterThanOrEqual(3)
    expect(unmaskedHtml).toContain('Private Custody Vault 8362517')
    expect(unmaskedHtml).toContain('83,625.17')
    expect(unmaskedHtml).not.toMatch(HAN_RE)
    expect(unmaskedHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Privacy Blur ON: strictly masks both account names and monetary values
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(HoldingsInsightsBoard, {
        positions,
        cashBalances,
        accounts,
        fxRates,
        viewScope: 'net_worth',
        groupScopeKey: 'ALL',
        baseCurrency: 'CNY',
        requestedDisplayCurrency: 'CNY',
        shownCurrency: 'CNY',
        displayFxRateMicros: FX_SCALE,
        displayFxMissing: false,
        privacyBlur: true,
        onSelectAsset: () => undefined
      })
    )
    expect(maskedHtml).toContain('data-testid="holdings-insights-board"')
    expect(maskedHtml).toContain('data-testid="insights-gauge-currency"')
    expect(maskedHtml).toContain('data-testid="insights-gauge-account"')
    expect(maskedHtml).toContain('data-testid="insights-gauge-class"')
    expect(maskedHtml).toContain('data-testid="holdings-heatmap-treemap"')
    expect(maskedHtml).toContain('•••••• #1')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('83,625.17')
    expect(maskedHtml).not.toContain('Private Custody Vault')
    expect(maskedHtml).not.toContain('Offshore Broker Secret')
    expect(maskedHtml).not.toContain('919283')
  })

  it('AiCopilotDrawer renders ai-copilot-drawer and masks financial amounts, report summary, and reply body under privacyBlur=true', () => {
    setLocale('en')
    const overview = makeOverviewFixture()
    const cashMetrics = makeCashMetricsFixture()
    const brief = makeResearchBriefFixture()
    const followUp = makeFollowUpFixture()

    applyStoreState({
      settings: DEFAULT_APP_SETTINGS,
      overview,
      cashMetrics,
      displayCurrency: 'CNY',
      researchReports: [brief],
      symbolFollowUpHistory: [followUp],
      agentConfigLoaded: true,
      security: { ...UNLOCKED_SEC, privacyBlur: false }
    })

    const unmaskedHtml = renderToStaticMarkup(React.createElement(AiCopilotDrawer))
    expect(unmaskedHtml).toContain('data-testid="ai-copilot-drawer"')
    expect(unmaskedHtml).toContain('data-testid="ai-drawer-guardrail-badge"')
    expect(unmaskedHtml).toContain('data-testid="ai-drawer-macro-chip"')
    expect(unmaskedHtml).toContain('data-testid="ai-drawer-latest-reply"')
    expect(unmaskedHtml).toContain('83,625.17')
    expect(unmaskedHtml).toContain('66,625.17')
    expect(unmaskedHtml).toContain('Q4 Secret Allocation Review 8362517')
    expect(unmaskedHtml).toContain('Confidential valuation reply 8362517')
    expect(unmaskedHtml).not.toMatch(HAN_RE)
    expect(unmaskedHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Privacy Blur ON: zero monetary, brief, or follow-up reply leakage
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(React.createElement(AiCopilotDrawer))
    expect(maskedHtml).toContain('data-testid="ai-copilot-drawer"')
    expect(maskedHtml).toContain('data-testid="ai-drawer-latest-reply"')
    expect(maskedHtml).toContain('Reply hidden in privacy mode')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('83,625.17')
    expect(maskedHtml).not.toContain('66,625.17')
    expect(maskedHtml).not.toContain('Q4 Secret Allocation Review')
    expect(maskedHtml).not.toContain('Confidential valuation reply')
  })

  it('AgentDecisionWorkbench defaults composer & engine setup panels collapsed and opens both cleanly via initial toggle props', () => {
    setLocale('en')
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: false }
    })

    // Default collapsed state: research-first hierarchy keeps Cross-Asset Context visible while hiding Composer & Engine Setup
    const defaultHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [makeResearchBriefFixture()],
        signalsOverride: [],
        statsOverride: null,
        configLoadedOverride: true
      })
    )
    expect(defaultHtml).toMatch(/data-testid="agent-new-research-btn"[^>]*aria-expanded="false"/)
    expect(defaultHtml).toMatch(/data-testid="agent-engine-config-btn"[^>]*aria-expanded="false"/)
    expect(defaultHtml).not.toContain('data-testid="agent-composer-panel"')
    expect(defaultHtml).not.toContain('data-testid="agent-engine-config-panel"')
    expect(defaultHtml).toContain('data-testid="cross-asset-context-card"')
    expect(defaultHtml).not.toMatch(HAN_RE)
    expect(defaultHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Composer toggled open
    const composerHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [makeResearchBriefFixture()],
        signalsOverride: [],
        statsOverride: null,
        configLoadedOverride: true,
        initialComposerOpen: true
      })
    )
    expect(composerHtml).toMatch(/data-testid="agent-new-research-btn"[^>]*aria-expanded="true"/)
    expect(composerHtml).toContain('data-testid="agent-composer-panel"')
    expect(composerHtml).toContain('data-testid="agent-run-btn"')
    expect(composerHtml).toContain('data-testid="agent-copy-prompt-btn"')
    expect(composerHtml).toContain('data-testid="agent-privacy-preview"')
    expect(composerHtml).not.toContain('data-testid="agent-engine-config-panel"')

    // Engine Setup toggled open
    const engineHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [makeResearchBriefFixture()],
        signalsOverride: [],
        statsOverride: null,
        configLoadedOverride: true,
        initialEngineConfigOpen: true
      })
    )
    expect(engineHtml).toMatch(/data-testid="agent-engine-config-btn"[^>]*aria-expanded="true"/)
    expect(engineHtml).toContain('data-testid="agent-engine-config-panel"')
    expect(engineHtml).toContain('data-testid="agent-bind-cli-bar"')
    expect(engineHtml).toContain('data-testid="agent-run-eval-btn"')
    expect(engineHtml).not.toContain('data-testid="agent-composer-panel"')
  })
})
