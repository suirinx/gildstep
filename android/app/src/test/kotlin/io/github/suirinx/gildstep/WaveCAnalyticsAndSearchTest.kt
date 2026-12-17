package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.domain.analytics.DcaBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.DirectHoldingInput
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.EstimateDeviationRecord
import io.github.suirinx.gildstep.domain.analytics.EstimateSession
import io.github.suirinx.gildstep.domain.analytics.EstimateVsOfficialTracker
import io.github.suirinx.gildstep.domain.analytics.FundDisclosureProfile
import io.github.suirinx.gildstep.domain.analytics.FundHoldingSet
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.HistoricalPricePoint
import io.github.suirinx.gildstep.domain.analytics.HoldingChangeTag
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEventKind
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.analytics.QdiiEstimateInput
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimate
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimator
import io.github.suirinx.gildstep.domain.analytics.WeightedHoldingQuoteInput
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * Comprehensive Wave C verification suite covering:
 * 1. [QdiiReferenceEstimator] & [EstimateVsOfficialTracker] (strict non-official NAV isolation + FX compounding + deviation stats)
 * 2. [FundLookthroughAndOverlapEngine] (Top-10 QoQ diff, recursive multi-level look-through with ZERO double-counting, overlap matrix, sector/region breakdown)
 * 3. [DcaBacktestEngine] (pure fixed-scale BigInteger math, cross-currency FX, XIRR via ReturnsCalculator, TWR max drawdown, deterministic offline sample series)
 * 4. [MarketHubAnalytics] (52w peak drawdown, 5-market exchange hours/holidays, "与我相关" portfolio+fund calendar matcher, heatmaps, curated 13F/disclosures)
 * 5. [SymbolSearchService] (sub-50ms local/pinyin/initials/BSE-920 search, "按方向找基金", "按公司找基金", MockWebServer online search merge, strict `allowOnline=false` zero-network guarantee)
 * 6. [QdiiQuotaAndDisclosureFetcher] (offline curated fallbacks + MockWebServer live parsing for QDII quotas, Fund F10 Top-10 holdings, and all 11 global indices)
 */
class WaveCAnalyticsAndSearchTest {

