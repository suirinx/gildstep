import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ALL_GROUP_SCOPE_KEY,
  DEFAULT_APP_SETTINGS,
  type AccountRecord,
  type BenchmarkPulseItem,
  type ComputedPosition,
  type InstrumentDossierData,
  type OhlcvWithIndicatorsResult,
  type PortfolioSummary,
  type ReturnCalendarResult,
  type SecurityStatus,
  type TechnicalIndicatorSeriesPoint
} from '../../src/shared/types/domain'
import { FX_SCALE, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import {
  OnboardingWizard,
  shouldShowOnboardingWizard
} from '../../src/renderer/components/onboarding/OnboardingWizard'
import { ReturnCalendarPanel } from '../../src/renderer/components/v194/ReturnCalendarPanel'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { TitleBar } from '../../src/renderer/components/layout/TitleBar'
import { WorkspaceContextHeader } from '../../src/renderer/components/layout/WorkspaceContextHeader'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { KlineOverlayChart } from '../../src/renderer/components/dossier/KlineOverlayChart'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/
const CANARY = '8362517'
const CANARY_FMT = '83,625.17'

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

function makeReturnCalendarFixture(): ReturnCalendarResult {
  const days: ReturnCalendarResult['days'] = Array.from({ length: 31 }, (_, idx) => {
    const day = idx + 1
    const date = `2026-12-${String(day).padStart(2, '0')}`
    // 2026-12-01 is Tuesday (weekday 2)
    const weekday = ((day + 0) % 7) + 1
    if (day === 10) {
      return {
        date,
        day,
        weekday,
        hasData: true,
        pnlBaseMinor: 8362517, // +83,625.17 canary
        returnPct: 1.85,
        netWorthBaseMinor: 458362517,
        cashFlowBaseMinor: 500000
      }
    }
    if (day === 11) {
      return {
        date,
        day,
        weekday,
        hasData: true,
        pnlBaseMinor: -125000,
        returnPct: -0.42,
        netWorthBaseMinor: 458237517,
        cashFlowBaseMinor: 0
      }
    }
    return {
      date,
      day,
      weekday,
      hasData: false,
      pnlBaseMinor: null,
      returnPct: null,
      netWorthBaseMinor: null,
      cashFlowBaseMinor: 0
    }
  })

  const months: ReturnCalendarResult['months'] = Array.from({ length: 12 }, (_, idx) => {
    const month = idx + 1
    const monthKey = `2026-${String(month).padStart(2, '0')}`
    if (month === 12) {
      return {
        month,
        monthKey,
        hasData: true,
        pnlBaseMinor: 8237517,
        returnPct: 1.43,
        positiveDays: 1,
        negativeDays: 1,
        flatDays: 0
      }
    }
    if (month === 11) {
      return {
        month,
        monthKey,
        hasData: true,
        pnlBaseMinor: -8362517,
        returnPct: -1.12,
        positiveDays: 8,
        negativeDays: 12,
        flatDays: 0
      }
    }
    return {
      month,
      monthKey,
      hasData: false,
      pnlBaseMinor: null,
      returnPct: null,
      positiveDays: 0,
      negativeDays: 0,
      flatDays: 0
    }
  })

  return {
    year: 2026,
    month: 12,
    currency: 'CNY',
    scope: 'net_worth',
    availableYears: [2026],
    days,
    months,
    monthSummary: {
      totalPnlBaseMinor: 8237517,
      returnPct: 1.43,
      positiveDays: 1,
      negativeDays: 1,
      flatDays: 0,
      winRatePct: 50,
      bestDay: { date: '2026-12-10', pnlBaseMinor: 8362517, returnPct: 1.85 },
      worstDay: { date: '2026-12-11', pnlBaseMinor: -125000, returnPct: -0.42 }
    },
    yearSummary: {
      totalPnlBaseMinor: 8362517,
      returnPct: 4.25,
      positiveDays: 9,
      negativeDays: 13,
      winRatePct: 40.9
    }
  }
}

function makeBenchmarkPulse8(): BenchmarkPulseItem[] {
  const defs = [
    ['CSI300', 'CSI 300', 85],
    ['HSI', 'Hang Seng', -45],
    ['SP500', 'S&P 500', 62],
    ['NDX100', 'Nasdaq-100', 110],
    ['SSE', 'SSE Composite', 34],
    ['GOLD_INTL', 'Spot Gold', 28],
    ['N225', 'Nikkei 225', -22],
    ['HSTECH', 'Hang Seng Tech', 140]
  ] as const
  return defs.map(([code, name, changeBps]) => ({
    id: `bm-${code}`,
    code,
    name,
    symbol: code,
    market: 'US',
    currency: 'USD',
    priceUnit: 'share',
    latestDate: '2026-12-14',
    latestValueScaled: toScaledPrice(4000),
    prevDate: '2026-12-13',
    prevValueScaled: toScaledPrice(3980),
    changeBps,
    source: 'yahoo',
    isStale: false,
    pointCount: 30
  }))
}

function makeOverviewFixture(): PortfolioSummary {
  return {
    scope: 'net_worth',
    groupScopeKey: ALL_GROUP_SCOPE_KEY,
    baseCurrency: 'CNY',
    displayCurrency: 'CNY',
    displayFxRateMicros: FX_SCALE,
    displayFxMissing: false,
    missingFxCurrencies: [],
    asOf: '2026-12-14',
    totalAssetsBaseMinor: 42_000_000,
    totalLiabilitiesBaseMinor: 1_000_000,
    netWorthBaseMinor: 41_000_000,
    cashTotalBaseMinor: 8_000_000,
    cashFrozenBaseMinor: 500_000,
    cashAvailableBaseMinor: 7_500_000,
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
      points: [
        {
          snapshotDate: '2026-12-12',
          netWorthBaseMinor: 40_800_000,
          totalAssetsBaseMinor: 41_800_000,
          bodExternalCashflowBaseMinor: 0,
          dailyReturn: 0,
          navUnit: 1.0,
          breakReason: null
        },
        {
          snapshotDate: '2026-12-14',
          netWorthBaseMinor: 41_000_000,
          totalAssetsBaseMinor: 42_000_000,
          bodExternalCashflowBaseMinor: 0,
          dailyReturn: 0.0049,
          navUnit: 1.0049,
          breakReason: null
        }
      ],
      cumulativeTwr: 0.0049,
      maxDrawdown: -0.012,
      hasBreaks: false
    },
    assetClassBreakdown: [],
    currencyExposure: []
  }
}

