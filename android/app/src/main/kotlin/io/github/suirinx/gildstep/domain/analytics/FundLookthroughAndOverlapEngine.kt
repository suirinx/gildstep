package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import kotlinx.serialization.Serializable

/**
 * Quarter-over-quarter disclosed holding position change classification.
 */
@Serializable
enum class HoldingChangeTag {
    NEW,
    INCREASED,
    DECREASED,
    UNCHANGED,
    EXITED,
}

/**
 * Single publicly disclosed constituent holding inside a mutual fund, ETF, or feeder fund.
 */
@Serializable
data class DisclosedStockPosition(
    val symbol: String,
    val name: String,
    val market: String,
    /** Portfolio weight in basis points (`10_000 bps = 100.00%`). */
    val weightBps: Int,
    val prevWeightBps: Int? = null,
    val deltaBps: Int? = null,
    val changeTag: HoldingChangeTag = HoldingChangeTag.UNCHANGED,
    val liveChangeBps: Int? = null,
    val sector: String? = null,
    val region: String? = null,
    val nameEn: String = "",
) {
    fun displayName(isZh: Boolean): String =
        io.github.suirinx.gildstep.domain.money.UsStockNamePolicy.resolveCanonicalDisplayName(
            symbol = symbol,
            market = market,
            nameZh = name,
            nameEn = nameEn,
            localeIsZh = isZh,
        )
}

/**
 * Directly held user portfolio position input for recursive look-through aggregation.
 */
@Serializable
data class DirectHoldingInput(
    val symbol: String,
    val name: String,
    val market: String,
    val assetClass: String,
    /** Current valuation in base currency minor units. */
    val marketValueBaseMinor: Long,
    val sector: String? = null,
    val region: String? = null,
    val liveChangeBps: Int? = null,
    val cumulativeReturnBps: Int? = null,
)

/**
 * Public disclosure profile for a fund/ETF used in look-through & calendar matching.
 */
@Serializable
data class FundDisclosureProfile(
    val fundSymbol: String,
    val fundName: String,
    val reportPeriod: String,
    val coverageBps: Int,
    val holdings: List<DisclosedStockPosition>,
    val fundMarket: String? = null,
)

/**
 * Combined direct + indirect look-through exposure for one underlying company/asset.
 */
@Serializable
data class LookthroughExposureItem(
    val symbol: String,
    val name: String,
    val market: String,
    val directValueBaseMinor: Long,
    val indirectValueBaseMinor: Long,
    val totalValueBaseMinor: Long,
    val portfolioWeightBps: Int,
    val heldByFundNames: List<String>,
    val sector: String,
    val region: String,
    val liveChangeBps: Int? = null,
)

/**
 * Sorted sector or region allocation slice.
 */
@Serializable
data class BreakdownSlice(
    val key: String,
    val labelZh: String,
    val labelEn: String,
    val weightBps: Int,
    val valueBaseMinor: Long? = null,
    val count: Int,
)

/**
 * Combined sector + region sorted breakdown result.
 */
@Serializable
data class SectorAndRegionBreakdown(
    val sectors: List<BreakdownSlice>,
    val regions: List<BreakdownSlice>,
)

/**
 * Complete recursive look-through portfolio report with strict zero-double-counting invariant.
 */
@Serializable
data class RecursiveLookthroughResult(
    val totalPortfolioValueBaseMinor: Long,
    val totalLookthroughValueBaseMinor: Long,
    /** Strictly normalized to portfolio net worth: always `<= 10_000` bps (`<= 100.00%`). */
    val totalLookthroughWeightBps: Int,
    val undisclosedFundResidualBaseMinor: Long,
    val exposures: List<LookthroughExposureItem>,
    val sectorBreakdown: List<BreakdownSlice>,
    val regionBreakdown: List<BreakdownSlice>,
    /** Round 6 Addendum #2: Unified passive index exposure groups (e.g. 513100 + QQQ + 270042 -> NASDAQ_100). */
    val unifiedIndexExposures: List<UnifiedIndexExposureItem> = emptyList(),
)

/**
 * Input fund holding set for multi-fund pairwise overlap analysis.
 */
@Serializable
data class FundHoldingSet(
    val fundCode: String,
    val fundName: String,
    val coverageBps: Int,
    val reportPeriod: String = "",
    val holdings: List<DisclosedStockPosition>,
)

/**
 * Single stock held in common between two funds.
 */
@Serializable
data class SharedOverlapStock(
    val symbol: String,
    val name: String,
    val market: String,
    val weightABps: Int,
    val weightBBps: Int,
    /** Exact overlap contribution `min(weightABps, weightBBps)`. */
    val overlapContributionBps: Int,
)

/**
 * Pairwise overlap breakdown between two funds.
 */
@Serializable
data class FundPairOverlap(
    val fundCodeA: String,
    val fundNameA: String,
    val fundCodeB: String,
    val fundNameB: String,
    /** Exact pairwise overlap `sum(min(wA_bps, wB_bps))` or full passive index tracking overlap when same canonical index. */
    val overlapBps: Int,
    val sharedStocks: List<SharedOverlapStock>,
    /** Minimum disclosed coverage across the two funds (`min(coverageA, coverageB)`), or full index tracking ratio when matched. */
    val minDisclosedCoverageBps: Int,
    val coverageNoticeZh: String,
    val coverageNoticeEn: String,
    /** Round 6 Addendum #2: Canonical passive index key when both funds track the exact same passive index. */
    val matchedIndexKey: String? = null,
    val matchedIndexLabelZh: String? = null,
    val matchedIndexLabelEn: String? = null,
    val isFullIndexEquivalence: Boolean = false,
)

