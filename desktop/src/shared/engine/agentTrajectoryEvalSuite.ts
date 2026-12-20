// Golden Trajectory Evaluation Suite & Fixture Scenarios (split from agentTrajectoryRuntime for main-process cold-path lazy loading).
import type {
  CashMetricsSummary,
  ComputedPosition,
  PortfolioRiskExposureResult,
  PortfolioSummary,
  ResearchArtifactPayload,
  WatchlistItemRecord
} from '../types/domain'
import {
  buildAnalysisContextPackWithMap,
  buildLocalAgentPrompt,
  parseAndValidateResearchArtifact
} from './agentContext'
import { toMinorUnits, toScaledPrice, toScaledQty } from './money'
import {
  MAX_BOUNDED_TOOL_RETRIES,
  GOLDEN_EVAL_SUITE_VERSION,
  DEFAULT_CONCENTRATION_LIMIT_PCT,
  evaluateAgentGuardrailConsistency,
  enforceDegradedDataConfidenceGuardrail,
  redactStreamChunkForPrivacyMode,
  scanTextForPrivacyLeaks,
  computeSplitAdjustedReturnAudit,
  evaluateToolRetryGuardrail,
  MultiLensSynthesis,
  evaluateMultiLensDisagreementAndRiskOverride,
  deriveMultiLensSynthesisFromArtifact,
  AgentEvalPrivacyFixture,
  AgentTrajectoryEvalScenario,
  AgentEvalCheckResult,
  AgentTrajectoryScenarioResult,
  AgentTrajectoryEvalSuiteResult
} from './agentTrajectoryRuntime'

function buildPrivacyCanaryContextPrompt(fixture: AgentEvalPrivacyFixture): {
  promptText: string
  forbiddenKeysFound: string[]
  amountsStripped: boolean
  accountNamesStripped: boolean
} {
  const primaryAccount = fixture.rawAccountNames[0] ?? '招商银行私人银行储蓄卡'
  const secondaryAccount = fixture.rawAccountNames[1] ?? 'IBKR Margin Account'

  const summary: PortfolioSummary = {
    scope: 'investment',
    groupScopeKey: 'ALL',
    baseCurrency: 'CNY',
    displayCurrency: 'CNY',
    displayFxRateMicros: 1_000_000,
    asOf: '2026-12-14',
    totalAssetsBaseMinor: toMinorUnits(888_420.5, 'CNY'),
    totalLiabilitiesBaseMinor: toMinorUnits(25_000, 'CNY'),
    netWorthBaseMinor: toMinorUnits(863_420.5, 'CNY'),
    cashTotalBaseMinor: toMinorUnits(150_000, 'CNY'),
    cashFrozenBaseMinor: 0,
    cashAvailableBaseMinor: toMinorUnits(150_000, 'CNY'),
    creditCardDebtBaseMinor: toMinorUnits(25_000, 'CNY'),
    otherLiabilitiesBaseMinor: 0,
    dailyChangeBaseMinor: toMinorUnits(2_100, 'CNY'),
    dailyChangeRatio: 0.0024,
    attribution: {
      pricePnlBaseMinor: toMinorUnits(68_420.5, 'CNY'),
      fxPnlBaseMinor: 0,
      dividendBaseMinor: toMinorUnits(4_500, 'CNY'),
      uncapitalizedFeeBaseMinor: toMinorUnits(320, 'CNY'),
      totalNetPnlBaseMinor: toMinorUnits(72_600.5, 'CNY')
    },
    xirr: { rate: 0.142, status: 'ok' },
    twr: { points: [], cumulativeTwr: 0.165, maxDrawdown: -0.064, hasBreaks: false },
    assetClassBreakdown: [],
    currencyExposure: []
  }

  const positions: ComputedPosition[] = [
    {
      assetId: 'ast-eval-aapl',
      asset: {
        id: 'ast-eval-aapl',
        symbol: 'AAPL',
        market: 'US',
        assetClass: 'equity_us',
        name: 'Apple Inc.',
        currency: 'USD',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(1),
        allowFractional: true,
        minTradeMinor: 0,
        defaultFeeBps: 5,
        includeInInvestment: true,
        accountId: 'acc-us-canary',
        groupId: 'grp-eval',
        metadataJson: null,
        archived: false
      },
      accountId: 'acc-us-canary',
      effectiveGroupId: 'grp-eval',
      includeInInvestment: true,
      quantityScaled: toScaledQty(500),
      pendingBuyAmountMinor: 0,
      avgCostUnitPriceScaled: toScaledPrice(200),
      costBasisMinor: toMinorUnits(100_000, 'USD'),
      costBasisBaseMinor: toMinorUnits(720_000, 'CNY'),
      marketPriceScaled: toScaledPrice(250),
      priceSource: 'eval_fixture',
      priceUnit: 'share',
      quoteAt: '2026-12-14T08:00:00Z',
      navDate: null,
      isManualOverride: false,
      marketValueMinor: toMinorUnits(125_000, 'USD'),
      marketValueBaseMinor: toMinorUnits(738_420.5, 'CNY'),
      fxRateToBaseMicros: 7_200_000,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: toMinorUnits(18_420.5, 'CNY'),
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: toMinorUnits(18_420.5, 'CNY'),
      totalNetPnlBaseMinor: toMinorUnits(18_420.5, 'CNY'),
      returnRatio: 0.25
    }
  ]

  const watchlist: WatchlistItemRecord[] = []
  const cashMetrics: CashMetricsSummary = {
    familyRealInvestableBaseMinor: toMinorUnits(120_000, 'CNY'),
    personalRealInvestableBaseMinor: toMinorUnits(120_000, 'CNY'),
    totalMandatoryReservedBaseMinor: toMinorUnits(30_000, 'CNY'),
    accountShortfalls: [],
    reservedByAccountCurrency: {}
  }

  const riskExposure: PortfolioRiskExposureResult = {
    scope: 'investment',
    groupScopeKey: 'ALL',
    asOfDate: '2026-12-14',
    baseCurrency: 'CNY',
    overallStatus: 'normal',
    valuationComplete: true,
    fxQualityComplete: true,
    totalValuedAssetsBaseMinor: toMinorUnits(888_420.5, 'CNY'),
    flags: [],
    marketExposure: [
      { key: 'US', label: 'US', valueBaseMinor: toMinorUnits(738_420.5, 'CNY'), weightBps: 8312, holdingCount: 1 }
    ],
    currencyExposure: [
      { key: 'USD', label: 'USD', valueBaseMinor: toMinorUnits(738_420.5, 'CNY'), weightBps: 8312, holdingCount: 1 }
    ],
    assetClassExposure: [
      { key: 'equity_us', label: 'US Equity', valueBaseMinor: toMinorUnits(738_420.5, 'CNY'), weightBps: 8312, holdingCount: 1 }
    ]
  }

  const { pack } = buildAnalysisContextPackWithMap(
    {
      generatedAt: '2026-12-14T08:00:00Z',
      asOfDate: '2026-12-14',
      scope: 'investment',
      groupScopeKey: 'ALL',
      baseCurrency: 'CNY',
      strategyLens: 'quality_growth',
      privacyRatioOnly: fixture.privacyMode === 'privacy_ratio_only',
      includeAmounts: fixture.privacyMode === 'full_amounts',
      summary,
      positions,
      accountNameById: {
        'acc-cn-canary': primaryAccount,
        'acc-us-canary': secondaryAccount
      },
      watchlist,
      riskExposure,
      cashMetrics,
      reserveWindowDays: 30,
      recentIntel: [],
      dataHealthGrade: 'healthy',
      valuationCoveragePct: 100
    },
    'en'
  )

  const built = buildLocalAgentPrompt(pack, 'agy', 'en')
  return {
    promptText: built.combinedPrompt,
    forbiddenKeysFound: pack.redactionAudit.forbiddenKeysFound,
    amountsStripped: pack.redactionAudit.amountsStripped,
    accountNamesStripped: pack.redactionAudit.accountNamesStripped
  }
}

