package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.analytics.AutoSipSettlementEngine
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.FundHoldingSet
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.IndexEquivalenceResolver
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.domain.analytics.PortfolioRiskBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.domain.analytics.SquarifiedTreemapLayout
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.ExtendedSessionState
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.market.MatrixMethodology
import io.github.suirinx.gildstep.market.PredictionMarketService
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.market.YahooQuoteNormalizer
import io.github.suirinx.gildstep.market.YearMonthlyReturnRow
import io.github.suirinx.gildstep.market.providers.YahooProvider
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.QuoteHistoryRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.ui.screens.market.UsHeatmapModelBuilder
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Round 6 Comprehensive Android Golden Regression Suite (`R6-01` .. `R6-29`):
 * Verifies every critical fix across Market Data, Ledger/Sync/QuickRecord/Auto-SIP/Backtest,
 * Heatmap/Matrix/Drawdown/Disclosures/Polymarket/Calendar, Watchlist/52-QDII/jjfl, Privacy Canary `8362517`,
 * and Addendum #2 Full Passive Index-Equivalence Look-Through & Overlap (`R6-29`).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round6RegressionAndroidTest {

    private val containers = mutableListOf<GildstepAppContainer>()
    private val dbNames = mutableListOf<String>()
    private val servers = mutableListOf<MockWebServer>()

    @After
    fun tearDown() {
        servers.forEach { runCatching { it.shutdown() } }
        servers.clear()
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        containers.forEach { runCatching { it.close() } }
        containers.clear()
        dbNames.forEach { runCatching { ctx.deleteDatabase(it) } }
        dbNames.clear()
    }

    private suspend fun newIsolatedContainer(
        quoteOverride: MarketQuoteService? = null,
    ): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "r6_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "r6c_$db"
        dbNames += db
        dbNames += cache
        val container = GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
            marketQuoteServiceOverride = quoteOverride,
        ).also { containers += it }
        container.boot()
        return container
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

    // =========================================================================
    // R6-01, R6-02, R6-03: Yahoo Safe Previous Close (NEVER range-start chartPreviousClose!)
    // =========================================================================
    @Test
    fun r6_01_02_03_yahooSafePrevCloseNeverUsesRangeStartChartPreviousClose() {
        // R6-01: 5d range where chartPreviousClose=90.0 (5 days ago), prior day close=100.0, latest=103.0 -> +300 bps
        val res5d = Json.parseToJsonElement(
            """
            {
              "meta": {
                "exchangeTimezoneName": "America/New_York",
                "regularMarketPrice": 103.0,
                "regularMarketTime": 1734296400,
                "chartPreviousClose": 90.0
              },
              "timestamp": [1734134400, 1734296400],
              "indicators": { "quote": [{ "close": [100.0, 103.0] }] }
            }
            """.trimIndent(),
        ).jsonObject
        val prev5d = YahooQuoteNormalizer.resolveSafePreviousClose(res5d, rangeIsMultiDay = true)
        assertNotNull(prev5d)
        assertEquals(100.0, prev5d!!, 0.0001)
        val chg5d = (((103.0 - prev5d) / prev5d) * 10_000.0).roundToInt()
        assertEquals(300, chg5d)

        // R6-02: 1y daily bars with chartPreviousClose=80.0 (1 year ago), prior day=105.0, latest=110.25 -> +500 bps
        val res1y = Json.parseToJsonElement(
            """
            {
              "meta": {
                "exchangeTimezoneName": "America/New_York",
                "regularMarketPrice": 110.25,
                "regularMarketTime": 1734296400,
                "chartPreviousClose": 80.0
              },
              "timestamp": [1734048000, 1734134400, 1734296400],
              "indicators": { "quote": [{ "close": [99.0, 105.0, 110.25] }] }
            }
            """.trimIndent(),
        ).jsonObject
        val prev1y = YahooQuoteNormalizer.resolveSafePreviousClose(res1y, rangeIsMultiDay = true)
        assertEquals(105.0, prev1y!!, 0.0001)
        val chg1y = (((110.25 - prev1y) / prev1y) * 10_000.0).roundToInt()
        assertEquals(500, chg1y)

        // R6-03: Multi-day range with ONLY chartPreviousClose and no prior trading day bar -> MUST return null!
        val resOnlyChartPrev = Json.parseToJsonElement(
            """
            {
              "meta": {
                "exchangeTimezoneName": "America/New_York",
                "regularMarketPrice": 103.0,
                "regularMarketTime": 1734296400,
                "chartPreviousClose": 90.0
              },
              "timestamp": [1734296400],
              "indicators": { "quote": [{ "close": [103.0] }] }
            }
            """.trimIndent(),
        ).jsonObject
        val onlyChartPrev = YahooQuoteNormalizer.resolveSafePreviousClose(resOnlyChartPrev, rangeIsMultiDay = true)
        assertNull("Multi-day range must NEVER fall back to chartPreviousClose", onlyChartPrev)
    }

    // =========================================================================
    // R6-04: Single-Pass Yahoo Path Encoding (`^` -> `%5E`, `=` -> `%3D`, zero double-encoding!)
    // =========================================================================
    @Test
    fun r6_04_singlePassYahooPathEncodingHandlesCaretsAndEqualsWithoutDoubleEncoding() {
        assertEquals("%5ENDX", YahooQuoteNormalizer.encodeYahooPathSymbol("^NDX"))
        assertEquals("%5EXNDX", YahooQuoteNormalizer.encodeYahooPathSymbol("^XNDX"))
        assertEquals("%5EGSPC", YahooQuoteNormalizer.encodeYahooPathSymbol("^GSPC"))
        assertEquals("%5EDJI", YahooQuoteNormalizer.encodeYahooPathSymbol("^DJI"))
        assertEquals("%5ERUT", YahooQuoteNormalizer.encodeYahooPathSymbol("^RUT"))
        assertEquals("NQ%3DF", YahooQuoteNormalizer.encodeYahooPathSymbol("NQ=F"))
        // Already-encoded input MUST NOT double-encode (`%255E`)!
        assertEquals("%5ENDX", YahooQuoteNormalizer.encodeYahooPathSymbol("%5ENDX"))

        val url = "https://query1.finance.yahoo.com/v8/finance/chart/${YahooQuoteNormalizer.encodeYahooPathSymbol("^NDX")}?range=1y&interval=1d"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, url)
    }

    // =========================================================================
    // R6-05, R6-06, R6-07: Monthly Matrix Honest ^XNDX, Blank Gaps & Window-Scoped Stats
    // =========================================================================
    @Test
    fun r6_05_06_07_monthlyMatrixHonestXndxGapPreservationAndWindowScopedStats() {
        val svc = Round5MarketFeedService()

        // Round 6.1 Live-Audit Fix: Monthly matrix URL MUST use explicit period1=473385600..period2 (NEVER range=max!)
        val ndxUrl = svc.buildMonthlyMatrixUrl("^NDX", period2EpochSec = 1797465600L)
        assertFalse("Monthly matrix must NEVER send range=max (causes 3-month quarterly downgrade on Yahoo)", ndxUrl.contains("range=max"))
        assertTrue(ndxUrl.contains("/v8/finance/chart/%5ENDX?"))
        assertTrue(ndxUrl.contains("period1=473385600"))
        assertTrue(ndxUrl.contains("period2=1797465600"))
        assertTrue(ndxUrl.contains("interval=1mo"))
        assertTrue(ndxUrl.contains("includeAdjustedClose=true"))
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, ndxUrl)

        // Round 6.1 Live-Audit Fix: Hang Seng Tech queries live Yahoo ticker HSTECH.HK (keeps canonical code HSTECH!)
        val hstechEntry = Round5MarketFeedService.DEFAULT_INDEX_DIRECTORY.first { it.code == "HSTECH" }
        assertEquals("HSTECH.HK", hstechEntry.yahooSymbol)

        // R6-05: ^XNDX with only 1 bar -> UNAVAILABLE (never substituted with ^NDX/QQQ!)
        val oneBarJson = """{"chart":{"result":[{"timestamp":[1735603200],"indicators":{"adjclose":[{"adjclose":[100.0]}]}}]}}"""
        val unavail = svc.buildMonthlyMatrixFromYahooJson(
            symbol = "^XNDX",
            titleZh = "纳斯达克 100 全收益指数 (^XNDX)",
            titleEn = "Nasdaq-100 Total Return (^XNDX)",
            methodology = MatrixMethodology.TOTAL_RETURN,
            rawJson = oneBarJson,
        )
        assertEquals(DataQuality.UNAVAILABLE, unavail.dataQuality)
        assertTrue(unavail.rows.isEmpty())

        // R6-06 & R6-07: Window-scoped stats change dynamically across 5Y vs 10Y, and empty months return null (never 0!)
        val rows10Y = listOf(
            YearMonthlyReturnRow(2025, false, 1200, listOf(500, 300, null, null, null, null, null, null, null, null, null, null)),
            YearMonthlyReturnRow(2024, false, 1500, listOf(400, -100, null, null, null, null, null, null, null, null, null, null)),
            YearMonthlyReturnRow(2019, false, -800, listOf(-600, -400, null, null, null, null, null, null, null, null, null, null)),
            YearMonthlyReturnRow(2018, false, -500, listOf(-300, -200, null, null, null, null, null, null, null, null, null, null)),
        )
        val stats5Y = svc.computeStatsForRows(rows10Y.take(2), excludeInProgressMonth = null)
        val stats10Y = svc.computeStatsForRows(rows10Y, excludeInProgressMonth = null)

        // Jan in 5Y: [500, 400] -> upRate=100%; Jan in 10Y: [500, 400, -600, -300] -> upRate=50%!
        assertEquals(100, stats5Y[0].upRatePct)
        assertEquals(50, stats10Y[0].upRatePct)
        assertNotEquals(stats5Y[0].meanBps, stats10Y[0].meanBps)
        // Mar has 0 samples -> MUST return null (NEVER 0!)
        assertEquals(0, stats5Y[2].sampleCount)
        assertNull(stats5Y[2].upRatePct)
        assertNull(stats5Y[2].medianBps)
        assertNull(stats5Y[2].meanBps)
    }

    // =========================================================================
    // R6-08, R6-09: US Heatmap Decouples Daily % from Missing MarketCap & Never Mixes Units
    // =========================================================================
    @Test
    fun r6_08_09_heatmapDecouplesRealDailyChangeFromMissingCapsAndNeverMixesUnits() {
        val tiles = listOf(
            UsHeatmapQuoteTile(
                symbol = "NVDA",
                officialName = "NVIDIA Corp.",
                category = UsHeatmapCategory.TECH,
                monogram = "NV",
                weightBps = 900,
                priceScaled = 135_000_000L,
                changeBps = 245,
                isLive = true,
            ),
            UsHeatmapQuoteTile(
                symbol = "AAPL",
                officialName = "Apple Inc.",
                category = UsHeatmapCategory.TECH,
                monogram = "AA",
                weightBps = 850,
                priceScaled = 245_000_000L,
                changeBps = -110,
                isLive = true,
            ),
        )
        // R6-08: All market caps missing -> equal-weight fallback TRUE, real daily % STILL preserved!
        val allMissing = UsHeatmapModelBuilder.buildHotUsTiles(tiles, extendedQuotes = emptyMap(), isZh = true)
        val layoutMissing = SquarifiedTreemapLayout.computeGrouped(allMissing.map { it.input })
        assertTrue(layoutMissing.usedEqualWeightFallback)
        assertEquals(245, allMissing.first { it.input.id == "NVDA" }.input.changeBps)
        assertEquals(-110, allMissing.first { it.input.id == "AAPL" }.input.changeBps)

        // R6-09: Partial market cap (NVDA has $3.3T, AAPL missing) -> MUST NOT mix $3.3T USD with 850 bps!
        val partialQuotes = mapOf(
            "NVDA" to UsExtendedQuoteSnapshot(
                symbol = "NVDA",
                regularPrice = 135.0,
                regularChangeBps = 260,
                preMarketPrice = null,
                preMarketChangeBps = null,
                postMarketPrice = null,
                postMarketChangeBps = null,
                sessionState = ExtendedSessionState.REGULAR,
                degradedFromOvernight = false,
                marketCapUsd = 3_300_000_000_000.0,
                dataQuality = DataQuality.CONFIRMED,
            ),
        )
        val partial = UsHeatmapModelBuilder.buildHotUsTiles(tiles, extendedQuotes = partialQuotes, isZh = true)
        val layoutPartial = SquarifiedTreemapLayout.computeGrouped(partial.map { it.input })
        assertTrue("Partial marketCap must use equal-weight fallback instead of mixing USD cap & bps", layoutPartial.usedEqualWeightFallback)
        assertTrue(partial.all { it.input.areaWeight == null })
        assertEquals(260, partial.first { it.input.id == "NVDA" }.input.changeBps)
    }

    // =========================================================================
    // R6-10, R6-11: Polymarket Closed Filtering, Exact "Yes" Index & Sports Exclusion
    // =========================================================================
    @Test
    fun r6_10_11_polymarketFiltersClosedMarketsExtractsYesIndexAndExcludesSports() {
        val svc = PredictionMarketService()
        val json = """
            [
              {
                "id": "evt-fed",
                "slug": "fed-decision-in-december",
                "title": "Fed interest rate cut in December?",
                "endDate": "2026-12-18T19:00:00Z",
                "volume24hr": 5000000.0,
                "volume": 25000000.0,
                "tags": [{"slug": "fed"}],
                "markets": [
                  {
                    "id": "m-closed",
                    "groupItemTitle": "Already Settled 100%",
                    "closed": true,
                    "active": false,
                    "outcomes": "[\"Yes\", \"No\"]",
                    "outcomePrices": "[\"1.0\", \"0.0\"]",
                    "clobTokenIds": "[\"tok-closed\", \"tok-closed-no\"]"
                  },
                  {
                    "id": "m-reversed",
                    "groupItemTitle": "Cut 25 bps",
                    "closed": false,
                    "active": true,
                    "outcomes": "[\"No\", \"Yes\"]",
                    "outcomePrices": "[\"0.35\", \"0.65\"]",
                    "clobTokenIds": "[\"tok-no\", \"tok-yes\"]",
                    "oneDayPriceChange": 0.03
                  },
                  {
                    "id": "m-hold",
                    "groupItemTitle": "Hold Steady",
                    "closed": false,
                    "active": true,
                    "outcomes": "[\"No\", \"Yes\"]",
                    "outcomePrices": "[\"0.65\", \"0.35\"]",
                    "clobTokenIds": "[\"tok-hold-no\", \"tok-hold-yes\"]",
                    "oneDayPriceChange": -0.03
                  }
                ]
              },
              {
                "id": "evt-nba",
                "slug": "nba-champion-2026",
                "title": "Will Lakers win the NBA Finals?",
                "endDate": "2026-06-20T00:00:00Z",
                "volume24hr": 99000000.0,
                "volume": 99000000.0,
                "tags": [{"slug": "nba"}],
                "markets": [
                  {
                    "id": "m-nba",
                    "groupItemTitle": "Lakers",
                    "closed": false,
                    "active": true,
                    "outcomes": "[\"Yes\", \"No\"]",
                    "outcomePrices": "[\"0.25\", \"0.75\"]",
                    "clobTokenIds": "[\"tok-nba-yes\", \"tok-nba-no\"]"
                  }
                ]
              }
            ]
        """.trimIndent()
        val events = svc.parseGammaEventsJson(json)
        // Sports event excluded from finance list!
        assertEquals(1, events.size)
        val fed = events.single()
        // Closed sub-market (100%) excluded BEFORE sorting; only the 2 active sub-markets remain!
        assertEquals(2, fed.outcomes.size)
        assertTrue(fed.outcomes.none { it.label.contains("Settled") })
        val yesOut = fed.outcomes.first()
        // Reversed ["No", "Yes"] extracts exact Yes probability (6500 bps) & matching Yes token ("tok-yes")!
        assertEquals(6500, yesOut.impliedProbBps)
        assertEquals("tok-yes", yesOut.clobTokenId)
        assertNotNull("Offline Chinese title template expected", fed.titleZh)
    }

    // =========================================================================
    // R6-12, R6-13, R6-14: 13F Missing Prior/Current Honesty, Share vs Weight & Canonical 22
    // =========================================================================
    @Test
    fun r6_12_13_14_sec13FHonestMissingPriorMissingCurrentShareVsWeightAndCanonical22() {
        val svc = DisclosureDirectoryService()
        val catalog = svc.flagship22Institutions()
        assertEquals(22, catalog.size)
        val ciks = catalog.map { it.cik }.toSet()
        assertTrue("Canonical H&H CIK required", "0002046333" in ciks)
        assertTrue("Canonical Himalaya CIK required", "0001848138" in ciks)
        assertTrue("Canonical Greenwoods CIK required", "0001762304" in ciks)

        val inst = catalog.first()
        val currRows = listOf(
            DisclosureDirectoryService.Raw13FPosition("APPLE INC", "037833100", 100_000L, 100_000L),
            DisclosureDirectoryService.Raw13FPosition("MICROSOFT CORP", "594918104", 100_000L, 50_000L),
        )

        // R6-12: Missing prior quarter -> comparisonAvailable == false, ZERO fake NEW/EXITED counts!
        val noPrior = svc.compute13FDiff(
            institution = inst,
            latestFilingDate = "2026-11-14",
            latestReportPeriod = "2026-09-30",
            priorReportPeriod = null,
            latestRows = currRows,
            priorRows = null,
        )
        assertFalse(noPrior.comparisonAvailable)
        assertEquals(0, noPrior.newCount)
        assertEquals(0, noPrior.exitedCount)

        // R6-13: Missing current quarter -> DataQuality.UNAVAILABLE, ZERO fake EXITED counts!
        val noCurrent = svc.compute13FDiff(
            institution = inst,
            latestFilingDate = null,
            latestReportPeriod = null,
            priorReportPeriod = "2026-06-30",
            latestRows = emptyList(),
            priorRows = currRows,
        )
        assertEquals(DataQuality.UNAVAILABLE, noCurrent.dataQuality)
        assertEquals(0, noCurrent.exitedCount)

        // R6-14: Unchanged shares (100_000 -> 100_000) while portfolio weight jumped 20% -> 50% -> MUST be UNCHANGED!
        val priorForShareCheck = listOf(
            DisclosureDirectoryService.Raw13FPosition("APPLE INC", "037833100", 40_000L, 100_000L),
            DisclosureDirectoryService.Raw13FPosition("MICROSOFT CORP", "594918104", 160_000L, 50_000L),
        )
        val shareCheck = svc.compute13FDiff(
            institution = inst,
            latestFilingDate = "2026-11-14",
            latestReportPeriod = "2026-09-30",
            priorReportPeriod = "2026-06-30",
            latestRows = currRows,
            priorRows = priorForShareCheck,
        )
        val aapl = shareCheck.holdings.first { it.cusip == "037833100" }
        assertEquals("UNCHANGED", aapl.actionTag)
        assertEquals(0, aapl.shareChangePctX100)
        assertEquals(3000, aapl.weightDeltaBps) // 20% -> 50% (+30.00 ppt)

        // Strict PTR import rejects incomplete lines cleanly
        val ptrRes = svc.importPtrTextStrict("person,chamber,district,party,ticker,type,amountRange,date\nBadRowOnlyTwoCols,House\nJane Doe,House,CA-11,D,NVDA,Purchase,$50k-$100k,2026-11-01")
        assertEquals(1, ptrRes.imported.size)
        assertEquals(1, ptrRes.rejectedRowCount)
    }

    // =========================================================================
    // R6-15, R6-16: Core 7 Drawdown Zero-Rule Auto-Display & Null Drawdown Guard
    // =========================================================================
    @Test
    fun r6_15_16_core7DrawdownLoadsZeroRulesAndMissingDrawdownNeverMutatesState() {
        val core7 = setOf("NDX", "SPX", "DJI", "CSI300", "HSI", "HSTECH", "N225")
        val directoryCodes = Round5MarketFeedService.DEFAULT_INDEX_DIRECTORY.map { it.code.uppercase() }.toSet()
        assertTrue("All 7 core drawdown indices must exist in default directory", core7.all { it in directoryCodes })
        assertTrue("Default rules start disabled so user opts in per index", ProAlertsAndBriefEngine.defaultDrawdownRules().all { !it.enabled })

        val triggeredRule = ProAlertsAndBriefEngine.DrawdownAlertRule(
            id = "dd-ndx",
            symbol = "NDX",
            displayNameZh = "纳斯达克 100",
            displayNameEn = "Nasdaq-100",
            triggerDrawdownBps = -1000,
            rearmDrawdownBps = -500,
            enabled = true,
            state = ProAlertsAndBriefEngine.HysteresisState.TRIGGERED,
            lastTriggeredAtUtc = "2026-12-16T01:00:00Z",
        )
        val evalNull = ProAlertsAndBriefEngine.evaluateDrawdownRule(triggeredRule, null, "2026-12-17T01:00:00Z")
        assertFalse(evalNull.didFireNow)
        assertFalse(evalNull.didRearmNow)
        assertEquals("Missing drawdown must NEVER reset TRIGGERED -> ARMED", ProAlertsAndBriefEngine.HysteresisState.TRIGGERED, evalNull.updatedRule.state)
        assertEquals("2026-12-16T01:00:00Z", evalNull.updatedRule.lastTriggeredAtUtc)
    }

    // =========================================================================
    // R6-17, R6-18, R6-19, R6-20: QuickRecord Amount->Qty, Pending OTC Fund, Historical Date & Missing FX
    // =========================================================================
    @Test
    fun r6_17_18_19_20_quickRecordContinuousAmountToQtyPendingOtcFundSyncAndNoFake1to1Fx() = runBlocking {
        val server = MockWebServer().also { servers += it }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return if (p.startsWith("/v8/finance/chart/NVDA")) {
                    MockResponse().setBody(
                        """{"chart":{"result":[{"meta":{"currency":"USD","symbol":"NVDA","exchangeTimezoneName":"America/New_York","regularMarketPrice":10.00,"regularMarketTime":1734296400},"timestamp":[1734134400,1734296400],"indicators":{"quote":[{"close":[9.5,10.0]}]}}]}}""",
                    )
                } else {
                    MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        val baseUrl = server.url("").toString().trimEnd('/')
        val okClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 4_000L, 4_000L)
        val mockQuoteService = MarketQuoteService(
            marketCacheDbHelper = null,
            yahooProvider = YahooProvider(
                baseUrl = baseUrl,
                validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                client = okClient,
            ),
        )
        val container = newIsolatedContainer(quoteOverride = mockQuoteService)
        container.preferencesRepo.update { it.copy(baseCurrency = "CNY", allowOnlineSymbolSearch = false) }
        val acc = container.accountRepo.createAccount("Main", AccountType.BROKER, "CNY", TrackingMode.TRANSACTIONS_FULL, "Inst", true)
        val vm = QuickRecordViewModel(container)
        vm.refreshAccounts()
        awaitCondition { vm.uiState.value.accounts.isNotEmpty() }

        // R6-19: Empty search query returns emptyList() (zero bare recommendations!)
        vm.onSymbolSearchQueryChanged("")
        assertTrue(vm.uiState.value.symbolSearchResults.isEmpty())

        // R6-17: Continuous Amount -> Qty re-derivation on every keystroke ("1" -> "0.1", "10" -> "1", "100" -> "10")
        vm.updateField { it.copy(selectedAccountId = acc.id, eventType = "BUY", symbol = "NVDA", market = "US", currency = "USD") }
        vm.onUnitPriceChanged("10.00")
        vm.onAmountChanged("1")
        assertEquals("0.1", vm.uiState.value.quantityText)
        vm.onAmountChanged("10")
        assertEquals("1", vm.uiState.value.quantityText)
        vm.onAmountChanged("100")
        assertEquals("10", vm.uiState.value.quantityText)
        assertTrue(vm.uiState.value.isAutoCalculatedQuantity)

        // Mismatched manual qty * price vs amount rejected before saving!
        vm.onQuantityChanged("10")
        vm.onAmountChanged("999.00")
        vm.submit()
        awaitCondition { !vm.uiState.value.isSubmitting && vm.uiState.value.validationError != null }
        assertNull("Mismatched total must NOT commit", vm.uiState.value.lastCommittedEventId)

        // R6-19: Historical trade date NEVER auto-fills today's live price!
        vm.onBusinessDateChanged(LocalDate.now().minusDays(15).toString())
        vm.selectSearchResult(
            SymbolSearchResult(
                symbol = "NVDA",
                name = "NVIDIA Corp.",
                market = "US",
                exchange = "US",
                assetClass = "equity_us",
                currency = "USD",
                identityKey = "US:US:stock:NVDA",
                pinyinFull = "nvidia",
                pinyinInitials = "nvda",
            ),
        )
        awaitCondition { !vm.uiState.value.isFetchingReferencePrice }
        assertEquals("Historical date must leave unitPriceText blank instead of today's live price", "", vm.uiState.value.unitPriceText)

        // R6-18: Pending OTC fund BUY (lowercase "after_1500" + pendingConfirmation = true) -> FUND_SUBSCRIBE_PENDING + pending_confirm!
        val pendingOut = container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = LocalDate.now().toString(),
                currency = "CNY",
                symbol = "016532",
                market = "CN_OTC_FUND",
                assetName = "嘉实纳斯达克100ETF联接(QDII)A",
                quantityScaled = 100L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 1_500_000L,
                grossAmountMinor = 150_00L,
                cutoffWindow = "after_1500",
                pendingConfirmation = true,
                settleCashAutomatically = false,
            ),
        )
        val wireOpRow = container.ledgerDbHelper.readableDatabase.rawQuery(
            "SELECT op_type, payload_json FROM ledger_operations WHERE operation_id = ?",
            arrayOf(pendingOut.operationId),
        ).use { c ->
            assertTrue("Wire operation must be recorded", c.moveToFirst())
            c.getString(0) to c.getString(1)
        }
        assertEquals("FUND_SUBSCRIBE_PENDING", wireOpRow.first)
        assertTrue(wireOpRow.second.contains("\"pendingConfirmation\":true"))
        assertTrue(wireOpRow.second.contains("after_1500", ignoreCase = true))

        val posRow = container.ledgerRepo.listAllPositionEntries().first { it.eventId == pendingOut.eventId }
        assertEquals("pending_confirm", posRow.pendingStatus)
        val summaryAfterPending = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = LocalDate.now().toString(),
            baseCurrency = "CNY",
            accounts = container.accountRepo.listAccounts(includeArchived = false),
            assets = container.accountRepo.listAssets(),
            events = container.ledgerRepo.listAllEvents(),
            positionEntries = container.ledgerRepo.listAllPositionEntries(),
            cashEntries = container.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = container.accountRepo.listInstruments(),
        )
        assertTrue("Pending subscription MUST NOT inflate confirmed holding shares", summaryAfterPending.holdings.none { it.symbol == "016532" && it.quantityScaled > 0L })

        // R6-20: Missing cross-currency FX sets base_amount_minor == 0L (NEVER fake 1:1!)
        val usdNoFx = container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = LocalDate.now().toString(),
                currency = "USD",
                symbol = "AAPL",
                market = "US",
                assetName = "Apple Inc.",
                quantityScaled = 1L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 200_000_000L,
                grossAmountMinor = 200_00L,
                settleCashAutomatically = false,
            ),
        )
        val usdPos = container.ledgerRepo.listAllPositionEntries().first { it.eventId == usdNoFx.eventId }
        assertEquals("Missing USD/CNY FX MUST NOT project 1:1 baseAmountMinor", 0L, usdPos.baseAmountMinor)
    }

    // =========================================================================
    // R6-21, R6-22: Auto-SIP Rejects Spot / Estimate / Currency Mismatch & Settles Idempotently
    // =========================================================================
    @Test
    fun r6_21_22_autoSipRejectsSpotEstimateAndCurrencyMismatchIdempotently() {
        val asset = AssetRecord(
            id = "asset-1",
            instrumentId = "inst-016532",
            accountId = "acc-1",
            groupId = "grp-1",
            symbol = "016532",
            name = "嘉实纳斯达克100ETF联接(QDII)A",
            market = "CN_OTC_FUND",
            assetClass = "mutual_fund",
            currency = "CNY",
            quoteUnit = "unit_nav",
            includeInInvestment = true,
            archived = false,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )
        val plan = DcaPlanRecord(
            id = "sip-1",
            assetId = asset.id,
            accountId = "acc-1",
            amountMinor = 1000_00L,
            currency = "CNY",
            frequency = "daily_trading_day",
            dayOfPeriod = 1,
            nextRunDate = "2026-12-16",
            active = true,
            autoPostOnNav = true,
            lastSettledNavDate = null,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )
        fun quote(priceType: String, quality: String, currency: String) = QuoteSnapshotRecord(
            instrumentId = asset.instrumentId,
            source = "eastmoney",
            originalSymbol = "016532",
            market = "CN_OTC_FUND",
            currency = currency,
            priceUnit = "unit_nav",
            priceType = priceType,
            priceScaled = 2_000_000L, // 2.000000
            marketTradeDate = "2026-12-16",
            firstAvailableAt = "2026-12-16T14:00:00Z",
            fetchedAt = "2026-12-16T14:00:00Z",
            quality = quality,
        )

        val assetsMap = mapOf(asset.id to asset)

        // Rejects "spot" intraday quote
        assertTrue(
            AutoSipSettlementEngine.evaluateDueSettlements(
                plans = listOf(plan),
                assetsById = assetsMap,
                officialQuotesByInstrumentId = mapOf(asset.instrumentId to quote("spot", "confirmed", "CNY")),
                todayIso = "2026-12-16",
            ).isEmpty(),
        )

        // Rejects "reference_estimate" quality
        assertTrue(
            AutoSipSettlementEngine.evaluateDueSettlements(
                plans = listOf(plan),
                assetsById = assetsMap,
                officialQuotesByInstrumentId = mapOf(asset.instrumentId to quote("nav", "reference_estimate", "CNY")),
                todayIso = "2026-12-16",
            ).isEmpty(),
        )

        // Rejects currency mismatch (USD quote for CNY plan!)
        assertTrue(
            AutoSipSettlementEngine.evaluateDueSettlements(
                plans = listOf(plan),
                assetsById = assetsMap,
                officialQuotesByInstrumentId = mapOf(asset.instrumentId to quote("official_nav", "confirmed", "USD")),
                todayIso = "2026-12-16",
            ).isEmpty(),
        )

        // Accepts confirmed official NAV with matching currency & flags idempotent alreadySettled!
        val officialQuote = quote("official_nav", "confirmed", "CNY")
        val due = AutoSipSettlementEngine.evaluateDueSettlements(
            plans = listOf(plan),
            assetsById = assetsMap,
            officialQuotesByInstrumentId = mapOf(asset.instrumentId to officialQuote),
            todayIso = "2026-12-16",
        )
        assertEquals(1, due.size)
        assertFalse(due.single().alreadySettled)
        assertEquals(500L * MoneyMath.QTY_SCALE, due.single().computedSharesScaled) // 1000 / 2.00 = 500 shares

        val alreadySettledPlan = plan.copy(lastSettledNavDate = "2026-12-16")
        val rerun = AutoSipSettlementEngine.evaluateDueSettlements(
            plans = listOf(alreadySettledPlan),
            assetsById = assetsMap,
            officialQuotesByInstrumentId = mapOf(asset.instrumentId to officialQuote),
            todayIso = "2026-12-16",
        )
        assertTrue("Idempotent guard must flag alreadySettled=true on same navDate", rerun.all { it.alreadySettled })
    }

    // =========================================================================
    // R6-23, R6-24: Portfolio Risk Backtest Cashflow-Adjusted TWR & Point-in-Time No Future Leak
    // =========================================================================
    @Test
    fun r6_23_24_portfolioRiskBacktestCashflowAdjustedTwrAndNoFutureLeak() = runBlocking {
        // R6-23: Pure cash deposits (+10k each day) MUST produce 0 bps investment return!
        val pureDeposits = listOf(
            PortfolioRiskBacktestEngine.DatedPortfolioValue("2026-01-01", 10_000.0, 10_000.0),
            PortfolioRiskBacktestEngine.DatedPortfolioValue("2026-01-02", 20_000.0, 10_000.0),
            PortfolioRiskBacktestEngine.DatedPortfolioValue("2026-01-03", 30_000.0, 10_000.0),
        )
        val twrRes = PortfolioRiskBacktestEngine.evaluateWithCashFlows(
            methodology = PortfolioRiskBacktestEngine.BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO,
            snapshots = pureDeposits,
        )
        assertTrue(twrRes.isAvailable)
        assertEquals("Pure cash deposits must yield 0.00% investment return", 0, twrRes.cumulativeReturnBps)

        // R6-24: Adding a future quote MUST NOT mutate past point-in-time historical valuation!
        val container = newIsolatedContainer()
        container.preferencesRepo.update { it.copy(baseCurrency = "USD") }
        val acc = container.accountRepo.createAccount("US", AccountType.BROKER, "USD", TrackingMode.TRANSACTIONS_FULL, "Broker", true)
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-05",
                currency = "USD",
                symbol = "QQQ",
                market = "US",
                assetName = "Invesco QQQ Trust",
                quantityScaled = 10L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 500_000_000L,
                grossAmountMinor = 5_000_00L,
                settleCashAutomatically = false,
            ),
        )
        val asset = container.accountRepo.listAssets().single()
        val histPastOnly = mapOf(
            asset.instrumentId to listOf(
                QuoteHistoryRecord(
                    id = "qh-1",
                    instrumentId = asset.instrumentId,
                    marketTradeDate = "2026-01-10",
                    firstAvailableAt = "2026-01-10T21:00:00Z",
                    priceScaled = 510_000_000L,
                    currency = "USD",
                    priceUnit = "share",
                    source = "yahoo",
                ),
            ),
        )
        val histWithFuture = mapOf(
            asset.instrumentId to (histPastOnly[asset.instrumentId]!! + QuoteHistoryRecord(
                id = "qh-2",
                instrumentId = asset.instrumentId,
                marketTradeDate = "2026-02-01",
                firstAvailableAt = "2026-02-01T21:00:00Z",
                priceScaled = 1_020_000_000L,
                currency = "USD",
                priceUnit = "share",
                source = "yahoo",
            )),
        )
        val accounts = container.accountRepo.listAccounts(includeArchived = false)
        val assets = container.accountRepo.listAssets()
        val events = container.ledgerRepo.listAllEvents()
        val pos = container.ledgerRepo.listAllPositionEntries()
        val cash = container.ledgerRepo.listAllCashEntries()
        val instruments = container.accountRepo.listInstruments()

        val snapBeforeFuture = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-10",
            baseCurrency = "USD",
            accounts = accounts,
            assets = assets,
            events = events,
            positionEntries = pos,
            cashEntries = cash,
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            historicalQuotesByInstrument = histPastOnly,
            asOfTimestampUtc = "2026-01-10T23:59:59Z",
            instruments = instruments,
        )
        val snapAfterFuture = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-10",
            baseCurrency = "USD",
            accounts = accounts,
            assets = assets,
            events = events,
            positionEntries = pos,
            cashEntries = cash,
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            historicalQuotesByInstrument = histWithFuture,
            asOfTimestampUtc = "2026-01-10T23:59:59Z",
            instruments = instruments,
        )
        assertEquals(510_000L, snapBeforeFuture.totalAssetsBaseMinor)
        assertEquals("Future quote MUST NOT alter past replay valuation", snapBeforeFuture.totalAssetsBaseMinor, snapAfterFuture.totalAssetsBaseMinor)
    }

    // =========================================================================
    // R6-25: Default Watchlist Starts Empty & Stays Empty After Clear
    // =========================================================================
    @Test
    fun r6_25_watchlistStartsEmptyAndStaysEmptyAfterClearAndRestart() = runBlocking {
        val container = newIsolatedContainer()
        val prefs = container.preferencesRepo
        assertTrue("Fresh watchlist must start EMPTY", prefs.listCustomWatchlistEntries().isEmpty())
        assertTrue(prefs.listCustomWatchlistCodes().isEmpty())

        prefs.saveCustomWatchlistEntries(
            listOf(PreferencesRepository.WatchlistEntry("QQQ", "Invesco QQQ Trust", "US", "etf", "USD")),
        )
        assertEquals(1, prefs.listCustomWatchlistEntries().size)

        prefs.saveCustomWatchlistEntries(emptyList())
        assertTrue("Clearing watchlist must persist empty array and never re-seed defaults", prefs.listCustomWatchlistEntries().isEmpty())
    }

    // =========================================================================
    // R6-26: Canonical 52-Fund QDII Catalog & jjfl Parser (NEVER Fake "不限额"!)
    // =========================================================================
    @Test
    fun r6_26_canonical52QdiiCatalogAndJjflParserNeverFakesUnlimited() {
        val catalog = QdiiQuotaAndDisclosureFetcher.curatedQdiiQuotaItems()
        assertEquals(52, catalog.size)
        val byCode = catalog.associateBy { it.fundCode }
        assertTrue(byCode["016532"]!!.fundName.contains("嘉实"))
        assertTrue(byCode["019547"]!!.fundName.contains("招商"))
        assertTrue(byCode["016453"]!!.fundName.contains("南方") && byCode["016453"]!!.fundName.contains("C"))
        assertTrue(byCode["017641"]!!.fundName.contains("摩根标普500") && byCode["017641"]!!.currency == "CNY")
        assertTrue(byCode["161116"]!!.fundName.contains("易方达黄金"))
        assertTrue(byCode["021539"]!!.fundName.contains("华安法国CAC40"))
        assertTrue(
            "Catalog MUST hold zero static fake limits or returns",
            catalog.all { it.dailyLimitMinor == null && it.ytdReturnBps == null && it.oneYearReturnBps == null && !it.isConfirmedUnlimited },
        )

        val fetcher = QdiiQuotaAndDisclosureFetcher(nowProvider = { Instant.parse("2026-12-17T02:00:00Z") })

        // Exact 5.00元 cap parsed from jjfl HTML
        val gf = byCode["270042"]!!
        val jjfl5Yuan = """<table><tr><th>申购状态</th><td>限大额</td><th>日累计申购限额</th><td>5.00元</td></tr></table>"""
        val parsed5 = fetcher.parseJjflQuotaHtml(gf, jjfl5Yuan)
        assertNotNull(parsed5)
        assertEquals(QdiiQuotaStatus.LIMITED, parsed5!!.status)
        assertEquals(500L, parsed5.dailyLimitMinor)
        assertTrue(parsed5.limitVerified)
        assertFalse(parsed5.isConfirmedUnlimited)

        // Generic "开放申购" without explicit unlimited confirmation -> MUST NOT claim "不限额"!
        val jjflOpenUnknown = """<table><tr><th>申购状态</th><td>开放申购</td><th>日累计申购限额</th><td>--</td></tr></table>"""
        val parsedOpen = fetcher.parseJjflQuotaHtml(byCode["017641"]!!, jjflOpenUnknown)
        assertNotNull(parsedOpen)
        assertEquals(QdiiQuotaStatus.OPEN, parsedOpen!!.status)
        assertFalse(parsedOpen.limitVerified)
        assertFalse(parsedOpen.isConfirmedUnlimited)
        assertTrue(parsedOpen.limitChangedNoticeZh!!.contains("待核实"))
        assertFalse(parsedOpen.limitChangedNoticeZh.contains("不限额"))
    }

    // =========================================================================
    // R6-27: Nasdaq Earnings Sorts by MarketCap Desc & Never Fabricates Exact Time
    // =========================================================================
    @Test
    fun r6_27_nasdaqEarningsSortsByMarketCapDescAndNeverFabricatesExactTime() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val svc = MarketRadarService(context = ctx)
        val json = """
            {
              "data": {
                "rows": [
                  {"symbol": "AACG", "name": "ATA Creativity", "time": "time-pre-market", "marketCap": "$12,500,000"},
                  {"symbol": "NVDA", "name": "NVIDIA Corp.", "time": "time-after-hours", "marketCap": "$3,450,000,000,000"},
                  {"symbol": "AAPL", "name": "Apple Inc.", "time": "time-not-supplied", "marketCap": "$3,200,000,000,000"}
                ]
              }
            }
        """.trimIndent()
        val parsed = svc.parseNasdaqEarningsCalendarJson("2026-12-18", json)
        assertEquals(3, parsed.size)
        assertEquals("NVDA", parsed[0].symbol)
        assertEquals("AAPL", parsed[1].symbol)
        assertEquals("AACG", parsed[2].symbol)
        assertTrue(
            "BMO/AMC earnings without exact release timestamp must have verified=false and startEpochMs=null",
            parsed.all { !it.verified && it.startEpochMs == null },
        )
    }

    // =========================================================================
    // R6-28: Privacy Canary `8362517` Zero-Leak on Oversell Error
    // =========================================================================
    @Test
    fun r6_28_privacyCanary8362517ZeroLeakOnOversellError() = runBlocking {
        val container = newIsolatedContainer()
        val acc = container.accountRepo.createAccount("Canary", AccountType.BROKER, "USD", TrackingMode.TRANSACTIONS_FULL, "Inst", true)
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "OPENING_POSITION",
                businessDate = "2026-12-01",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                assetName = "NVIDIA Corp.",
                quantityScaled = 836_251_700_000L, // 8362.517 shares
                unitPriceScaled = 100_000_000L,
                grossAmountMinor = 836_251_70L,
            ),
        )
        val err = runCatching {
            container.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "SELL",
                    businessDate = "2026-12-02",
                    currency = "USD",
                    symbol = "NVDA",
                    market = "US",
                    assetName = "NVIDIA Corp.",
                    quantityScaled = 900_000_000_000L, // 9000 shares (> held)
                    unitPriceScaled = 100_000_000L,
                    grossAmountMinor = 900_000_00L,
                ),
            )
        }.exceptionOrNull()
        assertNotNull("Oversell must be rejected", err)
        val msg = err!!.message.orEmpty()
        assertFalse("Oversell error must NEVER leak held quantity canary: $msg", msg.contains("8362") || msg.contains("8362517"))
    }

    // =========================================================================
    // R6-29: Full Passive Index-Equivalence Look-Through & Overlap (Addendum #2)
    // =========================================================================
    @Test
    fun r6_29_fullPassiveIndexEquivalenceLookthroughAndOverlap() {
        val top10Only = listOf(
            DisclosedStockPosition("NVDA", "NVIDIA Corp.", "US", 900, sector = "SEMICONDUCTORS", region = "US"),
            DisclosedStockPosition("AAPL", "Apple Inc.", "US", 850, sector = "TECHNOLOGY", region = "US"),
            DisclosedStockPosition("MSFT", "Microsoft Corp.", "US", 800, sector = "TECHNOLOGY", region = "US"),
            DisclosedStockPosition("AMZN", "Amazon.com", "US", 550, sector = "CONSUMER_DISCRETIONARY", region = "US"),
            DisclosedStockPosition("AVGO", "Broadcom", "US", 500, sector = "SEMICONDUCTORS", region = "US"),
            DisclosedStockPosition("META", "Meta", "US", 600, sector = "COMMUNICATION", region = "US"),
        ) // sum = 4_200 bps (~42% Top-10 subset)

        // 1. 513100 (ETF) <-> QQQ (ETF) == 10_000 bps (100.0%), matchedIndexKey == "NASDAQ_100", even with only 42% Top-10!
        val etf513100 = FundHoldingSet("513100", "国泰纳斯达克100ETF", coverageBps = 4_200, holdings = top10Only)
        val etfQqq = FundHoldingSet("QQQ", "Invesco QQQ Trust", coverageBps = 4_200, holdings = top10Only)
        val feeder016532 = FundHoldingSet("016532", "嘉实纳斯达克100ETF联接(QDII)A", coverageBps = 4_200, holdings = top10Only)

        val mEtfPair = FundLookthroughAndOverlapEngine.computeOverlapMatrix(listOf(etf513100, etfQqq))
        val pairEtf = mEtfPair.pairs.single()
        assertEquals(10_000, pairEtf.overlapBps)
        assertTrue(pairEtf.isFullIndexEquivalence)
        assertEquals(IndexEquivalenceResolver.KEY_NASDAQ_100, pairEtf.matchedIndexKey)

        // 2. 513100 (ETF) <-> 016532 (联接基金) == 9_500 bps (95.0%), NOT ~42%!
        val mFeederPair = FundLookthroughAndOverlapEngine.computeOverlapMatrix(listOf(etf513100, feeder016532))
        val pairFeeder = mFeederPair.pairs.single()
        assertEquals(9_500, pairFeeder.overlapBps)
        assertTrue(pairFeeder.isFullIndexEquivalence)
        assertEquals(IndexEquivalenceResolver.KEY_NASDAQ_100, pairFeeder.matchedIndexKey)

        // 3. Strict Exclusions: Active equity (017436), Equal-Weight (096001), Leveraged (TQQQ), Covered-Call (QYLD), Gold Theme (161116)
        assertNull("017436 active stock fund MUST NOT match passive NASDAQ_100", IndexEquivalenceResolver.resolve("017436", "华宝纳斯达克精选股票发起式(QDII)A"))
        assertNull("096001 equal-weight fund MUST NOT match cap-weighted SP_500", IndexEquivalenceResolver.resolve("096001", "大成标普500等权重指数(QDII)A"))
        assertNull("TQQQ 3x leveraged ETF MUST NOT match 1x NASDAQ_100", IndexEquivalenceResolver.resolve("TQQQ", "ProShares UltraPro QQQ"))
        assertNull("QYLD covered-call ETF MUST NOT match 1x NASDAQ_100", IndexEquivalenceResolver.resolve("QYLD", "Global X Nasdaq 100 Covered Call ETF"))
        assertNull("161116 active gold theme MUST NOT match physical GOLD_SPOT", IndexEquivalenceResolver.resolve("161116", "易方达黄金主题人民币A"))

        // 4. Portfolio Look-Through of 513100 (50%) + QQQ (50%) -> 100% unified NASDAQ_100 & ZERO opaque "未披露" gap!
        fun makeHolding(id: String, sym: String, name: String, market: String, assetClass: String, mv: Long) = ComputedHolding(
            assetId = id, accountId = "acc-1", instrumentId = "$market:$sym", symbol = sym, name = name,
            market = market, assetClass = assetClass, currency = "CNY", includeInInvestment = true,
            quantityScaled = 100L * MoneyMath.QTY_SCALE, costBasisNativeMinor = mv, costBasisBaseMinor = mv,
            avgCostUnitPriceScaled = 1_000_000L, marketPriceScaled = 1_000_000L, prevClosePriceScaled = 1_000_000L,
            marketValueNativeMinor = mv, marketValueBaseMinor = mv, unrealizedPnlBaseMinor = 0L,
            unrealizedPricePnlBaseMinor = 0L, unrealizedFxPnlBaseMinor = 0L, returnBps = 0, dailyPnlBaseMinor = 0L,
            realizedPricePnlBaseMinor = 0L, realizedFxPnlBaseMinor = 0L, dividendGrossBaseMinor = 0L,
            uncapitalizedFeeBaseMinor = 0L, missingPrice = false, missingFx = false,
        )

        val passiveSummary = PortfolioValuationSummary(
            scope = PortfolioScope.INVESTMENT, asOfDate = "2026-12-17", baseCurrency = "CNY",
            holdings = listOf(
                makeHolding("h1", "513100", "国泰纳斯达克100ETF", "CN_ETF", "etf", 500_000L),
                makeHolding("h2", "QQQ", "Invesco QQQ Trust", "US", "etf", 500_000L),
            ),
            cashBuckets = emptyList(), totalHoldingsMarketValueBaseMinor = 1_000_000L, totalCashBaseMinor = 0L,
            totalAssetsBaseMinor = 1_000_000L, totalLiabilitiesBaseMinor = 0L, netWorthBaseMinor = 1_000_000L,
            dailyPnlBaseMinor = 0L, dailyReturnBps = 0, realizedPnlBaseMinor = 0L, unrealizedPnlBaseMinor = 0L,
            dividendInterestBaseMinor = 0L, feesAndTaxBaseMinor = 0L, netCashInflowBaseMinor = 1_000_000L,
            trueInvestableCashBaseMinor = 0L, missingPriceSymbols = emptyList(), missingFxCurrencies = emptyList(),
            quarantinedBucketKeys = emptySet(),
        )
        val disc513100 = FundTopHoldingsDisclosure("513100", "国泰纳斯达克100ETF", "2026Q3", "2026-09-30", 4_200, top10Only)
        val passiveComp = PortfolioCompositionEngine.compute(passiveSummary, disclosures = listOf(disc513100), isZh = true)
        assertEquals(1, passiveComp.unifiedIndexExposures.size)
        val ndxGroup = passiveComp.unifiedIndexExposures.single()
        assertEquals(IndexEquivalenceResolver.KEY_NASDAQ_100, ndxGroup.indexKey)
        assertEquals(10_000, ndxGroup.effectiveIndexExposureBps)
        assertEquals(listOf("513100", "QQQ"), ndxGroup.holdingSymbols)
        assertTrue(
            "Passive 513100 + QQQ look-through must have ZERO opaque __undisclosed__ slice",
            passiveComp.byLookthrough.none { it.key == "__undisclosed__" },
        )
        assertTrue(
            "Remaining index weight must be labeled as full passive index tail",
            passiveComp.byLookthrough.any { it.key == "__index_tail_NASDAQ_100__" },
        )

        // 5. Active fund 017436 (42% disclosed Top-10) MUST stay out of unifiedIndexExposures & show 58% explicit "__undisclosed__"!
        val activeSummary = passiveSummary.copy(
            holdings = listOf(
                makeHolding("h3", "017436", "华宝纳斯达克精选股票发起式(QDII)A", "CN_OTC_FUND", "mutual_fund", 1_000_000L),
            ),
        )
        val disc017436 = FundTopHoldingsDisclosure("017436", "华宝纳斯达克精选股票发起式(QDII)A", "2026Q3", "2026-09-30", 4_200, top10Only)
        val activeComp = PortfolioCompositionEngine.compute(activeSummary, disclosures = listOf(disc017436), isZh = true)
        assertTrue("Active fund must NOT produce unified passive index group", activeComp.unifiedIndexExposures.isEmpty())
        val undisSlice = activeComp.byLookthrough.firstOrNull { it.key == "__undisclosed__" }
        assertNotNull("Active fund with 42% Top-10 MUST surface explicit 58% undisclosed slice", undisSlice)
        assertEquals(5_800, undisSlice!!.weightBps)
    }
}
