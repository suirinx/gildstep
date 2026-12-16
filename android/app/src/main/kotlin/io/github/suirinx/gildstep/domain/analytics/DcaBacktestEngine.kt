package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.ledger.CashFlowPoint
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyMath.toLongExactCompat
import io.github.suirinx.gildstep.model.TrackingMode
import java.math.BigInteger
import java.time.LocalDate
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.serialization.Serializable

/**
 * Supported periodic contribution schedules for historical DCA backtesting.
 */
@Serializable
enum class DcaBacktestFrequency(
    val labelZh: String,
    val labelEn: String,
) {
    WEEKLY("每周定投", "Weekly"),
    BIWEEKLY("双周定投", "Biweekly"),
    MONTHLY("每月定投", "Monthly");

    fun advanceDate(date: LocalDate): LocalDate = when (this) {
        WEEKLY -> date.plusWeeks(1)
        BIWEEKLY -> date.plusWeeks(2)
        MONTHLY -> date.plusMonths(1)
    }
}

/**
 * Single dated price + FX point used as input to [DcaBacktestEngine].
 */
@Serializable
data class HistoricalPricePoint(
    /** ISO date (`YYYY-MM-DD`). */
    val date: String,
    /** Unit price / NAV scaled by `PRICE_SCALE` (`1e6`). */
    val priceScaled: Long,
    /** FX rate converting `1 currency -> baseCurrency`, scaled by `FX_SCALE` (`1e6`). */
    val fxToBaseMicros: Long = MoneyMath.FX_SCALE,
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

        // Sort, deduplicate by date (keep latest entry per date), and drop invalid price/FX points
        val cleaned = input.priceSeries
            .asSequence()
            .filter { pt ->
                pt.priceScaled > 0L &&
                    (sameCurrency || pt.fxToBaseMicros > 0L) &&
                    runCatching { LocalDate.parse(pt.date) }.isSuccess
            }
            .associateBy { it.date }
            .values
            .sortedBy { it.date }

        if (cleaned.isEmpty() || (safeLumpSum == 0L && safePeriodic == 0L)) {
            return emptyResult(normCurrency, normBase, input.isHistoricalSample)
        }

        val lastDate = LocalDate.parse(cleaned.last().date)
        val windowStartDate = lastDate.minusYears(safeYears.toLong())
        val windowPoints = cleaned.filter { !LocalDate.parse(it.date).isBefore(windowStartDate) }
            .ifEmpty { cleaned }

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

        fun executePurchase(pt: HistoricalPricePoint, amountNativeMinor: Long, effectiveFx: Long) {
            if (amountNativeMinor <= 0L) return
            val feeMinor = MoneyMath.calcFeeMinor(amountNativeMinor, safeFeeBps)
            val netNativeMinor = (amountNativeMinor - feeMinor).coerceAtLeast(0L)
            if (netNativeMinor <= 0L) return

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
                    ?: return
            }

            totalSharesScaled += boughtShares
            totalInvestedNativeMinor += amountNativeMinor
            totalInvestedBaseMinor += baseMinor
            cashFlows += CashFlowPoint(date = pt.date, amountMinor = -baseMinor)
        }

        for (idx in windowPoints.indices) {
            val pt = windowPoints[idx]
            val ptDate = LocalDate.parse(pt.date)
            val effectiveFx = if (sameCurrency) MoneyMath.FX_SCALE else pt.fxToBaseMicros

            if (idx == 0 && safeLumpSum > 0L) {
                executePurchase(pt, safeLumpSum, effectiveFx)
            }

            if (safePeriodic > 0L && !ptDate.isBefore(nextScheduledDate)) {
                executePurchase(pt, safePeriodic, effectiveFx)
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
                    ?: valNativeMinor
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
        )
    }

    /**
     * Generates a deterministic curated weekly benchmark price series for offline DCA preview
     * when live historical market data has not been fetched yet. Always tagged `isHistoricalSample = true`.
     */
    fun buildRepresentativeSeries(
        presetId: String,
        years: Int = 3,
        endDate: LocalDate = LocalDate.of(2026, 12, 16),
    ): RepresentativePriceSeries {
        val safeYears = years.coerceIn(1, 10)
        val normPreset = presetId.trim().lowercase()

        data class PresetSpec(
            val id: String,
            val labelZh: String,
            val labelEn: String,
            val currency: String,
            val startPrice: Double,
            val annualDrift: Double,
            val cycleAmp1: Double,
            val cyclePeriodWeeks1: Double,
            val cycleAmp2: Double,
            val cyclePeriodWeeks2: Double,
            val phase: Double,
        )

        val spec = when (normPreset) {
            "nasdaq100", "ndx", "513100", "016532", "qqq" -> PresetSpec(
                id = "nasdaq100",
                labelZh = "纳斯达克100（离线参考样例）",
                labelEn = "Nasdaq-100 (Offline Sample)",
                currency = "CNY",
                startPrice = 1.00,
                annualDrift = 0.145,
                cycleAmp1 = 0.16,
                cyclePeriodWeeks1 = 112.0,
                cycleAmp2 = 0.055,
                cyclePeriodWeeks2 = 29.0,
                phase = 0.4,
            )

            "sp500", "spx", "513500", "050025", "voo", "spy" -> PresetSpec(
                id = "sp500",
                labelZh = "标普500（离线参考样例）",
                labelEn = "S&P 500 (Offline Sample)",
                currency = "CNY",
                startPrice = 1.00,
                annualDrift = 0.105,
                cycleAmp1 = 0.11,
                cyclePeriodWeeks1 = 128.0,
                cycleAmp2 = 0.04,
                cyclePeriodWeeks2 = 34.0,
                phase = 0.9,
            )

            "csi300", "hs300", "510300", "110020" -> PresetSpec(
                id = "csi300",
                labelZh = "沪深300（离线参考样例）",
                labelEn = "CSI 300 (Offline Sample)",
                currency = "CNY",
                startPrice = 4.00,
                annualDrift = 0.042,
                cycleAmp1 = 0.19,
                cyclePeriodWeeks1 = 136.0,
                cycleAmp2 = 0.06,
                cyclePeriodWeeks2 = 31.0,
                phase = 2.1,
            )

            "hstech", "513180", "012348" -> PresetSpec(
                id = "hstech",
                labelZh = "恒生科技（离线参考样例）",
                labelEn = "Hang Seng TECH (Offline Sample)",
                currency = "CNY",
                startPrice = 0.80,
                annualDrift = 0.065,
                cycleAmp1 = 0.26,
                cyclePeriodWeeks1 = 104.0,
                cycleAmp2 = 0.09,
                cyclePeriodWeeks2 = 23.0,
                phase = 2.6,
            )

            "gold", "au99.99", "518880", "000216", "gld" -> PresetSpec(
                id = "gold",
                labelZh = "现货黄金（离线参考样例）",
                labelEn = "Spot Gold (Offline Sample)",
                currency = "CNY",
                startPrice = 4.50,
                annualDrift = 0.088,
                cycleAmp1 = 0.065,
                cyclePeriodWeeks1 = 148.0,
                cycleAmp2 = 0.028,
                cyclePeriodWeeks2 = 37.0,
                phase = 0.2,
            )

            "dividend", "510880", "512890", "007466", "schd" -> PresetSpec(
                id = "dividend",
                labelZh = "红利低波（离线参考样例）",
                labelEn = "Low-Vol Dividend (Offline Sample)",
                currency = "CNY",
                startPrice = 1.20,
                annualDrift = 0.078,
                cycleAmp1 = 0.075,
                cyclePeriodWeeks1 = 120.0,
                cycleAmp2 = 0.025,
                cyclePeriodWeeks2 = 35.0,
                phase = 1.2,
            )

            else -> {
                val seed = (normPreset.hashCode() and 0x7FFF) / 32768.0
                PresetSpec(
                    id = normPreset.ifEmpty { "balanced" },
                    labelZh = "均衡宽基组合（离线参考样例）",
                    labelEn = "Balanced Index (Offline Sample)",
                    currency = "CNY",
                    startPrice = 1.50,
                    annualDrift = 0.075,
                    cycleAmp1 = 0.12,
                    cyclePeriodWeeks1 = 116.0,
                    cycleAmp2 = 0.04,
                    cyclePeriodWeeks2 = 28.0,
                    phase = seed * PI,
                )
            }
        }

        val startDate = endDate.minusYears(safeYears.toLong())
        val totalWeeks = safeYears * 52
        val points = ArrayList<HistoricalPricePoint>(totalWeeks + 1)

        for (w in 0..totalWeeks) {
            val d = startDate.plusWeeks(w.toLong())
            if (d.isAfter(endDate)) break
            val tYears = w.toDouble() / 52.0
            val trend = Math.pow(1.0 + spec.annualDrift, tYears)
            val wave1 = spec.cycleAmp1 * sin(2.0 * PI * w / spec.cyclePeriodWeeks1 + spec.phase)
            val wave2 = spec.cycleAmp2 * cos(2.0 * PI * w / spec.cyclePeriodWeeks2 + spec.phase * 0.7)
            val rawPrice = (spec.startPrice * trend * (1.0 + wave1 + wave2)).coerceAtLeast(0.10)
            val priceScaled = kotlin.math.round(rawPrice * MoneyMath.PRICE_SCALE.toDouble()).toLong()
                .coerceAtLeast(100_000L)
            points += HistoricalPricePoint(
                date = d.toString(),
                priceScaled = priceScaled,
                fxToBaseMicros = MoneyMath.FX_SCALE,
            )
        }

        return RepresentativePriceSeries(
            presetId = spec.id,
            labelZh = spec.labelZh,
            labelEn = spec.labelEn,
            currency = spec.currency,
            years = safeYears,
            points = points,
            isHistoricalSample = true,
        )
    }

    private fun emptyResult(
        currency: String,
        baseCurrency: String,
        isHistoricalSample: Boolean,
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
    )
}
