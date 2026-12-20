package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.StickyNote2
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Payment
import androidx.compose.material.icons.rounded.ShoppingBag
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.CreditCardCycleSnapshot
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileCodec
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileMeta
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

data class CreditCardFormFieldsState(
    val issuer: String = "",
    val last4: String = "",
    val creditLimitText: String = "",
    val billingDayText: String = "",
    val dueDayText: String = "",
    val repayMode: String = CreditCardProfileMeta.REPAY_MODE_MANUAL,
    val reminderEnabled: Boolean = true,
    val remindDaysText: String = "3, 1, 0",
    val memo: String = "",
) {
    fun toProfileMeta(currency: String, fallbackIssuer: String = ""): CreditCardProfileMeta {
        val parsedLimit = creditLimitText.trim().takeIf { it.isNotEmpty() }?.let { raw ->
            when (val r = MoneyMath.parseMinorUnits(raw, currency)) {
                is MoneyParseResult.Ok -> r.value.takeIf { it > 0L }
                is MoneyParseResult.Err -> null
            }
        }
        return CreditCardProfileCodec.normalize(
            CreditCardProfileMeta(
                issuer = issuer.trim().ifEmpty { fallbackIssuer.trim() },
                last4 = last4.filter { it.isDigit() }.takeLast(4),
                creditLimitMinor = parsedLimit,
                billingDay = CreditCardProfileCodec.parseDayOfMonth(billingDayText),
                dueDay = CreditCardProfileCodec.parseDayOfMonth(dueDayText),
                remindDaysBefore = CreditCardProfileCodec.parseRemindDaysText(remindDaysText),
                reminderEnabled = reminderEnabled,
                repayMode = repayMode,
                memo = memo.trim(),
            ),
        )
    }

    companion object {
        fun fromMeta(meta: CreditCardProfileMeta, currency: String): CreditCardFormFieldsState =
            CreditCardFormFieldsState(
                issuer = meta.issuer,
                last4 = meta.last4,
                creditLimitText = meta.creditLimitMinor?.takeIf { it > 0L }?.let {
                    MoneyMath.formatCanonicalMinor(it, currency)
                }.orEmpty(),
                billingDayText = meta.billingDay?.toString().orEmpty(),
                dueDayText = meta.dueDay?.toString().orEmpty(),
                repayMode = meta.repayMode,
                reminderEnabled = meta.reminderEnabled,
                remindDaysText = CreditCardProfileCodec.formatRemindDaysText(meta.remindDaysBefore),
                memo = meta.memo,
            )

        fun fromAccount(account: AccountRecord): CreditCardFormFieldsState {
            val meta = CreditCardProfileCodec.decode(
                rawNotes = account.notes,
                currency = account.defaultCurrency,
                fallbackInstitution = account.institution,
            )
            return fromMeta(meta, account.defaultCurrency)
        }
    }
}

/**
 * Reusable structured form fields for creating or editing a `CREDIT_CARD` account.
 * Covers: Credit Limit, Billing Day (1-31), Due Day (1-31), Issuer, Last4, Repay Mode,
 * Due-Date Reminder toggle & lead days, and freeform Manual Memo.
 */
