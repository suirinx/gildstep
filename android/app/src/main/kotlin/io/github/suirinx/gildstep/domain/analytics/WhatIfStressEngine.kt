package io.github.suirinx.gildstep.domain.analytics

import androidx.compose.runtime.Immutable
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyMath.toLongExactCompat
import java.math.BigInteger
import kotlin.math.abs

@Immutable
data class StressHoldingInput(
    val symbol: String,
    val market: String,
    val assetClass: String,
    val currency: String,
    val currentValueBaseMinor: Long,
)

@Immutable
data class StressCashBucketInput(
    val currency: String,
    val availableBaseMinor: Long,
    val frozenBaseMinor: Long = 0L,
)

@Immutable
data class StressScenarioInput(
    val scenarioId: String,
    val labelZh: String = "",
    val labelEn: String = "",
    val marketShockBps: Map<String, Int> = emptyMap(),
    val assetClassShockBps: Map<String, Int> = emptyMap(),
    val fxShockBpsByCurrency: Map<String, Int> = emptyMap(),
)

@Immutable
data class StressHoldingResult(
    val symbol: String,
    val appliedPriceShockBps: Int,
    val appliedFxShockBps: Int,
    val currentValueBaseMinor: Long,
    val shockedValueBaseMinor: Long,
    val deltaBaseMinor: Long,
)

@Immutable
data class StressTestResult(
    val scenarioId: String,
    val baseCurrency: String,
    val currentTotalAssetsBaseMinor: Long,
    val shockedTotalAssetsBaseMinor: Long,
    val liabilitiesBaseMinor: Long,
    val currentNetWorthBaseMinor: Long,
    val shockedNetWorthBaseMinor: Long,
    val totalDeltaMinor: Long,
    val netWorthDeltaBps: Int?,
    val maxDrawdownImpactBps: Int,
    val currentAvailableCashBaseMinor: Long,
    val shockedAvailableCashBaseMinor: Long,
    val currentInvestableCashMinor: Long,
    val shockedInvestableCashMinor: Long,
    val investableCashImpactMinor: Long,
    val triggersCashShortfall: Boolean,
    val holdings: List<StressHoldingResult>,
)

@Immutable
data class AllocationBucketInput(
    val bucketId: String,
    val currentValueBaseMinor: Long,
    val targetWeightBps: Int,
)

@Immutable
data class LumpSumPathResult(
    val totalFeesBaseMinor: Long,
    val postDeployMaxDriftBps: Int,
    val endingTotalBaseMinor: Long,
    val finalWeightsBps: Map<String, Int>,
    val finalMaxDriftBps: Int,
)

@Immutable
data class DcaMonthConvergencePoint(
    val month: Int,
    val installmentMinor: Long,
    val deployedCumulativeMinor: Long,
    val postDeployMaxDriftBps: Int,
    val endOfMonthMaxDriftBps: Int,
    val investedPortfolioBaseMinor: Long,
    val undeployedCashBaseMinor: Long,
)

@Immutable
data class DcaPathResult(
    val monthsN: Int,
    val monthlyInstallmentsMinor: List<Long>,
    val totalFeesBaseMinor: Long,
    val endingTotalBaseMinor: Long,
    val finalWeightsBps: Map<String, Int>,
    val finalMaxDriftBps: Int,
    val convergenceCurve: List<DcaMonthConvergencePoint>,
)

@Immutable
data class LumpSumVsDcaComparison(
    val endingValueDeltaDcaMinusLumpSumMinor: Long,
    val driftDeltaDcaMinusLumpSumBps: Int,
)

@Immutable
data class LumpSumVsDcaResult(
    val baseCurrency: String,
    val lumpSum: LumpSumPathResult,
    val dca: DcaPathResult,
    val comparison: LumpSumVsDcaComparison,
)

/**
 * Pure deterministic Multi-Factor What-If Stress Test & Lump-Sum vs N-Month DCA Sandbox
 * matching `docs/V1_4_CONTRACT.md` Section A.4 and `docs/test-vectors/analytics-core-v1.json`.
 */
object WhatIfStressEngine {

