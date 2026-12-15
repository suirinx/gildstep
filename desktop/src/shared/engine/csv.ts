// Pure CSV/TSV importer & exporter (Spec V2.2 §3.3, Review Focus #3, & v0.2 Schema v3).
// Supports UTF-8 BOM & GB18030 decoding, TSV paste auto-detection, 7 broker presets,
// deterministic ReDoS-free import rules, strict historical FX resolution (never fabricating 1:1/spot),
// institution+account+txId exact deduplication, fee/tax-aware content fingerprints for missing-ID
// suspected-duplicate flagging (never silent drops), and spreadsheet formula safety.
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n'
import type {
  CsvColumnMapping,
  CsvImportPreviewResult,
  CsvImportPreviewRow,
  CsvInvalidRowItem,
  CsvRowFxStatus,
  CsvRowOverride,
  CurrencyCode,
  ImportPresetId,
  ImportRuleRecord,
  ImportSourceOrigin,
  LedgerEventType
} from '../types/domain'
import {
  IMPORT_PRESETS,
  buildContentFingerprint,
  classifyCurrencyToken,
  detectImportPreset,
  evaluateImportRules,
  normalizeCsvDate,
  normalizeCsvEventType,
  normalizePresetTable,
  parseDelimitedTable,
  suggestGenericColumnMapping
} from './importPresets'
import { FX_SCALE, calcGrossMinor, toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from './money'

export {
  IMPORT_PRESETS,
  buildContentFingerprint,
  detectImportPreset,
  evaluateImportRules,
  normalizeCsvDate,
  normalizeCsvEventType,
  parseDelimitedTable
}

// ---------------------------------------------------------------------------
// 1. Encoding Detection & Decoding (UTF-8 BOM / UTF-8 / GB18030)
// ---------------------------------------------------------------------------

export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'gb18030' } {
  // Explicit UTF-8 BOM (EF BB BF)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const decoder = new TextDecoder('utf-8', { fatal: false })
    const text = decoder.decode(bytes.subarray(3)).replace(/^\uFEFF/, '')
    return { text, encoding: 'utf-8' }
  }

  // Strict UTF-8 probe first
  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { text: utf8Text.replace(/^\uFEFF/, ''), encoding: 'utf-8' }
  } catch {
    // Non-UTF-8 CJK broker exports (GBK / GB2312 / GB18030)
    const gbText = new TextDecoder('gb18030', { fatal: false }).decode(bytes)
    return { text: gbText.replace(/^\uFEFF/, ''), encoding: 'gb18030' }
  }
}

// ---------------------------------------------------------------------------
// 2. RFC 4180 CSV Table Parser
// ---------------------------------------------------------------------------

export function parseCsvTable(rawText: string): { headers: string[]; rows: string[][] } {
  const text = rawText.replace(/^\uFEFF/, '')
  if (text.length === 0) {
    return { headers: [], rows: [] }
  }

  const records: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          currentField += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
      continue
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true
    } else if (ch === ',') {
      currentRow.push(currentField)
      currentField = ''
    } else if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') {
        i += 1
      }
      currentRow.push(currentField)
      records.push(currentRow)
      currentRow = []
      currentField = ''
    } else if (ch === '\n') {
      currentRow.push(currentField)
      records.push(currentRow)
      currentRow = []
      currentField = ''
    } else {
      currentField += ch
    }
  }

  if (inQuotes || currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    records.push(currentRow)
  }

  // Drop trailing completely empty line(s) caused by trailing newline
  while (
    records.length > 0 &&
    records[records.length - 1].length === 1 &&
    records[records.length - 1][0].trim() === ''
  ) {
    records.pop()
  }

  if (records.length === 0) {
    return { headers: [], rows: [] }
  }

  const [headers, ...rows] = records
  return { headers, rows }
}

// ---------------------------------------------------------------------------
// 3. Deduplication Keys, Normalization & Transaction Mapping
// ---------------------------------------------------------------------------

export function buildExternalTxKey(
  institutionCode: string | null | undefined,
  externalAccountRef: string | null | undefined,
  externalTxId: string | null | undefined
): string | null {
  const txId = externalTxId?.trim() ?? ''
  if (txId.length === 0) return null
  const inst = institutionCode?.trim() ?? ''
  const acct = externalAccountRef?.trim() ?? ''
  return `${inst}::${acct}::${txId}`
}

