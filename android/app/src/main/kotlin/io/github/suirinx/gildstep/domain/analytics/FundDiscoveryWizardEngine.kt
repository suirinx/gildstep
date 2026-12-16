package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus

/**
 * Pure deterministic Fund Discovery Wizard, Multi-Quarter Diff & Privacy-Safe Share Card Engine (Round 5 Batch 3).
 *
 * Powers:
 * - Find Fund by Direction (3-step wizard with real fund counts)
 * - Find Fund by Company (4-step wizard supporting up to 8 companies with ALL / ANY match ranking)
 * - Multi-Fund Comparison cap upgraded to 10 funds
 * - Multi-Quarter Top-10 diff strictly distinguishing `本期未列` (not in Top-10) vs missing prior quarter
 * - Privacy-safe Share Card text strictly stripping user positions/amounts when privacyMasked = true
 */
object FundDiscoveryWizardEngine {

    const val MAX_SELECTED_COMPANIES = 8
    const val MAX_COMPARE_FUNDS = 10

    enum class CompanyMatchMode {
        ALL,
        ANY,
    }

    enum class FundDirection(
        val key: String,
        val labelZh: String,
        val labelEn: String,
        val qdiiCategory: QdiiCategory?,
    ) {
        NASDAQ100("nasdaq100", "纳指 100", "Nasdaq-100", QdiiCategory.NASDAQ100),
        SP500("sp500", "标普 500", "S&P 500", QdiiCategory.SP500),
        TECH("tech", "科技成长", "Technology", QdiiCategory.TECH),
        GLOBAL("global", "全球配置", "Global", QdiiCategory.GLOBAL),
        GOLD("gold", "黄金与商品", "Gold", QdiiCategory.GOLD),
        ALL("all", "全部方向", "All Directions", null),
    }

    data class DirectionOptionCount(
        val direction: FundDirection,
        val fundCount: Int,
        val availableQuotaCount: Int,
    )

    data class SelectableCompanyOption(
        val symbol: String,
        val displayNameZh: String,
        val displayNameEn: String,
        val market: String,
        val fundCount: Int,
    )

    data class DiscoveredFundResult(
        val fundCode: String,
        val fundNameZh: String,
        val fundNameEn: String,
        val direction: FundDirection,
        val reportPeriod: String,
        val coverageBps: Int,
        val matchedCompanyCount: Int,
        val matchedWeightBps: Int,
        val matchedCompanyLabels: List<String>,
        val quotaItem: QdiiQuotaItem?,
        val topHoldingsPreview: List<String>,
    )

    enum class QuarterDiffStatus {
        NO_PRIOR_REPORT,
        NEW_ENTRY,
        INCREASED,
        DECREASED,
        UNCHANGED,
        NOT_IN_CURRENT_TOP10,
    }

    data class QuarterHoldingDiffRow(
        val symbol: String,
        val nameZh: String,
        val nameEn: String,
        val market: String,
        val currentWeightBps: Int?,
        val previousWeightBps: Int?,
        val deltaWeightBps: Int?,
        val status: QuarterDiffStatus,
    )

    data class MultiQuarterDiffResult(
        val currentPeriod: String,
        val previousPeriod: String?,
        val hasPriorQuarter: Boolean,
        val rows: List<QuarterHoldingDiffRow>,
        val notInTop10Rows: List<QuarterHoldingDiffRow>,
    )

    fun inferDirection(disclosure: FundTopHoldingsDisclosure, quota: QdiiQuotaItem?): FundDirection {
        quota?.category?.let { cat ->
            return when (cat) {
                QdiiCategory.NASDAQ100 -> FundDirection.NASDAQ100
                QdiiCategory.SP500 -> FundDirection.SP500
                QdiiCategory.TECH -> FundDirection.TECH
                QdiiCategory.GLOBAL -> FundDirection.GLOBAL
                QdiiCategory.GOLD -> FundDirection.GOLD
            }
        }
        val text = "${disclosure.fundName} ${disclosure.fundNameEn} ${disclosure.fundCode}".lowercase()
        return when {
            text.contains("纳斯达克") || text.contains("纳指") || text.contains("nasdaq") -> FundDirection.NASDAQ100
            text.contains("标普") || text.contains("s&p") || text.contains("sp500") -> FundDirection.SP500
            text.contains("科技") || text.contains("半导体") || text.contains("芯片") || text.contains("tech") || text.contains("ai") -> FundDirection.TECH
            text.contains("黄金") || text.contains("gold") -> FundDirection.GOLD
            else -> FundDirection.GLOBAL
        }
    }

