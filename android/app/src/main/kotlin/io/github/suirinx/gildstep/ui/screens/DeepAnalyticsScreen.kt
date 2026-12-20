package io.github.suirinx.gildstep.ui.screens

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DividendCalendarResult
import io.github.suirinx.gildstep.domain.analytics.DividendTaxPreset
import io.github.suirinx.gildstep.domain.analytics.LumpSumVsDcaResult
import io.github.suirinx.gildstep.domain.analytics.StressTestResult
import io.github.suirinx.gildstep.domain.analytics.WhatIfStressEngine
import io.github.suirinx.gildstep.domain.ledger.BenchmarkOverlayPoint
import io.github.suirinx.gildstep.domain.ledger.BenchmarkOverlayResult
import io.github.suirinx.gildstep.domain.ledger.PeriodThreeFactorAttributionResult
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.ledger.TwrrMwrrComparison
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.DeepAnalyticsTab
import io.github.suirinx.gildstep.viewmodel.DeepAnalyticsUiState
import io.github.suirinx.gildstep.viewmodel.DeepAnalyticsViewModel
import java.util.Locale
import kotlin.math.abs

@Composable
fun DeepAnalyticsScreen(
    viewModel: DeepAnalyticsViewModel,
    privacyMasked: Boolean,
    isZh: Boolean,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsState()
    val colors = GildstepThemeTokens.colors

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvas),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(
                    imageVector = GildstepIcons.ArrowBack,
                    contentDescription = if (isZh) "返回" else "Back",
                    tint = colors.inkPrimary,
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isZh) "深度投资分析" else "Deep Investment Analytics",
                    style = MaterialTheme.typography.headlineSmall,
                    color = colors.inkPrimary,
                )
                Text(
                    text = if (isZh) "基准对比 · 三因子归因 · 分红日历 · What-If 沙盒" else "Benchmark · 3-Factor · Dividends · What-If",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val tabs = listOf(
                Triple(DeepAnalyticsTab.BENCHMARK, if (isZh) "TWRR / 基准" else "TWRR / Benchmark", GildstepIcons.ShowChart),
                Triple(DeepAnalyticsTab.ATTRIBUTION, if (isZh) "三因子归因" else "3-Factor Attribution", GildstepIcons.PieChart),
                Triple(DeepAnalyticsTab.DIVIDENDS, if (isZh) "分红日历 / YoC" else "Dividends / YoC", GildstepIcons.CalendarMonth),
                Triple(DeepAnalyticsTab.WHAT_IF, if (isZh) "What-If 沙盒" else "What-If Sandbox", GildstepIcons.Shield),
            )
            for ((tab, label, icon) in tabs) {
                FilterChip(
                    selected = state.activeTab == tab,
                    onClick = { viewModel.selectTab(tab) },
                    label = { Text(label, maxLines = 1) },
                    leadingIcon = { Icon(icon, contentDescription = null, modifier = Modifier.size(16.dp)) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = colors.accentSoft,
                        selectedLabelColor = colors.accent,
                        selectedLeadingIconColor = colors.accent,
                    ),
                )
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            when (state.activeTab) {
                DeepAnalyticsTab.BENCHMARK -> item {
                    BenchmarkOverlaySection(
                        state = state,
                        isZh = isZh,
                        onSelectBenchmark = viewModel::selectBenchmark,
                    )
                }

                DeepAnalyticsTab.ATTRIBUTION -> item {
                    ThreeFactorAttributionSection(
                        result = state.threeFactorAttribution,
                        privacyMasked = privacyMasked,
                        isZh = isZh,
                    )
                }

                DeepAnalyticsTab.DIVIDENDS -> item {
                    DividendCalendarSection(
                        calendar = state.dividendCalendar,
                        selectedPreset = state.selectedTaxPreset,
                        privacyMasked = privacyMasked,
                        isZh = isZh,
                        onSelectPreset = viewModel::selectTaxPreset,
                    )
                }

                DeepAnalyticsTab.WHAT_IF -> item {
                    WhatIfSandboxSection(
                        state = state,
                        privacyMasked = privacyMasked,
                        isZh = isZh,
                        onSelectScenario = viewModel::selectStressScenario,
                        onUpdateCustomShocks = viewModel::updateCustomStressShocks,
                        onUpdateDcaParams = viewModel::updateDcaParams,
                    )
                }
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
    }
}

@Composable
private fun AnalyticsSurfaceCard(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            content()
        }
    }
}

