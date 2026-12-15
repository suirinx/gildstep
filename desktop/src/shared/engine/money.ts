import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import enLedger from '../i18n/locales/en/ledger.json'
import zhLedger from '../i18n/locales/zh-CN/ledger.json'
import type { CurrencyCode } from '../types/domain'

// Fixed-scale integer constants (Spec §3.2)
export const QTY_SCALE = 100_000_000 // 1e8 (1 satoshi = 1)
export const QTY_DECIMALS = 8
export const PRICE_SCALE = 1_000_000 // 1e6
export const PRICE_DECIMALS = 6
export const FX_SCALE = 1_000_000 // 1e6
export const FX_DECIMALS = 6
export const BPS_SCALE = 10_000 // 100.00% = 10,000 bps

export const QTY_SCALE_BIGINT = 100_000_000n
export const PRICE_SCALE_BIGINT = 1_000_000n
export const FX_SCALE_BIGINT = 1_000_000n
export const BPS_SCALE_BIGINT = 10_000n

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)

export const OVERSELL_ERROR = 'OVERSELL_ERROR' as const

export type MoneyMathErrorCode =
  | typeof OVERSELL_ERROR
  | 'INVALID_DECIMAL'
  | 'NEGATIVE_NOT_ALLOWED'
  | 'PRECISION_EXCEEDED'
  | 'SAFE_INTEGER_OVERFLOW'
  | 'DIVISION_BY_ZERO'
  | 'INVALID_CURRENCY'
  | 'INVALID_INTEGER'
  | 'INVALID_FX_RATE'

export class MoneyMathError extends Error {
  public readonly code: MoneyMathErrorCode
  public readonly fieldName?: string

  constructor(code: MoneyMathErrorCode, message: string, fieldName?: string) {
    super(`[${code}] ${message}`)
    this.name = 'MoneyMathError'
    this.code = code
    this.fieldName = fieldName
  }
}

/**
 * Maps MoneyMathError codes to fixed localized user copy with ZERO raw user digits
 * so Privacy Blur forms can never leak typed numbers through validation messages (Hardening:).
 */
export function formatMoneyErrorLocalized(
  code: MoneyMathErrorCode | string,
  fieldLabel?: string,
  locale: AppLocale = getAppLocale()
): string {
  // The i18n formatters depend on money.ts. Use the resource directly to avoid a cycle.
  const messages = locale === 'en' ? enLedger : zhLedger
  const prefix = fieldLabel ? `${fieldLabel}${locale === 'en' ? ': ' : '：'}` : ''
  switch (code) {
    case 'INVALID_DECIMAL':
      return prefix + messages.moneyDecimal
    case 'NEGATIVE_NOT_ALLOWED':
      return prefix + messages.moneyNegative
    case 'PRECISION_EXCEEDED':
      return prefix + messages.moneyPrecision
    case 'SAFE_INTEGER_OVERFLOW':
      return prefix + messages.moneyOverflow
    case 'INVALID_FX_RATE':
      return prefix + messages.moneyRate
    case OVERSELL_ERROR:
      return prefix + messages.moneyOversell
    case 'DIVISION_BY_ZERO':
      return prefix + messages.moneyDenominator
    case 'INVALID_CURRENCY':
      return prefix + messages.moneyCurrency
    case 'INVALID_INTEGER':
      return prefix + messages.moneyInteger
    default:
      return prefix + messages.moneyInvalid
  }
}

const CURRENCY_MINOR_DECIMALS: Record<CurrencyCode, number> = {
  CNY: 2,
  USD: 2,
  HKD: 2,
  EUR: 2,
  JPY: 0,
  GBP: 2,
  SGD: 2,
  KRW: 0
}

const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  CNY: '¥',
  USD: '$',
  HKD: 'HK$',
  EUR: '€',
  JPY: 'JP¥',
  GBP: '£',
  SGD: 'S$',
  KRW: '₩'
}

export function currencyMinorDecimals(currency: CurrencyCode): number {
  const decimals = CURRENCY_MINOR_DECIMALS[currency]
  if (decimals === undefined) {
    throw new MoneyMathError('INVALID_CURRENCY', `Unsupported currency: ${String(currency)}`)
  }
  return decimals
}

