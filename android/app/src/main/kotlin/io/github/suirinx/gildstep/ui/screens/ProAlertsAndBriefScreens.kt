package io.github.suirinx.gildstep.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel

enum class ProAlertsHubTab {
    DRAWDOWN_ALERTS,
    DISCLOSURE_INBOX,
    DAILY_BRIEF,
}

/**
 * Batch 5 (Pro P5 / P6 / P7 / P8): Unified **提醒与持仓日报中心** Screen:
 * 1. `前高回撤提醒` (`ARMED / TRIGGERED` hysteresis on NDX/SPX/DJI + custom watchlist rules)
 * 2. `公开披露动态收件箱` (`全部 | 未读`, 1-tap check subscribed updates, mark read + SEC link)
 * 3. `持仓日报` (time + Nasdaq-100 threshold config, 1-tap generate, structured Daily Brief card with strict Privacy Mask!)
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProAlertsAndBriefScreen(
    viewModel: Round5ProViewModel,
    privacyMasked: Boolean,
    initialTab: ProAlertsHubTab = ProAlertsHubTab.DRAWDOWN_ALERTS,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val context = LocalContext.current

    var activeTab by rememberSaveable(initialTab) { mutableStateOf(initialTab) }
    var inboxFilter by rememberSaveable { mutableStateOf("all") } // "all" | "unread"
    var showAddRuleDialog by rememberSaveable { mutableStateOf(false) }
    var ruleSymbol by rememberSaveable { mutableStateOf("NDX") }
    var ruleTriggerPct by rememberSaveable { mutableStateOf("10") }
    var ruleRearmPct by rememberSaveable { mutableStateOf("5") }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_pro_alerts_brief"),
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
                title = { Text(if (isZh) "提醒与持仓日报" else "Alerts, Inbox & Daily Brief") },
                actions = {
                    if (activeTab == ProAlertsHubTab.DRAWDOWN_ALERTS) {
                        IconButton(onClick = { showAddRuleDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "新增回撤规则" else "Add rule", tint = colors.accent)
                        }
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
            if (state.isLoading) {
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent) }
            }

            item {
                SegmentedPillBar(
                    items = ProAlertsHubTab.entries,
                    selectedItem = activeTab,
                    onSelect = { activeTab = it },
                    labelProvider = { t ->
                        when (t) {
                            ProAlertsHubTab.DRAWDOWN_ALERTS -> if (isZh) "前高回撤" else "Drawdown"
                            ProAlertsHubTab.DISCLOSURE_INBOX -> {
                                val unread = state.disclosureInbox.count { !it.read }
                                if (isZh) "披露收件箱${if (unread > 0) "($unread)" else ""}" else "Inbox${if (unread > 0) "($unread)" else ""}"
                            }
                            ProAlertsHubTab.DAILY_BRIEF -> if (isZh) "持仓日报" else "Daily Brief"
                        }
                    },
                )
            }

            when (activeTab) {
                ProAlertsHubTab.DRAWDOWN_ALERTS -> {
                    item {
                        Button(
                            onClick = { viewModel.evaluateDrawdownAlertsNow() },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp))
                            Text(if (isZh) " 立即核验 52 周前高回撤" else " Check 52W Drawdown Now")
                        }
                    }
                    items(state.drawdownRules, key = { it.id }) { rule ->
                        val isTriggered = rule.state == ProAlertsAndBriefEngine.HysteresisState.TRIGGERED
                        val liveIdx = state.categorizedIndices.firstOrNull { it.code.equals(rule.symbol, ignoreCase = true) }
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, if (isTriggered) colors.statusWarn else colors.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (isZh) "${rule.displayNameZh} (${rule.symbol})" else "${rule.displayNameEn} (${rule.symbol})",
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    val obsStr = liveIdx?.drawdown52wBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—"
                                    Text(
                                        text = if (isZh) {
                                            "触发 ${rule.triggerDrawdownBps / 100}% · 回升重置 ${rule.rearmDrawdownBps / 100}% · 当前 $obsStr"
                                        } else {
                                            "Trigger ${rule.triggerDrawdownBps / 100}% · Rearm ${rule.rearmDrawdownBps / 100}% · Now $obsStr"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                StatusPill(
                                    text = if (isTriggered) (if (isZh) "已触发" else "TRIGGERED") else (if (isZh) "待触发" else "ARMED"),
                                    color = if (isTriggered) colors.statusWarn else colors.statusOk,
                                    backgroundColor = if (isTriggered) colors.statusWarnSoft else colors.statusOkSoft,
                                )
                                IconButton(onClick = { viewModel.deleteDrawdownRule(rule.id) }, modifier = Modifier.size(40.dp)) {
                                    Icon(Icons.Rounded.Delete, contentDescription = null, tint = colors.inkMuted)
                                }
                            }
                        }
                    }
                }

                ProAlertsHubTab.DISCLOSURE_INBOX -> {
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SegmentedPillBar(
                                items = listOf("all", "unread"),
                                selectedItem = inboxFilter,
                                onSelect = { inboxFilter = it },
                                labelProvider = { f -> if (f == "all") (if (isZh) "全部" else "All") else (if (isZh) "未读" else "Unread") },
                                modifier = Modifier.weight(1f),
                            )
                            OutlinedButton(
                                onClick = { viewModel.checkSubscribedDisclosuresNow() },
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, colors.accentBorder),
                            ) {
                                Text(if (isZh) "检查更新" else "Check", color = colors.accent)
                            }
                        }
                    }
                    val shown = state.disclosureInbox.filter { inboxFilter == "all" || !it.read }
                    if (shown.isEmpty()) {
                        item {
                            SectionCard {
                                Text(
                                    text = if (isZh) {
                                        "公开披露收件箱暂无动态。可在「持仓与交易披露」页面点击铃铛订阅关注机构或高管，然后点击上方「检查更新」。"
                                    } else {
                                        "No disclosure inbox updates yet. Subscribe to 13F institutions or Form 4 executives to receive filing alerts here."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    } else {
                        items(shown, key = { it.filingId }) { item ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = colors.card,
                                border = BorderStroke(1.dp, if (!item.read) colors.accentBorder else colors.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        viewModel.markDisclosureInboxItemRead(item.filingId)
                                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(item.sourceUrl))) }
                                    },
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(
                                            text = "${item.category} · ${item.entityName}",
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                        )
                                        Text(item.periodOrDate, style = GildstepType.tabularLabel, color = colors.inkMuted)
                                    }
                                    Text(
                                        text = if (isZh) item.summaryZh else item.summaryEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                }
                            }
                        }
                    }
                }

                ProAlertsHubTab.DAILY_BRIEF -> {
                    item {
                        val cfg = state.dailyBriefConfig
                        SectionCard(
                            title = if (isZh) "每日持仓晨报设置" else "Morning Daily Brief Config",
                            subtitle = if (isZh) "通知栏严格脱敏（仅提示日报已生成，绝不暴露金额）" else "Lock-screen & OS notifications strictly omit amounts",
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(if (isZh) "启用每日晨报生成" else "Enable Daily Morning Brief", style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                                Switch(
                                    checked = cfg.enabled,
                                    onCheckedChange = { on ->
                                        viewModel.updateDailyBriefConfig(on, cfg.pushHour, cfg.pushMinute, cfg.nasdaqMoveThresholdBps)
                                    },
                                )
                            }
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = if (isZh) {
                                    "推送时间：每日 ${cfg.pushHour.toString().padStart(2, '0')}:${cfg.pushMinute.toString().padStart(2, '0')} · 纳指波动关注阈值 ±${"%.1f".format(cfg.nasdaqMoveThresholdBps / 100.0)}%"
                                } else {
                                    "Schedule: ${cfg.pushHour.toString().padStart(2, '0')}:${cfg.pushMinute.toString().padStart(2, '0')} daily · NDX threshold ±${"%.1f".format(cfg.nasdaqMoveThresholdBps / 100.0)}%"
                                },
                                style = GildstepType.tabularLabel,
                                color = colors.inkMuted,
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Button(
                                onClick = { viewModel.generateDailyBriefNow() },
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("btn_generate_daily_brief"),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Text(if (isZh) "立即生成今日持仓日报" else "Generate Today's Daily Brief")
                            }
                        }
                    }

                    items(state.dailyBriefs, key = { it.id }) { brief ->
                        SectionCard(
                            title = if (isZh) "${brief.dateIso} 持仓日报" else "${brief.dateIso} Daily Brief",
                            borderColor = colors.accentBorder,
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(if (isZh) "当日正式盈亏" else "Daily Official P&L", style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                                PnlBadge(
                                    bps = brief.portfolioDailyReturnBps,
                                    amountMinor = brief.portfolioDailyPnlBaseMinor,
                                    currency = brief.baseCurrency,
                                    privacyMasked = privacyMasked,
                                )
                            }
                            if (brief.topContributors.isNotEmpty()) {
                                HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                Text(if (isZh) "主要收益贡献" else "Top Contributors", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                brief.topContributors.forEach { c ->
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("${c.name} (${c.symbol})", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                                        MaskedAmountText(
                                            amountMinor = c.pnlBaseMinor,
                                            currency = brief.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            signed = true,
                                            style = GildstepType.tabularLabel,
                                            color = colors.pnlUp,
                                            animated = false,
                                        )
                                    }
                                }
                            }
                            if (brief.topDetractors.isNotEmpty()) {
                                HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                Text(if (isZh) "主要拖累资产" else "Top Detractors", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                brief.topDetractors.forEach { d ->
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("${d.name} (${d.symbol})", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                                        MaskedAmountText(
                                            amountMinor = d.pnlBaseMinor,
                                            currency = brief.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            signed = true,
                                            style = GildstepType.tabularLabel,
                                            color = colors.pnlDown,
                                            animated = false,
                                        )
                                    }
                                }
                            }
                            if (brief.marketLines.isNotEmpty()) {
                                HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                Text(if (isZh) "核心指数参考与距 52 周高点" else "Market Benchmarks & 52W Drawdown", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                brief.marketLines.forEach { m ->
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(if (isZh) m.nameZh else m.nameEn, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                                        Text(
                                            text = "${m.changeBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—"} · 52W ${m.drawdownFrom52wHighBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—"}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkSecondary,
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

    if (showAddRuleDialog) {
        AlertDialog(
            onDismissRequest = { showAddRuleDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "新增前高回撤提醒规则" else "Add Drawdown Alert Rule", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = ruleSymbol,
                        onValueChange = { ruleSymbol = it },
                        label = { Text(if (isZh) "指数/标的代号（如 NDX / SPX / SOX）" else "Symbol (NDX, SPX, SOX)") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = ruleTriggerPct,
                        onValueChange = { ruleTriggerPct = it },
                        label = { Text(if (isZh) "回撤触发阈值 %（如 10 表示 -10%）" else "Trigger Drawdown % (e.g. 10)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = ruleRearmPct,
                        onValueChange = { ruleRearmPct = it },
                        label = { Text(if (isZh) "回升重武装阈值 %（如 5 表示反弹至 -5%）" else "Re-arm Threshold % (e.g. 5)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.upsertDrawdownRule(
                            symbol = ruleSymbol,
                            nameZh = ruleSymbol.uppercase(),
                            nameEn = ruleSymbol.uppercase(),
                            triggerPct = ruleTriggerPct.toIntOrNull() ?: 10,
                            rearmPct = ruleRearmPct.toIntOrNull() ?: 5,
                        )
                        showAddRuleDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) { Text(stringResource(R.string.action_save)) }
            },
            dismissButton = {
                TextButton(onClick = { showAddRuleDialog = false }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
}