@Composable
private fun BenchmarkOverlaySection(
    state: DeepAnalyticsUiState,
    isZh: Boolean,
    onSelectBenchmark: (String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val overlay: BenchmarkOverlayResult? = state.benchmarkOverlay
    val cmp: TwrrMwrrComparison? = state.twrrVsMwrr

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        AnalyticsSurfaceCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (isZh) "TWRR 基准对比 (Base = 100)" else "TWRR Benchmark Overlay (Base = 100)",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.inkPrimary,
                )
                Icon(GildstepIcons.ShowChart, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
            }

            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (bm in ReturnsCalculator.CANONICAL_OVERLAY_BENCHMARKS) {
                    FilterChip(
                        selected = state.selectedBenchmarkSymbol == bm.symbol,
                        onClick = { onSelectBenchmark(bm.symbol) },
                        label = { Text(if (isZh) "${bm.nameZh} (${bm.symbol})" else "${bm.nameEn} (${bm.symbol})") },
                    )
                }
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MetricTile(
                    label = if (isZh) "组合 TWRR" else "Portfolio TWRR",
                    value = formatBpsSafe(overlay?.cumulativeTwrBps),
                    valueColor = overlay?.cumulativeTwrBps?.let { colors.pnlColor(it) } ?: colors.inkSecondary,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = if (isZh) "基准收益" else "Benchmark",
                    value = formatBpsSafe(overlay?.benchmarkReturnBps),
                    valueColor = colors.series2,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = if (isZh) "超额 Alpha" else "Excess Alpha",
                    value = formatBpsSafe(overlay?.excessReturnBps),
                    valueColor = overlay?.excessReturnBps?.let { colors.pnlColor(it) } ?: colors.inkSecondary,
                    modifier = Modifier.weight(1f),
                )
            }

            val pts = overlay?.overlayPoints.orEmpty()
            if (pts.size >= 2) {
                BenchmarkOverlayLineChart(
                    points = pts,
                    portfolioColor = colors.chartPrimary,
                    benchmarkColor = colors.series2,
                    gridColor = colors.border,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(176.dp),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        LegendDot(colors.chartPrimary, if (isZh) "我的组合" else "Portfolio")
                        LegendDot(colors.series2, state.selectedBenchmarkSymbol)
                    }
                    Text(
                        text = if (isZh) {
                            "最大回撤 ${formatBpsMagnitude(overlay?.maxDrawdownBps ?: 0)}"
                        } else {
                            "Max DD ${formatBpsMagnitude(overlay?.maxDrawdownBps ?: 0)}"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                }
            } else {
                Text(
                    text = if (isZh) {
                        "需要至少 2 天连续净值快照与对应基准序列才能绘制对比曲线（可进入演示账本查看 185 天完整走势）。"
                    } else {
                        "At least 2 daily valuation snapshots and benchmark points are needed to draw the overlay (try Demo Sandbox for 185 days)."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkMuted,
                )
            }
        }

        AnalyticsSurfaceCard {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(GildstepIcons.Analytics, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                Text(
                    text = if (isZh) "TWRR vs MWRR (XIRR) 择时差分析" else "TWRR vs MWRR (XIRR) Timing Gap",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.inkPrimary,
                )
            }
            val mwrr = cmp?.mwrrResult
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MetricTile(
                    label = if (isZh) "年化 TWRR" else "Ann. TWRR",
                    value = formatBpsSafe(cmp?.annualizedTwrrBps),
                    valueColor = cmp?.annualizedTwrrBps?.let { colors.pnlColor(it) } ?: colors.inkSecondary,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = if (isZh) "资金加权 MWRR" else "MWRR (XIRR)",
                    value = formatBpsSafe(mwrr?.mwrrBps),
                    valueColor = mwrr?.mwrrBps?.let { colors.pnlColor(it) } ?: colors.inkSecondary,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = if (isZh) "择时差 (bps)" else "Timing Gap",
                    value = formatBpsSafe(cmp?.timingGapBps),
                    valueColor = cmp?.timingGapBps?.let { colors.pnlColor(it) } ?: colors.inkSecondary,
                    modifier = Modifier.weight(1f),
                )
            }
            if (mwrr != null && mwrr.status != "ok") {
                val reason = when (mwrr.status) {
                    "incomplete_cashflow_history" -> if (isZh) "快照模式或缺少完整外部现金流记录，XIRR 严格保持隐藏以避免失真。" else "Snapshot mode or incomplete external cashflow history; XIRR gated fail-closed."
                    "too_short" -> if (isZh) "统计跨度不足 7 天 (${mwrr.spanDays} 天)，不展示年化 XIRR。" else "Span under 7 days (${mwrr.spanDays}d); annualized XIRR suppressed."
                    else -> if (isZh) "当前现金流结构无唯一收敛内部收益率。" else "No unique XIRR root for current cashflow structure."
                }
                Text(text = reason, style = MaterialTheme.typography.bodySmall, color = colors.statusWarn)
            }
        }
    }
}

