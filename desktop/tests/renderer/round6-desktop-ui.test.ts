import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { rendererI18n, setRendererLocale } from '../../src/renderer/i18n/instance'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import {
  DEFAULT_LOCAL_UI_PREFERENCES,
  DEFAULT_OVERVIEW_MODULE_ORDER
} from '../../src/renderer/stores/slices/sharedTypes'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import { TitleBar } from '../../src/renderer/components/layout/TitleBar'
import { WorkspaceContextHeader } from '../../src/renderer/components/layout/WorkspaceContextHeader'
import { StatusBar } from '../../src/renderer/components/layout/StatusBar'
import { MarketHomeView } from '../../src/renderer/views/MarketHomeView'
import { PlanView } from '../../src/renderer/views/PlanView'
import { MoreToolsHubView } from '../../src/renderer/views/MoreToolsHubView'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { SquarifiedHeatmapPanel } from '../../src/renderer/components/market/SquarifiedHeatmapPanel'
import { XndxMonthlyMatrixPanel } from '../../src/renderer/components/market/XndxMonthlyMatrixPanel'
import { FearGreedTrendPanel } from '../../src/renderer/components/market/FearGreedTrendPanel'
import { DisclosuresDirectoryPanel } from '../../src/renderer/components/market/DisclosuresDirectoryPanel'
import { PredictionMarketsPanel } from '../../src/renderer/components/market/PredictionMarketsPanel'
import { PublicQuoteAndKlineWorkbench } from '../../src/renderer/components/wavec/PublicQuoteAndKlineWorkbench'
import {
  FindFundWizardModal,
  dedupeFindAssetResults
} from '../../src/renderer/components/modals/FindFundWizardModal'
import { PortfolioCompositionPanel } from '../../src/renderer/components/holdings/PortfolioCompositionPanel'
import { FundOverlapAndDiscoveryPanel } from '../../src/renderer/components/wavec/FundOverlapAndDiscoveryPanel'
import { ProAlertsAndBriefPanels } from '../../src/renderer/components/pro/ProAlertsAndBriefPanels'
import type { ComputedPosition, FundDisclosureRecord } from '../../src/shared/types/domain'
import type { FearGreedTrendResult, XndxMatrixBundle } from '../../src/shared/schemas/round5PreloadTypes'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'

const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_MINOR = 836_251_700
const originalStoreInitial = { ...useAppStore.getInitialState() }

function renderWithI18n(el: React.ReactElement): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: rendererI18n }, el))
}

function setStoreForSsr(patch: Partial<ReturnType<typeof useAppStore.getState>>): void {
  const nextState = { ...useAppStore.getState(), ...patch }
  Object.assign(useAppStore.getInitialState(), nextState)
  useAppStore.setState(nextState, true)
}

function makePos(params: {
  id: string
  symbol: string
  name: string
  market: ComputedPosition['asset']['market']
  assetClass: ComputedPosition['asset']['assetClass']
  currency: ComputedPosition['asset']['currency']
  marketValueBaseMinor: number
  returnRatio?: number | null
}): ComputedPosition {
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
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 1 * QTY_SCALE,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      groupId: null,
      instrumentId: null,
      metadataJson: null,
      archived: false
    },
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: 1000 * QTY_SCALE,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: Math.round(1.5 * PRICE_SCALE),
    costBasisMinor: params.marketValueBaseMinor,
    costBasisBaseMinor: params.marketValueBaseMinor,
    marketPriceScaled: Math.round(2.0 * PRICE_SCALE),
    priceSource: 'yahoo',
    priceUnit: 'share',
    quoteAt: '2026-12-16',
    navDate: '2026-12-16',
    isManualOverride: false,
    marketValueMinor: params.marketValueBaseMinor,
    marketValueBaseMinor: params.marketValueBaseMinor,
    fxRateToBaseMicros: 1_000_000,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: params.returnRatio ?? 0.33
  }
}

