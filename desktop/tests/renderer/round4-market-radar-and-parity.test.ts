import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EXPANDED_QDII_FUND_CATALOG,
  HOT_QDII_ESTIMATE_FUNDS
} from '../../src/shared/engine/marketIntelligencePack'
import { PRICE_SCALE } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { MarketRadarPanel } from '../../src/renderer/components/wavec/MarketRadarPanel'
import {
  QdiiReferenceBanner,
  type QdiiReferenceEstimate
} from '../../src/renderer/components/wavec/QdiiReferenceBanner'
import {
  QdiiQuotaBoardPanel,
  type QdiiQuotaItem
} from '../../src/renderer/components/wavec/QdiiQuotaBoardPanel'
import {
  FundOverlapAndDiscoveryPanel,
  parseManualHoldingsText,
  type FundWithDisclosures
} from '../../src/renderer/components/wavec/FundOverlapAndDiscoveryPanel'
import { MarketCalendarRelatedPanel } from '../../src/renderer/components/wavec/MarketCalendarRelatedPanel'
import { HoldingsView } from '../../src/renderer/views/HoldingsView'
import { MarketIntelView } from '../../src/renderer/views/MarketIntelView'
import { useAppStore } from '../../src/renderer/stores/useAppStore'

const HAN_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/
const originalStoreInitial = { ...useAppStore.getInitialState() }

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
  vi.restoreAllMocks()
})

const SAMPLE_QDII_ESTIMATES: QdiiReferenceEstimate[] = [
  {
    fundCode: '006479',
    fundName: 'GF Nasdaq-100 ETF Feeder C',
    fundNameZh: '广发纳指100ETF联接C',
    fundNameEn: 'GF Nasdaq-100 ETF Feeder C',
    quoteKind: 'reference_estimate',
    isOfficialNav: false,
    session: 'intraday',
    estimatedNavScaled: Math.round(3.152 * PRICE_SCALE),
    prevOfficialNavScaled: Math.round(3.1 * PRICE_SCALE),
    estimatedChangeBps: 168,
    estimatedHoldingPnlMinor: 8362517,
    holdingReturnBps: 2450,
    ytdReturnBps: 1890,
    coverageBps: 7200,
    disclosureDate: '2026-09-30',
    fxPair: 'USD/CNY',
    fxChangeBps: 12,
    asOfBeijingTime: '22:15',
    officialNavStatus: 'pending'
  },
  {
    fundCode: '000055',
    fundName: 'GF Nasdaq-100 ETF Feeder (USD)',
    fundNameZh: '广发纳指100ETF联接(美元)',
    fundNameEn: 'GF Nasdaq-100 ETF Feeder (USD)',
    quoteKind: 'reference_estimate',
    isOfficialNav: false,
    session: 'overnight',
    estimatedNavScaled: Math.round(0.452 * PRICE_SCALE),
    prevOfficialNavScaled: Math.round(0.448 * PRICE_SCALE),
    estimatedChangeBps: 89,
    estimatedHoldingPnlMinor: 12500,
    holdingReturnBps: 1120,
    ytdReturnBps: 940,
    coverageBps: 7100,
    disclosureDate: '2026-09-30',
    fxPair: 'USD/CNY',
    fxChangeBps: 0,
    asOfBeijingTime: '08:30',
    officialNavStatus: 'updated',
    isUsdShare: true
  }
]

const SAMPLE_FUNDS: FundWithDisclosures[] = [
  {
    fundCode: '006479',
    fundName: 'GF Nasdaq-100 Feeder C',
    fundNameZh: '广发纳指100联接C',
    fundNameEn: 'GF Nasdaq-100 Feeder C',
    disclosureDate: '2026-09-30',
    holdingValueMinor: 5_000_000,
    currency: 'CNY',
    themes: ['nasdaq', 'ai_tech'],
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 860, liveChangeBps: 240 },
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 820, liveChangeBps: 110 },
      { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 780, liveChangeBps: -45 }
    ],
    previousHoldings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 790 },
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 840 }
    ]
  },
  {
    fundCode: '050025',
    fundName: 'Bosera S&P 500 Feeder A',
    fundNameZh: '博时标普500联接A',
    fundNameEn: 'Bosera S&P 500 Feeder A',
    disclosureDate: '2026-09-30',
    holdingValueMinor: 3_000_000,
    currency: 'CNY',
    themes: ['sp500'],
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 680, liveChangeBps: 240 },
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 690, liveChangeBps: 110 },
      { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc.', weightBps: 180, liveChangeBps: 30 }
    ]
  }
]