export function currencyMinorFactor(currency: CurrencyCode): number {
  return currencyMinorDecimals(currency) === 0 ? 1 : 100
}

export function currencySymbol(currency: CurrencyCode): string {
  return CURRENCY_SYMBOLS[currency] ?? currency
}

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyMathError('INVALID_INTEGER', `${label} must be a safe integer`, label)
  }
}

export function toSafeNumber(value: bigint, context = 'value'): number {
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    throw new MoneyMathError(
      'SAFE_INTEGER_OVERFLOW',
      `${context} exceeds JS safe integer bounds`,
      context
    )
  }
  return Number(value)
}

function pow10BigInt(exp: number): bigint {
  return 10n ** BigInt(exp)
}

/**
 * Exact BigInt multiply-and-divide with Banker's rounding (Round Half to Even).
 * Never uses IEEE-754 floating-point intermediates.
 */
export function mulDivHalfEven(a: bigint, b: bigint, denom: bigint): bigint {
  if (denom === 0n) {
    throw new MoneyMathError('DIVISION_BY_ZERO', 'Denominator cannot be zero in mulDivHalfEven')
  }

  let product = a * b
  let d = denom
  if (d < 0n) {
    product = -product
    d = -d
  }

  const isNegative = product < 0n
  const absProd = isNegative ? -product : product

  let quotient = absProd / d
  const remainder = absProd % d
  const twiceRemainder = remainder * 2n

  if (twiceRemainder > d) {
    quotient += 1n
  } else if (twiceRemainder === d) {
    // Exact half tie -> round to even
    if (quotient % 2n === 1n) {
      quotient += 1n
    }
  }

  if (quotient === 0n) return 0n
  return isNegative ? -quotient : quotient
}

/**
 * Normalizes a numeric or string decimal input (including scientific notation like "1e-8")
 * into an exact scaled BigInt with Half-Even rounding when fractional precision exceeds `decimals`.
 */
export function parseDecimalToScaledBigInt(input: string | number, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new MoneyMathError('INVALID_INTEGER', 'Decimal precision must be between 0 and 18')
  }

  let raw: string
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new MoneyMathError('INVALID_DECIMAL', 'Non-finite numeric input')
    }
    raw = Object.is(input, -0) ? '0' : String(input)
  } else if (typeof input === 'string') {
    raw = input.trim().replace(/,/g, '')
  } else {
    throw new MoneyMathError('INVALID_DECIMAL', 'Expected string or number decimal input')
  }

  if (raw.length === 0) {
    throw new MoneyMathError('INVALID_DECIMAL', 'Empty decimal string')
  }

  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(raw)
  if (!match) {
    throw new MoneyMathError('INVALID_DECIMAL', 'Invalid decimal representation')
  }

  const sign = match[1] === '-' ? -1n : 1n
  const intPart = match[2] ?? ''
  const fracPart = match[3] ?? match[4] ?? ''
  const expPart = match[5] ? Number.parseInt(match[5], 10) : 0

  if (!Number.isSafeInteger(expPart) || Math.abs(expPart) > 100) {
    throw new MoneyMathError('INVALID_DECIMAL', 'Decimal exponent out of bounds')
  }

  const combinedDigits = `${intPart}${fracPart}`
  const trimmedDigits = combinedDigits.replace(/^0+/, '')
  if (trimmedDigits.length === 0) {
    return 0n
  }

  const rawMagnitude = BigInt(trimmedDigits)
  // Exact value = sign * rawMagnitude * 10^(expPart - fracPart.length)
  // Scaled value = sign * rawMagnitude * 10^(expPart - fracPart.length + decimals)
  const shift = expPart - fracPart.length + decimals

  let scaled: bigint
  if (shift >= 0) {
    scaled = sign * rawMagnitude * pow10BigInt(shift)
  } else {
    const divisor = pow10BigInt(-shift)
    scaled = mulDivHalfEven(sign * rawMagnitude, 1n, divisor)
  }

  return scaled === 0n ? 0n : scaled
}

