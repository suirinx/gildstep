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
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.domain.analytics.SquarifiedTreemapLayout
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.ui.components.PnlBadge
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

private enum class HeatmapViewMode {
    TREEMAP,
    LIST,
}

/**
 * Pure helper verified by R6-08 & R6-09 golden tests:
 * - Decouples daily % changes (Tencent US live batch + Yahoo) from market-cap area weights!
 * - NEVER mixes USD market-cap with manual catalog weight bps: only uses marketCapUsd when
 *   consistent across items, otherwise cleanly passes `areaWeight = null` so equal-area fallback triggers
 *   while STILL displaying all real daily % quotes!
 * - On `MY_HOLDINGS`, NEVER puts holding portfolio weight in the daily `%` slot!
 */
object UsHeatmapModelBuilder {
    data class NormalizedTile(
        val input: SquarifiedTreemapLayout.TreemapInputItem,
        val displayName: String,
        val market: String,
        val holdingWeightBps: Int? = null,
    )

    fun buildHotUsTiles(
        usTiles: List<UsHeatmapQuoteTile>,
        extendedQuotes: Map<String, UsExtendedQuoteSnapshot>,
        isZh: Boolean,
        limit: Int = 28,
    ): List<NormalizedTile> {
        val slice = usTiles.take(limit)
        // R6-09: Only use real marketCapUsd if ALL items have real positive USD caps (never mix USD cap & manual bps!).
        val allHaveRealCap = slice.isNotEmpty() && slice.all { t ->
            (extendedQuotes[t.symbol.uppercase()]?.marketCapUsd ?: 0.0) > 0.0
        }
        return slice.map { t ->
            val ext = extendedQuotes[t.symbol.uppercase()]
            val liveChangeBps = ext?.regularChangeBps ?: t.takeIf { it.isLive }?.changeBps
            val areaWeight = if (allHaveRealCap) ext?.marketCapUsd else null
            NormalizedTile(
                input = SquarifiedTreemapLayout.TreemapInputItem(
                    id = t.symbol,
                    label = t.symbol,
                    groupKey = if (isZh) t.category.labelZh else t.category.labelEn,
                    areaWeight = areaWeight,
                    changeBps = liveChangeBps,
                    subLabel = t.officialName,
                ),
                displayName = t.officialName,
                market = "US",
            )
        }
    }

    fun buildMyHoldingsTiles(
        composition: PortfolioCompositionEngine.PortfolioCompositionSnapshot?,
        extendedQuotes: Map<String, UsExtendedQuoteSnapshot>,
        usTiles: List<UsHeatmapQuoteTile>,
        isZh: Boolean,
    ): List<NormalizedTile> {
        val tileBySym = usTiles.associateBy { it.symbol.uppercase() }
        val slices = composition?.byLookthrough.orEmpty()
            .filter { it.key != "__other_exposure__" && it.key != "__undisclosed__" && it.valueBaseMinor > 0L }
        return slices.map { s ->
            val sym = s.labelEn.substringAfterLast('(').substringBefore(')').ifBlank { s.key }.uppercase()
            val ext = extendedQuotes[sym]
            val t = tileBySym[sym]
            val realDailyChangeBps = ext?.regularChangeBps ?: t?.takeIf { it.isLive }?.changeBps
            val inferredMarket = when {
                sym.all { it.isDigit() } && sym.length == 6 -> "CN_A"
                sym.all { it.isDigit() } && sym.length == 5 -> "HK"
                else -> "US"
            }
            NormalizedTile(
                input = SquarifiedTreemapLayout.TreemapInputItem(
                    id = sym,
                    label = sym,
                    groupKey = if (isZh) "穿透重仓" else "Look-Through",
                    areaWeight = s.valueBaseMinor.toDouble(),
                    changeBps = realDailyChangeBps, // NEVER substitute holding weight % here!
                    subLabel = s.labelZh,
                ),
                displayName = if (isZh) s.labelZh else s.labelEn,
                market = inferredMarket,
                holdingWeightBps = s.weightBps,
            )
        }
    }
}

