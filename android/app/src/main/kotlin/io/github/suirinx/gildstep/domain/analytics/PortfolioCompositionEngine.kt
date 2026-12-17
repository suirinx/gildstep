package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import kotlin.math.roundToInt

/**
 * Pure deterministic Portfolio Composition Engine (Round 5 Batch 3).
 *
 * Strictly weighted by ACTUAL HOLDING MARKET VALUE in base currency (`marketValueBaseMinor`),
 * NEVER equal-weighted across funds or holdings.
 */
object PortfolioCompositionEngine {

    data class CompositionSlice(
        val key: String,
        val labelZh: String,
        val labelEn: String,
        val valueBaseMinor: Long,
        val weightBps: Int,
        val itemCount: Int,
    )

    data class PortfolioCompositionSnapshot(
        val baseCurrency: String,
        val totalValuedBaseMinor: Long,
        val productCount: Int,
        val unvaluedHoldingCount: Int,
        /** Value-weighted valuation coverage bps (falls back to count ratio only if unvalued holdings have zero cost basis). */
        val valuationCoverageBps: Int,
        val largestSingleName: String?,
        val largestSingleWeightBps: Int,
        val top3ConcentrationBps: Int,
        val top5ConcentrationBps: Int,
        val byProductType: List<CompositionSlice>,
        val byDirection: List<CompositionSlice>,
        val byHolding: List<CompositionSlice>,
        val byRegion: List<CompositionSlice>,
        val byCurrency: List<CompositionSlice>,
        val byLookthrough: List<CompositionSlice>,
        /** Round 6 Addendum #2: Unified passive index exposure groups (e.g. 513100 + QQQ + 270042 -> NASDAQ_100). */
        val unifiedIndexExposures: List<UnifiedIndexExposureItem> = emptyList(),
        /** Round 6 Batch 6: Value-weighted disclosure coverage across all holdings (passive full-index counts at tracking ratio). */
        val disclosureCoverageBps: Int = 10_000,
    )

    fun compute(
        summary: PortfolioValuationSummary,
        disclosures: List<FundTopHoldingsDisclosure> = emptyList(),
        isZh: Boolean = true,
    ): PortfolioCompositionSnapshot {
        val activeHoldings = summary.holdings.filter { it.quantityScaled > 0L }
        val valuedHoldings = activeHoldings.filter { (it.marketValueBaseMinor ?: 0L) > 0L }
        val unvaluedHoldings = activeHoldings.filter { (it.marketValueBaseMinor ?: 0L) <= 0L }
        val unvaluedCount = unvaluedHoldings.size
        val totalValued = valuedHoldings.sumOf { it.marketValueBaseMinor ?: 0L }
        val unvaluedCostFallback = unvaluedHoldings.sumOf { (it.costBasisBaseMinor ?: 0L).coerceAtLeast(0L) }
        val coverageBps = when {
            activeHoldings.isEmpty() -> 0
            unvaluedCount == 0 -> 10_000
            totalValued + unvaluedCostFallback > 0L -> weightBps(totalValued, totalValued + unvaluedCostFallback)
            else -> ((valuedHoldings.size.toDouble() / activeHoldings.size.toDouble()) * 10_000.0).roundToInt()
        }

        val sortedByValue = valuedHoldings.sortedByDescending { it.marketValueBaseMinor ?: 0L }
        val largest = sortedByValue.firstOrNull()
        val largestBps = if (totalValued > 0L && largest != null) {
            weightBps(largest.marketValueBaseMinor ?: 0L, totalValued)
        } else 0
        val top3Bps = if (totalValued > 0L) {
            weightBps(sortedByValue.take(3).sumOf { it.marketValueBaseMinor ?: 0L }, totalValued)
        } else 0
        val top5Bps = if (totalValued > 0L) {
            weightBps(sortedByValue.take(5).sumOf { it.marketValueBaseMinor ?: 0L }, totalValued)
        } else 0

        val byProductType = aggregateBuckets(
            holdings = valuedHoldings,
            totalValued = totalValued,
            classifier = { classifyProductType(it) },
        )

        val byDirection = aggregateBuckets(
            holdings = valuedHoldings,
            totalValued = totalValued,
            classifier = { classifyDirection(it) },
        )

        val byHolding = buildHoldingSlices(
            sortedHoldings = sortedByValue,
            totalValued = totalValued,
            maxExplicit = 7,
        )

        val byRegion = aggregateBuckets(
            holdings = valuedHoldings,
            totalValued = totalValued,
            classifier = { classifyRegion(it) },
        )

        val byCurrency = aggregateBuckets(
            holdings = valuedHoldings,
            totalValued = totalValued,
            classifier = { h ->
                val c = h.currency.uppercase()
                Triple(c, c, c)
            },
        )

        val lookthroughResult = buildLookthroughAndIndexExposures(
            valuedHoldings = valuedHoldings,
            disclosures = disclosures,
            totalValued = totalValued,
            isZh = isZh,
        )

        return PortfolioCompositionSnapshot(
            baseCurrency = summary.baseCurrency,
            totalValuedBaseMinor = totalValued,
            productCount = activeHoldings.size,
            unvaluedHoldingCount = unvaluedCount,
            valuationCoverageBps = coverageBps,
            largestSingleName = largest?.let { displayHoldingName(it) },
            largestSingleWeightBps = largestBps,
            top3ConcentrationBps = top3Bps,
            top5ConcentrationBps = top5Bps,
            byProductType = byProductType,
            byDirection = byDirection,
            byHolding = byHolding,
            byRegion = byRegion,
            byCurrency = byCurrency,
            byLookthrough = lookthroughResult.slices,
            unifiedIndexExposures = lookthroughResult.unifiedIndices,
            disclosureCoverageBps = lookthroughResult.disclosureCoverageBps,
        )
    }

