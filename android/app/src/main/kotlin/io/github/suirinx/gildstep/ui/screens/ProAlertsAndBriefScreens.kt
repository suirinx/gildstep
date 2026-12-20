package io.github.suirinx.gildstep.ui.screens

import android.content.Intent
import androidx.core.net.toUri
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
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
import androidx.compose.runtime.LaunchedEffect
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
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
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
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

enum class ProAlertsHubTab {
    DRAWDOWN_ALERTS,
    DISCLOSURE_INBOX,
    DAILY_BRIEF,
}

/**
 * Round 6 Batch 4 & 5: Unified **指数回撤、披露收件箱与持仓日报** Screen:
 * 1. **`指数回撤`**: Immediately auto-loads & displays live `当前点位 / 52周最高 / 距52周高点回撤 % / 更新时间`
 *    for ALL 7 core indices (`^NDX`, `^GSPC`, `^DJI`, `000300.SS`, `^HSI`, `^HSTECH`, `^N225`) with ZERO
 *    prerequisite alert rules (R6-15)! Optional default-OFF alert switch per index card with plain Chinese copy!
 * 2. **`披露收件箱`**: `全部 | 未读`, 1-tap check subscribed updates, mark read + official source link.
 * 3. **`持仓日报`**: schedule config, 1-tap generate, structured Daily Brief card with strict Privacy Mask!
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
    val isAppLocked = LocalAppLocked.current
    val context = LocalContext.current

    var activeTab by rememberSaveable(initialTab) { mutableStateOf(initialTab) }
    var inboxFilter by rememberSaveable { mutableStateOf("all") } // "all" | "unread"
    var editingRuleSymbol by rememberSaveable { mutableStateOf<String?>(null) }
    var editingRuleNameZh by rememberSaveable { mutableStateOf("") }
    var editingRuleNameEn by rememberSaveable { mutableStateOf("") }
    var ruleTriggerPct by rememberSaveable { mutableStateOf("10") }
    var ruleRearmPct by rememberSaveable { mutableStateOf("5") }

    // Round 6 Batch 4 (R6-15): Auto-load the 7 core drawdown indices immediately upon entering!
    LaunchedEffect(Unit) {
        viewModel.evaluateDrawdownAlertsNow()
    }

    val core7Indices = Round5MarketFeedService.CORE_7_DRAWDOWN_CODES.mapNotNull { code ->
        state.categorizedIndices.firstOrNull { it.code.equals(code, ignoreCase = true) }
            ?: Round5MarketFeedService.DEFAULT_INDEX_DIRECTORY.firstOrNull { it.code.equals(code, ignoreCase = true) }
    }
    val ruleBySymbol = state.drawdownRules.associateBy { it.symbol.uppercase() }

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
                title = {
                    Text(
                        when (activeTab) {
                            ProAlertsHubTab.DRAWDOWN_ALERTS -> if (isZh) "指数回撤" else "Index Drawdown"
                            ProAlertsHubTab.DISCLOSURE_INBOX -> if (isZh) "披露收件箱" else "Disclosure Inbox"
                            ProAlertsHubTab.DAILY_BRIEF -> if (isZh) "持仓日报" else "Daily Brief"
                        },
                    )
                },
                actions = {
                    if (activeTab == ProAlertsHubTab.DRAWDOWN_ALERTS) {
                        IconButton(onClick = { viewModel.evaluateDrawdownAlertsNow() }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.Refresh, contentDescription = if (isZh) "刷新指数回撤" else "Refresh drawdown", tint = colors.accent)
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
                            ProAlertsHubTab.DRAWDOWN_ALERTS -> if (isZh) "指数回撤" else "Drawdown"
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
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isZh) "核心指数距 52 周高点" else "Core Indices vs 52-Week High",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { viewModel.evaluateDrawdownAlertsNow() }) {
                                Text(if (isZh) "刷新" else "Refresh", color = colors.accent)
                            }
                        }
                    }

                    // Always render all 7 core indices with ZERO prerequisite rules!
                    itemsIndexed(core7Indices, key = { idx, item -> "${item.code}_$idx" }) { _, idx ->
                        val rule = ruleBySymbol[idx.code.uppercase()]
                        val alertOn = rule?.enabled == true
                        val isTriggered = alertOn && rule?.state == ProAlertsAndBriefEngine.HysteresisState.TRIGGERED
                        val priceStr = idx.lastPrice?.let { String.format(Locale.US, "%,.2f", it) } ?: "—"
                        val high52Str = if (idx.peak52wVerified && idx.high52w != null) {
                            String.format(Locale.US, "%,.2f", idx.high52w)
                        } else {
                            if (isZh) "待更新" else "Pending"
                        }
                        val ddStr = if (idx.peak52wVerified && idx.drawdown52wBps != null) {
                            PrivacyFormatters.formatReturnBps(idx.drawdown52wBps)
                        } else {
                            if (isZh) "待更新" else "Pending"
                        }
                        val updatedStr = formatLocalTimeHhMm(idx.observedAtUtc ?: idx.fetchedAtUtc)

                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, if (isTriggered) colors.statusWarn else colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("drawdown_index_card_${idx.code}"),
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (isZh) idx.nameZh else idx.nameEn,
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (alertOn) {
                                        StatusPill(
                                            text = if (isTriggered) {
                                                if (isZh) "已触发" else "Triggered"
                                            } else {
                                                if (isZh) "等待触发" else "Waiting"
                                            },
                                            color = if (isTriggered) colors.statusWarn else colors.statusOk,
                                            backgroundColor = if (isTriggered) colors.statusWarnSoft else colors.statusOkSoft,
                                        )
                                    }
                                }

                                DrawdownMetricRow(
                                    label = if (isZh) "当前点位" else "Current Level",
                                    value = priceStr,
                                    valueColor = colors.inkPrimary,
                                )
                                DrawdownMetricRow(
                                    label = if (isZh) "52周最高" else "52-Week High",
                                    value = high52Str,
                                    valueColor = colors.inkSecondary,
                                )
                                DrawdownMetricRow(
                                    label = if (isZh) "距52周高点" else "From 52W High",
                                    value = ddStr,
                                    valueColor = if (idx.peak52wVerified && (idx.drawdown52wBps ?: 0) < 0) colors.statusWarn else colors.inkPrimary,
                                )
                                DrawdownMetricRow(
                                    label = if (isZh) "更新时间" else "Updated",
                                    value = updatedStr,
                                    valueColor = colors.inkMuted,
                                )

                                HorizontalDivider(color = colors.border)

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (isZh) "回撤提醒" else "Drawdown Alert",
                                            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                                            color = colors.inkPrimary,
                                        )
                                        if (alertOn && rule != null) {
                                            Text(
                                                text = if (isZh) {
                                                    "回撤达 ${rule.triggerDrawdownBps / 100}% 提醒 · 回升至 ${rule.rearmDrawdownBps / 100}% 后再次提醒"
                                                } else {
                                                    "Alert at ${rule.triggerDrawdownBps / 100}% · Re-arms above ${rule.rearmDrawdownBps / 100}%"
                                                },
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                                modifier = Modifier.clickable {
                                                    editingRuleSymbol = idx.code
                                                    editingRuleNameZh = idx.nameZh
                                                    editingRuleNameEn = idx.nameEn
                                                    ruleTriggerPct = kotlin.math.abs(rule.triggerDrawdownBps / 100).toString()
                                                    ruleRearmPct = kotlin.math.abs(rule.rearmDrawdownBps / 100).toString()
                                                },
                                            )
                                        } else {
                                            Text(
                                                text = if (isZh) "默认关闭，可按需开启" else "Off by default; toggle on to alert",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                            )
                                        }
                                    }
                                    Switch(
                                        checked = alertOn,
                                        onCheckedChange = { checked ->
                                            if (checked) {
                                                viewModel.toggleOrCreateDrawdownRule(
                                                    symbol = idx.code,
                                                    nameZh = idx.nameZh,
                                                    nameEn = idx.nameEn,
                                                    enabled = true,
                                                )
                                            } else {
                                                viewModel.toggleOrCreateDrawdownRule(
                                                    symbol = idx.code,
                                                    nameZh = idx.nameZh,
                                                    nameEn = idx.nameEn,
                                                    enabled = false,
                                                )
                                            }
                                        },
                                    )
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
                                        "公开披露收件箱暂无动态。可在「持仓披露」页面点击铃铛订阅关注机构，然后点击「检查更新」。"
                                    } else {
                                        "No disclosure inbox updates yet. Subscribe to institutional filers and tap Check."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    } else {
                        itemsIndexed(shown, key = { idx, item -> "${item.filingId}_$idx" }) { _, item ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = colors.card,
                                border = BorderStroke(1.dp, if (!item.read) colors.accentBorder else colors.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        viewModel.markDisclosureInboxItemRead(item.filingId)
                                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, item.sourceUrl.toUri())) }
                                    },
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text(
                                            text = "${item.category} · ${item.entityName}",
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                            modifier = Modifier.weight(1f),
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
                                Text(
                                    text = if (isZh) "启用每日晨报生成" else "Enable Daily Morning Brief",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.inkPrimary,
                                    modifier = Modifier.weight(1f),
                                )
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
                                    "预计生成时间：每日 ${cfg.pushHour.toString().padStart(2, '0')}:${cfg.pushMinute.toString().padStart(2, '0')} · 纳指波动提示 ±${"%.1f".format(cfg.nasdaqMoveThresholdBps / 100.0)}%"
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

                    if (state.dailyBriefs.isEmpty()) {
                        item {
                            SectionCard {
                                Text(
                                    text = if (isZh) {
                                        "暂无历史日报。点击上方按钮即可基于最新市场指数与账本持仓生成今日简报。"
                                    } else {
                                        "No daily briefs yet. Tap above to generate today's digest."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    } else {
                        itemsIndexed(state.dailyBriefs, key = { idx, brief -> "${brief.id}_$idx" }) { _, brief ->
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
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Text(if (isZh) "主要正贡献" else "Top Contributors", style = MaterialTheme.typography.labelMedium, color = colors.pnlUp)
                                    brief.topContributors.forEach { c ->
                                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(c.name, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary, modifier = Modifier.weight(1f))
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
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Text(if (isZh) "主要拖累" else "Top Detractors", style = MaterialTheme.typography.labelMedium, color = colors.pnlDown)
                                    brief.topDetractors.forEach { c ->
                                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(c.name, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary, modifier = Modifier.weight(1f))
                                            MaskedAmountText(
                                                amountMinor = c.pnlBaseMinor,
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
                                    Spacer(modifier = Modifier.height(8.dp))
                                    HorizontalDivider(color = colors.border)
                                    Spacer(modifier = Modifier.height(6.dp))
                                    brief.marketLines.forEach { ml ->
                                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(if (isZh) ml.nameZh else ml.nameEn, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                                            val chg = ml.changeBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—"
                                            val dd = ml.drawdownFrom52wHighBps?.let {
                                                if (isZh) " · 距52周高点 ${PrivacyFormatters.formatReturnBps(it)}" else " · 52W ${PrivacyFormatters.formatReturnBps(it)}"
                                            }.orEmpty()
                                            Text("$chg$dd", style = GildstepType.tabularLabel, color = colors.inkPrimary)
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

    editingRuleSymbol?.takeIf { !isAppLocked }?.let { sym ->
        AlertDialog(
            onDismissRequest = { editingRuleSymbol = null },
            containerColor = colors.card,
            title = { Text(if (isZh) "设置回撤提醒阈值 · $editingRuleNameZh" else "Alert Threshold · $editingRuleNameEn", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = ruleTriggerPct,
                        onValueChange = { ruleTriggerPct = it },
                        label = { Text(if (isZh) "触发回撤幅度 %（如 10 表示距52周高点跌 10%）" else "Trigger Drawdown % (e.g. 10)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = ruleRearmPct,
                        onValueChange = { ruleRearmPct = it },
                        label = { Text(if (isZh) "回升至该幅度后再次提醒 %（如 5）" else "Re-arm Above % (e.g. 5)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.upsertDrawdownRule(
                            symbol = sym,
                            nameZh = editingRuleNameZh,
                            nameEn = editingRuleNameEn,
                            triggerPct = ruleTriggerPct.toIntOrNull() ?: 10,
                            rearmPct = ruleRearmPct.toIntOrNull() ?: 5,
                        )
                        editingRuleSymbol = null
                    },
                ) {
                    Text(if (isZh) "保存" else "Save", color = colors.accent)
                }
            },
            dismissButton = {
                TextButton(onClick = { editingRuleSymbol = null }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun DrawdownMetricRow(
    label: String,
    value: String,
    valueColor: androidx.compose.ui.graphics.Color,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
        Text(text = value, style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold), color = valueColor)
    }
}

private fun formatLocalTimeHhMm(isoUtc: String?): String {
    if (isoUtc.isNullOrBlank()) return "—"
    return runCatching {
        Instant.parse(isoUtc).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm"))
    }.getOrDefault("—")
}
