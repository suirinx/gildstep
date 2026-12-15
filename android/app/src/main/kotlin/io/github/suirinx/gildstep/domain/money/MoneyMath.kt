package io.github.suirinx.gildstep.domain.money

import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode

enum class MoneyErrorCode {
    EMPTY_INPUT,
    INVALID_NUMBER,
    PRECISION_EXCEEDED,
    NEGATIVE_NOT_ALLOWED,
    OUT_OF_RANGE,
    MISSING_FX,
}

sealed interface MoneyParseResult<out T> {
    data class Ok<T>(
        val value: T,
        val canonicalWire: String,
        val sanitizedInput: String,
    ) : MoneyParseResult<T>

    /**
     * Strictly zero-digit-leak error payload: neither [messageEn] nor [messageZh]
     * may EVER echo raw user input digits (Privacy Blur canary 8362517 contract).
     */
    data class Err(
        val code: MoneyErrorCode,
        val field: String,
        val messageEn: String,
        val messageZh: String,
    ) : MoneyParseResult<Nothing>
}

/**
 * Pure deterministic fixed-scale financial arithmetic matching Desktop `money.ts`
 * and `docs/financial-golden-vectors.json` 100%.
 *
 * - `QTY_SCALE   = 100_000_000` (1e8, 8 decimal places)
 * - `PRICE_SCALE =   1_000_000` (1e6, 6 decimal places)  <-- Fixes P0-01!
 * - `FX_SCALE    =   1_000_000` (1e6, 6 decimal places)
 * - `BPS_SCALE   =      10_000` (1e4)
 * - Rounding: Half-Even (Banker's Rounding) via exact `BigInteger`
 * - Zero-decimal currencies: `JPY`, `KRW` (`factor = 1`, `decimals = 0`)
 * - Two-decimal currencies: `CNY`, `USD`, `HKD`, `EUR`, `GBP`, `SGD` (`factor = 100`, `decimals = 2`)
 */
object MoneyMath {

    const val QTY_SCALE: Long = 100_000_000L
    const val QTY_DECIMALS: Int = 8
    const val PRICE_SCALE: Long = 1_000_000L
    const val PRICE_DECIMALS: Int = 6
    const val FX_SCALE: Long = 1_000_000L
    const val FX_DECIMALS: Int = 6
    const val BPS_SCALE: Long = 10_000L

    private val CURRENCY_DECIMALS: Map<String, Int> = mapOf(
        "CNY" to 2,
        "USD" to 2,
        "HKD" to 2,
        "EUR" to 2,
        "GBP" to 2,
        "SGD" to 2,
        "JPY" to 0,
        "KRW" to 0,
    )

    private val CURRENCY_FACTORS: Map<String, Long> = mapOf(
        "CNY" to 100L,
        "USD" to 100L,
        "HKD" to 100L,
        "EUR" to 100L,
        "GBP" to 100L,
        "SGD" to 100L,
        "JPY" to 1L,
        "KRW" to 1L,
    )

    private val CURRENCY_SYMBOLS: Map<String, String> = mapOf(
        "CNY" to "¥",
        "USD" to "$",
        "HKD" to "HK$",
        "EUR" to "€",
        "GBP" to "£",
        "SGD" to "S$",
        "JPY" to "¥",
        "KRW" to "₩",
    )

    private val WHITESPACE_AND_SEPARATORS_RE = Regex("[\\s\\u00A0\\u2007\\u202F\\u3000,_]+")
    private val LEADING_CURRENCY_RE = Regex(
        "^(?:JP¥|CN¥|HK\\$|US\\$|S\\$|KR₩|RMB|CNY|USD|HKD|EUR|GBP|SGD|JPY|KRW|¥|￥|\\$|€|£|₩)+",
        RegexOption.IGNORE_CASE,
    )
    private val TRAILING_CURRENCY_RE = Regex(
        "(?:RMB|CNY|USD|HKD|EUR|GBP|SGD|JPY|KRW|元|块|日元|韩元|美元|港币|港元|人民币|¥|￥|\\$|€|£|₩)+$",
        RegexOption.IGNORE_CASE,
    )

    fun currencyDecimals(currency: String): Int =
        CURRENCY_DECIMALS[currency.trim().uppercase()] ?: 2

    fun currencyMinorFactor(currency: String): Long =
        CURRENCY_FACTORS[currency.trim().uppercase()] ?: 100L

