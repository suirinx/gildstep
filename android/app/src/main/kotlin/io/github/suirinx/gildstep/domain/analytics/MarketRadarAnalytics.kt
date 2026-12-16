package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.PublicKlineBar
import java.time.LocalDate
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable

// =============================================================================
// G1 — US Equity Index Futures Reference Specs (STRICTLY Reference-Only!)
// =============================================================================

/**
 * Reference-only US equity index futures specification (`ES=F`, `NQ=F`, `YM=F`).
 *
 * Financial Redline #2 isolation:
 * - [isReferenceFuturesOnly] is ALWAYS `true`.
 * - Displayed ONLY in the Market Hub sentiment reference strip — NEVER used to value spot holdings
 *   or persisted into `quote_history`.
 */
@Serializable
data class UsIndexFutureSpec(
    val symbol: String,
    val underlyingCode: String,
    val nameZh: String,
    val nameEn: String,
    val baselinePriceScaled: Long,
    val baselineChangeBps: Int,
    val isReferenceFuturesOnly: Boolean = true,
) {
    init {
        require(isReferenceFuturesOnly) {
            "UsIndexFutureSpec must remain strictly reference-only (isReferenceFuturesOnly = true)"
        }
    }
}

@Serializable
data class UsIndexFutureQuote(
    val symbol: String,
    val underlyingCode: String,
    val nameZh: String,
    val nameEn: String,
    val priceScaled: Long,
    val prevCloseScaled: Long?,
    val changeBps: Int,
    val isLive: Boolean,
    val fetchedAtUtc: String,
    val isReferenceFuturesOnly: Boolean = true,
) {
    init {
        require(isReferenceFuturesOnly) {
            "UsIndexFutureQuote must remain strictly reference-only (isReferenceFuturesOnly = true)"
        }
    }

    fun displayName(isZh: Boolean): String = if (isZh) nameZh else nameEn
}

// =============================================================================
// G2 — QDII Portfolio 3-State Summary & Historical Bias Calibration
// =============================================================================

@Serializable
enum class OfficialNavStatus {
    PENDING,
    UPDATED,
}

@Serializable
data class QdiiHoldingMeta(
    val fundCode: String,
    val fundName: String,
    val holdingQuantityScaled: Long,
    val prevOfficialNavScaled: Long,
    val currency: String = "CNY",
    val fxToBaseMicros: Long = MoneyMath.FX_SCALE,
    val extendedOvernightChangeBps: Int? = null,
    val officialNavStatus: OfficialNavStatus = OfficialNavStatus.PENDING,
    val officialChangeBps: Int? = null,
)

@Serializable
data class QdiiThreeStateCard(
    val fundCode: String,
    val fundName: String,
    val currency: String,
    val isUsdShare: Boolean,
    val sessionLabelZh: String,
    val sessionLabelEn: String,
    val closeOrIntradayChangeBps: Int,
    val closeOrIntradayPnlBaseMinor: Long?,
    val extendedOvernightChangeBps: Int?,
    val extendedOvernightPnlBaseMinor: Long?,
    val officialNavStatus: OfficialNavStatus,
    val officialChangeBps: Int?,
    val estimatedNavScaled: Long,
    val prevOfficialNavScaled: Long,
    val coverageBps: Int,
    val disclosureDate: String,
    val fxPair: String?,
    val fxChangeBps: Int?,
    val asOfBeijingTime: String,
    val isCalibratedReference: Boolean,
    val appliedBiasShiftBps: Int,
    val isOfficialNav: Boolean = false,
) {
    init {
        require(!isOfficialNav) {
            "QdiiThreeStateCard must strictly isolate from official NAV (isOfficialNav = false)"
        }
    }
}

@Serializable
data class QdiiPortfolioEstimateSummary(
    val baseCurrency: String,
    val totalEstimatedPnlBaseMinor: Long,
    val totalEstimatedChangeBps: Int,
    val totalEstimatedValueBaseMinor: Long,
    val overnightEstimatedPnlBaseMinor: Long,
    val overnightChangeBps: Int,
    val usdShareFundCount: Int,
    val isCalibratedReference: Boolean,
    val appliedBiasShiftBps: Int,
    val cards: List<QdiiThreeStateCard>,
    val isOfficialNav: Boolean = false,
) {
    init {
        require(!isOfficialNav) {
            "QdiiPortfolioEstimateSummary must never replace official ledger NAV"
        }
    }
}

// =============================================================================
// G3 & G4 — 80+ US Stock Sector Heatmap Catalog, 10 Hot Concepts & Monthly Matrix
// =============================================================================

@Serializable
enum class UsHeatmapCategory(
    val id: String,
    val labelZh: String,
    val labelEn: String,
) {
    POPULAR("popular", "热门核心", "Popular"),
    ETF("etf", "核心ETF", "Core ETFs"),
    TECH("tech", "科技与半导体", "Tech & Semis"),
    COMMS("comms", "通信与互联网", "Comms & Media"),
    CONSUMER("consumer", "消费与零售", "Consumer"),
    FINANCE("finance", "金融与支付", "Financials"),
    HEALTHCARE("healthcare", "医疗与生物", "Healthcare"),
    INDUSTRIAL_ENERGY("industrial_energy", "工业与能源", "Industrials & Energy"),
    CHINA_ADR("china_adr", "中概股", "China ADRs"),
}

@Serializable
enum class UsHeatmapSessionMode {
    CURRENT,
    LAST_CLOSE,
}

@Serializable
data class UsHeatmapCatalogItem(
    val symbol: String,
    val officialName: String,
    val category: UsHeatmapCategory,
    val monogram: String,
    val defaultWeightBps: Int,
    val baselineChangeBps: Int,
    val baselinePreMarketChangeBps: Int = baselineChangeBps,
    val baselinePriceScaled: Long = 100_000_000L,
)

@Serializable
data class UsHeatmapQuoteTile(
    val symbol: String,
    val officialName: String,
    val category: UsHeatmapCategory,
    val monogram: String,
    val weightBps: Int,
    val priceScaled: Long,
    val changeBps: Int,
    val isLive: Boolean,
)

@Serializable
data class HotConceptThemeSpec(
    val id: String,
    val nameZh: String,
    val nameEn: String,
    val descZh: String,
    val descEn: String,
    val symbols: List<String>,
)

@Serializable
data class HotConceptThemePerformance(
    val id: String,
    val nameZh: String,
    val nameEn: String,
    val descZh: String,
    val descEn: String,
    val avgChangeBps: Int,
    val upCount: Int,
    val downCount: Int,
    val constituents: List<ConceptConstituentMove>,
) {
    fun displayName(isZh: Boolean): String = if (isZh) nameZh else nameEn
    fun displayDesc(isZh: Boolean): String = if (isZh) descZh else descEn
}

@Serializable
data class ConceptConstituentMove(
    val symbol: String,
    val officialName: String,
    val changeBps: Int,
)

@Serializable
data class MonthlyReturnsYearRow(
    val year: Int,
    /** 12 elements for Jan (index 0) through Dec (index 11), each in bps or `null` when absent. */
    val monthsBps: List<Int?>,
    /** Compounded full-year (or YTD) return in bps, or `null` if no months available. */
    val annualReturnBps: Int?,
)

@Serializable
data class MonthlyReturnsMatrix(
    val symbol: String,
    val labelZh: String,
    val labelEn: String,
    val years: List<MonthlyReturnsYearRow>,
    /** Average return in bps for each calendar month 1..12 across available years. */
    val avgByMonthBps: List<Int?>,
    /** Positive-month win rate (`0..100`) for each calendar month 1..12. */
    val winRateByMonthPct: List<Int?>,
    val isLive: Boolean = false,
) {
    fun displayLabel(isZh: Boolean): String = if (isZh) labelZh else labelEn
}

// =============================================================================
// G5 — Market Fear & Greed Sentiment Index (0–100)
// =============================================================================

@Serializable
enum class FearGreedZone(
    val labelZh: String,
    val labelEn: String,
) {
    EXTREME_FEAR("极度恐惧", "Extreme Fear"),
    FEAR("恐惧", "Fear"),
    NEUTRAL("中性", "Neutral"),
    GREED("贪婪", "Greed"),
    EXTREME_GREED("极度贪婪", "Extreme Greed"),
}

@Serializable
data class FearGreedSubFactor(
    val id: String,
    val labelZh: String,
    val labelEn: String,
    val score: Int,
    val zone: FearGreedZone,
) {
    fun displayLabel(isZh: Boolean): String = if (isZh) labelZh else labelEn
}

