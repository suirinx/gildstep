import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
// Pure Multi-Dimensional Taxonomy, Free Tags & Single-Dimension Rebalance Engine (Gildstep v0.4, Schema v5).
// Guarantees exact BigInt largest-remainder conservation (conservationDeltaMinor === 0) and strict parent rollups.
// Zero Electron / DOM / Node-FS dependencies.

import type {
  AssetRecord,
  AssetTaxonomyAssignmentRecord,
  ComputedPosition,
  CurrencyCode,
  RebalanceFundingMode,
  TaxonomyBreakdownNode,
  TaxonomyBreakdownResult,
  TaxonomyDimensionRecord,
  TaxonomyKind,
  TaxonomyNodeRecord,
  TaxonomyRebalanceResult
} from '../types/domain'
import { isNonInvestmentAssetClass } from '../types/domain'
import {
  BPS_SCALE,
  BPS_SCALE_BIGINT,
  FX_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE,
  QTY_SCALE_BIGINT,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'

export const UNCLASSIFIED_NODE_ID = '__unclassified__' as const
const UNCLASSIFIED_COLOR = '#94A3B8'
const BUILTIN_EPOCH = '2025-01-01T00:00:00.000Z'

// ---------------------------------------------------------------------------
// Built-in Taxonomy Dimensions & Nodes
// ---------------------------------------------------------------------------

export const BUILTIN_TAXONOMY_DIMENSIONS: readonly TaxonomyDimensionRecord[] = [
  {
    id: 'dim-four-buckets',
    code: 'four_buckets',
    name: '四笔钱',
    kind: 'allocation',
    description: '活钱管理、稳健理财、长期成长、保障对冲四象限配置视角',
    isBuiltin: true,
    sortOrder: 1,
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH
  },
  {
    id: 'dim-region',
    code: 'region',
    name: '地域市场',
    kind: 'allocation',
    description: '按底仓资产所处经济体与资本市场划分（支持大区汇总）',
    isBuiltin: true,
    sortOrder: 2,
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH
  },
  {
    id: 'dim-sector',
    code: 'sector',
    name: '行业主题',
    kind: 'allocation',
    description: '按科技、金融、消费、医药、制造与宽基综合拆解敞口',
    isBuiltin: true,
    sortOrder: 3,
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH
  },
  {
    id: 'dim-strategy',
    code: 'strategy',
    name: '策略标签',
    kind: 'free_tag',
    description: '自由重叠标签（核心底仓 / 红利现金流 / 卫星弹性 / 定投等）',
    isBuiltin: true,
    sortOrder: 4,
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH
  }
] as const

export const BUILTIN_TAXONOMY_NODES: readonly TaxonomyNodeRecord[] = [
  // dim-four-buckets
  {
    id: 'node-fb-living',
    dimensionId: 'dim-four-buckets',
    parentId: null,
    code: 'living_cash',
    name: '活钱管理',
    color: '#0EA5E9',
    sortOrder: 1
  },
  {
    id: 'node-fb-steady',
    dimensionId: 'dim-four-buckets',
    parentId: null,
    code: 'steady_income',
    name: '稳健理财',
    color: '#10B981',
    sortOrder: 2
  },
  {
    id: 'node-fb-growth',
    dimensionId: 'dim-four-buckets',
    parentId: null,
    code: 'long_growth',
    name: '长期成长',
    color: '#6366F1',
    sortOrder: 3
  },
  {
    id: 'node-fb-hedge',
    dimensionId: 'dim-four-buckets',
    parentId: null,
    code: 'insurance_hedge',
    name: '保障对冲',
    color: '#F59E0B',
    sortOrder: 4
  },

  // dim-region (2-level hierarchy for parent rollup)
  {
    id: 'node-reg-cn-group',
    dimensionId: 'dim-region',
    parentId: null,
    code: 'greater_china',
    name: '大中华区',
    color: '#EF4444',
    sortOrder: 1
  },
  {
    id: 'node-reg-cn',
    dimensionId: 'dim-region',
    parentId: 'node-reg-cn-group',
    code: 'cn_mainland',
    name: '中国内地',
    color: '#DC2626',
    sortOrder: 2
  },
  {
    id: 'node-reg-hk',
    dimensionId: 'dim-region',
    parentId: 'node-reg-cn-group',
    code: 'hk',
    name: '中国香港',
    color: '#F97316',
    sortOrder: 3
  },
  {
    id: 'node-reg-developed',
    dimensionId: 'dim-region',
    parentId: null,
    code: 'developed',
    name: '发达市场',
    color: '#3B82F6',
    sortOrder: 4
  },
  {
    id: 'node-reg-us',
    dimensionId: 'dim-region',
    parentId: 'node-reg-developed',
    code: 'us',
    name: '美国',
    color: '#2563EB',
    sortOrder: 5
  },
  {
    id: 'node-reg-other-dev',
    dimensionId: 'dim-region',
    parentId: 'node-reg-developed',
    code: 'other_developed',
    name: '欧日及其他发达',
    color: '#60A5FA',
    sortOrder: 6
  },
  {
    id: 'node-reg-global',
    dimensionId: 'dim-region',
    parentId: null,
    code: 'global_other',
    name: '全球 / 跨市场',
    color: '#8B5CF6',
    sortOrder: 7
  },

  // dim-sector
  {
    id: 'node-sec-tech',
    dimensionId: 'dim-sector',
    parentId: null,
    code: 'technology',
    name: '科技信息',
    color: '#6366F1',
    sortOrder: 1
  },
  {
    id: 'node-sec-finance',
    dimensionId: 'dim-sector',
    parentId: null,
    code: 'financials',
    name: '金融地产',
    color: '#0EA5E9',
    sortOrder: 2
  },
  {
    id: 'node-sec-consumer',
    dimensionId: 'dim-sector',
    parentId: null,
    code: 'consumer',
    name: '消费必选',
    color: '#F59E0B',
    sortOrder: 3
  },
  {
    id: 'node-sec-healthcare',
    dimensionId: 'dim-sector',
    parentId: null,
    code: 'healthcare',
    name: '医药健康',
    color: '#10B981',
    sortOrder: 4
  },
  {
    id: 'node-sec-industrial',
    dimensionId: 'dim-sector',
    parentId: null,
    code: 'industrial_cycle',
    name: '制造与周期',
    color: '#EC4899',
    sortOrder: 5
  },
  {
    id: 'node-sec-broad',
    dimensionId: 'dim-sector',
    parentId: null,
    code: 'broad_multi',
    name: '宽基与综合',
    color: '#64748B',
    sortOrder: 6
  },

  // dim-strategy (free_tag)
  {
    id: 'node-str-core',
    dimensionId: 'dim-strategy',
    parentId: null,
    code: 'core',
    name: '核心底仓',
    color: '#2563EB',
    sortOrder: 1
  },
  {
    id: 'node-str-dividend',
    dimensionId: 'dim-strategy',
    parentId: null,
    code: 'dividend',
    name: '红利现金流',
    color: '#10B981',
    sortOrder: 2
  },
  {
    id: 'node-str-satellite',
    dimensionId: 'dim-strategy',
    parentId: null,
    code: 'satellite',
    name: '卫星弹性',
    color: '#F97316',
    sortOrder: 3
  },
  {
    id: 'node-str-dca',
    dimensionId: 'dim-strategy',
    parentId: null,
    code: 'dca',
    name: '定投计划',
    color: '#8B5CF6',
    sortOrder: 4
  },
  {
    id: 'node-str-observe',
    dimensionId: 'dim-strategy',
    parentId: null,
    code: 'observe',
    name: '观察仓',
    color: '#64748B',
    sortOrder: 5
  }
] as const

const BUILTIN_TAXONOMY_DIMENSION_EN: Readonly<Record<string, { name: string; description: string }>> = {
  'dim-four-buckets': {
    name: 'Four Buckets',
    description: 'Four-quadrant allocation across liquid cash, steady income, long-term growth, and protection/hedge'
  },
  'dim-region': {
    name: 'Geographic Region',
    description: 'Allocation by underlying economy and capital market (with regional rollups)'
  },
  'dim-sector': {
    name: 'Sector & Theme',
    description: 'Exposure breakdown across technology, financials, consumer, healthcare, industrials, and broad index'
  },
  'dim-strategy': {
    name: 'Strategy Tags',
    description: 'Overlapping strategy tags (core holding, dividend income, satellite growth, recurring plan, etc.)'
  }
}

const BUILTIN_TAXONOMY_NODE_EN: Readonly<Record<string, string>> = {
  'node-fb-living': 'Liquid Cash',
  'node-fb-steady': 'Steady Income',
  'node-fb-growth': 'Long-Term Growth',
  'node-fb-hedge': 'Protection & Hedge',
  'node-reg-cn-group': 'Greater China',
  'node-reg-cn': 'Mainland China',
  'node-reg-hk': 'Hong Kong',
  'node-reg-developed': 'Developed Markets',
  'node-reg-us': 'United States',
  'node-reg-other-dev': 'Europe, Japan & Other Developed',
  'node-reg-global': 'Global / Cross-Market',
  'node-sec-tech': 'Technology & IT',
  'node-sec-finance': 'Financials & Real Estate',
  'node-sec-consumer': 'Consumer Staples & Discretionary',
  'node-sec-healthcare': 'Healthcare',
  'node-sec-industrial': 'Industrials & Cyclicals',
  'node-sec-broad': 'Broad Index & Multi-Asset',
  'node-str-core': 'Core Holding',
  'node-str-dividend': 'Dividend Cashflow',
  'node-str-satellite': 'Satellite Growth',
  'node-str-dca': 'Recurring Plan',
  'node-str-observe': 'Watch Position'
}

const BUILTIN_DIM_BY_ID = new Map(BUILTIN_TAXONOMY_DIMENSIONS.map((d) => [d.id, d]))
const BUILTIN_NODE_BY_ID = new Map(BUILTIN_TAXONOMY_NODES.map((n) => [n.id, n]))

export function localizeBuiltinTaxonomyDimension(
  dimension: TaxonomyDimensionRecord,
  locale: AppLocale = getAppLocale()
): TaxonomyDimensionRecord {
  if (locale !== 'en') return dimension
  const orig = BUILTIN_DIM_BY_ID.get(dimension.id)
  const enMeta = BUILTIN_TAXONOMY_DIMENSION_EN[dimension.id]
  if (!orig || !enMeta) return dimension
  const nextName = dimension.name === orig.name ? enMeta.name : dimension.name
  const nextDesc = dimension.description === orig.description ? enMeta.description : dimension.description
  if (nextName === dimension.name && nextDesc === dimension.description) return dimension
  return { ...dimension, name: nextName, description: nextDesc }
}

export function localizeBuiltinTaxonomyNode(
  node: TaxonomyNodeRecord,
  locale: AppLocale = getAppLocale()
): TaxonomyNodeRecord {
  if (locale !== 'en') return node
  const orig = BUILTIN_NODE_BY_ID.get(node.id)
  const enName = BUILTIN_TAXONOMY_NODE_EN[node.id]
  if (!orig || !enName) return node
  return node.name === orig.name ? { ...node, name: enName } : node
}

export function getBuiltinTaxonomyDimensions(
  locale: AppLocale = getAppLocale()
): TaxonomyDimensionRecord[] {
  return BUILTIN_TAXONOMY_DIMENSIONS.map((d) => localizeBuiltinTaxonomyDimension(d, locale))
}

export function getBuiltinTaxonomyNodes(
  locale: AppLocale = getAppLocale()
): TaxonomyNodeRecord[] {
  return BUILTIN_TAXONOMY_NODES.map((n) => localizeBuiltinTaxonomyNode(n, locale))
}

// ---------------------------------------------------------------------------
// 1. Validation
// ---------------------------------------------------------------------------

export interface TaxonomyAssignmentValidationResult {
  ok: boolean
  errors: string[]
}

function findParentNodeIds(nodes: ReadonlyArray<Pick<TaxonomyNodeRecord, 'id' | 'parentId'>>): Set<string> {
  const parents = new Set<string>()
  for (const n of nodes) {
    if (n.parentId) parents.add(n.parentId)
  }
  return parents
}

/**
 * Validates asset taxonomy assignments against a dimension's node tree.
 * - Allocation dimensions: rejects duplicate nodes, unknown nodes, non-leaf assignments,
 *   weights outside 1..10000, or total weightBps > 10000.
 * - Free-tag dimensions: rejects duplicate/unknown nodes or weights outside 0..10000;
 *   overlapping tags (total weightBps > 10000) are explicitly permitted.
 */
export function validateAllocationAssignments(
  assignments: ReadonlyArray<{ nodeId: string; weightBps: number }>,
  nodes: ReadonlyArray<Pick<TaxonomyNodeRecord, 'id' | 'parentId'>>,
  kind: TaxonomyKind = 'allocation'
): TaxonomyAssignmentValidationResult {
  const errors: string[] = []
  const nodeById = new Map<string, Pick<TaxonomyNodeRecord, 'id' | 'parentId'>>()
  for (const n of nodes) nodeById.set(n.id, n)
  const parentIds = findParentNodeIds(nodes)

  const seen = new Set<string>()
  let totalWeight = 0

  for (const a of assignments) {
    if (!nodeById.has(a.nodeId)) {
      errors.push(`Unknown taxonomy nodeId "${a.nodeId}"`)
      continue
    }
    if (seen.has(a.nodeId)) {
      errors.push(`Duplicate taxonomy nodeId "${a.nodeId}"`)
      continue
    }
    seen.add(a.nodeId)

    if (!Number.isSafeInteger(a.weightBps) || a.weightBps < 0 || a.weightBps > BPS_SCALE) {
      errors.push(`Invalid weightBps (${a.weightBps}) for node "${a.nodeId}"`)
      continue
    }

    if (kind === 'allocation') {
      if (a.weightBps <= 0) {
        errors.push(`Allocation assignment weightBps must be positive for node "${a.nodeId}"`)
      }
      if (parentIds.has(a.nodeId)) {
        errors.push(`Cannot assign asset to non-leaf node "${a.nodeId}" in an allocation dimension`)
      }
      totalWeight += a.weightBps
    }
  }

  if (kind === 'allocation' && totalWeight > BPS_SCALE) {
    errors.push(`Allocation weights sum to ${totalWeight} bps, exceeding maximum ${BPS_SCALE} bps`)
  }

  return { ok: errors.length === 0, errors }
}

// ---------------------------------------------------------------------------
// 2. Exact Breakdown with BigInt Largest-Remainder Conservation & Parent Rollup
// ---------------------------------------------------------------------------

/**
 * Distributes `totalMinor` across `(key, weightBps)` buckets whose weights sum to `BPS_SCALE`
 * using exact BigInt Hamilton (largest-remainder) allocation so `sum(result) === totalMinor` ALWAYS.
 */
export function allocateBigIntLargestRemainder(
  totalMinor: bigint,
  buckets: ReadonlyArray<{ key: string; weightBps: number }>
): Map<string, bigint> {
  const result = new Map<string, bigint>()
  if (totalMinor <= 0n || buckets.length === 0) {
    for (const b of buckets) result.set(b.key, 0n)
    return result
  }

  const working = buckets.map((b) => {
    const num = totalMinor * BigInt(b.weightBps)
    const floorShare = num / BPS_SCALE_BIGINT
    const remainder = num % BPS_SCALE_BIGINT
    return { key: b.key, floorShare, remainder }
  })

  let allocated = 0n
  for (const w of working) allocated += w.floorShare
  let leftover = totalMinor - allocated

  // Deterministic tie-break: largest remainder first, '__unclassified__' last, then key ASC
  const ranked = [...working].sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1
    if (a.key === UNCLASSIFIED_NODE_ID && b.key !== UNCLASSIFIED_NODE_ID) return 1
    if (b.key === UNCLASSIFIED_NODE_ID && a.key !== UNCLASSIFIED_NODE_ID) return -1
    return a.key.localeCompare(b.key)
  })

  const extra = new Map<string, bigint>()
  for (let i = 0; i < ranked.length && leftover > 0n; i += 1) {
    extra.set(ranked[i].key, (extra.get(ranked[i].key) ?? 0n) + 1n)
    leftover -= 1n
  }

  for (const w of working) {
    result.set(w.key, (result.get(w.key) ?? 0n) + w.floorShare + (extra.get(w.key) ?? 0n))
  }
  return result
}

