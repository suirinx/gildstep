package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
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
import io.github.suirinx.gildstep.market.SentimentCurvePoint
import io.github.suirinx.gildstep.market.UsSentimentDimensionId
import io.github.suirinx.gildstep.market.UsSentimentDimensionSnapshot
import io.github.suirinx.gildstep.ui.components.FearGreedGaugeCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Round 7 Wave 1: **8-Dimension US Market Sentiment Cockpit (`美股市场情绪`)**.
 *
 * Horizontally scrollable 8-pill selector:
 * 1. `CNN 恐贪` (Current + 7 sub-factors + 1Y curve)
 * 2. `VIX 恐慌` (`^VIX`)
 * 3. `VIX期限结构` (`^VIX / ^VIX3M`, highlights Backwardation `> 1.0` warning!)
 * 4. `SKEW 尾部风险` (`^SKEW`)
 * 5. `信用偏好 HYG/TLT` (`HYG / TLT`)
 * 6. `10Y 美债` (`^TNX`)
 * 7. `标普200日偏离` (`^GSPC` vs 200D SMA)
 * 8. `加密恐贪` (`alternative.me`)
 *
 * Each tab shares the unified `当前 | 近一年走势` switcher with interactive touch/horizontal-drag crosshair
 * and graceful per-card degradation if any 1 source fails.
 */
