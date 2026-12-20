import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import fs from 'node:fs'
import path from 'node:path'
import { rendererI18n, setRendererLocale } from '../../src/renderer/i18n/instance'
import { createAppStore, useAppStore } from '../../src/renderer/stores/useAppStore'
import {
  HealthCenterModal,
  matchesHealthChecklistItem
} from '../../src/renderer/components/v195/HealthCenterModal'
import { ReturnsView, computeLiveMarketSessionPhase } from '../../src/renderer/views/ReturnsView'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import { WorkspaceContextHeader } from '../../src/renderer/components/layout/WorkspaceContextHeader'
import { OverviewView } from '../../src/renderer/views/OverviewView'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import {
  KlineOverlayChart,
  computeDynamicKdjYScale
} from '../../src/renderer/components/dossier/KlineOverlayChart'
import {
  PublicQuoteAndKlineWorkbench,
  doesPublicKlineResponseMatchTarget
} from '../../src/renderer/components/wavec/PublicQuoteAndKlineWorkbench'
import { FearGreedTrendPanel } from '../../src/renderer/components/market/FearGreedTrendPanel'
import { SquarifiedHeatmapPanel } from '../../src/renderer/components/market/SquarifiedHeatmapPanel'
import { FlashNews48hPanel } from '../../src/renderer/components/market/FlashNews48hPanel'
import {
  MarketCalendarRelatedPanel,
  classifyTop50WindowState,
  filterTop50Next7Days,
  formatCleanCalendarClock,
  getCurrentMarketDateIso,
  shouldAutoLoadTop50Earnings
} from '../../src/renderer/components/wavec/MarketCalendarRelatedPanel'
import { BrokerLiveHubPanel } from '../../src/renderer/components/v191/BrokerLiveHubPanel'
import { BrokerReadableScopesPanel } from '../../src/renderer/components/v191/BrokerReadableScopesPanel'
import { BrokerTradeApprovalModal } from '../../src/renderer/components/v191/BrokerTradeApprovalModal'
import {
  BrokerSyncSection,
  buildBrokerSyncCommitInput,
  canCommitBrokerSyncPreview
} from '../../src/renderer/components/settings/BrokerSyncSection'
import { formatMarketCap } from '../../src/renderer/components/dossier/dossierHelpers'
import {
  DisclosuresDirectoryPanel,
  canonicalizePoliticianNameEn
} from '../../src/renderer/components/market/DisclosuresDirectoryPanel'
import {
  ClearAllLedgerModal,
  isClearLedgerKeywordValid
} from '../../src/renderer/components/modals/ClearAllLedgerModal'
import { TransactionModal } from '../../src/renderer/components/modals/TransactionModal'
import { AccountModal } from '../../src/renderer/components/modals/AccountModal'
import { CreditCardModal } from '../../src/renderer/components/modals/CreditCardModal'
import {
  CC_DUE_DISMISSED_STORAGE_KEY,
  buildCardDueDismissKey,
  computeCardDueReminderItems,
  filterVisibleDueReminderItems,
  loadDismissedCardDueKeys,
  parseCardRemindDaysList,
  persistDismissedCardDueKeys
} from '../../src/renderer/components/modals/creditCardUiHelpers'
import { ObligationsView } from '../../src/renderer/views/ObligationsView'
import { RebalanceView } from '../../src/renderer/views/RebalanceView'
import { UserManualSection } from '../../src/renderer/components/settings/UserManualSection'
import { DataSourceSwitcherSection } from '../../src/renderer/components/settings/DataSourceSwitcherSection'
import {
  AGENT_FEATURE_TOGGLE_META,
  AgentEnhancementOnboardingModal,
  DEFAULT_ONBOARDING_CHECKED_TOGGLES
} from '../../src/renderer/components/modals/AgentEnhancementOnboardingModal'
import { AgentFeatureSettingsSection } from '../../src/renderer/components/settings/AgentFeatureSettingsSection'
import { SettingsView } from '../../src/renderer/views/SettingsView'
import {
  DEFAULT_APP_SETTINGS,
  createDefaultAgentFeatureConfig,
  type AccountRecord,
  type AssetRecord,
  type CardStatementRecord,
  type ComputedPosition,
  type CreditCardRecord,
  type HealthCenterIssue,
  type OhlcvBarRecord,
  type OhlcvWithIndicatorsResult
} from '../../src/shared/types/domain'
import { getTodayIsoInTimezone } from '../../src/shared/engine/obligations'
import { computeTechnicalIndicators } from '../../src/shared/engine/technicalIndicators'
import { computeBrokerLiveAnalytics } from '../../src/shared/engine/brokerLiveAnalytics'
import type {
  MarketDataSourceProbeResult,
  UsMarketSentimentCockpitDto
} from '../../src/shared/schemas/round5PreloadTypes'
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

function makeAsset(symbol: string, market: 'US' | 'CN_ETF' = 'US', id = `asset-${symbol}`): AssetRecord {
  return {
    id,
    symbol,
    market,
    assetClass: market === 'US' ? 'etf' : 'etf',
    name: symbol === 'QQQ' ? 'Invesco QQQ Trust' : symbol === 'VOO' ? 'Vanguard S&P 500 ETF' : symbol,
    currency: market === 'US' ? 'USD' : 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: QTY_SCALE,
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 5,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    metadataJson: null,
    archived: false
  }
}

function makePosition(symbol: string, valueMinor: number, recentPriceSeries?: number[]): ComputedPosition {
  const asset = makeAsset(symbol)
  return {
    assetId: asset.id,
    asset,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: 10 * QTY_SCALE,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: 400 * PRICE_SCALE,
    costBasisMinor: 400_000,
    costBasisBaseMinor: 400_000,
    marketPriceScaled: 450 * PRICE_SCALE,
    priceSource: 'yahoo_v8',
    priceUnit: 'share',
    quoteAt: '2026-12-17T10:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: valueMinor,
    marketValueBaseMinor: valueMinor,
    fxRateToBaseMicros: 1_000_000,
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 50_000,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 50_000,
    totalNetPnlBaseMinor: 50_000,
    returnRatio: 0.125,
    recentPriceSeries
  }
}

function makeIssue(
  id: string,
  category: HealthCenterIssue['category'],
  params: Record<string, string | number> = {}
): HealthCenterIssue {
  return {
    id,
    category,
    severity: 'warn',
    titleKey: 'healthCenter.issue.missingPrice.title',
    messageKey: 'healthCenter.issue.missingPrice.message',
    params,
    dismissed: false,
    fixAction: { type: 'refresh_quotes' }
  }
}

function makeKlineData(count: number): OhlcvWithIndicatorsResult {
  const bars: OhlcvBarRecord[] = []
  const baseDate = new Date('2025-06-01T00:00:00Z')
  let price = 100
  for (let i = 0; i < count; i++) {
    const dt = new Date(baseDate.getTime() + i * 86_400_000)
    const open = price
    const close = Number((price + ((i % 5) - 2) * 0.8 + 0.15).toFixed(2))
    const high = Number((Math.max(open, close) + 1.2).toFixed(2))
    const low = Number((Math.min(open, close) - 1.1).toFixed(2))
    price = close
    bars.push({
      symbol: 'QQQ',
      market: 'US',
      adjMode: 'qfq',
      barDate: dt.toISOString().slice(0, 10),
      openScaled: Math.round(open * PRICE_SCALE),
      highScaled: Math.round(high * PRICE_SCALE),
      lowScaled: Math.round(low * PRICE_SCALE),
      closeScaled: Math.round(close * PRICE_SCALE),
      adjCloseScaled: Math.round(close * PRICE_SCALE),
      volume: 1_000_000 + i * 5000,
      turnoverMinor: null,
      currency: 'USD',
      source: 'yahoo_v8',
      fetchedAt: '2026-12-17T08:00:00Z'
    })
  }
  const computed = computeTechnicalIndicators({
    symbol: 'QQQ',
    market: 'US',
    adjMode: 'qfq',
    bars
  })
  return {
    symbol: 'QQQ',
    market: 'US',
    currency: 'USD',
    adjMode: 'qfq',
    bars,
    series: computed.series,
    snapshot: computed.snapshot,
    lastSyncedAt: '2026-12-17T08:00:00Z',
    source: 'yahoo_v8'
  }
}