export interface ComputeTaxonomyBreakdownInput {
  dimension: TaxonomyDimensionRecord
  nodes: readonly TaxonomyNodeRecord[]
  assignments: readonly AssetTaxonomyAssignmentRecord[]
  positions: readonly ComputedPosition[]
  asOfDate: string
  /** Optional unallocated liquid cash (base minor) included as unclassified if > 0 */
  unassignedCashBaseMinor?: number
  locale?: AppLocale
}

/**
 * Computes hierarchical taxonomy breakdown for a single dimension.
 * - For `'allocation'` dimensions: distributes each holding across its assigned leaf nodes +
 *   implicit `'__unclassified__'` using BigInt largest-remainder so `sum(leaf values) === totalAssetsBaseMinor`
 *   (`conservationDeltaMinor === 0` ALWAYS), and parent nodes strictly roll up children.
 * - For `'free_tag'` dimensions: each tag sums all tagged holdings (overlap permitted).
 */
export function computeTaxonomyBreakdown(
  input: ComputeTaxonomyBreakdownInput
): TaxonomyBreakdownResult {
  const {
    dimension: rawDimension,
    nodes: rawNodes,
    assignments,
    positions,
    asOfDate,
    unassignedCashBaseMinor = 0
  } = input
  const locale: AppLocale = input.locale ?? getAppLocale()
  const dimension = localizeBuiltinTaxonomyDimension(rawDimension, locale)
  const nodes = rawNodes.map((n) => localizeBuiltinTaxonomyNode(n, locale))
  const dimNodes = nodes
    .filter((n) => n.dimensionId === dimension.id)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))

  const nodeById = new Map<string, TaxonomyNodeRecord>()
  const childrenByParent = new Map<string, TaxonomyNodeRecord[]>()
  for (const n of dimNodes) {
    nodeById.set(n.id, n)
    if (n.parentId) {
      const list = childrenByParent.get(n.parentId)
      if (list) list.push(n)
      else childrenByParent.set(n.parentId, [n])
    }
  }
  const parentIds = new Set<string>(childrenByParent.keys())

  // Group latest assignments for this dimension by assetId
  const assignmentsByAsset = new Map<string, AssetTaxonomyAssignmentRecord[]>()
  for (const a of assignments) {
    if (a.dimensionId !== dimension.id) continue
    if (!nodeById.has(a.nodeId)) continue
    const list = assignmentsByAsset.get(a.assetId)
    if (list) list.push(a)
    else assignmentsByAsset.set(a.assetId, [a])
  }

  const valueByNode = new Map<string, bigint>()
  const assetsByNode = new Map<string, Set<string>>()
  for (const n of dimNodes) {
    valueByNode.set(n.id, 0n)
    assetsByNode.set(n.id, new Set<string>())
  }
  valueByNode.set(UNCLASSIFIED_NODE_ID, 0n)
  assetsByNode.set(UNCLASSIFIED_NODE_ID, new Set<string>())

  let totalAssetsBig = 0n

  for (const pos of positions) {
    if (pos.asset.assetClass === 'liability') continue
    const rawVal = pos.marketValueBaseMinor ?? 0
    if (rawVal <= 0) continue
    const valBig = BigInt(rawVal)
    totalAssetsBig += valBig

    const assetAssigns = assignmentsByAsset.get(pos.assetId) ?? []

    if (dimension.kind === 'allocation') {
      const validLeafAssigns = assetAssigns.filter(
        (a) => !parentIds.has(a.nodeId) && a.weightBps > 0
      )
      const buckets: Array<{ key: string; weightBps: number }> = []
      let assignedSum = 0
      for (const a of validLeafAssigns) {
        if (assignedSum + a.weightBps > BPS_SCALE) {
          const clipped = BPS_SCALE - assignedSum
          if (clipped > 0) {
            buckets.push({ key: a.nodeId, weightBps: clipped })
            assignedSum += clipped
          }
          break
        }
        buckets.push({ key: a.nodeId, weightBps: a.weightBps })
        assignedSum += a.weightBps
      }
      if (assignedSum < BPS_SCALE) {
        buckets.push({ key: UNCLASSIFIED_NODE_ID, weightBps: BPS_SCALE - assignedSum })
      }

      const shares = allocateBigIntLargestRemainder(valBig, buckets)
      for (const [nodeId, share] of shares.entries()) {
        valueByNode.set(nodeId, (valueByNode.get(nodeId) ?? 0n) + share)
        if (share > 0n) {
          assetsByNode.get(nodeId)?.add(pos.assetId)
        }
      }
    } else {
      // free_tag: overlapping tags permitted
      if (assetAssigns.length === 0) {
        valueByNode.set(
          UNCLASSIFIED_NODE_ID,
          (valueByNode.get(UNCLASSIFIED_NODE_ID) ?? 0n) + valBig
        )
        assetsByNode.get(UNCLASSIFIED_NODE_ID)?.add(pos.assetId)
      } else {
        for (const a of assetAssigns) {
          const effectiveW = a.weightBps > 0 ? a.weightBps : BPS_SCALE
          const share =
            effectiveW === BPS_SCALE
              ? valBig
              : mulDivHalfEven(valBig, BigInt(effectiveW), BPS_SCALE_BIGINT)
          valueByNode.set(a.nodeId, (valueByNode.get(a.nodeId) ?? 0n) + share)
          assetsByNode.get(a.nodeId)?.add(pos.assetId)
        }
      }
    }
  }

  if (unassignedCashBaseMinor > 0) {
    const cashBig = BigInt(unassignedCashBaseMinor)
    totalAssetsBig += cashBig
    valueByNode.set(
      UNCLASSIFIED_NODE_ID,
      (valueByNode.get(UNCLASSIFIED_NODE_ID) ?? 0n) + cashBig
    )
  }

  // Bottom-up parent rollup (strict sum of descendants)
  const visited = new Set<string>()
  const rollupNode = (nodeId: string): { value: bigint; assetIds: Set<string> } => {
    const children = childrenByParent.get(nodeId)
    if (!children || children.length === 0) {
      return {
        value: valueByNode.get(nodeId) ?? 0n,
        assetIds: assetsByNode.get(nodeId) ?? new Set<string>()
      }
    }
    if (visited.has(nodeId)) {
      return {
        value: valueByNode.get(nodeId) ?? 0n,
        assetIds: assetsByNode.get(nodeId) ?? new Set<string>()
      }
    }
    visited.add(nodeId)
    let sumVal = 0n
    const mergedAssets = new Set<string>()
    for (const child of children) {
      const childRes = rollupNode(child.id)
      sumVal += childRes.value
      for (const aid of childRes.assetIds) mergedAssets.add(aid)
    }
    valueByNode.set(nodeId, sumVal)
    assetsByNode.set(nodeId, mergedAssets)
    return { value: sumVal, assetIds: mergedAssets }
  }

  for (const n of dimNodes) {
    if (parentIds.has(n.id)) {
      rollupNode(n.id)
    }
  }

  const breakdownNodes: TaxonomyBreakdownNode[] = dimNodes.map((n) => {
    const valBig = valueByNode.get(n.id) ?? 0n
    const isLeaf = !parentIds.has(n.id)
    const weightBps =
      totalAssetsBig > 0n
        ? toSafeNumber(mulDivHalfEven(valBig, BPS_SCALE_BIGINT, totalAssetsBig), 'taxNodeWeightBps')
        : 0
    return {
      nodeId: n.id,
      parentId: n.parentId,
      name: n.name,
      color: n.color,
      valueBaseMinor: toSafeNumber(valBig, 'taxNodeValue'),
      weightBps,
      isUnclassified: false,
      isLeaf,
      assetCount: assetsByNode.get(n.id)?.size ?? 0
    }
  })

  const unclassifiedVal = valueByNode.get(UNCLASSIFIED_NODE_ID) ?? 0n
  if (unclassifiedVal > 0n) {
    breakdownNodes.push({
      nodeId: UNCLASSIFIED_NODE_ID,
      parentId: null,
      name: tShared(locale, 'taxonomy:unclassified'),
      color: UNCLASSIFIED_COLOR,
      valueBaseMinor: toSafeNumber(unclassifiedVal, 'unclassifiedValue'),
      weightBps:
        totalAssetsBig > 0n
          ? toSafeNumber(
              mulDivHalfEven(unclassifiedVal, BPS_SCALE_BIGINT, totalAssetsBig),
              'unclassifiedWeightBps'
            )
          : 0,
      isUnclassified: true,
      isLeaf: true,
      assetCount: assetsByNode.get(UNCLASSIFIED_NODE_ID)?.size ?? 0
    })
  }

  let conservationDeltaMinor = 0
  if (dimension.kind === 'allocation') {
    let leafSum = 0n
    for (const bn of breakdownNodes) {
      if (bn.isLeaf) leafSum += BigInt(bn.valueBaseMinor)
    }
    conservationDeltaMinor = toSafeNumber(leafSum - totalAssetsBig, 'conservationDeltaMinor')
  }

  return {
    dimensionId: dimension.id,
    dimensionName: dimension.name,
    kind: dimension.kind,
    asOfDate,
    totalAssetsBaseMinor: toSafeNumber(totalAssetsBig, 'taxonomyTotalAssetsBaseMinor'),
    nodes: breakdownNodes,
    conservationDeltaMinor
  }
}

