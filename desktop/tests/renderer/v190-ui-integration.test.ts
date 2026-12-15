import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_MCP_DOMAIN_PERMISSIONS,
  type AccountRecord,
  type ContributionLimitRecord,
  type CopilotMessageRecord,
  type CopilotThreadRecord,
  type FeesDragSummaryResult,
  type LedgerActivityItem,
  type ListLedgerActivitiesResult,
  type LocalAgentConfigRecord,
  type McpSettingsRecord,
  type McpStatusSnapshot,
  type ParsedNlActionDraft,
  type PortfolioXrayResult,
  type SecurityStatus,
  type SipPlanRecord,
  type WealthCorrelationMatrixResult,
  type WealthGoalProgress
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { ActivitiesExplorerPanel } from '../../src/renderer/components/v19/ActivitiesExplorerPanel'
import { GoalsAndLimitsPanel } from '../../src/renderer/components/v19/GoalsAndLimitsPanel'
import { PortfolioXrayAndCorrelationPanel } from '../../src/renderer/components/v19/PortfolioXrayAndCorrelationPanel'
import { NlActionDraftCards } from '../../src/renderer/components/v19/NlActionDraftCards'
import { AiCopilotDrawer } from '../../src/renderer/components/layout/AiCopilotDrawer'
import { V5SettingsSections } from '../../src/renderer/components/settings/V5SettingsSections'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/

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

function setPrivacyBlur(privacyBlur: boolean): void {
  applyStoreState({
    security: { ...UNLOCKED_SEC, privacyBlur }
  })
}

function makeAccount(): AccountRecord {
  return {
    id: 'acc-schwab',
    name: 'Schwab Brokerage',
    institution: 'Schwab',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-core',
    notes: null,
    archived: false
  }
}

function makeActivitiesFixture(): ListLedgerActivitiesResult {
  const item: LedgerActivityItem = {
    eventId: 'evt-canary-buy',
    eventType: 'BUY',
    eventDate: '2026-12-10',
    seqInDay: 1,
    accountId: 'acc-schwab',
    accountName: 'Schwab Brokerage',
    assetId: 'ast-aapl',
    symbol: 'AAPL',
    assetName: 'Apple Inc.',
    market: 'US',
    quantityDeltaScaled: toScaledQty('83.62517'),
    unitPriceScaled: toScaledPrice('240.00'),
    grossAmountMinor: 8362517, // $83,625.17 canary
    feeMinor: 1250,
    taxMinor: 0,
    netCashDeltaMinor: -8363767,
    baseAmountMinor: 8362517,
    currency: 'USD',
    source: 'manual',
    note: 'Core position build',
    tags: ['core', 'dca'],
    reversesEventId: null,
    isReversed: false,
    canReverse: true,
    createdAt: '2026-12-10T10:00:00Z'
  }
  return {
    items: [item],
    totalCount: 1,
    allTags: ['core', 'dca'],
    limit: 50,
    offset: 0
  }
}

function makeGoalProgressFixture(): WealthGoalProgress {
  return {
    goal: {
      id: 'goal-fire-2035',
      name: 'FIRE Independence 2035',
      category: 'fire',
      targetAmountMinor: 836251700, // 8,362,517.00 canary
      currency: 'CNY',
      targetDate: '2035-12-31',
      linkedAccountIds: ['acc-schwab'],
      linkedGroupId: null,
      monthlyContributionMinor: 8362517, // 83,625.17 canary
      expectedAnnualReturnBps: 700,
      notes: 'Long-term financial freedom',
      archived: false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z'
    },
    currentFundedMinor: 250000000,
    currentFundedBaseMinor: 250000000,
    targetAmountBaseMinor: 836251700,
    progressPct: 29.9,
    remainingMinor: 586251700,
    monthsRemaining: 108,
    status: 'on_track',
    projectedEndConservativeMinor: 780000000,
    projectedEndBaseMinor: 883625170,
    projectedEndOptimisticMinor: 990000000,
    requiredMonthlyContributionMinor: 5400000,
    monthlyGapMinor: 0,
    conservativeReturnBps: 400,
    baseReturnBps: 700,
    optimisticReturnBps: 1000,
    trajectory: [
      {
        monthIndex: 0,
        date: '2026-12-31',
        yearLabel: '2026',
        conservativeMinor: 250000000,
        baseMinor: 250000000,
        optimisticMinor: 250000000,
        targetAmountMinor: 836251700
      },
      {
        monthIndex: 12,
        date: '2027-12-31',
        yearLabel: '2027',
        conservativeMinor: 350000000,
        baseMinor: 365000000,
        optimisticMinor: 380000000,
        targetAmountMinor: 836251700
      }
    ]
  }
}

