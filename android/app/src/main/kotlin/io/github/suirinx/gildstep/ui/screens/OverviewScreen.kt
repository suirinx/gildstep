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
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AddCircleOutline
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.DonutLarge
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.ShowChart
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.QdiiPortfolioEstimateSummary
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimate
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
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

private enum class ValuationHoldingFilter {
    ALL,
    QDII_FUNDS,
    US_DIRECT,
    OTHER_MARKETS,
}

private enum class ValuationHoldingSort {
    BY_VALUE,
    BY_RETURN,
}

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
    qdiiPortfolioSummary: QdiiPortfolioEstimateSummary? = null,
    qdiiEstimates: List<QdiiReferenceEstimate> = emptyList(),
    onOpenPortfolioComposition: () -> Unit = {},
    onOpenFundQuota: () -> Unit = {},
    onOpenFindFund: () -> Unit = {},
    onOpenValuationCalibration: () -> Unit = {},
    onSelectHolding: (ComputedHolding) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val haptic = LocalHapticFeedback.current
    var holdingFilter by rememberSaveable { mutableStateOf(ValuationHoldingFilter.ALL) }
    var holdingSort by rememberSaveable { mutableStateOf(ValuationHoldingSort.BY_VALUE) }
    val estimateByCode = qdiiEstimates.associateBy { it.fundCode.trim().uppercase() }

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

                // Always-available Quick Action Pills (NEVER hidden even if all optional overview modules are toggled off!)
                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("row_valuation_quick_actions"),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        ValuationQuickActionChip(
                            label = if (isZh) "持仓构成" else "Composition",
                            icon = Icons.Rounded.DonutLarge,
                            onClick = onOpenPortfolioComposition,
                            testTag = "pill_quick_composition",
                            modifier = Modifier.weight(1f),
                        )
                        ValuationQuickActionChip(
                            label = if (isZh) "基金额度" else "Quotas",
                            icon = Icons.Rounded.NotificationsActive,
                            onClick = onOpenFundQuota,
                            testTag = "pill_quick_fund_quota",
                            modifier = Modifier.weight(1f),
                        )
                        ValuationQuickActionChip(
                            label = if (isZh) "正式收益" else "Returns",
                            icon = Icons.Rounded.ShowChart,
                            onClick = onOpenReturns,
                            testTag = "pill_quick_official_returns",
                            modifier = Modifier.weight(1f),
                        )
                        ValuationQuickActionChip(
                            label = if (isZh) "找基金" else "Find Fund",
                            icon = Icons.Rounded.Search,
                            onClick = onOpenFindFund,
                            testTag = "pill_quick_find_fund",
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                // Elevated Today's Reference Valuation Hero Card (strictly separated from Official NAV P&L!)
                if (state.qdiiEstimateEnabled && "qdii_reference" in state.visibleSections) {
                    item {
                        val estSummary = qdiiPortfolioSummary
                        val totalHoldings = estSummary?.cards?.size ?: 0
                        val coveredCount = (totalHoldings - (estSummary?.unavailableFundCount ?: 0)).coerceAtLeast(0)
                        val hasOvernight = estSummary != null && (estSummary.overnightEstimatedPnlBaseMinor != 0L || estSummary.overnightChangeBps != 0)
                        val sessionBadge = when {
                            estSummary == null || coveredCount == 0 ->
                                if (isZh) "等待净值/行情" else "Pending Quotes"
                            hasOvernight ->
                                if (isZh) "含美股夜盘参考" else "Overnight Ref"
                            else ->
                                if (isZh) "今日盘中/盘后参考" else "Intraday Ref"
                        }
                        SectionCard(
                            modifier = Modifier
                                .testTag("card_today_reference_valuation")
                                .clickable(onClick = onOpenValuationCalibration),
                            title = if (isZh) "今日参考估值" else "Today's Reference Valuation",
                            subtitle = if (estSummary != null && totalHoldings > 0) {
                                if (isZh) {
                                    "覆盖 $coveredCount/$totalHoldings 只基金 · 估算仅供参考，以官方净值为准"
                                } else {
                                    "$coveredCount/$totalHoldings funds covered · Reference estimate only"
                                }
                            } else {
                                if (isZh) "持仓包含 QDII/公募基金后将展示盘中与夜盘参考估算" else "Add QDII or mutual funds to view intraday/overnight reference estimates"
                            },
                            borderColor = colors.accentBorder,
                            trailing = {
                                StatusPill(
                                    text = sessionBadge,
                                    color = colors.accent,
                                    backgroundColor = colors.accentSoft,
                                )
                            },
                        ) {
                            if (estSummary != null && coveredCount > 0) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column {
                                        Text(
                                            text = if (isZh) "今日参考盈亏" else "Ref Est. P&L",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                        )
                                        MaskedAmountText(
                                            amountMinor = estSummary.totalEstimatedPnlBaseMinor,
                                            currency = estSummary.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            signed = true,
                                            style = GildstepType.metricValue.copy(fontWeight = FontWeight.Bold),
                                            color = colors.pnlColor(estSummary.totalEstimatedPnlBaseMinor),
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        PnlBadge(bps = estSummary.totalEstimatedChangeBps)
                                        if (hasOvernight) {
                                            Spacer(modifier = Modifier.height(4.dp))
                                            Text(
                                                text = if (isZh) {
                                                    "夜盘参考 ${PrivacyFormatters.formatMinorCurrency(estSummary.overnightEstimatedPnlBaseMinor, estSummary.baseCurrency, privacyMasked, signed = true)}"
                                                } else {
                                                    "Overnight ${PrivacyFormatters.formatMinorCurrency(estSummary.overnightEstimatedPnlBaseMinor, estSummary.baseCurrency, privacyMasked, signed = true)}"
                                                },
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkSecondary,
                                            )
                                        }
                                    }
                                }
                            } else {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (isZh) "点击查看估值误差复盘与组合校准" else "Tap to inspect valuation deviation & calibration",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                    Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = colors.inkMuted)
                                }
                            }
                        }
                    }
                }

                // Clickable Official Returns Summary Card (`正式收益 >`)
                if ("official_returns_summary" in state.visibleSections) {
                    item {
                        SectionCard(
                            modifier = Modifier
                                .testTag("card_official_returns_summary")
                                .clickable(onClick = onOpenReturns),
                            title = if (isZh) "正式收益（官方确认净值口径）" else "Official Returns (Confirmed NAV)",
                            trailing = {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = if (isZh) "详情" else "Details",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.accent,
                                    )
                                    Icon(
                                        Icons.Rounded.ChevronRight,
                                        contentDescription = null,
                                        tint = colors.accent,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            },
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                val cumulativeOfficialPnl = summary.realizedPnlBaseMinor +
                                    summary.holdings.sumOf { it.unrealizedPnlBaseMinor ?: 0L }
                                MetricMiniTile(
                                    label = if (isZh) "累计盈亏" else "Total P&L",
                                    amountMinor = cumulativeOfficialPnl,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    modifier = Modifier.weight(1f),
                                )
                                MetricMiniTile(
                                    label = if (isZh) "当日正式盈亏" else "Daily Official",
                                    amountMinor = summary.dailyPnlBaseMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    modifier = Modifier.weight(1f),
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

                // Asset Trend Curve (gated by C15, hideTrendCharts & progressive state)
                if (!state.hideTrendCharts && "curve" in state.visibleSections && state.curvePoints.isNotEmpty()) {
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

                // Market Hub Shortcut
                if ("market_hub_entry" in state.visibleSections) {
                    item {
                        MarketHubEntryBanner(isZh = isZh, onClick = onOpenMarketHub)
                    }
                }

                // Inline Holdings Valuation List (`全部 | QDII 基金 | 美股直接持仓 | 其他市场` + `+` + sort)
                if ("top_holdings" in state.visibleSections && state.allHoldings.isNotEmpty()) {
                    item {
                        val filteredHoldings = state.allHoldings.filter { h ->
                            when (holdingFilter) {
                                ValuationHoldingFilter.ALL -> true
                                ValuationHoldingFilter.QDII_FUNDS -> h.market == "CN_OTC_FUND" || h.assetClass.equals("fund", ignoreCase = true)
                                ValuationHoldingFilter.US_DIRECT -> h.market.equals("US", ignoreCase = true)
                                ValuationHoldingFilter.OTHER_MARKETS -> h.market != "CN_OTC_FUND" && !h.market.equals("US", ignoreCase = true)
                            }
                        }.let { list ->
                            when (holdingSort) {
                                ValuationHoldingSort.BY_VALUE -> list.sortedByDescending { it.marketValueBaseMinor ?: it.costBasisBaseMinor ?: 0L }
                                ValuationHoldingSort.BY_RETURN -> list.sortedByDescending { it.returnBps ?: Int.MIN_VALUE }
                            }
                        }

                        SectionCard(
                            modifier = Modifier.testTag("card_valuation_holdings_list"),
                            title = if (isZh) "持仓估值列表" else "Holdings Valuation",
                            trailing = {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    IconButton(
                                        onClick = {
                                            holdingSort = if (holdingSort == ValuationHoldingSort.BY_VALUE) {
                                                ValuationHoldingSort.BY_RETURN
                                            } else {
                                                ValuationHoldingSort.BY_VALUE
                                            }
                                        },
                                        modifier = Modifier.size(40.dp),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.SwapVert,
                                            contentDescription = if (isZh) "切换排序" else "Toggle sort",
                                            tint = colors.inkSecondary,
                                        )
                                    }
                                    IconButton(
                                        onClick = onOpenFindFund,
                                        modifier = Modifier
                                            .size(40.dp)
                                            .testTag("btn_valuation_add_holding"),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Add,
                                            contentDescription = if (isZh) "添加持仓或找基金" else "Add holding",
                                            tint = colors.accent,
                                        )
                                    }
                                }
                            },
                        ) {
                            SegmentedPillBar(
                                items = ValuationHoldingFilter.entries,
                                selectedItem = holdingFilter,
                                onSelect = { holdingFilter = it },
                                labelProvider = { f ->
                                    when (f) {
                                        ValuationHoldingFilter.ALL -> if (isZh) "全部" else "All"
                                        ValuationHoldingFilter.QDII_FUNDS -> if (isZh) "QDII基金" else "QDII"
                                        ValuationHoldingFilter.US_DIRECT -> if (isZh) "美股直接" else "US Direct"
                                        ValuationHoldingFilter.OTHER_MARKETS -> if (isZh) "其他市场" else "Other"
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            if (filteredHoldings.isEmpty()) {
                                Text(
                                    text = if (isZh) "该分类下暂无持仓，点击右上角 + 添加或导入。" else "No holdings in this category yet. Tap + to add.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            } else {
                                filteredHoldings.take(12).forEachIndexed { idx, h ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                    val displayName = if (UsStockNamePolicy.isUsMarket(h.market)) {
                                        UsStockNamePolicy.resolveCanonicalUsName(h.symbol, rawName = h.name)
                                    } else {
                                        h.name
                                    }
                                    val est = estimateByCode[h.symbol.trim().uppercase().removeSuffix(".OF")]
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { onSelectHolding(h) },
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = displayName,
                                                style = MaterialTheme.typography.titleSmall,
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = buildString {
                                                    append(h.symbol)
                                                    append(" · ")
                                                    append(h.currency)
                                                    if (est != null && est.dataQuality != DataQuality.UNAVAILABLE) {
                                                        append(if (isZh) " · 估 " else " · Est ")
                                                        append(PrivacyFormatters.formatReturnBps(est.estimatedChangeBps))
                                                    }
                                                },
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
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
                        text = if (isZh) "行情K线 · 大盘回撤 · 实时快讯 · QDII限额" else "Quotes & K-Line · Indices · Live News · QDII Quotas",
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

@Composable
private fun ValuationQuickActionChip(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    onClick: () -> Unit,
    testTag: String,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier
            .heightIn(min = 54.dp)
            .testTag(testTag)
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                color = colors.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