export type CsvRowErrorCode =
  | 'INVALID_DATE'
  | 'UNSUPPORTED_EVENT_TYPE'
  | 'MISSING_SYMBOL'
  | 'UNSUPPORTED_CURRENCY'
  | 'UNSUPPORTED_ASSET'
  | 'UNSUPPORTED_FEE_CURRENCY'
  | 'UNSUPPORTED_INCOMPLETE_ENTRY'
  | 'INVALID_QUANTITY'
  | 'NEGATIVE_QUANTITY'
  | 'INVALID_UNIT_PRICE'
  | 'NEGATIVE_UNIT_PRICE'
  | 'INVALID_GROSS_AMOUNT'
  | 'NEGATIVE_GROSS_AMOUNT'
  | 'INVALID_FEE'
  | 'INVALID_TAX'
  | 'INVALID_FX_RATE'
  | 'PARSE_ERROR'

export const CSV_ROW_ERROR_LABELS: Readonly<Record<CsvRowErrorCode, string>> = {
  get INVALID_DATE() { return tShared(getAppLocale(), 'ledger:csvDate') },
  get UNSUPPORTED_EVENT_TYPE() { return tShared(getAppLocale(), 'ledger:csvEvent') },
  get MISSING_SYMBOL() { return tShared(getAppLocale(), 'ledger:csvSymbol') },
  get UNSUPPORTED_CURRENCY() { return tShared(getAppLocale(), 'ledger:csvCurrency') },
  get UNSUPPORTED_ASSET() { return tShared(getAppLocale(), 'ledger:csvAsset') },
  get UNSUPPORTED_FEE_CURRENCY() { return tShared(getAppLocale(), 'ledger:csvFeeCurrency') },
  get UNSUPPORTED_INCOMPLETE_ENTRY() { return tShared(getAppLocale(), 'ledger:csvIncomplete') },
  get INVALID_QUANTITY() { return tShared(getAppLocale(), 'ledger:csvQuantity') },
  get NEGATIVE_QUANTITY() { return tShared(getAppLocale(), 'ledger:csvNegativeQuantity') },
  get INVALID_UNIT_PRICE() { return tShared(getAppLocale(), 'ledger:csvPrice') },
  get NEGATIVE_UNIT_PRICE() { return tShared(getAppLocale(), 'ledger:csvNegativePrice') },
  get INVALID_GROSS_AMOUNT() { return tShared(getAppLocale(), 'ledger:csvAmount') },
  get NEGATIVE_GROSS_AMOUNT() { return tShared(getAppLocale(), 'ledger:csvNegativeAmount') },
  get INVALID_FEE() { return tShared(getAppLocale(), 'ledger:csvFee') },
  get INVALID_TAX() { return tShared(getAppLocale(), 'ledger:csvTax') },
  get INVALID_FX_RATE() { return tShared(getAppLocale(), 'ledger:csvRate') },
  get PARSE_ERROR() { return tShared(getAppLocale(), 'ledger:csvParse') }
}

class CsvParseRowError extends Error {
  public readonly errorCode: CsvRowErrorCode
  public readonly errorField: string
  public readonly fxStatus?: CsvRowFxStatus
  public readonly unsupportedReason?: string

  constructor(
    errorCode: CsvRowErrorCode,
    errorField: string,
    extra?: { fxStatus?: CsvRowFxStatus; unsupportedReason?: string }
  ) {
    // Invariant: NEVER interpolate raw user cell text or monetary values into error messages
    super(extra?.unsupportedReason ?? CSV_ROW_ERROR_LABELS[errorCode])
    this.name = 'CsvParseRowError'
    this.errorCode = errorCode
    this.errorField = errorField
    this.fxStatus = extra?.fxStatus
    this.unsupportedReason = extra?.unsupportedReason
  }
}

// Event types representing pure cash/repayment/fee/transfer movements that may omit a security symbol (Invariant:& R2 #27).
// CALIBRATION strictly requires a target asset symbol so preview & commit share one executable contract.
const SYMBOL_OPTIONAL_EVENT_TYPES = new Set<LedgerEventType>([
  'DEPOSIT',
  'WITHDRAW',
  'REPAYMENT',
  'FEE',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL'
])

function getCell(row: ReadonlyArray<string>, colIndex: number | null | undefined): string {
  if (colIndex === null || colIndex === undefined || colIndex < 0 || colIndex >= row.length) {
    return ''
  }
  return row[colIndex].trim()
}

