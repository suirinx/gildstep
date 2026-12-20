package io.github.suirinx.gildstep.domain.ledger

import androidx.compose.runtime.Immutable
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToInt

@Immutable
data class DailyValuationPoint(
    val date: String,
    val closingNetWorthMinor: Long,
    val bodExternalCashflowMinor: Long = 0L,
)

@Immutable
data class DailyAssetContribution(
    val assetId: String,
    val symbol: String,
    val name: String,
    val pnlBaseMinor: Long,
    val weightBps: Int? = null,
)

@Immutable
data class ReturnCalendarDay(
    val date: String,
    val pnlMinor: Long,
    val returnBps: Int?,
    val closingNetWorthMinor: Long,
    val assetContributions: List<DailyAssetContribution> = emptyList(),
)

@Immutable
data class ReturnCalendarMonth(
    val yearMonth: String,
    val monthPnlMinor: Long,
    val monthReturnBps: Int?,
    val winDays: Int,
    val lossDays: Int,
    val days: List<ReturnCalendarDay>,
)

data class CashFlowPoint(
    val date: String,
    /** Negative = cash invested (outflow from wallet into portfolio); Positive = withdrawal / ending value. */
    val amountMinor: Long,
)

data class XirrResult(
    val available: Boolean,
    val xirrBps: Int?,
    val reasonCode: String?,
    val explanationZh: String?,
    val explanationEn: String?,
)

/**
 * Pure deterministic return engine: Forward TWR, Cash-Flow-Complete XIRR, and unlimited PnL Calendar.
 */
object ReturnsCalculator {

    const val REASON_INCOMPLETE_CASHFLOW_HISTORY = "INCOMPLETE_CASHFLOW_HISTORY"
    const val REASON_INSUFFICIENT_DATA = "INSUFFICIENT_DATA"

    /**
     * Computes forward Time-Weighted Return (TWR) in basis points (`100 bps = 1.00%`).
     */
    fun computeTwrBps(points: List<DailyValuationPoint>): Int? {
        if (points.size < 2) return null
        val sorted = points.sortedBy { it.date }
        var cumulativeFactor = 1.0
        var linkedPeriods = 0

        for (i in 1 until sorted.size) {
            val prevClose = sorted[i - 1].closingNetWorthMinor
            val curr = sorted[i]
            val denom = prevClose + curr.bodExternalCashflowMinor
            if (denom <= 0L) continue
            val periodPnl = curr.closingNetWorthMinor - denom
            val periodFactor = 1.0 + (periodPnl.toDouble() / denom.toDouble())
            if (periodFactor <= 0.0) return -10_000
            cumulativeFactor *= periodFactor
            linkedPeriods += 1
        }
        if (linkedPeriods == 0) return null
        return ((cumulativeFactor - 1.0) * 10_000.0).roundToInt()
    }

    /**
     * Computes XIRR only when tracking mode & cash flow history are complete.
     * Under `holdings_snapshot` or `balance_only` with incomplete cash flows, strictly hides XIRR
     * with a plain-language explanation (Spec §4.3 & `docs/financial-golden-vectors.json`).
     */
    fun computeXirr(
        trackingMode: TrackingMode,
        hasCompleteExternalCashflowHistory: Boolean,
        cashFlows: List<CashFlowPoint>,
    ): XirrResult {
        if (!hasCompleteExternalCashflowHistory || trackingMode != TrackingMode.TRANSACTIONS_FULL) {
            return XirrResult(
                available = false,
                xirrBps = null,
                reasonCode = REASON_INCOMPLETE_CASHFLOW_HISTORY,
                explanationZh = "当前账户采用持仓快照或余额记录模式，缺少完整资金进出流水，暂不展示年化内部收益率（XIRR），以免产生误导。",
                explanationEn = "XIRR is hidden because this account uses snapshot or balance tracking without complete cash-flow history.",
            )
        }
        val nonZero = cashFlows.filter { it.amountMinor != 0L }.sortedBy { it.date }
        val hasNeg = nonZero.any { it.amountMinor < 0L }
        val hasPos = nonZero.any { it.amountMinor > 0L }
        if (nonZero.size < 2 || !hasNeg || !hasPos) {
            return XirrResult(
                available = false,
                xirrBps = null,
                reasonCode = REASON_INSUFFICIENT_DATA,
                explanationZh = "资金流水记录较少，暂无法计算年化内部收益率（XIRR）。",
                explanationEn = "Not enough dated cash flows yet to compute annualized XIRR.",
            )
        }

        val startDate = LocalDate.parse(nonZero.first().date)
        val parsed = nonZero.map { cf ->
            val days = ChronoUnit.DAYS.between(startDate, LocalDate.parse(cf.date)).toDouble()
            (days / 365.0) to cf.amountMinor.toDouble()
        }
        if (parsed.last().first <= 0.0) {
            return XirrResult(
                available = false,
                xirrBps = null,
                reasonCode = REASON_INSUFFICIENT_DATA,
                explanationZh = "持仓周期不足一天，暂不展示年化收益率。",
                explanationEn = "Holding horizon is under one day; annualized XIRR is not shown yet.",
            )
        }

        val solvedRate = solveXirrRate(parsed)
        return if (solvedRate != null && solvedRate.isFinite()) {
            XirrResult(
                available = true,
                xirrBps = (solvedRate * 10_000.0).roundToInt(),
                reasonCode = null,
                explanationZh = null,
                explanationEn = null,
            )
        } else {
            XirrResult(
                available = false,
                xirrBps = null,
                reasonCode = REASON_INSUFFICIENT_DATA,
                explanationZh = "当前现金流形态暂无法收敛出稳定的年化收益率。",
                explanationEn = "Unable to converge on a stable annualized XIRR for the current cash-flow series.",
            )
        }
    }

