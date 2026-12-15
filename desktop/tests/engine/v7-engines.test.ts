import { describe, expect, it } from 'vitest'
import {
  buildReconciliationStatus,
  computeReconciliationDiff,
  detectRetroEditWarnings,
  getPreviousMonthEndDate
} from '../../src/shared/engine/reconciliation'
import {
  computeDataHealthSummary,
  computeFourBucketLiquidity,
  computeReturnAttributionWaterfall
} from '../../src/shared/engine/attributionWaterfall'
import {
  addCalendarDays,
  applySignalGuardrail,
  canTransitionSignalStatus,
  computeDecisionSignalStats,
  createInitialSignalOutcomes,
  evaluateSignalOutcome,
  findExpiredActiveSignals,
  normalizeSignalAction,
  reconcileActiveSignalsOnNewSignal
} from '../../src/shared/engine/decisionSignals'
import {
  CANONICAL_TICKER_RE,
  computePortfolioRiskExposure,
  computeWatchlistNextActions,
  sanitizeRiskExposureForRatioMode
} from '../../src/shared/engine/riskExposure'
import {
  buildAnalysisContextPack,
  buildLocalAgentPrompt,
  DEFAULT_LOCAL_AGENT_CONFIG,
  parseAndValidateResearchArtifact,
  RESEARCH_ARTIFACT_JSON_SCHEMA,
  sanitizeStrategyTagForRatioMode,
  STRATEGY_LENS_LIST,
  STRATEGY_LENSES
} from '../../src/shared/engine/agentContext'
import {
  importManualAgentResultSchema,
  openGithubReleaseUrlSchema,
  runBackupSandboxDrillSchema,
  setReconciliationLockSchema,
  updateDecisionSignalStatusSchema,
  updateLocalAgentConfigSchema
} from '../../src/shared/schemas/ipc'
import type {
  CashMetricsSummary,
  ComputedPosition,
  DecisionSignalRecord,
  IntelItemRecord,
  PortfolioSummary,
  ReconciliationLockRecord,
  WatchlistItemRecord
} from '../../src/shared/types/domain'
import { INTEL_DISCLAIMER_TEXT } from '../../src/shared/types/domain'

function makePosition(overrides: Partial<ComputedPosition> & { symbol: string; name: string }): ComputedPosition {
  const { symbol, name, ...rest } = overrides
  return {
    assetId: rest.assetId ?? `ast-${symbol}`,
    asset: {
      id: rest.assetId ?? `ast-${symbol}`,
      symbol,
      market: rest.asset?.market ?? 'CN_A',
      assetClass: rest.asset?.assetClass ?? 'equity_cn',
      name,
      currency: rest.asset?.currency ?? 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: 100_000_000,
      allowFractional: false,
      minTradeMinor: 0,
      defaultFeeBps: 5,
      includeInInvestment: true,
      accountId: rest.accountId ?? 'acc-1',
      groupId: 'grp-1',
      metadataJson: null,
      archived: false
    },
    accountId: rest.accountId ?? 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: rest.quantityScaled ?? 1_000_000_000,
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: rest.avgCostUnitPriceScaled ?? 100_000_000,
    costBasisMinor: rest.costBasisMinor ?? 100_000,
    costBasisBaseMinor: rest.costBasisBaseMinor ?? 100_000,
    marketPriceScaled: rest.marketPriceScaled !== undefined ? rest.marketPriceScaled : 110_000_000,
    priceSource: 'test',
    priceUnit: 'share',
    quoteAt: '2026-12-10T07:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: rest.marketValueMinor !== undefined ? rest.marketValueMinor : 110_000,
    marketValueBaseMinor:
      rest.marketValueBaseMinor !== undefined ? rest.marketValueBaseMinor : 110_000,
    fxRateToBaseMicros: rest.fxRateToBaseMicros !== undefined ? rest.fxRateToBaseMicros : 1_000_000,
    missingPrice: rest.missingPrice ?? false,
    missingFx: rest.missingFx ?? false,
    pricePnlBaseMinor: 10_000,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: rest.unrealizedPnlBaseMinor ?? 10_000,
    totalNetPnlBaseMinor: 10_000,
    returnRatio: rest.returnRatio !== undefined ? rest.returnRatio : 0.1
  }
}

function makeSignal(overrides: Partial<DecisionSignalRecord>): DecisionSignalRecord {
  const entryDate = overrides.entryDate ?? '2026-11-01'
  return {
    id: overrides.id ?? 'sig-1',
    reportId: overrides.reportId ?? 'rep-1',
    symbol: overrides.symbol ?? '600519',
    name: overrides.name ?? '贵州茅台',
    market: overrides.market !== undefined ? overrides.market : 'CN_A',
    strategyLens: overrides.strategyLens ?? 'rebalance_value',
    rawScore: overrides.rawScore ?? 78,
    adjustedScore: overrides.adjustedScore ?? 78,
    rawAction: overrides.rawAction ?? 'buy',
    finalAction: overrides.finalAction ?? 'buy',
    guardrailApplied: overrides.guardrailApplied ?? false,
    guardrailReason: overrides.guardrailReason ?? null,
    confidence: overrides.confidence ?? 'high',
    thesis: overrides.thesis ?? '估值合理，现金流稳健',
    invalidationCondition: overrides.invalidationCondition ?? '批价跌破关键支撑',
    status: overrides.status ?? 'active',
    statusReason: overrides.statusReason ?? null,
    supersededBySignalId: overrides.supersededBySignalId ?? null,
    entryDate,
    entryPriceScaled: overrides.entryPriceScaled !== undefined ? overrides.entryPriceScaled : 100_000_000,
    targetPriceScaled: overrides.targetPriceScaled ?? 120_000_000,
    stopLossPriceScaled: overrides.stopLossPriceScaled ?? 90_000_000,
    expiresAtDate: overrides.expiresAtDate !== undefined ? overrides.expiresAtDate : '2026-12-01',
    outcomes: overrides.outcomes ?? createInitialSignalOutcomes(entryDate),
    createdAt: overrides.createdAt ?? '2026-11-01T08:00:00Z',
    updatedAt: overrides.updatedAt ?? '2026-11-01T08:00:00Z'
  }
}

describe('v7 Engine 1: Month-End Reconciliation Lock (reconciliation.ts)', () => {
  it('computes exact reconciliation diffs across all 6 categories', () => {
    const diff = computeReconciliationDiff({
      expectedNetWorthBaseMinor: 1_000_000_00,
      observedNetWorthBaseMinor: 1_005_250_00,
      diffItems: [
        { category: 'in_transit_fund', label: '在途基金申购', amountBaseMinor: 300_000 },
        { category: 'frozen_cash', label: '逆回购冻结', amountBaseMinor: 100_000 },
        { category: 'fx_drift', label: '美元汇率尾差', amountBaseMinor: 50_000 },
        { category: 'fee_or_tax', label: '扣税差额', amountBaseMinor: -25_000 },
        { category: 'unrecorded_delta', label: '零星支出', amountBaseMinor: 50_000 },
        { category: 'other', label: '利息入账时间差', amountBaseMinor: 50_000 }
      ]
    })

    expect(diff.diffBaseMinor).toBe(525_000)
    expect(diff.explainedBaseMinor).toBe(525_000)
    expect(diff.unexplainedBaseMinor).toBe(0)
    expect(diff.isBalanced).toBe(true)
    expect(diff.byCategory.in_transit_fund).toBe(300_000)
    expect(diff.byCategory.fee_or_tax).toBe(-25_000)
  })

  it('flags unexplained gap when diff items do not cover full delta', () => {
    const diff = computeReconciliationDiff({
      expectedNetWorthBaseMinor: 500_000,
      observedNetWorthBaseMinor: 480_000,
      diffItems: [{ category: 'fx_drift', label: '汇率波动', amountBaseMinor: -12_000 }]
    })
    expect(diff.diffBaseMinor).toBe(-20_000)
    expect(diff.unexplainedBaseMinor).toBe(-8_000)
    expect(diff.isBalanced).toBe(false)
  })

  it('detects retroactive edits after lock and clears them once re-locked after the edit', () => {
    const lockOct: ReconciliationLockRecord = {
      id: 'lock-2026-10',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      lockedThroughDate: '2026-10-31',
      expectedNetWorthBaseMinor: 1_000_000,
      observedNetWorthBaseMinor: 1_000_000,
      diffBaseMinor: 0,
      explainedBaseMinor: 0,
      unexplainedBaseMinor: 0,
      diffItems: [],
      note: null,
      lockedAt: '2026-11-01T10:00:00Z',
      updatedAt: '2026-11-01T10:00:00Z'
    }

    const events = [
      // Normal pre-lock event: no warning
      { id: 'ev-1', eventType: 'BUY' as const, eventDate: '2026-10-10', createdAt: '2026-10-10T09:00:00Z' },
      // Retroactive BUY inserted after lock: critical warning
      { id: 'ev-2', eventType: 'BUY' as const, eventDate: '2026-10-20', createdAt: '2026-11-03T12:00:00Z' },
      // Retroactive VALUATION updated after lock: warning
      {
        id: 'ev-3',
        eventType: 'VALUATION' as const,
        eventDate: '2026-10-31',
        createdAt: '2026-10-31T18:00:00Z',
        updatedAt: '2026-11-04T08:00:00Z'
      },
      // Post-lock period event: no warning
      { id: 'ev-4', eventType: 'BUY' as const, eventDate: '2026-11-02', createdAt: '2026-11-02T12:00:00Z' }
    ]

    const warnings = detectRetroEditWarnings({ locks: [lockOct], events })
    expect(warnings).toHaveLength(2)
    expect(warnings[0].eventId).toBe('ev-2')
    expect(warnings[0].severity).toBe('critical')
    expect(warnings[1].eventId).toBe('ev-3')
    expect(warnings[1].severity).toBe('warning')

    // Once a newer lock covering 2026-11-30 is sealed on 2026-12-01, those Nov 3-4 edits are reconciled!
    const lockNov: ReconciliationLockRecord = {
      ...lockOct,
      id: 'lock-2026-11',
      lockedThroughDate: '2026-11-30',
      lockedAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z'
    }
    const afterReLock = detectRetroEditWarnings({ locks: [lockOct, lockNov], events })
    expect(afterReLock).toHaveLength(0)

    const status = buildReconciliationStatus({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      locks: [lockOct, lockNov],
      events,
      asOfDate: '2026-12-12',
      expectedNetWorthBaseMinorForDate: 1_234_567,
      expectedByAccountForDate: { 'acc-1': 1_234_567 }
    })
    expect(status.latestLock?.id).toBe('lock-2026-11')
    expect(status.isLockedThroughLatest).toBe(true)
    expect(status.recommendedNextLockDate).toBeNull()
    expect(status.asOfDate).toBe('2026-12-12')
    expect(status.expectedNetWorthBaseMinorForDate).toBe(1_234_567)
    expect(status.expectedByAccountForDate).toEqual({ 'acc-1': 1_234_567 })
    expect(getPreviousMonthEndDate('2024-03-10')).toBe('2024-02-29')
    expect(getPreviousMonthEndDate('2026-01-05')).toBe('2025-12-31')
  })
})

