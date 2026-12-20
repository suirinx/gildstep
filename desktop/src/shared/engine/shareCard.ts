// Pure Privacy-Safe Share Card whitelist builder & runtime monetary-leakage self-audit.
// STRICT WHITELIST: ZERO monetary amounts, quantities, prices, account names, or free-text memos.

import { tShared, getAppLocale, type AppLocale } from '../i18n/core'
import type { ShareCardWhitelistPayload } from '../types/domain'

export interface ShareCardBuildInput {
  title?: string
  subtitle?: string
  generatedDate: string
  scopeLabel: string
  portfolioReturnPct: number | null
  xirrPct: number | null
  maxDrawdownPct: number | null
  benchmarkName?: string | null
  benchmarkReturnPct?: number | null
  /** Raw NAV or unit values; automatically normalized so the first valid point starts at 1.0000 */
  rawNavPoints: Array<{ date: string; portfolioValue: number; benchmarkValue?: number | null }>
  /** Allocation slices by category/class label and value (converted strictly to weightPct) */
  rawAllocations: Array<{ label: string; valueBaseMinor: number; color: string }>
  customNote?: string | null
}

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(val * factor) / factor
}

function sanitizeOptionalText(text: string | null | undefined, maxLen: number): string | null {
  if (!text) return null
  const trimmed = text.trim()
  if (!trimmed) return null
  return trimmed.slice(0, maxLen)
}

export function buildShareCardWhitelistPayload(
  input: ShareCardBuildInput,
  locale: AppLocale = getAppLocale()
): ShareCardWhitelistPayload {
  const title = sanitizeOptionalText(input.title, 80) ?? tShared(locale, 'backend:shareTitle')
  const subtitle = sanitizeOptionalText(input.subtitle, 120) ?? tShared(locale, 'backend:shareSubtitle')
  const customNote = sanitizeOptionalText(input.customNote, 160)

  const portfolioReturnPct =
    input.portfolioReturnPct != null && Number.isFinite(input.portfolioReturnPct)
      ? roundTo(input.portfolioReturnPct, 2)
      : null
  const xirrPct =
    input.xirrPct != null && Number.isFinite(input.xirrPct)
      ? roundTo(input.xirrPct, 2)
      : null
  const maxDrawdownPct =
    input.maxDrawdownPct != null && Number.isFinite(input.maxDrawdownPct)
      ? roundTo(input.maxDrawdownPct, 2)
      : null

  const benchmarkName = sanitizeOptionalText(input.benchmarkName, 64)
  const benchmarkReturnPct =
    benchmarkName && input.benchmarkReturnPct != null && Number.isFinite(input.benchmarkReturnPct)
      ? roundTo(input.benchmarkReturnPct, 2)
      : null

  const alphaPct =
    portfolioReturnPct != null && benchmarkReturnPct != null
      ? roundTo(portfolioReturnPct - benchmarkReturnPct, 2)
      : null

  // Normalize NAV curve so first positive point is 1.0000 (strictly zero raw monetary values)
  const validNavs = input.rawNavPoints.filter(
    (p) => Number.isFinite(p.portfolioValue) && p.portfolioValue > 0
  )
  const firstPortfolio = validNavs.length > 0 ? validNavs[0].portfolioValue : null
  const firstBenchmark =
    validNavs.find((p) => p.benchmarkValue != null && Number.isFinite(p.benchmarkValue) && p.benchmarkValue > 0)
      ?.benchmarkValue ?? null

  const normalizedNavCurve =
    firstPortfolio != null
      ? validNavs.map((p) => ({
          date: p.date,
          portfolioNav: roundTo(p.portfolioValue / firstPortfolio, 4),
          benchmarkNav:
            firstBenchmark != null &&
            p.benchmarkValue != null &&
            Number.isFinite(p.benchmarkValue) &&
            p.benchmarkValue > 0
              ? roundTo(p.benchmarkValue / firstBenchmark, 4)
              : null
        }))
      : []

  // Convert raw category allocations strictly into percentages (weightPct)
  const positiveSlices = input.rawAllocations.filter(
    (s) => Number.isFinite(s.valueBaseMinor) && s.valueBaseMinor > 0
  )
  const totalAlloc = positiveSlices.reduce((acc, s) => acc + s.valueBaseMinor, 0)
  const allocationSlices =
    totalAlloc > 0
      ? positiveSlices
          .map((s) => ({
            label: s.label.trim().slice(0, 48),
            weightPct: roundTo((s.valueBaseMinor / totalAlloc) * 100, 2),
            color: s.color
          }))
          .sort((a, b) => b.weightPct - a.weightPct)
      : []

  return {
    title,
    subtitle,
    generatedDate: input.generatedDate,
    scopeLabel: input.scopeLabel.trim().slice(0, 64),
    disclaimer: tShared(locale, 'backend:intelDisclaimer'),
    portfolioReturnPct,
    xirrPct,
    maxDrawdownPct,
    benchmarkName,
    benchmarkReturnPct,
    alphaPct,
    normalizedNavCurve,
    allocationSlices,
    customNote
  }
}

