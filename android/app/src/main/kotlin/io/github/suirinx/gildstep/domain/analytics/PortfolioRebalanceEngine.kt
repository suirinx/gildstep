package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.money.MoneyMath
import kotlinx.serialization.Serializable
import kotlin.math.abs

@Serializable
enum class RebalanceTargetKind {
    HOLDING,
    ASSET_CLASS,
}

@Serializable
enum class RebalanceStrategyMode {
    FULL_REBALANCE,
    INCREMENTAL_BUY_ONLY,
}

@Serializable
data class RebalanceTargetLine(
    val key: String,
    val symbol: String? = null,
    val displayName: String,
    val market: String = "US",
    val targetBps: Int,
    val assetClass: String? = null,
    val unitPriceBaseMinor: Long? = null,
)

@Serializable
data class SavedRebalanceStrategy(
    val id: String,
    val name: String,
    val targetKind: RebalanceTargetKind = RebalanceTargetKind.HOLDING,
    val mergeEquivalentIndices: Boolean = true,
    val targets: List<RebalanceTargetLine>,
    val updatedAtUtc: String = "",
)

data class RebalanceActionItem(
    val key: String,
    val symbol: String?,
    val displayName: String,
    val mergedSourceSymbols: List<String>,
    val currentValueBaseMinor: Long,
    val currentWeightBps: Int,
    val targetWeightBps: Int,
    val postActionWeightBps: Int,
    val driftBps: Int,
    val actionKind: String, // "BUY" | "SELL" | "HOLD"
    val suggestedAmountBaseMinor: Long,
    val estimatedShares: Double?,
    val isUntargetedHolding: Boolean = false,
)

data class RebalanceComputationResult(
    val targetKind: RebalanceTargetKind,
    val mode: RebalanceStrategyMode,
    val mergeEquivalentIndices: Boolean,
    val totalCurrentValueBaseMinor: Long,
    val untargetedHoldingsValueBaseMinor: Long,
    val incrementalCashBaseMinor: Long,
    val postActionTotalValueBaseMinor: Long,
    val targetSumBps: Int,
    val isTargetSumValid: Boolean,
    val totalBuyAmountBaseMinor: Long,
    val totalSellAmountBaseMinor: Long,
    val actions: List<RebalanceActionItem>,
)

/**
 * Round 7 Wave 2: Deterministic Holding-Level & Asset-Class Dual-Mode Portfolio Rebalance Engine.
 *
 * Supports:
 * - Holding-level targets (`QQQ 50% + VOO 50%`) including BOTH held and unheld targets.
 * - Asset-class targets (`equity_us / equity_cn / fixed_income / cash`).
 * - Optional canonical Index Equivalence Merge via [IndexEquivalenceResolver]
 *   (e.g. held `513100` & `016532` seamlessly aggregate into a `QQQ` target bucket).
 * - Two execution strategies:
 *   1. [RebalanceStrategyMode.FULL_REBALANCE]: Rebalance existing capital (sell overweight, buy underweight).
 *   2. [RebalanceStrategyMode.INCREMENTAL_BUY_ONLY]: Strictly buy-only allocation of new cash prioritizing
 *      most underweight targets with exact minor-unit conservation and ZERO sells!
 */
object PortfolioRebalanceEngine {

    const val FULL_BPS = 10_000
    const val ACTION_BUY = "BUY"
    const val ACTION_SELL = "SELL"
    const val ACTION_HOLD = "HOLD"

