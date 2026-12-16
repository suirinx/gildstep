// Pure Deterministic Squarified Treemap Layout Engine (Round 5 Batches 3-5 Foundation).
// Implements the Bruls-Huizinga-van Wijk Squarified Treemap algorithm for:
//   1. Market Cap / ETF AUM US Sector & Concept Heatmap (grouped or flat)
//   2. My Holdings Direct & Look-Through Portfolio Heatmap
// Gracefully falls back to an explicit equal-weight balanced grid when true area weights
// are unavailable (tagging `layoutMode: 'equal_weight_fallback'`, never silently fabricating weights).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

export interface TreemapBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface TreemapInputItem<TMeta = unknown> {
  id: string
  label: string
  secondaryLabel?: string
  groupId?: string
  groupLabel?: string
  /** Positive numeric area weight (e.g. market cap USD, ETF AUM, holding base minor value). Null/<=0 if unknown. */
  weight: number | null | undefined
  /** Optional performance / daily change in basis points for heat coloring. */
  changeBps?: number | null
  meta?: TMeta
}

export interface TreemapRectNode<TMeta = unknown> {
  id: string
  label: string
  secondaryLabel?: string
  groupId?: string
  groupLabel?: string
  x: number
  y: number
  width: number
  height: number
  area: number
  /** Exact normalized area share in basis points (0..10000). */
  shareBps: number
  /** Original positive weight (null when placed via equal-weight fallback). */
  weight: number | null
  /** Whether this node used an equal-weight fallback because real area weight was unavailable. */
  usedFallbackWeight: boolean
  changeBps: number | null
  meta?: TMeta
}

export interface SquarifiedTreemapOptions {
  /** Uniform inner padding in px applied around each leaf tile (default 0). */
  tilePadding?: number
  /**
   * Behavior when some items have positive weights and others have null/<=0 weights:
   * - 'exclude' (default): omit items with missing weights (list them in `excludedItemIds`)
   * - 'equal_floor': assign missing items the minimum positive weight and mark `usedFallbackWeight: true`
   */
  missingWeightBehavior?: 'exclude' | 'equal_floor'
}

export interface SquarifiedTreemapResult<TMeta = unknown> {
  bounds: TreemapBounds
  layoutMode: 'squarified' | 'equal_weight_fallback' | 'empty'
  usedFallbackWeights: boolean
  fallbackReasonCode: 'MISSING_AREA_WEIGHTS' | null
  fallbackReasonZh: string | null
  fallbackReasonEn: string | null
  totalWeight: number
  nodes: TreemapRectNode<TMeta>[]
  excludedItemIds: string[]
  /** Worst (maximum) tile aspect ratio across placed nodes (1.0 = perfect square). */
  maxAspectRatio: number
}

export interface TreemapGroupContainer<TMeta = unknown> {
  groupId: string
  groupLabel: string
  x: number
  y: number
  width: number
  height: number
  totalWeight: number
  shareBps: number
  usedFallbackWeight: boolean
  nodes: TreemapRectNode<TMeta>[]
}

export interface GroupedSquarifiedTreemapOptions extends SquarifiedTreemapOptions {
  /** Gap between group super-rectangles (default 2). */
  groupGap?: number
  /** Reserved top header height inside each group container for group title (default 20). */
  groupHeaderHeight?: number
}

export interface GroupedSquarifiedTreemapResult<TMeta = unknown> {
  bounds: TreemapBounds
  layoutMode: 'squarified' | 'equal_weight_fallback' | 'empty'
  usedFallbackWeights: boolean
  fallbackReasonCode: 'MISSING_AREA_WEIGHTS' | null
  fallbackReasonZh: string | null
  fallbackReasonEn: string | null
  totalWeight: number
  groups: TreemapGroupContainer<TMeta>[]
  nodes: TreemapRectNode<TMeta>[]
  excludedItemIds: string[]
}

interface NormalizedEntry<TMeta> {
  item: TreemapInputItem<TMeta>
  effectiveWeight: number
  originalWeight: number | null
  usedFallbackWeight: boolean
}

function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000
}

function isPositiveFinite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function worstAspectRatioForRow(rowAreas: readonly number[], shortSide: number): number {
  if (rowAreas.length === 0 || shortSide <= 0) return Number.POSITIVE_INFINITY
  let sum = 0
  let maxArea = 0
  let minArea = Number.POSITIVE_INFINITY
  for (const a of rowAreas) {
    if (a <= 0) continue
    sum += a
    if (a > maxArea) maxArea = a
    if (a < minArea) minArea = a
  }
  if (sum <= 0 || !Number.isFinite(minArea) || minArea <= 0) return Number.POSITIVE_INFINITY
  const s2 = shortSide * shortSide
  const sum2 = sum * sum
  return Math.max((s2 * maxArea) / sum2, sum2 / (s2 * minArea))
}

