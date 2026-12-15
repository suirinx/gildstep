package io.github.suirinx.gildstep.domain.importer

import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import java.nio.charset.Charset
import java.security.MessageDigest

data class CsvPreviewRowWithDedup(
    val row: NormalizedCsvRow,
    val rowSha256: String,
    val contentFingerprint: String,
    val isDuplicate: Boolean,
    val duplicateReason: String?,
)

data class CsvImportPreviewResult(
    val fileSha256: String,
    val isDuplicateFile: Boolean,
    val detectedPreset: PresetDetectionResult,
    val usedPresetId: String,
    val delimiter: Char,
    val rows: List<CsvPreviewRowWithDedup>,
    val rejectedRows: List<RejectedCsvRow>,
    val warnings: List<String>,
) {
    val importableCount: Int get() = rows.count { !it.isDuplicate }
    val duplicateCount: Int get() = rows.count { it.isDuplicate }
}

/**
 * Full offline CSV/TSV import engine with UTF-8 / GB18030 decoding, 12 broker presets + custom
 * `csv_import_presets` mapping, and 4-layer duplicate detection (file SHA-256, broker order ID,
 * canonical row SHA-256 / content fingerprint, and same-batch duplicate detection).
 */
object CsvImportEngine {

    fun decodeRawBytes(bytes: ByteArray): String {
        // Detect UTF-8 BOM or valid UTF-8, otherwise fall back cleanly to GB18030 for CN brokers
        if (bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) {
            return String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        }
        val utf8Text = String(bytes, Charsets.UTF_8)
        return if (utf8Text.contains('\uFFFD')) {
            runCatching { String(bytes, Charset.forName("GB18030")) }.getOrElse { utf8Text }
        } else {
            utf8Text
        }
    }

    fun previewImport(
        rawText: String,
        targetAccountId: String,
        existingFingerprints: Set<String> = emptySet(),
        existingFileHashes: Set<String> = emptySet(),
        existingBrokerOrderIds: Set<String> = emptySet(),
        forcedPresetId: BuiltinCsvPresetId? = null,
        customMapping: CustomCsvColumnMapping? = null,
        customPresetName: String? = null,
        defaultCurrency: String? = null,
    ): CsvImportPreviewResult {
        val fileSha256 = sha256Hex(rawText.toByteArray(Charsets.UTF_8))
        val isDuplicateFile = fileSha256 in existingFileHashes

        val table = CsvImportPresets.parseDelimitedTable(rawText)
        val detected = CsvImportPresets.detectPreset(table.headers, table.rows.take(10))

        val normalized = if (customMapping != null) {
            CsvImportPresets.normalizeCustomMapping(
                presetName = customPresetName ?: "custom",
                headers = table.headers,
                rows = table.rows,
                mapping = customMapping,
            )
        } else {
            val chosen = forcedPresetId ?: detected.presetId
            CsvImportPresets.normalizeTable(
                presetId = chosen,
                headers = table.headers,
                rows = table.rows,
                defaultCurrency = defaultCurrency,
            )
        }

        val seenInBatchFingerprints = hashSetOf<String>()
        val seenInBatchRowHashes = hashSetOf<String>()
        val previewRows = normalized.normalizedRows.map { row ->
            val fp = LedgerRepository.buildContentFingerprint(
                accountId = targetAccountId,
                businessDate = row.businessDate,
                eventType = row.eventType,
                symbol = row.symbol,
                quantityScaled = row.quantityScaled,
                unitPriceScaled = row.unitPriceScaled,
                grossAmountMinor = row.grossAmountMinor,
                currency = row.currency,
                feeMinor = row.feeMinor,
                taxMinor = row.taxMinor,
            )
            val rowSha = sha256Hex(row.rawRow.joinToString("\u001F").toByteArray(Charsets.UTF_8))
            val dupReason = when {
                row.externalTxId != null && row.externalTxId in existingBrokerOrderIds -> "BROKER_ORDER_ID_EXISTS"
                fp in existingFingerprints -> "FINGERPRINT_ALREADY_COMMITTED"
                !seenInBatchRowHashes.add(rowSha) -> "DUPLICATE_ROW_IN_FILE"
                !seenInBatchFingerprints.add(fp) -> "DUPLICATE_FINGERPRINT_IN_FILE"
                else -> null
            }
            CsvPreviewRowWithDedup(
                row = row,
                rowSha256 = rowSha,
                contentFingerprint = fp,
                isDuplicate = dupReason != null,
                duplicateReason = dupReason,
            )
        }

        return CsvImportPreviewResult(
            fileSha256 = fileSha256,
            isDuplicateFile = isDuplicateFile,
            detectedPreset = detected,
            usedPresetId = normalized.presetId,
            delimiter = table.delimiter,
            rows = previewRows,
            rejectedRows = normalized.rejectedRows,
            warnings = normalized.warnings,
        )
    }

    fun toRecordEconomicEventInput(
        row: NormalizedCsvRow,
        targetAccountId: String,
    ): RecordEconomicEventInput = RecordEconomicEventInput(
        accountId = targetAccountId,
        eventType = row.eventType,
        businessDate = row.businessDate,
        currency = row.currency,
        symbol = row.symbol.takeIf { it.isNotBlank() },
        market = row.market,
        quantityScaled = row.quantityScaled,
        unitPriceScaled = row.unitPriceScaled,
        grossAmountMinor = row.grossAmountMinor,
        feeMinor = row.feeMinor,
        taxMinor = row.taxMinor,
        txFxRateMicros = row.explicitTxFxRateMicros ?: 1_000_000L,
        source = "csv",
        institutionCode = row.institutionCode,
        externalAccountRef = targetAccountId,
        brokerOrderId = row.externalTxId,
        note = row.note,
    )

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
