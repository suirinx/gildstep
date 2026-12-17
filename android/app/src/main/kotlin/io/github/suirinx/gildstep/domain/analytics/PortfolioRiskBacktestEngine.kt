package io.github.suirinx.gildstep.domain.analytics

import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Pure deterministic **Portfolio Risk & Backtest Engine** (Round 5 Batch 5, Pro P9).
 *
 * Strictly distinguishes:
 * - `ACTUAL_HISTORICAL_PORTFOLIO`: Computed from user's real dated net-worth / TWR series (zero lookahead).
 * - `CURRENT_WEIGHTS_SIMULATION`: Hypothetical constant-weight simulation with mandatory bilingual anti-lookahead disclaimer.
 */
object PortfolioRiskBacktestEngine {

    enum class BacktestMethodology {
        ACTUAL_HISTORICAL_PORTFOLIO,
        CURRENT_WEIGHTS_SIMULATION,
    }

    data class BacktestPoint(
        val dateIso: String,
        val portfolioIndex: Double, // Base = 100.0
        val benchmarkIndex: Double?, // Base = 100.0 when benchmark aligned
        val drawdownBps: Int, // <= 0
    )

    data class MaxDrawdownDetail(
        val depthBps: Int, // <= 0 (e.g. -1850 = -18.50%)
        val peakDate: String?,
        val troughDate: String?,
        val recoveryDate: String?,
    )

    data class PortfolioRiskResult(
        val methodology: BacktestMethodology,
        val benchmarkCode: String,
        val benchmarkLabelZh: String,
        val benchmarkLabelEn: String,
        val startDate: String?,
        val endDate: String?,
        val sampleDays: Int,
        val isAvailable: Boolean,
        val unavailableReasonZh: String? = null,
        val unavailableReasonEn: String? = null,
        val disclaimerZh: String,
        val disclaimerEn: String,
        val cumulativeReturnBps: Int = 0,
        val benchmarkReturnBps: Int? = null,
        val cagrBps: Int = 0,
        val annualizedVolatilityBps: Int = 0,
        val sharpeRatioX100: Int = 0, // e.g. 125 = 1.25
        val trackingErrorBps: Int? = null,
        val informationRatioX100: Int? = null,
        val maxDrawdown: MaxDrawdownDetail = MaxDrawdownDetail(0, null, null, null),
        val series: List<BacktestPoint> = emptyList(),
    )

    const val ACTUAL_DISCLAIMER_ZH = "基于账本真实历史净值曲线统计，已剔除大额外部转入/转出干扰。"
    const val ACTUAL_DISCLAIMER_EN = "Computed from real historical ledger valuations, excluding external cash flows."
    const val SIMULATION_DISCLAIMER_ZH = "注意：此为“按当前持仓权重回溯历史行情”的模拟结果，存在前视偏差与幸存者偏差，不代表历史真实收益。"
    const val SIMULATION_DISCLAIMER_EN = "Warning: Current-weights simulation back-projects today's allocation onto past prices (subject to lookahead & survivorship bias)."

    data class DatedPortfolioValue(
        val dateIso: String,
        val totalValueBase: Double,
        /** Net external cash added (+) or withdrawn (-) on this date in base currency units. */
        val netExternalCashFlowBase: Double = 0.0,
    )

