// 100% Offline CSV / TSV Clipboard Paste -> Editable NlActionDraftCards Parser (v1.9.5).
// Uses deterministic `buildCsvImportPreview` & `importPresets` with zero cloud or IPC calls.

import { buildCsvImportPreview, IMPORT_PRESETS } from '@shared/engine/csv'
import { fromMinorUnits, fromScaledPrice, fromScaledQty } from '@shared/engine/money'
import type {
  CsvImportPreviewRow,
  CurrencyCode,
  ImportPresetId,
  Market,
  ParsedNlActionDraft
} from '@shared/types/domain'

export interface CopilotCsvPasteParseResult {
  detected: boolean
  presetId: ImportPresetId
  presetName: string
  totalRows: number
  drafts: ParsedNlActionDraft[]
  warnings: string[]
  unmatchedLines: string[]
}

/**
 * Detects multi-line CSV or TSV tabular text (>= 2 non-empty lines with consistent `,` or `\t` delimiters).
 */
export function looksLikeDelimitedCsvText(rawText: string): boolean {
  const trimmed = rawText.trim()
  if (!trimmed) return false
  const lines = trimmed
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length < 2) return false

  const header = lines[0]
  const tabCountHeader = (header.match(/\t/g) ?? []).length
  const commaCountHeader = (header.match(/,/g) ?? []).length

  if (tabCountHeader >= 2) {
    return lines.slice(1).some((line) => (line.match(/\t/g) ?? []).length >= 2)
  }
  if (commaCountHeader >= 2) {
    return lines.slice(1).some((line) => (line.match(/,/g) ?? []).length >= 2)
  }
  return false
}

function inferMarketFromCsvSymbol(symbol: string, currency: CurrencyCode): Market | null {
  const sym = symbol.trim().toUpperCase()
  if (/^\d{6}\.(SH|SZ|BJ)$/.test(sym) || /^\d{6}$/.test(sym)) return 'CN_A'
  if (/^\d{4,5}(\.HK)?$/.test(sym)) return 'HK'
  if (/^[A-Z]{1,5}(\.[A-Z])?$/.test(sym)) return 'US'
  if (currency === 'HKD') return 'HK'
  if (currency === 'USD') return 'US'
  if (currency === 'JPY') return 'JP'
  if (currency === 'KRW') return 'KR'
  if (currency === 'CNY') return 'CN_A'
  return null
}

function csvRowToNlDraft(
  row: CsvImportPreviewRow,
  idx: number,
  options?: { accountId?: string | null; accountName?: string | null }
): ParsedNlActionDraft | null {
  const qty = row.quantityScaled > 0 ? Number(fromScaledQty(row.quantityScaled)) : null
  const unitPrice = row.unitPriceScaled > 0 ? Number(fromScaledPrice(row.unitPriceScaled, 4)) : null
  const amount =
    row.grossAmountMinor > 0 ? Number(fromMinorUnits(row.grossAmountMinor, row.currency)) : null
  const symbol = row.symbol.trim().toUpperCase() || null
  const id = `csv-paste-${row.rowIndex}-${idx + 1}`
  const sourceText = [row.eventDate, row.eventType, symbol, qty, unitPrice, amount, row.currency]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(', ')

  const baseFields = {
    id,
    sourceText,
    confidence: 'high' as const,
    eventDate: row.eventDate,
    currency: row.currency,
    accountId: options?.accountId ?? null,
    accountName: options?.accountName ?? null,
    note: row.note,
    warnings: [] as string[]
  }

  if (row.eventType === 'BUY' || row.eventType === 'SELL') {
    if (!symbol) return null
    return {
      ...baseFields,
      kind: 'record_trade',
      side: row.eventType,
      symbol,
      market: inferMarketFromCsvSymbol(symbol, row.currency),
      quantity: qty,
      unitPrice,
      amount
    }
  }

  if (
    row.eventType === 'OPENING_POSITION' ||
    row.eventType === 'LEGACY_MATCHED' ||
    row.eventType === 'TRANSFER_EXTERNAL'
  ) {
    if (!symbol) return null
    return {
      ...baseFields,
      kind: 'holding_opening',
      symbol,
      market: inferMarketFromCsvSymbol(symbol, row.currency),
      quantity: qty,
      unitPrice,
      amount
    }
  }

  if (row.eventType === 'DEPOSIT' || row.eventType === 'DIVIDEND' || row.eventType === 'INTEREST') {
    if (amount === null || amount <= 0) return null
    return {
      ...baseFields,
      kind: 'cash_deposit',
      symbol,
      amount
    }
  }

  if (row.eventType === 'WITHDRAW' || row.eventType === 'FEE') {
    if (amount === null || amount <= 0) return null
    return {
      ...baseFields,
      kind: 'cash_withdrawal',
      symbol,
      amount
    }
  }

  return null
}

/**
 * Parses pasted CSV/TSV text 100% offline via `buildCsvImportPreview` and converts
 * valid rows into editable `<NlActionDraftCards />` preview drafts.
 */
export function parsePastedCsvToNlDrafts(
  rawText: string,
  options?: {
    defaultAccountId?: string | null
    defaultAccountName?: string | null
    defaultCurrency?: CurrencyCode
    baseCurrency?: CurrencyCode
  }
): CopilotCsvPasteParseResult {
  if (!looksLikeDelimitedCsvText(rawText)) {
    return {
      detected: false,
      presetId: 'generic',
      presetName: IMPORT_PRESETS.generic.name,
      totalRows: 0,
      drafts: [],
      warnings: [],
      unmatchedLines: []
    }
  }

  const defaultCurrency = options?.defaultCurrency ?? 'CNY'
  const baseCurrency = options?.baseCurrency ?? defaultCurrency
  const preview = buildCsvImportPreview({
    rawText,
    sourceOrigin: 'paste',
    targetAccountId: options?.defaultAccountId || 'default',
    defaultCurrency,
    baseCurrency
  })

  const presetId: ImportPresetId = preview.presetId ?? 'generic'
  const drafts: ParsedNlActionDraft[] = []
  const warnings: string[] = [...(preview.presetWarnings ?? [])]
  const unmatchedLines: string[] = []

  for (let i = 0; i < preview.validRows.length; i += 1) {
    const row = preview.validRows[i]
    const converted = csvRowToNlDraft(row, i, {
      accountId: options?.defaultAccountId ?? null,
      accountName: options?.defaultAccountName ?? null
    })
    if (converted) {
      drafts.push(converted)
    } else {
      unmatchedLines.push(`Row #${row.rowIndex + 1}: ${row.eventType} ${row.symbol}`.trim())
    }
  }

  for (const inv of preview.invalidRows) {
    unmatchedLines.push(`Row #${inv.rowIndex + 1}: ${inv.rawRow.join(', ').slice(0, 80)}`)
  }

  return {
    detected: true,
    presetId,
    presetName: IMPORT_PRESETS[presetId].name,
    totalRows: preview.totalRows,
    drafts,
    warnings,
    unmatchedLines
  }
}
