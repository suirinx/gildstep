package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.ledger.CashFlowPoint
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyMath.toLongExactCompat
import io.github.suirinx.gildstep.model.TrackingMode
import java.math.BigInteger
import java.time.LocalDate
import kotlinx.serialization.Serializable

/**
 * Supported periodic contribution schedules for historical DCA backtesting.
 */
@Serializable
enum class DcaBacktestFrequency(
    val labelZh: String,
    val labelEn: String,
) {
    DAILY_TRADING_DAY("每个交易日", "Each Trading Day"),
    WEEKLY("每周定投", "Weekly"),
    BIWEEKLY("双周定投", "Biweekly"),
    MONTHLY("每月定投", "Monthly");

    fun advanceDate(date: LocalDate): LocalDate = when (this) {
        DAILY_TRADING_DAY -> date.plusDays(1)
        WEEKLY -> date.plusWeeks(1)
        BIWEEKLY -> date.plusWeeks(2)
        MONTHLY -> date.plusMonths(1)
    }
}

/**
 * Single dated price + optional FX point used as input to [DcaBacktestEngine].
 * When `currency != baseCurrency`, [fxToBaseMicros] MUST be a valid positive historical FX rate;
 * missing cross-currency FX fails closed instead of falling back 1:1 (P0-04).
 */
@Serializable
data class HistoricalPricePoint(
    /** ISO date (`YYYY-MM-DD`). */
    val date: String,
    /** Unit price / NAV scaled by `PRICE_SCALE` (`1e6`). */
    val priceScaled: Long,
    /** FX rate converting `1 currency -> baseCurrency`, scaled by `FX_SCALE` (`1e6`), or `null` if unavailable. */
    val fxToBaseMicros: Long? = null,
)

/**
 * Single point along the backtested DCA invested-vs-value equity curve.
 */
@Serializable
data class DcaCurvePoint(
    val date: String,
    val investedBaseMinor: Long,
    val valueBaseMinor: Long,
)

/**
 * Deterministic curated offline benchmark series container, always flagged [isHistoricalSample] = `true`.
 */
@Serializable
data class RepresentativePriceSeries(
    val presetId: String,
    val labelZh: String,
    val labelEn: String,
    val currency: String,
    val years: Int,
    val points: List<HistoricalPricePoint>,
    val isHistoricalSample: Boolean = true,
)

/**
 * Input parameters for [DcaBacktestEngine.runBacktest].
 */
@Serializable
data class DcaBacktestInput(
    /** Optional initial lump sum invested on day 0, in [currency] minor units. */
    val initialLumpSumMinor: Long = 0L,
    /** Periodic installment invested on each scheduled period, in [currency] minor units. */
    val periodicAmountMinor: Long,
    val frequency: DcaBacktestFrequency = DcaBacktestFrequency.MONTHLY,
    /** Trailing lookback window in years (`1`, `2`, `3`, `5`, `10`). */
    val windowYears: Int = 3,
    val priceSeries: List<HistoricalPricePoint>,
    val currency: String = "CNY",
    val baseCurrency: String = "CNY",
    /** Optional buy-side transaction fee in bps (`0..1000`). */
    val feeBps: Int = 0,
    /** Whether [priceSeries] is an offline representative sample rather than fetched market history. */
    val isHistoricalSample: Boolean = false,
)

/**
 * Pure fixed-scale DCA backtest output summary + equity curve.
 */
@Serializable
data class DcaBacktestResult(
    val totalInvestedBaseMinor: Long,
    val endingValueBaseMinor: Long,
    val totalProfitBaseMinor: Long,
    val simpleReturnBps: Int,
    /** Annualized XIRR in bps computed via [ReturnsCalculator.computeXirr], or `null` if unavailable. */
    val xirrAnnualizedBps: Int?,
    /**
     * Peak-to-trough time-weighted maximum drawdown magnitude in basis points (`0..10_000`,
     * e.g. `2350` represents a `23.50%` maximum drawdown).
     */
    val maxDrawdownBps: Int,
    val installmentCount: Int,
    val totalSharesScaled: Long,
    val averageCostPriceScaled: Long,
    val endingPriceScaled: Long,
    val startDate: String,
    val endDate: String,
    val currency: String,
    val baseCurrency: String,
    val isHistoricalSample: Boolean,
    val curvePoints: List<DcaCurvePoint>,
    val missingFx: Boolean = false,
    val isUnavailable: Boolean = false,
    val unavailableReasonZh: String? = null,
    val unavailableReasonEn: String? = null,
    val dataQuality: DataQuality = DataQuality.CONFIRMED,
)