// ---------------------------------------------------------------------------
// 3. Single-Dimension Constrained Lot-Rounded Rebalance Engine
// ---------------------------------------------------------------------------

export interface ComputeSingleDimensionRebalanceParams {
  dimension: TaxonomyDimensionRecord
  nodes: readonly TaxonomyNodeRecord[]
  assignments: readonly AssetTaxonomyAssignmentRecord[]
  positions: readonly ComputedPosition[]
  catalogAssets?: readonly AssetRecord[]
  targetWeightsBps: Readonly<Record<string, number>>
  fundingMode: RebalanceFundingMode
  /** Pre-validated deployable cash (already deducting bill reserves & frozen cash!) */
  deployableCashBaseMinor: number
  externalCashBaseMinor?: number
  baseCurrency: CurrencyCode
  allowSell?: boolean
  minTradeBaseMinor?: number
  asOfDate?: string
  locale?: AppLocale
}

function calcTradeBase(
  qtyScaled: number,
  priceScaled: number,
  assetCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxMicros: number,
  feeBps: number
): { grossBaseMinor: number; feeBaseMinor: number } {
  if (qtyScaled <= 0) return { grossBaseMinor: 0, feeBaseMinor: 0 }
  const nativeGross = calcGrossMinor(qtyScaled, priceScaled, assetCurrency)
  const grossBaseMinor =
    assetCurrency === baseCurrency
      ? nativeGross
      : convertMinorCurrency(nativeGross, assetCurrency, baseCurrency, fxMicros)
  const feeBaseMinor = calcFeeMinor(grossBaseMinor, feeBps)
  return { grossBaseMinor, feeBaseMinor }
}

