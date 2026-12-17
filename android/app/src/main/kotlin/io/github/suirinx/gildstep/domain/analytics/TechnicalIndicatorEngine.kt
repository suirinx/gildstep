package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.PublicKlineBar
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Aligned per-bar technical indicator series computed over the FULL K-line bar history
 * BEFORE slicing any visible lookback window (so MA200/MA250, BOLL, MACD, RSI, KDJ are exact at the left edge!).
 */
data class TechnicalIndicatorSeries(
    val barCount: Int,
    val ma5: List<Double?>,
    val ma10: List<Double?>,
    val ma20: List<Double?>,
    val ma30: List<Double?>,
    val ma60: List<Double?>,
    val ma200: List<Double?>,
    val ma250: List<Double?>,
    val bollUpper: List<Double?>,
    val bollMiddle: List<Double?>,
    val bollLower: List<Double?>,
    val macdDif: List<Double?>,
    val macdDea: List<Double?>,
    val macdHist: List<Double?>,
    val rsi14: List<Double?>,
    val kdjK: List<Double?>,
    val kdjD: List<Double?>,
    val kdjJ: List<Double?>,
) {
    fun maForPeriod(period: Int): List<Double?> = when (period) {
        5 -> ma5
        10 -> ma10
        20 -> ma20
        30 -> ma30
        60 -> ma60
        200 -> ma200
        250 -> ma250
        else -> List(barCount) { null }
    }
}

/**
 * Pure deterministic Technical Indicator Engine (Round 7 Wave 1):
 * - Simple Moving Averages: `MA5`, `MA10`, `MA20`, `MA30`, `MA60`, `MA200`, `MA250`
 * - Bollinger Bands: `BOLL(20, 2)` (`upper`, `middle`, `lower` using 20-bar population std-dev)
 * - `MACD(12, 26, 9)` (`DIF`, `DEA`, `Hist = (DIF - DEA) * 2`)
 * - `RSI(14)` (Wilder smoothing)
 * - `KDJ(9, 3, 3)` (`K`, `D`, `J = 3K - 2D`, initialized at `50 / 50`)
 */
object TechnicalIndicatorEngine {

    val SUPPORTED_MA_PERIODS: List<Int> = listOf(5, 10, 20, 30, 60, 200, 250)

    fun compute(bars: List<PublicKlineBar>): TechnicalIndicatorSeries {
        val n = bars.size
        if (n == 0) {
            return TechnicalIndicatorSeries(
                barCount = 0,
                ma5 = emptyList(),
                ma10 = emptyList(),
                ma20 = emptyList(),
                ma30 = emptyList(),
                ma60 = emptyList(),
                ma200 = emptyList(),
                ma250 = emptyList(),
                bollUpper = emptyList(),
                bollMiddle = emptyList(),
                bollLower = emptyList(),
                macdDif = emptyList(),
                macdDea = emptyList(),
                macdHist = emptyList(),
                rsi14 = emptyList(),
                kdjK = emptyList(),
                kdjD = emptyList(),
                kdjJ = emptyList(),
            )
        }

        val scale = MoneyMath.PRICE_SCALE.toDouble()
        val closes = DoubleArray(n) { bars[it].close.toDouble() / scale }
        val highs = DoubleArray(n) { bars[it].high.toDouble() / scale }
        val lows = DoubleArray(n) { bars[it].low.toDouble() / scale }

        val boll = computeBollinger(closes, period = 20, multiplier = 2.0)
        val macd = computeMacd(closes, fast = 12, slow = 26, signal = 9)
        val rsi14 = computeRsi(closes, period = 14)
        val kdj = computeKdj(highs, lows, closes, period = 9)

        return TechnicalIndicatorSeries(
            barCount = n,
            ma5 = computeSma(closes, 5),
            ma10 = computeSma(closes, 10),
            ma20 = computeSma(closes, 20),
            ma30 = computeSma(closes, 30),
            ma60 = computeSma(closes, 60),
            ma200 = computeSma(closes, 200),
            ma250 = computeSma(closes, 250),
            bollUpper = boll.upper,
            bollMiddle = boll.middle,
            bollLower = boll.lower,
            macdDif = macd.dif,
            macdDea = macd.dea,
            macdHist = macd.hist,
            rsi14 = rsi14,
            kdjK = kdj.k,
            kdjD = kdj.d,
            kdjJ = kdj.j,
        )
    }

    fun computeSma(values: DoubleArray, period: Int): List<Double?> {
        val n = values.size
        if (period <= 0 || n == 0) return List(n) { null }
        val out = MutableList<Double?>(n) { null }
        if (n < period) return out
        var rollingSum = 0.0
        for (i in 0 until n) {
            rollingSum += values[i]
            if (i >= period) {
                rollingSum -= values[i - period]
            }
            if (i >= period - 1) {
                out[i] = rollingSum / period.toDouble()
            }
        }
        return out
    }

    data class BollingerResult(
        val upper: List<Double?>,
        val middle: List<Double?>,
        val lower: List<Double?>,
    )