const ALLOWED_SHARE_CARD_KEYS = new Set<string>([
  'title',
  'subtitle',
  'generatedDate',
  'scopeLabel',
  'disclaimer',
  'portfolioReturnPct',
  'xirrPct',
  'maxDrawdownPct',
  'benchmarkName',
  'benchmarkReturnPct',
  'alphaPct',
  'normalizedNavCurve',
  'allocationSlices',
  'customNote'
])

const ALLOWED_NAV_POINT_KEYS = new Set<string>(['date', 'portfolioNav', 'benchmarkNav'])
const ALLOWED_ALLOCATION_SLICE_KEYS = new Set<string>(['label', 'weightPct', 'color'])
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SAFE_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|rgb\([0-9.,%\s]+\)|rgba\([0-9.,%\s]+\)|hsl\([0-9.,%\s]+\)|hsla\([0-9.,%\s]+\)|var\(--[a-zA-Z0-9-]+\)|[a-zA-Z]{3,24})$/
const BENCHMARK_INDEX_PATTERN =
  /(?:沪深|中证|上证|深证|标普|纳斯达克|道琼斯|日经|恒生|富时|S&P\s*|CSI\s*|NASDAQ\s*|FTSE\s*|Nikkei\s*|KOSPI\s*|Russell\s*|MSCI\s*)(?:50|100|200|225|300|350|500|800|1000|2000|3000)\b/gi

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      const fullKey = prefix ? `${prefix}.${key}` : key
      throw new Error(`Share card whitelist violation: unexpected key "${fullKey}"`)
    }
  }
}

function assertOptionalFiniteNumber(value: unknown, fieldPath: string): void {
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error(`Share card whitelist violation: invalid value for field "${fieldPath}"`)
  }
}

interface ForbiddenTokenSets {
  /** Exact normalized numeric tokens (minor >= 4 digits, all major decimals >= 0.01, integer majors >= 100) */
  generalTokens: Set<string>
  /** Currency-prefixed exact major integers < 100 (e.g. ¥99, $50) caught only when explicitly marked as money */
  currencyMarkedTokens: Set<string>
}

function buildForbiddenNumericTokens(forbiddenRawNumbers: readonly number[]): ForbiddenTokenSets {
  const generalTokens = new Set<string>()
  const currencyMarkedTokens = new Set<string>()
  for (const rawNum of forbiddenRawNumbers) {
    if (!Number.isFinite(rawNum) || rawNum === 0) continue
    const absVal = Math.abs(rawNum)

    // Minor integer representation (e.g. 12345678, 9999)
    const intStr = Math.round(absVal).toString()
    if (intStr.length >= 4) {
      generalTokens.add(intStr)
    }

    // Major-unit representations (rawNum / 100): ALWAYS catch decimal monetary amounts (e.g. 99.99, 1234.56)
    const major = absVal / 100
    if (major >= 0.01) {
      generalTokens.add(major.toFixed(2))
      if (!Number.isInteger(major)) {
        // Also catch trimmed decimal form (e.g. 1234.50 -> 1234.5, 99.50 -> 99.5)
        generalTokens.add(String(major))
      }
      if (Number.isInteger(major)) {
        if (major >= 100) {
          generalTokens.add(major.toString())
        } else if (major >= 1) {
          currencyMarkedTokens.add(major.toString())
        }
      }
    }
  }
  return { generalTokens, currencyMarkedTokens }
}