    fun computeDirectionCounts(
        disclosures: List<FundTopHoldingsDisclosure>,
        quotaItems: List<QdiiQuotaItem>,
    ): List<DirectionOptionCount> {
        val quotaByCode = quotaItems.associateBy { it.fundCode.trim().uppercase() }
        val dirs = listOf(
            FundDirection.NASDAQ100,
            FundDirection.SP500,
            FundDirection.TECH,
            FundDirection.GLOBAL,
            FundDirection.GOLD,
        )
        return dirs.map { dir ->
            val matching = disclosures.filter { d ->
                inferDirection(d, quotaByCode[d.fundCode.trim().uppercase()]) == dir
            }
            val avail = matching.count { d ->
                val st = quotaByCode[d.fundCode.trim().uppercase()]?.status
                st == QdiiQuotaStatus.OPEN || st == QdiiQuotaStatus.LIMITED
            }
            DirectionOptionCount(
                direction = dir,
                fundCount = matching.size,
                availableQuotaCount = avail,
            )
        }
    }

    fun findByDirection(
        direction: FundDirection,
        disclosures: List<FundTopHoldingsDisclosure>,
        quotaItems: List<QdiiQuotaItem>,
        onlyAvailableQuota: Boolean = false,
        shareClassFilter: String = "ALL", // "ALL" | "A" | "C"
    ): List<DiscoveredFundResult> {
        val quotaByCode = quotaItems.associateBy { it.fundCode.trim().uppercase() }
        return disclosures.mapNotNull { d ->
            val q = quotaByCode[d.fundCode.trim().uppercase()]
            val inferred = inferDirection(d, q)
            if (direction != FundDirection.ALL && inferred != direction) return@mapNotNull null
            if (onlyAvailableQuota && q != null && q.status == QdiiQuotaStatus.SUSPENDED) return@mapNotNull null
            if (shareClassFilter == "A" && !d.fundName.endsWith("A", ignoreCase = true)) return@mapNotNull null
            if (shareClassFilter == "C" && !d.fundName.endsWith("C", ignoreCase = true)) return@mapNotNull null
            DiscoveredFundResult(
                fundCode = d.fundCode,
                fundNameZh = d.fundName,
                fundNameEn = d.fundNameEn.ifBlank { "Fund ${d.fundCode}" },
                direction = inferred,
                reportPeriod = d.reportPeriod,
                coverageBps = d.coverageBps,
                matchedCompanyCount = 0,
                matchedWeightBps = 0,
                matchedCompanyLabels = emptyList(),
                quotaItem = q,
                topHoldingsPreview = d.positions.take(3).map { pos ->
                    if (UsStockNamePolicy.isUsMarket(pos.market)) {
                        "${UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.nameEn.ifBlank { pos.name })} ${pos.weightBps / 100.0}%"
                    } else {
                        "${pos.name} ${pos.weightBps / 100.0}%"
                    }
                },
            )
        }.sortedWith(
            compareByDescending<DiscoveredFundResult> {
                when (it.quotaItem?.status) {
                    QdiiQuotaStatus.OPEN -> 3
                    QdiiQuotaStatus.LIMITED -> 2
                    QdiiQuotaStatus.SUSPENDED -> 0
                    null -> 1
                }
            }.thenByDescending { it.coverageBps },
        )
    }

