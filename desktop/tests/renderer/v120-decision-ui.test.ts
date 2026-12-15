import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DECLARATIVE_STRATEGY_IDS,
  type DeclarativeStrategyEvaluation,
  type FundamentalsSnapshotRecord,
  type InstrumentDataQualityCard,
  type InstrumentDossierData,
  type InstrumentStrategiesAndPatternsResult,
  type McpActionAuditRecord,
  type McpPendingApprovalRecord,
  type McpSettingsRecord,
  type McpStatusSnapshot,
  type ResearchSessionDetail,
  type ResearchSessionRecord,
  type SignalReassessmentItem,
  type StrategyCalibrationAndReassessmentResult
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  INITIAL_SECURITY_STATUS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import App, { McpApprovalModal } from '../../src/renderer/App'
import { V5SettingsSections } from '../../src/renderer/components/settings/V5SettingsSections'
import {
  AssetReviewDrawer,
  buildRedactedReportCardSvg,
  exportRedactedReportCardPng
} from '../../src/renderer/components/modals/AssetReviewDrawer'
import { AgentDecisionWorkbench } from '../../src/renderer/components/v7/AgentDecisionWorkbench'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u

function applyStoreState(patch: Partial<ReturnType<typeof useAppStore.getInitialState>>): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function makeApproval(
  overrides: Partial<McpPendingApprovalRecord> = {}
): McpPendingApprovalRecord {
  return {
    approvalId: 'appr-v120-1',
    toolName: 'reverse_ledger_transaction',
    actionSummary: 'Reverse brokerage settlement entry 8362517 CNY',
    impactDetail: 'Reverses BUY order for 600519 worth 8362517 CNY in account Private-8362517.',
    riskLevel: 'critical',
    requestedAt: '2026-12-14T05:00:00.000Z',
    expiresAt: '2026-12-14T05:01:00.000Z',
    status: 'pending',
    ...overrides
  }
}

function makeMcpSettings(overrides: Partial<McpSettingsRecord> = {}): McpSettingsRecord {
  return {
    enabled: true,
    accessMode: 'full_control',
    httpEnabled: true,
    httpPort: 19450,
    hasHttpToken: true,
    permissionEpoch: 4,
    stdioBridgeCommand: 'node mcp-stdio-bridge.js',
    stdioBridgeAvailable: true,
    offlineBoundaryNote: 'Localhost only.',
    ...overrides
  }
}

function makeMcpStatus(overrides: Partial<McpStatusSnapshot> = {}): McpStatusSnapshot {
  return {
    enabled: true,
    runningHttp: true,
    httpUrl: 'http://127.0.0.1:19450',
    accessMode: 'full_control',
    permissionEpoch: 4,
    activeRequests: 0,
    lastRequestAt: '2026-12-14T05:00:00.000Z',
    blockedByLockCount: 0,
    ...overrides
  }
}

function makeAuditRecords(): McpActionAuditRecord[] {
  return [
    {
      id: 'audit-1',
      toolName: 'reverse_ledger_transaction',
      accessMode: 'full_control',
      category: 'destructive',
      outcome: 'approval_approved',
      summary: 'Approved reversal after pre-action backup; canary 8362517 masked under blur',
      backupPath: 'D:\\backups\\pre-action-8362517.db',
      createdAt: '2026-12-14T05:02:10.000Z'
    },
    {
      id: 'audit-2',
      toolName: 'upsert_watchlist_item',
      accessMode: 'full_control',
      category: 'write',
      outcome: 'allowed',
      summary: 'Updated target price for 600519',
      backupPath: null,
      createdAt: '2026-12-14T05:01:05.000Z'
    },
    {
      id: 'audit-3',
      toolName: 'reset_demo_ledger',
      accessMode: 'full_control',
      category: 'destructive',
      outcome: 'approval_rejected',
      summary: 'Rejected destructive reset by user',
      backupPath: null,
      createdAt: '2026-12-14T04:58:00.000Z'
    }
  ]
}

function makeDossier(overrides: Partial<InstrumentDossierData> = {}): InstrumentDossierData {
  const symbol = overrides.symbol ?? '600519'
  const market = overrides.market ?? 'CN_A'
  return {
    symbol,
    name: overrides.name ?? 'Kweichow Moutai',
    market,
    currency: overrides.currency ?? (market === 'JP' ? 'JPY' : 'CNY'),
    priceUnit: 'share',
    assetClass: market === 'JP' ? 'equity_global' : 'equity_cn',
    assetId: `asset-${symbol}`,
    instrumentId: `inst-${symbol}`,
    watchlistItem: null,
    positionSummary: null,
    assetReview: null,
    signals: [],
    reports: [],
    latestReportDiff: null,
    multiLensConsensus: {
      symbol,
      market,
      lensCount: 2,
      consensusState: 'unanimous_bullish',
      buyCount: 2,
      watchCount: 0,
      sellCount: 0,
      avgScore: 81,
      minScore: 78,
      maxScore: 84,
      scoreSpread: 6,
      signals: []
    },
    matchedIntelItems: [],
    ...overrides
  }
}