@Serializable
data class FearGreedSnapshot(
    val score: Int,
    val zone: FearGreedZone,
    val previousCloseScore: Int?,
    val oneWeekAgoScore: Int?,
    val oneMonthAgoScore: Int?,
    val oneYearAgoScore: Int?,
    val factors: List<FearGreedSubFactor>,
    val sourceId: String,
    val sourceLabelZh: String,
    val sourceLabelEn: String,
    val updatedAtUtc: String,
    val isLive: Boolean,
) {
    fun displaySource(isZh: Boolean): String = if (isZh) sourceLabelZh else sourceLabelEn
}

data class FearGreedMarketFallbackInput(
    val vixLevel: Double? = null,
    val spyPriceVsMa125Pct: Double? = null,
    val qqqPriceVsMa125Pct: Double? = null,
    val stock52wHighRatioPct: Double? = null,
    val safeHavenSpreadPct: Double? = null,
)

// =============================================================================
// G6 — Unified 13F Institutions, US Congress & Corporate Insider (Form 4)
// =============================================================================

@Serializable
data class Institutional13FPosition(
    val id: String,
    val institutionNameZh: String,
    val institutionNameEn: String,
    val filingQuarter: String,
    val filingDate: String,
    val symbol: String,
    val companyName: String,
    val action: HoldingChangeTag,
    val weightBps: Int,
    val qoqWeightDeltaBps: Int,
    val summaryZh: String,
    val summaryEn: String,
    val filingSourceZh: String = "美国证监会 EDGAR 13F 季报",
    val filingSourceEn: String = "SEC EDGAR Form 13F",
) {
    fun displayInstitution(isZh: Boolean): String = if (isZh) institutionNameZh else institutionNameEn
    fun displaySummary(isZh: Boolean): String = if (isZh) summaryZh else summaryEn
    fun displaySource(isZh: Boolean): String = if (isZh) filingSourceZh else filingSourceEn
}

@Serializable
data class CongressTradeDisclosure(
    val id: String,
    val representativeNameZh: String,
    val representativeNameEn: String,
    val chamberPartyZh: String,
    val chamberPartyEn: String,
    val symbol: String,
    val companyName: String,
    val tradeType: String, // "buy" | "sell"
    val tradeDate: String,
    val disclosedDate: String,
    val amountRangeLabel: String,
    val ownerTag: String, // "self" | "spouse" | "joint"
    val isDerivative: Boolean = false,
    val filingSourceZh: String = "美国国会公开财务披露",
    val filingSourceEn: String = "US Congress PTR Filing",
) {
    fun displayRepresentative(isZh: Boolean): String = if (isZh) representativeNameZh else representativeNameEn
    fun displayChamberParty(isZh: Boolean): String = if (isZh) chamberPartyZh else chamberPartyEn
    fun displayOwnerTag(isZh: Boolean): String = when (ownerTag.lowercase(Locale.US)) {
        "spouse" -> if (isZh) "配偶" else "Spouse"
        "joint" -> if (isZh) "共同账户" else "Joint"
        else -> if (isZh) "本人" else "Self"
    }

    fun displayTradeType(isZh: Boolean): String =
        if (tradeType.equals("buy", ignoreCase = true)) {
            if (isZh) "买入" else "Buy"
        } else {
            if (isZh) "卖出" else "Sell"
        }

    fun displaySource(isZh: Boolean): String = if (isZh) filingSourceZh else filingSourceEn
}

@Serializable
data class InsiderForm4Disclosure(
    val id: String,
    val insiderName: String,
    val roleZh: String,
    val roleEn: String,
    val symbol: String,
    val companyName: String,
    val tradeType: String, // "buy" | "sell"
    val tradeDate: String,
    val shares: Long,
    val valueUsd: Long,
    val filingSourceZh: String = "美国证监会 EDGAR Form 4",
    val filingSourceEn: String = "SEC EDGAR Form 4",
) {
    fun displayRole(isZh: Boolean): String = if (isZh) roleZh else roleEn
    fun displayTradeType(isZh: Boolean): String =
        if (tradeType.equals("buy", ignoreCase = true)) {
            if (isZh) "增持" else "Buy"
        } else {
            if (isZh) "减持" else "Sell"
        }

    fun displaySource(isZh: Boolean): String = if (isZh) filingSourceZh else filingSourceEn
}

// =============================================================================
// G8 — Custom Multi-Fund Overlap Selector & Manual Disclosure Calibration
// =============================================================================

@Serializable
data class CustomMultiFundOverlapResult(
    val selectedFundCodes: List<String>,
    val pairwiseMatrix: OverlapMatrixResult,
    val commonHoldingsAcrossAll: List<SharedOverlapStock>,
    val combinedTopOverlapBps: Int,
    val sectorWeightsBps: Map<String, Int>,
    val regionWeightsBps: Map<String, Int>,
)

@Serializable
data class ManualFundDisclosureOverride(
    val fundCode: String,
    val fundName: String,
    val reportPeriod: String,
    val updatedAtIso: String,
    val positions: List<DisclosedStockPosition>,
    val isUserCalibrated: Boolean = true,
)

// =============================================================================
// Pure Deterministic Analytics & Catalog Object
// =============================================================================

object MarketRadarAnalytics {

    // -------------------------------------------------------------------------
    // G1: US Index Futures Reference Specs (STRICTLY Reference-Only)
    // -------------------------------------------------------------------------
    val US_INDEX_FUTURES_SPECS: List<UsIndexFutureSpec> = listOf(
        UsIndexFutureSpec(
            symbol = "NQ=F",
            underlyingCode = "NDX",
            nameZh = "纳指100期货",
            nameEn = "Nasdaq-100 Futures",
            baselinePriceScaled = 21_510_250_000L,
            baselineChangeBps = 46,
            isReferenceFuturesOnly = true,
        ),
        UsIndexFutureSpec(
            symbol = "ES=F",
            underlyingCode = "SPX",
            nameZh = "标普500期货",
            nameEn = "S&P 500 Futures",
            baselinePriceScaled = 6_072_500_000L,
            baselineChangeBps = 31,
            isReferenceFuturesOnly = true,
        ),
        UsIndexFutureSpec(
            symbol = "YM=F",
            underlyingCode = "DJI",
            nameZh = "道指期货",
            nameEn = "Dow Futures",
            baselinePriceScaled = 44_245_000_000L,
            baselineChangeBps = 19,
            isReferenceFuturesOnly = true,
        ),
    )

    // -------------------------------------------------------------------------
    // G2: QDII Portfolio 3-State Summary & Bias Calibration
    // -------------------------------------------------------------------------
    fun computeQdiiPortfolioEstimateSummary(
        estimates: List<QdiiReferenceEstimate>,
        holdingsMeta: List<QdiiHoldingMeta>,
        baseCurrency: String = "CNY",
        deviationStats: EstimateDeviationStats? = null,
        applyBiasCalibration: Boolean = false,
    ): QdiiPortfolioEstimateSummary {
        val metaByCode = holdingsMeta.associateBy {
            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundCode, "CN_OTC_FUND")
        }
        val rawBias = deviationStats?.biasBps ?: 0
        val biasShiftBps = if (applyBiasCalibration) {
            (-rawBias).coerceIn(-150, 150)
        } else {
            0
        }

        var totalPrevBaseMinor = 0L
        var totalEstPnlBaseMinor = 0L
        var totalOvernightPnlBaseMinor = 0L
        var usdShareCount = 0
        val cards = mutableListOf<QdiiThreeStateCard>()

