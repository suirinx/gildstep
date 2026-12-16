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
    )

    fun compute(
        summary: PortfolioValuationSummary,
        disclosures: List<FundTopHoldingsDisclosure> = emptyList(),
        isZh: Boolean = true,
    ): PortfolioCompositionSnapshot {
        val activeHoldings = summary.holdings.filter { it.quantityScaled > 0L }
        val valuedHoldings = activeHoldings.filter { (it.marketValueBaseMinor ?: 0L) > 0L }
        val unvaluedCount = activeHoldings.size - valuedHoldings.size
        val totalValued = valuedHoldings.sumOf { it.marketValueBaseMinor ?: 0L }
        val coverageBps = if (activeHoldings.isEmpty()) {
            0
        } else {
            ((valuedHoldings.size.toDouble() / activeHoldings.size.toDouble()) * 10_000.0).roundToInt()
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

        val byLookthrough = buildLookthroughSlices(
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
            byLookthrough = byLookthrough,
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

    private fun buildLookthroughSlices(
        valuedHoldings: List<ComputedHolding>,
        disclosures: List<FundTopHoldingsDisclosure>,
        totalValued: Long,
        isZh: Boolean,
    ): List<CompositionSlice> {
        if (valuedHoldings.isEmpty() || totalValued <= 0L) return emptyList()
        val discByCode = disclosures.associateBy {
            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundCode, "CN_OTC_FUND")
        }
        data class Acc(var value: Long, var count: Int, val labelZh: String, val labelEn: String)
        val exposed = linkedMapOf<String, Acc>()

        for (h in valuedHoldings) {
            val mv = h.marketValueBaseMinor ?: 0L
            if (mv <= 0L) continue
            val normCode = FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, "CN_OTC_FUND")
            val disc = discByCode[normCode]
            if (disc != null && disc.positions.isNotEmpty()) {
                var allocated = 0L
                for (pos in disc.positions) {
                    val key = FundLookthroughAndOverlapEngine.normalizeSymbolKey(pos.symbol, pos.market)
                    val part = (mv.toDouble() * pos.weightBps.toDouble() / 10_000.0).toLong().coerceAtLeast(0L)
                    if (part <= 0L) continue
                    allocated += part
                    val nameEn = if (UsStockNamePolicy.isUsMarket(pos.market)) {
                        UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.nameEn)
                    } else {
                        pos.nameEn
                    }
                    val nameZh = pos.displayName(isZh = true)
                    val prev = exposed[key]
                    if (prev == null) {
                        exposed[key] = Acc(part, 1, "$nameZh (${pos.symbol})", "$nameEn (${pos.symbol})")
                    } else {
                        prev.value += part
                        prev.count += 1
                    }
                }
                val undis = (mv - allocated).coerceAtLeast(0L)
                if (undis > 0L) {
                    val prev = exposed["__undisclosed__"]
                    if (prev == null) {
                        exposed["__undisclosed__"] = Acc(undis, 1, "基金其余未披露成分", "Undisclosed Fund Remainder")
                    } else {
                        prev.value += undis
                        prev.count += 1
                    }
                }
            } else {
                val key = FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, h.market)
                val label = displayHoldingName(h)
                val prev = exposed[key]
                if (prev == null) {
                    exposed[key] = Acc(mv, 1, "$label (${h.symbol})", "$label (${h.symbol})")
                } else {
                    prev.value += mv
                    prev.count += 1
                }
            }
        }

        val sorted = exposed.entries
            .filter { it.key != "__undisclosed__" }
            .sortedByDescending { it.value.value }
        val top = sorted.take(8).map { (k, acc) ->
            CompositionSlice(
                key = k,
                labelZh = acc.labelZh,
                labelEn = acc.labelEn,
                valueBaseMinor = acc.value,
                weightBps = weightBps(acc.value, totalValued),
                itemCount = acc.count,
            )
        }
        val otherVal = sorted.drop(8).sumOf { it.value.value } + (exposed["__undisclosed__"]?.value ?: 0L)
        return if (otherVal > 0L) {
            top + CompositionSlice(
                key = "__other_exposure__",
                labelZh = "其余穿透与未披露",
                labelEn = "Other & Undisclosed",
                valueBaseMinor = otherVal,
                weightBps = weightBps(otherVal, totalValued),
                itemCount = (sorted.size - 8).coerceAtLeast(0) + (exposed["__undisclosed__"]?.count ?: 0),
            )
        } else {
            top
        }
    }

    private fun weightBps(part: Long, total: Long): Int {
        if (total <= 0L || part <= 0L) return 0
        return ((part.toDouble() / total.toDouble()) * 10_000.0).roundToInt().coerceIn(0, 10_000)
    }
}