/**
 * Full N×N fund overlap matrix + pairwise details.
 */
@Serializable
data class OverlapMatrixResult(
    val funds: List<FundHoldingSet>,
    val pairs: List<FundPairOverlap>,
    /** `matrixBps[fundCodeA][fundCodeB]` equals pairwise overlap bps (diagonal = `10_000`). */
    val matrixBps: Map<String, Map<String, Int>>,
    val highestOverlapPair: FundPairOverlap?,
)

/**
 * Pure deterministic engine for:
 * - C02: Quarterly Top-10 holdings diff (`NEW`, `INCREASED`, `DECREASED`, `UNCHANGED`, `EXITED`)
 * - C03: Multi-level recursive look-through (Feeder -> ETF -> Underlying Stock) with ZERO net-worth double-counting
 * - C09: Multi-fund overlap matrix (`sum min(wA, wB)`) & disclosed coverage notices
 * - Sector & region exposure breakdowns
 */
object FundLookthroughAndOverlapEngine {

    private val SECTOR_LABELS: Map<String, Pair<String, String>> = mapOf(
        "TECHNOLOGY" to ("信息技术" to "Technology"),
        "SEMICONDUCTORS" to ("半导体" to "Semiconductors"),
        "COMMUNICATION" to ("通信与互联网" to "Communication"),
        "CONSUMER" to ("消费" to "Consumer"),
        "CONSUMER_STAPLES" to ("必需消费" to "Consumer Staples"),
        "CONSUMER_DISCRETIONARY" to ("可选消费" to "Consumer Discretionary"),
        "FINANCIALS" to ("金融" to "Financials"),
        "HEALTHCARE" to ("医疗健康" to "Healthcare"),
        "INDUSTRIALS" to ("工业制造" to "Industrials"),
        "ENERGY" to ("能源" to "Energy"),
        "MATERIALS" to ("原材料" to "Materials"),
        "UTILITIES" to ("公用事业" to "Utilities"),
        "GOLD" to ("贵金属与黄金" to "Gold & Precious Metals"),
        "BROAD_INDEX" to ("宽基指数" to "Broad Index"),
        "CASH_FIXED_INCOME" to ("现金与固收" to "Cash & Fixed Income"),
        "OTHER" to ("其他" to "Other"),
    )

    private val REGION_LABELS: Map<String, Pair<String, String>> = mapOf(
        "CN" to ("中国内地" to "Mainland China"),
        "HK" to ("中国香港" to "Hong Kong"),
        "US" to ("美国" to "United States"),
        "JP" to ("日本" to "Japan"),
        "KR" to ("韩国" to "South Korea"),
        "GLOBAL" to ("全球" to "Global"),
        "COMMODITY" to ("大宗商品" to "Commodity"),
        "OTHER" to ("其他地区" to "Other"),
    )

    /**
     * Canonicalizes a ticker/code for cross-quarter and cross-fund matching
     * (e.g. `"hk00700"` / `"700"` -> `"00700"`, `"US.AAPL"` -> `"AAPL"`, `"SH600519"` -> `"600519"`).
     */
    fun normalizeSymbolKey(symbol: String, market: String = ""): String {
        val raw = symbol.trim().uppercase()
        if (raw.isEmpty()) return ""
        val stripped = raw
            .removePrefix("US.")
            .removePrefix("US:")
            .removePrefix("HK.")
            .removePrefix("HK:")
            .removePrefix("OF.")
            .removePrefix("OF:")
            .removeSuffix(".US")
            .removeSuffix(".HK")
            .removeSuffix(".SH")
            .removeSuffix(".SZ")
            .removeSuffix(".SS")
            .removeSuffix(".BJ")
            .removeSuffix(".OF")
            .removeSuffix(".T")
            .removeSuffix(".KS")
            .removeSuffix(".KQ")

        val normMarket = market.trim().uppercase()
        val cnPrefixed = Regex("^(SH|SZ|BJ)[:.]?(\\d{6})$").matchEntire(stripped)
        if (cnPrefixed != null) return cnPrefixed.groupValues[2]

        val hkPrefixed = Regex("^HK(\\d{1,5})$").matchEntire(stripped)
        if (hkPrefixed != null) return hkPrefixed.groupValues[1].padStart(5, '0')

        if (normMarket == "HK" && stripped.all { it.isDigit() } && stripped.length in 1..5) {
            return stripped.padStart(5, '0')
        }
        if (normMarket in setOf("CN_OTC_FUND", "CN_A", "CN_ETF") && stripped.all { it.isDigit() } && stripped.length in 1..6) {
            return stripped.padStart(6, '0')
        }
        val classShare = Regex("^([A-Z]{1,4})[\\s-]+([A-Z])$").matchEntire(stripped)
        return if (classShare != null) "${classShare.groupValues[1]}.${classShare.groupValues[2]}" else stripped
    }

    private fun canonicalLookupMarket(market: String): String = when (val m = market.trim().uppercase()) {
        "CN_OTC", "OTC_FUND", "MUTUAL_FUND" -> "CN_OTC_FUND"
        else -> m
    }

    private fun isFundOrEtfExpandable(market: String, assetClass: String?): Boolean {
        val normMarket = canonicalLookupMarket(market)
        val normClass = assetClass?.trim()?.lowercase().orEmpty()
        if (normClass in setOf("etf", "mutual_fund", "fund")) return true
        if (normClass in setOf(
                "equity_cn", "equity_hk", "equity_us", "equity_global", "stock",
                "cash", "gold", "crypto", "real_estate", "liability", "bank_wealth", "fixed_income",
            )
        ) {
            return false
        }
        if (normMarket in setOf("CN_OTC_FUND", "CN_ETF")) return true
        if (normMarket == "CN_A") return false
        return true
    }

