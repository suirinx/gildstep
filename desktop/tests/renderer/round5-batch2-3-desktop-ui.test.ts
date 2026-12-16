import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { rendererI18n, setRendererLocale } from '../../src/renderer/i18n/instance'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import {
  DEFAULT_LOCAL_UI_PREFERENCES,
  DEFAULT_OVERVIEW_MODULE_ORDER,
  THEME_PALETTE_DEFINITIONS
} from '../../src/renderer/stores/slices/sharedTypes'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import { MarketHomeView } from '../../src/renderer/views/MarketHomeView'
import { FundQuotaView } from '../../src/renderer/views/FundQuotaView'
import { MoreToolsHubView } from '../../src/renderer/views/MoreToolsHubView'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { SettingsView } from '../../src/renderer/views/SettingsView'
import { ReturnCalendarPanel } from '../../src/renderer/components/v194/ReturnCalendarPanel'
import { FundDetailPanel } from '../../src/renderer/components/modals/FundDetailPanel'
import { FindFundWizardModal } from '../../src/renderer/components/modals/FindFundWizardModal'
import {
  PortfolioCompositionPanel,
  buildValueWeightedSlices
} from '../../src/renderer/components/holdings/PortfolioCompositionPanel'
import { FundOverlapAndDiscoveryPanel } from '../../src/renderer/components/wavec/FundOverlapAndDiscoveryPanel'
import { OnboardingWizard } from '../../src/renderer/components/onboarding/OnboardingWizard'
import type { ComputedPosition, FundDisclosureRecord } from '../../src/shared/types/domain'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'

const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_MINOR = 836_251_700 // 8,362,517.00

function renderWithI18n(el: React.ReactElement): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: rendererI18n }, el))
}

function makePosition(params: {
  id: string
  symbol: string
  name: string
  market: ComputedPosition['asset']['market']
  assetClass: ComputedPosition['asset']['assetClass']
  currency: ComputedPosition['asset']['currency']
  marketValueBaseMinor: number
  unrealizedPnlBaseMinor?: number
  priceNative?: number
}): ComputedPosition {
  const priceScaled = Math.round((params.priceNative ?? 2.5) * PRICE_SCALE)
  return {
    assetId: params.id,
    asset: {
      id: params.id,
      accountId: 'acc-1',
      symbol: params.symbol,
      name: params.name,
      market: params.market,
      assetClass: params.assetClass,
      currency: params.currency,
      priceUnit: 'SHARE',
      lotSizeUnits: 1,
      allowFractional: true,
      notes: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z'
    },
    accountName: 'Main Account',
    quantityScaled: 1000 * QTY_SCALE,
    avgCostUnitPriceScaled: Math.round(2.0 * PRICE_SCALE),
    costBasisNativeMinor: params.marketValueBaseMinor - (params.unrealizedPnlBaseMinor ?? 0),
    costBasisBaseMinor: params.marketValueBaseMinor - (params.unrealizedPnlBaseMinor ?? 0),
    marketPriceScaled: priceScaled,
    marketValueMinor: params.marketValueBaseMinor,
    marketValueNativeMinor: params.marketValueBaseMinor,
    marketValueBaseMinor: params.marketValueBaseMinor,
    unrealizedPnlNativeMinor: params.unrealizedPnlBaseMinor ?? 0,
    unrealizedPnlBaseMinor: params.unrealizedPnlBaseMinor ?? 0,
    totalNetPnlBaseMinor: params.unrealizedPnlBaseMinor ?? 0,
    returnRatio: 0.25,
    weightBps: 5000,
    quoteAsOf: '2026-12-16',
    quoteSource: 'yahoo',
    quoteStale: false,
    fxMissing: false
  } as unknown as ComputedPosition
}

function makeTwoQuarterDisclosures(fundCode: string): FundDisclosureRecord[] {
  return [
    {
      id: 'disc-q2',
      fundSymbol: fundCode,
      fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
      disclosedAt: '2026-06-30',
      source: 'public',
      holdings: [
        { underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 850 },
        { underlyingSymbol: 'MSFT', underlyingName: 'Microsoft Corp.', weightBps: 800 },
        { underlyingSymbol: 'INTC', underlyingName: 'Intel Corp.', weightBps: 210 }
      ]
    },
    {
      id: 'disc-q3',
      fundSymbol: fundCode,
      fundName: 'GF Nasdaq-100 ETF Feeder (QDII) A',
      disclosedAt: '2026-09-30',
      source: 'public',
      holdings: [
        { underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 890 },
        { underlyingSymbol: 'MSFT', underlyingName: 'Microsoft Corp.', weightBps: 780 },
        { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 810 }
      ]
    }
  ] as unknown as FundDisclosureRecord[]
}

