import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AutoExecutionStateSnapshot,
  ChipDistributionResult,
  InstrumentDossierData,
  OhlcvWithIndicatorsResult,
  ShortTermSentimentSnapshot,
  TechnicalIndicatorSeriesPoint
} from '../../src/shared/types/domain'
import { toMinorUnits, toScaledPrice } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { INITIAL_SECURITY_STATUS, useAppStore } from '../../src/renderer/stores/useAppStore'
import { KlineOverlayChart } from '../../src/renderer/components/dossier/KlineOverlayChart'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { ShortTermTradingView } from '../../src/renderer/views/ShortTermTradingView'
import { Sidebar } from '../../src/renderer/components/layout/Sidebar'
import { CommandPaletteModal } from '../../src/renderer/components/common/CommandPaletteModal'

const originalStoreInitial = { ...useAppStore.getInitialState() }

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeSampleOhlcv(): OhlcvWithIndicatorsResult {
  const series: TechnicalIndicatorSeriesPoint[] = []
  for (let i = 0; i < 30; i++) {
    const day = String((i % 28) + 1).padStart(2, '0')
    const month = String(11 + Math.floor(i / 28)).padStart(2, '0')
    const barDate = `2026-${month}-${day}`
    const base = 100 + i * 0.8
    series.push({
      barDate,
      open: Number(base.toFixed(2)),
      high: Number((base + 1.5).toFixed(2)),
      low: Number((base - 1.1).toFixed(2)),
      close: Number((base + 0.6).toFixed(2)),
      volume: 1_500_000 + i * 10_000,
      ma5: i >= 4 ? Number((base - 0.3).toFixed(2)) : null,
      ma10: i >= 9 ? Number((base - 0.8).toFixed(2)) : null,
      ma20: i >= 19 ? Number((base - 1.8).toFixed(2)) : null,
      ma60: null,
      rsi14: i >= 14 ? 61.5 : null,
      macdDif: i >= 26 ? 0.72 : null,
      macdDea: i >= 26 ? 0.51 : null,
      macdHist: i >= 26 ? 0.42 : null,
      bollUpper: i >= 19 ? Number((base + 5).toFixed(2)) : null,
      bollMid: i >= 19 ? Number((base - 1.8).toFixed(2)) : null,
      bollLower: i >= 19 ? Number((base - 8).toFixed(2)) : null,
      atr14: i >= 14 ? 2.1 : null
    })
  }

  return {
    symbol: '300750',
    market: 'CN_A',
    currency: 'CNY',
    adjMode: 'qfq',
    bars: series.map((pt) => ({
      market: 'CN_A',
      symbol: '300750',
      adjMode: 'qfq',
      barDate: pt.barDate,
      openScaled: toScaledPrice(pt.open),
      highScaled: toScaledPrice(pt.high),
      lowScaled: toScaledPrice(pt.low),
      closeScaled: toScaledPrice(pt.close),
      adjCloseScaled: toScaledPrice(pt.close),
      volume: pt.volume,
      turnoverMinor: null,
      currency: 'CNY',
      source: 'eastmoney_push2',
      fetchedAt: '2026-12-12T08:00:00.000Z'
    })),
    series,
    snapshot: {
      symbol: '300750',
      market: 'CN_A',
      adjMode: 'qfq',
      barCount: series.length,
      asOfDate: series[series.length - 1].barDate,
      latestClose: series[series.length - 1].close,
      ma5: 122.4,
      ma10: 120.8,
      ma20: 117.5,
      ma60: null,
      maAlignment: 'bullish_aligned',
      biasMa5Pct: 1.15,
      biasMa20Pct: 5.36,
      overextendedAboveMa5: false,
      rsi14: 61.5,
      rsiZone: 'neutral',
      macdDif: 0.72,
      macdDea: 0.51,
      macdHist: 0.42,
      macdCross: 'golden_cross',
      bollUpper: 128.2,
      bollMid: 117.5,
      bollLower: 106.8,
      bollPositionPct: 78.4,
      atr14: 2.1,
      atrPct: 1.7,
      volumeRatio5d: 1.35,
      volumeRatio20d: 1.18,
      support60d: 98.9,
      resistance60d: 125.1,
      high180d: 126.0,
      low180d: 96.5,
      drawdownFrom180dHighPct: -1.75,
      buyZoneSignal: 'breakout_watch'
    },
    lastSyncedAt: '2026-12-12T08:00:00.000Z',
    source: 'eastmoney_push2'
  }
}