function parseNumericFieldOrThrow<T>(
  fn: () => T,
  errorCode: CsvRowErrorCode,
  errorField: string
): T {
  try {
    return fn()
  } catch {
    throw new CsvParseRowError(errorCode, errorField)
  }
}

export type HistoricalFxLookupFn = (
  currency: CurrencyCode,
  eventDate: string
) => { rateMicros: number; rateDate: string; source: string } | null

export interface CsvPreviewOptions {
  historicalFxLookup?: HistoricalFxLookupFn
  baseCurrency?: CurrencyCode
  presetId?: ImportPresetId
  sourceOrigin?: ImportSourceOrigin
  rules?: ReadonlyArray<ImportRuleRecord>
  applyRules?: boolean
  overrides?: ReadonlyMap<number, CsvRowOverride>
  ledgerGeneration?: number
}

export interface BuildCsvImportPreviewInput extends CsvPreviewOptions {
  rawText?: string
  headers?: ReadonlyArray<string>
  rows?: ReadonlyArray<ReadonlyArray<string>>
  encoding?: 'utf-8' | 'gb18030'
  mapping?: Partial<CsvColumnMapping>
  targetAccountId: string
  defaultCurrency?: CurrencyCode
  institutionCode?: string
  externalAccountRef?: string
  existingExternalKeys?: Iterable<string>
  existingFingerprints?: Iterable<string>
}

interface IntermediateRowCandidate {
  row: CsvImportPreviewRow
  explicitCsvFxMicros: number | null
}

