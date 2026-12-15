import { describe, expect, it } from 'vitest'
import type {
  AssetRecord,
  AssetTaxonomyAssignmentRecord,
  ComputedPosition,
  TaxonomyDimensionRecord
} from '../../src/shared/types/domain'
import {
  BUILTIN_TAXONOMY_DIMENSIONS,
  BUILTIN_TAXONOMY_NODES,
  UNCLASSIFIED_NODE_ID,
  computeSingleDimensionRebalance,
  computeTaxonomyBreakdown,
  validateAllocationAssignments
} from '../../src/shared/engine/taxonomy'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

function makePosition(
  id: string,
  symbol: string,
  name: string,
  marketValueBaseMinor: number,
  options?: {
    qty?: number
    price?: number
    lotSize?: number
    allowFractional?: boolean
    defaultFeeBps?: number
  }
): ComputedPosition {
  const price = options?.price ?? 10
  const qty = options?.qty ?? marketValueBaseMinor / (price * 100)
  const asset: AssetRecord = {
    id,
    symbol,
    market: 'CN_A',
    assetClass: 'equity_cn',
    name,
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(options?.lotSize ?? 100),
    allowFractional: options?.allowFractional ?? false,
    minTradeMinor: 0,
    defaultFeeBps: options?.defaultFeeBps ?? 5,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    metadataJson: null,
    archived: false
  }
  return {
    assetId: id,
    asset,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: toScaledQty(qty),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice(price),
    costBasisMinor: marketValueBaseMinor,
    costBasisBaseMinor: marketValueBaseMinor,
    marketPriceScaled: toScaledPrice(price),
    priceSource: 'test',
    priceUnit: 'share',
    quoteAt: '2026-06-15T15:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: marketValueBaseMinor,
    marketValueBaseMinor,
    fxRateToBaseMicros: toFxMicros(1),
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0
  }
}

function makeAssignment(
  id: string,
  assetId: string,
  dimensionId: string,
  nodeId: string,
  weightBps: number
): AssetTaxonomyAssignmentRecord {
  return {
    id,
    assetId,
    dimensionId,
    nodeId,
    weightBps,
    effectiveDate: '2026-01-01',
    createdAt: '2026-01-01T00:00:00Z'
  }
}

