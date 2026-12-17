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
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.History
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.QuoteFreshnessStrip
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAccountType
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val HOLDINGS_TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HoldingsScreen(
    viewModel: HoldingsViewModel,
    privacyMasked: Boolean,
    onSelectHolding: (ComputedHolding) -> Unit,
    onOpenAddHolding: () -> Unit = {},
    listState: LazyListState = rememberLazyListState(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var showTimeMachineDialog by rememberSaveable { mutableStateOf(false) }
    var dateInput by rememberSaveable { mutableStateOf(state.timeMachineDate ?: LocalDate.now().minusMonths(1).toString()) }
    var showCreateAccountDialog by rememberSaveable { mutableStateOf(false) }
    var newAccName by rememberSaveable { mutableStateOf("") }
    var newAccInst by rememberSaveable { mutableStateOf("") }
    var newAccType by rememberSaveable { mutableStateOf(AccountType.BROKER) }
    var newAccCurrency by rememberSaveable { mutableStateOf(state.baseCurrency) }

    val lastRefreshFormatted = state.quoteCoordinatorState.lastRefreshAtUtc?.let { iso ->
        runCatching {
            Instant.parse(iso).atZone(ZoneId.systemDefault()).format(HOLDINGS_TIME_FMT)
        }.getOrNull()
    }

    PullToRefreshBox(
        isRefreshing = state.isRefreshingQuotes,
        onRefresh = { viewModel.refreshLiveQuotes() },
        modifier = Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .testTag("screen_holdings"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Header Bar: Title + Add Holding (4-in-1) separated cleanly from Create Account + Time Machine
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.holdings_title),
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.inkPrimary,
                        )
                        Button(
                            onClick = onOpenAddHolding,
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("btn_holdings_add_holding"),
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "添加持仓" else "Add Holding", maxLines = 1)
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = { showCreateAccountDialog = true },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("btn_holdings_add_account"),
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "新建账户" else "New Account", maxLines = 1)
                        }
                        if (state.timeMachineDate != null) {
                            OutlinedButton(
                                onClick = { viewModel.setTimeMachineDate(null) },
                                modifier = Modifier.heightIn(min = 48.dp),
                                shape = RoundedCornerShape(12.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp),
                                border = BorderStroke(1.dp, colors.accentBorder),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                            ) {
                                Text(stringResource(R.string.holdings_time_machine_live))
                            }
                        }
                        OutlinedButton(
                            onClick = { showTimeMachineDialog = true },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("btn_time_machine"),
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Icon(Icons.Rounded.History, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(stringResource(R.string.holdings_time_machine), maxLines = 1)
                        }
                    }
                }
            }

            // A05: Multi-Account Filter Strip
            if (state.accounts.isNotEmpty()) {
                item {
                    val accountOptions: List<String?> = listOf(null) + state.accounts.map { it.id }
                    SegmentedPillBar(
                        items = accountOptions,
                        selectedItem = state.selectedAccountFilterId,
                        onSelect = { viewModel.setAccountFilter(it) },
                        labelProvider = { id ->
                            if (id == null) {
                                if (isZh) "全部账户 (${state.accounts.size})" else "All Accounts (${state.accounts.size})"
                            } else {
                                state.accounts.firstOrNull { it.id == id }?.name ?: id
                            }
                        },
                    )
                }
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

            state.timeMachineDate?.let { replayDate ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.accentSoft,
                        border = BorderStroke(1.dp, colors.accentBorder),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = stringResource(R.string.holdings_time_machine_active, replayDate),
                            style = MaterialTheme.typography.labelLarge,
                            color = colors.accent,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        )
                    }
                }
            }

            if (!state.isLoading && state.groups.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = stringResource(R.string.holdings_empty),
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }

            items(state.groups, key = { it.assetClass }) { group ->
                SectionCard(contentPadding = PaddingValues(0.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 54.dp)
                            .clickable { viewModel.toggleGroupExpanded(group.assetClass) }
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(
                                imageVector = if (group.expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                contentDescription = stringResource(R.string.cd_expand_group),
                                tint = colors.inkSecondary,
                            )
                            Text(
                                text = assetClassLabel(group.assetClass),
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            StatusPill(
                                text = "${group.holdings.size}",
                                color = colors.inkSecondary,
                                backgroundColor = colors.elevated,
                            )
                        }
                        if (group.subtotalBaseMinor == null) {
                            Text(
                                text = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else "--",
                                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkMuted,
                                maxLines = 1,
                            )
                        } else {
                            MaskedAmountText(
                                amountMinor = group.subtotalBaseMinor,
                                currency = state.baseCurrency,
                                privacyMasked = privacyMasked,
                                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                                animated = false,
                            )
                        }
                    }

                    if (group.expanded) {
                        group.holdings.forEach { holding ->
                            HorizontalDivider(color = colors.border)
                            HoldingCompactRow(
                                holding = holding,
                                baseCurrency = state.baseCurrency,
                                privacyMasked = privacyMasked,
                                onClick = { onSelectHolding(holding) },
                            )
                        }
                    }
                }
            }
        }
    }

    if (showTimeMachineDialog) {
        AlertDialog(
            onDismissRequest = { showTimeMachineDialog = false },
            containerColor = colors.card,
            title = { Text(stringResource(R.string.holdings_time_machine), color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = dateInput,
                        onValueChange = { dateInput = it },
                        label = { Text(stringResource(R.string.field_date)) },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val valid = runCatching { LocalDate.parse(dateInput.trim()) }.isSuccess
                        if (valid) {
                            viewModel.setTimeMachineDate(dateInput.trim())
                            showTimeMachineDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Text(stringResource(R.string.action_confirm))
                }
            },
            dismissButton = {
                TextButton(onClick = { showTimeMachineDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // A05: Create Account Dialog directly from Holdings
    if (showCreateAccountDialog) {
        AlertDialog(
            onDismissRequest = { showCreateAccountDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "新建账户" else "Create Account", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = newAccName,
                        onValueChange = { newAccName = it },
                        label = { Text(if (isZh) "账户名称（如 招商证券/天天基金）" else "Account Name") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = newAccInst,
                        onValueChange = { newAccInst = it },
                        label = { Text(if (isZh) "所属机构（可选）" else "Institution (Optional)") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    SegmentedPillBar(
                        items = listOf(AccountType.BROKER, AccountType.FUND_PLATFORM, AccountType.BANK, AccountType.CRYPTO_EXCHANGE, AccountType.CREDIT_CARD),
                        selectedItem = newAccType,
                        onSelect = { newAccType = it },
                        labelProvider = { localizedAccountType(it, isZh) },
                    )
                    SegmentedPillBar(
                        items = GildstepConstants.SUPPORTED_CURRENCIES.take(6),
                        selectedItem = newAccCurrency,
                        onSelect = { newAccCurrency = it },
                        labelProvider = { it },
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (newAccName.isNotBlank()) {
                            viewModel.createAccount(
                                name = newAccName,
                                institution = newAccInst,
                                accountType = newAccType,
                                currency = newAccCurrency,
                            )
                            newAccName = ""
                            newAccInst = ""
                            showCreateAccountDialog = false
                        }
                    },
                    enabled = newAccName.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showCreateAccountDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun HoldingCompactRow(
    holding: ComputedHolding,
    baseCurrency: String,
    privacyMasked: Boolean,
    onClick: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            val isZh = isChineseLocale()
            val isOptionPosition = holding.assetClass.equals("option", ignoreCase = true) ||
                holding.assetClass.equals("options", ignoreCase = true) ||
                OCC_OPTION_SYMBOL_REGEX.matches(holding.symbol.trim())
            val resolvedName = if (UsStockNamePolicy.isUsMarket(holding.market) && !isOptionPosition) {
                UsStockNamePolicy.resolveCanonicalUsName(holding.symbol, rawName = holding.name)
            } else {
                holding.name
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = resolvedName,
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (isOptionPosition) {
                    StatusPill(
                        text = if (isZh) "期权" else "OPT",
                        color = colors.accent,
                        backgroundColor = colors.accentSoft,
                    )
                }
                Text(
                    text = holding.symbol,
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                    maxLines = 1,
                )
            }
            Spacer(modifier = Modifier.height(3.dp))
            val qtyStr = PrivacyFormatters.formatQuantityScaled(holding.quantityScaled, privacyMasked)
            val avgStr = PrivacyFormatters.formatPriceScaled(holding.avgCostUnitPriceScaled, holding.currency, privacyMasked)
            Text(
                text = stringResource(R.string.holdings_qty_cost, qtyStr, avgStr),
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(modifier = Modifier.width(10.dp))
        Column(horizontalAlignment = Alignment.End) {
            if (holding.missingFx && !holding.missingPrice) {
                val isZh = isChineseLocale()
                StatusPill(
                    text = if (isZh) "缺少汇率" else "FX Pending",
                    color = colors.statusWarn,
                    backgroundColor = colors.statusWarnSoft,
                )
            } else if (holding.missingPrice || holding.marketValueBaseMinor == null) {
                StatusPill(
                    text = stringResource(R.string.holdings_missing_price),
                    color = colors.statusWarn,
                    backgroundColor = colors.statusWarnSoft,
                )
            } else {
                MaskedAmountText(
                    amountMinor = holding.marketValueBaseMinor,
                    currency = baseCurrency,
                    privacyMasked = privacyMasked,
                    style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.inkPrimary,
                    animated = false,
                )
                Spacer(modifier = Modifier.height(3.dp))
                PnlBadge(
                    bps = holding.returnBps,
                    amountMinor = holding.unrealizedPnlBaseMinor,
                    currency = baseCurrency,
                    privacyMasked = privacyMasked,
                )
            }
        }
    }
}

@Composable
internal fun assetClassLabel(assetClass: String): String = when (assetClass) {
    "equity_cn" -> stringResource(R.string.asset_class_equity_cn)
    "equity_hk" -> stringResource(R.string.asset_class_equity_hk)
    "equity_us" -> stringResource(R.string.asset_class_equity_us)
    "equity_global" -> stringResource(R.string.asset_class_equity_global)
    "etf" -> stringResource(R.string.asset_class_etf)
    "mutual_fund" -> stringResource(R.string.asset_class_mutual_fund)
    "cash" -> stringResource(R.string.asset_class_cash)
    "fixed_income" -> stringResource(R.string.asset_class_fixed_income)
    "gold" -> stringResource(R.string.asset_class_gold)
    "crypto" -> stringResource(R.string.asset_class_crypto)
    "bank_wealth" -> stringResource(R.string.asset_class_bank_wealth)
    "real_estate" -> stringResource(R.string.asset_class_real_estate)
    "liability" -> stringResource(R.string.asset_class_liability)
    "option", "options" -> if (isChineseLocale()) "期权合约" else "Options"
    else -> stringResource(R.string.asset_class_other)
}

private val OCC_OPTION_SYMBOL_REGEX = Regex("""^[A-Z]{1,6}\s*\d{6}[CP]\d{8}$""")
