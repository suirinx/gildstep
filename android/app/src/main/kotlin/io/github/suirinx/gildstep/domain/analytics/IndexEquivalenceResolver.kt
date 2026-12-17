package io.github.suirinx.gildstep.domain.analytics

import kotlinx.serialization.Serializable

/**
 * Passive tracking vehicle classification used to determine full index-equivalent tracking ratio:
 * - [ETF_OR_INDEX_FUND]: Direct physical/index ETF (~100.0% / `10_000 bps` index exposure).
 * - [FEEDER_FUND]: Onshore ETF feeder (`联接基金`) or OTC mutual index fund holding target ETF + cash reserve (~95.0% / `9_500 bps`).
 */
@Serializable
enum class PassiveVehicleType(val defaultTrackingRatioBps: Int) {
    ETF_OR_INDEX_FUND(10_000),
    FEEDER_FUND(9_500),
}

/**
 * Resolved canonical passive index identity for an ETF, index fund, or feeder fund.
 */
@Serializable
data class PassiveIndexSpec(
    val indexKey: String,
    val benchmarkSymbol: String,
    val labelZh: String,
    val labelEn: String,
    val region: String,
    val sector: String,
    val vehicleType: PassiveVehicleType,
    /** Effective passive equity/commodity index tracking ratio in basis points (`10_000 bps = 100.00%`). */
    val trackingRatioBps: Int = vehicleType.defaultTrackingRatioBps,
)

/**
 * Unified passive index exposure bucket aggregating all same-index ETFs & feeders in a portfolio.
 */
@Serializable
data class UnifiedIndexExposureItem(
    val indexKey: String,
    val benchmarkSymbol: String,
    val labelZh: String,
    val labelEn: String,
    val totalMarketValueBaseMinor: Long,
    val effectiveIndexValueBaseMinor: Long,
    val portfolioWeightBps: Int,
    val effectiveIndexExposureBps: Int,
    val holdingSymbols: List<String>,
    val holdingNames: List<String>,
)

/**
 * Round 6 Addendum #2 (`#145`): Canonical Passive Index-Equivalence Resolver.
 *
 * Recognizes passive index ETFs, OTC index funds, and feeder funds (`联接基金`) that track
 * the exact same canonical benchmark index (e.g., `513100` 国泰纳斯达克100ETF ↔ `QQQ` ↔ `270042` / `016532`),
 * enabling full index-equivalent overlap & look-through beyond Top-10 quarterly disclosures.
 *
 * STRICT EXCLUSIONS (never falsely classified as 100% passive index match):
 * - Active stock-pickers (`精选`, `先锋`, `成长`, `混合`, `主动`, `优选`, e.g. `017436`/`017437`)
 * - Equal-weight funds (`等权`, `等权重`, e.g. `096001`, `RSP`, `QQEW`)
 * - Leveraged / inverse vehicles (`2x`, `3x`, `TQQQ`, `SQQQ`, `SOXL`, `杠杆`, `反向`)
 * - Covered-call / option-income overlays (`QYLD`, `XYLD`, `JEPQ`, `JEPI`, `备兑`)
 * - Gold-miner equity funds vs physical gold spot ETFs (`黄金股`, `黄金主题`, `矿`, `miners`)
 */
object IndexEquivalenceResolver {

    const val KEY_NASDAQ_100 = "NASDAQ_100"
    const val KEY_SP_500 = "SP_500"
    const val KEY_CSI_300 = "CSI_300"
    const val KEY_HANG_SENG_TECH = "HANG_SENG_TECH"
    const val KEY_NASDAQ_TECH_NDXT = "NASDAQ_TECH_NDXT"
    const val KEY_SP_INFO_TECH = "SP_INFO_TECH"
    const val KEY_CHINA_INTERNET_50 = "CHINA_INTERNET_50"
    const val KEY_GOLD_SPOT = "GOLD_SPOT"