    /**
     * Round 6 H-07 (R6-23, R6-24):
     * Cashflow-adjusted Time-Weighted Return (TWR) risk & backtest evaluator.
     * - Pure external deposits (`V_t == V_{t-1} + CF_t`) yield `r_t = 0.0` (0.00% fake investment gain!).
     * - Historical dates are evaluated strictly from point-in-time historical snapshots passed in by caller.
     */
    fun evaluateWithCashFlows(
        methodology: BacktestMethodology,
        snapshots: List<DatedPortfolioValue>,
        benchmarkSeries: List<Pair<String, Double>> = emptyList(),
        benchmarkCode: String = "NDX",
        benchmarkLabelZh: String = "纳斯达克 100",
        benchmarkLabelEn: String = "Nasdaq-100",
        riskFreeRateAnnual: Double = 0.02,
    ): PortfolioRiskResult {
        val sorted = snapshots
            .filter { it.totalValueBase > 0.0 && it.dateIso.length >= 10 }
            .sortedBy { it.dateIso }
            .distinctBy { it.dateIso }

        if (sorted.size < 2) {
            return evaluate(
                methodology = methodology,
                portfolioNavSeries = sorted.map { it.dateIso to it.totalValueBase },
                benchmarkSeries = benchmarkSeries,
                benchmarkCode = benchmarkCode,
                benchmarkLabelZh = benchmarkLabelZh,
                benchmarkLabelEn = benchmarkLabelEn,
                riskFreeRateAnnual = riskFreeRateAnnual,
            )
        }

        // Chain daily cashflow-adjusted TWR unit NAV starting at 100.0
        val twrSeries = mutableListOf<Pair<String, Double>>()
        var navUnit = 100.0
        twrSeries += sorted.first().dateIso to navUnit
        for (i in 1 until sorted.size) {
            val prev = sorted[i - 1]
            val cur = sorted[i]
            val denom = prev.totalValueBase + cur.netExternalCashFlowBase.coerceAtLeast(0.0)
            val subReturn = if (denom > 1e-6) {
                (cur.totalValueBase - prev.totalValueBase - cur.netExternalCashFlowBase) / denom
            } else {
                0.0
            }
            val safeReturn = subReturn.coerceIn(-0.99, 10.0)
            navUnit *= (1.0 + safeReturn)
            twrSeries += cur.dateIso to navUnit.coerceAtLeast(0.01)
        }

        return evaluate(
            methodology = methodology,
            portfolioNavSeries = twrSeries,
            benchmarkSeries = benchmarkSeries,
            benchmarkCode = benchmarkCode,
            benchmarkLabelZh = benchmarkLabelZh,
            benchmarkLabelEn = benchmarkLabelEn,
            riskFreeRateAnnual = riskFreeRateAnnual,
        )
    }