        for (est in estimates) {
            val normCode = FundLookthroughAndOverlapEngine.normalizeSymbolKey(est.fundCode, "CN_OTC_FUND")
            val meta = metaByCode[normCode]
            val currency = meta?.currency?.uppercase(Locale.US) ?: "CNY"
            val isUsdShare = currency == "USD"
            if (isUsdShare) usdShareCount += 1

            val calibratedChangeBps = (est.estimatedChangeBps + biasShiftBps)
                .coerceAtLeast(-(MoneyMath.BPS_SCALE.toInt() - 1))
            val calibratedNavScaled = MoneyMath.mulDivHalfEven(
                est.prevOfficialNavScaled,
                MoneyMath.BPS_SCALE + calibratedChangeBps.toLong(),
                MoneyMath.BPS_SCALE,
            ).coerceAtLeast(1L)

            val prevBaseMinor: Long?
            val estPnlBaseMinor: Long?
            val overnightBps = meta?.extendedOvernightChangeBps
            val overnightPnlBaseMinor: Long?

            if (meta != null && meta.holdingQuantityScaled > 0L) {
                val prevNative = MoneyMath.calcGrossMinor(meta.holdingQuantityScaled, est.prevOfficialNavScaled, currency)
                val estNative = MoneyMath.calcGrossMinor(meta.holdingQuantityScaled, calibratedNavScaled, currency)
                val diffNative = estNative - prevNative
                prevBaseMinor = MoneyMath.convertCurrencyMinor(prevNative, currency, baseCurrency, meta.fxToBaseMicros) ?: prevNative
                estPnlBaseMinor = MoneyMath.convertCurrencyMinor(diffNative, currency, baseCurrency, meta.fxToBaseMicros) ?: diffNative
                totalPrevBaseMinor += prevBaseMinor
                totalEstPnlBaseMinor += estPnlBaseMinor

                if (overnightBps != null) {
                    val overPnl = MoneyMath.mulDivHalfEven(prevBaseMinor, overnightBps.toLong(), MoneyMath.BPS_SCALE)
                    overnightPnlBaseMinor = overPnl
                    totalOvernightPnlBaseMinor += overPnl
                } else {
                    overnightPnlBaseMinor = null
                }
            } else {
                prevBaseMinor = null
                estPnlBaseMinor = est.estimatedHoldingPnlMinor
                overnightPnlBaseMinor = null
            }

            cards += QdiiThreeStateCard(
                fundCode = est.fundCode,
                fundName = est.fundName,
                currency = currency,
                isUsdShare = isUsdShare,
                sessionLabelZh = est.sessionLabelZh,
                sessionLabelEn = est.sessionLabelEn,
                closeOrIntradayChangeBps = calibratedChangeBps,
                closeOrIntradayPnlBaseMinor = estPnlBaseMinor,
                extendedOvernightChangeBps = overnightBps,
                extendedOvernightPnlBaseMinor = overnightPnlBaseMinor,
                officialNavStatus = meta?.officialNavStatus ?: OfficialNavStatus.PENDING,
                officialChangeBps = meta?.officialChangeBps,
                estimatedNavScaled = calibratedNavScaled,
                prevOfficialNavScaled = est.prevOfficialNavScaled,
                coverageBps = est.coverageBps,
                disclosureDate = est.disclosureDate,
                fxPair = est.fxPair,
                fxChangeBps = est.fxChangeBps,
                asOfBeijingTime = est.asOfBeijingTime,
                isCalibratedReference = applyBiasCalibration && biasShiftBps != 0,
                appliedBiasShiftBps = biasShiftBps,
                isOfficialNav = false,
            )
        }

        val totalEstValueBaseMinor = totalPrevBaseMinor + totalEstPnlBaseMinor
        val totalChangeBps = if (totalPrevBaseMinor > 0L) {
            MoneyMath.calcReturnBps(totalEstPnlBaseMinor, totalPrevBaseMinor) ?: 0
        } else if (cards.isNotEmpty()) {
            cards.map { it.closeOrIntradayChangeBps }.average().roundToInt()
        } else {
            0
        }
        val overnightChangeBps = if (totalPrevBaseMinor > 0L) {
            MoneyMath.calcReturnBps(totalOvernightPnlBaseMinor, totalPrevBaseMinor) ?: 0
        } else {
            val ov = cards.mapNotNull { it.extendedOvernightChangeBps }
            if (ov.isNotEmpty()) ov.average().roundToInt() else 0
        }