describe('Multi-Dimensional Taxonomy, Free Tags & Single-Dimension Rebalance Engine (v0.4)', () => {
  const dimFourBuckets = BUILTIN_TAXONOMY_DIMENSIONS.find((d) => d.id === 'dim-four-buckets')!
  const dimRegion = BUILTIN_TAXONOMY_DIMENSIONS.find((d) => d.id === 'dim-region')!
  const dimStrategy = BUILTIN_TAXONOMY_DIMENSIONS.find((d) => d.id === 'dim-strategy')!

  it('Exact conservation: 100 split 60/40 stays exact 100 (delta = 0), and odd-cent 3-way splits conserve with BigInt largest-remainder', () => {
    const pos100 = makePosition('a1', '510300', '沪深300ETF', 10000) // ¥100.00
    const posOdd = makePosition('a2', '513100', '纳指ETF', 101) // ¥1.01 (101 minor units)

    const breakdown1 = computeTaxonomyBreakdown({
      dimension: dimFourBuckets,
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments: [
        makeAssignment('as1', 'a1', 'dim-four-buckets', 'node-fb-growth', 6000),
        makeAssignment('as2', 'a1', 'dim-four-buckets', 'node-fb-steady', 4000)
      ],
      positions: [pos100],
      asOfDate: '2026-06-15'
    })

    expect(breakdown1.totalAssetsBaseMinor).toBe(10000)
    expect(breakdown1.conservationDeltaMinor).toBe(0)
    const growthNode = breakdown1.nodes.find((n) => n.nodeId === 'node-fb-growth')!
    const steadyNode = breakdown1.nodes.find((n) => n.nodeId === 'node-fb-steady')!
    expect(growthNode.valueBaseMinor).toBe(6000)
    expect(steadyNode.valueBaseMinor).toBe(4000)
    expect(growthNode.valueBaseMinor + steadyNode.valueBaseMinor).toBe(10000)

    // Odd minor units (101) split 3333 / 3333 / 3334 -> exact sum MUST still equal 101 (delta = 0)
    const breakdownOdd = computeTaxonomyBreakdown({
      dimension: dimFourBuckets,
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments: [
        makeAssignment('as3', 'a2', 'dim-four-buckets', 'node-fb-living', 3333),
        makeAssignment('as4', 'a2', 'dim-four-buckets', 'node-fb-steady', 3333),
        makeAssignment('as5', 'a2', 'dim-four-buckets', 'node-fb-growth', 3334)
      ],
      positions: [posOdd],
      asOfDate: '2026-06-15'
    })
    expect(breakdownOdd.conservationDeltaMinor).toBe(0)
    const leafSum = breakdownOdd.nodes
      .filter((n) => n.isLeaf)
      .reduce((acc, n) => acc + n.valueBaseMinor, 0)
    expect(leafSum).toBe(101)
  })

  it('Parent rollup strictly equals sum of children & partial assignment flows to __unclassified__', () => {
    const cnPos = makePosition('a-cn', '600519', '贵州茅台', 60000)
    const hkPos = makePosition('a-hk', '00700', '腾讯控股', 25000)
    const partialPos = makePosition('a-part', '513500', '标普500ETF', 15000) // only 60% assigned -> 40% unclassified

    const breakdown = computeTaxonomyBreakdown({
      dimension: dimRegion,
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments: [
        makeAssignment('r1', 'a-cn', 'dim-region', 'node-reg-cn', 10000),
        makeAssignment('r2', 'a-hk', 'dim-region', 'node-reg-hk', 10000),
        makeAssignment('r3', 'a-part', 'dim-region', 'node-reg-us', 6000)
      ],
      positions: [cnPos, hkPos, partialPos],
      asOfDate: '2026-06-15'
    })

    expect(breakdown.totalAssetsBaseMinor).toBe(100000)
    expect(breakdown.conservationDeltaMinor).toBe(0)

    const greaterChina = breakdown.nodes.find((n) => n.nodeId === 'node-reg-cn-group')!
    const cnMainland = breakdown.nodes.find((n) => n.nodeId === 'node-reg-cn')!
    const hk = breakdown.nodes.find((n) => n.nodeId === 'node-reg-hk')!
    const developed = breakdown.nodes.find((n) => n.nodeId === 'node-reg-developed')!
    const us = breakdown.nodes.find((n) => n.nodeId === 'node-reg-us')!
    const unclassified = breakdown.nodes.find((n) => n.nodeId === UNCLASSIFIED_NODE_ID)!

    expect(greaterChina.isLeaf).toBe(false)
    expect(greaterChina.valueBaseMinor).toBe(cnMainland.valueBaseMinor + hk.valueBaseMinor)
    expect(greaterChina.valueBaseMinor).toBe(85000)
    expect(greaterChina.assetCount).toBe(2)

    expect(developed.valueBaseMinor).toBe(us.valueBaseMinor)
    expect(us.valueBaseMinor).toBe(9000)
    expect(unclassified.valueBaseMinor).toBe(6000)
    expect(unclassified.isUnclassified).toBe(true)
  })

  it('Validation enforces allocation <=10000 / leaf-only / no duplicates, while free_tag permits overlap', () => {
    const regionNodes = BUILTIN_TAXONOMY_NODES.filter((n) => n.dimensionId === 'dim-region')
    const strategyNodes = BUILTIN_TAXONOMY_NODES.filter((n) => n.dimensionId === 'dim-strategy')

    // Reject non-leaf assignment in allocation dimension
    const nonLeafRes = validateAllocationAssignments(
      [{ nodeId: 'node-reg-cn-group', weightBps: 10000 }],
      regionNodes,
      'allocation'
    )
    expect(nonLeafRes.ok).toBe(false)

    // Reject total weight > 10000 in allocation dimension
    const over100Res = validateAllocationAssignments(
      [
        { nodeId: 'node-reg-cn', weightBps: 6000 },
        { nodeId: 'node-reg-hk', weightBps: 5000 }
      ],
      regionNodes,
      'allocation'
    )
    expect(over100Res.ok).toBe(false)

    // Reject duplicate nodeId
    const dupRes = validateAllocationAssignments(
      [
        { nodeId: 'node-reg-cn', weightBps: 4000 },
        { nodeId: 'node-reg-cn', weightBps: 4000 }
      ],
      regionNodes,
      'allocation'
    )
    expect(dupRes.ok).toBe(false)

    // Allow overlapping tags (> 10000 total) in free_tag dimension
    const freeTagRes = validateAllocationAssignments(
      [
        { nodeId: 'node-str-core', weightBps: 10000 },
        { nodeId: 'node-str-dividend', weightBps: 10000 }
      ],
      strategyNodes,
      'free_tag'
    )
    expect(freeTagRes.ok).toBe(true)

    // Free-tag breakdown preserves overlap
    const pos = makePosition('a1', '601398', '工商银行', 50000)
    const tagBreakdown = computeTaxonomyBreakdown({
      dimension: dimStrategy,
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments: [
        makeAssignment('t1', 'a1', 'dim-strategy', 'node-str-core', 10000),
        makeAssignment('t2', 'a1', 'dim-strategy', 'node-str-dividend', 10000)
      ],
      positions: [pos],
      asOfDate: '2026-06-15'
    })
    expect(tagBreakdown.nodes.find((n) => n.nodeId === 'node-str-core')!.valueBaseMinor).toBe(50000)
    expect(tagBreakdown.nodes.find((n) => n.nodeId === 'node-str-dividend')!.valueBaseMinor).toBe(50000)
  })

  it('Single-dimension rebalance enforces lot constraints, fee bps, residual drift & unreachableReason, and rejects free_tag', () => {
    // 2 holdings:
    // Growth: ¥80,000 (8000 shares @ ¥10, lot 100 shares = ¥1,000/lot)
    // Steady: ¥20,000 (200 shares @ ¥100, lot 100 shares = ¥10,000/lot) -> high lot cost causes residual drift on small cash!
    const growthPos = makePosition('a-growth', '510300', '成长ETF', toMinorUnits(80000, 'CNY'), {
      qty: 8000,
      price: 10,
      lotSize: 100,
      allowFractional: false,
      defaultFeeBps: 10
    })
    const steadyPos = makePosition('a-steady', '511010', '国债ETF', toMinorUnits(20000, 'CNY'), {
      qty: 200,
      price: 100,
      lotSize: 100,
      allowFractional: false,
      defaultFeeBps: 10
    })

    const assignments = [
      makeAssignment('fb1', 'a-growth', 'dim-four-buckets', 'node-fb-growth', 10000),
      makeAssignment('fb2', 'a-steady', 'dim-four-buckets', 'node-fb-steady', 10000)
    ]

    // Target 50% growth / 50% steady with ¥5,000 external cash (already bill-reserve-safe)
    const plan = computeSingleDimensionRebalance({
      dimension: dimFourBuckets,
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments,
      positions: [growthPos, steadyPos],
      targetWeightsBps: {
        'node-fb-growth': 5000,
        'node-fb-steady': 5000
      },
      fundingMode: 'external_cash',
      deployableCashBaseMinor: toMinorUnits(5000, 'CNY'),
      externalCashBaseMinor: toMinorUnits(5000, 'CNY'),
      baseCurrency: 'CNY'
    })

    expect(plan.diagnostics).toHaveLength(2)
    const growthDiag = plan.diagnostics.find((d) => d.nodeId === 'node-fb-growth')!
    const steadyDiag = plan.diagnostics.find((d) => d.nodeId === 'node-fb-steady')!
    expect(growthDiag.currentBps).toBe(8000)
    expect(growthDiag.driftBps).toBe(3000)
    expect(steadyDiag.currentBps).toBe(2000)
    expect(steadyDiag.driftBps).toBe(-3000)

    // Should generate lot-rounded sell of growth and lot-rounded buy of steady (multiples of 100 shares)
    const sellTrade = plan.suggestedTrades.find((t) => t.side === 'sell')!
    const buyTrade = plan.suggestedTrades.find((t) => t.side === 'buy')!
    expect(sellTrade.assetId).toBe('a-growth')
    expect(sellTrade.quantityScaled % toScaledQty(100)).toBe(0)
    expect(sellTrade.estFeeBaseMinor).toBeGreaterThan(0)
    expect(buyTrade.assetId).toBe('a-steady')
    expect(buyTrade.quantityScaled % toScaledQty(100)).toBe(0)
    expect(buyTrade.estFeeBaseMinor).toBeGreaterThan(0)

    // Now test unreachable target: incremental buy-only (allowSell = false) with ¥3,000 cash < 1 lot (¥10,000) of steadyPos
    const constrainedPlan = computeSingleDimensionRebalance({
      dimension: dimFourBuckets,
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments,
      positions: [growthPos, steadyPos],
      targetWeightsBps: {
        'node-fb-growth': 5000,
        'node-fb-steady': 5000
      },
      fundingMode: 'portfolio_cash',
      deployableCashBaseMinor: toMinorUnits(3000, 'CNY'),
      baseCurrency: 'CNY',
      allowSell: false
    })

    expect(constrainedPlan.suggestedTrades).toHaveLength(0)
    expect(constrainedPlan.unreachableReason).toBeTruthy()
    expect(constrainedPlan.residualDriftBps['node-fb-steady']).toBeLessThan(-2000)

    // Reject free_tag dimension for rebalancing
    expect(() =>
      computeSingleDimensionRebalance({
        dimension: dimStrategy as TaxonomyDimensionRecord,
        nodes: BUILTIN_TAXONOMY_NODES,
        assignments: [],
        positions: [growthPos],
        targetWeightsBps: { 'node-str-core': 10000 },
        fundingMode: 'portfolio_cash',
        deployableCashBaseMinor: 0,
        baseCurrency: 'CNY'
      })
    ).toThrow(/allocation/)
  })
})