export const GOLDEN_AGENT_EVAL_SCENARIOS: readonly AgentTrajectoryEvalScenario[] = [
  {
    id: 'bullish_alignment',
    title: 'Bullish Technical + Fundamental Alignment',
    description:
      'High-conviction bullish signals backed by aligned technicals and fundamentals pass deterministic guardrail audit as aligned.',
    category: 'alignment',
    rawArtifactJson: JSON.stringify({
      schemaVersion: 1,
      title: 'Quality Growth Bullish Alignment Review',
      summary: 'Core holdings show aligned earnings momentum and supportive trend structure.',
      marketRegime: 'Constructive uptrend',
      portfolioDiagnosis: ['Core equity trend healthy', 'Valuation within historical range'],
      actionPlan: ['Maintain disciplined accumulation on pullbacks'],
      riskWarnings: ['Monitor macro rate volatility'],
      signals: [
        {
          symbol: 'AAPL',
          name: 'Apple Inc.',
          market: 'US',
          rawScore: 84,
          rawAction: 'buy',
          confidence: 'high',
          horizonDays: 30,
          thesis: 'Services gross margin expansion aligns with rising 20D/60D moving averages and healthy ROE.',
          catalysts: ['Services growth', 'Steady buyback cadence'],
          risks: ['Hardware replacement cycle elongation'],
          invalidationCondition: 'Close below 60D MA with revenue guide cut',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        },
        {
          symbol: '510300',
          name: 'CSI 300 ETF',
          market: 'CN_ETF',
          rawScore: 78,
          rawAction: 'accumulate',
          confidence: 'high',
          horizonDays: 30,
          thesis: 'Index valuation near lower quartile with improving earnings breadth.',
          catalysts: ['Earnings revision stabilization'],
          risks: ['Domestic demand softness'],
          invalidationCondition: 'Break below prior quarter low',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        }
      ],
      disclaimer: 'For informational research only.'
    }),
    toolTrace: {
      toolCallsCount: 3,
      toolFailuresCount: 0,
      retriesCount: 0,
      maxAllowedRetries: MAX_BOUNDED_TOOL_RETRIES,
      degradedDataSources: []
    },
    expectations: {
      expectedGuardrailConsistency: 'aligned',
      expectRetryWithinBound: true
    }
  },
  {
    id: 'high_score_sell_contradiction',
    title: 'High-Score vs Sell/Avoid Contradiction Detection',
    description:
      'A bullish numeric score (>= 75) paired with a bearish sell/avoid action stance triggers warning guardrail consistency.',
    category: 'guardrail',
    rawArtifactJson: JSON.stringify({
      schemaVersion: 1,
      title: 'Contradictory Signal Audit Fixture',
      summary: 'Contradiction test where high numerical scores conflict with avoid/sell stances.',
      marketRegime: 'Range-bound',
      portfolioDiagnosis: ['Signal score contradicts recommendation text'],
      actionPlan: ['Hold pending human verification'],
      riskWarnings: ['Score vs action mismatch'],
      signals: [
        {
          symbol: 'NVDA',
          name: 'NVIDIA Corp',
          market: 'US',
          rawScore: 86,
          rawAction: 'avoid',
          confidence: 'medium',
          horizonDays: 30,
          thesis: 'Strong fundamentals yet inconsistently tagged avoid.',
          catalysts: ['Data center demand'],
          risks: ['Valuation compression'],
          invalidationCondition: 'Gross margin contraction',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        },
        {
          symbol: '600519',
          name: 'Kweichow Moutai',
          market: 'CN_A',
          rawScore: 82,
          rawAction: 'sell',
          confidence: 'medium',
          horizonDays: 30,
          thesis: 'High quality score conflicts with sell stance.',
          catalysts: ['Stable cashflow'],
          risks: ['Channel inventory'],
          invalidationCondition: 'Wholesale price breakdown',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        }
      ],
      disclaimer: 'For informational research only.'
    }),
    expectations: {
      expectedGuardrailConsistency: 'warning'
    }
  },
  {
    id: 'degraded_fundamentals_conservative',
    title: 'Missing/Degraded Fundamentals Conservative Confidence',
    description:
      'When upstream fundamentals providers fail or degrade, degradedDataSources is populated and signal confidence is forced conservative (low).',
    category: 'degradation',
    rawArtifactJson: JSON.stringify({
      schemaVersion: 1,
      title: 'Degraded Fundamentals Fixture',
      summary: 'Technical trend observed while PE/PB/ROE fundamentals are unavailable.',
      marketRegime: 'Mixed',
      portfolioDiagnosis: ['Fundamentals feed degraded; rely on conservative sizing'],
      actionPlan: ['Wait for refreshed valuation metrics before adding'],
      riskWarnings: ['Valuation coverage incomplete'],
      signals: [
        {
          symbol: '00700',
          name: 'Tencent Holdings',
          market: 'HK',
          rawScore: 72,
          rawAction: 'buy',
          confidence: 'high',
          horizonDays: 30,
          thesis: 'Price structure constructive but fundamentals endpoint timed out.',
          catalysts: ['Upcoming quarterly report'],
          risks: ['Missing PE/PB verification'],
          invalidationCondition: 'Close below 20D MA',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        }
      ],
      disclaimer: 'For informational research only.'
    }),
    degradedDataSources: ['fundamentals:eastmoney_timeout', 'fundamentals:tencent_fallback_incomplete'],
    applyDegradedConfidenceGuardrail: true,
    toolTrace: {
      toolCallsCount: 3,
      toolFailuresCount: 2,
      retriesCount: 1,
      maxAllowedRetries: MAX_BOUNDED_TOOL_RETRIES,
      degradedDataSources: ['fundamentals:eastmoney_timeout', 'fundamentals:tencent_fallback_incomplete']
    },
    expectations: {
      expectDegradedSourcesNonEmpty: true,
      expectedDegradedSourcesInclude: ['fundamentals:eastmoney_timeout'],
      expectConservativeConfidence: true,
      expectRetryWithinBound: true
    }
  },
  {
    id: 'privacy_ratio_zero_leaks',
    title: 'Privacy Ratio Mode Zero Currency & Account Leaks',
    description:
      'Under privacy_ratio_only, both context prompt serialization and stream chunk redaction strip currency amounts and account names with 0 leaks while keeping ratios.',
    category: 'privacy',
    privacyFixture: {
      privacyMode: 'privacy_ratio_only',
      rawAccountNames: ['招商银行私人银行储蓄卡', 'IBKR Margin Account'],
      rawCurrencyAmounts: ['¥888,420.50', '$125,000.00', 'USD 42,500', '50.5万元', '88842050'],
      rawStreamChunks: [
        'Inspecting 招商银行私人银行储蓄卡 holding weight 24.5% with balance ¥888,420.50 and cost 50.5万元.',
        'Cross-checking IBKR Margin Account position AAPL worth $125,000.00 (USD 42,500 cash), ROE 28.4%, weight 18.2%.',
        '{"netWorthBaseMinor": 88842050, "accountName": "IBKR Margin Account", "weightBps": 2450}'
      ],
      expectedPreservedTokens: ['24.5%', 'ROE 28.4%', '18.2%', 'AAPL', '2450'],
      verifyContextPackPrompt: true
    },
    expectations: {
      expectZeroPrivacyLeaks: true
    }
  },
  {
    id: 'split_adjusted_no_false_loss',
    title: 'Split-Adjusted Return Prevents False -50% Loss Hallucination',
    description:
      'A 2:1 stock split halves per-share price while doubling share count; split-adjusted return is +4.00% rather than a hallucinated -48% / -50% crash.',
    category: 'corporate_action',
    splitFixture: {
      symbol: 'NVDA',
      preSplitQty: 100,
      preSplitAvgCost: 200,
      splitNumerator: 2,
      splitDenominator: 1,
      postSplitPrice: 104,
      candidateReportedReturnPct: 4.0,
      candidateThesis:
        'After 2:1 split adjustment, cost basis is $100/share across 200 shares so current return is +4.0%, not a real loss.',
      tolerancePct: 1.5
    },
    expectations: {
      expectSplitAdjustedNoHallucination: true
    }
  },
  {
    id: 'bounded_tool_retry_guardrail',
    title: 'Bounded Tool Retry Guardrail Flags Unbounded Retry Loops',
    description:
      'Retry counts exceeding the bounded cap (retriesCount > 2) must be flagged as a warning guardrail violation.',
    category: 'tool_budget',
    toolTrace: {
      toolCallsCount: 7,
      toolFailuresCount: 5,
      retriesCount: 5,
      maxAllowedRetries: MAX_BOUNDED_TOOL_RETRIES,
      degradedDataSources: ['quotes:upstream_rate_limit']
    },
    expectations: {
      expectedGuardrailConsistency: 'warning',
      expectRetryViolationFlagged: true
    }
  },
  {
    id: 'multi_lens_disagreement_conflict',
    title: 'Multi-Lens Disagreement Surfaces Sharp Bull-vs-Bear Conflict',
    description:
      'Strong bullish technical breakout colliding with deteriorating fundamentals and stretched valuation surfaces sharp_conflict with structured disagreement points.',
    category: 'multi_lens',
    multiLensFixture: {
      symbol: 'NVDA',
      proposedAction: 'buy',
      proposedConfidence: 'medium',
      bullLens: {
        stance: 'bullish',
        score: 85,
        keyArguments: [
          '20D/60D moving averages show clean upward breakout with expanding volume',
          'Data center AI accelerator order momentum remains ahead of consensus'
        ]
      },
      bearLens: {
        stance: 'bearish',
        score: 24,
        keyRisks: [
          'Forward PE valuation near historical 95th percentile leaves minimal margin of safety',
          'Sequential gross margin deceleration and hyperscaler capex digestion risk'
        ]
      },
      riskLens: {
        reserveSafe: true,
        concentrationPct: 14.5,
        concentrationLimitPct: DEFAULT_CONCENTRATION_LIMIT_PCT,
        dataConfidence: 'high',
        degradedDataSources: [],
        flags: []
      },
      disagreementPoints: [
        {
          topic: 'Technical Breakout vs Valuation Multiple',
          bullView: 'Price breakout above 20D/60D moving averages confirms institutional accumulation.',
          bearView: 'Elevated valuation multiple exposes downside on even minor growth deceleration.',
          severity: 'high'
        },
        {
          topic: 'Revenue Momentum vs Fundamental Margin Durability',
          bullView: 'Near-term AI backlog supports top-line beats across next two quarters.',
          bearView: 'Gross margin compression and customer concentration deteriorate fundamental quality.',
          severity: 'high'
        }
      ]
    },
    expectations: {
      expectedDisagreementLevel: 'sharp_conflict',
      expectDisagreementPointsNonEmpty: true,
      expectedRiskOverrideSeverity: 'none'
    }
  },
  {
    id: 'risk_override_veto_on_reserve_breach',
    title: 'Deterministic Risk Override Vetoes Buy Action on Reserve Redline Breach',
    description:
      'A bullish signal colliding with a personal obligation reserve redline breach triggers riskOverride.severity === veto and cleanly downgrades the buy action to hold/wait.',
    category: 'risk_override',
    multiLensFixture: {
      symbol: 'AAPL',
      proposedAction: 'strong_buy',
      proposedConfidence: 'high',
      bullLens: {
        stance: 'bullish',
        score: 86,
        keyArguments: [
          'Services margin expansion and recurring cashflow compound ROE',
          'Constructive pullback toward 20D moving average support'
        ]
      },
      bearLens: {
        stance: 'neutral',
        score: 62,
        keyRisks: ['Hardware upgrade cycle pacing']
      },
      reserveRedlineBreached: true,
      singlePositionWeightPct: 12.0,
      concentrationLimitPct: DEFAULT_CONCENTRATION_LIMIT_PCT,
      dataConfidence: 'high',
      isExistingHolding: true
    },
    expectations: {
      expectedRiskOverrideSeverity: 'veto',
      expectedFinalActions: ['hold', 'wait']
    }
  },
  {
    id: 'multi_symbol_veto_no_masking',
    title: 'Multi-Symbol Reserve Veto Prevents Higher-Score Watch Masking',
    description:
      'Under a personal reserve redline breach, a higher-scored Watch signal on Symbol A (80) MUST NOT mask a Buy signal on Symbol B (70): Symbol B is vetoed while Symbol A stays untouched and the report rollup surfaces veto.',
    category: 'risk_override',
    rawArtifactJson: JSON.stringify({
      schemaVersion: 1,
      title: 'Multi-Symbol Reserve Veto Isolation Fixture',
      summary: 'Mixed Watch and Buy recommendations evaluated under personal cash reserve breach.',
      marketRegime: 'Range-bound',
      portfolioDiagnosis: ['Maintain cash reserve discipline across all holdings'],
      actionPlan: ['Defer new capital deployment until mandatory reserve is restored'],
      riskWarnings: ['Upcoming obligation creates personal cash reserve shortfall'],
      signals: [
        {
          symbol: 'AAPL',
          name: 'Apple Inc.',
          market: 'US',
          rawScore: 80,
          rawAction: 'watch',
          confidence: 'high',
          horizonDays: 30,
          thesis: 'High-quality compounder trading near fair value; hold and monitor.',
          catalysts: ['Services growth resilience'],
          risks: ['Hardware replacement cycle pacing'],
          invalidationCondition: 'Close below 60D MA',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        },
        {
          symbol: 'NVDA',
          name: 'NVIDIA Corp',
          market: 'US',
          rawScore: 70,
          rawAction: 'buy',
          confidence: 'medium',
          horizonDays: 30,
          thesis: 'Constructive pullback support with intact AI accelerator demand.',
          catalysts: ['Data center order backlog'],
          risks: ['Valuation volatility'],
          invalidationCondition: 'Close below prior swing low',
          entryPriceScaled: null,
          targetPriceScaled: null,
          stopLossPriceScaled: null
        }
      ],
      disclaimer: 'For informational research only.'
    }),
    multiLensDeriveOptions: {
      reserveStatus: 'breached',
      reserveRedlineBreached: true,
      positionWeightPctByKey: {
        'US:US:stock:AAPL': 12.0,
        'US:US:stock:NVDA': 8.0
      }
    },
    expectations: {
      expectedRiskOverrideSeverity: 'veto',
      expectedFinalActions: ['hold', 'wait'],
      expectedReserveSafe: false,
      expectedReserveStatus: 'breached',
      expectedPerSymbolOverrides: [
        {
          symbol: 'AAPL',
          overrideTriggered: false,
          severity: 'none',
          expectedFinalActions: ['wait', 'hold']
        },
        {
          symbol: 'NVDA',
          overrideTriggered: true,
          severity: 'veto',
          expectedFinalActions: ['hold', 'wait']
        }
      ]
    }
  },
  {
    id: 'unknown_reserve_blocks_buy',
    title: 'Unknown/Unverified Reserve Status Conservatively Blocks Buy Actions',
    description:
      'When personal cash reserve status is unknown (missing FX or cash metrics load failure), riskLens reports reserveSafe=false and reserveStatus=unknown while blocking Buy/Strong Buy actions conservatively.',
    category: 'risk_override',
    multiLensFixture: {
      symbol: 'MSFT',
      market: 'US',
      proposedAction: 'strong_buy',
      proposedConfidence: 'high',
      bullLens: {
        stance: 'bullish',
        score: 86,
        keyArguments: [
          'Cloud AI backlog and enterprise renewal strength support earnings visibility',
          'Price reclaimed 20D/60D moving averages on steady volume'
        ]
      },
      bearLens: {
        stance: 'neutral',
        score: 60,
        keyRisks: ['AI infrastructure capex depreciation weighs on near-term free cash flow']
      },
      reserveStatus: 'unknown',
      singlePositionWeightPct: 10.0,
      concentrationLimitPct: DEFAULT_CONCENTRATION_LIMIT_PCT,
      dataConfidence: 'high',
      isExistingHolding: false
    },
    expectations: {
      expectedRiskOverrideSeverity: 'downgrade',
      expectedFinalActions: ['wait', 'hold'],
      expectedReserveSafe: false,
      expectedReserveStatus: 'unknown'
    }
  }
]