const originalStoreInitial = { ...useAppStore.getInitialState() }

function setStoreForSsr(patch: Partial<ReturnType<typeof useAppStore.getState>>): void {
  const nextState = {
    ...useAppStore.getState(),
    ...patch
  }
  Object.assign(useAppStore.getInitialState(), nextState)
  useAppStore.setState(nextState, true)
}

describe('Round 5 Batch 2 & Batch 3 Desktop UI', () => {
  beforeEach(() => {
    setRendererLocale('zh-CN')
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
    setStoreForSsr({
      activeView: 'overview',
      uiExperienceMode: 'simple',
      uiPreferences: {
        ...DEFAULT_LOCAL_UI_PREFERENCES,
        overviewModuleOrder: [...DEFAULT_OVERVIEW_MODULE_ORDER],
        hiddenOverviewModules: []
      },
      security: {
        ...originalStoreInitial.security,
        privacyBlur: false,
        isLocked: false
      },
      positions: [
        makePosition({
          id: 'pos-qdii',
          symbol: '270042',
          name: 'GF Nasdaq-100 ETF Feeder (QDII) A',
          market: 'CN_OTC_FUND',
          assetClass: 'mutual_fund',
          currency: 'CNY',
          marketValueBaseMinor: 90_000_00,
          unrealizedPnlBaseMinor: 12_000_00
        }),
        makePosition({
          id: 'pos-us',
          symbol: 'NVDA',
          name: 'NVIDIA Corporation',
          market: 'US',
          assetClass: 'equity_us',
          currency: 'USD',
          marketValueBaseMinor: 10_000_00,
          unrealizedPnlBaseMinor: 2_500_00,
          priceNative: 140
        })
      ],
      accounts: [
        {
          id: 'acc-1',
          name: 'Main Brokerage',
          accountType: 'brokerage',
          currency: 'CNY',
          isArchived: false
        }
      ] as unknown as ReturnType<typeof useAppStore.getState>['accounts'],
      assets: [
        { id: 'pos-qdii', symbol: '270042', name: 'GF Nasdaq-100' }
      ] as unknown as ReturnType<typeof useAppStore.getState>['assets'],
      overview: {
        scope: 'net_worth',
        groupScopeKey: 'all',
        baseCurrency: 'CNY',
        displayCurrency: 'CNY',
        displayFxRateMicros: 1_000_000,
        displayFxMissing: false,
        missingFxCurrencies: [],
        asOf: '2026-12-16',
        totalAssetsBaseMinor: 100_000_00,
        totalLiabilitiesBaseMinor: 0,
        netWorthBaseMinor: 100_000_00,
        cashTotalBaseMinor: 5_000_00,
        cashFrozenBaseMinor: 0,
        cashAvailableBaseMinor: 5_000_00,
        creditCardDebtBaseMinor: 0,
        otherLiabilitiesBaseMinor: 0,
        dailyChangeBaseMinor: 1_250_00,
        dailyChangeRatio: 0.0125,
        attribution: {
          pricePnlBaseMinor: 14_500_00,
          fxPnlBaseMinor: 200_00,
          dividendBaseMinor: 0,
          interestBaseMinor: 0,
          uncapitalizedFeeBaseMinor: 0,
          totalNetPnlBaseMinor: 14_700_00
        },
        xirr: { status: 'ok', rate: 0.142 },
        twr: {
          points: [],
          cumulativeTwr: 0.12,
          maxDrawdown: -0.02,
          hasBreaks: false
        },
        assetClassBreakdown: [],
        currencyExposure: []
      } as unknown as ReturnType<typeof useAppStore.getState>['overview'],
      fundDisclosures: makeTwoQuarterDisclosures('270042')
    })
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  it('1. Sidebar renders 5 everyday items + always-visible Market & Tools section while keeping Pro items folded in Simple Mode', () => {
    const simpleHtml = renderWithI18n(createElement(Sidebar))
    for (const id of ['overview', 'holdings', 'journal', 'returns', 'plan']) {
      expect(simpleHtml).toContain(`data-testid="nav-${id}"`)
    }
    expect(simpleHtml).toContain('data-testid="sidebar-market-tools-nav"')
    for (const id of ['market', 'quota', 'tools']) {
      expect(simpleHtml).toContain(`data-testid="nav-${id}"`)
    }
    for (const proId of ['rebalance', 'intel', 'alerts', 'short_term']) {
      expect(simpleHtml).not.toContain(`data-testid="nav-${proId}"`)
    }

    setStoreForSsr({ uiExperienceMode: 'pro' })
    const proHtml = renderWithI18n(createElement(Sidebar))
    expect(proHtml).toContain('data-testid="sidebar-pro-nav"')
    expect(proHtml).toContain('data-testid="nav-rebalance"')
    expect(proHtml).toContain('data-testid="nav-market"')
  })

  it('2. MarketHomeView, FundQuotaView, and MoreToolsHubView render complete sections with zero Han leak in en locale', () => {
    const marketHtml = renderWithI18n(
      createElement(MarketHomeView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(marketHtml).toContain('data-testid="market-home-view"')
    expect(marketHtml).toContain('data-testid="market-index-card-^NDX"')
    expect(marketHtml).toContain('data-testid="market-index-card-^GSPC"')
    expect(marketHtml).toContain('data-testid="market-index-card-^DJI"')
    for (const toolId of ['monthly', 'heatmap', 'concepts', 'calendar', 'disclosures', 'prediction']) {
      expect(marketHtml).toContain(`data-testid="market-feature-card-${toolId}"`)
    }
    expect(marketHtml).toContain('data-testid="market-fear-greed-card"')
    expect(marketHtml).toContain('data-testid="market-social-sentiment-card"')
    expect(marketHtml).toContain('data-testid="market-custom-watchlist"')
    expect(marketHtml).toContain('已持有')

    const quotaHtml = renderWithI18n(
      createElement(FundQuotaView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(quotaHtml).toContain('data-testid="fund-quota-view"')
    expect(quotaHtml).toContain('data-testid="qdii-quota-row-270042"')

    const toolsHtml = renderWithI18n(
      createElement(MoreToolsHubView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(toolsHtml).toContain('data-testid="more-tools-hub-view"')
    for (const grp of ['settings', 'import', 'invest', 'alerts', 'wealth', 'sync', 'about']) {
      expect(toolsHtml).toContain(`data-testid="more-tools-group-${grp}"`)
    }
    expect(toolsHtml).toContain('data-testid="more-tools-calibration-accordion"')

    // Strict English zero-Han check across all 3 new views
    setRendererLocale('en')
    const enCombined = [
      renderWithI18n(
        createElement(MarketHomeView, {
          viewScope: 'net_worth',
          groupScopeKey: 'all',
          displayCurrency: 'USD'
        })
      ),
      renderWithI18n(
        createElement(FundQuotaView, {
          viewScope: 'net_worth',
          groupScopeKey: 'all',
          displayCurrency: 'USD'
        })
      ),
      renderWithI18n(
        createElement(MoreToolsHubView, {
          viewScope: 'net_worth',
          groupScopeKey: 'all',
          displayCurrency: 'USD'
        })
      )
    ].join('\n')
    expect(/[\u4E00-\u9FFF]/.test(enCombined)).toBe(false)
  })

  it('3. OverviewView renders Valuation Hero, actually consumes overviewModuleOrder/hiddenOverviewModules, and respects hideTrendCharts', () => {
    setStoreForSsr({
      uiPreferences: {
        ...DEFAULT_LOCAL_UI_PREFERENCES,
        overviewModuleOrder: ['hero', 'holdings', 'nav_chart', 'qdii_estimates', 'attribution', 'recent_activity'],
        hiddenOverviewModules: ['recent_activity'],
        hideTrendCharts: true
      }
    })
    const html = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(html).toContain('data-testid="overview-valuation-hero-card"')
    expect(html).toContain('data-testid="overview-official-returns-card"')
    expect(html).toContain('data-testid="overview-quick-composition"')
    expect(html).toContain('data-testid="overview-quick-quota"')
    expect(html).toContain('data-testid="overview-quick-find-fund"')
    expect(html).toContain('data-testid="overview-qdii-estimates-module"')
    expect(html).toContain('data-testid="overview-charts-hidden-notice"')

    // Module ordering actually changes DOM order: holdings appears BEFORE nav_chart
    const holdingsPos = html.indexOf('data-testid="overview-module-holdings"')
    const chartPos = html.indexOf('data-testid="overview-module-nav_chart"')
    expect(holdingsPos).toBeGreaterThan(-1)
    expect(chartPos).toBeGreaterThan(-1)
    expect(holdingsPos).toBeLessThan(chartPos)

    // Hidden module is completely omitted from DOM
    expect(html).not.toContain('data-testid="overview-module-recent_activity"')
  })

  it('4. SettingsView exposes defaultLandingRoute, hideTrendCharts, pinnedMarketTools, and resetUiPreferences restores defaults', () => {
    useAppStore.getState().updateUiPreferences({
      defaultLandingRoute: 'market',
      hideTrendCharts: true,
      hiddenOverviewModules: ['nav_chart']
    })
    expect(useAppStore.getState().uiPreferences.defaultLandingRoute).toBe('market')
    expect(useAppStore.getState().uiPreferences.hideTrendCharts).toBe(true)

    const settingsHtml = renderWithI18n(
      createElement(SettingsView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(settingsHtml).toContain('data-testid="settings-default-landing-select"')
    expect(settingsHtml).toContain('data-testid="settings-hide-trend-charts-toggle"')
    expect(settingsHtml).toContain('data-testid="settings-reset-layout-btn"')

    useAppStore.getState().resetUiPreferences()
    expect(useAppStore.getState().uiPreferences.defaultLandingRoute).toBe('overview')
    expect(useAppStore.getState().uiPreferences.hideTrendCharts).toBe(false)
    expect(useAppStore.getState().uiPreferences.hiddenOverviewModules).toEqual([])
  })

  it('5. ReturnCalendarPanel renders Calendar/List, Day/Week/Month, Amount/Return toggles & reconciled Contribution with Privacy Canary 0-leak', () => {
    setStoreForSsr({
      returnCalendar: {
        year: 2026,
        month: 12,
        currency: 'CNY',
        days: [
          {
            date: '2026-12-14',
            day: 14,
            weekday: 1,
            hasData: true,
            pnlBaseMinor: PRIVACY_CANARY_MINOR,
            returnPct: 1.42,
            netWorthBaseMinor: PRIVACY_CANARY_MINOR * 10,
            cashFlowBaseMinor: 0
          },
          {
            date: '2026-12-15',
            day: 15,
            weekday: 2,
            hasData: true,
            pnlBaseMinor: -120_00,
            returnPct: -0.15,
            netWorthBaseMinor: PRIVACY_CANARY_MINOR * 10,
            cashFlowBaseMinor: 0
          }
        ],
        months: [
          {
            month: 12,
            monthKey: '2026-12',
            hasData: true,
            pnlBaseMinor: PRIVACY_CANARY_MINOR,
            returnPct: 1.27,
            positiveDays: 1,
            negativeDays: 1,
            flatDays: 0
          }
        ],
        monthSummary: {
          totalPnlBaseMinor: PRIVACY_CANARY_MINOR,
          returnPct: 1.27,
          positiveDays: 1,
          negativeDays: 1,
          winRatePct: 50,
          bestDay: { date: '2026-12-14', pnlBaseMinor: PRIVACY_CANARY_MINOR }
        },
        yearSummary: {
          totalPnlBaseMinor: PRIVACY_CANARY_MINOR,
          returnPct: 1.27,
          positiveDays: 1,
          negativeDays: 1,
          winRatePct: 50
        }
      } as unknown as ReturnType<typeof useAppStore.getState>['returnCalendar']
    })

    const listWeekHtml = renderWithI18n(
      createElement(ReturnCalendarPanel, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY',
        baseCurrency: 'CNY',
        displayFxRateMicros: 1_000_000,
        initialDisplayStyle: 'list',
        initialGranularity: 'week',
        initialMetric: 'return'
      })
    )
    expect(listWeekHtml).toContain('data-testid="return-calendar-view-calendar"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-view-list"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-gran-day"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-gran-week"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-gran-month"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-metric-amount"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-metric-return"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-week-strip"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-list-view"')
    expect(listWeekHtml).toContain('data-testid="return-calendar-contribution-panel"')
    expect(listWeekHtml).toContain('data-testid="return-contribution-holding-270042"')

    // Privacy Canary zero leak check
    setStoreForSsr({
      security: { ...useAppStore.getState().security, privacyBlur: true }
    })
    const maskedHtml = renderWithI18n(
      createElement(ReturnCalendarPanel, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY',
        baseCurrency: 'CNY',
        displayFxRateMicros: 1_000_000,
        initialDisplayStyle: 'list',
        initialGranularity: 'day',
        initialMetric: 'amount'
      })
    )
    expect(maskedHtml).not.toContain(PRIVACY_CANARY)
    expect(maskedHtml).not.toContain('8,362,517')
  })

  it('6. FundDetailPanel renders all 12 sections with truthful quarterly diff, Privacy Canary 0-leak, and FundOverlap upgrades cap to 10', () => {
    const posWithCanary = makePosition({
      id: 'pos-qdii-canary',
      symbol: '270042',
      name: 'GF Nasdaq-100 ETF Feeder (QDII) A',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      marketValueBaseMinor: PRIVACY_CANARY_MINOR,
      unrealizedPnlBaseMinor: 1_000_00
    })

    const detailHtml = renderWithI18n(
      createElement(FundDetailPanel, {
        fundCode: '270042',
        position: posWithCanary,
        disclosures: makeTwoQuarterDisclosures('270042'),
        privacyBlur: true
      })
    )
    for (let i = 1; i <= 12; i++) {
      expect(detailHtml).toContain(`data-testid="fund-detail-section-${i}"`)
    }
    // 2 quarters provided -> NVDA is new, INTC dropped from top 10
    expect(detailHtml).toContain('data-testid="fund-detail-holding-NVDA"')
    expect(detailHtml).toContain('data-testid="fund-detail-holding-INTC"')
    // Privacy Canary zero leak
    expect(detailHtml).not.toContain(PRIVACY_CANARY)
    expect(detailHtml).not.toContain('8,362,517')

    // Single-quarter disclosure must honestly show no-prior-report notice
    const singleQuarterHtml = renderWithI18n(
      createElement(FundDetailPanel, {
        fundCode: '270042',
        position: posWithCanary,
        disclosures: [makeTwoQuarterDisclosures('270042')[1]],
        privacyBlur: false
      })
    )
    expect(singleQuarterHtml).toContain('data-testid="fund-detail-no-prior-note"')

    // FundOverlapAndDiscoveryPanel exposes 10-fund cap and interactive 4-in-1 guide buttons
    const overlapHtml = renderWithI18n(
      createElement(FundOverlapAndDiscoveryPanel, {
        funds: [],
        privacyBlur: false,
        initialTab: 'overlap'
      })
    )
    expect(overlapHtml).toContain('data-max-compare-funds="10"')

    const discoveryHtml = renderWithI18n(
      createElement(FundOverlapAndDiscoveryPanel, {
        funds: [],
        privacyBlur: false,
        initialTab: 'discovery'
      })
    )
    for (const mode of ['direction', 'company', 'search', 'ocr']) {
      expect(discoveryHtml).toContain(`data-testid="fund-discovery-guide-btn-${mode}"`)
    }
  })

  it('7. Unified 4-in-1 FindFundWizardModal supports direction counts, up to 8 companies cap, live search, and OCR', () => {
    const dirHtml = renderWithI18n(
      createElement(FindFundWizardModal, {
        forceOpen: true,
        initialTab: 'direction',
        initialDirectionStep: 1
      })
    )
    expect(dirHtml).toContain('data-testid="find-fund-wizard-modal"')
    expect(dirHtml).toContain('data-testid="find-fund-direction-card-nasdaq100"')
    expect(dirHtml).toContain('data-testid="find-fund-direction-card-sp500"')

    // Company mode with 8 companies selected shows max-8 notice
    const eightCompanies = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'AVGO', 'GOOGL', 'TSLA']
    const compStep1Html = renderWithI18n(
      createElement(FindFundWizardModal, {
        forceOpen: true,
        initialTab: 'company',
        initialCompanyStep: 1,
        initialSelectedCompanies: [...eightCompanies, 'AMD']
      })
    )
    expect(compStep1Html).toContain('data-testid="find-fund-company-max-notice"')
    expect(compStep1Html).toContain('8/8')

    // Company step 4 ranked results
    const compStep4Html = renderWithI18n(
      createElement(FindFundWizardModal, {
        forceOpen: true,
        initialTab: 'company',
        initialCompanyStep: 4,
        initialSelectedCompanies: ['AAPL', 'NVDA']
      })
    )
    expect(compStep4Html).toContain('data-testid="find-fund-result-270042"')

    // Search & OCR modes
    const searchHtml = renderWithI18n(
      createElement(FindFundWizardModal, { forceOpen: true, initialTab: 'search' })
    )
    expect(searchHtml).toContain('data-testid="find-fund-search-input"')

    const ocrHtml = renderWithI18n(
      createElement(FindFundWizardModal, { forceOpen: true, initialTab: 'ocr' })
    )
    expect(ocrHtml).toContain('data-testid="find-fund-launch-ocr-btn"')
  })

  it('8. PortfolioCompositionPanel weights donuts strictly by actual market value (never equal weight) with Privacy Canary 0-leak', () => {
    const slices = buildValueWeightedSlices(
      [
        { key: 'qdii', label: 'QDII', valueMinor: 90_000_00 },
        { key: 'us', label: 'US', valueMinor: 10_000_00 }
      ],
      'Other'
    )
    expect(slices[0].weightPct).toBeCloseTo(90.0, 2)
    expect(slices[1].weightPct).toBeCloseTo(10.0, 2)

    const canaryPos = makePosition({
      id: 'pos-big',
      symbol: '270042',
      name: 'GF Nasdaq-100',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      marketValueBaseMinor: PRIVACY_CANARY_MINOR
    })
    const smallPos = makePosition({
      id: 'pos-small',
      symbol: 'NVDA',
      name: 'NVIDIA Corporation',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      marketValueBaseMinor: Math.round(PRIVACY_CANARY_MINOR / 9)
    })

    const compHtml = renderWithI18n(
      createElement(PortfolioCompositionPanel, {
        positionsOverride: [canaryPos, smallPos],
        baseCurrencyOverride: 'CNY',
        privacyBlurOverride: true
      })
    )
    expect(compHtml).toContain('data-testid="portfolio-composition-panel"')
    expect(compHtml).toContain('data-testid="composition-kpi-valuation"')
    expect(compHtml).toContain('data-testid="composition-kpi-max-single"')
    expect(compHtml).toContain('data-testid="composition-kpi-top-concentration"')
    expect(compHtml).toContain('data-testid="composition-donut-product-type"')
    expect(compHtml).toContain('data-testid="composition-donut-direction"')
    expect(compHtml).toContain('data-testid="composition-donut-fund-dist"')
    expect(compHtml).toContain('data-testid="composition-donut-region"')
    expect(compHtml).toContain('data-testid="composition-donut-currency"')
    expect(compHtml).toContain('data-testid="composition-donut-lookthrough"')
    // Weighted 90.0% / 10.0%, NOT equal 50.0%
    expect(compHtml).toContain('data-weight-pct="90.0"')
    expect(compHtml).toContain('data-weight-pct="10.0"')
    // Privacy Canary zero leak
    expect(compHtml).not.toContain(PRIVACY_CANARY)
    expect(compHtml).not.toContain('8,362,517')
  })

  it('9. OnboardingWizard Step 2 renders 5 live theme preview cards synchronized with gain/loss color convention', () => {
    setStoreForSsr({ colorConvention: 'cn_red_up' })
    const cnHtml = renderWithI18n(
      createElement(OnboardingWizard, { forceOpen: true, initialStep: 2 })
    )
    expect(cnHtml).toContain('data-testid="onboarding-live-theme-preview"')
    for (const pal of THEME_PALETTE_DEFINITIONS) {
      expect(cnHtml).toContain(`data-testid="onboarding-theme-preview-card-${pal.id}"`)
    }
    expect(cnHtml).toContain('data-gain-color="#D94B4B"')
    expect(cnHtml).toContain('data-loss-color="#259D6E"')

    setStoreForSsr({ colorConvention: 'intl_green_up' })
    const intlHtml = renderWithI18n(
      createElement(OnboardingWizard, { forceOpen: true, initialStep: 2 })
    )
    expect(intlHtml).toContain('data-gain-color="#259D6E"')
    expect(intlHtml).toContain('data-loss-color="#D94B4B"')
  })
})