describe('v7 Engine 2: Attribution Waterfall, Data Health & Four-Bucket Liquidity', () => {
  it('conserves exact integer waterfall identity across all steps and breakdowns', () => {
    const wf = computeReturnAttributionWaterfall({
      scope: 'investment',
      groupScopeKey: 'ALL',
      fromDate: '2026-01-01',
      toDate: '2026-12-10',
      baseCurrency: 'CNY',
      openingNetWorthMinor: 100_000_00,
      netExternalFlowMinor: 25_000_00,
      priceGainMinor: 14_320_55,
      fxGainMinor: -1_850_20,
      incomeMinor: 3_210_15,
      feeAndTaxMinor: 420_50,
      closingNetWorthMinor: 140_275_00,
      priceBreakdown: [
        { assetId: 'a1', symbol: '600519', label: '贵州茅台', amountBaseMinor: 10_000_00 },
        { assetId: 'a2', symbol: 'AAPL', label: 'Apple', amountBaseMinor: 4_320_55 }
      ]
    })

    // Exact BigInt conservation check
    const lhs =
      BigInt(wf.openingNetWorthMinor) +
      BigInt(wf.netExternalFlowMinor) +
      BigInt(wf.priceGainMinor) +
      BigInt(wf.fxGainMinor) +
      BigInt(wf.incomeMinor) -
      BigInt(wf.feeAndTaxMinor) +
      BigInt(wf.residualMinor)
    expect(lhs).toBe(BigInt(wf.closingNetWorthMinor))
    expect(wf.conservationExact).toBe(true)
    expect(wf.residualMinor).toBe(15_00)
    expect(wf.steps).toHaveLength(8)
    expect(wf.steps[0].runningTotalMinor).toBe(wf.openingNetWorthMinor)
    expect(wf.steps[wf.steps.length - 1].runningTotalMinor).toBe(wf.closingNetWorthMinor)

    const priceStep = wf.steps.find((s) => s.kind === 'price_gain')!
    expect(priceStep.expandable).toBe(true)
    expect(priceStep.breakdown[0].symbol).toBe('600519')

    // Missing opening valuation MUST return insufficient_data and suppress misleading gains!
    const missingOpening = computeReturnAttributionWaterfall({
      scope: 'investment',
      groupScopeKey: 'ALL',
      fromDate: '2026-01-01',
      toDate: '2026-12-10',
      baseCurrency: 'CNY',
      openingNetWorthMinor: 0,
      netExternalFlowMinor: 0,
      priceGainMinor: 500_000_00,
      fxGainMinor: 0,
      incomeMinor: 0,
      feeAndTaxMinor: 0,
      closingNetWorthMinor: 500_000_00,
      hasScopedHistory: true,
      openingValuationComplete: false,
      closingValuationComplete: true
    })
    expect(missingOpening.status).toBe('insufficient_data')
    expect(missingOpening.conservationExact).toBe(false)
    expect(missingOpening.priceGainMinor).toBe(0)
    expect(missingOpening.investmentReturnMinor).toBe(0)
    expect(missingOpening.openingValuationComplete).toBe(false)
    expect(missingOpening.statusReason).toContain('期初估值')

    // Initial checkpoint baseline MUST NOT inflate investmentReturnMinor
    const initialCheckpoint = computeReturnAttributionWaterfall({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      fromDate: '2026-12-01',
      toDate: '2026-12-10',
      baseCurrency: 'CNY',
      openingNetWorthMinor: 0,
      netExternalFlowMinor: 0,
      priceGainMinor: 0,
      fxGainMinor: 0,
      incomeMinor: 0,
      feeAndTaxMinor: 0,
      closingNetWorthMinor: 200_000_00,
      openingBaselineMode: 'initial_checkpoint_only'
    })
    expect(initialCheckpoint.status).toBe('insufficient_data')
    expect(initialCheckpoint.investmentReturnMinor).toBe(0)
    expect(initialCheckpoint.conservationExact).toBe(false)

    // Calibration adjustment is separated outside investmentReturnMinor while preserving algebraic conservation
    const withCalib = computeReturnAttributionWaterfall({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      fromDate: '2026-11-01',
      toDate: '2026-12-01',
      baseCurrency: 'CNY',
      openingNetWorthMinor: 100_000,
      netExternalFlowMinor: 0,
      priceGainMinor: 5_000,
      fxGainMinor: 0,
      incomeMinor: 0,
      feeAndTaxMinor: 0,
      calibrationAdjustmentMinor: 20_000,
      closingNetWorthMinor: 125_000
    })
    expect(withCalib.status).toBe('ok')
    expect(withCalib.conservationExact).toBe(true)
    expect(withCalib.calibrationAdjustmentMinor).toBe(20_000)
    expect(withCalib.investmentReturnMinor).toBe(5_000)
  })

  it('grades data health strictly as healthy, attention, or degraded', () => {
    const healthy = computeDataHealthSummary({
      asOfDate: '2026-12-12',
      totalTrackedAssets: 10,
      valuedAssetsCount: 10,
      staleQuoteCount: 0,
      missingPriceCount: 0,
      missingFxCount: 0,
      staleFxCount: 0,
      snapshotDates: ['2026-12-01', '2026-12-06', '2026-12-11'],
      dirtySnapshotCount: 0,
      lastBackupDrill: {
        id: 'drill-1',
        executedAt: '2026-12-05T10:00:00Z',
        sourceFile: 'auto-2026-12-05.db',
        backupKind: 'auto_snapshot',
        passed: true,
        integrityCheckOk: true,
        foreignKeyCheckOk: true,
        schemaVersion: 7,
        tableCount: 44,
        ledgerEventCount: 120,
        durationMs: 35,
        errorMessage: null
      },
      retroEditWarningCount: 0
    })
    expect(healthy.grade).toBe('healthy')
    expect(healthy.valuationCoveragePct).toBe(100)
    expect(healthy.snapshotGapCount).toBe(0)
    expect(healthy.issues).toHaveLength(0)

    const attention = computeDataHealthSummary({
      asOfDate: '2026-12-12',
      totalTrackedAssets: 10,
      valuedAssetsCount: 10,
      staleQuoteCount: 2,
      missingPriceCount: 0,
      snapshotDates: ['2026-11-01', '2026-12-01'],
      lastBackupDrill: null
    })
    expect(attention.grade).toBe('attention')
    expect(attention.snapshotGapCount).toBe(2) // Nov 1 -> Dec 1 (30d) and Dec 1 -> Dec 12 (11d)
    expect(attention.lastBackupDrillStatus).toBe('never')

    const degraded = computeDataHealthSummary({
      asOfDate: '2026-12-12',
      totalTrackedAssets: 10,
      valuedAssetsCount: 8,
      staleQuoteCount: 0,
      missingPriceCount: 2,
      snapshotDates: ['2026-12-11'],
      lastBackupDrill: {
        id: 'drill-2',
        executedAt: '2026-12-11T10:00:00Z',
        sourceFile: null,
        backupKind: 'auto_snapshot',
        passed: false,
        integrityCheckOk: false,
        foreignKeyCheckOk: true,
        schemaVersion: 7,
        tableCount: 44,
        ledgerEventCount: 0,
        durationMs: 12,
        errorMessage: 'Integrity check failed'
      }
    })
    expect(degraded.grade).toBe('degraded')
    expect(degraded.valuationCoveragePct).toBe(80)
    expect(degraded.lastBackupDrillStatus).toBe('failed')
  })

  it('computes four-bucket liquidity without double-counting mandatory reserves and conserves split weights', () => {
    const res = computeFourBucketLiquidity({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      cashBalances: [
        { accountId: 'acc-bank', label: '招商银行活期', valueBaseMinor: 100_000, isLiquidCash: true },
        { accountId: 'acc-wallet', label: '备用金账户', valueBaseMinor: 50_000, isLiquidCash: true }
      ],
      holdings: [
        {
          assetId: 'ast-bond',
          symbol: 'BOND1',
          name: '短债基金',
          assetClass: 'fixed_income',
          valueBaseMinor: 200_000
        },
        {
          assetId: 'ast-hybrid',
          symbol: 'HYBRID',
          name: '混合资产',
          assetClass: 'mutual_fund',
          valueBaseMinor: 100_001, // Odd minor unit to test BigInt largest-remainder exactness
          taxonomyBucketWeightsBps: { stable_income: 3333, long_term_growth: 6667 }
        },
        {
          assetId: 'ast-debt',
          symbol: 'DEBT1',
          name: '消费分期负债',
          assetClass: 'liability',
          valueBaseMinor: 40_000
        }
      ],
      mandatoryObligationsBaseMinor: 60_000,
      extraLiabilitiesBaseMinor: 10_000
    })

    // Total positive assets = 150,000 cash + 200,000 bond + 100,001 hybrid = 450,001 (liability excluded!)
    expect(res.totalPositiveAssetsBaseMinor).toBe(450_001)
    expect(res.totalLiabilitiesBaseMinor).toBe(50_000)
    expect(res.netWorthBaseMinor).toBe(400_001)
    expect(res.conservationExact).toBe(true)

    const byId = Object.fromEntries(res.buckets.map((b) => [b.bucketId, b]))
    // 150,000 liquid cash -> 60,000 mandatory_reserve + 90,000 liquid_cash (zero double counting!)
    expect(byId.mandatory_reserve.valueBaseMinor).toBe(60_000)
    expect(byId.liquid_cash.valueBaseMinor).toBe(90_000)
    expect(res.mandatoryShortfallBaseMinor).toBe(0)

    // Sum of all 4 bucket values === totalPositiveAssetsBaseMinor, sum of weights === 10_000
    const sumValues = res.buckets.reduce((acc, b) => acc + b.valueBaseMinor, 0)
    const sumWeights = res.buckets.reduce((acc, b) => acc + b.weightBps, 0)
    expect(sumValues).toBe(450_001)
    expect(sumWeights).toBe(10_000)

    // Shortfall case when mandatory obligations exceed liquid cash
    const shortfallRes = computeFourBucketLiquidity({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      cashBalances: [{ accountId: 'acc-1', label: '活期', valueBaseMinor: 30_000 }],
      holdings: [],
      mandatoryObligationsBaseMinor: 50_000
    })
    const sfById = Object.fromEntries(shortfallRes.buckets.map((b) => [b.bucketId, b]))
    expect(sfById.mandatory_reserve.valueBaseMinor).toBe(30_000)
    expect(sfById.liquid_cash.valueBaseMinor).toBe(0)
    expect(shortfallRes.mandatoryShortfallBaseMinor).toBe(20_000)
    expect(shortfallRes.conservationExact).toBe(true)

    // Frozen cash NEVER enters spendable liquidity or pays bills, and liability holdings are never double-counted!
    const frozenAndDedup = computeFourBucketLiquidity({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      cashBalances: [
        {
          accountId: 'acc-frozen',
          label: '主资金账户',
          availableCashBaseMinor: 100_000,
          frozenCashBaseMinor: 40_000,
          isLiquidCash: true
        }
      ],
      holdings: [
        {
          assetId: 'ast-eq',
          symbol: '510300',
          name: '沪深300ETF',
          assetClass: 'etf',
          valueBaseMinor: 260_000
        },
        {
          assetId: 'ast-liab',
          symbol: 'LOAN1',
          name: '个人信用贷',
          assetClass: 'liability',
          valueBaseMinor: 50_000
        }
      ],
      mandatoryObligationsBaseMinor: 120_000,
      creditCardDebtBaseMinor: 20_000,
      otherLiabilitiesBaseMinor: 50_000,
      otherLiabilitiesIncludesLiabilityHoldings: true
    })

    const fById = Object.fromEntries(frozenAndDedup.buckets.map((b) => [b.bucketId, b]))
    expect(frozenAndDedup.frozenCashBaseMinor).toBe(40_000)
    expect(fById.mandatory_reserve.valueBaseMinor).toBe(100_000)
    expect(fById.liquid_cash.valueBaseMinor).toBe(0)
    expect(frozenAndDedup.mandatoryShortfallBaseMinor).toBe(20_000)
    expect(frozenAndDedup.totalPositiveAssetsBaseMinor).toBe(400_000)
    expect(frozenAndDedup.totalLiabilitiesBaseMinor).toBe(70_000) // 20,000 card + 50,000 loan (NOT double counted to 120,000!)
    expect(frozenAndDedup.netWorthBaseMinor).toBe(330_000)
    expect(frozenAndDedup.conservationExact).toBe(true)
    const totalWeightWithFrozen =
      frozenAndDedup.buckets.reduce((s, b) => s + b.weightBps, 0) +
      frozenAndDedup.frozenCashWeightBps
    expect(totalWeightWithFrozen).toBe(10_000)
    expect(frozenAndDedup.obligationFxComplete).toBe(true)
    expect(frozenAndDedup.mandatoryReserveCoverageComplete).toBe(true)

    // Missing obligation FX suppresses definitive reserve & investable cash!
    const missingOblFx = computeFourBucketLiquidity({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      cashBalances: [{ accountId: 'acc-1', label: '活期', availableCashBaseMinor: 100_000 }],
      holdings: [],
      mandatoryObligationsBaseMinor: 30_000,
      obligationFxComplete: false
    })
    expect(missingOblFx.obligationFxComplete).toBe(false)
    expect(missingOblFx.mandatoryReserveCoverageComplete).toBe(false)
    expect(missingOblFx.mandatoryReserveBaseMinor).toBeNull()
    expect(missingOblFx.realInvestableCashBaseMinor).toBeNull()
  })
})