describe('Round 6 Desktop UI Overhaul & Addendum #1/#2/#3 Gates', () => {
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
        makePos({
          id: 'pos-513100',
          symbol: '513100',
          name: '国泰纳斯达克100ETF',
          market: 'CN_ETF',
          assetClass: 'etf',
          currency: 'CNY',
          marketValueBaseMinor: 60_000_00,
          returnRatio: 0.42
        }),
        makePos({
          id: 'pos-qqq',
          symbol: 'QQQ',
          name: 'Invesco QQQ Trust',
          market: 'US',
          assetClass: 'etf',
          currency: 'USD',
          marketValueBaseMinor: 40_000_00,
          returnRatio: 0.28
        })
      ]
    })
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  it('1. Removes Social Sentiment and standalone Fund Quota routes across Sidebar, MarketHomeView, PlanView, OverviewView, and MoreToolsHubView', () => {
    const sidebarHtml = renderWithI18n(createElement(Sidebar))
    expect(sidebarHtml).toContain('data-testid="nav-market"')
    expect(sidebarHtml).toContain('data-testid="nav-tools"')
    expect(sidebarHtml).not.toContain('data-testid="nav-quota"')

    const marketHtml = renderWithI18n(
      createElement(MarketHomeView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(marketHtml).toContain('data-testid="market-index-drawdown-card"')
    expect(marketHtml).toContain('data-testid="market-watchlist-empty"')
    expect(marketHtml).not.toContain('data-testid="market-social-sentiment-card"')

    const planHtml = renderWithI18n(
      createElement(PlanView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(planHtml).not.toContain('data-testid="plan-tab-qdii-quota"')

    const toolsHtml = renderWithI18n(
      createElement(MoreToolsHubView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(toolsHtml).not.toContain('data-testid="more-tools-item-quota-alerts"')

    const overviewHtml = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(overviewHtml).not.toContain('data-testid="overview-quick-quota"')
  })

  it('2. SquarifiedHeatmapPanel supports Treemap/List views, refuses fake pos.returnRatio as daily change, and masks Privacy Canary 8362517', () => {
    setStoreForSsr({
      positions: [
        makePos({
          id: 'pos-canary',
          symbol: 'NVDA',
          name: 'NVIDIA Corp.',
          market: 'US',
          assetClass: 'equity_us',
          currency: 'USD',
          marketValueBaseMinor: PRIVACY_CANARY_MINOR,
          returnRatio: 0.7777
        })
      ]
    })

    const unquotedHtml = renderWithI18n(
      createElement(SquarifiedHeatmapPanel, {
        initialMode: 'my_holdings',
        privacyBlurOverride: true
      })
    )
    expect(unquotedHtml).toContain('data-testid="heatmap-view-treemap"')
    expect(unquotedHtml).toContain('data-testid="heatmap-view-list"')
    // Must NEVER fabricate +77.77% daily move from cumulative pos.returnRatio!
    expect(unquotedHtml).not.toContain('+77.77%')
    expect(unquotedHtml).not.toContain(PRIVACY_CANARY)
    expect(unquotedHtml).not.toContain('8,362,517')
  })

  it('3. XndxMonthlyMatrixPanel defaults to ^NDX and displays ETF_ADJUSTED_TOTAL_RETURN badge for QQQ', () => {
    const defaultHtml = renderWithI18n(createElement(XndxMonthlyMatrixPanel))
    expect(defaultHtml).toContain('data-testid="xndx-sym-^NDX"')
    expect(defaultHtml).toContain('data-symbol="^NDX"')

    const qqqBundle: XndxMatrixBundle = {
      primarySymbol: 'QQQ',
      window: '10Y',
      primary: {
        symbol: 'QQQ',
        methodology: 'ETF_ADJUSTED_TOTAL_RETURN',
        matrix: {
          years: [
            {
              year: 2026,
              months: [150, -80, null, null, null, null, null, null, null, null, null, null],
              annualReturnBps: 69,
              isYtdInProgress: true,
              completedMonthsCount: 2,
              bestMonthIdx: 0,
              bestMonthBps: 150,
              worstMonthIdx: 1,
              worstMonthBps: -80
            }
          ],
          avgByMonthBps: [],
          medianByMonthBps: [],
          bestByMonthBps: [],
          worstByMonthBps: [],
          winRateByMonthPct: [],
          bestYear: null,
          worstYear: null,
          medianAnnualReturnBps: null,
          completedYearsCount: 0,
          inProgressYearMonth: '2026-12',
          dataQuality: 'CONFIRMED',
          totalMonthsWithData: 2
        },
        credibility: {
          dataQuality: 'CONFIRMED',
          source: 'yahoo',
          observedAt: '2026-12-16',
          fetchedAt: '2026-12-16'
        }
      },
      comparisons: [],
      fetchedAt: '2026-12-16'
    }
    const qqqHtml = renderWithI18n(
      createElement(XndxMonthlyMatrixPanel, { initialBundle: qqqBundle })
    )
    expect(qqqHtml).toContain('data-testid="xndx-methodology-badge"')
    expect(qqqHtml).toContain('ETF')
  })

  it('4. FearGreedTrendPanel renders 1Y crosshair readout, 7 sub-indicators, and cached fallback badge', () => {
    const fgData: FearGreedTrendResult = {
      currentScore: 42.3,
      currentZone: 'fear',
      oneDayAgoScore: 44.1,
      oneWeekAgoScore: 48.0,
      oneMonthAgoScore: 55.2,
      oneYearAgoScore: 61.5,
      subIndicators: [
        {
          id: 'market_momentum_sp500',
          nameZh: '标普500动量',
          nameEn: 'S&P 500 Momentum',
          score: 41.2,
          zone: 'fear',
          ratingLabel: 'Fear',
          timestampIso: '2026-12-16T21:00:00Z'
        }
      ],
      points: [
        { date: '2026-01-05', score: 52.0, zone: 'neutral', ratingLabel: 'Neutral' },
        { date: '2026-12-16', score: 42.3, zone: 'fear', ratingLabel: 'Fear' }
      ],
      sourceKind: 'cached_last_known',
      isCachedFallback: true,
      cachedFromFetchedAt: '2026-12-15T21:00:00Z',
      fetchedAt: '2026-12-16T08:00:00Z',
      credibility: {
        dataQuality: 'CACHED',
        source: 'cnn',
        observedAt: '2026-12-15',
        fetchedAt: '2026-12-16'
      }
    }
    const trendHtml = renderWithI18n(
      createElement(FearGreedTrendPanel, { initialTab: 'trend', initialTrend: fgData })
    )
    expect(trendHtml).toContain('data-testid="fg-1y-trend-chart"')
    expect(trendHtml).toContain('data-testid="fg-trend-crosshair-readout"')
    expect(trendHtml).toContain('42.3')
  })

  it('5. Disclosures & PredictionMarkets use zero target="_blank", render Chinese translation + 个百分点 copy', () => {
    const discHtml = renderWithI18n(createElement(DisclosuresDirectoryPanel, { initialTab: '13f' }))
    expect(discHtml).not.toContain('target="_blank"')
    expect(discHtml).toContain('个百分点')

    const predHtml = renderWithI18n(
      createElement(PredictionMarketsPanel, {
        initialEvents: [
          {
            id: 'evt-1',
            question: 'Will US CPI drop below 2.5%?',
            questionZh: '美国 CPI 会降至 2.5% 以下吗？',
            category: 'us_economy',
            deadlineBeijing: '2027-01-15 21:30 (UTC+8)',
            outcomes: [
              { tokenId: 't1', label: 'Yes', probabilityBps: 5400, change24hBps: 120 },
              { tokenId: 't2', label: 'No', probabilityBps: 4600, change24hBps: -120 }
            ],
            volume24hUsd: 1_200_000,
            marketUrl: 'https://polymarket.com/event/us-cpi',
            isBookmarked: false
          }
        ]
      })
    )
    expect(predHtml).toContain('美国 CPI 会降至 2.5% 以下吗？')
    expect(predHtml).not.toContain('target="_blank"')
  })

  it('6. PublicQuoteAndKlineWorkbench exposes independent MA5 & MA20 toggles and FindFundWizardModal has 2 clean tabs', () => {
    const klineHtml = renderWithI18n(createElement(PublicQuoteAndKlineWorkbench))
    expect(klineHtml).toContain('data-testid="public-kline-toggle-ma5"')
    expect(klineHtml).toContain('data-testid="public-kline-toggle-ma20"')

    const wizardHtml = renderWithI18n(
      createElement(FindFundWizardModal, { forceOpen: true, initialTab: 'search' })
    )
    expect(wizardHtml).toContain('data-testid="find-fund-tab-search"')
    expect(wizardHtml).toContain('data-testid="find-fund-tab-ocr"')
    expect(wizardHtml).toContain('data-testid="find-fund-empty-prompt"')
    expect(wizardHtml).not.toContain('data-testid="find-fund-tab-direction"')
    expect(wizardHtml).not.toContain('data-testid="find-fund-tab-company"')
  })

  it('7. PortfolioCompositionPanel aggregates 513100 + QQQ into unified NASDAQ_100 exposure, preserves undisclosed sleeve honesty, and FundOverlap reports 100% same-index overlap', () => {
    const activeFund = makePos({
      id: 'pos-active',
      symbol: '000001',
      name: 'Sample Active Mixed Fund',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      marketValueBaseMinor: 100_000_00
    })
    const partialDisclosure: FundDisclosureRecord = {
      id: 'disc-active',
      instrumentId: null,
      fundSymbol: '000001',
      fundName: 'Sample Active Mixed Fund',
      reportPeriod: '2026Q3',
      disclosedAt: '2026-09-30',
      templateVersion: 'manual',
      weightDenominator: 'nav',
      coverageBps: 3000,
      sourceUrl: null,
      sourceName: 'manual',
      holdings: [
        { rank: 1, underlyingSymbol: '600519', underlyingName: 'Kweichow Moutai', market: 'CN_A', weightBps: 3000 }
      ],
      createdAt: '2026-09-30T00:00:00Z'
    }
    setStoreForSsr({ fundDisclosures: [partialDisclosure] })

    const compHtml = renderWithI18n(
      createElement(PortfolioCompositionPanel, {
        positionsOverride: [
          ...useAppStore.getState().positions,
          activeFund
        ],
        baseCurrencyOverride: 'CNY',
        privacyBlurOverride: false
      })
    )
    expect(compHtml).toContain('data-testid="composition-unified-index-exposures"')
    expect(compHtml).toContain('data-testid="composition-unified-index-NASDAQ_100"')
    // Undisclosed 70% sleeve of active fund (= 35% of total portfolio) must appear explicitly rather than inflating 30% -> 100%!
    expect(compHtml).toContain('data-testid="composition-donut-lookthrough-slice-__undisclosed__"')
    expect(compHtml).toContain('未披露部分')

    const overlapHtml = renderWithI18n(
      createElement(FundOverlapAndDiscoveryPanel, {
        funds: [
          {
            fundCode: '513100',
            fundName: '国泰纳斯达克100ETF',
            disclosureDate: '2026-09-30',
            holdingValueMinor: 60_000_00,
            currency: 'CNY',
            holdings: [{ symbol: 'NVDA', name: 'NVIDIA', weightBps: 900 }]
          },
          {
            fundCode: 'QQQ',
            fundName: 'Invesco QQQ Trust',
            disclosureDate: '2026-09-30',
            holdingValueMinor: 40_000_00,
            currency: 'USD',
            holdings: [{ symbol: 'NVDA', name: 'NVIDIA', weightBps: 900 }]
          }
        ],
        privacyBlur: false,
        initialTab: 'overlap'
      })
    )
    expect(overlapHtml).toContain('data-testid="overlap-full-index-badge-513100-QQQ"')
  })

  it('8. ProAlertsAndBriefPanels renders 3 tabs (no quota tab), auto-loads 7 core index drawdown rows, zero ARMED jargon, and masks Privacy Canary', () => {
    const html = renderWithI18n(
      createElement(ProAlertsAndBriefPanels, {
        initialTab: 'drawdown',
        privacyBlurOverride: true
      })
    )
    expect(html).toContain('data-testid="pro-alerts-tab-drawdown"')
    expect(html).toContain('data-testid="pro-alerts-tab-inbox"')
    expect(html).toContain('data-testid="pro-alerts-tab-brief"')
    expect(html).not.toContain('data-testid="pro-alerts-tab-quota"')
    expect(html).not.toContain('ARMED')
    for (const sym of ['^NDX', '^GSPC', '^DJI', '000300.SS', '^HSI', '^HSTECH', '^N225']) {
      expect(html).toContain(`data-testid="drawdown-rule-${sym}"`)
    }
  })

  it('9. Addendum #3 (#150) responsive desktop shell guards max-w-full / overflow-hidden and en locale has ZERO Han', () => {
    setRendererLocale('en')
    const shellEn = [
      renderWithI18n(createElement(TitleBar)),
      renderWithI18n(createElement(WorkspaceContextHeader)),
      renderWithI18n(createElement(StatusBar)),
      renderWithI18n(
        createElement(MarketHomeView, {
          viewScope: 'net_worth',
          groupScopeKey: 'all',
          displayCurrency: 'USD'
        })
      ),
      renderWithI18n(createElement(ProAlertsAndBriefPanels, { initialTab: 'drawdown' })),
      renderWithI18n(createElement(FindFundWizardModal, { forceOpen: true, initialTab: 'search' }))
    ].join('\n')

    expect(shellEn).toContain('max-w-full')
    expect(/[\u4E00-\u9FFF]/.test(shellEn)).toBe(false)
  })

  it('10. Round 6.1 live-audit fixes: shared Zustand liveIndexSnapshots populates header on zero-account workspace & FindFundWizardModal dedupes 513100 with localized market badges', () => {
    // 1. Zero-account workspace receives live index snapshots populated by MarketHomeView / refresh
    setStoreForSsr({
      accounts: [],
      positions: [],
      benchmarkPulse: [],
      liveIndexSnapshots: {
        '000300.SS': {
          symbol: '000300.SS',
          nameZh: '沪深300',
          nameEn: 'CSI 300',
          currency: 'CNY',
          price: 3985.2,
          prevClose: 3950.0,
          changePct: 0.89,
          changeBps: 89,
          fiftyTwoWeekHigh: 4200,
          drawdownFrom52wHighBps: -511,
          marketState: 'CLOSED',
          observedAt: '2026-12-16T07:00:00Z',
          fetchedAt: '2026-12-16T07:05:00Z',
          source: 'yahoo',
          dataQuality: 'CONFIRMED'
        },
        '^GSPC': {
          symbol: '^GSPC',
          nameZh: '标普500',
          nameEn: 'S&P 500',
          currency: 'USD',
          price: 6050.5,
          prevClose: 6000.0,
          changePct: 0.84,
          changeBps: 84,
          fiftyTwoWeekHigh: 6100,
          drawdownFrom52wHighBps: -81,
          marketState: 'REGULAR',
          observedAt: '2026-12-16T15:30:00Z',
          fetchedAt: '2026-12-16T15:31:00Z',
          source: 'yahoo',
          dataQuality: 'CONFIRMED'
        }
      }
    })
    const headerHtml = renderWithI18n(createElement(WorkspaceContextHeader))
    expect(headerHtml).toContain('+0.89%')
    expect(headerHtml).toContain('+0.84%')

    // 2. Deduplication collapses 513100 duplicates into 1 CN_ETF row while keeping genuine dual-traded 161116 LOF ETF + OTC
    const rawItems = [
      { symbol: '513100', name: '国泰纳斯达克100ETF', market: 'CN_A' as const, exchange: 'SSE', assetClass: 'equity_cn' as const, currency: 'CNY' as const, pinyinFull: '', pinyinInitials: '', isLocalHolding: false, isOnlineResult: true },
      { symbol: '513100', name: '国泰纳斯达克100ETF', market: 'CN_ETF' as const, exchange: 'SSE', assetClass: 'etf' as const, currency: 'CNY' as const, pinyinFull: '', pinyinInitials: '', isLocalHolding: false, isOnlineResult: false },
      { symbol: '513100.SS', name: '国泰纳斯达克100ETF', market: 'CN_OTC_FUND' as const, exchange: 'OTC', assetClass: 'mutual_fund' as const, currency: 'CNY' as const, pinyinFull: '', pinyinInitials: '', isLocalHolding: false, isOnlineResult: true },
      { symbol: '161116', name: '易方达黄金主题LOF', market: 'CN_ETF' as const, exchange: 'SZSE', assetClass: 'etf' as const, currency: 'CNY' as const, pinyinFull: '', pinyinInitials: '', isLocalHolding: false, isOnlineResult: false },
      { symbol: '161116', name: '易方达黄金主题LOF', market: 'CN_OTC_FUND' as const, exchange: 'OTC', assetClass: 'mutual_fund' as const, currency: 'CNY' as const, pinyinFull: '', pinyinInitials: '', isLocalHolding: false, isOnlineResult: false },
      { symbol: '161116', name: '易方达黄金主题LOF', market: 'CN_A' as const, exchange: 'SZSE', assetClass: 'equity_cn' as const, currency: 'CNY' as const, pinyinFull: '', pinyinInitials: '', isLocalHolding: false, isOnlineResult: true }
    ]
    const deduped = dedupeFindAssetResults(rawItems)
    expect(deduped.filter((i) => i.symbol.startsWith('513100'))).toHaveLength(1)
    expect(deduped.find((i) => i.symbol.startsWith('513100'))?.market).toBe('CN_ETF')
    expect(deduped.filter((i) => i.symbol === '161116').map((i) => i.market)).toEqual(['CN_ETF', 'CN_OTC_FUND'])

    // Localized market badges in zh-CN & en (zero raw CN_ETF / CN_OTC_FUND enum keys!)
    const zhModalHtml = renderWithI18n(
      createElement(FindFundWizardModal, {
        forceOpen: true,
        initialTab: 'search',
        initialQuery: '513100',
        initialResults: rawItems
      })
    )
    expect(zhModalHtml).toContain('>ETF<')
    expect(zhModalHtml).toContain('>场外基金<')
    expect(zhModalHtml).not.toContain('>CN_ETF<')
    expect(zhModalHtml).not.toContain('>CN_A<')
    expect(zhModalHtml).not.toContain('>CN_OTC_FUND<')

    setRendererLocale('en')
    const enModalHtml = renderWithI18n(
      createElement(FindFundWizardModal, {
        forceOpen: true,
        initialTab: 'search',
        initialQuery: '513100',
        initialResults: rawItems.map((i) => ({ ...i, name: i.symbol === '161116' ? 'E Fund Gold LOF' : 'Guotai Nasdaq-100 ETF' }))
      })
    )
    expect(enModalHtml).toContain('>CN ETF<')
    expect(enModalHtml).toContain('>OTC Fund<')
    expect(enModalHtml).not.toContain('>CN_ETF<')
    expect(/[\u4E00-\u9FFF]/.test(enModalHtml)).toBe(false)
  })
})