function applyPostProcessingPipeline(params: {
  candidates: ReadonlyArray<IntermediateRowCandidate>
  initialInvalidRows: ReadonlyArray<CsvInvalidRowItem>
  existingExternalKeys: Iterable<string>
  existingFingerprints: Iterable<string>
  headers: ReadonlyArray<string>
  sampleRows: ReadonlyArray<ReadonlyArray<string>>
  totalRows: number
  encoding: 'utf-8' | 'gb18030'
  options?: CsvPreviewOptions
  presetWarnings?: string[]
  enforceFxResolution: boolean
}): CsvImportPreviewResult {
  const seenExternalKeys = new Set<string>(params.existingExternalKeys)
  const seenFingerprints = new Set<string>(params.existingFingerprints)

  const validRows: CsvImportPreviewRow[] = []
  const duplicateExactRows: CsvImportPreviewResult['duplicateExactRows'] = []
  const suspectedDuplicateRows: CsvImportPreviewResult['suspectedDuplicateRows'] = []
  const invalidRows: CsvInvalidRowItem[] = [...params.initialInvalidRows]
  const missingFxRowIndices: number[] = []
  let ruleMatchCount = 0

  const rules = params.options?.rules
  const applyRules = params.options?.applyRules !== false && rules !== undefined && rules.length > 0
  const overrides = params.options?.overrides
  const baseCurrency = params.options?.baseCurrency
  const historicalFxLookup = params.options?.historicalFxLookup

  for (const candidate of params.candidates) {
    let row = candidate.row
    const explicitCsvFxMicros = candidate.explicitCsvFxMicros

    // 1. Deterministic ReDoS-free import rules
    if (applyRules && rules) {
      const ruleResult = evaluateImportRules(row, rules)
      row = ruleResult.row
      if (ruleResult.matchedRuleId !== null) {
        ruleMatchCount += 1
      }
    }

    // 2. Explicit user row overrides (highest precedence)
    const override = overrides?.get(row.rowIndex)
    if (override?.skip === true) {
      continue
    }

    let fingerprintDirty = false
    if (override) {
      if (override.eventType != null && override.eventType !== row.eventType) {
        row = { ...row, eventType: override.eventType }
        fingerprintDirty = true
      }
      if (override.accountId != null && override.accountId !== row.accountId) {
        row = { ...row, accountId: override.accountId }
        fingerprintDirty = true
      }
      if (override.repaymentResolution != null) {
        row = { ...row, repaymentResolution: override.repaymentResolution }
      }
      if (override.linkedPaymentId !== undefined) {
        row = { ...row, linkedPaymentId: override.linkedPaymentId }
      }
      if (fingerprintDirty) {
        row = {
          ...row,
          contentFingerprint: buildContentFingerprint({
            accountId: row.accountId,
            eventDate: row.eventDate,
            eventType: row.eventType,
            symbol: row.symbol,
            quantityScaled: row.quantityScaled,
            unitPriceScaled: row.unitPriceScaled,
            grossAmountMinor: row.grossAmountMinor,
            currency: row.currency,
            feeMinor: row.feeMinor,
            taxMinor: row.taxMinor
          })
        }
      }
    }

    // 3. Transaction FX resolution (NEVER fabricate 1:1 or today's spot FX!)
    if (params.enforceFxResolution && baseCurrency !== undefined) {
      if (row.currency === baseCurrency) {
        row = {
          ...row,
          txFxRateMicros: FX_SCALE,
          fxStatus: 'base_currency',
          fxDateUsed: row.eventDate,
          fxSourceUsed: 'identity'
        }
      } else if (
        override?.txFxRateMicros != null &&
        Number.isSafeInteger(override.txFxRateMicros) &&
        override.txFxRateMicros > 0
      ) {
        row = {
          ...row,
          txFxRateMicros: override.txFxRateMicros,
          fxStatus: 'row_explicit',
          fxDateUsed: row.eventDate,
          fxSourceUsed: 'user_override'
        }
      } else if (
        explicitCsvFxMicros != null &&
        Number.isSafeInteger(explicitCsvFxMicros) &&
        explicitCsvFxMicros > 0
      ) {
        row = {
          ...row,
          txFxRateMicros: explicitCsvFxMicros,
          fxStatus: 'row_explicit',
          fxDateUsed: row.eventDate,
          fxSourceUsed: 'csv_column'
        }
      } else {
        const lookedUp = historicalFxLookup?.(row.currency, row.eventDate) ?? null
        if (
          lookedUp &&
          Number.isSafeInteger(lookedUp.rateMicros) &&
          lookedUp.rateMicros > 0
        ) {
          row = {
            ...row,
            txFxRateMicros: lookedUp.rateMicros,
            fxStatus: 'historical_lookup',
            fxDateUsed: lookedUp.rateDate,
            fxSourceUsed: lookedUp.source
          }
        } else {
          row = {
            ...row,
            txFxRateMicros: null,
            fxStatus: 'missing_historical_fx',
            fxDateUsed: null,
            fxSourceUsed: null
          }
        }
      }
    } else if (
      override?.txFxRateMicros != null &&
      Number.isSafeInteger(override.txFxRateMicros) &&
      override.txFxRateMicros > 0
    ) {
      row = {
        ...row,
        txFxRateMicros: override.txFxRateMicros,
        fxStatus: 'row_explicit',
        fxDateUsed: row.eventDate,
        fxSourceUsed: 'user_override'
      }
    } else if (
      explicitCsvFxMicros != null &&
      Number.isSafeInteger(explicitCsvFxMicros) &&
      explicitCsvFxMicros > 0
    ) {
      row = {
        ...row,
        txFxRateMicros: explicitCsvFxMicros,
        fxStatus: 'row_explicit',
        fxDateUsed: row.eventDate,
        fxSourceUsed: 'csv_column'
      }
    }

    // 4. Exact idempotency key & fee/tax-aware content fingerprint deduplication
    if (row.externalKey !== null) {
      if (seenExternalKeys.has(row.externalKey)) {
        duplicateExactRows.push({
          rowIndex: row.rowIndex,
          externalKey: row.externalKey,
          reason: tShared(getAppLocale(), 'ledger:csvDuplicate')
        })
        continue
      }
      seenExternalKeys.add(row.externalKey)
      seenFingerprints.add(row.contentFingerprint)
      validRows.push(row)
      if (row.fxStatus === 'missing_historical_fx') {
        missingFxRowIndices.push(row.rowIndex)
      }
    } else {
      // Missing external ID: flag identical same-day fills as suspected duplicates, NEVER silently drop!
      if (seenFingerprints.has(row.contentFingerprint)) {
        suspectedDuplicateRows.push({
          row,
          reason: tShared(getAppLocale(), 'ledger:csvDuplicateReview')
        })
        if (row.fxStatus === 'missing_historical_fx') {
          missingFxRowIndices.push(row.rowIndex)
        }
        continue
      }
      seenFingerprints.add(row.contentFingerprint)
      validRows.push(row)
      if (row.fxStatus === 'missing_historical_fx') {
        missingFxRowIndices.push(row.rowIndex)
      }
    }
  }

  invalidRows.sort((a, b) => a.rowIndex - b.rowIndex)
  missingFxRowIndices.sort((a, b) => a - b)

  return {
    encoding: params.encoding,
    headers: [...params.headers],
    sampleRows: params.sampleRows.map((r) => [...r]),
    totalRows: params.totalRows,
    validRows,
    duplicateExactRows,
    suspectedDuplicateRows,
    invalidRows,
    ...(params.options?.sourceOrigin !== undefined ? { sourceOrigin: params.options.sourceOrigin } : {}),
    ...(params.options?.presetId !== undefined ? { presetId: params.options.presetId } : {}),
    ...(params.enforceFxResolution || missingFxRowIndices.length > 0 ? { missingFxRowIndices } : {}),
    ...(applyRules ? { ruleMatchCount } : {}),
    ...(params.presetWarnings && params.presetWarnings.length > 0
      ? { presetWarnings: params.presetWarnings }
      : {}),
    ...(params.options?.ledgerGeneration !== undefined
      ? { ledgerGeneration: params.options.ledgerGeneration }
      : {})
  }
}