    fun computeBollinger(
        values: DoubleArray,
        period: Int = 20,
        multiplier: Double = 2.0,
    ): BollingerResult {
        val n = values.size
        val mid = MutableList<Double?>(n) { null }
        val up = MutableList<Double?>(n) { null }
        val low = MutableList<Double?>(n) { null }
        if (period <= 1 || n < period) return BollingerResult(up, mid, low)

        var sum = 0.0
        for (i in 0 until n) {
            sum += values[i]
            if (i >= period) sum -= values[i - period]
            if (i >= period - 1) {
                val mean = sum / period.toDouble()
                var sqDiff = 0.0
                for (j in (i - period + 1)..i) {
                    val d = values[j] - mean
                    sqDiff += d * d
                }
                val stdDev = sqrt(sqDiff / period.toDouble())
                mid[i] = mean
                up[i] = mean + multiplier * stdDev
                low[i] = mean - multiplier * stdDev
            }
        }
        return BollingerResult(up, mid, low)
    }

    data class MacdResult(
        val dif: List<Double?>,
        val dea: List<Double?>,
        val hist: List<Double?>,
    )

    fun computeMacd(
        values: DoubleArray,
        fast: Int = 12,
        slow: Int = 26,
        signal: Int = 9,
    ): MacdResult {
        val n = values.size
        if (n == 0) return MacdResult(emptyList(), emptyList(), emptyList())
        val alphaFast = 2.0 / (fast + 1).toDouble()
        val alphaSlow = 2.0 / (slow + 1).toDouble()
        val alphaSig = 2.0 / (signal + 1).toDouble()

        val dif = MutableList<Double?>(n) { null }
        val dea = MutableList<Double?>(n) { null }
        val hist = MutableList<Double?>(n) { null }

        var emaFast = values[0]
        var emaSlow = values[0]
        var deaVal = 0.0

        for (i in 0 until n) {
            if (i > 0) {
                emaFast = values[i] * alphaFast + emaFast * (1.0 - alphaFast)
                emaSlow = values[i] * alphaSlow + emaSlow * (1.0 - alphaSlow)
            }
            val d = emaFast - emaSlow
            deaVal = if (i == 0) d else d * alphaSig + deaVal * (1.0 - alphaSig)
            dif[i] = d
            dea[i] = deaVal
            hist[i] = (d - deaVal) * 2.0
        }
        return MacdResult(dif, dea, hist)
    }

    fun computeRsi(values: DoubleArray, period: Int = 14): List<Double?> {
        val n = values.size
        val out = MutableList<Double?>(n) { null }
        if (period <= 0 || n <= period) return out

        var gainSum = 0.0
        var lossSum = 0.0
        for (i in 1..period) {
            val delta = values[i] - values[i - 1]
            if (delta > 0.0) gainSum += delta else lossSum += -delta
        }
        var avgGain = gainSum / period.toDouble()
        var avgLoss = lossSum / period.toDouble()
        out[period] = rsiFromAvg(avgGain, avgLoss)

        for (i in (period + 1) until n) {
            val delta = values[i] - values[i - 1]
            val gain = if (delta > 0.0) delta else 0.0
            val loss = if (delta < 0.0) -delta else 0.0
            avgGain = (avgGain * (period - 1).toDouble() + gain) / period.toDouble()
            avgLoss = (avgLoss * (period - 1).toDouble() + loss) / period.toDouble()
            out[i] = rsiFromAvg(avgGain, avgLoss)
        }
        return out
    }

    private fun rsiFromAvg(avgGain: Double, avgLoss: Double): Double = when {
        avgLoss == 0.0 && avgGain == 0.0 -> 50.0
        avgLoss == 0.0 -> 100.0
        avgGain == 0.0 -> 0.0
        else -> {
            val rs = avgGain / avgLoss
            100.0 - (100.0 / (1.0 + rs))
        }
    }

    data class KdjResult(
        val k: List<Double?>,
        val d: List<Double?>,
        val j: List<Double?>,
    )

    fun computeKdj(
        highs: DoubleArray,
        lows: DoubleArray,
        closes: DoubleArray,
        period: Int = 9,
    ): KdjResult {
        val n = closes.size
        if (n == 0) return KdjResult(emptyList(), emptyList(), emptyList())
        val kList = MutableList<Double?>(n) { null }
        val dList = MutableList<Double?>(n) { null }
        val jList = MutableList<Double?>(n) { null }

        var prevK = 50.0
        var prevD = 50.0
        // Align 9-bar warmup window with Desktop `technicalIndicators.ts:257` (indices 0..period-2 stay null)
        for (i in (period - 1) until n) {
            val start = i - period + 1
            var hhv = highs[start]
            var llv = lows[start]
            for (j in (start + 1)..i) {
                if (highs[j] > hhv) hhv = highs[j]
                if (lows[j] < llv) llv = lows[j]
            }
            val span = hhv - llv
            val rsv = if (span > 1e-12) ((closes[i] - llv) / span) * 100.0 else 50.0
            val k = (2.0 / 3.0) * prevK + (1.0 / 3.0) * rsv
            val d = (2.0 / 3.0) * prevD + (1.0 / 3.0) * k
            val jVal = 3.0 * k - 2.0 * d
            kList[i] = k
            dList[i] = d
            jList[i] = jVal
            prevK = k
            prevD = d
        }
        return KdjResult(kList, dList, jList)
    }
}
