package io.github.suirinx.gildstep.ui.screens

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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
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
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel

/**
 * Round 5 Batch 2: Dedicated **基金额度 (QDII Subscription Quota)** Screen.
 *
 * Shared cleanly across all 3 high-visibility entry points:
 * 1. Valuation Home quick-action pill
 * 2. Market tab `基金额度` shortcut
 * 3. More Tools Hub (`提醒与报告` / `投资工具`)
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FundQuotaScreen(
    viewModel: MarketHubViewModel,
    onBack: () -> Unit,
    onInspectFund: (fundCode: String, fundName: String) -> Unit = { _, _ -> },
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    val categories: List<QdiiCategory?> = listOf(
        null,
        QdiiCategory.NASDAQ100,
        QdiiCategory.SP500,
        QdiiCategory.TECH,
        QdiiCategory.GLOBAL,
        QdiiCategory.GOLD,
    )
    val statusFilters: List<QdiiQuotaStatus?> = listOf(
        null,
        QdiiQuotaStatus.OPEN,
        QdiiQuotaStatus.LIMITED,
        QdiiQuotaStatus.SUSPENDED,
    )

    val filtered = state.qdiiQuotas.filter { item ->
        val catOk = state.selectedQdiiCategory == null || item.category == state.selectedQdiiCategory
        val stOk = state.qdiiStatusFilter == null || item.status == state.qdiiStatusFilter
        val heldOk = !state.onlyMyQdiiHoldings || item.fundCode in state.heldFundCodes
        catOk && stOk && heldOk
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_fund_quota"),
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
                title = { Text(if (isZh) "QDII 基金申购额度" else "QDII Fund Quotas") },
                actions = {
                    IconButton(
                        onClick = { viewModel.refreshLive() },
                        enabled = !state.isRefreshing,
                        modifier = Modifier.size(48.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = if (isZh) "刷新" else "Refresh",
                            tint = colors.accent,
                        )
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
            if (state.isRefreshing) {
                item {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = colors.accent,
                        trackColor = colors.elevated,
                    )
                }
            }

            // Direction / Category Filter Pill Strip
            item {
                SegmentedPillBar(
                    items = categories,
                    selectedItem = state.selectedQdiiCategory,
                    onSelect = { viewModel.setQdiiCategory(it) },
                    labelProvider = { cat ->
                        when (cat) {
                            null -> if (isZh) "全部" else "All"
                            QdiiCategory.NASDAQ100 -> if (isZh) "纳指100" else "Nasdaq-100"
                            QdiiCategory.SP500 -> if (isZh) "标普500" else "S&P 500"
                            QdiiCategory.TECH -> if (isZh) "科技" else "Tech"
                            QdiiCategory.GLOBAL -> if (isZh) "全球配置" else "Global"
                            QdiiCategory.GOLD -> if (isZh) "黄金" else "Gold"
                        }
                    },
                )
            }

            // Status Filter + "My Holdings" Toggle
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SegmentedPillBar(
                        items = statusFilters,
                        selectedItem = state.qdiiStatusFilter,
                        onSelect = { viewModel.setQdiiStatusFilter(it) },
                        labelProvider = { st ->
                            when (st) {
                                null -> if (isZh) "全部状态" else "Any"
                                QdiiQuotaStatus.OPEN -> if (isZh) "可申购" else "Open"
                                QdiiQuotaStatus.LIMITED -> if (isZh) "限购" else "Limited"
                                QdiiQuotaStatus.SUSPENDED -> if (isZh) "暂停" else "Suspended"
                            }
                        },
                        modifier = Modifier.weight(1f),
                    )
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (state.onlyMyQdiiHoldings) colors.accentSoft else colors.card,
                        border = BorderStroke(
                            1.dp,
                            if (state.onlyMyQdiiHoldings) colors.accentBorder else colors.border,
                        ),
                        modifier = Modifier
                            .heightIn(min = 44.dp)
                            .clickable { viewModel.toggleOnlyMyQdiiHoldings() },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isZh) "我持有" else "Held",
                                style = MaterialTheme.typography.labelMedium,
                                color = if (state.onlyMyQdiiHoldings) colors.accent else colors.inkSecondary,
                            )
                        }
                    }
                }
            }

            // Summary KPI Bar
            item {
                val watchedCount = state.quotaAlertFundCodes.size
                val openOrLimited = filtered.count {
                    it.status == QdiiQuotaStatus.OPEN || it.status == QdiiQuotaStatus.LIMITED
                }
                SectionCard(
                    title = if (isZh) "额度概览" else "Quota Overview",
                    subtitle = if (isZh) {
                        "共 ${filtered.size} 只基金 · 可申购/限购 $openOrLimited 只 · 已订阅提醒 $watchedCount 只"
                    } else {
                        "${filtered.size} funds · $openOrLimited open/limited · $watchedCount alerts watched"
                    },
                ) {
                    Text(
                        text = if (isZh) {
                            "公开渠道直连校验，具体单日限额以基金管理人公告与销售机构页面为准；离线或限额未披露时如实标注“限额待核实”。"
                        } else {
                            "Verified from public disclosures. Daily limits follow fund issuer announcements and show Pending Verification when unverified."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                }
            }

            if (filtered.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (isZh) "当前筛选条件下暂无符合条件的基金额度记录。" else "No funds match the selected quota filters.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else {
                items(filtered, key = { it.fundCode }) { item ->
                    val watched = item.fundCode.uppercase() in state.quotaAlertFundCodes
                    val isHeld = item.fundCode in state.heldFundCodes
                    QuotaFundRowCard(
                        item = item,
                        watched = watched,
                        isHeld = isHeld,
                        isZh = isZh,
                        onToggleWatch = { viewModel.toggleQuotaAlert(item.fundCode) },
                        onClick = { onInspectFund(item.fundCode, item.displayName(isZh)) },
                    )
                }
            }
        }
    }
}

@Composable
private fun QuotaFundRowCard(
    item: QdiiQuotaItem,
    watched: Boolean,
    isHeld: Boolean,
    isZh: Boolean,
    onToggleWatch: () -> Unit,
    onClick: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val (statusLabel, statusFg, statusBg) = when (item.status) {
        QdiiQuotaStatus.OPEN -> Triple(
            if (isZh) "正常申购" else "Open",
            colors.statusOk,
            colors.statusOkSoft,
        )
        QdiiQuotaStatus.LIMITED -> Triple(
            if (isZh) "限制大额" else "Limited",
            colors.statusWarn,
            colors.statusWarnSoft,
        )
        QdiiQuotaStatus.SUSPENDED -> Triple(
            if (isZh) "暂停申购" else "Suspended",
            colors.statusDanger,
            colors.statusDangerSoft,
        )
    }

    val limitDisplay = when {
        item.status == QdiiQuotaStatus.SUSPENDED -> if (isZh) "暂停申购" else "Suspended"
        item.status == QdiiQuotaStatus.OPEN && item.dailyLimitMinor == null -> if (isZh) "不限额" else "No Cap"
        item.dailyLimitMinor != null && item.dailyLimitMinor > 0L -> {
            val formatted = MoneyMath.formatCanonicalMinor(item.dailyLimitMinor, item.currency)
            if (isZh) "单日 $formatted ${item.currency}" else "$formatted/day"
        }
        else -> if (isZh) "限额待核实" else "Limit Unverified"
    }

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, if (isHeld) colors.accentBorder else colors.border),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("quota_row_${item.fundCode}")
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = item.displayName(isZh),
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (isHeld) {
                            StatusPill(
                                text = if (isZh) "持有" else "Held",
                                color = colors.accent,
                                backgroundColor = colors.accentSoft,
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "${item.fundCode} · ${item.currency} · ${item.updatedDate}",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        text = limitDisplay,
                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                        color = if (item.status == QdiiQuotaStatus.SUSPENDED) colors.statusDanger else colors.inkPrimary,
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    StatusPill(
                        text = statusLabel,
                        color = statusFg,
                        backgroundColor = statusBg,
                    )
                }

                IconButton(
                    onClick = onToggleWatch,
                    modifier = Modifier
                        .size(48.dp)
                        .testTag("btn_watch_quota_${item.fundCode}"),
                ) {
                    Icon(
                        imageVector = if (watched) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                        contentDescription = if (isZh) "额度变更提醒" else "Quota alert",
                        tint = if (watched) colors.accent else colors.inkMuted,
                    )
                }
            }

            if (item.ytdReturnBps != null) {
                HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = if (isZh) "今年以来 / 阶段回报" else "YTD / Period Return",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    Text(
                        text = PrivacyFormatters.formatReturnBps(item.ytdReturnBps),
                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.pnlColor(item.ytdReturnBps),
                    )
                }
            }
        }
    }
}
