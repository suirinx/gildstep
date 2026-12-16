package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.PortfolioRiskBacktestEngine
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

/**
 * Batch 5 (Pro P9): **组合风险与历史回测 (Portfolio Risk Backtest)** Screen.
 *
 * Strictly separates `真实历史组合` vs `当前权重模拟历史` (mandatory anti-lookahead disclaimer),
 * plots normalized Base-100 Portfolio vs Benchmark pure Compose Canvas curves, and reports
 * CAGR, Annualized Volatility, Max Drawdown (depth/peak/trough/recovery), Sharpe Ratio, & Tracking Error.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PortfolioRiskBacktestScreen(
    viewModel: Round5ProViewModel,
    hideTrendCharts: Boolean,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    LaunchedEffect(Unit) {
        if (state.riskBacktestResult == null) {
            viewModel.runPortfolioRiskBacktest()
        }
    }

    val res = state.riskBacktestResult

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_portfolio_risk_backtest"),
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
                title = { Text(if (isZh) "组合风险回测" else "Portfolio Risk Backtest") },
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
            if (state.isLoadingRiskBacktest) {
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent) }
            }

            // Methodology Switcher (strict separation!)
            item {
                SegmentedPillBar(
                    items = PortfolioRiskBacktestEngine.BacktestMethodology.entries,
                    selectedItem = state.riskMethodology,
                    onSelect = { viewModel.runPortfolioRiskBacktest(methodology = it) },
                    labelProvider = { m ->
                        when (m) {
                            PortfolioRiskBacktestEngine.BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO ->
                                if (isZh) "真实历史组合" else "Actual History"
                            PortfolioRiskBacktestEngine.BacktestMethodology.CURRENT_WEIGHTS_SIMULATION ->
                                if (isZh) "当前权重模拟历史" else "Current Weights Sim"
                        }
                    },
                )
            }

            // Benchmark Selector (`纳指100 | 标普500 | 沪深300 | 恒生`)
            item {
                SegmentedPillBar(
                    items = listOf("NDX", "SPX", "CSI300", "HSI"),
                    selectedItem = state.riskBenchmarkCode,
                    onSelect = { viewModel.runPortfolioRiskBacktest(benchmarkCode = it) },
                    labelProvider = { b ->
                        when (b) {
                            "NDX" -> if (isZh) "纳指100" else "NDX"
                            "SPX" -> if (isZh) "标普500" else "SPX"
                            "CSI300" -> if (isZh) "沪深300" else "CSI300"
                            else -> if (isZh) "恒生" else "HSI"
                        }
                    },
                )
            }

            if (res != null) {
                // Mandatory anti-lookahead / methodology banner
                item {
                    SectionCard(
                        borderColor = if (res.methodology == PortfolioRiskBacktestEngine.BacktestMethodology.CURRENT_WEIGHTS_SIMULATION) {
                            colors.statusWarn
                        } else {
                            colors.accentBorder
                        },
                    ) {
                        Text(
                            text = if (isZh) res.disclaimerZh else res.disclaimerEn,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (res.methodology == PortfolioRiskBacktestEngine.BacktestMethodology.CURRENT_WEIGHTS_SIMULATION) {
                                colors.statusWarn
                            } else {
                                colors.inkSecondary
                            },
                        )
                    }
                }

                if (!res.isAvailable) {
                    item {
                        SectionCard {
                            Text(
                                text = if (isZh) res.unavailableReasonZh.orEmpty() else res.unavailableReasonEn.orEmpty(),
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.inkMuted,
                            )
                        }
                    }
                } else {
                    // KPI Metrics Grid
                    item {
                        SectionCard(
                            title = if (isZh) "核心风险与收益指标" else "Risk & Return Metrics",
                            subtitle = "${res.startDate} ~ ${res.endDate} · ${res.sampleDays} pts",
                        ) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                RiskKpiCell(if (isZh) "年化 CAGR" else "CAGR", PrivacyFormatters.formatReturnBps(res.cagrBps), Modifier.weight(1f))
                                RiskKpiCell(if (isZh) "年化波动率" else "Ann. Vol", "${"%.2f".format(res.annualizedVolatilityBps / 100.0)}%", Modifier.weight(1f))
                                RiskKpiCell(if (isZh) "夏普比率" else "Sharpe", String.format(Locale.US, "%.2f", res.sharpeRatioX100 / 100.0), Modifier.weight(1f))
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                RiskKpiCell(
                                    label = if (isZh) "最大回撤" else "Max Drawdown",
                                    value = PrivacyFormatters.formatReturnBps(res.maxDrawdown.depthBps),
                                    modifier = Modifier.weight(1f),
                                )
                                RiskKpiCell(
                                    label = if (isZh) "跟踪误差" else "Tracking Err",
                                    value = res.trackingErrorBps?.let { "${"%.2f".format(it / 100.0)}%" } ?: "—",
                                    modifier = Modifier.weight(1f),
                                )
                                RiskKpiCell(
                                    label = if (isZh) "基准收益" else "Benchmark",
                                    value = res.benchmarkReturnBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            if (res.maxDrawdown.peakDate != null && res.maxDrawdown.troughDate != null) {
                                Spacer(modifier = Modifier.height(8.dp))
                                Text(
                                    text = if (isZh) {
                                        "回撤区间：${res.maxDrawdown.peakDate} → ${res.maxDrawdown.troughDate} · 修复：${res.maxDrawdown.recoveryDate ?: "尚未创出新高"}"
                                    } else {
                                        "Drawdown: ${res.maxDrawdown.peakDate} → ${res.maxDrawdown.troughDate} · Recovery: ${res.maxDrawdown.recoveryDate ?: "Not yet recovered"}"
                                    },
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }

                    // Pure Compose Canvas Base-100 Comparison Chart
                    if (!hideTrendCharts && res.series.size >= 2) {
                        item {
                            SectionCard(
                                title = if (isZh) "归一化净值走势（基期 = 100）" else "Normalized Base-100 Curve",
                                subtitle = if (isZh) "金色：我的组合 · 青灰：${res.benchmarkLabelZh}" else "Gold: Portfolio · Slate: ${res.benchmarkLabelEn}",
                            ) {
                                Canvas(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(170.dp)
                                        .testTag("canvas_risk_backtest_base100"),
                                ) {
                                    val allVals = res.series.flatMap { listOfNotNull(it.portfolioIndex, it.benchmarkIndex) }
                                    val minV = (allVals.minOrNull() ?: 90.0) * 0.98
                                    val maxV = (allVals.maxOrNull() ?: 110.0) * 1.02
                                    val span = (maxV - minV).coerceAtLeast(1.0)
                                    val baseY = size.height * (1f - ((100.0 - minV) / span).toFloat().coerceIn(0f, 1f))
                                    drawLine(colors.borderStrong, Offset(0f, baseY), Offset(size.width, baseY), strokeWidth = 1f)

                                    val pPath = Path()
                                    val bPath = Path()
                                    var bStarted = false
                                    res.series.forEachIndexed { idx, pt ->
                                        val x = (idx.toFloat() / (res.series.size - 1).toFloat()) * size.width
                                        val py = size.height * (1f - ((pt.portfolioIndex - minV) / span).toFloat().coerceIn(0f, 1f))
                                        if (idx == 0) pPath.moveTo(x, py) else pPath.lineTo(x, py)
                                        pt.benchmarkIndex?.let { bv ->
                                            val by = size.height * (1f - ((bv - minV) / span).toFloat().coerceIn(0f, 1f))
                                            if (!bStarted) {
                                                bPath.moveTo(x, by); bStarted = true
                                            } else {
                                                bPath.lineTo(x, by)
                                            }
                                        }
                                    }
                                    if (bStarted) {
                                        drawPath(bPath, color = colors.series4, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
                                    }
                                    drawPath(pPath, color = colors.accent, style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round))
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
private fun RiskKpiCell(label: String, value: String, modifier: Modifier = Modifier) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(8.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Spacer(modifier = Modifier.height(3.dp))
            Text(value, style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold), color = colors.inkPrimary)
        }
    }
}
