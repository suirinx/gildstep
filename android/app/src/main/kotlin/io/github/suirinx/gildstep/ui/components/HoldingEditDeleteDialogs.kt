package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens

/**
 * Round 7 Wave 2: Shared Direct Edit Holding Dialog (shares, average cost, account, custom name).
 */
@Composable
fun EditHoldingPositionDialog(
    holding: ComputedHolding,
    accounts: List<AccountRecord>,
    privacyMasked: Boolean,
    isZh: Boolean,
    onDismiss: () -> Unit,
    onSave: (targetSharesScaled: Long, avgCostScaled: Long, accountId: String, customName: String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)
    var nameText by rememberSaveable(holding.assetId) { mutableStateOf(holding.name) }
    var sharesText by rememberSaveable(holding.assetId) {
        mutableStateOf(MoneyMath.formatCanonicalQty(holding.quantityScaled))
    }
    var avgCostText by rememberSaveable(holding.assetId) {
        mutableStateOf(
            if (holding.avgCostUnitPriceScaled > 0L) {
                MoneyMath.formatCanonicalPrice(holding.avgCostUnitPriceScaled)
            } else {
                ""
            },
        )
    }
    var selectedAccountId by rememberSaveable(holding.assetId) { mutableStateOf(holding.accountId) }
    var errorMsg by rememberSaveable(holding.assetId) { mutableStateOf<String?>(null) }

    if (LocalAppLocked.current) return

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(
                text = if (isZh) "编辑持仓 · ${holding.symbol}" else "Edit Holding · ${holding.symbol}",
                color = colors.inkPrimary,
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = if (isZh) {
                        "直接修改当前持仓份额、成本均价或归属账户，不会产生虚假现金扣减。"
                    } else {
                        "Directly edit shares, average cost, or account with zero unintended cash deduction."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
                OutlinedTextField(
                    value = nameText,
                    onValueChange = { nameText = it; errorMsg = null },
                    label = { Text(if (isZh) "自定义名称" else "Display Name") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = sharesText,
                    onValueChange = { sharesText = it; errorMsg = null },
                    label = { Text(if (isZh) "当前总份额" else "Total Shares") },
                    visualTransformation = sensitiveTransformation,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_edit_holding_shares"),
                )
                OutlinedTextField(
                    value = avgCostText,
                    onValueChange = { avgCostText = it; errorMsg = null },
                    label = { Text(if (isZh) "持仓成本均价 (${holding.currency})" else "Average Cost (${holding.currency})") },
                    visualTransformation = sensitiveTransformation,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_edit_holding_cost"),
                )
                if (accounts.size > 1) {
                    Text(
                        text = if (isZh) "所属账户" else "Account",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    SegmentedPillBar(
                        items = accounts.map { it.id },
                        selectedItem = selectedAccountId.takeIf { id -> accounts.any { it.id == id } } ?: accounts.first().id,
                        onSelect = { selectedAccountId = it },
                        labelProvider = { id -> accounts.firstOrNull { it.id == id }?.name ?: id },
                    )
                }
                errorMsg?.let { err ->
                    Text(err, style = MaterialTheme.typography.bodySmall, color = colors.statusDanger)
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val qtyRes = MoneyMath.parseScaledQty(sharesText)
                    if (qtyRes !is MoneyParseResult.Ok || qtyRes.value < 0L) {
                        errorMsg = if (isZh) "请输入合法的非负持仓份额。" else "Enter a valid non-negative share quantity."
                        return@Button
                    }
                    val costScaled = if (avgCostText.isBlank()) {
                        0L
                    } else {
                        when (val c = MoneyMath.parseScaledPrice(avgCostText)) {
                            is MoneyParseResult.Ok -> c.value
                            is MoneyParseResult.Err -> {
                                errorMsg = if (isZh) c.messageZh else c.messageEn
                                return@Button
                            }
                        }
                    }
                    onSave(qtyRes.value, costScaled, selectedAccountId, nameText.trim().ifEmpty { holding.name })
                },
                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                modifier = Modifier.testTag("btn_confirm_edit_holding"),
            ) {
                Text(stringResource(R.string.action_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
            }
        },
    )
}

/**
 * Round 7 Wave 2: 2-Step Delete Holding Dialog choosing between:
 * 1) `清仓卖出（保留历史盈亏流水）` (`purgeAll = false`)
 * 2) `彻底删除该持仓及关联流水` (`purgeAll = true`, auto-creates local backup before deletion!)
 */
@Composable
fun DeleteHoldingPositionDialog(
    holding: ComputedHolding,
    isZh: Boolean,
    onDismiss: () -> Unit,
    onConfirmDelete: (purgeAll: Boolean) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    var purgeAll by rememberSaveable(holding.assetId) { mutableStateOf(false) }
    var step by rememberSaveable(holding.assetId) { mutableIntStateOf(1) }

    if (LocalAppLocked.current) return

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(
                text = if (step == 1) {
                    if (isZh) "删除持仓 · ${holding.symbol}" else "Delete Holding · ${holding.symbol}"
                } else {
                    if (isZh) "二次确认：${holding.name}" else "Final Confirmation: ${holding.name}"
                },
                color = if (purgeAll) colors.statusDanger else colors.inkPrimary,
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (step == 1) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (!purgeAll) colors.accentSoft else colors.elevated,
                        border = BorderStroke(1.dp, if (!purgeAll) colors.accentBorder else colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { purgeAll = false },
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            RadioButton(
                                selected = !purgeAll,
                                onClick = { purgeAll = false },
                                colors = RadioButtonDefaults.colors(selectedColor = colors.accent),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (isZh) "清仓卖出（保留历史盈亏流水）" else "Close Position (Keep Historical P&L)",
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = if (isZh) "记录一笔全额清仓卖出，历史交易与已实现盈亏完整保留。" else "Records a full close-out sell while keeping realized P&L history.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }

                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (purgeAll) colors.statusDangerSoft else colors.elevated,
                        border = BorderStroke(1.dp, if (purgeAll) colors.statusDanger.copy(alpha = 0.5f) else colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { purgeAll = true },
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            RadioButton(
                                selected = purgeAll,
                                onClick = { purgeAll = true },
                                colors = RadioButtonDefaults.colors(selectedColor = colors.statusDanger),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (isZh) "彻底删除该持仓及关联流水" else "Permanently Purge Holding & Linked Entries",
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.statusDanger,
                                )
                                Text(
                                    text = if (isZh) "适合录入错误时彻底清除；执行前将自动创建本地数据库备份快照。" else "For mistaken entries; creates an automatic local backup snapshot first.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }
                } else {
                    Text(
                        text = if (purgeAll) {
                            if (isZh) {
                                "即将彻底删除「${holding.name} (${holding.symbol})」及其全部关联持仓与交易流水。系统会在删除前自动保存一份本地快照备份。确认继续？"
                            } else {
                                "This will permanently purge ${holding.name} (${holding.symbol}) and all strictly linked ledger entries. A local backup snapshot will be created automatically first. Continue?"
                            }
                        } else {
                            if (isZh) {
                                "即将为「${holding.name} (${holding.symbol})」登记清仓归零并保留历史流水与收益统计。确认继续？"
                            } else {
                                "This will close out ${holding.name} (${holding.symbol}) to zero shares while preserving full P&L history. Continue?"
                            }
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkPrimary,
                    )
                }
            }
        },
        confirmButton = {
            if (step == 1) {
                Button(
                    onClick = { step = 2 },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (purgeAll) colors.statusDanger else colors.accent,
                        contentColor = colors.onAccent,
                    ),
                    modifier = Modifier.testTag("btn_delete_holding_next"),
                ) {
                    Text(if (isZh) "下一步" else "Next")
                }
            } else {
                Button(
                    onClick = { onConfirmDelete(purgeAll) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (purgeAll) colors.statusDanger else colors.accent,
                        contentColor = colors.onAccent,
                    ),
                    modifier = Modifier.testTag("btn_delete_holding_confirm"),
                ) {
                    Text(
                        if (purgeAll) {
                            if (isZh) "确认彻底删除" else "Confirm Purge"
                        } else {
                            if (isZh) "确认清仓" else "Confirm Close"
                        },
                    )
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { if (step == 2) step = 1 else onDismiss() }) {
                Text(
                    if (step == 2) (if (isZh) "返回上一步" else "Back") else stringResource(R.string.action_cancel),
                    color = colors.inkSecondary,
                )
            }
        },
    )
}

/**
 * Round 7 Wave 2: Strict 2-Step Clear All Ledger History Dialog (requires typing `清空` or `CLEAR`).
 */
@Composable
fun ClearAllLedgerHistoryDialog(
    activeEventCount: Int,
    isZh: Boolean,
    onDismiss: () -> Unit,
    onConfirmClear: (keepAccounts: Boolean) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    var step by rememberSaveable { mutableIntStateOf(1) }
    var keepAccounts by rememberSaveable { mutableStateOf(true) }
    var confirmInput by rememberSaveable { mutableStateOf("") }
    val phraseValid = confirmInput.trim().equals("清空", ignoreCase = true) ||
        confirmInput.trim().equals("CLEAR", ignoreCase = true)

    if (LocalAppLocked.current) return

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(
                text = if (step == 1) {
                    if (isZh) "一键清空历史流水" else "Clear All Ledger History"
                } else {
                    if (isZh) "最终安全确认" else "Final Safety Confirmation"
                },
                color = colors.statusDanger,
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (step == 1) {
                    Text(
                        text = if (isZh) {
                            "当前账本包含 $activeEventCount 笔有效记录。清空前系统会自动保存一份完整的本地数据库快照，随时可在数据健康中心或备份中恢复。"
                        } else {
                            "Your ledger has $activeEventCount active entries. An automatic local backup snapshot will be created before clearing so you can restore anytime."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (isZh) "保留账户框架" else "Keep Account Structure",
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (isZh) "仅清空持仓与交易流水，保留已创建的券商与银行账户" else "Clears holdings & transactions while keeping created accounts",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                        Switch(checked = keepAccounts, onCheckedChange = { keepAccounts = it })
                    }
                } else {
                    Text(
                        text = if (isZh) {
                            "此操作将清空全部交易流水与持仓快照${if (!keepAccounts) "（含全部账户）" else "（保留账户框架）"}。请输入「清空」或「CLEAR」以确认："
                        } else {
                            "This clears all ledger events & holdings${if (!keepAccounts) " (including accounts)" else " (keeping accounts)"}. Type CLEAR or 清空 to confirm:"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkPrimary,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    OutlinedTextField(
                        value = confirmInput,
                        onValueChange = { confirmInput = it },
                        placeholder = { Text(if (isZh) "输入 清空 或 CLEAR" else "Type CLEAR") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_clear_all_confirm"),
                    )
                }
            }
        },
        confirmButton = {
            if (step == 1) {
                Button(
                    onClick = { step = 2 },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("btn_clear_all_step1"),
                ) {
                    Text(if (isZh) "下一步" else "Next")
                }
            } else {
                Button(
                    onClick = { onConfirmClear(keepAccounts) },
                    enabled = phraseValid,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("btn_clear_all_confirm"),
                ) {
                    Text(if (isZh) "确认清空" else "Confirm Clear")
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { if (step == 2) step = 1 else onDismiss() }) {
                Text(
                    if (step == 2) (if (isZh) "上一步" else "Back") else stringResource(R.string.action_cancel),
                    color = colors.inkSecondary,
                )
            }
        },
    )
}