function makeContributionLimitFixture(): ContributionLimitRecord {
  return {
    id: 'lim-cn-pension',
    name: 'China Personal Pension 2026',
    taxYear: 2026,
    category: 'cn_pension',
    annualLimitMinor: 1200000,
    contributedMinor: 836251, // 8,362.51 canary
    remainingMinor: 363749,
    progressPct: 69.7,
    currency: 'CNY',
    linkedAccountId: 'acc-schwab',
    notes: null,
    updatedAt: '2026-12-10T00:00:00Z'
  }
}

function makeSipPlanFixture(): SipPlanRecord {
  return {
    id: 'sip-csi300',
    assetId: 'ast-510300',
    accountId: 'acc-schwab',
    assetSymbol: '510300.SH',
    assetName: 'CSI 300 ETF',
    accountName: 'Schwab Brokerage',
    amountMinor: 8362517, // 83,625.17 canary
    currency: 'CNY',
    frequency: 'monthly',
    dayOfPeriod: 15,
    nextRunDate: '2026-12-15',
    active: true,
    note: 'Core index DCA',
    lastExecutedAt: '2026-11-15T09:00:00Z',
    createdAt: '2026-01-15T00:00:00Z',
    updatedAt: '2026-11-15T09:00:00Z'
  }
}

function makePortfolioXrayFixture(): PortfolioXrayResult {
  return {
    asOfDate: '2026-12-14',
    scope: 'investment',
    groupScopeKey: 'ALL',
    score: 82,
    passCount: 6,
    warnCount: 1,
    failCount: 1,
    checks: [
      {
        id: 'single_holding_concentration',
        status: 'warn',
        metricValue: 24.5,
        metricUnit: 'pct',
        metricDisplay: '24.5%',
        affectedSymbols: ['AAPL'],
        detailParams: { topSymbol: 'AAPL', weightPct: 24.5 },
        actionView: 'holdings',
        actionTab: 'positions'
      },
      {
        id: 'single_currency_concentration',
        status: 'pass',
        metricValue: 58.2,
        metricUnit: 'pct',
        metricDisplay: '58.2%',
        affectedSymbols: [],
        detailParams: { currency: 'CNY', weightPct: 58.2 },
        actionView: 'rebalance',
        actionTab: 'simulator'
      },
      {
        id: 'cash_buffer_30d',
        status: 'pass',
        metricValue: 2.4,
        metricUnit: 'ratio',
        metricDisplay: '2.4x',
        affectedSymbols: [],
        detailParams: { coverage: '2.4', hasObligations: 1 },
        actionView: 'obligations',
        actionTab: 'bills'
      },
      {
        id: 'missing_fx_rates',
        status: 'pass',
        metricValue: 0,
        metricUnit: 'count',
        metricDisplay: '0',
        affectedSymbols: [],
        detailParams: { count: 0, currencies: '' },
        actionView: 'settings',
        actionTab: null
      },
      {
        id: 'stale_quotes',
        status: 'fail',
        metricValue: 1,
        metricUnit: 'count',
        metricDisplay: '1',
        affectedSymbols: ['AAPL'],
        detailParams: { count: 1 },
        actionView: 'holdings',
        actionTab: 'positions'
      },
      {
        id: 'high_fee_drag',
        status: 'pass',
        metricValue: 18,
        metricUnit: 'bps',
        metricDisplay: '18 bps',
        affectedSymbols: [],
        detailParams: { display: '18 bps' },
        actionView: 'rebalance',
        actionTab: 'attribution'
      },
      {
        id: 'wash_sale_risk',
        status: 'pass',
        metricValue: 0,
        metricUnit: 'count',
        metricDisplay: '0',
        affectedSymbols: [],
        detailParams: { count: 0 },
        actionView: 'rebalance',
        actionTab: 'attribution'
      },
      {
        id: 'upcoming_obligations_pressure',
        status: 'pass',
        metricValue: 18.0,
        metricUnit: 'pct',
        metricDisplay: '18.0%',
        affectedSymbols: [],
        detailParams: { pressurePct: 18, overdueCount: 0 },
        actionView: 'obligations',
        actionTab: 'bills'
      }
    ]
  }
}