describe('v7 Engine 3: Decision Signals Guardrails, Lifecycle & 3d/7d/30d Outcomes', () => {
  it('normalizes all 8 raw states and applies guardrails when score vs action diverges', () => {
    expect(normalizeSignalAction('accumulate').canonicalAction).toBe('buy')
    expect(normalizeSignalAction('hold').canonicalAction).toBe('watch')
    expect(normalizeSignalAction('trim').canonicalAction).toBe('reduce')
    expect(normalizeSignalAction('强烈买入').canonicalAction).toBe('strong_buy')
    expect(normalizeSignalAction('清仓').canonicalAction).toBe('sell')

    // Consistent pair -> no guardrail triggered
    const ok = applySignalGuardrail({ rawScore: 88, rawAction: 'strong_buy' })
    expect(ok.guardrailApplied).toBe(false)
    expect(ok.finalAction).toBe('strong_buy')
    expect(ok.adjustedScore).toBe(88)

    // Severe contradiction: score 22 + strong_buy -> downgraded to watch, adjustedScore = 50
    const conflict = applySignalGuardrail({ rawScore: 22, rawAction: 'strong_buy' })
    expect(conflict.guardrailApplied).toBe(true)
    expect(conflict.rawScore).toBe(22)
    expect(conflict.rawAction).toBe('strong_buy')
    expect(conflict.finalAction).toBe('watch')
    expect(conflict.adjustedScore).toBe(50)
    expect(conflict.guardrailReason).toBeTruthy()

    // Over-conviction: score 70 + strong_buy -> downgraded to buy
    const overBull = applySignalGuardrail({ rawScore: 70, rawAction: 'strong_buy' })
    expect(overBull.guardrailApplied).toBe(true)
    expect(overBull.finalAction).toBe('buy')

    // Over-bearish: score 50 + sell -> downgraded to reduce
    const overBear = applySignalGuardrail({ rawScore: 50, rawAction: 'sell' })
    expect(overBear.guardrailApplied).toBe(true)
    expect(overBear.finalAction).toBe('reduce')
  })

  it('enforces lifecycle transitions and invalidates opposite active signal on same (symbol, strategyLens)', () => {
    expect(canTransitionSignalStatus('active', 'invalidated')).toBe(true)
    expect(canTransitionSignalStatus('active', 'expired')).toBe(true)
    expect(canTransitionSignalStatus('closed', 'archived')).toBe(true)
    expect(canTransitionSignalStatus('archived', 'active')).toBe(false)

    const existing = [
      makeSignal({ id: 'sig-old-buy', symbol: 'AAPL', market: 'US', strategyLens: 'quality_growth', finalAction: 'buy' }),
      makeSignal({ id: 'sig-other-lens', symbol: 'AAPL', market: 'US', strategyLens: 'crisis_hedge', finalAction: 'buy' }),
      makeSignal({ id: 'sig-same-dir', symbol: 'AAPL', market: 'US', strategyLens: 'quality_growth', finalAction: 'reduce' })
    ]

    const invalidated = reconcileActiveSignalsOnNewSignal(existing, {
      id: 'sig-new-sell',
      symbol: 'aapl',
      market: 'US',
      strategyLens: 'quality_growth',
      finalAction: 'sell'
    })
    expect(invalidated).toHaveLength(1)
    expect(invalidated[0].signalId).toBe('sig-old-buy')
    expect(invalidated[0].nextStatus).toBe('invalidated')
    expect(invalidated[0].supersededBySignalId).toBe('sig-new-sell')

    const expired = findExpiredActiveSignals(existing, '2026-12-10')
    expect(expired).toHaveLength(3)
    expect(expired[0].nextStatus).toBe('expired')

    // Cross-market duplicate symbol isolation (CN_A 000001 vs CN_OTC_FUND 000001 must NEVER cross-invalidate)
    const crossMarketExisting = [
      makeSignal({
        id: 'sig-fund-sell',
        assetId: 'ast-fund-1',
        symbol: '000001',
        market: 'CN_OTC_FUND',
        strategyLens: 'rebalance_value',
        finalAction: 'sell'
      })
    ]
    const noCrossCollide = reconcileActiveSignalsOnNewSignal(crossMarketExisting, {
      id: 'sig-cna-buy',
      assetId: 'ast-cna-1',
      symbol: '000001',
      market: 'CN_A',
      strategyLens: 'rebalance_value',
      finalAction: 'buy'
    })
    expect(noCrossCollide).toHaveLength(0)

    // Ambiguous market-null buy for 000001 MUST NOT invalidate confirmed CN_OTC_FUND 000001 sell
    const noAmbiguousInvalidate = reconcileActiveSignalsOnNewSignal(crossMarketExisting, {
      id: 'sig-null-market-buy',
      symbol: '000001',
      market: null,
      strategyLens: 'rebalance_value',
      finalAction: 'buy'
    })
    expect(noAmbiguousInvalidate).toHaveLength(0)
  })

  it('evaluates 3d/7d/30d outcomes accurately and computes hit-rate stats by horizon, action, and lens', () => {
    expect(addCalendarDays('2026-11-28', 3)).toBe('2026-12-01')

    const hitBuy = evaluateSignalOutcome({
      action: 'buy',
      entryPriceScaled: 100_000_000,
      observedPriceScaled: 105_000_000,
      horizon: '7d',
      targetDate: '2026-11-08',
      observedDate: '2026-11-09'
    })
    expect(hitBuy.verdict).toBe('hit')
    expect(hitBuy.returnBps).toBe(500)

    const hitSell = evaluateSignalOutcome({
      action: 'sell',
      entryPriceScaled: 100_000_000,
      observedPriceScaled: 94_000_000,
      horizon: '30d',
      targetDate: '2026-12-01',
      observedDate: '2026-12-01'
    })
    expect(hitSell.verdict).toBe('hit')
    expect(hitSell.returnBps).toBe(-600)

    const missBuy = evaluateSignalOutcome({
      action: 'strong_buy',
      entryPriceScaled: 100_000_000,
      observedPriceScaled: 96_000_000,
      horizon: '3d',
      targetDate: '2026-11-04',
      observedDate: '2026-11-04'
    })
    expect(missBuy.verdict).toBe('miss')
    expect(missBuy.returnBps).toBe(-400)

    const watchOutcome = evaluateSignalOutcome({
      action: 'watch',
      entryPriceScaled: 100_000_000,
      observedPriceScaled: 112_000_000,
      horizon: '7d',
      targetDate: '2026-11-08',
      observedDate: '2026-11-08'
    })
    expect(watchOutcome.verdict).toBe('neutral')
    expect(watchOutcome.returnBps).toBe(1200)

    const pendingOutcome = evaluateSignalOutcome({
      action: 'buy',
      entryPriceScaled: 100_000_000,
      observedPriceScaled: null,
      horizon: '30d',
      targetDate: '2026-12-01',
      observedDate: null
    })
    expect(pendingOutcome.verdict).toBe('pending')

    const sig1 = makeSignal({
      id: 's1',
      finalAction: 'buy',
      strategyLens: 'rebalance_value',
      outcomes: {
        '3d': evaluateSignalOutcome({
          action: 'buy',
          entryPriceScaled: 100_000_000,
          observedPriceScaled: 102_000_000,
          horizon: '3d',
          targetDate: '2026-11-04',
          observedDate: '2026-11-04'
        }),
        '7d': hitBuy,
        '30d': pendingOutcome,
        '60d': { ...pendingOutcome, horizon: '60d', targetDate: '2027-01-20' }
      }
    })
    const sig2 = makeSignal({
      id: 's2',
      finalAction: 'buy',
      strategyLens: 'rebalance_value',
      outcomes: {
        '3d': missBuy,
        '7d': evaluateSignalOutcome({
          action: 'buy',
          entryPriceScaled: 100_000_000,
          observedPriceScaled: 95_000_000,
          horizon: '7d',
          targetDate: '2026-11-08',
          observedDate: '2026-11-08'
        }),
        '30d': pendingOutcome,
        '60d': { ...pendingOutcome, horizon: '60d', targetDate: '2027-01-20' }
      }
    })

    const stats = computeDecisionSignalStats([sig1, sig2])
    expect(stats.totalSignals).toBe(2)
    expect(stats.byHorizon['7d'].hitCount).toBe(1)
    expect(stats.byHorizon['7d'].missCount).toBe(1)
    expect(stats.byHorizon['7d'].hitRateBps).toBe(5000)
    expect(stats.byAction.buy.hitRateBps).toBe(5000)
    expect(stats.byStrategyLens.rebalance_value.hitRateBps).toBe(5000)
  })
})