@Composable
fun CreditCardMetaFieldsSection(
    fields: CreditCardFormFieldsState,
    onFieldsChange: (CreditCardFormFieldsState) -> Unit,
    isZh: Boolean,
    privacyMasked: Boolean = false,
    showIssuerField: Boolean = true,
) {
    val colors = GildstepThemeTokens.colors
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = if (isZh) "信用卡关键信息与还款提醒" else "Credit Card Profile & Due Reminders",
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = colors.accent,
        )

        // Row 1: Credit Limit + Billing Day + Due Day
        OutlinedTextField(
            value = fields.creditLimitText,
            onValueChange = { onFieldsChange(fields.copy(creditLimitText = it)) },
            label = { Text(if (isZh) "信用额度（可选）" else "Credit Limit (Optional)") },
            placeholder = { Text(if (isZh) "例如 50000" else "e.g. 50000") },
            visualTransformation = sensitiveTransformation,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            singleLine = true,
            colors = gildstepFieldColors(),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("input_cc_credit_limit"),
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = fields.billingDayText,
                onValueChange = { raw ->
                    val clean = raw.filter { it.isDigit() }.take(2)
                    onFieldsChange(fields.copy(billingDayText = clean))
                },
                label = { Text(if (isZh) "账单日 (1-31)" else "Bill Day (1-31)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                colors = gildstepFieldColors(),
                modifier = Modifier
                    .weight(1f)
                    .testTag("input_cc_billing_day"),
            )
            OutlinedTextField(
                value = fields.dueDayText,
                onValueChange = { raw ->
                    val clean = raw.filter { it.isDigit() }.take(2)
                    onFieldsChange(fields.copy(dueDayText = clean))
                },
                label = { Text(if (isZh) "还款日 (1-31)" else "Due Day (1-31)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                colors = gildstepFieldColors(),
                modifier = Modifier
                    .weight(1f)
                    .testTag("input_cc_due_day"),
            )
        }

        // Row 2: Issuer (optional) + Last 4 digits (optional)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (showIssuerField) {
                OutlinedTextField(
                    value = fields.issuer,
                    onValueChange = { onFieldsChange(fields.copy(issuer = it)) },
                    label = { Text(if (isZh) "发卡行（可选）" else "Issuer (Optional)") },
                    placeholder = { Text(if (isZh) "如 招商银行" else "e.g. Chase") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .weight(1.3f)
                        .testTag("input_cc_issuer"),
                )
            }
            OutlinedTextField(
                value = fields.last4,
                onValueChange = { raw ->
                    onFieldsChange(fields.copy(last4 = raw.filter { it.isDigit() }.take(4)))
                },
                label = { Text(if (isZh) "卡号后四位（可选）" else "Last 4 Digits") },
                placeholder = { Text("8888") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                colors = gildstepFieldColors(),
                modifier = Modifier
                    .weight(1f)
                    .testTag("input_cc_last4"),
            )
        }

        // Row 3: Repayment Mode (`手动还款` / `自动扣款`)
        Text(
            text = if (isZh) "还款方式" else "Repayment Mode",
            style = MaterialTheme.typography.labelSmall,
            color = colors.inkMuted,
        )
        SegmentedPillBar(
            items = listOf(
                CreditCardProfileMeta.REPAY_MODE_MANUAL,
                CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT,
            ),
            selectedItem = fields.repayMode,
            onSelect = { onFieldsChange(fields.copy(repayMode = it)) },
            labelProvider = { mode ->
                if (mode == CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT) {
                    if (isZh) "自动扣款" else "Auto-Debit"
                } else {
                    if (isZh) "手动还款" else "Manual"
                }
            },
        )

        // Row 4: Offline Timely Due-Date Reminder toggle & lead days
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isZh) "到期提醒（离线本地通知）" else "Due-Date Reminders (Offline)",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkPrimary,
                )
                Text(
                    text = if (isZh) "无需联网，按还款日提前触发本地脱敏提醒" else "Privacy-safe local alerts before each due date",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
            }
            Switch(
                checked = fields.reminderEnabled,
                onCheckedChange = { onFieldsChange(fields.copy(reminderEnabled = it)) },
                modifier = Modifier.testTag("switch_cc_reminder_enabled"),
            )
        }

        if (fields.reminderEnabled) {
            OutlinedTextField(
                value = fields.remindDaysText,
                onValueChange = { onFieldsChange(fields.copy(remindDaysText = it)) },
                label = { Text(if (isZh) "提前提醒天数（逗号分隔）" else "Remind Days Before (comma-separated)") },
                placeholder = { Text("3, 1, 0") },
                singleLine = true,
                colors = gildstepFieldColors(),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("input_cc_remind_days"),
            )
            SegmentedPillBar(
                items = listOf("3, 1, 0", "5, 3, 1, 0", "1, 0"),
                selectedItem = fields.remindDaysText.trim(),
                onSelect = { preset -> onFieldsChange(fields.copy(remindDaysText = preset)) },
                labelProvider = { p -> if (isZh) "提前 $p 天" else "T-$p d" },
            )
        }

        // Row 5: Freeform Manual Memo (`手打备注`)
        OutlinedTextField(
            value = fields.memo,
            onValueChange = { onFieldsChange(fields.copy(memo = it)) },
            label = { Text(if (isZh) "手打备注（权益 / 免年费 / 绑卡说明等）" else "Manual Notes (Perks / Annual Fee / Auto-Debit)") },
            placeholder = {
                Text(
                    if (isZh) "如：免年费需年刷满 6 笔，已绑招商储蓄卡自动扣款" else "e.g., 6 swipes/yr fee waiver, linked to checking auto-pay",
                )
            },
            visualTransformation = sensitiveTransformation,
            minLines = 2,
            maxLines = 4,
            colors = gildstepFieldColors(),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("input_cc_memo"),
        )
    }
}