    private lateinit var server: MockWebServer
    private val loopOpts = PolicyValidationOptions(allowLoopbackForTest = true)

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
    }

    // -------------------------------------------------------------------------
    // 1. QdiiReferenceEstimator & EstimateVsOfficialTracker
    // -------------------------------------------------------------------------

    @Test
    fun `QdiiReferenceEstimator combines weighted holdings, proxy fill, and FX while strictly isolating from official NAV`() {
        // Holdings cover 60% (6000 bps): NVDA 40% (+300 bps), AAPL 20% (+150 bps)
        // Uncovered 40% (4000 bps) filled with NDX proxy (+100 bps):
        // Equity change = (4000*300 + 2000*150 + 4000*100) / 10000 = (1_200_000 + 300_000 + 400_000) / 10000 = 190 bps
        // FX USD/CNY change = +50 bps
        // Compounded change = 190 + 50 + (190 * 50) / 10000 = 240 + 1 = 241 bps (+2.41%)
        // prevOfficialNav = 2.000000 (2_000_000) -> estimatedNav = 2.000000 * 10241 / 10000 = 2.048200
        val input = QdiiEstimateInput(
            fundCode = "016532",
            fundName = "嘉实纳斯达克100ETF联接(QDII)A",
            prevOfficialNavScaled = 2_000_000L,
            disclosedHoldings = listOf(
                WeightedHoldingQuoteInput("NVDA", "NVIDIA", weightBps = 4_000, intradayChangeBps = 300),
                WeightedHoldingQuoteInput("AAPL", "Apple", weightBps = 2_000, intradayChangeBps = 150),
                WeightedHoldingQuoteInput("MSFT", "Microsoft", weightBps = 1_000, intradayChangeBps = null),
            ),
            proxyChangeBps = 100,
            equityExposureBps = 10_000,
            disclosureDate = "2026-09-30",
            underlyingMarket = "US",
            fxPair = "USD/CNY",
            fxChangeBps = 50,
            holdingQuantityScaled = 1_000L * MoneyMath.QTY_SCALE, // 1,000 shares
            holdingCostBasisMinor = 1_800_00L, // cost ¥1,800.00
            currency = "CNY",
            ytdBaseNavScaled = 1_600_000L, // 1.600000
        )

        // US Wednesday 11:00 ET = 16:00 UTC -> INTRADAY
        val usIntradayUtc = ZonedDateTime.of(2026, 12, 16, 11, 0, 0, 0, ZoneId.of("America/New_York")).toInstant()
        val est = QdiiReferenceEstimator.estimate(input, nowUtc = usIntradayUtc)

        assertFalse("QDII estimate MUST NEVER be flagged as official NAV", est.isOfficialNav)
        assertEquals("reference_estimate", est.quoteKind)
        assertEquals(EstimateSession.INTRADAY, est.session)
        assertEquals(6_000, est.coverageBps)
        assertEquals(241, est.estimatedChangeBps)
        assertEquals(2_048_200L, est.estimatedNavScaled)
        // Holding PnL = 1000 * (2.0482 - 2.0000) = ¥48.20 = 4820 minor
        assertEquals(4_820L, est.estimatedHoldingPnlMinor)
        // Est value = ¥2,048.20 vs cost ¥1,800.00 -> profit ¥248.20 / 1800 = 1378.89 -> 1379 bps
        assertEquals(1379, est.holdingReturnBps)
        // YTD = (2.0482 - 1.6000) / 1.6000 = 0.4482 / 1.6 = 28.0125% -> 2801 bps
        assertEquals(2801, est.ytdReturnBps)
        assertEquals("USD/CNY", est.fxPair)
        assertEquals(50, est.fxChangeBps)
        assertTrue(est.disclaimerZh.contains("非官方净值"))
        assertTrue(est.disclaimerEn.contains("not official NAV"))

        // Structural isolation invariant: constructing QdiiReferenceEstimate with isOfficialNav = true MUST throw!
        try {
            est.copy(isOfficialNav = true)
            fail("QdiiReferenceEstimate must reject isOfficialNav = true")
        } catch (_: IllegalArgumentException) {
            // expected
        }
    }

    @Test
    fun `QdiiReferenceEstimator pure proxy fallback and EstimateVsOfficialTracker stats`() {
        // Pure proxy fallback when no disclosed holdings have live quotes
        val proxyOnly = QdiiReferenceEstimator.estimate(
            QdiiEstimateInput(
                fundCode = "050025",
                fundName = "博时标普500ETF联接(QDII)A",
                prevOfficialNavScaled = 1_500_000L,
                disclosedHoldings = emptyList(),
                proxyChangeBps = -120,
                equityExposureBps = 9_500, // 95% equity position -> -120 * 0.95 = -114 bps
                disclosureDate = "2026-09-30",
                underlyingMarket = "US",
            ),
            nowUtc = ZonedDateTime.of(2026, 12, 16, 17, 30, 0, 0, ZoneId.of("America/New_York")).toInstant(),
        )
        assertFalse(proxyOnly.isOfficialNav)
        assertEquals(EstimateSession.AFTER_HOURS, proxyOnly.session)
        assertEquals(0, proxyOnly.coverageBps)
        assertEquals(-114, proxyOnly.estimatedChangeBps)

        // Deviation tracker stats:
        // errors: +20, -40, +80, +20 -> |errors| = 20, 40, 80, 20 -> sum = 160 -> MAE = 40 bps
        // signed sum = +80 -> bias = +20 bps
        // within 50 bps: 3 of 4 -> 75% (7500 bps)
        val records = listOf(
            EstimateDeviationRecord.of("2026-12-10", "016532", estimatedChangeBps = 120, officialChangeBps = 100),
            EstimateDeviationRecord.of("2026-12-11", "016532", estimatedChangeBps = -90, officialChangeBps = -50),
            EstimateDeviationRecord.of("2026-12-12", "016532", estimatedChangeBps = 230, officialChangeBps = 150),
            EstimateDeviationRecord.of("2026-12-15", "016532", estimatedChangeBps = 70, officialChangeBps = 50),
        )
        val stats = EstimateVsOfficialTracker.computeStats(records, recentLimit = 2)
        assertEquals(4, stats.sampleCount)
        assertEquals(40, stats.meanAbsoluteErrorBps)
        assertEquals(20, stats.biasBps)
        assertEquals(75, stats.within50BpsHitRatePercent)
        assertEquals(7_500, stats.within50BpsHitRateBps)
        assertEquals(80, stats.maxAbsoluteErrorBps)
        assertEquals(2, stats.recentRecords.size)
        assertEquals("2026-12-15", stats.recentRecords.first().date)
    }

    // -------------------------------------------------------------------------
    // 2. FundLookthroughAndOverlapEngine (QoQ Diff, Recursive Lookthrough, Overlap)
    // -------------------------------------------------------------------------

    @Test
    fun `computeQuarterlyHoldingsDiff classifies NEW, INCREASED, DECREASED, UNCHANGED, and EXITED accurately`() {
        val prev = listOf(
            DisclosedStockPosition("NVDA", "NVIDIA", "US", 800, sector = "SEMICONDUCTORS", region = "US"),
            DisclosedStockPosition("AAPL", "Apple", "US", 900, sector = "TECHNOLOGY", region = "US"),
            DisclosedStockPosition("MSFT", "Microsoft", "US", 850, sector = "TECHNOLOGY", region = "US"),
            DisclosedStockPosition("INTC", "Intel", "US", 200, sector = "SEMICONDUCTORS", region = "US"),
        )
        val curr = listOf(
            DisclosedStockPosition("NVDA", "NVIDIA", "US", 950, sector = "SEMICONDUCTORS", region = "US"),
            DisclosedStockPosition("AAPL", "Apple", "US", 900, sector = "TECHNOLOGY", region = "US"),
            DisclosedStockPosition("MSFT", "Microsoft", "US", 780, sector = "TECHNOLOGY", region = "US"),
            DisclosedStockPosition("NFLX", "Netflix", "US", 240, sector = "COMMUNICATION", region = "US"),
        )

        val diff = FundLookthroughAndOverlapEngine.computeQuarterlyHoldingsDiff(curr, prev)
        val bySymbol = diff.associateBy { it.symbol }

        assertEquals(HoldingChangeTag.INCREASED, bySymbol["NVDA"]!!.changeTag)
        assertEquals(150, bySymbol["NVDA"]!!.deltaBps)
        assertEquals(800, bySymbol["NVDA"]!!.prevWeightBps)

        assertEquals(HoldingChangeTag.UNCHANGED, bySymbol["AAPL"]!!.changeTag)
        assertEquals(0, bySymbol["AAPL"]!!.deltaBps)

        assertEquals(HoldingChangeTag.DECREASED, bySymbol["MSFT"]!!.changeTag)
        assertEquals(-70, bySymbol["MSFT"]!!.deltaBps)

        assertEquals(HoldingChangeTag.NEW, bySymbol["NFLX"]!!.changeTag)
        assertEquals(240, bySymbol["NFLX"]!!.deltaBps)
        assertEquals(0, bySymbol["NFLX"]!!.prevWeightBps)

        assertEquals(HoldingChangeTag.EXITED, bySymbol["INTC"]!!.changeTag)
        assertEquals(0, bySymbol["INTC"]!!.weightBps)
        assertEquals(-200, bySymbol["INTC"]!!.deltaBps)
        assertEquals(200, bySymbol["INTC"]!!.prevWeightBps)
    }

    @Test
    fun `computeRecursiveLookthrough expands Feeder to ETF to Stocks with ZERO portfolio net-worth double-counting`() {
        // User owns:
        // 1. Direct NVDA: ¥10,000.00 (1_000_000 minor)
        // 2. Feeder Fund 016532: ¥20,000.00 (2_000_000 minor) -> 95% ETF 513100 (¥19,000.00) + 5% residual (¥1,000.00)
        //    ETF 513100 -> 10% NVDA (¥1,900.00), 10% AAPL (¥1,900.00), 80% undisclosed residual (¥15,200.00)
        // Total Portfolio Net Worth = ¥30,000.00 (3_000_000 minor)
        val directHoldings = listOf(
            DirectHoldingInput("NVDA", "NVIDIA Corp.", "US", "equity_us", 1_000_000L, sector = "SEMICONDUCTORS", region = "US", liveChangeBps = 200),
            DirectHoldingInput("016532", "嘉实纳斯达克100ETF联接(QDII)A", "CN_OTC_FUND", "mutual_fund", 2_000_000L),
        )
        val disclosures = mapOf(
            "016532" to FundDisclosureProfile(
                fundSymbol = "016532",
                fundName = "嘉实纳斯达克100ETF联接(QDII)A",
                reportPeriod = "2026Q3",
                coverageBps = 9_500,
                holdings = listOf(
                    DisclosedStockPosition("513100", "国泰纳斯达克100ETF", "CN_ETF", 9_500),
                ),
            ),
            "513100" to FundDisclosureProfile(
                fundSymbol = "513100",
                fundName = "国泰纳斯达克100ETF",
                reportPeriod = "2026Q3",
                coverageBps = 2_000,
                holdings = listOf(
                    DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 1_000, sector = "SEMICONDUCTORS", region = "US", liveChangeBps = 200),
                    DisclosedStockPosition("AAPL", "Apple Inc.", "US", 1_000, sector = "TECHNOLOGY", region = "US", liveChangeBps = 80),
                ),
            ),
        )

        val result = FundLookthroughAndOverlapEngine.computeRecursiveLookthrough(directHoldings, disclosures, maxDepth = 3)

        assertEquals(3_000_000L, result.totalPortfolioValueBaseMinor)
        assertEquals(1_380_000L, result.totalLookthroughValueBaseMinor)
        assertEquals(1_620_000L, result.undisclosedFundResidualBaseMinor)
        // Conservation invariant: lookthrough + residual == total portfolio value (ZERO double-counting!)
        assertEquals(
            result.totalPortfolioValueBaseMinor,
            result.totalLookthroughValueBaseMinor + result.undisclosedFundResidualBaseMinor,
        )
        assertTrue(
            "Total lookthrough weight bps must NEVER exceed 10_000",
            result.totalLookthroughWeightBps in 0..10_000,
        )
        assertEquals(4_600, result.totalLookthroughWeightBps)

        val nvda = result.exposures.first { it.symbol == "NVDA" }
        assertEquals(1_000_000L, nvda.directValueBaseMinor)
        assertEquals(190_000L, nvda.indirectValueBaseMinor)
        assertEquals(1_190_000L, nvda.totalValueBaseMinor)
        assertEquals(listOf("嘉实纳斯达克100ETF联接(QDII)A"), nvda.heldByFundNames)

        val aapl = result.exposures.first { it.symbol == "AAPL" }
        assertEquals(0L, aapl.directValueBaseMinor)
        assertEquals(190_000L, aapl.indirectValueBaseMinor)
        assertEquals(listOf("嘉实纳斯达克100ETF联接(QDII)A"), aapl.heldByFundNames)

        // Sector & region breakdowns sorted descending
        assertEquals("SEMICONDUCTORS", result.sectorBreakdown.first().key)
        assertEquals("US", result.regionBreakdown.first().key)
    }

    @Test
    fun `computeOverlapMatrix calculates exact sum min(wA, wB) and min disclosed coverage notice`() {
        val fundA = FundHoldingSet(
            fundCode = "016532",
            fundName = "纳指100联接A",
            coverageBps = 5_400,
            holdings = listOf(
                DisclosedStockPosition("NVDA", "NVIDIA", "US", 900),
                DisclosedStockPosition("AAPL", "Apple", "US", 850),
                DisclosedStockPosition("MSFT", "Microsoft", "US", 800),
                DisclosedStockPosition("COST", "Costco", "US", 250),
            ),
        )
        val fundB = FundHoldingSet(
            fundCode = "050025",
            fundName = "标普500联接A",
            coverageBps = 3_500,
            holdings = listOf(
                DisclosedStockPosition("NVDA", "NVIDIA", "US", 700),
                DisclosedStockPosition("AAPL", "Apple", "US", 750),
                DisclosedStockPosition("MSFT", "Microsoft", "US", 650),
                DisclosedStockPosition("BRK.B", "Berkshire B", "US", 180),
            ),
        )

        val matrix = FundLookthroughAndOverlapEngine.computeOverlapMatrix(listOf(fundA, fundB))
        assertEquals(1, matrix.pairs.size)
        val pair = matrix.pairs.first()

        // min(900,700) + min(850,750) + min(800,650) = 700 + 750 + 650 = 2100 bps (21.00%)
        assertEquals(2_100, pair.overlapBps)
        assertEquals(3, pair.sharedStocks.size)
        assertEquals(3_500, pair.minDisclosedCoverageBps)
        assertTrue(pair.coverageNoticeZh.contains("35.00%"))
        assertTrue(pair.coverageNoticeEn.contains("35.00%"))
        assertEquals(2_100, matrix.matrixBps["016532"]!!["050025"])
        assertEquals(10_000, matrix.matrixBps["016532"]!!["016532"])

        // Also test aggregateBySectorAndRegion directly on DisclosedStockPosition
        val breakdown = FundLookthroughAndOverlapEngine.aggregateBySectorAndRegion(
            listOf(
                DisclosedStockPosition("NVDA", "NVIDIA", "US", 1_000, sector = "SEMICONDUCTORS", region = "US"),
                DisclosedStockPosition("00700", "腾讯控股", "HK", 800, sector = "COMMUNICATION", region = "HK"),
                DisclosedStockPosition("600519", "贵州茅台", "CN_A", 600, sector = "CONSUMER_STAPLES", region = "CN"),
            ),
        )
        assertEquals(listOf("SEMICONDUCTORS", "COMMUNICATION", "CONSUMER_STAPLES"), breakdown.sectors.map { it.key })
        assertEquals(listOf("US", "HK", "CN"), breakdown.regions.map { it.key })
    }

    // -------------------------------------------------------------------------
    // 3. DcaBacktestEngine
    // -------------------------------------------------------------------------

    @Test
    fun `DcaBacktestEngine computes exact fixed-scale DCA shares, profit, XIRR, and max drawdown`() {
        // 13 monthly dates across 1 year:
        // Month 0: price 10.00 -> buy lump sum 1000.00 + periodic 1000.00 = 2000.00 -> 200 shares
        // Months 1..5: price drops to 5.00 at month 3 (exact 50.00% max drawdown = 5000 bps!)
        // Months 6..12: rebounds to 15.00 at end
        val prices = listOf(
            "2025-12-16" to 10_000_000L,
            "2026-01-16" to 8_000_000L,
            "2026-02-16" to 6_000_000L,
            "2026-03-16" to 5_000_000L, // -50% from 10.00 peak
            "2026-04-16" to 6_000_000L,
            "2026-05-16" to 7_500_000L,
            "2026-06-16" to 8_500_000L,
            "2026-07-16" to 9_500_000L,
            "2026-08-16" to 10_500_000L,
            "2026-09-16" to 11_500_000L,
            "2026-10-16" to 12_500_000L,
            "2026-11-16" to 13_500_000L,
            "2026-12-16" to 15_000_000L,
        ).map { (d, p) -> HistoricalPricePoint(date = d, priceScaled = p, fxToBaseMicros = MoneyMath.FX_SCALE) }

        val res = DcaBacktestEngine.runBacktest(
            initialLumpSumMinor = 1_000_00L,
            periodicAmountMinor = 1_000_00L,
            frequency = DcaBacktestFrequency.MONTHLY,
            windowYears = 1,
            priceSeries = prices,
            currency = "CNY",
            baseCurrency = "CNY",
        )

        // 13 monthly installments + 1 initial lump sum = 14 * ¥1,000.00 = ¥14,000.00 (1_400_000 minor)
        assertEquals(13, res.installmentCount)
        assertEquals(1_400_000L, res.totalInvestedBaseMinor)
        assertEquals(5_000, res.maxDrawdownBps) // exact 50.00% peak-to-trough drawdown!
        assertTrue("Ending value must significantly exceed invested on rebound", res.endingValueBaseMinor > res.totalInvestedBaseMinor)
        assertEquals(res.endingValueBaseMinor - res.totalInvestedBaseMinor, res.totalProfitBaseMinor)
        assertTrue(res.simpleReturnBps > 5_000)
        assertNotNull("XIRR must converge via ReturnsCalculator.computeXirr", res.xirrAnnualizedBps)
        assertTrue("Annualized XIRR must be strongly positive", res.xirrAnnualizedBps!! > 5_000)
        assertEquals(13, res.curvePoints.size)
        assertFalse(res.isHistoricalSample)

        // P0-04: Verify DAILY_TRADING_DAY cadence invests on every trading bar & cross-currency fails closed without FX
        val dailyBars = listOf(
            HistoricalPricePoint("2026-12-01", 10_000_000L),
            HistoricalPricePoint("2026-12-02", 10_500_000L),
            HistoricalPricePoint("2026-12-03", 11_000_000L),
            HistoricalPricePoint("2026-12-04", 12_000_000L),
        )
        val dailyRes = DcaBacktestEngine.runBacktest(
            initialLumpSumMinor = 0L,
            periodicAmountMinor = 500_00L,
            frequency = DcaBacktestFrequency.DAILY_TRADING_DAY,
            windowYears = 1,
            priceSeries = dailyBars,
            currency = "CNY",
            baseCurrency = "CNY",
        )
        assertFalse(dailyRes.isUnavailable)
        assertEquals(4, dailyRes.installmentCount)
        assertEquals(2_000_00L, dailyRes.totalInvestedBaseMinor)
        assertTrue(dailyRes.endingValueBaseMinor > dailyRes.totalInvestedBaseMinor)

        val missingFxRes = DcaBacktestEngine.runBacktest(
            initialLumpSumMinor = 0L,
            periodicAmountMinor = 500_00L,
            frequency = DcaBacktestFrequency.DAILY_TRADING_DAY,
            windowYears = 1,
            priceSeries = dailyBars, // fxToBaseMicros = null
            currency = "USD",
            baseCurrency = "CNY",
        )
        assertTrue(missingFxRes.missingFx)
        assertTrue(missingFxRes.isUnavailable)
    }

    // -------------------------------------------------------------------------
    // 4. MarketHubAnalytics
    // -------------------------------------------------------------------------

    @Test
    fun `MarketHubAnalytics computes peak drawdown, 5-market trading hours, and Relevant-To-Me calendar matcher`() {
        // Peak drawdown exact math
        assertEquals(-2_000, MarketHubAnalytics.computeDrawdownFromPeakBps(80_000_000L, 100_000_000L))
        assertEquals(0, MarketHubAnalytics.computeDrawdownFromPeakBps(105_000_000L, 100_000_000L))
        assertEquals(0, MarketHubAnalytics.computeDrawdownFromPeakBps(100_000_000L, 100_000_000L))

        // Exchange session & holiday checks
        val cnOpen = ZonedDateTime.of(2026, 12, 16, 10, 15, 0, 0, ZoneId.of("Asia/Shanghai")).toInstant()
        val cnLunch = ZonedDateTime.of(2026, 12, 16, 12, 0, 0, 0, ZoneId.of("Asia/Shanghai")).toInstant()
        val weekend = ZonedDateTime.of(2026, 12, 19, 10, 0, 0, 0, ZoneId.of("Asia/Shanghai")).toInstant()
        val usChristmas = ZonedDateTime.of(2026, 12, 25, 11, 0, 0, 0, ZoneId.of("America/New_York")).toInstant()

        assertTrue(MarketHubAnalytics.evaluateMarketStatus("CN", cnOpen).isOpenNow)
        assertFalse(MarketHubAnalytics.evaluateMarketStatus("CN", cnLunch).isOpenNow)
        assertEquals("午间休市", MarketHubAnalytics.evaluateMarketStatus("CN", cnLunch).statusLabelZh)
        assertFalse(MarketHubAnalytics.evaluateMarketStatus("CN", weekend).isOpenNow)
        assertEquals("周末休市", MarketHubAnalytics.evaluateMarketStatus("CN", weekend).statusLabelZh)
        assertFalse(MarketHubAnalytics.evaluateMarketStatus("US", usChristmas).isOpenNow)
        assertEquals("节假日休市", MarketHubAnalytics.evaluateMarketStatus("US", usChristmas).statusLabelZh)
        assertEquals(5, MarketHubAnalytics.evaluateAllMarketStatuses(cnOpen).size)

        // "与我相关" Calendar Matcher: user directly holds NVDA + holds two QDII funds containing NVDA & AAPL
        val events = listOf(
            MarketCalendarEvent("e1", "2026-12-18", MarketCalendarEventKind.EARNINGS, "NVDA", "英伟达财报", "NVDA Earnings", "Q3", "Q3", "US"),
            MarketCalendarEvent("e2", "2026-12-19", MarketCalendarEventKind.DIVIDEND, "AAPL", "苹果分红", "AAPL Dividend", "Div", "Div", "US"),
            MarketCalendarEvent("e3", "2026-12-20", MarketCalendarEventKind.DIVIDEND, "600519", "茅台分红", "Moutai Dividend", "Div", "Div", "CN"),
            MarketCalendarEvent("e4", "2026-12-21", MarketCalendarEventKind.MACRO, null, "FOMC决议", "FOMC", "Rate", "Rate", "US"),
        )
        val fundDisclosures = listOf(
            FundDisclosureProfile(
                fundSymbol = "016532",
                fundName = "嘉实纳斯达克100ETF联接(QDII)A",
                reportPeriod = "2026Q3",
                coverageBps = 5400,
                holdings = listOf(
                    DisclosedStockPosition("NVDA", "NVIDIA", "US", 940),
                    DisclosedStockPosition("AAPL", "Apple", "US", 890),
                ),
            ),
            FundDisclosureProfile(
                fundSymbol = "050025",
                fundName = "博时标普500ETF联接(QDII)A",
                reportPeriod = "2026Q3",
                coverageBps = 3500,
                holdings = listOf(
                    DisclosedStockPosition("NVDA", "NVIDIA", "US", 685),
                    DisclosedStockPosition("AAPL", "Apple", "US", 710),
                ),
            ),
        )

        val relevantOnly = MarketHubAnalytics.matchCalendarToPortfolio(
            events = events,
            directHoldingSymbols = setOf("NVDA"),
            fundDisclosures = fundDisclosures,
            onlyRelevant = true,
        )
        assertEquals(2, relevantOnly.size)

        val nvdaMatch = relevantOnly.first { it.event.id == "e1" }
        assertTrue(nvdaMatch.isDirectHolding)
        assertEquals(2, nvdaMatch.heldByFundCount)
        assertTrue(nvdaMatch.heldByFundNames.contains("嘉实纳斯达克100ETF联接(QDII)A"))

        val aaplMatch = relevantOnly.first { it.event.id == "e2" }
        assertFalse(aaplMatch.isDirectHolding)
        assertEquals(2, aaplMatch.heldByFundCount)
        assertTrue(aaplMatch.isRelevantToMe)

        // Heatmaps & Curated 13F/Disclosures (Round 7: zero fabricated sector baseline when no live tiles supplied!)
        assertTrue(MarketHubAnalytics.buildMarketSectorHeatmap().isEmpty())
        val customSectorHeatmap = MarketHubAnalytics.buildMarketSectorHeatmap(
            listOf(
                io.github.suirinx.gildstep.domain.analytics.HeatmapTile("sec:TECH", "NVDA", "科技与半导体", "TECH", "US", 5500, 125, null, false, "NV", "Tech & Semis"),
                io.github.suirinx.gildstep.domain.analytics.HeatmapTile("sec:FIN", "JPM", "金融", "FINANCE", "US", 4500, -40, null, false, "JP", "Financials"),
            ),
        )
        assertEquals(2, customSectorHeatmap.size)
        assertTrue(customSectorHeatmap.all { it.monogram.isNotBlank() && it.monogram.length <= 3 })
        assertTrue(MarketHubAnalytics.defaultCurated13FEntries().isNotEmpty())
        assertTrue(MarketHubAnalytics.defaultCuratedDisclosures().isNotEmpty())
    }

    // -------------------------------------------------------------------------
    // 5. SymbolSearchService (Local Pinyin/Themes/Company + Online MockWebServer + Zero-Network Guard)
    // -------------------------------------------------------------------------

    @Test
    fun `SymbolSearchService supports fast local pinyin, BSE 920, theme, and company fund search`() {
        val service = SymbolSearchService()
        val localHolding = AssetRecord(
            id = "asset-1",
            instrumentId = "CN_A:SH:stock:600519",
            accountId = "acc-1",
            symbol = "600519",
            market = "CN_A",
            assetClass = "equity_cn",
            name = "贵州茅台",
            currency = "CNY",
            quoteUnit = "share",
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )

        val startNs = System.nanoTime()
        val byInitials = service.searchLocal("gzmt", localAssets = listOf(localHolding))
        val byFullPinyin = service.searchLocal("tengxunkonggu")
        val byBse920 = service.searchLocal("920001")
        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000L

        assertTrue("Local search must stay well under 50ms (was ${elapsedMs}ms)", elapsedMs < 50L)
        assertEquals("600519", byInitials.first().symbol)
        assertTrue(byInitials.first().isLocalHolding)
        assertEquals("00700", byFullPinyin.first().symbol)
        assertEquals("BJ", byBse920.first().exchange)
        assertEquals("CN_A:BJ:stock:920001", byBse920.first().identityKey)

        // "按方向找基金" across all 7 themes
        for (theme in SymbolSearchService.SUPPORTED_FUND_THEMES) {
            val found = service.findFundsByTheme(theme)
            assertTrue("Theme '$theme' must return at least 2 curated funds/ETFs", found.size >= 2)
        }

        // "按公司找基金": ticker & Chinese company name both resolve matching funds
        val nvdaFunds = service.findFundsHoldingSymbol("NVDA")
        assertTrue(nvdaFunds.any { it.symbol == "016532" })
        assertTrue(nvdaFunds.any { it.symbol == "513100" })

        val moutaiFunds = service.findFundsHoldingSymbol("贵州茅台")
        assertTrue(moutaiFunds.any { it.symbol == "510300" })
        assertTrue(moutaiFunds.any { it.symbol == "110011" })

        val tencentFunds = service.findFundsHoldingSymbol("00700")
        assertTrue(tencentFunds.any { it.symbol == "513180" })
    }

    @Test
    fun `SymbolSearchService enforces allowOnline=false zero-network guarantee and merges MockWebServer online search`() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        val recordedPaths = mutableListOf<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                recordedPaths += p
                return when {
                    p.contains("/api/suggest/get") -> MockResponse().setBody(
                        """{"QuotationCodeTable":{"Data":[{"Code":"920088","Name":"北证样例科技","PinYin":"BZYKJ","MktNum":"0","Classify":"AStock","SecurityTypeName":"京A"}]}}""",
                    )
                    p.contains("/FundSearchAPI.ashx") -> MockResponse().setBody(
                        """{"Datas":[{"CODE":"016532","NAME":"嘉实纳斯达克100ETF联接(QDII)A","JP":"JSNSDK","FundBaseInfo":{"DWJZ":1.9250}}]}""",
                    )
                    p.contains("/s3/") -> MockResponse().setBody(
                        """v_hint="us~PLTR.OQ~Palantir~pltr~GP^hk~00700~腾讯控股~txkg~GP";""",
                    )
                    p.contains("/v1/finance/search") -> MockResponse().setBody(
                        """{"quotes":[{"symbol":"PLTR","shortname":"Palantir Technologies","quoteType":"EQUITY"},{"symbol":"GC=F","shortname":"Gold Futures","quoteType":"FUTURE"}]}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val service = SymbolSearchService(
            eastMoneySearchBaseUrl = baseUrl,
            eastMoneyFundSuggestBaseUrl = baseUrl,
            tencentSmartboxBaseUrl = baseUrl,
            yahooSearchBaseUrl = baseUrl,
            validationOptions = loopOpts,
        )

        // STRICT zero-network guarantee when allowOnline = false!
        val offlineRes = service.searchOnline("PLTR", allowOnline = false)
        assertTrue(offlineRes.isEmpty())
        assertEquals("allowOnline=false MUST send zero HTTP requests", 0, server.requestCount)

        // Online search hits all 4 public endpoints with ONLY the query string (no ledger data!)
        val onlineRes = service.searchOnline("PLTR", allowOnline = true)
        assertEquals(4, server.requestCount)
        assertTrue(recordedPaths.all { !it.contains("ledger") && !it.contains("8362517") })
        // Futures symbol GC=F from Yahoo MUST be filtered out by Redline #2!
        assertFalse(onlineRes.any { it.symbol.contains("GC=F") })
        assertTrue(onlineRes.any { it.symbol == "PLTR" && it.isOnlineResult })
        assertTrue(onlineRes.any { it.symbol == "920088" && it.exchange == "BJ" })
        assertTrue(onlineRes.any { it.symbol == "016532" && it.lastPriceScaled == 1_925_000L })

        // Merge local + online preserves local themes/topHoldings while attaching online price
        val local = service.searchLocal("016532")
        val merged = service.mergeLocalAndOnlineResults(local, onlineRes)
        val mergedQdii = merged.first { it.symbol == "016532" }
        assertTrue(mergedQdii.themes.contains("nasdaq100"))
        assertEquals(1_925_000L, mergedQdii.lastPriceScaled)
        assertTrue(merged.any { it.symbol == "PLTR" })
    }

    // -------------------------------------------------------------------------
    // 6. QdiiQuotaAndDisclosureFetcher (Offline Fallback + Live MockWebServer)
    // -------------------------------------------------------------------------

    @Test
    fun `QdiiQuotaAndDisclosureFetcher provides offline fallbacks and parses live MockWebServer endpoints cleanly`() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/f10/lsjz") && p.contains("fundCode=016532") -> MockResponse().setBody(
                        """{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.8520","SGZT":"限大额（单日限额500元）"}]}}""",
                    )
                    p.contains("/f10/lsjz") && p.contains("fundCode=017091") -> MockResponse().setBody(
                        """{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.4210","SGZT":"暂停申购"}]}}""",
                    )
                    p.contains("/f10/lsjz") && p.contains("fundCode=017641") -> MockResponse().setBody(
                        """{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.3100","SGZT":"开放申购"}]}}""",
                    )
                    p.contains("/FundArchivesDatas.aspx") -> MockResponse().setBody(
                        """
                        var apidata={ content:"<div>截止至：2026-09-30<table>
                          <tr><td>1</td><td>NVDA</td><td>NVIDIA</td><td>-</td><td>9.50%</td></tr>
                          <tr><td>2</td><td>AAPL</td><td>Apple</td><td>-</td><td>8.80%</td></tr>
                          <tr><td>3</td><td>NFLX</td><td>Netflix</td><td>-</td><td>2.20%</td></tr>
                        </table><table>
                          <tr><td>1</td><td>NVDA</td><td>NVIDIA</td><td>-</td><td>8.00%</td></tr>
                          <tr><td>2</td><td>AAPL</td><td>Apple</td><td>-</td><td>8.80%</td></tr>
                          <tr><td>3</td><td>INTC</td><td>Intel</td><td>-</td><td>1.50%</td></tr>
                        </table></div>" };
                        """.trimIndent(),
                    )
                    p.contains("/api/qt/ulist.np/get") -> MockResponse().setBody(
                        """
                        {"data":{"diff":[
                          {"f12":"000001","f14":"上证指数","f2":3400.00,"f3":0.75,"f15":3410.00,"f18":3374.69,"f174":3600.00},
                          {"f12":"NDX","f14":"纳斯达克100","f2":21500.00,"f3":1.20,"f15":21550.00,"f18":21245.06,"f174":22500.00}
                        ]}}
                        """.trimIndent(),
                    )
                    else -> MockResponse().setResponseCode(503)
                }
            }
        }

        val fetcher = QdiiQuotaAndDisclosureFetcher(
            fundApiBaseUrl = baseUrl,
            fundF10BaseUrl = baseUrl,
            push2BaseUrl = baseUrl,
            validationOptions = loopOpts,
        )

        // 1. Offline fallbacks (ZERO network calls!)
        val offlineQuotas = fetcher.fetchQdiiQuotaList(allowOnline = false)
        val offlineDisclosure = fetcher.fetchTopHoldingsDisclosure("016532", allowOnline = false)
        val offlineIndices = fetcher.fetchMajorIndexSnapshots(allowOnline = false)
        assertEquals(0, server.requestCount)
        assertEquals(QdiiCategory.entries.toSet(), offlineQuotas.map { it.category }.toSet())
        assertTrue(offlineQuotas.all { !it.isLive })
        assertTrue(offlineDisclosure.positions.size >= 10)
        assertEquals(11, offlineIndices.size)
        assertTrue(offlineIndices.all { it.drawdownFromPeakBps <= 0 })

        // 2. Live MockWebServer parsing
        val liveQuotas = fetcher.fetchQdiiQuotaList(allowOnline = true)
        val q016532 = liveQuotas.first { it.fundCode == "016532" }
        assertTrue(q016532.isLive)
        assertEquals(QdiiQuotaStatus.LIMITED, q016532.status)
        assertEquals(500_00L, q016532.dailyLimitMinor)

        val q017091 = liveQuotas.first { it.fundCode == "017091" }
        assertTrue(q017091.isLive)
        assertEquals(QdiiQuotaStatus.SUSPENDED, q017091.status)

        val q017641 = liveQuotas.first { it.fundCode == "017641" }
        assertTrue(q017641.isLive)
        assertEquals(QdiiQuotaStatus.OPEN, q017641.status)

        val liveDisclosure = fetcher.fetchTopHoldingsDisclosure("016532", allowOnline = true)
        assertTrue(liveDisclosure.isLive)
        assertEquals("2026Q3", liveDisclosure.reportPeriod)
        val posMap = liveDisclosure.positions.associateBy { it.symbol }
        assertEquals(HoldingChangeTag.INCREASED, posMap["NVDA"]!!.changeTag)
        assertEquals(150, posMap["NVDA"]!!.deltaBps)
        assertEquals(HoldingChangeTag.UNCHANGED, posMap["AAPL"]!!.changeTag)
        assertEquals(HoldingChangeTag.NEW, posMap["NFLX"]!!.changeTag)
        assertEquals(HoldingChangeTag.EXITED, posMap["INTC"]!!.changeTag)

        val liveIndices = fetcher.fetchMajorIndexSnapshots(allowOnline = true)
        assertEquals(11, liveIndices.size)
        val sse = liveIndices.first { it.code == "000001.SH" }
        assertTrue(sse.isLive)
        assertEquals(3_400_000_000L, sse.priceScaled)
        assertEquals(75, sse.changeBps)
        assertTrue(sse.drawdownFromPeakBps < 0)

        val ndx = liveIndices.first { it.code == "NDX" }
        assertTrue(ndx.isLive)
        assertEquals(21_500_000_000L, ndx.priceScaled)
        assertEquals(120, ndx.changeBps)
    }

    // -------------------------------------------------------------------------
    // 7. Clean-Room & Redline Sanity Check across curated datasets
    // -------------------------------------------------------------------------

    @Test
    fun `curated datasets and default endpoints satisfy clean-room, zero-Emoji, and MARKET_DATA_POLICY redlines`() {
        val allStrings = buildList {
            add(QdiiReferenceEstimator.DEFAULT_DISCLAIMER_ZH)
            add(QdiiReferenceEstimator.DEFAULT_DISCLAIMER_EN)
            SymbolSearchService.CURATED_CATALOG.forEach {
                add(it.name)
                add(it.symbol)
            }
            QdiiQuotaAndDisclosureFetcher.curatedQdiiQuotaItems().forEach {
                add(it.fundName)
                it.limitChangedNoticeZh?.let { n -> add(n) }
                it.limitChangedNoticeEn?.let { n -> add(n) }
            }
            MarketHubAnalytics.defaultCurated13FEntries().forEach {
                add(it.institutionNameZh)
                add(it.summaryZh)
                add(it.summaryEn)
            }
            MarketHubAnalytics.defaultCuratedDisclosures().forEach {
                add(it.titleZh)
                add(it.summaryZh)
                add(it.summaryEn)
            }
            MarketHubAnalytics.buildMarketSectorHeatmap().forEach {
                add(it.monogram)
                add(it.name)
            }
        }

        // Zero surrogate-pair Emoji UI icons across all curated labels and monograms
        for (text in allStrings) {
            assertFalse("Curated text must not contain Emoji surrogate characters: $text", text.any { Character.isSurrogate(it) })
        }

        // Every default public endpoint passes MARKET_DATA_POLICY strictly over HTTPS
        val defaultUrls = listOf(
            "${SymbolSearchService.DEFAULT_EASTMONEY_SEARCH_BASE_URL}/api/suggest/get?input=AAPL",
            "${SymbolSearchService.DEFAULT_EASTMONEY_FUND_SUGGEST_BASE_URL}/FundSearch/api/FundSearchAPI.ashx?m=1&key=016532",
            "${SymbolSearchService.DEFAULT_TENCENT_SMARTBOX_BASE_URL}/s3/?v=2&q=600519&t=all",
            "${SymbolSearchService.DEFAULT_YAHOO_SEARCH_BASE_URL}/v1/finance/search?q=NVDA",
            "${QdiiQuotaAndDisclosureFetcher.DEFAULT_FUND_API_BASE_URL}/f10/lsjz?fundCode=016532",
            "${QdiiQuotaAndDisclosureFetcher.DEFAULT_FUND_F10_BASE_URL}/FundArchivesDatas.aspx?type=jjcc&code=016532",
            "${QdiiQuotaAndDisclosureFetcher.DEFAULT_PUSH2_BASE_URL}/api/qt/ulist.np/get?secids=1.000001",
        )
        for (url in defaultUrls) {
            assertTrue(url.startsWith("https://"))
            io.github.suirinx.gildstep.sync.NetworkPolicies.assertOutboundUrl(
                io.github.suirinx.gildstep.sync.NetworkPolicyId.MARKET_DATA_POLICY,
                url,
            )
        }
    }
}