function makeChipDataWithCanary(barCount = 30): ChipDistributionResult {
  return {
    symbol: '300750',
    market: 'CN_A',
    asOfDate: '2026-12-12',
    currentPrice: 8362517,
    winnerRatioPct: 84.5,
    avgCostPrice: 8362517,
    cost90Low: 8000000,
    cost90High: 8500000,
    concentration90Pct: 11.4,
    cost70Low: 8150000,
    cost70High: 8420000,
    concentration70Pct: 6.8,
    mainPeakPrice: 8362517,
    supportPeakPrice: 8123456,
    resistancePeakPrice: 8499999,
    chipState: 'breakout_profit_locked',
    bins: [
      { price: 8000000, chipPct: 12.5, isProfit: true },
      { price: 8200000, chipPct: 28.0, isProfit: true },
      { price: 8362517, chipPct: 44.0, isProfit: true },
      { price: 8499999, chipPct: 15.5, isProfit: false }
    ],
    barCount
  }
}

function makeSentimentWithCanary(): ShortTermSentimentSnapshot {
  return {
    tradeDate: '2026-12-12',
    source: 'eastmoney_public',
    offlineFallback: false,
    emotionPhase: 'fermentation',
    emotionScore: 76,
    limitUpCount: 68,
    brokenBoardCount: 14,
    limitDownCount: 3,
    sealRatePct: 82.9,
    brokenBoardRatePct: 17.1,
    maxConsecutiveBoards: 5,
    spaceDragon: {
      symbol: '002460',
      name: 'Alpha Robotics',
      market: 'CN_A',
      changePct: 10.02,
      latestPrice: 8362517,
      consecutiveBoards: 5,
      firstSealTime: '09:34:12',
      lastSealTime: '09:34:12',
      reopenCount: 0,
      turnoverRatePct: 14.2,
      sealedAmountYuan: 8362517,
      industryOrTheme: 'AI Robotics',
      isBrokenBoard: false
    },
    boardLadder: [
      {
        boards: 5,
        count: 1,
        stocks: [
          {
            symbol: '002460',
            name: 'Alpha Robotics',
            market: 'CN_A',
            changePct: 10.02,
            latestPrice: 8362517,
            consecutiveBoards: 5,
            firstSealTime: '09:34:12',
            lastSealTime: '09:34:12',
            reopenCount: 0,
            turnoverRatePct: 14.2,
            sealedAmountYuan: 8362517,
            industryOrTheme: 'AI Robotics',
            isBrokenBoard: false
          }
        ]
      },
      {
        boards: 3,
        count: 1,
        stocks: [
          {
            symbol: '300750',
            name: 'Beta Battery',
            market: 'CN_A',
            changePct: 20.0,
            latestPrice: 125.4,
            consecutiveBoards: 3,
            firstSealTime: '10:12:05',
            lastSealTime: '10:18:40',
            reopenCount: 1,
            turnoverRatePct: 9.8,
            sealedAmountYuan: 128000000,
            industryOrTheme: 'Solid State',
            isBrokenBoard: false
          }
        ]
      }
    ],
    brokenBoardList: [
      {
        symbol: '600519',
        name: 'Gamma Semicon',
        market: 'CN_A',
        changePct: 6.45,
        latestPrice: 8362517,
        consecutiveBoards: 2,
        firstSealTime: '09:45:00',
        lastSealTime: null,
        reopenCount: 3,
        turnoverRatePct: 22.1,
        sealedAmountYuan: null,
        industryOrTheme: 'Chip Packaging',
        isBrokenBoard: true
      }
    ],
    topThemes: [
      {
        theme: 'AI Robotics',
        limitUpCount: 18,
        maxBoards: 5,
        leaderSymbol: '002460',
        leaderName: 'Alpha Robotics'
      }
    ],
    dragonTigerList: [
      {
        tradeDate: '2026-12-12',
        symbol: '002460',
        name: 'Alpha Robotics',
        market: 'CN_A',
        changePct: 10.02,
        closePrice: 8362517,
        netBuyYuan: 8362517,
        buyAmountYuan: 18362517,
        sellAmountYuan: 10000000,
        reason: '3-day cumulative deviation exceeds 20%',
        seatTags: ['Northbound Connect', 'Institution Seat']
      }
    ],
    riskDisciplineNote: 'Focus on leading tier strength; avoid late-session high-turnover chases.',
    disclaimer: 'Public research telemetry only.',
    fetchedAt: '2026-12-12T07:30:00.000Z'
  }
}

