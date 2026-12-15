import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BackupSandboxDrillResult,
  DecisionSignalRecord,
  DecisionSignalStatsResult,
  FourBucketLiquidityResult,
  GithubUpdateCheckResult,
  LocalAgentConfigRecord,
  PickCustomAgentCliResult,
  PickEncryptedBackupFileResult,
  PortfolioRiskExposureResult,
  ReconciliationStatusResult,
  ResearchArtifactRecord,
  WatchlistNextActionItem,
  WaterfallAndHealthBundle
} from '../../src/shared/types/domain'
import type { FolioApi, IpcResult, RunLocalAgentAnalysisResult } from '../../src/shared/types/ipc'
import {
  INITIAL_SECURITY_STATUS,
  createAppStore,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { RiskExposureBar } from '../../src/renderer/components/v7/RiskExposureBar'
import { AttributionAndBucketsSection } from '../../src/renderer/components/v7/AttributionAndBucketsSection'
import {
  AgentDecisionWorkbench,
  resolveCopyPromptTarget
} from '../../src/renderer/components/v7/AgentDecisionWorkbench'
import { V7SettingsSections, isAllowedGithubReleaseUrl } from '../../src/renderer/components/v7/V7SettingsSections'
import { resolveReconciliationFormSeed } from '../../src/renderer/components/v7/ReconciliationLockPanel'
import { CsvImportModal } from '../../src/renderer/components/modals/CsvImportModal'

function makeRiskExposureFixture(mode: 'unavailable' | 'normal'): PortfolioRiskExposureResult {
  if (mode === 'unavailable') {
    return {
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      overallStatus: 'unavailable',
      valuationComplete: false,
      fxQualityComplete: false,
      totalValuedAssetsBaseMinor: 100_000_00,
      flags: [
        {
          id: 'single_concentration',
          title: '单标集中度',
          status: 'unavailable',
          metricText: '待补行情',
          thresholdText: '关注 ≥25% · 预警 ≥35%',
          detail: '存在缺价或缺汇率持仓，暂无法确认真实集中度',
          affectedSymbols: ['AAPL']
        },
        {
          id: 'category_concentration',
          title: '资产类别集中度',
          status: 'unavailable',
          metricText: '待补行情',
          thresholdText: '关注 ≥55% · 预警 ≥70%',
          detail: '估值口径不完整',
          affectedSymbols: []
        },
        {
          id: 'drawdown',
          title: '组合回撤',
          status: 'warning',
          metricText: '-12.40%',
          thresholdText: '关注 ≥10% · 预警 ≥20%',
          detail: '距前期净值高点回撤 12.40%',
          affectedSymbols: []
        },
        {
          id: 'stop_loss_or_target',
          title: '止损/目标价预警',
          status: 'normal',
          metricText: '0 项触发',
          thresholdText: '任意触发即提示',
          detail: '当前无触发止损或目标价的标的',
          affectedSymbols: []
        },
        {
          id: 'defensive_ai_signal',
          title: 'AI 防御信号',
          status: 'unavailable',
          metricText: '暂无研报',
          thresholdText: '存在活跃减仓/卖出即关注',
          detail: '尚未生成本地 Agent 研报信号',
          affectedSymbols: []
        },
        {
          id: 'price_fx_quality',
          title: '行情与汇率质量',
          status: 'unavailable',
          metricText: '1 缺价 · 1 缺汇率',
          thresholdText: '全部最新且无缺价缺汇率',
          detail: '请刷新行情或手动补齐报价与汇率',
          affectedSymbols: ['AAPL']
        }
      ],
      marketExposure: [
        { key: 'US', label: '美股', valueBaseMinor: 98_000_00, weightBps: 9800, holdingCount: 2 },
        { key: 'GOLD_CN', label: '国内金', valueBaseMinor: 2_000_00, weightBps: 200, holdingCount: 1 }
      ],
      currencyExposure: [
        { key: 'USD', label: 'USD', valueBaseMinor: 98_000_00, weightBps: 9800, holdingCount: 2 },
        { key: 'CNY', label: 'CNY', valueBaseMinor: 2_000_00, weightBps: 200, holdingCount: 1 }
      ],
      assetClassExposure: [
        { key: 'equity_us', label: '美股权益', valueBaseMinor: 98_000_00, weightBps: 9800, holdingCount: 2 }
      ]
    }
  }

  return {
    scope: 'investment',
    groupScopeKey: 'ALL',
    asOfDate: '2026-12-12',
    baseCurrency: 'CNY',
    overallStatus: 'normal',
    valuationComplete: true,
    fxQualityComplete: true,
    totalValuedAssetsBaseMinor: 250_000_00,
    flags: [
      {
        id: 'single_concentration',
        title: '单标集中度',
        status: 'normal',
        metricText: '18.50%',
        thresholdText: '关注 ≥25% · 预警 ≥35%',
        detail: '最大单标占比处于健康区间',
        affectedSymbols: []
      },
      {
        id: 'category_concentration',
        title: '资产类别集中度',
        status: 'normal',
        metricText: '42.00%',
        thresholdText: '关注 ≥55% · 预警 ≥70%',
        detail: '大类分布均衡',
        affectedSymbols: []
      },
      {
        id: 'drawdown',
        title: '组合回撤',
        status: 'normal',
        metricText: '-3.10%',
        thresholdText: '关注 ≥10% · 预警 ≥20%',
        detail: '回撤可控',
        affectedSymbols: []
      },
      {
        id: 'stop_loss_or_target',
        title: '止损/目标价预警',
        status: 'normal',
        metricText: '0 项触发',
        thresholdText: '任意触发即提示',
        detail: '无触发',
        affectedSymbols: []
      },
      {
        id: 'defensive_ai_signal',
        title: 'AI 防御信号',
        status: 'normal',
        metricText: '0 条减仓/卖出',
        thresholdText: '存在活跃减仓/卖出即关注',
        detail: '无防御信号',
        affectedSymbols: []
      },
      {
        id: 'price_fx_quality',
        title: '行情与汇率质量',
        status: 'normal',
        metricText: '100.0% 完整',
        thresholdText: '全部最新且无缺价缺汇率',
        detail: '行情与汇率完整有效',
        affectedSymbols: []
      }
    ],
    marketExposure: [
      { key: 'CN_ETF', label: '场内ETF', valueBaseMinor: 150_000_00, weightBps: 6000, holdingCount: 3 },
      { key: 'US', label: '美股', valueBaseMinor: 100_000_00, weightBps: 4000, holdingCount: 2 }
    ],
    currencyExposure: [
      { key: 'CNY', label: 'CNY', valueBaseMinor: 150_000_00, weightBps: 6000, holdingCount: 3 },
      { key: 'USD', label: 'USD', valueBaseMinor: 100_000_00, weightBps: 4000, holdingCount: 2 }
    ],
    assetClassExposure: []
  }
}

function makeResearchReportFixture(): ResearchArtifactRecord {
  return {
    id: 'rep-v7-1',
    profile: 'real',
    provider: 'manual_paste',
    modelLabel: 'SENTINEL-MODEL-LABEL-999',
    strategyLens: 'rebalance_value',
    scope: 'investment',
    groupScopeKey: 'ALL',
    privacyMode: 'full_amounts',
    asOfDate: '2026-12-12',
    title: '个人核心组合估值再平衡复盘-SECRET-TITLE-888',
    summary: '组合整体现金垫 654321 CNY 充足，但单一科技成长标的存在过热偏离。',
    payload: {
      schemaVersion: 1,
      title: '个人核心组合估值再平衡复盘-SECRET-TITLE-888',
      summary: '组合整体现金垫 654321 CNY 充足，但单一科技成长标的存在过热偏离。',
      marketRegime: '结构分化震荡-REGIME',
      portfolioDiagnosis: ['核心宽基占比稳定-DIAG', '单标科技敞口偏高'],
      actionPlan: ['优先使用增量资金补配低估值红利资产-PLAN'],
      riskWarnings: ['外币资产集中度偏高-WARN'],
      signals: [
        {
          symbol: 'SYM-SECRET-510300',
          name: 'NAME-SECRET-沪深300ETF',
          market: 'CN_ETF',
          rawScore: 88,
          adjustedScore: 58,
          rawAction: 'strong_buy',
          finalAction: 'watch',
          guardrailApplied: true,
          guardrailReason: '行情存在滞后且单标接近上限-GUARDRAIL',
          confidence: 'medium',
          horizonDays: 30,
          thesis: '估值处于历史中低分位-THESIS-777',
          catalysts: ['分红率提升-CATALYST'],
          risks: ['盈利复苏斜率不及预期-RISK'],
          invalidationCondition: '跌破关键支撑位-INVALIDATION',
          entryPriceScaled: 3_850_000,
          targetPriceScaled: 4_500_000,
          stopLossPriceScaled: 3_500_000
        }
      ],
      disclaimer: 'IMPORTED-SENTINEL-DISCLAIMER-444'
    },
    rawResponseText: null,
    promptHash: 'abc123',
    signalCount: 1,
    createdAt: '2026-12-12T10:00:00Z'
  }
}

function makeDecisionSignalFixture(): DecisionSignalRecord {
  return {
    id: 'sig-opaque-1',
    reportId: 'rep-v7-1',
    symbol: 'SYM-SECRET-510300',
    name: 'NAME-SECRET-沪深300ETF',
    market: 'CN_ETF',
    strategyLens: 'rebalance_value',
    rawScore: 88,
    adjustedScore: 58,
    rawAction: 'strong_buy',
    finalAction: 'watch',
    guardrailApplied: true,
    guardrailReason: '行情存在滞后且单标接近上限',
    confidence: 'medium',
    thesis: '估值处于历史中低分位',
    invalidationCondition: '跌破关键支撑位',
    status: 'active',
    statusReason: null,
    supersededBySignalId: null,
    entryDate: '2026-12-01',
    entryPriceScaled: 3_850_000,
    targetPriceScaled: 4_500_000,
    stopLossPriceScaled: 3_500_000,
    expiresAtDate: '2026-12-31',
    outcomes: {
      '3d': {
        horizon: '3d',
        targetDate: '2026-12-04',
        observedDate: '2026-12-04',
        observedPriceScaled: 3_927_000,
        returnBps: 200,
        verdict: 'hit',
        evaluatedAt: '2026-12-12T10:00:00Z'
      },
      '7d': {
        horizon: '7d',
        targetDate: '2026-12-08',
        observedDate: '2026-12-08',
        observedPriceScaled: 3_965_500,
        returnBps: 300,
        verdict: 'hit',
        evaluatedAt: '2026-12-12T10:00:00Z'
      },
      '30d': {
        horizon: '30d',
        targetDate: '2026-12-31',
        observedDate: null,
        observedPriceScaled: null,
        returnBps: null,
        verdict: 'pending',
        evaluatedAt: null
      },
      '60d': {
        horizon: '60d',
        targetDate: '2027-01-30',
        observedDate: null,
        observedPriceScaled: null,
        returnBps: null,
        verdict: 'pending',
        evaluatedAt: null
      }
    },
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-12T10:00:00Z'
  }
}

function makeStatsFixture(): DecisionSignalStatsResult {
  const emptyBucket = (key: string) => ({
    key,
    totalSignals: 0,
    evaluatedCount: 0,
    hitCount: 0,
    missCount: 0,
    neutralCount: 0,
    pendingCount: 0,
    hitRateBps: null,
    avgReturnBps: null
  })
  return {
    totalSignals: 1,
    activeCount: 1,
    byHorizon: {
      '3d': {
        key: '3d',
        totalSignals: 1,
        evaluatedCount: 1,
        hitCount: 1,
        missCount: 0,
        neutralCount: 0,
        pendingCount: 0,
        hitRateBps: 10000,
        avgReturnBps: 200
      },
      '7d': {
        key: '7d',
        totalSignals: 1,
        evaluatedCount: 1,
        hitCount: 1,
        missCount: 0,
        neutralCount: 0,
        pendingCount: 0,
        hitRateBps: 10000,
        avgReturnBps: 300
      },
      '30d': {
        key: '30d',
        totalSignals: 1,
        evaluatedCount: 0,
        hitCount: 0,
        missCount: 0,
        neutralCount: 0,
        pendingCount: 1,
        hitRateBps: null,
        avgReturnBps: null
      },
      '60d': {
        key: '60d',
        totalSignals: 1,
        evaluatedCount: 0,
        hitCount: 0,
        missCount: 0,
        neutralCount: 0,
        pendingCount: 1,
        hitRateBps: null,
        avgReturnBps: null
      }
    },
    byAction: {
      strong_buy: emptyBucket('strong_buy'),
      buy: emptyBucket('buy'),
      watch: {
        key: 'watch',
        totalSignals: 1,
        evaluatedCount: 1,
        hitCount: 1,
        missCount: 0,
        neutralCount: 0,
        pendingCount: 0,
        hitRateBps: 10000,
        avgReturnBps: 250
      },
      reduce: emptyBucket('reduce'),
      sell: emptyBucket('sell')
    },
    byStrategyLens: {
      rebalance_value: {
        key: 'rebalance_value',
        totalSignals: 1,
        evaluatedCount: 1,
        hitCount: 1,
        missCount: 0,
        neutralCount: 0,
        pendingCount: 0,
        hitRateBps: 10000,
        avgReturnBps: 250
      },
      quality_growth: emptyBucket('quality_growth'),
      trend_anti_chase: emptyBucket('trend_anti_chase'),
      crisis_hedge: emptyBucket('crisis_hedge'),
      dividend_cashflow: emptyBucket('dividend_cashflow')
    }
  }
}

const originalInitialSecurity = useAppStore.getInitialState().security

function setPrivacyBlurState(enabled: boolean): void {
  const nextSecurity = { ...INITIAL_SECURITY_STATUS, privacyBlur: enabled }
  useAppStore.setState({ security: nextSecurity })
  // Zustand v5's useSyncExternalStore reads initialState during React renderToStaticMarkup;
  // keep initialState.security in sync for SSR test assertions and restore in afterEach.
  useAppStore.getInitialState().security = nextSecurity
}

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.getInitialState().security = originalInitialSecurity
  useAppStore.setState({
    security: INITIAL_SECURITY_STATUS
  })
})