    private data class IndexFamilyMeta(
        val indexKey: String,
        val benchmarkSymbol: String,
        val labelZh: String,
        val labelEn: String,
        val region: String,
        val sector: String,
    )

    private val FAMILY_META: Map<String, IndexFamilyMeta> = mapOf(
        KEY_NASDAQ_100 to IndexFamilyMeta(
            indexKey = KEY_NASDAQ_100,
            benchmarkSymbol = "^NDX",
            labelZh = "纳斯达克100指数",
            labelEn = "Nasdaq-100 Index",
            region = "US",
            sector = "BROAD_INDEX",
        ),
        KEY_SP_500 to IndexFamilyMeta(
            indexKey = KEY_SP_500,
            benchmarkSymbol = "^GSPC",
            labelZh = "标普500指数",
            labelEn = "S&P 500 Index",
            region = "US",
            sector = "BROAD_INDEX",
        ),
        KEY_CSI_300 to IndexFamilyMeta(
            indexKey = KEY_CSI_300,
            benchmarkSymbol = "000300.SS",
            labelZh = "沪深300指数",
            labelEn = "CSI 300 Index",
            region = "CN",
            sector = "BROAD_INDEX",
        ),
        KEY_HANG_SENG_TECH to IndexFamilyMeta(
            indexKey = KEY_HANG_SENG_TECH,
            benchmarkSymbol = "^HSTECH",
            labelZh = "恒生科技指数",
            labelEn = "Hang Seng TECH Index",
            region = "HK",
            sector = "TECHNOLOGY",
        ),
        KEY_NASDAQ_TECH_NDXT to IndexFamilyMeta(
            indexKey = KEY_NASDAQ_TECH_NDXT,
            benchmarkSymbol = "^NDXT",
            labelZh = "纳斯达克科技市值加权指数",
            labelEn = "Nasdaq-100 Technology Sector Index",
            region = "US",
            sector = "TECHNOLOGY",
        ),
        KEY_SP_INFO_TECH to IndexFamilyMeta(
            indexKey = KEY_SP_INFO_TECH,
            benchmarkSymbol = "^SP500-45",
            labelZh = "标普500信息技术指数",
            labelEn = "S&P 500 Information Technology Index",
            region = "US",
            sector = "TECHNOLOGY",
        ),
        KEY_CHINA_INTERNET_50 to IndexFamilyMeta(
            indexKey = KEY_CHINA_INTERNET_50,
            benchmarkSymbol = "KWEB",
            labelZh = "中证海外中国互联网50指数",
            labelEn = "CSI Overseas China Internet Index",
            region = "CN",
            sector = "COMMUNICATION",
        ),
        KEY_GOLD_SPOT to IndexFamilyMeta(
            indexKey = KEY_GOLD_SPOT,
            benchmarkSymbol = "GC=F",
            labelZh = "现货黄金",
            labelEn = "Spot Gold",
            region = "COMMODITY",
            sector = "GOLD",
        ),
    )

    /**
     * Explicit exclusion codes that must NEVER be mapped to a canonical cap-weighted passive index
     * (active stock-pickers, equal-weight funds, leveraged/inverse ETPs, covered-call overlays, gold miners).
     */
    private val EXCLUDED_SYMBOLS: Set<String> = setOf(
        // Active Nasdaq / US equity funds
        "017436", "017437", "000043", "000044", "270023",
        // Equal-weight S&P 500 / Nasdaq-100
        "096001", "RSP", "QQEW",
        // Leveraged & inverse ETFs
        "TQQQ", "SQQQ", "QLD", "QID", "UPRO", "SPXU", "SPXL", "SSO", "SDS",
        "SOXL", "SOXS", "YINN", "YANG", "CWEB", "UGL", "GLL", "NUGT", "DUST",
        // Covered-call & derivative-income ETFs
        "QYLD", "XYLD", "RYLD", "QYLG", "JEPQ", "JEPI",
        // Active gold theme / gold miner funds (not pure physical gold spot)
        "161116", "164701", "GDX", "GDXJ", "517520", "159562",
    )

