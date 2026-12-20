package io.github.suirinx.gildstep.ui.screens

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.importer.BuiltinCsvPresetId
import io.github.suirinx.gildstep.domain.importer.CsvSampleTemplates
import io.github.suirinx.gildstep.domain.importer.OcrCandidateRecord
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedCsvPreset
import io.github.suirinx.gildstep.ui.localizedCsvPresetById
import io.github.suirinx.gildstep.ui.localizedEventType
import io.github.suirinx.gildstep.ui.localizedOcrConfidence
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel

private val IMPORT_TABS = listOf("ocr", "csv", "paste")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ImportAndOcrScreen(
    viewModel: ImportOcrViewModel,
    accounts: List<AccountRecord>,
    privacyMasked: Boolean = false,
    initialTab: String = "ocr",
    onBack: () -> Unit,
    onSendCandidateToQuickRecord: (OcrCandidateRecord) -> Unit,
    onBeforeExternalActivity: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val isZh = isChineseLocale()
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)

    var activeTab by rememberSaveable(initialTab) { mutableStateOf(if (initialTab in IMPORT_TABS) initialTab else "ocr") }
    var selectedAccountId by rememberSaveable(accounts.size) {
        mutableStateOf(accounts.firstOrNull()?.id.orEmpty())
    }
    var pasteInput by rememberSaveable { mutableStateOf(state.clipboardText) }

    // Single-screenshot offline OCR
    val imagePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent(),
    ) { uri ->
        if (uri != null) {
            viewModel.recognizeImageUri(context, uri)
        }
    }

    // C05: Multi-screenshot batch OCR & holdings diff reconciliation
    val multiImagePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetMultipleContents(),
    ) { uris ->
        if (uris.isNotEmpty()) {
            viewModel.recognizeMultipleImageUris(context, uris)
        }
    }

    // P0-07: Off-UI-thread CSV file read & parse (ZERO ByteArray in rememberSaveable!)
    val csvPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        viewModel.loadCsvFromUri(
            context = context,
            uri = uri,
            targetAccountId = selectedAccountId,
            forcedPreset = null,
        )
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .testTag("screen_import_ocr"),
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
                            imageVector = GildstepIcons.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(stringResource(R.string.import_title)) },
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
            // Mode Switcher honoring OCR vs CSV vs Paste entry point (A12)
            item {
                SegmentedPillBar(
                    items = IMPORT_TABS,
                    selectedItem = activeTab,
                    onSelect = { activeTab = it },
                    labelProvider = { tab ->
                        when (tab) {
                            "ocr" -> if (isZh) "截图识别" else "Screenshot OCR"
                            "csv" -> if (isZh) "券商账单" else "Broker CSV"
                            else -> if (isZh) "文本粘贴" else "Paste Text"
                        }
                    },
                )
            }

            if (accounts.isNotEmpty()) {
                item {
                    SectionCard(title = stringResource(R.string.field_account)) {
                        SegmentedPillBar(
                            items = accounts,
                            selectedItem = accounts.firstOrNull { it.id == selectedAccountId } ?: accounts.first(),
                            onSelect = {
                                if (selectedAccountId != it.id) viewModel.refreshCsvTarget(it.id)
                                selectedAccountId = it.id
                            },
                            labelProvider = { it.name },
                        )
                    }
                }
            }

            // 1. Zero-GMS Bundled Offline Chinese/English OCR + C05 Multi-Screenshot Diff
            if (activeTab == "ocr") {
                item {
                    SectionCard(
                        title = stringResource(R.string.import_ocr_card_title),
                        subtitle = if (isZh) {
                            "全部在本机离线识别，支持单张确认或批量多图持仓对账（新增/校准/无变化）。"
                        } else {
                            "100% on-device offline recognition: single entry confirm or multi-screenshot holdings diff."
                        },
                    ) {
                        if (state.isProcessingOcr) {
                            LinearProgressIndicator(
                                modifier = Modifier.fillMaxWidth(),
                                color = colors.accent,
                                trackColor = colors.elevated,
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                        }
                        Button(
                            onClick = {
                                onBeforeExternalActivity()
                                imagePicker.launch("image/*")
                            },
                            enabled = !state.isProcessingOcr,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 50.dp)
                                .testTag("btn_pick_ocr_image"),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Icon(GildstepIcons.DocumentScanner, null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(stringResource(R.string.import_pick_image))
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                multiImagePicker.launch("image/*")
                            },
                            enabled = !state.isProcessingOcr,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("btn_pick_multi_ocr"),
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Icon(GildstepIcons.Collections, null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(if (isZh) "多张持仓截图批量识别与对账" else "Batch Multi-Screenshot Holdings Diff")
                        }
                    }
                }
            }

            // 2. Full Broker CSV / TSV Presets (18 Built-In Presets + Sample CSV Template Preview/Copy)
            if (activeTab == "csv") {
                item {
                    var previewTemplatePreset by rememberSaveable { mutableStateOf(BuiltinCsvPresetId.SNOWBALL_X) }
                    var copiedNotice by rememberSaveable { mutableStateOf(false) }

                    SectionCard(
                        title = stringResource(R.string.import_csv_card_title),
                        subtitle = if (isZh) {
                            "支持 18 套预设：雪盈 · 华泰 · 招商 · 中信 · 微信理财通 · 蛋卷基金 · 富途 · 老虎 · 盈透 · 嘉信 · 东方财富 · 同花顺 · 天天 · 支付宝 · OKX · 币安"
                        } else {
                            "18 Presets: Snowball X · Huatai · CMB · CITIC · WeChat LCT · Danjuan · Futu · Tiger · IBKR · Schwab · Eastmoney · 10jqka · Tiantian · Alipay · OKX · Binance"
                        },
                    ) {
                        if (state.isParsingCsv || state.isCommittingBatch) {
                            LinearProgressIndicator(
                                modifier = Modifier.fillMaxWidth(),
                                color = colors.accent,
                                trackColor = colors.elevated,
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                        }
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                csvPicker.launch(arrayOf("text/*", "application/vnd.ms-excel", "*/*"))
                            },
                            enabled = !state.isParsingCsv && !state.isCommittingBatch,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 50.dp)
                                .testTag("btn_pick_csv_file"),
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Icon(GildstepIcons.UploadFile, null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(stringResource(R.string.import_pick_csv))
                        }

                        if (state.hasCachedCsvFile) {
                            Spacer(modifier = Modifier.height(10.dp))
                            SegmentedPillBar(
                                items = BuiltinCsvPresetId.entries,
                                selectedItem = state.selectedPreset ?: BuiltinCsvPresetId.GENERIC,
                                onSelect = { preset ->
                                    viewModel.repreviewCachedCsvWithPreset(
                                        targetAccountId = selectedAccountId,
                                        forcedPreset = preset,
                                    )
                                },
                                labelProvider = { localizedCsvPreset(it, isZh) },
                            )
                        }

                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = if (isZh) "示例 CSV 模板预览与复制（全部 18 套）" else "Sample CSV Templates (All 18 Presets)",
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.inkPrimary,
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        SegmentedPillBar(
                            items = BuiltinCsvPresetId.entries,
                            selectedItem = previewTemplatePreset,
                            onSelect = {
                                previewTemplatePreset = it
                                copiedNotice = false
                            },
                            labelProvider = { localizedCsvPreset(it, isZh) },
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        val sampleText = CsvSampleTemplates.sampleCsvFor(previewTemplatePreset)
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = sampleText,
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                                modifier = Modifier.padding(10.dp),
                            )
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedButton(
                            onClick = {
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                cm?.setPrimaryClip(ClipData.newPlainText("gildstep_sample_csv", sampleText))
                                copiedNotice = true
                            },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            Icon(GildstepIcons.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                if (copiedNotice) {
                                    if (isZh) "已复制示例 CSV 模板" else "Sample CSV Copied"
                                } else {
                                    if (isZh) "复制示例 CSV 模板" else "Copy Sample CSV Template"
                                },
                            )
                        }
                    }
                }
            }

            // 3. Clipboard / Text Paste Parser
            if (activeTab == "paste") {
                item {
                    SectionCard(title = stringResource(R.string.import_paste_card_title)) {
                        OutlinedTextField(
                            value = pasteInput,
                            onValueChange = { pasteInput = it },
                            visualTransformation = sensitiveTransformation,
                            minLines = 3,
                            maxLines = 6,
                            colors = gildstepFieldColors(),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("input_import_paste"),
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = {
                                viewModel.parseRawOcrOrClipboardText(
                                    rawText = pasteInput,
                                    targetAccountId = selectedAccountId.ifBlank { "default" },
                                )
                            },
                            enabled = pasteInput.isNotBlank(),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("btn_parse_paste"),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Text(stringResource(R.string.action_parse))
                        }
                    }
                }
            }

            // Error / Success banners
            state.errorMessage?.let { err ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.statusDangerSoft,
                        border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.5f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        val message = when (err) {
                            "BROKER_IMPORT_CHANNEL_LOCKED" -> stringResource(R.string.broker_import_channel_locked)
                            "BROKER_ACCOUNT_CONFLICT_LOCKED" -> stringResource(R.string.broker_account_conflict_locked)
                            else -> err
                        }
                        Text(message, style = MaterialTheme.typography.bodySmall, color = colors.statusDanger, modifier = Modifier.padding(12.dp))
                    }
                }
            }

            state.importedCount?.let { count ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.statusOkSoft,
                        border = BorderStroke(1.dp, colors.statusOk.copy(alpha = 0.5f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = if (isZh) {
                                "已安全导入 $count 条记录，并自动保存了导入前本地备份。"
                            } else {
                                "Imported $count record(s) into your local ledger with an automatic pre-import backup."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkPrimary,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }

            // C05: Multi-Screenshot Holdings Diff Reconciliation Cards
            if (state.ocrDiffItems.isNotEmpty()) {
                item {
                    val selectedCount = state.ocrDiffItems.count { it.selected && it.diffKind != "UNCHANGED" }
                    SectionCard(
                        title = if (isZh) "多图持仓对账结果（共 ${state.batchImageCount} 张）" else "Holdings Diff (${state.batchImageCount} screenshots)",
                        borderColor = colors.accentBorder,
                    ) {
                        state.ocrDiffItems.forEachIndexed { idx, item ->
                            val (tagText, tagColor, tagBg) = when (item.diffKind) {
                                "NEW" -> Triple(if (isZh) "新增持仓" else "New", colors.statusOk, colors.statusOkSoft)
                                "CALIBRATE" -> Triple(if (isZh) "份额校准" else "Calibrate", colors.accent, colors.accentSoft)
                                else -> Triple(if (isZh) "无变化" else "Unchanged", colors.inkMuted, colors.elevated)
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Checkbox(
                                    checked = item.selected,
                                    enabled = item.diffKind != "UNCHANGED",
                                    onCheckedChange = { viewModel.toggleDiffItemSelected(idx) },
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${item.candidate.name.ifBlank { item.candidate.symbol ?: "" }} (${item.candidate.symbol ?: ""})",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    val qtyStr = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else (item.candidate.quantityText ?: "-")
                                    Text(
                                        text = if (isZh) "识别份额 $qtyStr · ${item.candidate.currency}" else "Detected qty $qtyStr · ${item.candidate.currency}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkSecondary,
                                    )
                                }
                                StatusPill(text = tagText, color = tagColor, backgroundColor = tagBg)
                            }
                        }
                        if (selectedCount > 0) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Button(
                                onClick = { viewModel.applySelectedOcrDiffItems(selectedAccountId) },
                                enabled = !state.isCommittingBatch,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 50.dp)
                                    .testTag("btn_apply_ocr_diff"),
                                shape = RoundedCornerShape(14.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = colors.accent,
                                    contentColor = colors.onAccent,
                                ),
                            ) {
                                Text(if (isZh) "一键应用已选 $selectedCount 项持仓变更" else "Apply $selectedCount Selected Holding Updates")
                            }
                        }
                    }
                }
            }

            // OCR / Clipboard Candidates -> Tap any card to open Confirm-Once Quick Record
            if (state.ocrCandidates.isNotEmpty()) {
                item {
                    Text(
                        text = if (isZh) "已识别记录（点击进入“记一笔”确认）" else "Recognized Entries (Tap to Confirm in Quick Record)",
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.accent,
                    )
                }
                itemsIndexed(state.ocrCandidates, key = { idx, c -> "${c.rowIndex}-${c.symbol}-$idx" }) { _, candidate ->
                    val qtyDisplay = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else (candidate.quantityText ?: "-")
                    val priceDisplay = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else (candidate.priceText ?: "-")
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.borderStrong),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSendCandidateToQuickRecord(candidate) },
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${localizedEventType(candidate.eventType, isZh)} · ${candidate.symbol ?: candidate.name} (${candidate.currency})",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = if (isZh) {
                                        "${candidate.businessDate} · 数量 $qtyDisplay · 单价 $priceDisplay"
                                    } else {
                                        "${candidate.businessDate} · Qty $qtyDisplay · Price $priceDisplay"
                                    },
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkSecondary,
                                )
                            }
                            StatusPill(
                                text = localizedOcrConfidence(candidate.confidence, isZh),
                                color = colors.accent,
                                backgroundColor = colors.accentSoft,
                            )
                        }
                    }
                }
            }

            // CSV Batch Import Preview with 4-Layer Dedup Status (works even with 0 accounts -> auto-creates default!)
            state.csvPreview?.let { preview ->
                item {
                    SectionCard(
                        title = if (isZh) {
                            "导入预览：${localizedCsvPresetById(preview.usedPresetId, true)}"
                        } else {
                            "Preview: ${localizedCsvPresetById(preview.usedPresetId, false)}"
                        },
                        subtitle = if (isZh) {
                            "新增 ${preview.importableCount} 条 · 重复 ${preview.duplicateCount} 条 · 异常 ${preview.rejectedRows.size} 条"
                        } else {
                            "${preview.importableCount} new · ${preview.duplicateCount} duplicate · ${preview.rejectedRows.size} skipped"
                        },
                        borderColor = colors.accentBorder,
                    ) {
                        if (preview.isDuplicateFile) {
                            Text(
                                text = if (isZh) {
                                    "提示：该账单文件此前已导入过，重复记录已自动跳过。"
                                } else {
                                    "Notice: This exact statement file was already imported earlier; duplicate rows are skipped."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.statusWarn,
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                        }
                        preview.rows.take(15).forEach { item ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "${item.row.businessDate} · ${localizedEventType(item.row.eventType, isZh)} · ${item.row.symbol}".trimEnd(' ', '·'),
                                    style = GildstepType.tabularLabel,
                                    color = if (item.isDuplicate) colors.inkMuted else colors.inkPrimary,
                                    modifier = Modifier.weight(1f),
                                )
                                if (item.isDuplicate) {
                                    StatusPill(if (isZh) "重复" else "Duplicate", colors.statusWarn, colors.statusWarnSoft)
                                } else {
                                    Text(item.row.currency, style = GildstepType.tabularLabel, color = colors.accent)
                                }
                            }
                        }
                        if (preview.importableCount > 0) {
                            Spacer(modifier = Modifier.height(12.dp))
                            Button(
                                onClick = { viewModel.commitCsvPreviewBatch(selectedAccountId) },
                                enabled = !state.isCommittingBatch,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 50.dp)
                                    .testTag("btn_commit_csv_batch"),
                                shape = RoundedCornerShape(14.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = colors.accent,
                                    contentColor = colors.onAccent,
                                ),
                            ) {
                                Text(pluralStringResource(R.plurals.import_commit_batch, preview.importableCount, preview.importableCount))
                            }
                        }
                    }
                }
            }
        }
    }
}
