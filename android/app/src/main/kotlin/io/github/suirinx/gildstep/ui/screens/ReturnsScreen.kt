package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.ReturnAttributionWaterfallCard
import io.github.suirinx.gildstep.ui.components.ReturnCalendarSection
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAttributionBucket
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.ReturnWindow
import io.github.suirinx.gildstep.viewmodel.ReturnsViewModel

@Composable
fun ReturnsScreen(
    viewModel: ReturnsViewModel,
    privacyMasked: Boolean,
    hideTrendCharts: Boolean = false,
    listState: LazyListState = rememberLazyListState(),
    onOpenDeepAnalytics: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    LazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_returns"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Round 7 Wave 2: Single top Scope bar (1W..ALL moved cleanly inside the Return Metrics card header!)
        item {
            SegmentedPillBar(
                items = listOf(PortfolioScope.INVESTMENT, PortfolioScope.NET_WORTH),
                selectedItem = state.scope,
                onSelect = { viewModel.setScope(it) },
                labelProvider = { scope ->
                    when (scope) {
                        PortfolioScope.INVESTMENT -> stringResource(R.string.scope_investment)
                        PortfolioScope.NET_WORTH -> stringResource(R.string.scope_net_worth)
                    }
                },
            )
        }

        // v1.4 Deep Analytics Entry (TWRR vs MWRR + Benchmarks + 3-Factor + Dividends + What-If)
        item {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onOpenDeepAnalytics),
                shape = RoundedCornerShape(14.dp),
                color = colors.accentSoft,
                border = BorderStroke(1.dp, colors.accentBorder),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = if (isZh) "进入深度投资分析中心" else "Open Deep Investment Analytics",
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.accent,
                        )
                        Text(
                            text = if (isZh) "TWRR/MWRR 基准对比 · 三因子精确归因 · 分红日历与 YoC · What-If 压力测试" else "Benchmark Overlay · 3-Factor Attribution · Dividend YoC · What-If Sandbox",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                    Text(
                        text = if (isZh) "打开" else "Open",
                        style = MaterialTheme.typography.labelLarge,
                        color = colors.accent,
                    )
                }
            }
        }

        // C10: Linked Today / Monthly / Annual P&L KPI Strip
        item {
            SectionCard(title = if (isZh) "当日 / 本月 / 本年盈亏" else "Today / Month / Year P&L") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    PnlKpiBox(
                        label = if (isZh) "今日盈亏" else "Today",
                        amountMinor = state.todayPnlBaseMinor,
                        currency = state.baseCurrency,
                        privacyMasked = privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                    PnlKpiBox(
                        label = if (isZh) "本月盈亏" else "This Month",
                        amountMinor = state.monthPnlBaseMinor,
                        currency = state.baseCurrency,
                        privacyMasked = privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                    PnlKpiBox(
                        label = if (isZh) "今年盈亏" else "This Year",
                        amountMinor = state.yearPnlBaseMinor,
                        currency = state.baseCurrency,
                        privacyMasked = privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        // TWR & Cash-Flow-Gated XIRR Card (with integrated 1W..ALL period selector in header!)
        item {
            SectionCard(title = stringResource(R.string.returns_title)) {
                SegmentedPillBar(
                    items = ReturnWindow.entries,
                    selectedItem = state.window,
                    onSelect = { viewModel.setWindow(it) },
                    labelProvider = { w -> if (isZh) w.labelZh else w.labelEn },
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Surface(
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.border),
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(
                                text = stringResource(R.string.returns_twr),
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            PnlBadge(bps = state.twrBps)
                        }
                    }

                    val xirr = state.xirrResult
                    Surface(
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(12.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.border),
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(
                                text = stringResource(R.string.returns_xirr),
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            if (xirr != null && xirr.available && xirr.xirrBps != null) {
                                PnlBadge(bps = xirr.xirrBps)
                            } else {
                                Text(
                                    text = PrivacyFormatters.PLACEHOLDER_EMPTY,
                                    style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }
                }

                // Plain-language explanation whenever XIRR is hidden for incomplete cash flows
                val xirrHidden = state.xirrResult?.takeIf { !it.available }
                if (xirrHidden != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = if (isZh) {
                            xirrHidden.explanationZh ?: xirrHidden.explanationEn.orEmpty()
                        } else {
                            xirrHidden.explanationEn ?: xirrHidden.explanationZh.orEmpty()
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                }

                // P0-07: Explicit warning whenever historical FX is missing for foreign-currency cash flows
                if (state.missingFxCashflowCurrencies.isNotEmpty()) {
                    val missingList = state.missingFxCashflowCurrencies.sorted().joinToString(" / ")
                    Spacer(modifier = Modifier.height(10.dp))
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.statusWarnSoft,
                        border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.45f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("banner_returns_missing_fx"),
                    ) {
                        Text(
                            text = if (isZh) {
                                "缺少 $missingList 历史汇率，相关外币资金进出暂无法折算为 ${state.baseCurrency}（未静默丢弃），请联网刷新汇率后核对收益率。"
                            } else {
                                "Missing historical FX for $missingList; affected cash flows cannot be converted to ${state.baseCurrency} yet. Refresh FX online."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }
        }

        // Plain-Language Return Attribution Waterfall
        state.waterfall?.let { wf ->
            item {
                ReturnAttributionWaterfallCard(
                    waterfall = wf,
                    privacyMasked = privacyMasked,
                    onSelectBucket = { key ->
                        val next = if (state.selectedDrilldownBucketKey == key) null else key
                        viewModel.selectDrilldownBucket(next)
                    },
                )
            }

            state.selectedDrilldownBucketKey?.let { selectedKey ->
                val bucket = wf.buckets.firstOrNull { it.key == selectedKey }
                if (bucket != null) {
                    val count = bucket.drilldownEventIds.size
                    item {
                        SectionCard(
                            title = localizedAttributionBucket(selectedKey, isZh),
                            subtitle = if (isZh) "关联 $count 笔账本流水" else "$count linked ledger record(s)",
                        ) {
                            Text(
                                text = if (count == 0) {
                                    if (isZh) "该收益分项暂无关联流水。" else "No contributing entries in this bucket yet."
                                } else {
                                    if (isZh) {
                                        "共包含 $count 笔相关记录，可在“流水”页按类型或日期查看明细。"
                                    } else {
                                        "$count related entries contribute to this bucket. View full details in the Ledger tab."
                                    }
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }
        }

        // C10: Linked Annual Summaries
        if (state.annualSummaries.isNotEmpty()) {
            item {
                SectionCard(title = if (isZh) "年度收益统计" else "Annual Return Summary") {
                    state.annualSummaries.forEachIndexed { idx, yr ->
                        if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column {
                                Text(yr.year, style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                Text(
                                    text = if (isZh) "盈 ${yr.winDays} 天 · 亏 ${yr.lossDays} 天" else "${yr.winDays}W / ${yr.lossDays}L",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkMuted,
                                )
                            }
                            PnlBadge(
                                bps = yr.returnBps,
                                amountMinor = yr.pnlBaseMinor,
                                currency = state.baseCurrency,
                                privacyMasked = privacyMasked,
                            )
                        }
                    }
                }
            }
        }

        // Full-History Daily Return Calendar
        if (state.calendarMonths.isNotEmpty()) {
            item {
                ReturnCalendarSection(
                    months = state.calendarMonths,
                    currency = state.baseCurrency,
                    privacyMasked = privacyMasked,
                )
            }
        }
    }
}

@Composable
private fun PnlKpiBox(
    label: String,
    amountMinor: Long?,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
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
            MaskedAmountText(
                amountMinor = amountMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                signed = true,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                color = colors.pnlColor(amountMinor ?: 0L),
                animated = false,
                autoResize = true,
            )
        }
    }
}