    private val EXCLUDED_NAME_TOKENS: List<String> = listOf(
        "精选", "先锋", "成长", "混合", "主动", "优选", "增强", "策略",
        "等权", "等权重", "两倍", "三倍", "2倍", "3倍", "杠杆", "反向", "做空",
        "备兑", "覆盖看涨", "黄金股", "黄金产业", "黄金主题", "贵金属股票", "矿业",
        "select", "active", "enhanced", "equal weight", "equal-weight",
        "2x", "3x", "-2x", "-3x", "ultra", "leveraged", "inverse", "short",
        "covered call", "covered-call", "income", "miners", "mining",
    )

    /** Verified canonical symbol -> (indexKey, vehicleType). */
    private val VERIFIED_SYMBOL_MAP: Map<String, Pair<String, PassiveVehicleType>> = buildMap {
        // 1. NASDAQ_100 (^NDX)
        listOf(
            "QQQ", "QQQM",
            "513100", "159941", "513110", "513300", "513390",
            "159632", "159501", "159659", "159660",
        ).forEach { put(it, KEY_NASDAQ_100 to PassiveVehicleType.ETF_OR_INDEX_FUND) }
        listOf(
            "270042", "006479", "000055",
            "016532", "016533",
            "161130", "012870",
            "015299", "015300",
            "016055", "016056", "016057",
            "040046", "014978",
            "160213",
            "019172", "019173",
            "016452", "016453",
            "018043", "018044",
            "019547", "019548",
            "000834", "008971", "019525",
        ).forEach { put(it, KEY_NASDAQ_100 to PassiveVehicleType.FEEDER_FUND) }

        // 2. SP_500 (^GSPC)
        listOf(
            "SPY", "VOO", "IVV", "SPLG",
            "513500", "159612", "159655", "513650",
        ).forEach { put(it, KEY_SP_500 to PassiveVehicleType.ETF_OR_INDEX_FUND) }
        listOf(
            "050025", "006075", "161125",
            "017641", "019304", "019305", "017643",
            "018064", "018065", "017028", "007721",
        ).forEach { put(it, KEY_SP_500 to PassiveVehicleType.FEEDER_FUND) }

        // 3. CSI_300 (000300.SS)
        listOf(
            "510300", "510330", "159919", "510310", "510360", "159925",
        ).forEach { put(it, KEY_CSI_300 to PassiveVehicleType.ETF_OR_INDEX_FUND) }
        listOf(
            "110020", "000051", "460300", "160706", "000961", "270010", "007339",
        ).forEach { put(it, KEY_CSI_300 to PassiveVehicleType.FEEDER_FUND) }

        // 4. HANG_SENG_TECH (^HSTECH)
        listOf(
            "513180", "513130", "159740", "03033", "3033", "513010", "513890", "159742",
        ).forEach { put(it, KEY_HANG_SENG_TECH to PassiveVehicleType.ETF_OR_INDEX_FUND) }
        listOf(
            "012348", "012349", "013402", "013403", "018463", "015310", "015311",
        ).forEach { put(it, KEY_HANG_SENG_TECH to PassiveVehicleType.FEEDER_FUND) }

        // 5. NASDAQ_TECH_NDXT (^NDXT)
        put("159509", KEY_NASDAQ_TECH_NDXT to PassiveVehicleType.ETF_OR_INDEX_FUND)
        listOf("017091", "017093", "019118").forEach {
            put(it, KEY_NASDAQ_TECH_NDXT to PassiveVehicleType.FEEDER_FUND)
        }

        // 6. SP_INFO_TECH (^SP500-45)
        put("XLK", KEY_SP_INFO_TECH to PassiveVehicleType.ETF_OR_INDEX_FUND)
        listOf("161128", "012868").forEach {
            put(it, KEY_SP_INFO_TECH to PassiveVehicleType.FEEDER_FUND)
        }

        // 7. CHINA_INTERNET_50 (KWEB)
        listOf("KWEB", "513050", "159605").forEach {
            put(it, KEY_CHINA_INTERNET_50 to PassiveVehicleType.ETF_OR_INDEX_FUND)
        }
        listOf("006327", "006328", "164906").forEach {
            put(it, KEY_CHINA_INTERNET_50 to PassiveVehicleType.FEEDER_FUND)
        }

        // 8. GOLD_SPOT (GC=F) — Physical gold ETFs & feeders ONLY (never gold miners!)
        listOf("GLD", "IAU", "GLDM", "518880", "518800", "159934", "159937").forEach {
            put(it, KEY_GOLD_SPOT to PassiveVehicleType.ETF_OR_INDEX_FUND)
        }
        listOf("000216", "000217", "000307", "004253").forEach {
            put(it, KEY_GOLD_SPOT to PassiveVehicleType.FEEDER_FUND)
        }
    }