    private const val MIN_SHOCK_BPS = -9_900
    private const val MAX_SHOCK_BPS = 30_000
    private val BPS_SQ = BigInteger.valueOf(100_000_000L)

    val BUILTIN_SCENARIOS: List<StressScenarioInput> = listOf(
        StressScenarioInput(
            scenarioId = "us_tech_drawdown",
            labelZh = "美股深度回调 (-30% / 美元 -5%)",
            labelEn = "US Tech Drawdown (-30% / USD -5%)",
            marketShockBps = mapOf("US" to -3_000, "HK" to -1_500, "CN_A" to -1_000, "JP" to -1_800),
            assetClassShockBps = mapOf("gold" to 400, "cash" to 0),
            fxShockBpsByCurrency = mapOf("USD" to -500, "HKD" to -500, "JPY" to -800),
        ),
        StressScenarioInput(
            scenarioId = "global_equity_crash",
            labelZh = "全球权益普跌 (-25% / 黄金 +10%)",
            labelEn = "Global Equity Selloff (-25% / Gold +10%)",
            marketShockBps = mapOf("US" to -2_500, "CN_A" to -2_200, "CN_ETF" to -2_200, "CN_OTC_FUND" to -2_000, "HK" to -2_500),
            assetClassShockBps = mapOf("gold" to 1_000, "fixed_income" to 200, "cash" to 0),
            fxShockBpsByCurrency = mapOf("USD" to 300, "HKD" to 300),
        ),
        StressScenarioInput(
            scenarioId = "usd_depreciation",
            labelZh = "美元贬值汇率冲击 (USD/HKD -8%)",
            labelEn = "USD Depreciation Shock (-8% FX)",
            marketShockBps = mapOf("US" to -500, "CN_A" to 300),
            assetClassShockBps = mapOf("gold" to 600, "cash" to 0),
            fxShockBpsByCurrency = mapOf("USD" to -800, "HKD" to -800),
        ),
        StressScenarioInput(
            scenarioId = "bull_rally",
            labelZh = "顺周期反弹 (权益 +18%)",
            labelEn = "Risk-On Rally (Equities +18%)",
            marketShockBps = mapOf("US" to 1_800, "CN_A" to 2_000, "CN_ETF" to 1_800, "CN_OTC_FUND" to 1_600, "HK" to 2_200),
            assetClassShockBps = mapOf("gold" to -400, "cash" to 0),
            fxShockBpsByCurrency = mapOf("USD" to 200, "HKD" to 200),
        ),
    )

