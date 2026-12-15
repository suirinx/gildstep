import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  BenchmarkPulseItem,
  DecisionSignalRecord,
  InstrumentDossierData
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { INITIAL_SECURITY_STATUS, useAppStore } from '../../src/renderer/stores/useAppStore'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { TodayFocusPanel } from '../../src/renderer/components/overview/TodayFocusPanel'

function makeSignal(
  overrides: Partial<DecisionSignalRecord> &
    Pick<DecisionSignalRecord, 'id' | 'strategyLens' | 'finalAction' | 'adjustedScore'>
): DecisionSignalRecord {
  const entryDate = overrides.entryDate ?? '2026-12-12'
  const pending = (horizon: '3d' | '7d' | '30d' | '60d', targetDate: string) => ({
    horizon,
    targetDate,
    observedDate: null,
    observedPriceScaled: null,
    returnBps: null,
    verdict: 'pending' as const,
    evaluatedAt: null
  })
  return {
    reportId: 'rep-1',
    assetId: null,
    symbol: 'AAPL',
    name: 'Apple Inc.',
    market: 'US',
    currency: 'USD',
    priceUnit: 'share',
    rawScore: overrides.adjustedScore,
    rawAction: overrides.finalAction,
    guardrailApplied: false,
    guardrailReason: null,
    confidence: 'high',
    thesis: 'Durable cashflow and services moat',
    invalidationCondition: 'Gross margin drops below 40%',
    status: 'active',
    statusReason: null,
    supersededBySignalId: null,
    entryDate,
    entryPriceScaled: toScaledPrice(180),
    targetPriceScaled: toScaledPrice(210),
    stopLossPriceScaled: toScaledPrice(160),
    expiresAtDate: '2027-01-11',
    outcomes: {
      '3d': pending('3d', '2026-12-15'),
      '7d': pending('7d', '2026-12-19'),
      '30d': pending('30d', '2027-01-11'),
      '60d': pending('60d', '2027-02-10')
    },
    createdAt: '2026-12-12T08:00:00.000Z',
    updatedAt: '2026-12-12T08:00:00.000Z',
    ...overrides
  }
}

const originalStoreInitial = { ...useAppStore.getInitialState() }