    fun currencySymbol(currency: String): String =
        CURRENCY_SYMBOLS[currency.trim().uppercase()] ?: "${currency.trim().uppercase()} "

    /**
     * Strips formatted currency prefixes/suffixes, NBSP (`\u00A0`), thin spaces, and thousands
     * separators from pasted strings (e.g. `"¥1,234.56\u00A0"` -> `"1234.56"`, `"JP¥15,000\u00A0"` -> `"15000"`).
     */
    fun sanitizeNumericInput(raw: String): String {
        var s = raw.trim().replace(WHITESPACE_AND_SEPARATORS_RE, "")
        // Preserve leading sign if it precedes currency symbol (e.g. "-¥1,234.56")
        val sign = when {
            s.startsWith("-") -> {
                s = s.substring(1)
                "-"
            }

            s.startsWith("+") -> {
                s = s.substring(1)
                "+"
            }

            else -> ""
        }
        s = LEADING_CURRENCY_RE.replace(s, "")
        s = TRAILING_CURRENCY_RE.replace(s, "")
        // Handle currency before sign as well (e.g. "¥-100")
        return if (sign.isNotEmpty() && (s.startsWith("-") || s.startsWith("+"))) {
            s
        } else {
            sign + s
        }
    }

    /**
     * Exact BigInteger `(a * b) / denom` with Banker's Rounding (`HALF_EVEN`).
     * Supports positive/negative numerator and denominator.
     */
    fun mulDivHalfEven(a: BigInteger, b: BigInteger, denom: BigInteger): BigInteger {
        if (denom == BigInteger.ZERO) {
            throw ArithmeticException("Division by zero in mulDivHalfEven")
        }
        var num = a.multiply(b)
        var d = denom
        if (d.signum() < 0) {
            num = num.negate()
            d = d.negate()
        }
        val sign = num.signum()
        if (sign == 0) return BigInteger.ZERO

        val absNum = num.abs()
        val qr = absNum.divideAndRemainder(d)
        var q = qr[0]
        val r = qr[1]

        val twiceR = r.shiftLeft(1)
        val cmp = twiceR.compareTo(d)
        if (cmp > 0 || (cmp == 0 && q.testBit(0))) {
            q = q.add(BigInteger.ONE)
        }
        return if (sign < 0) q.negate() else q
    }

    private val LONG_MIN_BI = BigInteger.valueOf(Long.MIN_VALUE)
    private val LONG_MAX_BI = BigInteger.valueOf(Long.MAX_VALUE)

    /**
     * API-26-compatible exact `BigInteger -> Long` conversion (avoids `BigInteger.longValueExact()`,
     * which requires Android API 31).
     */
    fun BigInteger.toLongExactCompat(): Long {
        if (this < LONG_MIN_BI || this > LONG_MAX_BI) {
            throw ArithmeticException("BigInteger out of signed 64-bit long range")
        }
        return this.toLong()
    }

    fun mulDivHalfEven(a: Long, b: Long, denom: Long): Long =
        mulDivHalfEven(
            BigInteger.valueOf(a),
            BigInteger.valueOf(b),
            BigInteger.valueOf(denom),
        ).toLongExactCompat()

    fun parseScaledPrice(raw: String, allowNegative: Boolean = false): MoneyParseResult<Long> =
        parseFixedPoint(
            raw = raw,
            decimals = PRICE_DECIMALS,
            field = "price",
            allowNegative = allowNegative,
            precisionErrEn = "Unit price supports at most 6 decimal places.",
            precisionErrZh = "成交单价最多支持 6 位小数，请调整输入精度。",
        )

    fun parseScaledQty(raw: String, allowNegative: Boolean = false): MoneyParseResult<Long> =
        parseFixedPoint(
            raw = raw,
            decimals = QTY_DECIMALS,
            field = "quantity",
            allowNegative = allowNegative,
            precisionErrEn = "Quantity supports at most 8 decimal places.",
            precisionErrZh = "数量最多支持 8 位小数，请调整输入精度。",
        )

    fun parseFxMicros(raw: String): MoneyParseResult<Long> =
        parseFixedPoint(
            raw = raw,
            decimals = FX_DECIMALS,
            field = "fx",
            allowNegative = false,
            precisionErrEn = "Exchange rate supports at most 6 decimal places.",
            precisionErrZh = "汇率最多支持 6 位小数，请调整输入精度。",
        )