export function formatScaledBigInt(
  scaled: bigint,
  decimals: number,
  options?: { trimTrailingZeros?: boolean; minDecimals?: number }
): string {
  const isNegative = scaled < 0n
  const abs = isNegative ? -scaled : scaled

  if (decimals === 0) {
    return `${isNegative ? '-' : ''}${abs.toString()}`
  }

  const factor = pow10BigInt(decimals)
  const intPart = abs / factor
  let fracPart = (abs % factor).toString().padStart(decimals, '0')

  if (options?.trimTrailingZeros) {
    const minDec = Math.max(0, Math.min(decimals, options.minDecimals ?? 0))
    let end = fracPart.length
    while (end > minDec && fracPart[end - 1] === '0') {
      end -= 1
    }
    fracPart = fracPart.slice(0, end)
  }

  const prefix = isNegative ? '-' : ''
  return fracPart.length > 0 ? `${prefix}${intPart.toString()}.${fracPart}` : `${prefix}${intPart.toString()}`
}

export function toMinorUnits(decimalStrOrNum: string | number, currency: CurrencyCode): number {
  const decimals = currencyMinorDecimals(currency)
  const scaled = parseDecimalToScaledBigInt(decimalStrOrNum, decimals)
  return toSafeNumber(scaled, `minor units (${currency})`)
}

export function fromMinorUnits(minor: number, currency: CurrencyCode): string {
  assertSafeInteger(minor, 'minor')
  const decimals = currencyMinorDecimals(currency)
  return formatScaledBigInt(BigInt(minor), decimals)
}

export function toScaledQty(decimalStrOrNum: string | number): number {
  const scaled = parseDecimalToScaledBigInt(decimalStrOrNum, QTY_DECIMALS)
  return toSafeNumber(scaled, 'scaled quantity')
}

export function fromScaledQty(scaled: number, trimTrailingZeros = false): string {
  assertSafeInteger(scaled, 'scaledQty')
  return formatScaledBigInt(BigInt(scaled), QTY_DECIMALS, { trimTrailingZeros })
}

export function toScaledPrice(decimalStrOrNum: string | number): number {
  const scaled = parseDecimalToScaledBigInt(decimalStrOrNum, PRICE_DECIMALS)
  return toSafeNumber(scaled, 'scaled price')
}

export function fromScaledPrice(scaled: number, minDecimals = 2): string {
  assertSafeInteger(scaled, 'scaledPrice')
  return formatScaledBigInt(BigInt(scaled), PRICE_DECIMALS, {
    trimTrailingZeros: true,
    minDecimals
  })
}

/**
 * Sanitizes pasted monetary strings by stripping whitespace, NBSP/zero-width chars,
 * leading currency symbols (CN¥, JP¥, HK$, US$, S$, ¥, $, €, £, ₩), and thousands separators.
 */
export function sanitizeFinancialPasteInput(raw: string): string {
  return raw
    .replace(/[\u00A0\u200B-\u200D\uFEFF\s]/g, '')
    .replace(/^(?:CN¥|JP¥|HK\$|US\$|S\$|[¥$€£₩])/u, '')
    .replace(/,/g, '')
}

/**
 * Strictly parses a decimal input into an exact scaled BigInt WITHOUT silent truncation.
 * Throws MoneyMathError('PRECISION_EXCEEDED') with ZERO raw input digits in the error message
 * whenever significant fractional digits exceed `decimals`.
 */
