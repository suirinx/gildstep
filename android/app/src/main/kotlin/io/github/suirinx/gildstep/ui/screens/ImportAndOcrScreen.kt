package io.github.suirinx.gildstep.ui.screens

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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.importer.BuiltinCsvPresetId
import io.github.suirinx.gildstep.domain.importer.OcrCandidateRecord
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ImportAndOcrScreen(
    viewModel: ImportOcrViewModel,
    accounts: List<AccountRecord>,
    onBack: () -> Unit,
    onSendCandidateToQuickRecord: (OcrCandidateRecord) -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current

    var selectedAccountId by rememberSaveable(accounts.size) {
        mutableStateOf(accounts.firstOrNull()?.id.orEmpty())
    }
    var pasteInput by rememberSaveable { mutableStateOf(state.clipboardText) }
    var lastCsvBytes by rememberSaveable { mutableStateOf<ByteArray?>(null) }

    val imagePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent(),
    ) { uri ->
        if (uri != null) {
            viewModel.recognizeImageUri(context, uri)
        }
    }

    val csvPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return@rememberLauncherForActivityResult
        lastCsvBytes = bytes
        viewModel.previewCsvBytes(
            bytes = bytes,
            targetAccountId = selectedAccountId.ifBlank { "default" },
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
                            imageVector = Icons.Rounded.ArrowBack,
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
            if (accounts.isNotEmpty()) {
                item {
                    SectionCard(title = stringResource(R.string.field_account)) {
                        SegmentedPillBar(
                            items = accounts,
                            selectedItem = accounts.firstOrNull { it.id == selectedAccountId } ?: accounts.first(),
                            onSelect = { selectedAccountId = it.id },
                            labelProvider = { it.name },
                        )
                    }
                }
            }

            // 1. Zero-GMS Bundled Offline Chinese/English OCR
            item {
                SectionCard(
                    title = stringResource(R.string.import_ocr_card_title),
                    subtitle = "100% on-device recognition. Results open in Quick Record for Confirm-Once review.",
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
                        onClick = { imagePicker.launch("image/*") },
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
                        Icon(Icons.Rounded.DocumentScanner, null)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(stringResource(R.string.import_pick_image))
                    }
                }
            }

            // 2. Full Broker CSV / TSV Presets
            item {
                SectionCard(
                    title = stringResource(R.string.import_csv_card_title),
                    subtitle = "Futu · Tiger · IBKR · Charles Schwab · Eastmoney · Tonghuashun · CN Broker (GB18030) · Tiantian · Alipay · OKX · Binance",
                ) {
                    OutlinedButton(
                        onClick = { csvPicker.launch(arrayOf("text/*", "application/vnd.ms-excel", "*/*")) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 50.dp)
                            .testTag("btn_pick_csv_file"),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(Icons.Rounded.UploadFile, null)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(stringResource(R.string.import_pick_csv))
                    }

                    if (lastCsvBytes != null) {
                        Spacer(modifier = Modifier.height(10.dp))
                        SegmentedPillBar(
                            items = BuiltinCsvPresetId.entries,
                            selectedItem = state.selectedPreset ?: BuiltinCsvPresetId.GENERIC,
                            onSelect = { preset ->
                                lastCsvBytes?.let { bytes ->
                                    viewModel.previewCsvBytes(
                                        bytes = bytes,
                                        targetAccountId = selectedAccountId.ifBlank { "default" },
                                        forcedPreset = preset,
                                    )
                                }
                            },
                            labelProvider = { it.id },
                        )
                    }
                }
            }

            // 3. Clipboard / Text Paste Parser
            item {
                SectionCard(title = stringResource(R.string.import_paste_card_title)) {
                    OutlinedTextField(
                        value = pasteInput,
                        onValueChange = { pasteInput = it },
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

            // Error / Success banners
            state.errorMessage?.let { err ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.statusDangerSoft,
                        border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.5f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(err, style = MaterialTheme.typography.bodySmall, color = colors.statusDanger, modifier = Modifier.padding(12.dp))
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
                            text = "Imported $count record(s) into local SQLite WAL with automatic pre-import backup.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkPrimary,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }

            // OCR / Clipboard Candidates -> Tap any card to open Confirm-Once Quick Record
            if (state.ocrCandidates.isNotEmpty()) {
                item {
                    Text(
                        text = "Recognized Candidates (Tap to Confirm in Quick Record)",
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.accent,
                    )
                }
                items(state.ocrCandidates, key = { "${it.rowIndex}-${it.symbol}-${it.rawLine}" }) { candidate ->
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
                                    text = "${candidate.eventType} · ${candidate.symbol ?: candidate.name} (${candidate.currency})",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = "${candidate.businessDate} · Qty ${candidate.quantityText ?: "-"} · Price ${candidate.priceText ?: "-"}",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkSecondary,
                                )
                            }
                            StatusPill(
                                text = candidate.confidence,
                                color = colors.accent,
                                backgroundColor = colors.accentSoft,
                            )
                        }
                    }
                }
            }

            // CSV Batch Import Preview with 4-Layer Dedup Status
            state.csvPreview?.let { preview ->
                item {
                    SectionCard(
                        title = "Preview: ${preview.usedPresetId}",
                        subtitle = "${preview.importableCount} new · ${preview.duplicateCount} duplicates · ${preview.rejectedRows.size} rejected",
                        borderColor = colors.accentBorder,
                    ) {
                        if (preview.isDuplicateFile) {
                            Text(
                                text = "Warning: This exact file hash was already imported earlier.",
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
                                    text = "${item.row.businessDate} ${item.row.eventType} ${item.row.symbol ?: ""}",
                                    style = GildstepType.tabularLabel,
                                    color = if (item.isDuplicate) colors.inkMuted else colors.inkPrimary,
                                    modifier = Modifier.weight(1f),
                                )
                                if (item.isDuplicate) {
                                    StatusPill("DUP", colors.statusWarn, colors.statusWarnSoft)
                                } else {
                                    Text(item.row.currency, style = GildstepType.tabularLabel, color = colors.accent)
                                }
                            }
                        }
                        if (preview.importableCount > 0 && selectedAccountId.isNotBlank()) {
                            Spacer(modifier = Modifier.height(12.dp))
                            Button(
                                onClick = { viewModel.commitCsvPreviewBatch(selectedAccountId) },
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
                                Text(stringResource(R.string.import_commit_batch, preview.importableCount))
                            }
                        }
                    }
                }
            }
        }
    }
}