describe('v7 Engine 4: Risk & Exposure 6-Flag Dashboard + Watchlist Next-Actions', () => {
  it.each(['en', 'zh-CN'] as const)('formats drawdown after rounding without negative zero (%s)', (locale) => {
    for (const ratio of [0, -0, -0.000001, -0.03]) {
      const result = computePortfolioRiskExposure({
        scope: 'investment', groupScopeKey: 'ALL', asOfDate: '2026-12-13', baseCurrency: 'CNY',
        positions: [], cashBalances: [{ currency: 'CNY', valueBaseMinor: 100_000 }],
        currentDrawdownRatio: ratio
      }, locale)
      const flag = result.flags.find((item) => item.id === 'drawdown')!
      expect(flag.metricText).toBe(ratio === -0.03 ? '-3.00%' : '0.00%')
      expect(flag.detail).toContain(flag.metricText)
      expect(flag.detail).not.toMatch(/-0\.00%|--/)
    }
  })

  it('NEVER claims normal when price coverage is incomplete or FX is stale/missing', () => {
    // Case A: Missing price -> concentration & drawdown flags are unavailable (NEVER normal!)
    const incomplete = computePortfolioRiskExposure({
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      positions: [
        {
          assetId: 'a1',
          symbol: '600519',
          name: '贵州茅台',
          market: 'CN_A',
          assetClass: 'equity_cn',
          currency: 'CNY',
          marketValueBaseMinor: 100_000,
          marketPriceScaled: 100_000_000,
          missingPrice: false,
          missingFx: false
        },
        {
          assetId: 'a2',
          symbol: 'AAPL',
          name: 'Apple',
          market: 'US',
          assetClass: 'equity_us',
          currency: 'USD',
          marketValueBaseMinor: null,
          marketPriceScaled: null,
          missingPrice: true,
          missingFx: false
        }
      ],
      currentDrawdownRatio: -0.02
    })

    const flagMapA = Object.fromEntries(incomplete.flags.map((f) => [f.id, f]))
    expect(incomplete.valuationComplete).toBe(false)
    expect(flagMapA.price_fx_quality.status).toBe('alert')
    expect(flagMapA.single_concentration.status).toBe('unavailable')
    expect(flagMapA.category_concentration.status).toBe('unavailable')
    expect(flagMapA.drawdown.status).toBe('unavailable')
    expect(incomplete.overallStatus).toBe('alert')

    // Case B: Balanced portfolio, complete prices, but stale FX -> NO flag may claim normal!
    const balancedPositions = [
      {
        assetId: 'a1',
        symbol: '510300',
        name: '沪深300ETF',
        market: 'CN_ETF' as const,
        assetClass: 'etf' as const,
        currency: 'CNY' as const,
        marketValueBaseMinor: 150_000,
        marketPriceScaled: 4_000_000,
        missingPrice: false,
        missingFx: false,
        stopLossPriceScaled: 3_000_000
      },
      {
        assetId: 'a2',
        symbol: 'TLT',
        name: '美债ETF',
        market: 'US' as const,
        assetClass: 'fixed_income' as const,
        currency: 'USD' as const,
        marketValueBaseMinor: 150_000,
        marketPriceScaled: 90_000_000,
        missingPrice: false,
        missingFx: false
      },
      {
        assetId: 'a3',
        symbol: 'AU9999',
        name: '黄金现货',
        market: 'GOLD_CN' as const,
        assetClass: 'gold' as const,
        currency: 'CNY' as const,
        marketValueBaseMinor: 150_000,
        marketPriceScaled: 600_000_000,
        missingPrice: false,
        missingFx: false
      },
      {
        assetId: 'a4',
        symbol: '600519',
        name: '贵州茅台',
        market: 'CN_A' as const,
        assetClass: 'equity_cn' as const,
        currency: 'CNY' as const,
        marketValueBaseMinor: 150_000,
        marketPriceScaled: 1_500_000_000,
        missingPrice: false,
        missingFx: false
      },
      {
        assetId: 'a5',
        symbol: '00700',
        name: '腾讯控股',
        market: 'HK' as const,
        assetClass: 'equity_hk' as const,
        currency: 'HKD' as const,
        marketValueBaseMinor: 150_000,
        marketPriceScaled: 400_000_000,
        missingPrice: false,
        missingFx: false
      }
    ]

    const staleFx = computePortfolioRiskExposure({
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      positions: balancedPositions,
      cashBalances: [
        { currency: 'CNY', valueBaseMinor: 150_000 },
        { currency: 'USD', valueBaseMinor: 100_000, staleFx: true }
      ],
      currentDrawdownRatio: -0.03,
      activeSignals: [makeSignal({ symbol: '510300', market: 'CN_ETF', finalAction: 'watch' })]
    })

    expect(staleFx.fxQualityComplete).toBe(false)
    expect(staleFx.flags.every((f) => f.status !== 'normal')).toBe(true)
    expect(staleFx.overallStatus).toBe('warning')

    // Case C: Same balanced portfolio with fresh FX & prices -> all 6 flags are normal
    const allFresh = computePortfolioRiskExposure({
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      positions: balancedPositions,
      cashBalances: [
        { currency: 'CNY', valueBaseMinor: 150_000 },
        { currency: 'USD', valueBaseMinor: 100_000, staleFx: false }
      ],
      currentDrawdownRatio: -0.03,
      activeSignals: [makeSignal({ symbol: '510300', market: 'CN_ETF', finalAction: 'watch' })]
    })
    expect(allFresh.valuationComplete).toBe(true)
    expect(allFresh.fxQualityComplete).toBe(true)
    expect(allFresh.flags.every((f) => f.status === 'normal')).toBe(true)
    expect(allFresh.overallStatus).toBe('normal')
  })

  it('aggregates ALL non-zero market & currency tail groups without silently dropping them', () => {
    const res = computePortfolioRiskExposure({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      positions: [
        { assetId: 'p1', symbol: 'S1', name: 'A股', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', marketValueBaseMinor: 500_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p2', symbol: 'S2', name: '美股', market: 'US', assetClass: 'equity_us', currency: 'USD', marketValueBaseMinor: 200_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p3', symbol: 'S3', name: '港股', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', marketValueBaseMinor: 100_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p4', symbol: 'S4', name: '欧股', market: 'NON_STANDARD', assetClass: 'equity_global', currency: 'EUR', marketValueBaseMinor: 50_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p5', symbol: 'S5', name: '日股', market: 'CN_ETF', assetClass: 'etf', currency: 'JPY', marketValueBaseMinor: 20_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p6', symbol: 'S6', name: '英镑债', market: 'CASH_FI', assetClass: 'fixed_income', currency: 'GBP', marketValueBaseMinor: 10_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p7', symbol: 'S7', name: '新币基金', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'SGD', marketValueBaseMinor: 1_000, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false },
        { assetId: 'p8', symbol: 'S8', name: '黄金', market: 'GOLD_CN', assetClass: 'gold', currency: 'CNY', marketValueBaseMinor: 500, marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false }
      ]
    })

    // All 7 currencies and all 8 markets preserved!
    expect(res.currencyExposure).toHaveLength(7)
    expect(res.marketExposure).toHaveLength(8)
    expect(res.currencyExposure.some((c) => c.key === 'SGD')).toBe(true)
    expect(res.marketExposure.some((m) => m.key === 'GOLD_CN')).toBe(true)
    expect(res.currencyExposure.reduce((s, c) => s + c.weightBps, 0)).toBe(10_000)
    expect(res.marketExposure.reduce((s, m) => s + m.weightBps, 0)).toBe(10_000)
  })

  it('maps watchlist items to 3-segment next actions combining price triggers and active AI signals', () => {
    const items: WatchlistItemRecord[] = [
      {
        id: 'wl-1',
        instrumentId: null,
        market: 'CN_A',
        symbol: '600519',
        name: '贵州茅台',
        currency: 'CNY',
        priceUnit: 'share',
        assetClass: 'equity_cn',
        targetBuyPriceScaled: 1_500_000_000,
        drawdownFromHighBps: null,
        high52wPriceScaled: 1_800_000_000,
        thesisNote: '核心消费',
        strategyTag: 'value',
        latestPriceScaled: 1_450_000_000,
        latestQuoteAt: '2026-12-12T07:00:00Z',
        alertRuleId: null,
        triggerStatus: 'target_hit',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-12-12T07:00:00Z'
      },
      {
        id: 'wl-2',
        instrumentId: null,
        market: 'US',
        symbol: 'NVDA',
        name: 'NVIDIA',
        currency: 'USD',
        priceUnit: 'share',
        assetClass: 'equity_us',
        targetBuyPriceScaled: 100_000_000,
        drawdownFromHighBps: null,
        high52wPriceScaled: 150_000_000,
        thesisNote: null,
        strategyTag: null,
        latestPriceScaled: 95_000_000,
        latestQuoteAt: '2026-12-12T07:00:00Z',
        alertRuleId: null,
        triggerStatus: 'target_hit',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-12-12T07:00:00Z'
      },
      {
        id: 'wl-3',
        instrumentId: null,
        market: 'HK',
        symbol: '00700',
        name: '腾讯控股',
        currency: 'HKD',
        priceUnit: 'share',
        assetClass: 'equity_hk',
        targetBuyPriceScaled: 350_000_000,
        drawdownFromHighBps: null,
        high52wPriceScaled: null,
        thesisNote: null,
        strategyTag: null,
        latestPriceScaled: null,
        latestQuoteAt: null,
        alertRuleId: null,
        triggerStatus: 'watching',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-12-12T07:00:00Z'
      }
    ]

    const actions = computeWatchlistNextActions({
      watchlist: items,
      activeSignals: [
        makeSignal({ id: 's-buy', reportId: 'rep-10', symbol: '600519', market: 'CN_A', finalAction: 'buy', adjustedScore: 80 }),
        makeSignal({ id: 's-sell', reportId: 'rep-11', symbol: 'NVDA', market: 'US', finalAction: 'sell', adjustedScore: 20 })
      ]
    })

    expect(actions[0].severity).toBe('opportunity')
    expect(actions[0].latestReportId).toBe('rep-10')
    expect(actions[0].activeSignalAction).toBe('buy')

    // Target hit + defensive AI sell -> caution (not blind buy!)
    expect(actions[1].severity).toBe('caution')
    expect(actions[1].statusLabel).toContain('防守')
    expect(actions[1].latestReportId).toBe('rep-11')

    // Missing price -> unavailable
    expect(actions[2].severity).toBe('unavailable')

    // Instrument-identity join: CN_A 000001 vs CN_OTC_FUND 000001 MUST NOT cross-join signals or concentration!
    const duplicateSymRisk = computePortfolioRiskExposure({
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      positions: [
        {
          assetId: 'ast-cna-000001',
          symbol: '000001',
          name: '平安银行',
          market: 'CN_A',
          assetClass: 'equity_cn',
          currency: 'CNY',
          marketValueBaseMinor: 150_000,
          marketPriceScaled: 10_000_000,
          missingPrice: false,
          missingFx: false
        },
        {
          assetId: 'ast-fund-000001',
          symbol: '000001',
          name: '华夏成长混合',
          market: 'CN_OTC_FUND',
          assetClass: 'mutual_fund',
          currency: 'CNY',
          marketValueBaseMinor: 150_000,
          marketPriceScaled: 1_000_000,
          missingPrice: false,
          missingFx: false
        }
      ],
      cashBalances: [{ currency: 'CNY', valueBaseMinor: 700_000 }],
      activeSignals: [
        // Market-null ambiguous signal must be ignored
        makeSignal({ id: 'sig-amb', symbol: '000001', market: null, finalAction: 'sell' }),
        // HK signal for 000001 must NOT match CN_A or CN_OTC_FUND
        makeSignal({ id: 'sig-hk', symbol: '000001', market: 'HK', finalAction: 'sell' })
      ]
    })
    const dupFlagMap = Object.fromEntries(duplicateSymRisk.flags.map((f) => [f.id, f]))
    // Each 000001 is 15% (below 20% warn), NOT erroneously merged to 30% alert!
    expect(dupFlagMap.single_concentration.status).toBe('normal')
    expect(dupFlagMap.defensive_ai_signal.status).toBe('unavailable')
  })
})