    fun runStressTest(
        baseCurrency: String,
        liabilitiesBaseMinor: Long,
        mandatoryReservedBaseMinor: Long,
        holdings: List<StressHoldingInput>,
        cashBuckets: List<StressCashBucketInput>,
        scenario: StressScenarioInput,
    ): StressTestResult {
        val normBase = baseCurrency.trim().uppercase()
        val holdingResults = mutableListOf<StressHoldingResult>()
        var currentHoldingsTotal = 0L
        var shockedHoldingsTotal = 0L

        for (h in holdings) {
            if (h.assetClass.equals("liability", ignoreCase = true) || h.currentValueBaseMinor <= 0L) {
                continue
            }
            val rawPriceShock = scenario.marketShockBps[h.market]
                ?: scenario.assetClassShockBps[h.assetClass]
                ?: 0
            val priceShockBps = rawPriceShock.coerceIn(MIN_SHOCK_BPS, MAX_SHOCK_BPS)
            val ccy = h.currency.trim().uppercase()
            val fxShockBps = if (ccy == normBase) {
                0
            } else {
                (scenario.fxShockBpsByCurrency[ccy] ?: 0).coerceIn(MIN_SHOCK_BPS, MAX_SHOCK_BPS)
            }
            val shocked = applyMultiplicativeShock(h.currentValueBaseMinor, priceShockBps, fxShockBps)
            currentHoldingsTotal += h.currentValueBaseMinor
            shockedHoldingsTotal += shocked
            holdingResults += StressHoldingResult(
                symbol = h.symbol,
                appliedPriceShockBps = priceShockBps,
                appliedFxShockBps = fxShockBps,
                currentValueBaseMinor = h.currentValueBaseMinor,
                shockedValueBaseMinor = shocked,
                deltaBaseMinor = shocked - h.currentValueBaseMinor,
            )
        }

        val cashPriceShockBps = (scenario.assetClassShockBps["cash"] ?: 0).coerceIn(MIN_SHOCK_BPS, MAX_SHOCK_BPS)
        var currentAvailableCash = 0L
        var shockedAvailableCash = 0L
        var currentFrozenCash = 0L
        var shockedFrozenCash = 0L

        for (cb in cashBuckets) {
            val ccy = cb.currency.trim().uppercase()
            val fxShockBps = if (ccy == normBase) {
                0
            } else {
                (scenario.fxShockBpsByCurrency[ccy] ?: 0).coerceIn(MIN_SHOCK_BPS, MAX_SHOCK_BPS)
            }
            val shockedAvail = applyMultiplicativeShock(cb.availableBaseMinor, cashPriceShockBps, fxShockBps)
            val shockedFrozen = applyMultiplicativeShock(cb.frozenBaseMinor, cashPriceShockBps, fxShockBps)
            currentAvailableCash += cb.availableBaseMinor
            shockedAvailableCash += shockedAvail
            currentFrozenCash += cb.frozenBaseMinor
            shockedFrozenCash += shockedFrozen
        }

        val currentTotalAssets = currentHoldingsTotal + currentAvailableCash + currentFrozenCash
        val shockedTotalAssets = shockedHoldingsTotal + shockedAvailableCash + shockedFrozenCash
        // Liabilities NEVER shrink during asset drawdowns
        val safeLiabilities = liabilitiesBaseMinor.coerceAtLeast(0L)
        val currentNetWorth = currentTotalAssets - safeLiabilities
        val shockedNetWorth = shockedTotalAssets - safeLiabilities
        val totalDelta = shockedNetWorth - currentNetWorth
        val netWorthDeltaBps = if (currentNetWorth > 0L) {
            MoneyMath.mulDivHalfEven(totalDelta, MoneyMath.BPS_SCALE, currentNetWorth).toInt()
        } else {
            null
        }
        val maxDrawdownImpactBps = if (totalDelta < 0L && netWorthDeltaBps != null) -netWorthDeltaBps else 0

        val currentInvestable = currentAvailableCash - mandatoryReservedBaseMinor
        val shockedInvestable = shockedAvailableCash - mandatoryReservedBaseMinor
        val investableImpact = shockedInvestable - currentInvestable

        return StressTestResult(
            scenarioId = scenario.scenarioId,
            baseCurrency = normBase,
            currentTotalAssetsBaseMinor = currentTotalAssets,
            shockedTotalAssetsBaseMinor = shockedTotalAssets,
            liabilitiesBaseMinor = safeLiabilities,
            currentNetWorthBaseMinor = currentNetWorth,
            shockedNetWorthBaseMinor = shockedNetWorth,
            totalDeltaMinor = totalDelta,
            netWorthDeltaBps = netWorthDeltaBps,
            maxDrawdownImpactBps = maxDrawdownImpactBps,
            currentAvailableCashBaseMinor = currentAvailableCash,
            shockedAvailableCashBaseMinor = shockedAvailableCash,
            currentInvestableCashMinor = currentInvestable,
            shockedInvestableCashMinor = shockedInvestable,
            investableCashImpactMinor = investableImpact,
            triggersCashShortfall = shockedInvestable < 0L,
            holdings = holdingResults,
        )
    }

    fun applyMultiplicativeShock(baseMinor: Long, priceShockBps: Int, fxShockBps: Int): Long {
        if (baseMinor == 0L) return 0L
        val num = BigInteger.valueOf(baseMinor)
            .multiply(BigInteger.valueOf(MoneyMath.BPS_SCALE + priceShockBps.toLong()))
        return MoneyMath.mulDivHalfEven(
            num,
            BigInteger.valueOf(MoneyMath.BPS_SCALE + fxShockBps.toLong()),
            BPS_SQ,
        ).toLongExactCompat()
    }

