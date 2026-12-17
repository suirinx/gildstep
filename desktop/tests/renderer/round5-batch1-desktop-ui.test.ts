import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'
import type { ComputedPosition } from '../../src/shared/types/domain'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  buildBatchOcrCommitPayload,
  classifyOcrSymbolInstrument
} from '../../src/renderer/components/wavec/BatchOcrReconcileModal'
import {
  computeRealDcaFromSeries,
  DcaBacktestPanel
} from '../../src/renderer/components/wavec/DcaBacktestPanel'
import {
  isCalendarEventVerifiedForExport,
  MarketCalendarRelatedPanel
} from '../../src/renderer/components/wavec/MarketCalendarRelatedPanel'
import {
  QdiiQuotaBoardPanel,
  type QdiiQuotaItem
} from '../../src/renderer/components/wavec/QdiiQuotaBoardPanel'
import {
  QdiiReferenceBanner
} from '../../src/renderer/components/wavec/QdiiReferenceBanner'
import { buildPortfolioQdiiEstimates } from '../../src/renderer/views/HoldingsView'
import { ReturnsView } from '../../src/renderer/views/ReturnsView'
import { useAppStore } from '../../src/renderer/stores/useAppStore'

const HAN_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/
const originalStoreInitial = { ...useAppStore.getInitialState() }

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial)
  setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
})

function makeFundPosition(opts: {
  assetId: string
  accountId: string
  symbol: string
  name: string
  currency: 'CNY' | 'USD'
  valueBaseMinor: number
  costBaseMinor: number
  navScaled: number
  missingFx?: boolean
}): ComputedPosition {
  return {
    assetId: opts.assetId,
    accountId: opts.accountId,
    effectiveGroupId: 'grp-default-invest',
    includeInInvestment: true,
    asset: {
      id: opts.assetId,
      symbol: opts.symbol,
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: opts.name,
      currency: opts.currency,
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: QTY_SCALE,
      minTradeMinor: 0,
      allowFractional: true,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: opts.accountId,
      groupId: 'grp-default-invest',
      archived: false,
      metadataJson: null
    },
    quantityScaled: 1000 * QTY_SCALE,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: opts.navScaled,
    costBasisMinor: opts.costBaseMinor,
    costBasisBaseMinor: opts.costBaseMinor,
    marketPriceScaled: opts.navScaled,
    priceSource: 'official_nav',
    priceUnit: 'share',
    quoteAt: '2026-12-16T15:00:00Z',
    navDate: '2026-12-16',
    isManualOverride: false,
    marketValueMinor: opts.valueBaseMinor,
    marketValueBaseMinor: opts.valueBaseMinor,
    fxRateToBaseMicros: 1_000_000,
    missingPrice: false,
    missingFx: opts.missingFx ?? false,
    pricePnlBaseMinor: opts.valueBaseMinor - opts.costBaseMinor,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: opts.valueBaseMinor - opts.costBaseMinor,
    totalNetPnlBaseMinor: opts.valueBaseMinor - opts.costBaseMinor,
    returnRatio: (opts.valueBaseMinor - opts.costBaseMinor) / Math.max(1, opts.costBaseMinor)
  }
}

