package io.github.suirinx.gildstep.domain.analytics

import kotlin.math.max
import kotlin.math.min

/**
 * Pure deterministic Bruls-Huizinga-van Wijk **Squarified Treemap** layout engine (Round 5 Batch 4, Pro P10).
 *
 * Computes normalized `[0f..1f]` bounding boxes sized strictly by real `marketCap` / ETF `AUM` / holding value,
 * with explicit `usedEqualWeightFallback = true` whenever positive area weights are unavailable.
 */
object SquarifiedTreemapLayout {

    data class TreemapInputItem(
        val id: String,
        val label: String,
        val groupKey: String,
        val areaWeight: Double?, // marketCap / AUM / holding market value (null/<=0 triggers fallback check)
        val changeBps: Int?,
        val subLabel: String? = null,
    )

    data class TreemapRect(
        val item: TreemapInputItem,
        val x: Float,
        val y: Float,
        val width: Float,
        val height: Float,
    )

    data class TreemapGroupRect(
        val groupKey: String,
        val x: Float,
        val y: Float,
        val width: Float,
        val height: Float,
        val children: List<TreemapRect>,
    )

    data class TreemapResult(
        val rects: List<TreemapRect>,
        val groups: List<TreemapGroupRect>,
        val usedEqualWeightFallback: Boolean,
        val weightedCoverageCount: Int,
        val totalCount: Int,
    )

    fun computeFlat(
        items: List<TreemapInputItem>,
        width: Float = 1f,
        height: Float = 1f,
    ): TreemapResult {
        if (items.isEmpty() || width <= 0f || height <= 0f) {
            return TreemapResult(emptyList(), emptyList(), usedEqualWeightFallback = false, 0, 0)
        }
        val weightedCount = items.count { (it.areaWeight ?: 0.0) > 0.0 }
        val useFallback = weightedCount == 0
        val positiveWeights = items.map { item ->
            val w = if (useFallback) {
                1.0
            } else {
                val raw = item.areaWeight ?: 0.0
                if (raw > 0.0) raw else 1.0
            }
            item to w
        }.sortedByDescending { it.second }

        val rects = squarifyRects(
            weighted = positiveWeights,
            x = 0f,
            y = 0f,
            w = width,
            h = height,
        )
        return TreemapResult(
            rects = rects,
            groups = emptyList(),
            usedEqualWeightFallback = useFallback,
            weightedCoverageCount = weightedCount,
            totalCount = items.size,
        )
    }

    fun computeGrouped(
        items: List<TreemapInputItem>,
        width: Float = 1f,
        height: Float = 1f,
        headerFraction: Float = 0.08f,
    ): TreemapResult {
        if (items.isEmpty() || width <= 0f || height <= 0f) {
            return TreemapResult(emptyList(), emptyList(), usedEqualWeightFallback = false, 0, 0)
        }
        val weightedCount = items.count { (it.areaWeight ?: 0.0) > 0.0 }
        val useFallback = weightedCount == 0
        val byGroup = items.groupBy { it.groupKey.ifBlank { "OTHER" } }

        val groupInputs = byGroup.entries.map { (gKey, list) ->
            val gSum = if (useFallback) {
                list.size.toDouble()
            } else {
                list.sumOf { (it.areaWeight ?: 0.0).coerceAtLeast(1.0) }
            }
            TreemapInputItem(
                id = gKey,
                label = gKey,
                groupKey = gKey,
                areaWeight = gSum,
                changeBps = null,
            ) to gSum
        }.sortedByDescending { it.second }

        val groupBoxes = squarifyRects(groupInputs, 0f, 0f, width, height)
        val allChildren = mutableListOf<TreemapRect>()
        val groups = groupBoxes.map { gb ->
            val members = byGroup[gb.item.id].orEmpty()
            val headerH = (gb.height * headerFraction).coerceIn(0f, gb.height * 0.22f)
            val innerY = gb.y + headerH
            val innerH = (gb.height - headerH).coerceAtLeast(0.001f)
            val childWeighted = members.map { m ->
                m to if (useFallback) 1.0 else (m.areaWeight ?: 0.0).coerceAtLeast(1.0)
            }.sortedByDescending { it.second }
            val childRects = squarifyRects(childWeighted, gb.x, innerY, gb.width, innerH)
            allChildren += childRects
            TreemapGroupRect(
                groupKey = gb.item.id,
                x = gb.x,
                y = gb.y,
                width = gb.width,
                height = gb.height,
                children = childRects,
            )
        }
        return TreemapResult(
            rects = allChildren,
            groups = groups,
            usedEqualWeightFallback = useFallback,
            weightedCoverageCount = weightedCount,
            totalCount = items.size,
        )
    }

