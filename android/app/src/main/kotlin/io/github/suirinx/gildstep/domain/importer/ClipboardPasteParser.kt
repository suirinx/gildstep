package io.github.suirinx.gildstep.domain.importer

import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.ParsedNlDraft
import java.time.LocalDate

sealed interface ClipboardParseOutcome {
    data class TabularCsv(val preview: CsvImportPreviewResult) : ClipboardParseOutcome
    data class OcrCandidates(val output: OcrBrokerParseOutput) : ClipboardParseOutcome
    data class SingleSentence(val draft: ParsedNlDraft) : ClipboardParseOutcome
    data object Empty : ClipboardParseOutcome
}

/**
 * Unified offline clipboard paste parser supporting:
 * 1. Multi-column CSV / TSV tables (Excel, Sheets, Broker export copy-paste)
 * 2. Broker trade slip / holdings text blocks (via [OcrBrokerParser])
 * 3. Single-sentence bilingual natural-language bookkeeping (via [NlBookkeepingParser])
 *
 * Every path funnels directly into the unified Quick Record confirmation form.
 */
object ClipboardPasteParser {

    fun parse(
        rawClipboard: String,
        targetAccountId: String,
        defaultCurrency: String = "CNY",
        today: LocalDate = LocalDate.now(),
        existingFingerprints: Set<String> = emptySet(),
    ): ClipboardParseOutcome {
        val text = rawClipboard.trim()
        if (text.isEmpty()) return ClipboardParseOutcome.Empty

        val lines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        if (lines.size >= 2) {
            val firstLine = lines.first()
            val hasTableDelimiters = firstLine.count { it == '\t' } >= 2 || firstLine.count { it == ',' } >= 2
            if (hasTableDelimiters) {
                val preview = CsvImportEngine.previewImport(
                    rawText = text,
                    targetAccountId = targetAccountId,
                    existingFingerprints = existingFingerprints,
                    defaultCurrency = defaultCurrency,
                )
                if (preview.rows.isNotEmpty() || preview.rejectedRows.isNotEmpty()) {
                    return ClipboardParseOutcome.TabularCsv(preview)
                }
            }

            // Multi-line broker holdings/execution text
            val ocrOut = OcrBrokerParser.parseOcrText(text, today.toString())
            if (ocrOut.candidates.isNotEmpty()) {
                return ClipboardParseOutcome.OcrCandidates(ocrOut)
            }
        }

        // Single sentence natural language fallback
        val draft = NlBookkeepingParser.parse(text, today = today, defaultCurrency = defaultCurrency)
        return ClipboardParseOutcome.SingleSentence(draft)
    }
}