    /**
     * Exact BigInteger Largest-Remainder allocation with deterministic tie-break by bucket index.
     */
    fun allocateBigIntLargestRemainder(total: Long, weights: List<Long>): List<Long> {
        if (weights.isEmpty()) return emptyList()
        if (total <= 0L) return List(weights.size) { 0L }
        val totalWeight = weights.fold(BigInteger.ZERO) { acc, w -> acc.add(BigInteger.valueOf(w.coerceAtLeast(0L))) }
        if (totalWeight <= BigInteger.ZERO) return List(weights.size) { 0L }

        val totalBi = BigInteger.valueOf(total)
        val floors = LongArray(weights.size)
        val remainders = Array(weights.size) { BigInteger.ZERO }
        var sumFloors = 0L

        for (i in weights.indices) {
            val w = BigInteger.valueOf(weights[i].coerceAtLeast(0L))
            val qr = totalBi.multiply(w).divideAndRemainder(totalWeight)
            val q = qr[0].toLongExactCompat()
            floors[i] = q
            remainders[i] = qr[1]
            sumFloors += q
        }

        val leftover = (total - sumFloors).toInt()
        if (leftover > 0) {
            val rankedIndices = weights.indices.sortedWith(
                compareByDescending<Int> { remainders[it] }.thenBy { it },
            )
            for (k in 0 until leftover.coerceAtMost(rankedIndices.size)) {
                floors[rankedIndices[k]] += 1L
            }
        }
        return floors.toList()
    }