function extractAuditableNumericTokens(
  text: string,
  isBenchmarkName = false
): { general: string[]; currencyMarked: string[] } {
  // Capture currency-prefixed (e.g. ¥99, ¥ 99, $12.34, CNY 50) AND currency-suffixed (e.g. 99元, 99 美元, 50 CNY) literals before scrubbing
  const currencyMarked: string[] = []
  const currencyPrefixRe =
    /(?:[¥￥$€£₩]|(?:US\$|HK\$|JP¥|CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW|AUD|CAD|CHF))\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/gi
  let cm: RegExpExecArray | null
  while ((cm = currencyPrefixRe.exec(text)) !== null) {
    currencyMarked.push(cm[1].replace(/,/g, ''))
  }
  const currencySuffixRe =
    /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:元|圆|块|人民币|美元|美金|港币|港元|欧元|日元|英镑|韩元|韩币|CNY|RMB|USD|HKD|EUR|JPY|GBP|SGD|KRW|AUD|CAD|CHF)/gi
  while ((cm = currencySuffixRe.exec(text)) !== null) {
    currencyMarked.push(cm[1].replace(/,/g, ''))
  }

  let scrubbed = text
    // Strip strict ISO / slash calendar dates (YYYY-MM-DD, YYYY/MM/DD, YYYY-MM, YYYY/MM) — NEVER 2-part NNNN.NN!
    .replace(/\b(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?:[-/](?:0?[1-9]|[12]\d|3[01]))?\b/g, ' ')
    // Strip strict 3-part dotted calendar dates (YYYY.MM.DD) — never matches decimals like 1234.56 or 2026.05
    .replace(/\b(?:19|20)\d{2}\.(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])\b/g, ' ')
    // Strip Chinese dates / years (e.g. 2026年, 2026年5月15日)
    .replace(/(?:19|20)\d{2}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号]?)?)?/g, ' ')
    // Strip year-quarter labels (e.g. 2026 Q2)
    .replace(/\b(?:19|20)\d{2}\s*Q[1-4]\b/gi, ' ')
    // Strip explicit percentage literals (not immediately preceded by a currency symbol)
    .replace(/(?<![¥￥$€£₩])(?<!\d)\d{1,3}(?:,\d{3})*(?:\.\d+)?\s*%/g, ' ')

  if (isBenchmarkName) {
    scrubbed = scrubbed.replace(BENCHMARK_INDEX_PATTERN, ' ')
  }

  const matches = scrubbed.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)
  const general = matches ? matches.map((token) => token.replace(/,/g, '')) : []
  return { general, currencyMarked }
}

function auditFreeTextField(
  fieldPath: string,
  value: string,
  forbiddenTokens: ForbiddenTokenSets,
  isBenchmarkName = false
): void {
  if (
    forbiddenTokens.generalTokens.size === 0 &&
    forbiddenTokens.currencyMarkedTokens.size === 0
  ) {
    return
  }
  const { general, currencyMarked } = extractAuditableNumericTokens(value, isBenchmarkName)
  for (const token of general) {
    if (forbiddenTokens.generalTokens.has(token)) {
      throw new Error(
        `Share card privacy audit failed: forbidden monetary figure detected in field "${fieldPath}"`
      )
    }
  }
  for (const token of currencyMarked) {
    if (
      forbiddenTokens.generalTokens.has(token) ||
      forbiddenTokens.currencyMarkedTokens.has(token)
    ) {
      throw new Error(
        `Share card privacy audit failed: forbidden monetary figure detected in field "${fieldPath}"`
      )
    }
  }
}

/**
 * Structured runtime self-audit ensuring a ShareCardWhitelistPayload contains ONLY whitelisted keys
 * (including nested nav curve and allocation slice objects), valid structural field types,
 * and ZERO forbidden raw monetary figures in free-text fields.
 * Never echoes raw monetary figures in thrown errors, and never false-positives on dates,
 * percentages, or normalized NAV ratios.
 */