    private fun displayHoldingName(h: ComputedHolding): String {
        return if (UsStockNamePolicy.isUsMarket(h.market)) {
            UsStockNamePolicy.resolveCanonicalUsName(h.symbol, rawName = h.name)
        } else {
            h.name
        }
    }

    private fun classifyProductType(h: ComputedHolding): Triple<String, String, String> {
        val m = h.market.uppercase()
        val ac = h.assetClass.lowercase()
        val lowerName = h.name.lowercase()
        return when {
            m == "CN_OTC_FUND" && (
                lowerName.contains("qdii") ||
                    lowerName.contains("纳斯达克") ||
                    lowerName.contains("标普") ||
                    lowerName.contains("全球") ||
                    lowerName.contains("美股") ||
                    lowerName.contains("日经")
                ) -> Triple("qdii_fund", "QDII 基金", "QDII Funds")
            m == "CN_OTC_FUND" || ac == "fund" -> Triple("otc_fund", "场外公募基金", "Mutual Funds")
            m == "CN_ETF" || ac == "etf" || lowerName.contains("etf") -> Triple("etf", "场内 ETF", "ETFs")
            m == "US" -> Triple("us_equity", "美股直接持仓", "US Direct Equities")
            m == "HK" -> Triple("hk_equity", "港股直接持仓", "HK Direct Equities")
            m == "CN_A" -> Triple("cn_equity", "A股直接持仓", "China A Equities")
            m == "CASH_FI" || ac == "cash" || ac == "bond" -> Triple("cash_fi", "现金与固收", "Cash & Fixed Income")
            m == "CRYPTO" || ac == "crypto" -> Triple("crypto", "数字资产", "Digital Assets")
            else -> Triple("other", "其他资产", "Other Assets")
        }
    }