    fun runLumpSumVsDca(
        baseCurrency: String,
        deployAmountBaseMinor: Long,
        monthsN: Int,
        feeBps: Int,
        cashMonthlyReturnBps: Int = 0,
        buckets: List<AllocationBucketInput>,
        monthlyReturnBpsByBucket: Map<String, Int> = emptyMap(),
    ): LumpSumVsDcaResult {
        val safeMonths = monthsN.coerceAtLeast(1)
        val safeDeploy = deployAmountBaseMinor.coerceAtLeast(0L)
        val safeFeeBps = feeBps.coerceIn(0, MoneyMath.BPS_SCALE.toInt())
        val targets = buckets.map { it.targetWeightBps }

        // Helper: deploy chunk C_m into mutable bucket values array, returning total fees deducted
        fun deployChunk(values: LongArray, chunkMinor: Long): Long {
            if (chunkMinor <= 0L || values.isEmpty()) return 0L
            val tPost = values.sum() + chunkMinor
            val deficits = LongArray(values.size) { i ->
                val targetVal = MoneyMath.mulDivHalfEven(tPost, targets[i].toLong(), MoneyMath.BPS_SCALE)
                (targetVal - values[i]).coerceAtLeast(0L)
            }
            val weights = if (deficits.sum() > 0L) {
                deficits.toList()
            } else {
                targets.map { it.toLong() }
            }
            val allocs = allocateBigIntLargestRemainder(chunkMinor, weights)
            var fees = 0L
            for (i in values.indices) {
                val alloc = allocs[i]
                val fee = MoneyMath.calcFeeMinor(alloc, safeFeeBps)
                fees += fee
                values[i] += alloc - fee
            }
            return fees
        }

        fun applyMonthlyReturn(values: LongArray) {
            for (i in values.indices) {
                val r = monthlyReturnBpsByBucket[buckets[i].bucketId] ?: 0
                if (r != 0) {
                    values[i] = MoneyMath.mulDivHalfEven(values[i], MoneyMath.BPS_SCALE + r.toLong(), MoneyMath.BPS_SCALE)
                }
            }
        }

        fun computeWeightsAndMaxDrift(values: LongArray): Pair<Map<String, Int>, Int> {
            val sum = values.sum()
            if (sum <= 0L) {
                val zeros = buckets.associate { it.bucketId to 0 }
                val drift = targets.maxOfOrNull { abs(it) } ?: 0
                return zeros to drift
            }
            val map = LinkedHashMap<String, Int>(buckets.size)
            var maxDrift = 0
            for (i in buckets.indices) {
                val wBps = MoneyMath.mulDivHalfEven(values[i], MoneyMath.BPS_SCALE, sum).toInt()
                map[buckets[i].bucketId] = wBps
                val d = abs(wBps - targets[i])
                if (d > maxDrift) maxDrift = d
            }
            return map to maxDrift
        }

        // 1. Lump-Sum Path
        val lumpValues = LongArray(buckets.size) { buckets[it].currentValueBaseMinor }
        val lumpFees = deployChunk(lumpValues, safeDeploy)
        val (_, lumpPostDeployDrift) = computeWeightsAndMaxDrift(lumpValues)
        repeat(safeMonths) {
            applyMonthlyReturn(lumpValues)
        }
        val (lumpFinalWeights, lumpFinalDrift) = computeWeightsAndMaxDrift(lumpValues)
        val lumpResult = LumpSumPathResult(
            totalFeesBaseMinor = lumpFees,
            postDeployMaxDriftBps = lumpPostDeployDrift,
            endingTotalBaseMinor = lumpValues.sum(),
            finalWeightsBps = lumpFinalWeights,
            finalMaxDriftBps = lumpFinalDrift,
        )

        // 2. N-Month DCA Path
        val baseInstallment = safeDeploy / safeMonths.toLong()
        val remainder = (safeDeploy % safeMonths.toLong()).toInt()
        val installments = List(safeMonths) { idx ->
            if (idx < remainder) baseInstallment + 1L else baseInstallment
        }

        val dcaValues = LongArray(buckets.size) { buckets[it].currentValueBaseMinor }
        var dcaTotalFees = 0L
        var deployedCumulative = 0L
        var undeployedCash = safeDeploy
        val curve = mutableListOf<DcaMonthConvergencePoint>()

        for (m in 0 until safeMonths) {
            val inst = installments[m]
            undeployedCash = (undeployedCash - inst).coerceAtLeast(0L)
            dcaTotalFees += deployChunk(dcaValues, inst)
            deployedCumulative += inst
            val (_, postDrift) = computeWeightsAndMaxDrift(dcaValues)

            applyMonthlyReturn(dcaValues)
            if (cashMonthlyReturnBps != 0 && undeployedCash > 0L) {
                undeployedCash = MoneyMath.mulDivHalfEven(
                    undeployedCash,
                    MoneyMath.BPS_SCALE + cashMonthlyReturnBps.toLong(),
                    MoneyMath.BPS_SCALE,
                )
            }
            val (_, endDrift) = computeWeightsAndMaxDrift(dcaValues)
            curve += DcaMonthConvergencePoint(
                month = m + 1,
                installmentMinor = inst,
                deployedCumulativeMinor = deployedCumulative,
                postDeployMaxDriftBps = postDrift,
                endOfMonthMaxDriftBps = endDrift,
                investedPortfolioBaseMinor = dcaValues.sum(),
                undeployedCashBaseMinor = undeployedCash,
            )
        }

        val (dcaFinalWeights, dcaFinalDrift) = computeWeightsAndMaxDrift(dcaValues)
        val dcaEndingTotal = dcaValues.sum() + undeployedCash
        val dcaResult = DcaPathResult(
            monthsN = safeMonths,
            monthlyInstallmentsMinor = installments,
            totalFeesBaseMinor = dcaTotalFees,
            endingTotalBaseMinor = dcaEndingTotal,
            finalWeightsBps = dcaFinalWeights,
            finalMaxDriftBps = dcaFinalDrift,
            convergenceCurve = curve,
        )

        return LumpSumVsDcaResult(
            baseCurrency = baseCurrency.trim().uppercase(),
            lumpSum = lumpResult,
            dca = dcaResult,
            comparison = LumpSumVsDcaComparison(
                endingValueDeltaDcaMinusLumpSumMinor = dcaResult.endingTotalBaseMinor - lumpResult.endingTotalBaseMinor,
                driftDeltaDcaMinusLumpSumBps = dcaResult.finalMaxDriftBps - lumpResult.finalMaxDriftBps,
            ),
        )
    }
}
