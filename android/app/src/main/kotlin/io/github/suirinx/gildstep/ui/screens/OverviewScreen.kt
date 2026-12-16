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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.AddCircleOutline
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.ui.components.AssetCurveCard
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.QuoteFreshnessStrip
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedEventType
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.OverviewProgressiveStage
import io.github.suirinx.gildstep.viewmodel.OverviewViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OverviewScreen(
    viewModel: OverviewViewModel,
    privacyMasked: Boolean,
    onOpenQuickRecord: (eventType: String) -> Unit,
    onOpenImport: () -> Unit,
    onOpenReturns: () -> Unit,
    onOpenHoldings: () -> Unit,
    onOpenDataHealth: () -> Unit,
    onOpenMarketHub: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val haptic = LocalHapticFeedback.current

    val lastRefreshFormatted = state.quoteCoordinatorState.lastRefreshAtUtc?.let { iso ->
        runCatching {
            Instant.parse(iso).atZone(ZoneId.systemDefault()).format(TIME_FMT)
        }.getOrNull()
    }

    PullToRefreshBox(
        isRefreshing = state.isRefreshingQuotes,
        onRefresh = {
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            viewModel.refreshLiveQuotes()
        },
        modifier = Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .testTag("screen_overview"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Progressive Stage 1: Zero-demo empty state when user skipped onboarding
            if (!state.isLoading && state.progressiveStage == OverviewProgressiveStage.EMPTY) {
                item {
                    SectionCard(
                        title = stringResource(R.string.overview_empty_title),
                        subtitle = stringResource(R.string.overview_empty_body),
                        borderColor = colors.accentBorder,
                    ) {
                        Button(
                            onClick = { onOpenQuickRecord("OPENING_POSITION") },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 50.dp)
                                .testTag("btn_empty_add_holding"),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Icon(Icons.Rounded.AccountBalanceWallet, contentDescription = null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(stringResource(R.string.onboard_action_add_holding))
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = { onOpenQuickRecord("BUY") },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("btn_empty_record_trade"),
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Icon(Icons.Rounded.AddCircleOutline, contentDescription = null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(stringResource(R.string.onboard_action_record_trade))
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = onOpenImport,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("btn_empty_import"),
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Icon(Icons.Rounded.DocumentScanner, contentDescription = null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(stringResource(R.string.onboard_action_import_records))
                        }
                    }
                }
                item {
                    MarketHubEntryBanner(isZh = isZh, onClick = onOpenMarketHub)
                }
                return@LazyColumn
            }

            // Scope Toggle (`投资资产 / 个人净资产` strictly isolated)
            item {
                SegmentedPillBar(
                    items = listOf(PortfolioScope.INVESTMENT, PortfolioScope.NET_WORTH),
                    selectedItem = state.scope,
                    onSelect = {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        viewModel.setScope(it)
                    },
                    labelProvider = { scope ->
                        when (scope) {
                            PortfolioScope.INVESTMENT -> stringResource(R.string.scope_investment)
                            PortfolioScope.NET_WORTH -> stringResource(R.string.scope_net_worth)
                        }
                    },
                    itemTestTag = { scope ->
                        if (scope == PortfolioScope.INVESTMENT) "scope_investment" else "scope_net_worth"
                    },
                )
            }

            // A15/A16: Live Quote Freshness Strip
            item {
                QuoteFreshnessStrip(
                    isRefreshing = state.isRefreshingQuotes,
                    lastRefreshLabel = lastRefreshFormatted,
                    pollingActive = state.quoteCoordinatorState.pollingActive,
                    isZh = isZh,
                    onRefreshClick = { viewModel.refreshLiveQuotes() },
                )
            }

            val summary = state.summary
            if (summary != null) {
                // Hero Net Worth / Invested Assets Card
                item {
                    SectionCard(borderColor = colors.accentBorder) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (state.scope == PortfolioScope.INVESTMENT) {
                                    stringResource(R.string.overview_hero_investments)
                                } else {
                                    stringResource(R.string.overview_hero_net_worth)
                                },
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.inkSecondary,
                            )
                            if (summary.totalHoldingCount > 0) {
                                StatusPill(
                                    text = if (isZh) {
                                        "已估值 ${summary.valuedHoldingCount}/${summary.totalHoldingCount}"
                                    } else {
                                        "Valued ${summary.valuedHoldingCount}/${summary.totalHoldingCount}"
                                    },
                                    color = if (summary.valuedHoldingCount == summary.totalHoldingCount) colors.statusOk else colors.statusWarn,
                                    backgroundColor = if (summary.valuedHoldingCount == summary.totalHoldingCount) colors.statusOkSoft else colors.statusWarnSoft,
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        MaskedAmountText(
                            amountMinor = summary.netWorthBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.heroAmount,
                            color = colors.inkPrimary,
                            modifier = Modifier.testTag("text_net_worth"),
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = stringResource(R.string.overview_daily_change),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                            PnlBadge(
                                bps = summary.dailyReturnBps,
                                amountMinor = summary.dailyPnlBaseMinor,
                                currency = state.baseCurrency,
                                privacyMasked = privacyMasked,
                            )
                        }
                        Spacer(modifier = Modifier.height(14.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            MetricMiniTile(
                                label = stringResource(R.string.overview_total_assets),
                                amountMinor = summary.totalAssetsBaseMinor,
                                currency = state.baseCurrency,
                                privacyMasked = privacyMasked,
                                modifier = Modifier.weight(1f),
                            )
                            MetricMiniTile(
                                label = stringResource(R.string.overview_liquid_cash),
                                amountMinor = summary.totalCashBaseMinor,
                                currency = state.baseCurrency,
                                privacyMasked = privacyMasked,
                                modifier = Modifier.weight(1f),
                            )
                            if (state.scope == PortfolioScope.NET_WORTH) {
                                MetricMiniTile(
                                    label = stringResource(R.string.overview_total_liabilities),
                                    amountMinor = summary.totalLiabilitiesBaseMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }

                // Progressive Stage 2: Account exists, 0 holdings/trades yet -> calm first-asset nudge
                if (state.progressiveStage == OverviewProgressiveStage.ACCOUNT_ONLY) {
                    item {
                        SectionCard(
                            title = if (isZh) "账户已就绪，开始录入首笔资产" else "Account Ready — Add Your First Holding",
                            subtitle = if (isZh) "可直接登记已有持仓（不扣现金），或记一笔买入/导入交割单。" else "Add an existing holding (zero cash deduction), record a trade, or import a statement.",
                            borderColor = colors.accentBorder,
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(
                                    onClick = { onOpenQuickRecord("OPENING_POSITION") },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = colors.accent,
                                        contentColor = colors.onAccent,
                                    ),
                                ) {
                                    Text(if (isZh) "登记已有持仓" else "Add Holding", maxLines = 1)
                                }
                                OutlinedButton(
                                    onClick = onOpenImport,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.borderStrong),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                                ) {
                                    Text(if (isZh) "截图/账单导入" else "Import", maxLines = 1)
                                }
                            }
                        }
                    }
                }

                // Missing FX warning (explicitly never approximated at 1:1)
                if (summary.missingFxCurrencies.isNotEmpty()) {
                    item {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.statusWarnSoft,
                            border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.5f)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.WarningAmber,
                                    contentDescription = null,
                                    tint = colors.statusWarn,
                                )
                                Text(
                                    text = "${stringResource(R.string.overview_missing_fx_notice)} (${summary.missingFxCurrencies.joinToString(", ")})",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkPrimary,
                                )
                            }
                        }
                    }
                }

                // A19 + C15: Itemized True Investable Cash
                if ("investable_cash" in state.visibleSections) {
                    item {
                        SectionCard(
                            title = stringResource(R.string.overview_investable_cash),
                            trailing = {
                                MaskedAmountText(
                                    amountMinor = summary.trueInvestableCashBaseMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.sageAccent,
                                )
                            },
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                MetricMiniTile(
                                    label = if (isZh) "总流动现金" else "Liquid Cash",
                                    amountMinor = summary.liquidAvailableCashBaseMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    modifier = Modifier.weight(1f),
                                )
                                MetricMiniTile(
                                    label = if (isZh) "30天刚性预留" else "30d Bills",
                                    amountMinor = summary.reservedObligationsBaseMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    modifier = Modifier.weight(1f),
                                )
                                MetricMiniTile(
                                    label = if (isZh) "信用卡未结" else "Card Debt",
                                    amountMinor = summary.unpaidCreditCardBaseMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                OutlinedButton(
                                    onClick = onOpenHoldings,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.borderStrong),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                                ) {
                                    Text(stringResource(R.string.nav_holdings), maxLines = 1)
                                }
                                OutlinedButton(
                                    onClick = onOpenReturns,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.borderStrong),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                                ) {
                                    Text(stringResource(R.string.nav_returns), maxLines = 1)
                                }
                            }
                        }
                    }
                }

                // Asset Trend Curve (gated by C15 & progressive state)
                if ("curve" in state.visibleSections && state.curvePoints.isNotEmpty()) {
                    item {
                        AssetCurveCard(
                            points = state.curvePoints,
                            selectedPeriod = state.selectedPeriod,
                            onSelectPeriod = { viewModel.setPeriod(it) },
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                        )
                    }
                }

                // Market Hub (Indices / QDII Estimate & Quotas / Heatmap / Overlap / Calendar) Shortcut
                item {
                    MarketHubEntryBanner(isZh = isZh, onClick = onOpenMarketHub)
                }

                // Top Holdings Preview (C15)
                if ("top_holdings" in state.visibleSections && state.topHoldings.isNotEmpty()) {
                    item {
                        SectionCard(
                            title = if (isZh) "核心持仓速览" else "Top Holdings",
                            trailing = {
                                Text(
                                    text = if (isZh) "全部持仓" else "All",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.accent,
                                    modifier = Modifier.clickable(onClick = onOpenHoldings),
                                )
                            },
                        ) {
                            state.topHoldings.forEachIndexed { idx, h ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(onClick = onOpenHoldings),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = h.name,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${h.symbol} · ${h.currency}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        MaskedAmountText(
                                            amountMinor = h.marketValueBaseMinor,
                                            currency = state.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                            animated = false,
                                        )
                                        if (h.returnBps != null) {
                                            PnlBadge(bps = h.returnBps)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Recent Activity Preview (C15)
                if ("recent_activity" in state.visibleSections && state.recentActivities.isNotEmpty()) {
                    item {
                        SectionCard(title = if (isZh) "近期流水" else "Recent Activity") {
                            state.recentActivities.forEachIndexed { idx, item ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = item.assetName ?: item.symbol ?: localizedEventType(item.event.eventType, isZh),
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${item.event.businessDate} · ${localizedEventType(item.event.eventType, isZh)} · ${item.accountName}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    MaskedAmountText(
                                        amountMinor = if (item.grossAmountMinor != 0L) item.grossAmountMinor else item.cashDeltaMinor,
                                        currency = item.currency,
                                        privacyMasked = privacyMasked,
                                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                        animated = false,
                                    )
                                }
                            }
                        }
                    }
                }

                // Data Health Shortcut Banner when issues exist
                if (state.healthIssueCount > 0) {
                    item {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, colors.borderStrong),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(onClick = onOpenDataHealth),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 56.dp)
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.HealthAndSafety,
                                        contentDescription = null,
                                        tint = colors.statusWarn,
                                        modifier = Modifier.size(22.dp),
                                    )
                                    Text(
                                        text = stringResource(R.string.menu_data_health),
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    StatusPill(
                                        text = "${state.healthIssueCount}",
                                        color = colors.statusWarn,
                                        backgroundColor = colors.statusWarnSoft,
                                    )
                                    Icon(
                                        imageVector = Icons.Rounded.ChevronRight,
                                        contentDescription = null,
                                        tint = colors.inkMuted,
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
private fun MarketHubEntryBanner(
    isZh: Boolean,
    onClick: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.accentBorder),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("btn_overview_market_hub")
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 60.dp)
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.weight(1f),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Explore,
                    contentDescription = null,
                    tint = colors.accent,
                    modifier = Modifier.size(22.dp),
                )
                Column {
                    Text(
                        text = if (isZh) "行情与研究" else "Market & Research Hub",
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = if (isZh) "大盘回撤 · 热力图 · QDII参考估值与限额 · 基金穿透重合 · 日历" else "Indices · Heatmap · QDII Estimates & Quotas · Fund Overlap · Calendar",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Icon(
                imageVector = Icons.Rounded.ChevronRight,
                contentDescription = null,
                tint = colors.accent,
            )
        }
    }
}

@Composable
private fun MetricMiniTile(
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
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(modifier = Modifier.height(4.dp))
            MaskedAmountText(
                amountMinor = amountMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                animated = false,
            )
        }
    }
}
