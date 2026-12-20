package io.github.suirinx.gildstep.ui.screens.market

import android.content.Intent
import androidx.core.net.toUri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.graphics.Color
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
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.market.PredictionCategory
import io.github.suirinx.gildstep.market.PredictionHistoryRange
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

/**
 * Round 6 Batch 5: **`事件概率` (Polymarket 只读财经概率)** Screen.
 *
 * - Strictly excludes closed/inactive sub-markets and sports/entertainment clutter!
 * - Clean Chinese title/outcome templates with 1-tap `查看原文` toggle.
 * - Independent bookmarked event loading so saved events persist even when leaving Finance Hot.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PredictionMarketsScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val context = LocalContext.current
    var activeCategory by rememberSaveable { mutableStateOf(PredictionCategory.HOT) }
    var showOriginalEnglish by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        if (state.predictionFeed == null) {
            viewModel.loadPredictionMarkets()
        }
    }

    val feed = state.predictionFeed
    val allEvents = feed?.events.orEmpty()
    val filtered = remember(allEvents, activeCategory, state.bookmarkedPredictionIds) {
        when (activeCategory) {
            PredictionCategory.HOT -> allEvents
            PredictionCategory.BOOKMARKED -> allEvents.filter { it.eventId in state.bookmarkedPredictionIds }
            else -> allEvents.filter { it.category == activeCategory }
        }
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
                title = { Text(if (isZh) "事件概率" else "Event Probabilities") },
                actions = {
                    if (isZh) {
                        TextButton(onClick = { showOriginalEnglish = !showOriginalEnglish }) {
                            Text(if (showOriginalEnglish) "译文" else "原文", color = colors.accent)
                        }
                    }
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
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent) }
            }

            item {
                SegmentedPillBar(
                    items = PredictionCategory.entries,
                    selectedItem = activeCategory,
                    onSelect = { activeCategory = it },
                    labelProvider = { cat -> if (isZh) cat.labelZh else cat.labelEn },
                )
            }

            if (feed == null || feed.dataQuality == DataQuality.UNAVAILABLE) {
                item {
                    SectionCard(borderColor = colors.statusWarn) {
                        Text(
                            text = if (isZh) {
                                feed?.errorZh ?: "暂未获取公开事件概率数据，联网后点击右上角刷新重试。"
                            } else {
                                feed?.errorEn ?: "Prediction market feed unavailable. Connect and tap refresh."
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
                            text = if (activeCategory == PredictionCategory.BOOKMARKED) {
                                if (isZh) "暂无收藏的事件，点击卡片右上角书签即可收藏跟踪。" else "No bookmarked events yet."
                            } else {
                                if (isZh) "当前分类下暂无活跃财经事件。" else "No active financial events in this category."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else {
                itemsIndexed(filtered, key = { idx, event -> "${event.eventId}_$idx" }) { _, event ->
                    val bookmarked = event.eventId in state.bookmarkedPredictionIds
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, if (bookmarked) colors.accentBorder else colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { viewModel.selectPredictionEvent(event) },
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.Top,
                            ) {
                                Text(
                                    text = event.displayTitle(isZh, showOriginalEnglish),
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                IconButton(
                                    onClick = { viewModel.togglePredictionBookmark(event.eventId) },
                                    modifier = Modifier.size(36.dp),
                                ) {
                                    Icon(
                                        imageVector = if (bookmarked) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder,
                                        contentDescription = if (isZh) "收藏" else "Bookmark",
                                        tint = if (bookmarked) colors.accent else colors.inkMuted,
                                    )
                                }
                            }
                            Text(
                                text = if (isZh) {
                                    "截止 ${event.deadlineBeijing} · 24h 成交额 $${formatCompactUsd(event.volume24hUsd)}"
                                } else {
                                    "Ends ${event.deadlineBeijing} · 24h Vol $${formatCompactUsd(event.volume24hUsd)}"
                                },
                                style = GildstepType.tabularLabel,
                                color = colors.inkMuted,
                            )
                            event.outcomes.take(3).forEach { out ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (isZh && !showOriginalEnglish) out.labelZh else out.label,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    val deltaStr = out.change24hBps?.let { d ->
                                        val pts = d / 100.0
                                        if (isZh) {
                                            " (${String.format(Locale.US, "%+.1f", pts)}个百分点)"
                                        } else {
                                            " (${String.format(Locale.US, "%+.1fpp", pts)})"
                                        }
                                    }.orEmpty()
                                    Text(
                                        text = "${String.format(Locale.US, "%.1f%%", out.impliedProbBps / 100.0)}$deltaStr",
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                        color = colors.accent,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Event Detail Modal w/ 1D | 1W | 1M | ALL pure Canvas multi-series chart + 1-4 colored outcome checkboxes
    state.selectedPredictionEvent?.let { ev ->
        val seriesColors = listOf(colors.accent, colors.sageAccent, colors.statusWarn, colors.statusDanger)
        var enabledIds by remember(ev.eventId) { mutableStateOf(ev.outcomes.map { it.id }.toSet()) }

        if (!isAppLocked) {
            AlertDialog(
            onDismissRequest = { viewModel.selectPredictionEvent(null) },
            containerColor = colors.card,
            title = {
                Text(
                    text = ev.displayTitle(isZh, showOriginalEnglish),
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.inkPrimary,
                    maxLines = 3,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (isZh) "截止 ${ev.deadlineBeijing} · 只读公开概率参考" else "Ends ${ev.deadlineBeijing} · Read-only odds",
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
                    } else if (state.predictionHistories.isEmpty()) {
                        Text(
                            text = if (isZh) "当前区间暂无足够历史走势点。" else "No price history returned for this range.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        Canvas(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(140.dp)
                                .testTag("canvas_prediction_history"),
                        ) {
                            state.predictionHistories.forEachIndexed { sIdx, series ->
                                if (series.outcomeId !in enabledIds || series.points.size < 2) return@forEachIndexed
                                val col: Color = seriesColors[sIdx % seriesColors.size]
                                val path = Path()
                                series.points.forEachIndexed { i, p ->
                                    val x = (i.toFloat() / (series.points.size - 1).toFloat()) * size.width
                                    val y = size.height * (1f - (p.probBps / 10_000f).coerceIn(0f, 1f))
                                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                                }
                                drawPath(path, color = col, style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round))
                            }
                        }
                    }

                    // 1–4 colored outcome toggle checkboxes
                    ev.outcomes.forEachIndexed { idx, out ->
                        val col = seriesColors[idx % seriesColors.size]
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(
                                checked = out.id in enabledIds,
                                onCheckedChange = { chk ->
                                    enabledIds = if (chk) enabledIds + out.id else enabledIds - out.id
                                },
                            )
                            Text(
                                text = if (isZh && !showOriginalEnglish) out.labelZh else out.label,
                                style = MaterialTheme.typography.bodySmall,
                                color = col,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = String.format(Locale.US, "%.1f%%", out.impliedProbBps / 100.0),
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                color = colors.inkPrimary,
                            )
                        }
                    }

                    OutlinedButton(
                        onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, ev.officialUrl.toUri())) } },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, modifier = Modifier.size(16.dp))
                        Text(if (isZh) " 打开 Polymarket 原页面" else " Open Official Polymarket Page")
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.selectPredictionEvent(null) }) {
                    Text(if (isZh) "关闭" else "Close", color = colors.accent)
                }
            },
        )
        }
    }
}

private fun formatCompactUsd(v: Double): String = when {
    v >= 1_000_000.0 -> String.format(Locale.US, "%.2fM", v / 1_000_000.0)
    v >= 1_000.0 -> String.format(Locale.US, "%.1fK", v / 1_000.0)
    else -> String.format(Locale.US, "%.0f", v)
}