    /**
     * Builds full-history daily & monthly PnL Calendar with zero 12-month truncation (P0-07).
     *
     * Monthly return rate (`monthReturnBps`) is computed via compounded daily Time-Weighted Return
     * (`Π(1 + dayPnl / (prevClose + bodExternalCashflow)) - 1`), so mid-month deposits/withdrawals
     * NEVER distort monthly return rates.
     */
    fun buildReturnCalendar(
        points: List<DailyValuationPoint>,
        dailyContributionsByDate: Map<String, List<DailyAssetContribution>> = emptyMap(),
    ): List<ReturnCalendarMonth> {
        if (points.isEmpty()) return emptyList()
        val sorted = points.sortedBy { it.date }

        data class InternalDay(
            val day: ReturnCalendarDay,
            val periodFactor: Double?,
        )

        val internalDays = mutableListOf<InternalDay>()

        for (i in sorted.indices) {
            val pt = sorted[i]
            val prev = if (i > 0) sorted[i - 1] else null
            val denom = if (prev != null) prev.closingNetWorthMinor + pt.bodExternalCashflowMinor else pt.bodExternalCashflowMinor
            val pnl = if (prev != null) pt.closingNetWorthMinor - denom else 0L
            val periodFactor = if (prev != null && denom > 0L) {
                1.0 + (pnl.toDouble() / denom.toDouble())
            } else {
                null
            }
            val retBps = if (periodFactor != null) {
                ((periodFactor - 1.0) * 10_000.0).roundToInt()
            } else {
                null
            }
            internalDays += InternalDay(
                day = ReturnCalendarDay(
                    date = pt.date,
                    pnlMinor = pnl,
                    returnBps = retBps,
                    closingNetWorthMinor = pt.closingNetWorthMinor,
                    assetContributions = dailyContributionsByDate[pt.date].orEmpty(),
                ),
                periodFactor = periodFactor,
            )
        }

        return internalDays
            .groupBy { it.day.date.take(7) }
            .toSortedMap()
            .map { (ym, monthItems) ->
                val days = monthItems.map { it.day }
                val monthPnl = days.sumOf { it.pnlMinor }
                var compoundedFactor = 1.0
                var linkedDays = 0
                var wipedOut = false
                for (item in monthItems) {
                    val f = item.periodFactor ?: continue
                    if (f <= 0.0) {
                        wipedOut = true
                        linkedDays += 1
                        break
                    }
                    compoundedFactor *= f
                    linkedDays += 1
                }
                val monthBps = when {
                    linkedDays == 0 -> null
                    wipedOut -> -10_000
                    else -> ((compoundedFactor - 1.0) * 10_000.0).roundToInt()
                }
                ReturnCalendarMonth(
                    yearMonth = ym,
                    monthPnlMinor = monthPnl,
                    monthReturnBps = monthBps,
                    winDays = days.count { it.pnlMinor > 0L },
                    lossDays = days.count { it.pnlMinor < 0L },
                    days = days,
                )
            }
    }

    private fun npv(rate: Double, flows: List<Pair<Double, Double>>): Double {
        if (rate <= -0.999999) return Double.NaN
        var sum = 0.0
        for ((years, amt) in flows) {
            sum += amt / (1.0 + rate).pow(years)
        }
        return sum
    }

    private fun dNpv(rate: Double, flows: List<Pair<Double, Double>>): Double {
        var sum = 0.0
        for ((years, amt) in flows) {
            if (years == 0.0) continue
            sum -= years * amt / (1.0 + rate).pow(years + 1.0)
        }
        return sum
    }

    private fun solveXirrRate(flows: List<Pair<Double, Double>>): Double? {
        // 1. Newton-Raphson from reasonable initial guess
        var rate = 0.1
        repeat(60) {
            val f = npv(rate, flows)
            val df = dNpv(rate, flows)
            if (!f.isFinite() || !df.isFinite() || abs(df) < 1e-12) return@repeat
            val next = rate - f / df
            if (!next.isFinite() || next <= -0.999) return@repeat
            if (abs(next - rate) < 1e-7) return next
            rate = next
        }
        // 2. Bracketed bisection fallback
        var lo = -0.95
        var hi = 5.0
        var fLo = npv(lo, flows)
        val fHi = npv(hi, flows)
        if (!fLo.isFinite() || !fHi.isFinite() || fLo * fHi > 0.0) return null
        repeat(80) {
            val mid = (lo + hi) / 2.0
            val fMid = npv(mid, flows)
            if (abs(fMid) < 1e-6 || (hi - lo) < 1e-7) return mid
            if (fLo * fMid <= 0.0) {
                hi = mid
            } else {
                lo = mid
                fLo = fMid
            }
        }
        return (lo + hi) / 2.0
    }
}
