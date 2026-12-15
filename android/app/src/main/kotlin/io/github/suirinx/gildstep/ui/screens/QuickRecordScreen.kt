package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import io.github.suirinx.gildstep.domain.ParsedNlDraft
import io.github.suirinx.gildstep.model.MobileProjectionActivityItem
import io.github.suirinx.gildstep.model.MobileSyncConstants
import io.github.suirinx.gildstep.ui.components.PendingReviewNoticeBanner
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.CreateCashFlowDraftInput
import io.github.suirinx.gildstep.viewmodel.CreateEditDraftInput
import io.github.suirinx.gildstep.viewmodel.CreateJournalNoteDraftInput
import io.github.suirinx.gildstep.viewmodel.CreateReverseDraftInput
import io.github.suirinx.gildstep.viewmodel.CreateTransactionDraftInput
import io.github.suirinx.gildstep.viewmodel.GildstepUiState
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import kotlin.math.roundToInt

sealed interface DraftEditorPrefill {
    data object Create : DraftEditorPrefill
    data class EditActivity(val activity: MobileProjectionActivityItem) : DraftEditorPrefill
    data class ReverseActivity(val activity: MobileProjectionActivityItem) : DraftEditorPrefill
}

private enum class RecordCreateMode {
    TRANSACTION,
    CASH_FLOW,
    NOTE,
}

private val TX_EVENT_TYPES = listOf("BUY", "SELL", "DIVIDEND", "INTEREST", "FEE")
private val CF_EVENT_TYPES = listOf("DEPOSIT", "WITHDRAW", "CONTRIBUTION", "REDEMPTION")
private val CURRENCY_OPTIONS = listOf("CNY", "USD", "HKD", "EUR", "GBP", "JPY", "SGD", "KRW")
private val MARKET_OPTIONS = listOf("CN_ETF", "CN_A", "US", "HK", "GOLD_CN", "CASH_FI")