function makeFundamentals(): FundamentalsSnapshotRecord {
  return {
    symbol: '600519',
    market: 'CN_A',
    name: 'Kweichow Moutai',
    currency: 'CNY',
    peTtm: 18.45,
    peDynamic: 16.8,
    pbRatio: 6.2,
    dividendYieldPct: 3.48,
    roePct: 31.25,
    totalMarketCap: 8362517,
    floatMarketCap: 8362517,
    valuationBand: 'undervalued',
    source: 'eastmoney_push2',
    offlineFallback: false,
    fetchedAt: '2026-12-14T04:00:00.000Z'
  }
}

function makeDataQuality(): InstrumentDataQualityCard {
  return {
    symbol: '600519',
    market: 'CN_A',
    identityKey: 'CN_A:SH:stock:600519',
    quoteStatus: 'fresh',
    quoteAsOf: '2026-12-14',
    ohlcvConfirmedCount: 180,
    ohlcvProvisionalExcluded: 0,
    ohlcvAdjMode: 'qfq',
    ohlcvSplitJumpClean: true,
    fundamentalsCoverage: '5/5',
    fundamentalsStatus: 'fresh',
    capitalFlowStatus: 'available',
    overallConfidence: 'high',
    warnings: [],
    generatedAt: '2026-12-14T04:00:00.000Z'
  }
}

function makeResearchSessions(): ResearchSessionRecord[] {
  return [
    {
      id: 'sess-600519-1',
      identityKey: 'CN_A:SH:stock:600519',
      symbol: '600519',
      market: 'CN_A',
      title: 'Pullback staging plan 8362517',
      strategyLens: 'rebalance_value',
      privacyMode: 'privacy_ratio_only',
      messageCount: 4,
      createdAt: '2026-12-14T04:00:00.000Z',
      updatedAt: '2026-12-14T05:00:00.000Z'
    },
    {
      id: 'sess-600519-2',
      identityKey: 'CN_A:SH:stock:600519',
      symbol: '600519',
      market: 'CN_A',
      title: 'Dividend safety check',
      strategyLens: 'dividend_cashflow',
      privacyMode: 'privacy_ratio_only',
      messageCount: 2,
      createdAt: '2026-12-13T04:00:00.000Z',
      updatedAt: '2026-12-13T05:00:00.000Z'
    },
    {
      id: 'sess-aapl-other',
      identityKey: 'US:NASDAQ:stock:AAPL',
      symbol: 'AAPL',
      market: 'US',
      title: 'UNRELATED_AAPL_SESSION_SHOULD_NOT_SHOW',
      strategyLens: 'quality_growth',
      privacyMode: 'privacy_ratio_only',
      messageCount: 3,
      createdAt: '2026-12-14T03:00:00.000Z',
      updatedAt: '2026-12-14T03:30:00.000Z'
    }
  ]
}

function makeActiveSession(session: ResearchSessionRecord): ResearchSessionDetail {
  return {
    session,
    messages: [
      {
        id: 'msg-1',
        sessionId: session.id,
        role: 'user',
        content: 'Should I add 8362517 CNY if 600519 pulls back to MA20?',
        promptHash: 'hash-1',
        provider: 'claude',
        warnings: [],
        createdAt: '2026-12-14T04:55:00.000Z'
      },
      {
        id: 'msg-2',
        sessionId: session.id,
        role: 'assistant',
        content: 'Scale in across three tranches; avoid deploying 8362517 at once.',
        promptHash: 'hash-1',
        provider: 'claude',
        warnings: ['Verify cash reserve above 8362517 threshold'],
        createdAt: '2026-12-14T04:56:00.000Z'
      }
    ]
  }
}