    private fun squarifyRects(
        weighted: List<Pair<TreemapInputItem, Double>>,
        x: Float,
        y: Float,
        w: Float,
        h: Float,
    ): List<TreemapRect> {
        if (weighted.isEmpty() || w <= 0f || h <= 0f) return emptyList()
        val totalWeight = weighted.sumOf { it.second }.coerceAtLeast(1e-9)
        val totalArea = w.toDouble() * h.toDouble()
        val scaled = weighted.map { (item, wt) -> item to (wt / totalWeight) * totalArea }

        val result = mutableListOf<TreemapRect>()
        var rx = x.toDouble()
        var ry = y.toDouble()
        var rw = w.toDouble()
        var rh = h.toDouble()
        var idx = 0

        while (idx < scaled.size) {
            val row = mutableListOf<Pair<TreemapInputItem, Double>>()
            val shortSide = min(rw, rh).coerceAtLeast(1e-6)
            row += scaled[idx]
            idx += 1

            while (idx < scaled.size) {
                val curWorst = worstAspectRatio(row, shortSide)
                val nextRow = row + scaled[idx]
                val nextWorst = worstAspectRatio(nextRow, shortSide)
                if (nextWorst <= curWorst) {
                    row += scaled[idx]
                    idx += 1
                } else {
                    break
                }
            }

            val rowArea = row.sumOf { it.second }
            val horizontalStrip = rw >= rh
            if (horizontalStrip) {
                val stripW = if (rh > 0.0) (rowArea / rh).coerceAtMost(rw) else rw
                var cursorY = ry
                for ((item, area) in row) {
                    val itemH = if (stripW > 0.0) (area / stripW).coerceAtMost(ry + rh - cursorY) else 0.0
                    result += TreemapRect(
                        item = item,
                        x = rx.toFloat(),
                        y = cursorY.toFloat(),
                        width = stripW.toFloat().coerceAtLeast(0f),
                        height = itemH.toFloat().coerceAtLeast(0f),
                    )
                    cursorY += itemH
                }
                rx += stripW
                rw = (rw - stripW).coerceAtLeast(0.0)
            } else {
                val stripH = if (rw > 0.0) (rowArea / rw).coerceAtMost(rh) else rh
                var cursorX = rx
                for ((item, area) in row) {
                    val itemW = if (stripH > 0.0) (area / stripH).coerceAtMost(rx + rw - cursorX) else 0.0
                    result += TreemapRect(
                        item = item,
                        x = cursorX.toFloat(),
                        y = ry.toFloat(),
                        width = itemW.toFloat().coerceAtLeast(0f),
                        height = stripH.toFloat().coerceAtLeast(0f),
                    )
                    cursorX += itemW
                }
                ry += stripH
                rh = (rh - stripH).coerceAtLeast(0.0)
            }
        }
        return result
    }

    private fun worstAspectRatio(
        row: List<Pair<TreemapInputItem, Double>>,
        shortSide: Double,
    ): Double {
        if (row.isEmpty()) return Double.POSITIVE_INFINITY
        val sum = row.sumOf { it.second }.coerceAtLeast(1e-9)
        val s2 = shortSide * shortSide
        var maxR = 0.0
        for ((_, area) in row) {
            val a = area.coerceAtLeast(1e-9)
            val r1 = (s2 * a) / (sum * sum)
            val r2 = (sum * sum) / (s2 * a)
            maxR = max(maxR, max(r1, r2))
        }
        return maxR
    }
}
