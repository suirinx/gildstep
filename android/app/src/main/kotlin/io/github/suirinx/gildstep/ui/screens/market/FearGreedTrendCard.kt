package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.market.FearGreedTrendResult
import io.github.suirinx.gildstep.ui.components.FearGreedGaugeCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

/**
 * Batch 4: **`美股市场情绪` (`当前 | 趋势`)** Card.
 *
 * Switches smoothly between CNN Fear & Greed Arc Gauge (`当前`) and the real **1-Year Continuous
 * Compose Canvas Trend Line Chart** (`趋势`, 0–100 with 5 shaded sentiment zones — zero `+/-` offset fabrication!).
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

    Column(modifier = modifier.fillMaxWidth().testTag("card_fear_greed_with_trend"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (isZh) "美股市场情绪（CNN 恐惧与贪婪）" else "US Market Sentiment (Fear & Greed)",
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                modifier = Modifier.weight(1f),
            )
            SegmentedPillBar(
                items = listOf("current", "trend"),
                selectedItem = mode,
                onSelect = { next ->
                    mode = next
                    if (next == "trend" && trendResult == null) {
                        onRequestLoadTrend()
                    }
                },
                labelProvider = { m ->
                    if (m == "current") (if (isZh) "当前" else "Current") else (if (isZh) "1年趋势" else "1Y Trend")
                },
            )
        }

        if (mode == "current") {
            if (currentSnapshot != null) {
                FearGreedGaugeCard(snapshot = currentSnapshot, isZh = isZh)
            } else {
                SectionCard {
                    Text(
                        text = if (isZh) "正在等待 CNN 市场情绪指数刷新..." else "Awaiting CNN Fear & Greed index...",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                }
            }
        } else {
            SectionCard(
                title = if (isZh) "近一年连续情绪曲线（0–100 五区间）" else "1-Year Continuous Trend (0–100)",
                subtitle = trendResult?.points?.let { pts ->
                    if (pts.isNotEmpty()) "${pts.first().dateIso} ~ ${pts.last().dateIso} · ${pts.size} pts" else null
                },
            ) {
                if (isLoadingTrend) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                } else if (trendResult == null || trendResult.dataQuality == DataQuality.UNAVAILABLE || trendResult.points.size < 2) {
                    Text(
                        text = if (isZh) {
                            trendResult?.errorZh ?: "暂未获取到 CNN 1年期连续情绪序列（不以伪造插值替代）。"
                        } else {
                            trendResult?.errorEn ?: "1Y historical Fear & Greed series unavailable (no synthetic fallback)."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                } else {
                    val pts = trendResult.points
                    val latest = pts.last()
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = "${latest.dateIso} · ${latest.rating.ifBlank { if (isZh) "最新读数" else "Latest" }}",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        Text(
                            text = "${latest.score} / 100",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                            color = colors.accent,
                        )
                    }
                    if (!hideTrendCharts) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Canvas(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(150.dp)
                                .testTag("canvas_fear_greed_1y_trend"),
                        ) {
                            // 5 shaded horizontal zones: 0-25 Extreme Fear, 25-45 Fear, 45-55 Neutral, 55-75 Greed, 75-100 Extreme Greed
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
                                val y = size.height * (1f - (p.score.toFloat() / 100f).coerceIn(0f, 1f))
                                if (idx == 0) path.moveTo(x, y) else path.lineTo(x, y)
                            }
                            drawPath(path, color = colors.accent, style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round))
                        }
                    }
                }
            }
        }
    }
}