describe('v0.7 Renderer UI Components & Store Integration', () => {
  it('RiskExposureBar strictly distinguishes unavailable from normal and shows 本地 AI 信号 / 暂无研报 for missing AI report', () => {
    const unavailableHtml = renderToStaticMarkup(
      React.createElement(RiskExposureBar, {
        dataOverride: makeRiskExposureFixture('unavailable')
      })
    )
    expect(unavailableHtml).toContain('综合状态：不可用/待补行情')
    expect(unavailableHtml).toContain('估值或汇率不完整 · 不冒充正常')
    expect(unavailableHtml).toContain('data-risk-flag-id="price_fx_quality"')
    expect(unavailableHtml).toContain('data-risk-flag-status="unavailable"')
    expect(unavailableHtml).toContain('本地 AI 信号')
    expect(unavailableHtml).toContain('暂无研报')
    expect(unavailableHtml).not.toContain('综合状态：正常')

    const normalHtml = renderToStaticMarkup(
      React.createElement(RiskExposureBar, {
        dataOverride: makeRiskExposureFixture('normal')
      })
    )
    expect(normalHtml).toContain('综合状态：正常')
    expect(normalHtml).toContain('100.0% 完整')
    expect(normalHtml).not.toContain('不可用/待补行情')

    const compactUnavailableHtml = renderToStaticMarkup(
      React.createElement(RiskExposureBar, {
        compact: true,
        dataOverride: makeRiskExposureFixture('unavailable')
      })
    )
    expect(compactUnavailableHtml).toContain('不可用/待补行情 4')
  })

  it('CsvImportModal masks raw CSV/TSV paste amounts completely when Privacy Blur is active', () => {
    const sensitivePaste =
      '日期\t操作\t代码\t数量\t价格\t金额\t币种\n2026-12-01\t买入\t510300\t1000\t4.15\t987654.32\tCNY'

    setPrivacyBlurState(true)
    const maskedHtml = renderToStaticMarkup(
      React.createElement(CsvImportModal, {
        open: true,
        initialInputMode: 'paste',
        initialPasteText: sensitivePaste
      })
    )
    expect(maskedHtml).toContain('data-privacy-masked="true"')
    expect(maskedHtml).toContain('隐私脱敏模式已遮蔽粘贴的原始表格内容')
    expect(maskedHtml).toContain('临时显示原文')
    expect(maskedHtml).not.toContain('987654.32')

    setPrivacyBlurState(false)
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(CsvImportModal, {
        open: true,
        initialInputMode: 'paste',
        initialPasteText: sensitivePaste
      })
    )
    expect(unmaskedHtml).toContain('987654.32')
    expect(unmaskedHtml).not.toContain('data-privacy-masked="true"')
  })

  it('AgentDecisionWorkbench disables Run/Copy before config loads, shows 始终可用 for manual_paste, and preserves manual_paste target', () => {
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [],
        signalsOverride: [],
        statsOverride: null,
        configLoadedOverride: false
      })
    )
    // Both composer and engine setup panels default collapsed in v1.8.0 research-first hierarchy
    expect(collapsedHtml).toContain('data-testid="agent-new-research-btn"')
    expect(collapsedHtml).toContain('data-testid="agent-engine-config-btn"')
    expect(collapsedHtml).not.toContain('data-testid="agent-composer-panel"')
    expect(collapsedHtml).not.toContain('data-testid="agent-engine-config-panel"')

    const preLoadHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [],
        signalsOverride: [],
        statsOverride: null,
        configLoadedOverride: false,
        initialComposerOpen: true,
        initialEngineConfigOpen: true
      })
    )
    // Run and Copy Prompt buttons MUST be disabled while config is loading
    expect(preLoadHtml).toMatch(/data-testid="agent-run-btn"[^>]*disabled=""/)
    expect(preLoadHtml).toMatch(/data-testid="agent-copy-prompt-btn"[^>]*disabled=""/)
    expect(preLoadHtml).toContain('正在加载隐私配置')
    // manual_paste chip displays 始终可用 instead of 未检出
    expect(preLoadHtml).toMatch(/data-agent-provider="manual_paste"[\s\S]*?始终可用/)

    // P2-copyPrompt: manual_paste target is preserved verbatim (never mapped to 'generic')
    expect(resolveCopyPromptTarget('manual_paste')).toBe('manual_paste')
    expect(resolveCopyPromptTarget('agy')).toBe('agy')
  })

  it('AgentDecisionWorkbench masks ALL free-text report surfaces & manual JSON textarea under Privacy Blur, and renders full card when unmasked', () => {
    const report = makeResearchReportFixture()
    const rawJsonSecret = '{"summary":"SUPER-SECRET-JSON-999111"}'

    // Unmasked: renders full Decision Dashboard details
    setPrivacyBlurState(false)
    const unmaskedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [report],
        signalsOverride: [makeDecisionSignalFixture()],
        statsOverride: makeStatsFixture(),
        initialManualDrawerOpen: true,
        initialManualJsonText: rawJsonSecret,
        configLoadedOverride: true
      })
    )
    expect(unmaskedHtml).toContain('零 API Key')
    expect(unmaskedHtml).toContain('data-testid="manual-agent-drawer"')
    expect(unmaskedHtml).toContain('个人核心组合估值再平衡复盘-SECRET-TITLE-888')
    expect(unmaskedHtml).toContain('654321 CNY')
    expect(unmaskedHtml).toContain('原始评分 88')
    expect(unmaskedHtml).toContain('护栏修正 58')
    expect(unmaskedHtml).toContain('SUPER-SECRET-JSON-999111')
    expect(unmaskedHtml).toContain('仅供参考，不构成投资建议')
    expect(unmaskedHtml).toContain('刷新 3/7/30 日后验复盘')
    expect(unmaskedHtml).toContain('100.00%')

    // Privacy Blur ON: zero sensitive report text, symbol/name/modelLabel/disclaimer, aria-labels, data-testid, or manual JSON in DOM
    setPrivacyBlurState(true)
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [report],
        signalsOverride: [makeDecisionSignalFixture()],
        statsOverride: makeStatsFixture(),
        initialManualDrawerOpen: true,
        initialManualJsonText: rawJsonSecret,
        configLoadedOverride: true
      })
    )
    expect(maskedHtml).toContain('data-testid="agent-manual-json-privacy-mask"')
    expect(maskedHtml).toContain('data-testid="decision-signal-card-rep-v7-1-0"')
    expect(maskedHtml).toContain('data-testid="decision-signal-row-sig-opaque-1"')
    expect(maskedHtml).toContain('仅供参考，不构成投资建议')
    expect(maskedHtml).not.toContain('SYM-SECRET-510300')
    expect(maskedHtml).not.toContain('NAME-SECRET-沪深300ETF')
    expect(maskedHtml).not.toContain('SENTINEL-MODEL-LABEL-999')
    expect(maskedHtml).not.toContain('IMPORTED-SENTINEL-DISCLAIMER-444')
    expect(maskedHtml).not.toContain('SECRET-TITLE-888')
    expect(maskedHtml).not.toContain('654321')
    expect(maskedHtml).not.toContain('REGIME')
    expect(maskedHtml).not.toContain('DIAG')
    expect(maskedHtml).not.toContain('PLAN')
    expect(maskedHtml).not.toContain('WARN')
    expect(maskedHtml).not.toContain('GUARDRAIL')
    expect(maskedHtml).not.toContain('THESIS-777')
    expect(maskedHtml).not.toContain('CATALYST')
    expect(maskedHtml).not.toContain('RISK')
    expect(maskedHtml).not.toContain('INVALIDATION')
    expect(maskedHtml).not.toContain('SUPER-SECRET-JSON-999111')
  })

  it('[v0.9.2] AgentDecisionWorkbench renders pre-send privacy preview and hides forbidden Activate buttons on closed/archived signals', () => {
    setPrivacyBlurState(false)
    useAppStore.setState({ agentConfig: null, agentConfigLoaded: true })
    const closedSignal = { ...makeDecisionSignalFixture(), id: 'sig-closed', status: 'closed' as const }
    const archivedSignal = { ...makeDecisionSignalFixture(), id: 'sig-archived', status: 'archived' as const }
    const html = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [makeResearchReportFixture()],
        signalsOverride: [closedSignal, archivedSignal],
        statsOverride: makeStatsFixture(),
        configLoadedOverride: true,
        initialComposerOpen: true,
        initialEngineConfigOpen: true
      })
    )
    expect(html).toContain('data-testid="agent-privacy-preview"')
    // Neither closed nor archived signals may offer a forbidden Activate or Close button
    expect(html).not.toContain('>激活<')
    expect(html).not.toContain('>Activate<')
    expect(html).not.toContain('>结案<')
    expect(html).not.toContain('>Close<')
    // Closed signal offers Archive exactly once; archived offers no buttons (renders em-dash)
    expect(html.match(/>归档</g)?.length).toBe(1)
    expect(html).toContain('>—<')
  })

  it('AttributionAndBucketsSection renders negative net worth with negative sign, insufficient_data notice, frozen cash, and Privacy Blur masks', () => {
    const negativeBundle: WaterfallAndHealthBundle = {
      waterfall: {
        scope: 'net_worth',
        groupScopeKey: 'ALL',
        fromDate: '2026-11-01',
        toDate: '2026-12-12',
        baseCurrency: 'CNY',
        openingNetWorthMinor: -50_000_00,
        netExternalFlowMinor: 10_000_00,
        priceGainMinor: 5_000_00,
        fxGainMinor: 0,
        incomeMinor: 0,
        feeAndTaxMinor: 0,
        residualMinor: 0,
        closingNetWorthMinor: -35_000_00,
        conservationExact: true,
        hasScopedHistory: true,
        openingValuationComplete: true,
        closingValuationComplete: true,
        openingBaselineMode: 'established',
        calibrationAdjustmentMinor: 0,
        netChangeMinor: 15_000_00,
        investmentReturnMinor: 5_000_00,
        steps: [
          {
            kind: 'opening',
            label: '期初净资产',
            signedContributionMinor: -50_000_00,
            amountMinor: 50_000_00,
            runningTotalMinor: -50_000_00,
            expandable: false,
            breakdown: []
          },
          {
            kind: 'closing',
            label: '期末净资产',
            signedContributionMinor: -35_000_00,
            amountMinor: 35_000_00,
            runningTotalMinor: -35_000_00,
            expandable: false,
            breakdown: []
          }
        ],
        status: 'ok',
        statusReason: null
      },
      dataHealth: {
        asOfDate: '2026-12-12',
        grade: 'healthy',
        totalTrackedAssets: 10,
        valuedAssetsCount: 10,
        valuationCoverageBps: 10000,
        valuationCoveragePct: 100,
        staleQuoteCount: 0,
        missingPriceCount: 0,
        missingFxCount: 0,
        staleFxCount: 0,
        snapshotGapCount: 0,
        dirtySnapshotCount: 0,
        lastSnapshotDate: '2026-12-12',
        lastBackupDrillStatus: 'passed',
        lastBackupDrillAt: '2026-12-12T08:00:00Z',
        retroEditWarningCount: 0,
        issues: []
      }
    }

    const bucketsWithFrozen: FourBucketLiquidityResult = {
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      totalPositiveAssetsBaseMinor: 100_000_00,
      frozenCashBaseMinor: 12_000_00,
      frozenCashWeightBps: 1200,
      totalLiabilitiesBaseMinor: 0,
      liabilityHoldingsBaseMinor: 0,
      netWorthBaseMinor: 100_000_00,
      totalMandatoryObligationsBaseMinor: 10_000_00,
      mandatoryCoveredByCashBaseMinor: 10_000_00,
      mandatoryShortfallBaseMinor: 0,
      obligationFxComplete: true,
      mandatoryReserveCoverageComplete: true,
      mandatoryReserveBaseMinor: 10_000_00,
      realInvestableCashBaseMinor: 20_000_00,
      conservationExact: true,
      buckets: [
        {
          bucketId: 'liquid_cash',
          name: '活钱应急',
          description: '高流动性现金',
          valueBaseMinor: 20_000_00,
          weightBps: 2000,
          itemCount: 1,
          items: []
        },
        {
          bucketId: 'mandatory_reserve',
          name: '刚性待付',
          description: '近期待还账单预留',
          valueBaseMinor: 10_000_00,
          weightBps: 1000,
          itemCount: 1,
          items: []
        }
      ]
    }

    // Negative net worth MUST display negative sign (-¥50,000.00 and -¥35,000.00)
    setPrivacyBlurState(false)
    const negativeHtml = renderToStaticMarkup(
      React.createElement(AttributionAndBucketsSection, {
        displayCurrency: 'CNY',
        displayFxMicros: 1_000_000,
        displayFxMissing: false,
        waterfallOverride: negativeBundle,
        fourBucketsOverride: bucketsWithFrozen
      })
    )
    expect(negativeHtml).toContain('-¥50,000.00')
    expect(negativeHtml).toContain('-¥35,000.00')

    // Four buckets tab displays frozen cash separately
    const bucketsHtml = renderToStaticMarkup(
      React.createElement(AttributionAndBucketsSection, {
        displayCurrency: 'CNY',
        displayFxMicros: 1_000_000,
        displayFxMissing: false,
        initialTab: 'buckets',
        waterfallOverride: negativeBundle,
        fourBucketsOverride: bucketsWithFrozen
      })
    )
    expect(bucketsHtml).toContain('data-testid="four-buckets-frozen-cash"')
    expect(bucketsHtml).toContain('¥12,000.00')
    expect(bucketsHtml).toContain('12.0%')

    // Missing FX on mandatory obligations -> renders 汇率缺失 · 待补汇率 instead of ¥0.00
    const missingFxBucketsHtml = renderToStaticMarkup(
      React.createElement(AttributionAndBucketsSection, {
        displayCurrency: 'CNY',
        displayFxMicros: 1_000_000,
        displayFxMissing: false,
        initialTab: 'buckets',
        waterfallOverride: negativeBundle,
        fourBucketsOverride: {
          ...bucketsWithFrozen,
          obligationFxComplete: false,
          mandatoryReserveCoverageComplete: false,
          mandatoryReserveBaseMinor: null,
          realInvestableCashBaseMinor: null,
          buckets: [
            {
              bucketId: 'liquid_cash',
              name: '活钱应急',
              description: '高流动性现金',
              valueBaseMinor: 0,
              weightBps: 0,
              itemCount: 1,
              items: []
            },
            {
              bucketId: 'mandatory_reserve',
              name: '刚性待付',
              description: '近期待还账单预留',
              valueBaseMinor: 0,
              weightBps: 0,
              itemCount: 1,
              items: []
            }
          ]
        }
      })
    )
    expect(missingFxBucketsHtml).toContain('data-testid="four-buckets-fx-incomplete"')
    expect(missingFxBucketsHtml).toContain('汇率缺失 · 待补汇率')
    expect(missingFxBucketsHtml).not.toContain('¥0.00')

    // Insufficient data displays explicit notice instead of misleading gains
    const insufficientHtml = renderToStaticMarkup(
      React.createElement(AttributionAndBucketsSection, {
        displayCurrency: 'CNY',
        displayFxMicros: 1_000_000,
        displayFxMissing: false,
        waterfallOverride: {
          ...negativeBundle,
          waterfall: {
            ...negativeBundle.waterfall,
            status: 'insufficient_data',
            conservationExact: false
          }
        },
        fourBucketsOverride: bucketsWithFrozen
      })
    )
    expect(insufficientHtml).toContain('数据覆盖不足，暂不推算区间归因')

    // Privacy Blur ON hides amounts completely
    setPrivacyBlurState(true)
    const maskedHtml = renderToStaticMarkup(
      React.createElement(AttributionAndBucketsSection, {
        displayCurrency: 'CNY',
        displayFxMicros: 1_000_000,
        displayFxMissing: false,
        waterfallOverride: negativeBundle,
        fourBucketsOverride: bucketsWithFrozen
      })
    )
    expect(maskedHtml).toContain('••••••')
    expect(maskedHtml).not.toContain('50,000.00')
    expect(maskedHtml).not.toContain('35,000.00')
  })

  it('V7SettingsSections blocks encrypted drill without file + passphrase and removes duplicate legacy GitHub update section', () => {
    const html = renderToStaticMarkup(
      React.createElement(V7SettingsSections, {
        initialDrillKind: 'encrypted_hfbackup'
      })
    )
    // Encrypted drill mode requires selecting .gsbackup file + passphrase -> Run button disabled
    expect(html).toContain('选择 .gsbackup 文件')
    expect(html).toContain('尚未选择文件')
    expect(html).toMatch(/data-testid="run-backup-drill-btn"[^>]*disabled=""/)
    // Legacy duplicate GitHub release update section was removed (unified in SettingsView)
    expect(html).not.toContain('github-update-section')
    expect(html).not.toContain('target="_blank"')
    expect(
      isAllowedGithubReleaseUrl('https://github.com/suirinx/gildstep/releases/tag/v1.8.0')
    ).toBe(true)
    expect(isAllowedGithubReleaseUrl('https://evil.example/releases/tag/v1.8.0')).toBe(false)
  })

  it('resolveReconciliationFormSeed derives date-aware expected balance without prefilling observed for new dates', () => {
    const statusForNov: ReconciliationStatusResult = {
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-11-30',
      latestLock: null,
      allLocks: [],
      retroEditWarnings: [],
      hasRetroEdits: false,
      isLockedThroughLatest: false,
      recommendedNextLockDate: '2026-11-30',
      expectedNetWorthBaseMinorForDate: 420_000_50,
      expectedByAccountForDate: { 'acc-1': 420_000_50 }
    }

    const newLockSeed = resolveReconciliationFormSeed(statusForNov, '2026-11-30', 'CNY')
    expect(newLockSeed.expectedStr).toBe('420000.50')
    expect(newLockSeed.observedStr).toBe('')
    expect(newLockSeed.isEditingExistingLock).toBe(false)
    expect(newLockSeed.hasExpectedForDate).toBe(true)

    // Missing valuation for chosen date -> expectedStr stays empty (never falls back to 0)
    const missingSeed = resolveReconciliationFormSeed(
      { ...statusForNov, expectedNetWorthBaseMinorForDate: null },
      '2026-10-31',
      'CNY'
    )
    expect(missingSeed.expectedStr).toBe('')
    expect(missingSeed.observedStr).toBe('')
    expect(missingSeed.hasExpectedForDate).toBe(false)

    // Editing an existing lock preserves its saved observed balance, diffs, and note
    const existingSeed = resolveReconciliationFormSeed(
      {
        ...statusForNov,
        allLocks: [
          {
            id: 'lock-nov',
            scope: 'net_worth',
            groupScopeKey: 'ALL',
            lockedThroughDate: '2026-11-30',
            expectedNetWorthBaseMinor: 420_000_50,
            observedNetWorthBaseMinor: 419_500_00,
            diffBaseMinor: -500_50,
            explainedBaseMinor: -500_50,
            unexplainedBaseMinor: 0,
            diffItems: [{ category: 'fee_or_tax', label: '费用税费', amountBaseMinor: -500_50 }],
            note: '11 月末核对完成',
            lockedAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z'
          }
        ]
      },
      '2026-11-30',
      'CNY'
    )
    expect(existingSeed.isEditingExistingLock).toBe(true)
    expect(existingSeed.observedStr).toBe('419500.00')
    expect(existingSeed.diffItems).toHaveLength(1)
    expect(existingSeed.note).toBe('11 月末核对完成')
  })

  it('useAppStore wires all updated v0.7 IPC methods (reminder, custom CLI picker, encrypted backup picker, release URL, date-aware recon) and purges on lockApp', async () => {
    const riskFixture = makeRiskExposureFixture('normal')
    const reportFixture = makeResearchReportFixture()
    const signalFixture = makeDecisionSignalFixture()
    const statsFixture = makeStatsFixture()
    const configFixture: LocalAgentConfigRecord = {
      preferredProvider: 'agy',
      includeAmounts: true,
      privacyMode: 'full_amounts',
      defaultStrategyLens: 'rebalance_value',
      customCliLabel: 'my-cli.exe',
      customCliConfigured: true,
      customCliArgsPreset: 'stdin_json',
      marketCloseReminderEnabled: true,
      timeoutSeconds: 180,
      maxIntelHeadlines: 20,
      updatedAt: '2026-12-12T10:00:00Z'
    }
    const drillFixture: BackupSandboxDrillResult = {
      id: 'drill-1',
      executedAt: '2026-12-12T09:00:00Z',
      sourceFile: 'auto-2026-12-12.db',
      backupKind: 'auto_snapshot',
      passed: true,
      integrityCheckOk: true,
      foreignKeyCheckOk: true,
      schemaVersion: 7,
      tableCount: 42,
      ledgerEventCount: 128,
      durationMs: 42,
      errorMessage: null
    }
    const updateFixture: GithubUpdateCheckResult = {
      currentVersion: '0.7.0',
      latestVersion: '0.7.1',
      updateAvailable: true,
      releaseName: 'v0.7.1',
      releaseUrl: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.1',
      publishedAt: '2026-12-12T00:00:00Z',
      releaseNotesSummary: 'Bug fixes',
      checkedAt: '2026-12-12T10:00:00Z',
      status: 'update_available',
      errorMessage: null
    }
    const nextActionFixture: WatchlistNextActionItem[] = [
      {
        watchlistId: 'wl-1',
        symbol: '510300',
        name: '沪深300ETF',
        market: 'CN_ETF',
        currency: 'CNY',
        changeLabel: '距目标价 +1.2%',
        statusLabel: '临近买点',
        nextActionLabel: '核对仓位并运行本地 Agent 复核',
        severity: 'opportunity',
        latestReportId: 'rep-v7-1',
        activeSignalAction: 'watch',
        activeSignalScore: 58,
        distanceToTargetBps: 120,
        drawdownFromHighBps: 850
      }
    ]
    const reconFixture: ReconciliationStatusResult = {
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-11-30',
      latestLock: null,
      allLocks: [],
      retroEditWarnings: [],
      hasRetroEdits: false,
      isLockedThroughLatest: false,
      recommendedNextLockDate: '2026-11-30',
      expectedNetWorthBaseMinorForDate: 300_000_00,
      expectedByAccountForDate: { 'acc-1': 300_000_00 }
    }

    const mockApi = {
      setClientContext: vi.fn(),
      getRiskExposure: vi.fn(async (): Promise<IpcResult<PortfolioRiskExposureResult>> => ({
        ok: true,
        data: riskFixture
      })),
      getReconciliationStatus: vi.fn(async (): Promise<IpcResult<ReconciliationStatusResult>> => ({
        ok: true,
        data: reconFixture
      })),
      pickEncryptedBackupFile: vi.fn(async (): Promise<IpcResult<PickEncryptedBackupFileResult>> => ({
        ok: true,
        data: { selected: true, selectionToken: 'tok-1', fileName: 'vault.gsbackup' }
      })),
      runBackupSandboxDrill: vi.fn(async (): Promise<IpcResult<BackupSandboxDrillResult>> => ({
        ok: true,
        data: drillFixture
      })),
      checkGithubUpdate: vi.fn(async (): Promise<IpcResult<GithubUpdateCheckResult>> => ({
        ok: true,
        data: updateFixture
      })),
      openGithubReleaseUrl: vi.fn(async (): Promise<IpcResult<{ opened: boolean }>> => ({
        ok: true,
        data: { opened: true }
      })),
      updateAgentConfig: vi.fn(async (): Promise<IpcResult<LocalAgentConfigRecord>> => ({
        ok: true,
        data: configFixture
      })),
      pickCustomAgentCli: vi.fn(async (): Promise<IpcResult<PickCustomAgentCliResult>> => ({
        ok: true,
        data: {
          selected: true,
          customCliLabel: 'my-cli.exe',
          customCliConfigured: true,
          config: configFixture
        }
      })),
      clearCustomAgentCli: vi.fn(async (): Promise<IpcResult<LocalAgentConfigRecord>> => ({
        ok: true,
        data: { ...configFixture, customCliLabel: null, customCliConfigured: false }
      })),
      detectAgentProviders: vi.fn(async () => ({ ok: true as const, data: [] })),
      importManualAgentResult: vi.fn(async (): Promise<IpcResult<RunLocalAgentAnalysisResult>> => ({
        ok: true,
        data: {
          report: reportFixture,
          signals: [signalFixture],
          invalidatedSignalIds: [],
          warnings: [],
          durationMs: 12
        }
      })),
      listResearchReports: vi.fn(async (): Promise<IpcResult<ResearchArtifactRecord[]>> => ({
        ok: true,
        data: [reportFixture]
      })),
      listDecisionSignals: vi.fn(async (): Promise<IpcResult<DecisionSignalRecord[]>> => ({
        ok: true,
        data: [signalFixture]
      })),
      getDecisionSignalStats: vi.fn(async (): Promise<IpcResult<DecisionSignalStatsResult>> => ({
        ok: true,
        data: statsFixture
      })),
      getWatchlistNextActions: vi.fn(async (): Promise<IpcResult<WatchlistNextActionItem[]>> => ({
        ok: true,
        data: nextActionFixture
      })),
      lock: vi.fn(async () => ({
        ok: true as const,
        data: { ...INITIAL_SECURITY_STATUS, isLocked: true, sessionEpoch: 2 }
      }))
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    await store.getState().loadRiskExposure()
    await store.getState().loadReconciliationStatus({ asOfDate: '2026-11-30' })
    const pickedBackup = await store.getState().pickEncryptedBackupFile()
    await store.getState().runBackupSandboxDrill({ sourceKind: 'auto_snapshot' })
    await store.getState().checkGithubUpdate({ force: true })
    const openedRelease = await store
      .getState()
      .openGithubReleaseUrl({ url: updateFixture.releaseUrl! })
    await store.getState().updateAgentConfig({ marketCloseReminderEnabled: true })
    await store.getState().pickCustomAgentCli()
    await store.getState().clearCustomAgentCli()
    await store.getState().importManualAgentResult({
      rawText: JSON.stringify(reportFixture.payload),
      strategyLens: 'rebalance_value'
    })
    store.getState().openAgentWorkbenchForSymbol('510300')

    expect(mockApi.getReconciliationStatus).toHaveBeenCalledWith(
      expect.objectContaining({ asOfDate: '2026-11-30' })
    )
    expect(pickedBackup?.ok && pickedBackup.data.selectionToken).toBe('tok-1')
    expect(mockApi.runBackupSandboxDrill).toHaveBeenCalledWith({ sourceKind: 'auto_snapshot' })
    expect(openedRelease?.ok && openedRelease.data.opened).toBe(true)
    expect(mockApi.openGithubReleaseUrl).toHaveBeenCalledWith({
      url: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.1'
    })
    expect(mockApi.updateAgentConfig).toHaveBeenCalledWith({ marketCloseReminderEnabled: true })
    expect(store.getState().agentConfigLoaded).toBe(true)
    expect(store.getState().riskExposure?.overallStatus).toBe('normal')
    expect(store.getState().reconciliationStatus?.expectedNetWorthBaseMinorForDate).toBe(300_000_00)
    expect(store.getState().lastBackupDrill?.passed).toBe(true)
    expect(store.getState().githubUpdateCheck?.latestVersion).toBe('0.7.1')
    expect(store.getState().researchReports).toHaveLength(1)
    expect(store.getState().decisionSignals).toHaveLength(1)
    expect(store.getState().watchlistNextActions).toHaveLength(1)
    expect(store.getState().activeView).toBe('intel')
    expect(store.getState().pendingAgentFocusSymbol).toBe('510300')

    // Locking app must atomically purge ALL v0.7 sensitive slices & reset agentConfigLoaded
    await store.getState().lockApp()
    expect(store.getState().agentConfigLoaded).toBe(false)
    expect(store.getState().riskExposure).toBeNull()
    expect(store.getState().reconciliationStatus).toBeNull()
    expect(store.getState().lastBackupDrill).toBeNull()
    expect(store.getState().githubUpdateCheck).toBeNull()
    expect(store.getState().researchReports).toHaveLength(0)
    expect(store.getState().decisionSignals).toHaveLength(0)
    expect(store.getState().watchlistNextActions).toHaveLength(0)
    expect(store.getState().pendingAgentFocusSymbol).toBeNull()
  })

  it('[v0.9.2] runWatchlistBatchAnalysis auto-loads cold watchlist, freezes scope/group, aborts on privacy tightening, and handles final-batch cancel race', async () => {
    const calls: Array<Record<string, unknown>> = []
    const watchlist20 = Array.from({ length: 20 }, (_, i) => ({
      id: `wl-${i + 1}`,
      instrumentId: null,
      symbol: `SYM${String(i + 1).padStart(2, '0')}`,
      name: `Stock ${i + 1}`,
      market: 'US' as const,
      currency: 'USD' as const,
      priceUnit: 'share' as const,
      assetClass: 'equity_us' as const,
      targetBuyPriceScaled: null,
      drawdownFromHighBps: null,
      high52wPriceScaled: null,
      thesisNote: `Thesis ${i + 1}`,
      strategyTag: null,
      latestPriceScaled: null,
      latestQuoteAt: null,
      alertRuleId: null,
      triggerStatus: 'watching' as const,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z'
    }))

    let mode: 'tighten_on_batch1' | 'cancel_during_last_refresh' = 'tighten_on_batch1'
    let storeRef: ReturnType<typeof createAppStore> | null = null
    let batchCounter = 0

    const mockApi = {
      setClientContext: vi.fn(),
      listWatchlist: vi.fn(async () => ({ ok: true as const, data: watchlist20 })),
      updateAgentConfig: vi.fn(async (input: Record<string, unknown>) => ({
        ok: true as const,
        data: {
          preferredProvider: 'agy' as const,
          includeAmounts: input.privacyMode === 'full_amounts',
          privacyMode: (input.privacyMode ?? 'privacy_ratio_only') as 'privacy_ratio_only' | 'full_amounts',
          defaultStrategyLens: 'rebalance_value' as const,
          customCliLabel: null,
          customCliConfigured: false,
          customCliArgsPreset: 'stdin_json' as const,
          marketCloseReminderEnabled: false,
          timeoutSeconds: 180,
          maxIntelHeadlines: 20,
          updatedAt: '2026-12-13T08:00:00Z'
        }
      })),
      cancelLocalAgentRun: vi.fn(async () => ({ ok: true as const, data: { cancelled: true } })),
      runLocalAgentAnalysis: vi.fn(async (input: Record<string, unknown>) => {
        calls.push({ ...input })
        batchCounter += 1
        if (mode === 'tighten_on_batch1' && batchCounter === 1) {
          // Mid-run: user widens group to ALL AND tightens privacy to privacy_ratio_only
          storeRef!.getState().setGroupScopeKey('ALL')
          await storeRef!.getState().updateAgentConfig({
            privacyMode: 'privacy_ratio_only',
            includeAmounts: false
          })
        }
        return {
          ok: true as const,
          data: {
            report: makeResearchReportFixture(),
            signals: [makeDecisionSignalFixture()],
            durationMs: 10
          }
        }
      }),
      listResearchReports: vi.fn(async () => {
        if (mode === 'cancel_during_last_refresh' && batchCounter === 3) {
          await storeRef!.getState().cancelLocalAgentRun()
        }
        return { ok: true as const, data: [makeResearchReportFixture()] }
      }),
      listDecisionSignals: vi.fn(async () => ({ ok: true as const, data: [makeDecisionSignalFixture()] })),
      getDecisionSignalStats: vi.fn(async () => ({ ok: true as const, data: makeStatsFixture() })),
      getRiskExposure: vi.fn(async () => ({ ok: true as const, data: makeRiskExposureFixture('normal') })),
      getWatchlistNextActions: vi.fn(async () => ({ ok: true as const, data: [] })),
      getOverview: vi.fn(async () => ({ ok: true as const, data: null })),
      listPositions: vi.fn(async () => ({ ok: true as const, data: [] })),
      listAccounts: vi.fn(async () => ({ ok: true as const, data: [] })),
      listCashBalances: vi.fn(async () => ({ ok: true as const, data: [] })),
      getPortfolioHealth: vi.fn(async () => ({ ok: true as const, data: null }))
    }

    const store = createAppStore(() => mockApi as never)
    storeRef = store
    store.setState({
      viewScope: 'investment',
      groupScopeKey: 'grp-core',
      watchlistItems: [], // Cold start: watchlist NOT loaded yet
      security: {
        ...store.getState().security,
        isLocked: false,
        sessionEpoch: 2
      }
    })

    // Case 1: Cold start auto-loads 20 symbols, starts with frozen grp-core + full_amounts;
    // tightening privacy during batch 1 MUST abort before batch 2 ever executes!
    const res1 = await store.getState().runWatchlistBatchAnalysis({
      provider: 'agy',
      strategyLens: 'rebalance_value',
      includeAmounts: true,
      privacyRatioOnly: false
    })
    expect(mockApi.listWatchlist).toHaveBeenCalledTimes(1)
    expect(res1.status).toBe('cancelled')
    expect(res1.completedBatches).toBe(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].groupScopeKey).toBe('grp-core')
    expect(calls[0].focusSymbols).toHaveLength(8)
    expect(store.getState().agentBatchProgress).toBeNull()

    // Case 2: Scope stays frozen across all 3 batches even if group changes, and cancel during
    // final batch's post-run refresh MUST return status 'cancelled' (never contradictory 'completed')
    calls.length = 0
    batchCounter = 0
    mode = 'cancel_during_last_refresh'
    store.setState({ viewScope: 'investment', groupScopeKey: 'grp-core' })
    const res2 = await store.getState().runWatchlistBatchAnalysis({
      provider: 'agy',
      strategyLens: 'rebalance_value',
      includeAmounts: false,
      privacyRatioOnly: true
    })
    expect(calls).toHaveLength(3)
    expect(calls.every((c) => c.groupScopeKey === 'grp-core' && c.includeAmounts === false)).toBe(true)
    expect(res2.status).toBe('cancelled')
    expect(res2.completedBatches).toBe(3)
    expect(store.getState().agentBatchProgress).toBeNull()
  })

  it('[v0.9.2 R3] aborts batch during cold load on privacy tighten/cancel/profile switch and aligns single-symbol full preview', async () => {
    const calls: Array<Record<string, unknown>> = []
    let resolveColdList!: () => void
    const coldListGate = new Promise<void>((r) => {
      resolveColdList = r
    })
    const watchlist35 = Array.from({ length: 35 }, (_, i) => ({
      id: `wl-${i + 1}`,
      instrumentId: null,
      market: 'US' as const,
      symbol: `SYM${String(i + 1).padStart(2, '0')}`,
      name: `Stock ${i + 1}`,
      currency: 'USD' as const,
      priceUnit: 'share' as const,
      assetClass: 'equity_us' as const,
      targetBuyPriceScaled: null,
      drawdownFromHighBps: null,
      high52wPriceScaled: null,
      thesisNote: null,
      strategyTag: null,
      latestPriceScaled: null,
      latestQuoteAt: null,
      alertRuleId: null,
      triggerStatus: 'watching' as const,
      createdAt: '2026-12-10T08:00:00Z',
      updatedAt: '2026-12-10T08:00:00Z'
    }))

    const fullAgentCfg: LocalAgentConfigRecord = {
      preferredProvider: 'codex',
      includeAmounts: true,
      privacyMode: 'full_amounts',
      defaultStrategyLens: 'rebalance_value',
      customCliLabel: null,
      customCliConfigured: false,
      customCliArgsPreset: 'stdin_json',
      marketCloseReminderEnabled: false,
      timeoutSeconds: 180,
      maxIntelHeadlines: 20,
      updatedAt: '2026-12-13T08:00:00Z'
    }

    const mockApi = {
      setClientContext: vi.fn(),
      listWatchlist: vi.fn(async () => {
        await coldListGate
        return { ok: true as const, data: watchlist35 }
      }),
      updateAgentConfig: vi.fn(async (input: Record<string, unknown>) => ({
        ok: true as const,
        data: { ...fullAgentCfg, ...input }
      })),
      runLocalAgentAnalysis: vi.fn(async (input: Record<string, unknown>) => {
        calls.push(input)
        return {
          ok: true as const,
          data: {
            report: { ...makeResearchReportFixture(), id: `rep-${calls.length}` },
            signals: [],
            invalidatedSignalIds: [],
            warnings: [],
            durationMs: 10
          }
        }
      }),
      cancelLocalAgentRun: vi.fn(async () => ({ ok: true as const, data: { cancelled: true, runId: null } })),
      listResearchReports: vi.fn(async () => ({ ok: true as const, data: [makeResearchReportFixture()] })),
      listDecisionSignals: vi.fn(async () => ({ ok: true as const, data: [] })),
      getDecisionSignalStats: vi.fn(async () => ({ ok: true as const, data: makeStatsFixture() })),
      getRiskExposure: vi.fn(async () => ({ ok: true as const, data: makeRiskExposureFixture('normal') })),
      getWatchlistNextActions: vi.fn(async () => ({ ok: true as const, data: [] }))
    }

    const store = createAppStore(() => mockApi as unknown as FolioApi)
    store.setState({
      activeProfile: 'demo',
      ledgerGeneration: 1,
      watchlistItems: [],
      agentConfigLoaded: true,
      agentConfig: fullAgentCfg,
      security: {
        ...store.getState().security,
        isLocked: false,
        sessionEpoch: 1,
        lockConfigState: 'disabled'
      }
    })

    // Start batch while watchlist is cold; second click during cold load MUST return busy and keep progress!
    const p1 = store.getState().runWatchlistBatchAnalysis({
      provider: 'codex',
      strategyLens: 'rebalance_value',
      includeAmounts: true,
      privacyRatioOnly: false
    })
    expect(store.getState().agentBatchProgress).not.toBeNull()
    const busyRes = await store.getState().runWatchlistBatchAnalysis({
      provider: 'codex',
      strategyLens: 'rebalance_value',
      includeAmounts: true,
      privacyRatioOnly: false
    })
    expect(busyRes.status).toBe('busy')
    expect(store.getState().agentBatchProgress).not.toBeNull()

    // Tightening privacy during cold load MUST abort before Batch 1 ever fires!
    await store.getState().updateAgentConfig({ privacyMode: 'privacy_ratio_only', includeAmounts: false })
    resolveColdList()
    const abortedOnTighten = await p1
    expect(abortedOnTighten.status).toBe('cancelled')
    expect(calls).toHaveLength(0)
    expect(store.getState().agentBatchProgress).toBeNull()

    // Profile switch (bumping ledgerGeneration via handleDbHealthChanged) mid-run MUST stop remaining batches!
    let store2Ref: ReturnType<typeof createAppStore> | null = null
    const mockApiSwitch = {
      ...mockApi,
      listWatchlist: vi.fn(async () => ({ ok: true as const, data: watchlist35 })),
      runLocalAgentAnalysis: vi.fn(async (input: Record<string, unknown>) => {
        calls.push(input)
        store2Ref!.getState().handleDbHealthChanged({
          profile: 'real',
          ledgerGeneration: 2,
          dbHealth: {
            profile: 'real',
            state: 'healthy',
            dbPath: '/real.db',
            engineKind: 'node:sqlite',
            quarantineDir: null,
            writeGate: 'open',
            errorCode: null,
            message: null,
            detectedSchemaVersion: 7,
            expectedSchemaVersion: 7,
            ledgerGeneration: 2
          }
        })
        return {
          ok: true as const,
          data: {
            report: { ...makeResearchReportFixture(), id: 'rep-sw-1' },
            signals: [],
            invalidatedSignalIds: [],
            warnings: [],
            durationMs: 10
          }
        }
      })
    }
    const store2 = createAppStore(() => mockApiSwitch as unknown as FolioApi)
    store2Ref = store2
    store2.setState({
      activeProfile: 'demo',
      ledgerGeneration: 1,
      watchlistItems: watchlist35,
      agentConfigLoaded: true,
      agentConfig: fullAgentCfg,
      security: {
        ...store2.getState().security,
        isLocked: false,
        sessionEpoch: 1,
        lockConfigState: 'disabled'
      }
    })
    const crossProfileRes = await store2.getState().runWatchlistBatchAnalysis({
      provider: 'codex',
      strategyLens: 'rebalance_value',
      includeAmounts: true,
      privacyRatioOnly: false
    })
    expect(crossProfileRes.status).toBe('cancelled')
    expect(calls).toHaveLength(1)

    // #12 Single-symbol full-amounts preview MUST NOT claim to send watchlist thesis notes
    const singleFullHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [],
        signalsOverride: [],
        statsOverride: null,
        providersOverride: [],
        configLoadedOverride: true,
        initialTargetMode: 'single_symbol',
        initialPrivacyMode: 'full_amounts'
      })
    )
    expect(singleFullHtml).toContain('data-testid="agent-privacy-preview"')
    expect(singleFullHtml).not.toContain('账户标签、自选投资备注')
    expect(singleFullHtml).toContain('其他持仓、自选投资备注')

    // #12 Single-symbol ratio-only preview accurately notes "not in holdings or watchlist" (NOT "unheld")
    const singleRatioHtml = renderToStaticMarkup(
      React.createElement(AgentDecisionWorkbench, {
        reportsOverride: [],
        signalsOverride: [],
        statsOverride: null,
        providersOverride: [],
        configLoadedOverride: true,
        initialTargetMode: 'single_symbol',
        initialPrivacyMode: 'privacy_ratio_only'
      })
    )
    expect(singleRatioHtml).toContain('持仓与自选均未收录时自动匿名')
    expect(singleRatioHtml).not.toContain('未持有则自动匿名')

    // #3 Tightening privacy MUST bump agentPrivacyTightenSeq SYNCHRONOUSLY before IPC promise resolves
    let resolveSlowUpdate!: () => void
    const slowUpdateGate = new Promise<void>((r) => {
      resolveSlowUpdate = r
    })
    const slowApi = {
      ...mockApi,
      updateAgentConfig: vi.fn(async (input: Record<string, unknown>) => {
        await slowUpdateGate
        return { ok: true as const, data: { ...fullAgentCfg, ...input } }
      })
    }
    const store3 = createAppStore(() => slowApi as unknown as FolioApi)
    store3.setState({
      agentConfigLoaded: true,
      agentConfig: fullAgentCfg,
      security: { ...store3.getState().security, isLocked: false, sessionEpoch: 1, lockConfigState: 'disabled' }
    })
    const seqBefore = store3.getState().agentPrivacyTightenSeq
    const pendingUpdate = store3.getState().updateAgentConfig({
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false
    })
    // Synchronously bumped BEFORE IPC resolves!
    expect(store3.getState().agentPrivacyTightenSeq).toBe(seqBefore + 1)
    resolveSlowUpdate()
    await pendingUpdate
  })
})