    /**
     * Deterministically normalizes positive target weights so their sum equals exactly `10_000 bps` (100.00%)
     * using largest-remainder integer allocation.
     */
    fun normalizeTargetsTo10000Bps(targets: List<RebalanceTargetLine>): List<RebalanceTargetLine> {
        if (targets.isEmpty()) return emptyList()
        val positiveSum = targets.sumOf { it.targetBps.coerceAtLeast(0).toLong() }
        if (positiveSum <= 0L) {
            val base = FULL_BPS / targets.size
            val rem = FULL_BPS - base * targets.size
            return targets.mapIndexed { idx, line ->
                line.copy(targetBps = base + if (idx < rem) 1 else 0)
            }
        }
        val rawScaled = targets.map { line ->
            val w = line.targetBps.coerceAtLeast(0).toLong()
            val exactNum = w * FULL_BPS.toLong()
            val floorVal = (exactNum / positiveSum).toInt()
            val remainder = exactNum % positiveSum
            Triple(line, floorVal, remainder)
        }
        var remaining = FULL_BPS - rawScaled.sumOf { it.second }
        val orderByRemainder = rawScaled.indices.sortedWith(
            compareByDescending<Int> { rawScaled[it].third }.thenBy { it },
        )
        val adjusted = rawScaled.map { it.second }.toMutableList()
        var cursor = 0
        while (remaining > 0 && orderByRemainder.isNotEmpty()) {
            adjusted[orderByRemainder[cursor % orderByRemainder.size]] += 1
            remaining -= 1
            cursor += 1
        }
        return targets.mapIndexed { idx, line -> line.copy(targetBps = adjusted[idx]) }
    }

