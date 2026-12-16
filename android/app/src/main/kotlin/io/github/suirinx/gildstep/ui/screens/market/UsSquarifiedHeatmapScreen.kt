package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.domain.analytics.SquarifiedTreemapLayout
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.util.Locale
import kotlin.math.abs

private enum class HeatmapScopeTab {
    HOT_US,
    MY_HOLDINGS,
}

/**
 * Batch 4 (Pro P10): **`美股热力图` Squarified Treemap** Screen.
 *
 * - True Bruls-Huizinga-van Wijk Squarified Treemap sized by real Market Cap / ETF AUM / Holding Value
 * - Honest `equalWeightFallback` banner whenever market-cap weights are unavailable
 * - Top **`热门美股 | 我的持仓`** toggle (showing both direct holdings & fund look-through exposure!)
 * - Tap any tile -> opens native K-Line!
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UsSquarifiedHeatmapScreen(
    usTiles: List<UsHeatmapQuoteTile>,
    extendedQuotes: Map<String, UsExtendedQuoteSnapshot>,
    composition: PortfolioCompositionEngine.PortfolioCompositionSnapshot?,
    onBack: () -> Unit,
    onOpenKline: (symbol: String, name: String, market: String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var scopeTab by rememberSaveable { mutableStateOf(HeatmapScopeTab.HOT_US) }

    val treemapInputs = remember(scopeTab, usTiles, extendedQuotes, composition) {
        when (scopeTab) {
            HeatmapScopeTab.HOT_US -> usTiles.take(28).map { t ->
                val cap = extendedQuotes[t.symbol.uppercase()]?.marketCapUsd
                    ?: (t.weightBps.takeIf { it > 0 }?.toDouble())
                SquarifiedTreemapLayout.TreemapInputItem(
                    id = t.symbol,
                    label = t.symbol,
                    groupKey = if (isZh) t.category.labelZh else t.category.labelEn,
                    areaWeight = cap,
                    changeBps = extendedQuotes[t.symbol.uppercase()]?.regularChangeBps ?: t.changeBps,
                    subLabel = t.officialName,
                )
            }

            HeatmapScopeTab.MY_HOLDINGS -> {
                val slices = composition?.byLookthrough.orEmpty()
                    .filter { it.key != "__other_exposure__" && it.valueBaseMinor > 0L }
                slices.map { s ->
                    val sym = s.labelEn.substringAfterLast('(').substringBefore(')').ifBlank { s.key }
                    SquarifiedTreemapLayout.TreemapInputItem(
                        id = sym,
                        label = sym,
                        groupKey = if (isZh) "穿透重仓" else "Look-Through",
                        areaWeight = s.valueBaseMinor.toDouble(),
                        changeBps = extendedQuotes[sym.uppercase()]?.regularChangeBps,
                        subLabel = "${"%.1f".format(s.weightBps / 100.0)}%",
                    )
                }
            }
        }
    }

    val treemap = remember(treemapInputs) {
        SquarifiedTreemapLayout.computeGrouped(treemapInputs, width = 1f, height = 1f)
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_us_squarified_heatmap"),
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
                title = { Text(if (isZh) "美股热力图（面积加权）" else "US Squarified Heatmap") },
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
            item {
                SegmentedPillBar(
                    items = HeatmapScopeTab.entries,
                    selectedItem = scopeTab,
                    onSelect = { scopeTab = it },
                    labelProvider = { tab ->
                        when (tab) {
                            HeatmapScopeTab.HOT_US -> if (isZh) "热门美股" else "Hot US Stocks"
                            HeatmapScopeTab.MY_HOLDINGS -> if (isZh) "我的持仓（含穿透）" else "My Holdings"
                        }
                    },
                )
            }

            if (treemap.usedEqualWeightFallback && treemap.rects.isNotEmpty()) {
                item {
                    SectionCard(borderColor = colors.statusWarn) {
                        Text(
                            text = if (isZh) {
                                "提示：当前离线或缺少市值/AUM 权重，热力图已如实切换为等面积网格展示。"
                            } else {
                                "Notice: Market cap / AUM weights unavailable; displaying honest equal-area fallback."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    }
                }
            }

            if (treemap.rects.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (scopeTab == HeatmapScopeTab.MY_HOLDINGS) {
                                if (isZh) "当前暂无可穿透计价的美股或基金持仓。" else "No valued direct or look-through holdings yet."
                            } else {
                                if (isZh) "暂无热力图行情数据，请联网刷新。" else "No heatmap tiles available; connect to refresh."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else {
                item {
                    SectionCard(
                        title = if (isZh) "面积按市值 / 持仓占比加权（点击色块看 K 线）" else "Area-Weighted Treemap (Tap Tile for K-Line)",
                    ) {
                        BoxWithConstraints(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(420.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.elevated)
                                .testTag("canvas_squarified_treemap"),
                        ) {
                            val totalW = maxWidth
                            val totalH = maxHeight
                            treemap.rects.forEach { rect ->
                                val bps = rect.item.changeBps ?: 0
                                val intensity = (abs(bps).toFloat() / 400f).coerceIn(0.22f, 0.82f)
                                val tileBg = when {
                                    rect.item.changeBps == null -> colors.card
                                    bps > 0 -> colors.pnlUp.copy(alpha = intensity * 0.42f)
                                    bps < 0 -> colors.pnlDown.copy(alpha = intensity * 0.42f)
                                    else -> colors.card
                                }
                                val tileW = totalW * rect.width
                                val tileH = totalH * rect.height
                                Box(
                                    modifier = Modifier
                                        .offset(x = totalW * rect.x, y = totalH * rect.y)
                                        .size(width = tileW, height = tileH)
                                        .padding(1.5.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(tileBg)
                                        .border(0.75.dp, colors.border, RoundedCornerShape(6.dp))
                                        .clickable {
                                            onOpenKline(rect.item.id, rect.item.subLabel ?: rect.item.label, "US")
                                        }
                                        .padding(4.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        Text(
                                            text = rect.item.label,
                                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (tileH >= 42.dp) {
                                            val pctTxt = rect.item.changeBps?.let {
                                                String.format(Locale.US, "%+.1f%%", it / 100.0)
                                            } ?: rect.item.subLabel.orEmpty()
                                            if (pctTxt.isNotBlank()) {
                                                Text(
                                                    text = pctTxt,
                                                    style = GildstepType.tabularLabel,
                                                    color = if (rect.item.changeBps != null) colors.pnlColor(bps) else colors.inkSecondary,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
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
        }
    }
}
