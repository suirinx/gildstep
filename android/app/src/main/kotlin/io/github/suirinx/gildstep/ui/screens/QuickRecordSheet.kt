package io.github.suirinx.gildstep.ui.screens

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAccountType
import io.github.suirinx.gildstep.ui.localizedEventType
import io.github.suirinx.gildstep.ui.localizedOverlapAction
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel

private val RECORD_ACTION_TYPES = listOf(
    "BUY",
    "SELL",
    "OPENING_POSITION",
    "CALIBRATE_SHARES",
    "DIVIDEND",
    "DEPOSIT",
    "WITHDRAW",
    "TRANSFER_INTERNAL",
    "FEE",
)

@Composable
fun QuickRecordSheet(
    viewModel: QuickRecordViewModel,
    privacyMasked: Boolean = false,
    onOpenImportOcr: (initialTab: String) -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val haptic = LocalHapticFeedback.current
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)
    val needsSymbol = state.eventType in setOf("BUY", "SELL", "DIVIDEND", "OPENING_POSITION", "CALIBRATE_SHARES")
    val isCalibrateMode = state.eventType == "CALIBRATE_SHARES"
    val isOpeningMode = state.eventType == "OPENING_POSITION"
    val isOtcFundTrade = state.market.equals("CN_OTC_FUND", ignoreCase = true) && state.eventType in setOf("BUY", "SELL")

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
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(GildstepIcons.CheckCircle, null, tint = colors.statusOk, modifier = Modifier.size(20.dp))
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

        // Quick shortcuts to Offline OCR & Broker CSV (honors OCR vs CSV tab routing!)
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = { onOpenImportOcr("ocr") },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 52.dp)
                        .testTag("btn_quick_record_ocr"),
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Icon(GildstepIcons.DocumentScanner, null, modifier = Modifier.size(18.dp))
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
                    onClick = { onOpenImportOcr("csv") },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 52.dp)
                        .testTag("btn_quick_record_csv"),
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                    border = BorderStroke(1.dp, colors.borderStrong),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                ) {
                    Icon(GildstepIcons.UploadFile, null, modifier = Modifier.size(18.dp))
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

        // 1-Sentence Hybrid Offline + Optional AI NL Bookkeeping Box (ALWAYS opens Confirmation Preview!)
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
                        onClick = { viewModel.previewNaturalLanguageDraft(useAiAssist = false) },
                        enabled = state.nlSentence.isNotBlank() && !state.isParsingAiNl,
                        modifier = Modifier
                            .heightIn(min = 52.dp)
                            .testTag("btn_nl_parse"),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accentSoft,
                            contentColor = colors.accent,
                        ),
                    ) {
                        Icon(GildstepIcons.AutoAwesome, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(stringResource(R.string.action_parse))
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isZh) "所有自然语言草稿均需在确认弹窗核对后才会入账" else "All NL drafts require explicit review in confirmation sheet before save",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(
                        onClick = { viewModel.previewNaturalLanguageDraft(useAiAssist = true) },
                        enabled = state.nlSentence.isNotBlank() && !state.isParsingAiNl,
                        modifier = Modifier.testTag("btn_nl_ai_assist"),
                    ) {
                        Text(
                            text = if (state.isParsingAiNl) "..." else if (isZh) "AI 辅助解析" else "AI Assist",
                            color = colors.accent,
                        )
                    }
                }
            }

            // Mandatory User Confirmation Modal (`nl_quick_entry_draft_v1`, Section B.4 — NEVER blind-commit!)
            state.pendingNlDraftV1?.takeIf { !isAppLocked }?.let { draft ->
                val resolvedAccName = draft.accountHint?.let { hint ->
                    state.accounts.firstOrNull { it.name.contains(hint, ignoreCase = true) }?.name
                } ?: state.accounts.firstOrNull { it.id == state.selectedAccountId }?.name
                    ?: if (isZh) "默认投资账户" else "Default Account"
                val displayAccName = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else resolvedAccName
                val maskedGross = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else (draft.grossAmountStr ?: "--")
                val maskedQty = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else (draft.quantityStr ?: "--")
                val maskedPrice = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else (draft.unitPriceStr ?: "--")
                val maskedFee = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else draft.feeStr

                androidx.compose.material3.AlertDialog(
                    onDismissRequest = { viewModel.dismissNlDraftPreview() },
                    title = {
                        Text(
                            text = if (isZh) {
                                "核对自然语言记账草稿 (${if (draft.source == "ai_assisted") "AI 辅助" else "离线规则"})"
                            } else {
                                "Confirm NL Draft (${if (draft.source == "ai_assisted") "AI-Assisted" else "Offline Parser"})"
                            },
                        )
                    },
                    text = {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("${if (isZh) "交易类型" else "Event"}: ${localizedEventType(draft.eventType, isZh)}")
                            Text("${if (isZh) "目标账户" else "Account"}: $displayAccName")
                            Text("${if (isZh) "日期" else "Date"}: ${draft.eventDate}")
                            if (!draft.symbol.isNullOrBlank()) {
                                Text("${if (isZh) "标的" else "Symbol"}: ${draft.symbol} (${draft.market ?: "--"})")
                            }
                            Text("${if (isZh) "数量 / 单价" else "Qty / Price"}: $maskedQty / $maskedPrice (${draft.currency})")
                            Text("${if (isZh) "金额 / 费用" else "Gross / Fee"}: $maskedGross / $maskedFee ${draft.currency}")
                            if (draft.warnings.isNotEmpty()) {
                                val localizedWarnings = draft.warnings.map { localizedNlDraftMessage(it, isZh) }
                                Text(
                                    text = "${if (isZh) "提示" else "Warnings"}: ${localizedWarnings.joinToString("；")}",
                                    color = colors.statusWarn,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                            if (draft.validationErrors.isNotEmpty()) {
                                val localizedErrors = draft.validationErrors.map { localizedNlDraftMessage(it, isZh) }
                                Text(
                                    text = "${if (isZh) "校验错误（无法直接提交）" else "Validation errors"}: ${localizedErrors.joinToString("；")}",
                                    color = colors.statusDanger,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                        }
                    },
                    confirmButton = {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { viewModel.confirmNlDraft(commitImmediately = false) }) {
                                Text(if (isZh) "填入表单编辑" else "Fill Form")
                            }
                            Button(
                                onClick = { viewModel.confirmNlDraft(commitImmediately = true) },
                                enabled = draft.isValidForConfirm && !state.isSubmitting,
                            ) {
                                Text(if (isZh) "确认入账" else "Confirm & Save")
                            }
                        }
                    },
                    dismissButton = {
                        TextButton(onClick = { viewModel.dismissNlDraftPreview() }) {
                            Text(stringResource(R.string.action_cancel))
                        }
                    },
                )
            }
        }

        // Inline Minimal Account Creator when user skipped onboarding with 0 accounts
        if (state.accounts.isEmpty()) {
            item {
                SectionCard(
                    title = stringResource(R.string.onboard_inline_account_title),
                    subtitle = if (isZh) "不填也可直接记账，系统将自动创建默认投资账户。" else "Optional — saving directly will auto-create a default account for you.",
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
                    val inlineAccountTypes = listOf(
                        AccountType.BROKER,
                        AccountType.FUND_PLATFORM,
                        AccountType.BANK,
                        AccountType.CRYPTO_EXCHANGE,
                    )
                    SegmentedPillBar(
                        items = inlineAccountTypes,
                        selectedItem = if (state.inlineAccountType in inlineAccountTypes) state.inlineAccountType else AccountType.BROKER,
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

        // Structured Confirm-Once Form (B04: focused 4 core fields upfront, advanced options collapsible)
        item {
            SectionCard(title = stringResource(R.string.record_title)) {
                val visibleRecordActionTypes = RECORD_ACTION_TYPES
                SegmentedPillBar(
                    items = visibleRecordActionTypes,
                    selectedItem = if (state.eventType in visibleRecordActionTypes) state.eventType else visibleRecordActionTypes.first(),
                    onSelect = { ev ->
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        viewModel.selectEventType(ev)
                    },
                    labelProvider = { ev ->
                        if (ev == "CALIBRATE_SHARES") {
                            if (isZh) "校准总份额" else "Calibrate"
                        } else {
                            localizedEventType(ev, isZh)
                        }
                    },
                )

                // Mode hint pill for Opening Position & Calibrate Shares (A08)
                if (isOpeningMode || isCalibrateMode) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = if (isCalibrateMode) {
                            if (isZh) "直接输入最新总份额（如红利再投/拆股后），仅调整份额，不扣减现金。" else "Enter your exact current total shares; updates position only with zero cash impact."
                        } else {
                            if (isZh) "登记已有持仓：仅建仓与记录均价成本，不会扣减账户现金。" else "Opening position: records shares and average cost without deducting account cash."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.sageAccent,
                    )
                }

                if (state.accounts.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = when (state.eventType) {
                            "TRANSFER_INTERNAL" -> if (isZh) "转出账户" else "Source Account"
                            else -> stringResource(R.string.field_account)
                        },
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

                // A06: Live Symbol Search Combobox + Fund Discovery
                if (needsSymbol) {
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = state.symbol,
                        onValueChange = { s -> viewModel.onSymbolSearchQueryChanged(s) },
                        label = { Text(if (isZh) "搜索标的（代码 / 名称 / 拼音首字母）" else "Search Symbol (Ticker / Name / Pinyin)") },
                        leadingIcon = { Icon(GildstepIcons.Search, null, tint = colors.inkMuted) },
                        trailingIcon = {
                            if (state.isSearchingOnline) {
                                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.accent)
                            }
                        },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_record_symbol"),
                    )

                    if (state.assetName.isNotBlank() || state.referencePriceHint != null || state.isFetchingReferencePrice) {
                        Spacer(modifier = Modifier.height(6.dp))
                        // Round 6 Batch 3: Clean 3-row vertical stack — ZERO 1-char vertical squeeze, ZERO raw enum leak!
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                // Row 1: Full instrument name (natural wrap up to 2 lines)
                                if (state.assetName.isNotBlank()) {
                                    Text(
                                        text = state.assetName,
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                // Row 2: Code · Localized Market · Currency
                                val mktLabel = io.github.suirinx.gildstep.ui.localizedMarketLabel(state.market, isZh)
                                val curLabel = when {
                                    isZh && state.currency == "CNY" -> "人民币"
                                    isZh && state.currency == "USD" -> "美元"
                                    isZh && state.currency == "HKD" -> "港币"
                                    else -> state.currency
                                }
                                Text(
                                    text = listOfNotNull(
                                        state.symbol.trim().takeIf { it.isNotEmpty() },
                                        mktLabel,
                                        curLabel,
                                    ).joinToString(" · "),
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkSecondary,
                                )
                                // Row 3: Reference NAV / Price + Source & Date (strictly distinct from execution price)
                                if (state.isFetchingReferencePrice && state.referencePriceHint == null) {
                                    Text(
                                        text = if (isZh) "正在获取参考净值/参考价..." else "Fetching reference price...",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                    )
                                } else {
                                    state.referencePriceHint?.let { ref ->
                                        val isFund = state.market.equals("CN_OTC_FUND", ignoreCase = true)
                                        val priceLabel = if (isFund) {
                                            if (isZh) "参考净值" else "Ref NAV"
                                        } else {
                                            if (isZh) "参考价" else "Ref Price"
                                        }
                                        val srcLabel = formatQuoteSourceLabel(state.referencePriceSourceTag, isZh)
                                        val datePart = state.referencePriceDate?.takeIf { it.isNotBlank() }
                                            ?: if (isZh) "日期待确认" else "Date pending"
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = "$priceLabel $ref",
                                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.accent,
                                            )
                                            Text(
                                                text = listOfNotNull(datePart, srcLabel).joinToString(" · "),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Instant local + online autocomplete suggestions
                    if (state.symbolSearchResults.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.accentBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column {
                                state.symbolSearchResults.take(6).forEachIndexed { idx, res ->
                                    if (idx > 0) HorizontalDivider(color = colors.border)
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { viewModel.selectSearchResult(res) }
                                            .padding(horizontal = 12.dp, vertical = 10.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = "${res.displayName(isZh)} (${res.symbol})",
                                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = "${io.github.suirinx.gildstep.ui.localizedMarketLabel(res.market, isZh)} · ${res.currency}" + if (res.isLocalHolding) {
                                                    if (isZh) " · 已持有" else " · Held"
                                                } else "",
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                            )
                                        }
                                        StatusPill(
                                            text = if (res.isOnlineResult) {
                                                if (isZh) "联网" else "Live"
                                            } else {
                                                if (isZh) "本地" else "Fast"
                                            },
                                            color = colors.accent,
                                            backgroundColor = colors.accentSoft,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // Core Quantity & Price fields (Round 3: live prefill + instant Qty × Price auto-calc + 0 placeholders)
                    Spacer(modifier = Modifier.height(8.dp))
                    val zeroAmountPlaceholder = if (state.currency.uppercase() in setOf("JPY", "KRW")) "0" else "0.00"
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = state.quantityText,
                            onValueChange = { q -> viewModel.onQuantityChanged(q) },
                            label = {
                                Text(
                                    if (isCalibrateMode) {
                                        if (isZh) "校准后总份额" else "Calibrated Total Shares"
                                    } else {
                                        stringResource(R.string.field_quantity)
                                    },
                                )
                            },
                            placeholder = { Text("0") },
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
                            onValueChange = { p -> viewModel.onUnitPriceChanged(p) },
                            label = {
                                Text(
                                    if (isOpeningMode) {
                                        if (isZh) "持仓成本均价" else "Avg Cost Price"
                                    } else {
                                        stringResource(R.string.field_unit_price)
                                    },
                                )
                            },
                            placeholder = { Text(zeroAmountPlaceholder) },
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

                // Core Amount field (auto-calculated from Qty × Price when trading; defaults to 0 if blank)
                if (!isCalibrateMode) {
                    val zeroAmountPlaceholder = if (state.currency.uppercase() in setOf("JPY", "KRW")) "0" else "0.00"
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = state.amountText,
                        onValueChange = { a -> viewModel.onAmountChanged(a) },
                        label = { Text(stringResource(R.string.field_amount)) },
                        placeholder = { Text(zeroAmountPlaceholder) },
                        supportingText = {
                            Text(
                                text = if (state.isAutoCalculatedAmount) {
                                    if (isZh) "已按 数量 × 单价 自动计算（未填项默认 0）" else "Auto-calculated (Qty × Price); blank defaults to 0"
                                } else {
                                    if (isZh) "未填默认 0" else "Defaults to 0 if blank"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = if (state.isAutoCalculatedAmount) colors.accent else colors.inkMuted,
                            )
                        },
                        visualTransformation = sensitiveTransformation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_record_amount"),
                    )
                }

                // A08: CN OTC Fund 15:00 Cutoff & Pending Confirmation controls
                if (isOtcFundTrade) {
                    Spacer(modifier = Modifier.height(8.dp))
                    SegmentedPillBar(
                        items = listOf("before_1500", "after_1500"),
                        selectedItem = state.cutoffWindow ?: "before_1500",
                        onSelect = { w -> viewModel.updateField { it.copy(cutoffWindow = w) } },
                        labelProvider = { w ->
                            if (w == "before_1500") {
                                if (isZh) "15:00 前下单（按当日净值）" else "Before 15:00 (Today NAV)"
                            } else {
                                if (isZh) "15:00 后下单（顺延下交易日）" else "After 15:00 (Next Day NAV)"
                            }
                        },
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = if (isZh) "标记为「待确认交易」（等待官方净值确认份额）" else "Mark as Pending Confirmation (Awaiting Official NAV)",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                            modifier = Modifier.weight(1f),
                        )
                        Switch(
                            checked = state.pendingConfirmation,
                            onCheckedChange = { checked -> viewModel.updateField { it.copy(pendingConfirmation = checked) } },
                        )
                    }
                }

                // Core Date field
                Spacer(modifier = Modifier.height(8.dp))
                OutlinedTextField(
                    value = state.businessDate,
                    onValueChange = { d -> viewModel.onBusinessDateChanged(d) },
                    label = { Text(stringResource(R.string.field_date)) },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )

                // B04: Collapsible Advanced Options (Fee / Tax / Currency / Market / Note)
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp)
                        .clickable { viewModel.updateField { it.copy(showAdvancedFields = !it.showAdvancedFields) } },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = if (state.showAdvancedFields) {
                            if (isZh) "收起更多选项（费用 / 税费 / 币种 / 备注）" else "Hide More Options (Fee / Tax / Currency / Note)"
                        } else {
                            if (isZh) "展开更多选项（费用 / 税费 / 币种 / 备注）" else "Show More Options (Fee / Tax / Currency / Note)"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.inkSecondary,
                    )
                    Icon(
                        imageVector = if (state.showAdvancedFields) GildstepIcons.ExpandLess else GildstepIcons.ExpandMore,
                        contentDescription = null,
                        tint = colors.inkSecondary,
                    )
                }

                AnimatedVisibility(visible = state.showAdvancedFields) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (needsSymbol) {
                            OutlinedTextField(
                                value = state.market,
                                onValueChange = { m -> viewModel.updateField { it.copy(market = m) } },
                                label = { Text(stringResource(R.string.field_market)) },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            val zeroFeePlaceholder = if (state.currency.uppercase() in setOf("JPY", "KRW")) "0" else "0.00"
                            OutlinedTextField(
                                value = state.feeText,
                                onValueChange = { f -> viewModel.updateField { it.copy(feeText = f) } },
                                label = { Text(stringResource(R.string.field_fee)) },
                                placeholder = { Text(zeroFeePlaceholder) },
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
                                placeholder = { Text(zeroFeePlaceholder) },
                                visualTransformation = sensitiveTransformation,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.weight(1f),
                            )
                        }
                        SegmentedPillBar(
                            items = GildstepConstants.SUPPORTED_CURRENCIES,
                            selectedItem = state.currency,
                            onSelect = { c -> viewModel.updateField { it.copy(currency = c) } },
                            labelProvider = { it },
                        )
                        OutlinedTextField(
                            value = state.note,
                            onValueChange = { n -> viewModel.updateField { it.copy(note = n) } },
                            label = { Text(stringResource(R.string.field_note)) },
                            visualTransformation = sensitiveTransformation,
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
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
                    onClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        viewModel.submit()
                    },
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

    // Opening Snapshot `as_of_date` Overlap Calibration Preview Dialog
    state.pendingOverlapPreview?.takeIf { !isAppLocked }?.let { preview ->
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

internal fun themeLabel(themeKey: String, isZh: Boolean): String = when (themeKey) {
    "nasdaq100" -> if (isZh) "纳斯达克100" else "Nasdaq 100"
    "sp500" -> if (isZh) "标普500" else "S&P 500"
    "tech" -> if (isZh) "全球科技" else "Global Tech"
    "global" -> if (isZh) "全球宽基" else "Global Equity"
    "dividend" -> if (isZh) "红利低波" else "Dividend"
    "gold" -> if (isZh) "黄金贵金属" else "Gold"
    "china_core" -> if (isZh) "中国核心" else "China Core"
    else -> themeKey
}

private fun formatQuoteSourceLabel(sourceTag: String?, isZh: Boolean): String? = when (sourceTag?.lowercase()) {
    null, "" -> null
    "schwab" -> if (isZh) "嘉信官方" else "Schwab Official"
    "eastmoney", "eastmoney_otc_nav" -> if (isZh) "东方财富" else "EastMoney"
    "yahoo" -> if (isZh) "Yahoo Finance" else "Yahoo Finance"
    "tencent" -> if (isZh) "腾讯行情" else "Tencent"
    "okx" -> if (isZh) "OKX" else "OKX"
    "binance" -> if (isZh) "Binance" else "Binance"
    "coingecko" -> if (isZh) "CoinGecko" else "CoinGecko"
    "cache" -> if (isZh) "本地缓存价" else "Cached Quote"
    else -> if (isZh) "市场行情" else "Public Quote"
}

private fun localizedNlDraftMessage(raw: String, isZh: Boolean): String = when {
    raw == "LOW_CONFIDENCE_REVIEW_FIELDS" -> if (isZh) "解析置信度较低，请仔细核对各项字段" else "Low parsing confidence; please verify all fields"
    raw == "MISSING_SYMBOL" -> if (isZh) "缺少标的代码" else "Missing symbol"
    raw == "MISSING_QUANTITY" -> if (isZh) "缺少成交数量" else "Missing quantity"
    raw == "MISSING_PRICE_OR_AMOUNT" -> if (isZh) "缺少成交单价或总金额" else "Missing unit price or gross amount"
    raw == "MISSING_AMOUNT" -> if (isZh) "缺少金额" else "Missing amount"
    raw.startsWith("INVALID_EVENT_TYPE:") -> if (isZh) "不支持的交易类型" else "Unsupported event type"
    raw.startsWith("INVALID_CURRENCY:") -> if (isZh) "不支持的币种" else "Unsupported currency"
    raw.startsWith("INVALID_DATE:") -> if (isZh) "日期格式无效" else "Invalid date format"
    raw.startsWith("INVALID_QUANTITY:") -> if (isZh) "数量格式无效" else "Invalid quantity format"
    raw.startsWith("INVALID_UNIT_PRICE:") -> if (isZh) "单价格式无效" else "Invalid unit price format"
    raw.startsWith("INVALID_GROSS_AMOUNT:") -> if (isZh) "总金额格式无效" else "Invalid gross amount format"
    raw.startsWith("INVALID_FEE:") -> if (isZh) "手续费格式无效" else "Invalid fee format"
    raw.startsWith("INVALID_TAX:") -> if (isZh) "税费格式无效" else "Invalid tax format"
    else -> if (isZh) "请核对草稿字段后提交" else "Please review draft fields before saving"
}
