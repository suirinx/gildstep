package io.github.suirinx.gildstep.viewmodel

import android.content.Context
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.importer.BuiltinCsvPresetId
import io.github.suirinx.gildstep.domain.importer.ClipboardParseOutcome
import io.github.suirinx.gildstep.domain.importer.ClipboardPasteParser
import io.github.suirinx.gildstep.domain.importer.CsvImportEngine
import io.github.suirinx.gildstep.domain.importer.CsvImportPreviewResult
import io.github.suirinx.gildstep.domain.importer.OcrCandidateRecord
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class ImportOcrUiState(
    val isProcessingOcr: Boolean = false,
    val ocrRawText: String = "",
    val ocrCandidates: List<OcrCandidateRecord> = emptyList(),
    val selectedPreset: BuiltinCsvPresetId? = null,
    val csvPreview: CsvImportPreviewResult? = null,
    val clipboardText: String = "",
    val importedCount: Int? = null,
    val errorMessage: String? = null,
)

/**
 * Task-scoped ViewModel for bundled zero-GMS offline OCR screenshot recognition,
 * full broker CSV/TSV preset imports, custom mappings, and clipboard paste parsing.
 *
 * CRITICAL SECURITY REDLINE (Review Focus #5 & AI Redline #5):
 * Every active OCR/AI job is registered with `DeviceLockManager.registerSensitiveJob`
 * so locking the device IMMEDIATELY aborts in-flight recognition!
 */
class ImportOcrViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ImportOcrUiState())
    val uiState: StateFlow<ImportOcrUiState> = _uiState.asStateFlow()

    fun recognizeImageUri(context: Context, uri: Uri) {
        val job = viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isProcessingOcr = true, errorMessage = null)
            try {
                val out = container.ocrEngine.recognizeAndParseUri(
                    context = context,
                    imageUri = uri,
                    defaultDateIso = LocalDate.now().toString(),
                )
                _uiState.value = _uiState.value.copy(
                    isProcessingOcr = false,
                    ocrCandidates = out.candidates,
                    errorMessage = if (out.candidates.isEmpty()) "No recognizable trade rows found in image." else null,
                )
            } catch (c: CancellationException) {
                _uiState.value = _uiState.value.copy(isProcessingOcr = false)
                throw c
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isProcessingOcr = false,
                    errorMessage = e.message ?: "Offline OCR failed",
                )
            }
        }
        container.lockManager.registerSensitiveJob("ocr_image_recognition", job)
    }

    fun parseRawOcrOrClipboardText(rawText: String, targetAccountId: String) {
        val job = viewModelScope.launch {
            _uiState.value = _uiState.value.copy(clipboardText = rawText, errorMessage = null)
            val existingFps = runCatching { container.ledgerRepo.listActiveEventFingerprints() }.getOrDefault(emptySet())
            when (
                val outcome = ClipboardPasteParser.parse(
                    rawClipboard = rawText,
                    targetAccountId = targetAccountId,
                    defaultCurrency = container.preferencesRepo.preferences.value.baseCurrency,
                    existingFingerprints = existingFps,
                )
            ) {
                is ClipboardParseOutcome.TabularCsv -> {
                    _uiState.value = _uiState.value.copy(csvPreview = outcome.preview, ocrCandidates = emptyList())
                }
                is ClipboardParseOutcome.OcrCandidates -> {
                    _uiState.value = _uiState.value.copy(ocrCandidates = outcome.output.candidates, csvPreview = null)
                }
                is ClipboardParseOutcome.SingleSentence -> {
                    val d = outcome.draft
                    val candidate = OcrCandidateRecord(
                        rowIndex = 0,
                        businessDate = d.eventDate,
                        eventType = if (d.eventType == "NOTE") "BUY" else d.eventType,
                        symbol = d.symbol,
                        market = d.market,
                        name = d.symbol ?: d.note.take(16),
                        currency = d.currency,
                        quantityText = d.quantity?.toPlainString(),
                        priceText = d.unitPrice?.toPlainString(),
                        amountText = if (d.amountMinor > 0L) d.amountMinor.toString() else null,
                        quantityScaled = d.quantityScaled,
                        unitPriceScaled = d.unitPriceScaled,
                        grossAmountMinor = d.amountMinor.takeIf { it > 0L },
                        confidence = if (d.confidence >= 0.8f) "high" else "medium",
                        rawLine = rawText,
                    )
                    _uiState.value = _uiState.value.copy(ocrCandidates = listOf(candidate), csvPreview = null)
                }
                ClipboardParseOutcome.Empty -> {
                    _uiState.value = _uiState.value.copy(errorMessage = "Nothing to parse")
                }
            }
        }
        container.lockManager.registerSensitiveJob("ocr_text_parse", job)
    }

    fun previewCsvBytes(
        bytes: ByteArray,
        targetAccountId: String,
        forcedPreset: BuiltinCsvPresetId? = null,
    ) {
        viewModelScope.launch {
            val rawText = CsvImportEngine.decodeRawBytes(bytes)
            val existingFps = container.ledgerRepo.listActiveEventFingerprints()
            val fileSha = CsvImportEngine.sha256Hex(rawText.toByteArray(Charsets.UTF_8))
            val dupFile = container.ledgerRepo.hasImportBatchFileSha(fileSha)
            val preview = CsvImportEngine.previewImport(
                rawText = rawText,
                targetAccountId = targetAccountId,
                existingFingerprints = existingFps,
                existingFileHashes = if (dupFile) setOf(fileSha) else emptySet(),
                forcedPresetId = forcedPreset,
                defaultCurrency = container.preferencesRepo.preferences.value.baseCurrency,
            )
            _uiState.value = _uiState.value.copy(
                selectedPreset = forcedPreset ?: preview.detectedPreset.presetId,
                csvPreview = preview,
                importedCount = null,
                errorMessage = null,
            )
        }
    }

    /**
     * Commits all non-duplicate rows from the current [CsvImportPreviewResult] after taking
     * the mandatory `PRE_BATCH_IMPORT` automatic local backup (Spec §6.5).
     */
    fun commitCsvPreviewBatch(targetAccountId: String) {
        val preview = _uiState.value.csvPreview ?: return
        val toImport = preview.rows.filterNot { it.isDuplicate }
        if (toImport.isEmpty()) return

        viewModelScope.launch {
            runCatching {
                // Automatic Backup Trigger #3: Pre-Batch Import
                container.recoveryGuard.createAutomaticLocalBackup(
                    dbHelper = container.ledgerDbHelper,
                    trigger = AutoBackupTrigger.PRE_BATCH_IMPORT,
                )
                var count = 0
                for (item in toImport) {
                    container.ledgerRepo.writeOperationAndProject(
                        CsvImportEngine.toRecordEconomicEventInput(item.row, targetAccountId),
                    )
                    count += 1
                }
                container.ledgerRepo.recordImportBatch(
                    fileSha256 = preview.fileSha256,
                    presetId = preview.usedPresetId,
                    rowCount = preview.rows.size,
                    importedCount = count,
                    skippedDuplicateCount = preview.duplicateCount,
                    rowHashesJson = toImport.joinToString(prefix = "[", postfix = "]") { "\"${it.rowSha256}\"" },
                )
                container.refreshSafeWidgetStatusAsync()
                count
            }.onSuccess { imported ->
                _uiState.value = _uiState.value.copy(
                    importedCount = imported,
                    csvPreview = null,
                    errorMessage = null,
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(errorMessage = err.message)
            }
        }
    }
}
