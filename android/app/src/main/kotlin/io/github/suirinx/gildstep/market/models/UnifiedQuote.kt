package io.github.suirinx.gildstep.market.models

import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord

/**
 * Canonical 13-field Unified Quote Model (Spec §5.5 & Task 13-android).
 *
 * Redlines enforced:
 * - [observedAt] is STRICTLY `null` whenever the provider omits a quote timestamp (NEVER fabricated with `fetchedAt`).
 * - [firstAvailableAt] records the earliest instant this quote became publicly observable (Redline #8 no look-ahead bias).
 * - [priceUnit] + [currency] strictly separate `GOLD_CN` (`CNY/gram`) vs `GOLD_INTL` (`USD/oz`) (Redline #1).
 * - [quoteCurrencyRaw] distinguishes `USDT` stablecoin from fiat `USD` (Redline #3).
 * - [isEstimatedNav] strictly isolates intraday OTC fund estimates from confirmed `official_nav` (Redline #7).
 */
data class UnifiedQuote(
    val instrumentId: String,
    val source: String,
    val originalSymbol: String,
    val market: String,
    val currency: String,
    val priceUnit: String, // share | unit_nav | gram | oz | coin | fiat
    val priceScaled: Long, // PRICE_SCALE = 1_000_000L
    val prevCloseScaled: Long? = null,
    val changeBps: Int? = null,
    val priceType: String, // spot | close | official_nav | manual (or estimated_nav for non-persisted preview)
    val marketTradeDate: String, // YYYY-MM-DD in exchange trading timezone
    val observedAt: String?, // ISO-8601 UTC or NULL if omitted by provider
    val fetchedAt: String, // ISO-8601 UTC
    val quality: String = "live", // live | delayed | official_nav | pending_nav | cached_stale | manual
    val firstAvailableAt: String = observedAt ?: fetchedAt,
    val quoteCurrencyRaw: String? = null,
    val navDate: String? = null,
    val isEstimatedNav: Boolean = false,
) {
    fun toSnapshotRecord(): QuoteSnapshotRecord {
        require(!isEstimatedNav && priceType != "estimated_nav") {
            "Redline #7: Intraday estimated NAV must never overwrite confirmed official_nav quote_snapshots"
        }
        return QuoteSnapshotRecord(
            instrumentId = instrumentId,
            source = source,
            originalSymbol = originalSymbol,
            market = market,
            currency = currency,
            priceUnit = priceUnit,
            priceScaled = priceScaled,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            priceType = priceType,
            marketTradeDate = marketTradeDate,
            observedAt = observedAt ?: "unknown",
            firstAvailableAt = firstAvailableAt,
            fetchedAt = fetchedAt,
            quality = quality,
        )
    }
}

/**
 * Unified FX Quote Model enforcing:
 * - Redline #4: explicit [isCnhOffshore] separating onshore `CNY` from offshore `CNH`.
 * - Redline #5: ZERO silent `1:1` fallback when missing.
 * - Redline #6: explicit `per-1` base unit normalization (`JPY/100` divided by 100 into per-1 JPY micros).
 */
data class UnifiedFxQuote(
    val pair: String, // e.g. "USD/CNY", "USD/CNH", "JPY/CNY"
    val fromCurrency: String,
    val toCurrency: String,
    val rateMicros: Long, // FX_SCALE = 1_000_000L (per 1 unit of fromCurrency)
    val source: String,
    val isCnhOffshore: Boolean = false,
    val referenceType: String = "market_spot", // market_spot | ecb_reference | open_reference | manual
    val observedAt: String? = null,
    val firstAvailableAt: String,
    val fetchedAt: String,
    val quality: String = "live", // live | reference | cached_stale | manual
) {
    fun toSnapshotRecord(): FxSnapshotRecord = FxSnapshotRecord(
        pair = pair,
        fromCurrency = fromCurrency,
        toCurrency = toCurrency,
        rateMicros = rateMicros,
        source = source,
        isCnhOffshore = isCnhOffshore,
        referenceType = referenceType,
        observedAt = observedAt ?: "unknown",
        firstAvailableAt = firstAvailableAt,
        fetchedAt = fetchedAt,
        quality = quality,
    )
}

class MarketRedlineException(override val message: String) : IllegalArgumentException(message)

/**
 * Central validator for the 8 Financial Market Redlines (Spec §5.5 & Task 13-android).
 */
object MarketQuoteRedlines {

    private val FUTURES_OR_PERP_PATTERNS = listOf(
        Regex("=F$", RegexOption.IGNORE_CASE),
        Regex("-SWAP$", RegexOption.IGNORE_CASE),
        Regex("_SWAP$", RegexOption.IGNORE_CASE),
        Regex("-PERP$", RegexOption.IGNORE_CASE),
        Regex("_PERP$", RegexOption.IGNORE_CASE),
        Regex("PERP$", RegexOption.IGNORE_CASE),
        Regex("FUTURES?$", RegexOption.IGNORE_CASE),
    )

    /** Redline #2: Reject futures / perpetual contracts when querying spot instruments. */
    fun assertNotFuturesOrPerpetual(symbol: String, quoteType: String? = null) {
        val trimmed = symbol.trim()
        if (FUTURES_OR_PERP_PATTERNS.any { it.containsMatchIn(trimmed) }) {
            throw MarketRedlineException("Redline #2: Futures/perpetual symbol '$symbol' cannot be used as spot quote")
        }
        val qt = quoteType?.uppercase().orEmpty()
        if (qt == "FUTURE" || qt == "FUTURES" || qt == "SWAP" || qt == "PERPETUAL") {
            throw MarketRedlineException("Redline #2: Provider quoteType '$quoteType' is futures/swap, forbidden for spot")
        }
    }

    /** Redline #1: Strictly separate SGE CNY/gram (`GOLD_CN`) from International XAU USD/oz (`GOLD_INTL`). */
    fun assertGoldUnitAndCurrency(identity: InstrumentIdentity, currency: String, priceUnit: String) {
        when (identity.market) {
            "GOLD_CN" -> {
                if (currency.uppercase() != "CNY" || priceUnit != "gram") {
                    throw MarketRedlineException(
                        "Redline #1: GOLD_CN (SGE) requires CNY/gram, got $currency/$priceUnit",
                    )
                }
            }
            "GOLD_INTL" -> {
                if (currency.uppercase() != "USD" || priceUnit != "oz") {
                    throw MarketRedlineException(
                        "Redline #1: GOLD_INTL (XAU/LBMA) requires USD/oz, got $currency/$priceUnit",
                    )
                }
            }
        }
    }

    /**
     * Redline #6: Normalizes a rate quoted "per 100 units" (e.g. CNY per 100 JPY = 4.85)
     * strictly into per-1 unit micros (`0.048500 -> 48500` micros).
     */
    fun normalizePer100RateToPer1Micros(ratePer100: Double): Long {
        require(ratePer100 > 0.0 && ratePer100.isFinite()) { "Invalid per-100 FX rate: $ratePer100" }
        val per1 = ratePer100 / 100.0
        val micros = kotlin.math.round(per1 * 1_000_000.0).toLong()
        require(micros > 0L) { "Normalized per-1 FX micros must be positive" }
        return micros
    }

    /** Redline #8: Point-in-Time historical lookup MUST exclude points whose `firstAvailableAt > valuationAsOf`. */
    fun isVisibleAsOf(firstAvailableAt: String, valuationAsOfUtc: String): Boolean =
        firstAvailableAt <= valuationAsOfUtc
}