@Composable
fun QuickRecordScreen(
    uiState: GildstepUiState,
    prefill: DraftEditorPrefill,
    onClearPrefill: () -> Unit,
    onParseNl: (String) -> ParsedNlDraft,
    onSubmitTransaction: (CreateTransactionDraftInput) -> Result<*>,
    onSubmitCashFlow: (CreateCashFlowDraftInput) -> Result<*>,
    onSubmitNote: (CreateJournalNoteDraftInput) -> Result<*>,
    onSubmitEdit: (CreateEditDraftInput) -> Result<*>,
    onSubmitReverse: (CreateReverseDraftInput) -> Result<*>,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val accounts = uiState.portfolio.accounts
    val defaultCurrency = uiState.portfolio.baseProjection.baseCurrency.ifBlank { "CNY" }
    val todayStr = remember { LocalDate.now().toString() }

    var createMode by rememberSaveable { mutableStateOf(RecordCreateMode.TRANSACTION) }
    var nlInput by rememberSaveable { mutableStateOf("") }
    var nlConfidencePct by rememberSaveable { mutableStateOf<Int?>(null) }

    var eventType by rememberSaveable { mutableStateOf("BUY") }
    var symbol by rememberSaveable { mutableStateOf("") }
    var market by rememberSaveable { mutableStateOf("CN_ETF") }
    var quantityText by rememberSaveable { mutableStateOf("") }
    var unitPriceText by rememberSaveable { mutableStateOf("") }
    var amountText by rememberSaveable { mutableStateOf("") }
    var currency by rememberSaveable { mutableStateOf(defaultCurrency) }
    var feeText by rememberSaveable { mutableStateOf("") }
    var taxText by rememberSaveable { mutableStateOf("") }
    var selectedAccountId by rememberSaveable { mutableStateOf(accounts.firstOrNull()?.id.orEmpty()) }
    var eventDate by rememberSaveable { mutableStateOf(todayStr) }
    var note by rememberSaveable { mutableStateOf("") }
    var reason by rememberSaveable { mutableStateOf("") }
    var formError by rememberSaveable { mutableStateOf<String?>(null) }
    var formSuccess by rememberSaveable { mutableStateOf(false) }

    // Synchronize form fields whenever user opens Edit or Reverse from an Activity row
    LaunchedEffect(prefill) {
        formError = null
        formSuccess = false
        when (prefill) {
            DraftEditorPrefill.Create -> Unit
            is DraftEditorPrefill.EditActivity -> {
                val a = prefill.activity
                eventDate = a.eventDate
                currency = a.currency
                amountText = minorToDecimalText(a.amountMinor)
                quantityText = scaledStringToDecimalText(a.quantityScaled)
                unitPriceText = scaledStringToDecimalText(a.priceScaled)
                feeText = if (a.feeMinor > 0L) minorToDecimalText(a.feeMinor) else ""
                taxText = if (a.taxMinor > 0L) minorToDecimalText(a.taxMinor) else ""
                symbol = a.symbol.orEmpty()
                market = a.market ?: "CN_ETF"
                selectedAccountId = a.accountId
                note = a.note.orEmpty()
                reason = ""
            }

            is DraftEditorPrefill.ReverseActivity -> {
                val a = prefill.activity
                eventDate = todayStr
                currency = a.currency
                amountText = minorToDecimalText(a.amountMinor)
                symbol = a.symbol.orEmpty()
                selectedAccountId = a.accountId
                reason = ""
                note = a.note.orEmpty()
            }
        }
    }

    val isEditMode = prefill is DraftEditorPrefill.EditActivity
    val isReverseMode = prefill is DraftEditorPrefill.ReverseActivity
    val isCreateMode = prefill is DraftEditorPrefill.Create

    val errDateMsg = stringResource(R.string.record_err_date)
    val errAmountMsg = stringResource(R.string.record_err_amount)
    val errNoteMsg = stringResource(R.string.record_err_note_required)
    val errReasonMsg = stringResource(R.string.record_err_reason_required)

    Column(
        modifier = modifier
            .fillMaxSize()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .testTag("screen_record"),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(
            text = stringResource(R.string.record_title),
            style = MaterialTheme.typography.headlineSmall,
            color = colors.inkPrimary,
        )

        // Mandatory Desktop Human Review Banner
        PendingReviewNoticeBanner(pendingCount = uiState.pendingDrafts.size)

        // Edit / Reverse Contextual Banner OR Standard Mode Switcher
        if (isEditMode || isReverseMode) {
            val targetId = when (prefill) {
                is DraftEditorPrefill.EditActivity -> prefill.activity.id
                is DraftEditorPrefill.ReverseActivity -> prefill.activity.id
                DraftEditorPrefill.Create -> ""
            }
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                color = colors.elevated,
                border = BorderStroke(1.dp, colors.accentBorder),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = stringResource(
                            if (isEditMode) R.string.record_mode_edit_banner else R.string.record_mode_reverse_banner,
                            targetId,
                        ),
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.accent,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(
                        onClick = onClearPrefill,
                        modifier = Modifier.size(48.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = stringResource(R.string.action_cancel),
                            tint = colors.inkSecondary,
                        )
                    }
                }
            }
        } else {
            SegmentedPillBar(
                items = RecordCreateMode.entries,
                selectedItem = createMode,
                onSelect = { next ->
                    createMode = next
                    formError = null
                    formSuccess = false
                    if (next == RecordCreateMode.TRANSACTION && eventType !in TX_EVENT_TYPES) {
                        eventType = "BUY"
                    } else if (next == RecordCreateMode.CASH_FLOW && eventType !in CF_EVENT_TYPES) {
                        eventType = "DEPOSIT"
                    }
                },
                itemTestTag = { m ->
                    when (m) {
                        RecordCreateMode.TRANSACTION -> "record_mode_tx"
                        RecordCreateMode.CASH_FLOW -> "record_mode_cf"
                        RecordCreateMode.NOTE -> "record_mode_note"
                    }
                },
                labelProvider = { m ->
                    when (m) {
                        RecordCreateMode.TRANSACTION -> stringResource(R.string.record_mode_tx)
                        RecordCreateMode.CASH_FLOW -> stringResource(R.string.record_mode_cf)
                        RecordCreateMode.NOTE -> stringResource(R.string.record_mode_note)
                    }
                },
            )

            // 1-Sentence Offline Natural Language Entry Bar
            SectionCard(title = stringResource(R.string.record_nl_title)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedTextField(
                        value = nlInput,
                        onValueChange = {
                            nlInput = it
                            nlConfidencePct = null
                        },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("input_nl_entry"),
                        placeholder = {
                            Text(
                                text = stringResource(R.string.record_nl_placeholder),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                    )
                    Button(
                        onClick = {
                            val parsed = onParseNl(nlInput)
                            formError = null
                            formSuccess = false
                            when (parsed.draftKind) {
                                "transaction_draft" -> {
                                    createMode = RecordCreateMode.TRANSACTION
                                    eventType = parsed.eventType.takeIf { it in TX_EVENT_TYPES } ?: "BUY"
                                }

                                "cash_flow_draft" -> {
                                    createMode = RecordCreateMode.CASH_FLOW
                                    eventType = parsed.eventType.takeIf { it in CF_EVENT_TYPES } ?: "DEPOSIT"
                                }

                                else -> {
                                    createMode = RecordCreateMode.NOTE
                                }
                            }
                            parsed.symbol?.let { symbol = it }
                            parsed.market?.let { market = it }
                            parsed.quantity?.let { quantityText = it.stripTrailingZeros().toPlainString() }
                            parsed.unitPrice?.let { unitPriceText = it.stripTrailingZeros().toPlainString() }
                            if (parsed.amountMinor > 0L) {
                                amountText = minorToDecimalText(parsed.amountMinor)
                            }
                            currency = parsed.currency
                            if (parsed.feeMinor > 0L) feeText = minorToDecimalText(parsed.feeMinor)
                            if (parsed.taxMinor > 0L) taxText = minorToDecimalText(parsed.taxMinor)
                            eventDate = parsed.eventDate
                            note = parsed.note
                            nlConfidencePct = (parsed.confidence * 100f).roundToInt()
                        },
                        enabled = nlInput.isNotBlank(),
                        modifier = Modifier
                            .heightIn(min = 52.dp)
                            .testTag("btn_parse_nl"),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.AutoFixHigh,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(text = stringResource(R.string.action_parse))
                    }
                }
                nlConfidencePct?.let { pct ->
                    Spacer(modifier = Modifier.height(8.dp))
                    StatusPill(
                        text = stringResource(R.string.record_nl_confidence, pct),
                        color = colors.statusOk,
                        backgroundColor = colors.statusOkSoft,
                        leadingCheck = true,
                        modifier = Modifier.testTag("badge_nl_parsed"),
                    )
                }
            }
        }

        // Main Structured Form Card
        SectionCard {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                // Event Type pills (Create Transaction / Cash Flow)
                if (isCreateMode && (createMode == RecordCreateMode.TRANSACTION || createMode == RecordCreateMode.CASH_FLOW)) {
                    val types = if (createMode == RecordCreateMode.TRANSACTION) TX_EVENT_TYPES else CF_EVENT_TYPES
                    FormFieldLabel(stringResource(R.string.field_event_type))
                    ChoiceChipRow(
                        options = types,
                        selected = eventType,
                        onSelect = { eventType = it },
                        labelProvider = { localizedEventType(it) },
                    )
                }

                // Amount & Currency (all modes except pure Journal Note)
                val needsAmount = !isCreateMode || createMode != RecordCreateMode.NOTE
                if (needsAmount && !isReverseMode) {
                    OutlinedTextField(
                        value = amountText,
                        onValueChange = {
                            amountText = it
                            formError = null
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_amount"),
                        label = { Text(stringResource(R.string.field_amount)) },
                        textStyle = GildstepType.metricValue.copy(color = colors.inkPrimary),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                    )
                }

                // Currency selector
                FormFieldLabel(stringResource(R.string.field_currency))
                ChoiceChipRow(
                    options = CURRENCY_OPTIONS,
                    selected = currency,
                    onSelect = { currency = it },
                    labelProvider = { it },
                )

                // Symbol, Market, Qty & Unit Price (Transaction or Edit)
                val showSecurityFields = (isCreateMode && createMode == RecordCreateMode.TRANSACTION) || isEditMode
                if (showSecurityFields) {
                    OutlinedTextField(
                        value = symbol,
                        onValueChange = { symbol = it.uppercase() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_symbol"),
                        label = { Text(stringResource(R.string.field_symbol)) },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                    )

                    if (isCreateMode) {
                        FormFieldLabel(stringResource(R.string.field_market))
                        ChoiceChipRow(
                            options = MARKET_OPTIONS,
                            selected = market,
                            onSelect = { market = it },
                            labelProvider = { it },
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedTextField(
                            value = quantityText,
                            onValueChange = { next ->
                                quantityText = next
                                maybeRecomputeAmount(next, unitPriceText)?.let { amountText = it }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("input_quantity"),
                            label = { Text(stringResource(R.string.field_quantity)) },
                            textStyle = GildstepType.metricSmall.copy(color = colors.inkPrimary),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                        )
                        OutlinedTextField(
                            value = unitPriceText,
                            onValueChange = { next ->
                                unitPriceText = next
                                maybeRecomputeAmount(quantityText, next)?.let { amountText = it }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("input_unit_price"),
                            label = { Text(stringResource(R.string.field_unit_price)) },
                            textStyle = GildstepType.metricSmall.copy(color = colors.inkPrimary),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                        )
                    }
                }

                // Fee & Tax
                if (needsAmount && !isReverseMode) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedTextField(
                            value = feeText,
                            onValueChange = { feeText = it },
                            modifier = Modifier.weight(1f),
                            label = { Text(stringResource(R.string.field_fee)) },
                            textStyle = GildstepType.metricSmall.copy(color = colors.inkPrimary),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                        )
                        OutlinedTextField(
                            value = taxText,
                            onValueChange = { taxText = it },
                            modifier = Modifier.weight(1f),
                            label = { Text(stringResource(R.string.field_tax)) },
                            textStyle = GildstepType.metricSmall.copy(color = colors.inkPrimary),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                        )
                    }
                }

                // Account selector
                if (accounts.isNotEmpty() && isCreateMode) {
                    FormFieldLabel(stringResource(R.string.field_account))
                    ChoiceChipRow(
                        options = accounts.map { it.id },
                        selected = selectedAccountId,
                        onSelect = { selectedAccountId = it },
                        labelProvider = { id -> accounts.firstOrNull { it.id == id }?.name ?: id },
                    )
                }

                // Date
                OutlinedTextField(
                    value = eventDate,
                    onValueChange = {
                        eventDate = it
                        formError = null
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_date"),
                    label = { Text(stringResource(R.string.field_date)) },
                    textStyle = GildstepType.metricSmall.copy(color = colors.inkPrimary),
                    singleLine = true,
                    colors = gildstepFieldColors(),
                )

                // Reason (for Edit / Reverse)
                if (isEditMode || isReverseMode) {
                    OutlinedTextField(
                        value = reason,
                        onValueChange = {
                            reason = it
                            formError = null
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_reason"),
                        label = { Text(stringResource(R.string.field_reason)) },
                        minLines = 2,
                        colors = gildstepFieldColors(),
                    )
                }

                // Note (Create modes & Edit)
                if (!isReverseMode) {
                    OutlinedTextField(
                        value = note,
                        onValueChange = {
                            note = it
                            formError = null
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_note"),
                        label = { Text(stringResource(R.string.field_note)) },
                        minLines = if (createMode == RecordCreateMode.NOTE) 3 else 2,
                        colors = gildstepFieldColors(),
                    )
                }

                formError?.let { err ->
                    Text(
                        text = err,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusDanger,
                        modifier = Modifier.testTag("text_record_error"),
                    )
                }

                if (formSuccess) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.statusOkSoft)
                            .padding(10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.CheckCircle,
                            contentDescription = null,
                            tint = colors.statusOk,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = stringResource(R.string.record_queued_success),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusOk,
                            modifier = Modifier.testTag("text_record_success"),
                        )
                    }
                }

                // Primary Submit CTA
                val submitLabelRes = when {
                    isEditMode -> R.string.record_submit_edit
                    isReverseMode -> R.string.record_submit_reverse
                    createMode == RecordCreateMode.TRANSACTION -> R.string.record_submit_tx
                    createMode == RecordCreateMode.CASH_FLOW -> R.string.record_submit_cf
                    else -> R.string.record_submit_note
                }
                Button(
                    onClick = {
                        formError = null
                        formSuccess = false
                        val dateClean = eventDate.trim()
                        val validDate = try {
                            LocalDate.parse(dateClean)
                            true
                        } catch (_: Exception) {
                            false
                        }
                        if (!validDate) {
                            formError = errDateMsg
                            return@Button
                        }

                        val acctId = selectedAccountId.takeIf { it.isNotBlank() }
                        val feeMinor = parseDecimalToMinor(feeText)
                        val taxMinor = parseDecimalToMinor(taxText)

                        val result: Result<*> = when (prefill) {
                            is DraftEditorPrefill.EditActivity -> {
                                val amt = parseDecimalToMinor(amountText)
                                if (amt == null || amt <= 0L) {
                                    formError = errAmountMsg
                                    return@Button
                                }
                                onSubmitEdit(
                                    CreateEditDraftInput(
                                        targetEventId = prefill.activity.id,
                                        eventDate = dateClean,
                                        currency = currency,
                                        amountMinor = amt,
                                        quantityScaled = parseDecimalToScaled(quantityText),
                                        priceScaled = parseDecimalToScaled(unitPriceText),
                                        feeMinor = feeMinor,
                                        taxMinor = taxMinor,
                                        note = note.trim().takeIf { it.isNotEmpty() },
                                        reason = reason.trim().takeIf { it.isNotEmpty() },
                                    ),
                                )
                            }

                            is DraftEditorPrefill.ReverseActivity -> {
                                if (reason.isBlank()) {
                                    formError = errReasonMsg
                                    return@Button
                                }
                                onSubmitReverse(
                                    CreateReverseDraftInput(
                                        targetEventId = prefill.activity.id,
                                        eventDate = dateClean,
                                        currency = currency,
                                        amountMinor = parseDecimalToMinor(amountText) ?: 0L,
                                        reason = reason.trim(),
                                    ),
                                )
                            }

                            DraftEditorPrefill.Create -> when (createMode) {
                                RecordCreateMode.TRANSACTION -> {
                                    val amt = parseDecimalToMinor(amountText)
                                    if (amt == null || amt <= 0L) {
                                        formError = errAmountMsg
                                        return@Button
                                    }
                                    onSubmitTransaction(
                                        CreateTransactionDraftInput(
                                            eventDate = dateClean,
                                            eventType = eventType,
                                            currency = currency,
                                            amountMinor = amt,
                                            symbol = symbol.trim().takeIf { it.isNotEmpty() },
                                            market = market.takeIf { symbol.isNotBlank() },
                                            quantityScaled = parseDecimalToScaled(quantityText),
                                            unitPriceScaled = parseDecimalToScaled(unitPriceText),
                                            feeMinor = feeMinor,
                                            taxMinor = taxMinor,
                                            accountRefId = acctId,
                                            note = note.trim().takeIf { it.isNotEmpty() },
                                        ),
                                    )
                                }

                                RecordCreateMode.CASH_FLOW -> {
                                    val amt = parseDecimalToMinor(amountText)
                                    if (amt == null || amt <= 0L) {
                                        formError = errAmountMsg
                                        return@Button
                                    }
                                    onSubmitCashFlow(
                                        CreateCashFlowDraftInput(
                                            eventDate = dateClean,
                                            eventType = eventType,
                                            currency = currency,
                                            amountMinor = amt,
                                            feeMinor = feeMinor,
                                            taxMinor = taxMinor,
                                            accountRefId = acctId,
                                            note = note.trim().takeIf { it.isNotEmpty() },
                                        ),
                                    )
                                }

                                RecordCreateMode.NOTE -> {
                                    if (note.isBlank()) {
                                        formError = errNoteMsg
                                        return@Button
                                    }
                                    onSubmitNote(
                                        CreateJournalNoteDraftInput(
                                            eventDate = dateClean,
                                            note = note.trim(),
                                            currency = currency,
                                            symbol = symbol.trim().takeIf { it.isNotEmpty() },
                                            market = market.takeIf { symbol.isNotBlank() },
                                            accountRefId = acctId,
                                        ),
                                    )
                                }
                            }
                        }

                        if (result.isSuccess) {
                            formSuccess = true
                            nlInput = ""
                            nlConfidencePct = null
                            amountText = ""
                            quantityText = ""
                            unitPriceText = ""
                            feeText = ""
                            taxText = ""
                            note = ""
                            reason = ""
                            if (!isCreateMode) {
                                onClearPrefill()
                            }
                        } else {
                            formError = result.exceptionOrNull()?.message
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .testTag("btn_submit_draft"),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(submitLabelRes),
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(16.dp))
    }
}

@Composable
private fun FormFieldLabel(text: String) {
    val colors = GildstepThemeTokens.colors
    Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        color = colors.inkSecondary,
    )
}

@Composable
private fun ChoiceChipRow(
    options: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
    labelProvider: @Composable (String) -> String,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        options.forEach { opt ->
            val isSelected = opt == selected
            Box(
                modifier = Modifier
                    .heightIn(min = 42.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (isSelected) colors.accentSoft else colors.elevated)
                    .border(
                        width = 1.dp,
                        color = if (isSelected) colors.accent else colors.border,
                        shape = RoundedCornerShape(10.dp),
                    )
                    .clickable { onSelect(opt) }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = labelProvider(opt),
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    color = if (isSelected) colors.accent else colors.inkSecondary,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun localizedEventType(type: String): String = when (type.uppercase()) {
    "BUY" -> stringResource(R.string.event_type_buy)
    "SELL" -> stringResource(R.string.event_type_sell)
    "DIVIDEND" -> stringResource(R.string.event_type_dividend)
    "INTEREST" -> stringResource(R.string.event_type_interest)
    "FEE" -> stringResource(R.string.event_type_fee)
    "DEPOSIT" -> stringResource(R.string.event_type_deposit)
    "WITHDRAW" -> stringResource(R.string.event_type_withdraw)
    "CONTRIBUTION" -> stringResource(R.string.event_type_contribution)
    "REDEMPTION" -> stringResource(R.string.event_type_redemption)
    else -> type
}

@Composable
internal fun gildstepFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = GildstepThemeTokens.colors.accent,
    unfocusedBorderColor = GildstepThemeTokens.colors.borderStrong,
    focusedLabelColor = GildstepThemeTokens.colors.accent,
    unfocusedLabelColor = GildstepThemeTokens.colors.inkMuted,
    cursorColor = GildstepThemeTokens.colors.accent,
    focusedTextColor = GildstepThemeTokens.colors.inkPrimary,
    unfocusedTextColor = GildstepThemeTokens.colors.inkPrimary,
)

private fun parseDecimalToMinor(raw: String): Long? {
    val clean = raw.replace(",", "").trim()
    if (clean.isEmpty()) return null
    return try {
        BigDecimal(clean).multiply(BigDecimal(100)).setScale(0, RoundingMode.HALF_UP).longValueExact()
    } catch (_: Exception) {
        null
    }
}

private fun parseDecimalToScaled(raw: String): Long? {
    val clean = raw.replace(",", "").trim()
    if (clean.isEmpty()) return null
    return try {
        BigDecimal(clean)
            .multiply(BigDecimal(MobileSyncConstants.SCALE_QTY_PRICE))
            .setScale(0, RoundingMode.HALF_UP)
            .longValueExact()
    } catch (_: Exception) {
        null
    }
}

private fun minorToDecimalText(minor: Long): String =
    BigDecimal.valueOf(minor, 2).setScale(2, RoundingMode.HALF_UP).toPlainString()

private fun scaledStringToDecimalText(scaled: String?): String {
    val value = scaled?.toLongOrNull() ?: return ""
    return BigDecimal.valueOf(value, 8).stripTrailingZeros().toPlainString()
}

private fun maybeRecomputeAmount(qtyText: String, priceText: String): String? {
    val q = qtyText.replace(",", "").trim().takeIf { it.isNotEmpty() } ?: return null
    val p = priceText.replace(",", "").trim().takeIf { it.isNotEmpty() } ?: return null
    return try {
        val product = BigDecimal(q).multiply(BigDecimal(p)).setScale(2, RoundingMode.HALF_UP)
        if (product > BigDecimal.ZERO) product.toPlainString() else null
    } catch (_: Exception) {
        null
    }
}