    fun evaluate(
        methodology: BacktestMethodology,
        portfolioNavSeries: List<Pair<String, Double>>, // sorted (dateIso, positive nav/value)
        benchmarkSeries: List<Pair<String, Double>> = emptyList(),
        benchmarkCode: String = "NDX",
        benchmarkLabelZh: String = "纳斯达克 100",
        benchmarkLabelEn: String = "Nasdaq-100",
        riskFreeRateAnnual: Double = 0.02,
    ): PortfolioRiskResult {
        val discZh = if (methodology == BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO) ACTUAL_DISCLAIMER_ZH else SIMULATION_DISCLAIMER_ZH
        val discEn = if (methodology == BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO) ACTUAL_DISCLAIMER_EN else SIMULATION_DISCLAIMER_EN

        val clean = portfolioNavSeries
            .filter { it.second > 0.0 && it.first.length >= 10 }
            .sortedBy { it.first }
            .distinctBy { it.first }

        if (clean.size < 2) {
            return PortfolioRiskResult(
                methodology = methodology,
                benchmarkCode = benchmarkCode,
                benchmarkLabelZh = benchmarkLabelZh,
                benchmarkLabelEn = benchmarkLabelEn,
                startDate = clean.firstOrNull()?.first,
                endDate = clean.lastOrNull()?.first,
                sampleDays = clean.size,
                isAvailable = false,
                unavailableReasonZh = "至少需要 2 个有效历史交易日净值样本才能计算波动率与最大回撤。",
                unavailableReasonEn = "At least 2 dated valuation points are required to compute risk metrics.",
                disclaimerZh = discZh,
                disclaimerEn = discEn,
            )
        }

        val benchClean = benchmarkSeries
            .filter { it.second > 0.0 && it.first.length >= 10 }
            .sortedBy { it.first }
            .distinctBy { it.first }
        val benchMap = benchClean.associate { it.first to it.second }
        val firstBenchValue = clean.firstNotNullOfOrNull { benchMap[it.first] } ?: benchClean.firstOrNull()?.second

        val baseVal = clean.first().second
        var runningPeak = 100.0
        var runningPeakDate = clean.first().first
        var maxDdRatio = 0.0
        var ddPeakDate: String? = null
        var ddTroughDate: String? = null
        var ddRecoveryDate: String? = null
        var troughIdx = -1

        val points = mutableListOf<BacktestPoint>()
        var lastBenchIdx: Double? = null
        for ((idx, pair) in clean.withIndex()) {
            val (date, nav) = pair
            val pIdx = (nav / baseVal) * 100.0
            if (pIdx > runningPeak) {
                runningPeak = pIdx
                runningPeakDate = date
            }
            val ddRatio = if (runningPeak > 0.0) (pIdx - runningPeak) / runningPeak else 0.0
            if (ddRatio < maxDdRatio) {
                maxDdRatio = ddRatio
                ddPeakDate = runningPeakDate
                ddTroughDate = date
                troughIdx = idx
            }
            val bRaw = benchMap[date]
            val bIdx = if (bRaw != null && firstBenchValue != null && firstBenchValue > 0.0) {
                ((bRaw / firstBenchValue) * 100.0).also { lastBenchIdx = it }
            } else {
                lastBenchIdx
            }
            points += BacktestPoint(
                dateIso = date,
                portfolioIndex = pIdx,
                benchmarkIndex = bIdx,
                drawdownBps = (ddRatio * 10_000.0).roundToInt(),
            )
        }

        if (troughIdx >= 0 && ddPeakDate != null) {
            val peakIdxVal = points.firstOrNull { it.dateIso == ddPeakDate }?.portfolioIndex ?: 100.0
            for (i in (troughIdx + 1) until points.size) {
                if (points[i].portfolioIndex >= peakIdxVal - 1e-6) {
                    ddRecoveryDate = points[i].dateIso
                    break
                }
            }
        }

        val dailyReturns = mutableListOf<Double>()
        val excessReturns = mutableListOf<Double>()
        for (i in 1 until points.size) {
            val prev = points[i - 1]
            val cur = points[i]
            val rP = (cur.portfolioIndex / prev.portfolioIndex) - 1.0
            dailyReturns += rP
            val prevB = prev.benchmarkIndex
            val curB = cur.benchmarkIndex
            if (prevB != null && curB != null && prevB > 0.0) {
                val rB = (curB / prevB) - 1.0
                excessReturns += (rP - rB)
            }
        }

        val startDate = clean.first().first
        val endDate = clean.last().first
        val calendarDays = runCatching {
            ChronoUnit.DAYS.between(LocalDate.parse(startDate.take(10)), LocalDate.parse(endDate.take(10))).coerceAtLeast(1L)
        }.getOrDefault((clean.size - 1).coerceAtLeast(1).toLong())
        val years = (calendarDays.toDouble() / 365.25).coerceAtLeast(1.0 / 365.25)

        val totalMultiple = points.last().portfolioIndex / 100.0
        val cumReturnBps = ((totalMultiple - 1.0) * 10_000.0).roundToInt()
        val cagr = if (years >= 0.08 && totalMultiple > 0.0) {
            totalMultiple.pow(1.0 / years) - 1.0
        } else {
            totalMultiple - 1.0
        }
        val cagrBps = (cagr * 10_000.0).roundToInt()

        val annVol = stdDevSample(dailyReturns) * sqrt(252.0)
        val annVolBps = (annVol * 10_000.0).roundToInt()
        val sharpe = if (annVol > 1e-6) (cagr - riskFreeRateAnnual) / annVol else 0.0

        val benchReturnBps = points.last().benchmarkIndex?.let { ((it / 100.0 - 1.0) * 10_000.0).roundToInt() }
        val te = if (excessReturns.size >= 2) stdDevSample(excessReturns) * sqrt(252.0) else null
        val teBps = te?.let { (it * 10_000.0).roundToInt() }
        val irX100 = if (te != null && te > 1e-6 && benchReturnBps != null) {
            val meanExcessAnn = (excessReturns.average()) * 252.0
            ((meanExcessAnn / te) * 100.0).roundToInt()
        } else null

        return PortfolioRiskResult(
            methodology = methodology,
            benchmarkCode = benchmarkCode,
            benchmarkLabelZh = benchmarkLabelZh,
            benchmarkLabelEn = benchmarkLabelEn,
            startDate = startDate,
            endDate = endDate,
            sampleDays = clean.size,
            isAvailable = true,
            disclaimerZh = discZh,
            disclaimerEn = discEn,
            cumulativeReturnBps = cumReturnBps,
            benchmarkReturnBps = benchReturnBps,
            cagrBps = cagrBps,
            annualizedVolatilityBps = annVolBps,
            sharpeRatioX100 = (sharpe * 100.0).roundToInt(),
            trackingErrorBps = teBps,
            informationRatioX100 = irX100,
            maxDrawdown = MaxDrawdownDetail(
                depthBps = (maxDdRatio * 10_000.0).roundToInt(),
                peakDate = ddPeakDate,
                troughDate = ddTroughDate,
                recoveryDate = ddRecoveryDate,
            ),
            series = points,
        )
    }

    private fun stdDevSample(values: List<Double>): Double {
        if (values.size < 2) return 0.0
        val mean = values.average()
        var sumSq = 0.0
        for (v in values) {
            val d = v - mean
            sumSq += d * d
        }
        return sqrt(abs(sumSq / (values.size - 1)))
    }
}