/**
 * Pure deterministic fixed-scale (`BigInteger` + `MoneyMath`) Dollar-Cost-Averaging backtest engine.
 *
 * - Shares use `QTY_SCALE = 1e8`, prices use `PRICE_SCALE = 1e6`, FX uses `FX_SCALE = 1e6`,
 *   all monetary amounts use minor units (`MoneyMath.currencyMinorFactor`).
 * - Reuses [ReturnsCalculator.computeXirr] for annualized XIRR.
 * - Computes GIPS/TWR wealth-index maximum drawdown so fresh periodic contributions NEVER mask true drawdowns.
 */
object DcaBacktestEngine {

    private val PRICE_SCALE_BI = BigInteger.valueOf(MoneyMath.PRICE_SCALE)
    private val QTY_SCALE_BI = BigInteger.valueOf(MoneyMath.QTY_SCALE)
    private val BPS_SCALE_BI = BigInteger.valueOf(MoneyMath.BPS_SCALE)

    fun runBacktest(
        initialLumpSumMinor: Long = 0L,
        periodicAmountMinor: Long,
        frequency: DcaBacktestFrequency = DcaBacktestFrequency.MONTHLY,
        windowYears: Int = 3,
        priceSeries: List<HistoricalPricePoint>,
        currency: String = "CNY",
        baseCurrency: String = "CNY",
        feeBps: Int = 0,
        isHistoricalSample: Boolean = false,
    ): DcaBacktestResult = runBacktest(
        DcaBacktestInput(
            initialLumpSumMinor = initialLumpSumMinor,
            periodicAmountMinor = periodicAmountMinor,
            frequency = frequency,
            windowYears = windowYears,
            priceSeries = priceSeries,
            currency = currency,
            baseCurrency = baseCurrency,
            feeBps = feeBps,
            isHistoricalSample = isHistoricalSample,
        ),
    )

