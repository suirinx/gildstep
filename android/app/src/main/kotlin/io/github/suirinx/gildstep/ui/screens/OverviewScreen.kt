package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AddCircleOutline
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.DonutLarge
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.ShowChart
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.domain.market.QuoteFreshnessFormatter
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.ui.components.AssetCurveCard
import io.github.suirinx.gildstep.ui.components.CreditCardDueReminderBanner
import io.github.suirinx.gildstep.ui.components.CreditCardEditorDialog
import io.github.suirinx.gildstep.ui.components.CreditCardSummaryCard
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.QuoteFreshnessStrip
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAssetClassLabel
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

private enum class NetWorthTileSheet {
    TOTAL_ASSETS,
    LIQUID_CASH,
    TOTAL_LIABILITIES,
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
    onOpenFindFund: () -> Unit = {},
    onOpenValuationCalibration: () -> Unit = {},
    onSelectHolding: (ComputedHolding) -> Unit = {},
    onEditHolding: ((ComputedHolding) -> Unit)? = null,
    onDeleteHolding: ((ComputedHolding) -> Unit)? = null,
    onOpenQuickRecordForCard: (eventType: String, creditCardAccountId: String) -> Unit = { ev, _ -> onOpenQuickRecord(ev) },
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val haptic = LocalHapticFeedback.current
    var holdingFilter by rememberSaveable { mutableStateOf(ValuationHoldingFilter.ALL) }
    var holdingSort by rememberSaveable { mutableStateOf(ValuationHoldingSort.BY_VALUE) }
    var activeTileSheet by rememberSaveable { mutableStateOf<NetWorthTileSheet?>(null) }
    var editingCreditCardAccount by remember { mutableStateOf<AccountRecord?>(null) }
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

            // Scope Toggle (`投资资产 / 个人净资产` strictly isolated; equal-width 2-pill bar)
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

            // Live Quote Freshness Strip
            item {
                QuoteFreshnessStrip(
                    isRefreshing = state.isRefreshingQuotes,
                    lastRefreshLabel = lastRefreshFormatted,
                    pollingActive = state.quoteCoordinatorState.pollingActive,
                    isZh = isZh,
                    onRefreshClick = { viewModel.refreshLiveQuotes() },
                )
            }

            // Round 7.2: In-App Credit Card Due-Date Reminder Banner (`<= 3 days` or overdue, click-to-dismiss)
            if (state.creditCardFeatureEnabled && state.urgentCreditCardSnapshots.isNotEmpty()) {
                item(key = "banner_overview_cc_due") {
                    CreditCardDueReminderBanner(
                        urgentCards = state.urgentCreditCardSnapshots,
                        privacyMasked = privacyMasked,
                        isZh = isZh,
                        onRepayCard = { snap -> onOpenQuickRecordForCard("CREDIT_CARD_REPAY", snap.accountId) },
                        onEditCard = { snap ->
                            editingCreditCardAccount = state.accounts.firstOrNull { it.id == snap.accountId }
                        },
                        onDismiss = { viewModel.dismissCreditCardDueBanners(state.urgentCreditCardSnapshots) },
                    )
                }
            }