export function parseDecimalToScaledBigIntStrict(
  input: string | number,
  decimals: number,
  fieldName = 'value'
): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new MoneyMathError('INVALID_INTEGER', 'Decimal precision must be between 0 and 18', fieldName)
  }

  let raw: string
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new MoneyMathError('INVALID_DECIMAL', 'Non-finite numeric input', fieldName)
    }
    raw = Object.is(input, -0) ? '0' : String(input)
  } else if (typeof input === 'string') {
    raw = sanitizeFinancialPasteInput(input)
  } else {
    throw new MoneyMathError('INVALID_DECIMAL', 'Expected string or number decimal input', fieldName)
  }

  if (raw.length === 0) {
    throw new MoneyMathError('INVALID_DECIMAL', 'Empty decimal string', fieldName)
  }

  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(raw)
  if (!match) {
    throw new MoneyMathError('INVALID_DECIMAL', 'Invalid decimal representation', fieldName)
  }

  const sign = match[1] === '-' ? -1n : 1n
  const intPart = match[2] ?? ''
  const fracPart = match[3] ?? match[4] ?? ''
  const expPart = match[5] ? Number.parseInt(match[5], 10) : 0

  if (!Number.isSafeInteger(expPart) || Math.abs(expPart) > 100) {
    throw new MoneyMathError('INVALID_DECIMAL', 'Decimal exponent out of bounds', fieldName)
  }

  const combinedDigits = `${intPart}${fracPart}`
  const trimmedDigits = combinedDigits.replace(/^0+/, '')
  if (trimmedDigits.length === 0) {
    return 0n
  }

  const rawMagnitude = BigInt(trimmedDigits)
  const shift = expPart - fracPart.length + decimals

  if (shift >= 0) {
    const scaled = sign * rawMagnitude * pow10BigInt(shift)
    return scaled === 0n ? 0n : scaled
  }

  const divisor = pow10BigInt(-shift)
  if (rawMagnitude % divisor !== 0n) {
    // ZERO raw digits echoed in error message (Privacy Blur zero-digit-leak contract)
    throw new MoneyMathError('PRECISION_EXCEEDED', 'Input exceeds maximum supported decimal precision', fieldName)
  }

  const scaled = (sign * rawMagnitude) / divisor
  return scaled === 0n ? 0n : scaled
}

/**
 * Strictly parses a unit price at PRICE_SCALE = 1e6 (max 6 significant fractional digits).
 * Rejects >6 decimal prices with MoneyMathError('PRECISION_EXCEEDED') and zero raw digits.
 */
export function parseStrictScaledPrice(input: string | number): number {
  const scaled = parseDecimalToScaledBigIntStrict(input, PRICE_DECIMALS, 'unitPrice')
  return toSafeNumber(scaled, 'scaled price')
}

/**
 * Strictly parses a monetary amount in currency minor units (2 dp for CNY/USD/HKD/EUR/GBP/SGD,
 * 0 dp for JPY/KRW) after sanitizing pasted currency symbols/separators.
 * Rejects fractional digits on JPY/KRW with MoneyMathError('PRECISION_EXCEEDED') and zero raw digits.
 */
export function parseStrictMinorUnits(input: string | number, currency: CurrencyCode): number {
  const decimals = currencyMinorDecimals(currency)
  const scaled = parseDecimalToScaledBigIntStrict(input, decimals, 'amount')
  return toSafeNumber(scaled, 'minor units')
}

/**
 * Normalizes a per-100 currency FX quote (e.g., EastMoney JPY/CNY quoted per 100 JPY)
 * to exact FX_SCALE (1e6) micros per 1 unit using BigInt Banker's rounding (Half-Even).
 */
export function normalizePer100FxMicros(
  rawPer100Quote: string | number,
  divisor = 100
): number {
  if (!Number.isSafeInteger(divisor) || divisor <= 0) {
    throw new MoneyMathError('INVALID_FX_RATE', 'FX quote divisor must be a positive integer', 'fxDivisor')
  }
  const scaled8 = parseDecimalToScaledBigInt(rawPer100Quote, 8)
  if (scaled8 <= 0n) {
    throw new MoneyMathError('INVALID_FX_RATE', 'FX quote must be positive', 'fxRateMicros')
  }
  const micros = mulDivHalfEven(scaled8, 1n, BigInt(divisor) * 100n)
  if (micros <= 0n) {
    throw new MoneyMathError('INVALID_FX_RATE', 'Normalized FX rate must be positive', 'fxRateMicros')
  }
  return toSafeNumber(micros, 'fxRateMicros')
}