function makeCorrelationMatrixFixture(): WealthCorrelationMatrixResult {
  return {
    asOfDate: '2026-12-14',
    minOverlapDays: 10,
    holdings: [
      {
        assetId: 'ast-aapl',
        instrumentId: 'US:AAPL',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        weightBps: 3500,
        observationCount: 30
      },
      {
        assetId: 'ast-msft',
        instrumentId: 'US:MSFT',
        symbol: 'MSFT',
        name: 'Microsoft Corp.',
        market: 'US',
        weightBps: 3000,
        observationCount: 30
      },
      {
        assetId: 'ast-gld',
        instrumentId: 'US:GLD',
        symbol: 'GLD',
        name: 'SPDR Gold Shares',
        market: 'US',
        weightBps: 1500,
        observationCount: 5
      }
    ],
    cells: [
      { rowAssetId: 'ast-aapl', colAssetId: 'ast-aapl', correlation: 1, overlapDays: 30, sufficientData: true },
      { rowAssetId: 'ast-aapl', colAssetId: 'ast-msft', correlation: 0.82, overlapDays: 28, sufficientData: true },
      { rowAssetId: 'ast-aapl', colAssetId: 'ast-gld', correlation: null, overlapDays: 5, sufficientData: false },
      { rowAssetId: 'ast-msft', colAssetId: 'ast-aapl', correlation: 0.82, overlapDays: 28, sufficientData: true },
      { rowAssetId: 'ast-msft', colAssetId: 'ast-msft', correlation: 1, overlapDays: 30, sufficientData: true },
      { rowAssetId: 'ast-msft', colAssetId: 'ast-gld', correlation: null, overlapDays: 5, sufficientData: false },
      { rowAssetId: 'ast-gld', colAssetId: 'ast-aapl', correlation: null, overlapDays: 5, sufficientData: false },
      { rowAssetId: 'ast-gld', colAssetId: 'ast-msft', correlation: null, overlapDays: 5, sufficientData: false },
      { rowAssetId: 'ast-gld', colAssetId: 'ast-gld', correlation: 1, overlapDays: 5, sufficientData: true }
    ],
    matrix: [
      [1, 0.82, null],
      [0.82, 1, null],
      [null, null, 1]
    ],
    highCorrelationPairs: [
      { symbolA: 'AAPL', symbolB: 'MSFT', correlation: 0.82, overlapDays: 28 }
    ],
    averageOffDiagonalCorrelation: 0.82
  }
}

function makeFeesDragFixture(): FeesDragSummaryResult {
  return {
    asOfDate: '2026-12-14',
    baseCurrency: 'CNY',
    fromDate: '2026-01-01',
    toDate: '2026-12-14',
    totalFeesBaseMinor: 8362517, // 83,625.17 canary
    totalTaxesBaseMinor: 120000,
    totalFrictionBaseMinor: 8482517,
    grossGainBaseMinor: 50000000,
    netGainBaseMinor: 41517483,
    dragPctOfGrossGain: 16.96,
    dragBpsOfPortfolioValue: 42,
    byAccount: [
      {
        key: 'acc-schwab',
        label: 'Schwab Brokerage',
        secondaryLabel: 'USD',
        feesBaseMinor: 8362517,
        taxesBaseMinor: 120000,
        totalFrictionBaseMinor: 8482517,
        eventCount: 14
      }
    ],
    byAsset: [
      {
        key: 'ast-aapl',
        label: 'AAPL',
        secondaryLabel: 'Apple Inc.',
        feesBaseMinor: 8362517,
        taxesBaseMinor: 120000,
        totalFrictionBaseMinor: 8482517,
        eventCount: 9
      }
    ]
  }
}

