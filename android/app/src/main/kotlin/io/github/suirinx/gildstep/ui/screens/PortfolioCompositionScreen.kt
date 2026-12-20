package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

private enum class CompositionDimension {
    PRODUCT_TYPE,
    DIRECTION,
    HOLDING,
    REGION,
    CURRENCY,
    LOOKTHROUGH,
}

/**
 * Round 5 Batch 3: **持仓构成 (Portfolio Composition & Concentration)** Screen.
 *
 * Strictly weighted by actual holding market value (`marketValueBaseMinor`) with pure Compose Canvas
 * Donut Charts (zero third-party charting libs, zero equal-weight distortion).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PortfolioCompositionScreen(
    snapshot: PortfolioCompositionEngine.PortfolioCompositionSnapshot?,
    privacyMasked: Boolean,
    hideTrendCharts: Boolean,
    onBack: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var activeDimension by rememberSaveable { mutableStateOf(CompositionDimension.PRODUCT_TYPE) }

    val slicePalette = listOf(
        colors.series1,
        colors.series2,
        colors.series3,
        colors.series4,
        colors.series5,
        colors.accent,
        colors.sageAccent,
        colors.statusWarn,
    )

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_portfolio_composition"),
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
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(if (isZh) "持仓构成与集中度" else "Portfolio Composition") },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (snapshot == null || snapshot.totalValuedBaseMinor <= 0L) {
                item {
                    SectionCard(title = if (isZh) "暂无可计价持仓" else "No Valued Holdings Yet") {
                        Text(
                            text = if (isZh) {
                                "录入持仓并刷新最新行情/净值后，将按实际持仓市值严格加权生成品种、方向、区域、币种及底层穿透分布。"
                            } else {
                                "Add holdings and refresh quotes/NAVs to view market-value-weighted allocation charts."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else {
                // Top 4 KPIs
                item {
                    SectionCard(
                        title = if (isZh) "核心集中度指标" else "Concentration KPIs",
                        subtitle = if (isZh) {
                            "计价覆盖率 ${"%.0f".format(snapshot.valuationCoverageBps / 100.0)}% · 严格按实际市值加权"
                        } else {
                            "Valuation coverage ${"%.0f".format(snapshot.valuationCoverageBps / 100.0)}% · Strictly market-value weighted"
                        },
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            CompositionKpiTile(
                                label = if (isZh) "当前持仓估值" else "Total Value",
                                valueContent = {
                                    MaskedAmountText(
                                        amountMinor = snapshot.totalValuedBaseMinor,
                                        currency = snapshot.baseCurrency,
                                        privacyMasked = privacyMasked,
                                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkPrimary,
                                        animated = false,
                                    )
                                },
                                modifier = Modifier.weight(1f),
                            )
                            CompositionKpiTile(
                                label = if (isZh) "持有产品数" else "Products",
                                valueContent = {
                                    Text(
                                        text = if (isZh) "${snapshot.productCount} 项" else "${snapshot.productCount}",
                                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkPrimary,
                                    )
                                },
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            CompositionKpiTile(
                                label = if (isZh) "最大单只占比" else "Largest Single",
                                valueContent = {
                                    Text(
                                        text = "${"%.1f".format(snapshot.largestSingleWeightBps / 100.0)}%",
                                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                        color = colors.accent,
                                    )
                                },
                                subLabel = snapshot.largestSingleName,
                                modifier = Modifier.weight(1f),
                            )
                            CompositionKpiTile(
                                label = if (isZh) "Top 3 / Top 5" else "Top 3 / Top 5",
                                valueContent = {
                                    Text(
                                        text = "${"%.1f".format(snapshot.top3ConcentrationBps / 100.0)}% / ${"%.1f".format(snapshot.top5ConcentrationBps / 100.0)}%",
                                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkPrimary,
                                    )
                                },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }

                // Dimension Switcher
                item {
                    SegmentedPillBar(
                        items = CompositionDimension.entries,
                        selectedItem = activeDimension,
                        onSelect = { activeDimension = it },
                        labelProvider = { dim ->
                            when (dim) {
                                CompositionDimension.PRODUCT_TYPE -> if (isZh) "产品类型" else "Type"
                                CompositionDimension.DIRECTION -> if (isZh) "投资方向" else "Theme"
                                CompositionDimension.HOLDING -> if (isZh) "具体持仓" else "Holdings"
                                CompositionDimension.REGION -> if (isZh) "区域分布" else "Region"
                                CompositionDimension.CURRENCY -> if (isZh) "币种" else "Currency"
                                CompositionDimension.LOOKTHROUGH -> if (isZh) "穿透重仓" else "Look-Through"
                            }
                        },
                    )
                }

                val slices = when (activeDimension) {
                    CompositionDimension.PRODUCT_TYPE -> snapshot.byProductType
                    CompositionDimension.DIRECTION -> snapshot.byDirection
                    CompositionDimension.HOLDING -> snapshot.byHolding
                    CompositionDimension.REGION -> snapshot.byRegion
                    CompositionDimension.CURRENCY -> snapshot.byCurrency
                    CompositionDimension.LOOKTHROUGH -> snapshot.byLookthrough
                }

                // Round 6 Addendum #2: Unified Passive Index Exposure Summary when viewing Look-Through
                if (activeDimension == CompositionDimension.LOOKTHROUGH && snapshot.unifiedIndexExposures.isNotEmpty()) {
                    item {
                        SectionCard(
                            title = if (isZh) "同跟踪指数等价合并（完整指数穿透）" else "Unified Passive Index Exposures (Full Look-Through)",
                            subtitle = if (isZh) {
                                "相同被动跟踪指数的场内 ETF 与场外联接自动合并为完整指数敞口，不局限于季报前十重仓。"
                            } else {
                                "Passive ETFs and feeders tracking the same index are unified into full index exposure beyond Top-10 filings."
                            },
                            borderColor = colors.accentBorder,
                        ) {
                            snapshot.unifiedIndexExposures.forEachIndexed { idx, grp ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (isZh) "${grp.labelZh}（完整指数等价）" else "${grp.labelEn} (Full Match)",
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                        )
                                        Text(
                                            text = grp.holdingSymbols.joinToString(" + "),
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            text = "${"%.1f".format(grp.effectiveIndexExposureBps / 100.0)}%",
                                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                            color = colors.accent,
                                        )
                                        MaskedAmountText(
                                            amountMinor = grp.effectiveIndexValueBaseMinor,
                                            currency = snapshot.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                            animated = false,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Pure Compose Canvas Donut Chart + Weighted Breakdown Table
                item {
                    SectionCard(
                        title = when (activeDimension) {
                            CompositionDimension.PRODUCT_TYPE -> if (isZh) "持仓产品类型分布" else "Product Type Allocation"
                            CompositionDimension.DIRECTION -> if (isZh) "投资方向分布" else "Investment Theme Allocation"
                            CompositionDimension.HOLDING -> if (isZh) "具体持仓基金分布" else "Individual Holding Weights"
                            CompositionDimension.REGION -> if (isZh) "区域市场暴露" else "Regional Exposure"
                            CompositionDimension.CURRENCY -> if (isZh) "资产币种分布" else "Currency Exposure"
                            CompositionDimension.LOOKTHROUGH -> if (isZh) "基金穿透重仓分布" else "Underlying Look-Through Exposure"
                        },
                    ) {
                        if (!hideTrendCharts && slices.isNotEmpty()) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(190.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                CompositionDonutCanvas(
                                    slices = slices,
                                    palette = slicePalette,
                                    trackColor = colors.elevated,
                                    modifier = Modifier.size(172.dp),
                                )
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Text(
                                        text = if (isZh) "总计估值" else "Total",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                    )
                                    Text(
                                        text = PrivacyFormatters.formatMinorCurrency(
                                            snapshot.totalValuedBaseMinor,
                                            snapshot.baseCurrency,
                                            privacyMasked,
                                        ),
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkPrimary,
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(12.dp))
                        }

                        slices.forEachIndexed { idx, slice ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 7.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(10.dp)
                                            .clip(CircleShape)
                                            .background(slicePalette[idx % slicePalette.size]),
                                    )
                                    Text(
                                        text = if (isZh) slice.labelZh else slice.labelEn,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Spacer(modifier = Modifier.width(8.dp))
                                Column(horizontalAlignment = Alignment.End) {
                                    Text(
                                        text = "${"%.1f".format(slice.weightBps / 100.0)}%",
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                        color = colors.accent,
                                    )
                                    MaskedAmountText(
                                        amountMinor = slice.valueBaseMinor,
                                        currency = snapshot.baseCurrency,
                                        privacyMasked = privacyMasked,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                        animated = false,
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
private fun CompositionDonutCanvas(
    slices: List<PortfolioCompositionEngine.CompositionSlice>,
    palette: List<Color>,
    trackColor: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val strokeWidth = 22.dp.toPx()
        val inset = strokeWidth / 2f
        val arcSize = Size(size.width - strokeWidth, size.height - strokeWidth)
        val topLeft = Offset(inset, inset)
        val total = slices.sumOf { it.weightBps }.coerceAtLeast(1)

        drawArc(
            color = trackColor,
            startAngle = 0f,
            sweepAngle = 360f,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(width = strokeWidth),
        )

        var startAngle = -90f
        slices.forEachIndexed { idx, slice ->
            val sweep = 360f * (slice.weightBps.toFloat() / total.toFloat())
            if (sweep > 0.5f) {
                drawArc(
                    color = palette[idx % palette.size],
                    startAngle = startAngle,
                    sweepAngle = (sweep - 1.2f).coerceAtLeast(0.5f),
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = strokeWidth, cap = StrokeCap.Butt),
                )
            }
            startAngle += sweep
        }
    }
}

@Composable
private fun CompositionKpiTile(
    label: String,
    valueContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    subLabel: String? = null,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Spacer(modifier = Modifier.height(4.dp))
            valueContent()
            if (!subLabel.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = subLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
