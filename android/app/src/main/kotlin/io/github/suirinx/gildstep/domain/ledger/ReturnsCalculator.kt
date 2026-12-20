package io.github.suirinx.gildstep.domain.ledger

import androidx.compose.runtime.Immutable
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.roundToInt

@Immutable
data class DailyValuationPoint(
    val date: String,
    val closingNetWorthMinor: Long,
    val bodExternalCashflowMinor: Long = 0L,
    val version: Int = 1,
    val valuationAuditIssue: String? = null,
)

@Immutable
data class BenchmarkSeriesPoint(
    val date: String,
    val closeScaled: Long,
    val fxToBaseMicros: Long? = null,
)

@Immutable
data class BenchmarkOverlayPoint(
    val date: String,
    val portfolioBase100: Double?,
    val benchmarkBase100: Double?,
    val excessReturnBps: Int?,
    val gapReason: String? = null,
)

@Immutable
data class BenchmarkOverlayResult(
    val benchmarkSymbol: String,
    val commonStartDate: String?,
    val cumulativeTwrBps: Int?,
    val benchmarkReturnBps: Int?,
    val excessReturnBps: Int?,
    val maxDrawdownBps: Int,
    val overlayPoints: List<BenchmarkOverlayPoint>,
)

@Immutable
data class MwrrXirrResult(
    val status: String, // "ok" | "incomplete_cashflow_history" | "too_short" | "missing_valuation" | "no_unique_root"
    val spanDays: Long,
    val xirrRate: Double?,
    val mwrrBps: Int?,
)

@Immutable
data class TwrrMwrrComparison(
    val cumulativeTwrBps: Int?,
    val annualizedTwrrBps: Int?,
    val mwrrResult: MwrrXirrResult,
    val timingGapBps: Int?,
)