    fun compute(
        holdings: List<ComputedHolding>,
        targets: List<RebalanceTargetLine>,
        targetKind: RebalanceTargetKind,
        mode: RebalanceStrategyMode,
        mergeEquivalentIndices: Boolean = true,
        incrementalCashBaseMinor: Long = 0L,
        cashBaseMinor: Long = 0L,
        minTradeBaseMinor: Long = 0L,
        includeUntargetedSellRows: Boolean = true,
    ): RebalanceComputationResult {
        val cleanTargets = targets.filter { it.targetBps >= 0 }
        val targetSumBps = cleanTargets.sumOf { it.targetBps }
        val isTargetSumValid = cleanTargets.isNotEmpty() && targetSumBps == FULL_BPS
        val safeNewCash = incrementalCashBaseMinor.coerceAtLeast(0L)

        // Filter holdings with valid non-negative base market value (or fallback cost basis if quote missing? NO: strict market value >= 0)
        val valuedHoldings = holdings.filter { it.quantityScaled > 0L && (it.marketValueBaseMinor ?: 0L) > 0L }

        val bucketValues = linkedMapOf<String, Long>()
        val bucketMergedSymbols = linkedMapOf<String, LinkedHashSet<String>>()
        val bucketUnitPriceBase = linkedMapOf<String, Long>()

        for (t in cleanTargets) {
            bucketValues[t.key] = 0L
            bucketMergedSymbols[t.key] = linkedSetOf()
            if (t.unitPriceBaseMinor != null && t.unitPriceBaseMinor > 0L) {
                bucketUnitPriceBase[t.key] = t.unitPriceBaseMinor
            }
        }

        // Pre-resolve canonical index families for HOLDING targets when index equivalence merge is enabled
        val targetIndexFamilyByKey: Map<String, String> = if (targetKind == RebalanceTargetKind.HOLDING && mergeEquivalentIndices) {
            buildMap {
                for (t in cleanTargets) {
                    val sym = t.symbol ?: t.key
                    val spec = IndexEquivalenceResolver.resolve(sym, t.displayName)
                    if (spec != null) {
                        put(t.key, spec.indexKey)
                    }
                }
            }
        } else {
            emptyMap()
        }

        val untargetedRows = mutableListOf<ComputedHolding>()

        for (h in valuedHoldings) {
            val mv = h.marketValueBaseMinor ?: continue
            val matchedTargetKey: String? = when (targetKind) {
                RebalanceTargetKind.ASSET_CLASS -> {
                    cleanTargets.firstOrNull { t ->
                        val cls = (t.assetClass ?: t.key).trim()
                        cls.equals(h.assetClass, ignoreCase = true)
                    }?.key
                }

                RebalanceTargetKind.HOLDING -> {
                    val normSym = normalizeTicker(h.symbol)
                    val directMatch = cleanTargets.firstOrNull { t ->
                        normalizeTicker(t.symbol ?: t.key) == normSym
                    }
                    if (directMatch != null) {
                        directMatch.key
                    } else if (mergeEquivalentIndices) {
                        val hSpec = IndexEquivalenceResolver.resolve(h.symbol, h.name)
                        if (hSpec != null) {
                            cleanTargets.firstOrNull { t -> targetIndexFamilyByKey[t.key] == hSpec.indexKey }?.key
                        } else {
                            null
                        }
                    } else {
                        null
                    }
                }
            }

            if (matchedTargetKey != null) {
                bucketValues[matchedTargetKey] = (bucketValues[matchedTargetKey] ?: 0L) + mv
                val mergedSet = bucketMergedSymbols.getOrPut(matchedTargetKey) { linkedSetOf() }
                val targetSym = cleanTargets.firstOrNull { it.key == matchedTargetKey }?.symbol
                if (targetSym == null || normalizeTicker(h.symbol) != normalizeTicker(targetSym)) {
                    mergedSet += h.symbol
                }
                if (matchedTargetKey !in bucketUnitPriceBase && h.quantityScaled > 0L) {
                    val unitMinor = estimateUnitPriceBaseMinor(mv, h.quantityScaled)
                    if (unitMinor != null && unitMinor > 0L) {
                        bucketUnitPriceBase[matchedTargetKey] = unitMinor
                    }
                }
            } else {
                untargetedRows += h
            }
        }

        // For ASSET_CLASS mode, if there is an explicit "cash" target, credit cashBaseMinor into it
        val hasCashTarget = targetKind == RebalanceTargetKind.ASSET_CLASS &&
            cleanTargets.any { (it.assetClass ?: it.key).equals("cash", ignoreCase = true) }
        if (hasCashTarget && cashBaseMinor > 0L) {
            val cashKey = cleanTargets.first { (it.assetClass ?: it.key).equals("cash", ignoreCase = true) }.key
            bucketValues[cashKey] = (bucketValues[cashKey] ?: 0L) + cashBaseMinor
        }

        val untargetedValue = untargetedRows.sumOf { it.marketValueBaseMinor ?: 0L }
        val totalCurrentValue = bucketValues.values.sum() + untargetedValue
        val effectiveNewCash = if (mode == RebalanceStrategyMode.INCREMENTAL_BUY_ONLY) safeNewCash else safeNewCash
        val postActionTotal = totalCurrentValue + effectiveNewCash

        val actions = mutableListOf<RebalanceActionItem>()

        when (mode) {
            RebalanceStrategyMode.FULL_REBALANCE -> {
                for (t in cleanTargets) {
                    val curVal = bucketValues[t.key] ?: 0L
                    val curWeight = computeWeightBps(curVal, totalCurrentValue)
                    val desiredVal = if (postActionTotal > 0L && isTargetSumValid) {
                        MoneyMath.mulDivHalfEven(postActionTotal, t.targetBps.toLong(), FULL_BPS.toLong())
                    } else {
                        0L
                    }
                    val rawDelta = desiredVal - curVal
                    val (actionKind, amount) = when {
                        abs(rawDelta) < minTradeBaseMinor || rawDelta == 0L -> ACTION_HOLD to 0L
                        rawDelta > 0L -> ACTION_BUY to rawDelta
                        else -> ACTION_SELL to abs(rawDelta)
                    }
                    val postVal = when (actionKind) {
                        ACTION_BUY -> curVal + amount
                        ACTION_SELL -> (curVal - amount).coerceAtLeast(0L)
                        else -> curVal
                    }
                    actions += RebalanceActionItem(
                        key = t.key,
                        symbol = t.symbol,
                        displayName = t.displayName,
                        mergedSourceSymbols = bucketMergedSymbols[t.key]?.toList().orEmpty(),
                        currentValueBaseMinor = curVal,
                        currentWeightBps = curWeight,
                        targetWeightBps = t.targetBps,
                        postActionWeightBps = computeWeightBps(postVal, postActionTotal),
                        driftBps = curWeight - t.targetBps,
                        actionKind = actionKind,
                        suggestedAmountBaseMinor = amount,
                        estimatedShares = estimateShares(amount, bucketUnitPriceBase[t.key]),
                        isUntargetedHolding = false,
                    )
                }

                if (includeUntargetedSellRows && isTargetSumValid) {
                    for (u in untargetedRows) {
                        val mv = u.marketValueBaseMinor ?: 0L
                        if (mv <= 0L) continue
                        val curWeight = computeWeightBps(mv, totalCurrentValue)
                        val actionKind = if (mv >= minTradeBaseMinor) ACTION_SELL else ACTION_HOLD
                        val amount = if (actionKind == ACTION_SELL) mv else 0L
                        val unitMinor = estimateUnitPriceBaseMinor(mv, u.quantityScaled)
                        actions += RebalanceActionItem(
                            key = "untargeted:${u.assetId}",
                            symbol = u.symbol,
                            displayName = u.name,
                            mergedSourceSymbols = emptyList(),
                            currentValueBaseMinor = mv,
                            currentWeightBps = curWeight,
                            targetWeightBps = 0,
                            postActionWeightBps = if (actionKind == ACTION_SELL) 0 else computeWeightBps(mv, postActionTotal),
                            driftBps = curWeight,
                            actionKind = actionKind,
                            suggestedAmountBaseMinor = amount,
                            estimatedShares = estimateShares(amount, unitMinor),
                            isUntargetedHolding = true,
                        )
                    }
                }
            }

            RebalanceStrategyMode.INCREMENTAL_BUY_ONLY -> {
                // Strictly BUY-ONLY: ZERO SELL rows! Allocate `effectiveNewCash` to underweight shortfalls first.
                val shortfalls = cleanTargets.map { t ->
                    val curVal = bucketValues[t.key] ?: 0L
                    val desiredVal = if (postActionTotal > 0L && isTargetSumValid) {
                        MoneyMath.mulDivHalfEven(postActionTotal, t.targetBps.toLong(), FULL_BPS.toLong())
                    } else {
                        0L
                    }
                    (desiredVal - curVal).coerceAtLeast(0L)
                }
                val allocatedBuys: List<Long> = if (!isTargetSumValid || effectiveNewCash <= 0L) {
                    List(cleanTargets.size) { 0L }
                } else {
                    val totalShortfall = shortfalls.sum()
                    if (totalShortfall > 0L) {
                        distributeIntegerProportionally(effectiveNewCash, shortfalls)
                    } else {
                        distributeIntegerProportionally(effectiveNewCash, cleanTargets.map { it.targetBps.toLong() })
                    }
                }

                cleanTargets.forEachIndexed { idx, t ->
                    val curVal = bucketValues[t.key] ?: 0L
                    val curWeight = computeWeightBps(curVal, totalCurrentValue)
                    val buyAmt = allocatedBuys[idx]
                    val actionKind = if (buyAmt > 0L && buyAmt >= minTradeBaseMinor) ACTION_BUY else ACTION_HOLD
                    val effectiveBuy = if (actionKind == ACTION_BUY) buyAmt else 0L
                    val postVal = curVal + effectiveBuy
                    actions += RebalanceActionItem(
                        key = t.key,
                        symbol = t.symbol,
                        displayName = t.displayName,
                        mergedSourceSymbols = bucketMergedSymbols[t.key]?.toList().orEmpty(),
                        currentValueBaseMinor = curVal,
                        currentWeightBps = curWeight,
                        targetWeightBps = t.targetBps,
                        postActionWeightBps = computeWeightBps(postVal, postActionTotal),
                        driftBps = curWeight - t.targetBps,
                        actionKind = actionKind,
                        suggestedAmountBaseMinor = effectiveBuy,
                        estimatedShares = estimateShares(effectiveBuy, bucketUnitPriceBase[t.key]),
                        isUntargetedHolding = false,
                    )
                }
            }
        }

        val sortedActions = actions.sortedWith(
            compareBy<RebalanceActionItem> {
                when (it.actionKind) {
                    ACTION_BUY -> 0
                    ACTION_SELL -> 1
                    else -> 2
                }
            }.thenByDescending { it.suggestedAmountBaseMinor }.thenBy { it.key },
        )

        return RebalanceComputationResult(
            targetKind = targetKind,
            mode = mode,
            mergeEquivalentIndices = mergeEquivalentIndices,
            totalCurrentValueBaseMinor = totalCurrentValue,
            untargetedHoldingsValueBaseMinor = untargetedValue,
            incrementalCashBaseMinor = effectiveNewCash,
            postActionTotalValueBaseMinor = postActionTotal,
            targetSumBps = targetSumBps,
            isTargetSumValid = isTargetSumValid,
            totalBuyAmountBaseMinor = sortedActions.filter { it.actionKind == ACTION_BUY }.sumOf { it.suggestedAmountBaseMinor },
            totalSellAmountBaseMinor = sortedActions.filter { it.actionKind == ACTION_SELL }.sumOf { it.suggestedAmountBaseMinor },
            actions = sortedActions,
        )
    }