function makeAccount(): AccountRecord {
  return {
    id: 'acc-1',
    name: 'Core Broker',
    institution: 'IBKR',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-1',
    notes: null,
    archived: false
  }
}

function makePosition(): ComputedPosition {
  return {
    assetId: 'ast-aapl',
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    asset: {
      id: 'ast-aapl',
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
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: 'acc-1',
      groupId: 'grp-1',
      metadataJson: null,
      archived: false
    },
    quantityScaled: toScaledQty(100),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice(185.5),
    costBasisMinor: 1_855_000,
    costBasisBaseMinor: 1_855_000,
    marketPriceScaled: toScaledPrice(210.0),
    priceSource: 'yahoo',
    priceUnit: 'share',
    quoteAt: '2026-12-14',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: 2_100_000,
    marketValueBaseMinor: 2_100_000,
    fxRateToBaseMicros: FX_SCALE,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 245_000,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 245_000,
    totalNetPnlBaseMinor: 245_000,
    returnRatio: 0.1321
  }
}

function makeOhlcvFixture(): OhlcvWithIndicatorsResult {
  const series: TechnicalIndicatorSeriesPoint[] = Array.from({ length: 20 }, (_, i) => {
    const barDate = `2026-12-${String(i + 1).padStart(2, '0')}`
    const open = 180 + i * 1.4
    const close = open + 1.1
    return {
      barDate,
      open,
      high: close + 2,
      low: open - 1.5,
      close,
      volume: 1_000_000,
      ma5: close - 1,
      ma10: close - 2,
      ma20: close - 3,
      ma60: null,
      rsi14: 58,
      macdDif: 0.5,
      macdDea: 0.3,
      macdHist: 0.4,
      bollUpper: close + 6,
      bollMid: close - 2,
      bollLower: close - 10,
      atr14: 2.1
    }
  })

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
      fetchedAt: '2026-12-20T08:00:00Z'
    })),
    series,
    snapshot: {
      symbol: 'AAPL',
      market: 'US',
      adjMode: 'qfq',
      barCount: series.length,
      asOfDate: series[series.length - 1].barDate,
      latestClose: series[series.length - 1].close,
      ma5: 206,
      ma10: 205,
      ma20: 204,
      ma60: null,
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 1.1,
      biasMa20Pct: 2.4,
      overextendedAboveMa5: false,
      rsi14: 58,
      rsiZone: 'neutral',
      macdDif: 0.5,
      macdDea: 0.3,
      macdHist: 0.4,
      macdCross: 'golden_cross',
      bollUpper: 213,
      bollMid: 205,
      bollLower: 197,
      bollPositionPct: 65,
      atr14: 2.1,
      atrPct: 1.0,
      volumeRatio5d: 1.1,
      volumeRatio20d: 1.05,
      support60d: 178,
      resistance60d: 212,
      high180d: 215,
      low180d: 175,
      drawdownFrom180dHighPct: -3.2,
      buyZoneSignal: 'trend_pullback'
    },
    lastSyncedAt: '2026-12-20T08:00:00Z',
    source: 'yahoo_v8'
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('en')
})