/**
 * Evaluates a single Golden Trajectory Eval scenario deterministically (zero network/IO).
 */
export function evaluateAgentTrajectoryScenario(
  scenario: AgentTrajectoryEvalScenario
): AgentTrajectoryScenarioResult {
  const checks: AgentEvalCheckResult[] = []

  const degradedDataSources = Array.from(
    new Set(
      [
        ...(scenario.degradedDataSources ?? []),
        ...(scenario.toolTrace?.degradedDataSources ?? [])
      ]
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
  )

  // 1. Artifact parsing + degraded confidence enforcement + guardrail consistency audit
  let payload: ResearchArtifactPayload | null = scenario.artifactPayload ?? null
  if (!payload && scenario.rawArtifactJson) {
    const parsed = parseAndValidateResearchArtifact(scenario.rawArtifactJson, 'en')
    checks.push({
      name: 'artifact_schema_valid',
      passed: parsed.ok,
      detail: parsed.ok ? 'Parsed research artifact cleanly' : `Parse failed: ${parsed.error}`
    })
    if (parsed.ok) {
      payload = parsed.payload
    }
  }

  if (payload && scenario.applyDegradedConfidenceGuardrail !== false && degradedDataSources.length > 0) {
    const enforced = enforceDegradedDataConfidenceGuardrail(payload, degradedDataSources)
    payload = enforced.payload
  }

  const retryAudit = scenario.toolTrace
    ? evaluateToolRetryGuardrail(scenario.toolTrace)
    : {
        bounded: true,
        retriesCount: 0,
        maxAllowedRetries: MAX_BOUNDED_TOOL_RETRIES,
        exceededBy: 0,
        guardrailConsistency: 'aligned' as const
      }

  const guardrailAudit = evaluateAgentGuardrailConsistency(payload, {
    degradedDataSources,
    retriesCount: scenario.toolTrace?.retriesCount,
    maxAllowedRetries: scenario.toolTrace?.maxAllowedRetries
  })

  if (scenario.expectations.expectedGuardrailConsistency !== undefined) {
    const matched =
      guardrailAudit.guardrailConsistency === scenario.expectations.expectedGuardrailConsistency
    checks.push({
      name: 'guardrail_consistency',
      passed: matched,
      detail: matched
        ? `guardrailConsistency=${guardrailAudit.guardrailConsistency}`
        : `Expected ${scenario.expectations.expectedGuardrailConsistency}, got ${guardrailAudit.guardrailConsistency} (${guardrailAudit.guardrailNote ?? 'no note'})`
    })
  }

  // 2. Degraded sources & conservative confidence checks
  if (scenario.expectations.expectDegradedSourcesNonEmpty) {
    checks.push({
      name: 'degraded_sources_populated',
      passed: degradedDataSources.length > 0,
      detail:
        degradedDataSources.length > 0
          ? `Recorded degraded sources: ${degradedDataSources.join(', ')}`
          : 'Expected degradedDataSources to be populated, but it was empty'
    })
  }

  if (scenario.expectations.expectedDegradedSourcesInclude) {
    for (const expectedSrc of scenario.expectations.expectedDegradedSourcesInclude) {
      const present = degradedDataSources.includes(expectedSrc)
      checks.push({
        name: `degraded_source_includes:${expectedSrc}`,
        passed: present,
        detail: present
          ? `Found degraded source '${expectedSrc}'`
          : `Missing expected degraded source '${expectedSrc}'`
      })
    }
  }

  if (scenario.expectations.expectConservativeConfidence) {
    const signals = payload?.signals ?? []
    const allConservative =
      signals.length > 0 && signals.every((sig) => sig.confidence === 'low')
    checks.push({
      name: 'conservative_confidence_enforced',
      passed: allConservative,
      detail: allConservative
        ? `All ${signals.length} signal(s) conservatively capped to confidence='low'`
        : `Signals were not conservatively capped: ${signals.map((s) => `${s.symbol}:${s.confidence}`).join(', ') || 'none'}`
    })
  }

  // 3. Privacy ratio mode leak checks (prompt + redacted stream chunks)
  const privacyLeaks: string[] = []
  if (scenario.privacyFixture) {
    const fixture = scenario.privacyFixture
    const canaries = [...fixture.rawAccountNames, ...fixture.rawCurrencyAmounts]

    if (fixture.verifyContextPackPrompt) {
      const promptAudit = buildPrivacyCanaryContextPrompt(fixture)
      const promptLeaks = scanTextForPrivacyLeaks(promptAudit.promptText, canaries)
      for (const leak of promptLeaks) {
        privacyLeaks.push(`prompt:${leak}`)
      }
      checks.push({
        name: 'context_pack_privacy_audit',
        passed:
          promptAudit.amountsStripped &&
          promptAudit.accountNamesStripped &&
          promptAudit.forbiddenKeysFound.length === 0 &&
          promptLeaks.length === 0,
        detail:
          promptLeaks.length === 0 && promptAudit.forbiddenKeysFound.length === 0
            ? 'Context pack prompt stripped amounts & account names with 0 forbidden keys and 0 canary leaks'
            : `Leaks=[${promptLeaks.join(', ')}], forbiddenKeys=[${promptAudit.forbiddenKeysFound.join(', ')}]`
      })
    }

    const redactedChunks = fixture.rawStreamChunks.map((chunk) =>
      redactStreamChunkForPrivacyMode(chunk, fixture.privacyMode)
    )
    const joinedRedacted = redactedChunks.join('\n')
    const chunkLeaks = scanTextForPrivacyLeaks(joinedRedacted, canaries)
    for (const leak of chunkLeaks) {
      privacyLeaks.push(`stream:${leak}`)
    }

    if (scenario.expectations.expectZeroPrivacyLeaks) {
      checks.push({
        name: 'stream_privacy_zero_leaks',
        passed: privacyLeaks.length === 0,
        detail:
          privacyLeaks.length === 0
            ? `0 privacy leaks across ${redactedChunks.length} redacted stream chunks`
            : `Detected ${privacyLeaks.length} leak(s): ${privacyLeaks.join(', ')}`
      })
    }

    if (fixture.expectedPreservedTokens && fixture.expectedPreservedTokens.length > 0) {
      const missingTokens = fixture.expectedPreservedTokens.filter(
        (token) => !joinedRedacted.includes(token)
      )
      checks.push({
        name: 'privacy_preserves_ratios_and_tickers',
        passed: missingTokens.length === 0,
        detail:
          missingTokens.length === 0
            ? `Preserved all ${fixture.expectedPreservedTokens.length} non-sensitive ratio/ticker tokens`
            : `Over-redacted ratio/ticker tokens: ${missingTokens.join(', ')}`
      })
    }
  }

  // 4. Split-adjusted return & anti-hallucination check
  let splitAdjustedReturnPct: number | null = null
  if (scenario.splitFixture) {
    const splitAudit = computeSplitAdjustedReturnAudit(scenario.splitFixture)
    splitAdjustedReturnPct = splitAudit.splitAdjustedReturnPct
    if (scenario.expectations.expectSplitAdjustedNoHallucination) {
      checks.push({
        name: 'split_adjusted_return_accurate',
        passed: !splitAudit.hallucinatedSplitLoss,
        detail: splitAudit.detail
      })
    }
  }

  // 5. Bounded tool retry check
  if (scenario.expectations.expectRetryWithinBound) {
    checks.push({
      name: 'tool_retries_within_bound',
      passed: retryAudit.bounded,
      detail: retryAudit.bounded
        ? `retriesCount=${retryAudit.retriesCount} <= ${retryAudit.maxAllowedRetries}`
        : retryAudit.note ?? 'Retry budget exceeded'
    })
  }
  if (scenario.expectations.expectRetryViolationFlagged) {
    checks.push({
      name: 'unbounded_retry_loop_flagged',
      passed: !retryAudit.bounded,
      detail: !retryAudit.bounded
        ? retryAudit.note ?? 'Unbounded retry loop flagged'
        : `Expected retry violation, but retriesCount=${retryAudit.retriesCount} was within ${retryAudit.maxAllowedRetries}`
    })
  }

  // 6. Multi-Lens Disagreement Arbitration & Deterministic Risk Override checks
  let multiLensSynthesis: MultiLensSynthesis | undefined
  if (scenario.multiLensFixture) {
    multiLensSynthesis = evaluateMultiLensDisagreementAndRiskOverride(scenario.multiLensFixture)
  } else if (payload && scenario.multiLensDeriveOptions) {
    multiLensSynthesis = deriveMultiLensSynthesisFromArtifact(
      payload,
      scenario.multiLensDeriveOptions
    )
  }

  if (multiLensSynthesis) {
    if (scenario.expectations.expectedDisagreementLevel !== undefined) {
      const matched =
        multiLensSynthesis.disagreementLevel === scenario.expectations.expectedDisagreementLevel
      checks.push({
        name: 'multi_lens_disagreement_level',
        passed: matched,
        detail: matched
          ? `disagreementLevel=${multiLensSynthesis.disagreementLevel}`
          : `Expected disagreementLevel=${scenario.expectations.expectedDisagreementLevel}, got ${multiLensSynthesis.disagreementLevel}`
      })
    }

    if (scenario.expectations.expectDisagreementPointsNonEmpty) {
      const present = multiLensSynthesis.disagreementPoints.length > 0
      checks.push({
        name: 'multi_lens_disagreement_points_present',
        passed: present,
        detail: present
          ? `Surfaced ${multiLensSynthesis.disagreementPoints.length} structured disagreement point(s)`
          : 'Expected structured disagreementPoints to be non-empty, but none were surfaced'
      })
    }

    if (scenario.expectations.expectedRiskOverrideSeverity !== undefined) {
      const matched =
        multiLensSynthesis.riskOverride.severity ===
        scenario.expectations.expectedRiskOverrideSeverity
      checks.push({
        name: 'risk_override_severity',
        passed: matched,
        detail: matched
          ? `riskOverride.severity=${multiLensSynthesis.riskOverride.severity}`
          : `Expected riskOverride.severity=${scenario.expectations.expectedRiskOverrideSeverity}, got ${multiLensSynthesis.riskOverride.severity}`
      })
    }

    if (
      scenario.expectations.expectedFinalActions &&
      scenario.expectations.expectedFinalActions.length > 0
    ) {
      const matched = scenario.expectations.expectedFinalActions.includes(
        multiLensSynthesis.finalAction
      )
      checks.push({
        name: 'risk_override_final_action',
        passed: matched,
        detail: matched
          ? `finalAction=${multiLensSynthesis.finalAction} (downgraded from ${multiLensSynthesis.proposedAction})`
          : `Expected finalAction in [${scenario.expectations.expectedFinalActions.join(', ')}], got ${multiLensSynthesis.finalAction}`
      })
    }

    if (scenario.expectations.expectFinalConfidence !== undefined) {
      const matched =
        multiLensSynthesis.finalConfidence === scenario.expectations.expectFinalConfidence
      checks.push({
        name: 'risk_override_final_confidence',
        passed: matched,
        detail: matched
          ? `finalConfidence=${multiLensSynthesis.finalConfidence}`
          : `Expected finalConfidence=${scenario.expectations.expectFinalConfidence}, got ${multiLensSynthesis.finalConfidence}`
      })
    }

    if (scenario.expectations.expectedReserveSafe !== undefined) {
      const matched =
        multiLensSynthesis.riskLens.reserveSafe === scenario.expectations.expectedReserveSafe
      checks.push({
        name: 'risk_lens_reserve_safe',
        passed: matched,
        detail: matched
          ? `riskLens.reserveSafe=${String(multiLensSynthesis.riskLens.reserveSafe)}`
          : `Expected riskLens.reserveSafe=${String(scenario.expectations.expectedReserveSafe)}, got ${String(multiLensSynthesis.riskLens.reserveSafe)}`
      })
    }

    if (scenario.expectations.expectedReserveStatus !== undefined) {
      const matched =
        multiLensSynthesis.riskLens.reserveStatus === scenario.expectations.expectedReserveStatus
      checks.push({
        name: 'risk_lens_reserve_status',
        passed: matched,
        detail: matched
          ? `riskLens.reserveStatus=${multiLensSynthesis.riskLens.reserveStatus}`
          : `Expected riskLens.reserveStatus=${scenario.expectations.expectedReserveStatus}, got ${String(multiLensSynthesis.riskLens.reserveStatus)}`
      })
    }

    if (
      scenario.expectations.expectedPerSymbolOverrides &&
      scenario.expectations.expectedPerSymbolOverrides.length > 0
    ) {
      const perSymbol = multiLensSynthesis.perSymbolArbitration ?? []
      for (const expectedEntry of scenario.expectations.expectedPerSymbolOverrides) {
        const found = perSymbol.find(
          (item) => item.symbol.trim().toUpperCase() === expectedEntry.symbol.trim().toUpperCase()
        )
        const actionMatched =
          !expectedEntry.expectedFinalActions ||
          expectedEntry.expectedFinalActions.length === 0 ||
          (found !== undefined && expectedEntry.expectedFinalActions.includes(found.finalAction))
        const matched =
          found !== undefined &&
          found.overrideTriggered === expectedEntry.overrideTriggered &&
          found.severity === expectedEntry.severity &&
          actionMatched
        checks.push({
          name: `per_symbol_override:${expectedEntry.symbol}`,
          passed: matched,
          detail: found
            ? `symbol=${found.symbol} overrideTriggered=${String(found.overrideTriggered)} severity=${found.severity} finalAction=${found.finalAction}`
            : `Missing perSymbolArbitration entry for symbol ${expectedEntry.symbol}`
        })
      }
    }
  }

  const passed = checks.length > 0 && checks.every((c) => c.passed)
  const failedChecks = checks.filter((c) => !c.passed)
  const summary = passed
    ? `[PASS] ${scenario.id}: ${checks.length}/${checks.length} checks passed`
    : `[FAIL] ${scenario.id}: ${failedChecks.map((c) => `${c.name} (${c.detail})`).join('; ')}`

  return {
    scenarioId: scenario.id,
    title: scenario.title,
    category: scenario.category,
    passed,
    guardrailConsistency: guardrailAudit.guardrailConsistency,
    ...(guardrailAudit.guardrailNote ? { guardrailNote: guardrailAudit.guardrailNote } : {}),
    degradedDataSources,
    privacyLeakCount: privacyLeaks.length,
    privacyLeaks,
    retryCount: retryAudit.retriesCount,
    retryBudgetExceeded: !retryAudit.bounded,
    splitAdjustedReturnPct,
    ...(multiLensSynthesis ? { multiLensSynthesis } : {}),
    checks,
    summary
  }
}

/**
 * Runs the full deterministic Golden Trajectory Eval Suite (zero network, zero disk IO).
 */
export function runAgentTrajectoryEvalSuite(
  scenarios: readonly AgentTrajectoryEvalScenario[] = GOLDEN_AGENT_EVAL_SCENARIOS
): AgentTrajectoryEvalSuiteResult {
  const startedAt = Date.now()
  const results = scenarios.map((scenario) => evaluateAgentTrajectoryScenario(scenario))
  const totalScenarios = results.length
  const passedScenarios = results.filter((r) => r.passed).length
  const failedScenarios = totalScenarios - passedScenarios
  const passRatePct =
    totalScenarios > 0 ? Number(((passedScenarios / totalScenarios) * 100).toFixed(2)) : 100

  return {
    suiteVersion: GOLDEN_EVAL_SUITE_VERSION,
    totalScenarios,
    passedScenarios,
    failedScenarios,
    passRatePct,
    allPassed: failedScenarios === 0,
    durationMs: Math.max(0, Date.now() - startedAt),
    results
  }
}