describe('Round 4 — MarketRadarPanel, G1–G9 Wave C Parity & Dual-Locale Hygiene', () => {
  it('1. renders MarketRadarPanel across all 3 sub-tabs in zh-CN (Scheme A) and en (0 Han characters)', () => {
    setRendererLocale('zh-CN')
    const zhOverview = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, { initialSubTab: 'overview_heatmap' })
    )
    expect(zhOverview).toContain('data-testid="market-radar-panel"')
    expect(zhOverview).toContain('期货参考 · 非持仓净值')
    expect(zhOverview).toContain('data-testid="radar-fear-greed-gauge"')
    expect(zhOverview).toContain('市场恐慌与贪婪指数')
    expect(zhOverview).toContain('data-testid="radar-heatmap-tile-NVDA"')
    expect(zhOverview).toContain('NVIDIA Corp.')
    expect(zhOverview).toContain('data-testid="radar-futures-card-ES"')
    expect(zhOverview).toContain('data-testid="radar-futures-card-NQ"')
    expect(zhOverview).toContain('data-testid="radar-futures-card-YM"')

    const zhConcepts = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, { initialSubTab: 'concepts_monthly' })
    )
    expect(zhConcepts).toContain('data-testid="radar-concept-themes"')
    expect(zhConcepts).toContain('data-testid="radar-monthly-matrix"')
    expect(zhConcepts).toContain('纳斯达克 100 / 标普 500 历史月度收益矩阵')

    const zhDisclosures13f = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, {
        initialSubTab: 'disclosures',
        initialDisclosuresTab: '13f'
      })
    )
    expect(zhDisclosures13f).toContain('data-testid="radar-13f-panel"')
    expect(zhDisclosures13f).toContain('data-testid="radar-disclosures-disclaimer"')
    expect(zhDisclosures13f).toContain('法定披露滞后')
    expect(zhDisclosures13f).not.toContain('股指期货仅用于')
    expect(zhDisclosures13f).toContain('标的')
    expect(zhDisclosures13f).toContain('变动')
    expect(zhDisclosures13f).not.toContain('>Ticker<')
    expect(zhDisclosures13f).not.toContain('>Action<')

    const zhCongress = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, {
        initialSubTab: 'disclosures',
        initialDisclosuresTab: 'congress'
      })
    )
    expect(zhCongress).toContain('data-testid="radar-congress-panel"')

    const zhInsider = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, {
        initialSubTab: 'disclosures',
        initialDisclosuresTab: 'insider'
      })
    )
    expect(zhInsider).toContain('data-testid="radar-insider-panel"')
    expect(zhInsider).toContain('股')

    // Strict English purity: ZERO Han characters across ALL sub-tabs
    setRendererLocale('en')
    const enOverview = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, { initialSubTab: 'overview_heatmap' })
    )
    const enConcepts = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, { initialSubTab: 'concepts_monthly' })
    )
    const en13f = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, {
        initialSubTab: 'disclosures',
        initialDisclosuresTab: '13f'
      })
    )
    const enCongress = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, {
        initialSubTab: 'disclosures',
        initialDisclosuresTab: 'congress'
      })
    )
    const enInsider = renderToStaticMarkup(
      React.createElement(MarketRadarPanel, {
        initialSubTab: 'disclosures',
        initialDisclosuresTab: 'insider'
      })
    )
    expect(enOverview).not.toMatch(HAN_RE)
    expect(enConcepts).not.toMatch(HAN_RE)
    expect(en13f).not.toMatch(HAN_RE)
    expect(enCongress).not.toMatch(HAN_RE)
    expect(enInsider).not.toMatch(HAN_RE)
  })

  it('2. renders QdiiReferenceBanner G2 portfolio 3-state summary, bias toggle, hot list & privacy canary protection', () => {
    const hotList: QdiiReferenceEstimate[] = HOT_QDII_ESTIMATE_FUNDS.slice(0, 5).map((f) => ({
      fundCode: f.fundCode,
      fundName: f.fundNameEn,
      fundNameZh: f.fundNameZh,
      fundNameEn: f.fundNameEn,
      quoteKind: 'reference_estimate',
      isOfficialNav: false,
      session: 'intraday',
      estimatedNavScaled: PRICE_SCALE,
      prevOfficialNavScaled: PRICE_SCALE,
      estimatedChangeBps: 75,
      estimatedHoldingPnlMinor: 0,
      holdingReturnBps: 0,
      ytdReturnBps: 0,
      coverageBps: 7000,
      disclosureDate: '2026-09-30',
      fxPair: 'USD/CNY',
      fxChangeBps: 0,
      asOfBeijingTime: '22:00',
      officialNavStatus: 'pending'
    }))

    setRendererLocale('zh-CN')
    const zhHtml = renderToStaticMarkup(
      React.createElement(QdiiReferenceBanner, {
        estimates: SAMPLE_QDII_ESTIMATES,
        deviations: [
          {
            fundCode: '006479',
            tradeDate: '2026-12-15',
            session: 'intraday',
            estimatedChangeBps: 150,
            officialChangeBps: 100
          }
        ],
        enabled: true,
        privacyBlur: false,
        onToggleEnabled: () => {},
        currency: 'CNY',
        hotQdiiEstimates: hotList
      })
    )
    expect(zhHtml).toContain('data-testid="qdii-portfolio-summary-card"')
    expect(zhHtml).toContain('data-testid="qdii-bias-calibration-toggle"')
    expect(zhHtml).toContain('data-testid="qdii-hot-estimates-toggle"')
    expect(zhHtml).toContain('data-testid="qdii-3state-006479"')
    expect(zhHtml).toContain('美元份额')

    // Privacy Canary 8362517 MUST NOT leak when privacyBlur is true!
    const maskedHtml = renderToStaticMarkup(
      React.createElement(QdiiReferenceBanner, {
        estimates: SAMPLE_QDII_ESTIMATES,
        deviations: [],
        enabled: true,
        privacyBlur: true,
        onToggleEnabled: () => {},
        currency: 'CNY',
        hotQdiiEstimates: hotList
      })
    )
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('83,625.17')

    setRendererLocale('en')
    const enHtml = renderToStaticMarkup(
      React.createElement(QdiiReferenceBanner, {
        estimates: SAMPLE_QDII_ESTIMATES,
        deviations: [],
        enabled: true,
        privacyBlur: false,
        onToggleEnabled: () => {},
        currency: 'CNY',
        hotQdiiEstimates: hotList
      })
    )
    expect(enHtml).not.toMatch(HAN_RE)
  })

  it('3. renders QdiiQuotaBoardPanel G7 52-fund badge + recent quota alerts with 0 Han in en', () => {
    const items: QdiiQuotaItem[] = EXPANDED_QDII_FUND_CATALOG.map((spec, idx) => ({
      fundCode: spec.fundCode,
      fundName: spec.fundNameZh,
      fundNameZh: spec.fundNameZh,
      fundNameEn: spec.fundNameEn,
      fundCompanyZh: spec.fundCompanyZh,
      fundCompanyEn: spec.fundCompanyEn,
      category: spec.category,
      status: idx === 0 ? 'limited' : spec.defaultStatus,
      dailyLimitMinor: idx === 0 ? 100_00 : spec.defaultDailyLimitMinor,
      currency: spec.currency,
      ytdReturnBps: spec.defaultYtdReturnBps,
      oneYearReturnBps: spec.defaultOneYearReturnBps,
      limitChangedNoticeKey: idx === 0 ? 'quotaTightened' : spec.limitChangedNoticeKey,
      limitChangeNoticeZh: spec.limitChangeNoticeZh ?? null,
      limitChangeNoticeEn: spec.limitChangeNoticeEn ?? null,
      updatedDate: '2026-12-16',
      isLive: idx === 0
    }))

    setRendererLocale('zh-CN')
    const zhHtml = renderToStaticMarkup(
      React.createElement(QdiiQuotaBoardPanel, {
        items,
        heldFundCodes: ['006479'],
        alertFundCodes: ['006479'],
        loading: false,
        privacyBlur: false,
        onRefresh: () => {},
        onToggleQuotaAlert: () => {}
      })
    )
    expect(zhHtml).toContain('data-testid="qdii-quota-count-badge"')
    expect(zhHtml).toContain('52')
    expect(zhHtml.match(/data-testid="qdii-quota-alerts-banner"/g)?.length).toBe(1)

    setRendererLocale('en')
    const enHtml = renderToStaticMarkup(
      React.createElement(QdiiQuotaBoardPanel, {
        items,
        heldFundCodes: ['006479'],
        alertFundCodes: ['006479'],
        loading: false,
        privacyBlur: false,
        onRefresh: () => {},
        onToggleQuotaAlert: () => {}
      })
    )
    expect(enHtml).toContain('data-testid="qdii-quota-count-badge"')
    expect(enHtml).toContain('52')
    expect(enHtml.match(/data-testid="qdii-quota-alerts-banner"/g)?.length).toBe(1)
    expect(enHtml).not.toMatch(HAN_RE)
  })

  it('4. renders FundOverlapAndDiscoveryPanel G8 upgrades & MarketCalendarRelatedPanel G9 filters', () => {
    const parsed = parseManualHoldingsText('NVDA,NVIDIA Corp.,9.50\nAAPL,Apple Inc.,8.25%')
    expect(parsed).toEqual([
      { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 950 },
      { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 825 }
    ])

    setRendererLocale('zh-CN')
    const discHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds: SAMPLE_FUNDS,
        privacyBlur: false,
        initialTab: 'disclosures'
      })
    )
    expect(discHtml).toContain('data-testid="fund-estimate-basket-toggle"')
    expect(discHtml).toContain('data-testid="fund-manual-calib-btn"')
    expect(discHtml).toContain('data-testid="fund-weight-bar-NVDA"')

    const overlapHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds: SAMPLE_FUNDS,
        privacyBlur: false,
        initialTab: 'overlap'
      })
    )
    expect(overlapHtml).toContain('data-testid="fund-custom-overlap-selector"')

    const discoveryHtml = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds: SAMPLE_FUNDS,
        privacyBlur: false,
        initialTab: 'discovery'
      })
    )
    expect(discoveryHtml).toContain('data-testid="fund-discovery-guide-card"')

    // G9 Calendar 3-tab filter + Today + N held funds disclosure count
    const calZh = renderToStaticMarkup(
      React.createElement(MarketCalendarRelatedPanel, {
        events: [
          {
            id: 'ev-nvda-q4',
            title: 'NVIDIA Q4 Earnings',
            date: '2026-12-20',
            kind: 'earnings',
            symbol: 'NVDA'
          },
          {
            id: 'ev-fomc',
            title: 'FOMC Rate Decision',
            date: '2026-12-18',
            kind: 'macro'
          }
        ],
        directSymbols: [],
        fundDisclosures: [
          {
            fundCode: '006479',
            fundName: 'GF Nasdaq-100 Feeder C',
            holdings: [{ symbol: 'NVDA', weightBps: 860 }]
          },
          {
            fundCode: '050025',
            fundName: 'Bosera S&P 500 Feeder A',
            holdings: [{ symbol: 'NVDA', weightBps: 680 }]
          }
        ]
      })
    )
    expect(calZh).toContain('data-testid="calendar-category-all"')
    expect(calZh).toContain('data-testid="calendar-category-macro"')
    expect(calZh).toContain('data-testid="calendar-category-earnings"')
    expect(calZh).toContain('data-testid="calendar-today-btn"')
    expect(calZh).toContain('data-testid="calendar-held-funds-count-ev-nvda-q4"')
    expect(calZh).toContain('你持有的 2 只基金披露了该公司持仓')

    // Zero Han in English for both G8 and G9
    setRendererLocale('en')
    const discEn = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds: SAMPLE_FUNDS,
        privacyBlur: false,
        initialTab: 'disclosures'
      })
    )
    const overlapEn = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds: SAMPLE_FUNDS,
        privacyBlur: false,
        initialTab: 'overlap'
      })
    )
    const discoveryEn = renderToStaticMarkup(
      React.createElement(FundOverlapAndDiscoveryPanel, {
        funds: SAMPLE_FUNDS,
        privacyBlur: false,
        initialTab: 'discovery'
      })
    )
    const calEn = renderToStaticMarkup(
      React.createElement(MarketCalendarRelatedPanel, {
        events: [
          {
            id: 'ev-nvda-q4',
            title: 'NVIDIA Q4 Earnings',
            date: '2026-12-20',
            kind: 'earnings',
            symbol: 'NVDA'
          }
        ],
        directSymbols: [],
        fundDisclosures: [
          {
            fundCode: '006479',
            fundName: 'GF Nasdaq-100 Feeder C',
            holdings: [{ symbol: 'NVDA', weightBps: 860 }]
          }
        ]
      })
    )
    expect(discEn).not.toMatch(HAN_RE)
    expect(overlapEn).not.toMatch(HAN_RE)
    expect(discoveryEn).not.toMatch(HAN_RE)
    expect(calEn).not.toMatch(HAN_RE)
    expect(calEn).toContain('1 of your held funds disclosed this company')
  })

  it('5. exposes Market Radar tab in Everyday HoldingsView (without broker_live) and in MarketIntelView', () => {
    useAppStore.setState({
      uiExperienceMode: 'simple',
      accounts: [],
      assets: [],
      positions: []
    })

    setRendererLocale('zh-CN')
    const holdingsHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        viewScope: 'investment',
        groupScopeKey: 'all',
        displayCurrency: 'CNY',
        initialTab: 'market_radar'
      })
    )
    expect(holdingsHtml).toContain('data-testid="holdings-market-kline-tab"')
    expect(holdingsHtml).toContain('data-testid="holdings-market-radar-tab"')
    expect(holdingsHtml).toContain('data-testid="market-radar-panel"')
    expect(holdingsHtml).not.toContain('data-testid="holdings-broker-live-tab"')

    const intelHtml = renderToStaticMarkup(
      React.createElement(MarketIntelView, {
        viewScope: 'investment',
        groupScopeKey: 'all',
        displayCurrency: 'CNY',
        initialTab: 'radar'
      })
    )
    expect(intelHtml).toContain('data-testid="intel-kline-tab"')
    expect(intelHtml).toContain('data-testid="intel-radar-tab"')
    expect(intelHtml).toContain('data-testid="market-radar-panel"')
  })
})
