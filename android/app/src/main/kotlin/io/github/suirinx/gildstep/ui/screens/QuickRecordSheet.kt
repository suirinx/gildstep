package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAccountType
import io.github.suirinx.gildstep.ui.localizedEventType
import io.github.suirinx.gildstep.ui.localizedOverlapAction
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel

private val RECORD_ACTION_TYPES = listOf(
    "BUY",
    "SELL",
    "DIVIDEND",
    "DEPOSIT",
    "WITHDRAW",
    "TRANSFER_INTERNAL",
    "OPENING_POSITION",
    "FEE",
)

@Composable
fun QuickRecordSheet(
    viewModel: QuickRecordViewModel,
    privacyMasked: Boolean = false,
    onOpenImportOcr: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)
    val needsSymbol = state.eventType in setOf("BUY", "SELL", "DIVIDEND", "OPENING_POSITION")

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .testTag("screen_quick_record"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Immediate Undo banner after direct commit to SQLite WAL
        if (state.showUndoBanner) {
            item {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = colors.statusOkSoft,
                    border = BorderStroke(1.dp, colors.statusOk.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Rounded.CheckCircle, null, tint = colors.statusOk, modifier = Modifier.size(20.dp))
                            Text(
                                text = stringResource(R.string.record_committed_undo),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                            )
                        }
                        TextButton(
                            onClick = { viewModel.undoLastCommit() },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text(stringResource(R.string.action_undo), color = colors.accent)
                        }
                    }
                }
            }
        }

        // Quick shortcuts to Offline OCR & Broker CSV
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = onOpenImportOcr,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 52.dp)
                        .testTag("btn_quick_record_ocr"),
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Icon(Icons.Rounded.DocumentScanner, null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.record_shortcut_ocr),
                        maxLines = 2,
                        softWrap = true,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                }
                OutlinedButton(
                    onClick = onOpenImportOcr,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 52.dp)
                        .testTag("btn_quick_record_csv"),
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                ) {
                    Icon(Icons.Rounded.UploadFile, null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.record_shortcut_csv),
                        maxLines = 2,
                        softWrap = true,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }

        // 1-Sentence Offline NL Bookkeeping Box
        item {
            SectionCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = state.nlSentence,
                        onValueChange = { text -> viewModel.updateField { it.copy(nlSentence = text) } },
                        placeholder = { Text(stringResource(R.string.record_nl_hint)) },
                        visualTransformation = sensitiveTransformation,
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("input_nl_sentence"),
                    )
                    Button(
                        onClick = { viewModel.parseNaturalLanguageSentence() },
                        enabled = state.nlSentence.isNotBlank(),
                        modifier = Modifier
                            .heightIn(min = 52.dp)
                            .testTag("btn_nl_parse"),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accentSoft,
                            contentColor = colors.accent,
                        ),
                    ) {
                        Icon(Icons.Rounded.AutoAwesome, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(stringResource(R.string.action_parse))
                    }
                }
            }
        }

        // Inline Minimal Account Creator when user skipped onboarding with 0 accounts
        if (state.accounts.isEmpty()) {
            item {
                SectionCard(
                    title = stringResource(R.string.onboard_inline_account_title),
                    borderColor = colors.accentBorder,
                ) {
                    OutlinedTextField(
                        value = state.inlineAccountName,
                        onValueChange = { v -> viewModel.updateField { it.copy(inlineAccountName = v) } },
                        label = { Text(stringResource(R.string.onboard_inline_account_name)) },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_inline_account_name"),
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    SegmentedPillBar(
                        items = listOf(AccountType.BROKER, AccountType.FUND_PLATFORM, AccountType.BANK, AccountType.CRYPTO_EXCHANGE),
                        selectedItem = state.inlineAccountType,
                        onSelect = { t -> viewModel.updateField { it.copy(inlineAccountType = t) } },
                        labelProvider = { localizedAccountType(it, isZh) },
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(
                        onClick = { viewModel.createInlineAccountAndSelect() },
                        enabled = state.inlineAccountName.trim().isNotEmpty(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_create_inline_account"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Text(stringResource(R.string.action_save))
                    }
                }
            }
        }

        // Structured Confirm-Once Form
        item {
            SectionCard(title = stringResource(R.string.record_title)) {
                SegmentedPillBar(
                    items = RECORD_ACTION_TYPES,
                    selectedItem = state.eventType,
                    onSelect = { ev -> viewModel.updateField { it.copy(eventType = ev) } },
                    labelProvider = { localizedEventType(it, isZh) },
                )

                if (state.accounts.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = stringResource(R.string.field_account),
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    SegmentedPillBar(
                        items = state.accounts,
                        selectedItem = state.accounts.firstOrNull { it.id == state.selectedAccountId } ?: state.accounts.first(),
                        onSelect = { acc ->
                            viewModel.updateField { it.copy(selectedAccountId = acc.id, currency = acc.defaultCurrency) }
                        },
                        labelProvider = { it.name },
                    )
                }

                if (state.eventType == "TRANSFER_INTERNAL" && state.accounts.size >= 2) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = if (isZh) "转入账户" else "Destination Account",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    val targetCandidates = state.accounts.filter { it.id != state.selectedAccountId }
                    if (targetCandidates.isNotEmpty()) {
                        SegmentedPillBar(
                            items = targetCandidates,
                            selectedItem = targetCandidates.firstOrNull { it.id == state.transferTargetAccountId } ?: targetCandidates.first(),
                            onSelect = { acc -> viewModel.updateField { it.copy(transferTargetAccountId = acc.id) } },
                            labelProvider = { it.name },
                        )
                    }
                }

                if (needsSymbol) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = state.symbol,
                            onValueChange = { s -> viewModel.updateField { it.copy(symbol = s) } },
                            label = { Text(stringResource(R.string.field_symbol)) },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier
                                .weight(1f)
                                .testTag("input_record_symbol"),
                        )
                        OutlinedTextField(
                            value = state.market,
                            onValueChange = { m -> viewModel.updateField { it.copy(market = m) } },
                            label = { Text(stringResource(R.string.field_market)) },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.weight(0.8f),
                        )
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = state.quantityText,
                            onValueChange = { q -> viewModel.updateField { it.copy(quantityText = q) } },
                            label = { Text(stringResource(R.string.field_quantity)) },
                            visualTransformation = sensitiveTransformation,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier
                                .weight(1f)
                                .testTag("input_record_qty"),
                        )
                        OutlinedTextField(
                            value = state.unitPriceText,
                            onValueChange = { p -> viewModel.updateField { it.copy(unitPriceText = p) } },
                            label = { Text(stringResource(R.string.field_unit_price)) },
                            visualTransformation = sensitiveTransformation,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier
                                .weight(1f)
                                .testTag("input_record_price"),
                        )
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))
                OutlinedTextField(
                    value = state.amountText,
                    onValueChange = { a -> viewModel.updateField { it.copy(amountText = a) } },
                    label = { Text(stringResource(R.string.field_amount)) },
                    visualTransformation = sensitiveTransformation,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_record_amount"),
                )

                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = state.feeText,
                        onValueChange = { f -> viewModel.updateField { it.copy(feeText = f) } },
                        label = { Text(stringResource(R.string.field_fee)) },
                        visualTransformation = sensitiveTransformation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = state.taxText,
                        onValueChange = { t -> viewModel.updateField { it.copy(taxText = t) } },
                        label = { Text(stringResource(R.string.field_tax)) },
                        visualTransformation = sensitiveTransformation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))
                SegmentedPillBar(
                    items = GildstepConstants.SUPPORTED_CURRENCIES,
                    selectedItem = state.currency,
                    onSelect = { c -> viewModel.updateField { it.copy(currency = c) } },
                    labelProvider = { it },
                )

                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = state.businessDate,
                        onValueChange = { d -> viewModel.updateField { it.copy(businessDate = d) } },
                        label = { Text(stringResource(R.string.field_date)) },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = state.note,
                        onValueChange = { n -> viewModel.updateField { it.copy(note = n) } },
                        label = { Text(stringResource(R.string.field_note)) },
                        visualTransformation = sensitiveTransformation,
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.weight(1f),
                    )
                }

                state.validationError?.let { err ->
                    Spacer(modifier = Modifier.height(10.dp))
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.statusDangerSoft,
                        border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.5f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("text_record_error"),
                    ) {
                        Text(
                            text = err,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusDanger,
                            modifier = Modifier.padding(10.dp),
                        )
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))
                Button(
                    onClick = { viewModel.submit() },
                    enabled = !state.isSubmitting,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .testTag("btn_record_commit"),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Text(
                        text = stringResource(R.string.record_commit_btn),
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }
    }

    // Opening Snapshot `as_of_date` Overlap Calibration Preview Dialog (Review Focus #4)
    state.pendingOverlapPreview?.let { preview ->
        AlertDialog(
            onDismissRequest = { viewModel.dismissOverlapPreview() },
            containerColor = colors.card,
            title = { Text(stringResource(R.string.overlap_title), color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(R.string.overlap_body),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    val snapQtyLabel = if (isZh) "期初快照数量" else "Opening Snapshot Qty"
                    val deltaLabel = if (isZh) "本次补录变动" else "Backfill Quantity"
                    val residualLabel = if (isZh) "校准后剩余期初" else "Calibrated Residual Opening"
                    val actionLabel = if (isZh) "处理方式" else "Calibration"
                    val lines = buildString {
                        append("$snapQtyLabel: ${PrivacyFormatters.formatQuantityScaled(preview.snapshotQtyBeforeScaled, privacyMasked)}\n")
                        append("$deltaLabel: ${PrivacyFormatters.formatQuantityScaled(preview.backfilledNetQtyDeltaScaled, privacyMasked)}\n")
                        preview.calibratedResidualOpeningQtyScaled?.let { res ->
                            append("$residualLabel: ${PrivacyFormatters.formatQuantityScaled(res, privacyMasked)}\n")
                        }
                        append("$actionLabel: ${localizedOverlapAction(preview.recommendedAction, isZh)}")
                    }
                    Text(
                        text = lines,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkPrimary,
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = { viewModel.submit(confirmOverlapCalibration = true) },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_confirm))
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismissOverlapPreview() }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}