        return QdiiPortfolioEstimateSummary(
            baseCurrency = baseCurrency,
            totalEstimatedPnlBaseMinor = totalEstPnlBaseMinor,
            totalEstimatedChangeBps = totalChangeBps,
            totalEstimatedValueBaseMinor = totalEstValueBaseMinor,
            overnightEstimatedPnlBaseMinor = totalOvernightPnlBaseMinor,
            overnightChangeBps = overnightChangeBps,
            usdShareFundCount = usdShareCount,
            isCalibratedReference = applyBiasCalibration && biasShiftBps != 0,
            appliedBiasShiftBps = biasShiftBps,
            cards = cards,
            isOfficialNav = false,
        )
    }

    // -------------------------------------------------------------------------
    // G3: 84-Stock Flagship US Sector Heatmap Catalog (Authentic US English Names!)
    // -------------------------------------------------------------------------
    val US_HEATMAP_CATALOG: List<UsHeatmapCatalogItem> = listOf(
        // Popular (15)
        UsHeatmapCatalogItem("NVDA", "NVIDIA Corp.", UsHeatmapCategory.POPULAR, "NV", 1200, 185, 62, 135_200_000L),
        UsHeatmapCatalogItem("AAPL", "Apple Inc.", UsHeatmapCategory.POPULAR, "AA", 1150, 64, 18, 245_500_000L),
        UsHeatmapCatalogItem("MSFT", "Microsoft Corp.", UsHeatmapCategory.POPULAR, "MS", 1100, 72, 24, 442_100_000L),
        UsHeatmapCatalogItem("AMZN", "Amazon.com Inc.", UsHeatmapCategory.POPULAR, "AM", 980, 112, 35, 224_800_000L),
        UsHeatmapCatalogItem("GOOGL", "Alphabet Inc.", UsHeatmapCategory.POPULAR, "GO", 920, 84, 29, 192_300_000L),
        UsHeatmapCatalogItem("META", "Meta Platforms Inc.", UsHeatmapCategory.POPULAR, "ME", 880, 96, 41, 618_400_000L),
        UsHeatmapCatalogItem("TSLA", "Tesla Inc.", UsHeatmapCategory.POPULAR, "TS", 860, -48, 82, 412_600_000L),
        UsHeatmapCatalogItem("AVGO", "Broadcom Inc.", UsHeatmapCategory.POPULAR, "AV", 840, 148, 55, 218_900_000L),
        UsHeatmapCatalogItem("TSM", "Taiwan Semiconductor", UsHeatmapCategory.POPULAR, "TM", 790, 134, 44, 198_400_000L),
        UsHeatmapCatalogItem("BRK.B", "Berkshire Hathaway B", UsHeatmapCategory.POPULAR, "BK", 740, 26, 8, 462_100_000L),
        UsHeatmapCatalogItem("LLY", "Eli Lilly and Co.", UsHeatmapCategory.POPULAR, "LL", 710, 42, 15, 792_500_000L),
        UsHeatmapCatalogItem("PLTR", "Palantir Technologies", UsHeatmapCategory.POPULAR, "PL", 660, 268, 95, 74_800_000L),
        UsHeatmapCatalogItem("AMD", "Advanced Micro Devices", UsHeatmapCategory.POPULAR, "AD", 640, 118, 38, 128_500_000L),
        UsHeatmapCatalogItem("NFLX", "Netflix Inc.", UsHeatmapCategory.POPULAR, "NF", 610, 132, 27, 912_300_000L),
        UsHeatmapCatalogItem("COIN", "Coinbase Global Inc.", UsHeatmapCategory.POPULAR, "CO", 580, 214, 110, 298_400_000L),

        // Core ETFs (10)
        UsHeatmapCatalogItem("QQQ", "Invesco QQQ Trust", UsHeatmapCategory.ETF, "QQ", 1100, 95, 34, 526_400_000L),
        UsHeatmapCatalogItem("SPY", "SPDR S&P 500 ETF Trust", UsHeatmapCategory.ETF, "SP", 1100, 62, 22, 605_100_000L),
        UsHeatmapCatalogItem("VOO", "Vanguard S&P 500 ETF", UsHeatmapCategory.ETF, "VO", 950, 61, 21, 554_800_000L),
        UsHeatmapCatalogItem("SOXX", "iShares Semiconductor ETF", UsHeatmapCategory.ETF, "SX", 820, 165, 58, 224_600_000L),
        UsHeatmapCatalogItem("SOXL", "Direxion Daily Semis Bull 3X", UsHeatmapCategory.ETF, "3X", 740, 485, 162, 31_400_000L),
        UsHeatmapCatalogItem("TQQQ", "ProShares UltraPro QQQ", UsHeatmapCategory.ETF, "TQ", 720, 282, 96, 86_200_000L),
        UsHeatmapCatalogItem("SMH", "VanEck Semiconductor ETF", UsHeatmapCategory.ETF, "SM", 780, 174, 60, 252_300_000L),
        UsHeatmapCatalogItem("GLD", "SPDR Gold Shares", UsHeatmapCategory.ETF, "GL", 690, 38, 16, 246_800_000L),
        UsHeatmapCatalogItem("TLT", "iShares 20+ Year Treasury ETF", UsHeatmapCategory.ETF, "TL", 620, -24, -12, 91_200_000L),
        UsHeatmapCatalogItem("IWM", "iShares Russell 2000 ETF", UsHeatmapCategory.ETF, "IW", 640, 52, 19, 234_100_000L),

        // Tech & Semis (16)
        UsHeatmapCatalogItem("ORCL", "Oracle Corp.", UsHeatmapCategory.TECH, "OR", 760, 128, 32, 172_500_000L),
        UsHeatmapCatalogItem("CRM", "Salesforce Inc.", UsHeatmapCategory.TECH, "CR", 720, 74, 19, 342_100_000L),
        UsHeatmapCatalogItem("ADBE", "Adobe Inc.", UsHeatmapCategory.TECH, "AB", 680, -35, -14, 468_200_000L),
        UsHeatmapCatalogItem("INTC", "Intel Corp.", UsHeatmapCategory.TECH, "IN", 620, -68, -22, 20_400_000L),
        UsHeatmapCatalogItem("QCOM", "Qualcomm Inc.", UsHeatmapCategory.TECH, "QC", 660, 88, 26, 158_900_000L),
        UsHeatmapCatalogItem("MU", "Micron Technology Inc.", UsHeatmapCategory.TECH, "MU", 650, 146, 52, 104_200_000L),
        UsHeatmapCatalogItem("ARM", "Arm Holdings plc", UsHeatmapCategory.TECH, "AR", 640, 192, 66, 142_600_000L),
        UsHeatmapCatalogItem("ASML", "ASML Holding N.V.", UsHeatmapCategory.TECH, "AS", 710, 114, 40, 718_500_000L),
        UsHeatmapCatalogItem("AMAT", "Applied Materials Inc.", UsHeatmapCategory.TECH, "AT", 610, 96, 30, 174_300_000L),
        UsHeatmapCatalogItem("LRCX", "Lam Research Corp.", UsHeatmapCategory.TECH, "LR", 590, 108, 33, 76_400_000L),
        UsHeatmapCatalogItem("SMCI", "Super Micro Computer", UsHeatmapCategory.TECH, "SC", 560, 245, 88, 38_900_000L),
        UsHeatmapCatalogItem("ANET", "Arista Networks Inc.", UsHeatmapCategory.TECH, "AN", 630, 178, 54, 112_800_000L),
        UsHeatmapCatalogItem("CRWD", "CrowdStrike Holdings", UsHeatmapCategory.TECH, "CW", 610, 116, 42, 362_400_000L),
        UsHeatmapCatalogItem("PANW", "Palo Alto Networks", UsHeatmapCategory.TECH, "PA", 600, 82, 25, 194_200_000L),
        UsHeatmapCatalogItem("NOW", "ServiceNow Inc.", UsHeatmapCategory.TECH, "NO", 640, 94, 28, 1_068_000_000L),
        UsHeatmapCatalogItem("MRVL", "Marvell Technology Inc.", UsHeatmapCategory.TECH, "MR", 620, 210, 68, 114_500_000L),

        // Comms & Media (6)
        UsHeatmapCatalogItem("DIS", "The Walt Disney Co.", UsHeatmapCategory.COMMS, "DI", 650, 44, 12, 112_400_000L),
        UsHeatmapCatalogItem("SPOT", "Spotify Technology S.A.", UsHeatmapCategory.COMMS, "ST", 610, 142, 46, 468_900_000L),
        UsHeatmapCatalogItem("TMUS", "T-Mobile US Inc.", UsHeatmapCategory.COMMS, "TU", 620, 32, 9, 228_700_000L),
        UsHeatmapCatalogItem("VZ", "Verizon Communications", UsHeatmapCategory.COMMS, "VZ", 580, -14, -5, 41_800_000L),
        UsHeatmapCatalogItem("T", "AT&T Inc.", UsHeatmapCategory.COMMS, "AT", 560, 18, 6, 22_900_000L),
        UsHeatmapCatalogItem("APP", "AppLovin Corp.", UsHeatmapCategory.COMMS, "AP", 640, 295, 112, 338_200_000L),

        // Consumer (9)
        UsHeatmapCatalogItem("COST", "Costco Wholesale Corp.", UsHeatmapCategory.CONSUMER, "CS", 780, 48, 14, 962_400_000L),
        UsHeatmapCatalogItem("WMT", "Walmart Inc.", UsHeatmapCategory.CONSUMER, "WM", 760, 56, 18, 93_600_000L),
        UsHeatmapCatalogItem("HD", "The Home Depot Inc.", UsHeatmapCategory.CONSUMER, "HD", 700, 28, 10, 412_800_000L),
        UsHeatmapCatalogItem("MCD", "McDonald's Corp.", UsHeatmapCategory.CONSUMER, "MC", 660, 16, 4, 294_500_000L),
        UsHeatmapCatalogItem("KO", "The Coca-Cola Co.", UsHeatmapCategory.CONSUMER, "KO", 640, -12, -4, 62_800_000L),
        UsHeatmapCatalogItem("PEP", "PepsiCo Inc.", UsHeatmapCategory.CONSUMER, "PE", 620, -18, -6, 158_400_000L),
        UsHeatmapCatalogItem("PG", "Procter & Gamble Co.", UsHeatmapCategory.CONSUMER, "PG", 650, 22, 8, 171_200_000L),
        UsHeatmapCatalogItem("NKE", "Nike Inc.", UsHeatmapCategory.CONSUMER, "NK", 580, -42, -16, 77_600_000L),
        UsHeatmapCatalogItem("SBUX", "Starbucks Corp.", UsHeatmapCategory.CONSUMER, "SB", 570, 34, 11, 96_800_000L),

        // Financials (7)
        UsHeatmapCatalogItem("JPM", "JPMorgan Chase & Co.", UsHeatmapCategory.FINANCE, "JP", 820, 68, 22, 242_800_000L),
        UsHeatmapCatalogItem("V", "Visa Inc.", UsHeatmapCategory.FINANCE, "VI", 760, 54, 16, 314_500_000L),
        UsHeatmapCatalogItem("MA", "Mastercard Inc.", UsHeatmapCategory.FINANCE, "MA", 740, 58, 18, 526_900_000L),
        UsHeatmapCatalogItem("GS", "The Goldman Sachs Group", UsHeatmapCategory.FINANCE, "GS", 680, 92, 31, 586_400_000L),
        UsHeatmapCatalogItem("BAC", "Bank of America Corp.", UsHeatmapCategory.FINANCE, "BA", 640, 46, 14, 45_200_000L),
        UsHeatmapCatalogItem("HOOD", "Robinhood Markets Inc.", UsHeatmapCategory.FINANCE, "HO", 600, 188, 72, 38_400_000L),
        UsHeatmapCatalogItem("MSTR", "MicroStrategy Inc.", UsHeatmapCategory.FINANCE, "MT", 660, 340, 145, 382_000_000L),

        // Healthcare (6)
        UsHeatmapCatalogItem("UNH", "UnitedHealth Group Inc.", UsHeatmapCategory.HEALTHCARE, "UN", 760, -28, -10, 512_300_000L),
        UsHeatmapCatalogItem("JNJ", "Johnson & Johnson", UsHeatmapCategory.HEALTHCARE, "JJ", 710, 14, 5, 148_600_000L),
        UsHeatmapCatalogItem("NVO", "Novo Nordisk A/S", UsHeatmapCategory.HEALTHCARE, "NV", 690, 64, 24, 108_400_000L),
        UsHeatmapCatalogItem("ABBV", "AbbVie Inc.", UsHeatmapCategory.HEALTHCARE, "AB", 660, 36, 12, 176_800_000L),
        UsHeatmapCatalogItem("MRK", "Merck & Co. Inc.", UsHeatmapCategory.HEALTHCARE, "MK", 620, -22, -8, 101_200_000L),
        UsHeatmapCatalogItem("ISRG", "Intuitive Surgical Inc.", UsHeatmapCategory.HEALTHCARE, "IS", 640, 112, 36, 538_900_000L),

        // Industrials & Energy (7)
        UsHeatmapCatalogItem("XOM", "Exxon Mobil Corp.", UsHeatmapCategory.INDUSTRIAL_ENERGY, "XO", 740, -16, -6, 114_200_000L),
        UsHeatmapCatalogItem("CVX", "Chevron Corp.", UsHeatmapCategory.INDUSTRIAL_ENERGY, "CV", 690, -12, -4, 152_800_000L),
        UsHeatmapCatalogItem("GE", "GE Aerospace", UsHeatmapCategory.INDUSTRIAL_ENERGY, "GE", 700, 94, 28, 174_500_000L),
        UsHeatmapCatalogItem("CEG", "Constellation Energy", UsHeatmapCategory.INDUSTRIAL_ENERGY, "CE", 660, 218, 76, 248_600_000L),
        UsHeatmapCatalogItem("VST", "Vistra Corp.", UsHeatmapCategory.INDUSTRIAL_ENERGY, "VS", 640, 242, 84, 146_800_000L),
        UsHeatmapCatalogItem("LMT", "Lockheed Martin Corp.", UsHeatmapCategory.INDUSTRIAL_ENERGY, "LM", 620, 38, 12, 512_400_000L),
        UsHeatmapCatalogItem("RKLB", "Rocket Lab USA Inc.", UsHeatmapCategory.INDUSTRIAL_ENERGY, "RK", 580, 265, 92, 24_800_000L),

        // China ADRs (8)
        UsHeatmapCatalogItem("BABA", "Alibaba Group Holding", UsHeatmapCategory.CHINA_ADR, "BA", 780, 126, 48, 88_600_000L),
        UsHeatmapCatalogItem("PDD", "PDD Holdings Inc.", UsHeatmapCategory.CHINA_ADR, "PD", 760, 94, 36, 104_200_000L),
        UsHeatmapCatalogItem("JD", "JD.com Inc.", UsHeatmapCategory.CHINA_ADR, "JD", 680, 82, 28, 36_800_000L),
        UsHeatmapCatalogItem("BIDU", "Baidu Inc.", UsHeatmapCategory.CHINA_ADR, "BI", 620, 54, 18, 86_400_000L),
        UsHeatmapCatalogItem("NTES", "NetEase Inc.", UsHeatmapCategory.CHINA_ADR, "NT", 640, 72, 24, 91_200_000L),
        UsHeatmapCatalogItem("LI", "Li Auto Inc.", UsHeatmapCategory.CHINA_ADR, "LI", 600, 108, 42, 23_800_000L),
        UsHeatmapCatalogItem("NIO", "NIO Inc.", UsHeatmapCategory.CHINA_ADR, "NI", 560, 68, 22, 4_850_000L),
        UsHeatmapCatalogItem("FUTU", "Futu Holdings Ltd.", UsHeatmapCategory.CHINA_ADR, "FU", 610, 164, 58, 86_200_000L),
    )

    fun buildUsHeatmapTiles(
        liveQuotesBySymbol: Map<String, Pair<Long, Int>> = emptyMap(),
        sessionMode: UsHeatmapSessionMode = UsHeatmapSessionMode.CURRENT,
        categoryFilter: UsHeatmapCategory? = null,
    ): List<UsHeatmapQuoteTile> {
        val items = if (categoryFilter != null) {
            US_HEATMAP_CATALOG.filter { it.category == categoryFilter }
        } else {
            US_HEATMAP_CATALOG
        }
        return items.map { item ->
            val live = liveQuotesBySymbol[item.symbol.uppercase(Locale.US)]
            val priceScaled = live?.first?.takeIf { it > 0L } ?: item.baselinePriceScaled
            val changeBps = if (live != null) {
                live.second
            } else if (sessionMode == UsHeatmapSessionMode.CURRENT) {
                item.baselinePreMarketChangeBps
            } else {
                item.baselineChangeBps
            }
            UsHeatmapQuoteTile(
                symbol = item.symbol,
                officialName = UsStockNamePolicy.resolveCanonicalUsName(item.symbol, rawName = item.officialName),
                category = item.category,
                monogram = item.monogram,
                weightBps = item.defaultWeightBps,
                priceScaled = priceScaled,
                changeBps = changeBps,
                isLive = live != null,
            )
        }
    }

    // -------------------------------------------------------------------------
    // G4: 10 Hot US Concept Themes & Pure Monthly Returns Matrix
    // -------------------------------------------------------------------------
    val US_HOT_CONCEPT_THEMES: List<HotConceptThemeSpec> = listOf(
        HotConceptThemeSpec(
            id = "ai_compute",
            nameZh = "AI 算力基础设施",
            nameEn = "AI Compute & Infrastructure",
            descZh = "GPU、AI 服务器与数据中心核心算力链",
            descEn = "GPUs, AI servers, and hyperscale compute",
            symbols = listOf("NVDA", "AVGO", "SMCI", "AMD", "MRVL", "ARM"),
        ),
        HotConceptThemeSpec(
            id = "semiconductors",
            nameZh = "半导体与先进制程",
            nameEn = "Semiconductors & Foundry",
            descZh = "晶圆代工、光刻设备与存储龙头",
            descEn = "Foundry, lithography, and memory leaders",
            symbols = listOf("TSM", "ASML", "AMAT", "LRCX", "MU", "QCOM"),
        ),
        HotConceptThemeSpec(
            id = "optical_network",
            nameZh = "高速光通信与网络",
            nameEn = "Optical & AI Networking",
            descZh = "数据中心高速交换机与光互连",
            descEn = "High-speed datacenter switches and interconnects",
            symbols = listOf("ANET", "AVGO", "MRVL", "NVDA"),
        ),
        HotConceptThemeSpec(
            id = "cloud_saas",
            nameZh = "企业云与 AI 软件",
            nameEn = "Cloud & Enterprise AI SaaS",
            descZh = "公有云巨头与 AI 代理企业软件",
            descEn = "Hyperscalers and AI-native enterprise platforms",
            symbols = listOf("MSFT", "AMZN", "GOOGL", "PLTR", "ORCL", "NOW", "CRM"),
        ),
        HotConceptThemeSpec(
            id = "nuclear_power",
            nameZh = "AI 电力与核电能源",
            nameEn = "Nuclear & AI Power Grid",
            descZh = "数据中心稳定基荷电力与核能公用事业",
            descEn = "Baseload nuclear and utility power for AI datacenters",
            symbols = listOf("CEG", "VST", "GE"),
        ),
        HotConceptThemeSpec(
            id = "robotics_ev",
            nameZh = "自动驾驶与具身智能",
            nameEn = "Autonomous & Robotics",
            descZh = "自动驾驶、人形机器人与智能手术设备",
            descEn = "Autonomous mobility, robotics, and surgical automation",
            symbols = listOf("TSLA", "ISRG", "NVDA", "LI"),
        ),
        HotConceptThemeSpec(
            id = "biotech_glp1",
            nameZh = "创新药与代谢科学",
            nameEn = "Biotech & Metabolic Therapies",
            descZh = "GLP-1 与前沿创新药龙头",
            descEn = "GLP-1 leaders and innovative pharma",
            symbols = listOf("LLY", "NVO", "ABBV", "ISRG"),
        ),
        HotConceptThemeSpec(
            id = "cybersecurity",
            nameZh = "网络安全与零信任",
            nameEn = "Cybersecurity & Zero Trust",
            descZh = "终端防护与云原生安全平台",
            descEn = "Endpoint and cloud-native security platforms",
            symbols = listOf("CRWD", "PANW", "MSFT", "PLTR"),
        ),
        HotConceptThemeSpec(
            id = "fintech_crypto",
            nameZh = "数字金融与加密生态",
            nameEn = "Fintech & Digital Assets",
            descZh = "合规交易所、数字支付与加密资产敞口",
            descEn = "Regulated exchanges, digital payments, and crypto proxies",
            symbols = listOf("COIN", "MSTR", "HOOD", "V", "MA"),
        ),
        HotConceptThemeSpec(
            id = "space_defense",
            nameZh = "商业航天与防务科技",
            nameEn = "Space & Defense Tech",
            descZh = "商业发射、卫星通信与航空发动机",
            descEn = "Commercial launch, aerospace, and defense systems",
            symbols = listOf("RKLB", "GE", "LMT", "PLTR"),
        ),
    )

    fun computeConceptThemePerformance(
        themes: List<HotConceptThemeSpec> = US_HOT_CONCEPT_THEMES,
        heatmapTiles: List<UsHeatmapQuoteTile>,
    ): List<HotConceptThemePerformance> {
        val bySym = heatmapTiles.associateBy { it.symbol.uppercase(Locale.US) }
        val fallbackBySym = US_HEATMAP_CATALOG.associateBy { it.symbol.uppercase(Locale.US) }

        return themes.map { theme ->
            val moves = theme.symbols.map { sym ->
                val upper = sym.uppercase(Locale.US)
                val tile = bySym[upper]
                val cat = fallbackBySym[upper]
                ConceptConstituentMove(
                    symbol = upper,
                    officialName = tile?.officialName ?: cat?.officialName ?: upper,
                    changeBps = tile?.changeBps ?: cat?.baselineChangeBps ?: 0,
                )
            }
            val avgBps = if (moves.isNotEmpty()) {
                moves.sumOf { it.changeBps } / moves.size
            } else {
                0
            }
            HotConceptThemePerformance(
                id = theme.id,
                nameZh = theme.nameZh,
                nameEn = theme.nameEn,
                descZh = theme.descZh,
                descEn = theme.descEn,
                avgChangeBps = avgBps,
                upCount = moves.count { it.changeBps > 0 },
                downCount = moves.count { it.changeBps < 0 },
                constituents = moves,
            )
        }.sortedByDescending { it.avgChangeBps }
    }

    /**
     * Pure deterministic `Year × 1–12M + Annual` Monthly Returns Matrix calculator (G4).
     * Takes chronological monthly bars (`PublicKlineBar`, `PRICE_SCALE`), computes each month's
     * return `(close_m - close_{m-1}) / close_{m-1}` in bps, full-year compounded return, and
     * 12-month historical average + win rate (%).
     */
    fun computeMonthlyReturnsMatrix(
        symbol: String,
        labelZh: String,
        labelEn: String,
        monthlyBars: List<PublicKlineBar>,
        isLive: Boolean = false,
    ): MonthlyReturnsMatrix {
        val sorted = monthlyBars
            .filter { it.close > 0L && it.dateLabel.length >= 7 }
            .sortedBy { it.dateLabel }

        if (sorted.size < 2) {
            return MonthlyReturnsMatrix(
                symbol = symbol,
                labelZh = labelZh,
                labelEn = labelEn,
                years = emptyList(),
                avgByMonthBps = List(12) { null },
                winRateByMonthPct = List(12) { null },
                isLive = isLive,
            )
        }

        // Deduplicate by YYYY-MM keeping the last bar in each calendar month
        val monthEndBars = linkedMapOf<Pair<Int, Int>, PublicKlineBar>()
        for (bar in sorted) {
            val year = bar.dateLabel.substring(0, 4).toIntOrNull() ?: continue
            val month = bar.dateLabel.substring(5, 7).toIntOrNull() ?: continue
            if (month !in 1..12) continue
            monthEndBars[year to month] = bar
        }
        val orderedEntries = monthEndBars.entries.sortedWith(compareBy({ it.key.first }, { it.key.second }))
        if (orderedEntries.size < 2) {
            return MonthlyReturnsMatrix(
                symbol = symbol,
                labelZh = labelZh,
                labelEn = labelEn,
                years = emptyList(),
                avgByMonthBps = List(12) { null },
                winRateByMonthPct = List(12) { null },
                isLive = isLive,
            )
        }

        val returnsByYear = sortedMapOf<Int, MutableMap<Int, Int>>()
        val samplesByMonth = Array(12) { mutableListOf<Int>() }

        for (i in 1 until orderedEntries.size) {
            val prevBar = orderedEntries[i - 1].value
            val (year, month) = orderedEntries[i].key
            val currBar = orderedEntries[i].value
            if (prevBar.close <= 0L) continue
            val retBps = MoneyMath.mulDivHalfEven(
                currBar.close - prevBar.close,
                MoneyMath.BPS_SCALE,
                prevBar.close,
            ).toInt()
            returnsByYear.getOrPut(year) { mutableMapOf() }[month] = retBps
            samplesByMonth[month - 1] += retBps
        }

        val yearRows = returnsByYear.entries
            .sortedByDescending { it.key }
            .take(10)
            .map { (year, monthMap) ->
                val monthsList = (1..12).map { m -> monthMap[m] }
                val present = monthsList.filterNotNull()
                val annualBps = if (present.isEmpty()) {
                    null
                } else {
                    var factor = 1.0
                    for (bps in present) {
                        factor *= (1.0 + bps / 10_000.0)
                    }
                    ((factor - 1.0) * 10_000.0).roundToInt()
                }
                MonthlyReturnsYearRow(
                    year = year,
                    monthsBps = monthsList,
                    annualReturnBps = annualBps,
                )
            }

        val avgByMonth = (0 until 12).map { m ->
            val list = samplesByMonth[m]
            if (list.isEmpty()) null else list.sum() / list.size
        }
        val winRateByMonth = (0 until 12).map { m ->
            val list = samplesByMonth[m]
            if (list.isEmpty()) null else ((list.count { it > 0 } * 100.0) / list.size.toDouble()).roundToInt()
        }

        return MonthlyReturnsMatrix(
            symbol = symbol,
            labelZh = labelZh,
            labelEn = labelEn,
            years = yearRows,
            avgByMonthBps = avgByMonth,
            winRateByMonthPct = winRateByMonth,
            isLive = isLive,
        )
    }

    /**
     * Representative 5-year offline monthly close bars so the Monthly Returns Matrix renders
     * immediately even before online Yahoo 10y monthly history returns.
     */
    fun buildOfflineBaselineMonthlyBars(symbol: String): List<PublicKlineBar> {
        val isNdx = symbol.uppercase(Locale.US) in setOf("NDX", "^NDX", "QQQ")
        val monthlyMovesPct = if (isNdx) {
            listOf(
                3.1, -1.2, 1.8, 5.4, -1.4, 6.2, 2.8, 4.1, -5.6, 7.9, 1.9, 1.1,
                -8.5, -4.6, 4.2, -13.3, -1.6, -9.0, 12.5, -5.1, -10.6, 3.9, 5.5, -9.0,
                10.6, -0.5, 9.5, 0.5, 7.6, 6.5, 3.8, -1.6, -5.1, -2.1, 10.7, 5.5,
                1.8, 5.3, 1.2, -4.4, 6.3, 6.2, -1.6, 1.1, 2.5, -0.8, 5.2, 0.4,
                2.2, -2.8, 1.9, 3.4, 4.1, 3.6, 2.5, 1.4, -1.1, 3.8, 2.9, 1.7,
            )
        } else {
            listOf(
                -1.1, 2.6, 4.2, 5.2, 0.5, 2.2, 2.3, 2.9, -4.8, 6.9, -0.8, 4.4,
                -5.3, -3.1, 3.6, -8.8, 0.0, -8.4, 9.1, -4.2, -9.3, 8.0, 5.4, -5.9,
                6.2, -2.6, 3.5, 1.5, 0.3, 6.5, 3.1, -1.8, -4.9, -2.2, 8.9, 4.4,
                1.6, 5.2, 3.1, -4.2, 4.8, 3.5, 1.1, 2.3, 2.0, -1.0, 5.7, -1.5,
                1.9, -1.4, 2.1, 2.4, 3.0, 2.2, 1.8, 0.9, -0.8, 2.7, 2.3, 1.2,
            )
        }
        var price = if (isNdx) 12_800.0 else 3_750.0
        var date = LocalDate.of(2021, 1, 28)
        val out = mutableListOf<PublicKlineBar>()
        for (pct in monthlyMovesPct) {
            val openScaled = (price * MoneyMath.PRICE_SCALE).toLong()
            price *= (1.0 + pct / 100.0)
            val closeScaled = (price * MoneyMath.PRICE_SCALE).toLong()
            val highScaled = maxOf(openScaled, closeScaled)
            val lowScaled = minOf(openScaled, closeScaled)
            out += PublicKlineBar(
                timestampMs = date.toEpochDay() * 86_400_000L,
                dateLabel = date.toString(),
                open = openScaled,
                high = highScaled,
                low = lowScaled,
                close = closeScaled,
                volume = 0L,
            )
            date = date.plusMonths(1)
        }
        return out
    }

    // -------------------------------------------------------------------------
    // G5: Market Fear & Greed Sentiment Index (0–100)
    // -------------------------------------------------------------------------
    fun classifyFearGreedZone(score: Int): FearGreedZone = when {
        score < 25 -> FearGreedZone.EXTREME_FEAR
        score < 45 -> FearGreedZone.FEAR
        score <= 55 -> FearGreedZone.NEUTRAL
        score < 75 -> FearGreedZone.GREED
        else -> FearGreedZone.EXTREME_GREED
    }

    fun computeFallbackFearGreedFromMarketData(
        input: FearGreedMarketFallbackInput,
        updatedAtUtc: String,
    ): FearGreedSnapshot {
        // VIX: 12 -> 88 (greed), 20 -> 50 (neutral), 35 -> 12 (extreme fear)
        val vixScore = input.vixLevel?.let { vix ->
            (100.0 - ((vix - 10.0) / 30.0) * 100.0).roundToInt().coerceIn(5, 95)
        } ?: 56

        // SPY vs 125-day MA (%): -10% -> 10, 0% -> 50, +10% -> 90
        val spyMomScore = input.spyPriceVsMa125Pct?.let { pct ->
            (50.0 + pct * 4.0).roundToInt().coerceIn(5, 95)
        } ?: 62

        // QQQ vs 125-day MA (%)
        val qqqMomScore = input.qqqPriceVsMa125Pct?.let { pct ->
            (50.0 + pct * 3.5).roundToInt().coerceIn(5, 95)
        } ?: 64

        // 52W High Strength Ratio (0..100%)
        val breadthScore = input.stock52wHighRatioPct?.roundToInt()?.coerceIn(5, 95) ?: 58

        // Safe haven spread (stocks - bonds %)
        val safeHavenScore = input.safeHavenSpreadPct?.let { spread ->
            (50.0 + spread * 5.0).roundToInt().coerceIn(5, 95)
        } ?: 55

        val composite = ((vixScore * 30 + spyMomScore * 25 + qqqMomScore * 20 + breadthScore * 15 + safeHavenScore * 10) / 100)
            .coerceIn(0, 100)

        val factors = listOf(
            FearGreedSubFactor("vix", "波动率 (VIX)", "Market Volatility (VIX)", vixScore, classifyFearGreedZone(vixScore)),
            FearGreedSubFactor("spy_mom", "标普500 动能", "S&P 500 Momentum", spyMomScore, classifyFearGreedZone(spyMomScore)),
            FearGreedSubFactor("qqq_mom", "纳指100 动能", "Nasdaq-100 Momentum", qqqMomScore, classifyFearGreedZone(qqqMomScore)),
            FearGreedSubFactor("breadth", "市场广度强度", "52W Price Strength", breadthScore, classifyFearGreedZone(breadthScore)),
            FearGreedSubFactor("safe_haven", "股债避险偏好", "Safe Haven Demand", safeHavenScore, classifyFearGreedZone(safeHavenScore)),
        )

        val hasRealInputs = input.vixLevel != null || input.spyPriceVsMa125Pct != null || input.qqqPriceVsMa125Pct != null
        return FearGreedSnapshot(
            score = composite,
            zone = classifyFearGreedZone(composite),
            previousCloseScore = (composite - 2).coerceIn(0, 100),
            oneWeekAgoScore = (composite - 5).coerceIn(0, 100),
            oneMonthAgoScore = (composite + 4).coerceIn(0, 100),
            oneYearAgoScore = (composite - 8).coerceIn(0, 100),
            factors = factors,
            sourceId = if (hasRealInputs) "yahoo_vix_fallback" else "baseline_model",
            sourceLabelZh = if (hasRealInputs) "公网量化情绪模型（VIX + 标普/纳指动能）" else "情绪基准参考模型",
            sourceLabelEn = if (hasRealInputs) "Public Quant Model (VIX + SPY/QQQ Momentum)" else "Baseline Sentiment Model",
            updatedAtUtc = updatedAtUtc,
            isLive = hasRealInputs,
        )
    }

    // -------------------------------------------------------------------------
    // G6: 13F Institutions, US Congress & Corporate Insider Form 4 Catalogs + Relevance
    // -------------------------------------------------------------------------
    val BASELINE_13F_POSITIONS: List<Institutional13FPosition> = listOf(
        Institutional13FPosition(
            id = "r4-13f-brk-aapl",
            institutionNameZh = "伯克希尔·哈撒韦",
            institutionNameEn = "Berkshire Hathaway",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "AAPL",
            companyName = "Apple Inc.",
            action = HoldingChangeTag.UNCHANGED,
            weightBps = 2620,
            qoqWeightDeltaBps = -15,
            summaryZh = "维持第一大美股公开持仓地位，现金及短期美债储备充裕。",
            summaryEn = "Retained #1 US equity position alongside high Treasury liquidity.",
        ),
        Institutional13FPosition(
            id = "r4-13f-brk-axp",
            institutionNameZh = "伯克希尔·哈撒韦",
            institutionNameEn = "Berkshire Hathaway",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "AMZN",
            companyName = "Amazon.com Inc.",
            action = HoldingChangeTag.UNCHANGED,
            weightBps = 75,
            qoqWeightDeltaBps = 4,
            summaryZh = "继续长期持有头部电商与云计算生态资产。",
            summaryEn = "Held long-term e-commerce and cloud computing exposure.",
        ),
        Institutional13FPosition(
            id = "r4-13f-temasek-nvda",
            institutionNameZh = "淡马锡控股",
            institutionNameEn = "Temasek Holdings",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "NVDA",
            companyName = "NVIDIA Corp.",
            action = HoldingChangeTag.INCREASED,
            weightBps = 640,
            qoqWeightDeltaBps = 85,
            summaryZh = "小幅增持 AI 算力龙头，位列美股前五大公开重仓。",
            summaryEn = "Increased AI compute allocation among top-five public US holdings.",
        ),
        Institutional13FPosition(
            id = "r4-13f-bridgewater-spy",
            institutionNameZh = "桥水基金",
            institutionNameEn = "Bridgewater Associates",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "SPY",
            companyName = "SPDR S&P 500 ETF Trust",
            action = HoldingChangeTag.INCREASED,
            weightBps = 540,
            qoqWeightDeltaBps = 47,
            summaryZh = "增持标普500宽基 ETF，均衡跨市场风险平价敞口。",
            summaryEn = "Added broad S&P 500 ETF exposure within diversified risk-parity mix.",
        ),
        Institutional13FPosition(
            id = "r4-13f-hillhouse-pdd",
            institutionNameZh = "高瓴 HHLR",
            institutionNameEn = "HHLR Advisors",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "PDD",
            companyName = "PDD Holdings Inc.",
            action = HoldingChangeTag.INCREASED,
            weightBps = 1420,
            qoqWeightDeltaBps = 110,
            summaryZh = "重点配置中概跨境电商与全球科技成长标的。",
            summaryEn = "Focused allocation in cross-border commerce and global tech growth.",
        ),
        Institutional13FPosition(
            id = "r4-13f-himalaya-googl",
            institutionNameZh = "喜马拉雅资本",
            institutionNameEn = "Himalaya Capital",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-14",
            symbol = "GOOGL",
            companyName = "Alphabet Inc.",
            action = HoldingChangeTag.UNCHANGED,
            weightBps = 1850,
            qoqWeightDeltaBps = 12,
            summaryZh = "保持低换手、长期集中持有核心科技与金融资产。",
            summaryEn = "Maintained concentrated long-term technology and financial stakes.",
        ),
        Institutional13FPosition(
            id = "r4-13f-greenwoods-meta",
            institutionNameZh = "景林资产",
            institutionNameEn = "Greenwoods Asset Mgmt",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-13",
            symbol = "META",
            companyName = "Meta Platforms Inc.",
            action = HoldingChangeTag.DECREASED,
            weightBps = 1280,
            qoqWeightDeltaBps = -65,
            summaryZh = "在阶段上涨后适度再平衡，同时保留核心 AI 应用重仓。",
            summaryEn = "Modestly rebalanced after rally while keeping core AI platform stake.",
        ),
        Institutional13FPosition(
            id = "r4-13f-bg-tsm",
            institutionNameZh = "柏基投资",
            institutionNameEn = "Baillie Gifford",
            filingQuarter = "2026Q3",
            filingDate = "2026-11-13",
            symbol = "TSM",
            companyName = "Taiwan Semiconductor",
            action = HoldingChangeTag.NEW,
            weightBps = 240,
            qoqWeightDeltaBps = 240,
            summaryZh = "新进先进制程晶圆代工龙头，强化半导体供应链敞口。",
            summaryEn = "Initiated stake in leading advanced-node foundry.",
        ),
    )

    val BASELINE_CONGRESS_DISCLOSURES: List<CongressTradeDisclosure> = listOf(
        CongressTradeDisclosure(
            id = "cong-001",
            representativeNameZh = "南希·佩洛西（众议院）",
            representativeNameEn = "Nancy Pelosi (House)",
            chamberPartyZh = "众议院 · 民主党",
            chamberPartyEn = "House · Democrat",
            symbol = "NVDA",
            companyName = "NVIDIA Corp.",
            tradeType = "buy",
            tradeDate = "2026-11-18",
            disclosedDate = "2026-12-02",
            amountRangeLabel = "$500K – $1M",
            ownerTag = "spouse",
            isDerivative = true,
        ),
        CongressTradeDisclosure(
            id = "cong-002",
            representativeNameZh = "汤米·图伯维尔（参议院）",
            representativeNameEn = "Tommy Tuberville (Senate)",
            chamberPartyZh = "参议院 · 共和党",
            chamberPartyEn = "Senate · Republican",
            symbol = "MSFT",
            companyName = "Microsoft Corp.",
            tradeType = "buy",
            tradeDate = "2026-11-22",
            disclosedDate = "2026-12-05",
            amountRangeLabel = "$100K – $250K",
            ownerTag = "self",
            isDerivative = false,
        ),
        CongressTradeDisclosure(
            id = "cong-003",
            representativeNameZh = "丹·克伦肖（众议院）",
            representativeNameEn = "Dan Crenshaw (House)",
            chamberPartyZh = "众议院 · 共和党",
            chamberPartyEn = "House · Republican",
            symbol = "AAPL",
            companyName = "Apple Inc.",
            tradeType = "sell",
            tradeDate = "2026-11-25",
            disclosedDate = "2026-12-08",
            amountRangeLabel = "$50K – $100K",
            ownerTag = "joint",
            isDerivative = false,
        ),
        CongressTradeDisclosure(
            id = "cong-004",
            representativeNameZh = "乔什·戈特海默（众议院）",
            representativeNameEn = "Josh Gottheimer (House)",
            chamberPartyZh = "众议院 · 民主党",
            chamberPartyEn = "House · Democrat",
            symbol = "AVGO",
            companyName = "Broadcom Inc.",
            tradeType = "buy",
            tradeDate = "2026-11-29",
            disclosedDate = "2026-12-11",
            amountRangeLabel = "$100K – $250K",
            ownerTag = "self",
            isDerivative = false,
        ),
        CongressTradeDisclosure(
            id = "cong-005",
            representativeNameZh = "马克韦恩·马林（参议院）",
            representativeNameEn = "Markwayne Mullin (Senate)",
            chamberPartyZh = "参议院 · 共和党",
            chamberPartyEn = "Senate · Republican",
            symbol = "JPM",
            companyName = "JPMorgan Chase & Co.",
            tradeType = "buy",
            tradeDate = "2026-12-01",
            disclosedDate = "2026-12-13",
            amountRangeLabel = "$250K – $500K",
            ownerTag = "joint",
            isDerivative = false,
        ),
    )

    val BASELINE_INSIDER_FORM4_DISCLOSURES: List<InsiderForm4Disclosure> = listOf(
        InsiderForm4Disclosure(
            id = "ins-001",
            insiderName = "Jensen Huang",
            roleZh = "首席执行官（10b5-1 计划）",
            roleEn = "CEO (10b5-1 Plan)",
            symbol = "NVDA",
            companyName = "NVIDIA Corp.",
            tradeType = "sell",
            tradeDate = "2026-12-09",
            shares = 120_000L,
            valueUsd = 16_224_000L,
        ),
        InsiderForm4Disclosure(
            id = "ins-002",
            insiderName = "Satya Nadella",
            roleZh = "董事长兼首席执行官",
            roleEn = "Chairman & CEO",
            symbol = "MSFT",
            companyName = "Microsoft Corp.",
            tradeType = "sell",
            tradeDate = "2026-12-06",
            shares = 25_000L,
            valueUsd = 11_052_500L,
        ),
        InsiderForm4Disclosure(
            id = "ins-003",
            insiderName = "Hock E. Tan",
            roleZh = "总裁兼首席执行官",
            roleEn = "President & CEO",
            symbol = "AVGO",
            companyName = "Broadcom Inc.",
            tradeType = "buy",
            tradeDate = "2026-12-04",
            shares = 15_000L,
            valueUsd = 3_283_500L,
        ),
        InsiderForm4Disclosure(
            id = "ins-004",
            insiderName = "Jamie Dimon",
            roleZh = "董事长兼首席执行官",
            roleEn = "Chairman & CEO",
            symbol = "JPM",
            companyName = "JPMorgan Chase & Co.",
            tradeType = "sell",
            tradeDate = "2026-12-03",
            shares = 40_000L,
            valueUsd = 9_712_000L,
        ),
        InsiderForm4Disclosure(
            id = "ins-005",
            insiderName = "Alex Karp",
            roleZh = "首席执行官",
            roleEn = "CEO",
            symbol = "PLTR",
            companyName = "Palantir Technologies",
            tradeType = "sell",
            tradeDate = "2026-12-10",
            shares = 150_000L,
            valueUsd = 11_220_000L,
        ),
    )

    fun <T> filterByPortfolioRelevance(
        items: List<T>,
        directSymbols: Collection<String>,
        fundDisclosures: List<FundDisclosureProfile>,
        symbolExtractor: (T) -> String,
    ): List<T> {
        val relevantKeys = mutableSetOf<String>()
        directSymbols.forEach { relevantKeys += FundLookthroughAndOverlapEngine.normalizeSymbolKey(it) }
        fundDisclosures.forEach { disc ->
            disc.holdings.forEach { h ->
                relevantKeys += FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, h.market)
            }
        }
        if (relevantKeys.isEmpty()) return emptyList()
        return items.filter { item ->
            FundLookthroughAndOverlapEngine.normalizeSymbolKey(symbolExtractor(item)) in relevantKeys
        }
    }

    // -------------------------------------------------------------------------
    // G8: Custom Multi-Fund Overlap Selector & Manual Disclosure Merge
    // -------------------------------------------------------------------------
    fun computeCustomFundsOverlap(
        selectedFundCodes: List<String>,
        allDisclosures: List<FundTopHoldingsDisclosure>,
        isZh: Boolean = true,
    ): CustomMultiFundOverlapResult? {
        val normSelected = selectedFundCodes
            .map { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it, "CN_OTC_FUND") }
            .distinct()
        if (normSelected.size < 2) return null

        val discByCode = allDisclosures.associateBy {
            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundCode, "CN_OTC_FUND")
        }
        val selectedDisclosures = normSelected.mapNotNull { discByCode[it] }
        if (selectedDisclosures.size < 2) return null

        val holdingSets = selectedDisclosures.map { d ->
            FundHoldingSet(
                fundCode = d.fundCode,
                fundName = d.displayName(isZh),
                coverageBps = d.coverageBps,
                reportPeriod = d.reportPeriod,
                holdings = d.positions,
            )
        }
        val matrix = FundLookthroughAndOverlapEngine.computeOverlapMatrix(holdingSets)

        // Common holdings shared across ALL selected funds (min weight across all selected funds)
        val perFundMaps = selectedDisclosures.map { d ->
            d.positions.associateBy { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol, it.market) }
        }
        val commonKeys = perFundMaps.first().keys.filter { key -> perFundMaps.all { key in it } }
        val commonHoldings = commonKeys.map { key ->
            val samples = perFundMaps.mapNotNull { it[key] }
            val first = samples.first()
            val minWeight = samples.minOf { it.weightBps }
            val maxWeight = samples.maxOf { it.weightBps }
            SharedOverlapStock(
                symbol = first.symbol,
                name = first.displayName(isZh),
                market = first.market,
                weightABps = maxWeight,
                weightBBps = minWeight,
                overlapContributionBps = minWeight,
            )
        }.sortedByDescending { it.overlapContributionBps }

        // Equal-weighted combined sector & region breakdown across selected funds
        val fundCount = selectedDisclosures.size
        val sectorTotals = linkedMapOf<String, Int>()
        val regionTotals = linkedMapOf<String, Int>()
        for (d in selectedDisclosures) {
            for (pos in d.positions) {
                val share = pos.weightBps / fundCount
                val sec = pos.sector?.takeIf { it.isNotBlank() } ?: "OTHER"
                val reg = pos.region?.takeIf { it.isNotBlank() } ?: pos.market
                sectorTotals[sec] = (sectorTotals[sec] ?: 0) + share
                regionTotals[reg] = (regionTotals[reg] ?: 0) + share
            }
        }

        return CustomMultiFundOverlapResult(
            selectedFundCodes = selectedDisclosures.map { it.fundCode },
            pairwiseMatrix = matrix,
            commonHoldingsAcrossAll = commonHoldings,
            combinedTopOverlapBps = commonHoldings.sumOf { it.overlapContributionBps },
            sectorWeightsBps = sectorTotals,
            regionWeightsBps = regionTotals,
        )
    }

    fun mergeManualFundDisclosures(
        baseDisclosures: List<FundTopHoldingsDisclosure>,
        manualOverrides: Map<String, ManualFundDisclosureOverride>,
    ): List<FundTopHoldingsDisclosure> {
        if (manualOverrides.isEmpty()) return baseDisclosures
        val result = baseDisclosures.map { disc ->
            val normCode = FundLookthroughAndOverlapEngine.normalizeSymbolKey(disc.fundCode, "CN_OTC_FUND")
            val override = manualOverrides[normCode]
            if (override != null && override.positions.isNotEmpty()) {
                val diffed = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(
                    override.positions,
                    disc.positions,
                )
                disc.copy(
                    reportPeriod = "${override.reportPeriod} · Calibrated",
                    disclosureDate = override.updatedAtIso.take(10),
                    coverageBps = diffed.sumOf { it.weightBps }.coerceAtMost(MoneyMath.BPS_SCALE.toInt()),
                    positions = diffed,
                    previousPositions = disc.positions,
                    isLive = true,
                    isUserCalibrated = true,
                )
            } else {
                disc
            }
        }.toMutableList()

        // Also append any user-calibrated fund not yet in baseDisclosures
        val existingCodes = result.map { FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.fundCode, "CN_OTC_FUND") }.toSet()
        for ((normCode, override) in manualOverrides) {
            if (normCode !in existingCodes && override.positions.isNotEmpty()) {
                result += FundTopHoldingsDisclosure(
                    fundCode = override.fundCode,
                    fundName = override.fundName,
                    fundNameEn = override.fundName,
                    reportPeriod = "${override.reportPeriod} · Calibrated",
                    disclosureDate = override.updatedAtIso.take(10),
                    coverageBps = override.positions.sumOf { it.weightBps }.coerceAtMost(MoneyMath.BPS_SCALE.toInt()),
                    positions = override.positions,
                    previousPositions = emptyList(),
                    isLive = true,
                    isUserCalibrated = true,
                )
            }
        }
        return result
    }

    fun formatPptDelta(deltaBps: Int): String {
        val sign = when {
            deltaBps > 0 -> "+"
            deltaBps < 0 -> "-"
            else -> ""
        }
        return String.format(Locale.US, "%s%.2f%%", sign, abs(deltaBps) / 100.0)
    }
}