function makeInstrumentStrategies(
  overrides: Partial<InstrumentStrategiesAndPatternsResult> = {}
): InstrumentStrategiesAndPatternsResult {
  const categories: Record<
    DeclarativeStrategyEvaluation['strategyId'],
    DeclarativeStrategyEvaluation['category']
  > = {
    ma_golden_cross: 'trend',
    rsi_mean_reversion: 'mean_reversion',
    volume_breakout: 'breakout',
    shrink_pullback: 'trend',
    bollinger_squeeze: 'breakout',
    turtle_donchian: 'trend',
    vcp_breakout: 'breakout',
    growth_quality: 'fundamental',
    low_vol_dividend: 'fundamental',
    portfolio_rebalance: 'portfolio',
    vcp_volatility_contraction: 'breakout',
    bollinger_squeeze_release: 'breakout',
    turtle_donchian_breakout: 'breakout',
    shrink_volume_pullback: 'trend',
    bottom_volume_accumulation: 'mean_reversion',
    box_range_oscillation: 'mean_reversion',
    one_yang_three_yin: 'breakout',
    chan_divergence_pivot: 'mean_reversion',
    wave_impulse_pullback: 'trend',
    momentum_quality_rank: 'fundamental',
    dragon_head_leader: 'trend',
    expectation_repricing_catalyst: 'breakout'
  }
  const strategies: DeclarativeStrategyEvaluation[] = DECLARATIVE_STRATEGY_IDS.map((id, idx) => ({
    strategyId: id,
    name: `Rule ${id.replace(/_/g, ' ')}`,
    category: categories[id],
    triggered: id === 'ma_golden_cross' || id === 'portfolio_rebalance',
    score: id === 'ma_golden_cross' ? 84 : id === 'portfolio_rebalance' ? 78 : 42 + idx,
    confidence: id === 'growth_quality' ? 'low' : 'high',
    evidence:
      id === 'ma_golden_cross'
        ? ['MA5 crossed above MA20 with confirmed close; ref 8362517']
        : id === 'portfolio_rebalance'
          ? ['Underweight vs target weight by 350 bps']
          : [],
    invalidation: `Close below 20D support (${id})`,
    missingDataNotes:
      id === 'growth_quality' ? ['Fundamentals ROE snapshot stale for 8362517'] : []
  }))

  return {
    symbol: '600519',
    market: 'CN_A',
    asOfDate: '2026-12-14',
    confirmedBarCount: 180,
    strategies,
    patterns: [
      {
        patternId: 'hammer',
        name: 'Bullish Hammer',
        barDate: '2026-12-13',
        bias: 'bullish',
        strength: 'strong',
        confirmedVolume: true,
        description: 'Long lower shadow after pullback near support 8362517'
      },
      {
        patternId: 'volume_breakout_bar',
        name: 'Volume Breakout Bar',
        barDate: '2026-12-14',
        bias: 'bullish',
        strength: 'strong',
        confirmedVolume: true,
        description: 'Closed above 20-day high on 1.8x volume'
      }
    ],
    fundamentalsUsed: true,
    generatedAt: '2026-12-14T05:00:00.000Z',
    ...overrides
  }
}

function makeCalibrationAndReassessment(
  overrides: Partial<StrategyCalibrationAndReassessmentResult> = {}
): StrategyCalibrationAndReassessmentResult {
  const reassessments: SignalReassessmentItem[] = [
    {
      signalId: 'sig-keep',
      symbol: '600519',
      market: 'CN_A',
      previousAction: 'buy',
      recommendedStatus: 'keep_active',
      reasons: ['Price tracks thesis smoothly above MA20'],
      currentPrice: 1520.5,
      evaluatedAt: '2026-12-14T05:00:00.000Z'
    },
    {
      signalId: 'sig-target',
      symbol: '510300',
      market: 'CN_ETF',
      previousAction: 'strong_buy',
      recommendedStatus: 'target_reached',
      reasons: ['Reached target price band'],
      currentPrice: 4.18,
      evaluatedAt: '2026-12-14T05:00:00.000Z'
    },
    {
      signalId: 'sig-stop',
      symbol: 'AAPL',
      market: 'US',
      previousAction: 'buy',
      recommendedStatus: 'stop_breached',
      reasons: ['Closed below stop-loss guardrail 8362517'],
      currentPrice: 8362517,
      evaluatedAt: '2026-12-14T05:00:00.000Z'
    },
    {
      signalId: 'sig-stale',
      symbol: '00700',
      market: 'HK',
      previousAction: 'watch',
      recommendedStatus: 'stale_review',
      reasons: ['Signal age exceeded 30-day review window'],
      currentPrice: 398.2,
      evaluatedAt: '2026-12-14T05:00:00.000Z'
    },
    {
      signalId: 'sig-weak',
      symbol: '7203.T',
      market: 'JP',
      previousAction: 'buy',
      recommendedStatus: 'thesis_weakened',
      reasons: ['Adverse drift exceeded 12% from entry'],
      currentPrice: 2410,
      evaluatedAt: '2026-12-14T05:00:00.000Z'
    }
  ]

  return {
    credibility: {
      computedAt: '2026-12-14T05:00:00.000Z',
      priorHitRatePct: 50,
      priorWeightN: 10,
      resetSupported: true,
      buckets: [
        {
          strategyLens: 'rebalance_value',
          totalSamples: 18,
          evaluatedSamples: 15,
          rawHitRatePct: 73.3,
          smoothedHitRatePct: 64.0,
          avgExcessReturnBps: 420,
          suggestedWeight: 1.14,
          isSampleSufficient: true,
          rationale: 'Consistent excess alpha across 15 evaluated signals; ref 8362517'
        },
        {
          strategyLens: 'quality_growth',
          totalSamples: 6,
          evaluatedSamples: 4,
          rawHitRatePct: 75.0,
          smoothedHitRatePct: 57.1,
          avgExcessReturnBps: 180,
          suggestedWeight: 1.0,
          isSampleSufficient: false,
          rationale: 'Below 10 evaluated samples; anchored at neutral weight.'
        },
        {
          strategyLens: 'trend_anti_chase',
          totalSamples: 14,
          evaluatedSamples: 12,
          rawHitRatePct: 33.3,
          smoothedHitRatePct: 40.9,
          avgExcessReturnBps: -210,
          suggestedWeight: 0.91,
          isSampleSufficient: true,
          rationale: 'Below prior hit rate; moderated weight.'
        },
        {
          strategyLens: 'crisis_hedge',
          totalSamples: 2,
          evaluatedSamples: 1,
          rawHitRatePct: 100,
          smoothedHitRatePct: 54.5,
          avgExcessReturnBps: null,
          suggestedWeight: 1.0,
          isSampleSufficient: false,
          rationale: 'Insufficient history.'
        },
        {
          strategyLens: 'dividend_cashflow',
          totalSamples: 11,
          evaluatedSamples: 10,
          rawHitRatePct: 60.0,
          smoothedHitRatePct: 55.0,
          avgExcessReturnBps: 140,
          suggestedWeight: 1.05,
          isSampleSufficient: true,
          rationale: 'Steady income discipline.'
        }
      ]
    },
    reassessments,
    ...overrides
  }
}