    /**
     * Generates a clean copyable plain-text rebalance execution checklist.
     * Respects [privacyMasked] strictly so zero real monetary digits or canary values ever leak!
     */
    fun formatChecklistText(
        result: RebalanceComputationResult,
        currency: String,
        privacyMasked: Boolean,
        isZh: Boolean,
    ): String = buildString {
        val modeLabel = when (result.mode) {
            RebalanceStrategyMode.FULL_REBALANCE ->
                if (isZh) "变动现有资金（全量再平衡）" else "Full Rebalance (Buy & Sell)"
            RebalanceStrategyMode.INCREMENTAL_BUY_ONLY ->
                if (isZh) "纯后续补仓（只买不卖）" else "Incremental Buy-Only"
        }
        appendLine(if (isZh) "【星阶 · 组合再平衡执行清单】" else "[Gildstep Rebalance Checklist]")
        appendLine(if (isZh) "策略模式：$modeLabel" else "Mode: $modeLabel")
        appendLine(
            if (isZh) {
                "当前持仓市值：${PrivacyFormatters.formatMinorCurrency(result.totalCurrentValueBaseMinor, currency, privacyMasked)}"
            } else {
                "Current Holdings Value: ${PrivacyFormatters.formatMinorCurrency(result.totalCurrentValueBaseMinor, currency, privacyMasked)}"
            },
        )
        if (result.incrementalCashBaseMinor > 0L) {
            appendLine(
                if (isZh) {
                    "本次新增资金：${PrivacyFormatters.formatMinorCurrency(result.incrementalCashBaseMinor, currency, privacyMasked)}"
                } else {
                    "New Cash Contribution: ${PrivacyFormatters.formatMinorCurrency(result.incrementalCashBaseMinor, currency, privacyMasked)}"
                },
            )
        }
        appendLine("---")
        for (a in result.actions) {
            val actionTag = when (a.actionKind) {
                ACTION_BUY -> if (isZh) "买入" else "BUY"
                ACTION_SELL -> if (isZh) "卖出" else "SELL"
                else -> if (isZh) "持有" else "HOLD"
            }
            val amtText = PrivacyFormatters.formatMinorCurrency(a.suggestedAmountBaseMinor, currency, privacyMasked)
            val curPct = formatBpsPercent(a.currentWeightBps)
            val tgtPct = formatBpsPercent(a.targetWeightBps)
            val label = if (!a.symbol.isNullOrBlank() && !a.displayName.contains(a.symbol, ignoreCase = true)) {
                "${a.displayName} (${a.symbol})"
            } else {
                a.displayName
            }
            val mergedSuffix = if (a.mergedSourceSymbols.isNotEmpty()) {
                if (isZh) " [含同指数: ${a.mergedSourceSymbols.joinToString(", ")}]" else " [merged: ${a.mergedSourceSymbols.joinToString(", ")}]"
            } else {
                ""
            }
            val sharesSuffix = if (!privacyMasked && a.estimatedShares != null && a.estimatedShares > 0.0 && a.actionKind != ACTION_HOLD) {
                val sFmt = String.format(java.util.Locale.US, "%.2f", a.estimatedShares)
                if (isZh) " (约 $sFmt 份)" else " (~$sFmt sh)"
            } else {
                ""
            }
            appendLine("• [$actionTag] $label$mergedSuffix | $curPct → $tgtPct | $amtText$sharesSuffix")
        }
    }.trim()