function makeAutoExecutionStateWithCanary(options?: {
  killSwitchActive?: boolean
  dailyLossBreakerTripped?: boolean
}): AutoExecutionStateSnapshot {
  const killSwitchActive = options?.killSwitchActive ?? false
  const dailyLossBreakerTripped = options?.dailyLossBreakerTripped ?? false
  return {
    config: {
      liveBridgeEnabled: false,
      adapter: 'paper_sim',
      loopbackEndpointUrl: 'http://127.0.0.1:18888/order',
      requireHumanConfirmForLive: true,
      emergencyKillSwitch: killSwitchActive,
      maxSingleOrderMinor: toMinorUnits(8362517, 'CNY'),
      maxDailyOrderCount: 20,
      maxDailyLossBps: 300,
      enforceCnTPlus1: true,
      paperCommissionBps: 3,
      paperStampDutySellBps: 5,
      paperSlippageBps: 5,
      updatedAt: '2026-12-12T08:00:00.000Z'
    },
    riskStatus: {
      killSwitchActive,
      liveBridgeEnabled: false,
      dailyOrderCount: 3,
      maxDailyOrderCount: 20,
      dailyLossBps: -125,
      dailyLossBreakerTripped,
      pendingConfirmCount: 1
    },
    paperAccount: {
      id: 'paper-default',
      currency: 'CNY',
      initialCashMinor: toMinorUnits(10000000, 'CNY'),
      cashMinor: toMinorUnits(8362517, 'CNY'),
      frozenCashMinor: 0,
      holdingsMarketValueMinor: toMinorUnits(8362517, 'CNY'),
      totalEquityMinor: toMinorUnits(16725034, 'CNY'),
      realizedPnlMinor: toMinorUnits(8362517, 'CNY'),
      unrealizedPnlMinor: toMinorUnits(8362517, 'CNY'),
      totalReturnBps: 672,
      dailyStartEquityMinor: toMinorUnits(16000000, 'CNY'),
      dailyPnlBps: 453,
      updatedAt: '2026-12-12T08:00:00.000Z'
    },
    paperPositions: [
      {
        symbol: '300750',
        market: 'CN_A',
        name: 'Beta Battery',
        currency: 'CNY',
        quantityShares: 8362517,
        sellableShares: 4000,
        avgCostScaled: toScaledPrice(8362517),
        lastPriceScaled: toScaledPrice(8362517),
        marketValueMinor: toMinorUnits(8362517, 'CNY'),
        unrealizedPnlMinor: toMinorUnits(8362517, 'CNY'),
        unrealizedPnlBps: 425,
        lastBuyDate: '2026-12-12',
        updatedAt: '2026-12-12T08:00:00.000Z'
      }
    ],
    rules: [
      {
        id: 'rule-1',
        symbol: '002460',
        market: 'CN_A',
        name: 'Alpha Robotics',
        side: 'buy',
        ruleKind: 'limit_up_breakout',
        triggerPriceScaled: toScaledPrice(8362517),
        triggerPctBps: 980,
        limitPriceScaled: toScaledPrice(8362517),
        quantityShares: 8362517,
        maxAmountMinor: toMinorUnits(8362517, 'CNY'),
        executionMode: 'paper',
        requireHumanConfirm: true,
        status: 'active',
        note: 'Watch seal strength',
        lastEvaluatedAt: '2026-12-12T07:55:00.000Z',
        triggeredAt: null,
        createdAt: '2026-12-12T07:00:00.000Z',
        updatedAt: '2026-12-12T07:55:00.000Z'
      }
    ],
    orders: [
      {
        id: 'ord-pending-1',
        ruleId: 'rule-1',
        idempotencyKey: 'idem-pending-1',
        symbol: '002460',
        market: 'CN_A',
        name: 'Alpha Robotics',
        side: 'buy',
        executionMode: 'live_bridge',
        adapter: 'miniqmt_loopback',
        requestedQtyShares: 8362517,
        filledQtyShares: 0,
        limitPriceScaled: toScaledPrice(8362517),
        fillPriceScaled: null,
        grossAmountMinor: toMinorUnits(8362517, 'CNY'),
        feeAndTaxMinor: 0,
        status: 'pending_confirm',
        riskDecisionReason: 'Awaiting manual confirmation for 8362517',
        bridgeResponseSummary: null,
        createdAt: '2026-12-12T08:01:00.000Z',
        updatedAt: '2026-12-12T08:01:00.000Z'
      },
      {
        id: 'ord-filled-1',
        ruleId: null,
        idempotencyKey: 'idem-filled-1',
        symbol: '300750',
        market: 'CN_A',
        name: 'Beta Battery',
        side: 'buy',
        executionMode: 'paper',
        adapter: 'paper_sim',
        requestedQtyShares: 500,
        filledQtyShares: 500,
        limitPriceScaled: toScaledPrice(125.4),
        fillPriceScaled: toScaledPrice(125.46),
        grossAmountMinor: toMinorUnits(62730, 'CNY'),
        feeAndTaxMinor: toMinorUnits(18.82, 'CNY'),
        status: 'filled',
        riskDecisionReason: null,
        bridgeResponseSummary: 'Paper fill simulated',
        createdAt: '2026-12-12T07:50:00.000Z',
        updatedAt: '2026-12-12T07:50:01.000Z'
      }
    ],
    auditLogs: [
      {
        id: 'audit-1',
        eventType: 'order_pending_confirm',
        severity: 'warn',
        symbol: '002460',
        orderId: 'ord-pending-1',
        ruleId: 'rule-1',
        summary: 'Queued live bridge order for manual confirmation 8362517',
        createdAt: '2026-12-12T08:01:00.000Z'
      }
    ],
    isolationNotice: 'Stored strictly in trading/paper-execution.db'
  }
}

