package io.github.suirinx.gildstep.domain

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import kotlin.math.abs

/**
 * Pure deterministic monetary, quantity, price, and BPS formatters with strict
 * zero-leak privacy masking (`privacyMasked == true` NEVER emits plaintext digits).
 */
object PrivacyFormatters {

    const val PRIVACY_MASK = "••••••"
    const val PRIVACY_SHORT_MASK = "••••"
    const val PLACEHOLDER_EMPTY = "—"

    private val US_SYMBOLS = DecimalFormatSymbols(Locale.US)

    fun currencySymbol(currency: String): String = when (currency.uppercase()) {
        "CNY" -> "¥"
        "USD" -> "$"
        "HKD" -> "HK$"
        "EUR" -> "€"
        "GBP" -> "£"
        "JPY" -> "¥"
        "SGD" -> "S$"
        "KRW" -> "₩"
        else -> "${currency.uppercase()} "
    }

    /**
     * Formats integer minor units (1/100th of currency unit) with exact BigDecimal arithmetic.
     * When [privacyMasked] is true, unconditionally returns [PRIVACY_MASK] with zero numeric leaks.
     */
    fun formatMinorCurrency(
        amountMinor: Long?,
        currency: String,
        privacyMasked: Boolean,
        signed: Boolean = false,
    ): String {
        if (privacyMasked) return PRIVACY_MASK
        if (amountMinor == null) return PLACEHOLDER_EMPTY

        val sign = when {
            amountMinor < 0L -> "-"
            signed && amountMinor > 0L -> "+"
            else -> ""
        }
        val absMinor = if (amountMinor == Long.MIN_VALUE) BigDecimal("92233720368547758.08")
        else BigDecimal.valueOf(abs(amountMinor), 2)

        val formatter = DecimalFormat("#,##0.00", US_SYMBOLS)
        return "$sign${currencySymbol(currency)}${formatter.format(absMinor)}"
    }

    /**
     * Formats 1e8-scaled fixed-point share/unit quantities.
     * When [privacyMasked] is true, unconditionally returns [PRIVACY_SHORT_MASK].
     */
    fun formatQuantityScaled(
        quantityScaled: Long?,
        privacyMasked: Boolean,
    ): String {
        if (privacyMasked) return PRIVACY_SHORT_MASK
        if (quantityScaled == null) return PLACEHOLDER_EMPTY
        val decimal = BigDecimal.valueOf(quantityScaled, 8).stripTrailingZeros()
        val scale = decimal.scale().coerceIn(0, 4)
        val pattern = if (scale == 0) "#,##0" else "#,##0." + "#".repeat(scale)
        return DecimalFormat(pattern, US_SYMBOLS).format(decimal)
    }

    /**
     * Formats 1e8-scaled fixed-point unit prices.
     * Supports optional masking when [privacyMasked] is true.
     */
    fun formatPriceScaled(
        priceScaled: Long?,
        currency: String? = null,
        privacyMasked: Boolean = false,
    ): String {
        if (privacyMasked) return PRIVACY_SHORT_MASK
        if (priceScaled == null) return PLACEHOLDER_EMPTY
        val decimal = BigDecimal.valueOf(priceScaled, 8)
        val trimmed = decimal.stripTrailingZeros()
        val displayScale = trimmed.scale().coerceIn(2, 4)
        val rounded = decimal.setScale(displayScale, RoundingMode.HALF_UP)
        val pattern = "#,##0." + "0".repeat(displayScale)
        val prefix = if (currency != null) currencySymbol(currency) else ""
        return "$prefix${DecimalFormat(pattern, US_SYMBOLS).format(rounded)}"
    }

    /**
     * Formats basis points (`100 bps = 1.00%`).
     * Optionally masked when [maskPercentage] is enabled alongside [privacyMasked].
     */
    fun formatReturnBps(
        bps: Int?,
        privacyMasked: Boolean = false,
        maskPercentage: Boolean = false,
    ): String {
        if (privacyMasked && maskPercentage) return PRIVACY_SHORT_MASK
        if (bps == null) return PLACEHOLDER_EMPTY
        val sign = when {
            bps > 0 -> "+"
            bps < 0 -> "-"
            else -> ""
        }
        val pct = BigDecimal.valueOf(abs(bps.toLong()), 2)
        val formatter = DecimalFormat("0.00", US_SYMBOLS)
        return "$sign${formatter.format(pct)}%"
    }

    /**
     * Formats arbitrary sensitive preview text (e.g. copy/export summary or draft amount input preview).
     */
    fun maskSensitiveText(rawText: String, privacyMasked: Boolean): String =
        if (privacyMasked) PRIVACY_MASK else rawText
}
