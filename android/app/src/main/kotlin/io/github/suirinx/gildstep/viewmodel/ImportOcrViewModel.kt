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
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class OcrDiffItem(
    val candidate: OcrCandidateRecord,
    val diffKind: String, // "NEW" | "CALIBRATE" | "UNCHANGED"
    val existingQtyScaled: Long = 0L,
    val selected: Boolean = true,
)

data class ImportOcrUiState(
    val isProcessingOcr: Boolean = false,
    val isParsingCsv: Boolean = false,
    val isCommittingBatch: Boolean = false,
    val hasCachedCsvFile: Boolean = false,
    val batchImageCount: Int = 0,
    val ocrProgressLabel: String? = null,
    val ocrRawText: String = "",
    val ocrCandidates: List<OcrCandidateRecord> = emptyList(),
    val ocrDiffItems: List<OcrDiffItem> = emptyList(),
    val selectedPreset: BuiltinCsvPresetId? = null,
    val csvPreview: CsvImportPreviewResult? = null,
    val previewAccountId: String? = null,
    val previewLedgerRevision: Long? = null,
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

    private var cachedCsvBytes: ByteArray? = null

    fun recognizeImageUri(context: Context, uri: Uri) {
        recognizeMultipleImageUris(context, listOf(uri))
    }

    /**
     * C05: Multi-screenshot batch offline OCR + holdings diff preview (`NEW` / `CALIBRATE` / `UNCHANGED`).
     * Runs strictly off the UI thread (`Dispatchers.Default`) and cancels immediately on app lock!
     */
    fun recognizeMultipleImageUris(context: Context, uris: List<Uri>) {
        if (uris.isEmpty()) return
        val job = viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isProcessingOcr = true,
                ocrProgressLabel = "0 / ${uris.size}",
                errorMessage = null,
            )
            try {
                val allCandidates = mutableListOf<OcrCandidateRecord>()
                uris.forEachIndexed { idx, uri ->
                    _uiState.value = _uiState.value.copy(ocrProgressLabel = "${idx + 1} / ${uris.size}")
                    val out = withContext(Dispatchers.Default) {
                        container.ocrEngine.recognizeAndParseUri(
                            context = context,
                            imageUri = uri,
                            defaultDateIso = LocalDate.now().toString(),
                        )
                    }
                    allCandidates += out.candidates
                }
                val diffItems = buildOcrHoldingsDiff(allCandidates)
                _uiState.value = _uiState.value.copy(
                    isProcessingOcr = false,
                    batchImageCount = uris.size,
                    ocrProgressLabel = null,
                    ocrCandidates = allCandidates,
                    ocrDiffItems = diffItems,
                    errorMessage = if (allCandidates.isEmpty()) "No recognizable trade or holding rows found in images." else null,
                )
            } catch (c: CancellationException) {
                _uiState.value = _uiState.value.copy(isProcessingOcr = false, ocrProgressLabel = null)
                throw c
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isProcessingOcr = false,
                    ocrProgressLabel = null,
                    errorMessage = e.message ?: "Offline OCR failed",
                )
            }
        }
        container.lockManager.registerSensitiveJob("ocr_image_recognition", job)
    }

    fun toggleDiffItemSelected(index: Int) {
        val list = _uiState.value.ocrDiffItems
        if (index !in list.indices) return
        val updated = list.mapIndexed { i, item -> if (i == index) item.copy(selected = !item.selected) else item }
        _uiState.value = _uiState.value.copy(ocrDiffItems = updated)
    }

    fun applySelectedOcrDiffItems(targetAccountId: String) {
        val selected = _uiState.value.ocrDiffItems.filter { it.selected && it.diffKind != "UNCHANGED" }
        if (selected.isEmpty()) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isProcessingOcr = true, errorMessage = null)
            runCatching {
                val resolvedAccountId = ensureTargetAccountExists(targetAccountId)
                container.recoveryGuard.createAutomaticLocalBackup(
                    dbHelper = container.ledgerDbHelper,
                    trigger = AutoBackupTrigger.PRE_BATCH_IMPORT,
                )
                var applied = 0
                for (item in selected) {
                    val c = item.candidate
                    val sym = c.symbol?.takeIf { it.isNotBlank() } ?: continue
                    val qty = c.quantityScaled ?: continue
                    val price = c.unitPriceScaled ?: 0L
                    val mkt = c.market ?: "CN_A"
                    if (item.diffKind == "CALIBRATE") {
                        container.ledgerRepo.calibrateSharesAtomically(
                            accountId = resolvedAccountId,
                            symbol = sym,
                            market = mkt,
                            assetName = c.name,
                            targetQuantityScaled = qty,
                            unitPriceScaled = price,
                            currency = c.currency,
                            businessDate = c.businessDate,
                            note = "Batch OCR calibration",
                        )
                    } else {
                        val gross = c.grossAmountMinor ?: if (qty > 0L && price > 0L) {
                            MoneyMath.calcGrossMinor(qty, price, c.currency)
                        } else 0L
                        container.ledgerRepo.writeOperationAndProject(
                            io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                                accountId = resolvedAccountId,
                                eventType = "OPENING_POSITION",
                                businessDate = c.businessDate,
                                currency = c.currency,
                                symbol = sym,
                                market = mkt,
                                assetName = c.name,
                                quantityScaled = qty,
                                unitPriceScaled = price,
                                grossAmountMinor = gross,
                                settleCashAutomatically = false,
                                source = "ocr",
                                note = "Batch OCR import",
                            ),
                        )
                    }
                    applied += 1
                }
                container.refreshSafeWidgetStatusSuspending()
                applied
            }.onSuccess { count ->
                _uiState.value = _uiState.value.copy(
                    isProcessingOcr = false,
                    importedCount = count,
                    ocrCandidates = emptyList(),
                    ocrDiffItems = emptyList(),
                    errorMessage = null,
                )
                container.marketQuoteCoordinator.triggerRefreshNow(force = true)
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(
                    isProcessingOcr = false,
                    errorMessage = err.message,
                )
            }
        }
    }

    private suspend fun buildOcrHoldingsDiff(candidates: List<OcrCandidateRecord>): List<OcrDiffItem> =
        withContext(Dispatchers.Default) {
            val assets = runCatching { container.accountRepo.listAssets() }.getOrDefault(emptyList())
            val events = runCatching { container.ledgerRepo.listAllEvents() }.getOrDefault(emptyList())
            val pos = runCatching { container.ledgerRepo.listAllPositionEntries() }.getOrDefault(emptyList())
            val activeEventIds = events.filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
                .map { it.id }.toSet()
            val qtyBySymbol = mutableMapOf<String, Long>()
            val assetById = assets.associateBy { it.id }
            for (pe in pos) {
                if (pe.eventId !in activeEventIds || pe.pendingStatus != "settled") continue
                val sym = assetById[pe.assetId]?.symbol?.uppercase() ?: continue
                qtyBySymbol[sym] = (qtyBySymbol[sym] ?: 0L) + pe.quantityDeltaScaled
            }
            candidates.map { c ->
                val symKey = c.symbol?.trim()?.uppercase().orEmpty()
                val existing = qtyBySymbol[symKey] ?: 0L
                val candQty = c.quantityScaled ?: 0L
                val kind = when {
                    existing <= 0L -> "NEW"
                    candQty > 0L && candQty == existing -> "UNCHANGED"
                    else -> "CALIBRATE"
                }
                OcrDiffItem(
                    candidate = c,
                    diffKind = kind,
                    existingQtyScaled = existing,
                    selected = kind != "UNCHANGED",
                )
            }
        }

    fun parseRawOcrOrClipboardText(rawText: String, targetAccountId: String) {
        val job = viewModelScope.launch {
            _uiState.value = _uiState.value.copy(clipboardText = rawText, errorMessage = null)
            val revAtPreview = container.ledgerRevision.value
            val outcome = withContext(Dispatchers.Default) {
                val existingFps = runCatching { container.ledgerRepo.listActiveEventFingerprints() }.getOrDefault(emptySet())
                ClipboardPasteParser.parse(
                    rawClipboard = rawText,
                    targetAccountId = targetAccountId,
                    defaultCurrency = container.preferencesRepo.preferences.value.baseCurrency,
                    existingFingerprints = existingFps,
                )
            }
            when (outcome) {
                is ClipboardParseOutcome.TabularCsv -> {
                    cachedCsvBytes = null
                    val checked = runCatching { checkCsvTarget(outcome.preview, targetAccountId) }
                    val validPreview = checked.getOrNull()
                    _uiState.value = _uiState.value.copy(
                        csvPreview = validPreview,
                        previewAccountId = if (validPreview != null) targetAccountId.trim().takeIf { it.isNotEmpty() } else null,
                        previewLedgerRevision = if (validPreview != null) revAtPreview else null,
                        errorMessage = checked.exceptionOrNull()?.message,
                        hasCachedCsvFile = false,
                        ocrCandidates = emptyList(),
                        ocrDiffItems = emptyList(),
                    )
                }
                is ClipboardParseOutcome.OcrCandidates -> {
                    val diff = buildOcrHoldingsDiff(outcome.output.candidates)
                    _uiState.value = _uiState.value.copy(
                        ocrCandidates = outcome.output.candidates,
                        ocrDiffItems = diff,
                        csvPreview = null,
                        previewAccountId = null,
                        previewLedgerRevision = null,
                    )
                }
                is ClipboardParseOutcome.SingleSentence -> {
                    val candidate = buildSingleSentenceCandidate(outcome.draft, rawText)
                    _uiState.value = _uiState.value.copy(
                        ocrCandidates = listOf(candidate),
                        ocrDiffItems = emptyList(),
                        csvPreview = null,
                        previewAccountId = null,
                        previewLedgerRevision = null,
                    )
                }
                ClipboardParseOutcome.Empty -> {
                    _uiState.value = _uiState.value.copy(errorMessage = "Nothing to parse")
                }
            }
        }
        container.lockManager.registerSensitiveJob("ocr_text_parse", job)
    }

    /**
     * P0-07: Reads CSV/TSV file strictly on `Dispatchers.IO` (NEVER on Main thread, NEVER stored in `rememberSaveable`).
     */
    fun loadCsvFromUri(
        context: Context,
        uri: Uri,
        targetAccountId: String,
        forcedPreset: BuiltinCsvPresetId? = null,
    ) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isParsingCsv = true,
                csvPreview = null,
                previewAccountId = null,
                previewLedgerRevision = null,
                errorMessage = null,
            )
            val revAtPreview = container.ledgerRevision.value
            runCatching {
                val bytes = withContext(Dispatchers.IO) {
                    context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: error("Unable to read selected file")
                }
                cachedCsvBytes = bytes
                parseCsvBytesInternal(bytes, targetAccountId, forcedPreset)
            }.onSuccess { preview ->
                _uiState.value = _uiState.value.copy(
                    isParsingCsv = false,
                    hasCachedCsvFile = true,
                    selectedPreset = forcedPreset ?: preview.detectedPreset.presetId,
                    csvPreview = preview,
                    previewAccountId = targetAccountId.trim().takeIf { it.isNotEmpty() },
                    previewLedgerRevision = revAtPreview,
                    importedCount = null,
                    errorMessage = null,
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(
                    isParsingCsv = false,
                    previewAccountId = null,
                    previewLedgerRevision = null,
                    errorMessage = err.message ?: "CSV read failed",
                )
            }
        }
    }

    fun repreviewCachedCsvWithPreset(targetAccountId: String, forcedPreset: BuiltinCsvPresetId) =
        reparseCachedCsvWithPreset(targetAccountId, forcedPreset)

    fun reparseCachedCsvWithPreset(targetAccountId: String, forcedPreset: BuiltinCsvPresetId) {
        val bytes = cachedCsvBytes ?: return
        previewCsvBytes(bytes, targetAccountId, forcedPreset)
    }

    fun previewCsvBytes(
        bytes: ByteArray,
        targetAccountId: String,
        forcedPreset: BuiltinCsvPresetId? = null,
    ) {
        cachedCsvBytes = bytes
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                isParsingCsv = true,
                csvPreview = null,
                previewAccountId = null,
                previewLedgerRevision = null,
                errorMessage = null,
            )
            val revAtPreview = container.ledgerRevision.value
            runCatching {
                parseCsvBytesInternal(bytes, targetAccountId, forcedPreset)
            }.onSuccess { preview ->
                _uiState.value = _uiState.value.copy(
                    isParsingCsv = false,
                    hasCachedCsvFile = true,
                    selectedPreset = forcedPreset ?: preview.detectedPreset.presetId,
                    csvPreview = preview,
                    previewAccountId = targetAccountId.trim().takeIf { it.isNotEmpty() },
                    previewLedgerRevision = revAtPreview,
                    importedCount = null,
                    errorMessage = null,
                )
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(
                    isParsingCsv = false,
                    previewAccountId = null,
                    previewLedgerRevision = null,
                    errorMessage = err.message,
                )
            }
        }
    }

    internal suspend fun previewCsvBytesSync(
        bytes: ByteArray,
        targetAccountId: String,
        forcedPreset: BuiltinCsvPresetId? = null,
    ): CsvImportPreviewResult {
        cachedCsvBytes = bytes
        val revAtPreview = container.ledgerRevision.value
        val preview = parseCsvBytesInternal(bytes, targetAccountId, forcedPreset)
        _uiState.value = _uiState.value.copy(
            isParsingCsv = false,
            hasCachedCsvFile = true,
            selectedPreset = forcedPreset ?: preview.detectedPreset.presetId,
            csvPreview = preview,
            previewAccountId = targetAccountId.trim().takeIf { it.isNotEmpty() },
            previewLedgerRevision = revAtPreview,
            importedCount = null,
            errorMessage = null,
        )
        return preview
    }

    private suspend fun parseCsvBytesInternal(
        bytes: ByteArray,
        targetAccountId: String,
        forcedPreset: BuiltinCsvPresetId?,
    ): CsvImportPreviewResult = withContext(Dispatchers.Default) {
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
        checkCsvTarget(preview, targetAccountId)
    }

    private suspend fun checkCsvTarget(preview: CsvImportPreviewResult, accountId: String): CsvImportPreviewResult {
        if (preview.rows.isEmpty()) return preview
        if (accountId.isNotBlank()) {
            val inputs = preview.rows.map { CsvImportEngine.toRecordEconomicEventInput(it.row, accountId) }
            container.ledgerRepo.previewBrokerImport(inputs)
        }
        return preview
    }

    fun refreshCsvTarget(accountId: String) {
        if (_uiState.value.csvPreview == null) return
        val file = cachedCsvBytes
        if (file != null) previewCsvBytes(file, accountId, _uiState.value.selectedPreset)
        else parseRawOcrOrClipboardText(_uiState.value.clipboardText, accountId)
    }

    /**
     * Fail-closed target account resolution:
     * - If the user explicitly selected [targetAccountId] and that account is no longer active/valid,
     *   REJECT submission and prompt re-selection instead of silently booking into a different account!
     * - Auto-select / create a default broker account ONLY when no account was explicitly specified.
     */
    internal suspend fun ensureTargetAccountExists(targetAccountId: String): String {
        val existing = container.accountRepo.listAccounts(includeArchived = false)
        val cleanTarget = targetAccountId.trim()
        if (cleanTarget.isNotEmpty()) {
            if (existing.any { it.id == cleanTarget }) {
                return cleanTarget
            }
            val isZh = container.preferencesRepo.preferences.value.locale == io.github.suirinx.gildstep.model.AppLocale.ZH_CN
            throw IllegalStateException(
                if (isZh) "所选目标账户已失效或被归档，请重新选择有效账户后再导入。"
                else "Selected target account is no longer active. Please re-select a valid account before importing.",
            )
        }
        existing.firstOrNull()?.let { return it.id }
        val prefs = container.preferencesRepo.preferences.value
        val defaultName = if (prefs.locale == io.github.suirinx.gildstep.model.AppLocale.ZH_CN) "默认证券账户" else "Default Broker Account"
        return container.accountRepo.createAccount(
            name = defaultName,
            accountType = AccountType.BROKER,
            defaultCurrency = prefs.baseCurrency,
        ).id
    }

    /**
     * P1 #8 & P1 #9:
     * - Freezes and validates `previewAccountId` (matching `targetAccountId` and still active) +
     *   `previewLedgerRevision` (no ledger mutation since preview); clears stale preview and fails closed on drift!
     * - Commits ALL valid CSV rows + `import_batches` receipt atomically inside ONE single SQLite transaction
     *   with upfront intra-batch broker conflict rejection (`BROKER_BATCH_CONFLICT`) so 0 partial writes occur!
     */
    internal suspend fun commitCsvPreviewBatchSync(targetAccountId: String): Int {
        val state = _uiState.value
        val preview = state.csvPreview ?: error("CSV_PREVIEW_MISSING")
        val toImport = preview.rows.filterNot { it.isDuplicate }
        if (toImport.isEmpty()) return 0

        val isZh = container.preferencesRepo.preferences.value.locale == io.github.suirinx.gildstep.model.AppLocale.ZH_CN
        val cleanTarget = targetAccountId.trim()
        val frozenAccountId = state.previewAccountId?.trim().orEmpty()
        val resolvedAccountId = if (frozenAccountId.isNotEmpty()) {
            if (cleanTarget.isNotEmpty() && cleanTarget != frozenAccountId) {
                _uiState.value = _uiState.value.copy(
                    csvPreview = null,
                    previewAccountId = null,
                    previewLedgerRevision = null,
                )
                throw IllegalStateException(
                    if (isZh) "目标账户已变更，请重新预览 CSV 后再提交导入。"
                    else "Target account changed since CSV preview. Please re-preview before importing.",
                )
            }
            try {
                ensureTargetAccountExists(frozenAccountId)
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(
                    csvPreview = null,
                    previewAccountId = null,
                    previewLedgerRevision = null,
                )
                throw e
            }
        } else {
            ensureTargetAccountExists(cleanTarget)
        }

        val frozenRev = state.previewLedgerRevision
        if (frozenRev != null && frozenRev != container.ledgerRevision.value) {
            _uiState.value = _uiState.value.copy(
                csvPreview = null,
                previewAccountId = null,
                previewLedgerRevision = null,
            )
            throw IllegalStateException(
                if (isZh) "账本在预览后已发生变化，请重新预览 CSV 后再导入。"
                else "Ledger changed since CSV preview. Please re-preview before importing.",
            )
        }

        checkCsvTarget(preview, resolvedAccountId)
        // Automatic Backup Trigger #3: Pre-Batch Import
        container.recoveryGuard.createAutomaticLocalBackup(
            dbHelper = container.ledgerDbHelper,
            trigger = AutoBackupTrigger.PRE_BATCH_IMPORT,
        )
        val batchItems = toImport.map { item ->
            null to CsvImportEngine.toRecordEconomicEventInput(item.row, resolvedAccountId)
        }
        val commitRes = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(
            items = batchItems,
            importBatchReceipt = io.github.suirinx.gildstep.data.repositories.LedgerRepository.ImportBatchReceiptInput(
                fileSha256 = preview.fileSha256,
                presetId = preview.usedPresetId,
                rowCount = preview.rows.size,
                skippedDuplicateCount = preview.duplicateCount,
                rowHashesJson = toImport.joinToString(prefix = "[", postfix = "]") { "\"${it.rowSha256}\"" },
            ),
        )
        container.refreshSafeWidgetStatusSuspending()
        return commitRes.committed.size
    }

    fun commitCsvPreviewBatch(targetAccountId: String) {
        val state = _uiState.value
        if (state.isCommittingBatch || state.isParsingCsv) return
        val preview = state.csvPreview ?: return
        if (preview.rows.none { !it.isDuplicate }) return

        _uiState.value = state.copy(isParsingCsv = true, isCommittingBatch = true, errorMessage = null)
        viewModelScope.launch {
            runCatching {
                commitCsvPreviewBatchSync(targetAccountId)
            }.onSuccess { imported ->
                _uiState.value = _uiState.value.copy(
                    isParsingCsv = false,
                    isCommittingBatch = false,
                    importedCount = imported,
                    csvPreview = null,
                    previewAccountId = null,
                    previewLedgerRevision = null,
                    errorMessage = null,
                )
                container.marketQuoteCoordinator.triggerRefreshNow(force = true)
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(
                    isParsingCsv = false,
                    isCommittingBatch = false,
                    errorMessage = err.message,
                )
            }
        }
    }

    companion object {
        /**
         * A11 (P0-08) Fix: Formats `draft.amountMinor` using `MoneyMath.formatCanonicalMinor`
         * (`10_000L` CNY -> `"100.00"`, NEVER `"10000"`!) so QuickRecord NEVER multiplies by 100×!
         */
        fun buildSingleSentenceCandidate(
            draft: io.github.suirinx.gildstep.domain.ParsedNlDraft,
            rawText: String,
        ): OcrCandidateRecord = OcrCandidateRecord(
            rowIndex = 0,
            businessDate = draft.eventDate,
            eventType = if (draft.eventType == "NOTE") "BUY" else draft.eventType,
            symbol = draft.symbol,
            market = draft.market,
            name = draft.symbol ?: draft.note.take(16),
            currency = draft.currency,
            quantityText = draft.quantity?.stripTrailingZeros()?.toPlainString(),
            priceText = draft.unitPrice?.stripTrailingZeros()?.toPlainString(),
            amountText = if (draft.amountMinor > 0L) {
                MoneyMath.formatCanonicalMinor(draft.amountMinor, draft.currency)
            } else {
                null
            },
            quantityScaled = draft.quantityScaled,
            unitPriceScaled = draft.unitPriceScaled,
            grossAmountMinor = draft.amountMinor.takeIf { it > 0L },
            confidence = if (draft.confidence >= 0.8f) "high" else "medium",
            rawLine = rawText,
        )
    }
}