@Immutable
data class CanonicalBenchmarkDescriptor(
    val symbol: String,
    val builtinId: String,
    val nameEn: String,
    val nameZh: String,
    val nativeCurrency: String,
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

    val CANONICAL_OVERLAY_BENCHMARKS: List<CanonicalBenchmarkDescriptor> = listOf(
        CanonicalBenchmarkDescriptor("^GSPC", "bm-sp500", "S&P 500", "标普500", "USD"),
        CanonicalBenchmarkDescriptor("^NDX", "bm-ndx100", "Nasdaq-100", "纳斯达克100", "USD"),
        CanonicalBenchmarkDescriptor("000300.SH", "bm-csi300", "CSI 300", "沪深300", "CNY"),
    )

    private val AUDIT_BREAK_REASONS = setOf(
        "missing_price",
        "missing_fx",
        "unexplained_calibration",
        "unperiodized_cashflow",
    )

    /**
     * Floating-point -> integer rounding per `docs/V1_4_CONTRACT.md`:
     * `x >= 0 ? floor(x + 0.5) : -floor(-x + 0.5)`.
     */
    fun roundHalfAwayFromZero(value: Double): Long {
        if (!value.isFinite()) return 0L
        return if (value >= 0.0) {
            floor(value + 0.5).toLong()
        } else {
            -floor(-value + 0.5).toLong()
        }
    }

    fun round4(value: Double): Double {
        if (!value.isFinite()) return 0.0
        val scaled = roundHalfAwayFromZero(value * 10_000.0)
        return scaled.toDouble() / 10_000.0
    }

    private data class NavPoint(
        val date: String,
        val navUnit: Double?,
        val dailyReturn: Double?,
        val breakReason: String?,
    )

    private fun computeForwardNavSeries(snapshots: List<DailyValuationPoint>): List<NavPoint> {
        if (snapshots.isEmpty()) return emptyList()
        // Deduplicate by highest version per date, sorted chronologically
        val deduped = snapshots
            .groupBy { it.date }
            .toSortedMap()
            .values
            .map { sameDay -> sameDay.maxBy { it.version } }

        val out = ArrayList<NavPoint>(deduped.size)
        var prevNav: Double? = null
        var prevClose: Long? = null

        for (i in deduped.indices) {
            val s = deduped[i]
            val auditBreak = s.valuationAuditIssue?.takeIf { it in AUDIT_BREAK_REASONS }
            if (auditBreak != null) {
                out += NavPoint(s.date, null, null, auditBreak)
                prevNav = null
                prevClose = s.closingNetWorthMinor
                continue
            }
            if (s.closingNetWorthMinor < 0L) {
                out += NavPoint(s.date, null, null, "negative_net_worth")
                prevNav = null
                prevClose = s.closingNetWorthMinor
                continue
            }
            if (i == 0 || prevNav == null || prevClose == null) {
                out += NavPoint(s.date, 1.0, null, null)
                prevNav = 1.0
                prevClose = s.closingNetWorthMinor
                continue
            }
            val denom = prevClose + s.bodExternalCashflowMinor
            if (denom <= 0L) {
                out += NavPoint(s.date, null, null, "non_positive_denominator")
                prevNav = null
                prevClose = s.closingNetWorthMinor
                continue
            }
            val dailyRet = (s.closingNetWorthMinor - denom).toDouble() / denom.toDouble()
            val nextNav = prevNav * (1.0 + dailyRet)
            if (!nextNav.isFinite() || nextNav <= 0.0) {
                out += NavPoint(s.date, null, null, "nav_wiped_out")
                prevNav = null
                prevClose = s.closingNetWorthMinor
                continue
            }
            out += NavPoint(s.date, nextNav, dailyRet, null)
            prevNav = nextNav
            prevClose = s.closingNetWorthMinor
        }
        return out
    }

    /**
     * Computes contiguous-segment Max Drawdown (non-negative magnitude in bps).
     */
    fun computeMaxDrawdownBps(snapshots: List<DailyValuationPoint>): Int {
        val navSeries = computeForwardNavSeries(snapshots)
        var peakNav: Double? = null
        var maxDdRatio = 0.0
        for (pt in navSeries) {
            val nav = pt.navUnit
            if (nav == null || nav <= 0.0) {
                peakNav = null
                continue
            }
            if (peakNav == null || nav > peakNav) {
                peakNav = nav
            }
            val dd = (peakNav - nav) / peakNav
            if (dd > maxDdRatio) maxDdRatio = dd
        }
        return roundHalfAwayFromZero(maxDdRatio * 10_000.0).toInt().coerceAtLeast(0)
    }

    /**
     * Computes Forward BOD TWRR + Base-100 Benchmark Overlay + Exact Excess Return (Alpha bps)
     * conforming 100% to `docs/V1_4_CONTRACT.md` Section A.1 and `docs/test-vectors/analytics-core-v1.json`.
     */
    fun computeTwrAndBenchmarkOverlay(
        snapshots: List<DailyValuationPoint>,
        benchmarkSymbol: String,
        benchmarkSeries: List<BenchmarkSeriesPoint>,
        fxAdjusted: Boolean = false,
    ): BenchmarkOverlayResult {
        val navSeries = computeForwardNavSeries(snapshots)
        if (navSeries.isEmpty()) {
            return BenchmarkOverlayResult(
                benchmarkSymbol = benchmarkSymbol,
                commonStartDate = null,
                cumulativeTwrBps = null,
                benchmarkReturnBps = null,
                excessReturnBps = null,
                maxDrawdownBps = 0,
                overlayPoints = emptyList(),
            )
        }

        val bmByDate = benchmarkSeries.associateBy { it.date }
        fun bmLevel(pt: BenchmarkSeriesPoint?): Double? {
            if (pt == null || pt.closeScaled <= 0L) return null
            val closeMajor = pt.closeScaled.toDouble() / 1_000_000.0
            return if (fxAdjusted) {
                val fx = pt.fxToBaseMicros ?: return null
                if (fx <= 0L) return null
                closeMajor * (fx.toDouble() / 1_000_000.0)
            } else {
                closeMajor
            }
        }

        // 1. Locate earliest common start date t0 where BOTH portfolio NAV > 0 AND benchmark level > 0
        var startIdx = -1
        var startNav = 0.0
        var startBm = 0.0
        for (i in navSeries.indices) {
            val nav = navSeries[i].navUnit
            val bm = bmLevel(bmByDate[navSeries[i].date])
            if (nav != null && nav > 0.0 && bm != null && bm > 0.0) {
                startIdx = i
                startNav = nav
                startBm = bm
                break
            }
        }

        if (startIdx < 0) {
            val anyBreaks = navSeries.any { it.navUnit == null || it.breakReason != null }
            val lastNav = navSeries.lastOrNull { it.navUnit != null }?.navUnit
            val cumTwr = if (anyBreaks) null else lastNav?.let { roundHalfAwayFromZero((it - 1.0) * 10_000.0).toInt() }
            return BenchmarkOverlayResult(
                benchmarkSymbol = benchmarkSymbol,
                commonStartDate = null,
                cumulativeTwrBps = cumTwr,
                benchmarkReturnBps = null,
                excessReturnBps = null,
                maxDrawdownBps = computeMaxDrawdownBps(snapshots),
                overlayPoints = emptyList(),
            )
        }

        val commonStartDate = navSeries[startIdx].date
        val maxDdBps = computeMaxDrawdownBps(snapshots.filter { it.date >= commonStartDate })
        val points = ArrayList<BenchmarkOverlayPoint>(navSeries.size - startIdx)
        var lastPortRatio: Double? = null
        var lastBmRatio: Double? = null
        var lastExcessBps: Int? = null
        var hasBreaks = false

        for (i in startIdx until navSeries.size) {
            val navPt = navSeries[i]
            val nav = navPt.navUnit
            if (navPt.breakReason != null) {
                hasBreaks = true
            }
            if (nav == null || nav <= 0.0) {
                hasBreaks = true
                points += BenchmarkOverlayPoint(
                    date = navPt.date,
                    portfolioBase100 = null,
                    benchmarkBase100 = null,
                    excessReturnBps = null,
                    gapReason = navPt.breakReason ?: "portfolio_break",
                )
                continue
            }
            val portRatio = nav / startNav
            lastPortRatio = portRatio
            val portBase100 = if (i == startIdx) 100.0 else round4(100.0 * portRatio)

            val bm = bmLevel(bmByDate[navPt.date])
            if (bm == null || bm <= 0.0) {
                points += BenchmarkOverlayPoint(
                    date = navPt.date,
                    portfolioBase100 = portBase100,
                    benchmarkBase100 = null,
                    excessReturnBps = null,
                    gapReason = "missing_benchmark_point",
                )
                continue
            }

            val bmRatio = bm / startBm
            lastBmRatio = bmRatio
            val bmBase100 = if (i == startIdx) 100.0 else round4(100.0 * bmRatio)
            val excessBps = roundHalfAwayFromZero(((portRatio - 1.0) - (bmRatio - 1.0)) * 10_000.0).toInt()
            lastExcessBps = excessBps

            points += BenchmarkOverlayPoint(
                date = navPt.date,
                portfolioBase100 = portBase100,
                benchmarkBase100 = bmBase100,
                excessReturnBps = excessBps,
                gapReason = null,
            )
        }

        val cumTwrBps = if (hasBreaks) null else lastPortRatio?.let { roundHalfAwayFromZero((it - 1.0) * 10_000.0).toInt() }
        val bmRetBps = lastBmRatio?.let { roundHalfAwayFromZero((it - 1.0) * 10_000.0).toInt() }

        return BenchmarkOverlayResult(
            benchmarkSymbol = benchmarkSymbol,
            commonStartDate = commonStartDate,
            cumulativeTwrBps = cumTwrBps,
            benchmarkReturnBps = bmRetBps,
            excessReturnBps = if (hasBreaks) null else lastExcessBps,
            maxDrawdownBps = maxDdBps,
            overlayPoints = points,
        )
    }

    /**
     * Exact v1.4 ACT/365 Money-Weighted Return (MWRR / XIRR) conforming to `docs/V1_4_CONTRACT.md` Section A.1.2:
     * - Merges same-day cashflows and `endingValueMinor` strictly in `Long` before float normalization
     * - Enforces Fail-Closed gating (`incomplete_cashflow_history`, `too_short`, `missing_valuation`, `no_unique_root`)
     * - Solves `sum(a_i * exp(-tau_i * u)) = 0` (`u = ln(1 + r)`, `r in (-0.9999, 1000]`) with root isolation + Brent + Newton
     */
    fun computeMwrrXirr(
        asOfDate: String,
        endingValueMinor: Long?,
        investorCashflows: List<CashFlowPoint>,
        trackingMode: TrackingMode = TrackingMode.TRANSACTIONS_FULL,
        hasCompleteExternalCashflowHistory: Boolean = true,
    ): MwrrXirrResult {
        if (trackingMode != TrackingMode.TRANSACTIONS_FULL || !hasCompleteExternalCashflowHistory) {
            return MwrrXirrResult(
                status = "incomplete_cashflow_history",
                spanDays = 0L,
                xirrRate = null,
                mwrrBps = null,
            )
        }
        if (endingValueMinor == null) {
            return MwrrXirrResult(
                status = "missing_valuation",
                spanDays = 0L,
                xirrRate = null,
                mwrrBps = null,
            )
        }

        // Exact integer merging by calendar date before float normalization
        val mergedByDate = sortedMapOf<LocalDate, Long>()
        for (cf in investorCashflows) {
            val d = runCatching { LocalDate.parse(cf.date) }.getOrNull() ?: continue
            mergedByDate[d] = (mergedByDate[d] ?: 0L) + cf.amountMinor
        }
        val asOf = runCatching { LocalDate.parse(asOfDate) }.getOrNull()
            ?: return MwrrXirrResult("missing_valuation", 0L, null, null)
        mergedByDate[asOf] = (mergedByDate[asOf] ?: 0L) + endingValueMinor

        val nonZero = mergedByDate.entries.filter { it.value != 0L }
        if (nonZero.size < 2) {
            return MwrrXirrResult("no_unique_root", 0L, null, null)
        }

        val firstDate = nonZero.first().key
        val lastDate = nonZero.last().key
        val spanDays = ChronoUnit.DAYS.between(firstDate, lastDate)
        if (spanDays < 7L) {
            return MwrrXirrResult("too_short", spanDays, null, null)
        }

        val hasNeg = nonZero.any { it.value < 0L }
        val hasPos = nonZero.any { it.value > 0L }
        if (!hasNeg || !hasPos) {
            return MwrrXirrResult("no_unique_root", spanDays, null, null)
        }

        val maxAbs = nonZero.maxOf { abs(it.value) }.toDouble()
        val flows = nonZero.map { (d, amt) ->
            val tau = ChronoUnit.DAYS.between(firstDate, d).toDouble() / 365.0
            tau to (amt.toDouble() / maxAbs)
        }

        val rootRate = solveUniqueXirrRateExponential(flows)
            ?: return MwrrXirrResult("no_unique_root", spanDays, null, null)
        val roundedRate = round(rootRate * 1e8) / 1e8
        val bps = roundHalfAwayFromZero(rootRate * 10_000.0).toInt()
        return MwrrXirrResult(
            status = "ok",
            spanDays = spanDays,
            xirrRate = roundedRate,
            mwrrBps = bps,
        )
    }

    /**
     * Computes TWRR vs MWRR comparison including Investor Timing Gap (`timingGapBps = mwrrBps - annualizedTwrrBps`)
     * when both MWRR and unbroken TWRR exist over `spanDays >= 30`.
     */
    fun computeTwrrVsMwrr(
        asOfDate: String,
        endingValueMinor: Long?,
        investorCashflows: List<CashFlowPoint>,
        twrSnapshots: List<DailyValuationPoint>,
        trackingMode: TrackingMode = TrackingMode.TRANSACTIONS_FULL,
        hasCompleteExternalCashflowHistory: Boolean = true,
    ): TwrrMwrrComparison {
        val mwrr = computeMwrrXirr(
            asOfDate = asOfDate,
            endingValueMinor = endingValueMinor,
            investorCashflows = investorCashflows,
            trackingMode = trackingMode,
            hasCompleteExternalCashflowHistory = hasCompleteExternalCashflowHistory,
        )
        val navSeries = computeForwardNavSeries(twrSnapshots)
        val hasBreaks = navSeries.any { it.navUnit == null }
        val endNav = if (!hasBreaks && navSeries.size >= 2) navSeries.last().navUnit else null
        val cumTwrBps = endNav?.let { roundHalfAwayFromZero((it - 1.0) * 10_000.0).toInt() }
        val twrSpanDays = if (navSeries.size >= 2) {
            ChronoUnit.DAYS.between(LocalDate.parse(navSeries.first().date), LocalDate.parse(navSeries.last().date))
        } else {
            0L
        }
        val annTwrrBps = if (endNav != null && endNav > 0.0 && twrSpanDays >= 30L) {
            val ann = endNav.pow(365.0 / twrSpanDays.toDouble()) - 1.0
            roundHalfAwayFromZero(ann * 10_000.0).toInt()
        } else {
            null
        }
        val timingGapBps = if (mwrr.status == "ok" && mwrr.mwrrBps != null && annTwrrBps != null && mwrr.spanDays >= 30L) {
            mwrr.mwrrBps - annTwrrBps
        } else {
            null
        }
        return TwrrMwrrComparison(
            cumulativeTwrBps = cumTwrBps,
            annualizedTwrrBps = annTwrrBps,
            mwrrResult = mwrr,
            timingGapBps = timingGapBps,
        )
    }

    private fun solveUniqueXirrRateExponential(flows: List<Pair<Double, Double>>): Double? {
        // u = ln(1 + r), r in (-0.9999, 1000] => u in (ln(0.0001), ln(1001)]
        val uMin = ln(0.0001)
        val uMax = ln(1001.0)

        fun f(u: Double): Double {
            var s = 0.0
            for ((tau, a) in flows) {
                val e = exp((-tau * u).coerceIn(-700.0, 700.0))
                s += a * e
            }
            return s
        }

        fun df(u: Double): Double {
            var s = 0.0
            for ((tau, a) in flows) {
                if (tau == 0.0) continue
                val e = exp((-tau * u).coerceIn(-700.0, 700.0))
                s -= tau * a * e
            }
            return s
        }

        // Scan grid to isolate ALL sign changes (guarantees uniqueness!)
        val steps = 400
        val brackets = mutableListOf<Pair<Double, Double>>()
        var prevU = uMin
        var prevF = f(prevU)
        for (i in 1..steps) {
            val currU = uMin + (uMax - uMin) * (i.toDouble() / steps.toDouble())
            val currF = f(currU)
            if (prevF.isFinite() && currF.isFinite()) {
                if (abs(currF) < 1e-12) {
                    brackets += (currU - 1e-6).coerceAtLeast(uMin) to (currU + 1e-6).coerceAtMost(uMax)
                } else if (prevF * currF < 0.0) {
                    brackets += prevU to currU
                }
            }
            prevU = currU
            prevF = currF
        }

        if (brackets.size != 1) return null
        val (a0, b0) = brackets.single()

        // Refine bracket via Brent's method + damped Newton-Raphson polish
        var a = a0
        var b = b0
        var fa = f(a)
        var fb = f(b)
        if (abs(fa) < abs(fb)) {
            val tu = a; a = b; b = tu
            val tf = fa; fa = fb; fb = tf
        }
        var c = a
        var fc = fa
        var d = b - a
        var e = d

        for (iter in 0 until 100) {
            if (fb * fc > 0.0) {
                c = a
                fc = fa
                d = b - a
                e = d
            }
            if (abs(fc) < abs(fb)) {
                a = b; b = c; c = a
                fa = fb; fb = fc; fc = fa
            }
            val tol = 2.0 * 1e-15 * abs(b) + 1e-12
            val m = 0.5 * (c - b)
            if (abs(m) <= tol || abs(fb) < 1e-13) break
            if (abs(e) >= tol && abs(fa) > abs(fb)) {
                val s = fb / fa
                val p: Double
                val q: Double
                if (a == c) {
                    p = 2.0 * m * s
                    q = 1.0 - s
                } else {
                    val q1 = fa / fc
                    val r1 = fb / fc
                    p = s * (2.0 * m * q1 * (q1 - r1) - (b - a) * (r1 - 1.0))
                    q = (q1 - 1.0) * (r1 - 1.0) * (s - 1.0)
                }
                val pAdj = if (p > 0.0) p else -p
                val qAdj = if (p > 0.0) q else -q
                if (2.0 * pAdj < minOf(3.0 * m * qAdj - abs(tol * qAdj), abs(e * qAdj))) {
                    e = d
                    d = p / q
                } else {
                    d = m
                    e = d
                }
            } else {
                d = m
                e = d
            }
            a = b
            fa = fb
            b += if (abs(d) > tol) d else if (m > 0.0) tol else -tol
            fb = f(b)
        }

        // Damped Newton polish
        var u = b
        repeat(8) {
            val fu = f(u)
            val dfu = df(u)
            if (fu.isFinite() && dfu.isFinite() && abs(dfu) > 1e-14) {
                val cand = (u - fu / dfu).coerceIn(uMin, uMax)
                if (abs(f(cand)) <= abs(fu)) {
                    u = cand
                }
            }
        }

        val rate = exp(u) - 1.0
        return if (rate.isFinite() && rate > -0.9999 && rate <= 1000.0) rate else null
    }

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