function computeAspectRatio(w: number, h: number): number {
  if (w <= 0 || h <= 0) return 1
  return w >= h ? w / h : h / w
}

function applyTilePadding(
  rect: TreemapBounds,
  padding: number
): TreemapBounds {
  if (padding <= 0) return rect
  const maxPadX = Math.max(0, rect.width / 2 - 0.5)
  const maxPadY = Math.max(0, rect.height / 2 - 0.5)
  const px = Math.min(padding, maxPadX)
  const py = Math.min(padding, maxPadY)
  return {
    x: roundCoord(rect.x + px),
    y: roundCoord(rect.y + py),
    width: roundCoord(Math.max(0, rect.width - px * 2)),
    height: roundCoord(Math.max(0, rect.height - py * 2))
  }
}

/**
 * Deterministic equal-weight balanced grid fallback when true area weights are missing.
 */
function layoutEqualWeightGrid<TMeta>(
  items: readonly TreemapInputItem<TMeta>[],
  bounds: TreemapBounds,
  tilePadding: number
): TreemapRectNode<TMeta>[] {
  const count = items.length
  if (count === 0 || bounds.width <= 0 || bounds.height <= 0) return []

  const aspect = bounds.width / bounds.height
  const cols = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count * aspect))))
  const rows = Math.max(1, Math.ceil(count / cols))

  const rowHeight = bounds.height / rows
  const shareBps = Math.round(10_000 / count)
  const nodes: TreemapRectNode<TMeta>[] = []

  // Deterministic order by id
  const ordered = [...items].sort((a, b) => a.id.localeCompare(b.id))

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const rowIdx = Math.floor(idx / cols)
    const colIdx = idx % cols
    const itemsInRow = rowIdx === rows - 1 ? count - rowIdx * cols : cols
    const cellWidth = bounds.width / itemsInRow

    const rawRect: TreemapBounds = {
      x: bounds.x + colIdx * cellWidth,
      y: bounds.y + rowIdx * rowHeight,
      width: cellWidth,
      height: rowHeight
    }
    const padded = applyTilePadding(rawRect, tilePadding)
    const item = ordered[idx]
    nodes.push({
      id: item.id,
      label: item.label,
      secondaryLabel: item.secondaryLabel,
      groupId: item.groupId,
      groupLabel: item.groupLabel,
      x: padded.x,
      y: padded.y,
      width: padded.width,
      height: padded.height,
      area: roundCoord(padded.width * padded.height),
      shareBps,
      weight: null,
      usedFallbackWeight: true,
      changeBps: item.changeBps ?? null,
      meta: item.meta
    })
  }

  return nodes
}

interface AreaIndexedEntry<TMeta> {
  entry: NormalizedEntry<TMeta>
  targetArea: number
}