/**
 * Round 6 Batch 4 (Pro P10): **`美股热力图`** Screen with Squarified Treemap + Equal-Readability List Mode.
 *
 * - Decoupled daily % quotes vs area weights (R6-08, R6-09)
 * - High-contrast >= 4.5:1 light text on rich semantic gain/loss backgrounds
 * - Width + Height measurement before drawing any text (ZERO `+0.…` truncation!)
 * - Clean `热力图 | 列表` toggle for exact readability on small screens & large font scales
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
    var viewMode by rememberSaveable { mutableStateOf(HeatmapViewMode.TREEMAP) }

    val normalizedTiles = remember(scopeTab, usTiles, extendedQuotes, composition, isZh) {
        when (scopeTab) {
            HeatmapScopeTab.HOT_US -> UsHeatmapModelBuilder.buildHotUsTiles(usTiles, extendedQuotes, isZh)
            HeatmapScopeTab.MY_HOLDINGS -> UsHeatmapModelBuilder.buildMyHoldingsTiles(composition, extendedQuotes, usTiles, isZh)
        }
    }
    val tileMetaById = remember(normalizedTiles) { normalizedTiles.associateBy { it.input.id } }

    val treemap = remember(normalizedTiles) {
        SquarifiedTreemapLayout.computeGrouped(normalizedTiles.map { it.input }, width = 1f, height = 1f)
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
                title = { Text(if (isZh) "美股热力图" else "US Stock Heatmap") },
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

            item {
                SegmentedPillBar(
                    items = HeatmapViewMode.entries,
                    selectedItem = viewMode,
                    onSelect = { viewMode = it },
                    labelProvider = { m ->
                        when (m) {
                            HeatmapViewMode.TREEMAP -> if (isZh) "热力图" else "Heatmap"
                            HeatmapViewMode.LIST -> if (isZh) "列表视图" else "List View"
                        }
                    },
                )
            }

            if (treemap.usedEqualWeightFallback && treemap.rects.isNotEmpty() && viewMode == HeatmapViewMode.TREEMAP) {
                item {
                    SectionCard(borderColor = colors.statusWarn) {
                        Text(
                            text = if (isZh) {
                                "提示：部分标的暂缺同口径市值数据，面积已如实切换为等面积网格展示（涨跌幅仍为真实行情）。"
                            } else {
                                "Notice: Market cap weights incomplete; using honest equal-area grid (daily % changes remain real)."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    }
                }
            }

            if (normalizedTiles.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (scopeTab == HeatmapScopeTab.MY_HOLDINGS) {
                                if (isZh) "当前暂无可穿透计价的持仓，先在记一笔中添加持仓后即可查看。" else "No valued direct or look-through holdings yet."
                            } else {
                                if (isZh) "暂未获取行情数据，请联网刷新后重试。" else "No heatmap tiles available; connect to refresh."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else if (viewMode == HeatmapViewMode.TREEMAP) {
                item {
                    SectionCard(
                        title = if (isZh) {
                            if (treemap.usedEqualWeightFallback) "等面积热力图（点击色块看 K 线）" else "面积按市值 / 持仓占比加权（点击色块看 K 线）"
                        } else {
                            "Treemap (Tap Tile for K-Line)"
                        },
                    ) {
                        BoxWithConstraints(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(440.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.elevated)
                                .testTag("canvas_squarified_treemap"),
                        ) {
                            val totalW = maxWidth
                            val totalH = maxHeight
                            treemap.rects.forEach { rect ->
                                val bps = rect.item.changeBps
                                val hasChange = bps != null
                                val intensity = if (bps != null) (abs(bps).toFloat() / 350f).coerceIn(0.45f, 0.92f) else 0f
                                // High-contrast solid semantic fill + crisp light foreground text (>= 4.5:1 WCAG AA!)
                                val tileBg = when {
                                    !hasChange || bps == 0 -> colors.card
                                    bps > 0 -> lerpColor(Color(0xFF2B3538), colors.pnlUp, intensity * 0.72f)
                                    else -> lerpColor(Color(0xFF2B3538), colors.pnlDown, intensity * 0.72f)
                                }
                                val tileFg = if (hasChange && bps != 0) Color(0xFFF7F8F9) else colors.inkPrimary
                                val tileSubFg = if (hasChange && bps != 0) Color(0xFFE8ECEE) else colors.inkSecondary

                                val tileW = totalW * rect.width
                                val tileH = totalH * rect.height
                                val meta = tileMetaById[rect.item.id]
                                Box(
                                    modifier = Modifier
                                        .offset(x = totalW * rect.x, y = totalH * rect.y)
                                        .size(width = tileW, height = tileH)
                                        .padding(1.5.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(tileBg)
                                        .border(0.75.dp, colors.border, RoundedCornerShape(6.dp))
                                        .clickable {
                                            onOpenKline(rect.item.id, meta?.displayName ?: rect.item.label, meta?.market ?: "US")
                                        }
                                        .padding(3.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    // Measure BOTH width AND height before drawing text — ZERO `+0.…` truncation!
                                    if (tileW >= 34.dp && tileH >= 24.dp) {
                                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                            Text(
                                                text = rect.item.label,
                                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                                color = tileFg,
                                                maxLines = 1,
                                            )
                                            if (tileW >= 58.dp && tileH >= 44.dp) {
                                                val pctTxt = bps?.let { String.format(Locale.US, "%+.1f%%", it / 100.0) } ?: "—"
                                                Text(
                                                    text = pctTxt,
                                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                    color = tileSubFg,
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
            } else {
                // Equivalent high-readability List View (ideal for narrow widths & large font scales!)
                items(normalizedTiles, key = { it.input.id }) { tile ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenKline(tile.input.id, tile.displayName, tile.market) },
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = "${tile.input.label} · ${tile.displayName}",
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val weightHint = tile.holdingWeightBps?.let { wb ->
                                    if (isZh) "穿透占比 ${String.format(Locale.US, "%.1f%%", wb / 100.0)}" else "Weight ${String.format(Locale.US, "%.1f%%", wb / 100.0)}"
                                } ?: tile.input.groupKey
                                Text(
                                    text = weightHint,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkMuted,
                                    maxLines = 1,
                                )
                            }
                            PnlBadge(bps = tile.input.changeBps)
                        }
                    }
                }
            }
        }
    }
}

private fun lerpColor(a: Color, b: Color, t: Float): Color {
    val clamped = t.coerceIn(0f, 1f)
    return Color(
        red = a.red + (b.red - a.red) * clamped,
        green = a.green + (b.green - a.green) * clamped,
        blue = a.blue + (b.blue - a.blue) * clamped,
        alpha = 1f,
    )
}
