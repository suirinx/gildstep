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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.Analytics
import androidx.compose.material.icons.rounded.AutoGraph
import androidx.compose.material.icons.rounded.Balance
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CompareArrows
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.DonutLarge
import androidx.compose.material.icons.rounded.EventRepeat
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.MenuBook
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens

/**
 * Round 5 Batch 2: Clean 7-Group **更多 (Tools & Settings Hub)** Screen.
 *
 * Permanently replaces the cluttered global top-right `⋮` overflow menu so every investment tool,
 * import pipeline, personal wealth workflow, and customization setting has a clean, thumb-reachable home.
 */
@Composable
fun MoreScreen(
    preferences: UserPreferences,
    privacyMasked: Boolean,
    openConflictCount: Int,
    unreadInboxCount: Int = 0,
    onTogglePrivacy: () -> Unit,
    onToggleHideTrendCharts: (Boolean) -> Unit,
    onTogglePersistentNotification: (Boolean) -> Unit = {},
    onOpenSettings: () -> Unit,
    onOpenSoftwareUpdates: () -> Unit = {},
    onOpenUiCustomization: () -> Unit,
    onOpenFindFund: () -> Unit,
    onOpenOcrImport: () -> Unit,
    onOpenCsvImport: () -> Unit,
    onOpenBrokerConnect: () -> Unit,
    onOpenPlanAutoSip: () -> Unit,
    onOpenPortfolioComposition: () -> Unit,
    onOpenPortfolioRiskBacktest: () -> Unit = {},
    onOpenFundCompare: () -> Unit,
    onOpenValuationCalibration: () -> Unit,
    onOpenDrawdownAlerts: () -> Unit = {},
    onOpenDisclosureInbox: () -> Unit = {},
    onOpenDailyBrief: () -> Unit = {},
    onOpenDisclosures: () -> Unit,
    onOpenDataHealth: () -> Unit,
    onOpenSync: () -> Unit,
    onOpenConflicts: () -> Unit,
    onOpenStrategyRebalance: () -> Unit = onOpenPlanAutoSip,
    onOpenUserManual: () -> Unit = {},
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_more"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Group 1: 常用设置 (Quick Settings)
        item {
            SectionCard(title = if (isZh) "常用设置" else "Quick Settings") {
                MoreToggleRow(
                    icon = Icons.Rounded.Shield,
                    title = if (isZh) "隐私脱敏模式" else "Privacy Mask",
                    subtitle = if (isZh) "隐藏全站金额、份数与盈亏明细" else "Mask balances, quantities, and P&L everywhere",
                    checked = privacyMasked,
                    onCheckedChange = { onTogglePrivacy() },
                    testTag = "more_toggle_privacy",
                )
                HorizontalDivider(color = colors.border)
                MoreToggleRow(
                    icon = Icons.Rounded.AutoGraph,
                    title = if (isZh) "关闭走势图绘制" else "Disable Trend Charts",
                    subtitle = if (isZh) "低功耗紧凑模式，仅展示数值卡片" else "Compact low-overhead numeric mode",
                    checked = preferences.hideTrendCharts,
                    onCheckedChange = onToggleHideTrendCharts,
                    testTag = "more_toggle_hide_charts",
                )
                HorizontalDivider(color = colors.border)
                MoreToggleRow(
                    icon = Icons.Rounded.NotificationsActive,
                    title = if (isZh) "通知栏常驻实时估值" else "Ongoing Live Valuation Ticker",
                    subtitle = if (isZh) "锁屏与隐私脱敏时严格隐藏金额" else "Persistent status bar ticker; lock-screen redacted",
                    checked = preferences.persistentTickerNotification,
                    onCheckedChange = onTogglePersistentNotification,
                    testTag = "more_toggle_live_notification",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.Tune,
                    title = if (isZh) "界面与导航自定义" else "UI & Navigation Customization",
                    subtitle = if (isZh) "默认启动页、模块顺序与底部栏精简" else "Default tab, module order & bottom bar",
                    onClick = onOpenUiCustomization,
                    testTag = "more_item_ui_customization",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.Palette,
                    title = if (isZh) "系统设置" else "Settings",
                    subtitle = if (isZh) "主题、涨跌色、隐私锁与桌面小组件" else "Themes, colors, app lock and widgets",
                    onClick = onOpenSettings,
                    testTag = "more_item_settings",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.SystemUpdate,
                    title = if (isZh) "软件更新" else "Software Updates",
                    subtitle = if (isZh) "检查新版本、校验安装包与查看发布说明" else "Check releases, verify packages & view notes",
                    onClick = onOpenSoftwareUpdates,
                    testTag = "more_item_software_updates",
                )
            }
        }

        // Group 2: 添加与导入 (Add & Import)
        item {
            SectionCard(title = if (isZh) "添加与导入" else "Add & Import") {
                MoreActionRow(
                    icon = Icons.Rounded.Search,
                    title = if (isZh) "搜索添加持仓" else "Search & Add Holding",
                    subtitle = if (isZh) "实时搜索全市场股票、ETF 与基金，或离线截图导入" else "Search stocks, ETFs & funds live, or import via offline OCR",
                    onClick = onOpenFindFund,
                    testTag = "more_item_find_fund",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.DocumentScanner,
                    title = if (isZh) "离线截图 OCR 识别持仓" else "Offline Screenshot OCR Import",
                    subtitle = if (isZh) "端侧离线解析持仓与成交截图，无云端上传" else "On-device offline parser with zero cloud upload",
                    onClick = onOpenOcrImport,
                    testTag = "more_item_ocr_import",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.UploadFile,
                    title = if (isZh) "券商 CSV / TSV 流水导入" else "Broker CSV / TSV Import",
                    subtitle = if (isZh) "内置主流券商模板与自定义映射" else "Built-in broker presets & custom mappings",
                    onClick = onOpenCsvImport,
                    testTag = "more_item_csv_import",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.AccountBalance,
                    title = if (isZh) "券商连接（嘉信 / 盈透）" else "Broker Connections (Schwab / IBKR)",
                    subtitle = if (isZh) "默认只读同步与对账导入；实盘下单（Beta）默认关闭" else "Read-only sync & statements by default; Live Trading (Beta) off",
                    onClick = onOpenBrokerConnect,
                    testTag = "more_item_brokers",
                )
            }
        }

        // Group 3: 投资工具 (Investment Tools)
        item {
            SectionCard(title = if (isZh) "投资工具" else "Investment Tools") {
                MoreActionRow(
                    icon = Icons.Rounded.EventRepeat,
                    title = if (isZh) "自动定投管理与历史回测" else "Auto-SIP Plans & Backtest",
                    subtitle = if (isZh) "多基金日/周/月定投、官方净值自动结算、限额提示" else "Daily/weekly/monthly SIP, official-NAV settlement & backtest",
                    onClick = onOpenPlanAutoSip,
                    testTag = "more_item_auto_sip",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.DonutLarge,
                    title = if (isZh) "持仓构成与集中度" else "Portfolio Composition",
                    subtitle = if (isZh) "按实际市值加权的品种、方向、区域与穿透分布" else "Market-value-weighted type, theme, region & look-through",
                    onClick = onOpenPortfolioComposition,
                    testTag = "more_item_composition",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.AutoGraph,
                    title = if (isZh) "组合风险回测（CAGR / 夏普 / 回撤）" else "Portfolio Risk Backtest",
                    subtitle = if (isZh) "严格区分真实历史组合 vs 当前权重模拟历史" else "Actual historical vs current-weights simulation",
                    onClick = onOpenPortfolioRiskBacktest,
                    testTag = "more_item_risk_backtest",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.CompareArrows,
                    title = if (isZh) "多基金重合度对比（最多10只）" else "Fund Overlap Compare (Up to 10)",
                    subtitle = if (isZh) "重合矩阵、共同重仓股与多季度持仓变化" else "Pairwise overlap matrix & shared top holdings",
                    onClick = onOpenFundCompare,
                    testTag = "more_item_fund_compare",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.Analytics,
                    title = if (isZh) "估值误差复盘与组合校准" else "Valuation Deviation & Calibration",
                    subtitle = if (isZh) "历史估算-官方净值偏差与 10+ 样本门控校准诊断" else "Real estimate-vs-official residuals & diagnostic accordion",
                    onClick = onOpenValuationCalibration,
                    testTag = "more_item_calibration",
                )
            }
        }

        // Group 4: 提醒与报告 (Alerts & Reports)
        item {
            SectionCard(title = if (isZh) "提醒与报告" else "Alerts & Reports") {
                MoreActionRow(
                    icon = Icons.Rounded.Analytics,
                    title = if (isZh) "指数回撤" else "Index Drawdown",
                    subtitle = if (isZh) "查看主要指数距52周高点回撤，按需开启提醒" else "Track 52W peak drawdowns for major indices with optional alerts",
                    onClick = onOpenDrawdownAlerts,
                    testTag = "more_item_drawdown_alerts",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.AccountBalanceWallet,
                    title = if (isZh) "公开披露收件箱${if (unreadInboxCount > 0) " ($unreadInboxCount 未读)" else ""}" else "Disclosure Inbox${if (unreadInboxCount > 0) " ($unreadInboxCount)" else ""}",
                    subtitle = if (isZh) "订阅的 13F 机构与高管披露更新动态" else "Subscribed 13F & Form 4 filing updates",
                    onClick = onOpenDisclosureInbox,
                    testTag = "more_item_disclosure_inbox",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.EventRepeat,
                    title = if (isZh) "每日持仓晨报（隐私保护）" else "Morning Daily Brief",
                    subtitle = if (isZh) "每日收益归因、贡献/拖累基金与纳指波动提示" else "Daily contributors, detractors & benchmark digest",
                    onClick = onOpenDailyBrief,
                    testTag = "more_item_daily_brief",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.AccountBalance,
                    title = if (isZh) "公开披露目录（机构 / 高管 / 议员）" else "Public Disclosures Directory",
                    subtitle = if (isZh) "机构季度持仓 (13F)、高管持股变动 (Form 4) 与议员交易申报" else "22 institutional 13F filers, Form 4 insiders & PTR disclosures",
                    onClick = onOpenDisclosures,
                    testTag = "more_item_disclosures",
                )
            }
        }

        // Group 5: 个人资产管理 (Personal Wealth Management)
        item {
            SectionCard(title = if (isZh) "个人资产管理" else "Personal Wealth") {
                MoreActionRow(
                    icon = Icons.Rounded.Balance,
                    title = if (isZh) "策略配比与再平衡（单标的 / 双模式）" else "Target Strategy & Dual-Mode Rebalance",
                    subtitle = if (isZh) "自定义单标的或资产大类目标比例，全量调仓或纯补仓只买不卖" else "Holding/class targets, index merge, full or buy-only rebalance",
                    onClick = onOpenStrategyRebalance,
                    testTag = "more_item_strategy_rebalance",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.EventRepeat,
                    title = if (isZh) "目标、固定账单与定投计划" else "Goals, Fixed Bills & Auto-SIP",
                    subtitle = if (isZh) "策略配比、再平衡、固定账单与定投目标" else "Strategy targets, rebalance, fixed bills & SIP goals",
                    onClick = onOpenPlanAutoSip,
                    testTag = "more_item_personal_wealth",
                )
            }
        }

        // Group 6: 数据与同步 (Data & Sync)
        item {
            SectionCard(title = if (isZh) "数据与同步" else "Data & Sync") {
                MoreActionRow(
                    icon = Icons.Rounded.HealthAndSafety,
                    title = if (isZh) "数据健康中心（11 项核查）" else "Data Health Center (11 Checks)",
                    subtitle = if (isZh) "缺失行情/汇率一键修复、对账异常与本地备份" else "1-tap quote/FX repair, checks & local backups",
                    onClick = onOpenDataHealth,
                    testTag = "more_item_data_health",
                )
                HorizontalDivider(color = colors.border)
                MoreActionRow(
                    icon = Icons.Rounded.Sync,
                    title = if (isZh) "多端加密同步与加密备份" else "Multi-Device Sync & Encrypted Backup",
                    subtitle = if (isZh) "端到端 XChaCha20 加密，绝不托管明文账本" else "End-to-end encrypted sync & zero-cloud lock-in",
                    onClick = onOpenSync,
                    testTag = "more_item_sync",
                )
                if (openConflictCount > 0) {
                    HorizontalDivider(color = colors.border)
                    MoreActionRow(
                        icon = Icons.Rounded.Warning,
                        title = if (isZh) "同步冲突处理 ($openConflictCount)" else "Sync Conflicts ($openConflictCount)",
                        subtitle = if (isZh) "隔离冲突需要人工确认后合入" else "Quarantined conflicts awaiting review",
                        onClick = onOpenConflicts,
                        testTag = "more_item_conflicts",
                    )
                }
            }
        }

        // Group 7: 关于与指南 (About & User Manual)
        item {
            SectionCard(title = if (isZh) "关于与使用指南" else "About & User Manual") {
                MoreActionRow(
                    icon = Icons.Rounded.MenuBook,
                    title = if (isZh) "星阶使用指南（6 章操作手册）" else "Gildstep User Manual",
                    subtitle = if (isZh) "账本口径、信用卡记账、再平衡与安全恢复速查" else "Scopes, credit cards, rebalance & recovery guide",
                    onClick = onOpenUserManual,
                    testTag = "more_item_user_manual",
                )
                HorizontalDivider(color = colors.border)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Icon(Icons.Rounded.Info, contentDescription = null, tint = colors.accent)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (isZh) "星阶 · Gildstep v${io.github.suirinx.gildstep.BuildConfig.VERSION_NAME}（MIT 开源协议）" else "Gildstep v${io.github.suirinx.gildstep.BuildConfig.VERSION_NAME} (MIT Open Source)",
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = if (isZh) {
                                "账本保存在本机，离线也能记账。基金盘中估值仅供参考，请以公布的净值为准。"
                            } else {
                                "Your ledger works offline. Intraday fund estimates are for reference. Check the published net asset value for the final figure."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MoreActionRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    testTag: String,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .testTag(testTag)
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = colors.accentSoft,
            border = BorderStroke(1.dp, colors.accentBorder),
            modifier = Modifier.size(36.dp),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier.padding(8.dp),
            )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Icon(
            imageVector = Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = colors.inkMuted,
            modifier = Modifier.size(20.dp),
        )
    }
}

@Composable
private fun MoreToggleRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    testTag: String,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = colors.elevated,
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier.size(36.dp),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = colors.inkPrimary,
                modifier = Modifier.padding(8.dp),
            )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            modifier = Modifier.testTag(testTag),
        )
    }
}