    private fun distributeIntegerProportionally(totalAmount: Long, weights: List<Long>): List<Long> {
        if (totalAmount <= 0L || weights.isEmpty()) return List(weights.size) { 0L }
        val positiveTotalWeight = weights.sumOf { it.coerceAtLeast(0L) }
        if (positiveTotalWeight <= 0L) return List(weights.size) { 0L }

        val bigTotal = java.math.BigInteger.valueOf(totalAmount)
        val bigDenom = java.math.BigInteger.valueOf(positiveTotalWeight)
        val floors = LongArray(weights.size)
        val remainders = Array(weights.size) { java.math.BigInteger.ZERO }
        var sumFloor = 0L

        for (i in weights.indices) {
            val w = weights[i].coerceAtLeast(0L)
            if (w == 0L) continue
            val (q, r) = bigTotal.multiply(java.math.BigInteger.valueOf(w)).divideAndRemainder(bigDenom)
            floors[i] = q.toLong()
            remainders[i] = r
            sumFloor += floors[i]
        }

        var rem = (totalAmount - sumFloor).toInt()
        val order = weights.indices
            .filter { weights[it] > 0L }
            .sortedWith(compareByDescending<Int> { remainders[it] }.thenByDescending { weights[it] }.thenBy { it })
        var cursor = 0
        while (rem > 0 && order.isNotEmpty()) {
            floors[order[cursor % order.size]] += 1L
            rem -= 1
            cursor += 1
        }
        return floors.toList()
    }

