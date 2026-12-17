package io.github.suirinx.gildstep.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestResult
import io.github.suirinx.gildstep.domain.analytics.DcaCurvePoint
import io.github.suirinx.gildstep.domain.analytics.FearGreedSnapshot
import io.github.suirinx.gildstep.domain.analytics.FearGreedZone
import io.github.suirinx.gildstep.domain.analytics.HotConceptThemePerformance
import io.github.suirinx.gildstep.domain.analytics.MajorIndexSnapshot
import io.github.suirinx.gildstep.domain.analytics.MonthlyReturnsMatrix
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapSessionMode
import io.github.suirinx.gildstep.domain.analytics.UsIndexFutureQuote
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

// =============================================================================
// G1 — 6-Cell US Equity Indices + Index Futures Reference Strip
// =============================================================================

@Composable
fun UsIndicesAndFuturesReferenceCard(
    majorIndices: List<MajorIndexSnapshot>,
    futuresQuotes: List<UsIndexFutureQuote>,
    isZh: Boolean,
    onOpenIndexKline: (symbol: String, nameZh: String, nameEn: String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val usOrder = listOf("NDX", "SPX", "DJI")
    val usSpots = usOrder.mapNotNull { code -> majorIndices.firstOrNull { it.code.equals(code, ignoreCase = true) } }

    SectionCard(
        title = if (isZh) "美股三大指数与盘前期货参考" else "US Indices & Futures Reference",
        subtitle = if (isZh) {
            "期货仅作盘前与夜盘情绪参考，绝不替代现货持仓估值。"
        } else {
            "Index futures are sentiment reference only — never used for spot holding valuation."
        },
        modifier = Modifier.testTag("card_us_indices_futures_strip"),
    ) {
        if (usSpots.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                usSpots.forEach { idx ->
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { onOpenIndexKline(idx.code, idx.nameZh, idx.nameEn) },
                        shape = RoundedCornerShape(10.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.border),
                    ) {
                        Column(
                            modifier = Modifier.padding(8.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Text(
                                text = if (isZh) idx.nameZh else idx.nameEn,
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = if (idx.isLive && idx.priceScaled > 0L) formatScaled2dp(idx.priceScaled) else "—",
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                color = colors.inkPrimary,
                                maxLines = 1,
                            )
                            Text(
                                text = if (idx.isLive && idx.priceScaled > 0L) PrivacyFormatters.formatReturnBps(idx.changeBps) else "—",
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                color = if (idx.isLive && idx.priceScaled > 0L) colors.pnlColor(idx.changeBps) else colors.inkMuted,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }

        if (futuresQuotes.isNotEmpty()) {
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                futuresQuotes.forEach { fut ->
                    Surface(
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp),
                        color = colors.subtle,
                        border = BorderStroke(1.dp, colors.accentBorder.copy(alpha = 0.65f)),
                    ) {
                        Column(
                            modifier = Modifier.padding(8.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = fut.displayName(isZh),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Text(
                                text = if (fut.isLive && fut.priceScaled > 0L) formatScaled2dp(fut.priceScaled) else "—",
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                                maxLines = 1,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = if (fut.isLive && fut.priceScaled > 0L) PrivacyFormatters.formatReturnBps(fut.changeBps) else "—",
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                    color = if (fut.isLive && fut.priceScaled > 0L) colors.pnlColor(fut.changeBps) else colors.inkMuted,
                                    maxLines = 1,
                                )
                                Text(
                                    text = if (isZh) "期货参考" else "Fut Ref",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.accent,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

// =============================================================================
// G5 — Semicircle Canvas Fear & Greed Sentiment Gauge (0–100)
// =============================================================================

@Composable
fun FearGreedGaugeCard(
    snapshot: FearGreedSnapshot,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    var showFactors by rememberSaveable { mutableStateOf(false) }

    val zoneColor = when (snapshot.zone) {
        FearGreedZone.EXTREME_FEAR -> colors.statusDanger
        FearGreedZone.FEAR -> colors.statusWarn
        FearGreedZone.NEUTRAL -> colors.inkSecondary
        FearGreedZone.GREED -> colors.sageAccent
        FearGreedZone.EXTREME_GREED -> colors.statusOk
    }

    SectionCard(
        title = if (isZh) "市场恐慌与贪婪情绪指数" else "Market Fear & Greed Index",
        subtitle = snapshot.displaySource(isZh),
        borderColor = colors.accentBorder,
        modifier = Modifier.testTag("card_fear_greed_gauge"),
    ) {
        if (!snapshot.isAvailable || snapshot.dataQuality == DataQuality.UNAVAILABLE) {
            Text(
                text = snapshot.credibility?.displayUnavailableReason(isZh)
                    ?: if (isZh) "当前离线或未能获取实时情绪指标，请联网刷新后查看。" else "Live sentiment data unavailable. Connect and refresh to load.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
            return@SectionCard
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(144.dp),
            contentAlignment = Alignment.BottomCenter,
        ) {
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(136.dp)
                    .padding(horizontal = 18.dp),
            ) {
                val strokeW = 20f
                val diameter = minOf(size.width - strokeW, (size.height - strokeW) * 2f)
                val topLeft = Offset((size.width - diameter) / 2f, size.height - diameter / 2f - 8f)
                val arcSize = Size(diameter, diameter)

                // 5-segment sentiment arc (180 deg -> 360 deg)
                val segColors = listOf(
                    Color(0xFFD95B5B), // Extreme Fear (0..25)
                    Color(0xFFE09F5A), // Fear (25..45)
                    Color(0xFF9EA6A8), // Neutral (45..55)
                    Color(0xFF75B89A), // Greed (55..75)
                    Color(0xFF3FA374), // Extreme Greed (75..100)
                )
                val sweeps = listOf(45f, 36f, 18f, 36f, 45f)
                var startAngle = 180f
                for (i in segColors.indices) {
                    drawArc(
                        color = segColors[i].copy(alpha = 0.85f),
                        startAngle = startAngle + 1f,
                        sweepAngle = sweeps[i] - 2f,
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                    )
                    startAngle += sweeps[i]
                }

                // Needle pointing to score (0 = left 180 deg, 100 = right 0 deg)
                val clamped = snapshot.score.coerceIn(0, 100)
                val rad = PI * (1.0 - clamped / 100.0)
                val cx = size.width / 2f
                val cy = topLeft.y + diameter / 2f
                val needleLen = diameter / 2f - strokeW * 0.9f
                val tipX = cx + (needleLen * cos(rad)).toFloat()
                val tipY = cy - (needleLen * sin(rad)).toFloat()

                drawLine(
                    color = colors.inkPrimary,
                    start = Offset(cx, cy),
                    end = Offset(tipX, tipY),
                    strokeWidth = 4.5f,
                    cap = StrokeCap.Round,
                )
                drawCircle(color = colors.accent, radius = 9f, center = Offset(cx, cy))
                drawCircle(color = colors.card, radius = 4f, center = Offset(cx, cy))
            }

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.padding(bottom = 2.dp),
            ) {
                Text(
                    text = "${snapshot.score}",
                    style = GildstepType.heroAmount.copy(fontWeight = FontWeight.Bold),
                    color = zoneColor,
                )
                StatusPill(
                    text = if (isZh) snapshot.zone.labelZh else snapshot.zone.labelEn,
                    color = zoneColor,
                    backgroundColor = colors.elevated,
                )
            }
        }

        // Historical comparison pills (Yesterday / 1W / 1M / 1Y)
        Spacer(modifier = Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val comps = listOf(
                Triple(if (isZh) "昨日" else "Prev", snapshot.previousCloseScore, "prev"),
                Triple(if (isZh) "1周前" else "1W", snapshot.oneWeekAgoScore, "1w"),
                Triple(if (isZh) "1月前" else "1M", snapshot.oneMonthAgoScore, "1m"),
                Triple(if (isZh) "1年前" else "1Y", snapshot.oneYearAgoScore, "1y"),
            )
            comps.forEach { (label, valOpt, _) ->
                Surface(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(8.dp),
                    color = colors.elevated,
                    border = BorderStroke(1.dp, colors.border),
                ) {
                    Column(
                        modifier = Modifier.padding(vertical = 6.dp, horizontal = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                        Text(
                            text = valOpt?.toString() ?: "--",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                    }
                }
            }
        }

        if (snapshot.factors.isNotEmpty()) {
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { showFactors = !showFactors }
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (isZh) "分项情绪因子 (${snapshot.factors.size})" else "Sub-Factor Breakdown (${snapshot.factors.size})",
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.accent,
                )
                Icon(
                    imageVector = if (showFactors) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                    contentDescription = null,
                    tint = colors.accent,
                    modifier = Modifier.size(18.dp),
                )
            }
            AnimatedVisibility(visible = showFactors) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 4.dp)) {
                    snapshot.factors.forEach { f ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = f.displayLabel(isZh),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = "${f.score} · ${if (isZh) f.zone.labelZh else f.zone.labelEn}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkPrimary,
                            )
                        }
                    }
                }
            }
        }
    }
}

// =============================================================================
// G3 — 80+ US Stock Sector Heatmap (Category + Session Switch, Clickable -> K-Line)
// =============================================================================

@Composable
fun UsSectorHeatmapCard(
    tiles: List<UsHeatmapQuoteTile>,
    selectedCategory: UsHeatmapCategory?,
    sessionMode: UsHeatmapSessionMode,
    isZh: Boolean,
    onSelectCategory: (UsHeatmapCategory?) -> Unit,
    onSelectSessionMode: (UsHeatmapSessionMode) -> Unit,
    onTapStockTile: (symbol: String, officialName: String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    var expandedAll by rememberSaveable(selectedCategory) { mutableStateOf(false) }

    val filtered = if (selectedCategory != null) {
        tiles.filter { it.category == selectedCategory }
    } else {
        tiles
    }
    val visibleTiles = if (expandedAll || selectedCategory != null) filtered else filtered.take(18)

    SectionCard(
        title = if (isZh) "美股 80+ 龙头板块热力图" else "US 80+ Stock & ETF Sector Heatmap",
        subtitle = if (isZh) "点击任意标的直接查看免费公网实时行情与多周期 K 线" else "Tap any stock or ETF tile to inspect its free public K-line chart",
        modifier = Modifier.testTag("card_us_sector_heatmap"),
    ) {
        SegmentedPillBar(
            items = UsHeatmapSessionMode.entries,
            selectedItem = sessionMode,
            onSelect = onSelectSessionMode,
            labelProvider = { m ->
                when (m) {
                    UsHeatmapSessionMode.CURRENT -> if (isZh) "当前/盘前时段" else "Current / Pre"
                    UsHeatmapSessionMode.LAST_CLOSE -> if (isZh) "最近收盘" else "Last Close"
                }
            },
        )
        Spacer(modifier = Modifier.height(8.dp))
        val catItems: List<UsHeatmapCategory?> = listOf(null) + UsHeatmapCategory.entries
        SegmentedPillBar(
            items = catItems,
            selectedItem = selectedCategory,
            onSelect = onSelectCategory,
            labelProvider = { cat ->
                when (cat) {
                    null -> if (isZh) "全部 (${tiles.size})" else "All (${tiles.size})"
                    else -> if (isZh) cat.labelZh else cat.labelEn
                }
            },
        )
        Spacer(modifier = Modifier.height(10.dp))

        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            visibleTiles.chunked(3).forEach { rowTiles ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    rowTiles.forEach { tile ->
                        val tint = colors.pnlColor(tile.changeBps)
                        val intensity = (abs(tile.changeBps) / 400f).coerceIn(0.14f, 0.36f)
                        Surface(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { onTapStockTile(tile.symbol, tile.officialName) },
                            shape = RoundedCornerShape(10.dp),
                            color = if (tile.changeBps == 0) colors.elevated else tint.copy(alpha = intensity),
                            border = BorderStroke(1.dp, if (tile.changeBps == 0) colors.border else tint.copy(alpha = 0.50f)),
                        ) {
                            Column(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 7.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = tile.symbol,
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                    )
                                    Text(
                                        text = tile.monogram,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                    )
                                }
                                Text(
                                    text = tile.officialName,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = PrivacyFormatters.formatReturnBps(tile.changeBps),
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                    color = tint,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                    repeat(3 - rowTiles.size) {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }

        if (selectedCategory == null && filtered.size > 18) {
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = { expandedAll = !expandedAll },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 42.dp),
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, colors.accentBorder),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
            ) {
                Text(
                    text = if (expandedAll) {
                        if (isZh) "收起热力图列表" else "Collapse Full Heatmap"
                    } else {
                        if (isZh) "展开全部 ${filtered.size} 只美股与核心 ETF" else "Show All ${filtered.size} US Stocks & ETFs"
                    },
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
    }
}

// =============================================================================
// G4 — 10 Hot Concept Themes + Monthly Returns Matrix (NDX / SPX)
// =============================================================================

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HotConceptThemesCard(
    themes: List<HotConceptThemePerformance>,
    isZh: Boolean,
    onTapConstituent: (symbol: String, officialName: String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    var expandedThemeId by rememberSaveable { mutableStateOf<String?>(themes.firstOrNull()?.id) }

    SectionCard(
        title = if (isZh) "美股 10 大热门概念板块" else "10 Hot US Concept Themes",
        subtitle = if (isZh) "点击概念展开成分龙头，点击个股直达免费 K 线" else "Tap a theme to expand leaders; tap any ticker for K-line",
        modifier = Modifier.testTag("card_hot_concept_themes"),
    ) {
        themes.forEachIndexed { idx, theme ->
            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
            val isExpanded = expandedThemeId == theme.id
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { expandedThemeId = if (isExpanded) null else theme.id },
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = theme.displayName(isZh),
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = "${theme.displayDesc(isZh)} · ${theme.upCount}↑/${theme.downCount}↓",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        PnlBadge(bps = theme.avgChangeBps)
                        Icon(
                            imageVector = if (isExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            tint = colors.inkMuted,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }

                AnimatedVisibility(visible = isExpanded) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        theme.constituents.forEach { c ->
                            val cColor = colors.pnlColor(c.changeBps)
                            Surface(
                                shape = RoundedCornerShape(8.dp),
                                color = colors.elevated,
                                border = BorderStroke(1.dp, cColor.copy(alpha = 0.45f)),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { onTapConstituent(c.symbol, c.officialName) },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = c.symbol,
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = PrivacyFormatters.formatReturnBps(c.changeBps),
                                        style = GildstepType.tabularLabel,
                                        color = cColor,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun MonthlyReturnsMatrixCard(
    selectedSymbol: String,
    matrix: MonthlyReturnsMatrix?,
    isZh: Boolean,
    onSelectSymbol: (String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val monthHeaders = if (isZh) {
        listOf("1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月")
    } else {
        listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
    }

    SectionCard(
        title = if (isZh) "核心指数月度收益率矩阵" else "Index Monthly Returns Matrix",
        subtitle = if (isZh) "历史逐月涨跌幅、年度复利表现及各月胜率（可左右滑动）" else "Historical month-by-month returns, annual total & monthly win rate (scroll horizontally)",
        modifier = Modifier.testTag("card_monthly_returns_matrix"),
    ) {
        SegmentedPillBar(
            items = listOf("NDX", "SPX"),
            selectedItem = selectedSymbol,
            onSelect = onSelectSymbol,
            labelProvider = { sym ->
                if (sym == "NDX") {
                    if (isZh) "纳斯达克100 (NDX)" else "Nasdaq-100 (NDX)"
                } else {
                    if (isZh) "标普500 (SPX)" else "S&P 500 (SPX)"
                }
            },
        )
        Spacer(modifier = Modifier.height(10.dp))

        if (matrix == null || matrix.years.isEmpty()) {
            Text(
                text = matrix?.credibility?.displayUnavailableReason(isZh)
                    ?: if (isZh) "暂无历史月度收益数据，联网刷新后展示。" else "Historical monthly returns unavailable offline. Refresh online to load.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
            return@SectionCard
        }

        val hScroll = rememberScrollState()
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(hScroll),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            // Header row
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                MatrixCell(
                    text = if (isZh) "年份" else "Year",
                    widthDp = 50,
                    bg = colors.elevated,
                    fg = colors.inkMuted,
                    bold = true,
                )
                monthHeaders.forEach { m ->
                    MatrixCell(text = m, widthDp = 50, bg = colors.elevated, fg = colors.inkMuted, bold = true)
                }
                MatrixCell(
                    text = if (isZh) "年度" else "Annual",
                    widthDp = 58,
                    bg = colors.accentSoft,
                    fg = colors.accent,
                    bold = true,
                )
            }

            // Year rows
            matrix.years.forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    val yearLabel = if (row.isYtd) {
                        if (isZh) "${row.year}今年" else "${row.year}*"
                    } else {
                        "${row.year}"
                    }
                    MatrixCell(text = yearLabel, widthDp = 50, bg = colors.elevated, fg = colors.inkPrimary, bold = true)
                    row.monthsBps.forEach { bps ->
                        val bg = if (bps == null || bps == 0) colors.subtle else colors.pnlColor(bps).copy(alpha = (abs(bps) / 900f).coerceIn(0.12f, 0.35f))
                        val fg = if (bps == null) colors.inkMuted else colors.pnlColor(bps)
                        MatrixCell(
                            text = formatCompactPct1dp(bps),
                            widthDp = 50,
                            bg = bg,
                            fg = fg,
                        )
                    }
                    val annBps = row.annualReturnBps
                    val annBg = if (annBps == null || annBps == 0) colors.subtle else colors.pnlColor(annBps).copy(alpha = 0.22f)
                    val annFg = if (annBps == null) colors.inkMuted else colors.pnlColor(annBps)
                    MatrixCell(
                        text = formatCompactPct1dp(annBps),
                        widthDp = 58,
                        bg = annBg,
                        fg = annFg,
                        bold = true,
                    )
                }
            }

            // Monthly Average footer row
            HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 2.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                MatrixCell(
                    text = if (isZh) "月均" else "Avg",
                    widthDp = 50,
                    bg = colors.accentSoft,
                    fg = colors.accent,
                    bold = true,
                )
                matrix.avgByMonthBps.forEach { avg ->
                    MatrixCell(
                        text = formatCompactPct1dp(avg),
                        widthDp = 50,
                        bg = colors.elevated,
                        fg = if (avg == null) colors.inkMuted else colors.pnlColor(avg),
                        bold = true,
                    )
                }
                MatrixCell(text = "--", widthDp = 58, bg = colors.elevated, fg = colors.inkMuted)
            }

            // Monthly Win Rate footer row
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                MatrixCell(
                    text = if (isZh) "胜率" else "Win%",
                    widthDp = 50,
                    bg = colors.elevated,
                    fg = colors.inkSecondary,
                    bold = true,
                )
                matrix.winRateByMonthPct.forEach { wr ->
                    MatrixCell(
                        text = if (wr == null) "--" else "$wr%",
                        widthDp = 50,
                        bg = colors.subtle,
                        fg = if (wr != null && wr >= 60) colors.accent else colors.inkSecondary,
                    )
                }
                MatrixCell(text = "--", widthDp = 58, bg = colors.subtle, fg = colors.inkMuted)
            }
        }
    }
}

@Composable
private fun MatrixCell(
    text: String,
    widthDp: Int,
    bg: Color,
    fg: Color,
    bold: Boolean = false,
) {
    Box(
        modifier = Modifier
            .width(widthDp.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(bg)
            .padding(vertical = 5.dp, horizontal = 2.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = GildstepType.tabularLabel.copy(fontWeight = if (bold) FontWeight.SemiBold else FontWeight.Normal),
            color = fg,
            maxLines = 1,
            textAlign = TextAlign.Center,
        )
    }
}

// =============================================================================
// G9 — Native Interactive DCA Backtest Workbench + Dual-Line Canvas Chart
// =============================================================================

data class DcaPresetTarget(
    val symbol: String,
    val market: String,
    val currency: String,
    val labelZh: String,
    val labelEn: String,
)

val DEFAULT_DCA_PRESETS: List<DcaPresetTarget> = listOf(
    DcaPresetTarget("QQQ", "US", "USD", "QQQ (纳指100)", "QQQ (Nasdaq-100)"),
    DcaPresetTarget("SPY", "US", "USD", "SPY (标普500)", "SPY (S&P 500)"),
    DcaPresetTarget("510300", "CN_ETF", "CNY", "510300 (沪深300)", "510300 (CSI 300)"),
    DcaPresetTarget("00700", "HK", "HKD", "00700 (腾讯控股)", "00700 (Tencent)"),
    DcaPresetTarget("GLD", "US", "USD", "GLD (现货黄金)", "GLD (Gold ETF)"),
    DcaPresetTarget("NVDA", "US", "USD", "NVDA (NVIDIA Corp.)", "NVDA (NVIDIA Corp.)"),
)

@Composable
fun DcaBacktestWorkbenchCard(
    symbol: String,
    market: String,
    currency: String,
    initialLumpSumText: String,
    periodicAmountText: String,
    frequency: DcaBacktestFrequency,
    windowYears: Int,
    result: DcaBacktestResult?,
    sourceLabelZh: String,
    sourceLabelEn: String,
    isRunning: Boolean,
    privacyMasked: Boolean,
    isZh: Boolean,
    errorMessage: String? = null,
    onSelectPreset: (DcaPresetTarget) -> Unit,
    onSymbolChanged: (String) -> Unit,
    onInitialLumpSumChanged: (String) -> Unit,
    onPeriodicAmountChanged: (String) -> Unit,
    onFrequencyChanged: (DcaBacktestFrequency) -> Unit,
    onWindowYearsChanged: (Int) -> Unit,
    onRunBacktest: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors

    SectionCard(
        title = if (isZh) "历史定投回测沙盘" else "Historical DCA Backtest Workbench",
        subtitle = if (isZh) {
            "基于公网真实日线/周线/月线行情模拟定投复利、XIRR 年化与最大回撤（离线或拉取失败时提示重试）。"
        } else {
            "Simulates recurring DCA compounding, XIRR, and TWR max drawdown from real public market bars."
        },
        borderColor = colors.accentBorder,
        modifier = Modifier.testTag("card_dca_backtest_workbench"),
    ) {
        // Preset Chips
        SegmentedPillBar(
            items = DEFAULT_DCA_PRESETS,
            selectedItem = DEFAULT_DCA_PRESETS.firstOrNull { it.symbol.equals(symbol, ignoreCase = true) }
                ?: DEFAULT_DCA_PRESETS.first(),
            onSelect = onSelectPreset,
            labelProvider = { if (isZh) it.labelZh else it.labelEn },
        )
        Spacer(modifier = Modifier.height(10.dp))

        // Custom ticker + Initial + Periodic inputs
        OutlinedTextField(
            value = symbol,
            onValueChange = onSymbolChanged,
            label = { Text(if (isZh) "回测标的代码（如 QQQ / SPY / 510300 / NVDA）" else "Ticker Symbol (e.g. QQQ, SPY, 510300, NVDA)") },
            singleLine = true,
            colors = gildstepFieldColors(),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("input_dca_symbol"),
        )
        Spacer(modifier = Modifier.height(8.dp))
        val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = initialLumpSumText,
                onValueChange = onInitialLumpSumChanged,
                label = { Text(if (isZh) "初始投入 ($currency)" else "Initial ($currency)") },
                placeholder = { Text("0") },
                visualTransformation = sensitiveTransformation,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                colors = gildstepFieldColors(),
                modifier = Modifier.weight(1f),
            )
            OutlinedTextField(
                value = periodicAmountText,
                onValueChange = onPeriodicAmountChanged,
                label = { Text(if (isZh) "每期定投 ($currency)" else "Recurring ($currency)") },
                placeholder = { Text("1000") },
                visualTransformation = sensitiveTransformation,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                colors = gildstepFieldColors(),
                modifier = Modifier.weight(1f),
            )
        }
        Spacer(modifier = Modifier.height(8.dp))

        SegmentedPillBar(
            items = DcaBacktestFrequency.entries,
            selectedItem = frequency,
            onSelect = onFrequencyChanged,
            labelProvider = { if (isZh) it.labelZh else it.labelEn },
        )
        Spacer(modifier = Modifier.height(8.dp))
        SegmentedPillBar(
            items = listOf(1, 3, 5),
            selectedItem = windowYears,
            onSelect = onWindowYearsChanged,
            labelProvider = { y -> if (isZh) "近 ${y} 年" else "${y}Y" },
        )
        Spacer(modifier = Modifier.height(10.dp))

        Button(
            onClick = onRunBacktest,
            enabled = !isRunning,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .testTag("btn_run_dca_backtest"),
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
        ) {
            Icon(Icons.Rounded.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text(if (isZh) "运行定投回测" else "Run DCA Backtest")
        }

        if (isRunning) {
            Spacer(modifier = Modifier.height(8.dp))
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth(),
                color = colors.accent,
                trackColor = colors.elevated,
            )
        }

        val effectiveError = errorMessage ?: if (result?.isUnavailable == true) {
            if (isZh) result.unavailableReasonZh else result.unavailableReasonEn
        } else {
            null
        }
        if (!isRunning && !effectiveError.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(10.dp))
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = colors.elevated,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("card_dca_backtest_error"),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = effectiveError,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Button(
                        onClick = onRunBacktest,
                        modifier = Modifier.heightIn(min = 44.dp),
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "重试" else "Retry")
                    }
                }
            }
        }

        if (result != null && !result.isUnavailable && result.curvePoints.size >= 2) {
            Spacer(modifier = Modifier.height(12.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${result.startDate} → ${result.endDate} · ${result.installmentCount} ${if (isZh) "期" else "runs"}",
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
                StatusPill(
                    text = if (isZh) sourceLabelZh else sourceLabelEn,
                    color = if (result.isHistoricalSample) colors.statusWarn else colors.accent,
                    backgroundColor = if (result.isHistoricalSample) colors.statusWarnSoft else colors.accentSoft,
                )
            }

            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                DcaMetricBox(
                    label = if (isZh) "累计投入" else "Total Invested",
                    value = PrivacyFormatters.formatMinorCurrency(result.totalInvestedBaseMinor, result.baseCurrency, privacyMasked),
                    valueColor = colors.inkPrimary,
                    modifier = Modifier.weight(1f),
                )
                DcaMetricBox(
                    label = if (isZh) "期末总市值" else "Ending Value",
                    value = PrivacyFormatters.formatMinorCurrency(result.endingValueBaseMinor, result.baseCurrency, privacyMasked),
                    valueColor = colors.pnlColor(result.totalProfitBaseMinor),
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val retStr = buildString {
                    append(PrivacyFormatters.formatReturnBps(result.simpleReturnBps))
                    result.xirrAnnualizedBps?.let { xirr ->
                        append(if (isZh) " · 年化 " else " · Ann ")
                        append(PrivacyFormatters.formatReturnBps(xirr))
                    }
                }
                DcaMetricBox(
                    label = if (isZh) "总收益率 / XIRR" else "Total / XIRR",
                    value = retStr,
                    valueColor = colors.pnlColor(result.simpleReturnBps),
                    modifier = Modifier.weight(1f),
                )
                DcaMetricBox(
                    label = if (isZh) "最大回撤" else "Max Drawdown",
                    value = PrivacyFormatters.formatReturnBps(-result.maxDrawdownBps),
                    valueColor = colors.statusDanger,
                    modifier = Modifier.weight(1f),
                )
            }

            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = if (isZh) "── 资产市值曲线" else "── Portfolio Value",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.accent,
                )
                Text(
                    text = if (isZh) "--- 累计本金投入" else "--- Cumulative Invested",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
            }
            Spacer(modifier = Modifier.height(4.dp))
            DcaDualLineChartCanvas(
                points = result.curvePoints,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(180.dp)
                    .testTag("canvas_dca_curve"),
            )
        }
    }
}

@Composable
private fun DcaMetricBox(
    label: String,
    value: String,
    valueColor: Color,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Text(
                text = value,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = valueColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun DcaDualLineChartCanvas(
    points: List<DcaCurvePoint>,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Canvas(modifier = modifier) {
        if (points.size < 2) return@Canvas
        val w = size.width
        val h = size.height
        val padTop = 10f
        val padBottom = 10f
        val chartH = (h - padTop - padBottom).coerceAtLeast(1f)

        val maxVal = points.maxOf { maxOf(it.investedBaseMinor, it.valueBaseMinor) }.coerceAtLeast(1L).toFloat()
        val minVal = 0f
        val span = (maxVal - minVal).coerceAtLeast(1f)

        fun xAt(i: Int): Float = w * i.toFloat() / (points.size - 1).toFloat()
        fun yAt(v: Long): Float = padTop + chartH * (1f - ((v.toFloat() - minVal) / span).coerceIn(0f, 1f))

        val dash = PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f)
        for (step in 0..3) {
            val gy = padTop + chartH * (step / 3f)
            drawLine(colors.border.copy(alpha = 0.6f), Offset(0f, gy), Offset(w, gy), 1f, pathEffect = dash)
        }

        val investedPath = Path()
        val valuePath = Path()
        val fillPath = Path()
        points.forEachIndexed { idx, pt ->
            val x = xAt(idx)
            val yInv = yAt(pt.investedBaseMinor)
            val yVal = yAt(pt.valueBaseMinor)
            if (idx == 0) {
                investedPath.moveTo(x, yInv)
                valuePath.moveTo(x, yVal)
                fillPath.moveTo(x, padTop + chartH)
                fillPath.lineTo(x, yVal)
            } else {
                investedPath.lineTo(x, yInv)
                valuePath.lineTo(x, yVal)
                fillPath.lineTo(x, yVal)
            }
        }
        fillPath.lineTo(xAt(points.lastIndex), padTop + chartH)
        fillPath.close()

        drawPath(
            path = fillPath,
            brush = Brush.verticalGradient(
                colors = listOf(colors.accent.copy(alpha = 0.28f), Color.Transparent),
                startY = padTop,
                endY = padTop + chartH,
            ),
        )
        drawPath(
            path = investedPath,
            color = colors.inkMuted,
            style = Stroke(width = 2.5f, cap = StrokeCap.Round, pathEffect = dash),
        )
        drawPath(
            path = valuePath,
            color = colors.accent,
            style = Stroke(width = 3.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

private fun formatScaled2dp(priceScaled: Long): String =
    BigDecimal.valueOf(priceScaled, MoneyMath.PRICE_DECIMALS)
        .setScale(2, RoundingMode.HALF_EVEN)
        .toPlainString()

private fun formatCompactPct1dp(bps: Int?): String {
    if (bps == null) return "--"
    val sign = if (bps > 0) "+" else ""
    return String.format(Locale.US, "%s%.1f%%", sign, bps / 100.0)
}