describe('v7 Engine 5: Local Agent Context Pack, Strategy Lenses & Strict Parser', () => {
  const sampleSummary: PortfolioSummary = {
    scope: 'investment',
    groupScopeKey: 'ALL',
    baseCurrency: 'CNY',
    displayCurrency: 'CNY',
    displayFxRateMicros: 1_000_000,
    asOf: '2026-12-12',
    totalAssetsBaseMinor: 500_000_00,
    totalLiabilitiesBaseMinor: 20_000_00,
    netWorthBaseMinor: 480_000_00,
    cashTotalBaseMinor: 100_000_00,
    cashFrozenBaseMinor: 0,
    cashAvailableBaseMinor: 100_000_00,
    creditCardDebtBaseMinor: 20_000_00,
    otherLiabilitiesBaseMinor: 0,
    dailyChangeBaseMinor: 1_500_00,
    dailyChangeRatio: 0.0031,
    attribution: {
      pricePnlBaseMinor: 50_000_00,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 5_000_00,
      uncapitalizedFeeBaseMinor: 500_00,
      totalNetPnlBaseMinor: 54_500_00
    },
    xirr: { rate: 0.125, status: 'ok' },
    twr: { points: [], cumulativeTwr: 0.142, maxDrawdown: -0.085, hasBreaks: false },
    assetClassBreakdown: [],
    currencyExposure: []
  }

  const sampleCashMetrics: CashMetricsSummary = {
    familyRealInvestableBaseMinor: 80_000_00,
    personalRealInvestableBaseMinor: 80_000_00,
    totalMandatoryReservedBaseMinor: 20_000_00,
    accountShortfalls: [],
    reservedByAccountCurrency: {}
  }

  const samplePositions: ComputedPosition[] = [
    makePosition({
      symbol: '600519',
      name: '贵州茅台',
      accountId: 'acc-broker-secret',
      marketValueBaseMinor: 400_000_00,
      costBasisBaseMinor: 350_000_00,
      unrealizedPnlBaseMinor: 50_000_00
    })
  ]

  const sampleRisk = computePortfolioRiskExposure({
    scope: 'investment',
    groupScopeKey: 'ALL',
    asOfDate: '2026-12-12',
    baseCurrency: 'CNY',
    positions: [
      {
        assetId: 'ast-600519',
        symbol: '600519',
        name: '贵州茅台',
        market: 'CN_A',
        assetClass: 'equity_cn',
        currency: 'CNY',
        marketValueBaseMinor: 400_000_00,
        marketPriceScaled: 110_000_000,
        missingPrice: false,
        missingFx: false
      }
    ],
    cashBalances: [{ currency: 'CNY', valueBaseMinor: 100_000_00 }],
    currentDrawdownRatio: -0.085
  })

  const sampleIntel: IntelItemRecord[] = [
    {
      id: 'intel-1',
      feedId: 'feed-1',
      feedName: 'Finance RSS',
      region: 'cn',
      title: '消费龙头发布季度分红公告',
      summaryText: '摘要',
      linkUrl: 'https://example.com/news/1',
      publishedAt: '2026-12-11T10:00:00Z',
      matchedSymbols: ['600519'],
      fetchedAt: '2026-12-11T11:00:00Z'
    }
  ]

  it('exposes all 5 strategy lenses and strict draft-07 JSON schema', () => {
    expect(STRATEGY_LENS_LIST).toHaveLength(5)
    expect(Object.keys(STRATEGY_LENSES).sort()).toEqual([
      'crisis_hedge',
      'dividend_cashflow',
      'quality_growth',
      'rebalance_value',
      'trend_anti_chase'
    ])
    expect(DEFAULT_LOCAL_AGENT_CONFIG.includeAmounts).toBe(false)
    expect(DEFAULT_LOCAL_AGENT_CONFIG.privacyMode).toBe('privacy_ratio_only')
    expect(RESEARCH_ARTIFACT_JSON_SCHEMA.$schema).toBe('http://json-schema.org/draft-07/schema#')
    expect(RESEARCH_ARTIFACT_JSON_SCHEMA.additionalProperties).toBe(false)
    expect(RESEARCH_ARTIFACT_JSON_SCHEMA.properties.signals.items.additionalProperties).toBe(false)
  })

  it.each([false, true])('isolates one symbol in the pack and both prompts (ratioOnly=%s)', (privacyRatioOnly) => {
    const input: Parameters<typeof buildAnalysisContextPack>[0] = {
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'rebalance_value',
      targetMode: 'single_symbol',
      focusSymbols: [' aaa '],
      privacyRatioOnly,
      summary: sampleSummary,
      positions: [
        makePosition({ symbol: 'AAA', name: 'Asset A', accountId: 'a' }),
        makePosition({ symbol: 'BBB', name: 'Asset B', accountId: 'b' })
      ],
      accountNameById: { a: 'Broker-A', b: 'Broker-B' },
      taxonomyTagsByAssetId: { 'ast-AAA': ['Broker-B'] },
      watchlist: ['AAA', 'BBB'].map((symbol): WatchlistItemRecord => ({
        id: symbol, instrumentId: null, symbol, name: symbol, market: 'US', currency: 'USD',
        priceUnit: 'share', assetClass: 'equity_us', targetBuyPriceScaled: null,
        drawdownFromHighBps: null, high52wPriceScaled: null, thesisNote: 'See BBB',
        strategyTag: 'Broker-B', latestPriceScaled: null, latestQuoteAt: null,
        alertRuleId: null, triggerStatus: 'watching',
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-12-12T07:00:00Z'
      })),
      riskExposure: {
        ...sampleRisk,
        flags: sampleRisk.flags.map((flag) => ({ ...flag, metricText: 'BBB', detail: 'Broker-B' }))
      },
      cashMetrics: sampleCashMetrics,
      reserveWindowDays: 30,
      recentIntel: [{ ...sampleIntel[0], title: 'AAA vs BBB', matchedSymbols: ['AAA', 'BBB'] }],
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    }
    const pack = buildAnalysisContextPack(input)
    expect(pack.focusSymbols).toEqual(['AAA'])
    expect(pack.holdings.map((h) => h.symbol)).toEqual(['AAA'])
    expect(pack.holdings[0].accountLabel).toBe(privacyRatioOnly ? undefined : 'Broker-A')
    expect(pack.watchlist.map((w) => w.symbol)).toEqual(['AAA'])
    expect(pack.portfolioOverview.netWorthBaseMinor).toBeUndefined()
    expect(pack.riskExposure.flags).toEqual([])
    expect(pack.recentIntelHeadlines).toEqual([])
    expect(JSON.stringify(pack)).not.toMatch(/BBB|Broker-B/)
    expect(buildAnalysisContextPack({ ...input, targetMode: undefined })).toEqual(pack)
    expect(buildAnalysisContextPack({ ...input, focusSymbols: ['UNKNOWN'] }).holdings).toEqual([])
    for (const focusSymbols of [undefined, [], ['  '], ['AAA', 'BBB']]) {
      expect(() => buildAnalysisContextPack({ ...input, focusSymbols })).toThrow()
    }

    // Even a stale portfolio pack must be narrowed again at serialization time.
    const portfolio = buildAnalysisContextPack({ ...input, targetMode: 'portfolio', focusSymbols: [] })
    expect(portfolio.holdings).toHaveLength(2)
    for (const target of ['manual_paste', 'codex'] as const) {
      const { combinedPrompt } = buildLocalAgentPrompt({
        ...portfolio, targetMode: 'single_symbol', focusSymbols: ['AAA']
      }, target)
      expect(combinedPrompt).toContain('AAA')
      expect(combinedPrompt).not.toMatch(/BBB|Broker-B/)
      expect(combinedPrompt.includes('Broker-A')).toBe(!privacyRatioOnly)
    }
  })

  it('defaults to ratio-only redacted mode and includes amounts only when explicitly enabled', () => {
    const defaultPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'rebalance_value',
      summary: sampleSummary,
      positions: samplePositions,
      accountNameById: { 'acc-broker-secret': '我的私密券商主账户' },
      watchlist: [],
      riskExposure: sampleRisk,
      cashMetrics: sampleCashMetrics,
      reserveWindowDays: 30,
      recentIntel: sampleIntel,
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    })

    expect(defaultPack.includeAmounts).toBe(false)
    expect(defaultPack.privacyMode).toBe('privacy_ratio_only')
    expect(defaultPack.portfolioOverview.netWorthBaseMinor).toBeUndefined()
    expect(defaultPack.holdings[0].marketValueBaseMinor).toBeUndefined()
    expect(defaultPack.holdings[0].accountLabel).toBeUndefined()
    expect(JSON.stringify(defaultPack)).not.toContain('我的私密券商主账户')

    const fullPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'rebalance_value',
      includeAmounts: true,
      summary: sampleSummary,
      positions: samplePositions,
      accountNameById: { 'acc-broker-secret': '我的私密券商主账户' },
      watchlist: [],
      riskExposure: sampleRisk,
      cashMetrics: sampleCashMetrics,
      reserveWindowDays: 30,
      recentIntel: sampleIntel,
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    })

    expect(fullPack.includeAmounts).toBe(true)
    expect(fullPack.privacyMode).toBe('full_amounts')
    expect(fullPack.portfolioOverview.netWorthBaseMinor).toBe(480_000_00)
    expect(fullPack.holdings[0].marketValueBaseMinor).toBe(400_000_00)
    expect(fullPack.holdings[0].accountLabel).toBe('我的私密券商主账户')
    expect(fullPack.redactionAudit.forbiddenKeysFound).toEqual([])

    const ratioPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'rebalance_value',
      privacyRatioOnly: true,
      summary: sampleSummary,
      positions: samplePositions,
      accountNameById: { 'acc-broker-secret': 'MySecretBank' },
      taxonomyTagsByAssetId: { 'ast-600519': ['MySecretBank-CustomTag'] },
      watchlist: [
        {
          id: 'w1',
          instrumentId: null,
          market: 'US',
          symbol: 'AAPL',
          name: 'Apple',
          currency: 'USD',
          priceUnit: 'share',
          assetClass: 'equity_us',
          targetBuyPriceScaled: 200_000_000,
          drawdownFromHighBps: 1000,
          high52wPriceScaled: 240_000_000,
          thesisNote: 'Move 2,500 CNY from MySecretBank to buy 100 shares',
          strategyTag: 'MySecretBank-2500CNY-Tag',
          latestPriceScaled: 220_000_000,
          latestQuoteAt: '2026-12-12T07:00:00Z',
          alertRuleId: null,
          triggerStatus: 'watching',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-12-12T07:00:00Z'
        },
        {
          id: 'w2',
          instrumentId: null,
          market: 'CN_A',
          symbol: '600519',
          name: '贵州茅台',
          currency: 'CNY',
          priceUnit: 'share',
          assetClass: 'equity_cn',
          targetBuyPriceScaled: null,
          drawdownFromHighBps: null,
          high52wPriceScaled: null,
          thesisNote: null,
          strategyTag: 'quality_growth',
          latestPriceScaled: null,
          latestQuoteAt: null,
          alertRuleId: null,
          triggerStatus: 'watching',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-12-12T07:00:00Z'
        }
      ],
      riskExposure: sampleRisk,
      cashMetrics: sampleCashMetrics,
      reserveWindowDays: 30,
      recentIntel: sampleIntel,
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    })

    expect(ratioPack.includeAmounts).toBe(false)
    expect(ratioPack.privacyMode).toBe('privacy_ratio_only')
    expect(ratioPack.redactionAudit.amountsStripped).toBe(true)
    expect(ratioPack.redactionAudit.accountNamesStripped).toBe(true)
    expect(ratioPack.redactionAudit.forbiddenKeysFound).toEqual([])
    expect(ratioPack.holdings[0].taxonomyTags).toEqual([])
    const wlAapl = ratioPack.watchlist.find((w) => w.symbol === 'AAPL')!
    const wlMoutai = ratioPack.watchlist.find((w) => w.symbol === '600519')!
    expect(wlAapl.thesisNote).toBeUndefined()
    expect(wlAapl.strategyTag).toBe('other')
    expect(wlMoutai.strategyTag).toBe('quality_growth')
    expect(sanitizeStrategyTagForRatioMode('MySecretBank 2,500 CNY')).toBe('other')

    const serialized = JSON.stringify(ratioPack)
    expect(serialized).not.toContain('48000000')
    expect(serialized).not.toContain('40000000')
    expect(serialized).not.toContain('220000000')
    expect(serialized).not.toContain('MySecretBank')
    expect(serialized).not.toContain('2,500 CNY')
    expect(serialized).not.toContain('thesisNote')
    expect(serialized).not.toContain('marketValueBaseMinor')
    expect(serialized).not.toContain('quantityScaled')
    expect(serialized).not.toContain('accountLabel')
    expect(ratioPack.holdings[0].weightBps).toBe(8000)
    expect(wlAapl.distanceToTargetPct).toBe(10)

    // Prompt determinism, ratio-only projection before hashing, & personal terminology check
    const prompt1 = buildLocalAgentPrompt(ratioPack, 'agy')
    const prompt2 = buildLocalAgentPrompt(ratioPack, 'agy')
    expect(prompt1.promptHash).toBe(prompt2.promptHash)
    expect(prompt1.combinedPrompt).toContain('个人总资产')
    expect(prompt1.combinedPrompt).not.toMatch(/\u5bb6\u5ead/)
    expect(prompt1.combinedPrompt).not.toContain('MySecretBank')
    expect(prompt1.combinedPrompt).not.toContain('2,500 CNY')
    expect(prompt1.combinedPrompt).not.toContain('thesisNote')

    // Even if a dirty pack with privacyMode='privacy_ratio_only' is passed to buildLocalAgentPrompt,
    // it MUST project out leaked fields BEFORE serialization & promptHash!
    const dirtyRatioPack = structuredClone(ratioPack)
    const dirtyAapl = dirtyRatioPack.watchlist.find((w) => w.symbol === 'AAPL')!
    dirtyAapl.thesisNote = 'LEAKED MySecretBank 2,500 CNY'
    dirtyAapl.strategyTag = 'MySecretBank-custom'
    dirtyRatioPack.holdings[0].accountLabel = 'MySecretBank'
    dirtyRatioPack.holdings[0].marketValueBaseMinor = 999_999
    const sanitizedPrompt = buildLocalAgentPrompt(dirtyRatioPack, 'agy')
    expect(sanitizedPrompt.promptHash).toBe(prompt1.promptHash)
    expect(sanitizedPrompt.combinedPrompt).not.toContain('LEAKED')
    expect(sanitizedPrompt.combinedPrompt).not.toContain('MySecretBank')
    expect(sanitizedPrompt.combinedPrompt).not.toContain('999999')

    // Cross-currency shortfall test: NEVER sum mixed native currencies without dated FX!
    const multiCurrencyCashMetrics: CashMetricsSummary = {
      ...sampleCashMetrics,
      accountShortfalls: [
        {
          accountId: 'acc-cny',
          currency: 'CNY',
          availableCashMinor: 0,
          frozenCashMinor: 0,
          totalDueMinor: 100_000,
          shortfallMinor: 100_000,
          items: []
        },
        {
          accountId: 'acc-usd',
          currency: 'USD',
          availableCashMinor: 0,
          frozenCashMinor: 0,
          totalDueMinor: 50_000,
          shortfallMinor: 50_000,
          items: []
        }
      ]
    }
    const missingFxShortfallPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'crisis_hedge',
      includeAmounts: true,
      summary: sampleSummary,
      positions: samplePositions,
      watchlist: [],
      riskExposure: sampleRisk,
      cashMetrics: multiCurrencyCashMetrics,
      reserveWindowDays: 30,
      recentIntel: [],
      dataHealthGrade: 'degraded',
      valuationCoveragePct: 100
    })
    expect(missingFxShortfallPack.cashflowAndObligations.shortfallCoverageComplete).toBe(false)
    expect(missingFxShortfallPack.cashflowAndObligations.totalShortfallBaseMinor).toBeNull()

    const convertedShortfallPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'crisis_hedge',
      includeAmounts: true,
      summary: sampleSummary,
      positions: samplePositions,
      watchlist: [],
      riskExposure: sampleRisk,
      cashMetrics: multiCurrencyCashMetrics,
      accountShortfallsBase: [
        { accountId: 'acc-cny', currency: 'CNY', shortfallBaseMinor: 100_000 },
        { accountId: 'acc-usd', currency: 'USD', shortfallBaseMinor: 360_000 }
      ],
      reserveWindowDays: 30,
      recentIntel: [],
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    })
    expect(convertedShortfallPack.cashflowAndObligations.shortfallCoverageComplete).toBe(true)
    expect(convertedShortfallPack.cashflowAndObligations.totalShortfallBaseMinor).toBe(460_000)

    // P0 Ratio-only editable display name & non-canonical symbol leak test ('TEST BANK 100000 CNY')
    const sentinelHolding = makePosition({
      assetId: 'ast-sentinel',
      symbol: 'TEST BANK 100000 CNY',
      name: 'TEST BANK 100000 CNY',
      marketValueBaseMinor: 400_000_00
    })
    const sentinelRisk = computePortfolioRiskExposure({
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      positions: [
        {
          assetId: 'ast-sentinel',
          symbol: 'TEST BANK 100000 CNY',
          name: 'TEST BANK 100000 CNY',
          market: 'NON_STANDARD',
          assetClass: 'bank_wealth',
          currency: 'CNY',
          marketValueBaseMinor: 400_000_00,
          marketPriceScaled: 100_000_000,
          missingPrice: false,
          missingFx: false,
          stopLossPriceScaled: 120_000_000
        }
      ],
      cashBalances: [{ currency: 'CNY', valueBaseMinor: 100_000_00 }]
    })
    const sanitizedRiskOnly = sanitizeRiskExposureForRatioMode(sentinelRisk)
    expect(JSON.stringify(sanitizedRiskOnly)).not.toContain('TEST BANK 100000 CNY')
    expect(CANONICAL_TICKER_RE.test('TEST BANK 100000 CNY')).toBe(false)

    const sentinelRatioPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'rebalance_value',
      privacyRatioOnly: true,
      summary: sampleSummary,
      positions: [sentinelHolding],
      watchlist: [
        {
          id: 'w-sent',
          instrumentId: null,
          market: 'NON_STANDARD',
          symbol: 'TEST BANK 100000 CNY',
          name: 'TEST BANK 100000 CNY',
          currency: 'CNY',
          priceUnit: 'share',
          assetClass: 'bank_wealth',
          targetBuyPriceScaled: null,
          drawdownFromHighBps: null,
          high52wPriceScaled: null,
          thesisNote: 'TEST BANK 100000 CNY',
          strategyTag: 'TEST BANK 100000 CNY',
          latestPriceScaled: null,
          latestQuoteAt: null,
          alertRuleId: null,
          triggerStatus: 'watching',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-12-12T07:00:00Z'
        }
      ],
      riskExposure: sentinelRisk,
      cashMetrics: sampleCashMetrics,
      reserveWindowDays: 30,
      focusSymbols: ['SAMPLE ACCT 12000 USD', 'TEST BANK 100000 CNY'],
      recentIntel: [
        {
          id: 'intel-sentinel-1',
          feedId: 'feed-sentinel-1',
          title: 'Macro update headline',
          summaryText: 'Neutral macro summary',
          linkUrl: 'https://example.com/news/1',
          feedName: 'TEST BANK 100000 CNY',
          region: 'global',
          publishedAt: '2026-12-12T07:30:00Z',
          fetchedAt: '2026-12-12T07:35:00Z',
          matchedSymbols: ['SAMPLE ACCT 12000 USD', 'TEST BANK 100000 CNY']
        }
      ],
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    })

    const sentinelPackJson = JSON.stringify(sentinelRatioPack)
    const sentinelPrompt = buildLocalAgentPrompt(sentinelRatioPack, 'agy')
    expect(sentinelRatioPack.holdings[0].name).toBeUndefined()
    expect(sentinelRatioPack.holdings[0].symbol).toBe('ASSET-1')
    expect(sentinelRatioPack.watchlist[0].name).toBeUndefined()
    // Reuses identical stable opaque token when holding and watchlist share the same raw symbol
    expect(sentinelRatioPack.watchlist[0].symbol).toBe('ASSET-1')
    expect(sentinelRatioPack.focusSymbols).toEqual(['FOCUS-1', 'ASSET-1'])
    expect(sentinelRatioPack.recentIntelHeadlines[0].feedName).toBe('GLOBAL_FEED')
    expect(sentinelRatioPack.recentIntelHeadlines[0].matchedSymbols).toEqual(['ASSET-1', 'FOCUS-1'])
    expect(sentinelPackJson).not.toContain('TEST BANK 100000 CNY')
    expect(sentinelPackJson).not.toContain('SAMPLE ACCT 12000 USD')
    expect(sentinelPrompt.combinedPrompt).not.toContain('TEST BANK 100000 CNY')
    expect(sentinelPrompt.combinedPrompt).not.toContain('SAMPLE ACCT 12000 USD')
    expect(sentinelRatioPack.redactionAudit.forbiddenKeysFound).toEqual([])

    // Obligation FX incomplete -> suppress investableCash & mandatoryReserved to null
    const missingOblFxPack = buildAnalysisContextPack({
      generatedAt: '2026-12-12T08:00:00Z',
      asOfDate: '2026-12-12',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'crisis_hedge',
      includeAmounts: true,
      summary: sampleSummary,
      positions: samplePositions,
      watchlist: [],
      riskExposure: sampleRisk,
      cashMetrics: sampleCashMetrics,
      obligationFxComplete: false,
      reserveWindowDays: 30,
      recentIntel: [],
      dataHealthGrade: 'degraded',
      valuationCoveragePct: 100
    })
    expect(missingOblFxPack.cashflowAndObligations.obligationFxComplete).toBe(false)
    expect(missingOblFxPack.cashflowAndObligations.personalRealInvestableBaseMinor).toBeNull()
    expect(missingOblFxPack.portfolioOverview.personalRealInvestableBaseMinor).toBeNull()
  })

  it('strictly parses fenced JSON, rejects malformed input, and applies risk guardrails', () => {
    const fencedOutput = [
      '以下是您的研究报告：',
      '```json',
      JSON.stringify({
        schemaVersion: 1,
        title: '12月再平衡体检',
        summary: '单一持仓偏高，建议适度分散并留足现金垫。',
        marketRegime: '震荡分化',
        portfolioDiagnosis: ['单一标的占比 80% 显著偏高'],
        actionPlan: ['逢高分批减仓至 30% 以下'],
        riskWarnings: ['集中度预警已触发'],
        signals: [
          {
            symbol: '600519',
            name: '贵州茅台',
            market: 'CN_A',
            rawScore: 82,
            rawAction: 'sell', // Contradicts high score 82 -> guardrail must catch!
            confidence: 'high',
            horizonDays: 30,
            thesis: '基本面稳健但仓位过重',
            catalysts: ['分红提升'],
            risks: ['消费需求波动'],
            invalidationCondition: '权重降至 25% 以下'
          },
          {
            symbol: '510300',
            name: '沪深300ETF',
            market: 'CN_ETF',
            rawScore: 76,
            rawAction: 'accumulate',
            confidence: 'medium',
            horizonDays: 30,
            thesis: '估值具备性价比',
            catalysts: ['政策托底'],
            risks: ['盈利修复慢于预期'],
            invalidationCondition: null
          }
        ]
      }),
      '```'
    ].join('\n')

    const parsed = parseAndValidateResearchArtifact(fencedOutput)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.payload.disclaimer).toBe(INTEL_DISCLAIMER_TEXT)
      expect(parsed.payload.signals).toHaveLength(2)

      // Signal 0: guardrail caught score=82 vs sell conflict
      const s0 = parsed.payload.signals[0]
      expect(s0.rawScore).toBe(82)
      expect(s0.rawAction).toBe('sell')
      expect(s0.finalAction).toBe('watch')
      expect(s0.adjustedScore).toBe(50)
      expect(s0.guardrailApplied).toBe(true)
      expect(s0.guardrailReason).toBeTruthy()
      expect(parsed.warnings).toHaveLength(1)

      // Signal 1: accumulate -> buy, score=76 consistent -> no guardrail triggered
      const s1 = parsed.payload.signals[1]
      expect(s1.finalAction).toBe('buy')
      expect(s1.adjustedScore).toBe(76)
      expect(s1.guardrailApplied).toBe(false)
    }

    const bad = parseAndValidateResearchArtifact('not a json response at all')
    expect(bad.ok).toBe(false)
  })
})