export function toFxMicros(decimalStrOrNum: string | number): number {
  const scaled = parseDecimalToScaledBigInt(decimalStrOrNum, FX_DECIMALS)
  return toSafeNumber(scaled, 'fxRateMicros')
}

export function fromFxMicros(micros: number): string {
  assertSafeInteger(micros, 'fxRateMicros')
  return formatScaledBigInt(BigInt(micros), FX_DECIMALS)
}

/**
 * Computes gross monetary amount in currency minor units from scaled quantity (1e8)
 * and scaled unit price (1e6) using BigInt intermediates and Half-Even rounding.
 */
export function calcGrossMinor(
  qtyScaled: number,
  unitPriceScaled: number,
  currency: CurrencyCode
): number {
  assertSafeInteger(qtyScaled, 'qtyScaled')
  assertSafeInteger(unitPriceScaled, 'unitPriceScaled')
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const result = mulDivHalfEven(
    BigInt(qtyScaled) * minorFactor,
    BigInt(unitPriceScaled),
    QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
  )
  return toSafeNumber(result, 'calcGrossMinor')
}

/**
 * Converts an amount in `fromCurrency` minor units to `toCurrency` minor units using
 * `fxRateMicros` (major units of `toCurrency` per 1 major unit of `fromCurrency`, scaled 1e6).
 * Safely handles differing minor unit scales (e.g. JPY factor 1 <-> CNY/USD factor 100)
 * and huge values (e.g. ¥50,000,000) via BigInt arithmetic.
 */
export function convertMinorCurrency(
  amountMinor: number,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxRateMicros: number
): number {
  assertSafeInteger(amountMinor, 'amountMinor')
  assertSafeInteger(fxRateMicros, 'fxRateMicros')
  // Validate both currency codes even on identity path
  const fromFactor = BigInt(currencyMinorFactor(fromCurrency))
  const toFactor = BigInt(currencyMinorFactor(toCurrency))

  if (fromCurrency === toCurrency) {
    return amountMinor
  }

  if (fxRateMicros <= 0) {
    throw new MoneyMathError('INVALID_FX_RATE', 'FX rate micros must be positive', 'fxRateMicros')
  }

  const converted = mulDivHalfEven(
    BigInt(amountMinor) * toFactor,
    BigInt(fxRateMicros),
    FX_SCALE_BIGINT * fromFactor
  )
  return toSafeNumber(converted, `convertMinorCurrency(${fromCurrency}->${toCurrency})`)
}

/**
 * Computes fee in minor units from gross minor units and basis points (10,000 bps = 100%).
 */
export function calcFeeMinor(grossMinor: number, feeBps: number): number {
  assertSafeInteger(grossMinor, 'grossMinor')
  assertSafeInteger(feeBps, 'feeBps')
  const fee = mulDivHalfEven(BigInt(grossMinor), BigInt(feeBps), BPS_SCALE_BIGINT)
  return toSafeNumber(fee, 'calcFeeMinor')
}

/**
 * Validates that applying `deltaScaled` to `currentScaled` does NOT result in a negative holding.
 * Throws explicit OVERSELL_ERROR instead of clamping to zero.
 */
export function assertNonNegativeQty(
  currentScaled: number,
  deltaScaled: number,
  context = 'position'
): number {
  assertSafeInteger(currentScaled, 'currentScaled')
  assertSafeInteger(deltaScaled, 'deltaScaled')
  const next = BigInt(currentScaled) + BigInt(deltaScaled)
  if (next < 0n) {
    throw new MoneyMathError(OVERSELL_ERROR, `Oversell detected for ${context}`, context)
  }
  return toSafeNumber(next, 'nextScaledQty')
}

export function formatMoney(
  minor: number,
  currency: CurrencyCode,
  options?: { showSymbol?: boolean; showSign?: boolean; compact?: boolean }
): string {
  assertSafeInteger(minor, 'minor')
  const showSymbol = options?.showSymbol ?? true
  const showSign = options?.showSign ?? false

  const isNeg = minor < 0
  const absStr = fromMinorUnits(Math.abs(minor), currency)
  const [intPart, fracPart] = absStr.split('.')
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const formattedAbs = fracPart !== undefined ? `${groupedInt}.${fracPart}` : groupedInt

  const signStr = isNeg ? '-' : showSign && minor > 0 ? '+' : ''
  const sym = showSymbol ? currencySymbol(currency) : ''
  return `${signStr}${sym}${formattedAbs}`
}

