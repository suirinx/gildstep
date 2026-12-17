package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FearGreedZone
import io.github.suirinx.gildstep.market.FearGreedTrendResult
import io.github.suirinx.gildstep.ui.components.FearGreedGaugeCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Round 6 Batch 3 & 4: **`美股市场情绪` (`当前 | 近一年走势`)** Card.
 *
 * - Stacked 2-row header (Title + Refresh on Row 1, full-width SegmentedPillBar on Row 2 — ZERO 1-char squeeze!).
 * - Unified CNN current + 1-year history data source; never caches failed states that block retry.
 * - Interactive touch-press & horizontal-drag crosshair + highlight dot + live top readout
 *   (`YYYY-MM-DD · score / 100 · rating`) without hijacking parent `LazyColumn` vertical scroll!
 */
@Composable
fun FearGreedWithTrendCard(
    currentSnapshot: FearGreedSnapshot?,
    trendResult: FearGreedTrendResult?,
    isLoadingTrend: Boolean,
    hideTrendCharts: Boolean,
    onRequestLoadTrend: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var mode by rememberSaveable { mutableStateOf("current") } // "current" | "trend"
    val effectiveCurrent = trendResult?.currentSnapshot ?: currentSnapshot

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("card_fear_greed_with_trend"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Row 1: Title + Refresh action (never competes with SegmentedPillBar!)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (isZh) "美股市场情绪" else "US Market Sentiment",
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                modifier = Modifier.weight(1f),
            )
            IconButton(
                onClick = onRequestLoadTrend,
                enabled = !isLoadingTrend,
                modifier = Modifier.size(40.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Refresh,
                    contentDescription = if (isZh) "刷新市场情绪" else "Refresh sentiment",
                    tint = colors.accent,
                )
            }
        }

        // Row 2: Full-width segmented switcher
        SegmentedPillBar(
            items = listOf("current", "trend"),
            selectedItem = mode,
            onSelect = { next ->
                mode = next
                if (next == "trend" && (trendResult == null || trendResult.dataQuality == DataQuality.UNAVAILABLE)) {
                    onRequestLoadTrend()
                }
            },
            labelProvider = { m ->
                if (m == "current") {
                    if (isZh) "当前" else "Current"
                } else {
                    if (isZh) "近一年走势" else "1Y Trend"
                }
            },
        )

        if (mode == "current") {
            if (isLoadingTrend && effectiveCurrent == null) {
                SectionCard {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                }
            } else if (effectiveCurrent != null) {
                FearGreedGaugeCard(snapshot = effectiveCurrent, isZh = isZh)
            } else {
                SectionCard {
                    Text(
                        text = if (isZh) {
                            trendResult?.errorZh ?: "暂未获取市场情绪指数，点击重试。"
                        } else {
                            trendResult?.errorEn ?: "Market sentiment unavailable. Tap to retry."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(onClick = onRequestLoadTrend) {
                        Text(if (isZh) "重试" else "Retry")
                    }
                }
            }
        } else {
            SectionCard {
                if (isLoadingTrend) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                } else if (trendResult == null || trendResult.dataQuality == DataQuality.UNAVAILABLE || trendResult.points.size < 2) {
                    Text(
                        text = if (isZh) {
                            trendResult?.errorZh ?: "暂未获取近一年情绪曲线，点击重试。"
                        } else {
                            trendResult?.errorEn ?: "1-year sentiment trend unavailable. Tap to retry."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(onClick = onRequestLoadTrend) {
                        Text(if (isZh) "重试" else "Retry")
                    }
                } else {
                    val pts = trendResult.points
                    var selectedIdx by remember(pts.size) { mutableStateOf<Int?>(null) }
                    val activeIdx = (selectedIdx ?: pts.lastIndex).coerceIn(0, pts.lastIndex)
                    val activePt = pts[activeIdx]
                    val prevPt = pts.getOrNull(activeIdx - 1)
                    val activeZone = FearGreedZone.fromScore(activePt.score)
                    val deltaExact = prevPt?.let { activePt.scoreExact - it.scoreExact }
                    val deltaArrow = when {
                        deltaExact == null -> ""
                        deltaExact > 0.05 -> if (isZh) " · 较上日 ↑" else " · vs prev ↑"
                        deltaExact < -0.05 -> if (isZh) " · 较上日 ↓" else " · vs prev ↓"
                        else -> ""
                    }

                    // Interactive top live readout (updates smoothly on touch/drag!)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = activePt.dateIso,
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                            Text(
                                text = "${if (isZh) activeZone.labelZh else activeZone.labelEn}$deltaArrow",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkPrimary,
                            )
                        }
                        Text(
                            text = String.format(Locale.US, "%.1f / 100", activePt.scoreExact),
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                            color = colors.accent,
                        )
                    }

                    if (!hideTrendCharts) {
                        Spacer(modifier = Modifier.height(8.dp))
                        val dash = remember { PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f) }
                        Canvas(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(164.dp)
                                .pointerInput(pts.size) {
                                    detectTapGestures { offset ->
                                        if (size.width <= 0 || pts.size < 2) return@detectTapGestures
                                        val frac = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                                        selectedIdx = (frac * (pts.size - 1)).roundToInt().coerceIn(0, pts.lastIndex)
                                    }
                                }
                                .pointerInput(pts.size) {
                                    // Horizontal drag only: vertical scrolls remain cleanly handled by parent LazyColumn!
                                    detectHorizontalDragGestures(
                                        onHorizontalDrag = { change, _ ->
                                            if (size.width <= 0 || pts.size < 2) return@detectHorizontalDragGestures
                                            val frac = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                                            selectedIdx = (frac * (pts.size - 1)).roundToInt().coerceIn(0, pts.lastIndex)
                                        },
                                    )
                                }
                                .testTag("canvas_fear_greed_1y_trend"),
                        ) {
                            // 5 shaded horizontal zones (0-25, 25-45, 45-55, 55-75, 75-100)
                            val zones = listOf(
                                Triple(0.00f, 0.25f, colors.statusDanger.copy(alpha = 0.14f)),
                                Triple(0.25f, 0.45f, colors.statusWarn.copy(alpha = 0.10f)),
                                Triple(0.45f, 0.55f, colors.elevated.copy(alpha = 0.40f)),
                                Triple(0.55f, 0.75f, colors.statusOk.copy(alpha = 0.10f)),
                                Triple(0.75f, 1.00f, colors.statusOk.copy(alpha = 0.18f)),
                            )
                            zones.forEach { (lo, hi, col) ->
                                val topY = size.height * (1f - hi)
                                val h = size.height * (hi - lo)
                                drawRect(color = col, topLeft = Offset(0f, topY), size = Size(size.width, h))
                            }

                            val path = Path()
                            pts.forEachIndexed { idx, p ->
                                val x = (idx.toFloat() / (pts.size - 1).toFloat()) * size.width
                                val y = size.height * (1f - (p.scoreExact.toFloat() / 100f).coerceIn(0f, 1f))
                                if (idx == 0) path.moveTo(x, y) else path.lineTo(x, y)
                            }
                            drawPath(path, color = colors.accent, style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round))

                            // Crosshair vertical line & highlight dot on active point
                            val cx = (activeIdx.toFloat() / (pts.size - 1).toFloat()) * size.width
                            val cy = size.height * (1f - (activePt.scoreExact.toFloat() / 100f).coerceIn(0f, 1f))
                            drawLine(
                                color = colors.accent.copy(alpha = 0.75f),
                                start = Offset(cx, 0f),
                                end = Offset(cx, size.height),
                                strokeWidth = 1.3.dp.toPx(),
                                pathEffect = dash,
                            )
                            drawCircle(color = colors.card, radius = 6.dp.toPx(), center = Offset(cx, cy))
                            drawCircle(color = colors.accent, radius = 3.8.dp.toPx(), center = Offset(cx, cy))
                        }
                        Spacer(modifier = Modifier.height(4.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(pts.first().dateIso, style = GildstepType.tabularLabel, color = colors.inkMuted)
                            Text(
                                text = if (isZh) "按住左右滑动查看历史读数" else "Press or drag horizontally to inspect",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                            )
                            Text(pts.last().dateIso, style = GildstepType.tabularLabel, color = colors.inkMuted)
                        }
                    }
                }
            }
        }
    }
}