    /**
     * Resolves a holding/fund into its canonical [PassiveIndexSpec], or returns `null` if it is
     * an active fund, single stock, equal-weight/leveraged/covered-call ETP, or unknown vehicle.
     *
     * @param symbol Fund code or ETF ticker (e.g. `"513100"`, `"QQQ"`, `"016532"`, `"SH513100"`).
     * @param name Optional localized Chinese/English display name.
     * @param disclosedTargetEtfRatioBps Optional actual disclosed target-ETF / equity tracking ratio in bps (`5_000..10_000`).
     */
    fun resolve(
        symbol: String,
        name: String = "",
        disclosedTargetEtfRatioBps: Int? = null,
    ): PassiveIndexSpec? {
        val normSym = normalizeCode(symbol)
        if (normSym.isEmpty()) return null
        if (normSym in EXCLUDED_SYMBOLS) return null

        val lowerName = name.trim().lowercase()
        if (lowerName.isNotEmpty() && containsExcludedKeyword(lowerName)) {
            return null
        }

        // 1. Exact verified passive symbol map
        val verified = VERIFIED_SYMBOL_MAP[normSym]
        if (verified != null) {
            val (familyKey, defaultVehicle) = verified
            val meta = FAMILY_META[familyKey] ?: return null
            val vehicle = inferVehicleTypeOverride(lowerName, defaultVehicle)
            val ratio = resolveTrackingRatio(vehicle, disclosedTargetEtfRatioBps)
            return PassiveIndexSpec(
                indexKey = meta.indexKey,
                benchmarkSymbol = meta.benchmarkSymbol,
                labelZh = meta.labelZh,
                labelEn = meta.labelEn,
                region = meta.region,
                sector = meta.sector,
                vehicleType = vehicle,
                trackingRatioBps = ratio,
            )
        }

        // 2. Strict passive name-rule fallback (requires explicit passive indicator AND zero exclusion tokens)
        if (lowerName.isEmpty()) return null
        val hasPassiveIndicator = lowerName.contains("etf") ||
            lowerName.contains("联接") ||
            lowerName.contains("指数") ||
            lowerName.contains("index") ||
            lowerName.contains("feeder")
        if (!hasPassiveIndicator) return null

        val matchedFamilyKey = when {
            lowerName.contains("纳斯达克科技") || lowerName.contains("纳指科技") || lowerName.contains("ndxt") -> KEY_NASDAQ_TECH_NDXT
            lowerName.contains("纳斯达克100") || lowerName.contains("纳指100") || lowerName.contains("nasdaq-100") || lowerName.contains("nasdaq 100") -> KEY_NASDAQ_100
            lowerName.contains("标普信息科技") || lowerName.contains("标普500信息") || lowerName.contains("s&p info tech") -> KEY_SP_INFO_TECH
            lowerName.contains("标普500") || lowerName.contains("s&p 500") || lowerName.contains("s&p500") -> KEY_SP_500
            lowerName.contains("沪深300") || lowerName.contains("csi 300") || lowerName.contains("csi300") -> KEY_CSI_300
            lowerName.contains("恒生科技") || lowerName.contains("hang seng tech") -> KEY_HANG_SENG_TECH
            lowerName.contains("海外互联") || lowerName.contains("海外中国互联") || lowerName.contains("中概互联") -> KEY_CHINA_INTERNET_50
            (lowerName.contains("黄金etf") || lowerName.contains("上海金")) -> KEY_GOLD_SPOT
            else -> null
        } ?: return null

        val meta = FAMILY_META[matchedFamilyKey] ?: return null
        val isFeeder = lowerName.contains("联接") || lowerName.contains("feeder") ||
            (normSym.length == 6 && normSym.all { it.isDigit() } && !lowerName.endsWith("etf") && !normSym.startsWith("51") && !normSym.startsWith("159"))
        val vehicle = if (isFeeder) PassiveVehicleType.FEEDER_FUND else PassiveVehicleType.ETF_OR_INDEX_FUND
        val ratio = resolveTrackingRatio(vehicle, disclosedTargetEtfRatioBps)
        return PassiveIndexSpec(
            indexKey = meta.indexKey,
            benchmarkSymbol = meta.benchmarkSymbol,
            labelZh = meta.labelZh,
            labelEn = meta.labelEn,
            region = meta.region,
            sector = meta.sector,
            vehicleType = vehicle,
            trackingRatioBps = ratio,
        )
    }