describe('v7 IPC Zod Schemas Contract Smoke Checks', () => {
  it('validates v7 reconciliation and agent IPC input schemas cleanly', () => {
    expect(
      setReconciliationLockSchema.safeParse({
        scope: 'net_worth',
        lockedThroughDate: '2026-11-30',
        expectedNetWorthBaseMinor: 1_000_000,
        observedNetWorthBaseMinor: 1_002_000,
        diffItems: [{ category: 'fx_drift', label: '汇率差', amountBaseMinor: 2_000 }]
      }).success
    ).toBe(true)

    expect(
      updateLocalAgentConfigSchema.safeParse({
        preferredProvider: 'agy',
        includeAmounts: true,
        privacyMode: 'full_amounts',
        defaultStrategyLens: 'rebalance_value',
        customCliArgsPreset: 'prompt_file_arg',
        marketCloseReminderEnabled: true,
        timeoutSeconds: 180
      }).success
    ).toBe(true)

    // Renderer MUST NOT be allowed to supply raw executable paths or arbitrary args
    expect(
      updateLocalAgentConfigSchema.safeParse({
        customCliCommand: 'cmd.exe'
      }).success
    ).toBe(false)
    expect(
      updateLocalAgentConfigSchema.safeParse({
        agyCliPath: '/usr/bin/env'
      }).success
    ).toBe(false)

    // Backup drill requires explicit sourceKind and rejects encrypted without token + passphrase
    expect(
      runBackupSandboxDrillSchema.safeParse({
        sourceKind: 'auto_snapshot'
      }).success
    ).toBe(true)
    expect(
      runBackupSandboxDrillSchema.safeParse({
        sourceKind: 'encrypted_hfbackup',
        selectionToken: 'tok-abc',
        passphrase: 'strong-passphrase'
      }).success
    ).toBe(true)
    expect(
      runBackupSandboxDrillSchema.safeParse({
        sourceKind: 'encrypted_hfbackup',
        passphrase: 'strong-passphrase'
      }).success
    ).toBe(false)
    expect(
      runBackupSandboxDrillSchema.safeParse({
        sourceKind: 'encrypted_hfbackup',
        selectionToken: 'tok-abc'
      }).success
    ).toBe(false)
    expect(
      runBackupSandboxDrillSchema.safeParse({
        sourceKind: 'auto_snapshot',
        filePath: 'evil.db'
      }).success
    ).toBe(false)

    // Narrow GitHub Release URL schema (rejects custom port, credentials, and /releases-more prefix trick)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'https://github.com/suirinx/gildstep/releases'
      }).success
    ).toBe(true)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.0'
      }).success
    ).toBe(true)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'https://github.com:444/suirinx/gildstep/releases-more'
      }).success
    ).toBe(false)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'https://github.com/suirinx/gildstep/releases-more'
      }).success
    ).toBe(false)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'https://user:pass@github.com/suirinx/gildstep/releases/tag/v0.7.0'
      }).success
    ).toBe(false)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'https://evil.example.com/suirinx/gildstep/releases/tag/v0.7.0'
      }).success
    ).toBe(false)
    expect(
      openGithubReleaseUrlSchema.safeParse({
        url: 'http://github.com/suirinx/gildstep/releases/tag/v0.7.0'
      }).success
    ).toBe(false)

    expect(
      importManualAgentResultSchema.safeParse({
        rawText: '{"title":"test","summary":"ok"}',
        strategyLens: 'quality_growth'
      }).success
    ).toBe(true)

    expect(
      updateDecisionSignalStatusSchema.safeParse({
        id: 'sig-1',
        status: 'closed',
        statusReason: '手动结案'
      }).success
    ).toBe(true)
  })
})
