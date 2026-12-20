package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AddAlert
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.MatchedCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimate
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.FundMultiQuarterEvolution
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.PersistedValuationDeviation
import io.github.suirinx.gildstep.ui.components.DeleteHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.EditHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.FundDetailExtendedSections
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.PublicQuoteKlineCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAlertRuleKind
import io.github.suirinx.gildstep.ui.localizedEventType
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.AssetDetailState

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AssetDetailScreen(
    detail: AssetDetailState,
    baseCurrency: String,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onQuickAction: (eventType: String) -> Unit,
    onAddAlert: (kind: String, priceScaled: Long) -> Unit,
    onSelectChartInterval: (PublicChartInterval) -> Unit = {},
    onRefreshChart: () -> Unit = {},
    hideTrendCharts: Boolean = false,
    fundEstimate: QdiiReferenceEstimate? = null,
    fundDisclosure: FundTopHoldingsDisclosure? = null,
    allFundDisclosures: List<FundTopHoldingsDisclosure> = emptyList(),
    quotaItem: QdiiQuotaItem? = null,
    isQuotaWatched: Boolean = false,
    persistedDeviations: List<PersistedValuationDeviation> = emptyList(),
    upcomingCalendarEvents: List<MatchedCalendarEvent> = emptyList(),
    fundSipPlan: DcaPlanRecord? = null,
    fundEvolution: FundMultiQuarterEvolution? = null,
    onOpenOfficialReturns: () -> Unit = {},
    onOpenCompareFunds: (String) -> Unit = {},
    onToggleQuotaWatch: (String) -> Unit = {},
    onRefreshQuota: (String) -> Unit = {},
    onOpenSipManager: () -> Unit = {},
    onOpenCalibration: () -> Unit = {},
    accounts: List<AccountRecord> = emptyList(),
    onEditHoldingPosition: ((sharesScaled: Long, avgCostScaled: Long, accountId: String, customName: String) -> Unit)? = null,
    onDeleteHoldingPosition: ((purgeAll: Boolean) -> Unit)? = null,
    onClickRelatedLedgerItem: ((ActivityPageItem) -> Unit)? = null,
    onTradeViaBroker: ((symbol: String) -> Unit)? = null,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val holding = detail.holding
    var showAlertDialog by rememberSaveable { mutableStateOf(false) }
    var alertKind by rememberSaveable { mutableStateOf("price_above") }
    var alertPriceText by rememberSaveable { mutableStateOf("") }
    var overflowExpanded by rememberSaveable { mutableStateOf(false) }
    var showEditHoldingDialog by rememberSaveable { mutableStateOf(false) }
    var showDeleteHoldingDialog by rememberSaveable { mutableStateOf(false) }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_asset_detail"),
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
                            imageVector = Icons.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = {
                    val isOption = holding.assetClass.equals("option", ignoreCase = true) ||
                        holding.assetClass.equals("options", ignoreCase = true) ||
                        Regex("""^[A-Z]{1,6}\s*\d{6}[CP]\d{8}$""").matches(holding.symbol.trim())
                    val displayName = if (UsStockNamePolicy.isUsMarket(holding.market) && !isOption) {
                        UsStockNamePolicy.resolveCanonicalUsName(holding.symbol, rawName = holding.name)
                    } else {
                        holding.name
                    }
                    Column {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(displayName, style = MaterialTheme.typography.titleMedium)
                            if (isOption) {
                                StatusPill(
                                    text = if (isZh) "期权合约" else "Option",
                                    color = colors.accent,
                                    backgroundColor = colors.accentSoft,
                                )
                            }
                        }
                        val subtitleParts = listOfNotNull(
                            holding.symbol,
                            detail.accountName.takeIf { it.isNotBlank() },
                            holding.currency,
                        ).joinToString(" · ")
                        Text(
                            text = subtitleParts,
                            style = GildstepType.tabularLabel,
                            color = colors.inkMuted,
                        )
                    }
                },
                actions = {
                    if (onEditHoldingPosition != null || onDeleteHoldingPosition != null) {
                        Box {
                            IconButton(
                                onClick = { overflowExpanded = true },
                                modifier = Modifier
                                    .size(48.dp)
                                    .testTag("btn_asset_detail_more"),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.MoreVert,
                                    contentDescription = if (isZh) "持仓操作" else "Holding actions",
                                    tint = colors.inkPrimary,
                                )
                            }
                            if (!isAppLocked) {
                                DropdownMenu(
                                    expanded = overflowExpanded,
                                    onDismissRequest = { overflowExpanded = false },
                                    containerColor = colors.elevated,
                                ) {
                                    if (onEditHoldingPosition != null) {
                                        DropdownMenuItem(
                                            text = { Text(if (isZh) "编辑持仓" else "Edit Holding", color = colors.inkPrimary) },
                                            leadingIcon = { Icon(Icons.Rounded.Edit, null, tint = colors.accent) },
                                            onClick = {
                                                overflowExpanded = false
                                                showEditHoldingDialog = true
                                            },
                                        )
                                    }
                                    if (onDeleteHoldingPosition != null) {
                                        DropdownMenuItem(
                                            text = { Text(if (isZh) "删除持仓" else "Delete Holding", color = colors.statusDanger) },
                                            leadingIcon = { Icon(Icons.Rounded.Delete, null, tint = colors.statusDanger) },
                                            onClick = {
                                                overflowExpanded = false
                                                showDeleteHoldingDialog = true
                                            },
                                        )
                                    }
                                }
                            }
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
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Core Position Summary (Round 6 Batch 6: honestly label cost basis vs live market value!)
            item {
                val hasMarketVal = holding.marketValueBaseMinor != null
                SectionCard(borderColor = colors.accentBorder) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (hasMarketVal) {
                                if (isZh) "当前持仓市值" else "Market Value"
                            } else {
                                if (isZh) "持仓成本基准（待获取市价）" else "Cost Basis (Market Price Pending)"
                            },
                            style = MaterialTheme.typography.labelMedium,
                            color = if (hasMarketVal) colors.inkSecondary else colors.statusWarn,
                        )
                        if (!hasMarketVal) {
                            StatusPill(
                                text = if (isZh) "待更新行情" else "Price Pending",
                                color = colors.statusWarn,
                                backgroundColor = colors.statusWarnSoft,
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    MaskedAmountText(
                        amountMinor = holding.marketValueBaseMinor ?: if (holding.missingFx) null else holding.costBasisBaseMinor,
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                        style = GildstepType.heroAmount,
                        color = colors.inkPrimary,
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    PnlBadge(
                        bps = holding.returnBps,
                        amountMinor = holding.unrealizedPnlBaseMinor,
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    KeyValueLine(
                        label = stringResource(R.string.field_quantity),
                        value = PrivacyFormatters.formatQuantityScaled(holding.quantityScaled, privacyMasked),
                    )
                    KeyValueLine(
                        label = if (isZh) "持仓均价" else "Avg Cost",
                        value = PrivacyFormatters.formatPriceScaled(holding.avgCostUnitPriceScaled, holding.currency, privacyMasked),
                    )
                    KeyValueLine(
                        label = if (isZh) "最新市价" else "Market Price",
                        value = PrivacyFormatters.formatPriceScaled(holding.marketPriceScaled, holding.currency, privacyMasked),
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = { onQuickAction("BUY") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Text(localizedEventType("BUY", isZh))
                        }
                        OutlinedButton(
                            onClick = { onQuickAction("SELL") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Text(localizedEventType("SELL", isZh))
                        }
                        OutlinedButton(
                            onClick = { onQuickAction("DIVIDEND") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Text(localizedEventType("DIVIDEND", isZh))
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = { onQuickAction("CALIBRATE_SHARES") },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 44.dp),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Text(if (isZh) "校准总份额" else "Calibrate", maxLines = 1)
                        }
                        if (onEditHoldingPosition != null) {
                            OutlinedButton(
                                onClick = { showEditHoldingDialog = true },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .testTag("btn_asset_detail_edit_holding"),
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                            ) {
                                Text(if (isZh) "编辑持仓" else "Edit Holding", maxLines = 1)
                            }
                        }
                        if (onDeleteHoldingPosition != null) {
                            OutlinedButton(
                                onClick = { showDeleteHoldingDialog = true },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .testTag("btn_asset_detail_delete_holding"),
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.5f)),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.statusDanger),
                            ) {
                                Text(if (isZh) "删除持仓" else "Delete", maxLines = 1)
                            }
                        }
                    }
                    if (onTradeViaBroker != null &&
                        holding.market.equals("US", ignoreCase = true) &&
                        holding.symbol.isNotBlank()
                    ) {
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedButton(
                            onClick = { onTradeViaBroker(holding.symbol) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp)
                                .testTag("btn_asset_detail_trade_broker"),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Text(if (isZh) "券商交易 (${holding.symbol})" else "Trade via Broker (${holding.symbol})", maxLines = 1)
                        }
                    }
                }
            }

            // Round 3 Task 2: Free Public-Source Live Quote & Multi-Timeframe K-Line (respects hideTrendCharts)
            if (!hideTrendCharts && holding.market !in setOf("CASH_FI", "NON_STANDARD") && holding.symbol.isNotBlank()) {
                item {
                    PublicQuoteKlineCard(
                        symbol = holding.symbol,
                        displayName = if (UsStockNamePolicy.isUsMarket(holding.market)) {
                            UsStockNamePolicy.resolveCanonicalUsName(holding.symbol, rawName = holding.name)
                        } else {
                            holding.name
                        },
                        market = holding.market,
                        currency = holding.currency,
                        interval = detail.chartInterval,
                        snapshot = detail.chartSnapshot,
                        isLoading = detail.isLoadingChart,
                        errorMessage = detail.chartError,
                        onSelectInterval = onSelectChartInterval,
                        onRefresh = onRefreshChart,
                        privacyMasked = privacyMasked,
                    )
                }
            }

            // Round 5 Batch 3: 12-Section Fund-Specific Detail Chain for mutual funds / QDII / ETFs
            val isFundAsset = holding.market in setOf("CN_OTC_FUND", "CN_ETF") ||
                holding.assetClass.lowercase() in setOf("fund", "etf") ||
                fundDisclosure != null ||
                quotaItem != null
            if (isFundAsset) {
                item {
                    val effectiveDisclosure = fundEvolution?.quarters?.firstOrNull() ?: fundDisclosure
                    val effectivePriorDisclosure = fundEvolution?.quarters?.getOrNull(1)
                    FundDetailExtendedSections(
                        holding = holding,
                        privacyMasked = privacyMasked,
                        estimate = fundEstimate,
                        disclosure = effectiveDisclosure,
                        priorDisclosure = effectivePriorDisclosure,
                        allDisclosures = allFundDisclosures,
                        quotaItem = quotaItem,
                        isQuotaWatched = isQuotaWatched,
                        persistedDeviations = persistedDeviations,
                        upcomingCalendarEvents = upcomingCalendarEvents,
                        fundSipPlan = fundSipPlan,
                        fundEvolution = fundEvolution,
                        onOpenOfficialReturns = onOpenOfficialReturns,
                        onOpenCompareFunds = onOpenCompareFunds,
                        onToggleQuotaWatch = onToggleQuotaWatch,
                        onRefreshQuota = onRefreshQuota,
                        onOpenSipManager = onOpenSipManager,
                        onOpenCalibration = onOpenCalibration,
                    )
                }
            }

            // ETF Lookthrough (`fund_disclosures`)
            if (detail.etfTopHoldings.isNotEmpty()) {
                item {
                    SectionCard(
                        title = stringResource(R.string.detail_etf_lookthrough),
                        subtitle = detail.fundDisclosure?.let { "${it.reportPeriod} · ${it.sourceName}" },
                    ) {
                        detail.etfTopHoldings.forEachIndexed { idx, h ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "${h.name} (${h.symbol})",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.inkPrimary,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = PrivacyFormatters.formatReturnBps(h.weightBps).removePrefix("+"),
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.accent,
                                )
                            }
                        }
                    }
                }
            }

            // Price Alerts
            item {
                SectionCard(
                    title = stringResource(R.string.detail_price_alerts),
                    trailing = {
                        IconButton(onClick = { showAlertDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.AddAlert, contentDescription = null, tint = colors.accent)
                        }
                    },
                ) {
                    if (detail.alertRules.isEmpty()) {
                        Text(
                            text = if (isZh) "暂未设置价格提醒。" else "No price alerts configured.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        detail.alertRules.forEach { rule ->
                            KeyValueLine(
                                label = localizedAlertRuleKind(rule.kind, isZh),
                                value = PrivacyFormatters.formatPriceScaled(rule.thresholdValue, holding.currency, privacyMasked),
                            )
                        }
                    }
                }
            }

            // Related Ledger Entries
            item {
                Text(
                    text = stringResource(R.string.detail_related_ledger),
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkSecondary,
                )
            }

            items(detail.relatedEvents, key = { it.event.id }) { item ->
                SectionCard(
                    modifier = if (onClickRelatedLedgerItem != null) {
                        Modifier.clickable { onClickRelatedLedgerItem(item) }
                    } else {
                        Modifier
                    },
                    contentPadding = PaddingValues(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${localizedEventType(item.event.eventType, isZh)} · ${item.event.businessDate}",
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (onClickRelatedLedgerItem != null) {
                                    "${item.accountName} · ${if (isZh) "点击编辑或冲销" else "Tap to edit or reverse"}"
                                } else {
                                    item.accountName
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                        MaskedAmountText(
                            amountMinor = item.grossAmountMinor,
                            currency = item.currency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                        )
                    }
                }
            }
        }
    }

    if (showAlertDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showAlertDialog = false },
            containerColor = colors.card,
            title = { Text(stringResource(R.string.detail_price_alerts), color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SegmentedPillBar(
                        items = listOf("price_above", "price_below"),
                        selectedItem = alertKind,
                        onSelect = { alertKind = it },
                        labelProvider = {
                            if (it == "price_above") {
                                if (isZh) "高于或等于" else "At or Above"
                            } else {
                                if (isZh) "低于或等于" else "At or Below"
                            }
                        },
                    )
                    OutlinedTextField(
                        value = alertPriceText,
                        onValueChange = { alertPriceText = it },
                        label = { Text(stringResource(R.string.field_unit_price)) },
                        visualTransformation = sensitiveInputVisualTransformation(privacyMasked),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val parsed = MoneyMath.parseScaledPrice(alertPriceText)
                        if (parsed is MoneyParseResult.Ok && parsed.value > 0L) {
                            onAddAlert(alertKind, parsed.value)
                            alertPriceText = ""
                            showAlertDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showAlertDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showEditHoldingDialog && onEditHoldingPosition != null) {
        EditHoldingPositionDialog(
            holding = holding,
            accounts = accounts,
            privacyMasked = privacyMasked,
            isZh = isZh,
            onDismiss = { showEditHoldingDialog = false },
            onSave = { sharesScaled, avgCostScaled, accId, customName ->
                onEditHoldingPosition(sharesScaled, avgCostScaled, accId, customName)
                showEditHoldingDialog = false
            },
        )
    }

    if (showDeleteHoldingDialog && onDeleteHoldingPosition != null) {
        DeleteHoldingPositionDialog(
            holding = holding,
            isZh = isZh,
            onDismiss = { showDeleteHoldingDialog = false },
            onConfirmDelete = { purgeAll ->
                onDeleteHoldingPosition(purgeAll)
                showDeleteHoldingDialog = false
            },
        )
    }
}

@Composable
private fun KeyValueLine(label: String, value: String) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(text = label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
        Text(text = value, style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold), color = colors.inkPrimary)
    }
}
