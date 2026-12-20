package io.github.suirinx.gildstep.ui.screens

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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Undo
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.ui.components.ClearAllLedgerHistoryDialog
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedEventType
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.LedgerViewModel

private val LEDGER_FILTERS = listOf<String?>(
    null,
    "BUY",
    "SELL",
    "DIVIDEND",
    "DEPOSIT",
    "WITHDRAW",
    "TRANSFER_INTERNAL",
    "REPAYMENT",
    "ADJUSTMENT",
    "OPENING_POSITION",
)

/**
 * Paginated Ledger screen with compact 2-line cards (Spec §4.4 + Wave A A13 / P0-10):
 * NO giant dual edit/delete buttons on list rows; both Atomic Edit (reverse+replace)
 * and Atomic Reversal (including paired 2-leg `TRANSFER_INTERNAL`) live cleanly inside
 * the tapped item's detail dialog overflow menu.
 */
@Composable
fun LedgerScreen(
    viewModel: LedgerViewModel,
    privacyMasked: Boolean,
    listState: LazyListState = rememberLazyListState(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)
    var ledgerMenuOpen by rememberSaveable { mutableStateOf(false) }
    var showClearAllDialog by rememberSaveable { mutableStateOf(false) }

    LazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_ledger"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedTextField(
                    value = state.searchQuery,
                    onValueChange = { viewModel.setSearchQuery(it) },
                    leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = colors.inkMuted) },
                    placeholder = { Text(stringResource(R.string.ledger_search_placeholder)) },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("input_ledger_search"),
                )
                Box {
                    IconButton(
                        onClick = { ledgerMenuOpen = true },
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("btn_ledger_toolbar_menu"),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.MoreVert,
                            contentDescription = if (isZh) "流水工具" else "Ledger menu",
                            tint = colors.inkPrimary,
                        )
                    }
                    if (!isAppLocked) {
                        DropdownMenu(
                            expanded = ledgerMenuOpen,
                            onDismissRequest = { ledgerMenuOpen = false },
                            containerColor = colors.elevated,
                        ) {
                            DropdownMenuItem(
                                text = { Text(if (isZh) "一键清空历史流水" else "Clear All History", color = colors.statusDanger) },
                                leadingIcon = { Icon(Icons.Rounded.DeleteSweep, null, tint = colors.statusDanger) },
                                onClick = {
                                    ledgerMenuOpen = false
                                    showClearAllDialog = true
                                },
                                modifier = Modifier.testTag("menu_ledger_clear_all"),
                            )
                        }
                    }
                }
            }
        }

        // Data Health pre-applied clearable filter chip banner
        state.healthFilterLabel?.let { label ->
            item(key = "chip_ledger_health_filter") {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.accentSoft,
                    border = BorderStroke(1.dp, colors.accentBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("banner_ledger_health_filter"),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (isZh) "体检核查筛选：$label (${state.items.size} 条)" else "Health Filter: $label (${state.items.size})",
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.accent,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            onClick = { viewModel.clearHealthFilter() },
                            modifier = Modifier
                                .size(32.dp)
                                .testTag("btn_clear_ledger_health_filter"),
                        ) {
                            Icon(Icons.Rounded.Close, contentDescription = if (isZh) "清除筛选" else "Clear filter", tint = colors.accent, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }

        item {
            SegmentedPillBar(
                items = LEDGER_FILTERS,
                selectedItem = state.eventTypeFilter,
                onSelect = { viewModel.setEventTypeFilter(it) },
                labelProvider = { filter -> filter?.let { localizedEventType(it, isZh) } ?: stringResource(R.string.chart_range_all) },
            )
        }

        state.statusBanner?.let { banner ->
            item {
                val isErrorBanner = banner.startsWith("ERROR:") || banner.contains("失败") || banner.contains("failed", ignoreCase = true)
                val msg = when {
                    banner == "REVERSED" -> if (isZh) "已原子冲销记录，账本与持仓已重新计算。" else "Entry reversed atomically and ledger recalculated."
                    banner == "EDITED" -> if (isZh) "已保存修改，可在历史记录中查看。" else "Changes saved. View the details in your history."
                    banner.startsWith("CLEARED:") -> {
                        val parts = banner.split(":")
                        val cnt = parts.getOrNull(1) ?: "0"
                        val bak = parts.getOrNull(2)
                        if (isZh) {
                            "已清空 $cnt 条历史记录" + if (bak != null) "（已自动备份：$bak）" else ""
                        } else {
                            "Cleared $cnt entries" + if (bak != null) " (Auto backup: $bak)" else ""
                        }
                    }
                    else -> banner.removePrefix("ERROR:")
                }
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (isErrorBanner) colors.statusDangerSoft else colors.statusOkSoft,
                    border = BorderStroke(1.dp, (if (isErrorBanner) colors.statusDanger else colors.statusOk).copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(msg, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary, modifier = Modifier.weight(1f))
                        TextButton(onClick = { viewModel.clearStatusBanner() }) {
                            Text(stringResource(R.string.action_close), color = colors.accent)
                        }
                    }
                }
            }
        }

        // Round 6 Batch 3: Fold reversed entries by default behind an expandable toggle!
        val activeItems = state.items.filterNot { it.isReversed || it.event.eventType == "REVERSAL" }
        val reversedItems = state.items.filter { it.isReversed || it.event.eventType == "REVERSAL" }

        if (!state.isLoading && state.items.isEmpty()) {
            item {
                SectionCard {
                    Text(
                        text = if (state.eventTypeFilter != null || state.searchQuery.isNotBlank()) {
                            if (isZh) "当前筛选条件下没有匹配的流水记录。" else "No entries match the current filter."
                        } else {
                            stringResource(R.string.ledger_empty)
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkSecondary,
                    )
                }
            }
        }

        items(activeItems, key = { it.event.id }) { item ->
            LedgerCompactCard(
                item = item,
                privacyMasked = privacyMasked,
                isZh = isZh,
                onClick = { viewModel.selectItem(item) },
            )
        }

        if (reversedItems.isNotEmpty()) {
            item(key = "toggle_reversed_entries") {
                var expanded by rememberSaveable { mutableStateOf(false) }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = { expanded = !expanded },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp),
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, colors.border),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkSecondary),
                    ) {
                        Text(
                            text = if (expanded) {
                                if (isZh) "收起已冲销/审计记录 (${reversedItems.size})" else "Hide Reversed Entries (${reversedItems.size})"
                            } else {
                                if (isZh) "查看已冲销/审计记录 (${reversedItems.size})" else "Show Reversed Entries (${reversedItems.size})"
                            },
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                    if (expanded) {
                        reversedItems.forEach { revItem ->
                            LedgerCompactCard(
                                item = revItem,
                                privacyMasked = privacyMasked,
                                isZh = isZh,
                                onClick = { viewModel.selectItem(revItem) },
                            )
                        }
                    }
                }
            }
        }

        if (state.hasMore) {
            item {
                OutlinedButton(
                    onClick = { viewModel.loadNextPage() },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Text(stringResource(R.string.ledger_load_more))
                }
            }
        }
    }

    // Detail + Atomic Edit / Atomic Reversal (with Impact Preview!) Dialog
    state.selectedItem?.let { detail ->
        var overflowOpen by remember(detail.event.id) { mutableStateOf(false) }
        var showReversalConfirm by remember(detail.event.id) { mutableStateOf(false) }
        val isTransfer = detail.event.eventType.equals("TRANSFER_INTERNAL", ignoreCase = true)
        if (!isAppLocked && showReversalConfirm) {
            AlertDialog(
                onDismissRequest = { showReversalConfirm = false },
                containerColor = colors.card,
                title = {
                    Text(
                        text = if (isZh) "确认冲销该笔记录？" else "Confirm Reversal?",
                        color = colors.statusDanger,
                    )
                },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = if (isZh) {
                                "冲销将保留原审计轨迹并原子回滚以下账本影响："
                            } else {
                                "Reversal preserves the audit trail and atomically reverts:"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        DetailLine(
                            label = if (isZh) "标的 / 类型" else "Target / Type",
                            value = "${detail.assetName ?: detail.symbol ?: localizedEventType(detail.event.eventType, isZh)} · ${localizedEventType(detail.event.eventType, isZh)}",
                        )
                        DetailLine(
                            label = if (isZh) "账户与日期" else "Account & Date",
                            value = "${detail.accountName} · ${detail.event.businessDate}",
                        )
                        val revQty = detail.quantityScaled
                        if (revQty != null && revQty != 0L) {
                            DetailLine(
                                label = if (isZh) "份额回滚" else "Share Impact",
                                value = if (privacyMasked) "••••" else PrivacyFormatters.formatQuantityScaled(-revQty, false),
                            )
                        }
                        val cashImpact = if (detail.cashDeltaMinor != 0L) -detail.cashDeltaMinor else -detail.grossAmountMinor
                        if (cashImpact != 0L) {
                            DetailLine(
                                label = if (isZh) "金额回滚" else "Cash Impact",
                                value = PrivacyFormatters.formatMinorCurrency(cashImpact, detail.currency, privacyMasked, signed = true),
                            )
                        }
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            showReversalConfirm = false
                            viewModel.reverseEvent(detail.event.id, "User reversal from detail menu")
                        },
                    ) {
                        Text(if (isZh) "确认冲销" else "Reverse", color = colors.statusDanger)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showReversalConfirm = false }) {
                        Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                    }
                },
            )
        }
        if (!isAppLocked) {
            AlertDialog(
            onDismissRequest = { viewModel.selectItem(null) },
            containerColor = colors.card,
            title = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val typeLabel = localizedEventType(detail.event.eventType, isZh)
                    Text(
                        text = if (state.isEditingItem) {
                            if (isZh) "编辑记录 · $typeLabel" else "Edit Entry · $typeLabel"
                        } else {
                            detail.symbol?.let { "$it · $typeLabel" } ?: typeLabel
                        },
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.inkPrimary,
                        modifier = Modifier.weight(1f),
                    )
                    if (!state.isEditingItem && !detail.isReversed && detail.event.eventType != "REVERSAL") {
                        Box {
                            IconButton(
                                onClick = { overflowOpen = true },
                                modifier = Modifier
                                    .size(48.dp)
                                    .testTag("btn_ledger_detail_overflow"),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.MoreVert,
                                    contentDescription = stringResource(R.string.cd_more_menu),
                                    tint = colors.inkPrimary,
                                )
                            }
                            if (!isAppLocked) {
                                DropdownMenu(
                                    expanded = overflowOpen,
                                    onDismissRequest = { overflowOpen = false },
                                    containerColor = colors.elevated,
                                ) {
                                if (!isTransfer) {
                                    DropdownMenuItem(
                                        text = { Text(if (isZh) "编辑记录" else "Edit Entry", color = colors.inkPrimary) },
                                        leadingIcon = { Icon(Icons.Rounded.Edit, null, tint = colors.accent) },
                                        onClick = {
                                            overflowOpen = false
                                            viewModel.beginEditSelectedItem()
                                        },
                                    )
                                }
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = if (isTransfer) {
                                                if (isZh) "冲销双边转账" else "Reverse Both Legs"
                                            } else {
                                                stringResource(R.string.action_reverse)
                                            },
                                            color = colors.statusDanger,
                                        )
                                    },
                                    leadingIcon = { Icon(Icons.Rounded.Undo, null, tint = colors.statusDanger) },
                                    onClick = {
                                        overflowOpen = false
                                        showReversalConfirm = true
                                    },
                                )
                            }
                            }
                        }
                    }
                }
            },
            text = {
                if (state.isEditingItem) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = state.editDateText,
                            onValueChange = { v -> viewModel.updateEditFields { it.copy(editDateText = v) } },
                            label = { Text(stringResource(R.string.field_date)) },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        if (detail.quantityScaled != null && detail.quantityScaled != 0L) {
                            OutlinedTextField(
                                value = state.editQtyText,
                                onValueChange = { v -> viewModel.updateEditFields { it.copy(editQtyText = v) } },
                                label = { Text(stringResource(R.string.field_quantity)) },
                                visualTransformation = sensitiveTransformation,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = state.editPriceText,
                                onValueChange = { v -> viewModel.updateEditFields { it.copy(editPriceText = v) } },
                                label = { Text(stringResource(R.string.field_unit_price)) },
                                visualTransformation = sensitiveTransformation,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        OutlinedTextField(
                            value = state.editAmountText,
                            onValueChange = { v -> viewModel.updateEditFields { it.copy(editAmountText = v) } },
                            label = { Text(stringResource(R.string.field_amount)) },
                            visualTransformation = sensitiveTransformation,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = state.editFeeText,
                            onValueChange = { v -> viewModel.updateEditFields { it.copy(editFeeText = v) } },
                            label = { Text(stringResource(R.string.field_fee)) },
                            visualTransformation = sensitiveTransformation,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = state.editNoteText,
                            onValueChange = { v -> viewModel.updateEditFields { it.copy(editNoteText = v) } },
                            label = { Text(stringResource(R.string.field_note)) },
                            visualTransformation = sensitiveTransformation,
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        state.editError?.let { err ->
                            Text(err, style = MaterialTheme.typography.bodySmall, color = colors.statusDanger)
                        }
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        DetailLine(stringResource(R.string.field_date), detail.event.businessDate)
                        DetailLine(stringResource(R.string.field_account), detail.accountName)
                        detail.quantityScaled?.takeIf { it != 0L }?.let { q ->
                            DetailLine(
                                stringResource(R.string.field_quantity),
                                PrivacyFormatters.formatQuantityScaled(q, privacyMasked),
                            )
                        }
                        detail.unitPriceScaled?.takeIf { it > 0L }?.let { p ->
                            DetailLine(
                                stringResource(R.string.field_unit_price),
                                PrivacyFormatters.formatPriceScaled(p, detail.currency, privacyMasked),
                            )
                        }
                        DetailLine(
                            stringResource(R.string.field_amount),
                            PrivacyFormatters.formatMinorCurrency(detail.grossAmountMinor, detail.currency, privacyMasked),
                        )
                        if (detail.feeMinor > 0L) {
                            DetailLine(
                                stringResource(R.string.field_fee),
                                PrivacyFormatters.formatMinorCurrency(detail.feeMinor, detail.currency, privacyMasked),
                            )
                        }
                        if (detail.taxMinor > 0L) {
                            DetailLine(
                                stringResource(R.string.field_tax),
                                PrivacyFormatters.formatMinorCurrency(detail.taxMinor, detail.currency, privacyMasked),
                            )
                        }
                        detail.event.note?.takeIf { it.isNotBlank() }?.let { n ->
                            DetailLine(
                                stringResource(R.string.field_note),
                                PrivacyFormatters.maskSensitiveText(n, privacyMasked),
                            )
                        }
                        if (isTransfer && !detail.isReversed) {
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = if (isZh) "提示：冲销内部转账将原子级同步冲销转出与转入双边流水。" else "Note: Reversing an internal transfer atomically reverses both paired legs.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                }
            },
            confirmButton = {
                if (state.isEditingItem) {
                    Button(
                        onClick = { viewModel.commitAtomicEdit() },
                        enabled = !state.isMutating,
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Text(stringResource(R.string.action_save))
                    }
                } else {
                    TextButton(onClick = { viewModel.selectItem(null) }) {
                        Text(stringResource(R.string.action_close), color = colors.accent)
                    }
                }
            },
            dismissButton = if (state.isEditingItem) {
                {
                    TextButton(onClick = { viewModel.cancelEdit() }) {
                        Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                    }
                }
            } else null,
        )
        }
    }

    if (showClearAllDialog) {
        ClearAllLedgerHistoryDialog(
            activeEventCount = state.totalActiveEventsCount,
            isZh = isZh,
            onDismiss = { showClearAllDialog = false },
            onConfirmClear = { keepAccounts ->
                showClearAllDialog = false
                viewModel.clearAllLedgerHistory(keepAccounts = keepAccounts)
            },
        )
    }
}

@Composable
private fun LedgerCompactCard(
    item: ActivityPageItem,
    privacyMasked: Boolean,
    isZh: Boolean,
    onClick: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val localizedType = localizedEventType(item.event.eventType, isZh)
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 60.dp)
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = item.assetName ?: item.symbol ?: localizedType,
                        style = MaterialTheme.typography.titleSmall,
                        color = if (item.isReversed) colors.inkMuted else colors.inkPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (item.isReversed) {
                        StatusPill(
                            text = stringResource(R.string.ledger_reversed_tag),
                            color = colors.inkMuted,
                            backgroundColor = colors.elevated,
                        )
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "${item.event.businessDate} · $localizedType · ${item.accountName}",
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            MaskedAmountText(
                amountMinor = if (item.grossAmountMinor != 0L) item.grossAmountMinor else item.cashDeltaMinor,
                currency = item.currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                color = if (item.isReversed) colors.inkMuted else colors.inkPrimary,
                animated = false,
            )
        }
    }
}

@Composable
private fun DetailLine(label: String, value: String) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(text = label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
        Spacer(modifier = Modifier.width(12.dp))
        Text(text = value, style = GildstepType.tabularLabel, color = colors.inkPrimary)
    }
}