function squarifyIntoBounds<TMeta>(
  entries: readonly NormalizedEntry<TMeta>[],
  bounds: TreemapBounds,
  totalWeight: number,
  tilePadding: number
): TreemapRectNode<TMeta>[] {
  if (entries.length === 0 || bounds.width <= 0 || bounds.height <= 0 || totalWeight <= 0) {
    return []
  }

  const totalArea = bounds.width * bounds.height
  const sorted: AreaIndexedEntry<TMeta>[] = [...entries]
    .sort((a, b) => {
      if (b.effectiveWeight !== a.effectiveWeight) return b.effectiveWeight - a.effectiveWeight
      return a.item.id.localeCompare(b.item.id)
    })
    .map((entry) => ({
      entry,
      targetArea: (entry.effectiveWeight / totalWeight) * totalArea
    }))

  const placed: TreemapRectNode<TMeta>[] = []
  let remX = bounds.x
  let remY = bounds.y
  let remW = bounds.width
  let remH = bounds.height

  const commitRow = (row: AreaIndexedEntry<TMeta>[]): void => {
    if (row.length === 0) return
    const rowAreaSum = row.reduce((acc, r) => acc + r.targetArea, 0)
    if (rowAreaSum <= 0 || remW <= 0 || remH <= 0) return

    const horizontalCut = remW >= remH
    if (horizontalCut) {
      // Lay strip vertically along the left edge (width = stripThickness, height = remH)
      const stripWidth = Math.min(remW, rowAreaSum / remH)
      let cursorY = remY
      for (let i = 0; i < row.length; i += 1) {
        const item = row[i]
        const remainingH = Math.max(0, remY + remH - cursorY)
        const itemHeight =
          i === row.length - 1
            ? remainingH
            : Math.min(remainingH, stripWidth > 0 ? item.targetArea / stripWidth : 0)

        const padded = applyTilePadding(
          { x: remX, y: cursorY, width: stripWidth, height: itemHeight },
          tilePadding
        )
        placed.push({
          id: item.entry.item.id,
          label: item.entry.item.label,
          secondaryLabel: item.entry.item.secondaryLabel,
          groupId: item.entry.item.groupId,
          groupLabel: item.entry.item.groupLabel,
          x: padded.x,
          y: padded.y,
          width: padded.width,
          height: padded.height,
          area: roundCoord(padded.width * padded.height),
          shareBps: Math.round((item.entry.effectiveWeight / totalWeight) * 10_000),
          weight: item.entry.originalWeight,
          usedFallbackWeight: item.entry.usedFallbackWeight,
          changeBps: item.entry.item.changeBps ?? null,
          meta: item.entry.item.meta
        })
        cursorY += itemHeight
      }
      remX += stripWidth
      remW = Math.max(0, remW - stripWidth)
    } else {
      // Lay strip horizontally along the top edge (width = remW, height = stripHeight)
      const stripHeight = Math.min(remH, rowAreaSum / remW)
      let cursorX = remX
      for (let i = 0; i < row.length; i += 1) {
        const item = row[i]
        const remainingW = Math.max(0, remX + remW - cursorX)
        const itemWidth =
          i === row.length - 1
            ? remainingW
            : Math.min(remainingW, stripHeight > 0 ? item.targetArea / stripHeight : 0)

        const padded = applyTilePadding(
          { x: cursorX, y: remY, width: itemWidth, height: stripHeight },
          tilePadding
        )
        placed.push({
          id: item.entry.item.id,
          label: item.entry.item.label,
          secondaryLabel: item.entry.item.secondaryLabel,
          groupId: item.entry.item.groupId,
          groupLabel: item.entry.item.groupLabel,
          x: padded.x,
          y: padded.y,
          width: padded.width,
          height: padded.height,
          area: roundCoord(padded.width * padded.height),
          shareBps: Math.round((item.entry.effectiveWeight / totalWeight) * 10_000),
          weight: item.entry.originalWeight,
          usedFallbackWeight: item.entry.usedFallbackWeight,
          changeBps: item.entry.item.changeBps ?? null,
          meta: item.entry.item.meta
        })
        cursorX += itemWidth
      }
      remY += stripHeight
      remH = Math.max(0, remH - stripHeight)
    }
  }

  let currentRow: AreaIndexedEntry<TMeta>[] = []
  let currentAreas: number[] = []

  for (const candidate of sorted) {
    const shortSide = Math.min(remW, remH)
    if (shortSide <= 0) break

    if (currentRow.length === 0) {
      currentRow.push(candidate)
      currentAreas.push(candidate.targetArea)
      continue
    }

    const currentWorst = worstAspectRatioForRow(currentAreas, shortSide)
    const nextAreas = [...currentAreas, candidate.targetArea]
    const nextWorst = worstAspectRatioForRow(nextAreas, shortSide)

    if (nextWorst <= currentWorst) {
      currentRow.push(candidate)
      currentAreas = nextAreas
    } else {
      commitRow(currentRow)
      currentRow = [candidate]
      currentAreas = [candidate.targetArea]
    }
  }

  if (currentRow.length > 0) {
    commitRow(currentRow)
  }

  return placed
}

/**
 * Computes a flat deterministic Squarified Treemap layout.
 * If NO item has a positive finite weight, degrades cleanly to an equal-weight balanced grid
 * with `layoutMode: 'equal_weight_fallback'` and bilingual explanation metadata.
 */
