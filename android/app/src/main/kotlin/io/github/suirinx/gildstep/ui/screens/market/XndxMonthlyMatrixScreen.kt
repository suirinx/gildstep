package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.market.MatrixMethodology
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

/**
 * Round 6 Batch 4: **`月度涨跌`** Matrix Screen:
 * - Defaults to **`纳指100 (^NDX)`** (reliable full multi-decade history!), alongside
 *   **`标普500 (^GSPC)`**, explicitly labeled **`纳指ETF复权 (QQQ)`** (`adjclose`), and **`全收益 (^XNDX)`**
 *   (honest unavailable notice if `< 2` bars, NEVER substituted!).
 * - Window-scoped statistics (`近5年 | 近10年 | 近20年 | 全部`) recomputed dynamically over visible rows (R6-07)!
 * - Blank gaps preserved (`—`), empty months show `—` (NEVER `0%`), incomplete partial years excluded from annual return!
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun XndxMonthlyMatrixScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var windowYears by rememberSaveable { mutableIntStateOf(10) } // 5, 10, 20, 999 (ALL)
    val horizontalScroll = rememberScrollState()
    val statsCalculator = remember { Round5MarketFeedService() }

    LaunchedEffect(Unit) {
        if (state.monthlyMatrix == null) {
            viewModel.loadMonthlyMatrix("^NDX")
        }
    }

    val matrix = state.monthlyMatrix
    val visibleRows = remember(matrix?.rows, windowYears) {
        val all = matrix?.rows.orEmpty()
        if (windowYears >= 100) all else all.take(windowYears)
    }
    // R6-07: Window-scoped statistics strictly match the selected 5Y / 10Y / 20Y / ALL rows!
    val windowScopedStats = remember(visibleRows) {
        statsCalculator.computeStatsForRows(visibleRows)
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_xndx_monthly_matrix"),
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
                title = { Text(if (isZh) "历年月度涨跌" else "Monthly Returns Matrix") },
                actions = {
                    IconButton(onClick = { viewModel.loadMonthlyMatrix(state.selectedMatrixSymbol) }, modifier = Modifier.size(48.dp)) {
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
            if (state.isLoadingMatrix) {
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent, trackColor = colors.elevated) }
            }

            // Symbol Switcher: ^NDX (Default) | ^GSPC | QQQ (ETF Adj) | ^XNDX (Total Return)
            item {
                SegmentedPillBar(
                    items = listOf("^NDX", "^GSPC", "QQQ", "^XNDX"),
                    selectedItem = state.selectedMatrixSymbol,
                    onSelect = { viewModel.loadMonthlyMatrix(it) },
                    labelProvider = { sym ->
                        when (sym) {
                            "^NDX" -> if (isZh) "纳指100" else "NDX"
                            "^GSPC" -> if (isZh) "标普500" else "SPX"
                            "QQQ" -> if (isZh) "QQQ复权" else "QQQ Adj"
                            else -> if (isZh) "XNDX全收益" else "XNDX TR"
                        }
                    },
                )
            }

            // Window Filter (5Y / 10Y / 20Y / ALL)
            item {
                SegmentedPillBar(
                    items = listOf(5, 10, 20, 999),
                    selectedItem = windowYears,
                    onSelect = { windowYears = it },
                    labelProvider = { y ->
                        when (y) {
                            5 -> if (isZh) "近5年" else "5Y"
                            10 -> if (isZh) "近10年" else "10Y"
                            20 -> if (isZh) "近20年" else "20Y"
                            else -> if (isZh) "全部" else "ALL"
                        }
                    },
                )
            }

            if (matrix == null || matrix.dataQuality == DataQuality.UNAVAILABLE) {
                item {
                    SectionCard(
                        title = matrix?.let { if (isZh) it.titleZh else it.titleEn } ?: state.selectedMatrixSymbol,
                        borderColor = colors.statusWarn,
                    ) {
                        Text(
                            text = if (isZh) {
                                matrix?.errorZh ?: "暂未获取到该指数的月度表现，请联网后点击刷新重试。"
                            } else {
                                matrix?.errorEn ?: "Connect and tap refresh to load real monthly returns."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            } else {
                // Methodology Banner
                item {
                    SectionCard(
                        title = if (isZh) matrix.titleZh else matrix.titleEn,
                        trailing = {
                            StatusPill(
                                text = if (isZh) matrix.methodology.labelZh else matrix.methodology.labelEn,
                                color = if (matrix.methodology != MatrixMethodology.PRICE_RETURN) colors.accent else colors.inkSecondary,
                                backgroundColor = if (matrix.methodology != MatrixMethodology.PRICE_RETURN) colors.accentSoft else colors.elevated,
                            )
                        },
                    ) {
                        Text(
                            text = if (isZh) {
                                "左侧「年份 + 年度」固定冻结，右侧 1–12 月可横向滑动；缺失月份严格留空（—），不跨缺口计算。"
                            } else {
                                "Year & Annual stay frozen on the left; scroll months 1–12 horizontally. Missing months stay blank (—)."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                }

                // Sticky Frozen Left (`年份` + `年度`) + Scrollable Months 1..12
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("table_xndx_sticky_matrix"),
                    ) {
                        Row(modifier = Modifier.fillMaxWidth().padding(8.dp)) {
                            // FROZEN LEFT COLUMN: Year + Annual Return
                            Column(
                                modifier = Modifier.width(124.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(modifier = Modifier.height(28.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = if (isZh) "年份" else "Year",
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkMuted,
                                        modifier = Modifier.width(56.dp),
                                    )
                                    Text(
                                        text = if (isZh) "年度" else "Annual",
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                        color = colors.inkMuted,
                                        modifier = Modifier.width(68.dp),
                                        textAlign = TextAlign.End,
                                    )
                                }
                                visibleRows.forEach { row ->
                                    if (row.isYtd) {
                                        HorizontalDivider(color = colors.accentBorder)
                                    }
                                    Row(
                                        modifier = Modifier.height(30.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        val yrText = when {
                                            row.isYtd -> "${row.year}*"
                                            !row.isCompleteYear -> "${row.year}†"
                                            else -> "${row.year}"
                                        }
                                        Text(
                                            text = yrText,
                                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                            color = if (row.isYtd) colors.accent else colors.inkPrimary,
                                            modifier = Modifier.width(56.dp),
                                        )
                                        MatrixCellText(
                                            bps = row.annualReturnBps,
                                            modifier = Modifier.width(68.dp),
                                        )
                                    }
                                }
                            }

                            // SCROLLABLE RIGHT COLUMNS: Months 1..12
                            Row(
                                modifier = Modifier
                                    .weight(1f)
                                    .horizontalScroll(horizontalScroll),
                            ) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(
                                        modifier = Modifier.height(28.dp),
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        (1..12).forEach { m ->
                                            Text(
                                                text = if (isZh) "${m}月" else "M$m",
                                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                                color = colors.inkMuted,
                                                textAlign = TextAlign.Center,
                                                modifier = Modifier.width(58.dp),
                                            )
                                        }
                                    }
                                    visibleRows.forEach { row ->
                                        if (row.isYtd) {
                                            HorizontalDivider(color = colors.accentBorder)
                                        }
                                        Row(
                                            modifier = Modifier.height(30.dp),
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            row.monthsBps.forEach { bps ->
                                                MatrixCellText(bps = bps, modifier = Modifier.width(58.dp))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 6-Row Window-Scoped Monthly Statistics Table (`样本数`, `上涨率`, `中位数`, `均值`, `最佳月`, `最差月`)
                if (windowScopedStats.isNotEmpty()) {
                    item {
                        val windowLabel = when (windowYears) {
                            5 -> if (isZh) "近5年" else "5Y"
                            10 -> if (isZh) "近10年" else "10Y"
                            20 -> if (isZh) "近20年" else "20Y"
                            else -> if (isZh) "全部年份" else "ALL"
                        }
                        SectionCard(title = if (isZh) "各月份历史统计（$windowLabel）" else "Monthly Stats ($windowLabel)") {
                            Row(modifier = Modifier.fillMaxWidth()) {
                                Column(modifier = Modifier.width(74.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text("", style = MaterialTheme.typography.labelSmall, modifier = Modifier.height(22.dp))
                                    listOf(
                                        if (isZh) "样本数" else "Count",
                                        if (isZh) "上涨率" else "Win %",
                                        if (isZh) "中位数" else "Median",
                                        if (isZh) "均值" else "Mean",
                                        if (isZh) "最佳月" else "Best",
                                        if (isZh) "最差月" else "Worst",
                                    ).forEach { lbl ->
                                        Text(
                                            text = lbl,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                            modifier = Modifier.height(22.dp),
                                        )
                                    }
                                }
                                Row(modifier = Modifier.weight(1f).horizontalScroll(horizontalScroll)) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        windowScopedStats.forEach { st ->
                                            Column(
                                                modifier = Modifier.width(58.dp),
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(
                                                    text = if (isZh) "${st.month}月" else "M${st.month}",
                                                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                                    color = colors.inkPrimary,
                                                    modifier = Modifier.height(22.dp),
                                                )
                                                Text("${st.sampleCount}", style = GildstepType.tabularLabel, color = colors.inkSecondary, modifier = Modifier.height(22.dp))
                                                Text(st.upRatePct?.let { "$it%" } ?: "—", style = GildstepType.tabularLabel, color = colors.inkPrimary, modifier = Modifier.height(22.dp))
                                                Text(formatOptionalPct(st.medianBps), style = GildstepType.tabularLabel, color = st.medianBps?.let { colors.pnlColor(it) } ?: colors.inkMuted, modifier = Modifier.height(22.dp))
                                                Text(formatOptionalPct(st.meanBps), style = GildstepType.tabularLabel, color = st.meanBps?.let { colors.pnlColor(it) } ?: colors.inkMuted, modifier = Modifier.height(22.dp))
                                                Text(formatOptionalPct(st.bestBps), style = GildstepType.tabularLabel, color = if (st.bestBps != null) colors.pnlUp else colors.inkMuted, modifier = Modifier.height(22.dp))
                                                Text(formatOptionalPct(st.worstBps), style = GildstepType.tabularLabel, color = if (st.worstBps != null) colors.pnlDown else colors.inkMuted, modifier = Modifier.height(22.dp))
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

@Composable
private fun MatrixCellText(bps: Int?, modifier: Modifier = Modifier) {
    val colors = GildstepThemeTokens.colors
    val bg = when {
        bps == null -> colors.elevated.copy(alpha = 0.45f)
        bps > 0 -> colors.pnlUp.copy(alpha = 0.14f)
        bps < 0 -> colors.pnlDown.copy(alpha = 0.14f)
        else -> colors.elevated
    }
    Box(
        modifier = modifier
            .height(26.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(bg),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = formatOptionalPct(bps),
            style = GildstepType.tabularLabel,
            color = bps?.let { colors.pnlColor(it) } ?: colors.inkMuted,
            maxLines = 1,
        )
    }
}

private fun formatOptionalPct(bps: Int?): String =
    bps?.let { String.format(Locale.US, "%+.1f%%", it / 100.0) } ?: "—"