function sizeBuyWithLot(
  budgetBaseMinor: number,
  asset: AssetRecord,
  priceScaled: number,
  fxMicros: number,
  baseCurrency: CurrencyCode
): { qtyScaled: number; grossBaseMinor: number; feeBaseMinor: number } {
  if (budgetBaseMinor <= 0 || priceScaled <= 0 || fxMicros <= 0) {
    return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
  }
  const lotQty = asset.lotSizeScaled > 0 ? asset.lotSizeScaled : QTY_SCALE
  const feeBps = Math.max(0, asset.defaultFeeBps)

  if (!asset.allowFractional) {
    const oneLot = calcTradeBase(lotQty, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
    const oneLotAllIn = oneLot.grossBaseMinor + oneLot.feeBaseMinor
    if (oneLotAllIn <= 0) return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }

    let lots = Math.floor(budgetBaseMinor / oneLotAllIn)
    let qtyScaled = toSafeNumber(BigInt(lots) * BigInt(lotQty), 'taxRebBuyLotQty')
    let trade = calcTradeBase(qtyScaled, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)

    while (lots > 0 && trade.grossBaseMinor + trade.feeBaseMinor > budgetBaseMinor) {
      lots -= 1
      qtyScaled = toSafeNumber(BigInt(lots) * BigInt(lotQty), 'taxRebBuyLotQty')
      trade = calcTradeBase(qtyScaled, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
    }

    const nextQty = toSafeNumber(BigInt(lots + 1) * BigInt(lotQty), 'taxRebBuyLotQtyNext')
    const nextTrade = calcTradeBase(nextQty, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
    if (nextTrade.grossBaseMinor + nextTrade.feeBaseMinor <= budgetBaseMinor) {
      qtyScaled = nextQty
      trade = nextTrade
    }

    return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
  }

  let maxGrossBase = toSafeNumber(
    mulDivHalfEven(BigInt(budgetBaseMinor), BPS_SCALE_BIGINT, BPS_SCALE_BIGINT + BigInt(feeBps)),
    'taxRebMaxGross'
  )
  while (maxGrossBase > 0 && maxGrossBase + calcFeeMinor(maxGrossBase, feeBps) > budgetBaseMinor) {
    maxGrossBase -= 1
  }
  if (maxGrossBase <= 0) return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }

  let nativeGross = maxGrossBase
  if (asset.currency !== baseCurrency) {
    const invFx = mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(fxMicros))
    nativeGross = convertMinorCurrency(maxGrossBase, baseCurrency, asset.currency, toSafeNumber(invFx, 'invFx'))
  }

  const minorFactor = BigInt(currencyMinorFactor(asset.currency))
  let qtyScaled = toSafeNumber(
    mulDivHalfEven(
      BigInt(nativeGross) * QTY_SCALE_BIGINT,
      PRICE_SCALE_BIGINT,
      minorFactor * BigInt(priceScaled)
    ),
    'taxRebFracBuyQty'
  )
  if (qtyScaled <= 0) return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }

  let trade = calcTradeBase(qtyScaled, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
  while (qtyScaled > 0 && trade.grossBaseMinor + trade.feeBaseMinor > budgetBaseMinor) {
    const overshoot = BigInt(trade.grossBaseMinor + trade.feeBaseMinor - budgetBaseMinor)
    const denom = BigInt(Math.max(1, trade.grossBaseMinor))
    const rawStep = (BigInt(qtyScaled) * overshoot) / denom
    const step = rawStep > 0n ? toSafeNumber(rawStep, 'trimStep') : 1
    qtyScaled = Math.max(0, qtyScaled - step)
    trade = calcTradeBase(qtyScaled, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
  }
  return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
}

function sizeSellWithLot(
  desiredSellBaseMinor: number,
  asset: AssetRecord,
  heldQtyScaled: number,
  priceScaled: number,
  fxMicros: number,
  baseCurrency: CurrencyCode
): { qtyScaled: number; grossBaseMinor: number; feeBaseMinor: number } {
  if (desiredSellBaseMinor <= 0 || heldQtyScaled <= 0 || priceScaled <= 0 || fxMicros <= 0) {
    return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
  }
  const lotQty = asset.lotSizeScaled > 0 ? asset.lotSizeScaled : QTY_SCALE
  const feeBps = Math.max(0, asset.defaultFeeBps)

  if (!asset.allowFractional) {
    const oneLot = calcTradeBase(lotQty, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
    if (oneLot.grossBaseMinor <= 0) return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
    const maxLots = Math.floor(heldQtyScaled / lotQty)
    const wantLots = Math.floor(desiredSellBaseMinor / oneLot.grossBaseMinor)
    const lots = Math.max(0, Math.min(maxLots, wantLots))
    const qtyScaled = toSafeNumber(BigInt(lots) * BigInt(lotQty), 'taxRebSellLotQty')
    const trade = calcTradeBase(qtyScaled, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
    return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
  }

  let nativeTarget = desiredSellBaseMinor
  if (asset.currency !== baseCurrency) {
    const invFx = mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(fxMicros))
    nativeTarget = convertMinorCurrency(desiredSellBaseMinor, baseCurrency, asset.currency, toSafeNumber(invFx, 'invFx'))
  }
  const minorFactor = BigInt(currencyMinorFactor(asset.currency))
  const desiredQty = toSafeNumber(
    mulDivHalfEven(
      BigInt(nativeTarget) * QTY_SCALE_BIGINT,
      PRICE_SCALE_BIGINT,
      minorFactor * BigInt(priceScaled)
    ),
    'taxRebFracSellQty'
  )
  const qtyScaled = Math.max(0, Math.min(heldQtyScaled, desiredQty))
  const trade = calcTradeBase(qtyScaled, priceScaled, asset.currency, baseCurrency, fxMicros, feeBps)
  return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
}

/**
 * Single-dimension constrained rebalancing engine.
 * Computes exact drift diagnostics across leaf nodes first, then generates lot-rounded,
 * fee-aware buy/sell suggestions respecting `deployableCashBaseMinor` (already deducting bill reserves),
 * and reports post-trade `residualDriftBps` and `unreachableReason` when constraints prevent exact targeting.
 */
export function computeSingleDimensionRebalance(
  params: ComputeSingleDimensionRebalanceParams
): TaxonomyRebalanceResult {
  const {
    dimension,
    nodes,
    assignments,
    positions,
    targetWeightsBps,
    fundingMode,
    baseCurrency,
    allowSell = true,
    minTradeBaseMinor = 0,
    asOfDate = new Date().toISOString().slice(0, 10)
  } = params
  const locale: AppLocale = params.locale ?? getAppLocale()

  if (dimension.kind !== 'allocation') {
    throw new Error(
      `Single-dimension rebalance only supports "allocation" dimensions, got "${dimension.kind}"`
    )
  }

  const localizedDimension = localizeBuiltinTaxonomyDimension(dimension, locale)
  const dimNodes = nodes
    .filter((n) => n.dimensionId === dimension.id)
    .map((n) => localizeBuiltinTaxonomyNode(n, locale))
  const nodeById = new Map<string, TaxonomyNodeRecord>()
  for (const n of dimNodes) nodeById.set(n.id, n)
  const parentIds = findParentNodeIds(dimNodes)

  // Validate targetWeightsBps
  const targetEntries = Object.entries(targetWeightsBps)
  let targetSum = 0
  for (const [nodeId, w] of targetEntries) {
    if (!Number.isSafeInteger(w) || w < 0 || w > BPS_SCALE) {
      throw new Error(`Invalid target weight for node "${nodeId}": ${w}`)
    }
    if (!nodeById.has(nodeId)) {
      throw new Error(`Target node "${nodeId}" does not belong to dimension "${dimension.id}"`)
    }
    if (parentIds.has(nodeId)) {
      throw new Error(`Target node "${nodeId}" is not a leaf node`)
    }
    targetSum += w
  }
  if (targetSum !== BPS_SCALE) {
    throw new Error(`Target weights must sum to ${BPS_SCALE} bps, got ${targetSum}`)
  }

  // Strictly investment-eligible positions only
  const eligiblePositions = positions.filter(
    (p) => p.includeInInvestment && !isNonInvestmentAssetClass(p.asset.assetClass)
  )

  const breakdown = computeTaxonomyBreakdown({
    dimension: localizedDimension,
    nodes: dimNodes,
    assignments,
    positions: eligiblePositions,
    asOfDate,
    locale
  })

  const effectiveDeployableCash =
    fundingMode === 'external_cash'
      ? Math.max(0, params.externalCashBaseMinor ?? params.deployableCashBaseMinor)
      : Math.max(0, params.deployableCashBaseMinor)

  const currentTotalBig = BigInt(breakdown.totalAssetsBaseMinor)
  const postTotalBig = currentTotalBig + BigInt(effectiveDeployableCash)

  const leafValueByNode = new Map<string, bigint>()
  for (const bn of breakdown.nodes) {
    if (bn.isLeaf) {
      leafValueByNode.set(bn.nodeId, BigInt(bn.valueBaseMinor))
    }
  }

  const relevantLeafIds = new Set<string>(Object.keys(targetWeightsBps))
  for (const [nodeId, val] of leafValueByNode.entries()) {
    if (val > 0n) relevantLeafIds.add(nodeId)
  }

  const diagnostics: TaxonomyRebalanceResult['diagnostics'] = []
  for (const nodeId of relevantLeafIds) {
    const currentVal = leafValueByNode.get(nodeId) ?? 0n
    const targetBps = targetWeightsBps[nodeId] ?? 0
    const currentBps =
      currentTotalBig > 0n
        ? toSafeNumber(mulDivHalfEven(currentVal, BPS_SCALE_BIGINT, currentTotalBig), 'diagCurrBps')
        : 0
    const targetVal = mulDivHalfEven(postTotalBig, BigInt(targetBps), BPS_SCALE_BIGINT)
    const gapBaseMinor = toSafeNumber(targetVal - currentVal, 'diagGap')
    const nodeName =
      nodeId === UNCLASSIFIED_NODE_ID ? tShared(locale, 'taxonomy:unclassified') : (nodeById.get(nodeId)?.name ?? nodeId)

    diagnostics.push({
      nodeId,
      nodeName,
      currentBps,
      targetBps,
      driftBps: currentBps - targetBps,
      gapBaseMinor
    })
  }
  diagnostics.sort((a, b) => Math.abs(b.driftBps) - Math.abs(a.driftBps))

  // Map each asset's normalized leaf assignment weights
  const assetWeightsByAsset = new Map<string, Array<{ nodeId: string; weightBps: number }>>()
  const assetsByLeafNode = new Map<string, Array<{ pos: ComputedPosition; weightBps: number }>>()

  for (const pos of eligiblePositions) {
    const rawAssigns = assignments.filter(
      (a) =>
        a.assetId === pos.assetId &&
        a.dimensionId === dimension.id &&
        nodeById.has(a.nodeId) &&
        !parentIds.has(a.nodeId) &&
        a.weightBps > 0
    )
    const buckets: Array<{ nodeId: string; weightBps: number }> = []
    let sum = 0
    for (const a of rawAssigns) {
      const w = Math.min(a.weightBps, BPS_SCALE - sum)
      if (w > 0) {
        buckets.push({ nodeId: a.nodeId, weightBps: w })
        sum += w
      }
    }
    if (sum < BPS_SCALE) {
      buckets.push({ nodeId: UNCLASSIFIED_NODE_ID, weightBps: BPS_SCALE - sum })
    }
    assetWeightsByAsset.set(pos.assetId, buckets)

    for (const b of buckets) {
      const list = assetsByLeafNode.get(b.nodeId)
      if (list) list.push({ pos, weightBps: b.weightBps })
      else assetsByLeafNode.set(b.nodeId, [{ pos, weightBps: b.weightBps }])
    }
  }

  // Mutable post-trade state
  const postLeafValues = new Map<string, bigint>(leafValueByNode)
  for (const id of relevantLeafIds) {
    if (!postLeafValues.has(id)) postLeafValues.set(id, 0n)
  }
  const remainingHeldQty = new Map<string, number>()
  for (const pos of eligiblePositions) {
    remainingHeldQty.set(pos.assetId, pos.quantityScaled)
  }

  let availableCash = effectiveDeployableCash
  const suggestedTrades: TaxonomyRebalanceResult['suggestedTrades'] = []
  const unreachableReasons = new Set<string>()

  const applyAssetValueDeltaToLeaves = (assetId: string, signedDeltaMinor: bigint): void => {
    const weights = assetWeightsByAsset.get(assetId) ?? [
      { nodeId: UNCLASSIFIED_NODE_ID, weightBps: BPS_SCALE }
    ]
    const absDelta = signedDeltaMinor < 0n ? -signedDeltaMinor : signedDeltaMinor
    const sign = signedDeltaMinor < 0n ? -1n : 1n
    const shares = allocateBigIntLargestRemainder(
      absDelta,
      weights.map((w) => ({ key: w.nodeId, weightBps: w.weightBps }))
    )
    for (const [nId, share] of shares.entries()) {
      const prev = postLeafValues.get(nId) ?? 0n
      const next = prev + sign * share
      postLeafValues.set(nId, next > 0n ? next : 0n)
    }
  }

  // Step A: Sells from overweight nodes (only when allowSell is enabled)
  if (allowSell) {
    const overweightNodes = diagnostics
      .filter((d) => d.gapBaseMinor < 0)
      .sort((a, b) => a.gapBaseMinor - b.gapBaseMinor)

    for (const diag of overweightNodes) {
      let remainingSellNeeded = -diag.gapBaseMinor
      if (remainingSellNeeded < minTradeBaseMinor) continue

      const candidates = [...(assetsByLeafNode.get(diag.nodeId) ?? [])].sort((a, b) => {
        if (b.weightBps !== a.weightBps) return b.weightBps - a.weightBps
        return (b.pos.marketValueBaseMinor ?? 0) - (a.pos.marketValueBaseMinor ?? 0)
      })

      for (const cand of candidates) {
        if (remainingSellNeeded <= 0 || remainingSellNeeded < minTradeBaseMinor) break
        const pos = cand.pos
        const held = remainingHeldQty.get(pos.assetId) ?? 0
        if (held <= 0 || pos.marketPriceScaled === null || pos.fxRateToBaseMicros === null) continue

        // Account for split weight: selling X of asset reduces this node by X * (weightBps / 10000)
        const scaledDesiredSell = toSafeNumber(
          mulDivHalfEven(BigInt(remainingSellNeeded), BPS_SCALE_BIGINT, BigInt(cand.weightBps)),
          'scaledDesiredSell'
        )
        const sized = sizeSellWithLot(
          scaledDesiredSell,
          pos.asset,
          held,
          pos.marketPriceScaled,
          pos.fxRateToBaseMicros,
          baseCurrency
        )
        if (sized.qtyScaled <= 0 || sized.grossBaseMinor < minTradeBaseMinor) continue

        remainingHeldQty.set(pos.assetId, Math.max(0, held - sized.qtyScaled))
        const netProceeds = Math.max(0, sized.grossBaseMinor - sized.feeBaseMinor)
        availableCash += netProceeds
        applyAssetValueDeltaToLeaves(pos.assetId, -BigInt(sized.grossBaseMinor))
        const nodeReduction = toSafeNumber(
          mulDivHalfEven(BigInt(sized.grossBaseMinor), BigInt(cand.weightBps), BPS_SCALE_BIGINT),
          'nodeReduction'
        )
        remainingSellNeeded = Math.max(0, remainingSellNeeded - nodeReduction)

        suggestedTrades.push({
          assetId: pos.assetId,
          symbol: pos.asset.symbol,
          name: pos.asset.name,
          side: 'sell',
          quantityScaled: sized.qtyScaled,
          amountBaseMinor: sized.grossBaseMinor,
          estFeeBaseMinor: sized.feeBaseMinor,
          targetNodeName: diag.nodeName,
          reason: tShared(locale, 'taxonomy:overweight', { name: diag.nodeName, current: (diag.currentBps / 100).toFixed(2), target: (diag.targetBps / 100).toFixed(2) })
        })
      }
    }
  }

  // Step B: Buys into underweight target nodes using availableCash
  const underweightNodes = diagnostics
    .filter((d) => d.gapBaseMinor > 0 && (targetWeightsBps[d.nodeId] ?? 0) > 0)
    .sort((a, b) => b.gapBaseMinor - a.gapBaseMinor)

  const totalDeficitBig = underweightNodes.reduce((acc, d) => acc + BigInt(d.gapBaseMinor), 0n)

  if (underweightNodes.length > 0 && totalDeficitBig > 0n) {
    if (availableCash <= 0) {
      unreachableReasons.add(tShared(locale, 'taxonomy:shortfall'))
    } else {
      const budgetPool =
        BigInt(availableCash) < totalDeficitBig
          ? availableCash
          : toSafeNumber(totalDeficitBig, 'taxRebBudgetPool')
      let remainingCash = availableCash

      for (let i = 0; i < underweightNodes.length; i += 1) {
        const diag = underweightNodes[i]
        if (remainingCash <= 0) break

        const desiredBudget =
          i === underweightNodes.length - 1
            ? Math.min(remainingCash, diag.gapBaseMinor)
            : Math.min(
                remainingCash,
                diag.gapBaseMinor,
                toSafeNumber(
                  mulDivHalfEven(BigInt(budgetPool), BigInt(diag.gapBaseMinor), totalDeficitBig),
                  'nodeBuyShare'
                )
              )

        if (desiredBudget < minTradeBaseMinor) continue

        const candidates = [...(assetsByLeafNode.get(diag.nodeId) ?? [])].sort((a, b) => {
          if (b.weightBps !== a.weightBps) return b.weightBps - a.weightBps
          if (a.pos.asset.defaultFeeBps !== b.pos.asset.defaultFeeBps) {
            return a.pos.asset.defaultFeeBps - b.pos.asset.defaultFeeBps
          }
          return (b.pos.marketValueBaseMinor ?? 0) - (a.pos.marketValueBaseMinor ?? 0)
        })

        const tradable = candidates.find(
          (c) =>
            c.pos.marketPriceScaled !== null &&
            c.pos.marketPriceScaled > 0 &&
            c.pos.fxRateToBaseMicros !== null &&
            c.pos.fxRateToBaseMicros > 0
        )

        if (!tradable) {
          unreachableReasons.add(tShared(locale, 'taxonomy:noAsset', { name: diag.nodeName }))
          continue
        }

        const pos = tradable.pos
        const sized = sizeBuyWithLot(
          desiredBudget,
          pos.asset,
          pos.marketPriceScaled!,
          pos.fxRateToBaseMicros!,
          baseCurrency
        )

        if (sized.qtyScaled <= 0 || sized.grossBaseMinor < minTradeBaseMinor) {
          unreachableReasons.add(
            tShared(locale, 'taxonomy:lotSize', { name: diag.nodeName })
          )
          continue
        }

        remainingCash -= sized.grossBaseMinor + sized.feeBaseMinor
        applyAssetValueDeltaToLeaves(pos.assetId, BigInt(sized.grossBaseMinor))

        suggestedTrades.push({
          assetId: pos.assetId,
          symbol: pos.asset.symbol,
          name: pos.asset.name,
          side: 'buy',
          quantityScaled: sized.qtyScaled,
          amountBaseMinor: sized.grossBaseMinor,
          estFeeBaseMinor: sized.feeBaseMinor,
          targetNodeName: diag.nodeName,
          reason: tShared(locale, 'taxonomy:underweight', { name: diag.nodeName, current: (diag.currentBps / 100).toFixed(2), target: (diag.targetBps / 100).toFixed(2) })
        })
      }
      availableCash = remainingCash
    }
  }

  // Step C: Compute post-trade residual drift across all relevant leaf nodes
  let postAllocatedTotalBig = 0n
  for (const val of postLeafValues.values()) postAllocatedTotalBig += val
  const residualDenomBig = postTotalBig > postAllocatedTotalBig ? postTotalBig : postAllocatedTotalBig

  const residualDriftBps: Record<string, number> = {}
  let maxAbsResidualDrift = 0

  for (const nodeId of relevantLeafIds) {
    const postVal = postLeafValues.get(nodeId) ?? 0n
    const targetBps = targetWeightsBps[nodeId] ?? 0
    const postBps =
      residualDenomBig > 0n
        ? toSafeNumber(mulDivHalfEven(postVal, BPS_SCALE_BIGINT, residualDenomBig), 'postNodeBps')
        : 0
    const residual = postBps - targetBps
    residualDriftBps[nodeId] = residual
    if (Math.abs(residual) > maxAbsResidualDrift) {
      maxAbsResidualDrift = Math.abs(residual)
    }
  }

  if (maxAbsResidualDrift > 50 && unreachableReasons.size === 0) {
    unreachableReasons.add(
      tShared(locale, 'taxonomy:drift', { percent: (maxAbsResidualDrift / 100).toFixed(2) })
    )
  }

  return {
    dimensionId: localizedDimension.id,
    dimensionName: localizedDimension.name,
    deployableCashBaseMinor: effectiveDeployableCash,
    diagnostics,
    suggestedTrades,
    residualDriftBps,
    unreachableReason: unreachableReasons.size > 0 ? Array.from(unreachableReasons).join(locale === 'en' ? ' ' : '；') : null
  }
}