describe('Round 7 Desktop Wave 2 UI Suite', () => {
  beforeEach(() => {
    setRendererLocale('zh-CN')
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  it('fixes all 4 HealthCenter P0 checklist ID prefixes and renders inline manual price + opt-in Agent diagnose', () => {
    const missingPriceIssue = makeIssue('prices:missing:NVDA', 'prices', {
      symbol: 'NVDA',
      currency: 'USD',
      name: 'NVIDIA'
    })
    const staleFxIssue = makeIssue('fx:stale:USD/CNY', 'fx', { pair: 'USD/CNY', days: 4 })
    const unmatchedTransferIssue = makeIssue('transfers:unmatched:tx-1:tx-2', 'transfers')
    const negCashIssue = makeIssue('accounts:negative_cash:acc-1:USD', 'accounts')

    expect(matchesHealthChecklistItem('missing_price', missingPriceIssue)).toBe(true)
    expect(matchesHealthChecklistItem('stale_fx', staleFxIssue)).toBe(true)
    expect(matchesHealthChecklistItem('unpaired_transfer', unmatchedTransferIssue)).toBe(true)
    expect(matchesHealthChecklistItem('balance_mismatch', negCashIssue)).toBe(true)
    expect(matchesHealthChecklistItem('missing_price', { ...missingPriceIssue, dismissed: true })).toBe(false)

    setStoreForSsr({
      healthCenter: {
        generatedAt: '2026-12-17T08:00:00Z',
        totalActiveCount: 4,
        criticalCount: 0,
        warnCount: 4,
        infoCount: 0,
        dismissedCount: 0,
        countsByCategory: { prices: 1, fx: 1, transfers: 1, accounts: 1, xray: 0 },
        issues: [missingPriceIssue, staleFxIssue, unmatchedTransferIssue, negCashIssue]
      },
      agentFeatureConfig: {
        ...createDefaultAgentFeatureConfig(),
        enhancementsEnabled: true,
        onboardingPrompted: true,
        toggles: {
          ...createDefaultAgentFeatureConfig().toggles,
          dataHealthRootCauseDiagnosis: true
        }
      }
    })

    const html = renderWithI18n(createElement(HealthCenterModal, { open: true, onClose: () => {} }))
    expect(html).toContain('data-testid="health-check-pill-missing_price" data-status="warn"')
    expect(html).toContain('data-testid="health-check-pill-stale_fx" data-status="warn"')
    expect(html).toContain('data-testid="health-check-pill-unpaired_transfer" data-status="warn"')
    expect(html).toContain('data-testid="health-check-pill-balance_mismatch" data-status="warn"')
    expect(html).toContain('data-testid="health-manual-price-input-prices:missing:NVDA"')
    expect(html).toContain('data-testid="health-center-agent-diagnose-btn"')
  })

  it('computes real exchange trading sessions and non-zero holding daily changes in ReturnsView without duplicate scope toggle', () => {
    // Wednesday 2026-12-16 15:00 UTC -> 10:00 ET (US open), 23:00 Asia/Shanghai (CN closed)
    const wedUsOpen = new Date('2026-12-16T15:00:00Z')
    const usSession = computeLiveMarketSessionPhase('US', wedUsOpen)
    expect(usSession.phase).toBe('open')
    expect(usSession.isTradingOpen).toBe(true)

    // Wednesday 2026-12-16 02:00 UTC -> 10:00 Asia/Shanghai (CN open), 11:00 Tokyo (JP open)
    const wedAsiaOpen = new Date('2026-12-16T02:00:00Z')
    expect(computeLiveMarketSessionPhase('CN', wedAsiaOpen).phase).toBe('open')
    expect(computeLiveMarketSessionPhase('JP', wedAsiaOpen).phase).toBe('open')

    // Saturday -> weekend
    const sat = new Date('2026-12-19T12:00:00Z')
    expect(computeLiveMarketSessionPhase('US', sat).phase).toBe('weekend')

    const pos = makePosition('QQQ', 450_000, [400, 440, 450])
    setStoreForSsr({ positions: [pos] })
    const html = renderWithI18n(
      createElement(ReturnsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY',
        initialTab: 'heatmap'
      })
    )
    expect(html).not.toContain('data-testid="returns-scope-toggle"')
    expect(html).toContain('+2.27%') // (450 - 440) / 440 = +2.27%
  })

  it('cleans up Sidebar duplicate logo, upgrades WorkspaceContextHeader scope pill, consolidates Overview hero, and adds Holdings Edit/Delete + Time Machine presets', () => {
    const pos = makePosition('QQQ', PRIVACY_CANARY_MINOR)
    setStoreForSsr({
      positions: [pos],
      assets: [pos.asset],
      accounts: [
        {
          id: 'acc-1',
          name: 'Main Broker',
          institution: 'Broker',
          accountType: 'broker',
          defaultCurrency: 'USD',
          defaultTrackingMode: 'transactions_full',
          isLiquidCash: true,
          includeInInvestment: true,
          groupId: 'grp-1',
          archived: false,
          notes: null
        }
      ],
      overview: {
        baseCurrency: 'CNY',
        displayCurrency: 'CNY',
        displayFxRateMicros: 1_000_000,
        displayFxMissing: false,
        totalAssetsBaseMinor: PRIVACY_CANARY_MINOR,
        totalLiabilitiesBaseMinor: 100_000,
        netWorthBaseMinor: PRIVACY_CANARY_MINOR - 100_000,
        investmentValueBaseMinor: PRIVACY_CANARY_MINOR,
        cashAvailableBaseMinor: 50_000,
        dailyChangeBaseMinor: 12_000,
        dailyChangeRatio: 0.01,
        dailyChangeIsStale: false,
        xirr: { rate: 0.12, status: 'ok' },
        assetClassBreakdown: [],
        currencyBreakdown: [],
        marketBreakdown: [],
        attribution: {
          pricePnlBaseMinor: 50_000,
          fxPnlBaseMinor: 0,
          dividendBaseMinor: 0,
          interestBaseMinor: 0,
          uncapitalizedFeeBaseMinor: 0,
          totalNetPnlBaseMinor: 50_000
        }
      } as never
    })

    const sidebarHtml = renderWithI18n(createElement(Sidebar))
    expect(sidebarHtml).not.toContain('v1:nav.brandFull')
    expect(sidebarHtml).toContain('data-testid="sidebar-primary-nav"')

    const headerHtml = renderWithI18n(createElement(WorkspaceContextHeader))
    expect(headerHtml).toContain('data-testid="workspace-scope-select"')
    expect(headerHtml).toContain('data-scope-control="segmented-pill"')
    expect(headerHtml).toContain('data-testid="workspace-scope-investment"')
    expect(headerHtml).toContain('data-testid="workspace-scope-net_worth"')

    const overviewHtml = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(overviewHtml).toContain('data-testid="overview-valuation-hero-card"')
    expect(overviewHtml).toContain('data-testid="overview-hero-details-btn"')
    expect(overviewHtml).toContain('data-testid="overview-submetric-total-assets"')
    expect(overviewHtml).toContain('data-testid="overview-submetric-liquid-cash"')
    expect(overviewHtml).toContain('data-testid="overview-submetric-liabilities"')

    const holdingsHtml = renderWithI18n(
      createElement(HoldingsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(holdingsHtml).toContain('data-testid="holding-edit-btn-QQQ"')
    expect(holdingsHtml).toContain('data-testid="holding-delete-btn-QQQ"')
    expect(holdingsHtml).toContain('data-testid="time-machine-preset-1w"')
    expect(holdingsHtml).toContain('data-testid="time-machine-preset-1m"')
    expect(holdingsHtml).toContain('data-testid="time-machine-preset-ytd"')

    // Privacy Canary Zero-Leak Check in OverviewView when privacyBlur = true
    setStoreForSsr({
      security: {
        ...useAppStore.getState().security,
        privacyBlur: true
      }
    })
    const blurredOverview = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(blurredOverview).not.toContain(PRIVACY_CANARY)
    expect(blurredOverview).not.toContain('8,362,517')
  })

  it('renders KlineOverlayChart with 360D+ range pills, MA5..MA250, BOLL(20,2) and VOL/MACD/RSI/KDJ sub-charts', () => {
    const html = renderWithI18n(
      createElement(KlineOverlayChart, {
        data: makeKlineData(320),
        loading: false,
        syncing: false,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(html).toContain('data-testid="kline-range-200d"')
    expect(html).toContain('data-testid="kline-range-250d"')
    expect(html).toContain('data-testid="kline-range-all"')
    expect(html).toContain('data-testid="kline-pan-left"')
    expect(html).toContain('data-testid="kline-toggle-ma200"')
    expect(html).toContain('data-testid="kline-toggle-ma250"')
    expect(html).toContain('data-testid="kline-toggle-boll"')
    expect(html).toContain('data-testid="kline-subchart-vol"')
    expect(html).toContain('data-testid="kline-subchart-macd"')
    expect(html).toContain('data-testid="kline-subchart-rsi"')
    expect(html).toContain('data-testid="kline-subchart-kdj"')
  })

  it('renders 8-dim US Sentiment Cockpit with VIX backwardation alert, 3-mode Heatmap, 48h Flash News, Top 50 Earnings & clean clock, and Congress PTR dedup', () => {
    const cockpit: UsMarketSentimentCockpitDto = {
      availableCount: 2,
      totalCount: 8,
      dimensions: [
        {
          id: 'cnn_fear_greed',
          nameZh: 'CNN 恐惧贪婪',
          nameEn: 'CNN Fear & Greed',
          unit: 'pts',
          currentValue: 44,
          prevClose: 46,
          changePct: -4.3,
          percentile1Y: 42,
          statusLabelZh: '恐惧',
          statusLabelEn: 'Fear',
          tone: 'fear',
          source: 'cnn',
          unavailableReasonZh: null,
          unavailableReasonEn: null,
          history: [
            { date: '2026-12-16', value: 46 },
            { date: '2026-12-17', value: 44 }
          ],
          credibility: { dataQuality: 'CONFIRMED', source: 'cnn', fetchedAt: '2026-12-17T08:00:00Z' }
        },
        {
          id: 'vix_term',
          nameZh: 'VIX 期限结构',
          nameEn: 'VIX Term Structure',
          unit: 'x',
          currentValue: 1.08,
          prevClose: 1.03,
          changePct: 4.85,
          percentile1Y: 92,
          statusLabelZh: '近月恐慌倒挂',
          statusLabelEn: 'Backwardation',
          tone: 'danger',
          source: 'yahoo',
          unavailableReasonZh: null,
          unavailableReasonEn: null,
          history: [
            { date: '2026-12-16', value: 1.03 },
            { date: '2026-12-17', value: 1.08 }
          ],
          credibility: { dataQuality: 'CONFIRMED', source: 'yahoo', fetchedAt: '2026-12-17T08:00:00Z' }
        }
      ],
      fetchedAt: '2026-12-17T08:00:00Z',
      credibility: { dataQuality: 'CONFIRMED', source: 'mixed', fetchedAt: '2026-12-17T08:00:00Z' }
    }

    const sentimentHtml = renderWithI18n(
      createElement(FearGreedTrendPanel, {
        initialCockpit: cockpit,
        initialDimension: 'vix_term'
      })
    )
    expect(sentimentHtml).toContain('data-testid="sentiment-dim-tab-cnn_fear_greed"')
    expect(sentimentHtml).toContain('data-testid="sentiment-dim-tab-vix_term"')
    expect(sentimentHtml).toContain('data-testid="sentiment-vix-backwardation-alert"')

    const heatmapHtml = renderWithI18n(createElement(SquarifiedHeatmapPanel, {}))
    expect(heatmapHtml).toContain('data-testid="heatmap-mode-change_abs"')
    expect(heatmapHtml).toContain('data-testid="heatmap-mode-market_cap"')
    expect(heatmapHtml).toContain('data-testid="heatmap-mode-my_holdings"')

    const newsHtml = renderWithI18n(
      createElement(FlashNews48hPanel, {
        initialItems: [
          {
            id: 'nf-1',
            title: 'Fed holds rates steady amid cooling inflation',
            translatedTitle: 'Fed holds rates steady amid cooling inflation',
            publishedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
            source: 'yahoo_market_rss',
            region: 'global',
            category: 'news',
            sentimentHint: 'neutral',
            url: 'https://finance.yahoo.com/news/fed'
          }
        ]
      })
    )
    expect(newsHtml).toContain('data-testid="flash-news-48h-panel"')
    expect(newsHtml).toContain('data-testid="news-48h-filter-macro"')

    // Clean calendar clock must NEVER leak raw ISO UTC suffix
    const cleanClock = formatCleanCalendarClock({
      id: 'ev-1',
      title: 'FOMC Rate Decision',
      date: '2027-01-27',
      kind: 'macro',
      startTimeUtc: '2027-01-27T19:00:00.000Z',
      beijingTimeDisplay: '2027-01-28 03:00'
    })
    expect(cleanClock).not.toContain('T19:00:00.000Z')
    expect(cleanClock).not.toContain('UTC')

    const calHtml = renderWithI18n(
      createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: ['AAPL'],
        fundDisclosures: [],
        initialCategory: 'top50',
        initialTop50Earnings: null
      })
    )
    expect(calHtml).toContain('data-testid="calendar-category-top50"')
    expect(calHtml).toContain('data-testid="calendar-top50-unavailable"')
    expect(calHtml).toContain('data-testid="calendar-top50-retry-btn"')

    // Round 7.1: Top-50 auto-load guard MUST stop after first attempt (zero infinite retry loop)
    expect(
      shouldAutoLoadTop50Earnings({
        categoryFilter: 'top50',
        attempted: false,
        hasData: false,
        loading: false
      })
    ).toBe(true)
    expect(
      shouldAutoLoadTop50Earnings({
        categoryFilter: 'top50',
        attempted: true,
        hasData: false,
        loading: false
      })
    ).toBe(false)

    // Congress PTR ZH duplicate dedup
    expect(canonicalizePoliticianNameEn('南希·佩洛西')).toBe('Nancy Pelosi')
    expect(canonicalizePoliticianNameEn('Nancy Pelosi')).toBe('Nancy Pelosi')
    const disclosuresHtml = renderWithI18n(createElement(DisclosuresDirectoryPanel, {}))
    expect(disclosuresHtml).toContain('data-testid="disclosures-tab-13f"')
    expect(disclosuresHtml).toContain('data-testid="disclosures-tab-form4"')
    expect(disclosuresHtml).toContain('data-testid="disclosures-tab-ptr"')
  })

  it('renders ClearAllLedgerModal keyword validation, Credit Card bookkeeping tab, and Rebalance unheld target asset picker', () => {
    expect(isClearLedgerKeywordValid('CLEAR')).toBe(true)
    expect(isClearLedgerKeywordValid('clear')).toBe(true)
    expect(isClearLedgerKeywordValid('清空', '清空')).toBe(true)
    expect(isClearLedgerKeywordValid('CLE')).toBe(false)
    expect(isClearLedgerKeywordValid('')).toBe(false)

    const clearHtml = renderWithI18n(
      createElement(ClearAllLedgerModal, { open: true, onClose: () => {}, eventCountHint: 42 })
    )
    expect(clearHtml).toContain('data-testid="clear-all-ledger-modal"')
    expect(clearHtml).toContain('data-testid="clear-ledger-keep-accounts"')

    const txHtml = renderWithI18n(
      createElement(TransactionModal, { open: true, onClose: () => {}, initialEntryMode: 'credit_card' })
    )
    expect(txHtml).toContain('data-testid="trade-mode-credit-card"')
    expect(txHtml).toContain('data-testid="credit-card-activity-form"')
    expect(txHtml).toContain('data-testid="credit-card-kind-charge"')
    expect(txHtml).toContain('data-testid="credit-card-kind-repayment"')

    const qqqPos = makePosition('QQQ', 500_000)
    const vooAsset = makeAsset('VOO')
    setStoreForSsr({
      positions: [qqqPos],
      assets: [qqqPos.asset, vooAsset],
      agentFeatureConfig: {
        ...createDefaultAgentFeatureConfig(),
        enhancementsEnabled: true,
        onboardingPrompted: true,
        toggles: {
          ...createDefaultAgentFeatureConfig().toggles,
          rebalanceAndXrayCoach: true
        }
      }
    })
    const rebalanceHtml = renderWithI18n(
      createElement(RebalanceView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(rebalanceHtml).toContain('data-testid="rebalance-agent-coach-btn"')
  })

  it('renders UserManual 6 chapters, DataSourceSwitcher 4 prefs + 6-source probe, and EXE Agent 1-time onboarding with exact 6-checked / 3-unchecked defaults', () => {
    // Verify exact 6 checked / 3 unchecked defaults for Agent 1-time onboarding
    const checkedKeys = AGENT_FEATURE_TOGGLE_META.filter(
      (m) => DEFAULT_ONBOARDING_CHECKED_TOGGLES[m.key]
    ).map((m) => m.key)
    const uncheckedKeys = AGENT_FEATURE_TOGGLE_META.filter(
      (m) => !DEFAULT_ONBOARDING_CHECKED_TOGGLES[m.key]
    ).map((m) => m.key)
    expect(checkedKeys).toHaveLength(6)
    expect(uncheckedKeys).toEqual([
      'nlBookkeepingAndStatementFallback',
      'dataHealthRootCauseDiagnosis',
      'morningBriefSynthesis'
    ])

    const onboardingHtml = renderWithI18n(
      createElement(AgentEnhancementOnboardingModal, { open: true })
    )
    expect(onboardingHtml).toContain('data-testid="agent-enhancement-onboarding-modal"')
    expect(onboardingHtml).toContain('data-testid="agent-onboarding-master-toggle"')
    for (const meta of AGENT_FEATURE_TOGGLE_META) {
      expect(onboardingHtml).toContain(`data-testid="agent-onboarding-toggle-${meta.key}"`)
    }

    // Verify 1-time prompt stays closed once onboardingPrompted === true
    setStoreForSsr({
      agentFeatureConfigLoaded: true,
      agentFeatureConfig: {
        ...createDefaultAgentFeatureConfig(),
        onboardingPrompted: true
      },
      detectedAgentProviders: [
        {
          provider: 'ollama',
          displayName: 'Ollama',
          available: true,
          executablePath: null,
          versionText: '0.5',
          supportsJsonSchema: true,
          reason: null
        }
      ]
    })
    const alreadyPromptedHtml = renderWithI18n(createElement(AgentEnhancementOnboardingModal, {}))
    expect(alreadyPromptedHtml).not.toContain('data-testid="agent-enhancement-onboarding-modal"')

    const agentSettingsHtml = renderWithI18n(createElement(AgentFeatureSettingsSection))
    expect(agentSettingsHtml).toContain('data-testid="agent-feature-settings-section"')
    expect(agentSettingsHtml).toContain('data-testid="agent-settings-master-toggle"')

    const manualHtml = renderWithI18n(createElement(UserManualSection))
    expect(manualHtml).toContain('data-testid="user-manual-section"')
    expect(manualHtml).toContain('data-testid="user-manual-search-input"')
    expect(manualHtml).toContain('data-testid="user-manual-replay-onboarding-btn"')
    for (const ch of ['ch1', 'ch2', 'ch3', 'ch4', 'ch5', 'ch6']) {
      expect(manualHtml).toContain(`data-testid="user-manual-chapter-${ch}"`)
    }

    const probeResult: MarketDataSourceProbeResult = {
      preference: 'auto',
      checkedAt: '2026-12-17T08:00:00Z',
      sources: [
        { id: 'yahoo', nameZh: 'Yahoo Finance', nameEn: 'Yahoo Finance', endpointUrl: 'https://query1.finance.yahoo.com', ok: true, httpStatus: 200, latencyMs: 120, errorMessage: null, checkedAt: '2026-12-17T08:00:00Z' },
        { id: 'tencent', nameZh: 'Tencent', nameEn: 'Tencent', endpointUrl: 'https://qt.gtimg.cn', ok: true, httpStatus: 200, latencyMs: 42, errorMessage: null, checkedAt: '2026-12-17T08:00:00Z' },
        { id: 'eastmoney', nameZh: 'EastMoney', nameEn: 'EastMoney', endpointUrl: 'https://push2.eastmoney.com', ok: true, httpStatus: 200, latencyMs: 55, errorMessage: null, checkedAt: '2026-12-17T08:00:00Z' },
        { id: 'sec_edgar', nameZh: 'SEC EDGAR', nameEn: 'SEC EDGAR', endpointUrl: 'https://data.sec.gov', ok: true, httpStatus: 200, latencyMs: 180, errorMessage: null, checkedAt: '2026-12-17T08:00:00Z' },
        { id: 'nasdaq', nameZh: 'Nasdaq', nameEn: 'Nasdaq', endpointUrl: 'https://api.nasdaq.com', ok: true, httpStatus: 200, latencyMs: 140, errorMessage: null, checkedAt: '2026-12-17T08:00:00Z' },
        { id: 'cnn', nameZh: 'CNN', nameEn: 'CNN', endpointUrl: 'https://production.dataviz.cnn.io', ok: true, httpStatus: 200, latencyMs: 165, errorMessage: null, checkedAt: '2026-12-17T08:00:00Z' }
      ]
    }
    const dsHtml = renderWithI18n(
      createElement(DataSourceSwitcherSection, { initialProbeResult: probeResult })
    )
    expect(dsHtml).toContain('data-testid="data-source-card-auto"')
    expect(dsHtml).toContain('data-testid="data-source-card-tencent"')
    expect(dsHtml).toContain('data-testid="data-source-card-yahoo"')
    expect(dsHtml).toContain('data-testid="data-source-card-eastmoney"')
    expect(dsHtml).toContain('data-testid="data-source-probe-results"')
    expect(dsHtml).toContain('120 ms')

    const settingsHtml = renderWithI18n(
      createElement(SettingsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(settingsHtml).toContain('data-testid="settings-group-manual"')
    expect(settingsHtml).toContain('data-testid="data-source-switcher-section"')
    expect(settingsHtml).toContain('data-testid="agent-feature-settings-section"')
    expect(settingsHtml).toContain('data-testid="settings-clear-ledger-btn"')
    expect(settingsHtml).toContain('data-testid="poll-interval-30s"')
  })

  it('guarantees zero Han characters in en/v1.json and 100% r7 key parity between zh-CN and en', () => {
    const zhRaw = fs.readFileSync(
      path.resolve(__dirname, '../../src/shared/i18n/locales/zh-CN/v1.json'),
      'utf8'
    )
    const enRaw = fs.readFileSync(
      path.resolve(__dirname, '../../src/shared/i18n/locales/en/v1.json'),
      'utf8'
    )
    expect(/[\u4e00-\u9fff]/.test(enRaw)).toBe(false)
    const zh = JSON.parse(zhRaw) as { r7: Record<string, unknown> }
    const en = JSON.parse(enRaw) as { r7: Record<string, unknown> }

    const flatten = (obj: unknown, prefix = ''): string[] => {
      if (!obj || typeof obj !== 'object') return [prefix]
      return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
        flatten(v, prefix ? `${prefix}.${k}` : k)
      )
    }
    const zhKeys = flatten(zh.r7, 'r7').sort()
    const enKeys = flatten(en.r7, 'r7').sort()
    expect(zhKeys).toEqual(enKeys)
    expect(zhKeys.length).toBeGreaterThanOrEqual(250)

    // Round 7.2 / 7.2b: 100% r72 key parity between zh-CN and en
    const zhR72 = flatten((zh as unknown as { r72: Record<string, unknown> }).r72, 'r72').sort()
    const enR72 = flatten((en as unknown as { r72: Record<string, unknown> }).r72, 'r72').sort()
    expect(zhR72).toEqual(enR72)
    expect(zhR72.length).toBeGreaterThanOrEqual(27)

    // Round 7.3: 100% r73 key parity between zh-CN and en
    const zhR73 = flatten((zh as unknown as { r73: Record<string, unknown> }).r73, 'r73').sort()
    const enR73 = flatten((en as unknown as { r73: Record<string, unknown> }).r73, 'r73').sort()
    expect(zhR73).toEqual(enR73)
    expect(zhR73.length).toBeGreaterThanOrEqual(85)
  })

  it('Round 7.2: renders CreditCardModal manual notes, ObligationsView due-date banner/utilization/notes, OverviewView due-date strip, TransactionModal/AccountModal profile bridges, and enforces zero privacy-canary leak', () => {
    expect(parseCardRemindDaysList('[5, 1, 0, 5]')).toEqual([5, 1, 0])
    expect(parseCardRemindDaysList('invalid')).toEqual([3, 1, 0])

    const todayIso = getTodayIsoInTimezone(new Date(), 'Asia/Shanghai')
    const todayDay = Number.parseInt(todayIso.slice(8, 10), 10)
    const stmtDay = Math.max(1, todayDay - 1)

    const ccAccount: AccountRecord = {
      id: 'acc-cc-1',
      name: `Travel Card ${PRIVACY_CANARY}`,
      institution: 'Example Bank',
      accountType: 'credit_card',
      defaultCurrency: 'CNY',
      defaultTrackingMode: 'transactions_full',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: 'grp-1',
      archived: false,
      notes: null
    }
    const cashAccount: AccountRecord = {
      id: 'acc-cash-1',
      name: 'Main Checking',
      institution: 'Example Bank',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      defaultTrackingMode: 'balance_only',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: 'grp-1',
      archived: false,
      notes: null
    }
    const dueCard: CreditCardRecord = {
      id: 'card-r72-1',
      accountId: ccAccount.id,
      cardName: `Platinum ${PRIVACY_CANARY}`,
      issuer: `Bank ${PRIVACY_CANARY}`,
      last4: '5170',
      creditLimitMinor: PRIVACY_CANARY_MINOR,
      currency: 'CNY',
      calendarTz: 'Asia/Shanghai',
      statementDay: stmtDay,
      dueDayType: 'fixed_day',
      dueDayValue: todayDay,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: cashAccount.id,
      repayMode: 'manual',
      remindDaysJson: '[3, 1, 0]',
      remindTimeHhmm: '09:00',
      active: true,
      notes: `Auto-debit travel card note ${PRIVACY_CANARY}`
    }
    const openStatement: CardStatementRecord = {
      id: 'stmt-r72-1',
      cardId: dueCard.id,
      cycleKey: todayIso.slice(0, 7),
      statementDate: todayIso,
      dueDate: todayIso,
      currency: 'CNY',
      linkedCashAccountIdSnapshot: cashAccount.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 250_000_000,
      adjustmentsMinor: 0,
      statementTotalMinor: 250_000_000,
      unbilledAmountMinor: 0,
      status: 'billed'
    }

    const reminderItems = computeCardDueReminderItems({
      cards: [dueCard],
      statements: [openStatement],
      statementsRemaining: [],
      todayIso
    })
    expect(reminderItems).toHaveLength(1)
    expect(reminderItems[0].isDueWithinWindow).toBe(true)
    expect(reminderItems[0].cycle.daysUntilDue).toBe(0)
    expect(reminderItems[0].usedMinor).toBe(250_000_000)
    expect(reminderItems[0].utilizationPct).toBe(30)

    // 1. CreditCardModal edit mode renders manual notes textarea prefilled
    setStoreForSsr({
      accounts: [ccAccount, cashAccount],
      cards: [dueCard],
      statements: [openStatement],
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const cardModalHtml = renderWithI18n(
      createElement(CreditCardModal, {
        open: true,
        onClose: () => {},
        initialPayload: { tab: 'card', card: dueCard }
      })
    )
    expect(cardModalHtml).toContain('data-testid="cc-notes-input"')
    expect(cardModalHtml).toContain(`Auto-debit travel card note ${PRIVACY_CANARY}`)

    // 2. ObligationsView renders due-date banner + card countdown/utilization/notes in cards tab
    const obHtml = renderWithI18n(
      createElement(ObligationsView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY',
        initialCardTab: 'cards'
      })
    )
    expect(obHtml).toContain('data-testid="obligations-cc-due-banner"')
    expect(obHtml).toContain('data-testid="obligations-due-pill-card-r72-1"')
    expect(obHtml).toContain('data-testid="obligation-card-countdown-card-r72-1"')
    expect(obHtml).toContain('data-testid="obligation-card-utilization-card-r72-1"')
    expect(obHtml).toContain('data-testid="obligation-card-notes-card-r72-1"')
    expect(obHtml).toContain('data-testid="obligation-card-record-btn-card-r72-1"')

    // 3. OverviewView renders sleek in-app credit-card due-date strip
    const overviewHtml = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(overviewHtml).toContain('data-testid="overview-cc-due-banner"')
    expect(overviewHtml).toContain('data-testid="overview-cc-due-pill-card-r72-1"')
    expect(overviewHtml).toContain('data-testid="overview-cc-due-jump-btn"')

    // 4. Privacy Canary ZERO-LEAK check across CreditCardModal, ObligationsView & OverviewView
    setStoreForSsr({
      security: { ...useAppStore.getState().security, privacyBlur: true }
    })
    const blurredCardModal = renderWithI18n(
      createElement(CreditCardModal, {
        open: true,
        onClose: () => {},
        initialPayload: { tab: 'card', card: dueCard }
      })
    )
    const blurredOb = renderWithI18n(
      createElement(ObligationsView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY',
        initialCardTab: 'cards'
      })
    )
    const blurredOverview = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    // CreditCardModal masks limit via MaskedNumberInput type="password" and redacts name/issuer/account/notes
    expect(blurredCardModal).toContain('type="password"')
    expect(blurredCardModal).toContain('>••••••</textarea>')
    const blurredCardModalWithoutPasswordInputs = blurredCardModal.replace(
      /<input[^>]*type="password"[^>]*>/g,
      ''
    )
    expect(blurredCardModalWithoutPasswordInputs).not.toContain(PRIVACY_CANARY)

    for (const html of [blurredOb, blurredOverview]) {
      expect(html).not.toContain(PRIVACY_CANARY)
      expect(html).not.toContain('8,362,517')
    }

    // 5. TransactionModal missing-profile bridge + AccountModal credit_card profile hint
    setStoreForSsr({
      accounts: [ccAccount, cashAccount],
      cards: [],
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const txNoProfileHtml = renderWithI18n(
      createElement(TransactionModal, {
        open: true,
        onClose: () => {},
        initialEntryMode: 'credit_card'
      })
    )
    expect(txNoProfileHtml).toContain('data-testid="credit-card-note-input"')
    expect(txNoProfileHtml).toContain('data-testid="tx-cc-missing-profile-banner"')
    expect(txNoProfileHtml).toContain('data-testid="tx-cc-open-card-modal-btn"')

    const accountModalHtml = renderWithI18n(
      createElement(AccountModal, {
        open: true,
        onClose: () => {},
        editingAccount: ccAccount
      })
    )
    expect(accountModalHtml).toContain('data-testid="account-cc-profile-hint"')
    expect(accountModalHtml).toContain('data-testid="account-open-card-profile-btn"')

    // 6. Round 7.2b: Banner dismiss button + localStorage cycle persistence + Settings toggles gating
    expect(obHtml).toContain('data-testid="obligations-cc-due-dismiss-btn"')
    expect(overviewHtml).toContain('data-testid="overview-cc-due-dismiss-btn"')

    const storeMap = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v)
      }
    }
    const dismissKey = buildCardDueDismissKey(dueCard.id, reminderItems[0].cycle.dueDate)
    expect(dismissKey).toBe(`cc_due_dismissed:${dueCard.id}:${reminderItems[0].cycle.dueDate}`)
    persistDismissedCardDueKeys([dismissKey], fakeStorage)
    const reloadedDismissed = loadDismissedCardDueKeys(fakeStorage)
    expect(reloadedDismissed.has(dismissKey)).toBe(true)
    expect(filterVisibleDueReminderItems(reminderItems, reloadedDismissed)).toHaveLength(0)
    // Next billing cycle with a new dueDate re-appears automatically
    const nextCycleItem = {
      ...reminderItems[0],
      cycle: { ...reminderItems[0].cycle, dueDate: '2099-01-15' }
    }
    expect(filterVisibleDueReminderItems([nextCycleItem], reloadedDismissed)).toHaveLength(1)

    // Verify SSR reload honors globalThis.localStorage dismissal in OverviewView & ObligationsView
    const prevLocalStorage = (globalThis as unknown as { localStorage?: unknown }).localStorage
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        value: fakeStorage,
        configurable: true,
        writable: true
      })
      expect(storeMap.get(CC_DUE_DISMISSED_STORAGE_KEY)).toContain(dismissKey)
      setStoreForSsr({
        accounts: [ccAccount, cashAccount],
        cards: [dueCard],
        statements: [openStatement],
        settings: {
          ...DEFAULT_APP_SETTINGS,
          baseCurrency: 'CNY',
          creditCardFeatureEnabled: true,
          creditCardRemindersEnabled: true
        }
      })
      const dismissedOverview = renderWithI18n(
        createElement(OverviewView, {
          viewScope: 'net_worth',
          groupScopeKey: '__all__',
          displayCurrency: 'CNY'
        })
      )
      const dismissedOb = renderWithI18n(
        createElement(ObligationsView, {
          viewScope: 'net_worth',
          groupScopeKey: '__all__',
          displayCurrency: 'CNY',
          initialCardTab: 'cards'
        })
      )
      expect(dismissedOverview).not.toContain('data-testid="overview-cc-due-banner"')
      expect(dismissedOb).not.toContain('data-testid="obligations-cc-due-banner"')
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevLocalStorage,
        configurable: true,
        writable: true
      })
    }

    // Toggle Case A: creditCardFeatureEnabled = false hides ALL credit card UI & disables reminders switch
    setStoreForSsr({
      accounts: [ccAccount, cashAccount],
      cards: [dueCard],
      statements: [openStatement],
      settings: {
        ...DEFAULT_APP_SETTINGS,
        baseCurrency: 'CNY',
        creditCardFeatureEnabled: false,
        creditCardRemindersEnabled: true
      }
    })
    const featureOffOverview = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    const featureOffOb = renderWithI18n(
      createElement(ObligationsView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY',
        initialCardTab: 'cards'
      })
    )
    const featureOffTx = renderWithI18n(
      createElement(TransactionModal, {
        open: true,
        onClose: () => {},
        initialEntryMode: 'credit_card'
      })
    )
    const featureOffAccount = renderWithI18n(
      createElement(AccountModal, {
        open: true,
        onClose: () => {},
        editingAccount: ccAccount
      })
    )
    const featureOffSettings = renderWithI18n(
      createElement(SettingsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(featureOffOverview).not.toContain('data-testid="overview-cc-due-banner"')
    expect(featureOffOb).not.toContain('data-testid="obligations-cc-due-banner"')
    expect(featureOffOb).not.toContain('data-testid="obligations-credit-cards-section"')
    expect(featureOffOb).not.toContain('data-testid="obligations-add-card-btn"')
    expect(featureOffTx).not.toContain('data-testid="trade-mode-credit-card"')
    expect(featureOffTx).not.toContain('data-testid="credit-card-activity-form"')
    expect(featureOffAccount).not.toContain('data-testid="account-cc-profile-hint"')
    expect(featureOffSettings).toContain('data-testid="settings-credit-card-controls"')
    expect(featureOffSettings).toContain(
      'aria-checked="false" data-testid="settings-toggle-credit-card-feature"'
    )
    expect(featureOffSettings).toContain(
      'aria-checked="false" disabled="" data-testid="settings-toggle-credit-card-reminders"'
    )

    // Toggle Case B: creditCardFeatureEnabled = true, creditCardRemindersEnabled = false
    // Suppresses due banners ONLY while preserving credit card management & bookkeeping UI intact
    setStoreForSsr({
      settings: {
        ...DEFAULT_APP_SETTINGS,
        baseCurrency: 'CNY',
        creditCardFeatureEnabled: true,
        creditCardRemindersEnabled: false
      }
    })
    const remindersOffOverview = renderWithI18n(
      createElement(OverviewView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    const remindersOffOb = renderWithI18n(
      createElement(ObligationsView, {
        viewScope: 'net_worth',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY',
        initialCardTab: 'cards'
      })
    )
    const remindersOffTx = renderWithI18n(
      createElement(TransactionModal, {
        open: true,
        onClose: () => {},
        initialEntryMode: 'credit_card'
      })
    )
    const remindersOffAccount = renderWithI18n(
      createElement(AccountModal, {
        open: true,
        onClose: () => {},
        editingAccount: ccAccount
      })
    )
    const remindersOffSettings = renderWithI18n(
      createElement(SettingsView, {
        viewScope: 'investment',
        groupScopeKey: '__all__',
        displayCurrency: 'CNY'
      })
    )
    expect(remindersOffOverview).not.toContain('data-testid="overview-cc-due-banner"')
    expect(remindersOffOb).not.toContain('data-testid="obligations-cc-due-banner"')
    expect(remindersOffOb).toContain('data-testid="obligations-credit-cards-section"')
    expect(remindersOffTx).toContain('data-testid="trade-mode-credit-card"')
    expect(remindersOffAccount).toContain('data-testid="account-cc-profile-hint"')
    expect(remindersOffSettings).toContain(
      'aria-checked="true" data-testid="settings-toggle-credit-card-feature"'
    )
    expect(remindersOffSettings).toContain(
      'aria-checked="false" data-testid="settings-toggle-credit-card-reminders"'
    )
  })

  it('Round 7.3: enforces 7-day US Top-50 earnings filter + empty guidance, KlineOverlayChart KDJ(9,3,3) diagnostic card, BrokerLiveHubPanel header read-only lock bar, and accurate USD market cap formatting', () => {
    // 1. filterTop50Next7Days pure logic
    const sampleRows = [
      {
        symbol: 'OLD',
        name: 'Past Co',
        marketCapRank: 5,
        nextEarningsDate: '2026-12-16',
        dateStatus: 'confirmed' as const,
        lastReportDate: null,
        fiscalQuarter: 'Q3',
        epsForecast: '1.00',
        sourceUrl: 'https://finance.yahoo.com'
      },
      {
        symbol: 'MSFT',
        name: 'Microsoft Corp.',
        marketCapRank: 2,
        nextEarningsDate: '2026-12-20',
        dateStatus: 'confirmed' as const,
        lastReportDate: null,
        fiscalQuarter: 'Q2',
        epsForecast: '3.10',
        sourceUrl: 'https://finance.yahoo.com'
      },
      {
        symbol: 'AAPL',
        name: 'Apple Inc.',
        marketCapRank: 1,
        nextEarningsDate: '2026-12-20',
        dateStatus: 'estimated' as const,
        lastReportDate: null,
        fiscalQuarter: 'Q1',
        epsForecast: '2.35',
        sourceUrl: 'https://finance.yahoo.com'
      },
      {
        symbol: 'AMZN',
        name: 'Amazon.com Inc.',
        marketCapRank: 4,
        nextEarningsDate: '2026-12-23',
        dateStatus: 'confirmed' as const,
        lastReportDate: null,
        fiscalQuarter: 'Q4',
        epsForecast: '1.45',
        sourceUrl: 'https://finance.yahoo.com'
      },
      {
        symbol: 'NVDA',
        name: 'NVIDIA Corp.',
        marketCapRank: 3,
        nextEarningsDate: '2026-12-24',
        dateStatus: 'estimated' as const,
        lastReportDate: null,
        fiscalQuarter: 'Q4',
        epsForecast: '0.85',
        sourceUrl: 'https://finance.yahoo.com'
      },
      {
        symbol: 'TBD',
        name: 'Pending Co',
        marketCapRank: 10,
        nextEarningsDate: null,
        dateStatus: 'pending_announcement' as const,
        lastReportDate: null,
        fiscalQuarter: null,
        epsForecast: null,
        sourceUrl: 'https://finance.yahoo.com'
      }
    ]
    // Strictly 7 calendar days inclusive: [2026-12-17, 2026-12-23]; 2026-12-24 (today+7) MUST go to nextUpcoming!
    const filtered = filterTop50Next7Days(sampleRows, '2026-12-17')
    expect(filtered.windowEndIso).toBe('2026-12-23')
    expect(filtered.within7Days.map((r) => r.symbol)).toEqual(['AAPL', 'MSFT', 'AMZN'])
    expect(filtered.nextUpcoming?.symbol).toBe('NVDA')

    // UNAVAILABLE or pending_announcement-only must render unavailable retry banner, NEVER false "0 earnings"
    const todayIso = getCurrentMarketDateIso()
    const pendingOnlyDto = {
      fetchedAt: `${todayIso}T08:00:00Z`,
      source: 'yahoo',
      credibility: { dataQuality: 'CONFIRMED', source: 'yahoo', fetchedAt: `${todayIso}T08:00:00Z` },
      rows: [sampleRows[sampleRows.length - 1]]
    } as never
    expect(
      classifyTop50WindowState(
        pendingOnlyDto,
        filterTop50Next7Days([sampleRows[sampleRows.length - 1]], todayIso),
        null
      )
    ).toBe('unavailable')
    const pendingOnlyHtml = renderWithI18n(
      createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: [],
        fundDisclosures: [],
        initialCategory: 'top50',
        initialTop50Earnings: pendingOnlyDto
      })
    )
    expect(pendingOnlyHtml).toContain('data-testid="calendar-top50-unavailable"')
    expect(pendingOnlyHtml).not.toContain('data-testid="calendar-top50-empty-7d"')

    // Empty verified 7-day state surfaces nextUpcoming hint cleanly
    const futureDate = new Date(Date.parse(`${todayIso}T00:00:00Z`) + 20 * 86_400_000)
      .toISOString()
      .slice(0, 10)
    const empty7dHtml = renderWithI18n(
      createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: [],
        fundDisclosures: [],
        initialCategory: 'top50',
        initialTop50Earnings: {
          fetchedAt: `${todayIso}T08:00:00Z`,
          source: 'yahoo',
          credibility: { dataQuality: 'CONFIRMED', source: 'yahoo', fetchedAt: `${todayIso}T08:00:00Z` },
          rows: [
            {
              ...sampleRows[4],
              nextEarningsDate: futureDate
            }
          ]
        } as never
      })
    )
    expect(empty7dHtml).toContain('data-testid="calendar-top50-empty-7d"')
    expect(empty7dHtml).toContain('data-testid="calendar-top50-next-upcoming"')
    expect(empty7dHtml).toContain('NVDA')
    expect(empty7dHtml).toContain(futureDate)

    // 2. KlineOverlayChart KDJ(9,3,3) diagnostic card + dynamic non-clipping KDJ Y-axis (J > 100 / J < 0)
    const kdjScale = computeDynamicKdjYScale(
      [
        { kdjK: 92, kdjD: 85, kdjJ: 128 },
        { kdjK: 10, kdjD: 15, kdjJ: -18 }
      ],
      300,
      60
    )
    expect(kdjScale.toY(128)).toBeGreaterThanOrEqual(300)
    expect(kdjScale.toY(-18)).toBeLessThanOrEqual(360)
    expect(kdjScale.toY(80)).toBeGreaterThan(300)
    expect(kdjScale.toY(20)).toBeLessThan(360)

    const klineHtml = renderWithI18n(
      createElement(KlineOverlayChart, {
        data: makeKlineData(120),
        loading: false,
        syncing: false,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(klineHtml).toContain('data-testid="kline-diag-kdj-card"')
    expect(klineHtml).toContain('data-testid="kline-diag-kdj-status"')
    expect(klineHtml).toContain('data-testid="kline-subchart-vol"')
    expect(klineHtml).toContain('data-testid="kline-subchart-macd"')
    expect(klineHtml).toContain('data-testid="kline-subchart-rsi"')
    expect(klineHtml).toContain('data-testid="kline-subchart-kdj"')

    // PublicQuoteAndKlineWorkbench hides intraday 5m/15m/30m intervals for CN_OTC_FUND
    const otcWorkbenchHtml = renderWithI18n(
      createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: {
          symbol: '110011',
          name: 'Sample OTC Fund',
          market: 'CN_OTC_FUND',
          currency: 'CNY'
        }
      })
    )
    expect(otcWorkbenchHtml).not.toContain('data-testid="public-kline-interval-5m"')
    expect(otcWorkbenchHtml).not.toContain('data-testid="public-kline-interval-15m"')
    expect(otcWorkbenchHtml).not.toContain('data-testid="public-kline-interval-30m"')
    expect(otcWorkbenchHtml).toContain('data-testid="public-kline-interval-1d"')

    // 3. BrokerLiveHubPanel empty order ticket defaults + header Read-Only Safety Lock quick-toggle (with Beta opted in)
    const baseBrokerConfig = {
      ibkrFlexConfigured: false,
      schwabConfigured: false,
      readOnlyLock: true,
      liveTradingBetaEnabled: true,
      ibkrGateway: {
        enabled: false,
        host: '127.0.0.1',
        port: 5000,
        allowSelfSignedLocalhost: true,
        lastAuthState: 'disconnected' as const,
        lastCheckedAt: null,
        lastError: null
      }
    }
    setStoreForSsr({
      brokerLiveConfig: baseBrokerConfig as never
    })
    const lockedHubHtml = renderWithI18n(createElement(BrokerLiveHubPanel))
    expect(lockedHubHtml).toContain('data-testid="broker-header-readonly-lock-bar"')
    expect(lockedHubHtml).toContain('data-testid="broker-header-unlock-btn"')
    expect(lockedHubHtml).not.toContain('data-testid="broker-header-relock-btn"')
    expect(lockedHubHtml).not.toContain('value="AAPL"')
    expect(lockedHubHtml).not.toContain('value="215.00"')

    setStoreForSsr({
      brokerLiveConfig: {
        ...baseBrokerConfig,
        readOnlyLock: false
      } as never
    })
    const unlockedHubHtml = renderWithI18n(createElement(BrokerLiveHubPanel))
    expect(unlockedHubHtml).toContain('data-testid="broker-header-readonly-lock-bar"')
    expect(unlockedHubHtml).toContain('data-testid="broker-header-relock-btn"')
    expect(unlockedHubHtml).toContain('data-testid="broker-header-jump-ticket-btn"')
    expect(unlockedHubHtml).not.toContain('data-testid="broker-header-unlock-btn"')

    // 4. BrokerTradeApprovalModal STP_LMT dual-price display + privacyBlur live-order approval block
    const stpLmtApproval = {
      approvalId: 'apr-stp-lmt-1',
      nonce: 'nonce-1',
      digest: 'deadbeef12345678',
      status: 'pending' as const,
      mode: 'live' as const,
      source: 'ui' as const,
      createdAt: '2026-12-17T08:00:00Z',
      expiresAt: '2026-12-17T08:01:30Z',
      intent: {
        provider: 'ibkr' as const,
        accountId: 'U123456',
        action: 'BUY' as const,
        symbol: 'NVDA',
        quantity: 10,
        orderType: 'STP_LMT' as const,
        limitPrice: 145.5,
        stopPrice: 142.25,
        tif: 'DAY' as const
      },
      preview: {
        provider: 'ibkr' as const,
        accountId: 'U123456',
        symbol: 'NVDA',
        action: 'BUY' as const,
        quantity: 10,
        orderType: 'STP_LMT' as const,
        tif: 'DAY' as const,
        currency: 'USD' as const,
        limitPrice: 145.5,
        stopPrice: 142.25,
        estimatedPrice: 145.5,
        estimatedAmountMinor: 145_500,
        estimatedCommissionMinor: 100,
        marginImpactMinor: null,
        buyingPowerAfterMinor: null,
        currentPositionWeightPct: 5,
        postTradePositionWeightPct: 7,
        weightDeltaPct: 2,
        warnings: [],
        source: 'ibkr_whatif' as const
      }
    }
    setStoreForSsr({
      pendingTradeApprovals: [stpLmtApproval as never],
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const stpLmtOpenHtml = renderWithI18n(
      createElement(BrokerTradeApprovalModal, { nowMs: Date.parse('2026-12-17T08:00:10Z') })
    )
    expect(stpLmtOpenHtml).toContain('data-testid="broker-approval-stp-lmt-prices"')
    expect(stpLmtOpenHtml).toContain('145.50')
    expect(stpLmtOpenHtml).toContain('142.25')
    expect(stpLmtOpenHtml).not.toContain('data-testid="broker-approval-privacy-block-banner"')

    setStoreForSsr({
      pendingTradeApprovals: [stpLmtApproval as never],
      security: { ...useAppStore.getState().security, privacyBlur: true }
    })
    const stpLmtBlurredHtml = renderWithI18n(
      createElement(BrokerTradeApprovalModal, { nowMs: Date.parse('2026-12-17T08:00:10Z') })
    )
    expect(stpLmtBlurredHtml).toContain('data-testid="broker-approval-privacy-block-banner"')
    expect(stpLmtBlurredHtml).toContain('data-testid="broker-approval-checkbox" disabled=""')
    expect(stpLmtBlurredHtml).toContain('data-testid="broker-approval-confirm-btn" disabled=""')

    // 5. Market cap formatting sanity (no 10x error)
    expect(formatMarketCap('en', 2.96e12, 'USD')).toBe('USD 2.96T')

    // 6. Round 7.3 Final Wave: IBKR reply modal + canary privacy block + REPLACE diff + unassessed weight
    const replaceApproval = {
      ...stpLmtApproval,
      approvalId: 'apr-replace-1',
      intent: {
        ...stpLmtApproval.intent,
        action: 'REPLACE' as const,
        side: 'BUY' as const,
        orderId: '998877',
        conid: '4815747',
        resolvedExchange: 'NASDAQ',
        resolvedCurrency: 'USD' as const
      },
      originalOrder: {
        orderId: '998877',
        accountId: 'U123456',
        symbol: 'NVDA',
        conid: '4815747',
        side: 'BUY' as const,
        quantity: 5,
        remainingQuantity: 5,
        orderType: 'LMT' as const,
        limitPrice: 140.0,
        stopPrice: null,
        tif: 'DAY' as const,
        currency: 'USD' as const,
        status: 'working' as const
      },
      preview: {
        ...stpLmtApproval.preview,
        currentPositionWeightPct: null,
        postTradePositionWeightPct: null,
        weightDeltaPct: null,
        weightImpactStatus: 'unassessed' as const,
        weightImpactReasonCode: 'MISSING_FX_RATE' as const
      }
    }
    setStoreForSsr({
      pendingTradeApprovals: [replaceApproval as never],
      pendingIbkrReplies: [],
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const replaceHtml = renderWithI18n(
      createElement(BrokerTradeApprovalModal, { nowMs: Date.parse('2026-12-17T08:00:10Z') })
    )
    expect(replaceHtml).toContain('data-testid="broker-approval-contract-identity"')
    expect(replaceHtml).toContain('conid 4815747')
    expect(replaceHtml).toContain('NASDAQ')
    expect(replaceHtml).toContain('data-testid="broker-approval-replace-diff"')
    expect(replaceHtml).toContain('data-testid="broker-approval-weight-unassessed"')

    const replyChallenge = {
      approvalId: 'apr-ibkr-reply-1',
      replyId: `reply-${PRIVACY_CANARY}`,
      nonce: 'reply-nonce-1',
      digest: 'cafebabe1234',
      accountId: `U${PRIVACY_CANARY}`,
      sessionVersion: 2,
      normalizedEndpoint: 'https://127.0.0.1:5000',
      replyMessages: [`Order value exceeds limit ${PRIVACY_CANARY} USD`],
      intent: {
        ...stpLmtApproval.intent,
        conid: '4815747',
        resolvedExchange: 'NASDAQ',
        resolvedCurrency: 'USD' as const
      },
      preview: stpLmtApproval.preview,
      createdAt: '2026-12-17T08:00:00Z',
      expiresAt: '2026-12-17T08:02:00Z',
      ttlSeconds: 120,
      stepNumber: 1
    }
    setStoreForSsr({
      pendingTradeApprovals: [],
      pendingIbkrReplies: [replyChallenge as never],
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const replyVisibleHtml = renderWithI18n(
      createElement(BrokerTradeApprovalModal, { nowMs: Date.parse('2026-12-17T08:00:10Z') })
    )
    expect(replyVisibleHtml).toContain('data-testid="ibkr-reply-challenge-modal"')
    expect(replyVisibleHtml).toContain('data-testid="ibkr-reply-confirm-btn"')
    expect(replyVisibleHtml).toContain('data-testid="ibkr-reply-decline-btn"')
    expect(replyVisibleHtml).toContain(`Order value exceeds limit ${PRIVACY_CANARY} USD`)

    setStoreForSsr({
      pendingTradeApprovals: [],
      pendingIbkrReplies: [replyChallenge as never],
      security: { ...useAppStore.getState().security, privacyBlur: true }
    })
    const replyBlurredHtml = renderWithI18n(
      createElement(BrokerTradeApprovalModal, { nowMs: Date.parse('2026-12-17T08:00:10Z') })
    )
    expect(replyBlurredHtml).toContain('data-testid="ibkr-reply-privacy-block-banner"')
    expect(replyBlurredHtml).toContain('data-testid="ibkr-reply-confirm-btn" disabled=""')
    expect(replyBlurredHtml).not.toContain(PRIVACY_CANARY)

    // 7. PublicQuoteAndKlineWorkbench canonical match for 000300.SS / 000001.SS / HSTECH.HK & interval isolation
    const makeMockResp = (symbol: string, market: 'CN_A' | 'HK', interval: '1d' | '15m', isIndex = true) =>
      ({
        symbol,
        canonicalSymbol: symbol,
        market,
        interval,
        currency: market === 'CN_A' ? 'CNY' : 'HKD',
        source: 'tencent_qt',
        isOfficialBroker: false,
        isIndex,
        quoteSummary: {
          lastPriceScaled: null,
          prevCloseScaled: null,
          changePct: null,
          openScaled: null,
          highScaled: null,
          lowScaled: null,
          volume: null,
          week52HighScaled: null,
          week52LowScaled: null,
          observedAt: null
        },
        bars: [],
        fetchedAt: '2026-12-17T08:00:00Z'
      }) as never
    expect(
      doesPublicKlineResponseMatchTarget(
        makeMockResp('000300.SH', 'CN_A', '1d', true),
        { symbol: '000300.SS', name: 'CSI 300', market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX' },
        '1d'
      )
    ).toBe(true)
    expect(
      doesPublicKlineResponseMatchTarget(
        makeMockResp('sh000001', 'CN_A', '1d', true),
        { symbol: '000001.SS', name: 'SSE', market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX' },
        '1d'
      )
    ).toBe(true)
    expect(
      doesPublicKlineResponseMatchTarget(
        makeMockResp('HSTECH', 'HK', '1d', true),
        { symbol: 'HSTECH.HK', name: 'HSTECH', market: 'HK', currency: 'HKD', instrumentType: 'INDEX' },
        '1d'
      )
    ).toBe(true)
    // Interval mismatch (1d bars under 15m pill) MUST return false so stale Daily bars never show on failed 15m switch!
    expect(
      doesPublicKlineResponseMatchTarget(
        makeMockResp('000300.SH', 'CN_A', '1d', true),
        { symbol: '000300.SS', name: 'CSI 300', market: 'CN_A', currency: 'CNY', instrumentType: 'INDEX' },
        '15m'
      )
    ).toBe(false)
    // Index response MUST NOT match Ping An Bank stock target
    expect(
      doesPublicKlineResponseMatchTarget(
        makeMockResp('000001.SH', 'CN_A', '1d', true),
        { symbol: '000001', name: 'Ping An Bank', market: 'CN_A', currency: 'CNY', instrumentType: 'stock' },
        '1d'
      )
    ).toBe(false)

    // 8. MarketCalendarRelatedPanel partial coverage vs full coverage + unified ICS export enablement
    const partialTop50Dto = {
      fetchedAt: `${todayIso}T08:00:00Z`,
      source: 'yahoo',
      marketDateNy: todayIso,
      totalCount: 50,
      coveredCount: 42,
      within7DaysCount: 0,
      pendingCount: 5,
      failedCount: 5,
      timedOutCount: 3,
      credibility: { dataQuality: 'PARTIAL', source: 'yahoo', fetchedAt: `${todayIso}T08:00:00Z` },
      rows: [{ ...sampleRows[4], nextEarningsDate: futureDate }]
    } as never
    const partialHtml = renderWithI18n(
      createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: [],
        fundDisclosures: [],
        initialCategory: 'top50',
        initialTop50Earnings: partialTop50Dto
      })
    )
    expect(partialHtml).toContain('data-testid="calendar-top50-partial-coverage-state"')
    expect(partialHtml).not.toContain('data-testid="calendar-top50-empty-7d"')

    const confirmedTop50Dto = {
      fetchedAt: `${todayIso}T08:00:00Z`,
      source: 'yahoo',
      marketDateNy: todayIso,
      totalCount: 50,
      coveredCount: 50,
      within7DaysCount: 1,
      pendingCount: 0,
      failedCount: 0,
      timedOutCount: 0,
      credibility: { dataQuality: 'CONFIRMED', source: 'yahoo', fetchedAt: `${todayIso}T08:00:00Z` },
      rows: [{ ...sampleRows[1], nextEarningsDate: todayIso, dateStatus: 'confirmed' as const }]
    } as never
    const confirmedTop50Html = renderWithI18n(
      createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: [],
        fundDisclosures: [],
        initialCategory: 'top50',
        initialTop50Earnings: confirmedTop50Dto
      })
    )
    // Confirmed visible Top-50 event enables the unified ICS export button!
    expect(confirmedTop50Html).toContain('data-testid="calendar-export-ics-btn" class=')

    // 9. BrokerLiveHubPanel filters tradable === false accounts & handles nullable What-If weight
    const testBrokerAccounts = [
      {
        provider: 'ibkr' as const,
        accountId: 'U-TRADABLE-1',
        accountAlias: 'IBKR Main',
        accountType: 'MARGIN',
        currency: 'USD' as const,
        tradable: true,
        netLiquidationMinor: 100_000_00,
        cashBalanceMinor: 50_000_00,
        buyingPowerMinor: 50_000_00,
        excessLiquidityMinor: 50_000_00,
        equityWithLoanMinor: 100_000_00,
        initialMarginMinor: 0,
        maintenanceMarginMinor: 0,
        marginUtilizationPct: 0,
        grossPositionValueMinor: 50_000_00,
        unrealizedPnlMinor: 0,
        realizedPnlMinor: 0,
        positionCount: 0,
        workingOrderCount: 0,
        updatedAt: '2026-12-17T08:00:00Z'
      },
      {
        provider: 'ibkr' as const,
        accountId: 'unverified:ibkr_***9999',
        accountAlias: 'IBKR Unmapped',
        accountType: 'CASH',
        currency: 'USD' as const,
        tradable: false,
        reasonCode: 'MISSING_ACCOUNT_HASH_MAPPING',
        netLiquidationMinor: 0,
        cashBalanceMinor: 0,
        buyingPowerMinor: 0,
        excessLiquidityMinor: 0,
        equityWithLoanMinor: 0,
        initialMarginMinor: 0,
        maintenanceMarginMinor: 0,
        marginUtilizationPct: 0,
        grossPositionValueMinor: 0,
        unrealizedPnlMinor: 0,
        realizedPnlMinor: 0,
        positionCount: 0,
        workingOrderCount: 0,
        updatedAt: '2026-12-17T08:00:00Z'
      }
    ]
    const testAnalytics = computeBrokerLiveAnalytics({
      baseCurrency: 'USD',
      accounts: testBrokerAccounts,
      positions: [],
      optionPositions: [],
      fxRatesToBase: { 'USD/USD': 1 }
    })
    setStoreForSsr({
      security: { ...useAppStore.getState().security, privacyBlur: false },
      brokerLiveSnapshot: {
        mode: 'real' as const,
        baseCurrency: 'USD' as const,
        fetchedAt: '2026-12-17T08:00:00Z',
        fxRatesUsed: { 'USD/USD': 1 },
        providerStatuses: [],
        accounts: testBrokerAccounts,
        positions: [],
        optionPositions: [],
        workingOrders: [],
        analytics: testAnalytics,
        overlap: [],
        optionsDte: [],
        ledgerDiff: [],
        warnings: []
      },
      brokerOrderWhatIfPreview: {
        ...replaceApproval.preview,
        estimatedTotalCostMinor: 145_600
      } as never
    })
    const nonTradableHubHtml = renderWithI18n(createElement(BrokerLiveHubPanel))
    expect(nonTradableHubHtml).toContain('U-TRADABLE-1')
    expect(nonTradableHubHtml).not.toContain('unverified:ibkr_***9999')
    expect(nonTradableHubHtml).toContain('data-testid="broker-non-tradable-accounts-notice"')
    expect(nonTradableHubHtml).toContain('data-testid="broker-whatif-weight-unassessed"')

    // 10. Round 7.3 Pre-Launch Hardening + Broker Readable Data Scope Matrix
    // 10a. PublicQuoteAndKlineWorkbench privacyBlur hides custom holding names/chips (canary 8362517 zero-leak) & hides Record Trade on index/futures
    const secretAsset = {
      ...makeAsset('PLTR'),
      id: 'asset-secret-canary',
      name: `Private Family Vault ${PRIVACY_CANARY}`
    }
    const secretPos = {
      ...makePosition('PLTR', PRIVACY_CANARY_MINOR),
      assetId: secretAsset.id,
      asset: secretAsset
    }
    setStoreForSsr({
      assets: [secretAsset],
      positions: [secretPos],
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const workbenchVisibleHtml = renderWithI18n(
      createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: {
          symbol: 'PLTR',
          name: secretAsset.name,
          market: 'US',
          currency: 'USD',
          assetId: secretAsset.id
        }
      })
    )
    expect(workbenchVisibleHtml).toContain(PRIVACY_CANARY)
    expect(workbenchVisibleHtml).toContain('data-testid="public-kline-chip-PLTR"')

    setStoreForSsr({
      assets: [secretAsset],
      positions: [secretPos],
      security: { ...useAppStore.getState().security, privacyBlur: true }
    })
    const workbenchBlurredHtml = renderWithI18n(
      createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: {
          symbol: 'PLTR',
          name: secretAsset.name,
          market: 'US',
          currency: 'USD',
          assetId: secretAsset.id
        }
      })
    )
    expect(workbenchBlurredHtml).not.toContain(PRIVACY_CANARY)
    expect(workbenchBlurredHtml).not.toContain('data-testid="public-kline-chip-PLTR"')

    // Index & futures charts hide Record Trade button
    const indexWorkbenchHtml = renderWithI18n(
      createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: {
          symbol: '000001.SS',
          name: 'SSE Composite',
          market: 'CN_A',
          currency: 'CNY',
          instrumentType: 'INDEX'
        }
      })
    )
    expect(indexWorkbenchHtml).not.toContain('data-testid="public-kline-record-btn"')

    const futuresWorkbenchHtml = renderWithI18n(
      createElement(PublicQuoteAndKlineWorkbench, {
        initialTarget: {
          symbol: 'ES=F',
          name: 'E-Mini S&P 500 Futures',
          market: 'US',
          currency: 'USD'
        }
      })
    )
    expect(futuresWorkbenchHtml).not.toContain('data-testid="public-kline-record-btn"')

    // 10b. TransactionModal index prefill clears price & renders index-not-tradable guard
    setStoreForSsr({
      transactionPrefill: {
        symbol: '^GSPC',
        name: 'S&P 500',
        market: 'US',
        currency: 'USD',
        unitPriceScaled: 6000 * PRICE_SCALE,
        eventType: 'BUY'
      } as never,
      security: { ...useAppStore.getState().security, privacyBlur: false }
    })
    const txIndexHtml = renderWithI18n(
      createElement(TransactionModal, { open: true, onClose: () => {} })
    )
    expect(txIndexHtml).toContain('data-testid="tx-index-not-tradable-banner"')
    expect(txIndexHtml).not.toContain('value="6000')

    // 10c. MarketCalendarRelatedPanel filtered-empty state (full market has earnings, filters match 0 -> Clear Filters, NOT "0 earnings in 7d")
    const filteredEmptyHtml = renderWithI18n(
      createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: ['ZZZ_UNMATCHED'],
        fundDisclosures: [],
        initialCategory: 'top50',
        initialRelatedOnly: true,
        initialTop50Earnings: confirmedTop50Dto
      })
    )
    expect(filteredEmptyHtml).toContain('data-testid="calendar-top50-filtered-empty"')
    expect(filteredEmptyHtml).toContain('data-testid="calendar-top50-clear-filters-btn"')
    expect(filteredEmptyHtml).not.toContain('data-testid="calendar-top50-empty-7d"')

    // 10d. BrokerLiveHubPanel UNKNOWN/unsupported order disables cancel + BrokerReadableScopesPanel all 23 toggles + IBKR FYI privacy canary
    setStoreForSsr({
      security: { ...useAppStore.getState().security, privacyBlur: false },
      brokerLiveSnapshot: {
        mode: 'real' as const,
        baseCurrency: 'USD' as const,
        fetchedAt: '2026-12-17T08:00:00Z',
        fxRatesUsed: { 'USD/USD': 1 },
        providerStatuses: [],
        accounts: testBrokerAccounts,
        positions: [],
        optionPositions: [],
        workingOrders: [
          {
            provider: 'ibkr' as const,
            accountId: 'U-TRADABLE-1',
            orderId: '777001',
            symbol: 'NVDA',
            conid: null,
            side: 'UNKNOWN' as const,
            supportedForSingleLegEquity: false,
            quantity: 10,
            filledQuantity: 0,
            remainingQuantity: 10,
            orderType: 'LMT' as const,
            limitPrice: 140,
            stopPrice: null,
            tif: 'DAY' as const,
            status: 'UNKNOWN' as const,
            currency: 'USD' as const,
            submittedAt: '2026-12-17T08:00:00Z',
            updatedAt: '2026-12-17T08:00:00Z'
          }
        ],
        analytics: testAnalytics,
        overlap: [],
        optionsDte: [],
        ledgerDiff: [],
        warnings: []
      },
      brokerOrderWhatIfPreview: {
        ...replaceApproval.preview,
        estimatedCommissionMinor: null,
        estimatedTotalCostMinor: 145_500
      } as never,
      brokerReadableFeedByProvider: {
        schwab: {
          provider: 'schwab',
          mode: 'real',
          fetchedAt: '2026-12-17T08:00:00Z',
          scopes: useAppStore.getState().brokerReadableScopes,
          unsupportedCapabilities: [],
          fundamentals: {
            status: 'ok',
            data: {
              symbol: `FUND${PRIVACY_CANARY}`,
              description: 'Test Equity',
              assetType: 'EQUITY',
              peRatio: 28.5,
              eps: 6.1,
              dividendYield: 0.5,
              marketCap: 100_000_000,
              beta: 1.1,
              week52High: 250,
              week52Low: 150
            }
          }
        },
        ibkr: {
          provider: 'ibkr',
          mode: 'real',
          fetchedAt: '2026-12-17T08:00:00Z',
          scopes: useAppStore.getState().brokerReadableScopes,
          unsupportedCapabilities: [],
          executions: {
            status: 'ok',
            data: [
              {
                executionId: `ex-${PRIVACY_CANARY}`,
                orderId: `ord-${PRIVACY_CANARY}`,
                accountId: `U${PRIVACY_CANARY}`,
                symbol: `SYM${PRIVACY_CANARY}`,
                side: `BUY_${PRIVACY_CANARY}` as never,
                quantity: 8362517,
                price: 140.5,
                commission: 1.0,
                currency: 'USD',
                executedAt: '2026-12-17T08:00:00Z',
                exchange: 'NASDAQ'
              }
            ]
          },
          fyiNotifications: {
            status: 'ok',
            data: {
              unreadCount: 1,
              items: [
                {
                  id: `fyi-${PRIVACY_CANARY}`,
                  title: `Margin Bulletin ${PRIVACY_CANARY}`,
                  body: `Account U${PRIVACY_CANARY} corporate action notice`,
                  category: 'RISK',
                  receivedAt: '2026-12-17T08:00:00Z',
                  unread: true
                }
              ]
            }
          }
        }
      }
    })
    const unsupportedOrderHtml = renderWithI18n(createElement(BrokerLiveHubPanel))
    expect(unsupportedOrderHtml).toContain('data-testid="broker-order-unsupported-777001"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-order-cancel-btn-777001" disabled=""')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-readable-scopes-panel"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scope-schwab-movers"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scope-schwab-no-news-note"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scope-ibkrGateway-fyiNotifications"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scope-ibkrFlex-corporateActions"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scopes-preset-all"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scopes-preset-reconcile"')
    expect(unsupportedOrderHtml).toContain('data-testid="broker-scopes-preset-default"')

    // Unblurred control check: populated fundamentals input & execution symbol/side render visibly before blur
    const unblurredScopesHtml = renderWithI18n(
      createElement(BrokerReadableScopesPanel, {
        initialFundamentalSymbol: `FUND${PRIVACY_CANARY}`
      })
    )
    expect(unblurredScopesHtml).toContain(`value="FUND${PRIVACY_CANARY}"`)
    expect(unblurredScopesHtml).toContain(`SYM${PRIVACY_CANARY}`)
    expect(unblurredScopesHtml).toContain(`BUY_${PRIVACY_CANARY}`)

    // Privacy Canary zero-leak on IBKR Executions (symbol + side + account + qty/price), FYI, populated fundamentals input,
    // BrokerLiveHubPanel working orders/inputs, and BrokerSyncSection config inputs under privacyBlur = true
    setStoreForSsr({
      security: { ...useAppStore.getState().security, privacyBlur: true },
      accounts: [
        {
          id: `acc-${PRIVACY_CANARY}`,
          name: `Private Brokerage ${PRIVACY_CANARY}`,
          type: 'brokerage',
          institution: `Broker ${PRIVACY_CANARY}`,
          defaultCurrency: 'USD',
          isCashAccount: false,
          archived: false,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z'
        } as never
      ],
      brokerLiveConfig: {
        mode: 'real' as const,
        readOnlyLock: true,
        ibkrFlexConfigured: true,
        ibkrFlexQueryId: `Q${PRIVACY_CANARY}`,
        ibkrGateway: {
          enabled: true,
          baseUrl: `https://127.0.0.1:5000/${PRIVACY_CANARY}`,
          allowSelfSignedLoopbackTls: true,
          defaultAccountId: `U${PRIVACY_CANARY}`,
          lastConnectedAt: '2026-12-17T08:00:00Z',
          lastTickleAt: null,
          lastAuthState: 'authenticated' as const,
          lastError: null
        },
        schwabConfigured: true,
        schwabTokenExpiresAt: null,
        schwabHasAccountHash: true,
        planAEnforced: true,
        approvalTtlSeconds: 90,
        providers: []
      },
      brokerSyncStatus: {
        safeStorageAvailable: true,
        providers: [
          {
            provider: 'ibkr' as const,
            configured: true,
            hasTokenOrSecret: true,
            targetAccountId: `acc-${PRIVACY_CANARY}`,
            ibkrQueryId: `Q${PRIVACY_CANARY}`,
            schwabAccountHash: null,
            firstradeDropFolderPath: null,
            lastSyncedAt: null,
            lastSyncSummary: null
          },
          {
            provider: 'schwab' as const,
            configured: true,
            hasTokenOrSecret: true,
            targetAccountId: `acc-${PRIVACY_CANARY}`,
            ibkrQueryId: null,
            schwabAccountHash: `HASH_${PRIVACY_CANARY}`,
            firstradeDropFolderPath: null,
            lastSyncedAt: null,
            lastSyncSummary: null
          }
        ]
      } as never,
      latestSchwabCallback: {
        callbackUrl: `https://127.0.0.1:8182/callback?code=${PRIVACY_CANARY}`,
        capturedAt: '2026-12-17T08:00:00Z',
        captureSource: 'loopback_listener' as const
      } as never
    })
    const blurredScopesHtml = renderWithI18n(
      createElement(BrokerReadableScopesPanel, {
        initialFundamentalSymbol: `FUND${PRIVACY_CANARY}`
      })
    )
    expect(blurredScopesHtml).toContain('data-testid="broker-readable-preview-executions"')
    expect(blurredScopesHtml).toContain('data-testid="broker-readable-preview-fyi"')
    expect(blurredScopesHtml).toContain('data-testid="broker-scopes-fundamental-symbol-input"')
    expect(blurredScopesHtml).toContain('type="password"')
    expect(blurredScopesHtml).not.toContain(PRIVACY_CANARY)
    expect(blurredScopesHtml).not.toContain('BUY_')

    const blurredHubHtml = renderWithI18n(createElement(BrokerLiveHubPanel))
    expect(blurredHubHtml).not.toContain(PRIVACY_CANARY)

    const blurredIbkrSyncHtml = renderWithI18n(
      createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    expect(blurredIbkrSyncHtml).not.toContain(PRIVACY_CANARY)

    const blurredSchwabSyncHtml = renderWithI18n(
      createElement(BrokerSyncSection, {
        initialProvider: 'schwab',
        initialSchwabAuthUrl: `https://api.schwabapi.com/v1/oauth/authorize?client_id=${PRIVACY_CANARY}`
      })
    )
    expect(blurredSchwabSyncHtml).not.toContain(PRIVACY_CANARY)
  })

  it('11. BrokerSyncSection enables alias-only commit on duplicate-only previews (matching cash, newAliasCount > 0) and quarantines conflict rows', async () => {
    const duplicateAliasOnlyPreview = {
      previewToken: 'preview-alias-only-1',
      provider: 'ibkr' as const,
      sourceLabel: 'IBKR Flex EX-1 + TRD-1.xml',
      targetAccountId: 'acc-ibkr-main',
      fetchedAt: '2026-12-18T03:00:00Z',
      totalTransactionsParsed: 1,
      newTransactionsCount: 0,
      duplicateTransactionsCount: 1,
      newAliasCount: 1,
      transactions: [
        {
          index: 0,
          duplicate: true,
          selectedByDefault: false,
          skipReason: 'Matched existing trade TRD-1; discovered alias exec:EX-1',
          tx: {
            eventDate: '2026-12-17',
            eventType: 'BUY' as const,
            symbol: 'NVDA',
            market: 'US' as const,
            name: 'NVIDIA Corp.',
            currency: 'USD' as const,
            quantityScaled: 10 * 1_000_000,
            unitPriceScaled: 100 * PRICE_SCALE,
            grossAmountMinor: 100_000,
            feeMinor: 0,
            taxMinor: 0,
            externalTxId: 'EX-1',
            notes: 'EX-1 + TRD-1',
            contentFingerprint: 'fp-ex1-trd1'
          }
        }
      ],
      positionDiffs: [],
      cashDiffs: [
        {
          currency: 'USD' as const,
          brokerBalanceMinor: 500_000,
          localBalanceMinor: 500_000,
          deltaMinor: 0,
          status: 'matched' as const
        }
      ],
      warnings: []
    }

    setStoreForSsr({
      security: { ...useAppStore.getState().security, privacyBlur: false },
      accounts: [
        {
          id: 'acc-ibkr-main',
          name: 'IBKR Main',
          type: 'brokerage',
          institution: 'Interactive Brokers',
          defaultCurrency: 'USD',
          isCashAccount: false,
          archived: false,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z'
        } as never
      ],
      brokerSyncPreview: duplicateAliasOnlyPreview as never
    })

    // zh-CN: commit button MUST be enabled when selectedTxIndices = [], cash matches, and newAliasCount = 1
    setRendererLocale('zh-CN')
    const zhAliasHtml = renderWithI18n(
      createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    expect(zhAliasHtml).toContain('data-testid="broker-preview-new-alias-badge"')
    expect(zhAliasHtml).toContain('data-testid="broker-commit-selected-btn"')
    expect(zhAliasHtml).not.toContain('data-testid="broker-commit-selected-btn" disabled')
    expect(zhAliasHtml).toContain('确认更新 1 条券商成交别名')

    // en: localized alias-only commit label + enabled button
    setRendererLocale('en')
    const enAliasHtml = renderWithI18n(
      createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    expect(enAliasHtml).toContain('data-testid="broker-preview-new-alias-badge"')
    expect(enAliasHtml).not.toContain('data-testid="broker-commit-selected-btn" disabled')
    expect(enAliasHtml).toContain('Confirm &amp; Save 1 Broker Alias(es)')

    // Control: when newAliasCount === 0 on duplicate-only preview with matching cash, commit remains disabled
    setStoreForSsr({
      brokerSyncPreview: { ...duplicateAliasOnlyPreview, newAliasCount: 0 } as never
    })
    const zeroAliasHtml = renderWithI18n(
      createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    expect(zeroAliasHtml).toContain('data-testid="broker-commit-selected-btn" disabled=""')
    expect(
      canCommitBrokerSyncPreview({
        hasPreview: true,
        committing: false,
        selectedTxCount: 0,
        applyCashCalibration: false,
        hasCashMismatch: false,
        newAliasCount: 1
      })
    ).toBe(true)
    expect(
      canCommitBrokerSyncPreview({
        hasPreview: true,
        committing: false,
        selectedTxCount: 0,
        applyCashCalibration: false,
        hasCashMismatch: false,
        newAliasCount: 0
      })
    ).toBe(false)

    // Verify alias-only commit dispatches commitBrokerSyncPreview with selectedTxIndices: []
    const commitSpy = vi.fn(async () => ({
      ok: true as const,
      data: {
        provider: 'ibkr' as const,
        targetAccountId: 'acc-ibkr-main',
        importedTxCount: 0,
        skippedCount: 1,
        calibratedCurrencies: [],
        syncedAt: '2026-12-18T03:01:00Z'
      }
    }))
    const testStore = createAppStore(
      () =>
        ({
          commitBrokerSyncPreview: commitSpy,
          getBrokerSyncStatus: vi.fn(async () => ({
            ok: true as const,
            data: { providers: [], safeStorageAvailable: true }
          })),
          getBrokerWatcherStatus: vi.fn(async () => ({
            ok: true as const,
            data: { schwabListener: null, firstradeWatcher: null }
          })),
          getBootstrap: vi.fn(async () => ({ ok: false as const, error: 'LOCKED' as const, message: '' }))
        }) as never
    )
    testStore.setState({ brokerSyncPreview: duplicateAliasOnlyPreview as never })
    const commitInput = buildBrokerSyncCommitInput({
      previewToken: duplicateAliasOnlyPreview.previewToken,
      selectedTxIndices: new Set<number>(),
      applyCashCalibration: false
    })
    const res = await testStore.getState().commitBrokerSyncPreview(commitInput)
    expect(res?.ok).toBe(true)
    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(commitSpy).toHaveBeenCalledWith({
      previewToken: 'preview-alias-only-1',
      selectedTxIndices: [],
      applyCashCalibration: false
    })

    // Conflict quarantine banner & disabled checkbox for contradictory-economics rows
    setStoreForSsr({
      brokerSyncPreview: {
        ...duplicateAliasOnlyPreview,
        newAliasCount: 1,
        transactions: [
          {
            ...duplicateAliasOnlyPreview.transactions[0],
            duplicate: false,
            status: 'reconcile_required',
            skipReason: 'Authoritative ID EX-1 economics mismatch (commission missing)'
          }
        ]
      } as never
    })
    const conflictHtml = renderWithI18n(
      createElement(BrokerSyncSection, { initialProvider: 'ibkr' })
    )
    expect(conflictHtml).toContain('data-testid="broker-preview-conflict-notice"')
    expect(conflictHtml).toContain('data-testid="broker-preview-conflict-badge"')
    expect(conflictHtml).toContain('data-conflict="true"')
    expect(conflictHtml).toContain('data-testid="broker-preview-tx-checkbox-0"')
    expect(conflictHtml).toContain('data-testid="broker-commit-selected-btn" disabled=""')
    expect(conflictHtml).toContain('blocked the entire statement')
    expect(canCommitBrokerSyncPreview({
      hasPreview: true, committing: false, blocked: true, selectedTxCount: 1, newAliasCount: 1,
      applyCashCalibration: true, hasCashMismatch: true
    })).toBe(false)
  })
})