export function mapCsvTransactions(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  mapping: CsvColumnMapping,
  existingExternalKeys: Iterable<string>,
  existingFingerprints: Iterable<string>,
  headers: string[] = [],
  encoding: 'utf-8' | 'gb18030' = 'utf-8',
  options?: CsvPreviewOptions
): CsvImportPreviewResult {
  const candidates: IntermediateRowCandidate[] = []
  const invalidRows: CsvInvalidRowItem[] = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = rows[rowIndex]

    try {
      const rawDate = getCell(rawRow, mapping.eventDateCol)
      const eventDate = normalizeCsvDate(rawDate)
      if (!eventDate) {
        throw new CsvParseRowError('INVALID_DATE', 'eventDate')
      }

      const rawType = getCell(rawRow, mapping.eventTypeCol)
      const eventType = normalizeCsvEventType(rawType)
      if (!eventType) {
        throw new CsvParseRowError('UNSUPPORTED_EVENT_TYPE', 'eventType')
      }

      const symbol = getCell(rawRow, mapping.symbolCol).toUpperCase()
      if (symbol.length === 0 && !SYMBOL_OPTIONAL_EVENT_TYPES.has(eventType)) {
        throw new CsvParseRowError('MISSING_SYMBOL', 'symbol')
      }

      const rawCurrency = getCell(rawRow, mapping.currencyCol)
      const classifiedCurrency = classifyCurrencyToken(rawCurrency)
      let currency: CurrencyCode
      if (classifiedCurrency.kind === 'empty') {
        currency = mapping.defaultCurrency
      } else if (classifiedCurrency.kind === 'fiat') {
        currency = classifiedCurrency.currency
      } else if (classifiedCurrency.kind === 'stablecoin_or_crypto') {
        throw new CsvParseRowError('UNSUPPORTED_CURRENCY', 'currency', {
          fxStatus: 'unsupported_currency',
          unsupportedReason:
            tShared(getAppLocale(), 'ledger:csvCrypto')
        })
      } else {
        throw new CsvParseRowError('UNSUPPORTED_CURRENCY', 'currency', {
          fxStatus: 'unsupported_currency'
        })
      }

      const rawQty = getCell(rawRow, mapping.quantityCol)
      const parsedQty =
        rawQty.length > 0
          ? parseNumericFieldOrThrow(() => toScaledQty(rawQty), 'INVALID_QUANTITY', 'quantity')
          : 0
      const allowNegSign =
        eventType === 'SELL' || eventType === 'WITHDRAW' || eventType === 'FEE' || eventType === 'REPAYMENT'
      const quantityScaled = allowNegSign && parsedQty < 0 ? Math.abs(parsedQty) : parsedQty
      if (quantityScaled < 0) {
        throw new CsvParseRowError('NEGATIVE_QUANTITY', 'quantity')
      }

      const rawPrice = getCell(rawRow, mapping.unitPriceCol)
      const unitPriceScaled =
        rawPrice.length > 0
          ? parseNumericFieldOrThrow(() => toScaledPrice(rawPrice), 'INVALID_UNIT_PRICE', 'unitPrice')
          : 0
      if (unitPriceScaled < 0) {
        throw new CsvParseRowError('NEGATIVE_UNIT_PRICE', 'unitPrice')
      }

      const rawGross = getCell(rawRow, mapping.grossAmountCol)
      let grossAmountMinor: number
      if (rawGross.length > 0) {
        const parsedGross = parseNumericFieldOrThrow(
          () => toMinorUnits(rawGross, currency),
          'INVALID_GROSS_AMOUNT',
          'grossAmount'
        )
        grossAmountMinor = allowNegSign && parsedGross < 0 ? Math.abs(parsedGross) : parsedGross
        if (grossAmountMinor < 0) {
          throw new CsvParseRowError('NEGATIVE_GROSS_AMOUNT', 'grossAmount')
        }
      } else {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      }

      const rawFee = getCell(rawRow, mapping.feeCol)
      const feeMinor =
        rawFee.length > 0
          ? Math.abs(parseNumericFieldOrThrow(() => toMinorUnits(rawFee, currency), 'INVALID_FEE', 'fee'))
          : 0

      const rawTax = getCell(rawRow, mapping.taxCol)
      const taxMinor =
        rawTax.length > 0
          ? Math.abs(parseNumericFieldOrThrow(() => toMinorUnits(rawTax, currency), 'INVALID_TAX', 'tax'))
          : 0

      const rawFx = getCell(rawRow, mapping.txFxRateCol)
      let explicitCsvFxMicros: number | null = null
      if (rawFx.length > 0) {
        const parsedFx = parseNumericFieldOrThrow(
          () => toFxMicros(rawFx),
          'INVALID_FX_RATE',
          'txFxRateMicros'
        )
        if (parsedFx <= 0) {
          throw new CsvParseRowError('INVALID_FX_RATE', 'txFxRateMicros')
        }
        explicitCsvFxMicros = parsedFx
      }

      const rawTxId = getCell(rawRow, mapping.externalTxIdCol)
      const externalTxId = rawTxId.length > 0 ? rawTxId : null
      const externalKey = buildExternalTxKey(
        mapping.institutionCode,
        mapping.externalAccountRef,
        externalTxId
      )

      const noteRaw = getCell(rawRow, mapping.noteCol)
      const note = noteRaw.length > 0 ? noteRaw : null
      const counterpartyRaw = getCell(rawRow, mapping.counterpartyCol)
      const counterparty = counterpartyRaw.length > 0 ? counterpartyRaw : null

      const contentFingerprint = buildContentFingerprint({
        accountId: mapping.targetAccountId,
        eventDate,
        eventType,
        symbol,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        currency,
        feeMinor,
        taxMinor
      })

      const previewRow: CsvImportPreviewRow = {
        rowIndex,
        eventDate,
        eventType,
        symbol,
        accountId: mapping.targetAccountId,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        feeMinor,
        taxMinor,
        currency,
        institutionCode: mapping.institutionCode.trim() || null,
        externalAccountRef: mapping.externalAccountRef.trim() || null,
        externalTxId,
        externalKey,
        contentFingerprint,
        note,
        ...(options?.sourceOrigin !== undefined ? { sourceOrigin: options.sourceOrigin } : {}),
        ...(options?.presetId !== undefined ? { presetId: options.presetId } : {}),
        ...(counterparty !== null ? { counterparty } : {}),
        ...(rawType.length > 0 ? { rawEventType: rawType } : {})
      }

      candidates.push({ row: previewRow, explicitCsvFxMicros })
    } catch (err) {
      const parsedErr =
        err instanceof CsvParseRowError
          ? err
          : new CsvParseRowError('PARSE_ERROR', 'row')
      invalidRows.push({
        rowIndex,
        rawRow: [...rawRow],
        error: parsedErr.message,
        errorCode: parsedErr.errorCode,
        errorField: parsedErr.errorField,
        ...(parsedErr.fxStatus !== undefined ? { fxStatus: parsedErr.fxStatus } : {}),
        ...(parsedErr.unsupportedReason !== undefined
          ? { unsupportedReason: parsedErr.unsupportedReason }
          : {})
      })
    }
  }

  const enforceFxResolution =
    options?.baseCurrency !== undefined || options?.historicalFxLookup !== undefined

  return applyPostProcessingPipeline({
    candidates,
    initialInvalidRows: invalidRows,
    existingExternalKeys,
    existingFingerprints,
    headers,
    sampleRows: rows.slice(0, 5),
    totalRows: rows.length,
    encoding,
    options: enforceFxResolution
      ? { ...options, baseCurrency: options?.baseCurrency ?? 'CNY' }
      : options,
    enforceFxResolution
  })
}