describe('Gildstep v1.9.4 Everyday-Investor Visual & Interaction Delight Slice', () => {
  it('1. OnboardingWizard enforces strict first-run zero-demo gating and renders controls cleanly', () => {
    expect(
      shouldShowOnboardingWizard({
        bootstrapped: true,
        isLocked: false,
        dbHealthy: true,
        accountCount: 1,
        assetCount: 0,
        dismissed: false
      })
    ).toBe(false)
    expect(
      shouldShowOnboardingWizard({
        bootstrapped: true,
        isLocked: true,
        dbHealthy: true,
        accountCount: 0,
        assetCount: 0,
        dismissed: false
      })
    ).toBe(false)
    expect(
      shouldShowOnboardingWizard({
        bootstrapped: true,
        isLocked: false,
        dbHealthy: true,
        accountCount: 0,
        assetCount: 0,
        dismissed: false,
        forceOpen: true
      })
    ).toBe(true)

    setLocale('en')
    applyStoreState({
      activeProfile: 'real',
      bootstrapped: true,
      security: UNLOCKED_SEC,
      colorConvention: 'cn_red_up',
      accounts: [{ id: 'acc-existing' } as never]
    })

    const closedHtml = renderToStaticMarkup(React.createElement(OnboardingWizard))
    expect(closedHtml).toBe('')

    const step1Html = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 1 })
    )
    expect(step1Html).toContain('data-testid="onboarding-wizard"')
    expect(step1Html).toContain('data-testid="onboarding-create-ledger-btn"')
    expect(step1Html).not.toMatch(HAN_RE)
    expect(step1Html).not.toMatch(EMOJI_RE)
    expect(step1Html).not.toMatch(UNRESOLVED_SLOT_RE)

    const step2Html = renderToStaticMarkup(
      React.createElement(OnboardingWizard, { forceOpen: true, initialStep: 2 })
    )
    expect(step2Html).toContain('data-testid="onboarding-valuation-timezone"')
    expect(step2Html).not.toMatch(HAN_RE)
    expect(step2Html).not.toMatch(EMOJI_RE)
    expect(step2Html).not.toMatch(UNRESOLVED_SLOT_RE)
  })

  it('2. ReturnCalendarPanel renders Month & Year grids with N1 heatmap tokens and strict privacy masking', () => {
    setLocale('en')
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      returnCalendar: makeReturnCalendarFixture(),
      loadingReturnCalendar: false
    })

    const monthHtml = renderToStaticMarkup(
      React.createElement(ReturnCalendarPanel, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        baseCurrency: 'CNY',
        displayFxRateMicros: FX_SCALE,
        initialMode: 'month'
      })
    )
    expect(monthHtml).toContain('data-testid="return-calendar-panel"')
    expect(monthHtml).toContain('data-testid="return-calendar-mode-month"')
    expect(monthHtml).toContain('data-testid="return-calendar-mode-year"')
    expect(monthHtml).toContain('data-testid="return-calendar-grid"')
    expect(monthHtml).toContain('data-testid="return-calendar-day-2026-12-10"')
    expect(monthHtml).toContain('data-testid="return-calendar-day-detail"')
    expect(monthHtml).toContain('var(--heatmap-up-bg)')
    expect(monthHtml).toContain('var(--heatmap-down-bg)')
    expect(monthHtml).toContain(CANARY_FMT)
    expect(monthHtml).not.toMatch(HAN_RE)
    expect(monthHtml).not.toMatch(EMOJI_RE)
    expect(monthHtml).not.toMatch(UNRESOLVED_SLOT_RE)

    const yearHtml = renderToStaticMarkup(
      React.createElement(ReturnCalendarPanel, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        baseCurrency: 'CNY',
        displayFxRateMicros: FX_SCALE,
        initialMode: 'year'
      })
    )
    expect(yearHtml).toContain('data-testid="return-calendar-year-grid"')
    expect(yearHtml).toContain('data-testid="return-calendar-month-1"')
    expect(yearHtml).toContain('data-testid="return-calendar-month-12"')
    expect(yearHtml).toContain(CANARY_FMT)

    // Privacy Blur ON: zero leakage of canary 8362517 / 83,625.17
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: true }
    })
    const maskedMonthHtml = renderToStaticMarkup(
      React.createElement(ReturnCalendarPanel, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        baseCurrency: 'CNY',
        displayFxRateMicros: FX_SCALE,
        initialMode: 'month'
      })
    )
    const maskedYearHtml = renderToStaticMarkup(
      React.createElement(ReturnCalendarPanel, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        baseCurrency: 'CNY',
        displayFxRateMicros: FX_SCALE,
        initialMode: 'year'
      })
    )
    for (const masked of [maskedMonthHtml, maskedYearHtml]) {
      expect(masked).toContain('••••••')
      expect(masked).not.toContain(CANARY)
      expect(masked).not.toContain(CANARY_FMT)
      expect(masked).not.toContain('83.6K')
      expect(masked).not.toContain('82.4K')
    }
  })

  it('3. OverviewView provides above-the-fold Curve | Calendar switcher and % Y-axis in Simple mode vs NAV in Pro mode', () => {
    setLocale('en')
    applyStoreState({
      activeProfile: 'demo',
      uiExperienceMode: 'simple',
      settings: DEFAULT_APP_SETTINGS,
      security: UNLOCKED_SEC,
      overview: makeOverviewFixture(),
      accounts: [makeAccount()],
      positions: [makePosition()],
      returnCalendar: makeReturnCalendarFixture()
    })

    const simpleHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY'
      })
    )
    expect(simpleHtml).toContain('data-testid="overview-stage-curve-tab"')
    expect(simpleHtml).toContain('data-testid="overview-stage-calendar-tab"')
    expect(simpleHtml).toContain('data-y-axis-mode="pct"')
    expect(simpleHtml).not.toMatch(HAN_RE)
    expect(simpleHtml).not.toMatch(EMOJI_RE)

    const calendarTabHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY',
        initialStageTab: 'calendar'
      })
    )
    expect(calendarTabHtml).toContain('data-stage-tab="calendar"')
    expect(calendarTabHtml).toContain('data-testid="return-calendar-panel"')
    expect(calendarTabHtml).toContain('data-testid="return-calendar-grid"')

    applyStoreState({ uiExperienceMode: 'pro' })
    const proHtml = renderToStaticMarkup(
      React.createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'CNY'
      })
    )
    expect(proHtml).toContain('data-y-axis-mode="nav"')
  })

  it('4. Slim TitleBar expands strong brass active privacy pill while WorkspaceContextHeader caps Simple-mode ticker to CSI300 + SP500 + +6 badge', () => {
    setLocale('en')
    applyStoreState({
      activeProfile: 'real',
      uiExperienceMode: 'simple',
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      benchmarkPulse: makeBenchmarkPulse8()
    })

    const titleHtml = renderToStaticMarkup(React.createElement(TitleBar))
    expect(titleHtml).toContain('data-testid="titlebar-search-btn"')
    expect(titleHtml).toContain('data-testid="titlebar-record-btn"')
    expect(titleHtml).not.toContain('data-testid="demo-profile-banner"')
    expect(titleHtml).not.toContain('data-testid="titlebar-privacy-active-pill"')
    expect(titleHtml).not.toMatch(HAN_RE)
    expect(titleHtml).not.toMatch(EMOJI_RE)

    const simpleHeaderHtml = renderToStaticMarkup(React.createElement(WorkspaceContextHeader))
    expect(simpleHeaderHtml).toContain('data-testid="titlebar-index-chip-CSI300"')
    expect(simpleHeaderHtml).toContain('data-testid="titlebar-index-chip-SP500"')
    expect(simpleHeaderHtml).not.toContain('data-testid="titlebar-index-chip-HSI"')
    expect(simpleHeaderHtml).not.toContain('data-testid="titlebar-index-chip-NDX100"')
    expect(simpleHeaderHtml).toContain('data-testid="titlebar-index-more-btn"')
    expect(simpleHeaderHtml).toContain('+6')
    expect(simpleHeaderHtml).toContain('data-testid="titlebar-sync-badge"')
    expect(simpleHeaderHtml).toContain('data-testid="workspace-quote-status"')
    expect(simpleHeaderHtml).not.toMatch(HAN_RE)
    expect(simpleHeaderHtml).not.toMatch(EMOJI_RE)

    // Privacy Blur ON -> expanded soft-brass pill with EyeOff + active label
    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: true }
    })
    const privacyActiveHtml = renderToStaticMarkup(React.createElement(TitleBar))
    expect(privacyActiveHtml).toContain('data-testid="titlebar-privacy-btn"')
    expect(privacyActiveHtml).toContain('data-active="true"')
    expect(privacyActiveHtml).toContain('data-testid="titlebar-privacy-active-pill"')

    // Pro mode keeps 6 index chips and hides the +N badge
    applyStoreState({
      uiExperienceMode: 'pro',
      security: { ...UNLOCKED_SEC, privacyBlur: false }
    })
    const proHeaderHtml = renderToStaticMarkup(React.createElement(WorkspaceContextHeader))
    expect(proHeaderHtml).toContain('data-testid="titlebar-index-chip-CSI300"')
    expect(proHeaderHtml).toContain('data-testid="titlebar-index-chip-HSI"')
    expect(proHeaderHtml).toContain('data-testid="titlebar-index-chip-SP500"')
    expect(proHeaderHtml).toContain('data-testid="titlebar-index-chip-NDX100"')
    expect(proHeaderHtml).not.toContain('data-testid="titlebar-index-more-btn"')
  })

  it('5. HoldingsView collapses per-row secondary actions into holding-row-menu-btn-* overflow menu', () => {
    setLocale('en')
    applyStoreState({
      security: UNLOCKED_SEC,
      accounts: [makeAccount()],
      positions: [makePosition()]
    })

    const html = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        displayCurrency: 'USD',
        initialTab: 'positions'
      })
    )
    expect(html).toContain('data-testid="holding-row-menu-btn-AAPL"')
    expect(html).toContain('data-testid="holding-row-menu-AAPL"')
    expect(html).toContain('data-testid="holding-split-btn-AAPL"')
    expect(html).not.toMatch(HAN_RE)
    expect(html).not.toMatch(EMOJI_RE)
  })

  it('6. KlineOverlayChart and AssetReviewDrawer render dashed N1 Brass avg-cost line and hide it under privacyBlur', () => {
    setLocale('en')
    const ohlcv = makeOhlcvFixture()

    const directHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        avgCostPrice: 185.5,
        pnlPct: 13.21,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(directHtml).toContain('data-testid="kline-avg-cost-line"')
    expect(directHtml).toContain('stroke="var(--accent)"')
    expect(directHtml).toContain('185.50')
    expect(directHtml).toContain('+13.21%')
    expect(directHtml).not.toMatch(HAN_RE)
    expect(directHtml).not.toMatch(EMOJI_RE)

    const maskedDirectHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        avgCostPrice: 83625.17,
        pnlPct: 13.21,
        privacyBlur: true,
        onSync: () => {}
      })
    )
    expect(maskedDirectHtml).not.toContain('data-testid="kline-avg-cost-line"')
    expect(maskedDirectHtml).not.toContain(CANARY_FMT)
    expect(maskedDirectHtml).not.toContain(CANARY)

    // Verify AssetReviewDrawer passes real holding avgCostNative down to KlineOverlayChart
    const dossierData: InstrumentDossierData = {
      symbol: 'AAPL',
      name: 'Apple Inc.',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      assetId: 'ast-aapl',
      instrumentId: 'inst-aapl',
      watchlistItem: null,
      positionSummary: {
        assetId: 'ast-aapl',
        accountId: 'acc-1',
        accountName: 'Core Broker',
        quantityScaled: toScaledQty(100),
        avgCostUnitPriceScaled: toScaledPrice(185.5),
        marketPriceScaled: toScaledPrice(210.0),
        marketValueMinor: 2_100_000,
        marketValueBaseMinor: 2_100_000,
        costBasisMinor: 1_855_000,
        totalNetPnlBaseMinor: 245_000,
        returnRatio: 0.1321,
        quoteAt: '2026-12-14T16:00:00Z',
        priceSource: 'yahoo',
        isManualOverride: false
      },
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
      security: { ...UNLOCKED_SEC, privacyBlur: false },
      instrumentDossierRequest: { assetId: 'ast-aapl', symbol: 'AAPL', market: 'US' },
      instrumentDossierData: dossierData,
      instrumentOhlcv: ohlcv
    })

    const drawerHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'kline' })
    )
    expect(drawerHtml).toContain('data-testid="kline-avg-cost-line"')
    expect(drawerHtml).toContain('185.50')

    applyStoreState({
      security: { ...UNLOCKED_SEC, privacyBlur: true }
    })
    const maskedDrawerHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'kline' })
    )
    expect(maskedDrawerHtml).not.toContain('data-testid="kline-avg-cost-line"')
    expect(maskedDrawerHtml).not.toContain('185.50')
  })
})