    private fun namespacedLookthroughKey(symbol: String, market: String, isFund: Boolean): String {
        val normMarket = canonicalLookupMarket(market).ifEmpty { "UNKNOWN" }
        val normSym = normalizeSymbolKey(symbol, normMarket).ifEmpty { symbol.trim().uppercase() }
        val kind = if (isFund) "FUND" else "SEC"
        return "$normMarket|$kind|$normSym"
    }

    /**
     * Computes exact quarter-over-quarter holdings diff between [currentHoldings] and [previousHoldings].
     *
     * - When [previousHoldings] is empty (no prior baseline), returns [currentHoldings] sorted by weight descending
     *   with `prevWeightBps = null`, `deltaBps = null`, and `changeTag = UNCHANGED`.
     * - When [previousHoldings] is non-empty, classifies every position as `NEW`, `INCREASED`, `DECREASED`,
     *   `UNCHANGED`, or `EXITED`, with exact `deltaBps = currentWeightBps - prevWeightBps`.
     */
    fun computeQuarterlyHoldingsDiff(
        currentHoldings: List<DisclosedStockPosition>,
        previousHoldings: List<DisclosedStockPosition>,
    ): List<DisclosedStockPosition> {
        if (currentHoldings.isEmpty() && previousHoldings.isEmpty()) return emptyList()

        if (previousHoldings.isEmpty()) {
            return currentHoldings
                .sortedByDescending { it.weightBps }
                .map { curr ->
                    curr.copy(
                        prevWeightBps = null,
                        deltaBps = null,
                        changeTag = HoldingChangeTag.UNCHANGED,
                    )
                }
        }

        val prevByKey = linkedMapOf<String, DisclosedStockPosition>()
        for (p in previousHoldings) {
            val key = normalizeSymbolKey(p.symbol, p.market)
            val existing = prevByKey[key]
            prevByKey[key] = if (existing == null) p else existing.copy(weightBps = existing.weightBps + p.weightBps)
        }

        val currByKey = linkedMapOf<String, DisclosedStockPosition>()
        for (c in currentHoldings) {
            val key = normalizeSymbolKey(c.symbol, c.market)
            val existing = currByKey[key]
            currByKey[key] = if (existing == null) c else existing.copy(weightBps = existing.weightBps + c.weightBps)
        }

        val activeResults = mutableListOf<DisclosedStockPosition>()
        for ((key, curr) in currByKey) {
            val prev = prevByKey[key]
            if (prev == null) {
                activeResults += curr.copy(
                    prevWeightBps = 0,
                    deltaBps = curr.weightBps,
                    changeTag = HoldingChangeTag.NEW,
                )
            } else {
                val delta = curr.weightBps - prev.weightBps
                val tag = when {
                    delta > 0 -> HoldingChangeTag.INCREASED
                    delta < 0 -> HoldingChangeTag.DECREASED
                    else -> HoldingChangeTag.UNCHANGED
                }
                activeResults += curr.copy(
                    prevWeightBps = prev.weightBps,
                    deltaBps = delta,
                    changeTag = tag,
                    sector = curr.sector ?: prev.sector,
                    region = curr.region ?: prev.region,
                )
            }
        }

        val exitedResults = mutableListOf<DisclosedStockPosition>()
        for ((key, prev) in prevByKey) {
            if (key !in currByKey && prev.weightBps > 0) {
                exitedResults += prev.copy(
                    weightBps = 0,
                    prevWeightBps = prev.weightBps,
                    deltaBps = -prev.weightBps,
                    changeTag = HoldingChangeTag.EXITED,
                )
            }
        }

        return activeResults.sortedByDescending { it.weightBps } +
            exitedResults.sortedByDescending { it.prevWeightBps ?: 0 }
    }