export function computeSquarifiedTreemap<TMeta = unknown>(
  items: readonly TreemapInputItem<TMeta>[],
  bounds: TreemapBounds,
  options: SquarifiedTreemapOptions = {}
): SquarifiedTreemapResult<TMeta> {
  const tilePadding = Math.max(0, options.tilePadding ?? 0)
  const missingBehavior = options.missingWeightBehavior ?? 'exclude'
  const cleanBounds: TreemapBounds = {
    x: Number.isFinite(bounds.x) ? bounds.x : 0,
    y: Number.isFinite(bounds.y) ? bounds.y : 0,
    width: Number.isFinite(bounds.width) && bounds.width > 0 ? bounds.width : 0,
    height: Number.isFinite(bounds.height) && bounds.height > 0 ? bounds.height : 0
  }

  if (items.length === 0 || cleanBounds.width <= 0 || cleanBounds.height <= 0) {
    return {
      bounds: cleanBounds,
      layoutMode: 'empty',
      usedFallbackWeights: false,
      fallbackReasonCode: null,
      fallbackReasonZh: null,
      fallbackReasonEn: null,
      totalWeight: 0,
      nodes: [],
      excludedItemIds: [],
      maxAspectRatio: 1
    }
  }

  const positiveItems = items.filter((it) => isPositiveFinite(it.weight))

  if (positiveItems.length === 0) {
    const nodes = layoutEqualWeightGrid(items, cleanBounds, tilePadding)
    const maxAspectRatio = nodes.reduce(
      (max, n) => Math.max(max, computeAspectRatio(n.width, n.height)),
      1
    )
    return {
      bounds: cleanBounds,
      layoutMode: 'equal_weight_fallback',
      usedFallbackWeights: true,
      fallbackReasonCode: 'MISSING_AREA_WEIGHTS',
      fallbackReasonZh: '缺少真实市值/规模权重，已降级为等权重网格排布',
      fallbackReasonEn: 'Real market-cap/AUM area weights unavailable; rendered as equal-weight grid',
      totalWeight: 0,
      nodes,
      excludedItemIds: [],
      maxAspectRatio: roundCoord(maxAspectRatio)
    }
  }

  const minPositiveWeight = positiveItems.reduce(
    (min, it) => Math.min(min, it.weight as number),
    Number.POSITIVE_INFINITY
  )

  const entries: NormalizedEntry<TMeta>[] = []
  const excludedItemIds: string[] = []
  let usedAnyFloor = false

  for (const item of items) {
    if (isPositiveFinite(item.weight)) {
      entries.push({
        item,
        effectiveWeight: item.weight,
        originalWeight: item.weight,
        usedFallbackWeight: false
      })
    } else if (missingBehavior === 'equal_floor') {
      usedAnyFloor = true
      entries.push({
        item,
        effectiveWeight: minPositiveWeight,
        originalWeight: null,
        usedFallbackWeight: true
      })
    } else {
      excludedItemIds.push(item.id)
    }
  }

  const totalWeight = entries.reduce((acc, e) => acc + e.effectiveWeight, 0)
  const nodes = squarifyIntoBounds(entries, cleanBounds, totalWeight, tilePadding)
  const maxAspectRatio = nodes.reduce(
    (max, n) => Math.max(max, computeAspectRatio(n.width, n.height)),
    1
  )

  return {
    bounds: cleanBounds,
    layoutMode: 'squarified',
    usedFallbackWeights: usedAnyFloor,
    fallbackReasonCode: usedAnyFloor ? 'MISSING_AREA_WEIGHTS' : null,
    fallbackReasonZh: usedAnyFloor
      ? '部分标的缺少权重数据，已使用最小权重下限占位'
      : null,
    fallbackReasonEn: usedAnyFloor
      ? 'Some items lacked area weights and were sized using the minimum weight floor'
      : null,
    totalWeight,
    nodes,
    excludedItemIds,
    maxAspectRatio: roundCoord(maxAspectRatio)
  }
}

/**
 * Computes a 2-level hierarchical Grouped Squarified Treemap (e.g. Sector -> Stocks, or Market -> Holdings).
 * First squarifies group super-rectangles by aggregated group weight, reserves `groupHeaderHeight`,
 * then squarifies constituent tiles inside each group's inner bounds.
 */
