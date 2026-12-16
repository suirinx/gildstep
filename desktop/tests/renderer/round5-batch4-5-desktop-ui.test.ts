import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { rendererI18n, setRendererLocale } from '../../src/renderer/i18n/instance'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { MarketHomeView } from '../../src/renderer/views/MarketHomeView'
import { PlanView } from '../../src/renderer/views/PlanView'
import { MoreToolsHubView } from '../../src/renderer/views/MoreToolsHubView'
import { SquarifiedHeatmapPanel } from '../../src/renderer/components/market/SquarifiedHeatmapPanel'
import { XndxMonthlyMatrixPanel } from '../../src/renderer/components/market/XndxMonthlyMatrixPanel'
import { HotConceptsPanel } from '../../src/renderer/components/market/HotConceptsPanel'
import { DisclosuresDirectoryPanel } from '../../src/renderer/components/market/DisclosuresDirectoryPanel'
import { PredictionMarketsPanel } from '../../src/renderer/components/market/PredictionMarketsPanel'
import { FearGreedTrendPanel } from '../../src/renderer/components/market/FearGreedTrendPanel'
import { SocialSentimentPanel } from '../../src/renderer/components/market/SocialSentimentPanel'
import { QdiiReferenceBanner } from '../../src/renderer/components/wavec/QdiiReferenceBanner'
import { RecurringSipManagerPanel } from '../../src/renderer/components/pro/RecurringSipManagerPanel'
import { PortfolioRiskBacktestPanel } from '../../src/renderer/components/pro/PortfolioRiskBacktestPanel'
import { ValuationCalibrationPanel } from '../../src/renderer/components/pro/ValuationCalibrationPanel'
import { ProAlertsAndBriefPanels } from '../../src/renderer/components/pro/ProAlertsAndBriefPanels'
import { FundDetailPanel } from '../../src/renderer/components/modals/FundDetailPanel'
import type { ComputedPosition } from '../../src/shared/types/domain'
import type {
  CalibrationDiagnosticsResult,
  FearGreedTrendResult,
  OvernightQuotesBundle,
  XndxMatrixBundle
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

function makePos(symbol: string, market: 'US' | 'CN_OTC_FUND', minor: number): ComputedPosition {
  return {
    assetId: `asset-${symbol}`,
    asset: {
      id: `asset-${symbol}`,
      accountId: 'acc-1',
      symbol,
      name: symbol === 'NVDA' ? 'NVIDIA Corporation' : 'GF Nasdaq-100 ETF Feeder (QDII) A',
      market,
      assetClass: market === 'US' ? 'equity_us' : 'mutual_fund',
      currency: market === 'US' ? 'USD' : 'CNY',
      priceUnit: 'SHARE',
      lotSizeUnits: 1,
      allowFractional: true,
      notes: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z'
    },
    accountName: 'Main',
    quantityScaled: 100 * QTY_SCALE,
    avgCostUnitPriceScaled: 2 * PRICE_SCALE,
    costBasisNativeMinor: minor,
    costBasisBaseMinor: minor,
    marketPriceScaled: 2.5 * PRICE_SCALE,
    marketValueMinor: minor,
    marketValueNativeMinor: minor,
    marketValueBaseMinor: minor,
    unrealizedPnlNativeMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0.12,
    weightBps: 5000,
    quoteAsOf: '2026-12-16',
    quoteSource: 'yahoo',
    quoteStale: false,
    fxMissing: false
  } as unknown as ComputedPosition
}

describe('Round 5 Batch 4 & Batch 5 Desktop UI', () => {
  beforeEach(() => {
    setRendererLocale('zh-CN')
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
    setStoreForSsr({
      positions: [makePos('270042', 'CN_OTC_FUND', 50_000_00), makePos('NVDA', 'US', PRIVACY_CANARY_MINOR)],
      security: { ...originalStoreInitial.security, privacyBlur: false, isLocked: false }
    })
  })

  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState(originalStoreInitial, true)
  })

  it('1. MarketHomeView displays 4-category index directory & Pro P1 overnight session badge + honest degradation note', () => {
    const overnight: OvernightQuotesBundle = {
      quotes: [
        {
          symbol: 'QQQ',
          currency: 'USD',
          sessionState: 'POST',
          regularMarketPrice: 520.5,
          previousClose: 515.0,
          preMarketPrice: null,
          postMarketPrice: 522.1,
          overnightPrice: null,
          activeReferencePrice: 522.1,
          activeChangeBps: 138,
          degradedFromOvernight: true,
          degradedReasonZh: '夜盘不可用',
          degradedReasonEn: 'Overnight unavailable',
          observedAt: '2026-12-16T22:00:00Z',
          credibility: {
            dataQuality: 'DELAYED',
            source: 'yahoo',
            observedAt: '2026-12-16T22:00:00Z',
            fetchedAt: '2026-12-16T22:01:00Z'
          }
        }
      ],
      qdiiOvernightReferenceBps: 138,
      fetchedAt: '2026-12-16T22:01:00Z',
      credibility: {
        dataQuality: 'DELAYED',
        source: 'yahoo',
        observedAt: '2026-12-16T22:00:00Z',
        fetchedAt: '2026-12-16T22:01:00Z'
      }
    }

    const html = renderWithI18n(
      createElement(MarketHomeView, {
        viewScope: 'net_worth',
        groupScopeKey: 'all',
        displayCurrency: 'CNY',
        initialDirectoryExpanded: true,
        initialOvernightBundle: overnight
      })
    )
    expect(html).toContain('data-testid="market-overnight-session-badge"')
    expect(html).toContain('data-testid="market-overnight-degraded-note"')
    expect(html).toContain('data-testid="market-index-dir-us_broad"')
    expect(html).toContain('data-testid="market-index-dir-us_sectors"')
    expect(html).toContain('data-testid="market-index-dir-index_futures"')
    expect(html).toContain('data-testid="market-index-dir-global"')

    const bannerHtml = renderWithI18n(
      createElement(QdiiReferenceBanner, {
        estimates: [],
        deviations: [],
        enabled: true,
        privacyBlur: false,
        onToggleEnabled: () => undefined,
        currency: 'CNY',
        overnightQuotes: overnight
      })
    )
    expect(bannerHtml).toContain('data-testid="qdii-overnight-session-badge"')
    expect(bannerHtml).toContain('data-testid="qdii-overnight-degraded-note"')
  })

  it('2. SquarifiedHeatmapPanel supports Hot US fallback notice & Pro P10 My Holdings look-through with Privacy Canary 0-leak', () => {
    const hotHtml = renderWithI18n(createElement(SquarifiedHeatmapPanel, { initialMode: 'hot_us' }))
    expect(hotHtml).toContain('data-testid="squarified-heatmap-panel"')
    expect(hotHtml).toContain('data-testid="heatmap-equal-weight-notice"')
    expect(hotHtml).toContain('data-testid="heatmap-tile-NVDA"')

    const myHoldingsHtml = renderWithI18n(
      createElement(SquarifiedHeatmapPanel, {
        initialMode: 'my_holdings',
        privacyBlurOverride: true
      })
    )
    expect(myHoldingsHtml).toContain('data-testid="heatmap-my-holdings-grid"')
    expect(myHoldingsHtml).toContain('data-testid="heatmap-holding-tile-NVDA"')
    expect(myHoldingsHtml).toContain('data-testid="heatmap-holding-tile-AAPL"')
    expect(myHoldingsHtml).not.toContain(PRIVACY_CANARY)
    expect(myHoldingsHtml).not.toContain('8,362,517')
  })

  it('3. XndxMonthlyMatrixPanel displays Total Return vs Price Return badge, sticky frozen columns, blank gaps, and 6-row stats', () => {
    const bundle: XndxMatrixBundle = {
      primarySymbol: '^XNDX',
      primary: {
        symbol: '^XNDX',
        methodology: 'TOTAL_RETURN',
        matrix: {
          years: [
            {
              year: 2026,
              months: [210, -140, 350, null, 410, 120, null, null, null, null, null, null],
              annualReturnBps: 980,
              isYtdInProgress: true,
              completedMonthsCount: 5,
              bestMonthIdx: 4,
              bestMonthBps: 410,
              worstMonthIdx: 1,
              worstMonthBps: -140
            },
            {
              year: 2025,
              months: [180, 220, -110, 340, 290, 150, 190, -80, 210, 140, 310, 90],
              annualReturnBps: 2140,
              isYtdInProgress: false,
              completedMonthsCount: 12,
              bestMonthIdx: 3,
              bestMonthBps: 340,
              worstMonthIdx: 2,
              worstMonthBps: -110
            }
          ],
          avgByMonthBps: [],
          medianByMonthBps: [],
          bestByMonthBps: [],
          worstByMonthBps: [],
          winRateByMonthPct: [],
          bestYear: null,
          worstYear: null,
          medianAnnualReturnBps: 2140,
          completedYearsCount: 1,
          inProgressYearMonth: '2026-12',
          dataQuality: 'CONFIRMED',
          totalMonthsWithData: 17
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

    const html = renderWithI18n(createElement(XndxMonthlyMatrixPanel, { initialBundle: bundle }))
    expect(html).toContain('data-testid="xndx-methodology-badge"')
    expect(html).toContain('全收益指数')
    expect(html).toContain('data-sticky="left"')
    expect(html).toContain('data-testid="xndx-row-2026"')
    expect(html).toContain('data-ytd="true"')
    expect(html).toContain('data-testid="xndx-stats-table"')
  })

  it('4. HotConceptsPanel, DisclosuresDirectoryPanel, PredictionMarketsPanel, FearGreedTrendPanel, and SocialSentimentPanel render complete Batch 4 features', () => {
    const conceptsHtml = renderWithI18n(
      createElement(HotConceptsPanel, {
        liveChangeBpsBySymbol: { NVDA: 280, AAPL: 95 },
        watchedSymbols: ['NVDA']
      })
    )
    expect(conceptsHtml).toContain('data-testid="hot-concepts-panel"')
    expect(conceptsHtml).toContain('data-testid="concept-constituent-NVDA"')

    const disc13f = renderWithI18n(createElement(DisclosuresDirectoryPanel, { initialTab: '13f' }))
    expect(disc13f).toContain('data-testid="disclosures-13f-kpis"')
    expect(disc13f).toContain('持股数变动 %')
    expect(disc13f).toContain('组合权重变动 (ppt)')

    const discForm4 = renderWithI18n(createElement(DisclosuresDirectoryPanel, { initialTab: 'form4' }))
    expect(discForm4).toContain('data-testid="disclosures-form4-pane"')

    const discPtr = renderWithI18n(createElement(DisclosuresDirectoryPanel, { initialTab: 'ptr' }))
    expect(discPtr).toContain('data-testid="disclosures-ptr-import-toggle"')

    const predEvent = {
      id: 'evt-fed-cut',
      question: 'Will the Fed cut rates in March?',
      category: 'us_economy' as const,
      deadlineBeijing: '2027-03-19 02:00 (UTC+8)',
      outcomes: [
        { tokenId: 'tok-yes', label: 'Yes', probabilityBps: 6250, change24hBps: 320 },
        { tokenId: 'tok-no', label: 'No', probabilityBps: 3750, change24hBps: -320 }
      ],
      volume24hUsd: 2_500_000,
      marketUrl: 'https://polymarket.com/event/fed-cut',
      isBookmarked: true
    }
    const predHtml = renderWithI18n(
      createElement(PredictionMarketsPanel, {
        initialEvents: [predEvent],
        initialDetailEvent: predEvent,
        initialDetailSeries: [
          {
            tokenId: 'tok-yes',
            label: 'Yes',
            points: [
              { timestampUnix: 1700000000, probabilityBps: 5800 },
              { timestampUnix: 1700086400, probabilityBps: 6250 }
            ]
          }
        ]
      })
    )
    expect(predHtml).toContain('data-testid="prediction-card-evt-fed-cut"')
    expect(predHtml).toContain('data-testid="prediction-detail-modal"')
    expect(predHtml).toContain('data-testid="prediction-detail-svg-chart"')
    expect(predHtml).toContain('data-testid="prediction-outcome-check-0"')

    const fgData: FearGreedTrendResult = {
      currentScore: 68,
      currentZone: 'greed',
      oneDayAgoScore: 64,
      oneWeekAgoScore: 55,
      oneMonthAgoScore: 49,
      oneYearAgoScore: 71,
      points: [
        { date: '2026-01-01', score: 45, zone: 'neutral', ratingLabel: 'Neutral' },
        { date: '2026-12-16', score: 68, zone: 'greed', ratingLabel: 'Greed' }
      ],
      sourceKind: 'cnn_historical',
      fetchedAt: '2026-12-16',
      credibility: {
        dataQuality: 'CONFIRMED',
        source: 'cnn',
        observedAt: '2026-12-16',
        fetchedAt: '2026-12-16'
      }
    }
    expect(renderWithI18n(createElement(FearGreedTrendPanel, { initialTab: 'current', initialTrend: fgData }))).toContain('data-testid="fg-current-gauge"')
    expect(renderWithI18n(createElement(FearGreedTrendPanel, { initialTab: 'trend', initialTrend: fgData }))).toContain('data-testid="fg-1y-trend-chart"')

    const socialHtml = renderWithI18n(
      createElement(SocialSentimentPanel, {
        initialLeaderboardExpanded: true,
        initialKeyModalOpen: true,
        initialKeyStatus: { xConfigured: true, redditConfigured: false, storageKind: 'os_safe_storage' },
        initialSnapshot: {
          fetchedAt: '2026-12-16',
          dedupeMethod: 'canonical_post_id_and_ticker_author_window',
          channels: [
            { channel: 'reddit', labelZh: 'Reddit', labelEn: 'Reddit', status: 'AVAILABLE', sampleSize: 420, coveredStockCount: 38 },
            { channel: 'x', labelZh: 'X', labelEn: 'X', status: 'KEY_REQUIRED', sampleSize: 0, coveredStockCount: 0 }
          ],
          bullishTop15: [{ symbol: 'NVDA', companyName: 'NVIDIA Corporation', mentionCount: 150, sampleSize: 150, bullishRatioBps: 7800, bearishRatioBps: 1200, netSentimentBps: 6600 }],
          bearishTop15: [{ symbol: 'INTC', companyName: 'Intel Corporation', mentionCount: 60, sampleSize: 60, bullishRatioBps: 1800, bearishRatioBps: 7100, netSentimentBps: -5300 }],
          totalSampleSize: 420,
          totalCoveredStocks: 38
        }
      })
    )
    expect(socialHtml).toContain('data-testid="social-channel-reddit"')
    expect(socialHtml).toContain('data-testid="social-channel-x"')
    expect(socialHtml).toContain('data-testid="social-bullish-top15"')
    expect(socialHtml).toContain('data-testid="social-bearish-top15"')
    expect(socialHtml).toContain('data-testid="social-key-config-modal"')
    expect(socialHtml).toContain('已安全配置')
  })

  it('5. Batch 5 Pro Panels (Auto-SIP, Risk Backtest, Calibration >=10 gate, Pro Alerts/Brief) render cleanly with Privacy Canary 0-leak', () => {
    const sipHtml = renderWithI18n(
      createElement(RecurringSipManagerPanel, {
        privacyBlurOverride: true,
        initialPlans: [
          {
            id: 'sip-1',
            assetId: 'asset-270042',
            accountId: 'acc-1',
            amountMinor: PRIVACY_CANARY_MINOR,
            currency: 'CNY',
            frequency: 'DAILY_TRADING_DAY',
            dayOfPeriod: 1,
            nextRunDate: '2026-12-17',
            active: true,
            autoPostOnNav: true,
            lastSettledNavDate: '2026-12-16',
            planHistory: [],
            note: null,
            createdAt: '2026-01-01',
            updatedAt: '2026-12-16'
          }
        ]
      })
    )
    expect(sipHtml).toContain('data-testid="sip-plan-row-sip-1"')
    expect(sipHtml).toContain('data-testid="sip-quota-warn-sip-1"')
    expect(sipHtml).not.toContain(PRIVACY_CANARY)

    const riskHtml = renderWithI18n(
      createElement(PortfolioRiskBacktestPanel, {
        initialMode: 'current_weights_simulation',
        initialResult: {
          mode: 'current_weights_simulation',
          isHypotheticalSimulation: true,
          series: [
            { date: '2026-01-01', portfolioIndex: 100, benchmarkIndex: 100 },
            { date: '2026-12-16', portfolioIndex: 124.5, benchmarkIndex: 118.2 }
          ],
          portfolioMetrics: {
            totalReturnBps: 2450,
            annualizedReturnBps: 2450,
            annualizedVolatilityBps: 1620,
            maxDrawdown: { depthBps: -890, peakDate: '2026-03-10', troughDate: '2026-04-12' },
            sharpeRatio: 1.38
          },
          trackingErrorBps: 420,
          informationRatio: 1.15
        }
      })
    )
    expect(riskHtml).toContain('data-testid="risk-backtest-sim-disclaimer"')
    expect(riskHtml).toContain('data-testid="risk-backtest-svg"')
    expect(riskHtml).toContain('data-testid="risk-metric-cagr"')
    expect(riskHtml).toContain('data-testid="risk-metric-sharpe"')

    const calibDiagnostics: CalibrationDiagnosticsResult[] = [
      {
        fundCode: '270042',
        shareClass: 'A',
        calibrationEnabledByUser: false,
        persistedCalibration: null,
        evaluation: {
          fundCode: '270042',
          shareClass: 'A',
          sampleCount: 6,
          minSamplesRequired: 10,
          eligibleForCalibration: false,
          maeBps: 32,
          signedBiasBps: 12
        } as unknown as CalibrationDiagnosticsResult['evaluation'],
        recentSnapshots: []
      },
      {
        fundCode: '050025',
        shareClass: 'A',
        calibrationEnabledByUser: true,
        persistedCalibration: null,
        evaluation: {
          fundCode: '050025',
          shareClass: 'A',
          sampleCount: 14,
          minSamplesRequired: 10,
          eligibleForCalibration: true,
          maeBps: 18,
          signedBiasBps: -5
        } as unknown as CalibrationDiagnosticsResult['evaluation'],
        recentSnapshots: []
      }
    ]
    const calibHtml = renderWithI18n(
      createElement(ValuationCalibrationPanel, {
        initialDiagnostics: calibDiagnostics,
        defaultAccordionOpen: true
      })
    )
    expect(calibHtml).toContain('data-testid="calibration-fund-card-270042"')
    expect(calibHtml).toMatch(/data-testid="calibration-toggle-270042"[^>]*disabled/)
    expect(calibHtml).toContain('data-testid="calibration-fund-card-050025"')

    const briefHtml = renderWithI18n(
      createElement(ProAlertsAndBriefPanels, {
        initialTab: 'brief',
        privacyBlurOverride: true,
        initialBriefs: [
          {
            id: 'br-1',
            briefDate: '2026-12-16',
            locale: 'zh-CN',
            headlineZh: `Canary ${PRIVACY_CANARY} leaked if unmasked`,
            headlineEn: `Canary ${PRIVACY_CANARY} leaked if unmasked`,
            sections: [
              {
                id: 'sec-1',
                titleZh: '收益',
                titleEn: 'P&L',
                summaryZh: `Amount ${PRIVACY_CANARY}`,
                summaryEn: `Amount ${PRIVACY_CANARY}`,
                dataQuality: 'CONFIRMED'
              }
            ],
            credibility: {
              dataQuality: 'CONFIRMED',
              source: 'gildstep',
              observedAt: '2026-12-16T00:30:00Z',
              fetchedAt: '2026-12-16T00:30:00Z'
            },
            generatedAt: '2026-12-16T00:30:00Z'
          }
        ]
      })
    )
    expect(briefHtml).toContain('data-testid="daily-brief-card-2026-12-16"')
    expect(briefHtml).toContain('data-testid="daily-brief-privacy-note"')
    expect(briefHtml).not.toContain(PRIVACY_CANARY)
    expect(briefHtml).not.toContain('8,362,517')
  })

  it('6. Strict English locale renders ZERO Han characters across all Batch 4 & Batch 5 views and panels', () => {
    setRendererLocale('en')
    const combinedEn = [
      renderWithI18n(createElement(SquarifiedHeatmapPanel, { initialMode: 'hot_us' })),
      renderWithI18n(createElement(XndxMonthlyMatrixPanel)),
      renderWithI18n(createElement(HotConceptsPanel)),
      renderWithI18n(createElement(DisclosuresDirectoryPanel, { initialTab: '13f' })),
      renderWithI18n(createElement(PredictionMarketsPanel)),
      renderWithI18n(createElement(FearGreedTrendPanel)),
      renderWithI18n(createElement(SocialSentimentPanel)),
      renderWithI18n(createElement(RecurringSipManagerPanel)),
      renderWithI18n(createElement(PortfolioRiskBacktestPanel)),
      renderWithI18n(createElement(ValuationCalibrationPanel, { defaultAccordionOpen: true })),
      renderWithI18n(createElement(ProAlertsAndBriefPanels, { initialTab: 'brief' })),
      renderWithI18n(createElement(FundDetailPanel, { fundCode: '270042' })),
      renderWithI18n(
        createElement(PlanView, {
          viewScope: 'net_worth',
          groupScopeKey: 'all',
          displayCurrency: 'USD',
          initialTab: 'auto_sip'
        })
      ),
      renderWithI18n(
        createElement(MoreToolsHubView, {
          viewScope: 'net_worth',
          groupScopeKey: 'all',
          displayCurrency: 'USD',
          initialPanel: 'calibration'
        })
      )
    ].join('\n')

    expect(/[\u4E00-\u9FFF]/.test(combinedEn)).toBe(false)
  })
})
