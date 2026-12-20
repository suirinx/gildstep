// Pure Natural Language Quick Entry v1 Preview Contract (`nl_quick_entry_draft_v1`,
// docs/V1_4_CONTRACT.md Section B.4).
// Strict MoneyMath validation — returns preview drafts ONLY, NEVER blind-commits.

import { CURRENCIES, MARKETS, type CurrencyCode, type Market, type ParsedNlActionDraft } from '../types/domain'
import {
  QTY_DECIMALS,
  parseDecimalToScaledBigIntStrict,
  parseStrictMinorUnits,
  parseStrictScaledPrice
} from './money'
import { parseIsoDateToUtcDay } from './returns'

export const NL_QUICK_ENTRY_SCHEMA_VERSION = 'nl_quick_entry_draft_v1' as const

export const NL_QUICK_ENTRY_EVENT_TYPES = [
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'DEPOSIT',
  'WITHDRAW',
  'TRANSFER_INTERNAL'
] as const

export type NlQuickEntryEventType = (typeof NL_QUICK_ENTRY_EVENT_TYPES)[number]

export interface NlQuickEntryDraftV1 {
  schemaVersion: typeof NL_QUICK_ENTRY_SCHEMA_VERSION
  draftId: string
  source: 'rule_parser' | 'ai_assisted'
  eventType: NlQuickEntryEventType
  eventDate: string // YYYY-MM-DD
  symbol: string | null
  market: Market | null
  accountHint: string | null
  currency: CurrencyCode
  quantityStr: string | null
  unitPriceStr: string | null
  grossAmountStr: string | null
  feeStr: string | null
  taxStr: string | null
  note: string | null
  confidence: 'high' | 'medium' | 'low'
  validationErrors: string[]
  warnings: string[]
  /** Always requires explicit user confirmation before any SQLite mutation. */
  requiresConfirmation: true
}

const ALLOWED_EVENT_TYPES = new Set<string>(NL_QUICK_ENTRY_EVENT_TYPES)
const ALLOWED_CURRENCIES = new Set<string>(CURRENCIES)
const ALLOWED_MARKETS = new Set<string>(MARKETS)

function formatCleanNumber(val: number | null | undefined, maxDecimals = 8): string | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null
  return val.toFixed(maxDecimals).replace(/\.?0+$/, '') || '0'
}

/**
 * Validates all numeric & schema constraints on an `NlQuickEntryDraftV1` strictly via `MoneyMath`
 * without ever echoing raw sensitive user digits in error strings (Privacy Canary safe).
 */
export function validateNlQuickEntryDraftV1(
  raw: unknown,
  fallbackDraftId = 'draft-1',
  sourceOverride?: 'rule_parser' | 'ai_assisted'
): NlQuickEntryDraftV1 {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  const validationErrors: string[] = []
  const warnings: string[] = []

  const rawEventType = typeof obj.eventType === 'string' ? obj.eventType.trim().toUpperCase() : ''
  const eventType: NlQuickEntryEventType = ALLOWED_EVENT_TYPES.has(rawEventType)
    ? (rawEventType as NlQuickEntryEventType)
    : 'BUY'
  if (!ALLOWED_EVENT_TYPES.has(rawEventType)) {
    validationErrors.push('UNSUPPORTED_EVENT_TYPE')
  }

  const rawDate = typeof obj.eventDate === 'string' ? obj.eventDate.trim() : ''
  const validDate = parseIsoDateToUtcDay(rawDate) !== null
  if (!validDate) {
    validationErrors.push('INVALID_EVENT_DATE')
  }

  const rawCurrency = typeof obj.currency === 'string' ? obj.currency.trim().toUpperCase() : ''
  const currency: CurrencyCode = ALLOWED_CURRENCIES.has(rawCurrency)
    ? (rawCurrency as CurrencyCode)
    : 'CNY'
  if (!ALLOWED_CURRENCIES.has(rawCurrency)) {
    validationErrors.push('UNSUPPORTED_CURRENCY')
  }

  const rawMarket = typeof obj.market === 'string' ? obj.market.trim().toUpperCase() : ''
  const market: Market | null = ALLOWED_MARKETS.has(rawMarket) ? (rawMarket as Market) : null

  const strOrNull = (v: unknown): string | null => {
    if (v === null || v === undefined) return null
    if (typeof v === 'number' && Number.isFinite(v)) return formatCleanNumber(v)
    if (typeof v === 'string') {
      const t = v.trim()
      return t.length > 0 ? t : null
    }
    return null
  }

  const quantityStr = strOrNull(obj.quantityStr)
  const unitPriceStr = strOrNull(obj.unitPriceStr)
  const grossAmountStr = strOrNull(obj.grossAmountStr)
  const feeStr = strOrNull(obj.feeStr)
  const taxStr = strOrNull(obj.taxStr)

  if (quantityStr !== null) {
    try {
      const qtyScaled = parseDecimalToScaledBigIntStrict(quantityStr, QTY_DECIMALS, 'quantity')
      if (qtyScaled < 0n) validationErrors.push('NEGATIVE_QUANTITY')
    } catch {
      validationErrors.push('INVALID_QUANTITY')
    }
  } else if (eventType === 'BUY' || eventType === 'SELL') {
    warnings.push('MISSING_QUANTITY')
  }

  if (unitPriceStr !== null) {
    try {
      const priceScaled = parseStrictScaledPrice(unitPriceStr)
      if (priceScaled < 0) validationErrors.push('NEGATIVE_PRICE')
    } catch {
      validationErrors.push('INVALID_PRICE')
    }
  }

  if (grossAmountStr !== null) {
    try {
      const minor = parseStrictMinorUnits(grossAmountStr, currency)
      if (minor < 0) validationErrors.push('NEGATIVE_AMOUNT')
    } catch {
      validationErrors.push('INVALID_AMOUNT')
    }
  } else if (
    eventType === 'DEPOSIT' ||
    eventType === 'WITHDRAW' ||
    eventType === 'DIVIDEND' ||
    eventType === 'INTEREST' ||
    eventType === 'FEE' ||
    eventType === 'TRANSFER_INTERNAL'
  ) {
    validationErrors.push('MISSING_AMOUNT')
  }

  if (feeStr !== null) {
    try {
      const feeMinor = parseStrictMinorUnits(feeStr, currency)
      if (feeMinor < 0) validationErrors.push('NEGATIVE_FEE')
    } catch {
      validationErrors.push('INVALID_FEE')
    }
  }

  if (taxStr !== null) {
    try {
      const taxMinor = parseStrictMinorUnits(taxStr, currency)
      if (taxMinor < 0) validationErrors.push('NEGATIVE_TAX')
    } catch {
      validationErrors.push('INVALID_TAX')
    }
  }

  const symbol =
    typeof obj.symbol === 'string' && obj.symbol.trim().length > 0
      ? obj.symbol.trim().toUpperCase().slice(0, 32)
      : null

  if ((eventType === 'BUY' || eventType === 'SELL') && !symbol) {
    validationErrors.push('MISSING_SYMBOL')
  }

  if (Array.isArray(obj.warnings)) {
    for (const w of obj.warnings) {
      if (typeof w === 'string' && w.trim().length > 0 && !warnings.includes(w.trim())) {
        warnings.push(w.trim().slice(0, 160))
      }
    }
  }

  const confidence: 'high' | 'medium' | 'low' =
    validationErrors.length > 0
      ? 'low'
      : obj.confidence === 'high' || obj.confidence === 'medium' || obj.confidence === 'low'
        ? obj.confidence
        : 'medium'

  return {
    schemaVersion: NL_QUICK_ENTRY_SCHEMA_VERSION,
    draftId:
      typeof obj.draftId === 'string' && obj.draftId.trim().length > 0
        ? obj.draftId.trim().slice(0, 64)
        : fallbackDraftId,
    source: sourceOverride ?? (obj.source === 'ai_assisted' ? 'ai_assisted' : 'rule_parser'),
    eventType,
    eventDate: validDate ? rawDate : '',
    symbol,
    market,
    accountHint:
      typeof obj.accountHint === 'string' && obj.accountHint.trim().length > 0
        ? obj.accountHint.trim().slice(0, 80)
        : null,
    currency,
    quantityStr,
    unitPriceStr,
    grossAmountStr,
    feeStr,
    taxStr,
    note:
      typeof obj.note === 'string' && obj.note.trim().length > 0
        ? obj.note.trim().slice(0, 240)
        : null,
    confidence,
    validationErrors,
    warnings,
    requiresConfirmation: true
  }
}

