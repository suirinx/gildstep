package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.RestartAlt
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel

/**
 * Round 5 Batch 3: **界面与导航自定义 (UI & Navigation Customization)** Screen.
 *
 * Allows customizing:
 * - Default landing tab (`估值 | 行情 | 账本 | 更多`)
 * - Bottom bar optional tab pins (`行情`, `账本`) while keeping `估值`/`记一笔`/`更多` always reachable
 * - Valuation home module visibility & up/down ordering
 * - `关闭走势图绘制` compact performance switch
 * - 1-tap Reset Default layout
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UiCustomizationScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val prefs = state.preferences
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    val orderedModules = (prefs.overviewModuleOrder + UserPreferences.DEFAULT_OVERVIEW_SECTIONS + "curve").distinct()

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_ui_customization"),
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
                title = { Text(if (isZh) "界面与导航自定义" else "UI & Navigation Customization") },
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
            // Default Landing Tab
            item {
                SectionCard(
                    title = if (isZh) "默认启动页" else "Default Landing Tab",
                    subtitle = if (isZh) "打开星阶时默认停留在哪一个一级页签" else "Which primary tab opens by default on launch",
                ) {
                    SegmentedPillBar(
                        items = listOf("valuation", "market", "book", "more"),
                        selectedItem = prefs.defaultLandingTab,
                        onSelect = { viewModel.setDefaultLandingTab(it) },
                        labelProvider = { tab ->
                            when (tab) {
                                "valuation" -> if (isZh) "估值" else "Valuation"
                                "market" -> if (isZh) "行情" else "Market"
                                "book" -> if (isZh) "账本" else "Book"
                                else -> if (isZh) "更多" else "More"
                            }
                        },
                    )
                }
            }

            // Performance / Chart Toggle
            item {
                SectionCard(title = if (isZh) "性能与精简渲染" else "Compact Performance Mode") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (isZh) "关闭走势图绘制" else "Disable Trend Charts",
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (isZh) "隐藏净值走势图、K线与环形图以提升列表滚动速度" else "Hide trend/K-line/donut canvases for pure tabular speed",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                        Switch(
                            checked = prefs.hideTrendCharts,
                            onCheckedChange = { viewModel.setHideTrendCharts(it) },
                            modifier = Modifier.testTag("switch_ui_hide_trend_charts"),
                        )
                    }
                }
            }

            // Bottom Bar Visibility
            item {
                SectionCard(
                    title = if (isZh) "底部导航栏精简" else "Bottom Navigation Tabs",
                    subtitle = if (isZh) "“估值 / 记一笔 / 更多”固定保留，防止隐藏后无法找到工具入口" else "Valuation, Record, and More remain pinned for safety",
                ) {
                    listOf("market" to (if (isZh) "显示“行情”页签" else "Show Market Tab"), "book" to (if (isZh) "显示“账本”页签" else "Show Book Tab"))
                        .forEachIndexed { idx, (key, label) ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 4.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(label, style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                                Switch(
                                    checked = key !in prefs.hiddenBottomTabs,
                                    onCheckedChange = { viewModel.toggleBottomTabHidden(key) },
                                )
                            }
                        }
                }
            }

            // Valuation Home Module Visibility & Order
            item {
                SectionCard(
                    title = if (isZh) "估值首页模块顺序与开关" else "Valuation Home Modules & Order",
                    subtitle = if (isZh) "顶部 4 项快捷入口始终保留，隐藏卡片不会丢失操作入口" else "Top quick-action pills remain visible even if all cards are hidden",
                ) {
                    orderedModules.forEachIndexed { idx, key ->
                        if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 4.dp))
                        val title = when (key) {
                            "hero_net_worth" -> if (isZh) "总资产与净资产主卡片" else "Net Worth Hero Card"
                            "qdii_reference" -> if (isZh) "今日参考估值卡片" else "Today's Reference Valuation"
                            "official_returns_summary" -> if (isZh) "正式收益摘要卡片" else "Official Returns Summary"
                            "investable_cash" -> if (isZh) "个人真实可投现金" else "True Investable Cash"
                            "top_holdings" -> if (isZh) "持仓估值列表" else "Holdings Valuation List"
                            "recent_activity" -> if (isZh) "近期流水摘要" else "Recent Activity"
                            "market_hub_entry" -> if (isZh) "行情与研究快捷横幅" else "Market Hub Banner"
                            "curve" -> if (isZh) "历史资产走势曲线" else "Asset Trend Curve"
                            else -> key
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.inkPrimary,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(
                                onClick = { viewModel.moveOverviewModule(key, moveUp = true) },
                                enabled = idx > 0,
                                modifier = Modifier.size(40.dp),
                            ) {
                                Icon(Icons.Rounded.ArrowUpward, contentDescription = null, tint = if (idx > 0) colors.inkSecondary else colors.inkMuted.copy(alpha = 0.3f))
                            }
                            IconButton(
                                onClick = { viewModel.moveOverviewModule(key, moveUp = false) },
                                enabled = idx < orderedModules.lastIndex,
                                modifier = Modifier.size(40.dp),
                            ) {
                                Icon(Icons.Rounded.ArrowDownward, contentDescription = null, tint = if (idx < orderedModules.lastIndex) colors.inkSecondary else colors.inkMuted.copy(alpha = 0.3f))
                            }
                            Switch(
                                checked = key in prefs.overviewVisibleSections,
                                onCheckedChange = { viewModel.toggleOverviewSection(key) },
                                modifier = Modifier.testTag("switch_overview_module_$key"),
                            )
                        }
                    }
                }
            }

            // Reset Default Layout
            item {
                OutlinedButton(
                    onClick = { viewModel.resetUiCustomization() },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("btn_reset_ui_customization"),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                ) {
                    Icon(Icons.Rounded.RestartAlt, contentDescription = null, tint = colors.accent)
                    Spacer(modifier = Modifier.size(6.dp))
                    Text(if (isZh) "恢复默认布局与导航" else "Reset Default Layout", color = colors.inkPrimary)
                }
            }
        }
    }
}
