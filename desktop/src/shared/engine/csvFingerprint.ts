import type { CurrencyCode, LedgerEventType } from '../types/domain'

export function buildContentFingerprint(parts: {
  accountId: string
  eventDate: string
  eventType: LedgerEventType
  symbol: string
  quantityScaled: number
  unitPriceScaled: number
  grossAmountMinor: number
  currency: CurrencyCode
  feeMinor?: number
  taxMinor?: number
}): string {
  return [
    'fp',
    parts.accountId.trim(),
    parts.eventDate,
    parts.eventType,
    parts.symbol.trim().toUpperCase(),
    String(parts.quantityScaled),
    String(parts.unitPriceScaled),
    String(parts.grossAmountMinor),
    parts.currency,
    String(parts.feeMinor ?? 0),
    String(parts.taxMinor ?? 0)
  ].join('|')
}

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

function countUnquotedDelimiters(line: string, delimiter: ',' | '\t'): number {
  let inQuotes = false
  let count = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          i += 1
        } else {
          inQuotes = false
        }
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      count += 1
    }
  }
  return count
}

function detectDelimiter(text: string): ',' | '\t' {
  const sampleLines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 5)

  if (sampleLines.length === 0) return ','

  const firstTabs = countUnquotedDelimiters(sampleLines[0], '\t')
  const firstCommas = countUnquotedDelimiters(sampleLines[0], ',')
  if (firstTabs > 0 && firstTabs >= firstCommas) {
    return '\t'
  }

  let totalTabs = 0
  let totalCommas = 0
  for (const line of sampleLines) {
    totalTabs += countUnquotedDelimiters(line, '\t')
    totalCommas += countUnquotedDelimiters(line, ',')
  }
  if (totalTabs > 0 && totalTabs > totalCommas) {
    return '\t'
  }
  return ','
}

function parseTableWithDelimiter(text: string, delimiter: ',' | '\t'): string[][] {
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
    } else if (ch === delimiter) {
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

  const isBlankRow = (row: ReadonlyArray<string>): boolean =>
    row.every((cell) => cell.trim() === '')

  while (records.length > 0 && isBlankRow(records[0])) {
    records.shift()
  }
  while (records.length > 0 && isBlankRow(records[records.length - 1])) {
    records.pop()
  }

  return records
}

/**
 * Auto-detects TSV (Excel / Google Sheets / web table paste) vs RFC 4180 CSV,
 * strips UTF-8 BOM and leading/trailing empty lines, and returns headers + rows.
 */
export function parseDelimitedTable(rawText: string): {
  headers: string[]
  rows: string[][]
  delimiter: ',' | '\t'
} {
  const text = rawText.replace(/^\uFEFF/, '')
  if (text.trim().length === 0) {
    return { headers: [], rows: [], delimiter: ',' }
  }
  const delimiter = detectDelimiter(text)
  const records = parseTableWithDelimiter(text, delimiter)
  if (records.length === 0) {
    return { headers: [], rows: [], delimiter }
  }
  const [headers, ...rows] = records
  return { headers, rows, delimiter }
}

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