    private fun classifyDirection(h: ComputedHolding): Triple<String, String, String> {
        val text = "${h.symbol} ${h.name}".lowercase()
        return when {
            text.contains("纳斯达克") || text.contains("纳指") || text.contains("qqq") || text.contains("ndx") ->
                Triple("nasdaq100", "纳指 100", "Nasdaq-100")
            text.contains("标普") || text.contains("spy") || text.contains("voo") || text.contains("ivv") ->
                Triple("sp500", "标普 500", "S&P 500")
            text.contains("科技") || text.contains("半导体") || text.contains("芯片") ||
                text.contains("ai") || text.contains("nvda") || text.contains("msft") || text.contains("aapl") || text.contains("tsm") ->
                Triple("tech", "科技成长", "Technology")
            text.contains("黄金") || text.contains("gold") || text.contains("gld") || text.contains("iau") ->
                Triple("gold", "黄金与商品", "Gold & Commodities")
            text.contains("全球") || text.contains("global") || text.contains("vt") || text.contains("日经") || text.contains("印度") ->
                Triple("global", "全球配置", "Global Allocation")
            text.contains("红利") || text.contains("沪深300") || text.contains("中证") || text.contains("恒生") ->
                Triple("broad_dividend", "宽基与红利", "Broad & Dividend")
            h.market.equals("CASH_FI", ignoreCase = true) || h.assetClass.equals("cash", ignoreCase = true) ->
                Triple("cash_fi", "现金固收", "Cash & Bonds")
            else -> Triple("other_dir", "其他方向", "Other Themes")
        }
    }

    private fun classifyRegion(h: ComputedHolding): Triple<String, String, String> {
        val text = "${h.symbol} ${h.name}".lowercase()
        val m = h.market.uppercase()
        return when {
            m == "US" || text.contains("纳斯达克") || text.contains("纳指") || text.contains("标普") || text.contains("美股") ->
                Triple("US", "美国市场", "United States")
            text.contains("全球") || text.contains("global") ->
                Triple("GLOBAL", "全球跨市场", "Global")
            m == "HK" || text.contains("恒生") || text.contains("港股") ->
                Triple("HK", "中国香港", "Hong Kong")
            m == "JP" || text.contains("日经") || text.contains("日本") ->
                Triple("JP", "日本市场", "Japan")
            m == "CN_A" || m == "CN_ETF" || m == "CN_OTC_FUND" ->
                Triple("CN", "中国内地", "Mainland China")
            else -> Triple("OTHER", "其他区域", "Other Regions")
        }
    }

    private fun aggregateBuckets(
        holdings: List<ComputedHolding>,
        totalValued: Long,
        classifier: (ComputedHolding) -> Triple<String, String, String>,
    ): List<CompositionSlice> {
        if (holdings.isEmpty() || totalValued <= 0L) return emptyList()
        data class Acc(var value: Long, var count: Int, val labelZh: String, val labelEn: String)
        val map = linkedMapOf<String, Acc>()
        for (h in holdings) {
            val mv = h.marketValueBaseMinor ?: 0L
            if (mv <= 0L) continue
            val (key, zh, en) = classifier(h)
            val prev = map[key]
            if (prev == null) {
                map[key] = Acc(mv, 1, zh, en)
            } else {
                prev.value += mv
                prev.count += 1
            }
        }
        return map.entries
            .map { (k, acc) ->
                CompositionSlice(
                    key = k,
                    labelZh = acc.labelZh,
                    labelEn = acc.labelEn,
                    valueBaseMinor = acc.value,
                    weightBps = weightBps(acc.value, totalValued),
                    itemCount = acc.count,
                )
            }
            .sortedByDescending { it.valueBaseMinor }
    }