function makeNlDraftsFixture(): ParsedNlActionDraft[] {
  return [
    {
      id: 'draft-trade-1',
      kind: 'record_trade',
      sourceText: 'Buy 20 AAPL at 240 USD',
      confidence: 'high',
      eventDate: '2026-12-13',
      side: 'BUY',
      accountId: 'acc-schwab',
      accountName: 'Schwab Brokerage',
      symbol: 'AAPL',
      assetName: 'Apple Inc.',
      market: 'US',
      quantity: 20,
      unitPrice: 240,
      amount: 83625.17, // canary
      fee: 1.5,
      currency: 'USD',
      warnings: []
    },
    {
      id: 'draft-deposit-2',
      kind: 'cash_deposit',
      sourceText: 'Deposit 83625.17 USD into Schwab',
      confidence: 'high',
      eventDate: '2026-12-13',
      accountId: 'acc-schwab',
      accountName: 'Schwab Brokerage',
      amount: 83625.17, // canary
      currency: 'USD',
      warnings: []
    },
    {
      id: 'draft-alert-3',
      kind: 'create_alert',
      sourceText: 'Alert me if AAPL drops below 200 USD',
      confidence: 'high',
      eventDate: '2026-12-14',
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      alertDirection: 'below',
      alertThresholdPrice: 200,
      warnings: []
    },
    {
      id: 'draft-sip-4',
      kind: 'create_sip',
      sourceText: 'Monthly SIP 83625.17 CNY into 510300.SH',
      confidence: 'medium',
      eventDate: '2026-12-15',
      symbol: '510300.SH',
      market: 'CN_ETF',
      currency: 'CNY',
      amount: 83625.17,
      sipFrequency: 'monthly',
      sipDayOfPeriod: 15,
      warnings: []
    }
  ]
}

function makeAgentConfigFixture(overrides?: Partial<LocalAgentConfigRecord>): LocalAgentConfigRecord {
  return {
    preferredProvider: 'ollama',
    includeAmounts: false,
    privacyMode: 'privacy_ratio_only',
    defaultStrategyLens: 'rebalance_value',
    customCliLabel: null,
    customCliConfigured: false,
    customCliArgsPreset: 'stdin_json',
    marketCloseReminderEnabled: false,
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen2.5:14b',
    defaultModelOverride: null,
    autoPostMarketReview: false,
    timeoutSeconds: 90,
    maxIntelHeadlines: 20,
    updatedAt: '2026-12-14T00:00:00Z',
    ...overrides
  }
}

function makeMcpSettingsFixture(overrides?: Partial<McpSettingsRecord>): McpSettingsRecord {
  return {
    enabled: true,
    accessMode: 'privacy_ratio_only',
    httpEnabled: false,
    httpPort: 19450,
    hasHttpToken: true,
    permissionEpoch: 1,
    stdioBridgeCommand: 'node mcp-stdio-bridge.mjs',
    stdioBridgeAvailable: true,
    offlineBoundaryNote: 'Local loopback only.',
    domainPermissions: { ...DEFAULT_MCP_DOMAIN_PERMISSIONS },
    killSwitchActive: false,
    ...overrides
  }
}

function makeMcpStatusFixture(overrides?: Partial<McpStatusSnapshot>): McpStatusSnapshot {
  return {
    enabled: true,
    runningHttp: false,
    httpUrl: null,
    accessMode: 'privacy_ratio_only',
    permissionEpoch: 1,
    activeRequests: 0,
    lastRequestAt: null,
    blockedByLockCount: 0,
    killSwitchActive: false,
    ...overrides
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('zh-CN')
})