export interface RepaymentConservationInput {
  billCurrency: CurrencyCode
  billOffsetMinor: number
  cashCurrency: CurrencyCode
  cashDeductedMinor: number
  fxRateMicros: number
}

export type RepaymentConservationResult =
  | { ok: true }
  | { ok: false; field: 'cashDeductedMinor' | 'fxRateMicros'; reason: string }

/**
 * Shared repayment value-conservation invariant used across IPC Zod validation,
 * ObligationsRepository write transactions, and backup candidate verification (Hardening:).
 *
 * - Same currency (`billCurrency === cashCurrency`):
 *   MUST satisfy `cashDeductedMinor === billOffsetMinor` AND `fxRateMicros === 1_000_000`.
 * - Cross currency (`billCurrency !== cashCurrency`):
 *   `fxRateMicros` represents `1 billCurrency = (fxRateMicros / 1e6) cashCurrency`.
 *   `cashDeductedMinor` MUST match `convertMinorCurrency(billOffsetMinor, billCurrency, cashCurrency, fxRateMicros)`
 *   within exact 1-minor-unit rounding + 0.5-micro FX quantization tolerance.
 */
export function validateRepaymentConservation(
  input: RepaymentConservationInput
): RepaymentConservationResult {
  if (
    !Number.isSafeInteger(input.billOffsetMinor) ||
    input.billOffsetMinor <= 0 ||
    !Number.isSafeInteger(input.cashDeductedMinor) ||
    input.cashDeductedMinor <= 0
  ) {
    return {
      ok: false,
      field: 'cashDeductedMinor',
      reason: 'billOffsetMinor and cashDeductedMinor must be positive safe integers'
    }
  }
  if (!Number.isSafeInteger(input.fxRateMicros) || input.fxRateMicros <= 0) {
    return {
      ok: false,
      field: 'fxRateMicros',
      reason: 'fxRateMicros must be a positive safe integer'
    }
  }

  if (input.billCurrency === input.cashCurrency) {
    if (input.fxRateMicros !== FX_SCALE) {
      return {
        ok: false,
        field: 'fxRateMicros',
        reason: 'Same-currency repayment must use fxRateMicros = 1000000 (1.0)'
      }
    }
    if (input.cashDeductedMinor !== input.billOffsetMinor) {
      return {
        ok: false,
        field: 'cashDeductedMinor',
        reason: 'Same-currency repayment requires cashDeductedMinor === billOffsetMinor'
      }
    }
    return { ok: true }
  }

  const fromFactor = BigInt(currencyMinorFactor(input.billCurrency))
  const toFactor = BigInt(currencyMinorFactor(input.cashCurrency))
  const expectedCashBig = mulDivHalfEven(
    BigInt(input.billOffsetMinor) * toFactor,
    BigInt(input.fxRateMicros),
    FX_SCALE_BIGINT * fromFactor
  )
  // Tolerance = max(1 minor unit, ceil(billOffsetMinor * 0.5e-6 * toFactor / fromFactor))
  const denom = 2n * FX_SCALE_BIGINT * fromFactor
  const fxQuantizationMargin = (BigInt(input.billOffsetMinor) * toFactor + (denom - 1n)) / denom
  const tolerance = fxQuantizationMargin > 1n ? fxQuantizationMargin : 1n
  const diff = BigInt(input.cashDeductedMinor) - expectedCashBig
  const absDiff = diff < 0n ? -diff : diff

  if (absDiff > tolerance) {
    return {
      ok: false,
      field: 'cashDeductedMinor',
      reason:
        'Cross-currency cashDeductedMinor does not match billOffsetMinor converted at fxRateMicros'
    }
  }
  return { ok: true }
}