export function convertRuleDraftToNlQuickEntryV1(
  draft: ParsedNlActionDraft,
  defaultDate: string,
  defaultCurrency: CurrencyCode
): NlQuickEntryDraftV1 | null {
  let eventType: NlQuickEntryEventType | null = null
  if (draft.kind === 'record_trade') {
    eventType = draft.side === 'SELL' ? 'SELL' : 'BUY'
  } else if (draft.kind === 'cash_deposit') {
    eventType = 'DEPOSIT'
  } else if (draft.kind === 'cash_withdrawal') {
    eventType = 'WITHDRAW'
  }
  if (!eventType) return null

  const currency = draft.currency ?? defaultCurrency
  const minorDp = currency === 'JPY' || currency === 'KRW' ? 0 : 2
  const grossVal =
    draft.amount ??
    (draft.quantity && draft.unitPrice ? draft.quantity * draft.unitPrice : null)

  return validateNlQuickEntryDraftV1(
    {
      schemaVersion: NL_QUICK_ENTRY_SCHEMA_VERSION,
      draftId: draft.id,
      source: 'rule_parser',
      eventType,
      eventDate: draft.eventDate ?? defaultDate,
      symbol: draft.symbol ?? null,
      market: draft.market ?? null,
      accountHint: draft.accountName ?? draft.accountId ?? null,
      currency,
      quantityStr: formatCleanNumber(draft.quantity, 8),
      unitPriceStr: formatCleanNumber(draft.unitPrice, 6),
      grossAmountStr: formatCleanNumber(grossVal, minorDp),
      feeStr: formatCleanNumber(draft.fee, minorDp),
      taxStr: null,
      note: draft.sourceText ?? null,
      confidence: draft.confidence,
      warnings: []
    },
    draft.id,
    'rule_parser'
  )
}

/**
 * Extracts and strictly validates one or more `nl_quick_entry_draft_v1` JSON objects
 * returned by an AI model response (supports fenced ```json blocks or raw JSON).
 */
export function parseAiNlQuickEntryResponse(
  rawText: string,
  idPrefix = 'ai-draft'
): { drafts: NlQuickEntryDraftV1[]; parseError: string | null } {
  const trimmed = rawText.trim()
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch {
    return { drafts: [], parseError: 'AI_DRAFT_INVALID_JSON' }
  }

  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).drafts)
      ? ((parsed as Record<string, unknown>).drafts as unknown[])
      : [parsed]

  const drafts = items.slice(0, 10).map((item, idx) =>
    validateNlQuickEntryDraftV1(item, `${idPrefix}-${idx + 1}`, 'ai_assisted')
  )
  return { drafts, parseError: null }
}