/**
 * High-level v0.2 preview builder supporting file/paste inputs, auto-detected or explicit
 * broker presets, deterministic ReDoS-free import rules, strict historical FX resolution
 * (flagging `missing_historical_fx` instead of fabricating 1:1/spot), and row-level overrides.
 */
export function buildCsvImportPreview(input: BuildCsvImportPreviewInput): CsvImportPreviewResult {
  let headers: string[]
  let rows: string[][]
  if (input.rawText !== undefined) {
    const parsed = parseDelimitedTable(input.rawText)
    headers = parsed.headers
    rows = parsed.rows
  } else {
    headers = input.headers ? [...input.headers] : []
    rows = input.rows ? input.rows.map((r) => [...r]) : []
  }

  const encoding = input.encoding ?? 'utf-8'
  const sourceOrigin: ImportSourceOrigin = input.sourceOrigin ?? (input.rawText !== undefined ? 'paste' : 'file')
  const baseCurrency: CurrencyCode = input.baseCurrency ?? 'CNY'

  const presetId: ImportPresetId =
    input.presetId ?? detectImportPreset(headers, rows.slice(0, 10)).presetId

  const effectiveOptions: CsvPreviewOptions = {
    historicalFxLookup: input.historicalFxLookup,
    baseCurrency,
    presetId,
    sourceOrigin,
    rules: input.rules,
    applyRules: input.applyRules,
    overrides: input.overrides,
    ledgerGeneration: input.ledgerGeneration
  }

  if (presetId === 'generic') {
    const suggested = suggestGenericColumnMapping(headers, {
      targetAccountId: input.targetAccountId,
      defaultCurrency: input.defaultCurrency ?? 'CNY',
      institutionCode: input.institutionCode ?? 'GENERIC',
      externalAccountRef: input.externalAccountRef ?? input.targetAccountId
    })
    const merged: CsvColumnMapping = {
      eventDateCol: input.mapping?.eventDateCol ?? suggested.eventDateCol ?? -1,
      eventTypeCol: input.mapping?.eventTypeCol ?? suggested.eventTypeCol ?? -1,
      symbolCol: input.mapping?.symbolCol ?? suggested.symbolCol ?? -1,
      quantityCol: input.mapping?.quantityCol ?? suggested.quantityCol ?? -1,
      unitPriceCol: input.mapping?.unitPriceCol ?? suggested.unitPriceCol ?? -1,
      grossAmountCol: input.mapping?.grossAmountCol ?? suggested.grossAmountCol ?? null,
      feeCol: input.mapping?.feeCol ?? suggested.feeCol ?? null,
      taxCol: input.mapping?.taxCol ?? suggested.taxCol ?? null,
      currencyCol: input.mapping?.currencyCol ?? suggested.currencyCol ?? null,
      externalTxIdCol: input.mapping?.externalTxIdCol ?? suggested.externalTxIdCol ?? null,
      noteCol: input.mapping?.noteCol ?? suggested.noteCol ?? null,
      txFxRateCol: input.mapping?.txFxRateCol ?? suggested.txFxRateCol ?? null,
      counterpartyCol: input.mapping?.counterpartyCol ?? suggested.counterpartyCol ?? null,
      institutionCode:
        input.institutionCode ?? input.mapping?.institutionCode ?? suggested.institutionCode ?? 'GENERIC',
      externalAccountRef:
        input.externalAccountRef ??
        input.mapping?.externalAccountRef ??
        suggested.externalAccountRef ??
        input.targetAccountId,
      targetAccountId: input.targetAccountId,
      defaultCurrency:
        input.defaultCurrency ?? input.mapping?.defaultCurrency ?? suggested.defaultCurrency ?? 'CNY'
    }

    return mapCsvTransactions(
      rows,
      merged,
      input.existingExternalKeys ?? [],
      input.existingFingerprints ?? [],
      headers,
      encoding,
      effectiveOptions
    )
  }

  const normalized = normalizePresetTable(presetId, headers, rows, {
    targetAccountId: input.targetAccountId,
    defaultCurrency: input.defaultCurrency ?? IMPORT_PRESETS[presetId].defaultCurrency,
    institutionCode: input.institutionCode ?? IMPORT_PRESETS[presetId].defaultInstitutionCode,
    externalAccountRef: input.externalAccountRef ?? input.targetAccountId
  })

  const candidates: IntermediateRowCandidate[] = normalized.normalizedRows.map((nr) => {
    const externalKey = buildExternalTxKey(
      nr.institutionCode,
      nr.externalAccountRef,
      nr.externalTxId
    )
    const contentFingerprint = buildContentFingerprint({
      accountId: input.targetAccountId,
      eventDate: nr.eventDate,
      eventType: nr.eventType,
      symbol: nr.symbol,
      quantityScaled: nr.quantityScaled,
      unitPriceScaled: nr.unitPriceScaled,
      grossAmountMinor: nr.grossAmountMinor,
      currency: nr.currency,
      feeMinor: nr.feeMinor,
      taxMinor: nr.taxMinor
    })

    const previewRow: CsvImportPreviewRow = {
      rowIndex: nr.rowIndex,
      eventDate: nr.eventDate,
      eventType: nr.eventType,
      symbol: nr.symbol,
      accountId: input.targetAccountId,
      quantityScaled: nr.quantityScaled,
      unitPriceScaled: nr.unitPriceScaled,
      grossAmountMinor: nr.grossAmountMinor,
      feeMinor: nr.feeMinor,
      taxMinor: nr.taxMinor,
      currency: nr.currency,
      institutionCode: nr.institutionCode || null,
      externalAccountRef: nr.externalAccountRef || null,
      externalTxId: nr.externalTxId,
      externalKey,
      contentFingerprint,
      note: nr.note,
      sourceOrigin,
      presetId,
      counterparty: nr.counterparty,
      rawEventType: nr.rawEventType
    }

    return {
      row: previewRow,
      explicitCsvFxMicros: nr.explicitTxFxRateMicros
    }
  })

  const initialInvalidRows: CsvInvalidRowItem[] = normalized.rejectedRows.map((rej) => ({
    rowIndex: rej.rowIndex,
    rawRow: rej.rawRow,
    error: rej.error,
    errorCode: rej.errorCode,
    errorField: rej.errorField,
    ...(rej.fxStatus !== undefined ? { fxStatus: rej.fxStatus } : {}),
    ...(rej.unsupportedReason !== undefined ? { unsupportedReason: rej.unsupportedReason } : {})
  }))

  return applyPostProcessingPipeline({
    candidates,
    initialInvalidRows,
    existingExternalKeys: input.existingExternalKeys ?? [],
    existingFingerprints: input.existingFingerprints ?? [],
    headers,
    sampleRows: rows.slice(0, 5),
    totalRows: normalized.normalizedRows.length + normalized.rejectedRows.length,
    encoding,
    options: effectiveOptions,
    presetWarnings: normalized.warnings,
    enforceFxResolution: true
  })
}