    /**
     * Recursively expands direct holdings + ETF/feeder/mutual-fund disclosures up to [maxDepth] levels.
     *
     * Invariant (ZERO portfolio double-counting):
     * Whenever a fund of value `V` is expanded into children, `V` is partitioned into
     * `sum(childValues) + undisclosedResidual == V`, NEVER added on top of `V`.
     * Consequently, `totalLookthroughValueBaseMinor <= totalPortfolioValueBaseMinor` and
     * `totalLookthroughWeightBps <= 10_000` ALWAYS hold!
     */
    fun computeRecursiveLookthrough(
        directHoldings: List<DirectHoldingInput>,
        fundDisclosuresBySymbol: Map<String, FundDisclosureProfile>,
        maxDepth: Int = 3,
        expandFullPassiveIndexTail: Boolean = false,
    ): RecursiveLookthroughResult {
        val positiveHoldings = directHoldings.filter { it.marketValueBaseMinor > 0L }
        val totalPortfolioValue = positiveHoldings.sumOf { it.marketValueBaseMinor }
        if (totalPortfolioValue <= 0L) {
            return RecursiveLookthroughResult(
                totalPortfolioValueBaseMinor = 0L,
                totalLookthroughValueBaseMinor = 0L,
                totalLookthroughWeightBps = 0,
                undisclosedFundResidualBaseMinor = 0L,
                exposures = emptyList(),
                sectorBreakdown = emptyList(),
                regionBreakdown = emptyList(),
                unifiedIndexExposures = emptyList(),
            )
        }

        val effectiveMaxDepth = maxDepth.coerceIn(0, 6)
        // P2-4: Namespace fund disclosures by market + fund type so CN_A stock 000001 (Ping An Bank)
        // NEVER collides with or expands into CN_OTC_FUND 000001 (Huaxia Growth)!
        val namespacedDisclosures = linkedMapOf<Pair<String, String>, FundDisclosureProfile>()
        val bareFundDisclosures = linkedMapOf<String, FundDisclosureProfile>()
        for ((rawKey, profile) in fundDisclosuresBySymbol) {
            val trimmedKey = rawKey.trim().uppercase()
            val explicitKeyMarket = trimmedKey.substringBefore(':', "").takeIf {
                trimmedKey.contains(':') && it in setOf("CN_OTC_FUND", "CN_ETF", "US", "HK", "JP", "KR", "CN_OTC", "OTC_FUND")
            }?.let(::canonicalLookupMarket)
            val profileMarket = profile.fundMarket?.takeIf { it.isNotBlank() }?.let(::canonicalLookupMarket)
            val resolvedMarket = explicitKeyMarket ?: profileMarket
            val rawSymPart = if (explicitKeyMarket != null) trimmedKey.substringAfter(':') else trimmedKey
            val normKeySym = normalizeSymbolKey(rawSymPart, resolvedMarket.orEmpty())
            val normProfileSym = normalizeSymbolKey(profile.fundSymbol, resolvedMarket.orEmpty())
            if (resolvedMarket != null) {
                if (normKeySym.isNotEmpty()) namespacedDisclosures[resolvedMarket to normKeySym] = profile
                if (normProfileSym.isNotEmpty()) namespacedDisclosures.putIfAbsent(resolvedMarket to normProfileSym, profile)
            } else {
                if (normKeySym.isNotEmpty()) bareFundDisclosures[normKeySym] = profile
                if (normProfileSym.isNotEmpty()) bareFundDisclosures.putIfAbsent(normProfileSym, profile)
            }
        }

        fun lookupFundDisclosure(symbol: String, market: String, assetClass: String?): FundDisclosureProfile? {
            if (!isFundOrEtfExpandable(market, assetClass)) return null
            val normMarket = canonicalLookupMarket(market)
            val normSym = normalizeSymbolKey(symbol, normMarket)
            if (normSym.isEmpty()) return null
            namespacedDisclosures[normMarket to normSym]?.let { return it }
            val bare = bareFundDisclosures[normSym] ?: return null
            val bareMarket = bare.fundMarket?.takeIf { it.isNotBlank() }?.let(::canonicalLookupMarket)
            if (bareMarket != null && normMarket.isNotEmpty() && bareMarket != normMarket) return null
            return bare
        }

        // Round 6 Addendum #2: Build unified passive index exposure groups across all direct holdings
        data class IndexAcc(
            val spec: PassiveIndexSpec,
            var totalMinor: Long = 0L,
            var effectiveMinor: Long = 0L,
            val symbols: LinkedHashSet<String> = linkedSetOf(),
            val names: LinkedHashSet<String> = linkedSetOf(),
        )
        val indexGroups = linkedMapOf<String, IndexAcc>()
        for (h in positiveHoldings) {
            if (!isFundOrEtfExpandable(h.market, h.assetClass)) continue
            val disc = lookupFundDisclosure(h.symbol, h.market, h.assetClass)
            val preSpec = IndexEquivalenceResolver.resolve(h.symbol, h.name)
            val targetRatio = if (preSpec != null && disc != null) {
                IndexEquivalenceResolver.extractDisclosedTargetEtfRatioBps(preSpec.indexKey, disc.holdings)
            } else null
            val spec = IndexEquivalenceResolver.resolve(h.symbol, h.name, targetRatio) ?: continue
            val effMinor = MoneyMath.mulDivHalfEven(h.marketValueBaseMinor, spec.trackingRatioBps.toLong(), MoneyMath.BPS_SCALE)
            val acc = indexGroups.getOrPut(spec.indexKey) { IndexAcc(spec) }
            acc.totalMinor += h.marketValueBaseMinor
            acc.effectiveMinor += effMinor
            acc.symbols.add(normalizeSymbolKey(h.symbol, h.market).ifEmpty { h.symbol })
            acc.names.add(h.name.ifBlank { h.symbol })
        }

        data class Accumulator(
            var symbol: String,
            var name: String,
            var market: String,
            var directMinor: Long = 0L,
            var indirectMinor: Long = 0L,
            val fundNames: LinkedHashSet<String> = linkedSetOf(),
            var sector: String? = null,
            var region: String? = null,
            var liveChangeBps: Int? = null,
        )

        val buckets = linkedMapOf<String, Accumulator>()
        var undisclosedResidual = 0L

        fun addLeaf(
            symbol: String,
            name: String,
            market: String,
            assetClass: String?,
            valueMinor: Long,
            isDirect: Boolean,
            sourceFundName: String?,
            sector: String?,
            region: String?,
            liveChangeBps: Int?,
        ) {
            if (valueMinor <= 0L) return
            val normSym = normalizeSymbolKey(symbol, market).ifEmpty { symbol.uppercase() }
            val isFundLeaf = isDirect && isFundOrEtfExpandable(market, assetClass) &&
                (canonicalLookupMarket(market) in setOf("CN_OTC_FUND", "CN_ETF") ||
                    assetClass?.trim()?.lowercase() in setOf("etf", "mutual_fund", "fund"))
            val bucketKey = namespacedLookthroughKey(symbol, market, isFund = isFundLeaf)
            val acc = buckets.getOrPut(bucketKey) {
                Accumulator(
                    symbol = normSym,
                    name = name,
                    market = market,
                    sector = sector,
                    region = region,
                    liveChangeBps = liveChangeBps,
                )
            }
            if (isDirect) {
                acc.directMinor += valueMinor
            } else {
                acc.indirectMinor += valueMinor
                if (!sourceFundName.isNullOrBlank()) {
                    acc.fundNames.add(sourceFundName)
                }
            }
            if (acc.sector.isNullOrBlank() && !sector.isNullOrBlank()) acc.sector = sector
            if (acc.region.isNullOrBlank() && !region.isNullOrBlank()) acc.region = region
            if (acc.liveChangeBps == null && liveChangeBps != null) acc.liveChangeBps = liveChangeBps
        }

        fun expand(
            symbol: String,
            name: String,
            market: String,
            assetClass: String?,
            valueMinor: Long,
            depth: Int,
            visited: Set<String>,
            rootFundName: String?,
            sector: String?,
            region: String?,
            liveChangeBps: Int?,
        ) {
            if (valueMinor <= 0L) return
            val disclosure = lookupFundDisclosure(symbol, market, assetClass)
            val visitKey = namespacedLookthroughKey(symbol, market, isFund = disclosure != null)
            val validChildren = disclosure?.holdings
                ?.filter { it.weightBps > 0 && it.changeTag != HoldingChangeTag.EXITED }
                .orEmpty()

            if (depth < effectiveMaxDepth && disclosure != null && validChildren.isNotEmpty() && visitKey !in visited) {
                val sumWeights = validChildren.sumOf { it.weightBps.toLong() }
                // Clamp denominator to >= 10_000 so leveraged/noisy reports NEVER exceed parent valueMinor
                val denom = maxOf(MoneyMath.BPS_SCALE, sumWeights)
                var allocated = 0L
                val nextVisited = visited + visitKey
                val attributionFundName = rootFundName ?: name.ifBlank { disclosure.fundName }

                for (child in validChildren) {
                    val rawChildVal = MoneyMath.mulDivHalfEven(valueMinor, child.weightBps.toLong(), denom)
                    val safeChildVal = rawChildVal.coerceAtMost((valueMinor - allocated).coerceAtLeast(0L))
                    if (safeChildVal <= 0L) continue
                    allocated += safeChildVal
                    expand(
                        symbol = child.symbol,
                        name = child.name,
                        market = child.market,
                        assetClass = null,
                        valueMinor = safeChildVal,
                        depth = depth + 1,
                        visited = nextVisited,
                        rootFundName = attributionFundName,
                        sector = child.sector,
                        region = child.region,
                        liveChangeBps = child.liveChangeBps,
                    )
                }
                val residual = (valueMinor - allocated).coerceAtLeast(0L)
                if (expandFullPassiveIndexTail && residual > 0L) {
                    val passiveSpec = IndexEquivalenceResolver.resolve(symbol, name.ifBlank { disclosure.fundName })
                    if (passiveSpec != null) {
                        val targetIndexVal = MoneyMath.mulDivHalfEven(valueMinor, passiveSpec.trackingRatioBps.toLong(), MoneyMath.BPS_SCALE)
                            .coerceIn(0L, valueMinor)
                        val indexTailVal = (targetIndexVal - allocated).coerceAtLeast(0L).coerceAtMost(residual)
                        if (indexTailVal > 0L) {
                            addLeaf(
                                symbol = "INDEX_TAIL_${passiveSpec.indexKey}",
                                name = "${passiveSpec.labelZh}其余成分股（完整指数穿透 · 非仅 Top 10）",
                                market = passiveSpec.region,
                                assetClass = null,
                                valueMinor = indexTailVal,
                                isDirect = false,
                                sourceFundName = attributionFundName,
                                sector = passiveSpec.sector,
                                region = passiveSpec.region,
                                liveChangeBps = null,
                            )
                        }
                        undisclosedResidual += (residual - indexTailVal).coerceAtLeast(0L)
                    } else {
                        undisclosedResidual += residual
                    }
                } else {
                    undisclosedResidual += residual
                }
            } else {
                addLeaf(
                    symbol = symbol,
                    name = name,
                    market = market,
                    assetClass = assetClass,
                    valueMinor = valueMinor,
                    isDirect = depth == 0,
                    sourceFundName = rootFundName,
                    sector = sector,
                    region = region,
                    liveChangeBps = liveChangeBps,
                )
            }
        }

        for (h in positiveHoldings) {
            expand(
                symbol = h.symbol,
                name = h.name,
                market = h.market,
                assetClass = h.assetClass,
                valueMinor = h.marketValueBaseMinor,
                depth = 0,
                visited = emptySet(),
                rootFundName = null,
                sector = h.sector,
                region = h.region,
                liveChangeBps = h.liveChangeBps,
            )
        }

        val exposures = buckets.values
            .map { acc ->
                val totalMinor = acc.directMinor + acc.indirectMinor
                val weightBps = MoneyMath.mulDivHalfEven(
                    totalMinor,
                    MoneyMath.BPS_SCALE,
                    totalPortfolioValue,
                ).toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                LookthroughExposureItem(
                    symbol = acc.symbol,
                    name = acc.name,
                    market = acc.market,
                    directValueBaseMinor = acc.directMinor,
                    indirectValueBaseMinor = acc.indirectMinor,
                    totalValueBaseMinor = totalMinor,
                    portfolioWeightBps = weightBps,
                    heldByFundNames = acc.fundNames.toList(),
                    sector = normalizeSectorKey(acc.sector),
                    region = normalizeRegionKey(acc.region, acc.market),
                    liveChangeBps = acc.liveChangeBps,
                )
            }
            .sortedByDescending { it.totalValueBaseMinor }

        val totalLookthroughVal = exposures.sumOf { it.totalValueBaseMinor }
            .coerceAtMost(totalPortfolioValue)
        val totalLookthroughWeightBps = MoneyMath.mulDivHalfEven(
            totalLookthroughVal,
            MoneyMath.BPS_SCALE,
            totalPortfolioValue,
        ).toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt())

