package io.github.suirinx.gildstep.domain

import io.github.suirinx.gildstep.domain.money.MoneyMath
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import kotlin.math.abs

/**
 * Pure deterministic monetary, quantity (`1e8`), price (`1e6`), and BPS formatters with strict
 * zero-leak privacy masking (`privacyMasked == true` NEVER emits plaintext digits).
 */
object PrivacyFormatters {

    const val PRIVACY_MASK = "••••••"
    const val PRIVACY_SHORT_MASK = "••••"
    const val PLACEHOLDER_EMPTY = "—"

    private val US_SYMBOLS = DecimalFormatSymbols(Locale.US)

    fun currencySymbol(currency: String): String = MoneyMath.currencySymbol(currency)

    /**
     * Formats integer minor units respecting currency minor decimals (`0` for JPY/KRW, `2` for CNY/USD/HKD/EUR/GBP/SGD).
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

        val decimals = MoneyMath.currencyDecimals(currency)
        val sign = when {
            amountMinor < 0L -> "-"
            signed && amountMinor > 0L -> "+"
            else -> ""
        }
        val absMinor = if (amountMinor == Long.MIN_VALUE) {
            BigDecimal(Long.MIN_VALUE).abs().movePointLeft(decimals)
        } else {
            BigDecimal.valueOf(abs(amountMinor), decimals)
        }

        val pattern = if (decimals == 0) "#,##0" else "#,##0." + "0".repeat(decimals)
        val formatter = DecimalFormat(pattern, US_SYMBOLS)
        return "$sign${currencySymbol(currency)}${formatter.format(absMinor)}"
    }

    /**
     * Formats `1e8`-scaled fixed-point share/unit quantities.
     */
    fun formatQuantityScaled(
        quantityScaled: Long?,
        privacyMasked: Boolean,
    ): String {
        if (privacyMasked) return PRIVACY_SHORT_MASK
        if (quantityScaled == null) return PLACEHOLDER_EMPTY
        val decimal = BigDecimal.valueOf(quantityScaled, MoneyMath.QTY_DECIMALS).stripTrailingZeros()
        val scale = decimal.scale().coerceIn(0, 4)
        val pattern = if (scale == 0) "#,##0" else "#,##0." + "#".repeat(scale)
        return DecimalFormat(pattern, US_SYMBOLS).format(decimal)
    }

    /**
     * Formats `1e6`-scaled (`PRICE_SCALE`) fixed-point unit prices (fixes P0-01).
     */
    fun formatPriceScaled(
        priceScaled: Long?,
        currency: String? = null,
        privacyMasked: Boolean = false,
    ): String {
        if (privacyMasked) return PRIVACY_SHORT_MASK
        if (priceScaled == null) return PLACEHOLDER_EMPTY
        val decimal = BigDecimal.valueOf(priceScaled, MoneyMath.PRICE_DECIMALS)
        val trimmed = decimal.stripTrailingZeros()
        val minDecimals = if (currency != null && MoneyMath.currencyDecimals(currency) == 0 && trimmed.scale() <= 0) 0 else 2
        val displayScale = trimmed.scale().coerceIn(minDecimals, 6)
        val rounded = decimal.setScale(displayScale, RoundingMode.HALF_EVEN)
        val pattern = if (displayScale == 0) "#,##0" else "#,##0." + "0".repeat(displayScale)
        val prefix = if (currency != null) currencySymbol(currency) else ""
        return "$prefix${DecimalFormat(pattern, US_SYMBOLS).format(rounded)}"
    }

    /**
     * Formats basis points (`100 bps = 1.00%`) with explicit `+`/`-` direction prefix for colorblind clarity.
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

    fun maskSensitiveText(rawText: String, privacyMasked: Boolean): String =
        if (privacyMasked) PRIVACY_MASK else rawText
}