// ---------------------------------------------------------------------------
// 4. Formula-Safe CSV Export (Review Focus #3)
// ---------------------------------------------------------------------------

// Plain negative numbers (e.g., -123.45, -0.00000001, -1000, -1,234.56) are safe numeric literals.
const SAFE_NEGATIVE_NUMBER_RE = /^-(?:\d+(?:,\d{3})*|\d+)(?:\.\d+)?$/

/**
 * Neutralizes spreadsheet formula injection (=, +, @, control prefixes, and non-numeric - formulas)
 * by prepending a single quote `'`, while preserving valid negative numbers such as `-123.45`.
 */
export function sanitizeCsvCellForFormula(
  value: string | number | boolean | null | undefined
): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '0' : String(value)
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }

  const str = String(value)
  if (str.length === 0) return ''

  const first = str[0]
  if (first === '=' || first === '+' || first === '@' || first === '\t' || first === '\r' || first === '\n') {
    return `'${str}`
  }

  if (first === '-') {
    return SAFE_NEGATIVE_NUMBER_RE.test(str) ? str : `'${str}`
  }

  // Also neutralize leading-space obfuscated formulas like " =HYPERLINK(...)"
  const trimmedStart = str.trimStart()
  if (trimmedStart.length > 0 && trimmedStart.length < str.length) {
    const lead = trimmedStart[0]
    if (lead === '=' || lead === '+' || lead === '@') {
      return `'${str}`
    }
    if (lead === '-' && !SAFE_NEGATIVE_NUMBER_RE.test(trimmedStart)) {
      return `'${str}`
    }
  }

  return str
}

function escapeCsvField(cell: string): string {
  if (cell.includes(',') || cell.includes('"') || cell.includes('\n') || cell.includes('\r')) {
    return `"${cell.replace(/"/g, '""')}"`
  }
  return cell
}

export function exportRowsToSafeCsv(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
  options?: { includeUtf8Bom?: boolean }
): string {
  const lines: string[] = []
  lines.push(headers.map((h) => escapeCsvField(sanitizeCsvCellForFormula(h))).join(','))
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvField(sanitizeCsvCellForFormula(cell))).join(','))
  }
  const csvBody = lines.join('\r\n')
  return options?.includeUtf8Bom ? `\uFEFF${csvBody}` : csvBody
}