        val breakdown = aggregateLookthroughBySectorAndRegion(exposures, totalPortfolioValue)
        val unifiedIndices = indexGroups.values
            .map { acc ->
                UnifiedIndexExposureItem(
                    indexKey = acc.spec.indexKey,
                    benchmarkSymbol = acc.spec.benchmarkSymbol,
                    labelZh = acc.spec.labelZh,
                    labelEn = acc.spec.labelEn,
                    totalMarketValueBaseMinor = acc.totalMinor,
                    effectiveIndexValueBaseMinor = acc.effectiveMinor,
                    portfolioWeightBps = MoneyMath.mulDivHalfEven(acc.totalMinor, MoneyMath.BPS_SCALE, totalPortfolioValue)
                        .toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt()),
                    effectiveIndexExposureBps = MoneyMath.mulDivHalfEven(acc.effectiveMinor, MoneyMath.BPS_SCALE, totalPortfolioValue)
                        .toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt()),
                    holdingSymbols = acc.symbols.toList(),
                    holdingNames = acc.names.toList(),
                )
            }
            .sortedByDescending { it.totalMarketValueBaseMinor }

        return RecursiveLookthroughResult(
            totalPortfolioValueBaseMinor = totalPortfolioValue,
            totalLookthroughValueBaseMinor = totalLookthroughVal,
            totalLookthroughWeightBps = totalLookthroughWeightBps,
            undisclosedFundResidualBaseMinor = undisclosedResidual,
            exposures = exposures,
            sectorBreakdown = breakdown.sectors,
            regionBreakdown = breakdown.regions,
            unifiedIndexExposures = unifiedIndices,
        )
    }

    /**
     * Computes pairwise overlap across a list of funds using exact `sum(min(wA_bps, wB_bps))`
     * and attaches transparent minimum disclosed coverage notices (`min(coverageA, coverageB)`).
     */
    fun computeOverlapMatrix(funds: List<FundHoldingSet>): OverlapMatrixResult {
        if (funds.isEmpty()) {
            return OverlapMatrixResult(
                funds = emptyList(),
                pairs = emptyList(),
                matrixBps = emptyMap(),
                highestOverlapPair = null,
            )
        }

        val normalizedMaps = funds.map { fund ->
            val map = linkedMapOf<String, DisclosedStockPosition>()
            for (h in fund.holdings) {
                if (h.weightBps <= 0 || h.changeTag == HoldingChangeTag.EXITED) continue
                val key = normalizeSymbolKey(h.symbol, h.market)
                val prev = map[key]
                map[key] = if (prev == null) h else prev.copy(weightBps = prev.weightBps + h.weightBps)
            }
            map
        }

        val matrix = linkedMapOf<String, MutableMap<String, Int>>()
        for (f in funds) {
            matrix[f.fundCode] = linkedMapOf(f.fundCode to MoneyMath.BPS_SCALE.toInt())
        }

        val pairs = mutableListOf<FundPairOverlap>()
        for (i in funds.indices) {
            for (j in i + 1 until funds.size) {
                val fundA = funds[i]
                val fundB = funds[j]
                val mapA = normalizedMaps[i]
                val mapB = normalizedMaps[j]

                val shared = mutableListOf<SharedOverlapStock>()
                for ((key, posA) in mapA) {
                    val posB = mapB[key] ?: continue
                    val contrib = minOf(posA.weightBps, posB.weightBps)
                    if (contrib > 0) {
                        shared += SharedOverlapStock(
                            symbol = key,
                            name = posA.name.ifBlank { posB.name },
                            market = posA.market.ifBlank { posB.market },
                            weightABps = posA.weightBps,
                            weightBBps = posB.weightBps,
                            overlapContributionBps = contrib,
                        )
                    }
                }
                val sortedShared = shared.sortedByDescending { it.overlapContributionBps }
                val disclosedOverlapBps = sortedShared.sumOf { it.overlapContributionBps }
                    .coerceIn(0, MoneyMath.BPS_SCALE.toInt())

                // Round 6 Addendum #2: Full passive index-equivalence check (`513100 <-> QQQ == 100%`, `513100 <-> 016532 == 95%`)
                val preSpecA = IndexEquivalenceResolver.resolve(fundA.fundCode, fundA.fundName)
                val targetRatioA = preSpecA?.let { IndexEquivalenceResolver.extractDisclosedTargetEtfRatioBps(it.indexKey, fundA.holdings) }
                val specA = IndexEquivalenceResolver.resolve(fundA.fundCode, fundA.fundName, targetRatioA)

                val preSpecB = IndexEquivalenceResolver.resolve(fundB.fundCode, fundB.fundName)
                val targetRatioB = preSpecB?.let { IndexEquivalenceResolver.extractDisclosedTargetEtfRatioBps(it.indexKey, fundB.holdings) }
                val specB = IndexEquivalenceResolver.resolve(fundB.fundCode, fundB.fundName, targetRatioB)

                val fullIndexOverlap = IndexEquivalenceResolver.computeFullIndexPairOverlapBps(specA, specB)
                val matchedSpec = if (fullIndexOverlap != null) specA else null

                val overlapBps = if (fullIndexOverlap != null) {
                    maxOf(disclosedOverlapBps, fullIndexOverlap).coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                } else {
                    disclosedOverlapBps
                }
                val minCoverage = if (fullIndexOverlap != null) {
                    fullIndexOverlap.coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                } else {
                    minOf(fundA.coverageBps, fundB.coverageBps).coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                }
                val covPctText = formatBpsPercent(minCoverage)

                val pair = FundPairOverlap(
                    fundCodeA = fundA.fundCode,
                    fundNameA = fundA.fundName,
                    fundCodeB = fundB.fundCode,
                    fundNameB = fundB.fundName,
                    overlapBps = overlapBps,
                    sharedStocks = sortedShared,
                    minDisclosedCoverageBps = minCoverage,
                    coverageNoticeZh = if (matchedSpec != null) {
                        "同跟踪指数完全匹配（${matchedSpec.labelZh}）：按完整指数跟踪比例（$covPctText）计算重合度，不局限于前十披露重仓。"
                    } else {
                        "按公开披露重仓口径计算（覆盖度取较小值 $covPctText），未披露仓位不计入重合估算。"
                    },
                    coverageNoticeEn = if (matchedSpec != null) {
                        "Full passive index match (${matchedSpec.labelEn}): overlap computed via full index tracking ratio ($covPctText), not limited to Top-10 disclosures."
                    } else {
                        "Based on publicly disclosed top holdings (min disclosed coverage $covPctText); undisclosed tail holdings are excluded."
                    },
                    matchedIndexKey = matchedSpec?.indexKey,
                    matchedIndexLabelZh = matchedSpec?.labelZh,
                    matchedIndexLabelEn = matchedSpec?.labelEn,
                    isFullIndexEquivalence = matchedSpec != null,
                )
                pairs += pair
                matrix.getOrPut(fundA.fundCode) { linkedMapOf() }[fundB.fundCode] = overlapBps
                matrix.getOrPut(fundB.fundCode) { linkedMapOf() }[fundA.fundCode] = overlapBps
            }
        }

        val sortedPairs = pairs.sortedByDescending { it.overlapBps }
        return OverlapMatrixResult(
            funds = funds,
            pairs = sortedPairs,
            matrixBps = matrix.mapValues { it.value.toMap() },
            highestOverlapPair = sortedPairs.firstOrNull(),
        )
    }

    /**
     * Aggregates [DisclosedStockPosition] list into sorted sector and region breakdowns.
     */
    fun aggregateBySectorAndRegion(positions: List<DisclosedStockPosition>): SectorAndRegionBreakdown {
        val active = positions.filter { it.weightBps > 0 && it.changeTag != HoldingChangeTag.EXITED }
        val sectorWeight = linkedMapOf<String, Int>()
        val sectorCount = linkedMapOf<String, Int>()
        val regionWeight = linkedMapOf<String, Int>()
        val regionCount = linkedMapOf<String, Int>()

        for (p in active) {
            val sKey = normalizeSectorKey(p.sector)
            val rKey = normalizeRegionKey(p.region, p.market)
            sectorWeight[sKey] = (sectorWeight[sKey] ?: 0) + p.weightBps
            sectorCount[sKey] = (sectorCount[sKey] ?: 0) + 1
            regionWeight[rKey] = (regionWeight[rKey] ?: 0) + p.weightBps
            regionCount[rKey] = (regionCount[rKey] ?: 0) + 1
        }

        val sectors = sectorWeight.entries
            .map { (k, w) ->
                val (zh, en) = SECTOR_LABELS[k] ?: (k to k)
                BreakdownSlice(key = k, labelZh = zh, labelEn = en, weightBps = w, valueBaseMinor = null, count = sectorCount[k] ?: 0)
            }
            .sortedWith(compareByDescending<BreakdownSlice> { it.weightBps }.thenBy { it.key })

        val regions = regionWeight.entries
            .map { (k, w) ->
                val (zh, en) = REGION_LABELS[k] ?: (k to k)
                BreakdownSlice(key = k, labelZh = zh, labelEn = en, weightBps = w, valueBaseMinor = null, count = regionCount[k] ?: 0)
            }
            .sortedWith(compareByDescending<BreakdownSlice> { it.weightBps }.thenBy { it.key })

        return SectorAndRegionBreakdown(sectors = sectors, regions = regions)
    }

    /**
     * Aggregates [LookthroughExposureItem] exposures into sorted sector and region breakdowns.
     */
    fun aggregateLookthroughBySectorAndRegion(
        exposures: List<LookthroughExposureItem>,
        totalPortfolioValueBaseMinor: Long,
    ): SectorAndRegionBreakdown {
        if (exposures.isEmpty() || totalPortfolioValueBaseMinor <= 0L) {
            return SectorAndRegionBreakdown(emptyList(), emptyList())
        }

        val sectorVal = linkedMapOf<String, Long>()
        val sectorCount = linkedMapOf<String, Int>()
        val regionVal = linkedMapOf<String, Long>()
        val regionCount = linkedMapOf<String, Int>()

        for (item in exposures) {
            val sKey = normalizeSectorKey(item.sector)
            val rKey = normalizeRegionKey(item.region, item.market)
            sectorVal[sKey] = (sectorVal[sKey] ?: 0L) + item.totalValueBaseMinor
            sectorCount[sKey] = (sectorCount[sKey] ?: 0) + 1
            regionVal[rKey] = (regionVal[rKey] ?: 0L) + item.totalValueBaseMinor
            regionCount[rKey] = (regionCount[rKey] ?: 0) + 1
        }

        val sectors = sectorVal.entries
            .map { (k, v) ->
                val (zh, en) = SECTOR_LABELS[k] ?: (k to k)
                val wBps = MoneyMath.mulDivHalfEven(v, MoneyMath.BPS_SCALE, totalPortfolioValueBaseMinor)
                    .toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                BreakdownSlice(key = k, labelZh = zh, labelEn = en, weightBps = wBps, valueBaseMinor = v, count = sectorCount[k] ?: 0)
            }
            .sortedWith(compareByDescending<BreakdownSlice> { it.weightBps }.thenBy { it.key })

        val regions = regionVal.entries
            .map { (k, v) ->
                val (zh, en) = REGION_LABELS[k] ?: (k to k)
                val wBps = MoneyMath.mulDivHalfEven(v, MoneyMath.BPS_SCALE, totalPortfolioValueBaseMinor)
                    .toInt().coerceIn(0, MoneyMath.BPS_SCALE.toInt())
                BreakdownSlice(key = k, labelZh = zh, labelEn = en, weightBps = wBps, valueBaseMinor = v, count = regionCount[k] ?: 0)
            }
            .sortedWith(compareByDescending<BreakdownSlice> { it.weightBps }.thenBy { it.key })

        return SectorAndRegionBreakdown(sectors = sectors, regions = regions)
    }

    internal fun normalizeSectorKey(raw: String?): String {
        val cleaned = raw?.trim()?.uppercase()?.replace(' ', '_') ?: return "OTHER"
        if (cleaned.isEmpty()) return "OTHER"
        return when {
            cleaned in SECTOR_LABELS -> cleaned
            cleaned.contains("SEMI") || cleaned.contains("半导体") || cleaned.contains("芯片") -> "SEMICONDUCTORS"
            cleaned.contains("TECH") || cleaned.contains("软件") || cleaned.contains("科技") || cleaned.contains("IT") -> "TECHNOLOGY"
            cleaned.contains("COMM") || cleaned.contains("INTERNET") || cleaned.contains("互联网") || cleaned.contains("通信") -> "COMMUNICATION"
            cleaned.contains("STAPLE") || cleaned.contains("白酒") || cleaned.contains("必需") -> "CONSUMER_STAPLES"
            cleaned.contains("DISCRETIONARY") || cleaned.contains("可选") || cleaned.contains("汽车") -> "CONSUMER_DISCRETIONARY"
            cleaned.contains("CONSUM") || cleaned.contains("消费") -> "CONSUMER"
            cleaned.contains("FIN") || cleaned.contains("BANK") || cleaned.contains("银行") || cleaned.contains("金融") || cleaned.contains("保险") -> "FINANCIALS"
            cleaned.contains("HEALTH") || cleaned.contains("PHARMA") || cleaned.contains("医疗") || cleaned.contains("医药") -> "HEALTHCARE"
            cleaned.contains("INDUST") || cleaned.contains("工业") || cleaned.contains("电池") || cleaned.contains("制造") -> "INDUSTRIALS"
            cleaned.contains("ENERGY") || cleaned.contains("OIL") || cleaned.contains("能源") || cleaned.contains("石油") -> "ENERGY"
            cleaned.contains("MATER") || cleaned.contains("材料") || cleaned.contains("矿") -> "MATERIALS"
            cleaned.contains("UTIL") || cleaned.contains("电力") || cleaned.contains("公用") -> "UTILITIES"
            cleaned.contains("GOLD") || cleaned.contains("黄金") -> "GOLD"
            cleaned.contains("INDEX") || cleaned.contains("宽基") -> "BROAD_INDEX"
            cleaned.contains("CASH") || cleaned.contains("BOND") || cleaned.contains("固收") -> "CASH_FIXED_INCOME"
            else -> "OTHER"
        }
    }

    internal fun normalizeRegionKey(rawRegion: String?, market: String): String {
        val r = rawRegion?.trim()?.uppercase().orEmpty()
        if (r.isNotEmpty()) {
            return when {
                r in REGION_LABELS -> r
                r.contains("CHINA") || r.contains("CN") || r.contains("中国内地") || r.contains("A股") -> "CN"
                r.contains("HONG") || r.contains("HK") || r.contains("香港") -> "HK"
                r.contains("US") || r.contains("AMERICA") || r.contains("美国") -> "US"
                r.contains("JP") || r.contains("JAPAN") || r.contains("日本") -> "JP"
                r.contains("KR") || r.contains("KOREA") || r.contains("韩国") -> "KR"
                r.contains("GLOBAL") || r.contains("全球") -> "GLOBAL"
                r.contains("GOLD") || r.contains("COMMODITY") || r.contains("商品") -> "COMMODITY"
                else -> "OTHER"
            }
        }
        return when (market.trim().uppercase()) {
            "CN_A", "CN_ETF", "CN_OTC_FUND", "CN" -> "CN"
            "HK" -> "HK"
            "US" -> "US"
            "JP" -> "JP"
            "KR" -> "KR"
            "GOLD_CN", "GOLD_INTL" -> "COMMODITY"
            "CRYPTO" -> "GLOBAL"
            else -> "OTHER"
        }
    }

    private fun formatBpsPercent(bps: Int): String {
        val whole = bps / 100
        val frac = kotlin.math.abs(bps % 100)
        return "$whole.${frac.toString().padStart(2, '0')}%"
    }
}