describe('v0.10 UI Smoke & Privacy Blur Assertions', () => {
  afterEach(() => {
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    useAppStore.setState({
      security: INITIAL_SECURITY_STATUS,
      benchmarkPulse: [],
      decisionSignals: [],
      assetReviewAssetId: null,
      assetReviewData: null,
      instrumentDossierRequest: null,
      instrumentDossierData: null
    })
  })
  it('TodayFocusPanel renders 6 global market pulse indices (including N225 & KOSPI) and masks signal text under Privacy Blur', () => {
    const pulse: BenchmarkPulseItem[] = [
      { id: '1', code: 'CSI300', name: 'CSI 300', symbol: '000300', market: 'CN_A', currency: 'CNY', priceUnit: 'share', latestDate: '2026-12-12', latestValueScaled: toScaledPrice(3920.45), prevDate: '2026-12-11', prevValueScaled: toScaledPrice(3900), changeBps: 52, source: 'eastmoney', isStale: false, pointCount: 20 },
      { id: '2', code: 'HSI', name: 'Hang Seng Index', symbol: '^HSI', market: 'HK', currency: 'HKD', priceUnit: 'share', latestDate: '2026-12-12', latestValueScaled: toScaledPrice(20150.12), prevDate: '2026-12-11', prevValueScaled: toScaledPrice(20300), changeBps: -74, source: 'yahoo', isStale: false, pointCount: 20 },
      { id: '3', code: 'SP500', name: 'S&P 500', symbol: '^GSPC', market: 'US', currency: 'USD', priceUnit: 'share', latestDate: '2026-12-12', latestValueScaled: toScaledPrice(6050.88), prevDate: '2026-12-11', prevValueScaled: toScaledPrice(6000), changeBps: 85, source: 'stooq', isStale: false, pointCount: 20 },
      { id: '4', code: 'NDX100', name: 'Nasdaq-100', symbol: '^NDX', market: 'US', currency: 'USD', priceUnit: 'share', latestDate: '2026-12-12', latestValueScaled: toScaledPrice(21400.25), prevDate: '2026-12-11', prevValueScaled: toScaledPrice(21200), changeBps: 94, source: 'stooq', isStale: false, pointCount: 20 },
      { id: '5', code: 'N225', name: 'Nikkei 225', symbol: '^N225', market: 'JP', currency: 'JPY', priceUnit: 'share', latestDate: '2026-12-12', latestValueScaled: toScaledPrice(39450.0), prevDate: '2026-12-11', prevValueScaled: toScaledPrice(39100), changeBps: 90, source: 'yahoo_v8', isStale: false, pointCount: 20 },
      { id: '6', code: 'KOSPI', name: 'KOSPI', symbol: '^KS11', market: 'KR', currency: 'KRW', priceUnit: 'share', latestDate: '2026-12-12', latestValueScaled: toScaledPrice(2495.5), prevDate: '2026-12-11', prevValueScaled: toScaledPrice(2510), changeBps: -58, source: 'yahoo_v8', isStale: true, pointCount: 20 }
    ]

    const secretThesis = 'SECRET-THESIS-AMOUNT-8362517'
    const sig = makeSignal({
      id: 'sig-ui',
      symbol: 'AAPL',
      strategyLens: 'quality_growth',
      finalAction: 'buy',
      adjustedScore: 81,
      thesis: secretThesis
    })

    const maskedSecurity = { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    Object.assign(useAppStore.getInitialState(), {
      benchmarkPulse: pulse,
      decisionSignals: [sig],
      security: maskedSecurity
    })
    useAppStore.setState({ benchmarkPulse: pulse, decisionSignals: [sig], security: maskedSecurity })

    const html = renderToStaticMarkup(React.createElement(TodayFocusPanel))
    expect(html).toContain('data-pulse-code="N225"')
    expect(html).toContain('data-pulse-code="KOSPI"')
    expect(html).toContain('39,450.00')
    expect(html).not.toContain(secretThesis)
    expect(html).not.toContain('8362517')
    expect(html).toContain('••••••')
  })

  it('AssetReviewDrawer renders 4-tab Dossier Workbench and masks position figures under Privacy Blur', () => {
    const dossierData: InstrumentDossierData = {
      symbol: '600519',
      name: '贵州茅台',
      market: 'CN_A',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      assetId: 'asset-mt',
      instrumentId: 'inst-mt',
      watchlistItem: null,
      positionSummary: {
        assetId: 'asset-mt',
        accountId: 'acc-1',
        accountName: 'SECRET-BROKER-ACC',
        quantityScaled: toScaledQty(100),
        avgCostUnitPriceScaled: toScaledPrice(1500),
        marketPriceScaled: toScaledPrice(1620),
        marketValueMinor: toMinorUnits(8362517, 'CNY'),
        marketValueBaseMinor: toMinorUnits(8362517, 'CNY'),
        costBasisMinor: toMinorUnits(150000, 'CNY'),
        totalNetPnlBaseMinor: toMinorUnits(12000, 'CNY'),
        returnRatio: 0.08,
        quoteAt: '2026-12-12T07:00:00.000Z',
        priceSource: 'eastmoney_push2',
        isManualOverride: false
      },
      assetReview: null,
      signals: [],
      reports: [],
      latestReportDiff: null,
      multiLensConsensus: {
        symbol: '600519',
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

    const maskedSecurity = { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    Object.assign(useAppStore.getInitialState(), {
      instrumentDossierRequest: { assetId: 'asset-mt', symbol: '600519' },
      instrumentDossierData: dossierData,
      security: maskedSecurity
    })
    useAppStore.setState({
      instrumentDossierRequest: { assetId: 'asset-mt', symbol: '600519' },
      instrumentDossierData: dossierData,
      security: maskedSecurity
    })

    const html = renderToStaticMarkup(React.createElement(AssetReviewDrawer))
    expect(html).toContain('data-testid="instrument-dossier-drawer"')
    expect(html).toContain('data-dossier-tab="overview"')
    expect(html).toContain('data-dossier-tab="review"')
    expect(html).toContain('data-dossier-tab="diff"')
    expect(html).toContain('data-dossier-tab="consensus"')
    expect(html).toContain('••••••')
    expect(html).not.toContain('8,362,517')
    expect(html).not.toContain('8362517')
    expect(html).not.toContain('12,000')
    expect(html).not.toContain('SECRET-BROKER-ACC')
  })
})