    /**
     * Extracts actual disclosed target-ETF weight in bps when a feeder fund discloses its target ETF
     * (e.g., `016532` holding `513100` at `9_500 bps`), or returns `null` when unavailable.
     */
    fun extractDisclosedTargetEtfRatioBps(
        parentIndexKey: String,
        holdings: List<DisclosedStockPosition>,
    ): Int? {
        if (holdings.isEmpty()) return null
        var sumTargetBps = 0
        for (h in holdings) {
            if (h.weightBps <= 0 || h.changeTag == HoldingChangeTag.EXITED) continue
            val childSpec = resolve(h.symbol, h.name)
            if (childSpec != null && childSpec.indexKey == parentIndexKey) {
                sumTargetBps += h.weightBps
            }
        }
        return sumTargetBps.takeIf { it in 5_000..10_000 }
    }

    /**
     * Computes exact full index-equivalent overlap bps between two passive funds/ETFs if they track
     * the exact same canonical passive index, or returns `null` if they do not share a canonical index.
     */
    fun computeFullIndexPairOverlapBps(
        specA: PassiveIndexSpec?,
        specB: PassiveIndexSpec?,
    ): Int? {
        if (specA == null || specB == null) return null
        if (specA.indexKey != specB.indexKey) return null
        return minOf(specA.trackingRatioBps, specB.trackingRatioBps).coerceIn(0, 10_000)
    }

    private fun resolveTrackingRatio(vehicle: PassiveVehicleType, disclosedTargetEtfRatioBps: Int?): Int {
        if (disclosedTargetEtfRatioBps != null && disclosedTargetEtfRatioBps in 5_000..10_000) {
            return disclosedTargetEtfRatioBps
        }
        return vehicle.defaultTrackingRatioBps
    }

    private fun inferVehicleTypeOverride(lowerName: String, defaultVehicle: PassiveVehicleType): PassiveVehicleType {
        if (lowerName.contains("联接") || lowerName.contains("feeder")) {
            return PassiveVehicleType.FEEDER_FUND
        }
        return defaultVehicle
    }

    private fun containsExcludedKeyword(lowerName: String): Boolean {
        return EXCLUDED_NAME_TOKENS.any { token -> lowerName.contains(token) }
    }

    private fun normalizeCode(raw: String): String {
        val norm = FundLookthroughAndOverlapEngine.normalizeSymbolKey(raw)
        if (norm.all { it.isDigit() } && norm.length == 4 && norm == "3033") {
            return "03033"
        }
        return norm
    }
}