export function computeGroupedSquarifiedTreemap<TMeta = unknown>(
  items: readonly TreemapInputItem<TMeta>[],
  bounds: TreemapBounds,
  options: GroupedSquarifiedTreemapOptions = {}
): GroupedSquarifiedTreemapResult<TMeta> {
  const tilePadding = Math.max(0, options.tilePadding ?? 1)
  const groupGap = Math.max(0, options.groupGap ?? 2)
  const groupHeaderHeight = Math.max(0, options.groupHeaderHeight ?? 20)
  const missingBehavior = options.missingWeightBehavior ?? 'exclude'

  const cleanBounds: TreemapBounds = {
    x: Number.isFinite(bounds.x) ? bounds.x : 0,
    y: Number.isFinite(bounds.y) ? bounds.y : 0,
    width: Number.isFinite(bounds.width) && bounds.width > 0 ? bounds.width : 0,
    height: Number.isFinite(bounds.height) && bounds.height > 0 ? bounds.height : 0
  }

  if (items.length === 0 || cleanBounds.width <= 0 || cleanBounds.height <= 0) {
    return {
      bounds: cleanBounds,
      layoutMode: 'empty',
      usedFallbackWeights: false,
      fallbackReasonCode: null,
      fallbackReasonZh: null,
      fallbackReasonEn: null,
      totalWeight: 0,
      groups: [],
      nodes: [],
      excludedItemIds: []
    }
  }

  const anyPositive = items.some((it) => isPositiveFinite(it.weight))
  const excludedItemIds: string[] = []

  const byGroup = new Map<
    string,
    { groupId: string; groupLabel: string; items: TreemapInputItem<TMeta>[]; weightSum: number }
  >()

  for (const it of items) {
    if (anyPositive && !isPositiveFinite(it.weight) && missingBehavior === 'exclude') {
      excludedItemIds.push(it.id)
      continue
    }
    const gid = it.groupId?.trim() || 'ungrouped'
    const gLabel = it.groupLabel?.trim() || gid
    let bucket = byGroup.get(gid)
    if (!bucket) {
      bucket = { groupId: gid, groupLabel: gLabel, items: [], weightSum: 0 }
      byGroup.set(gid, bucket)
    }
    bucket.items.push(it)
    if (isPositiveFinite(it.weight)) {
      bucket.weightSum += it.weight
    }
  }

  const groupBuckets = Array.from(byGroup.values())
  const groupInputs: TreemapInputItem<{ bucket: (typeof groupBuckets)[number] }>[] = groupBuckets.map(
    (bucket) => ({
      id: bucket.groupId,
      label: bucket.groupLabel,
      weight: anyPositive ? (bucket.weightSum > 0 ? bucket.weightSum : bucket.items.length) : bucket.items.length,
      meta: { bucket }
    })
  )

  const outerLayout = computeSquarifiedTreemap(groupInputs, cleanBounds, {
    tilePadding: groupGap / 2,
    missingWeightBehavior: 'equal_floor'
  })

  const groups: TreemapGroupContainer<TMeta>[] = []
  const allNodes: TreemapRectNode<TMeta>[] = []

  for (const gNode of outerLayout.nodes) {
    const bucket = gNode.meta!.bucket
    const effectiveHeader = gNode.height > groupHeaderHeight + 12 ? groupHeaderHeight : 0
    const innerBounds: TreemapBounds = {
      x: gNode.x,
      y: roundCoord(gNode.y + effectiveHeader),
      width: gNode.width,
      height: roundCoord(Math.max(0, gNode.height - effectiveHeader))
    }

    const innerLayout = computeSquarifiedTreemap(bucket.items, innerBounds, {
      tilePadding,
      missingWeightBehavior: missingBehavior
    })

    groups.push({
      groupId: bucket.groupId,
      groupLabel: bucket.groupLabel,
      x: gNode.x,
      y: gNode.y,
      width: gNode.width,
      height: gNode.height,
      totalWeight: bucket.weightSum,
      shareBps: gNode.shareBps,
      usedFallbackWeight: !anyPositive || innerLayout.usedFallbackWeights,
      nodes: innerLayout.nodes
    })
    allNodes.push(...innerLayout.nodes)
  }

  const totalWeight = groupBuckets.reduce((acc, b) => acc + b.weightSum, 0)

  return {
    bounds: cleanBounds,
    layoutMode: anyPositive ? 'squarified' : 'equal_weight_fallback',
    usedFallbackWeights: !anyPositive || groups.some((g) => g.usedFallbackWeight),
    fallbackReasonCode: !anyPositive ? 'MISSING_AREA_WEIGHTS' : null,
    fallbackReasonZh: !anyPositive
      ? '缺少真实市值/规模权重，各分组与标的均按等权重排布'
      : null,
    fallbackReasonEn: !anyPositive
      ? 'Real market-cap/AUM area weights unavailable; groups and tiles rendered with equal weights'
      : null,
    totalWeight,
    groups,
    nodes: allNodes,
    excludedItemIds
  }
}