    private fun computeWeightBps(valueMinor: Long, totalMinor: Long): Int {
        if (totalMinor <= 0L || valueMinor <= 0L) return 0
        return MoneyMath.mulDivHalfEven(valueMinor, FULL_BPS.toLong(), totalMinor).toInt().coerceIn(0, FULL_BPS)
    }

    private fun estimateUnitPriceBaseMinor(marketValueBaseMinor: Long, quantityScaled: Long): Long? {
        if (marketValueBaseMinor <= 0L || quantityScaled <= 0L) return null
        return MoneyMath.mulDivHalfEven(marketValueBaseMinor, MoneyMath.QTY_SCALE, quantityScaled).takeIf { it > 0L }
    }

    private fun estimateShares(amountBaseMinor: Long, unitPriceBaseMinor: Long?): Double? {
        if (amountBaseMinor <= 0L || unitPriceBaseMinor == null || unitPriceBaseMinor <= 0L) return null
        return amountBaseMinor.toDouble() / unitPriceBaseMinor.toDouble()
    }

    private fun normalizeTicker(raw: String): String = raw.trim()
        .uppercase()
        .removePrefix("SH")
        .removePrefix("SZ")
        .removePrefix("BJ")
        .removeSuffix(".SH")
        .removeSuffix(".SZ")
        .removeSuffix(".SS")
        .removeSuffix(".BJ")
        .removeSuffix(".OF")
        .removeSuffix(".HK")

    private fun formatBpsPercent(bps: Int): String {
        val whole = bps / 100
        val frac = abs(bps % 100)
        return if (frac == 0) "$whole%" else "$whole.${frac.toString().padStart(2, '0')}%"
    }
}
