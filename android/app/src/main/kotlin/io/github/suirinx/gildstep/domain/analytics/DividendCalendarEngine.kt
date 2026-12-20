package io.github.suirinx.gildstep.domain.analytics

import androidx.compose.runtime.Immutable
import io.github.suirinx.gildstep.domain.money.MoneyMath
import java.time.LocalDate
import java.time.YearMonth

enum class DividendTaxPreset(
    val id: String,
    val withholdingBps: Int,
    val labelZh: String,
    val labelEn: String,
) {
    NONE("none", 0, "免预扣税 (0%)", "None (0%)"),
    US_W8BEN_10("us_w8ben_10", 1_000, "美股 W-8BEN (10%)", "US W-8BEN (10%)"),
    US_DEFAULT_30("us_default_30", 3_000, "美股默认 (30%)", "US Default (30%)"),
    HK_CONNECT_20("hk_connect_20", 2_000, "港股通 (20%)", "HK Connect (20%)"),
    CN_HOLD_10("cn_hold_10", 1_000, "A股持股1月-1年 (10%)", "CN 1M-1Y Hold (10%)"),
    CN_HOLD_20("cn_hold_20", 2_000, "A股持股1月内 (20%)", "CN <1M Hold (20%)"),
    CUSTOM("custom", 0, "自定义税率", "Custom Rate"),
}

@Immutable
data class TrailingDividendPayoutInput(
    val id: String,
    val eventDate: String,
    val grossMinor: Long,
    val taxMinor: Long = 0L,
    val qtyAtEventScaled: Long,
    val subsequentSplitFactorMicros: Long = MoneyMath.FX_SCALE,
    val isSpecial: Boolean = false,
)

@Immutable
data class DividendAnnouncementInput(
    val id: String,
    val payDate: String,
    val perUnitGrossScaled: Long,
    val currency: String,
    val isSpecial: Boolean = false,
)

@Immutable
data class DividendHoldingInput(
    val assetId: String,
    val symbol: String,
    val currency: String,
    val currentQtyScaled: Long,
    val costBasisMinor: Long,
    val taxWithholdingBps: Int = 0,
    val trailingPayouts: List<TrailingDividendPayoutInput> = emptyList(),
    val announcements: List<DividendAnnouncementInput> = emptyList(),
)

@Immutable
data class TrailingMonthDividendBucket(
    val monthKey: String,
    val regularNetBaseMinor: Long,
    val specialNetBaseMinor: Long,
    val totalNetBaseMinor: Long,
)

@Immutable
data class ForwardMonthDividendBucket(
    val monthKey: String,
    val announcedNetBaseMinor: Long,
    val estimatedNetBaseMinor: Long,
    val totalNetBaseMinor: Long,
)

@Immutable
data class HoldingYocSummary(
    val assetId: String,
    val symbol: String,
    val currency: String,
    val ttmRegularGrossMinor: Long,
    val ttmRegularNetMinor: Long,
    val yocGrossBps: Int?,
    val yocNetBps: Int?,
    val forward12mEstimatedGrossMinor: Long?,
    val forward12mEstimatedNetMinor: Long?,
    val announcedOverridesCount: Int,
)

@Immutable
data class DividendCalendarResult(
    val asOfDate: String,
    val baseCurrency: String,
    val totalReceived12mBaseMinor: Long,
    val totalForecast12mNetBaseMinor: Long,
    val trailing12mBuckets: List<TrailingMonthDividendBucket>,
    val forward12mBuckets: List<ForwardMonthDividendBucket>,
    val forwardActiveMonthBuckets: List<ForwardMonthDividendBucket>,
    val yocSummaries: List<HoldingYocSummary>,
)

/**
 * Pure deterministic 24-month rolling Dividend Calendar, split-adjusted 12M passive cashflow forecast,
 * and Yield on Cost (YoC) engine conforming 100% to `docs/V1_4_CONTRACT.md` Section A.3 and
 * `docs/test-vectors/analytics-core-v1.json`.
 *
 * Read-only isolation: strictly computes forecasts without writing cash entries or inflating investable cash.
 */
object DividendCalendarEngine {

