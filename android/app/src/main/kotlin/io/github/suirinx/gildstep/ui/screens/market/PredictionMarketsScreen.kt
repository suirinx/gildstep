package io.github.suirinx.gildstep.ui.screens.market

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.market.PredictionCategory
import io.github.suirinx.gildstep.market.PredictionEventSummary
import io.github.suirinx.gildstep.market.PredictionHistoryRange
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

/**
 * Batch 4: Read-Only **`预测市场` (Polymarket)** Screen.
 *
 * - 4 categories (`热门 | 美国经济 | 美股与公司 | 科技`) + `已收藏`
 * - Beijing deadlines, top 3 outcomes with implied %, 24h shift, 24h volume
 * - Detail dialog with `1天 | 1周 | 1月 | 全部` pure Compose Canvas multi-series line chart +
 *   1–4 colored outcome comparison checkboxes + bookmark pin + read-only official link
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PredictionMarketsScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val context = LocalContext.current
    var activeCategory by rememberSaveable { mutableStateOf(PredictionCategory.HOT) }

    LaunchedEffect(Unit) {
        if (state.predictionFeed == null) {
            viewModel.loadPredictionMarkets()
        }
    }

    val allEvents = state.predictionFeed?.events.orEmpty()
    val filtered = when (activeCategory) {
        PredictionCategory.HOT -> allEvents
        PredictionCategory.BOOKMARKED -> allEvents.filter { it.eventId in state.bookmarkedPredictionIds }
        else -> allEvents.filter { it.category == activeCategory }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_prediction_markets"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = colors.canvas,
                    titleContentColor = colors.inkPrimary,
                ),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = stringResource(R.string.action_back), tint = colors.inkPrimary)
                    }
                },
                title = { Text(if (isZh) "预测市场（只读观察）" else "Prediction Markets (Read-Only)") },
                actions = {
                    IconButton(onClick = { viewModel.loadPredictionMarkets() }, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Rounded.Refresh, contentDescription = if (isZh) "刷新" else "Refresh", tint = colors.accent)
                    }
                },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.isLoadingPredictions) {
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent, trackColor = colors.elevated) }
            }
            item {
                SegmentedPillBar(
                    items = PredictionCategory.entries,
                    selectedItem = activeCategory,
                    onSelect = { activeCategory = it },
                    labelProvider = { cat -> if (isZh) cat.labelZh else cat.labelEn },
                )
            }
            val feed = state.predictionFeed
            if (feed == null || feed.dataQuality == DataQuality.UNAVAILABLE) {
                item {
                    SectionCard(borderColor = colors.statusWarn) {
                        Text(
                            text = if (isZh) {
                                feed?.errorZh ?: "预测市场公开只读数据暂不可用，请联网后点击刷新。"
                            } else {
                                feed?.errorEn ?: "Prediction market feed unavailable; connect and tap Refresh."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            } else if (filtered.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (isZh) "当前分类下暂无活跃预测事件。" else "No active prediction events in this category.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else {
                items(filtered, key = { it.eventId }) { ev ->
                    val saved = ev.eventId in state.bookmarkedPredictionIds
                    PredictionEventCard(
                        event = ev,
                        bookmarked = saved,
                        isZh = isZh,
                        onToggleBookmark = { viewModel.togglePredictionBookmark(ev.eventId) },
                        onClick = { viewModel.selectPredictionEvent(ev) },
                    )
                }
            }
        }
    }

    // Detail Modal with `1天 | 1周 | 1月 | 全部` pure Canvas multi-series chart + 1-4 colored outcome checkboxes
    val selected = state.selectedPredictionEvent
    if (selected != null) {
        val seriesPalette = listOf(colors.series1, colors.series2, colors.series3, colors.series4)
        var visibleOutcomeIds by remember(selected.eventId) {
            mutableStateOf(selected.outcomes.take(4).map { it.id }.toSet())
        }
        AlertDialog(
            onDismissRequest = { viewModel.selectPredictionEvent(null) },
            containerColor = colors.card,
            title = {
                Text(
                    text = selected.title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                    color = colors.inkPrimary,
                    maxLines = 3,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "${selected.deadlineBeijing} · 24h Vol $${formatUsdVolume(selected.volume24hUsd)}",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                    SegmentedPillBar(
                        items = PredictionHistoryRange.entries,
                        selectedItem = state.predictionHistoryRange,
                        onSelect = { viewModel.selectPredictionHistoryRange(it) },
                        labelProvider = { r -> if (isZh) r.labelZh else r.labelEn },
                    )
                    if (state.isLoadingPredictionHistory) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                    }
                    // 1-4 colored outcome comparison checkboxes
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        selected.outcomes.take(4).forEachIndexed { idx, out ->
                            val checked = out.id in visibleOutcomeIds
                            FilterChip(
                                selected = checked,
                                onClick = {
                                    visibleOutcomeIds = if (checked && visibleOutcomeIds.size > 1) {
                                        visibleOutcomeIds - out.id
                                    } else {
                                        visibleOutcomeIds + out.id
                                    }
                                },
                                label = {
                                    Text(
                                        text = "${out.label.take(14)} ${"%.0f".format(out.impliedProbBps / 100.0)}%",
                                        color = if (checked) seriesPalette[idx % seriesPalette.size] else colors.inkMuted,
                                    )
                                },
                            )
                        }
                    }

                    // Pure Compose Canvas multi-series probability line chart (0%..100%)
                    val visibleHistories = state.predictionHistories.filter { it.outcomeId in visibleOutcomeIds }
                    if (visibleHistories.isNotEmpty()) {
                        Canvas(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(150.dp)
                                .testTag("canvas_prediction_history"),
                        ) {
                            // 25% / 50% / 75% horizontal reference lines
                            listOf(0.25f, 0.5f, 0.75f).forEach { frac ->
                                val y = size.height * (1f - frac)
                                drawLine(
                                    color = colors.border,
                                    start = Offset(0f, y),
                                    end = Offset(size.width, y),
                                    strokeWidth = 1f,
                                )
                            }
                            visibleHistories.forEachIndexed { idx, series ->
                                val pts = series.points
                                if (pts.size >= 2) {
                                    val path = Path()
                                    val strokeColor = seriesPalette[idx % seriesPalette.size]
                                    pts.forEachIndexed { i, pt ->
                                        val x = (i.toFloat() / (pts.size - 1).toFloat()) * size.width
                                        val y = size.height * (1f - (pt.probBps.toFloat() / 10_000f).coerceIn(0f, 1f))
                                        if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                                    }
                                    drawPath(path, color = strokeColor, style = Stroke(width = 2.5.dp.toPx(), cap = StrokeCap.Round))
                                }
                            }
                        }
                    } else if (!state.isLoadingPredictionHistory) {
                        Text(
                            text = if (isZh) "暂无该区间的历史概率曲线，可切换时间范围查看。" else "No probability history returned for this range.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(selected.officialUrl)))
                        }
                    },
                ) {
                    Icon(Icons.Rounded.OpenInNew, null, modifier = Modifier.size(16.dp), tint = colors.accent)
                    Text(if (isZh) " 官网详情" else " Official", color = colors.accent)
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.selectPredictionEvent(null) }) {
                    Text(stringResource(R.string.action_close), color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun PredictionEventCard(
    event: PredictionEventSummary,
    bookmarked: Boolean,
    isZh: Boolean,
    onToggleBookmark: () -> Unit,
    onClick: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = event.title,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "${event.deadlineBeijing} · 24h $${formatUsdVolume(event.volume24hUsd)}",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
                IconButton(onClick = onToggleBookmark, modifier = Modifier.size(40.dp)) {
                    Icon(
                        imageVector = if (bookmarked) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder,
                        contentDescription = if (isZh) "收藏" else "Bookmark",
                        tint = if (bookmarked) colors.accent else colors.inkMuted,
                    )
                }
            }
            HorizontalDivider(color = colors.border)
            event.outcomes.take(3).forEach { out ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = out.label,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        out.change24hBps?.let { ch ->
                            Text(
                                text = PrivacyFormatters.formatReturnBps(ch),
                                style = GildstepType.tabularLabel,
                                color = colors.pnlColor(ch),
                            )
                        }
                        Text(
                            text = "${"%.1f".format(out.impliedProbBps / 100.0)}%",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                            color = colors.accent,
                        )
                    }
                }
            }
        }
    }
}

private fun formatUsdVolume(vol: Double): String = when {
    vol >= 1_000_000.0 -> String.format(Locale.US, "%.1fM", vol / 1_000_000.0)
    vol >= 1_000.0 -> String.format(Locale.US, "%.1fK", vol / 1_000.0)
    else -> String.format(Locale.US, "%.0f", vol)
}