    fun extractSelectableCompanies(
        disclosures: List<FundTopHoldingsDisclosure>,
        query: String = "",
    ): List<SelectableCompanyOption> {
        val q = query.trim().lowercase()
        data class Acc(val symbol: String, val nameZh: String, val nameEn: String, val market: String, var count: Int)
        val map = linkedMapOf<String, Acc>()
        for (d in disclosures) {
            val seenInFund = hashSetOf<String>()
            for (pos in d.positions) {
                val key = FundLookthroughAndOverlapEngine.normalizeSymbolKey(pos.symbol, pos.market)
                if (!seenInFund.add(key)) continue
                val canonicalEn = if (UsStockNamePolicy.isUsMarket(pos.market)) {
                    UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.nameEn)
                } else {
                    pos.nameEn
                }
                val prev = map[key]
                if (prev == null) {
                    map[key] = Acc(pos.symbol.uppercase(), pos.name, canonicalEn.ifBlank { pos.name }, pos.market, 1)
                } else {
                    prev.count += 1
                }
            }
        }
        return map.values
            .filter { acc ->
                q.isBlank() ||
                    acc.symbol.lowercase().contains(q) ||
                    acc.nameZh.lowercase().contains(q) ||
                    acc.nameEn.lowercase().contains(q)
            }
            .map { acc ->
                SelectableCompanyOption(
                    symbol = acc.symbol,
                    displayNameZh = acc.nameZh,
                    displayNameEn = acc.nameEn,
                    market = acc.market,
                    fundCount = acc.count,
                )
            }
            .sortedWith(compareByDescending<SelectableCompanyOption> { it.fundCount }.thenBy { it.symbol })
    }

    /**
     * Step 4 of Find Fund by Company (supports up to 8 selected companies with ALL / ANY match).
     */
    fun findByCompanies(
        selectedSymbols: List<String>,
        matchMode: CompanyMatchMode,
        disclosures: List<FundTopHoldingsDisclosure>,
        quotaItems: List<QdiiQuotaItem>,
        onlyAvailableQuota: Boolean = false,
    ): List<DiscoveredFundResult> {
        val normalizedTargets = selectedSymbols
            .map { it.trim().uppercase() }
            .filter { it.isNotBlank() }
            .distinct()
            .take(MAX_SELECTED_COMPANIES)
        if (normalizedTargets.isEmpty()) return emptyList()

        val quotaByCode = quotaItems.associateBy { it.fundCode.trim().uppercase() }
        val out = mutableListOf<DiscoveredFundResult>()

        for (d in disclosures) {
            val q = quotaByCode[d.fundCode.trim().uppercase()]
            if (onlyAvailableQuota && q != null && q.status == QdiiQuotaStatus.SUSPENDED) continue

            val bySymbol = d.positions.associateBy { it.symbol.trim().uppercase() }
            val matched = normalizedTargets.mapNotNull { sym -> bySymbol[sym] }
            val passes = when (matchMode) {
                CompanyMatchMode.ALL -> matched.size == normalizedTargets.size
                CompanyMatchMode.ANY -> matched.isNotEmpty()
            }
            if (!passes) continue

            val totalMatchedBps = matched.sumOf { it.weightBps }
            out += DiscoveredFundResult(
                fundCode = d.fundCode,
                fundNameZh = d.fundName,
                fundNameEn = d.fundNameEn.ifBlank { "Fund ${d.fundCode}" },
                direction = inferDirection(d, q),
                reportPeriod = d.reportPeriod,
                coverageBps = d.coverageBps,
                matchedCompanyCount = matched.size,
                matchedWeightBps = totalMatchedBps,
                matchedCompanyLabels = matched.map { "${it.symbol} ${"%.1f".format(it.weightBps / 100.0)}%" },
                quotaItem = q,
                topHoldingsPreview = d.positions.take(3).map { "${it.symbol} ${"%.1f".format(it.weightBps / 100.0)}%" },
            )
        }
        return out.sortedWith(
            compareByDescending<DiscoveredFundResult> { it.matchedCompanyCount }
                .thenByDescending { it.matchedWeightBps }
                .thenByDescending { it.coverageBps },
        )
    }

    /**
     * Computes truthful multi-quarter Top-10 changes:
     * - If `previousDisclosure == null`: marks `hasPriorQuarter = false` & `NO_PRIOR_REPORT` (NEVER fake "新进"!).
     * - If `previousDisclosure != null`: computes exact QoQ deltas and marks holdings absent from current Top-10
     *   as `NOT_IN_CURRENT_TOP10` ("本期未列" — NOT "清仓", since Top-10 disclosure alone cannot prove exit!).
     */
    fun computeQuarterHoldingDiff(
        current: FundTopHoldingsDisclosure,
        previous: FundTopHoldingsDisclosure?,
    ): MultiQuarterDiffResult {
        if (previous == null) {
            return MultiQuarterDiffResult(
                currentPeriod = current.reportPeriod,
                previousPeriod = null,
                hasPriorQuarter = false,
                rows = current.positions.map { pos ->
                    QuarterHoldingDiffRow(
                        symbol = pos.symbol,
                        nameZh = pos.name,
                        nameEn = if (UsStockNamePolicy.isUsMarket(pos.market)) {
                            UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.nameEn.ifBlank { pos.name })
                        } else {
                            pos.nameEn.ifBlank { pos.name }
                        },
                        market = pos.market,
                        currentWeightBps = pos.weightBps,
                        previousWeightBps = null,
                        deltaWeightBps = null,
                        status = QuarterDiffStatus.NO_PRIOR_REPORT,
                    )
                },
                notInTop10Rows = emptyList(),
            )
        }

        val prevByKey = previous.positions.associateBy {
            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol, it.market)
        }
        val currKeys = hashSetOf<String>()
        val rows = current.positions.map { pos ->
            val key = FundLookthroughAndOverlapEngine.normalizeSymbolKey(pos.symbol, pos.market)
            currKeys += key
            val prev = prevByKey[key]
            val delta = prev?.let { pos.weightBps - it.weightBps }
            val status = when {
                prev == null -> QuarterDiffStatus.NEW_ENTRY
                delta != null && delta > 5 -> QuarterDiffStatus.INCREASED
                delta != null && delta < -5 -> QuarterDiffStatus.DECREASED
                else -> QuarterDiffStatus.UNCHANGED
            }
            QuarterHoldingDiffRow(
                symbol = pos.symbol,
                nameZh = pos.name,
                nameEn = if (UsStockNamePolicy.isUsMarket(pos.market)) {
                    UsStockNamePolicy.resolveCanonicalUsName(pos.symbol, rawName = pos.nameEn.ifBlank { pos.name })
                } else {
                    pos.nameEn.ifBlank { pos.name }
                },
                market = pos.market,
                currentWeightBps = pos.weightBps,
                previousWeightBps = prev?.weightBps,
                deltaWeightBps = delta,
                status = status,
            )
        }

        val notInTop10 = previous.positions
            .filter { pos ->
                FundLookthroughAndOverlapEngine.normalizeSymbolKey(pos.symbol, pos.market) !in currKeys
            }
            .map { prev ->
                QuarterHoldingDiffRow(
                    symbol = prev.symbol,
                    nameZh = prev.name,
                    nameEn = if (UsStockNamePolicy.isUsMarket(prev.market)) {
                        UsStockNamePolicy.resolveCanonicalUsName(prev.symbol, rawName = prev.nameEn.ifBlank { prev.name })
                    } else {
                        prev.nameEn.ifBlank { prev.name }
                    },
                    market = prev.market,
                    currentWeightBps = null,
                    previousWeightBps = prev.weightBps,
                    deltaWeightBps = -prev.weightBps,
                    status = QuarterDiffStatus.NOT_IN_CURRENT_TOP10,
                )
            }

        return MultiQuarterDiffResult(
            currentPeriod = current.reportPeriod,
            previousPeriod = previous.reportPeriod,
            hasPriorQuarter = true,
            rows = rows,
            notInTop10Rows = notInTop10,
        )
    }

    /**
     * Generates a Privacy-Safe Fund Share Card summary.
     * When [privacyMasked] is true, ZERO user holding amounts, shares, cost basis, or absolute P&L figures
     * can appear in the returned string (Guarantees Privacy Canary `8362517` zero leak).
     */
    fun formatPrivacySafeShareCard(
        fundName: String,
        fundCode: String,
        officialNavText: String?,
        estimateChangeBps: Int?,
        returnBps: Int?,
        holdingValueMinor: Long?,
        holdingPnlMinor: Long?,
        currency: String,
        privacyMasked: Boolean,
        isZh: Boolean,
    ): String {
        val sb = StringBuilder()
        sb.append(if (isZh) "星阶 · 基金卡片 | " else "Gildstep · Fund Card | ")
        sb.append(fundName).append(" (").append(fundCode).append(")\n")
        if (!officialNavText.isNullOrBlank()) {
            sb.append(if (isZh) "最新官方净值: " else "Latest Official NAV: ").append(officialNavText).append("\n")
        }
        estimateChangeBps?.let { bps ->
            sb.append(if (isZh) "今日参考估值变动: " else "Ref Estimate Change: ")
                .append(PrivacyFormatters.formatReturnBps(bps))
                .append("\n")
        }
        returnBps?.let { bps ->
            sb.append(if (isZh) "持有收益率: " else "Holding Return: ")
                .append(PrivacyFormatters.formatReturnBps(bps))
                .append("\n")
        }
        if (privacyMasked) {
            sb.append(if (isZh) "持仓金额与盈亏: 已开启隐私脱敏保护 (••••)" else "Position Value & P&L: Masked (••••)")
        } else {
            val valStr = PrivacyFormatters.formatMinorCurrency(holdingValueMinor, currency, privacyMasked = false)
            val pnlStr = PrivacyFormatters.formatMinorCurrency(holdingPnlMinor, currency, privacyMasked = false, signed = true)
            sb.append(if (isZh) "持仓市值: $valStr · 累计盈亏: $pnlStr" else "Value: $valStr · P&L: $pnlStr")
        }
        return sb.toString()
    }
}