    fun compute(
        asOfDate: String,
        baseCurrency: String,
        fxRatesMicros: Map<String, Long>,
        holdings: List<DividendHoldingInput>,
    ): DividendCalendarResult {
        val asOf = LocalDate.parse(asOfDate)
        val trailingStartExclusive = asOf.minusMonths(12)
        val forwardEndInclusive = asOf.plusMonths(12)
        val normBase = baseCurrency.trim().uppercase()

        val asOfYm = YearMonth.from(asOf)
        val trailingMonthKeys = (11 downTo 0).map { offset -> asOfYm.minusMonths(offset.toLong()).toString() }
        val forwardMonthKeys = (1..12).map { offset -> asOfYm.plusMonths(offset.toLong()).toString() }

        val trailingRegularByMonth = LinkedHashMap<String, Long>()
        val trailingSpecialByMonth = LinkedHashMap<String, Long>()
        val forwardAnnouncedByMonth = LinkedHashMap<String, Long>()
        val forwardEstimatedByMonth = LinkedHashMap<String, Long>()

        var totalReceived12mBaseMinor = 0L
        val yocSummaries = mutableListOf<HoldingYocSummary>()

        for (holding in holdings) {
            val ccy = holding.currency.trim().uppercase()
            val fxMicros = resolveFxRateMicros(ccy, normBase, fxRatesMicros)
            val clampedTaxBps = holding.taxWithholdingBps.coerceIn(0, MoneyMath.BPS_SCALE.toInt())

            val inTrailingWindow = holding.trailingPayouts.filter { p ->
                val d = runCatching { LocalDate.parse(p.eventDate) }.getOrNull() ?: return@filter false
                d.isAfter(trailingStartExclusive) && !d.isAfter(asOf)
            }

            var ttmRegularGrossMinor = 0L
            var ttmRegularNetMinor = 0L

            for (p in inTrailingWindow) {
                val netNative = p.grossMinor - p.taxMinor
                val netBase = MoneyMath.convertCurrencyMinor(netNative, ccy, normBase, fxMicros) ?: 0L
                totalReceived12mBaseMinor += netBase
                val ym = p.eventDate.take(7)
                if (p.isSpecial) {
                    trailingSpecialByMonth[ym] = (trailingSpecialByMonth[ym] ?: 0L) + netBase
                } else {
                    trailingRegularByMonth[ym] = (trailingRegularByMonth[ym] ?: 0L) + netBase
                    ttmRegularGrossMinor += p.grossMinor
                    ttmRegularNetMinor += netNative
                }
            }

            val isOpen = holding.currentQtyScaled > 0L
            if (!isOpen) {
                yocSummaries += HoldingYocSummary(
                    assetId = holding.assetId,
                    symbol = holding.symbol,
                    currency = ccy,
                    ttmRegularGrossMinor = ttmRegularGrossMinor,
                    ttmRegularNetMinor = ttmRegularNetMinor,
                    yocGrossBps = null,
                    yocNetBps = null,
                    forward12mEstimatedGrossMinor = null,
                    forward12mEstimatedNetMinor = null,
                    announcedOverridesCount = 0,
                )
                continue
            }

            // Collect regular announced future payouts in (asOfDate, asOfDate + 12M]
            val announcedMonthKeys = mutableSetOf<String>()
            for (ann in holding.announcements) {
                if (ann.isSpecial) continue
                val payDate = runCatching { LocalDate.parse(ann.payDate) }.getOrNull() ?: continue
                if (!payDate.isAfter(asOf) || payDate.isAfter(forwardEndInclusive)) continue
                val annCcy = ann.currency.trim().uppercase()
                val annFx = resolveFxRateMicros(annCcy, normBase, fxRatesMicros)
                val annGrossNative = MoneyMath.calcGrossMinor(holding.currentQtyScaled, ann.perUnitGrossScaled, annCcy)
                val annTaxNative = MoneyMath.calcFeeMinor(annGrossNative, clampedTaxBps)
                val annNetNative = annGrossNative - annTaxNative
                val annNetBase = MoneyMath.convertCurrencyMinor(annNetNative, annCcy, normBase, annFx) ?: continue
                val ym = ann.payDate.take(7)
                announcedMonthKeys += ym
                forwardAnnouncedByMonth[ym] = (forwardAnnouncedByMonth[ym] ?: 0L) + annNetBase
            }

            // Split-adjusted forward 12M projection from regular trailing payouts
            var forwardEstGrossNative = 0L
            var forwardEstNetNative = 0L
            var announcedOverridesCount = 0

            for (p in inTrailingWindow) {
                if (p.isSpecial) continue
                if (p.qtyAtEventScaled <= 0L || p.subsequentSplitFactorMicros <= 0L) continue
                val splitAdjustedHistQty = MoneyMath.mulDivHalfEven(
                    p.qtyAtEventScaled,
                    p.subsequentSplitFactorMicros,
                    MoneyMath.FX_SCALE,
                )
                if (splitAdjustedHistQty <= 0L) continue

                val projectedGrossNative = MoneyMath.mulDivHalfEven(
                    p.grossMinor,
                    holding.currentQtyScaled,
                    splitAdjustedHistQty,
                )
                val projectedTaxNative = MoneyMath.calcFeeMinor(projectedGrossNative, clampedTaxBps)
                val projectedNetNative = projectedGrossNative - projectedTaxNative

                forwardEstGrossNative += projectedGrossNative
                forwardEstNetNative += projectedNetNative

                val histDate = runCatching { LocalDate.parse(p.eventDate) }.getOrNull() ?: continue
                val projectedDate = histDate.plusYears(1)
                val projYm = YearMonth.from(projectedDate).toString()

                if (projYm in announcedMonthKeys) {
                    announcedOverridesCount += 1
                } else if (projectedDate.isAfter(asOf) && !projectedDate.isAfter(forwardEndInclusive)) {
                    val projectedNetBase = MoneyMath.convertCurrencyMinor(projectedNetNative, ccy, normBase, fxMicros)
                    if (projectedNetBase != null) {
                        forwardEstimatedByMonth[projYm] = (forwardEstimatedByMonth[projYm] ?: 0L) + projectedNetBase
                    }
                }
            }

            val yocGrossBps = if (holding.costBasisMinor > 0L) {
                MoneyMath.mulDivHalfEven(ttmRegularGrossMinor, MoneyMath.BPS_SCALE, holding.costBasisMinor).toInt()
            } else {
                null
            }
            val yocNetBps = if (holding.costBasisMinor > 0L) {
                MoneyMath.mulDivHalfEven(ttmRegularNetMinor, MoneyMath.BPS_SCALE, holding.costBasisMinor).toInt()
            } else {
                null
            }

            val hasRegularTrailing = inTrailingWindow.any { !it.isSpecial }
            yocSummaries += HoldingYocSummary(
                assetId = holding.assetId,
                symbol = holding.symbol,
                currency = ccy,
                ttmRegularGrossMinor = ttmRegularGrossMinor,
                ttmRegularNetMinor = ttmRegularNetMinor,
                yocGrossBps = yocGrossBps,
                yocNetBps = yocNetBps,
                forward12mEstimatedGrossMinor = if (hasRegularTrailing) forwardEstGrossNative else null,
                forward12mEstimatedNetMinor = if (hasRegularTrailing) forwardEstNetNative else null,
                announcedOverridesCount = announcedOverridesCount,
            )
        }

        val trailingBuckets = trailingMonthKeys.map { ym ->
            val reg = trailingRegularByMonth[ym] ?: 0L
            val sp = trailingSpecialByMonth[ym] ?: 0L
            TrailingMonthDividendBucket(
                monthKey = ym,
                regularNetBaseMinor = reg,
                specialNetBaseMinor = sp,
                totalNetBaseMinor = reg + sp,
            )
        }

        val allForwardKeys = (forwardMonthKeys + forwardAnnouncedByMonth.keys + forwardEstimatedByMonth.keys)
            .distinct()
            .sorted()
        val forwardBuckets = allForwardKeys.map { ym ->
            val ann = forwardAnnouncedByMonth[ym] ?: 0L
            val est = forwardEstimatedByMonth[ym] ?: 0L
            ForwardMonthDividendBucket(
                monthKey = ym,
                announcedNetBaseMinor = ann,
                estimatedNetBaseMinor = est,
                totalNetBaseMinor = ann + est,
            )
        }
        val forwardActiveBuckets = forwardBuckets.filter { it.totalNetBaseMinor > 0L }
        val totalForecast12mNetBaseMinor = forwardActiveBuckets.sumOf { it.totalNetBaseMinor }

        return DividendCalendarResult(
            asOfDate = asOfDate,
            baseCurrency = normBase,
            totalReceived12mBaseMinor = totalReceived12mBaseMinor,
            totalForecast12mNetBaseMinor = totalForecast12mNetBaseMinor,
            trailing12mBuckets = trailingBuckets,
            forward12mBuckets = forwardBuckets,
            forwardActiveMonthBuckets = forwardActiveBuckets,
            yocSummaries = yocSummaries,
        )
    }

    private fun resolveFxRateMicros(
        fromCurrency: String,
        toCurrency: String,
        fxRatesMicros: Map<String, Long>,
    ): Long? {
        if (fromCurrency == toCurrency) return MoneyMath.FX_SCALE
        val directKey = "$fromCurrency/$toCurrency"
        fxRatesMicros[directKey]?.takeIf { it > 0L }?.let { return it }
        fxRatesMicros.entries.firstOrNull { it.key.equals(directKey, ignoreCase = true) }
            ?.value?.takeIf { it > 0L }?.let { return it }
        val inverseKey = "$toCurrency/$fromCurrency"
        val inv = fxRatesMicros[inverseKey]
            ?: fxRatesMicros.entries.firstOrNull { it.key.equals(inverseKey, ignoreCase = true) }?.value
        if (inv != null && inv > 0L) {
            return MoneyMath.mulDivHalfEven(MoneyMath.FX_SCALE, MoneyMath.FX_SCALE, inv)
        }
        return null
    }
}
