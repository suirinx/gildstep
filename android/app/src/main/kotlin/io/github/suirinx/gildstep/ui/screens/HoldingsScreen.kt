package io.github.suirinx.gildstep.ui.screens

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import io.github.suirinx.gildstep.data.repositories.AccountLinkedCounts
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.market.QuoteFreshnessFormatter
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.PortfolioGroupRecord
import io.github.suirinx.gildstep.sync.OverwriteSnapshotSyncEngine
import io.github.suirinx.gildstep.ui.components.DeleteHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.EditHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PendingOrderCheckCard
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.QuoteFreshnessStrip
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAccountType
import io.github.suirinx.gildstep.ui.localizedPortfolioGroupName
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

private val HOLDINGS_TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HoldingsScreen(
    viewModel: HoldingsViewModel,
    privacyMasked: Boolean,
    onSelectHolding: (ComputedHolding) -> Unit,
    onOpenAddHolding: () -> Unit = {},
    onOpenBrokerConnect: () -> Unit = {},
    onOpenBrokerOrders: (broker: String) -> Unit = { onOpenBrokerConnect() },
    listState: LazyListState = rememberLazyListState(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val needsOrderCheck by viewModel.orderNeedsCheck.collectAsStateWithLifecycle()
    val pendingOrderCheck by viewModel.pendingOrderCheck.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current

    var toolbarMenuExpanded by rememberSaveable { mutableStateOf(false) }
    var showTimeMachineSheet by rememberSaveable { mutableStateOf(false) }
    var showNativeDatePicker by rememberSaveable { mutableStateOf(false) }
    var pickedHistoryDate by rememberSaveable {
        mutableStateOf(state.timeMachineDate ?: LocalDate.now().minusMonths(1).toString())
    }
    var showCreateAccountDialog by rememberSaveable { mutableStateOf(false) }
    var showManageAccountsDialog by rememberSaveable { mutableStateOf(false) }
    var newAccName by rememberSaveable { mutableStateOf("") }
    var newAccInst by rememberSaveable { mutableStateOf("") }
    var newAccType by rememberSaveable { mutableStateOf(AccountType.BROKER) }
    var newAccCurrency by rememberSaveable { mutableStateOf(state.baseCurrency) }

    var editingHolding by remember { mutableStateOf<ComputedHolding?>(null) }
    var deletingHolding by remember { mutableStateOf<ComputedHolding?>(null) }
    var pendingDeleteAccount by remember { mutableStateOf<AccountRecord?>(null) }
    var pendingDeleteAccountCounts by remember { mutableStateOf<AccountLinkedCounts?>(null) }
    var pendingDeleteAccountStep by rememberSaveable { mutableIntStateOf(1) }
    var pendingDeleteGroup by remember { mutableStateOf<PortfolioGroupRecord?>(null) }

    LaunchedEffect(pendingDeleteAccount?.id) {
        val acc = pendingDeleteAccount
        if (acc != null) {
            pendingDeleteAccountCounts = viewModel.countLinkedRecordsForAccount(acc.id)
        } else {
            pendingDeleteAccountCounts = null
            pendingDeleteAccountStep = 1
        }
    }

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
            // Active Historical Replay Amber Banner (`正在回看 YYYY-MM-DD · 回到今天`)
            state.timeMachineDate?.let { replayDate ->
                item(key = "banner_time_machine_active") {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.statusWarnSoft,
                        border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.6f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("banner_time_machine_replay"),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(GildstepIcons.History, null, tint = colors.statusWarn, modifier = Modifier.size(18.dp))
                                Text(
                                    text = if (isZh) "正在回看 $replayDate" else "Viewing $replayDate (Read-Only)",
                                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.statusWarn,
                                )
                            }
                            TextButton(
                                onClick = { viewModel.setTimeMachineDate(null) },
                                modifier = Modifier.testTag("btn_time_machine_back_today"),
                            ) {
                                Text(
                                    text = if (isZh) "回到今天" else "Back to Today",
                                    color = colors.accent,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }

            // v1.4 Custom Strategy Tags / Goal Buckets Strip & Grouped Portfolio View
            item(key = "section_strategy_tags") {
                var showAddTagDialog by rememberSaveable { mutableStateOf(false) }
                var newTagName by rememberSaveable { mutableStateOf("") }
                var taggingHoldingId by rememberSaveable { mutableStateOf<String?>(null) }

                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = colors.card,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isZh) "策略标签与目标分桶" else "Strategy Tags & Goal Buckets",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                TextButton(onClick = { viewModel.setGroupByStrategyTag(!state.groupByStrategyTag) }) {
                                    Text(
                                        text = if (state.groupByStrategyTag) {
                                            if (isZh) "按资产类" else "By Class"
                                        } else {
                                            if (isZh) "按策略分组" else "Group by Tag"
                                        },
                                        color = colors.accent,
                                    )
                                }
                                TextButton(onClick = { showAddTagDialog = true }) {
                                    Text(if (isZh) "+ 新标签" else "+ New Tag", color = colors.accent)
                                }
                            }
                        }

                        if (state.strategyTags.isEmpty()) {
                            Text(
                                text = if (isZh) "可创建如「核心蓝筹」「红利现金流」「定投计划」等策略标签归类持仓。" else "Create tags like Core, Dividend Income, or Index DCA to group holdings.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        } else {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                state.strategyTags.take(5).forEach { tag ->
                                    val count = state.assetStrategyTags.values.count { list -> list.any { it.id == tag.id } }
                                    Surface(
                                        shape = RoundedCornerShape(8.dp),
                                        color = colors.accentSoft,
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(
                                            text = "${tag.name} ($count)",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.accent,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                        )
                                    }
                                }
                            }
                        }

                        if (state.groupByStrategyTag && state.allHoldings.isNotEmpty()) {
                            HorizontalDivider(color = colors.border)
                            val groupedByTag = state.strategyTags.map { tag ->
                                tag.name to state.allHoldings.filter { h ->
                                    state.assetStrategyTags[h.assetId].orEmpty().any { it.id == tag.id }
                                }
                            }.filter { it.second.isNotEmpty() }
                            val untagged = state.allHoldings.filter { h -> state.assetStrategyTags[h.assetId].isNullOrEmpty() }
                            val allTagGroups = groupedByTag + if (untagged.isNotEmpty()) {
                                listOf((if (isZh) "未分配策略" else "Untagged") to untagged)
                            } else {
                                emptyList()
                            }
                            allTagGroups.forEach { (bucketName, bucketHoldings) ->
                                val subtotal = HoldingsViewModel.computeGroupSubtotalBaseMinor(bucketHoldings)
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = "$bucketName (${bucketHoldings.size})",
                                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.accent,
                                        )
                                        MaskedAmountText(
                                            amountMinor = subtotal,
                                            currency = state.baseCurrency,
                                            privacyMasked = privacyMasked,
                                            style = MaterialTheme.typography.labelLarge,
                                            color = colors.inkPrimary,
                                        )
                                    }
                                    bucketHoldings.forEach { h ->
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { taggingHoldingId = h.assetId }
                                                .padding(vertical = 3.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = "${h.symbol} · ${h.name}",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            Text(
                                                text = if (isZh) "配置标签" else "Tag",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (showAddTagDialog && !isAppLocked) {
                    AlertDialog(
                        onDismissRequest = { showAddTagDialog = false },
                        title = { Text(if (isZh) "新建策略标签" else "Create Strategy Tag") },
                        text = {
                            OutlinedTextField(
                                value = newTagName,
                                onValueChange = { newTagName = it },
                                label = { Text(if (isZh) "标签名称（如：核心蓝筹）" else "Tag Name (e.g. Core)") },
                                singleLine = true,
                            )
                        },
                        confirmButton = {
                            TextButton(
                                onClick = {
                                    if (newTagName.isNotBlank()) {
                                        viewModel.createStrategyTag(newTagName.trim())
                                        newTagName = ""
                                    }
                                    showAddTagDialog = false
                                },
                            ) { Text(if (isZh) "创建" else "Create") }
                        },
                        dismissButton = {
                            TextButton(onClick = { showAddTagDialog = false }) { Text(if (isZh) "取消" else "Cancel") }
                        },
                    )
                }

                taggingHoldingId?.let { aid ->
                    val assignedIds = state.assetStrategyTags[aid].orEmpty().map { it.id }.toSet()
                    if (!isAppLocked) {
                        AlertDialog(
                            onDismissRequest = { taggingHoldingId = null },
                            title = { Text(if (isZh) "分配策略标签" else "Assign Strategy Tags") },
                            text = {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (state.strategyTags.isEmpty()) {
                                        Text(if (isZh) "请先创建策略标签。" else "Create a strategy tag first.")
                                    } else {
                                        state.strategyTags.forEach { tag ->
                                            val checked = tag.id in assignedIds
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .clickable { viewModel.toggleAssetStrategyTag(aid, tag.id) }
                                                    .padding(vertical = 6.dp),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Text(tag.name, color = colors.inkPrimary)
                                                Text(
                                                    text = if (checked) (if (isZh) "已选" else "Assigned") else (if (isZh) "点击添加" else "Tap to add"),
                                                    color = if (checked) colors.accent else colors.inkMuted,
                                                    style = MaterialTheme.typography.labelMedium,
                                                )
                                            }
                                        }
                                    }
                                }
                            },
                            confirmButton = {
                                TextButton(onClick = { taggingHoldingId = null }) { Text(if (isZh) "完成" else "Done") }
                            },
                        )
                    }
                }
            }

            // Status Feedback Banner
            state.statusMessage?.let { raw ->
                item(key = "banner_holdings_status") {
                    val isErr = raw.startsWith("ERROR:")
                    val display = when {
                        raw == "HOLDING_EDITED" -> if (isZh) "已更新持仓份额与均价。" else "Holding updated."
                        raw == "HOLDING_CLOSED" -> if (isZh) "已清仓归零并保留历史盈亏流水。" else "Position closed; P&L history preserved."
                        raw.startsWith("HOLDING_PURGED") -> if (isZh) "已自动备份并彻底删除该持仓及关联流水。" else "Backed up and permanently purged holding."
                        raw == "ACCOUNT_DELETED" -> if (isZh) "已自动备份并彻底删除账户。" else "Backed up and deleted account."
                        raw == "ACCOUNT_ARCHIVED" -> if (isZh) "已归档该账户。" else "Account archived."
                        raw == "GROUP_DELETED" -> if (isZh) "已删除分组，关联账户已安全移回默认分组。" else "Group deleted; accounts moved to default group."
                        else -> raw.removePrefix("ERROR:")
                    }
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (isErr) colors.statusDangerSoft else colors.statusOkSoft,
                        border = BorderStroke(1.dp, (if (isErr) colors.statusDanger else colors.statusOk).copy(alpha = 0.45f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(display, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary, modifier = Modifier.weight(1f))
                            TextButton(onClick = { viewModel.clearStatusMessage() }) {
                                Text(stringResource(R.string.action_close), color = colors.accent)
                            }
                        }
                    }
                }
            }

            // Clean Header Bar: Title + Add Holding + Overflow Menu (历史持仓回看 / 新建账户 / 管理账户与分组)
            item {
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
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Button(
                            onClick = onOpenAddHolding,
                            modifier = Modifier
                                .heightIn(min = 44.dp)
                                .testTag("btn_holdings_add_holding"),
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Icon(GildstepIcons.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "添加持仓" else "Add Holding", maxLines = 1)
                        }
                        Box {
                            IconButton(
                                onClick = { toolbarMenuExpanded = true },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("btn_holdings_toolbar_menu"),
                            ) {
                                Icon(
                                    imageVector = GildstepIcons.MoreVert,
                                    contentDescription = if (isZh) "持仓工具菜单" else "Holdings tools",
                                    tint = colors.inkPrimary,
                                )
                            }
                            if (!isAppLocked) {
                                DropdownMenu(
                                    expanded = toolbarMenuExpanded,
                                    onDismissRequest = { toolbarMenuExpanded = false },
                                    containerColor = colors.elevated,
                                ) {
                                    DropdownMenuItem(
                                        text = { Text(if (isZh) "历史持仓回看" else "Historical Replay", color = colors.inkPrimary) },
                                        leadingIcon = { Icon(GildstepIcons.History, null, tint = colors.accent) },
                                        onClick = {
                                            toolbarMenuExpanded = false
                                            showTimeMachineSheet = true
                                        },
                                        modifier = Modifier.testTag("btn_time_machine"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(if (isZh) "新建账户" else "New Account", color = colors.inkPrimary) },
                                        leadingIcon = { Icon(GildstepIcons.Add, null, tint = colors.accent) },
                                        onClick = {
                                            toolbarMenuExpanded = false
                                            showCreateAccountDialog = true
                                        },
                                        modifier = Modifier.testTag("btn_holdings_add_account"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(if (isZh) "管理账户与分组" else "Manage Accounts & Groups", color = colors.inkPrimary) },
                                        leadingIcon = { Icon(GildstepIcons.AccountBalance, null, tint = colors.inkSecondary) },
                                        onClick = {
                                            toolbarMenuExpanded = false
                                            showManageAccountsDialog = true
                                        },
                                        modifier = Modifier.testTag("btn_holdings_manage_accounts"),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Multi-Account Filter Strip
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

            // Pending Order Check Center (surfaced prominently whenever BrokerOrderGuard.needsCheck is true)
            if (needsOrderCheck) {
                item(key = "banner_holdings_pending_order_check") {
                    PendingOrderCheckCard(
                        pendingCheck = pendingOrderCheck,
                        privacyMasked = privacyMasked,
                        isZh = isZh,
                        onViewBrokerOrders = onOpenBrokerOrders,
                        onAcknowledge = viewModel::acknowledgeOrderCheck,
                    )
                }
            }

            // Broker API Isolated Partition Card (Schwab / IBKR accounts listed separately & sync-protected)
            val brokerApiAccounts = state.accounts.filter { OverwriteSnapshotSyncEngine.isBrokerApiAccount(it) }
            if (brokerApiAccounts.isNotEmpty()) {
                val brokerAccountIds = brokerApiAccounts.map { it.id }.toSet()
                val brokerHoldings = state.allHoldings.filter { it.accountId in brokerAccountIds }
                item(key = "section_broker_api_isolated_partition") {
                    SectionCard(
                        title = if (isZh) "券商 API 独立分区 (${brokerApiAccounts.size})" else "Broker API Isolated Partition (${brokerApiAccounts.size})",
                        subtitle = if (isZh) {
                            "来自 Schwab / IBKR 接口的资产单独列出，云盘快照覆盖同步绝不改动此分区。"
                        } else {
                            "Schwab / IBKR API accounts are partitioned separately and protected from snapshot overwrite sync."
                        },
                        borderColor = colors.accentBorder,
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            brokerApiAccounts.forEach { acc ->
                                val count = brokerHoldings.count { it.accountId == acc.id }
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.weight(1f),
                                    ) {
                                        Icon(GildstepIcons.Shield, null, tint = colors.accent, modifier = Modifier.size(16.dp))
                                        Text(
                                            text = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else "${acc.name} (${acc.institution})",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    StatusPill(
                                        text = if (isZh) "$count 持仓 · 同步保护" else "$count pos · Protected",
                                        color = colors.accent,
                                        backgroundColor = colors.accentSoft,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (!state.isLoading && state.groups.isEmpty()) {
                item {
                    SectionCard {
                        val replayDate = state.timeMachineDate
                        val earliest = state.earliestEventDate
                        val emptyText = if (replayDate != null && earliest != null && replayDate < earliest) {
                            if (isZh) {
                                "回看日期 $replayDate 早于您的首次建仓日（$earliest），当日尚未持有资产。"
                            } else {
                                "Replay date $replayDate is before your first entry ($earliest)."
                            }
                        } else {
                            stringResource(R.string.holdings_empty)
                        }
                        Text(
                            text = emptyText,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkSecondary,
                        )
                        if (replayDate != null && earliest != null && replayDate < earliest) {
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedButton(onClick = { viewModel.setTimeMachineDate(earliest) }) {
                                Text(if (isZh) "跳至首次建仓日 ($earliest)" else "Jump to First Entry ($earliest)")
                            }
                        }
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
                                imageVector = if (group.expanded) GildstepIcons.ExpandLess else GildstepIcons.ExpandMore,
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
                                autoResize = true,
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
                                onEdit = { editingHolding = holding },
                                onDelete = { deletingHolding = holding },
                            )
                        }
                    }
                }
            }
        }
    }

    // Plain-Language `历史持仓回看` Dialog with Quick Presets + Material 3 DatePickerDialog + Pre-Opening Guard
    if (showTimeMachineSheet && !isAppLocked) {
        val today = LocalDate.now()
        val earliest = state.earliestEventDate
        val isBeforeOpening = earliest != null && pickedHistoryDate < earliest
        val presets = buildList {
            add((if (isZh) "1周前" else "1W Ago") to today.minusWeeks(1).toString())
            add((if (isZh) "1个月前" else "1M Ago") to today.minusMonths(1).toString())
            add((if (isZh) "年初" else "YTD Start") to LocalDate.of(today.year, 1, 1).toString())
            if (earliest != null) {
                add((if (isZh) "首次建仓日" else "First Entry") to earliest)
            }
        }
        AlertDialog(
            onDismissRequest = { showTimeMachineSheet = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (isZh) "历史持仓回看" else "Historical Holdings Replay",
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = if (isZh) {
                            "选择历史日期只读还原当日持仓与市值，不影响当前账本。"
                        } else {
                            "Inspect read-only holdings and market values as of any past date without affecting your current ledger."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    // Quick preset buttons
                    SegmentedPillBar(
                        items = presets,
                        selectedItem = presets.firstOrNull { it.second == pickedHistoryDate } ?: presets.first(),
                        onSelect = { (_, dateIso) -> pickedHistoryDate = dateIso },
                        labelProvider = { it.first },
                    )
                    OutlinedButton(
                        onClick = { showNativeDatePicker = true },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_open_history_date_picker"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(GildstepIcons.CalendarMonth, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (isZh) "选择日期：$pickedHistoryDate" else "Select Date: $pickedHistoryDate")
                    }
                    if (isBeforeOpening) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.statusWarnSoft,
                            border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.5f)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(
                                    text = if (isZh) {
                                        "提示：$pickedHistoryDate 早于您的首笔建仓日（$earliest），回看将显示为空仓。"
                                    } else {
                                        "Note: $pickedHistoryDate is earlier than your first entry ($earliest) and will appear empty."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.statusWarn,
                                )
                                TextButton(onClick = { pickedHistoryDate = earliest }) {
                                    Text(if (isZh) "改用首次建仓日 ($earliest)" else "Use First Entry ($earliest)", color = colors.accent)
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (runCatching { LocalDate.parse(pickedHistoryDate) }.isSuccess) {
                            viewModel.setTimeMachineDate(pickedHistoryDate)
                            showTimeMachineSheet = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "开始回看" else "View Date")
                }
            },
            dismissButton = {
                TextButton(onClick = { showTimeMachineSheet = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showNativeDatePicker && !isAppLocked) {
        val initialMillis = runCatching {
            LocalDate.parse(pickedHistoryDate).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        }.getOrNull()
        val datePickerState = rememberDatePickerState(initialSelectedDateMillis = initialMillis)
        DatePickerDialog(
            onDismissRequest = { showNativeDatePicker = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        datePickerState.selectedDateMillis?.let { ms ->
                            pickedHistoryDate = Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate().toString()
                        }
                        showNativeDatePicker = false
                    },
                ) {
                    Text(stringResource(R.string.action_confirm), color = colors.accent)
                }
            },
            dismissButton = {
                TextButton(onClick = { showNativeDatePicker = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        ) {
            DatePicker(state = datePickerState)
        }
    }

    // Create Account Dialog
    if (showCreateAccountDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showCreateAccountDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "新建账户" else "Create Account", color = colors.inkPrimary) },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedTextField(
                        value = newAccName,
                        onValueChange = { newAccName = it },
                        label = { Text(if (isZh) "账户名称（如 招商证券）" else "Account Name") },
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
                    val createAccountTypes = listOf(AccountType.BROKER, AccountType.FUND_PLATFORM, AccountType.BANK, AccountType.CRYPTO_EXCHANGE)
                    SegmentedPillBar(
                        items = createAccountTypes,
                        selectedItem = if (newAccType in createAccountTypes) newAccType else AccountType.BROKER,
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

    // Manage Accounts & Portfolio Groups Dialog (Archive / Delete Account + Delete Custom Group)
    if (showManageAccountsDialog && !isAppLocked) {
        val customGroups = state.portfolioGroups.filter {
            it.id != AccountRepository.DEFAULT_INVESTMENT_GROUP_ID &&
                it.id != AccountRepository.DEFAULT_NET_WORTH_GROUP_ID
        }
        AlertDialog(
            onDismissRequest = { showManageAccountsDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "管理账户与分组" else "Manage Accounts & Groups", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (isZh) "账户列表" else "Accounts", style = MaterialTheme.typography.labelMedium, color = colors.inkMuted)
                    if (state.accounts.isEmpty()) {
                        Text(if (isZh) "暂无活跃账户。" else "No active accounts.", style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                    } else {
                        state.accounts.forEach { acc ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("${acc.name} (${acc.defaultCurrency})", style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                                    Text(localizedAccountType(acc.accountType, isZh), style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                                }
                                TextButton(onClick = { viewModel.archiveAccount(acc.id, true) }) {
                                    Text(if (isZh) "归档" else "Archive", color = colors.inkSecondary)
                                }
                                IconButton(
                                    onClick = {
                                        showManageAccountsDialog = false
                                        pendingDeleteAccount = acc
                                    },
                                    modifier = Modifier.size(36.dp),
                                ) {
                                    Icon(GildstepIcons.Delete, contentDescription = if (isZh) "删除账户" else "Delete account", tint = colors.statusDanger, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }
                    if (customGroups.isNotEmpty()) {
                        HorizontalDivider(color = colors.border)
                        Text(if (isZh) "自定义分组" else "Custom Groups", style = MaterialTheme.typography.labelMedium, color = colors.inkMuted)
                        customGroups.forEach { grp ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(localizedPortfolioGroupName(grp, isZh), style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary, modifier = Modifier.weight(1f))
                                IconButton(
                                    onClick = {
                                        showManageAccountsDialog = false
                                        pendingDeleteGroup = grp
                                    },
                                    modifier = Modifier.size(36.dp),
                                ) {
                                    Icon(GildstepIcons.Delete, contentDescription = if (isZh) "删除分组" else "Delete group", tint = colors.statusDanger, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showManageAccountsDialog = false }) {
                    Text(stringResource(R.string.action_close), color = colors.accent)
                }
            },
        )
    }

    // 2-Step Confirm Delete Account Dialog
    pendingDeleteAccount?.takeIf { !isAppLocked }?.let { acc ->
        val counts = pendingDeleteAccountCounts
        AlertDialog(
            onDismissRequest = { pendingDeleteAccount = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (pendingDeleteAccountStep == 1) {
                        if (isZh) "删除账户 · ${acc.name}" else "Delete Account · ${acc.name}"
                    } else {
                        if (isZh) "二次确认：彻底删除账户" else "Final Confirmation: Delete Account"
                    },
                    color = colors.statusDanger,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (pendingDeleteAccountStep == 1) {
                        Text(
                            text = if (isZh) {
                                "该账户关联 ${counts?.assetCount ?: 0} 项持仓、${counts?.eventCount ?: 0} 笔交易流水。您可以选择温和归档（保留历史记录），或彻底级联删除（删除前自动本地备份）。"
                            } else {
                                "This account links to ${counts?.assetCount ?: 0} holding(s) and ${counts?.eventCount ?: 0} ledger entries. Archive to keep history, or hard-delete (auto local backup created first)."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    } else {
                        Text(
                            text = if (isZh) {
                                "即将永久删除账户「${acc.name}」及其 ${counts?.assetCount ?: 0} 项持仓与 ${counts?.eventCount ?: 0} 笔关联流水。删除前系统将自动保存一份本地快照。确认继续？"
                            } else {
                                "Permanently delete ${acc.name} along with ${counts?.assetCount ?: 0} holdings and ${counts?.eventCount ?: 0} linked entries? A local backup snapshot will be saved first."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkPrimary,
                        )
                    }
                }
            },
            confirmButton = {
                if (pendingDeleteAccountStep == 1) {
                    Button(
                        onClick = { pendingDeleteAccountStep = 2 },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "彻底删除（下一步）" else "Hard Delete (Next)")
                    }
                } else {
                    Button(
                        onClick = {
                            viewModel.deleteAccountCascade(acc.id, hardDelete = true)
                            pendingDeleteAccount = null
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "确认彻底删除" else "Confirm Delete")
                    }
                }
            },
            dismissButton = {
                if (pendingDeleteAccountStep == 1) {
                    TextButton(
                        onClick = {
                            viewModel.deleteAccountCascade(acc.id, hardDelete = false)
                            pendingDeleteAccount = null
                        },
                    ) {
                        Text(if (isZh) "仅归档账户" else "Archive Only", color = colors.accent)
                    }
                } else {
                    TextButton(onClick = { pendingDeleteAccountStep = 1 }) {
                        Text(if (isZh) "上一步" else "Back", color = colors.inkSecondary)
                    }
                }
            },
        )
    }

    // 2-Step Confirm Delete Portfolio Group Dialog
    pendingDeleteGroup?.takeIf { !isAppLocked }?.let { grp ->
        AlertDialog(
            onDismissRequest = { pendingDeleteGroup = null },
            containerColor = colors.card,
            title = { Text(if (isZh) "确认删除分组「${grp.name}」？" else "Delete Group ${grp.name}?", color = colors.statusDanger) },
            text = {
                Text(
                    text = if (isZh) {
                        "删除分组不会丢失任何持仓或流水，该分组下所有账户将安全移回默认「投资资产」分组。"
                    } else {
                        "Deleting this group preserves all holdings and history; linked accounts will safely move back to the default group."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.deletePortfolioGroup(grp.id)
                        pendingDeleteGroup = null
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "确认删除分组" else "Delete Group")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteGroup = null }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // Direct Edit & Delete Holding Dialogs from holding row `⋮`
    editingHolding?.let { h ->
        EditHoldingPositionDialog(
            holding = h,
            accounts = state.accounts,
            privacyMasked = privacyMasked,
            isZh = isZh,
            onDismiss = { editingHolding = null },
            onSave = { sharesScaled, avgCostScaled, accId, customName ->
                viewModel.editHoldingPosition(
                    assetId = h.assetId,
                    targetSharesScaled = sharesScaled,
                    avgCostScaled = avgCostScaled,
                    accountId = accId,
                    customName = customName,
                )
                editingHolding = null
            },
        )
    }

    deletingHolding?.let { h ->
        DeleteHoldingPositionDialog(
            holding = h,
            isZh = isZh,
            onDismiss = { deletingHolding = null },
            onConfirmDelete = { purgeAll ->
                viewModel.deleteHoldingPosition(
                    assetId = h.assetId,
                    purgeAll = purgeAll,
                    closePriceScaled = h.marketPriceScaled,
                )
                deletingHolding = null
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
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    var menuExpanded by remember(holding.assetId) { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clickable(onClick = onClick)
            .padding(start = 16.dp, end = 6.dp, top = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(modifier = Modifier.weight(1f)) {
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
            val quoteBadge = if (!holding.missingPrice) {
                QuoteFreshnessFormatter.formatQuoteBadge(
                    source = holding.quoteSource,
                    priceType = holding.quotePriceType,
                    observedAtUtc = holding.quoteObservedAtUtc,
                    quality = holding.quoteQuality,
                    isZh = isZh,
                )
            } else {
                null
            }
            Text(
                text = stringResource(R.string.holdings_qty_cost, qtyStr, avgStr),
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!quoteBadge.isNullOrBlank()) {
                Text(
                    text = quoteBadge,
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(modifier = Modifier.width(8.dp))
        Column(horizontalAlignment = Alignment.End) {
            if (holding.missingFx && !holding.missingPrice) {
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
                    autoResize = true,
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
        Box {
            IconButton(
                onClick = { menuExpanded = true },
                modifier = Modifier.size(36.dp),
            ) {
                Icon(
                    imageVector = GildstepIcons.MoreVert,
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
                    DropdownMenuItem(
                        text = { Text(if (isZh) "编辑持仓" else "Edit Holding", color = colors.inkPrimary) },
                        leadingIcon = { Icon(GildstepIcons.Edit, null, tint = colors.accent) },
                        onClick = {
                            menuExpanded = false
                            onEdit()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(if (isZh) "删除持仓" else "Delete Holding", color = colors.statusDanger) },
                        leadingIcon = { Icon(GildstepIcons.Delete, null, tint = colors.statusDanger) },
                        onClick = {
                            menuExpanded = false
                            onDelete()
                        },
                    )
                }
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
