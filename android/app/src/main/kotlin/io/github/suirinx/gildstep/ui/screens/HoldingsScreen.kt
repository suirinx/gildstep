package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Undo
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.ViewAgenda
import androidx.compose.material.icons.rounded.ViewStream
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.MergedActivityItem
import io.github.suirinx.gildstep.model.MobileProjectionActivityItem
import io.github.suirinx.gildstep.model.MobileProjectionHoldingItem
import io.github.suirinx.gildstep.model.MobileProjectionWatchlistItem
import io.github.suirinx.gildstep.ui.components.ConcentrationSlice
import io.github.suirinx.gildstep.ui.components.HoldingsHeatmapGrid
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PendingReviewNoticeBanner
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.SemiCircleArcGauge
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.GildstepUiState
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.roundToInt

enum class HoldingsSubTab {
    POSITIONS,
    INSIGHTS,
    ACTIVITIES,
    WATCHLIST,
}

@Composable
fun HoldingsScreen(
    uiState: GildstepUiState,
    onEditActivity: (MobileProjectionActivityItem) -> Unit,
    onReverseActivity: (MobileProjectionActivityItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val portfolio = uiState.portfolio
    val base = portfolio.baseProjection
    val currency = base.displayCurrency.ifBlank { base.baseCurrency }

    var activeSubTab by rememberSaveable { mutableStateOf(HoldingsSubTab.POSITIONS) }
    var groupedMode by rememberSaveable { mutableStateOf(true) }
    val expandedGroups = remember { mutableStateMapOf<String, Boolean>() }

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("screen_holdings"),
    ) {
        // Sub-tab pill bar
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = stringResource(R.string.nav_holdings),
                style = MaterialTheme.typography.headlineSmall,
                color = colors.inkPrimary,
            )
            SegmentedPillBar(
                items = HoldingsSubTab.entries,
                selectedItem = activeSubTab,
                onSelect = { activeSubTab = it },
                itemTestTag = { tab ->
                    when (tab) {
                        HoldingsSubTab.POSITIONS -> "holdings_subtab_positions"
                        HoldingsSubTab.INSIGHTS -> "holdings_subtab_insights"
                        HoldingsSubTab.ACTIVITIES -> "holdings_subtab_activities"
                        HoldingsSubTab.WATCHLIST -> "holdings_subtab_watchlist"
                    }
                },
                labelProvider = { tab ->
                    when (tab) {
                        HoldingsSubTab.POSITIONS -> stringResource(R.string.holdings_subtab_positions)
                        HoldingsSubTab.INSIGHTS -> stringResource(R.string.holdings_subtab_insights)
                        HoldingsSubTab.ACTIVITIES -> stringResource(R.string.holdings_subtab_activities)
                        HoldingsSubTab.WATCHLIST -> stringResource(R.string.holdings_subtab_watchlist)
                    }
                },
            )
        }

        when (activeSubTab) {
            HoldingsSubTab.POSITIONS -> PositionsTabContent(
                holdings = portfolio.holdings,
                baseCurrency = currency,
                privacyMasked = uiState.privacyMasked,
                groupedMode = groupedMode,
                onToggleGrouping = { groupedMode = !groupedMode },
                expandedGroups = expandedGroups,
            )

            HoldingsSubTab.INSIGHTS -> InsightsTabContent(
                uiState = uiState,
            )

            HoldingsSubTab.ACTIVITIES -> ActivitiesTabContent(
                activities = portfolio.mergedActivities,
                pendingCount = portfolio.activePendingDrafts.size,
                privacyMasked = uiState.privacyMasked,
                onEditActivity = onEditActivity,
                onReverseActivity = onReverseActivity,
            )

            HoldingsSubTab.WATCHLIST -> WatchlistTabContent(
                watchlist = base.watchlist.orEmpty(),
            )
        }
    }
}