            val summary = state.summary
            if (summary != null) {
                // Missing FX warning (explicitly never approximated at 1:1)
                if (summary.missingFxCurrencies.isNotEmpty()) {
                    item {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.statusWarnSoft,
                            border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.5f)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(onClick = onOpenDataHealth),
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
                                    modifier = Modifier.weight(1f),
                                )
                                Icon(Icons.Rounded.ChevronRight, null, tint = colors.statusWarn, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }

                // One-Click Missing-Price Jump (so users never mistake missing quotes for zero)
                if (summary.missingPriceSymbols.isNotEmpty()) {
                    val missingCount = summary.missingPriceSymbols.size
                    item(key = "banner_overview_missing_prices") {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.statusWarnSoft,
                            border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.55f)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("btn_overview_missing_prices")
                                .clickable(onClick = onOpenDataHealth),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.WarningAmber,
                                    contentDescription = null,
                                    tint = colors.statusWarn,
                                    modifier = Modifier.size(20.dp),
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (isZh) "查看缺价持仓 ($missingCount)" else "View missing prices ($missingCount)",
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = if (isZh) {
                                            "以下标的暂无最新行情，不计入 0 估值：${summary.missingPriceSymbols.take(4).joinToString("、")}${if (missingCount > 4) " 等" else ""}"
                                        } else {
                                            "Quotes unavailable (not valued at zero): ${summary.missingPriceSymbols.take(4).joinToString(", ")}${if (missingCount > 4) "…" else ""}"
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Icon(Icons.Rounded.ChevronRight, null, tint = colors.statusWarn, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }

                // Always-available 3 Crisp Distinct Quick Action Pills (NEVER hidden!)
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
                            label = if (isZh) "正式收益" else "Returns",
                            icon = Icons.Rounded.ShowChart,
                            onClick = onOpenReturns,
                            testTag = "pill_quick_official_returns",
                            modifier = Modifier.weight(1f),
                        )
                        ValuationQuickActionChip(
                            label = if (isZh) "添持仓" else "Add Holding",
                            icon = Icons.Rounded.Search,
                            onClick = onOpenFindFund,
                            testTag = "pill_quick_find_fund",
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                // Strictly honor user-configured `state.moduleOrder` AND `state.visibleSections`!
                // Combine `qdii_reference` & `official_returns_summary` into ONE sleek Dual-Lens card at the first slot they occupy.
                var dualLensRendered = false
                val effectiveOrder = (state.moduleOrder + listOf("curve")).distinct()

                for (moduleKey in effectiveOrder) {
                    when (moduleKey) {
                        "hero_net_worth" -> if ("hero_net_worth" in state.visibleSections) {
                            item(key = "mod_hero_net_worth") {
                                HeroNetWorthCard(
                                    scope = state.scope,
                                    summary = summary,
                                    baseCurrency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    isZh = isZh,
                                    onOpenBreakdown = { activeTileSheet = NetWorthTileSheet.TOTAL_ASSETS },
                                    onClickTile = { tile -> activeTileSheet = tile },
                                )
                            }
                            // Progressive Stage 2 nudge directly beneath Hero when 0 holdings yet
                            if (state.progressiveStage == OverviewProgressiveStage.ACCOUNT_ONLY) {
                                item(key = "mod_stage2_nudge") {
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
                        }

                        "qdii_reference", "official_returns_summary" -> {
                            val showRef = state.qdiiEstimateEnabled && "qdii_reference" in state.visibleSections
                            val showOfficial = "official_returns_summary" in state.visibleSections
                            if (!dualLensRendered && (showRef || showOfficial)) {
                                dualLensRendered = true
                                item(key = "mod_dual_lens_valuation") {
                                    DualLensValuationAndReturnsCard(
                                        showReferenceLens = showRef,
                                        showOfficialLens = showOfficial,
                                        summary = summary,
                                        baseCurrency = state.baseCurrency,
                                        privacyMasked = privacyMasked,
                                        isZh = isZh,
                                        qdiiPortfolioSummary = qdiiPortfolioSummary,
                                        onOpenValuationCalibration = onOpenValuationCalibration,
                                        onOpenReturns = onOpenReturns,
                                    )
                                }
                            }
                        }

                        // Move standalone Investable Cash card strictly into Net Worth scope (still accessible via clickable Cash tile in any scope!)
                        "investable_cash" -> if (state.scope == PortfolioScope.NET_WORTH && "investable_cash" in state.visibleSections) {
                            item(key = "mod_investable_cash") {
                                SectionCard(
                                    modifier = Modifier.clickable { activeTileSheet = NetWorthTileSheet.LIQUID_CASH },
                                    title = stringResource(R.string.overview_investable_cash),
                                    trailing = {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            MaskedAmountText(
                                                amountMinor = summary.trueInvestableCashBaseMinor,
                                                currency = state.baseCurrency,
                                                privacyMasked = privacyMasked,
                                                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.sageAccent,
                                                autoResize = true,
                                            )
                                            Icon(Icons.Rounded.ChevronRight, null, tint = colors.inkMuted, modifier = Modifier.size(18.dp))
                                        }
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
                                            onClick = { activeTileSheet = NetWorthTileSheet.LIQUID_CASH },
                                            modifier = Modifier.weight(1f),
                                        )
                                        MetricMiniTile(
                                            label = if (isZh) "30天刚性预留" else "30d Bills",
                                            amountMinor = summary.reservedObligationsBaseMinor,
                                            currency = state.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            onClick = { activeTileSheet = NetWorthTileSheet.TOTAL_LIABILITIES },
                                            modifier = Modifier.weight(1f),
                                        )
                                        MetricMiniTile(
                                            label = if (isZh) "信用卡未结" else "Card Debt",
                                            amountMinor = summary.unpaidCreditCardBaseMinor,
                                            currency = state.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            onClick = { activeTileSheet = NetWorthTileSheet.TOTAL_LIABILITIES },
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                            }
                        }

                        "curve" -> if (!state.hideTrendCharts && "curve" in state.visibleSections && state.curvePoints.isNotEmpty()) {
                            item(key = "mod_curve") {
                                AssetCurveCard(
                                    points = state.curvePoints,
                                    selectedPeriod = state.selectedPeriod,
                                    onSelectPeriod = { viewModel.setPeriod(it) },
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                )
                            }
                        }

                        "market_hub_entry" -> if ("market_hub_entry" in state.visibleSections) {
                            item(key = "mod_market_hub_entry") {
                                MarketHubEntryBanner(isZh = isZh, onClick = onOpenMarketHub)
                            }
                        }

                        "top_holdings" -> if ("top_holdings" in state.visibleSections && state.allHoldings.isNotEmpty()) {
                            item(key = "mod_top_holdings") {
                                val filteredHoldings = state.allHoldings.filter { h ->
                                    when (holdingFilter) {
                                        ValuationHoldingFilter.ALL -> true
                                        ValuationHoldingFilter.QDII_FUNDS -> h.market == "CN_OTC_FUND" || h.assetClass.equals("fund", ignoreCase = true) || h.assetClass.equals("mutual_fund", ignoreCase = true)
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
                                    title = if (isZh) "持仓估值列表 (${filteredHoldings.size})" else "Holdings Valuation (${filteredHoldings.size})",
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
                                        // Round 7 Wave 2: Show first 10 with explicit "查看全部 N 项持仓 >" CTA (never silently truncate!)
                                        filteredHoldings.take(10).forEachIndexed { idx, h ->
                                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                            val displayName = if (UsStockNamePolicy.isUsMarket(h.market)) {
                                                UsStockNamePolicy.resolveCanonicalUsName(h.symbol, rawName = h.name)
                                            } else {
                                                h.name
                                            }
                                            val est = estimateByCode[h.symbol.trim().uppercase().removeSuffix(".OF")]
                                            var menuExpanded by remember(h.assetId) { mutableStateOf(false) }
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
                                                    val quoteFreshnessLabel = if (!h.missingPrice) {
                                                        QuoteFreshnessFormatter.formatQuoteBadge(
                                                            source = h.quoteSource,
                                                            priceType = h.quotePriceType,
                                                            observedAtUtc = h.quoteObservedAtUtc,
                                                            quality = h.quoteQuality,
                                                            isZh = isZh,
                                                        )
                                                    } else {
                                                        null
                                                    }
                                                    Text(
                                                        text = buildString {
                                                            append(h.symbol)
                                                            append(" · ")
                                                            append(h.currency)
                                                            if (est != null && est.dataQuality != DataQuality.UNAVAILABLE) {
                                                                append(if (isZh) " · 估 " else " · Est ")
                                                                append(PrivacyFormatters.formatReturnBps(est.estimatedChangeBps))
                                                            } else if (!quoteFreshnessLabel.isNullOrBlank()) {
                                                                append(" · ")
                                                                append(quoteFreshnessLabel)
                                                            }
                                                        },
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.inkMuted,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                                Column(horizontalAlignment = Alignment.End) {
                                                    if (h.missingFx && !h.missingPrice) {
                                                        if (h.marketValueNativeMinor != null) {
                                                            MaskedAmountText(
                                                                amountMinor = h.marketValueNativeMinor,
                                                                currency = h.currency,
                                                                privacyMasked = privacyMasked,
                                                                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                                                animated = false,
                                                                autoResize = true,
                                                            )
                                                        }
                                                        StatusPill(
                                                            text = if (isZh) "缺少汇率" else "FX Pending",
                                                            color = colors.statusWarn,
                                                            backgroundColor = colors.statusWarnSoft,
                                                        )
                                                    } else if (h.missingPrice || h.marketValueBaseMinor == null) {
                                                        StatusPill(
                                                            text = stringResource(R.string.holdings_missing_price),
                                                            color = colors.statusWarn,
                                                            backgroundColor = colors.statusWarnSoft,
                                                        )
                                                    } else {
                                                        MaskedAmountText(
                                                            amountMinor = h.marketValueBaseMinor,
                                                            currency = state.baseCurrency,
                                                            privacyMasked = privacyMasked,
                                                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                                            animated = false,
                                                            autoResize = true,
                                                        )
                                                        if (h.returnBps != null) {
                                                            PnlBadge(bps = h.returnBps)
                                                        }
                                                    }
                                                }
                                                if (onEditHolding != null || onDeleteHolding != null) {
                                                    Box {
                                                        IconButton(
                                                            onClick = { menuExpanded = true },
                                                            modifier = Modifier.size(36.dp),
                                                        ) {
                                                            Icon(
                                                                Icons.Rounded.MoreVert,
                                                                contentDescription = if (isZh) "持仓操作" else "Holding actions",
                                                                tint = colors.inkMuted,
                                                                modifier = Modifier.size(18.dp),
                                                            )
                                                        }
                                                        if (!isAppLocked) {
                                                            DropdownMenu(
                                                                expanded = menuExpanded,
                                                                onDismissRequest = { menuExpanded = false },
                                                                containerColor = colors.elevated,
                                                            ) {
                                                                onEditHolding?.let { editCb ->
                                                                    DropdownMenuItem(
                                                                        text = { Text(if (isZh) "编辑持仓" else "Edit Holding", color = colors.inkPrimary) },
                                                                        leadingIcon = { Icon(Icons.Rounded.Edit, null, tint = colors.accent) },
                                                                        onClick = {
                                                                            menuExpanded = false
                                                                            editCb(h)
                                                                        },
                                                                    )
                                                                }
                                                                onDeleteHolding?.let { delCb ->
                                                                    DropdownMenuItem(
                                                                        text = { Text(if (isZh) "删除持仓" else "Delete Holding", color = colors.statusDanger) },
                                                                        leadingIcon = { Icon(Icons.Rounded.Delete, null, tint = colors.statusDanger) },
                                                                        onClick = {
                                                                            menuExpanded = false
                                                                            delCb(h)
                                                                        },
                                                                    )
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        if (filteredHoldings.size > 10) {
                                            Spacer(modifier = Modifier.height(10.dp))
                                            OutlinedButton(
                                                onClick = onOpenHoldings,
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .heightIn(min = 44.dp)
                                                    .testTag("btn_overview_view_all_holdings"),
                                                shape = RoundedCornerShape(12.dp),
                                                border = BorderStroke(1.dp, colors.accentBorder),
                                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                                            ) {
                                                Text(
                                                    if (isZh) "查看全部 ${filteredHoldings.size} 项持仓" else "View All ${filteredHoldings.size} Holdings",
                                                )
                                                Spacer(modifier = Modifier.width(4.dp))
                                                Icon(Icons.Rounded.ChevronRight, null, modifier = Modifier.size(18.dp))
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        "recent_activity" -> if ("recent_activity" in state.visibleSections && state.recentActivities.isNotEmpty()) {
                            item(key = "mod_recent_activity") {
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
                    }
                }

                // Data Health Shortcut Banner when issues exist
                if (state.healthIssueCount > 0) {
                    item(key = "mod_health_shortcut") {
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

    // Dedicated Detail BottomSheets for ALL 3 clickable Net Worth Tiles (`总资产 / 流动现金 / 总负债`)
    val sheetSummary = state.summary
    val sheetType = activeTileSheet
    if (sheetType != null && sheetSummary != null && !isAppLocked) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { activeTileSheet = null },
            sheetState = sheetState,
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 18.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when (sheetType) {
                    NetWorthTileSheet.TOTAL_ASSETS -> {
                        Text(
                            text = if (isZh) "总资产明细构成" else "Total Assets Breakdown",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        MaskedAmountText(
                            amountMinor = sheetSummary.totalAssetsBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.heroAmount,
                            color = colors.inkPrimary,
                            autoResize = true,
                        )
                        HorizontalDivider(color = colors.border)
                        BreakdownRow(
                            label = if (isZh) "投资持仓市值 (${sheetSummary.holdings.size} 项)" else "Holdings Value (${sheetSummary.holdings.size})",
                            amountMinor = sheetSummary.totalHoldingsMarketValueBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                        )
                        BreakdownRow(
                            label = if (isZh) "账户现金合计" else "Total Cash",
                            amountMinor = sheetSummary.totalCashBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                        )
                        val byClass = sheetSummary.holdings
                            .groupBy { it.assetClass }
                            .mapValues { (_, list) -> list.sumOf { it.marketValueBaseMinor ?: 0L } }
                            .entries
                            .filter { it.value > 0L }
                            .sortedByDescending { it.value }
                            .take(6)
                        if (byClass.isNotEmpty()) {
                            HorizontalDivider(color = colors.border)
                            byClass.forEach { (cls, amt) ->
                                BreakdownRow(
                                    label = localizedAssetClassLabel(cls, isZh),
                                    amountMinor = amt,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Button(
                            onClick = {
                                activeTileSheet = null
                                onOpenHoldings()
                            },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Text(if (isZh) "前往全部持仓账本" else "Open Full Holdings Ledger")
                        }
                    }

                    NetWorthTileSheet.LIQUID_CASH -> {
                        Text(
                            text = if (isZh) "流动现金与真实可投资金" else "Liquid Cash & True Investable Reserve",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        BreakdownRow(
                            label = if (isZh) "个人真实可投现金" else "True Investable Cash",
                            amountMinor = sheetSummary.trueInvestableCashBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                            highlightColor = colors.sageAccent,
                        )
                        BreakdownRow(
                            label = if (isZh) "可用流动现金" else "Liquid Available Cash",
                            amountMinor = sheetSummary.liquidAvailableCashBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                        )
                        BreakdownRow(
                            label = if (isZh) "减：30天刚性账单预留" else "Less: 30d Mandatory Bills",
                            amountMinor = sheetSummary.reservedObligationsBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                        )
                        BreakdownRow(
                            label = if (isZh) "减：信用卡未结欠款" else "Less: Unpaid Credit Cards",
                            amountMinor = sheetSummary.unpaidCreditCardBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                        )
                        val cashAccounts = sheetSummary.cashBuckets.filter { it.balanceNativeMinor >= 0L }
                        if (cashAccounts.isNotEmpty()) {
                            HorizontalDivider(color = colors.border)
                            Text(
                                text = if (isZh) "分账户现金余额" else "Cash by Account",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkMuted,
                            )
                            cashAccounts.forEach { bucket ->
                                BreakdownRow(
                                    label = "${bucket.accountName} (${bucket.currency})",
                                    amountMinor = bucket.balanceNativeMinor,
                                    currency = bucket.currency,
                                    privacyMasked = privacyMasked,
                                )
                            }
                        }
                    }

                    NetWorthTileSheet.TOTAL_LIABILITIES -> {
                        Text(
                            text = if (isZh) "总负债与信用卡待还明细" else "Total Liabilities & Credit Cards",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        MaskedAmountText(
                            amountMinor = sheetSummary.totalLiabilitiesBaseMinor,
                            currency = state.baseCurrency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.heroAmount,
                            color = colors.statusWarn,
                            autoResize = true,
                        )
                        HorizontalDivider(color = colors.border)
                        if (state.creditCardFeatureEnabled && state.creditCardSnapshots.isNotEmpty()) {
                            Text(
                                text = if (isZh) "信用卡额度与还款明细 (${state.creditCardSnapshots.size})" else "Credit Cards (${state.creditCardSnapshots.size})",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkMuted,
                            )
                            state.creditCardSnapshots.forEach { cardSnap ->
                                CreditCardSummaryCard(
                                    snapshot = cardSnap,
                                    privacyMasked = privacyMasked,
                                    isZh = isZh,
                                    onRecordSpend = {
                                        activeTileSheet = null
                                        onOpenQuickRecordForCard("CREDIT_CARD_SPEND", cardSnap.accountId)
                                    },
                                    onRecordRepay = {
                                        activeTileSheet = null
                                        onOpenQuickRecordForCard("CREDIT_CARD_REPAY", cardSnap.accountId)
                                    },
                                    onEditCard = {
                                        activeTileSheet = null
                                        editingCreditCardAccount = state.accounts.firstOrNull { it.id == cardSnap.accountId }
                                    },
                                )
                            }
                        }
                        if (state.obligations.isNotEmpty()) {
                            Text(
                                text = if (isZh) "固定账单与周期性待付" else "Fixed Bills & Obligations",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkMuted,
                            )
                            state.obligations.forEach { ob ->
                                BreakdownRow(
                                    label = if (isZh) "${ob.name}（每月 ${ob.dayOfMonth} 日）" else "${ob.name} (Day ${ob.dayOfMonth})",
                                    amountMinor = ob.amountMinor,
                                    currency = ob.currency,
                                    privacyMasked = privacyMasked,
                                )
                            }
                        }
                        if ((!state.creditCardFeatureEnabled || state.creditCardSnapshots.isEmpty()) && state.obligations.isEmpty()) {
                            Text(
                                text = if (isZh) "当前暂无待付负债账单。" else "No recurring debt obligations recorded.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                        if (state.creditCardFeatureEnabled) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Button(
                                onClick = {
                                    activeTileSheet = null
                                    onOpenQuickRecord("CREDIT_CARD_REPAY")
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_sheet_quick_repay_card"),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Icon(Icons.Rounded.CreditCard, null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(if (isZh) "记一笔信用卡还款" else "Record Credit Card Repayment")
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(16.dp))
            }
        }
    }

    editingCreditCardAccount?.let { cardAcc ->
        CreditCardEditorDialog(
            title = if (isZh) "编辑信用卡" else "Edit Credit Card",
            initialAccount = cardAcc,
            defaultCurrency = cardAcc.defaultCurrency,
            isZh = isZh,
            privacyMasked = privacyMasked,
            onDismiss = { editingCreditCardAccount = null },
            onSave = { name, inst, currency, encodedNotes ->
                viewModel.updateCreditCardAccount(
                    accountId = cardAcc.id,
                    name = name,
                    institution = inst,
                    currency = currency,
                    encodedNotes = encodedNotes,
                )
                editingCreditCardAccount = null
            },
        )
    }
}

@Composable
private fun HeroNetWorthCard(
    scope: PortfolioScope,
    summary: PortfolioValuationSummary,
    baseCurrency: String,
    privacyMasked: Boolean,
    isZh: Boolean,
    onOpenBreakdown: () -> Unit,
    onClickTile: (NetWorthTileSheet) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpenBreakdown),
        shape = RoundedCornerShape(18.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.accentBorder),
    ) {
        Column {
            // Subtle champagne accent top hairline
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(2.5.dp)
                    .background(colors.accent.copy(alpha = 0.72f)),
            )
            Column(modifier = Modifier.padding(16.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            text = if (scope == PortfolioScope.INVESTMENT) {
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
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = if (isZh) "全部明细" else "Details",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.accent,
                        )
                        Icon(
                            imageVector = Icons.Rounded.ChevronRight,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                MaskedAmountText(
                    amountMinor = summary.netWorthBaseMinor,
                    currency = baseCurrency,
                    privacyMasked = privacyMasked,
                    style = GildstepType.heroAmount,
                    color = colors.inkPrimary,
                    autoResize = true,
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
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                    )
                }
                Spacer(modifier = Modifier.height(14.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    MetricMiniTile(
                        label = stringResource(R.string.overview_total_assets),
                        amountMinor = summary.totalAssetsBaseMinor,
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                        onClick = { onClickTile(NetWorthTileSheet.TOTAL_ASSETS) },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("tile_total_assets"),
                    )
                    MetricMiniTile(
                        label = stringResource(R.string.overview_liquid_cash),
                        amountMinor = summary.totalCashBaseMinor,
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                        onClick = { onClickTile(NetWorthTileSheet.LIQUID_CASH) },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("tile_liquid_cash"),
                    )
                    if (scope == PortfolioScope.NET_WORTH) {
                        MetricMiniTile(
                            label = stringResource(R.string.overview_total_liabilities),
                            amountMinor = summary.totalLiabilitiesBaseMinor,
                            currency = baseCurrency,
                            privacyMasked = privacyMasked,
                            onClick = { onClickTile(NetWorthTileSheet.TOTAL_LIABILITIES) },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("tile_total_liabilities"),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DualLensValuationAndReturnsCard(
    showReferenceLens: Boolean,
    showOfficialLens: Boolean,
    summary: PortfolioValuationSummary,
    baseCurrency: String,
    privacyMasked: Boolean,
    isZh: Boolean,
    qdiiPortfolioSummary: QdiiPortfolioEstimateSummary?,
    onOpenValuationCalibration: () -> Unit,
    onOpenReturns: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        borderColor = colors.accentBorder,
        contentPadding = PaddingValues(0.dp),
    ) {
        if (showReferenceLens) {
            val estSummary = qdiiPortfolioSummary
            val totalHoldings = estSummary?.cards?.size ?: 0
            val coveredCount = (totalHoldings - (estSummary?.unavailableFundCount ?: 0)).coerceAtLeast(0)
            val hasOvernight = estSummary != null && (estSummary.overnightEstimatedPnlBaseMinor != 0L || estSummary.overnightChangeBps != 0)
            val sessionBadge = when {
                estSummary == null || coveredCount == 0 ->
                    if (isZh) "等待行情" else "Pending"
                hasOvernight ->
                    if (isZh) "含美股夜盘" else "Overnight"
                else ->
                    if (isZh) "盘中参考" else "Intraday Ref"
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("card_today_reference_valuation")
                    .clickable(onClick = onOpenValuationCalibration)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isZh) "今日参考估值" else "Today's Reference Valuation",
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    StatusPill(text = sessionBadge, color = colors.accent, backgroundColor = colors.accentSoft)
                }
                if (estSummary != null && coveredCount > 0) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text(
                                text = if (isZh) "估算盈亏（覆盖 $coveredCount/$totalHoldings 只，仅供参考）" else "Est. P&L ($coveredCount/$totalHoldings covered)",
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
                                autoResize = true,
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            PnlBadge(bps = estSummary.totalEstimatedChangeBps)
                            if (hasOvernight) {
                                Spacer(modifier = Modifier.height(3.dp))
                                Text(
                                    text = if (isZh) {
                                        "夜盘 ${PrivacyFormatters.formatMinorCurrency(estSummary.overnightEstimatedPnlBaseMinor, estSummary.baseCurrency, privacyMasked, signed = true)}"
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
                        Icon(Icons.Rounded.ChevronRight, null, tint = colors.inkMuted, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }

        if (showReferenceLens && showOfficialLens) {
            HorizontalDivider(color = colors.border)
        }

        if (showOfficialLens) {
            val cumulativeOfficialPnl = summary.realizedPnlBaseMinor +
                summary.holdings.sumOf { it.unrealizedPnlBaseMinor ?: 0L }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("card_official_returns_summary")
                    .clickable(onClick = onOpenReturns)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isZh) "官方正式收益（确认净值口径）" else "Official Returns (Confirmed NAV)",
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = if (isZh) "收益分析" else "Details",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.accent,
                        )
                        Icon(Icons.Rounded.ChevronRight, null, tint = colors.accent, modifier = Modifier.size(16.dp))
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    MetricMiniTile(
                        label = if (isZh) "累计正式盈亏" else "Cumulative P&L",
                        amountMinor = cumulativeOfficialPnl,
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                    MetricMiniTile(
                        label = if (isZh) "当日正式盈亏" else "Daily Official",
                        amountMinor = summary.dailyPnlBaseMinor,
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

@Composable
private fun BreakdownRow(
    label: String,
    amountMinor: Long?,
    currency: String,
    privacyMasked: Boolean,
    highlightColor: androidx.compose.ui.graphics.Color? = null,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.inkSecondary,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.width(12.dp))
        MaskedAmountText(
            amountMinor = amountMinor,
            currency = currency,
            privacyMasked = privacyMasked,
            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
            color = highlightColor ?: colors.inkPrimary,
            animated = false,
            autoResize = true,
        )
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
                        text = if (isZh) "行情K线 · 全球指数 · 市场雷达 · 实时快讯" else "Quotes & K-Line · Global Indices · Market Radar · News",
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
    onClick: (() -> Unit)? = null,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        shape = RoundedCornerShape(12.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(horizontal = 9.dp, vertical = 9.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (onClick != null) {
                    Icon(
                        imageVector = Icons.Rounded.ChevronRight,
                        contentDescription = null,
                        tint = colors.inkMuted,
                        modifier = Modifier.size(13.dp),
                    )
                }
            }
            Spacer(modifier = Modifier.height(4.dp))
            MaskedAmountText(
                amountMinor = amountMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                animated = false,
                autoResize = true,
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