@Composable
private fun BenchmarkOverlayLineChart(
    points: List<BenchmarkOverlayPoint>,
    portfolioColor: Color,
    benchmarkColor: Color,
    gridColor: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val values = buildList {
            for (p in points) {
                p.portfolioBase100?.let { add(it) }
                p.benchmarkBase100?.let { add(it) }
            }
            add(100.0)
        }
        val minVal = (values.minOrNull() ?: 90.0) - 2.0
        val maxVal = (values.maxOrNull() ?: 110.0) + 2.0
        val span = (maxVal - minVal).coerceAtLeast(1.0)
        val w = size.width
        val h = size.height
        val pad = 10f

        fun yFor(v: Double): Float = pad + ((maxVal - v) / span).toFloat() * (h - pad * 2f)
        fun xFor(idx: Int): Float = pad + (idx.toFloat() / (points.size - 1).coerceAtLeast(1)) * (w - pad * 2f)

        // Base-100 horizontal dashed reference
        val y100 = yFor(100.0)
        drawLine(
            color = gridColor,
            start = Offset(pad, y100),
            end = Offset(w - pad, y100),
            strokeWidth = 2f,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f)),
        )

        // Draw benchmark line with gap support
        val bmPath = Path()
        var bmOpen = false
        for (i in points.indices) {
            val v = points[i].benchmarkBase100
            if (v == null) {
                bmOpen = false
            } else {
                val x = xFor(i)
                val y = yFor(v)
                if (!bmOpen) {
                    bmPath.moveTo(x, y)
                    bmOpen = true
                } else {
                    bmPath.lineTo(x, y)
                }
            }
        }
        drawPath(
            path = bmPath,
            color = benchmarkColor,
            style = Stroke(width = 4f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )

        // Draw portfolio line with gap support
        val portPath = Path()
        var portOpen = false
        for (i in points.indices) {
            val v = points[i].portfolioBase100
            if (v == null) {
                portOpen = false
            } else {
                val x = xFor(i)
                val y = yFor(v)
                if (!portOpen) {
                    portPath.moveTo(x, y)
                    portOpen = true
                } else {
                    portPath.lineTo(x, y)
                }
            }
        }
        drawPath(
            path = portPath,
            color = portfolioColor,
            style = Stroke(width = 5.5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

@Composable
private fun ThreeFactorAttributionSection(
    result: PeriodThreeFactorAttributionResult?,
    privacyMasked: Boolean,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    if (result == null) return
    val totals = result.totals

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        AnalyticsSurfaceCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (isZh) "三因子收益归因 (精确守恒)" else "3-Factor Return Attribution",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.inkPrimary,
                )
                if (totals.conservationExact) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Icon(GildstepIcons.CheckCircle, contentDescription = null, tint = colors.statusOk, modifier = Modifier.size(16.dp))
                        Text(
                            text = if (isZh) "0 误差守恒" else "Exact Conservation",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusOk,
                        )
                    }
                }
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AttributionFactorTile(
                    label = if (isZh) "价格贡献" else "Price P&L",
                    amountMinor = totals.pricePnlMinor,
                    currency = result.baseCurrency,
                    privacyMasked = privacyMasked,
                    modifier = Modifier.weight(1f),
                )
                AttributionFactorTile(
                    label = if (isZh) "汇率贡献" else "FX Impact",
                    amountMinor = totals.fxPnlMinor,
                    currency = result.baseCurrency,
                    privacyMasked = privacyMasked,
                    modifier = Modifier.weight(1f),
                )
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AttributionFactorTile(
                    label = if (isZh) "分红净入" else "Net Dividends",
                    amountMinor = totals.dividendNetMinor,
                    currency = result.baseCurrency,
                    privacyMasked = privacyMasked,
                    modifier = Modifier.weight(1f),
                )
                AttributionFactorTile(
                    label = if (isZh) "费用税费" else "Fees",
                    amountMinor = -totals.feeMinor,
                    currency = result.baseCurrency,
                    privacyMasked = privacyMasked,
                    modifier = Modifier.weight(1f),
                )
            }

            HorizontalDivider(color = colors.border)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (isZh) "合计净收益 (价格 + 汇率 + 分红 - 费用)" else "Total P&L (Price + FX + Div - Fee)",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkSecondary,
                )
                MaskedAmountText(
                    amountMinor = totals.totalPnlMinor,
                    currency = result.baseCurrency,
                    privacyMasked = privacyMasked,
                    signed = true,
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.pnlColor(totals.totalPnlMinor),
                )
            }
        }

        AnalyticsSurfaceCard {
            Text(
                text = if (isZh) "分标的归因明细" else "Per-Holding Breakdown",
                style = MaterialTheme.typography.titleMedium,
                color = colors.inkPrimary,
            )
            if (result.holdings.isEmpty()) {
                Text(
                    text = if (isZh) "暂无持仓可用于归因计算。" else "No open holdings for attribution.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkMuted,
                )
            } else {
                result.holdings.forEachIndexed { idx, h ->
                    if (idx > 0) HorizontalDivider(color = colors.border)
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text("${h.symbol} (${h.currency})", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = colors.inkPrimary)
                            MaskedAmountText(
                                amountMinor = h.totalPnlMinor,
                                currency = result.baseCurrency,
                                privacyMasked = privacyMasked,
                                signed = true,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.pnlColor(h.totalPnlMinor),
                            )
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(
                                text = (if (isZh) "价 " else "Px ") + PrivacyFormatters.formatMinorCurrency(h.pricePnlMinor, result.baseCurrency, privacyMasked, signed = true),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                            Text(
                                text = (if (isZh) "汇 " else "FX ") + PrivacyFormatters.formatMinorCurrency(h.fxPnlMinor, result.baseCurrency, privacyMasked, signed = true),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                            Text(
                                text = (if (isZh) "息 " else "Div ") + PrivacyFormatters.formatMinorCurrency(h.dividendNetMinor, result.baseCurrency, privacyMasked, signed = true),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DividendCalendarSection(
    calendar: DividendCalendarResult?,
    selectedPreset: DividendTaxPreset,
    privacyMasked: Boolean,
    isZh: Boolean,
    onSelectPreset: (DividendTaxPreset) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    if (calendar == null) return

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        AnalyticsSurfaceCard {
            Text(
                text = if (isZh) "分红日历与 12 个月被动现金流" else "Dividend Calendar & 12M Cashflow",
                style = MaterialTheme.typography.titleMedium,
                color = colors.inkPrimary,
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Surface(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    color = colors.elevated,
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(if (isZh) "近 12 月已收净额" else "Trailing 12M Net", style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                        MaskedAmountText(
                            amountMinor = calendar.totalReceived12mBaseMinor,
                            currency = calendar.baseCurrency,
                            privacyMasked = privacyMasked,
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.inkPrimary,
                        )
                    }
                }
                Surface(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    color = colors.elevated,
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(if (isZh) "未来 12 月预测净额" else "Forecast 12M Net", style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                        MaskedAmountText(
                            amountMinor = calendar.totalForecast12mNetBaseMinor,
                            currency = calendar.baseCurrency,
                            privacyMasked = privacyMasked,
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.statusOk,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (preset in listOf(
                    DividendTaxPreset.NONE,
                    DividendTaxPreset.US_W8BEN_10,
                    DividendTaxPreset.HK_CONNECT_20,
                    DividendTaxPreset.US_DEFAULT_30,
                )) {
                    FilterChip(
                        selected = selectedPreset == preset,
                        onClick = { onSelectPreset(preset) },
                        label = { Text(if (isZh) preset.labelZh else preset.labelEn) },
                    )
                }
            }

            val buckets = calendar.forward12mBuckets.take(12)
            if (buckets.isNotEmpty()) {
                val maxBucket = buckets.maxOfOrNull { it.totalNetBaseMinor }?.coerceAtLeast(1L) ?: 1L
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(120.dp),
                ) {
                    val barSlot = size.width / buckets.size.coerceAtLeast(1)
                    val barW = (barSlot * 0.56f).coerceAtLeast(6f)
                    val h = size.height - 8f
                    buckets.forEachIndexed { idx, b ->
                        val x = idx * barSlot + (barSlot - barW) / 2f
                        val annH = (b.announcedNetBaseMinor.toFloat() / maxBucket.toFloat()) * h
                        val estH = (b.estimatedNetBaseMinor.toFloat() / maxBucket.toFloat()) * h
                        if (annH > 0f) {
                            drawRoundRect(
                                color = colors.statusOk,
                                topLeft = Offset(x, size.height - annH),
                                size = Size(barW, annH),
                                cornerRadius = CornerRadius(4f, 4f),
                            )
                        }
                        if (estH > 0f) {
                            drawRoundRect(
                                color = colors.accent,
                                topLeft = Offset(x, size.height - annH - estH),
                                size = Size(barW, estH),
                                cornerRadius = CornerRadius(4f, 4f),
                            )
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    LegendDot(colors.statusOk, if (isZh) "已公告分红" else "Announced")
                    LegendDot(colors.accent, if (isZh) "拆分校准预估" else "Estimated (Split-Adj)")
                }
            }
        }

        AnalyticsSurfaceCard {
            Text(
                text = if (isZh) "持仓成本收益率 (Yield on Cost)" else "Yield on Cost (YoC)",
                style = MaterialTheme.typography.titleMedium,
                color = colors.inkPrimary,
            )
            if (calendar.yocSummaries.isEmpty()) {
                Text(
                    text = if (isZh) "暂无历史分红或未来分红公告记录。" else "No trailing or announced dividends yet.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkMuted,
                )
            } else {
                calendar.yocSummaries.forEachIndexed { idx, yoc ->
                    if (idx > 0) HorizontalDivider(color = colors.border)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text("${yoc.symbol} (${yoc.currency})", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = colors.inkPrimary)
                            Text(
                                text = (if (isZh) "TTM 净股息: " else "TTM Net: ") +
                                    PrivacyFormatters.formatMinorCurrency(yoc.ttmRegularNetMinor, yoc.currency, privacyMasked),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(
                                text = if (isZh) "税后 YoC ${formatBpsMagnitude(yoc.yocNetBps)}" else "Net YoC ${formatBpsMagnitude(yoc.yocNetBps)}",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.statusOk,
                            )
                            Text(
                                text = if (isZh) "税前 ${formatBpsMagnitude(yoc.yocGrossBps)}" else "Gross ${formatBpsMagnitude(yoc.yocGrossBps)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WhatIfSandboxSection(
    state: DeepAnalyticsUiState,
    privacyMasked: Boolean,
    isZh: Boolean,
    onSelectScenario: (String) -> Unit,
    onUpdateCustomShocks: (Int, Int, Int, Int) -> Unit,
    onUpdateDcaParams: (Long, Int) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val stress: StressTestResult? = state.stressResult
    val lsDca: LumpSumVsDcaResult? = state.lumpSumVsDca

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        AnalyticsSurfaceCard {
            Text(
                text = if (isZh) "交互式 What-If 压力测试" else "Interactive What-If Stress Test",
                style = MaterialTheme.typography.titleMedium,
                color = colors.inkPrimary,
            )
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (sc in WhatIfStressEngine.BUILTIN_SCENARIOS) {
                    FilterChip(
                        selected = state.selectedScenarioId == sc.scenarioId,
                        onClick = { onSelectScenario(sc.scenarioId) },
                        label = { Text(if (isZh) sc.labelZh else sc.labelEn) },
                    )
                }
            }

            ShockSliderRow(
                label = if (isZh) "美股冲击" else "US Equity Shock",
                bps = state.customUsShockBps,
                range = -6_000..4_000,
                onChanged = { onUpdateCustomShocks(it, state.customCnShockBps, state.customHkShockBps, state.customUsdFxShockBps) },
            )
            ShockSliderRow(
                label = if (isZh) "A股/基金冲击" else "CN Equity/Fund Shock",
                bps = state.customCnShockBps,
                range = -6_000..4_000,
                onChanged = { onUpdateCustomShocks(state.customUsShockBps, it, state.customHkShockBps, state.customUsdFxShockBps) },
            )
            ShockSliderRow(
                label = if (isZh) "港股冲击" else "HK Equity Shock",
                bps = state.customHkShockBps,
                range = -6_000..4_000,
                onChanged = { onUpdateCustomShocks(state.customUsShockBps, state.customCnShockBps, it, state.customUsdFxShockBps) },
            )
            ShockSliderRow(
                label = if (isZh) "美元/港元汇率冲击" else "USD/HKD FX Shock",
                bps = state.customUsdFxShockBps,
                range = -2_000..2_000,
                onChanged = { onUpdateCustomShocks(state.customUsShockBps, state.customCnShockBps, state.customHkShockBps, it) },
            )

            if (stress != null) {
                HorizontalDivider(color = colors.border)
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AttributionFactorTile(
                        label = if (isZh) "冲击后净资产" else "Shocked Net Worth",
                        amountMinor = stress.shockedNetWorthBaseMinor,
                        currency = stress.baseCurrency,
                        privacyMasked = privacyMasked,
                        signed = false,
                        modifier = Modifier.weight(1f),
                    )
                    AttributionFactorTile(
                        label = if (isZh) "净值变动" else "Net Worth Delta",
                        amountMinor = stress.totalDeltaMinor,
                        currency = stress.baseCurrency,
                        privacyMasked = privacyMasked,
                        signed = true,
                        modifier = Modifier.weight(1f),
                    )
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(
                        text = if (isZh) "净值回撤幅度: ${formatBpsSafe(stress.netWorthDeltaBps)}" else "Net Worth Change: ${formatBpsSafe(stress.netWorthDeltaBps)}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = stress.netWorthDeltaBps?.let { colors.pnlColor(it) } ?: colors.inkSecondary,
                    )
                    Text(
                        text = (if (isZh) "冲击后可投资现金: " else "Investable Cash: ") +
                            PrivacyFormatters.formatMinorCurrency(stress.shockedInvestableCashMinor, stress.baseCurrency, privacyMasked),
                        style = MaterialTheme.typography.bodySmall,
                        color = if (stress.triggersCashShortfall) colors.statusDanger else colors.inkSecondary,
                    )
                }
                if (stress.triggersCashShortfall) {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.statusDangerSoft,
                        border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.4f)),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(GildstepIcons.WarningAmber, contentDescription = null, tint = colors.statusDanger, modifier = Modifier.size(18.dp))
                            Text(
                                text = if (isZh) {
                                    "触发流动性缺口预警：该情景下可用现金低于刚性预留支出，建议保留更充裕应急现金。"
                                } else {
                                    "Cash Shortfall Alert: shocked available cash falls below mandatory reserve obligations."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.statusDanger,
                            )
                        }
                    }
                }
            }
        }

        if (lsDca != null) {
            AnalyticsSurfaceCard {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(GildstepIcons.AccountBalanceWallet, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                    Text(
                        text = if (isZh) "一次性投入 vs 分期定投 (DCA) 收敛对比" else "Lump-Sum vs N-Month DCA Convergence",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.inkPrimary,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (months in listOf(3, 6, 12, 24)) {
                        FilterChip(
                            selected = state.dcaMonthsN == months,
                            onClick = { onUpdateDcaParams(state.dcaDeployAmountMajor, months) },
                            label = { Text(if (isZh) "${months}个月定投" else "${months}M DCA") },
                        )
                    }
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AttributionFactorTile(
                        label = if (isZh) "一次性期末总资产" else "Lump-Sum Ending",
                        amountMinor = lsDca.lumpSum.endingTotalBaseMinor,
                        currency = lsDca.baseCurrency,
                        privacyMasked = privacyMasked,
                        signed = false,
                        modifier = Modifier.weight(1f),
                    )
                    AttributionFactorTile(
                        label = if (isZh) "${state.dcaMonthsN}M DCA 期末" else "${state.dcaMonthsN}M DCA Ending",
                        amountMinor = lsDca.dca.endingTotalBaseMinor,
                        currency = lsDca.baseCurrency,
                        privacyMasked = privacyMasked,
                        signed = false,
                        modifier = Modifier.weight(1f),
                    )
                }
                Text(
                    text = if (isZh) {
                        "期末最大偏离度：一次性 ${formatBpsMagnitude(lsDca.lumpSum.finalMaxDriftBps)} vs DCA ${formatBpsMagnitude(lsDca.dca.finalMaxDriftBps)}"
                    } else {
                        "Final Max Drift: Lump-Sum ${formatBpsMagnitude(lsDca.lumpSum.finalMaxDriftBps)} vs DCA ${formatBpsMagnitude(lsDca.dca.finalMaxDriftBps)}"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            }
        }
    }
}

@Composable
private fun ShockSliderRow(
    label: String,
    bps: Int,
    range: IntRange,
    onChanged: (Int) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Column {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
            Text(formatBpsSafe(bps), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = colors.pnlColor(bps))
        }
        Slider(
            value = bps.toFloat(),
            onValueChange = { onChanged((it / 100f).toInt() * 100) },
            valueRange = range.first.toFloat()..range.last.toFloat(),
            colors = SliderDefaults.colors(thumbColor = colors.accent, activeTrackColor = colors.accent),
        )
    }
}

@Composable
private fun MetricTile(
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
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(value, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = valueColor, maxLines = 1)
        }
    }
}

@Composable
private fun AttributionFactorTile(
    label: String,
    amountMinor: Long,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
    signed: Boolean = true,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        color = colors.elevated,
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            MaskedAmountText(
                amountMinor = amountMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                signed = signed,
                style = MaterialTheme.typography.bodyMedium,
                color = if (signed) colors.pnlColor(amountMinor) else colors.inkPrimary,
            )
        }
    }
}

@Composable
private fun LegendDot(color: Color, label: String) {
    val colors = GildstepThemeTokens.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(color))
        Text(label, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
    }
}

private fun formatBpsSafe(bps: Int?): String {
    if (bps == null) return "--"
    val sign = if (bps > 0) "+" else if (bps < 0) "-" else ""
    return String.format(Locale.US, "%s%.2f%%", sign, abs(bps) / 100.0)
}

private fun formatBpsMagnitude(bps: Int?): String {
    if (bps == null) return "--"
    return String.format(Locale.US, "%.2f%%", abs(bps) / 100.0)
}