describe('v1.2.0 Wave 2 Track E — Full-Control Approval/Audit, Persistent Sessions, 10-Strategy/Pattern Card, Redacted PNG & Bayesian Calibration UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(useAppStore.getInitialState(), originalStoreInitial)
    setRendererLocale(originalStoreInitial.localeState.resolvedLocale)
    useAppStore.setState({
      ...originalStoreInitial,
      security: INITIAL_SECURITY_STATUS
    })
  })

  it('McpApprovalModal renders inside App for pending requests, distinguishes critical vs high risk, masks 8362517 under Privacy Blur, and wires store approval actions', async () => {
    const fixedNow = Date.parse('2026-12-14T05:00:15.000Z')
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      bootstrapped: true,
      mcpPendingApprovals: [makeApproval()],
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const appHtml = renderToStaticMarkup(React.createElement(App))
    expect(appHtml).toContain('data-testid="mcp-approval-modal"')
    expect(appHtml).toContain('Approve High-Risk Agent Action')
    expect(appHtml).toContain('reverse_ledger_transaction')
    expect(appHtml).toContain('Critical Risk')
    expect(appHtml).toContain('data-testid="mcp-approval-approve-btn"')
    expect(appHtml).toContain('data-testid="mcp-approval-reject-btn"')
    expect(appHtml).toContain('Approve &amp; Backup First')
    expect(appHtml).toContain('Reject Action')

    const deterministicHtml = renderToStaticMarkup(
      React.createElement(McpApprovalModal, { nowMs: fixedNow })
    )
    expect(deterministicHtml).toContain('Expires in 45s')
    expect(deterministicHtml).toContain('8362517')

    // High-risk variant + Privacy Blur ON: zero leakage of 8362517 canary
    applyStoreState({
      mcpPendingApprovals: [makeApproval({ riskLevel: 'high' })],
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(McpApprovalModal, { nowMs: fixedNow })
    )
    expect(maskedHtml).toContain('High Risk')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('Private-8362517')

    // Resolved / non-pending approvals hide the modal cleanly
    applyStoreState({
      mcpPendingApprovals: [makeApproval({ status: 'approved' })]
    })
    expect(renderToStaticMarkup(React.createElement(McpApprovalModal, { nowMs: fixedNow }))).toBe(
      ''
    )

    // Store pushMcpApprovalRequest & resolveMcpApproval wire IPC and refresh audit log
    const resolvedApproval = makeApproval({ status: 'approved' })
    const api = {
      resolveMcpApproval: vi.fn(async () => ({ ok: true as const, data: resolvedApproval })),
      listMcpActionAudit: vi.fn(async () => ({ ok: true as const, data: makeAuditRecords() }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    store.getState().pushMcpApprovalRequest(makeApproval())
    expect(store.getState().mcpPendingApprovals).toHaveLength(1)
    const res = await store.getState().resolveMcpApproval({
      approvalId: 'appr-v120-1',
      approved: true
    })
    expect(res?.ok).toBe(true)
    expect(api.resolveMcpApproval).toHaveBeenCalledWith({
      approvalId: 'appr-v120-1',
      approved: true
    })
    expect(store.getState().mcpPendingApprovals).toHaveLength(0)
    expect(api.listMcpActionAudit).toHaveBeenCalledOnce()
  })

  it('V5SettingsSections renders 3rd full_control access mode, amber guardrail banner, and destructive confirmation dialog', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      mcpSettings: makeMcpSettings({ accessMode: 'full_control' }),
      mcpStatus: makeMcpStatus({ accessMode: 'full_control' }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(V5SettingsSections, { initialFullControlConfirmOpen: true })
    )
    expect(html).toContain('data-testid="mcp-mode-privacy_ratio_only"')
    expect(html).toContain('data-testid="mcp-mode-full_amounts"')
    expect(html).toContain('data-testid="mcp-mode-full_control"')
    expect(html).toContain('Full Agent Control (Read + Write + Approval-Gated Destructive)')
    expect(html).toContain('data-testid="mcp-full-control-guardrail-banner"')
    expect(html).toContain('High-privilege mode:')
    expect(html).toContain('Mandatory guardrails remain active:')
    expect(html).toContain('data-testid="mcp-full-control-confirm-dialog"')
    expect(html).toContain('data-testid="mcp-full-control-confirm-btn"')
    expect(html).toContain('data-testid="mcp-full-control-cancel-btn"')

    // Switching back to privacy_ratio_only hides the full-control guardrail banner
    applyStoreState({
      mcpSettings: makeMcpSettings({ accessMode: 'privacy_ratio_only' }),
      mcpStatus: makeMcpStatus({ accessMode: 'privacy_ratio_only' })
    })
    const ratioHtml = renderToStaticMarkup(React.createElement(V5SettingsSections))
    expect(ratioHtml).not.toContain('data-testid="mcp-full-control-guardrail-banner"')
  })

  it('V5SettingsSections renders collapsible Agent Action Audit Log panel, handles empty/collapsed states, and masks 8362517 under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      mcpSettings: makeMcpSettings(),
      mcpStatus: makeMcpStatus(),
      mcpActionAudit: [],
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const emptyHtml = renderToStaticMarkup(React.createElement(V5SettingsSections))
    expect(emptyHtml).toContain('data-testid="mcp-audit-log-panel"')
    expect(emptyHtml).toContain('Local MCP Action Audit Log')
    expect(emptyHtml).toContain('data-testid="mcp-audit-log-empty"')
    expect(emptyHtml).toContain('No MCP tool invocations or approval decisions recorded yet.')

    // Populated audit rows
    applyStoreState({ mcpActionAudit: makeAuditRecords() })
    const populatedHtml = renderToStaticMarkup(React.createElement(V5SettingsSections))
    expect(populatedHtml).toContain('data-testid="mcp-audit-row-audit-1"')
    expect(populatedHtml).toContain('data-audit-category="destructive"')
    expect(populatedHtml).toContain('data-audit-outcome="approval_approved"')
    expect(populatedHtml).toContain('reverse_ledger_transaction')
    expect(populatedHtml).toContain('DESTRUCTIVE')
    expect(populatedHtml).toContain('approval approved')
    expect(populatedHtml).toContain('2026-12-14 05:02:10')
    expect(populatedHtml).toContain('8362517')

    // Collapsed state hides rows cleanly
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(V5SettingsSections, { initialMcpAuditOpen: false })
    )
    expect(collapsedHtml).toContain('data-testid="mcp-audit-log-panel"')
    expect(collapsedHtml).not.toContain('data-testid="mcp-audit-row-audit-1"')

    // Privacy Blur ON: summary canary 8362517 must not leak
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(React.createElement(V5SettingsSections))
    expect(maskedHtml).toContain('data-testid="mcp-audit-row-audit-1"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
  })

  it('AssetReviewDrawer renders Persistent Multi-Turn Research Sessions bar, filters strictly by symbol, masks 8362517 under Privacy Blur, and wires session store actions', async () => {
    const sessions = makeResearchSessions()
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      researchSessions: sessions,
      activeResearchSession: makeActiveSession(sessions[0]),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(unmaskedHtml).toContain('data-testid="dossier-sessions-bar"')
    expect(unmaskedHtml).toContain('Persistent Research Sessions')
    expect(unmaskedHtml).toContain('data-testid="dossier-new-session-btn"')
    expect(unmaskedHtml).toContain('New Session')
    expect(unmaskedHtml).toContain('data-testid="dossier-delete-session-btn"')
    expect(unmaskedHtml).toContain('Delete Session')
    expect(unmaskedHtml).toContain('data-testid="dossier-session-item-sess-600519-1"')
    expect(unmaskedHtml).toContain('4 messages')
    expect(unmaskedHtml).toContain('Pullback staging plan 8362517')
    expect(unmaskedHtml).toContain('data-testid="dossier-session-messages"')
    expect(unmaskedHtml).toContain('Scale in across three tranches; avoid deploying 8362517 at once.')
    expect(unmaskedHtml).not.toContain('UNRELATED_AAPL_SESSION_SHOULD_NOT_SHOW')

    // Privacy Blur ON: zero leakage of 8362517 in session titles, user turns, assistant turns, or warnings
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(maskedHtml).toContain('data-testid="dossier-sessions-bar"')
    expect(maskedHtml).toContain('data-testid="dossier-session-messages"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')

    // Store research session IPC wiring (persistSession + open + delete)
    const activeDetail = makeActiveSession(sessions[0])
    const api = {
      askSymbolFollowUp: vi.fn(async () => ({
        ok: true as const,
        data: {
          symbol: '600519',
          market: 'CN_A' as const,
          question: 'Test turn',
          promptText: 'PROMPT',
          answerText: 'ANSWER',
          provider: 'claude' as const,
          privacyMode: 'privacy_ratio_only' as const,
          lockedToSymbol: true,
          warnings: [],
          answeredAt: '2026-12-14T05:05:00.000Z',
          sessionId: 'sess-600519-1'
        }
      })),
      getResearchSession: vi.fn(async () => ({ ok: true as const, data: activeDetail })),
      listResearchSessions: vi.fn(async () => ({ ok: true as const, data: [sessions[0]] })),
      deleteResearchSession: vi.fn(async () => ({ ok: true as const, data: { deleted: true } }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    await store.getState().askSymbolFollowUp({
      symbol: '600519',
      market: 'CN_A',
      question: 'Test turn',
      sessionId: 'sess-600519-1',
      persistSession: true
    })
    expect(api.askSymbolFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-600519-1', persistSession: true })
    )
    expect(api.getResearchSession).toHaveBeenCalledWith({ sessionId: 'sess-600519-1' })
    expect(api.listResearchSessions).toHaveBeenCalledWith({ symbol: '600519', market: 'CN_A' })

    await store.getState().deleteResearchSession('sess-600519-1')
    expect(api.deleteResearchSession).toHaveBeenCalledWith({ sessionId: 'sess-600519-1' })
    expect(store.getState().activeResearchSession).toBeNull()
  })

  it('AssetReviewDrawer renders Declarative Strategies (22) & Confirmed Candlestick Patterns card, empty patterns fallback, and masks 8362517 under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier(),
      instrumentStrategies: makeInstrumentStrategies(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(html).toContain('data-testid="dossier-strategies-patterns-card"')
    expect(html).toContain('Declarative Local Strategies (22 Rules)')
    expect(html).toContain('Triggered 2/22')
    expect(html).toContain('data-testid="dossier-strategy-item-ma_golden_cross"')
    expect(html).toContain('data-testid="dossier-strategy-item-portfolio_rebalance"')
    expect(html).toContain('data-testid="dossier-strategy-item-growth_quality"')
    expect(html).toContain('Fundamentals ROE snapshot stale for 8362517')
    expect(html).toContain('Confirmed Candlestick Pattern Evidence')
    expect(html).toContain('data-pattern-id="hammer"')
    expect(html).toContain('Bullish Hammer')
    expect(html).toContain('data-pattern-id="volume_breakout_bar"')
    expect(html).toContain('Volume Breakout Bar')

    // Empty patterns renders locked noPatternsConfirmed message
    applyStoreState({
      instrumentStrategies: makeInstrumentStrategies({ patterns: [] })
    })
    const noPatternsHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(noPatternsHtml).toContain('data-testid="dossier-no-patterns"')
    expect(noPatternsHtml).toContain(
      'No confirmed candlestick patterns detected in recent completed daily bars.'
    )

    // Privacy Blur ON: zero leakage of 8362517 in strategy evidence, missing-data notes, or pattern descriptions
    applyStoreState({
      instrumentStrategies: makeInstrumentStrategies(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(maskedHtml).toContain('data-testid="dossier-strategies-patterns-card"')
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('8362517')
  })

  it('AssetReviewDrawer renders Export Redacted Report Card PNG CTA, produces strictly redacted Swiss SVG, and handles SSR export fallback cleanly', async () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' },
      instrumentDossierData: makeDossier({ name: 'Private Moutai 8362517' }),
      instrumentFundamentals: makeFundamentals(),
      instrumentDataQuality: makeDataQuality(),
      instrumentStrategies: makeInstrumentStrategies(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const overviewHtml = renderToStaticMarkup(
      React.createElement(AssetReviewDrawer, { initialTab: 'overview' })
    )
    expect(overviewHtml).toContain('data-testid="dossier-export-report-png-btn"')
    expect(overviewHtml).toContain('Export Research Card (PNG)')

    const unblurredSvg = buildRedactedReportCardSvg({
      title: 'Single-Instrument Research Dossier',
      symbol: '600519',
      name: 'Kweichow Moutai',
      marketLabel: 'CN A-Shares',
      asOfDate: '2026-12-14',
      privacyBlur: false,
      valuationBandLabel: 'Value / Low Band',
      peTtmLabel: 'P/E (TTM)',
      peTtmText: '18.45x',
      pbLabel: 'P/B',
      pbText: '6.20x',
      yieldLabel: 'TTM Yield',
      yieldText: '3.48%',
      roeLabel: 'ROE',
      roeText: '31.25%',
      qualityLabel: 'Data Quality & Source Confidence',
      qualityValue: 'High Confidence',
      confirmedBarsLabel: 'Confirmed Daily Bars',
      confirmedBarsValue: '180',
      strategiesTitle: 'Declarative Local Strategies (22 Rules)',
      triggeredStrategies: [{ name: 'MA Golden Cross', score: 84 }],
      patternsTitle: 'Confirmed Candlestick Pattern Evidence',
      confirmedPatterns: [{ name: 'Bullish Hammer', barDate: '2026-12-13', bias: 'bullish' }],
      noPatternsText: 'No confirmed candlestick patterns detected.',
      consensusLabel: 'Multi-Lens Consensus',
      consensusValue: 'Unanimous Bullish',
      disclaimerText: 'For information only.'
    })
    expect(unblurredSvg).toContain('<svg ')
    expect(unblurredSvg).toContain('600519')
    expect(unblurredSvg).toContain('18.45x')
    expect(unblurredSvg).toContain('MA Golden Cross')
    expect(unblurredSvg).toContain('Bullish Hammer')
    expect(unblurredSvg).not.toContain('8362517')
    expect(unblurredSvg).not.toMatch(EMOJI_RE)

    // Privacy Blur ON: symbol & name canary must never leak into exported SVG
    const blurredSvg = buildRedactedReportCardSvg({
      title: 'Single-Instrument Research Dossier',
      symbol: '8362517',
      name: 'Private Account 8362517',
      marketLabel: 'CN A-Shares',
      asOfDate: '2026-12-14',
      privacyBlur: true,
      valuationBandLabel: 'Value / Low Band',
      peTtmLabel: 'P/E (TTM)',
      peTtmText: '18.45x',
      pbLabel: 'P/B',
      pbText: '6.20x',
      yieldLabel: 'TTM Yield',
      yieldText: '3.48%',
      roeLabel: 'ROE',
      roeText: '31.25%',
      qualityLabel: 'Data Quality',
      qualityValue: 'High Confidence',
      confirmedBarsLabel: 'Confirmed Daily Bars',
      confirmedBarsValue: '180',
      strategiesTitle: 'Declarative Local Strategies (22 Rules)',
      triggeredStrategies: [],
      patternsTitle: 'Confirmed Candlestick Pattern Evidence',
      confirmedPatterns: [],
      noPatternsText: 'No patterns.',
      consensusLabel: 'Multi-Lens Consensus',
      consensusValue: 'Unanimous Bullish',
      disclaimerText: 'For information only.'
    })
    expect(blurredSvg).toContain('••••')
    expect(blurredSvg).not.toContain('8362517')
    expect(blurredSvg).not.toContain('Private Account')

    // Graceful SSR fallback when document/window are unavailable
    const exportResult = await exportRedactedReportCardPng(blurredSvg, 'test-card.png')
    expect(exportResult.method).toBe('ssr_noop')
    expect(exportResult.exported).toBe(false)
  })

  it('AgentDecisionWorkbench renders Bayesian Strategy Credibility Calibration table with neutral 1.00x fallback and masks 8362517 under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      strategyCalibration: makeCalibrationAndReassessment(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
    )
    expect(html).toContain('data-testid="strategy-calibration-panel"')
    expect(html).toContain('Bayesian Strategy Credibility Calibration')
    expect(html).toContain('Smoothed Hit Rate')
    expect(html).toContain('Suggested Weight')
    expect(html).toContain('data-testid="calibration-bucket-rebalance_value"')
    expect(html).toContain('data-sample-sufficient="true"')
    expect(html).toContain('1.14x')
    expect(html).toContain('64.00%')
    expect(html).toContain('data-testid="calibration-bucket-quality_growth"')
    expect(html).toContain('data-sample-sufficient="false"')
    expect(html).toContain('Insufficient samples (neutral 1.00x)')
    expect(html).toContain('1.00x')
    expect(html).toContain('8362517')

    // Privacy Blur ON: rationale canary 8362517 must be masked
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
    )
    expect(maskedHtml).toContain('data-testid="strategy-calibration-panel"')
    expect(maskedHtml).not.toContain('8362517')
  })

  it('AgentDecisionWorkbench renders Active Signal Reassessment panel for all 5 recommended statuses, empty state, and masks 8362517 under Privacy Blur', () => {
    applyStoreState({
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' },
      strategyCalibration: makeCalibrationAndReassessment(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    setRendererLocale('en')

    const html = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
    )
    expect(html).toContain('data-testid="signal-reassessment-panel"')
    expect(html).toContain('Active Signal Reassessment')
    expect(html).toContain('data-testid="signal-reassessment-row-sig-keep"')
    expect(html).toContain('Keep Active')
    expect(html).toContain('Target Reached')
    expect(html).toContain('Stop-Loss Breached')
    expect(html).toContain('Stale — Review Needed')
    expect(html).toContain('Thesis Weakened')
    expect(html).toContain('8362517')
    expect(html).toContain('8,362,517')

    // Privacy Blur ON: zero leakage of 8362517 in currentPrice or reasons
    applyStoreState({
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: true }
    })
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
    )
    expect(maskedHtml).toContain('data-testid="signal-reassessment-panel"')
    expect(maskedHtml).not.toContain('8362517')
    expect(maskedHtml).not.toContain('8,362,517')
    expect(maskedHtml).not.toContain('AAPL')

    // Empty reassessments renders locked reassessmentEmpty copy
    applyStoreState({
      strategyCalibration: makeCalibrationAndReassessment({ reassessments: [] }),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    })
    const emptyHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
    )
    expect(emptyHtml).toContain('data-testid="signal-reassessment-empty"')
    expect(emptyHtml).toContain('No active decision signals require reassessment right now.')
  })

  it('renders all v1.2.0 UI surfaces cleanly in English (zero Han, zero Emoji, zero unresolved interpolation) and in zh-CN', () => {
    const sessions = makeResearchSessions()
    const baseState = {
      bootstrapped: true,
      mcpPendingApprovals: [makeApproval()],
      mcpSettings: makeMcpSettings({ accessMode: 'full_control' }),
      mcpStatus: makeMcpStatus({ accessMode: 'full_control' }),
      mcpActionAudit: makeAuditRecords(),
      instrumentDossierRequest: { assetId: 'asset-600519', symbol: '600519', market: 'CN_A' as const },
      instrumentDossierData: makeDossier(),
      instrumentFundamentals: makeFundamentals(),
      instrumentDataQuality: makeDataQuality(),
      researchSessions: sessions,
      activeResearchSession: makeActiveSession(sessions[0]),
      instrumentStrategies: makeInstrumentStrategies(),
      strategyCalibration: makeCalibrationAndReassessment(),
      security: { ...INITIAL_SECURITY_STATUS, privacyBlur: false }
    }

    // English audit: zero Han, zero Emoji, zero unresolved {{...}}
    applyStoreState({
      ...baseState,
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' }
    })
    setRendererLocale('en')

    const enSurfaces = [
      renderToStaticMarkup(
        React.createElement(McpApprovalModal, { nowMs: Date.parse('2026-12-14T05:00:15.000Z') })
      ),
      renderToStaticMarkup(
        React.createElement(V5SettingsSections, { initialFullControlConfirmOpen: true })
      ),
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' })),
      renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
      )
    ]

    for (const html of enSurfaces) {
      expect(html).not.toMatch(HAN_RE)
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }

    // zh-CN audit: locked Chinese keys rendered, zero Emoji, zero unresolved {{...}}
    applyStoreState({
      ...baseState,
      localeState: { preference: 'zh-CN', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }
    })
    setRendererLocale('zh-CN')

    const zhSurfaces = [
      renderToStaticMarkup(
        React.createElement(McpApprovalModal, { nowMs: Date.parse('2026-12-14T05:00:15.000Z') })
      ),
      renderToStaticMarkup(
        React.createElement(V5SettingsSections, { initialFullControlConfirmOpen: true })
      ),
      renderToStaticMarkup(React.createElement(AssetReviewDrawer, { initialTab: 'overview' })),
      renderToStaticMarkup(
        React.createElement(AgentDecisionWorkbench, { configLoadedOverride: true })
      )
    ]

    for (const html of zhSurfaces) {
      expect(html).not.toMatch(EMOJI_RE)
      expect(html).not.toMatch(/\{\{[^}]+\}\}/)
    }
    expect(zhSurfaces[0]).toContain('确认授权 Agent 高危操作')
    expect(zhSurfaces[1]).toContain('全权托管模式')
    expect(zhSurfaces[1]).toContain('本地 MCP 操作审计日志')
    expect(zhSurfaces[2]).toContain('持久化多轮研究会话')
    expect(zhSurfaces[2]).toContain('本地声明式策略评估')
    expect(zhSurfaces[2]).toContain('导出研究决策卡片 (PNG)')
    expect(zhSurfaces[3]).toContain('策略可信度贝叶斯校准')
    expect(zhSurfaces[3]).toContain('生效中信号状态重评')
  })
})