/**
 * Full-featured scrollable dialog for adding or editing a Credit Card account in-place.
 */
@Composable
fun CreditCardEditorDialog(
    title: String,
    initialAccount: AccountRecord? = null,
    defaultCurrency: String = "CNY",
    isZh: Boolean,
    privacyMasked: Boolean,
    onDismiss: () -> Unit,
    onSave: (name: String, institution: String, currency: String, encodedNotes: String) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val initialFields = remember(initialAccount?.id, initialAccount?.notes) {
        if (initialAccount != null) {
            CreditCardFormFieldsState.fromAccount(initialAccount)
        } else {
            CreditCardFormFieldsState()
        }
    }
    var name by rememberSaveable(initialAccount?.id) { mutableStateOf(initialAccount?.name.orEmpty()) }
    var currency by rememberSaveable(initialAccount?.id) { mutableStateOf(initialAccount?.defaultCurrency ?: defaultCurrency) }
    var fields by remember(initialAccount?.id, initialAccount?.notes) { mutableStateOf(initialFields) }

    if (LocalAppLocked.current) return

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(Icons.Rounded.CreditCard, contentDescription = null, tint = colors.accent)
                Text(title, color = colors.inkPrimary)
            }
        },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(if (isZh) "信用卡名称（如 招行经典白）" else "Card Name (e.g. Sapphire)") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_cc_account_name"),
                )
                SegmentedPillBar(
                    items = GildstepConstants.SUPPORTED_CURRENCIES.take(6),
                    selectedItem = currency,
                    onSelect = { currency = it },
                    labelProvider = { it },
                )
                CreditCardMetaFieldsSection(
                    fields = fields,
                    onFieldsChange = { fields = it },
                    isZh = isZh,
                    privacyMasked = privacyMasked,
                    showIssuerField = true,
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val trimmedName = name.trim()
                    if (trimmedName.isNotEmpty()) {
                        val meta = fields.toProfileMeta(currency = currency)
                        val encoded = CreditCardProfileCodec.encode(meta)
                        onSave(trimmedName, meta.issuer, currency, encoded)
                    }
                },
                enabled = name.trim().isNotEmpty(),
                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                modifier = Modifier.testTag("btn_save_credit_card"),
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
 * Rich Credit Card Info Card showing:
 * - Card title + issuer / last4 + due-date countdown capsule (`今日还款日！` / `距还款日 X 天` / `已逾期`)
 * - Used / Total Credit Limit & Available Limit with utilization progress bar (Privacy-safe)
 * - Billing day, due day, repayment mode, reminder lead days
 * - User's freeform manual memo
 * - Quick actions: `记消费`, `记还款`, `编辑卡片`
 */