    fun parseMinorUnits(
        raw: String,
        currency: String,
        allowNegative: Boolean = false,
    ): MoneyParseResult<Long> {
        val dec = currencyDecimals(currency)
        val errEn = if (dec == 0) {
            "This currency only accepts whole numbers without decimal places."
        } else {
            "Amount supports at most 2 decimal places for this currency."
        }
        val errZh = if (dec == 0) {
            "当前币种仅支持整数金额，不支持小数位。"
        } else {
            "当前币种金额最多支持 2 位小数。"
        }
        return parseFixedPoint(
            raw = raw,
            decimals = dec,
            field = "minor_amount",
            allowNegative = allowNegative,
            precisionErrEn = errEn,
            precisionErrZh = errZh,
        )
    }

    /**
     * Explicit FX Redline #6: normalizes `JPY/100` (or `KRW/100`) quotes to per-1 unit `FX_SCALE` micros
     * using exact BigInteger Half-Even rounding.
     */
    fun normalizePer100FxQuote(rawPer100: String, divisor: Long = 100L): MoneyParseResult<Long> {
        val sanitized = sanitizeNumericInput(rawPer100)
        if (sanitized.isEmpty()) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.EMPTY_INPUT,
                field = "fx",
                messageEn = "Please enter an exchange rate.",
                messageZh = "请输入汇率数值。",
            )
        }
        val bd = try {
            BigDecimal(sanitized)
        } catch (_: Exception) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.INVALID_NUMBER,
                field = "fx",
                messageEn = "Please enter a valid numeric exchange rate.",
                messageZh = "请输入有效的汇率数字。",
            )
        }
        if (bd.signum() <= 0) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.NEGATIVE_NOT_ALLOWED,
                field = "fx",
                messageEn = "Exchange rate must be greater than zero.",
                messageZh = "汇率必须大于零。",
            )
        }
        val unscaled = bd.unscaledValue()
        val scale = bd.scale()
        val num = if (scale >= 0) {
            unscaled.multiply(BigInteger.valueOf(FX_SCALE))
        } else {
            unscaled.multiply(BigInteger.TEN.pow(-scale)).multiply(BigInteger.valueOf(FX_SCALE))
        }
        val denom = if (scale >= 0) {
            BigInteger.TEN.pow(scale).multiply(BigInteger.valueOf(divisor))
        } else {
            BigInteger.valueOf(divisor)
        }
        val micros = mulDivHalfEven(num, BigInteger.ONE, denom).toLongExactCompat()
        return MoneyParseResult.Ok(
            value = micros,
            canonicalWire = formatCanonicalFx(micros),
            sanitizedInput = sanitized,
        )
    }

    fun calcGrossMinor(qtyScaled: Long, unitPriceScaled: Long, currency: String): Long {
        val factor = BigInteger.valueOf(currencyMinorFactor(currency))
        val num = BigInteger.valueOf(qtyScaled)
            .multiply(BigInteger.valueOf(unitPriceScaled))
            .multiply(factor)
        val denom = BigInteger.valueOf(QTY_SCALE).multiply(BigInteger.valueOf(PRICE_SCALE))
        return mulDivHalfEven(num, BigInteger.ONE, denom).toLongExactCompat()
    }

    fun calcFeeMinor(grossMinor: Long, feeBps: Int): Long {
        if (grossMinor == 0L || feeBps == 0) return 0L
        return mulDivHalfEven(
            BigInteger.valueOf(grossMinor),
            BigInteger.valueOf(feeBps.toLong()),
            BigInteger.valueOf(BPS_SCALE),
        ).toLongExactCompat()
    }

    /**
     * Converts [amountMinor] from [fromCurrency] to [toCurrency] using [fxRateMicros].
     * Strictly returns `null` when currencies differ and [fxRateMicros] is missing/invalid —
     * NEVER falls back to `1:1` (FX Redline #5 & Gate #12).
     */
    fun convertCurrencyMinor(
        amountMinor: Long,
        fromCurrency: String,
        toCurrency: String,
        fxRateMicros: Long?,
    ): Long? {
        val from = fromCurrency.trim().uppercase()
        val to = toCurrency.trim().uppercase()
        if (from == to) return amountMinor
        if (fxRateMicros == null || fxRateMicros <= 0L) return null

        val fromFactor = BigInteger.valueOf(currencyMinorFactor(from))
        val toFactor = BigInteger.valueOf(currencyMinorFactor(to))
        val num = BigInteger.valueOf(amountMinor)
            .multiply(BigInteger.valueOf(fxRateMicros))
            .multiply(toFactor)
        val denom = fromFactor.multiply(BigInteger.valueOf(FX_SCALE))
        return mulDivHalfEven(num, BigInteger.ONE, denom).toLongExactCompat()
    }

    /**
     * Computes average unit cost in `PRICE_SCALE` (`1e6`) from native minor cost basis and `QTY_SCALE` (`1e8`) qty.
     */
    fun calcAvgUnitPriceScaled(
        costBasisNativeMinor: Long,
        qtyScaled: Long,
        currency: String,
    ): Long {
        if (qtyScaled <= 0L) return 0L
        val factor = BigInteger.valueOf(currencyMinorFactor(currency))
        val num = BigInteger.valueOf(costBasisNativeMinor)
            .multiply(BigInteger.valueOf(PRICE_SCALE))
            .multiply(BigInteger.valueOf(QTY_SCALE))
        val denom = BigInteger.valueOf(qtyScaled).multiply(factor)
        return mulDivHalfEven(num, BigInteger.ONE, denom).toLongExactCompat()
    }

    fun calcReturnBps(pnlMinor: Long, costBasisMinor: Long): Int? {
        if (costBasisMinor <= 0L) return null
        return mulDivHalfEven(
            BigInteger.valueOf(pnlMinor),
            BigInteger.valueOf(BPS_SCALE),
            BigInteger.valueOf(costBasisMinor),
        ).toInt()
    }

    fun formatCanonicalPrice(priceScaled: Long): String =
        formatScaledFixed(priceScaled, PRICE_DECIMALS)

    fun formatDisplayPrice(priceScaled: Long): String {
        val bd = BigDecimal.valueOf(priceScaled, PRICE_DECIMALS)
        val stripped = bd.stripTrailingZeros()
        val effectiveScale = stripped.scale().coerceAtLeast(0)
        return if (effectiveScale <= 2) {
            bd.setScale(2, RoundingMode.UNNECESSARY).toPlainString()
        } else {
            stripped.toPlainString()
        }
    }

    fun formatCanonicalQty(qtyScaled: Long): String =
        formatScaledFixed(qtyScaled, QTY_DECIMALS)

    fun formatCanonicalFx(fxMicros: Long): String =
        formatScaledFixed(fxMicros, FX_DECIMALS)

    fun formatCanonicalMinor(amountMinor: Long, currency: String): String =
        formatScaledFixed(amountMinor, currencyDecimals(currency))

    private fun formatScaledFixed(value: Long, decimals: Int): String {
        if (decimals <= 0) return value.toString()
        return BigDecimal.valueOf(value, decimals).toPlainString()
    }

    private fun parseFixedPoint(
        raw: String,
        decimals: Int,
        field: String,
        allowNegative: Boolean,
        precisionErrEn: String,
        precisionErrZh: String,
    ): MoneyParseResult<Long> {
        val sanitized = sanitizeNumericInput(raw)
        if (sanitized.isEmpty()) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.EMPTY_INPUT,
                field = field,
                messageEn = "Please enter a numeric value.",
                messageZh = "请输入有效数值。",
            )
        }
        val parsed = try {
            BigDecimal(sanitized)
        } catch (_: Exception) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.INVALID_NUMBER,
                field = field,
                messageEn = "Please enter a valid number format.",
                messageZh = "数字格式无效，请检查后重试。",
            )
        }

        if (!allowNegative && parsed.signum() < 0) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.NEGATIVE_NOT_ALLOWED,
                field = field,
                messageEn = "Value cannot be negative.",
                messageZh = "数值不能为负数。",
            )
        }

        val normalized = parsed.stripTrailingZeros()
        val significantFractionDigits = normalized.scale().coerceAtLeast(0)
        if (significantFractionDigits > decimals) {
            return MoneyParseResult.Err(
                code = MoneyErrorCode.PRECISION_EXCEEDED,
                field = field,
                messageEn = precisionErrEn,
                messageZh = precisionErrZh,
            )
        }

        return try {
            val scaled = parsed.movePointRight(decimals).longValueExact()
            MoneyParseResult.Ok(
                value = scaled,
                canonicalWire = formatScaledFixed(scaled, decimals),
                sanitizedInput = sanitized,
            )
        } catch (_: ArithmeticException) {
            MoneyParseResult.Err(
                code = MoneyErrorCode.OUT_OF_RANGE,
                field = field,
                messageEn = "Entered value exceeds supported range.",
                messageZh = "输入数值超出支持范围。",
            )
        }
    }
}