@Composable
private fun PositionsTabContent(
    holdings: List<MobileProjectionHoldingItem>,
    baseCurrency: String,
    privacyMasked: Boolean,
    groupedMode: Boolean,
    onToggleGrouping: () -> Unit,
    expandedGroups: MutableMap<String, Boolean>,
) {
    val colors = GildstepThemeTokens.colors
    val totalMv = remember(holdings) {
        holdings.sumOf { it.marketValueBaseMinor ?: 0L }.coerceAtLeast(1L)
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "positions_toolbar") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        text = stringResource(R.string.holdings_count_label, holdings.size),
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.inkPrimary,
                    )
                    MaskedAmountText(
                        amountMinor = holdings.sumOf { it.marketValueBaseMinor ?: 0L },
                        currency = baseCurrency,
                        privacyMasked = privacyMasked,
                        style = GildstepType.tableNumber,
                        color = colors.inkMuted,
                    )
                }
                OutlinedButton(
                    onClick = onToggleGrouping,
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("toggle_holdings_grouping"),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                ) {
                    Icon(
                        imageVector = if (groupedMode) Icons.Rounded.ViewAgenda else Icons.Rounded.ViewStream,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(
                            if (groupedMode) R.string.holdings_view_grouped else R.string.holdings_view_flat,
                        ),
                        color = colors.accent,
                    )
                }
            }
        }

        if (holdings.isEmpty()) {
            item(key = "empty_holdings") {
                SectionCard {
                    Text(
                        text = stringResource(R.string.holdings_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkMuted,
                    )
                }
            }
        } else if (!groupedMode) {
            items(holdings.sortedByDescending { it.marketValueBaseMinor ?: 0L }, key = { "${it.accountId}:${it.assetId}" }) { item ->
                HoldingItemCard(
                    item = item,
                    baseCurrency = baseCurrency,
                    privacyMasked = privacyMasked,
                )
            }
        } else {
            val grouped = holdings
                .groupBy { it.assetClass.lowercase() }
                .entries
                .sortedByDescending { entry -> entry.value.sumOf { it.marketValueBaseMinor ?: 0L } }

            grouped.forEach { (assetClass, groupHoldings) ->
                val groupMv = groupHoldings.sumOf { it.marketValueBaseMinor ?: 0L }
                val weightPct = ((groupMv.toDouble() / totalMv.toDouble()) * 100.0).roundToInt()
                val isExpanded = expandedGroups[assetClass] ?: true

                item(key = "group_$assetClass") {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("holdings_group_$assetClass"),
                        shape = RoundedCornerShape(16.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.border),
                    ) {
                        Column {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 52.dp)
                                    .clickable { expandedGroups[assetClass] = !isExpanded }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = localizedAssetClassName(assetClass),
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = stringResource(
                                            R.string.holdings_group_summary,
                                            groupHoldings.size,
                                            "$weightPct%",
                                        ),
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    MaskedAmountText(
                                        amountMinor = groupMv,
                                        currency = baseCurrency,
                                        privacyMasked = privacyMasked,
                                        style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    Icon(
                                        imageVector = if (isExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                        contentDescription = stringResource(R.string.cd_expand_group),
                                        tint = colors.inkSecondary,
                                    )
                                }
                            }

                            if (isExpanded) {
                                groupHoldings
                                    .sortedByDescending { it.marketValueBaseMinor ?: 0L }
                                    .forEach { holding ->
                                        HorizontalDivider(color = colors.border)
                                        HoldingRowInner(
                                            item = holding,
                                            baseCurrency = baseCurrency,
                                            privacyMasked = privacyMasked,
                                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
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
private fun HoldingItemCard(
    item: MobileProjectionHoldingItem,
    baseCurrency: String,
    privacyMasked: Boolean,
) {
    SectionCard(contentPadding = PaddingValues(14.dp)) {
        HoldingRowInner(
            item = item,
            baseCurrency = baseCurrency,
            privacyMasked = privacyMasked,
        )
    }
}

@Composable
private fun HoldingRowInner(
    item: MobileProjectionHoldingItem,
    baseCurrency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = item.symbol,
                        style = GildstepType.metricSmall.copy(fontWeight = FontWeight.Bold),
                        color = colors.inkPrimary,
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(colors.elevated)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = item.market,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                        )
                    }
                }
                Text(
                    text = item.name,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            Column(horizontalAlignment = Alignment.End) {
                MaskedAmountText(
                    amountMinor = item.marketValueBaseMinor,
                    currency = baseCurrency,
                    privacyMasked = privacyMasked,
                    style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.inkPrimary,
                )
                Spacer(modifier = Modifier.height(3.dp))
                PnlBadge(bps = item.returnRatioBps)
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val qtyStr = PrivacyFormatters.formatQuantityScaled(item.quantityScaled, privacyMasked)
            val avgStr = PrivacyFormatters.formatPriceScaled(
                priceScaled = item.avgCostUnitPriceScaled,
                currency = item.currency,
                privacyMasked = privacyMasked,
            )
            Text(
                text = "${stringResource(R.string.holdings_qty_label, qtyStr)} · ${stringResource(R.string.holdings_avg_cost_label, avgStr)}",
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(modifier = Modifier.width(8.dp))
            MaskedAmountText(
                amountMinor = item.unrealizedPnlBaseMinor,
                currency = baseCurrency,
                privacyMasked = privacyMasked,
                signed = true,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = colors.pnlColor(item.unrealizedPnlBaseMinor),
            )
        }
    }
}

@Composable
private fun InsightsTabContent(
    uiState: GildstepUiState,
) {
    val colors = GildstepThemeTokens.colors
    val portfolio = uiState.portfolio
    val holdings = portfolio.holdings
    val accountNameMap = remember(portfolio.accounts) {
        portfolio.accounts.associate { it.id to it.name }
    }
    val totalMv = remember(holdings) {
        holdings.sumOf { it.marketValueBaseMinor ?: 0L }.coerceAtLeast(1L).toFloat()
    }

    val byAssetClass = holdings
        .groupBy { it.assetClass.lowercase() }
        .map { (k, list) ->
            ConcentrationSlice(
                label = localizedAssetClassName(k),
                weightFraction = list.sumOf { it.marketValueBaseMinor ?: 0L }.toFloat() / totalMv,
            )
        }

    val byCurrency = remember(holdings, totalMv) {
        holdings
            .groupBy { it.currency.uppercase() }
            .map { (ccy, list) ->
                ConcentrationSlice(
                    label = ccy,
                    weightFraction = list.sumOf { it.marketValueBaseMinor ?: 0L }.toFloat() / totalMv,
                )
            }
    }

    val byAccount = remember(holdings, accountNameMap, totalMv) {
        holdings
            .groupBy { accountNameMap[it.accountId] ?: it.accountId }
            .map { (accName, list) ->
                ConcentrationSlice(
                    label = accName,
                    weightFraction = list.sumOf { it.marketValueBaseMinor ?: 0L }.toFloat() / totalMv,
                )
            }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("holdings_insights_list"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "concentration_gauges") {
            SectionCard(title = stringResource(R.string.insights_concentration_title)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SemiCircleArcGauge(
                        title = stringResource(R.string.insights_gauge_asset_class),
                        slices = byAssetClass,
                        modifier = Modifier.weight(1f),
                    )
                    SemiCircleArcGauge(
                        title = stringResource(R.string.insights_gauge_currency),
                        slices = byCurrency,
                        modifier = Modifier.weight(1f),
                    )
                    SemiCircleArcGauge(
                        title = stringResource(R.string.insights_gauge_account),
                        slices = byAccount,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        item(key = "heatmap") {
            SectionCard(
                title = stringResource(R.string.insights_heatmap_title),
                subtitle = stringResource(R.string.insights_heatmap_subtitle),
            ) {
                HoldingsHeatmapGrid(holdings = holdings)
            }
        }

        val fxRates = portfolio.baseProjection.fxRatesSnapshot
        if (fxRates.isNotEmpty()) {
            item(key = "fx_snapshot") {
                SectionCard(title = stringResource(R.string.insights_fx_title)) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        fxRates.forEach { fx ->
                            val rateText = BigDecimal.valueOf(fx.rateMicros, 6)
                                .setScale(4, RoundingMode.HALF_UP)
                                .toPlainString()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(colors.elevated)
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = fx.pair,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = rateText,
                                    style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.accent,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ActivitiesTabContent(
    activities: List<MergedActivityItem>,
    pendingCount: Int,
    privacyMasked: Boolean,
    onEditActivity: (MobileProjectionActivityItem) -> Unit,
    onReverseActivity: (MobileProjectionActivityItem) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("holdings_activities_list"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (pendingCount > 0) {
            item(key = "pending_banner") {
                PendingReviewNoticeBanner(pendingCount = pendingCount)
            }
        }

        if (activities.isEmpty()) {
            item(key = "empty_activities") {
                SectionCard {
                    Text(
                        text = stringResource(R.string.activities_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkMuted,
                    )
                }
            }
        } else {
            items(activities, key = { "${it.activity.id}_${it.pendingDraftId.orEmpty()}" }) { item ->
                val act = item.activity
                SectionCard(
                    contentPadding = PaddingValues(14.dp),
                    borderColor = if (item.isPendingSync) colors.accentBorder else colors.border,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(colors.elevated)
                                    .padding(horizontal = 8.dp, vertical = 3.dp),
                            ) {
                                Text(
                                    text = act.eventType,
                                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                )
                            }
                            if (!act.symbol.isNullOrBlank()) {
                                Text(
                                    text = act.symbol,
                                    style = GildstepType.metricSmall.copy(fontWeight = FontWeight.Bold),
                                    color = colors.inkPrimary,
                                )
                            }
                            if (item.isPendingSync) {
                                val badgeRes = when {
                                    item.isPendingReversal -> R.string.badge_pending_reversal
                                    item.isSupersededByEdit -> R.string.badge_pending_edit
                                    else -> R.string.badge_pending_sync
                                }
                                StatusPill(
                                    text = stringResource(badgeRes),
                                    color = colors.accent,
                                    backgroundColor = colors.accentSoft,
                                    modifier = Modifier.testTag("badge_pending_activity"),
                                )
                            }
                        }
                        MaskedAmountText(
                            amountMinor = act.amountMinor,
                            currency = act.currency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = act.accountName,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = act.eventDate,
                            style = GildstepType.tabularLabel,
                            color = colors.inkMuted,
                        )
                    }

                    if (act.feeMinor > 0L || act.taxMinor > 0L) {
                        Spacer(modifier = Modifier.height(4.dp))
                        val feeStr = PrivacyFormatters.formatMinorCurrency(act.feeMinor, act.currency, privacyMasked)
                        val taxStr = PrivacyFormatters.formatMinorCurrency(act.taxMinor, act.currency, privacyMasked)
                        Text(
                            text = stringResource(R.string.activities_fee_tax, feeStr, taxStr),
                            style = GildstepType.tabularLabel,
                            color = colors.inkMuted,
                        )
                    }

                    if (!act.note.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = act.note,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    if (!item.isPendingSync && act.reversible) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedButton(
                                onClick = { onEditActivity(act) },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_edit_activity_${act.id}"),
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Edit,
                                    contentDescription = null,
                                    tint = colors.inkPrimary,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = stringResource(R.string.action_edit),
                                    color = colors.inkPrimary,
                                )
                            }
                            OutlinedButton(
                                onClick = { onReverseActivity(act) },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_reverse_activity_${act.id}"),
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.5f)),
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Rounded.Undo,
                                    contentDescription = null,
                                    tint = colors.statusWarn,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = stringResource(R.string.action_reverse),
                                    color = colors.statusWarn,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WatchlistTabContent(
    watchlist: List<MobileProjectionWatchlistItem>,
) {
    val colors = GildstepThemeTokens.colors
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("holdings_watchlist_list"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (watchlist.isEmpty()) {
            item(key = "empty_watchlist") {
                SectionCard {
                    Text(
                        text = stringResource(R.string.watchlist_empty),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkMuted,
                    )
                }
            }
        } else {
            items(watchlist, key = { "${it.market}:${it.symbol}" }) { item ->
                SectionCard(contentPadding = PaddingValues(14.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = item.symbol,
                                    style = GildstepType.metricSmall.copy(fontWeight = FontWeight.Bold),
                                    color = colors.inkPrimary,
                                )
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(colors.elevated)
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                ) {
                                    Text(
                                        text = item.market,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                    )
                                }
                            }
                            Text(
                                text = item.name,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(modifier = Modifier.width(8.dp))
                        Column(horizontalAlignment = Alignment.End) {
                            val prefix = item.currency?.let { PrivacyFormatters.currencySymbol(it) }.orEmpty()
                            Text(
                                text = item.lastPrice?.let { "$prefix$it" } ?: PrivacyFormatters.PLACEHOLDER_EMPTY,
                                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                            )
                            Spacer(modifier = Modifier.height(3.dp))
                            PnlBadge(bps = item.changeBps)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun localizedAssetClassName(assetClass: String): String = when (assetClass.lowercase()) {
    "etf" -> stringResource(R.string.asset_class_etf)
    "equity_cn" -> stringResource(R.string.asset_class_equity_cn)
    "equity_us" -> stringResource(R.string.asset_class_equity_us)
    "equity_hk" -> stringResource(R.string.asset_class_equity_hk)
    "fixed_income" -> stringResource(R.string.asset_class_fixed_income)
    "gold" -> stringResource(R.string.asset_class_gold)
    "cash" -> stringResource(R.string.asset_class_cash)
    else -> stringResource(R.string.asset_class_other)
}