@Composable
fun CreditCardSummaryCard(
    snapshot: CreditCardCycleSnapshot,
    privacyMasked: Boolean,
    isZh: Boolean,
    onRecordSpend: () -> Unit,
    onRecordRepay: () -> Unit,
    onEditCard: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val meta = snapshot.meta
    val days = snapshot.daysUntilDue

    val (countdownText, pillFg, pillBg) = when {
        snapshot.isOverdue && days != null -> Triple(
            if (isZh) "已逾期 ${-days} 天" else "Overdue ${-days}d",
            colors.statusDanger,
            colors.statusDangerSoft,
        )
        days == 0 -> Triple(
            if (isZh) "今日还款日！" else "Due Today!",
            colors.statusDanger,
            colors.statusDangerSoft,
        )
        days != null && days in 1..3 -> Triple(
            if (isZh) "距还款日 $days 天" else "Due in ${days}d",
            colors.statusWarn,
            colors.statusWarnSoft,
        )
        days != null -> Triple(
            if (isZh) "距还款日 $days 天" else "Due in ${days}d",
            colors.sageAccent,
            colors.elevated,
        )
        else -> Triple(
            if (isZh) "未设还款日" else "No Due Day",
            colors.inkMuted,
            colors.elevated,
        )
    }

    val borderColor = when {
        snapshot.isOverdue || days == 0 -> colors.statusDanger.copy(alpha = 0.55f)
        days != null && days in 1..3 -> colors.statusWarn.copy(alpha = 0.55f)
        else -> colors.border
    }

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, borderColor),
        modifier = modifier
            .fillMaxWidth()
            .testTag("card_credit_${snapshot.accountId}"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Header row: Name + Issuer/Last4 + Countdown Pill
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.CreditCard,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(20.dp),
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = snapshot.accountName,
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val subParts = listOfNotNull(
                            meta.issuer.takeIf { it.isNotBlank() },
                            meta.last4.takeIf { it.length == 4 }?.let { if (isZh) "尾号 $it" else "••$it" },
                            snapshot.currency,
                        )
                        if (subParts.isNotEmpty()) {
                            Text(
                                text = subParts.joinToString(" · "),
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.width(6.dp))
                StatusPill(
                    text = countdownText,
                    color = pillFg,
                    backgroundColor = pillBg,
                )
            }

            // Used / Credit Limit / Available Limit + Utilization Bar
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Bottom,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (isZh) "已用待还" else "Used Balance",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    MaskedAmountText(
                        amountMinor = snapshot.usedMinor,
                        currency = snapshot.currency,
                        privacyMasked = privacyMasked,
                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                        color = if (snapshot.usedMinor > 0L) colors.statusWarn else colors.inkPrimary,
                        animated = false,
                        autoResize = true,
                    )
                }

                snapshot.creditLimitMinor?.let { limit ->
                    Column(
                        modifier = Modifier.weight(1f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = if (isZh) "总额度" else "Credit Limit",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                        )
                        MaskedAmountText(
                            amountMinor = limit,
                            currency = snapshot.currency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.tableNumber,
                            color = colors.inkSecondary,
                            animated = false,
                            autoResize = true,
                        )
                    }
                    Column(
                        modifier = Modifier.weight(1f),
                        horizontalAlignment = Alignment.End,
                    ) {
                        Text(
                            text = if (isZh) "可用额度" else "Available",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                        )
                        MaskedAmountText(
                            amountMinor = snapshot.availableLimitMinor ?: 0L,
                            currency = snapshot.currency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.sageAccent,
                            animated = false,
                            autoResize = true,
                        )
                    }
                }
            }

            // Utilization progress bar when credit limit is configured
            snapshot.utilizationBps?.let { utilBps ->
                val progress = (utilBps / 10_000f).coerceIn(0f, 1f)
                val barColor = when {
                    utilBps >= 8000 -> colors.statusDanger
                    utilBps >= 5000 -> colors.statusWarn
                    else -> colors.sageAccent
                }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    LinearProgressIndicator(
                        progress = { progress },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(6.dp)
                            .clip(RoundedCornerShape(3.dp)),
                        color = barColor,
                        trackColor = colors.subtle,
                    )
                    val utilText = if (privacyMasked) {
                        PrivacyFormatters.PRIVACY_MASK
                    } else {
                        "${"%.1f".format(utilBps / 100.0)}%"
                    }
                    Text(
                        text = if (isZh) "额度使用率 $utilText" else "Utilization $utilText",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
            }

            // Billing / Due Dates & Repayment & Reminder Info Row
            val cycleDetails = buildList {
                meta.billingDay?.let { b ->
                    add(if (isZh) "账单日 每月${b}日" else "Bill Day $b")
                }
                meta.dueDay?.let { d ->
                    val nextIso = snapshot.nextDueDate?.toString()
                    add(
                        if (isZh) {
                            if (nextIso != null) "还款日 每月${d}日 ($nextIso)" else "还款日 每月${d}日"
                        } else {
                            if (nextIso != null) "Due Day $d ($nextIso)" else "Due Day $d"
                        },
                    )
                }
                add(
                    if (meta.repayMode == CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT) {
                        if (isZh) "自动扣款" else "Auto-Debit"
                    } else {
                        if (isZh) "手动还款" else "Manual"
                    },
                )
                if (meta.reminderEnabled && meta.dueDay != null) {
                    val daysLabel = meta.remindDaysBefore.joinToString("/")
                    add(if (isZh) "提前 $daysLabel 天提醒" else "Remind T-$daysLabel d")
                }
            }
            if (cycleDetails.isNotEmpty()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.CalendarMonth,
                        contentDescription = null,
                        tint = colors.inkMuted,
                        modifier = Modifier.size(15.dp),
                    )
                    Text(
                        text = cycleDetails.joinToString(" · "),
                        style = GildstepType.tabularLabel,
                        color = colors.inkSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // User's Freeform Manual Memo
            if (meta.memo.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = colors.card,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.StickyNote2,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier
                                .padding(top = 1.dp)
                                .size(15.dp),
                        )
                        Text(
                            text = PrivacyFormatters.maskSensitiveText(meta.memo, privacyMasked),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            HorizontalDivider(color = colors.border)

            // Quick Action Row: 记消费 / 记还款 / 编辑卡片
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onRecordSpend,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 44.dp),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                ) {
                    Icon(Icons.Rounded.ShoppingBag, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(if (isZh) "记消费" else "Spend", maxLines = 1, style = MaterialTheme.typography.labelMedium)
                }
                Button(
                    onClick = onRecordRepay,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 44.dp),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Icon(Icons.Rounded.Payment, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(if (isZh) "记还款" else "Repay", maxLines = 1, style = MaterialTheme.typography.labelMedium)
                }
                OutlinedButton(
                    onClick = onEditCard,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 44.dp),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Icon(Icons.Rounded.Edit, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(if (isZh) "编辑卡片" else "Edit", maxLines = 1, style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }
}

/**
 * In-App Credit Card Due-Date Reminder Banner displayed on `OverviewScreen` and `PlanScreen`
 * whenever any active credit card is within its reminder window (`<= 3 days` or overdue).
 */
@Composable
fun CreditCardDueReminderBanner(
    urgentCards: List<CreditCardCycleSnapshot>,
    privacyMasked: Boolean,
    isZh: Boolean,
    onRepayCard: (CreditCardCycleSnapshot) -> Unit,
    onEditCard: (CreditCardCycleSnapshot) -> Unit,
    modifier: Modifier = Modifier,
    onDismiss: () -> Unit = {},
) {
    if (urgentCards.isEmpty()) return
    val colors = GildstepThemeTokens.colors
    val primary = urgentCards.first()
    val isCritical = primary.isOverdue || primary.daysUntilDue == 0
    val accentColor = if (isCritical) colors.statusDanger else colors.statusWarn
    val bgColor = if (isCritical) colors.statusDangerSoft else colors.statusWarnSoft

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = bgColor,
        border = BorderStroke(1.dp, accentColor.copy(alpha = 0.55f)),
        modifier = modifier
            .fillMaxWidth()
            .testTag("banner_credit_card_due_reminder"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.NotificationsActive,
                        contentDescription = null,
                        tint = accentColor,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = if (isZh) {
                            if (urgentCards.size == 1) "信用卡还款到期提醒" else "信用卡还款到期提醒 (${urgentCards.size} 张)"
                        } else {
                            if (urgentCards.size == 1) "Credit Card Payment Reminder" else "Credit Card Reminders (${urgentCards.size})"
                        },
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = accentColor,
                    )
                }
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier
                        .size(40.dp)
                        .testTag("btn_dismiss_cc_due_banner"),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = if (isZh) "关闭提醒" else "Dismiss reminder",
                        tint = accentColor,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }

            urgentCards.take(3).forEachIndexed { idx, card ->
                if (idx > 0) HorizontalDivider(color = accentColor.copy(alpha = 0.25f))
                val d = card.daysUntilDue ?: 0
                val dueIso = card.nextDueDate?.toString().orEmpty()
                val statusLabel = when {
                    card.isOverdue -> if (isZh) "已逾期 ${-d} 天 ($dueIso)" else "Overdue ${-d}d ($dueIso)"
                    d == 0 -> if (isZh) "今日还款日 ($dueIso)" else "Due Today ($dueIso)"
                    else -> if (isZh) "距还款日 $d 天 ($dueIso)" else "Due in ${d}d ($dueIso)"
                }
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = card.accountName,
                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = statusLabel,
                                style = GildstepType.tabularLabel,
                                color = accentColor,
                            )
                        }
                        if (card.usedMinor > 0L) {
                            MaskedAmountText(
                                amountMinor = card.usedMinor,
                                currency = card.currency,
                                privacyMasked = privacyMasked,
                                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                color = colors.inkPrimary,
                                animated = false,
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = { onRepayCard(card) },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 44.dp)
                                .testTag("btn_due_banner_repay_${card.accountId}"),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Text(if (isZh) "去记还款" else "Record Repayment", maxLines = 1)
                        }
                        OutlinedButton(
                            onClick = { onEditCard(card) },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 44.dp)
                                .testTag("btn_due_banner_edit_${card.accountId}"),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                            border = BorderStroke(1.dp, accentColor.copy(alpha = 0.6f)),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Text(if (isZh) "编辑卡片" else "Edit Card", maxLines = 1)
                        }
                    }
                }
            }
        }
    }
}