describe('v0.13 CYQ Chip Distribution Overlay, Short-Term & Auto-Trading Workbench UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      security: INITIAL_SECURITY_STATUS,
      activeView: 'overview',
      activeModal: null,
      instrumentOhlcv: null,
      instrumentChipDistribution: null,
      shortTermSentiment: null,
      autoExecutionState: null,
      assetReviewAssetId: null,
      assetReviewData: null,
      instrumentDossierRequest: null,
      instrumentDossierData: null
    })
  })

  it('KlineOverlayChart renders CYQ toggle + panel (viewBox 0 0 860 96) when barCount >= 5, hides when < 5, and masks 8362517 under Privacy Blur', () => {
    const ohlcv = makeSampleOhlcv()
    const chipData = makeChipDataWithCanary(30)

    // Populated CYQ unmasked
    applyStoreState({ security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false } })
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        chipData,
        loading: false,
        syncing: false,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(unmaskedHtml).toContain('data-testid="toggle-cyq-btn"')
    expect(unmaskedHtml).toContain('aria-pressed="true"')
    expect(unmaskedHtml).toContain('data-testid="cyq-chip-panel"')
    expect(unmaskedHtml).toContain('data-cyq-state="breakout_profit_locked"')
    expect(unmaskedHtml).toContain('viewBox="0 0 860 96"')
    expect(unmaskedHtml).toContain('data-cyq-bin="profit"')
    expect(unmaskedHtml).toContain('data-cyq-bin="trapped"')
    expect(unmaskedHtml).toContain('84.5%')
    expect(unmaskedHtml).toContain('11.4%')
    expect(unmaskedHtml).toContain('6.8%')
    expect(unmaskedHtml).toContain('8,362,517')
    expect(unmaskedHtml).not.toMatch(/\{\{[^}]+\}\}/)

    // Privacy Blur ON: zero leakage of synthetic canary 8362517 across KPI cells and SVG labels/titles
    applyStoreState({ security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true } })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        chipData,
        loading: false,
        syncing: false,
        privacyBlur: true,
        onSync: () => {}
      })
    )
    expect(maskedHtml).toContain('data-testid="cyq-chip-panel"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')

    // Insufficient bars (< 5): CYQ defaults OFF
    const insufficientHtml = renderToStaticMarkup(
      React.createElement(KlineOverlayChart, {
        data: ohlcv,
        chipData: makeChipDataWithCanary(3),
        loading: false,
        syncing: false,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(insufficientHtml).toContain('data-testid="toggle-cyq-btn"')
    expect(insufficientHtml).not.toContain('data-testid="cyq-chip-panel"')
  })

  it('AssetReviewDrawer forwards matched instrumentChipDistribution to KlineOverlayChart on kline tab', () => {
    const ohlcv = makeSampleOhlcv()
    const chipData = makeChipDataWithCanary(30)
    const dossierData: InstrumentDossierData = {
      symbol: '300750',
      name: 'Beta Battery',
      market: 'CN_A',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'equity_cn',
      assetId: 'asset-300750',
      instrumentId: 'inst-300750',
      watchlistItem: null,
      positionSummary: null,
      assetReview: null,
      signals: [],
      reports: [],
      latestReportDiff: null,
      multiLensConsensus: {
        symbol: '300750',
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

    applyStoreState({
      instrumentDossierRequest: { assetId: 'asset-300750', symbol: '300750', market: 'CN_A' },
      instrumentDossierData: dossierData,
      instrumentOhlcv: ohlcv,
      instrumentChipDistribution: chipData,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })

    const html = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'kline' })
    )
    expect(html).toContain('data-testid="kline-overlay-chart"')
    expect(html).toContain('data-testid="cyq-chip-panel"')
    expect(html).toContain('viewBox="0 0 860 96"')
  })

  it('ShortTermTradingView renders Sentiment & Limit-Up Ladder + LHB tabs and masks 8362517 canary under Privacy Blur', () => {
    const sentiment = makeSentimentWithCanary()
    const execState = makeAutoExecutionStateWithCanary()

    applyStoreState({
      shortTermSentiment: sentiment,
      autoExecutionState: execState,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })

    const sentimentHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
    )
    expect(sentimentHtml).toContain('data-testid="short-term-trading-view"')
    expect(sentimentHtml).toContain('data-testid="short-term-isolation-banner"')
    expect(sentimentHtml).toContain('data-st-tab="sentiment"')
    expect(sentimentHtml).toContain('data-st-tab="lhb"')
    expect(sentimentHtml).toContain('data-st-tab="auto_orders"')
    expect(sentimentHtml).toContain('data-st-tab="paper"')
    expect(sentimentHtml).toContain('data-emotion-phase="fermentation"')
    expect(sentimentHtml).toContain('data-testid="sentiment-kpi-strip"')
    expect(sentimentHtml).toContain('data-testid="space-dragon-card"')
    expect(sentimentHtml).toContain('data-testid="top-themes-card"')
    expect(sentimentHtml).toContain('data-board-tier="5"')
    expect(sentimentHtml).toContain('data-board-tier="3"')
    expect(sentimentHtml).toContain('data-testid="broken-board-section"')
    expect(sentimentHtml).toContain('002460')
    expect(sentimentHtml).toContain('Alpha Robotics')
    expect(sentimentHtml).toContain('8,362,517')

    const lhbHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'lhb' })
    )
    expect(lhbHtml).toContain('data-testid="lhb-table"')
    expect(lhbHtml).toContain('Northbound Connect')
    expect(lhbHtml).toContain('Institution Seat')
    expect(lhbHtml).toContain('8,362,517')

    // Privacy Blur ON: zero leakage of 8362517 across sentiment and LHB tabs
    applyStoreState({
      shortTermSentiment: sentiment,
      autoExecutionState: execState,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedSentimentHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
    )
    const maskedLhbHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'lhb' })
    )
    for (const html of [maskedSentimentHtml, maskedLhbHtml]) {
      expect(html).toContain('••••••')
      expect(html).not.toContain('8362517')
      expect(html).not.toContain('8,362,517')
    }
  })

  it('ShortTermTradingView Auto-Orders tab renders Kill-Switch banner (idle & active), Pending Confirm Queue, Guardrails, Rules, Orders, Audit Log, and masks 8362517', () => {
    const activeExecState = makeAutoExecutionStateWithCanary({
      killSwitchActive: true,
      dailyLossBreakerTripped: true
    })

    applyStoreState({
      autoExecutionState: activeExecState,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
    )
    expect(unmaskedHtml).toContain('data-testid="kill-switch-banner"')
    expect(unmaskedHtml).toContain('data-kill-switch="active"')
    expect(unmaskedHtml).toContain('data-testid="toggle-kill-switch-btn"')
    expect(unmaskedHtml).toContain('data-testid="pending-confirm-queue"')
    expect(unmaskedHtml).toContain('data-testid="approve-order-btn-ord-pending-1"')
    expect(unmaskedHtml).toContain('data-testid="reject-order-btn-ord-pending-1"')
    expect(unmaskedHtml).toContain('data-testid="execution-config-card"')
    expect(unmaskedHtml).toContain('data-testid="new-rule-form"')
    expect(unmaskedHtml).toContain('data-testid="evaluate-rules-btn"')
    expect(unmaskedHtml).toContain('data-testid="auto-rules-table"')
    expect(unmaskedHtml).toContain('data-testid="execution-orders-table"')
    expect(unmaskedHtml).toContain('data-testid="execution-audit-log"')
    expect(unmaskedHtml).toContain('8,362,517')

    // Idle kill switch state check
    applyStoreState({
      autoExecutionState: makeAutoExecutionStateWithCanary({ killSwitchActive: false }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const idleHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
    )
    expect(idleHtml).toContain('data-kill-switch="idle"')

    // Privacy Blur ON: zero leakage of 8362517 across config inputs, pending queue, rules, order book, and audit log
    applyStoreState({
      autoExecutionState: activeExecState,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
    )
    expect(maskedHtml).toContain('type="password"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
  })

  it('ShortTermTradingView Paper Account tab renders KPIs, T+1 Positions, Quick Paper Ticket, Reset CTA, and strictly masks 8362517', () => {
    const execState = makeAutoExecutionStateWithCanary()
    applyStoreState({
      autoExecutionState: execState,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'paper' })
    )
    expect(unmaskedHtml).toContain('data-testid="paper-account-kpis"')
    expect(unmaskedHtml).toContain('data-testid="paper-positions-table"')
    expect(unmaskedHtml).toContain('data-paper-symbol="300750"')
    expect(unmaskedHtml).toContain('data-testid="quick-paper-order-form"')
    expect(unmaskedHtml).toContain('data-testid="submit-paper-order-btn"')
    expect(unmaskedHtml).toContain('data-testid="reset-paper-btn"')
    expect(unmaskedHtml).toContain('8,362,517')

    // Privacy Blur ON: zero leakage of 8362517 in paper cash, holdings, equity, PnL, or positions
    applyStoreState({
      autoExecutionState: execState,
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(ShortTermTradingView, { initialSubTab: 'paper' })
    )
    expect(maskedHtml).toContain('type="password"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
  })

  it('Sidebar wires short_term nav item directly after intel and CommandPaletteModal exposes short_term jump command', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      activeView: 'short_term',
      activeModal: 'command_palette'
    })
    setRendererLocale('en')

    const sidebarHtml = renderToStaticMarkup(React.createElement(Sidebar))
    expect(sidebarHtml).toContain('data-nav-id="intel"')
    expect(sidebarHtml).toContain('data-nav-id="short_term"')
    expect(sidebarHtml).toContain('Short-Term &amp; Auto-Trade')
    const intelIdx = sidebarHtml.indexOf('data-nav-id="intel"')
    const shortTermIdx = sidebarHtml.indexOf('data-nav-id="short_term"')
    const settingsIdx = sidebarHtml.indexOf('data-nav-id="settings"')
    expect(shortTermIdx).toBeGreaterThan(intelIdx)
    expect(settingsIdx).toBeGreaterThan(shortTermIdx)

    const paletteHtml = renderToStaticMarkup(React.createElement(CommandPaletteModal))
    expect(paletteHtml).toContain('Open Short-Term &amp; Auto-Trading')
  })

  it('renders all v0.13 UI surfaces cleanly in English with zero Han characters or unresolved interpolation slots', () => {
    const han = /\p{Script=Han}/u
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      shortTermSentiment: makeSentimentWithCanary(),
      autoExecutionState: makeAutoExecutionStateWithCanary({ killSwitchActive: false }),
      activeModal: 'command_palette',
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const surfaces = [
      renderToStaticMarkup(
        React.createElement(KlineOverlayChart, {
          data: makeSampleOhlcv(),
          chipData: makeChipDataWithCanary(30),
          loading: false,
          syncing: false,
          privacyBlur: false,
          onSync: () => {}
        })
      ),
      renderToStaticMarkup(
        React.createElement(ShortTermTradingView, { initialSubTab: 'sentiment' })
      ),
      renderToStaticMarkup(React.createElement(ShortTermTradingView, { initialSubTab: 'lhb' })),
      renderToStaticMarkup(
        React.createElement(ShortTermTradingView, { initialSubTab: 'auto_orders' })
      ),
      renderToStaticMarkup(React.createElement(ShortTermTradingView, { initialSubTab: 'paper' })),
      renderToStaticMarkup(React.createElement(Sidebar)),
      renderToStaticMarkup(React.createElement(CommandPaletteModal))
    ]

    for (const html of surfaces) {
      expect(html).not.toMatch(han)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    expect(surfaces[0]).toContain('Chip Distribution (CYQ)')
    expect(surfaces[0]).toContain('Breakout &amp; Profit Locked')
    expect(surfaces[1]).toContain('Short-Term &amp; Auto-Trading')
    expect(surfaces[1]).toContain('Fermentation (Uptrend)')
    expect(surfaces[2]).toContain('Dragon-Tiger &amp; Hot Money')
    expect(surfaces[3]).toContain('Execution Risk Guardrails &amp; Loopback Bridge')
    expect(surfaces[3]).toContain('Approve &amp; Dispatch')
    expect(surfaces[4]).toContain('Isolated Paper Account')
    expect(surfaces[4]).toContain('Reset Paper Account')
  })
})
