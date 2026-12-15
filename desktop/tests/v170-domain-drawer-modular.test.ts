import fs from 'node:fs'
import path from 'node:path'
import React, { type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import * as DomainBarrel from '../src/shared/types/domain'
import * as DomainIndex from '../src/shared/types/domain/index'
import * as DomainCore from '../src/shared/types/domain/core'
import * as DomainSecurity from '../src/shared/types/domain/security'
import * as DomainMarket from '../src/shared/types/domain/market'
import * as DomainPortfolio from '../src/shared/types/domain/portfolio'
import * as DomainBroker from '../src/shared/types/domain/broker'
import * as DomainQuant from '../src/shared/types/domain/quant'
import * as DomainAgent from '../src/shared/types/domain/agent'
import * as DomainWealth from '../src/shared/types/domain/wealth'
import * as DomainBrokerLive from '../src/shared/types/domain/brokerLive'
import * as DomainMobileSync from '../src/shared/types/domain/mobileSync'
import type {
  AssetReviewDrawerData,
  CapitalFlowSnapshot,
  ChipDistributionResult,
  FundamentalsSnapshotRecord,
  InstrumentDataQualityCard,
  InstrumentDossierData,
  InstrumentReportDiffSummary,
  InstrumentStrategiesAndPatternsResult,
  MultiLensDisagreementSummary,
  OhlcvWithIndicatorsResult,
  ResearchMemoryRecord,
  ResearchSessionDetail,
  ResearchSessionRecord,
  SymbolCatalystResponse,
  SymbolFollowUpResult
} from '../src/shared/types/domain'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../src/shared/engine/money'

const DESKTOP_ROOT = path.resolve(__dirname, '..')
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/

// Runtime loader helper keeps tsconfig.node.json (no DOM/JSX) clean while executing full React SSR in Vitest.
async function loadRendererModule<T = Record<string, unknown>>(relFromTests: string): Promise<T> {
  const modPath: string = relFromTests
  return (await import(modPath)) as T
}

interface RendererHarness {
  setLocale: (locale: 'zh-CN' | 'en') => void
  setPrivacyBlur: (blur: boolean) => void
  applyStoreState: (patch: Record<string, unknown>) => void
  reset: () => void
  symbolCatalystKey: (symbol: string, market: string) => string
  AssetReviewDrawer: ComponentType<Record<string, unknown>>
  drawerExports: Record<string, unknown>
  dossierHelpers: Record<string, unknown>
  DossierFundamentalsCatalystsPanel: ComponentType<Record<string, unknown>>
  DossierTechnicalPanel: ComponentType<Record<string, unknown>>
  DossierResearchChatPanel: ComponentType<Record<string, unknown>>
  DossierTransactionsPanel: ComponentType<Record<string, unknown>>
  DossierResearchOverviewCards: ComponentType<Record<string, unknown>>
  DossierDiffPanel: ComponentType<Record<string, unknown>>
  DossierConsensusPanel: ComponentType<Record<string, unknown>>
}

let cachedHarness: RendererHarness | null = null

async function getRendererHarness(): Promise<RendererHarness> {
  if (cachedHarness) return cachedHarness

  const i18nMod = await loadRendererModule<{
    setRendererLocale: (locale: 'zh-CN' | 'en') => void
  }>('../src/renderer/i18n')
  const storeMod = await loadRendererModule<{
    useAppStore: {
      getInitialState: () => Record<string, unknown>
      setState: (patch: Record<string, unknown>) => void
    }
    INITIAL_SECURITY_STATUS: Record<string, unknown>
    symbolCatalystKey: (symbol: string, market: string) => string
  }>('../src/renderer/stores/useAppStore')

  const drawerMod = await loadRendererModule<Record<string, unknown>>(
    '../src/renderer/components/modals/AssetReviewDrawer'
  )
  const helpersMod = await loadRendererModule<Record<string, unknown>>(
    '../src/renderer/components/dossier/dossierHelpers'
  )
  const fundCatMod = await loadRendererModule<{
    DossierFundamentalsCatalystsPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/DossierFundamentalsCatalystsPanel')
  const techMod = await loadRendererModule<{
    DossierTechnicalPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/DossierTechnicalPanel')
  const chatMod = await loadRendererModule<{
    DossierResearchChatPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/DossierResearchChatPanel')
  const txMod = await loadRendererModule<{
    DossierTransactionsPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/DossierTransactionsPanel')
  const diffConsMod = await loadRendererModule<{
    DossierResearchOverviewCards: ComponentType<Record<string, unknown>>
    DossierDiffPanel: ComponentType<Record<string, unknown>>
    DossierConsensusPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/DossierDiffConsensusPanel')

  const originalInitial = { ...storeMod.useAppStore.getInitialState() }

  const applyStoreState = (patch: Record<string, unknown>) => {
    Object.assign(storeMod.useAppStore.getInitialState(), patch)
    storeMod.useAppStore.setState(patch)
  }

  cachedHarness = {
    setLocale: (locale) => {
      applyStoreState({
        localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
      })
      i18nMod.setRendererLocale(locale)
    },
    setPrivacyBlur: (blur) => {
      applyStoreState({
        security: { ...storeMod.INITIAL_SECURITY_STATUS, privacyBlur: blur }
      })
    },
    applyStoreState,
    reset: () => {
      Object.assign(storeMod.useAppStore.getInitialState(), originalInitial)
      storeMod.useAppStore.setState(originalInitial)
      const localeState = originalInitial.localeState as { resolvedLocale: 'zh-CN' | 'en' }
      i18nMod.setRendererLocale(localeState.resolvedLocale)
    },
    symbolCatalystKey: storeMod.symbolCatalystKey,
    AssetReviewDrawer: drawerMod.AssetReviewDrawer as ComponentType<Record<string, unknown>>,
    drawerExports: drawerMod,
    dossierHelpers: helpersMod,
    DossierFundamentalsCatalystsPanel: fundCatMod.DossierFundamentalsCatalystsPanel,
    DossierTechnicalPanel: techMod.DossierTechnicalPanel,
    DossierResearchChatPanel: chatMod.DossierResearchChatPanel,
    DossierTransactionsPanel: txMod.DossierTransactionsPanel,
    DossierResearchOverviewCards: diffConsMod.DossierResearchOverviewCards,
    DossierDiffPanel: diffConsMod.DossierDiffPanel,
    DossierConsensusPanel: diffConsMod.DossierConsensusPanel
  }
  return cachedHarness
}

afterEach(() => {
  if (cachedHarness) {
    cachedHarness.reset()
  }
})

function countFileLines(relPath: string): number {
  const full = path.join(DESKTOP_ROOT, relPath)
  const content = fs.readFileSync(full, 'utf8')
  const trimmed = content.endsWith('\n') ? content.slice(0, -1) : content
  return trimmed.split(/\r?\n/).length
}

function makeSampleFundamentals(): FundamentalsSnapshotRecord {
  return {
    symbol: '600519',
    market: 'CN_A',
    name: 'Kweichow Moutai',
    currency: 'CNY',
    peTtm: 22.5,
    peDynamic: 20.8,
    pbRatio: 7.4,
    dividendYieldPct: 3.15,
    roePct: 31.2,
    totalMarketCap: 8_362_517,
    floatMarketCap: 8_362_517,
    valuationBand: 'fair',
    source: 'yahoo_finance',
    offlineFallback: false,
    fetchedAt: '2026-12-14T08:00:00Z',
    fallbackUsed: true,
    fallbackChainTried: ['eastmoney_cn', 'yahoo_finance'],
    degradedReason: null
  }
}

function makeSampleDataQuality(): InstrumentDataQualityCard {
  return {
    symbol: '600519',
    market: 'CN_A',
    identityKey: 'CN_A:600519',
    quoteStatus: 'fresh',
    quoteAsOf: '2026-12-14',
    ohlcvConfirmedCount: 180,
    ohlcvProvisionalExcluded: 1,
    ohlcvSplitJumpClean: true,
    ohlcvAdjMode: 'qfq',
    fundamentalsCoverage: '5/5',
    fundamentalsStatus: 'fresh',
    capitalFlowStatus: 'available',
    overallConfidence: 'high',
    warnings: [],
    generatedAt: '2026-12-14T08:00:00Z'
  }
}

function makeSampleCapitalFlow(): CapitalFlowSnapshot {
  return {
    symbol: '600519',
    market: 'CN_A',
    status: 'available',
    reason: null,
    asOfDate: '2026-12-14',
    mainNetInflow: 8362517,
    superLargeNetInflow: 4120000,
    largeNetInflow: 4242517,
    mainNetInflowPct: 6.45,
    source: 'eastmoney_push2',
    fetchedAt: '2026-12-14T08:00:00Z'
  }
}

function makeSampleCatalysts(status: SymbolCatalystResponse['status'] = 'ok'): SymbolCatalystResponse {
  return {
    symbol: '600519',
    market: 'CN_A',
    status,
    items:
      status === 'ok' || status === 'offline_cache'
        ? [
            {
              id: 'cat-1',
              title: 'Quarterly Dividend Filing Canary 8362517',
              publishedAt: '2026-12-14T07:00:00Z',
              source: 'eastmoney_notice',
              category: 'dividend',
              url: 'https://example.com/filing',
              summary: 'Summary mentioning private canary 8362517',
              sentimentHint: 'positive'
            }
          ]
        : [],
    sourcesTried: ['eastmoney_notice', 'sec_edgar'],
    degradedReason: status === 'source_failed' ? 'HTTP 503 timeout' : null,
    fetchedAt: '2026-12-14T08:05:00Z'
  }
}

function makeSampleStrategies(): InstrumentStrategiesAndPatternsResult {
  return {
    symbol: '600519',
    market: 'CN_A',
    asOfDate: '2026-12-14',
    confirmedBarCount: 180,
    strategies: [
      {
        strategyId: 'ma_golden_cross',
        name: 'MA Golden Cross',
        category: 'trend',
        triggered: true,
        score: 84,
        confidence: 'high',
        evidence: ['SMA5 crossed above SMA20 on volume 8362517'],
        invalidation: 'Close below SMA20 level 8362517',
        missingDataNotes: ['Note canary 8362517']
      }
    ],
    customStrategies: [
      {
        strategyId: 'custom_quality_dip',
        name: 'Quality Dip Watch',
        category: 'fundamental',
        source: 'custom',
        triggered: true,
        score: 90,
        confidence: 'high',
        evidence: ['ROE > 25% canary 8362517'],
        invalidation: 'ROE < 15%',
        missingDataNotes: []
      }
    ],
    patterns: [
      {
        patternId: 'hammer',
        name: 'Hammer',
        bias: 'bullish',
        barDate: '2026-12-14',
        strength: 'strong',
        confirmedVolume: true,
        description: 'Long lower shadow reversal candle canary 8362517'
      }
    ],
    fundamentalsUsed: true,
    generatedAt: '2026-12-14T08:00:00Z'
  }
}

function makeSampleOhlcv(): OhlcvWithIndicatorsResult {
  return {
    symbol: '600519',
    market: 'CN_A',
    currency: 'CNY',
    adjMode: 'qfq',
    bars: [],
    lastSyncedAt: '2026-12-14T08:00:00Z',
    source: 'eastmoney_push2',
    sourceUsed: 'yahoo_finance',
    fallbackUsed: true,
    fallbackChainTried: ['eastmoney_push2', 'yahoo_finance'],
    series: [
      {
        barDate: '2026-12-13',
        open: 1500,
        high: 1520,
        low: 1490,
        close: 1510,
        volume: 20000,
        ma5: 1505,
        ma10: 1500,
        ma20: 1495,
        ma60: 1480,
        macdDif: 6,
        macdDea: 5,
        macdHist: 2,
        rsi14: 54,
        bollUpper: 1540,
        bollMid: 1495,
        bollLower: 1450,
        atr14: 22
      },
      {
        barDate: '2026-12-14',
        open: 1510,
        high: 1535,
        low: 1505,
        close: 1528,
        volume: 25000,
        ma5: 1512,
        ma10: 1504,
        ma20: 1498,
        ma60: 1482,
        macdDif: 8,
        macdDea: 6,
        macdHist: 4,
        rsi14: 58,
        bollUpper: 1545,
        bollMid: 1498,
        bollLower: 1451,
        atr14: 24
      }
    ],
    snapshot: {
      symbol: '600519',
      market: 'CN_A',
      adjMode: 'qfq',
      asOfDate: '2026-12-14',
      barCount: 2,
      latestClose: 1528,
      ma5: 1512,
      ma10: 1504,
      ma20: 1498,
      ma60: 1482,
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 1.06,
      biasMa20Pct: 2.0,
      overextendedAboveMa5: false,
      rsi14: 58,
      rsiZone: 'neutral',
      macdDif: 8,
      macdDea: 6,
      macdHist: 4,
      macdCross: 'golden_cross',
      bollUpper: 1545,
      bollMid: 1498,
      bollLower: 1451,
      bollPositionPct: 81.9,
      atr14: 24,
      atrPct: 1.57,
      volumeRatio5d: 1.25,
      volumeRatio20d: 1.15,
      support60d: 1480,
      resistance60d: 1550,
      high180d: 1550,
      low180d: 1420,
      drawdownFrom180dHighPct: -1.42,
      buyZoneSignal: 'trend_pullback'
    }
  }
}

function makeSampleChipDistribution(): ChipDistributionResult {
  return {
    symbol: '600519',
    market: 'CN_A',
    asOfDate: '2026-12-14',
    currentPrice: 1528,
    barCount: 120,
    winnerRatioPct: 74.5,
    avgCostPrice: 1475.2,
    cost90Low: 1410,
    cost90High: 1540,
    concentration90Pct: 8.8,
    cost70Low: 1440,
    cost70High: 1520,
    concentration70Pct: 5.4,
    mainPeakPrice: 1485,
    supportPeakPrice: 1450,
    resistancePeakPrice: 1545,
    chipState: 'breakout_profit_locked',
    bins: [
      { price: 1460, chipPct: 45, isProfit: true },
      { price: 1540, chipPct: 20, isProfit: false }
    ],
    turnoverSource: 'exchange_turnover',
    zeroVolumeSkippedBars: 2
  }
}

function makeSampleReviewData(): AssetReviewDrawerData {
  return {
    assetId: 'asset-600519',
    instrumentId: 'inst-600519',
    symbol: '600519',
    name: 'Kweichow Moutai',
    market: 'CN_A',
    currency: 'CNY',
    priceUnit: 'share',
    splitAdjusted: true,
    priceSeries: [
      { date: '2026-12-10', priceScaled: toScaledPrice(1500), source: 'eastmoney_push2', isManual: false },
      { date: '2026-12-14', priceScaled: toScaledPrice(1528), source: 'eastmoney_push2', isManual: false }
    ],
    tradeMarkers: [
      {
        eventId: 'evt-buy-1',
        eventDate: '2026-12-10',
        eventType: 'BUY',
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(1500),
        amountMinor: toMinorUnits(83625.17, 'CNY'),
        currency: 'CNY',
        journal: {
          strategyTag: 'Core Quality',
          emotionTag: 'Calm',
          thesis: 'Private thesis canary 8362517',
          targetPriceScaled: toScaledPrice(1800),
          stopLossPriceScaled: toScaledPrice(1350),
          reviewNotes: 'Private review notes canary 8362517'
        }
      }
    ],
    missingPriceDates: ['2026-12-11']
  }
}

function makeSampleDiffAndConsensus(): {
  diff: InstrumentReportDiffSummary
  consensus: MultiLensDisagreementSummary
  memory: ResearchMemoryRecord[]
  dossier: InstrumentDossierData
} {
  const diff: InstrumentReportDiffSummary = {
    previousReportId: 'rep-1',
    latestReportId: 'rep-2',
    previousDate: '2026-11-14',
    latestDate: '2026-12-14',
    previousLens: 'rebalance_value',
    latestLens: 'rebalance_value',
    previousScore: 72,
    latestScore: 84,
    scoreDelta: 12,
    previousAction: 'watch',
    latestAction: 'buy',
    actionChanged: true,
    previousTargetPriceScaled: toScaledPrice(1700),
    latestTargetPriceScaled: toScaledPrice(1850),
    targetPriceDeltaScaled: toScaledPrice(150),
    previousStopLossPriceScaled: toScaledPrice(1300),
    latestStopLossPriceScaled: toScaledPrice(1380),
    stopLossDeltaScaled: toScaledPrice(80),
    previousThesis: 'Prior thesis canary 8362517',
    latestThesis: 'Updated thesis canary 8362517',
    thesisChanged: true,
    previousInvalidation: 'Old invalidation canary 8362517',
    latestInvalidation: 'New invalidation canary 8362517',
    invalidationChanged: true,
    addedRisks: ['Added risk canary 8362517'],
    resolvedRisks: ['Resolved risk canary 8362517'],
    addedCatalysts: ['Added catalyst canary 8362517']
  }

  const consensus: MultiLensDisagreementSummary = {
    symbol: '600519',
    market: 'CN_A',
    lensCount: 2,
    consensusState: 'mixed_disagreement',
    buyCount: 1,
    watchCount: 1,
    sellCount: 0,
    avgScore: 76,
    minScore: 68,
    maxScore: 84,
    scoreSpread: 16,
    signals: [
      {
        signalId: 'sig-1',
        reportId: 'rep-2',
        strategyLens: 'rebalance_value',
        rawAction: 'buy',
        finalAction: 'buy',
        rawScore: 84,
        adjustedScore: 84,
        confidence: 'high',
        status: 'active',
        entryDate: '2026-12-14',
        targetPriceScaled: toScaledPrice(1850),
        stopLossPriceScaled: toScaledPrice(1380),
        thesis: 'Value lens thesis canary 8362517',
        invalidationCondition: 'Value lens invalidation canary 8362517'
      },
      {
        signalId: 'sig-2',
        reportId: 'rep-3',
        strategyLens: 'trend_anti_chase',
        rawAction: 'watch',
        finalAction: 'watch',
        rawScore: 68,
        adjustedScore: 68,
        confidence: 'medium',
        status: 'active',
        entryDate: '2026-12-14',
        targetPriceScaled: toScaledPrice(1760),
        stopLossPriceScaled: toScaledPrice(1400),
        thesis: 'Trend lens thesis canary 8362517',
        invalidationCondition: null
      }
    ]
  }

  const memory: ResearchMemoryRecord[] = [
    {
      id: 'mem-1',
      symbol: '600519',
      market: 'CN_A',
      asOfDate: '2026-12-01',
      strategyLens: 'rebalance_value',
      reportId: 'rep-2',
      signalId: 'sig-1',
      action: 'buy',
      adjustedScore: 82,
      thesisSummary: 'Research memory thesis canary 8362517',
      invalidationCondition: 'Memory invalidation canary 8362517',
      keyRisks: ['Memory risk canary 8362517'],
      keyCatalysts: ['Memory catalyst canary 8362517'],
      technicalRegime: 'bullish_aligned',
      outcome30dVerdict: 'hit',
      outcome30dReturnBps: 520,
      createdAt: '2026-12-01T08:00:00Z'
    }
  ]

  const makeOutcome = (horizon: '3d' | '7d' | '30d' | '60d') => ({
    horizon,
    targetDate: '2027-01-13',
    observedDate: null,
    observedPriceScaled: null,
    returnBps: null,
    verdict: 'pending' as const,
    evaluatedAt: null
  })

  const dossier: InstrumentDossierData = {
    symbol: '600519',
    market: 'CN_A',
    name: 'Kweichow Moutai',
    currency: 'CNY',
    priceUnit: 'share',
    assetClass: 'equity_cn',
    instrumentId: 'inst-600519',
    assetId: 'asset-600519',
    positionSummary: {
      assetId: 'asset-600519',
      accountId: 'acc-1',
      accountName: 'Private Vault 8362517',
      quantityScaled: toScaledQty(100),
      avgCostUnitPriceScaled: toScaledPrice(1500),
      marketPriceScaled: toScaledPrice(1528),
      marketValueMinor: toMinorUnits(83625.17, 'CNY'),
      marketValueBaseMinor: toMinorUnits(83625.17, 'CNY'),
      costBasisMinor: toMinorUnits(80825.17, 'CNY'),
      totalNetPnlBaseMinor: toMinorUnits(2800, 'CNY'),
      returnRatio: 0.0186,
      quoteAt: '2026-12-14T07:00:00Z',
      priceSource: 'eastmoney_push2',
      isManualOverride: false
    },
    watchlistItem: null,
    assetReview: makeSampleReviewData(),
    signals: [
      {
        id: 'sig-1',
        reportId: 'rep-2',
        symbol: '600519',
        assetId: 'asset-600519',
        name: 'Kweichow Moutai',
        market: 'CN_A',
        strategyLens: 'rebalance_value',
        rawAction: 'buy',
        rawScore: 84,
        adjustedScore: 84,
        finalAction: 'buy',
        guardrailApplied: false,
        guardrailReason: null,
        confidence: 'high',
        entryDate: '2026-12-14',
        entryPriceScaled: toScaledPrice(1528),
        currency: 'CNY',
        priceUnit: 'share',
        targetPriceScaled: toScaledPrice(1850),
        stopLossPriceScaled: toScaledPrice(1380),
        expiresAtDate: null,
        thesis: 'Active signal thesis canary 8362517',
        invalidationCondition: 'Invalidation 8362517',
        status: 'active',
        statusReason: null,
        supersededBySignalId: null,
        outcomes: {
          '3d': makeOutcome('3d'),
          '7d': makeOutcome('7d'),
          '30d': makeOutcome('30d'),
          '60d': makeOutcome('60d')
        },
        createdAt: '2026-12-14T08:00:00Z',
        updatedAt: '2026-12-14T08:00:00Z'
      }
    ],
    reports: [
      {
        id: 'rep-2',
        asOfDate: '2026-12-14',
        provider: 'claude',
        modelLabel: 'claude-3-7',
        strategyLens: 'rebalance_value',
        title: 'Report title canary 8362517',
        summary: 'Report summary canary 8362517',
        privacyMode: 'privacy_ratio_only',
        signalAction: 'buy',
        signalScore: 84,
        signalConfidence: 'high',
        thesis: 'Report thesis canary 8362517',
        invalidationCondition: 'Report invalidation canary 8362517',
        targetPriceScaled: toScaledPrice(1850),
        stopLossPriceScaled: toScaledPrice(1380),
        catalysts: ['Report catalyst canary 8362517'],
        risks: ['Report risk canary 8362517'],
        createdAt: '2026-12-14T08:00:00Z'
      }
    ],
    matchedIntelItems: [
      {
        id: 'intel-1',
        feedId: 'feed-1',
        feedName: 'Official Macro Feed',
        region: 'cn',
        title: 'Public Market Headline',
        summaryText: 'Public summary text',
        linkUrl: 'https://example.com/news',
        publishedAt: '2026-12-14T06:00:00Z',
        matchedSymbols: ['600519'],
        fetchedAt: '2026-12-14T06:05:00Z'
      }
    ],
    multiLensConsensus: consensus,
    latestReportDiff: diff
  }

  return { diff, consensus, memory, dossier }
}

describe('Gildstep v1.7.0 Modularization: domain.ts Split & AssetReviewDrawer Sub-Panels', () => {
  it('1. Enforces domain.ts < 40 lines, 8 cohesive modules, zero circular edges, and 100% barrel export parity', () => {
    const barrelLines = countFileLines('src/shared/types/domain.ts')
    expect(barrelLines).toBeLessThan(40)

    const expectedModules = [
      'core.ts',
      'security.ts',
      'market.ts',
      'portfolio.ts',
      'broker.ts',
      'quant.ts',
      'agent.ts',
      'wealth.ts',
      'brokerLive.ts',
      'mobileSync.ts',
      'index.ts'
    ]
    const domainDir = path.join(DESKTOP_ROOT, 'src/shared/types/domain')
    for (const fileName of expectedModules) {
      expect(fs.existsSync(path.join(domainDir, fileName)), `Missing domain/${fileName}`).toBe(true)
    }

    // Verify strict DAG (zero circular imports) across the 10 domain submodules
    const submodules = [
      'core',
      'security',
      'market',
      'portfolio',
      'broker',
      'quant',
      'agent',
      'wealth',
      'brokerLive',
      'mobileSync'
    ]
    const adj = new Map<string, string[]>()
    for (const mod of submodules) {
      const text = fs.readFileSync(path.join(domainDir, `${mod}.ts`), 'utf8')
      const deps = Array.from(text.matchAll(/from\s+['"]\.\/(\w+)['"]/g), (m) => m[1])
      adj.set(mod, deps)
    }
    const visiting = new Set<string>()
    const visited = new Set<string>()
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true
      if (visited.has(node)) return false
      visiting.add(node)
      for (const next of adj.get(node) ?? []) {
        if (hasCycle(next)) return true
      }
      visiting.delete(node)
      visited.add(node)
      return false
    }
    for (const mod of submodules) {
      expect(hasCycle(mod), `Circular dependency detected involving domain/${mod}.ts`).toBe(false)
    }

    // 100% runtime value export parity between domain.ts, domain/index.ts, and direct submodules
    const barrelKeys = Object.keys(DomainBarrel).sort()
    const indexKeys = Object.keys(DomainIndex).sort()
    expect(barrelKeys).toEqual(indexKeys)
    expect(barrelKeys.length).toBeGreaterThanOrEqual(100)

    const combinedSubmoduleKeys = [
      ...Object.keys(DomainCore),
      ...Object.keys(DomainSecurity),
      ...Object.keys(DomainMarket),
      ...Object.keys(DomainPortfolio),
      ...Object.keys(DomainBroker),
      ...Object.keys(DomainQuant),
      ...Object.keys(DomainAgent),
      ...Object.keys(DomainWealth),
      ...Object.keys(DomainBrokerLive),
      ...Object.keys(DomainMobileSync)
    ].sort()
    expect(barrelKeys).toEqual(combinedSubmoduleKeys)

    // Representative identity checks across every submodule
    expect(DomainBarrel.CURRENCIES).toBe(DomainCore.CURRENCIES)
    expect(DomainBarrel.isNonInvestmentAssetClass).toBe(DomainCore.isNonInvestmentAssetClass)
    expect(DomainBarrel.DEFAULT_APP_SETTINGS).toBe(DomainCore.DEFAULT_APP_SETTINGS)
    expect(DomainBarrel.MCP_ACCESS_MODES).toBe(DomainSecurity.MCP_ACCESS_MODES)
    expect(DomainBarrel.computeSyncTargetIdentity).toBe(DomainSecurity.computeSyncTargetIdentity)
    expect(DomainBarrel.INTEL_DISCLAIMER_TEXT).toBe(DomainMarket.INTEL_DISCLAIMER_TEXT)
    expect(DomainBarrel.OHLCV_ADJUSTMENT_MODES).toBe(DomainMarket.OHLCV_ADJUSTMENT_MODES)
    expect(DomainBarrel.LEDGER_EVENT_TYPES).toBe(DomainPortfolio.LEDGER_EVENT_TYPES)
    expect(DomainBarrel.ALERT_RULE_KINDS).toBe(DomainPortfolio.ALERT_RULE_KINDS)
    expect(DomainBarrel.BROKER_SYNC_PROVIDER_IDS).toBe(DomainBroker.BROKER_SYNC_PROVIDER_IDS)
    expect(DomainBarrel.OCR_ENGINE_MODES).toBe(DomainBroker.OCR_ENGINE_MODES)
    expect(DomainBarrel.QUANT_FACTOR_STRATEGIES).toBe(DomainQuant.QUANT_FACTOR_STRATEGIES)
    expect(DomainBarrel.DECLARATIVE_STRATEGY_IDS).toBe(DomainQuant.DECLARATIVE_STRATEGY_IDS)
    expect(DomainBarrel.STRATEGY_LENS_IDS).toBe(DomainAgent.STRATEGY_LENS_IDS)
    expect(DomainBarrel.DECISION_SIGNAL_ACTIONS).toBe(DomainAgent.DECISION_SIGNAL_ACTIONS)
    expect(DomainBarrel.WEALTH_GOAL_CATEGORIES).toBe(DomainWealth.WEALTH_GOAL_CATEGORIES)
    expect(DomainBarrel.PORTFOLIO_XRAY_CHECK_IDS).toBe(DomainWealth.PORTFOLIO_XRAY_CHECK_IDS)
    expect(DomainBarrel.BROKER_LIVE_PROVIDER_IDS).toBe(DomainBrokerLive.BROKER_LIVE_PROVIDER_IDS)
    expect(DomainBarrel.BROKER_TRADE_ACTIONS).toBe(DomainBrokerLive.BROKER_TRADE_ACTIONS)
    expect(DomainBarrel.GSPROJ_MAGIC).toBe(DomainMobileSync.GSPROJ_MAGIC)
    expect(DomainBarrel.GSDRAFT_MAGIC).toBe(DomainMobileSync.GSDRAFT_MAGIC)
  })

  it('2. Enforces AssetReviewDrawer.tsx <= 1,500 lines, clean dossier files, helper re-export parity, and zero Han/emoji/codenames', async () => {
    const drawerLines = countFileLines('src/renderer/components/modals/AssetReviewDrawer.tsx')
    expect(drawerLines).toBeLessThanOrEqual(1500)

    const dossierFiles = [
      'src/renderer/components/modals/AssetReviewDrawer.tsx',
      'src/renderer/components/dossier/dossierHelpers.ts',
      'src/renderer/components/dossier/DossierFundamentalsCatalystsPanel.tsx',
      'src/renderer/components/dossier/DossierTechnicalPanel.tsx',
      'src/renderer/components/dossier/DossierResearchChatPanel.tsx',
      'src/renderer/components/dossier/DossierTransactionsPanel.tsx',
      'src/renderer/components/dossier/DossierDiffConsensusPanel.tsx'
    ]
    const forbiddenCodenameRe = new RegExp(`\\b(${['ast' + 'ra', 'ne' + 'on'].join('|')})\\b`, 'i')
    for (const rel of dossierFiles) {
      const full = path.join(DESKTOP_ROOT, rel)
      expect(fs.existsSync(full), `Missing ${rel}`).toBe(true)
      const content = fs.readFileSync(full, 'utf8')
      expect(content, `Hardcoded Han found in ${rel}`).not.toMatch(HAN_RE)
      expect(content, `Emoji found in ${rel}`).not.toMatch(EMOJI_RE)
      expect(content, `Forbidden codename found in ${rel}`).not.toMatch(forbiddenCodenameRe)
    }

    const h = await getRendererHarness()
    expect(h.drawerExports.buildRedactedReportCardSvg).toBe(
      h.dossierHelpers.buildRedactedReportCardSvg
    )
    expect(h.drawerExports.exportRedactedReportCardPng).toBe(
      h.dossierHelpers.exportRedactedReportCardPng
    )
    expect(h.drawerExports.copyFollowUpPromptToClipboard).toBe(
      h.dossierHelpers.copyFollowUpPromptToClipboard
    )
  })

  it.each(['zh-CN', 'en'] as const)(
    '3. Renders DossierFundamentalsCatalystsPanel cleanly in %s with strict privacy masking',
    async (locale) => {
      const h = await getRendererHarness()
      h.setLocale(locale)
      h.setPrivacyBlur(false)

      const baseProps = {
        locale,
        resolvedSymbol: '600519',
        resolvedMarket: 'CN_A',
        resolvedCurrency: 'CNY',
        baseCurrency: 'CNY',
        privacyBlur: false,
        fundamentals: makeSampleFundamentals(),
        loadingFundamentals: false,
        onRefreshFundamentals: () => undefined,
        dataQuality: makeSampleDataQuality(),
        ohlcv: makeSampleOhlcv(),
        capitalFlow: makeSampleCapitalFlow(),
        catalysts: makeSampleCatalysts('ok'),
        loadingCatalysts: false,
        askingSymbolFollowUp: false,
        onVerifyCatalystsWithAgent: () => undefined,
        onRefreshCatalysts: () => undefined,
        quoteSource: (src: string) => src
      }

      const unmaskedHtml = renderToStaticMarkup(
        React.createElement(h.DossierFundamentalsCatalystsPanel, baseProps)
      )
      expect(unmaskedHtml).toContain('data-testid="dossier-fundamentals-card"')
      expect(unmaskedHtml).toContain('data-testid="dossier-pe-dynamic-sublabel"')
      expect(unmaskedHtml).toContain('data-testid="dossier-fundamentals-provenance"')
      expect(unmaskedHtml).toContain('data-testid="dossier-data-quality-card"')
      expect(unmaskedHtml).toContain('data-testid="dossier-intraday-filtered-badge"')
      expect(unmaskedHtml).toContain('data-testid="dossier-capital-flow-card"')
      expect(unmaskedHtml).toContain('data-testid="dossier-catalysts-card"')
      expect(unmaskedHtml).toContain('Quarterly Dividend Filing Canary 8362517')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(unmaskedHtml).not.toMatch(HAN_RE)

      h.setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(h.DossierFundamentalsCatalystsPanel, {
          ...baseProps,
          privacyBlur: true
        })
      )
      expect(maskedHtml).toContain('data-testid="dossier-fundamentals-card"')
      expect(maskedHtml).toContain('data-testid="dossier-catalysts-card"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toContain('8,362,517')
      expect(maskedHtml).not.toContain('Quarterly Dividend Filing Canary')
      expect(maskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(maskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(maskedHtml).not.toMatch(HAN_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    '4. Renders DossierTechnicalPanel (strategies + K-line/CYQ) cleanly in %s with strict privacy masking',
    async (locale) => {
      const h = await getRendererHarness()
      h.setLocale(locale)
      h.setPrivacyBlur(false)

      const baseProps = {
        view: 'all',
        locale,
        privacyBlur: false,
        strategies: makeSampleStrategies(),
        ohlcv: makeSampleOhlcv(),
        chipDistribution: makeSampleChipDistribution(),
        loadingOhlcv: false,
        syncingOhlcv: false,
        onSyncKline: () => undefined
      }

      const unmaskedHtml = renderToStaticMarkup(
        React.createElement(h.DossierTechnicalPanel, baseProps)
      )
      expect(unmaskedHtml).toContain('data-testid="dossier-strategies-patterns-card"')
      expect(unmaskedHtml).toContain('data-testid="dossier-strategy-item-ma_golden_cross"')
      expect(unmaskedHtml).toContain('data-testid="dossier-strategy-item-custom_quality_dip"')
      expect(unmaskedHtml).toContain('data-testid="dossier-patterns-list"')
      expect(unmaskedHtml).toContain('data-testid="dossier-cyq-quality-strip"')
      expect(unmaskedHtml).toContain('8362517')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(unmaskedHtml).not.toMatch(HAN_RE)

      h.setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(h.DossierTechnicalPanel, {
          ...baseProps,
          privacyBlur: true
        })
      )
      expect(maskedHtml).toContain('data-testid="dossier-strategies-patterns-card"')
      expect(maskedHtml).toContain('data-testid="dossier-cyq-quality-strip"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(maskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(maskedHtml).not.toMatch(HAN_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    '5. Renders DossierResearchChatPanel cleanly in %s with streaming & strict privacy masking',
    async (locale) => {
      const h = await getRendererHarness()
      h.setLocale(locale)
      h.setPrivacyBlur(false)

      const sessions: ResearchSessionRecord[] = [
        {
          id: 'sess-1',
          identityKey: 'CN_A:600519',
          symbol: '600519',
          market: 'CN_A',
          title: 'Session title canary 8362517',
          strategyLens: 'rebalance_value',
          privacyMode: 'privacy_ratio_only',
          messageCount: 2,
          createdAt: '2026-12-14T07:00:00Z',
          updatedAt: '2026-12-14T08:00:00Z'
        }
      ]
      const activeSession: ResearchSessionDetail = {
        session: sessions[0],
        messages: [
          {
            id: 'msg-1',
            sessionId: 'sess-1',
            role: 'user',
            content: 'User question canary 8362517',
            promptHash: null,
            provider: null,
            warnings: [],
            createdAt: '2026-12-14T07:01:00Z'
          },
          {
            id: 'msg-2',
            sessionId: 'sess-1',
            role: 'assistant',
            content: 'Assistant answer canary 8362517',
            promptHash: 'hash-1',
            provider: 'claude',
            warnings: ['Warning canary 8362517'],
            createdAt: '2026-12-14T07:02:00Z'
          }
        ]
      }
      const followUpHistory: SymbolFollowUpResult[] = [
        {
          symbol: '600519',
          market: 'CN_A',
          question: 'Follow up question canary 8362517',
          promptText: 'Prompt canary 8362517',
          answerText: 'Answer canary 8362517',
          provider: 'claude',
          privacyMode: 'privacy_ratio_only',
          lockedToSymbol: true,
          warnings: [],
          answeredAt: '2026-12-14T08:00:00Z'
        }
      ]

      const baseProps = {
        locale,
        resolvedSymbol: '600519',
        resolvedMarket: 'CN_A',
        privacyBlur: false,
        sessions,
        activeSession,
        loadingResearchSessions: false,
        onNewSession: () => undefined,
        onDeleteActiveSession: () => undefined,
        onOpenSession: () => undefined,
        followUpQuestion: 'Question draft 8362517',
        onFollowUpQuestionChange: () => undefined,
        askingSymbolFollowUp: true,
        onSubmitFollowUp: () => undefined,
        followUpHistory,
        copiedFollowUpKeys: {},
        agentStreamState: {
          activeRunId: 'run-1',
          kind: 'follow_up',
          phase: 'delta',
          provider: 'claude',
          symbol: '600519',
          liveText: 'Streaming live delta canary 8362517',
          toolCalls: ['get_symbol_catalysts'],
          degradedReasons: ['Degraded note canary 8362517'],
          elapsedMs: 1200,
          lastTelemetry: null
        }
      }

      const unmaskedHtml = renderToStaticMarkup(
        React.createElement(h.DossierResearchChatPanel, baseProps)
      )
      expect(unmaskedHtml).toContain('data-testid="dossier-followup-panel"')
      expect(unmaskedHtml).toContain('data-testid="dossier-sessions-bar"')
      expect(unmaskedHtml).toContain('data-testid="dossier-followup-live-stream"')
      expect(unmaskedHtml).toContain('data-testid="dossier-session-messages"')
      expect(unmaskedHtml).toContain('Streaming live delta canary 8362517')
      expect(unmaskedHtml).toContain('type="text"')
      expect(unmaskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(unmaskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(unmaskedHtml).not.toMatch(HAN_RE)

      h.setPrivacyBlur(true)
      const maskedHtml = renderToStaticMarkup(
        React.createElement(h.DossierResearchChatPanel, {
          ...baseProps,
          followUpQuestion: '',
          privacyBlur: true
        })
      )
      expect(maskedHtml).toContain('data-testid="dossier-followup-live-stream"')
      expect(maskedHtml).toContain('type="password"')
      expect(maskedHtml).not.toContain('8362517')
      expect(maskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(maskedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(maskedHtml).not.toMatch(HAN_RE)
    }
  )

  it.each(['zh-CN', 'en'] as const)(
    '6. Renders DossierTransactionsPanel & DossierDiffConsensusPanel cleanly in %s with strict privacy masking',
    async (locale) => {
      const h = await getRendererHarness()
      h.setLocale(locale)
      h.setPrivacyBlur(false)

      const reviewData = makeSampleReviewData()
      const { diff, consensus, memory, dossier } = makeSampleDiffAndConsensus()

      const txUnmasked = renderToStaticMarkup(
        React.createElement(h.DossierTransactionsPanel, {
          locale,
          reviewData,
          isLoading: false,
          privacyBlur: false,
          onToggleSplitAdjusted: () => undefined,
          quoteSource: (src: string) => src
        })
      )
      expect(txUnmasked).toContain('Private thesis canary 8362517')
      expect(txUnmasked).toContain('Private review notes canary 8362517')
      expect(txUnmasked).toContain('83,625.17')
      expect(txUnmasked).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(txUnmasked).not.toMatch(EMOJI_RE)
      if (locale === 'en') expect(txUnmasked).not.toMatch(HAN_RE)

      const overviewCardsUnmasked = renderToStaticMarkup(
        React.createElement(h.DossierResearchOverviewCards, {
          locale,
          resolvedCurrency: 'CNY',
          privacyBlur: false,
          dossier,
          consensus,
          matchedMemory: memory
        })
      )
      const diffUnmasked = renderToStaticMarkup(
        React.createElement(h.DossierDiffPanel, {
          locale,
          resolvedCurrency: 'CNY',
          privacyBlur: false,
          diff,
          dossier
        })
      )
      const consensusUnmasked = renderToStaticMarkup(
        React.createElement(h.DossierConsensusPanel, {
          locale,
          resolvedCurrency: 'CNY',
          privacyBlur: false,
          consensus
        })
      )
      expect(overviewCardsUnmasked).toContain('data-testid="dossier-research-memory"')
      expect(overviewCardsUnmasked).toContain('Active signal thesis canary 8362517')
      expect(diffUnmasked).toContain('Updated thesis canary 8362517')
      expect(diffUnmasked).toContain('Report title canary 8362517')
      expect(consensusUnmasked).toContain('data-consensus-lens="rebalance_value"')
      expect(consensusUnmasked).toContain('Value lens thesis canary 8362517')
      for (const html of [overviewCardsUnmasked, diffUnmasked, consensusUnmasked]) {
        expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
        expect(html).not.toMatch(EMOJI_RE)
        if (locale === 'en') expect(html).not.toMatch(HAN_RE)
      }

      // Privacy Blur masks every canary across transactions, overview research cards, diff, and consensus
      h.setPrivacyBlur(true)
      const txMasked = renderToStaticMarkup(
        React.createElement(h.DossierTransactionsPanel, {
          locale,
          reviewData,
          isLoading: false,
          privacyBlur: true,
          onToggleSplitAdjusted: () => undefined,
          quoteSource: (src: string) => src
        })
      )
      const overviewCardsMasked = renderToStaticMarkup(
        React.createElement(h.DossierResearchOverviewCards, {
          locale,
          resolvedCurrency: 'CNY',
          privacyBlur: true,
          dossier,
          consensus,
          matchedMemory: memory
        })
      )
      const diffMasked = renderToStaticMarkup(
        React.createElement(h.DossierDiffPanel, {
          locale,
          resolvedCurrency: 'CNY',
          privacyBlur: true,
          diff,
          dossier
        })
      )
      const consensusMasked = renderToStaticMarkup(
        React.createElement(h.DossierConsensusPanel, {
          locale,
          resolvedCurrency: 'CNY',
          privacyBlur: true,
          consensus
        })
      )
      for (const html of [txMasked, overviewCardsMasked, diffMasked, consensusMasked]) {
        expect(html).not.toContain('8362517')
        expect(html).not.toContain('83,625.17')
        expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
        expect(html).not.toMatch(EMOJI_RE)
        if (locale === 'en') expect(html).not.toMatch(HAN_RE)
      }
    }
  )

  it('7. End-to-end AssetReviewDrawer renders all 6 tabs cleanly with privacy masking intact', async () => {
    const h = await getRendererHarness()
    const { dossier, memory } = makeSampleDiffAndConsensus()

    for (const locale of ['zh-CN', 'en'] as const) {
      h.setLocale(locale)
      h.applyStoreState({
        instrumentDossierRequest: { symbol: '600519', market: 'CN_A', assetId: 'asset-600519' },
        instrumentDossierData: dossier,
        instrumentFundamentals: makeSampleFundamentals(),
        instrumentDataQuality: makeSampleDataQuality(),
        instrumentCapitalFlow: makeSampleCapitalFlow(),
        instrumentStrategies: makeSampleStrategies(),
        instrumentOhlcv: makeSampleOhlcv(),
        instrumentChipDistribution: makeSampleChipDistribution(),
        instrumentMemory: memory,
        symbolCatalystsByKey: {
          [h.symbolCatalystKey('600519', 'CN_A')]: makeSampleCatalysts('ok')
        }
      })
      h.setPrivacyBlur(true)

      for (const tab of ['overview', 'kline', 'review', 'diff', 'consensus', 'pretrade'] as const) {
        const html = renderToStaticMarkup(
          React.createElement(h.AssetReviewDrawer, { initialTab: tab })
        )
        expect(html).toContain('data-testid="instrument-dossier-drawer"')
        expect(html).toContain(`data-dossier-tab="${tab}"`)
        expect(html).not.toContain('8362517')
        expect(html).not.toContain('83,625.17')
        expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
        expect(html).not.toMatch(EMOJI_RE)
        if (locale === 'en') expect(html).not.toMatch(HAN_RE)
      }
    }
  })
})