describe('Gildstep v1.9.0 UI Integration (Wealth Planning, Activities, X-Ray, NL Drafts, Copilot & Permissions)', () => {
  for (const locale of ['en', 'zh-CN'] as const) {
    it(`1. ActivitiesExplorerPanel renders ledger rows, chips & tags in ${locale} and masks 8362517 canary under privacyBlur`, () => {
      setLocale(locale)
      applyStoreState({
        accounts: [makeAccount()],
        ledgerActivities: makeActivitiesFixture(),
        loadingActivities: false,
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const unmaskedHtml = renderToStaticMarkup(React.createElement(ActivitiesExplorerPanel))
      expect(unmaskedHtml).toContain('data-testid="activities-explorer-panel"')
      expect(unmaskedHtml).toContain('data-testid="activities-search-input"')
      expect(unmaskedHtml).toContain('data-testid="activities-type-chip-buy"')
      expect(unmaskedHtml).toContain('data-testid="activity-row-evt-canary-buy"')
      expect(unmaskedHtml).toContain('data-testid="activity-reverse-btn-evt-canary-buy"')
      expect(unmaskedHtml).toContain('AAPL')
      expect(unmaskedHtml).toContain('83,625.17')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(unmaskedHtml).not.toMatch(HAN_RE)
      }

      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(React.createElement(ActivitiesExplorerPanel))
      expect(maskedHtml).toContain('data-testid="activities-explorer-panel"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toContain('83,625.17')
      expect(maskedHtml).not.toContain('83.62517')
    })

    it(`2. GoalsAndLimitsPanel renders goals, contribution limits & SIP plans in ${locale} and masks 8362517 canary under privacyBlur`, () => {
      setLocale(locale)
      applyStoreState({
        accounts: [makeAccount()],
        settings: DEFAULT_APP_SETTINGS,
        wealthGoals: [makeGoalProgressFixture()],
        contributionLimits: [makeContributionLimitFixture()],
        sipPlans: [makeSipPlanFixture()],
        loadingWealthPlanner: false,
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const unmaskedHtml = renderToStaticMarkup(React.createElement(GoalsAndLimitsPanel))
      expect(unmaskedHtml).toContain('data-testid="goals-limits-panel"')
      expect(unmaskedHtml).toContain('data-testid="wealth-goals-section"')
      expect(unmaskedHtml).toContain('data-testid="goal-card-goal-fire-2035"')
      expect(unmaskedHtml).toContain('data-testid="contribution-limits-section"')
      expect(unmaskedHtml).toContain('data-testid="limit-card-lim-cn-pension"')
      expect(unmaskedHtml).toContain('data-testid="sip-plans-section"')
      expect(unmaskedHtml).toContain('data-testid="sip-plan-row-sip-csi300"')
      expect(unmaskedHtml).toContain('data-testid="sip-execute-btn-sip-csi300"')
      expect(unmaskedHtml).toContain('8,362,517')
      expect(unmaskedHtml).toContain('83,625.17')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(unmaskedHtml).not.toMatch(HAN_RE)
      }

      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(React.createElement(GoalsAndLimitsPanel))
      expect(maskedHtml).toContain('data-testid="goals-limits-panel"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toContain('8,362,517')
      expect(maskedHtml).not.toContain('83,625.17')
      expect(maskedHtml).not.toContain('8,362.51')
    })

    it(`3. PortfolioXrayAndCorrelationPanel renders X-Ray checks, correlation matrix & fees drag in ${locale} with privacy masking`, () => {
      setLocale(locale)
      applyStoreState({
        settings: DEFAULT_APP_SETTINGS,
        portfolioXray: makePortfolioXrayFixture(),
        wealthCorrelationMatrix: makeCorrelationMatrixFixture(),
        feesDragSummary: makeFeesDragFixture(),
        loadingPortfolioXray: false,
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const unmaskedHtml = renderToStaticMarkup(
        React.createElement(PortfolioXrayAndCorrelationPanel, {
          viewScope: 'investment',
          groupScopeKey: 'ALL'
        })
      )
      expect(unmaskedHtml).toContain('data-testid="portfolio-xray-panel"')
      expect(unmaskedHtml).toContain('data-testid="xray-score-gauge"')
      expect(unmaskedHtml).toContain('data-testid="xray-check-single_holding_concentration"')
      expect(unmaskedHtml).toContain('data-testid="xray-check-wash_sale_risk"')
      expect(unmaskedHtml).toContain('data-testid="correlation-matrix-grid"')
      expect(unmaskedHtml).toContain('0.82')
      expect(unmaskedHtml).toContain('--')
      expect(unmaskedHtml).toContain('data-testid="fees-drag-card"')
      expect(unmaskedHtml).toContain('83,625.17')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(unmaskedHtml).not.toMatch(HAN_RE)
      }

      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(PortfolioXrayAndCorrelationPanel, {
          viewScope: 'investment',
          groupScopeKey: 'ALL'
        })
      )
      expect(maskedHtml).toContain('data-testid="portfolio-xray-panel"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toContain('83,625.17')
      expect(maskedHtml).not.toContain('84,825.17')
    })

    it(`4. NlActionDraftCards renders parsed trade/deposit/alert/SIP drafts in ${locale} and masks amounts under privacyBlur`, () => {
      setLocale(locale)
      applyStoreState({
        accounts: [makeAccount()],
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const drafts = makeNlDraftsFixture()
      const unmaskedHtml = renderToStaticMarkup(
        React.createElement(NlActionDraftCards, {
          drafts,
          warnings: ['Verify account selection'],
          unmatchedLines: ['Random unparsed note']
        })
      )
      expect(unmaskedHtml).toContain('data-testid="ai-nl-action-cards"')
      expect(unmaskedHtml).toContain('data-testid="nl-action-card-draft-trade-1"')
      expect(unmaskedHtml).toContain('data-testid="nl-action-card-draft-deposit-2"')
      expect(unmaskedHtml).toContain('data-testid="nl-action-card-draft-alert-3"')
      expect(unmaskedHtml).toContain('data-testid="nl-action-card-draft-sip-4"')
      expect(unmaskedHtml).toContain('data-testid="nl-action-confirm-all-btn"')
      expect(unmaskedHtml).toContain('83,625.17')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(unmaskedHtml).not.toMatch(HAN_RE)
      }

      setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(NlActionDraftCards, { drafts })
      )
      expect(maskedHtml).toContain('data-testid="ai-nl-action-cards"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toContain('83,625.17')
    })

    it(`5. AiCopilotDrawer renders thread bar, context chip, provider selector (incl. ollama) & quick chips in ${locale}`, () => {
      setLocale(locale)
      const threads: CopilotThreadRecord[] = [
        {
          id: 'thr-1',
          title: 'Portfolio Rebalance Review',
          contextScope: 'rebalance',
          messageCount: 2,
          createdAt: '2026-12-14T08:00:00Z',
          updatedAt: '2026-12-14T08:05:00Z'
        }
      ]
      const messages: CopilotMessageRecord[] = [
        {
          id: 'msg-1',
          threadId: 'thr-1',
          role: 'user',
          content: 'Check concentration for AAPL',
          provider: null,
          modelLabel: null,
          proposedActionsJson: null,
          citedSymbols: ['AAPL'],
          createdAt: '2026-12-14T08:00:00Z'
        },
        {
          id: 'msg-2',
          threadId: 'thr-1',
          role: 'assistant',
          content: 'AAPL weight is within target bands.',
          provider: 'ollama',
          modelLabel: 'qwen2.5:14b',
          proposedActionsJson: null,
          citedSymbols: ['AAPL'],
          createdAt: '2026-12-14T08:01:00Z'
        }
      ]
      applyStoreState({
        activeView: 'rebalance',
        aiDrawerOpen: true,
        settings: DEFAULT_APP_SETTINGS,
        agentConfig: makeAgentConfigFixture(),
        agentConfigLoaded: true,
        mcpSettings: makeMcpSettingsFixture(),
        mcpStatus: makeMcpStatusFixture(),
        copilotThreads: threads,
        activeCopilotThreadId: 'thr-1',
        copilotMessages: messages,
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const html = renderToStaticMarkup(React.createElement(AiCopilotDrawer))
      expect(html).toContain('data-testid="ai-copilot-drawer"')
      expect(html).toContain('data-testid="ai-drawer-thread-bar"')
      expect(html).toContain('data-testid="ai-drawer-thread-select"')
      expect(html).toContain('data-testid="ai-drawer-new-thread-btn"')
      expect(html).toContain('data-testid="ai-drawer-context-chip"')
      expect(html).toContain('data-testid="ai-drawer-model-perm-bar"')
      expect(html).toContain('data-testid="ai-drawer-model-settings-toggle"')
      expect(html).toContain('data-testid="ai-drawer-provider-select"')
      expect(html).toContain('value="ollama"')
      expect(html).toContain('data-testid="ai-drawer-quick-chips"')
      expect(html).toContain('data-testid="ai-chip-nl-bookkeeping"')
      expect(html).toContain('data-testid="ai-chip-risk-check"')
      expect(html).toContain('data-testid="ai-chip-cash-deploy"')
      expect(html).not.toContain('data-testid="ai-chip-weekly-attribution"')
      expect(html).toContain('data-testid="ai-drawer-message-stream"')
      expect(html).toContain('data-testid="ai-cited-symbol-AAPL"')
      expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(html).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
      }
    })

    it(`6. V5SettingsSections renders all 5 domain permission toggles, locked live-trade guard & emergency kill switch in ${locale}`, () => {
      setLocale(locale)
      applyStoreState({
        settings: DEFAULT_APP_SETTINGS,
        agentConfig: makeAgentConfigFixture(),
        mcpSettings: makeMcpSettingsFixture({ killSwitchActive: false }),
        mcpStatus: makeMcpStatusFixture({ killSwitchActive: false }),
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const normalHtml = renderToStaticMarkup(
        React.createElement(V5SettingsSections, {
          initialOllamaPanelOpen: true,
          initialWebhookPanelOpen: true
        })
      )
      expect(normalHtml).toContain('data-testid="settings-mcp-permission-section"')
      expect(normalHtml).toContain('data-testid="mcp-kill-switch-btn"')
      expect(normalHtml).not.toContain('data-testid="mcp-kill-switch-active-banner"')
      expect(normalHtml).toContain('data-testid="mcp-domain-permissions-panel"')
      expect(normalHtml).toContain('data-testid="mcp-domain-ledgerRead"')
      expect(normalHtml).toContain('data-testid="mcp-domain-ledgerWrite"')
      expect(normalHtml).toContain('data-testid="mcp-domain-marketSync"')
      expect(normalHtml).toContain('data-testid="mcp-domain-wealthPlanning"')
      expect(normalHtml).toContain('data-testid="mcp-domain-brokerReadPreview"')
      expect(normalHtml).toContain('data-testid="mcp-domain-liveTradeApproval"')
      expect(normalHtml).toContain('data-testid="settings-ollama-panel"')
      expect(normalHtml).toContain('data-testid="settings-redacted-webhook-panel"')
      expect(normalHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(normalHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(normalHtml).not.toMatch(HAN_RE)
      }

      // Engage Emergency Kill Switch -> active banner renders immediately
      applyStoreState({
        mcpSettings: makeMcpSettingsFixture({ killSwitchActive: true }),
        mcpStatus: makeMcpStatusFixture({ killSwitchActive: true })
      })
      const killedHtml = renderToStaticMarkup(React.createElement(V5SettingsSections))
      expect(killedHtml).toContain('data-testid="mcp-kill-switch-btn"')
      expect(killedHtml).toContain('data-testid="mcp-kill-switch-active-banner"')
    })
  }

  it('7. Keeps toMinorUnits helper aligned with canary formatting expectations', () => {
    expect(toMinorUnits('83625.17', 'USD')).toBe(8362517)
  })
})