export function assertShareCardHasNoMonetaryAmounts(
  payload: ShareCardWhitelistPayload,
  forbiddenRawNumbers: number[]
): { ok: true } {
  if (!isPlainRecord(payload)) {
    throw new Error('Share card whitelist violation: payload must be a plain object')
  }

  const raw = payload as unknown as Record<string, unknown>
  assertAllowedKeys(raw, ALLOWED_SHARE_CARD_KEYS, '')

  // Validate structural date & numeric ratio fields (immune to monetary substring false positives)
  if (typeof raw.generatedDate !== 'string' || !ISO_DATE_RE.test(raw.generatedDate)) {
    throw new Error('Share card whitelist violation: invalid value for field "generatedDate"')
  }
  assertOptionalFiniteNumber(raw.portfolioReturnPct, 'portfolioReturnPct')
  assertOptionalFiniteNumber(raw.xirrPct, 'xirrPct')
  assertOptionalFiniteNumber(raw.maxDrawdownPct, 'maxDrawdownPct')
  assertOptionalFiniteNumber(raw.benchmarkReturnPct, 'benchmarkReturnPct')
  assertOptionalFiniteNumber(raw.alphaPct, 'alphaPct')

  // Validate nested normalizedNavCurve whitelist & structural types
  if (!Array.isArray(raw.normalizedNavCurve)) {
    throw new Error('Share card whitelist violation: invalid value for field "normalizedNavCurve"')
  }
  for (let i = 0; i < raw.normalizedNavCurve.length; i += 1) {
    const point = raw.normalizedNavCurve[i]
    const prefix = `normalizedNavCurve[${i}]`
    if (!isPlainRecord(point)) {
      throw new Error(`Share card whitelist violation: invalid value for field "${prefix}"`)
    }
    assertAllowedKeys(point, ALLOWED_NAV_POINT_KEYS, prefix)
    if (typeof point.date !== 'string' || !ISO_DATE_RE.test(point.date)) {
      throw new Error(`Share card whitelist violation: invalid value for field "${prefix}.date"`)
    }
    if (typeof point.portfolioNav !== 'number' || !Number.isFinite(point.portfolioNav) || point.portfolioNav <= 0) {
      throw new Error(
        `Share card whitelist violation: invalid value for field "${prefix}.portfolioNav"`
      )
    }
    if (
      point.benchmarkNav !== null &&
      (typeof point.benchmarkNav !== 'number' ||
        !Number.isFinite(point.benchmarkNav) ||
        point.benchmarkNav <= 0)
    ) {
      throw new Error(
        `Share card whitelist violation: invalid value for field "${prefix}.benchmarkNav"`
      )
    }
  }

  // Validate nested allocationSlices whitelist, structural weight/color, and collect text labels
  if (!Array.isArray(raw.allocationSlices)) {
    throw new Error('Share card whitelist violation: invalid value for field "allocationSlices"')
  }
  const freeTextFields: Array<{ path: string; value: string; isBenchmarkName?: boolean }> = []

  const requiredStrings: Array<keyof Pick<ShareCardWhitelistPayload, 'title' | 'subtitle' | 'scopeLabel' | 'disclaimer'>> = [
    'title',
    'subtitle',
    'scopeLabel',
    'disclaimer'
  ]
  for (const field of requiredStrings) {
    const val = raw[field]
    if (typeof val !== 'string') {
      throw new Error(`Share card whitelist violation: invalid value for field "${field}"`)
    }
    freeTextFields.push({ path: field, value: val })
  }

  if (raw.benchmarkName !== null && raw.benchmarkName !== undefined) {
    if (typeof raw.benchmarkName !== 'string') {
      throw new Error('Share card whitelist violation: invalid value for field "benchmarkName"')
    }
    freeTextFields.push({ path: 'benchmarkName', value: raw.benchmarkName, isBenchmarkName: true })
  }

  if (raw.customNote !== null && raw.customNote !== undefined) {
    if (typeof raw.customNote !== 'string') {
      throw new Error('Share card whitelist violation: invalid value for field "customNote"')
    }
    freeTextFields.push({ path: 'customNote', value: raw.customNote })
  }

  for (let i = 0; i < raw.allocationSlices.length; i += 1) {
    const slice = raw.allocationSlices[i]
    const prefix = `allocationSlices[${i}]`
    if (!isPlainRecord(slice)) {
      throw new Error(`Share card whitelist violation: invalid value for field "${prefix}"`)
    }
    assertAllowedKeys(slice, ALLOWED_ALLOCATION_SLICE_KEYS, prefix)
    if (typeof slice.label !== 'string') {
      throw new Error(`Share card whitelist violation: invalid value for field "${prefix}.label"`)
    }
    if (
      typeof slice.weightPct !== 'number' ||
      !Number.isFinite(slice.weightPct) ||
      slice.weightPct < 0 ||
      slice.weightPct > 100.01
    ) {
      throw new Error(
        `Share card whitelist violation: invalid value for field "${prefix}.weightPct"`
      )
    }
    if (typeof slice.color !== 'string' || !SAFE_COLOR_RE.test(slice.color.trim())) {
      throw new Error(`Share card whitelist violation: invalid value for field "${prefix}.color"`)
    }
    freeTextFields.push({ path: `${prefix}.label`, value: slice.label })
  }

  const forbiddenTokens = buildForbiddenNumericTokens(forbiddenRawNumbers)
  for (const item of freeTextFields) {
    auditFreeTextField(item.path, item.value, forbiddenTokens, item.isBenchmarkName)
  }

  return { ok: true }
}