    fun runBacktest(input: DcaBacktestInput): DcaBacktestResult {
        val normCurrency = input.currency.trim().uppercase().ifEmpty { "CNY" }
        val normBase = input.baseCurrency.trim().uppercase().ifEmpty { normCurrency }
        val sameCurrency = normCurrency == normBase
        val safeLumpSum = input.initialLumpSumMinor.coerceAtLeast(0L)
        val safePeriodic = input.periodicAmountMinor.coerceAtLeast(0L)
        val safeFeeBps = input.feeBps.coerceIn(0, 1_000)
        val safeYears = input.windowYears.coerceIn(1, 30)

        // Sort, deduplicate by date (keep latest entry per date), and drop invalid price dates
        val validPricePoints = input.priceSeries
            .asSequence()
            .filter { pt ->
                pt.priceScaled > 0L && runCatching { LocalDate.parse(pt.date) }.isSuccess
            }
            .associateBy { it.date }
            .values
            .sortedBy { it.date }

        if (validPricePoints.isEmpty() || (safeLumpSum == 0L && safePeriodic == 0L)) {
            return emptyResult(
                currency = normCurrency,
                baseCurrency = normBase,
                isHistoricalSample = input.isHistoricalSample,
                isUnavailable = true,
                unavailableReasonZh = "历史行情数据不足，暂无法计算定投回测。",
                unavailableReasonEn = "Insufficient historical price data to compute DCA backtest.",
            )
        }

        val lastDate = LocalDate.parse(validPricePoints.last().date)
        val windowStartDate = lastDate.minusYears(safeYears.toLong())
        val windowPoints = validPricePoints.filter { !LocalDate.parse(it.date).isBefore(windowStartDate) }
            .ifEmpty { validPricePoints }

        // P0-04: Fail closed whenever cross-currency historical FX is missing — NEVER fall back 1:1!
        if (!sameCurrency && windowPoints.any { it.fxToBaseMicros == null || it.fxToBaseMicros <= 0L }) {
            return emptyResult(
                currency = normCurrency,
                baseCurrency = normBase,
                isHistoricalSample = input.isHistoricalSample,
                missingFx = true,
                isUnavailable = true,
                unavailableReasonZh = "缺少 $normCurrency/$normBase 历史汇率，无法将外币定投回测换算为 $normBase。",
                unavailableReasonEn = "Missing $normCurrency/$normBase historical FX rate; cannot convert backtest into $normBase.",
            )
        }

        val currencyFactorBi = BigInteger.valueOf(MoneyMath.currencyMinorFactor(normCurrency))
        var totalSharesScaled = 0L
        var totalInvestedNativeMinor = 0L
        var totalInvestedBaseMinor = 0L
        var installmentCount = 0

        val cashFlows = mutableListOf<CashFlowPoint>()
        val curvePoints = mutableListOf<DcaCurvePoint>()

        var nextScheduledDate = LocalDate.parse(windowPoints.first().date)
        var peakWealthBi: BigInteger? = null
        var maxDrawdownBps = 0

        fun executePurchase(pt: HistoricalPricePoint, amountNativeMinor: Long, effectiveFx: Long): Boolean {
            if (amountNativeMinor <= 0L) return true
            val feeMinor = MoneyMath.calcFeeMinor(amountNativeMinor, safeFeeBps)
            val netNativeMinor = (amountNativeMinor - feeMinor).coerceAtLeast(0L)
            if (netNativeMinor <= 0L) return true

            // shares (QTY_SCALE) = (netNativeMinor / currencyFactor) / (priceScaled / PRICE_SCALE) * QTY_SCALE
            val num = BigInteger.valueOf(netNativeMinor)
                .multiply(PRICE_SCALE_BI)
                .multiply(QTY_SCALE_BI)
            val denom = BigInteger.valueOf(pt.priceScaled).multiply(currencyFactorBi)
            val boughtShares = MoneyMath.mulDivHalfEven(num, BigInteger.ONE, denom).toLongExactCompat()

            val baseMinor = if (sameCurrency) {
                amountNativeMinor
            } else {
                MoneyMath.convertCurrencyMinor(amountNativeMinor, normCurrency, normBase, effectiveFx)
                    ?: return false
            }

            totalSharesScaled += boughtShares
            totalInvestedNativeMinor += amountNativeMinor
            totalInvestedBaseMinor += baseMinor
            cashFlows += CashFlowPoint(date = pt.date, amountMinor = -baseMinor)
            return true
        }

        for (idx in windowPoints.indices) {
            val pt = windowPoints[idx]
            val ptDate = LocalDate.parse(pt.date)
            val effectiveFx = if (sameCurrency) {
                MoneyMath.FX_SCALE
            } else {
                pt.fxToBaseMicros ?: return emptyResult(
                    currency = normCurrency,
                    baseCurrency = normBase,
                    isHistoricalSample = input.isHistoricalSample,
                    missingFx = true,
                    isUnavailable = true,
                    unavailableReasonZh = "缺少 $normCurrency/$normBase 历史汇率，无法完成换算。",
                    unavailableReasonEn = "Missing $normCurrency/$normBase historical FX rate.",
                )
            }

            if (idx == 0 && safeLumpSum > 0L) {
                if (!executePurchase(pt, safeLumpSum, effectiveFx)) {
                    return emptyResult(
                        currency = normCurrency,
                        baseCurrency = normBase,
                        isHistoricalSample = input.isHistoricalSample,
                        missingFx = true,
                        isUnavailable = true,
                        unavailableReasonZh = "外币汇率换算失败，无法完成回测。",
                        unavailableReasonEn = "Cross-currency FX conversion failed.",
                    )
                }
            }

            if (safePeriodic > 0L && !ptDate.isBefore(nextScheduledDate)) {
                if (!executePurchase(pt, safePeriodic, effectiveFx)) {
                    return emptyResult(
                        currency = normCurrency,
                        baseCurrency = normBase,
                        isHistoricalSample = input.isHistoricalSample,
                        missingFx = true,
                        isUnavailable = true,
                        unavailableReasonZh = "外币汇率换算失败，无法完成回测。",
                        unavailableReasonEn = "Cross-currency FX conversion failed.",
                    )
                }
                installmentCount += 1
                while (!nextScheduledDate.isAfter(ptDate)) {
                    nextScheduledDate = input.frequency.advanceDate(nextScheduledDate)
                }
            }

            val valNativeMinor = MoneyMath.calcGrossMinor(totalSharesScaled, pt.priceScaled, normCurrency)
            val valBaseMinor = if (sameCurrency) {
                valNativeMinor
            } else {
                MoneyMath.convertCurrencyMinor(valNativeMinor, normCurrency, normBase, effectiveFx)
                    ?: return emptyResult(
                        currency = normCurrency,
                        baseCurrency = normBase,
                        isHistoricalSample = input.isHistoricalSample,
                        missingFx = true,
                        isUnavailable = true,
                        unavailableReasonZh = "缺少 $normCurrency/$normBase 历史汇率，无法换算期末市值。",
                        unavailableReasonEn = "Missing $normCurrency/$normBase historical FX rate for valuation.",
                    )
            }

            if (totalSharesScaled > 0L) {
                val wealthBi = BigInteger.valueOf(pt.priceScaled)
                    .multiply(BigInteger.valueOf(effectiveFx))
                val currentPeak = peakWealthBi
                if (currentPeak == null || wealthBi > currentPeak) {
                    peakWealthBi = wealthBi
                } else if (currentPeak.signum() > 0) {
                    val ddBps = MoneyMath.mulDivHalfEven(
                        currentPeak.subtract(wealthBi),
                        BPS_SCALE_BI,
                        currentPeak,
                    ).toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                    if (ddBps > maxDrawdownBps) {
                        maxDrawdownBps = ddBps
                    }
                }
            }

            curvePoints += DcaCurvePoint(
                date = pt.date,
                investedBaseMinor = totalInvestedBaseMinor,
                valueBaseMinor = valBaseMinor,
            )
        }

        val endingValueBaseMinor = curvePoints.lastOrNull()?.valueBaseMinor ?: 0L
        val totalProfitBaseMinor = endingValueBaseMinor - totalInvestedBaseMinor
        val simpleReturnBps = MoneyMath.calcReturnBps(totalProfitBaseMinor, totalInvestedBaseMinor) ?: 0
        val avgCostPriceScaled = if (totalSharesScaled > 0L) {
            MoneyMath.calcAvgUnitPriceScaled(totalInvestedNativeMinor, totalSharesScaled, normCurrency)
        } else {
            0L
        }

        val xirrCashFlows = if (endingValueBaseMinor > 0L) {
            cashFlows + CashFlowPoint(date = windowPoints.last().date, amountMinor = endingValueBaseMinor)
        } else {
            cashFlows
        }
        val xirrResult = ReturnsCalculator.computeXirr(
            trackingMode = TrackingMode.TRANSACTIONS_FULL,
            hasCompleteExternalCashflowHistory = true,
            cashFlows = xirrCashFlows,
        )

        return DcaBacktestResult(
            totalInvestedBaseMinor = totalInvestedBaseMinor,
            endingValueBaseMinor = endingValueBaseMinor,
            totalProfitBaseMinor = totalProfitBaseMinor,
            simpleReturnBps = simpleReturnBps,
            xirrAnnualizedBps = if (xirrResult.available) xirrResult.xirrBps else null,
            maxDrawdownBps = maxDrawdownBps,
            installmentCount = installmentCount,
            totalSharesScaled = totalSharesScaled,
            averageCostPriceScaled = avgCostPriceScaled,
            endingPriceScaled = windowPoints.last().priceScaled,
            startDate = windowPoints.first().date,
            endDate = windowPoints.last().date,
            currency = normCurrency,
            baseCurrency = normBase,
            isHistoricalSample = input.isHistoricalSample,
            curvePoints = curvePoints,
            missingFx = false,
            isUnavailable = false,
            dataQuality = if (input.isHistoricalSample) DataQuality.CACHED else DataQuality.CONFIRMED,
        )
    }

    private fun emptyResult(
        currency: String,
        baseCurrency: String,
        isHistoricalSample: Boolean,
        missingFx: Boolean = false,
        isUnavailable: Boolean = true,
        unavailableReasonZh: String? = null,
        unavailableReasonEn: String? = null,
    ): DcaBacktestResult = DcaBacktestResult(
        totalInvestedBaseMinor = 0L,
        endingValueBaseMinor = 0L,
        totalProfitBaseMinor = 0L,
        simpleReturnBps = 0,
        xirrAnnualizedBps = null,
        maxDrawdownBps = 0,
        installmentCount = 0,
        totalSharesScaled = 0L,
        averageCostPriceScaled = 0L,
        endingPriceScaled = 0L,
        startDate = "",
        endDate = "",
        currency = currency,
        baseCurrency = baseCurrency,
        isHistoricalSample = isHistoricalSample,
        curvePoints = emptyList(),
        missingFx = missingFx,
        isUnavailable = isUnavailable,
        unavailableReasonZh = unavailableReasonZh,
        unavailableReasonEn = unavailableReasonEn,
        dataQuality = DataQuality.UNAVAILABLE,
    )
}