describe('Round 5 Batch 1 — Desktop UI P0 Truthfulness (P0-01/03/04/05/06)', () => {
  it('1. P0-01: aggregates multi-account QDII shares, computes real basket+FX valuation, and flags missing FX/quotes honestly', () => {
    const posA = makeFundPosition({
      assetId: 'ast-1',
      accountId: 'acc-1',
      symbol: '006479',
      name: 'GF Nasdaq-100 Feeder C',
      currency: 'CNY',
      valueBaseMinor: 6_000_000,
      costBaseMinor: 5_000_000,
      navScaled: Math.round(3.1 * PRICE_SCALE)
    })
    const posB = makeFundPosition({
      assetId: 'ast-2',
      accountId: 'acc-2',
      symbol: '006479',
      name: 'GF Nasdaq-100 Feeder C',
      currency: 'CNY',
      valueBaseMinor: 4_000_000,
      costBaseMinor: 3_500_000,
      navScaled: Math.round(3.1 * PRICE_SCALE)
    })
    const unknownFund = makeFundPosition({
      assetId: 'ast-3',
      accountId: 'acc-1',
      symbol: '999999',
      name: 'Undisclosed Fund',
      currency: 'CNY',
      valueBaseMinor: 1_000_000,
      costBaseMinor: 1_000_000,
      navScaled: Math.round(1.0 * PRICE_SCALE)
    })

    const estimates = buildPortfolioQdiiEstimates({
      positions: [posA, posB, unknownFund],
      fundDisclosures: [
        {
          fundSymbol: '006479',
          fundName: 'GF Nasdaq-100 Feeder C',
          disclosedAt: '2026-09-30',
          holdings: [
            { underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA Corp.', weightBps: 5000 },
            { underlyingSymbol: 'AAPL', underlyingName: 'Apple Inc.', weightBps: 5000 }
          ]
        }
      ],
      liveContext: {
        liveUsQuotesBySymbol: {
          NVDA: { price: 145, changeBps: 200, changePct: 2.0 },
          AAPL: { price: 235, changeBps: 100, changePct: 1.0 }
        },
        usdCnyChangeBps: 20,
        asOfBeijingTime: '22:10'
      },
      formatName: (s) => s
    })

    // 2 aggregated funds (006479 merged across acc-1 + acc-2, plus 999999)
    expect(estimates).toHaveLength(2)
    const gf = estimates.find((e) => e.fundCode === '006479')!
    expect(gf.aggregatedAccountCount).toBe(2)
    expect(gf.holdingValueMinor).toBe(10_000_000)
    expect(gf.coverageBps).toBe(10_000)
    // Equity avg = +150 bps, FX = +20 bps => (1.015 * 1.002 - 1) = +170.3 bps => 170 bps
    expect(gf.estimatedChangeBps).toBe(170)
    expect(gf.estimatedHoldingPnlMinor).toBe(170_000)
    expect(gf.dataQuality).toBe('REALTIME_ESTIMATE')

    const unk = estimates.find((e) => e.fundCode === '999999')!
    expect(unk.dataQuality).toBe('UNAVAILABLE')
    expect(unk.unavailableReason).toBe('MISSING_DISCLOSURE')

    // Missing FX -> refuses hardcoded 0 FX and marks UNAVAILABLE
    const noFxEstimates = buildPortfolioQdiiEstimates({
      positions: [posA],
      fundDisclosures: [],
      liveContext: {
        liveUsQuotesBySymbol: { NVDA: { price: 145, changeBps: 200, changePct: 2.0 } },
        usdCnyChangeBps: null,
        asOfBeijingTime: '22:10'
      },
      formatName: (s) => s
    })
    expect(noFxEstimates[0].dataQuality).toBe('UNAVAILABLE')
    expect(noFxEstimates[0].unavailableReason).toBe('MISSING_FX_RATE')

    // Banner enforces >=10 confirmed samples before allowing bias calibration
    setRendererLocale('en')
    const bannerEn = renderToStaticMarkup(
      React.createElement(QdiiReferenceBanner, {
        estimates: [gf, unk],
        deviations: [
          {
            fundCode: '006479',
            tradeDate: '2026-12-15',
            session: 'intraday',
            estimatedChangeBps: 120,
            officialChangeBps: 100
          }
        ],
        enabled: true,
        privacyBlur: false,
        onToggleEnabled: () => {},
        currency: 'CNY'
      })
    )
    expect(bannerEn).toContain('Insufficient confirmed samples (1/10)')
    expect(bannerEn).toContain('data-testid="qdii-aggregated-006479"')
    expect(bannerEn).toContain('data-testid="qdii-unavailable-reason-999999"')
    expect(bannerEn).not.toMatch(HAN_RE)
  })

  it('2. P0-05: QdiiQuotaBoardPanel never marks whole board Live from 1 probe and never fakes Unlimited for unverified limits', () => {
    const items: QdiiQuotaItem[] = [
      {
        fundCode: '006479',
        fundName: 'GF Nasdaq-100 Feeder C',
        fundNameZh: '广发纳指100联接C',
        fundNameEn: 'GF Nasdaq-100 Feeder C',
        category: 'nasdaq100',
        status: 'open',
        dailyLimitMinor: null,
        limitVerified: false,
        currency: 'CNY',
        ytdReturnBps: 2100,
        oneYearReturnBps: 2900,
        limitChangedNoticeKey: null,
        updatedDate: '2026-12-17',
        verifiedAt: '2026-12-17T02:00:00Z',
        sourceQuality: 'PARTIAL',
        isLive: true
      },
      {
        fundCode: '161125',
        fundName: 'E Fund S&P 500',
        fundNameZh: '易方达标普500',
        fundNameEn: 'E Fund S&P 500',
        category: 'sp500',
        status: 'unknown',
        dailyLimitMinor: null,
        limitVerified: false,
        currency: 'CNY',
        ytdReturnBps: null,
        oneYearReturnBps: null,
        limitChangedNoticeKey: null,
        updatedDate: '2026-12-16',
        verifiedAt: null,
        sourceQuality: 'CACHED',
        isLive: false
      }
    ]

    setRendererLocale('zh-CN')
    const zhHtml = renderToStaticMarkup(
      React.createElement(QdiiQuotaBoardPanel, {
        items,
        heldFundCodes: ['006479'],
        alertFundCodes: [],
        loading: false,
        privacyBlur: false,
        onRefresh: () => {},
        onToggleQuotaAlert: () => {}
      })
    )
    expect(zhHtml).toContain('data-state="partial_live"')
    expect(zhHtml).toContain('部分实时核验 (1/2)')
    expect(zhHtml).toContain('可申购 · 限额待核实')
    expect(zhHtml).toContain('暂无最新数据')
    expect(zhHtml).not.toContain('不限购')

    setRendererLocale('en')
    const enHtml = renderToStaticMarkup(
      React.createElement(QdiiQuotaBoardPanel, {
        items,
        heldFundCodes: ['006479'],
        alertFundCodes: [],
        loading: false,
        privacyBlur: false,
        onRefresh: () => {},
        onToggleQuotaAlert: () => {}
      })
    )
    expect(enHtml).toContain('Partial Live (1/2)')
    expect(enHtml).toContain('Open · Limit Unverified')
    expect(enHtml).toContain('No Latest Data')
    expect(enHtml).not.toMatch(HAN_RE)
  })

  it('3. P0-03 & P0-04: purges synthetic DCA sin/cos & calendar today+N, disables unverified ICS export, supports DAILY_TRADING_DAY', () => {
    const dcaSource = readFileSync(
      resolve(__dirname, '../../src/renderer/components/wavec/DcaBacktestPanel.tsx'),
      'utf8'
    )
    expect(dcaSource).not.toContain('Math.sin')
    expect(dcaSource).not.toContain('Math.cos')
    expect(dcaSource).not.toContain('annualDrift')

    const returnsSource = readFileSync(
      resolve(__dirname, '../../src/renderer/views/ReturnsView.tsx'),
      'utf8'
    )
    expect(returnsSource).not.toContain('addDays(5)')
    expect(returnsSource).not.toContain("id: 'cal-fomc'")

    // Real daily trading day DCA math + missing FX rejection
    const dailyOk = computeRealDcaFromSeries(
      {
        ok: true,
        symbol: '000300.SS',
        benchmarkCurrency: 'CNY',
        baseCurrency: 'CNY',
        source: 'yahoo_v8',
        dataQuality: 'CONFIRMED',
        bars: [
          { date: '2025-01-02', close: 100 },
          { date: '2025-01-03', close: 105 },
          { date: '2025-01-06', close: 110 }
        ]
      },
      'daily_trading_day',
      0,
      10_000
    )
    expect(dailyOk.ok).toBe(true)
    expect(dailyOk.installmentCount).toBe(3)
    expect(dailyOk.totalInvestedMinor).toBe(30_000)
    expect(dailyOk.endingValueMinor).toBeGreaterThan(30_000)

    const crossCurrencyNoFx = computeRealDcaFromSeries(
      {
        ok: true,
        symbol: '^NDX',
        benchmarkCurrency: 'USD',
        baseCurrency: 'CNY',
        source: 'yahoo_v8',
        dataQuality: 'CONFIRMED',
        bars: [
          { date: '2025-01-02', close: 20000 },
          { date: '2025-01-03', close: 20200 }
        ],
        fxBars: []
      },
      'monthly',
      100_000,
      10_000
    )
    expect(crossCurrencyNoFx.ok).toBe(false)
    expect(crossCurrencyNoFx.missingFxPair).toBe('USD/CNY')

    // DcaBacktestPanel without real series renders honest Unavailable + Retry button (NEVER fake curve!)
    setRendererLocale('zh-CN')
    const dcaOfflineHtml = renderToStaticMarkup(
      React.createElement(DcaBacktestPanel, {
        privacyBlur: false,
        baseCurrency: 'CNY'
      })
    )
    expect(dcaOfflineHtml).toContain('data-testid="dca-freq-daily_trading_day"')
    expect(dcaOfflineHtml).toContain('data-testid="dca-unavailable-state"')
    expect(dcaOfflineHtml).toContain('data-testid="dca-retry-btn"')
    expect(dcaOfflineHtml).not.toContain('data-testid="dca-curve-svg"')

    // Calendar disables ICS export when only unverified events exist and shows unavailable + retry when offline
    expect(
      isCalendarEventVerifiedForExport({
        id: 'ev-u',
        title: 'Estimated Earnings',
        date: '2026-12-20',
        kind: 'earnings',
        verified: false,
        dataQuality: 'PARTIAL'
      })
    ).toBe(false)

    const calUnverifiedHtml = renderToStaticMarkup(
      React.createElement(MarketCalendarRelatedPanel, {
        events: [
          {
            id: 'ev-u',
            title: 'Estimated Earnings',
            date: '2026-12-20',
            kind: 'earnings',
            verified: false,
            dataQuality: 'PARTIAL'
          }
        ],
        directSymbols: [],
        fundDisclosures: []
      })
    )
    expect(calUnverifiedHtml).toContain('data-testid="calendar-unverified-badge-ev-u"')
    expect(calUnverifiedHtml).toContain('data-testid="calendar-export-ics-btn" disabled=""')

    const calOfflineHtml = renderToStaticMarkup(
      React.createElement(MarketCalendarRelatedPanel, {
        events: [],
        directSymbols: [],
        fundDisclosures: [],
        dataQuality: 'UNAVAILABLE',
        unavailableReason: 'OFFLINE',
        onRetry: () => {}
      })
    )
    expect(calOfflineHtml).toContain('data-testid="calendar-unavailable-state"')
    expect(calOfflineHtml).toContain('data-testid="calendar-retry-btn"')

    // ReturnsView renders cleanly with zero synthetic calendar events
    const returnsHtml = renderToStaticMarkup(
      React.createElement(ReturnsView, {
        viewScope: 'investment',
        groupScopeKey: 'all',
        displayCurrency: 'CNY'
      })
    )
    expect(returnsHtml).toContain('data-testid="returns-view"')
  })

  it('4. P0-06: filters out unchanged OCR rows, produces deterministic idempotency keys, and accurately classifies CN stocks/ETFs/OTC funds', () => {
    const payload = buildBatchOcrCommitPayload('acc-1', [
      {
        row: { id: 'r1', symbol: 'AAPL', name: 'Apple Inc.', selected: true },
        safeQty: 10,
        safeCost: 220,
        existing: { accountId: 'acc-1', symbol: 'AAPL', quantity: 10 },
        action: 'unchanged'
      },
      {
        row: { id: 'r2', symbol: '006479', name: 'GF Nasdaq-100', selected: true },
        safeQty: 500,
        safeCost: 3.1,
        existing: undefined,
        action: 'new_holding'
      },
      {
        row: { id: 'r3', symbol: '513100', name: 'Nasdaq ETF', selected: true },
        safeQty: 1000,
        safeCost: 1.52,
        existing: { accountId: 'acc-1', symbol: '513100', quantity: 800 },
        action: 'calibrate_shares'
      }
    ])

    expect(payload).not.toBeNull()
    // Unchanged row AAPL MUST be excluded!
    expect(payload!.rows.map((r) => r.symbol)).toEqual(['006479', '513100'])
    expect(payload!.rows.every((r) => r.action !== 'unchanged')).toBe(true)

    // Deterministic batch idempotency key prevents duplicate screenshot imports
    const payloadAgain = buildBatchOcrCommitPayload('acc-1', [
      {
        row: { id: 'r-other-1', symbol: '513100', name: 'Nasdaq ETF', selected: true },
        safeQty: 1000,
        safeCost: 1.52,
        existing: { accountId: 'acc-1', symbol: '513100', quantity: 800 },
        action: 'calibrate_shares'
      },
      {
        row: { id: 'r-other-2', symbol: '006479', name: 'GF Nasdaq-100', selected: true },
        safeQty: 500,
        safeCost: 3.1,
        existing: undefined,
        action: 'new_holding'
      }
    ])
    expect(payloadAgain!.batchIdempotencyKey).toBe(payload!.batchIdempotencyKey)

    // Accurate 6-digit CN classification: OTC fund vs ETF vs A-share (incl. BSE 920xxx) vs HK vs US
    expect(classifyOcrSymbolInstrument('006479')).toMatchObject({
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      allowFractional: true
    })
    expect(classifyOcrSymbolInstrument('000055')).toMatchObject({
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'USD'
    })
    expect(classifyOcrSymbolInstrument('270042')).toMatchObject({
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY'
    })
    expect(classifyOcrSymbolInstrument('006478')).toMatchObject({
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY'
    })
    expect(classifyOcrSymbolInstrument('161125')).toMatchObject({
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund'
    })
    expect(classifyOcrSymbolInstrument('513100')).toMatchObject({
      market: 'CN_ETF',
      assetClass: 'etf',
      lotSizeUnits: 100
    })
    expect(classifyOcrSymbolInstrument('159941')).toMatchObject({
      market: 'CN_ETF',
      assetClass: 'etf'
    })
    expect(classifyOcrSymbolInstrument('600519')).toMatchObject({
      market: 'CN_A',
      assetClass: 'equity_cn'
    })
    expect(classifyOcrSymbolInstrument('920001')).toMatchObject({
      market: 'CN_A',
      assetClass: 'equity_cn'
    })
    expect(classifyOcrSymbolInstrument('00700')).toMatchObject({
      market: 'HK',
      assetClass: 'equity_hk',
      currency: 'HKD'
    })
    expect(classifyOcrSymbolInstrument('NVDA')).toMatchObject({
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD'
    })
  })
})
