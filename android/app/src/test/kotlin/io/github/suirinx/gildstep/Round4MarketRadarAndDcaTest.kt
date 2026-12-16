package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.EstimateDeviationRecord
import io.github.suirinx.gildstep.domain.analytics.EstimateVsOfficialTracker
import io.github.suirinx.gildstep.domain.analytics.FearGreedZone
import io.github.suirinx.gildstep.domain.analytics.FundDisclosureProfile
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.OfficialNavStatus
import io.github.suirinx.gildstep.domain.analytics.QdiiEstimateInput
import io.github.suirinx.gildstep.domain.analytics.QdiiHoldingMeta
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimator
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapSessionMode
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.market.PublicMarketChartService
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.market.models.MarketRedlineException
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.viewmodel.DisclosureSubTab
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.MarketHubSection
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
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
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Round 4 Feature Parity Sprint verification suite covering G1–G9 on Native Android:
 * - G1: US Index Futures reference isolation (`ES=F`, `NQ=F`, `YM=F`) with spot redline intact
 * - G2: QDII Portfolio 3-State Summary, USD-share count FX note, and ±150bps bias calibration
 * - G3 & G4: 80+ US Stock Sector Heatmap (authentic English names), 10 Hot Concepts & Monthly Returns Matrix
 * - G5: CNN Fear & Greed allowlist + live parser + deterministic Yahoo VIX/SPY/QQQ fallback
 * - G6: 13F Institutions, US Congress & Corporate Insider Form 4 disclosures + portfolio relevance
 * - G7: Expanded 52-fund QDII Quota catalog + 24 hot QDII estimates + 0-Han English purity
 * - G8: Custom Multi-Fund Overlap Selector + local SharedPreferences manual disclosure calibration
 * - G9: Native DCA Backtest Workbench driven by real public historical bars via `MarketHubViewModel`
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round4MarketRadarAndDcaTest {

    private lateinit var server: MockWebServer
    private val loopOpts = PolicyValidationOptions(allowLoopbackForTest = true)
    private val containers = mutableListOf<GildstepAppContainer>()
    private val dbNames = mutableListOf<String>()
    @Volatile
    private var failCnnFearGreed: Boolean = false

    @Before
    fun setUp() {
        failCnnFearGreed = false
        server = MockWebServer()
        server.dispatcher = buildDispatcher()
        server.start()
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        containers.forEach { runCatching { it.close() } }
        containers.clear()
        dbNames.forEach { runCatching { ctx.deleteDatabase(it) } }
        dbNames.clear()
    }

    private fun buildDispatcher(): Dispatcher = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.path.orEmpty()
            return when {
                path.startsWith("/cnn/fearandgreed") -> {
                    if (failCnnFearGreed) {
                        MockResponse().setResponseCode(503).setBody("{}")
                    } else {
                        MockResponse().setResponseCode(200).setBody(CNN_FEAR_GREED_JSON)
                    }
                }
                path.contains("NQ%3DF") || path.contains("NQ=F") ->
                    MockResponse().setResponseCode(200).setBody(yahooQuoteJson("NQ=F", 21650.50, 21420.00))
                path.contains("ES%3DF") || path.contains("ES=F") ->
                    MockResponse().setResponseCode(200).setBody(yahooQuoteJson("ES=F", 6095.25, 6050.00))
                path.contains("YM%3DF") || path.contains("YM=F") ->
                    MockResponse().setResponseCode(200).setBody(yahooQuoteJson("YM=F", 44380.00, 44120.00))
                path.contains("%5ENDX") || path.contains("^NDX") ->
                    MockResponse().setResponseCode(200).setBody(buildYahooMonthlyHistoryJson("^NDX"))
                path.contains("%5EGSPC") || path.contains("^GSPC") ->
                    MockResponse().setResponseCode(200).setBody(buildYahooMonthlyHistoryJson("^GSPC"))
                path.contains("%5EVIX") || path.contains("^VIX") ->
                    MockResponse().setResponseCode(200).setBody(buildYahooDailySeriesJson("^VIX", 14.8, 15.2))
                path.startsWith("/v8/finance/chart/SPY") ->
                    MockResponse().setResponseCode(200).setBody(buildYahooDailySeriesJson("SPY", 560.0, 608.0))
                path.startsWith("/v8/finance/chart/QQQ") ->
                    MockResponse().setResponseCode(200).setBody(buildYahooMonthlyHistoryJson("QQQ"))
                path.startsWith("/q=") ->
                    MockResponse().setResponseCode(200).setBody(TENCENT_US_BATCH_BODY)
                else -> MockResponse().setResponseCode(404).setBody("{}")
            }
        }
    }

    private fun newRadarService(ctx: Context): MarketRadarService {
        val baseUrl = server.url("").toString().trimEnd('/')
        val okClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 4_000L, 4_000L)
        val chartService = PublicMarketChartService(
            eastMoneyHisBaseUrl = baseUrl,
            yahooBaseUrl = baseUrl,
            eastMoneyFundApiBaseUrl = baseUrl,
            validationOptions = loopOpts,
            client = okClient,
        )
        return MarketRadarService(
            context = ctx,
            publicChartService = chartService,
            yahooBaseUrl = baseUrl,
            tencentQtBaseUrl = baseUrl,
            cnnFearGreedUrl = "$baseUrl/cnn/fearandgreed",
            validationOptions = loopOpts,
            client = okClient,
        )
    }

    private fun awaitCondition(timeoutMs: Long = 5_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(25))
            if (predicate()) return
            Thread.sleep(20)
        }
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(25))
        assertTrue("Condition timed out after ${timeoutMs}ms", predicate())
    }

    @Test
    fun g1UsFuturesReferenceIsolatedFromSpotValuation() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val service = newRadarService(ctx)

        val futures = service.fetchUsIndexFuturesReference(allowOnline = true)
        assertEquals(3, futures.size)
        assertTrue(futures.all { it.isReferenceFuturesOnly })
        assertTrue(futures.all { it.isLive })
        val nq = futures.first { it.symbol == "NQ=F" }
        assertEquals(21_650_500_000L, nq.priceScaled)
        assertTrue("NQ=F change should be positive", nq.changeBps > 100)

        // Financial Redline #2 MUST remain strictly enforced for spot holding quotes!
        try {
            MarketQuoteRedlines.assertNotFuturesOrPerpetual("ES=F")
            fail("Expected MarketRedlineException for ES=F in spot quote pipeline")
        } catch (_: MarketRedlineException) {
            // Expected
        }
    }

    @Test
    fun g2QdiiThreeStateSummaryAndBiasCalibrationIsolation() {
        val now = Instant.parse("2026-12-16T07:00:00Z")
        val estCny = QdiiReferenceEstimator.estimate(
            QdiiEstimateInput(
                fundCode = "016532",
                fundName = "Harvest Nasdaq-100 ETF Feeder (QDII) A",
                prevOfficialNavScaled = 1_500_000L,
                proxyChangeBps = 120,
                disclosureDate = "2026-09-30",
                currency = "CNY",
            ),
            nowUtc = now,
        )
        val estUsd = QdiiReferenceEstimator.estimate(
            QdiiEstimateInput(
                fundCode = "017641",
                fundName = "JPMorgan S&P 500 Index (QDII) USD",
                prevOfficialNavScaled = 2_000_000L,
                proxyChangeBps = 80,
                disclosureDate = "2026-09-30",
                currency = "USD",
            ),
            nowUtc = now,
        )
        val metas = listOf(
            QdiiHoldingMeta(
                fundCode = "016532",
                fundName = estCny.fundName,
                holdingQuantityScaled = 10_000L * MoneyMath.QTY_SCALE,
                prevOfficialNavScaled = 1_500_000L,
                currency = "CNY",
                fxToBaseMicros = MoneyMath.FX_SCALE,
                extendedOvernightChangeBps = 45,
                officialNavStatus = OfficialNavStatus.PENDING,
            ),
            QdiiHoldingMeta(
                fundCode = "017641",
                fundName = estUsd.fundName,
                holdingQuantityScaled = 1_000L * MoneyMath.QTY_SCALE,
                prevOfficialNavScaled = 2_000_000L,
                currency = "USD",
                fxToBaseMicros = 7_200_000L,
                extendedOvernightChangeBps = 30,
                officialNavStatus = OfficialNavStatus.UPDATED,
                officialChangeBps = 78,
            ),
        )
        val devStats = EstimateVsOfficialTracker.computeStats(
            (1..10).map { day ->
                EstimateDeviationRecord.of("2026-12-${"%02d".format(day)}", "016532", 150, 110)
            },
        )

        val rawSummary = MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
            estimates = listOf(estCny, estUsd),
            holdingsMeta = metas,
            baseCurrency = "CNY",
            deviationStats = devStats,
            applyBiasCalibration = false,
        )
        assertFalse(rawSummary.isOfficialNav)
        assertFalse(rawSummary.isCalibratedReference)
        assertEquals(1, rawSummary.usdShareFundCount)
        assertEquals(2, rawSummary.cards.size)
        assertTrue(rawSummary.totalEstimatedPnlBaseMinor > 0L)
        assertEquals(OfficialNavStatus.UPDATED, rawSummary.cards[1].officialNavStatus)
        assertEquals(78, rawSummary.cards[1].officialChangeBps)

        val calibratedSummary = MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
            estimates = listOf(estCny, estUsd),
            holdingsMeta = metas,
            baseCurrency = "CNY",
            deviationStats = devStats,
            applyBiasCalibration = true,
        )
        assertFalse(calibratedSummary.isOfficialNav)
        assertTrue(calibratedSummary.isCalibratedReference)
        assertEquals(-40, calibratedSummary.appliedBiasShiftBps)
        assertEquals(rawSummary.cards[0].closeOrIntradayChangeBps - 40, calibratedSummary.cards[0].closeOrIntradayChangeBps)
    }

    @Test
    fun g3AndG4Us80PlusHeatmap10ConceptsAndMonthlyReturnsMatrix() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val service = newRadarService(ctx)

        assertTrue("US heatmap catalog must have >= 80 flagship tickers", MarketRadarAnalytics.US_HEATMAP_CATALOG.size >= 80)
        assertEquals(UsHeatmapCategory.entries.size, MarketRadarAnalytics.US_HEATMAP_CATALOG.map { it.category }.toSet().size)
        for (item in MarketRadarAnalytics.US_HEATMAP_CATALOG) {
            assertFalse(
                "US stock ${item.symbol} must keep authentic official English name (0 Han): ${item.officialName}",
                UsStockNamePolicy.containsHan(item.officialName),
            )
        }

        val tiles = service.fetchUsHeatmapTiles(allowOnline = true, sessionMode = UsHeatmapSessionMode.CURRENT)
        val nvda = tiles.first { it.symbol == "NVDA" }
        assertTrue("Tencent live batch should update NVDA tile", nvda.isLive)
        assertEquals(138_400_000L, nvda.priceScaled)
        assertEquals(235, nvda.changeBps)

        val concepts = MarketRadarAnalytics.computeConceptThemePerformance(heatmapTiles = tiles)
        assertEquals(10, concepts.size)
        for (c in concepts) {
            assertFalse("Concept en name must have 0 Han: ${c.nameEn}", UsStockNamePolicy.containsHan(c.nameEn))
            assertFalse("Concept en desc must have 0 Han: ${c.descEn}", UsStockNamePolicy.containsHan(c.descEn))
            assertTrue(c.constituents.isNotEmpty())
        }

        val matrix = service.fetchMonthlyReturnsMatrix("NDX", "纳斯达克100", "Nasdaq-100", allowOnline = true)
        assertTrue("Yahoo 10y monthly matrix should be live", matrix.isLive)
        assertTrue("Matrix must contain multiple calendar years", matrix.years.size >= 2)
        assertEquals(12, matrix.avgByMonthBps.size)
        assertEquals(12, matrix.winRateByMonthPct.size)
        assertTrue(matrix.years.all { it.monthsBps.size == 12 })
    }

    @Test
    fun g5FearGreedCnnLiveAndYahooVixFallback() = runBlocking {
        // Verify production.dataviz.cnn.io is strictly isolated under MARKET_INTEL_POLICY (not quote policy!)
        NetworkPolicies.assertOutboundUrl(
            NetworkPolicyId.MARKET_INTEL_POLICY,
            MarketRadarService.DEFAULT_CNN_FEAR_GREED_URL,
        )

        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val service = newRadarService(ctx)

        // 1. Live CNN response
        val cnn = service.fetchFearGreedSnapshot(allowOnline = true)
        assertTrue(cnn.isLive)
        assertEquals("cnn_fear_greed", cnn.sourceId)
        assertEquals(68, cnn.score)
        assertEquals(FearGreedZone.GREED, cnn.zone)
        assertEquals(64, cnn.previousCloseScore)
        assertEquals(59, cnn.oneWeekAgoScore)
        assertEquals(7, cnn.factors.size)
        assertFalse(UsStockNamePolicy.containsHan(cnn.displaySource(isZh = false)))

        // 2. Automatic Yahoo ^VIX + SPY + QQQ deterministic fallback when CNN is unreachable
        failCnnFearGreed = true
        val fallback = service.fetchFearGreedSnapshot(allowOnline = true)
        assertTrue(fallback.isLive)
        assertEquals("yahoo_vix_fallback", fallback.sourceId)
        assertTrue(fallback.score in 0..100)
        assertEquals(5, fallback.factors.size)
        assertFalse(UsStockNamePolicy.containsHan(fallback.displaySource(isZh = false)))
    }

    @Test
    fun g6AndG7AndG8Disclosures52FundQdiiCustomOverlapAndManualCalibration() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val service = newRadarService(ctx)

        // G7: 52 QDII funds across all 5 categories + 0-Han English purity
        val quotas = QdiiQuotaAndDisclosureFetcher.curatedQdiiQuotaItems()
        assertEquals(52, quotas.size)
        assertEquals(QdiiCategory.entries.toSet(), quotas.map { it.category }.toSet())
        assertTrue(QdiiQuotaAndDisclosureFetcher.HOT_QDII_ESTIMATE_CODES.size >= 22)
        for (q in quotas) {
            assertFalse("QDII en name leaked Han: ${q.fundNameEn}", UsStockNamePolicy.containsHan(q.displayName(false)))
            assertFalse("QDII en company leaked Han: ${q.fundCompanyEn}", UsStockNamePolicy.containsHan(q.displayCompany(false)))
            q.limitChangedNoticeEn?.let { n ->
                assertFalse("QDII en notice leaked Han: $n", UsStockNamePolicy.containsHan(n))
            }
        }

        // G6: Unified 13F, US Congress, and Insider Form 4 disclosures + portfolio relevance filter
        val bundle = service.loadDisclosureBundle()
        assertTrue(bundle.institutional13F.size >= 6)
        assertTrue(bundle.congressTrades.size >= 5)
        assertTrue(bundle.insiderForm4.size >= 5)
        for (p in bundle.institutional13F) {
            assertFalse(UsStockNamePolicy.containsHan(p.displayInstitution(false)))
            assertFalse(UsStockNamePolicy.containsHan(p.companyName))
            assertFalse(UsStockNamePolicy.containsHan(p.displaySummary(false)))
        }
        for (c in bundle.congressTrades) {
            assertFalse(UsStockNamePolicy.containsHan(c.displayRepresentative(false)))
            assertFalse(UsStockNamePolicy.containsHan(c.displayChamberParty(false)))
            assertFalse(UsStockNamePolicy.containsHan(c.companyName))
        }
        for (i in bundle.insiderForm4) {
            assertFalse(UsStockNamePolicy.containsHan(i.displayRole(false)))
            assertFalse(UsStockNamePolicy.containsHan(i.companyName))
        }

        val relevantCongress = MarketRadarAnalytics.filterByPortfolioRelevance(
            items = bundle.congressTrades,
            directSymbols = listOf("NVDA"),
            fundDisclosures = listOf(
                FundDisclosureProfile(
                    fundSymbol = "016532",
                    fundName = "Harvest Nasdaq-100",
                    reportPeriod = "2026Q3",
                    coverageBps = 5000,
                    holdings = listOf(DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 800)),
                ),
            ),
            symbolExtractor = { it.symbol },
        )
        assertEquals(setOf("NVDA", "MSFT"), relevantCongress.map { it.symbol }.toSet())

        // G8: Custom Multi-Fund Overlap + Local Manual Disclosure Override Persistence
        val baseDisclosures = listOf(
            QdiiQuotaAndDisclosureFetcher.curatedFundDisclosure("016532"),
            QdiiQuotaAndDisclosureFetcher.curatedFundDisclosure("050025"),
        )
        val overlap = MarketRadarAnalytics.computeCustomFundsOverlap(listOf("016532", "050025"), baseDisclosures, isZh = false)
        assertNotNull(overlap)
        assertTrue("Nasdaq-100 & S&P 500 must have substantial shared mega-cap overlap", overlap!!.combinedTopOverlapBps > 2000)
        assertTrue(overlap.commonHoldingsAcrossAll.any { it.symbol == "NVDA" })

        val savedOverrides = service.saveManualFundDisclosure(
            io.github.suirinx.gildstep.domain.analytics.ManualFundDisclosureOverride(
                fundCode = "016532",
                fundName = "Harvest Nasdaq-100 ETF Feeder (QDII) A",
                reportPeriod = "2026Q4",
                updatedAtIso = LocalDate.now().toString(),
                positions = listOf(
                    DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 1050, nameEn = "NVIDIA Corp."),
                    DisclosedStockPosition("AAPL", "Apple Inc.", "US", 870, nameEn = "Apple Inc."),
                ),
            ),
        )
        val merged = MarketRadarAnalytics.mergeManualFundDisclosures(baseDisclosures, savedOverrides)
        val calibrated = merged.first { it.fundCode == "016532" }
        assertTrue(calibrated.isUserCalibrated)
        assertEquals(1050, calibrated.positions.first { it.symbol == "NVDA" }.weightBps)
    }

    @Test
    fun g9DcaBacktestWorkbenchAndMarketHubViewModelEndToEnd() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "r4_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "r4c_$db"
        dbNames += db
        dbNames += cache

        val radarService = newRadarService(ctx)
        val container = GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
            marketRadarServiceOverride = radarService,
        ).also { containers += it }
        container.boot()

        val vm = MarketHubViewModel(container)
        awaitCondition {
            !vm.uiState.value.isLoading &&
                vm.uiState.value.qdiiQuotas.size == 52 &&
                vm.uiState.value.usHeatmapTiles.size >= 80 &&
                vm.uiState.value.hotConceptThemes.size == 10 &&
                vm.uiState.value.fearGreed != null
        }

        // P0-02: Bias calibration honestly refuses to enable when < 10 real deviation samples exist
        vm.toggleQdiiBiasCalibration()
        assertFalse(vm.uiState.value.qdiiBiasCalibrationEnabled)
        vm.selectDisclosureSubTab(DisclosureSubTab.CONGRESS)
        assertEquals(DisclosureSubTab.CONGRESS, vm.uiState.value.activeDisclosureSubTab)

        // Open DCA_BACKTEST section -> runs real backtest automatically on MockWebServer QQQ bars!
        vm.selectSection(MarketHubSection.DCA_BACKTEST)
        vm.updateDcaFrequency(DcaBacktestFrequency.MONTHLY)
        awaitCondition {
            !vm.uiState.value.isRunningDcaBacktest && vm.uiState.value.dcaResult != null
        }
        val dca = vm.uiState.value.dcaResult!!
        assertTrue("DCA backtest should complete multiple installments", dca.installmentCount >= 6)
        assertTrue("Total invested must be positive", dca.totalInvestedBaseMinor > 0L)
        assertTrue("Ending value must be positive", dca.endingValueBaseMinor > 0L)
        assertTrue("Max drawdown must be non-negative", dca.maxDrawdownBps >= 0)
        assertTrue("Equity curve must have >= 6 points", dca.curvePoints.size >= 6)
    }

    companion object {
        private const val CNN_FEAR_GREED_JSON = """
            {
              "fear_and_greed": {
                "score": 68.4,
                "rating": "greed",
                "timestamp": "2026-12-16T14:30:00Z",
                "previous_close": 64.1,
                "previous_1_week": 59.0,
                "previous_1_month": 52.3,
                "previous_1_year": 71.2
              },
              "market_momentum_sp500": {"score": 72.0},
              "stock_price_strength": {"score": 66.0},
              "stock_price_breadth": {"score": 61.0},
              "put_call_options": {"score": 70.0},
              "market_volatility_vix": {"score": 69.0},
              "junk_bond_demand": {"score": 74.0},
              "safe_haven_demand": {"score": 63.0}
            }
        """

        private const val TENCENT_US_BATCH_BODY =
            """v_usNVDA="200~NVIDIA~NVDA.OQ~138.40~135.22~136.00~45000000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026-12-16~3.18~2.35~139.00~135.50~0~0";
v_usAAPL="200~Apple~AAPL.OQ~247.10~245.50~245.80~32000000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026-12-16~1.60~0.65~248.00~245.00~0~0";"""

        private fun yahooQuoteJson(symbol: String, price: Double, prevClose: Double): String = """
            {
              "chart": {
                "result": [
                  {
                    "meta": {
                      "currency": "USD",
                      "symbol": "$symbol",
                      "regularMarketPrice": $price,
                      "previousClose": $prevClose
                    },
                    "timestamp": [1734134400, 1734220800],
                    "indicators": {
                      "quote": [
                        {
                          "open": [$prevClose, $prevClose],
                          "high": [$price, $price],
                          "low": [$prevClose, $prevClose],
                          "close": [$prevClose, $price],
                          "volume": [100000, 120000]
                        }
                      ]
                    }
                  }
                ]
              }
            }
        """.trimIndent()

        private fun buildYahooMonthlyHistoryJson(symbol: String): String {
            val timestamps = mutableListOf<Long>()
            val closes = mutableListOf<Double>()
            var d = LocalDate.of(2024, 1, 28)
            var p = 400.0
            for (i in 0 until 26) {
                timestamps += d.toEpochDay() * 86_400L
                p *= if (i % 4 == 0) 0.97 else 1.035
                closes += Math.round(p * 100.0) / 100.0
                d = d.plusMonths(1)
            }
            val tsJson = timestamps.joinToString(",")
            val clJson = closes.joinToString(",")
            return """
                {
                  "chart": {
                    "result": [
                      {
                        "meta": {
                          "currency": "USD",
                          "symbol": "$symbol",
                          "exchangeTimezoneName": "America/New_York",
                          "regularMarketPrice": ${closes.last()},
                          "previousClose": ${closes[closes.lastIndex - 1]}
                        },
                        "timestamp": [$tsJson],
                        "indicators": {
                          "quote": [
                            {
                              "open": [$clJson],
                              "high": [$clJson],
                              "low": [$clJson],
                              "close": [$clJson],
                              "volume": [${timestamps.joinToString(",") { "1000000" }}]
                            }
                          ]
                        }
                      }
                    ]
                  }
                }
            """.trimIndent()
        }

        private fun buildYahooDailySeriesJson(symbol: String, startPrice: Double, endPrice: Double): String {
            val count = 130
            val timestamps = mutableListOf<Long>()
            val closes = mutableListOf<Double>()
            var d = LocalDate.of(2026, 6, 1)
            for (i in 0 until count) {
                timestamps += d.toEpochDay() * 86_400L
                val frac = i.toDouble() / (count - 1).toDouble()
                closes += Math.round((startPrice + (endPrice - startPrice) * frac) * 100.0) / 100.0
                d = d.plusDays(1)
            }
            val clJson = closes.joinToString(",")
            return """
                {
                  "chart": {
                    "result": [
                      {
                        "meta": {
                          "currency": "USD",
                          "symbol": "$symbol",
                          "regularMarketPrice": ${closes.last()}
                        },
                        "timestamp": [${timestamps.joinToString(",")}],
                        "indicators": {
                          "quote": [
                            {
                              "open": [$clJson],
                              "high": [$clJson],
                              "low": [$clJson],
                              "close": [$clJson]
                            }
                          ]
                        }
                      }
                    ]
                  }
                }
            """.trimIndent()
        }
    }
}