    private fun buildHoldingSlices(
        sortedHoldings: List<ComputedHolding>,
        totalValued: Long,
        maxExplicit: Int,
    ): List<CompositionSlice> {
        if (sortedHoldings.isEmpty() || totalValued <= 0L) return emptyList()
        val head = sortedHoldings.take(maxExplicit).map { h ->
            val mv = h.marketValueBaseMinor ?: 0L
            val label = displayHoldingName(h)
            CompositionSlice(
                key = h.assetId,
                labelZh = "$label (${h.symbol})",
                labelEn = "$label (${h.symbol})",
                valueBaseMinor = mv,
                weightBps = weightBps(mv, totalValued),
                itemCount = 1,
            )
        }
        val tail = sortedHoldings.drop(maxExplicit)
        if (tail.isEmpty()) return head
        val tailSum = tail.sumOf { it.marketValueBaseMinor ?: 0L }
        return head + CompositionSlice(
            key = "__others__",
            labelZh = "其余 ${tail.size} 项持仓",
            labelEn = "${tail.size} Other Holdings",
            valueBaseMinor = tailSum,
            weightBps = weightBps(tailSum, totalValued),
            itemCount = tail.size,
        )
    }

    private data class LookthroughBuildResult(
        val slices: List<CompositionSlice>,
        val unifiedIndices: List<UnifiedIndexExposureItem>,
        val disclosureCoverageBps: Int,
    )

    private fun buildLookthroughAndIndexExposures(
        valuedHoldings: List<ComputedHolding>,
        disclosures: List<FundTopHoldingsDisclosure>,
        totalValued: Long,
        isZh: Boolean,
    ): LookthroughBuildResult {
        if (valuedHoldings.isEmpty() || totalValued <= 0L) {
            return LookthroughBuildResult(emptyList(), emptyList(), 0)
        }
        val discByCode = disclosures.associateBy {
            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundCode, "CN_OTC_FUND")
        }
        data class Acc(var value: Long, var count: Int, val labelZh: String, val labelEn: String)
        data class IndexGroupAcc(
            val spec: PassiveIndexSpec,
            var totalMinor: Long = 0L,
            var effectiveMinor: Long = 0L,
            val symbols: LinkedHashSet<String> = linkedSetOf(),
            val names: LinkedHashSet<String> = linkedSetOf(),
        )

        val exposed = linkedMapOf<String, Acc>()
        val indexGroups = linkedMapOf<String, IndexGroupAcc>()
        var coveredValueMinor = 0L

        fun addBucket(key: String, value: Long, labelZh: String, labelEn: String) {
            if (value <= 0L) return
            val prev = exposed[key]
            if (prev == null) {
                exposed[key] = Acc(value, 1, labelZh, labelEn)
            } else {
                prev.value += value
                prev.count += 1
            }
        }