@Composable
fun FearGreedWithTrendCard(
    currentSnapshot: FearGreedSnapshot?,
    trendResult: FearGreedTrendResult?,
    isLoadingTrend: Boolean,
    hideTrendCharts: Boolean,
    onRequestLoadTrend: () -> Unit,
    modifier: Modifier = Modifier,
    sentimentCockpit: Map<UsSentimentDimensionId, UsSentimentDimensionSnapshot> = emptyMap(),
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var selectedDim by rememberSaveable { mutableStateOf(UsSentimentDimensionId.CNN_FEAR_GREED) }
    var mode by rememberSaveable { mutableStateOf("current") } // "current" | "trend"

    val cnnSnapshot = sentimentCockpit[UsSentimentDimensionId.CNN_FEAR_GREED]?.cnnSnapshot
        ?: trendResult?.currentSnapshot
        ?: currentSnapshot
    val activeDimSnap = sentimentCockpit[selectedDim]

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("card_fear_greed_with_trend"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Row 1: Title + Refresh action
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (isZh) "美股市场情绪 · 8 维监测台" else "US Market Sentiment Cockpit (8D)",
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

        // Row 2: Horizontally scrollable 8-Dimension pill selector
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .testTag("pills_sentiment_8d"),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            UsSentimentDimensionId.entries.forEach { dim ->
                val isSelected = dim == selectedDim
                val dimSnap = sentimentCockpit[dim]
                val hasWarn = dimSnap?.isBackwardationWarning == true
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = when {
                        isSelected -> colors.accentSoft
                        hasWarn -> colors.statusDangerSoft
                        else -> colors.elevated
                    },
                    border = BorderStroke(
                        1.dp,
                        when {
                            isSelected -> colors.accentBorder
                            hasWarn -> colors.statusDanger.copy(alpha = 0.55f)
                            else -> colors.border
                        },
                    ),
                    modifier = Modifier
                        .heightIn(min = 36.dp)
                        .testTag("sentiment_tab_${dim.key}")
                        .clickable {
                            selectedDim = dim
                            if (sentimentCockpit.isEmpty() && !isLoadingTrend) {
                                onRequestLoadTrend()
                            }
                        },
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = if (isZh) dim.labelZh else dim.labelEn,
                            style = MaterialTheme.typography.labelMedium.copy(
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                            ),
                            color = when {
                                isSelected -> colors.accent
                                hasWarn -> colors.statusDanger
                                else -> colors.inkSecondary
                            },
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        // Row 3: Full-width Current / 1Y Trend switcher
        SegmentedPillBar(
            items = listOf("current", "trend"),
            selectedItem = mode,
            onSelect = { next ->
                mode = next
                if (next == "trend" && sentimentCockpit.isEmpty() && (trendResult == null || trendResult.dataQuality == DataQuality.UNAVAILABLE)) {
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
            if (selectedDim == UsSentimentDimensionId.CNN_FEAR_GREED) {
                if (isLoadingTrend && cnnSnapshot == null) {
                    SectionCard {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                    }
                } else if (cnnSnapshot != null) {
                    FearGreedGaugeCard(snapshot = cnnSnapshot, isZh = isZh)
                } else {
                    SentimentUnavailableCard(
                        message = if (isZh) {
                            activeDimSnap?.errorZh ?: trendResult?.errorZh ?: "暂未获取市场情绪指数，点击重试。"
                        } else {
                            activeDimSnap?.errorEn ?: trendResult?.errorEn ?: "Market sentiment unavailable. Tap to retry."
                        },
                        isZh = isZh,
                        onRetry = onRequestLoadTrend,
                    )
                }
            } else {
                if (isLoadingTrend && activeDimSnap == null) {
                    SectionCard {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                    }
                } else if (activeDimSnap != null && activeDimSnap.dataQuality == DataQuality.CONFIRMED && activeDimSnap.currentValue != null) {
                    SentimentDimensionCurrentCard(snap = activeDimSnap, isZh = isZh)
                } else {
                    SentimentUnavailableCard(
                        message = if (isZh) {
                            activeDimSnap?.errorZh ?: "该情绪指标暂不可用，其他维度仍可正常切换查看。"
                        } else {
                            activeDimSnap?.errorEn ?: "Indicator unavailable; other dimensions remain accessible."
                        },
                        isZh = isZh,
                        onRetry = onRequestLoadTrend,
                    )
                }
            }
        } else {
            val curvePoints: List<SentimentCurvePoint> = when {
                activeDimSnap != null && activeDimSnap.points.size >= 2 -> activeDimSnap.points
                selectedDim == UsSentimentDimensionId.CNN_FEAR_GREED && trendResult != null ->
                    trendResult.points.map { SentimentCurvePoint(it.dateIso, it.scoreExact, it.rating) }
                else -> emptyList()
            }
            SectionCard {
                if (isLoadingTrend && curvePoints.size < 2) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                } else if (curvePoints.size < 2) {
                    Text(
                        text = if (isZh) {
                            activeDimSnap?.errorZh ?: trendResult?.errorZh ?: "暂未获取近一年情绪曲线，点击重试。"
                        } else {
                            activeDimSnap?.errorEn ?: trendResult?.errorEn ?: "1-year sentiment trend unavailable. Tap to retry."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(onClick = onRequestLoadTrend) {
                        Text(if (isZh) "重试" else "Retry")
                    }
                } else {
                    Sentiment1YInteractiveCurve(
                        dimId = selectedDim,
                        unitLabel = activeDimSnap?.unitLabel ?: if (selectedDim == UsSentimentDimensionId.CNN_FEAR_GREED) "/100" else "",
                        points = curvePoints,
                        hideTrendCharts = hideTrendCharts,
                        isZh = isZh,
                    )
                }
            }
        }
    }
}

@Composable
private fun SentimentUnavailableCard(
    message: String,
    isZh: Boolean,
    onRetry: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard {
        Text(
            text = message,
            style = MaterialTheme.typography.bodySmall,
            color = colors.inkMuted,
        )
        Spacer(modifier = Modifier.height(8.dp))
        OutlinedButton(onClick = onRetry) {
            Text(if (isZh) "重试" else "Retry")
        }
    }
}

@Composable
private fun SentimentDimensionCurrentCard(
    snap: UsSentimentDimensionSnapshot,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    val toneColor = when (snap.tone) {
        "positive" -> colors.statusOk
        "warn" -> colors.statusWarn
        "danger" -> colors.statusDanger
        else -> colors.accent
    }
    val toneSoft = when (snap.tone) {
        "positive" -> colors.statusOkSoft
        "warn" -> colors.statusWarnSoft
        "danger" -> colors.statusDangerSoft
        else -> colors.accentSoft
    }

    SectionCard(
        borderColor = if (snap.isBackwardationWarning) colors.statusDanger else colors.border,
    ) {
        if (snap.isBackwardationWarning) {
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = colors.statusDangerSoft,
                border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.55f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = if (isZh) {
                        "波动率期限倒挂预警：VIX / VIX3M > 1.00，短端恐慌显著高于 3 个月预期。"
                    } else {
                        "Backwardation Warning: VIX / VIX3M > 1.00 indicates acute near-term stress."
                    },
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.statusDanger,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = formatDimensionValue(snap.id, snap.currentValue ?: 0.0, snap.unitLabel),
                    style = GildstepType.heroAmount.copy(fontWeight = FontWeight.Bold),
                    color = colors.inkPrimary,
                )
                Text(
                    text = if (isZh) snap.sourceLabelZh else snap.sourceLabelEn,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
            }
            StatusPill(
                text = if (isZh) snap.statusZh else snap.statusEn,
                color = toneColor,
                backgroundColor = toneSoft,
            )
        }

        Spacer(modifier = Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = snap.percentile1Y?.let { p ->
                    if (isZh) "近一年分位：$p%" else "1Y Percentile: $p%"
                } ?: if (isZh) "近一年分位：—" else "1Y Percentile: —",
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
            )
            snap.prevValue?.let { prev ->
                Text(
                    text = if (isZh) {
                        "上日 ${formatDimensionValue(snap.id, prev, snap.unitLabel)}"
                    } else {
                        "Prev ${formatDimensionValue(snap.id, prev, snap.unitLabel)}"
                    },
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
            }
        }
        snap.percentile1Y?.let { p ->
            Spacer(modifier = Modifier.height(6.dp))
            LinearProgressIndicator(
                progress = { (p / 100f).coerceIn(0f, 1f) },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp),
                color = toneColor,
                trackColor = colors.elevated,
            )
        }
    }
}

@Composable
private fun Sentiment1YInteractiveCurve(
    dimId: UsSentimentDimensionId,
    unitLabel: String,
    points: List<SentimentCurvePoint>,
    hideTrendCharts: Boolean,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    var selectedIdx by remember(dimId, points.size) { mutableStateOf<Int?>(null) }
    val activeIdx = (selectedIdx ?: points.lastIndex).coerceIn(0, points.lastIndex)
    val activePt = points[activeIdx]
    val prevPt = points.getOrNull(activeIdx - 1)
    val delta = prevPt?.let { activePt.value - it.value }
    val deltaArrow = when {
        delta == null -> ""
        delta > 0.0005 -> if (isZh) " · 较上日 ↑" else " · vs prev ↑"
        delta < -0.0005 -> if (isZh) " · 较上日 ↓" else " · vs prev ↓"
        else -> ""
    }

    val isScore0To100 = dimId == UsSentimentDimensionId.CNN_FEAR_GREED || dimId == UsSentimentDimensionId.CRYPTO_FNG
    val subtitleText = if (isScore0To100) {
        val zone = FearGreedZone.fromScore(activePt.value.roundToInt())
        "${if (isZh) zone.labelZh else zone.labelEn}$deltaArrow"
    } else {
        "${if (isZh) dimId.labelZh else dimId.labelEn}$deltaArrow"
    }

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
                text = subtitleText,
                style = MaterialTheme.typography.labelMedium,
                color = colors.inkPrimary,
            )
        }
        Text(
            text = formatDimensionValue(dimId, activePt.value, unitLabel),
            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
            color = colors.accent,
        )
    }

    if (!hideTrendCharts) {
        Spacer(modifier = Modifier.height(8.dp))
        val dash = remember { PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f) }
        val minVal = remember(dimId, points) {
            if (isScore0To100) 0.0 else (points.minOf { it.value } - (points.maxOf { it.value } - points.minOf { it.value }).coerceAtLeast(0.05) * 0.08)
        }
        val maxVal = remember(dimId, points) {
            if (isScore0To100) 100.0 else (points.maxOf { it.value } + (points.maxOf { it.value } - points.minOf { it.value }).coerceAtLeast(0.05) * 0.08)
        }
        val span = (maxVal - minVal).coerceAtLeast(1e-6)

        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(164.dp)
                .pointerInput(dimId, points.size) {
                    detectTapGestures { offset ->
                        if (size.width <= 0 || points.size < 2) return@detectTapGestures
                        val frac = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                        selectedIdx = (frac * (points.size - 1)).roundToInt().coerceIn(0, points.lastIndex)
                    }
                }
                .pointerInput(dimId, points.size) {
                    detectHorizontalDragGestures(
                        onHorizontalDrag = { change, _ ->
                            if (size.width <= 0 || points.size < 2) return@detectHorizontalDragGestures
                            val frac = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                            selectedIdx = (frac * (points.size - 1)).roundToInt().coerceIn(0, points.lastIndex)
                        },
                    )
                }
                .testTag("canvas_fear_greed_1y_trend"),
        ) {
            fun yFor(v: Double): Float {
                val norm = ((v - minVal) / span).toFloat().coerceIn(0f, 1f)
                return size.height * (1f - norm)
            }

            if (isScore0To100) {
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
            } else {
                // Subtle guide lines & threshold reference (1.0 for VIX Term, 0.0 for SPX 200D deviation)
                val refThreshold: Double? = when (dimId) {
                    UsSentimentDimensionId.VIX_TERM -> 1.0
                    UsSentimentDimensionId.SPX_MA200 -> 0.0
                    UsSentimentDimensionId.VIX -> 20.0
                    else -> null
                }
                if (refThreshold != null && refThreshold in minVal..maxVal) {
                    val ry = yFor(refThreshold)
                    val refCol: Color = if (dimId == UsSentimentDimensionId.VIX_TERM) colors.statusDanger else colors.statusWarn
                    drawLine(
                        color = refCol.copy(alpha = 0.65f),
                        start = Offset(0f, ry),
                        end = Offset(size.width, ry),
                        strokeWidth = 1.2.dp.toPx(),
                        pathEffect = dash,
                    )
                }
            }

            val path = Path()
            points.forEachIndexed { idx, p ->
                val x = (idx.toFloat() / (points.size - 1).toFloat()) * size.width
                val y = yFor(p.value)
                if (idx == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            drawPath(path, color = colors.accent, style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round))

            val cx = (activeIdx.toFloat() / (points.size - 1).toFloat()) * size.width
            val cy = yFor(activePt.value)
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
            Text(points.first().dateIso, style = GildstepType.tabularLabel, color = colors.inkMuted)
            Text(
                text = if (isZh) "按住左右滑动查看历史读数" else "Press or drag horizontally to inspect",
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
            )
            Text(points.last().dateIso, style = GildstepType.tabularLabel, color = colors.inkMuted)
        }
    }
}

private fun formatDimensionValue(dimId: UsSentimentDimensionId, value: Double, unitLabel: String): String = when (dimId) {
    UsSentimentDimensionId.CNN_FEAR_GREED, UsSentimentDimensionId.CRYPTO_FNG ->
        String.format(Locale.US, "%.1f / 100", value)
    UsSentimentDimensionId.VIX_TERM, UsSentimentDimensionId.CREDIT_RISK ->
        String.format(Locale.US, "%.3f%s", value, unitLabel)
    UsSentimentDimensionId.SPX_MA200 ->
        String.format(Locale.US, "%+.2f%%", value)
    UsSentimentDimensionId.US10Y ->
        String.format(Locale.US, "%.2f%%", value)
    else ->
        String.format(Locale.US, "%.2f%s", value, unitLabel)
}
