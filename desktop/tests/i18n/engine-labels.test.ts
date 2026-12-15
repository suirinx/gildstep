import { describe, expect, it } from 'vitest'
import {
  BUILTIN_BENCHMARK_DEFINITIONS,
  computeBenchmarkComparison,
  computeBuyAndHoldShadow,
  computeHoldingContributions,
  computeStaticXrayAndFeeDrag,
  getBuiltinBenchmarkDefinitions,
  localizeBenchmark
} from '../../src/shared/engine/analytics'
import {
  computeDataHealthSummary,
  computeFourBucketLiquidity,
  computeReturnAttributionWaterfall
} from '../../src/shared/engine/attributionWaterfall'
import {
  buildEmergencyKitStructure,
  renderEmergencyKitHtmlBody,
  renderEmergencyKitMarkdown
} from '../../src/shared/engine/emergencyKit'
import { generateMonthlyMarkdownReport, type MonthlyReportInput } from '../../src/shared/engine/report'
import {
  computeRebalancePlan,
  formatRebalanceChecklistMarkdown,
  getRebalanceTemplates,
  type RebalancePlanInput
} from '../../src/shared/engine/rebalance'
import {
  computeAssetCorrelationMatrix,
  getBuiltinStressScenarios,
  getStressScenarioById
} from '../../src/shared/engine/stressTest'
import {
  computePortfolioRiskExposure,
  type ComputePortfolioRiskExposureInput
} from '../../src/shared/engine/riskExposure'
import { assertShareCardHasNoMonetaryAmounts, buildShareCardWhitelistPayload } from '../../src/shared/engine/shareCard'

const day = '2026-12-11'
const scope = { scope: 'net_worth', groupScopeKey: 'all', asOfDate: day, baseCurrency: 'CNY' } as const