        for (h in valuedHoldings) {
            val mv = h.marketValueBaseMinor ?: 0L
            if (mv <= 0L) continue
            val normCode = FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, h.market)
            val normFundCode = FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, "CN_OTC_FUND")
            val disc = discByCode[normFundCode] ?: discByCode[normCode]

            // Round 6 Addendum #2: Check canonical passive index equivalence first!
            val preSpec = IndexEquivalenceResolver.resolve(h.symbol, h.name)
            val targetEtfRatio = if (preSpec != null && disc != null) {
                IndexEquivalenceResolver.extractDisclosedTargetEtfRatioBps(preSpec.indexKey, disc.holdingsOrPositions())
            } else null
            val passiveSpec = IndexEquivalenceResolver.resolve(h.symbol, h.name, targetEtfRatio)

            if (passiveSpec != null) {
                val effVal = (mv.toDouble() * passiveSpec.trackingRatioBps.toDouble() / 10_000.0).toLong().coerceIn(0L, mv)
                val grp = indexGroups.getOrPut(passiveSpec.indexKey) { IndexGroupAcc(passiveSpec) }
                grp.totalMinor += mv
                grp.effectiveMinor += effVal
                grp.symbols.add(normCode.ifEmpty { h.symbol })
                grp.names.add(displayHoldingName(h))
            }

            val isFundLike = h.market == "CN_OTC_FUND" || h.market == "CN_ETF" ||
                h.assetClass.lowercase() in setOf("fund", "mutual_fund", "etf")

            if (disc != null && disc.positions.isNotEmpty()) {
                var allocated = 0L
                val totalDiscBps = disc.positions.filter { it.weightBps > 0 && it.changeTag != HoldingChangeTag.EXITED }
                    .sumOf { it.weightBps.toLong() }
                val denom = maxOf(10_000L, totalDiscBps)
                for (pos in disc.positions) {
                    if (pos.weightBps <= 0 || pos.changeTag == HoldingChangeTag.EXITED) continue
                    val key = FundLookthroughAndOverlapEngine.normalizeSymbolKey(pos.symbol, pos.market)
                    val part = (mv.toDouble() * pos.weightBps.toDouble() / denom.toDouble()).toLong().coerceAtLeast(0L)
                        .coerceAtMost((mv - allocated).coerceAtLeast(0L))
                    if (part <= 0L) continue
                    allocated += part
                    val nameEn = if (UsStockNamePolicy.isUsMarket(pos.market)) {
                        UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.nameEn)
                    } else {
                        pos.nameEn.ifBlank { pos.name }
                    }
                    val nameZh = pos.displayName(isZh = true)
                    addBucket(key, part, "$nameZh (${pos.symbol})", "$nameEn (${pos.symbol})")
                }
                val rem = (mv - allocated).coerceAtLeast(0L)
                if (passiveSpec != null) {
                    // Full passive index penetration: remaining tracked index weight is known passive index tail, NOT opaque "未披露"!
                    val targetIndexVal = (mv.toDouble() * passiveSpec.trackingRatioBps.toDouble() / 10_000.0).toLong().coerceIn(0L, mv)
                    val indexTail = (targetIndexVal - allocated).coerceAtLeast(0L).coerceAtMost(rem)
                    if (indexTail > 0L) {
                        addBucket(
                            key = "__index_tail_${passiveSpec.indexKey}__",
                            value = indexTail,
                            labelZh = "${passiveSpec.labelZh}其余成分股（完整指数穿透 · 非仅 Top 10）",
                            labelEn = "${passiveSpec.labelEn} Remaining Constituents (Full Index)",
                        )
                    }
                    val cashBuffer = (rem - indexTail).coerceAtLeast(0L)
                    if (cashBuffer > 0L) {
                        addBucket(
                            key = "__cash_buffer__",
                            value = cashBuffer,
                            labelZh = "联接基金现金及流动性缓冲",
                            labelEn = "Feeder Cash & Liquidity Buffer",
                        )
                    }
                    coveredValueMinor += allocated + indexTail + cashBuffer
                } else {
                    // Active fund / non-index fund: strictly separate disclosed holdings vs explicit "未披露部分"!
                    coveredValueMinor += allocated
                    if (rem > 0L) {
                        addBucket(
                            key = "__undisclosed__",
                            value = rem,
                            labelZh = "未披露部分",
                            labelEn = "Undisclosed Holdings",
                        )
                    }
                }
            } else if (passiveSpec != null) {
                // Passive index ETF/feeder with no local Top-10 table yet -> still recognized as full passive index exposure!
                val targetIndexVal = (mv.toDouble() * passiveSpec.trackingRatioBps.toDouble() / 10_000.0).toLong().coerceIn(0L, mv)
                addBucket(
                    key = "__index_tail_${passiveSpec.indexKey}__",
                    value = targetIndexVal,
                    labelZh = "${passiveSpec.labelZh}其余成分股（完整指数穿透 · 非仅 Top 10）",
                    labelEn = "${passiveSpec.labelEn} Remaining Constituents (Full Index)",
                )
                val cashBuffer = (mv - targetIndexVal).coerceAtLeast(0L)
                if (cashBuffer > 0L) {
                    addBucket(
                        key = "__cash_buffer__",
                        value = cashBuffer,
                        labelZh = "联接基金现金及流动性缓冲",
                        labelEn = "Feeder Cash & Liquidity Buffer",
                    )
                }
                coveredValueMinor += mv
            } else if (isFundLike) {
                // Active fund without disclosure -> explicitly mark as undisclosed rather than faking 100% transparency!
                addBucket(
                    key = "__undisclosed__",
                    value = mv,
                    labelZh = "未披露部分",
                    labelEn = "Undisclosed Holdings",
                )
            } else {
                val key = normCode.ifEmpty { h.symbol }
                val label = displayHoldingName(h)
                addBucket(key, mv, "$label (${h.symbol})", "$label (${h.symbol})")
                coveredValueMinor += mv
            }
        }

        val specialKeys = setOf("__undisclosed__", "__cash_buffer__")
        val regularEntries = exposed.entries
            .filter { it.key !in specialKeys }
            .sortedByDescending { it.value.value }
        val topRegular = regularEntries.take(8).map { (k, acc) ->
            CompositionSlice(
                key = k,
                labelZh = acc.labelZh,
                labelEn = acc.labelEn,
                valueBaseMinor = acc.value,
                weightBps = weightBps(acc.value, totalValued),
                itemCount = acc.count,
            )
        }
        val extraRegular = regularEntries.drop(8)
        val resultSlices = mutableListOf<CompositionSlice>()
        resultSlices.addAll(topRegular)
        if (extraRegular.isNotEmpty()) {
            val extraVal = extraRegular.sumOf { it.value.value }
            resultSlices += CompositionSlice(
                key = "__other_disclosed__",
                labelZh = "其余 ${extraRegular.size} 项已穿透标的",
                labelEn = "${extraRegular.size} Other Penetrated Holdings",
                valueBaseMinor = extraVal,
                weightBps = weightBps(extraVal, totalValued),
                itemCount = extraRegular.size,
            )
        }
        exposed["__cash_buffer__"]?.let { cashAcc ->
            resultSlices += CompositionSlice(
                key = "__cash_buffer__",
                labelZh = cashAcc.labelZh,
                labelEn = cashAcc.labelEn,
                valueBaseMinor = cashAcc.value,
                weightBps = weightBps(cashAcc.value, totalValued),
                itemCount = cashAcc.count,
            )
        }
        exposed["__undisclosed__"]?.let { undisAcc ->
            val pctStr = "%.1f%%".format(weightBps(undisAcc.value, totalValued) / 100.0)
            resultSlices += CompositionSlice(
                key = "__undisclosed__",
                labelZh = "未披露部分 $pctStr",
                labelEn = "Undisclosed $pctStr",
                valueBaseMinor = undisAcc.value,
                weightBps = weightBps(undisAcc.value, totalValued),
                itemCount = undisAcc.count,
            )
        }

        val unifiedIndices = indexGroups.values
            .map { grp ->
                UnifiedIndexExposureItem(
                    indexKey = grp.spec.indexKey,
                    benchmarkSymbol = grp.spec.benchmarkSymbol,
                    labelZh = grp.spec.labelZh,
                    labelEn = grp.spec.labelEn,
                    totalMarketValueBaseMinor = grp.totalMinor,
                    effectiveIndexValueBaseMinor = grp.effectiveMinor,
                    portfolioWeightBps = weightBps(grp.totalMinor, totalValued),
                    effectiveIndexExposureBps = weightBps(grp.effectiveMinor, totalValued),
                    holdingSymbols = grp.symbols.toList(),
                    holdingNames = grp.names.toList(),
                )
            }
            .sortedByDescending { it.totalMarketValueBaseMinor }

        return LookthroughBuildResult(
            slices = resultSlices,
            unifiedIndices = unifiedIndices,
            disclosureCoverageBps = weightBps(coveredValueMinor.coerceAtMost(totalValued), totalValued),
        )
    }

    private fun FundTopHoldingsDisclosure.holdingsOrPositions(): List<DisclosedStockPosition> = positions

    private fun weightBps(part: Long, total: Long): Int {
        if (total <= 0L || part <= 0L) return 0
        return ((part.toDouble() / total.toDouble()) * 10_000.0).roundToInt().coerceIn(0, 10_000)
    }
}