function expectEnglish(value: unknown): void {
  expect(JSON.stringify(value)).not.toMatch(/\p{Script=Han}|backend:|planning:|\{\{/u)
}

describe('Localized financial engines', () => {
  it('retains exact risk weights and hides editable names in both languages', () => {
    const portfolio: ComputePortfolioRiskExposureInput = {
      ...scope,
      positions: [{
        assetId: 'stock', symbol: 'EX', name: 'Sensitive name', market: 'US',
        assetClass: 'equity_us', currency: 'USD', marketValueBaseMinor: 3_333_333,
        marketPriceScaled: 10_000_000, missingPrice: false, missingFx: false,
        stopLossPriceScaled: 12_000_000
      }],
      cashBalances: [{ currency: 'CNY', valueBaseMinor: 111_111 }],
      currentDrawdownRatio: -0.14,
      privacyRatioOnly: true
    }
    const zh = computePortfolioRiskExposure(portfolio, 'zh-CN')
    const en = computePortfolioRiskExposure(portfolio, 'en')
    expectEnglish(en)
    expect(en.totalValuedAssetsBaseMinor).toBe(3_444_444)
    expect(en.assetClassExposure.map((item) => item.weightBps))
      .toEqual(zh.assetClassExposure.map((item) => item.weightBps))
    expect(en.flags.map((flag) => flag.status)).toEqual(zh.flags.map((flag) => flag.status))
    for (const result of [zh, en]) {
      expect(JSON.stringify(result.flags)).not.toContain('Sensitive name')
    }
  })

  it('translates attribution gaps, data health and buckets without changing any cash flows', () => {
    const input = {
      ...scope, fromDate: '2026-12-01', toDate: day,
      openingNetWorthMinor: 10_001, closingNetWorthMinor: 11_111,
      netExternalFlowMinor: 900, priceGainMinor: 123, fxGainMinor: -12,
      incomeMinor: 100, feeAndTaxMinor: 1
    }
    const en = computeReturnAttributionWaterfall(input, 'en')
    const zh = computeReturnAttributionWaterfall(input, 'zh-CN')
    expectEnglish(en)
    expect(en.investmentReturnMinor).toBe(210)
    expect(en.steps.map((step) => step.signedContributionMinor))
      .toEqual(zh.steps.map((step) => step.signedContributionMinor))
    const gap = computeReturnAttributionWaterfall({ ...input, openingValuationComplete: false }, 'en')
    expect(gap.status).toBe('insufficient_data')
    expectEnglish(gap)
    expectEnglish(computeDataHealthSummary({
      asOfDate: day, totalTrackedAssets: 2, valuedAssetsCount: 0, missingPriceCount: 1,
      staleQuoteCount: 1, missingFxCount: 1, dirtySnapshotCount: 2,
      snapshotDates: ['2026-01-01', day], lastBackupDrill: null
    }, 'en'))
    expectEnglish(computeFourBucketLiquidity({
      ...scope, cashBalances: [], holdings: [], mandatoryObligationsBaseMinor: 0
    }, 'en'))
  })

  it('preserves canonical benchmark identifiers and custom labels', () => {
    const benchmarks = getBuiltinBenchmarkDefinitions('en')
    expectEnglish(benchmarks)
    expect(benchmarks.map((item) => item.id)).toEqual(BUILTIN_BENCHMARK_DEFINITIONS.map((item) => item.id))
    const original = BUILTIN_BENCHMARK_DEFINITIONS[0]
    const custom = { ...original, name: 'Local index', isBuiltin: false }
    expect(localizeBenchmark(custom, 'en')).toEqual(custom)
    expectEnglish(computeBenchmarkComparison({ benchmark: original, twrPoints: [] }, 'en'))
    expectEnglish(computeBuyAndHoldShadow({
      baseCurrency: 'CNY', initialHoldings: [], initialCash: [], days: []
    }, 'en'))
    expectEnglish(computeHoldingContributions([], 'en'))
    expectEnglish(computeStaticXrayAndFeeDrag({
      accounts: [], positions: [], cashBalances: [], asOfDate: day
    }, 'en'))
  })

  it('localizes planning templates, reserve warnings and stress tests without changing weights or shocks', () => {
    const templates = getRebalanceTemplates('en')
    const scenarios = getBuiltinStressScenarios('en')
    expectEnglish([templates, scenarios, getStressScenarioById('custom', 'en')])
    expect(templates.map((item) => item.weightsBps)).toEqual(getRebalanceTemplates('zh-CN').map((item) => item.weightsBps))
    expect(scenarios.map((item) => item.assetClassShockBps))
      .toEqual(getBuiltinStressScenarios('zh-CN').map((item) => item.assetClassShockBps))
    const input: RebalancePlanInput = {
      mode: 'asset_class', fundingSource: 'portfolio_cash', strategy: 'incremental_buy_only',
      positions: [], portfolioCashTotalBaseMinor: 1_000_000, reservedBillsBaseMinor: 10_000,
      targetWeightsBps: templates[0].weightsBps, minTradeMinor: 1, driftThresholdBps: 20,
      baseCurrency: 'CNY', unvaluedAssetSymbols: ['EX']
    }
    const plan = computeRebalancePlan(input, 'en')
    expectEnglish(plan)
    expect(plan.valuationIncomplete).toBe(true)
    expect(plan.usedCashBaseMinor).toBe(computeRebalancePlan(input, 'zh-CN').usedCashBaseMinor)
    const checklist = formatRebalanceChecklistMarkdown(plan, { baseCurrency: 'CNY', privacyBlur: true }, 'en')
    expectEnglish(checklist)
    expect(checklist).toContain('••••••')
    expectEnglish(computeAssetCorrelationMatrix({
      asOfDate: day, positions: [], observationsByInstrumentId: new Map()
    }, 'en'))
  })

  it('keeps explicit currencies and masks sensitive amounts in English Markdown', () => {
    const input: MonthlyReportInput = {
      periodLabel: '2026-12', privacyBlur: false, positions: [], upcomingObligations: [],
      summary: {
        ...scope, asOf: day, displayCurrency: 'USD', displayFxMissing: true, displayFxRateMicros: 0,
        missingFxCurrencies: ['USD'], totalAssetsBaseMinor: 123_456, totalLiabilitiesBaseMinor: 0,
        netWorthBaseMinor: 123_456, cashTotalBaseMinor: 123_456, cashAvailableBaseMinor: 123_456,
        cashFrozenBaseMinor: 0, creditCardDebtBaseMinor: 0, otherLiabilitiesBaseMinor: 0,
        dailyChangeBaseMinor: null, dailyChangeRatio: null,
        attribution: { pricePnlBaseMinor: 0, fxPnlBaseMinor: 0, dividendBaseMinor: 0,
          uncapitalizedFeeBaseMinor: 0, totalNetPnlBaseMinor: 0 },
        xirr: { rate: null, status: 'too_short' },
        twr: { points: [], cumulativeTwr: null, maxDrawdown: null, hasBreaks: false },
        assetClassBreakdown: [], currencyExposure: []
      }
    }
    const report = generateMonthlyMarkdownReport(input, 'en')
    expectEnglish(report)
    expect(report).toContain('CNY 1,234.56')
    expect(report).toContain('missing CNY/USD exchange rate')
    const blurred = generateMonthlyMarkdownReport({ ...input, privacyBlur: true }, 'en')
    expect(blurred).toContain('••••••')
    expect(blurred).not.toContain('1,234.56')
  })

  it('keeps the share whitelist and HTML escaping intact in English', () => {
    const card = buildShareCardWhitelistPayload({
      generatedDate: day, scopeLabel: 'Portfolio', portfolioReturnPct: 2.34,
      xirrPct: null, maxDrawdownPct: null, rawNavPoints: [], rawAllocations: []
    }, 'en')
    expectEnglish(card)
    assertShareCardHasNoMonetaryAmounts(card, [123_456])
    const structure = buildEmergencyKitStructure({
      request: { ownerDisplayName: '<Example>', passphrase: 'do not disclose' },
      generatedAt: day, accounts: [], groups: [], assets: [], creditCards: [], recurringObligations: []
    }, 'en')
    const html = renderEmergencyKitHtmlBody(structure, 'en')
    expectEnglish([structure, html, renderEmergencyKitMarkdown(structure, 'en')])
    expect(html).toContain('&lt;Example&gt;')
    expect(html).not.toContain('do not disclose')
  })
})
