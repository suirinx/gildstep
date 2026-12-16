package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.MajorIndexSnapshot
import io.github.suirinx.gildstep.domain.analytics.PortfolioRiskBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.domain.analytics.SquarifiedTreemapLayout
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.MatrixMethodology
import io.github.suirinx.gildstep.market.PredictionCategory
import io.github.suirinx.gildstep.market.PredictionMarketService
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.SocialSentimentService
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.notifications.LiveValuationNotificationManager
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Round 5 Batch 4 + Batch 5 Android Automated Verification Suite:
 * 1. Strict `MARKET_INTEL_POLICY` host isolation (ApeWisdom, Reddit, X, SEC, Congress PTR, Polymarket)
 * 2. Squarified Treemap proportional area sizing + explicit equal-weight fallback flag (Pro P10)
 * 3. Portfolio Risk & Backtest engine (`ACTUAL_HISTORICAL_PORTFOLIO` vs `CURRENT_WEIGHTS_SIMULATION`,
 *    anti-lookahead disclaimer, Max Drawdown depth/peak/trough/recovery, CAGR, Vol, Sharpe) (Pro P9)
 * 4. Outage-immune QDII quota change detector (`UNAVAILABLE` never creates bogus alerts) (Pro P5)
 * 5. 52W/Peak Drawdown Hysteresis state machine (`ARMED -> TRIGGERED -> REARMED`) (Pro P6)
 * 6. Idempotent Disclosure Inbox merge by `filingId` (Pro P7)
 * 7. Polymarket read-only Gamma/CLOB parser + UTC+8 Beijing deadlines
 * 8. Multi-channel Social Sentiment parser + Android Keystore `SecretCipher` token encryption & log redaction
 * 9. 22-institution 13F directory, `13F-NT` exclusion, XXE-safe XML parsing, separate share % vs weight ppt diff,
 *    and compliant JSON/CSV PTR import
 * 10. `^XNDX` Monthly Matrix gap preservation, CNN 1Y Fear & Greed parser, EastMoney F10 multi-quarter parser
 * 11. Pro P11 Ongoing Live Valuation Notification, Morning Daily Brief & Glance Widget Privacy Canary `8362517` zero-leak
 * 12. SQLite persistence round-trips across Batch 4–5 preferences
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round5Batch4And5AndroidTest {

    private val containers = mutableListOf<GildstepAppContainer>()
    private val dbNames = mutableListOf<String>()
    private val tempDirs = mutableListOf<File>()

    @After
    fun tearDown() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        containers.forEach { runCatching { it.close() } }
        containers.clear()
        dbNames.forEach { runCatching { ctx.deleteDatabase(it) } }
        dbNames.clear()
        tempDirs.forEach { runCatching { it.deleteRecursively() } }
        tempDirs.clear()
    }

    private suspend fun newIsolatedContainer(): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "r5b45_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "r5b45c_$db"
        dbNames += db
        dbNames += cache
        val container = GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.boot()
        return container
    }

    // -------------------------------------------------------------------------
    // 1. Network Policies Isolation
    // -------------------------------------------------------------------------
    @Test
    fun networkPoliciesIsolateMarketIntelHostsStrictly() {
        val intelUrls = listOf(
            "https://apewisdom.io/api/v1/filter/all-stocks/page/1",
            "https://oauth.reddit.com/r/wallstreetbets/hot",
            "https://api.x.com/2/tweets/search/recent?query=NVDA",
            "https://api.twitter.com/2/tweets/search/recent?query=NVDA",
            "https://data.sec.gov/submissions/CIK0001067983.json",
            "https://www.sec.gov/Archives/edgar/data/1067983/index.json",
            "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
            "https://gamma-api.polymarket.com/events?active=true",
            "https://clob.polymarket.com/prices-history?market=abc",
            "https://disclosures-clerk.house.gov/FinancialDisclosure",
            "https://efdsearch.senate.gov/search/",
            "https://api.stocktwits.com/api/2/streams/symbol/NVDA.json",
        )
        for (url in intelUrls) {
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url)
            try {
                NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, url)
                fail("Expected MARKET_QUOTE_POLICY to reject intel host: $url")
            } catch (_: NetworkPolicyViolationException) {
                // expected
            }
            try {
                NetworkPolicies.assertOutboundUrl(NetworkPolicyId.GOOGLE_DRIVE_POLICY, url)
                fail("Expected GOOGLE_DRIVE_POLICY to reject intel host: $url")
            } catch (_: NetworkPolicyViolationException) {
                // expected
            }
        }
    }

    // -------------------------------------------------------------------------
    // 2. Squarified Treemap Layout (Pro P10)
    // -------------------------------------------------------------------------
    @Test
    fun squarifiedTreemapScalesProportionallyAndFlagsFallback() {
        val items = listOf(
            SquarifiedTreemapLayout.TreemapInputItem("NVDA", "NVDA", "Tech", 3_400_000_000_000.0, 240),
            SquarifiedTreemapLayout.TreemapInputItem("AAPL", "AAPL", "Tech", 3_200_000_000_000.0, 110),
            SquarifiedTreemapLayout.TreemapInputItem("AMD", "AMD", "Tech", 200_000_000_000.0, -85),
            SquarifiedTreemapLayout.TreemapInputItem("JPM", "JPM", "Finance", 700_000_000_000.0, 45),
        )
        val res = SquarifiedTreemapLayout.computeGrouped(items)
        assertFalse("Real market caps must NOT flag equal-weight fallback", res.usedEqualWeightFallback)
        assertEquals(4, res.rects.size)
        assertEquals(2, res.groups.size)

        val nvdaArea = res.rects.first { it.item.id == "NVDA" }.let { it.width * it.height }
        val amdArea = res.rects.first { it.item.id == "AMD" }.let { it.width * it.height }
        assertTrue("NVDA area ($nvdaArea) must vastly exceed AMD area ($amdArea)", nvdaArea > amdArea * 10f)
        for (r in res.rects) {
            assertTrue("Normalized x in [0,1]", r.x >= -0.001f && r.x + r.width <= 1.001f)
            assertTrue("Normalized y in [0,1]", r.y >= -0.001f && r.y + r.height <= 1.001f)
            assertTrue("Positive dimensions", r.width > 0f && r.height > 0f)
        }

        // Fallback honesty when weights are absent
        val unWeighted = items.map { it.copy(areaWeight = null) }
        val fallbackRes = SquarifiedTreemapLayout.computeFlat(unWeighted)
        assertTrue("Missing weights must set usedEqualWeightFallback = true", fallbackRes.usedEqualWeightFallback)
        assertEquals(0, fallbackRes.weightedCoverageCount)
    }

    // -------------------------------------------------------------------------
    // 3. Portfolio Risk & Backtest Engine (Pro P9)
    // -------------------------------------------------------------------------
    @Test
    fun portfolioRiskBacktestSeparatesActualVsSimulationAndComputesMaxDrawdown() {
        // Peak 120 -> Trough 90 (-25% = -2500 bps) -> Recovery 126
        val navSeries = listOf(
            "2026-01-01" to 100.0,
            "2026-02-01" to 120.0,
            "2026-03-01" to 90.0,
            "2026-04-01" to 108.0,
            "2026-05-01" to 126.0,
        )
        val benchSeries = listOf(
            "2026-01-01" to 500.0,
            "2026-02-01" to 520.0,
            "2026-03-01" to 510.0,
            "2026-04-01" to 530.0,
            "2026-05-01" to 550.0,
        )

        val actual = PortfolioRiskBacktestEngine.evaluate(
            methodology = PortfolioRiskBacktestEngine.BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO,
            portfolioNavSeries = navSeries,
            benchmarkSeries = benchSeries,
            benchmarkCode = "NDX",
        )
        assertTrue(actual.isAvailable)
        assertEquals(PortfolioRiskBacktestEngine.ACTUAL_DISCLAIMER_ZH, actual.disclaimerZh)
        assertEquals(100.0, actual.series.first().portfolioIndex, 0.001)
        assertEquals(100.0, actual.series.first().benchmarkIndex ?: -1.0, 0.001)
        assertEquals(2600, actual.cumulativeReturnBps) // +26.00%
        assertEquals(1000, actual.benchmarkReturnBps) // +10.00%
        assertEquals(-2500, actual.maxDrawdown.depthBps) // (90-120)/120 = -25.00%
        assertEquals("2026-02-01", actual.maxDrawdown.peakDate)
        assertEquals("2026-03-01", actual.maxDrawdown.troughDate)
        assertEquals("2026-05-01", actual.maxDrawdown.recoveryDate)
        assertTrue("Annualized vol should be positive", actual.annualizedVolatilityBps > 0)
        assertNotNull(actual.trackingErrorBps)
        assertNotNull(actual.informationRatioX100)

        val sim = PortfolioRiskBacktestEngine.evaluate(
            methodology = PortfolioRiskBacktestEngine.BacktestMethodology.CURRENT_WEIGHTS_SIMULATION,
            portfolioNavSeries = navSeries,
            benchmarkSeries = benchSeries,
        )
        assertEquals(PortfolioRiskBacktestEngine.SIMULATION_DISCLAIMER_ZH, sim.disclaimerZh)
        assertTrue("Simulation disclaimer must warn about lookahead bias", sim.disclaimerEn.contains("lookahead"))

        // Graceful unavailable when < 2 points
        val tooShort = PortfolioRiskBacktestEngine.evaluate(
            methodology = PortfolioRiskBacktestEngine.BacktestMethodology.ACTUAL_HISTORICAL_PORTFOLIO,
            portfolioNavSeries = listOf("2026-05-01" to 100.0),
        )
        assertFalse(tooShort.isAvailable)
        assertNotNull(tooShort.unavailableReasonZh)
    }

    // -------------------------------------------------------------------------
    // 4. Outage-Immune QDII Quota Change Detector (Pro P5)
    // -------------------------------------------------------------------------
    @Test
    fun qdiiQuotaChangeDetectorIsOutageImmuneAndFiresOnRealChange() {
        val watched = setOf("016532")
        fun quota(status: QdiiQuotaStatus, limit: Long?, dq: DataQuality) = QdiiQuotaItem(
            fundCode = "016532",
            fundName = "华泰柏瑞纳斯达克100ETF联接A",
            fundNameEn = "Huatai-PineBridge Nasdaq-100 Feeder A",
            category = QdiiCategory.NASDAQ100,
            status = status,
            dailyLimitMinor = limit,
            currency = "CNY",
            updatedDate = "2026-12-16",
            proxySymbol = "NDX",
            dataQuality = dq,
        )

        // Step 1: First confirmed snapshot = SUSPENDED -> baseline stored, 0 alerts
        val (mem1, alerts1) = ProAlertsAndBriefEngine.detectQdiiQuotaChanges(
            watchedFundCodes = watched,
            previousMemory = emptyMap(),
            latestQuotas = listOf(quota(QdiiQuotaStatus.SUSPENDED, 0L, DataQuality.CONFIRMED)),
            nowUtc = "2026-12-16T01:00:00Z",
        )
        assertTrue(alerts1.isEmpty())
        assertEquals("SUSPENDED", mem1["016532"]?.lastConfirmedStatus)

        // Step 2: Network outage returns UNAVAILABLE -> MUST NOT overwrite memory or fire alert!
        val (mem2, alerts2) = ProAlertsAndBriefEngine.detectQdiiQuotaChanges(
            watchedFundCodes = watched,
            previousMemory = mem1,
            latestQuotas = listOf(quota(QdiiQuotaStatus.OPEN, null, DataQuality.UNAVAILABLE)),
            nowUtc = "2026-12-16T02:00:00Z",
        )
        assertTrue("Outage must NEVER fire alert", alerts2.isEmpty())
        assertEquals("Memory must preserve last confirmed SUSPENDED across outage", "SUSPENDED", mem2["016532"]?.lastConfirmedStatus)

        // Step 3: Network recovers, still SUSPENDED -> 0 false alerts!
        val (mem3, alerts3) = ProAlertsAndBriefEngine.detectQdiiQuotaChanges(
            watchedFundCodes = watched,
            previousMemory = mem2,
            latestQuotas = listOf(quota(QdiiQuotaStatus.SUSPENDED, 0L, DataQuality.CONFIRMED)),
            nowUtc = "2026-12-16T03:00:00Z",
        )
        assertTrue("Recovery to unchanged SUSPENDED must fire 0 alerts", alerts3.isEmpty())

        // Step 4: Genuine change SUSPENDED -> OPEN -> fires exactly 1 alert!
        val (mem4, alerts4) = ProAlertsAndBriefEngine.detectQdiiQuotaChanges(
            watchedFundCodes = watched,
            previousMemory = mem3,
            latestQuotas = listOf(quota(QdiiQuotaStatus.OPEN, null, DataQuality.CONFIRMED)),
            nowUtc = "2026-12-16T04:00:00Z",
        )
        assertEquals(1, alerts4.size)
        assertEquals("SUSPENDED", alerts4.first().previousStatus)
        assertEquals("OPEN", alerts4.first().currentStatus)
        assertEquals("OPEN", mem4["016532"]?.lastConfirmedStatus)
    }

    // -------------------------------------------------------------------------
    // 5. 52W Drawdown Hysteresis State Machine (Pro P6)
    // -------------------------------------------------------------------------
    @Test
    fun drawdownHysteresisFiresOnceAndRearmsAfterRebound() {
        val rule0 = ProAlertsAndBriefEngine.DrawdownAlertRule(
            id = "dd-ndx-10",
            symbol = "NDX",
            displayNameZh = "纳斯达克 100",
            displayNameEn = "Nasdaq-100",
            triggerDrawdownBps = -1000,
            rearmDrawdownBps = -500,
            state = ProAlertsAndBriefEngine.HysteresisState.ARMED,
        )

        // Mild -7% -> stays ARMED, does not fire
        val e1 = ProAlertsAndBriefEngine.evaluateDrawdownRule(rule0, -700, "2026-12-16T01:00:00Z")
        assertFalse(e1.didFireNow)
        assertEquals(ProAlertsAndBriefEngine.HysteresisState.ARMED, e1.updatedRule.state)

        // Drops to -11% -> fires ONCE and transitions to TRIGGERED
        val e2 = ProAlertsAndBriefEngine.evaluateDrawdownRule(e1.updatedRule, -1100, "2026-12-16T02:00:00Z")
        assertTrue(e2.didFireNow)
        assertEquals(ProAlertsAndBriefEngine.HysteresisState.TRIGGERED, e2.updatedRule.state)

        // Drops deeper to -12.5% -> stays TRIGGERED, does NOT spam!
        val e3 = ProAlertsAndBriefEngine.evaluateDrawdownRule(e2.updatedRule, -1250, "2026-12-16T03:00:00Z")
        assertFalse(e3.didFireNow)
        assertFalse(e3.didRearmNow)
        assertEquals(ProAlertsAndBriefEngine.HysteresisState.TRIGGERED, e3.updatedRule.state)

        // Rebounds to -4.0% (>= -5.0% rearm) -> transitions back to ARMED
        val e4 = ProAlertsAndBriefEngine.evaluateDrawdownRule(e3.updatedRule, -400, "2026-12-16T04:00:00Z")
        assertFalse(e4.didFireNow)
        assertTrue(e4.didRearmNow)
        assertEquals(ProAlertsAndBriefEngine.HysteresisState.ARMED, e4.updatedRule.state)
    }

    // -------------------------------------------------------------------------
    // 6. Idempotent Disclosure Inbox Merge (Pro P7)
    // -------------------------------------------------------------------------
    @Test
    fun disclosureInboxMergeIsIdempotentByFilingId() {
        val itemA = ProAlertsAndBriefEngine.DisclosureInboxItem(
            filingId = "13F-0001067983-2026-09-30",
            category = "13F",
            entityId = "0001067983",
            entityName = "Berkshire Hathaway",
            periodOrDate = "2026-09-30",
            summaryZh = "新进 2 / 增持 3",
            summaryEn = "2 new / 3 increased",
            sourceUrl = "https://www.sec.gov/edgar/browse/?CIK=0001067983",
            read = false,
            createdAtUtc = "2026-12-16T01:00:00Z",
        )
        val (m1, new1) = ProAlertsAndBriefEngine.mergeDisclosureInboxItems(emptyList(), listOf(itemA))
        assertEquals(1, m1.size)
        assertEquals(1, new1.size)

        // Re-merging exact same filingId produces 0 duplicates and 0 newly notified items!
        val (m2, new2) = ProAlertsAndBriefEngine.mergeDisclosureInboxItems(m1, listOf(itemA, itemA))
        assertEquals(1, m2.size)
        assertTrue(new2.isEmpty())
    }

    // -------------------------------------------------------------------------
    // 7. Polymarket Read-Only Parser & UTC+8 Beijing Deadline
    // -------------------------------------------------------------------------
    @Test
    fun predictionMarketParserAndBeijingDeadlineWorkDeterministically() {
        val svc = PredictionMarketService()
        val sampleJson = """
            [
              {
                "id": "evt-fomc-2026",
                "slug": "fed-rate-decision-dec-2026",
                "title": "Fed interest rate cut decision in December?",
                "endDate": "2026-12-18T19:00:00Z",
                "volume24hr": 4500000.0,
                "volume": 28000000.0,
                "tags": [{"slug": "fed"}],
                "markets": [
                  {
                    "id": "m-cut25",
                    "groupItemTitle": "Cut 25 bps",
                    "outcomePrices": "[\"0.685\", \"0.315\"]",
                    "clobTokenIds": "[\"tok-25\"]",
                    "oneDayPriceChange": 0.042
                  },
                  {
                    "id": "m-hold",
                    "groupItemTitle": "Hold Steady",
                    "outcomePrices": "[\"0.315\", \"0.685\"]",
                    "clobTokenIds": "[\"tok-hold\"]",
                    "oneDayPriceChange": -0.042
                  }
                ]
              }
            ]
        """.trimIndent()

        val events = svc.parseGammaEventsJson(sampleJson)
        assertEquals(1, events.size)
        val e = events.first()
        assertEquals(PredictionCategory.US_ECONOMY, e.category)
        assertEquals("2026-12-19 03:00 UTC+8", e.deadlineBeijing) // UTC+8 conversion!
        assertEquals(2, e.outcomes.size)
        assertEquals(6850, e.outcomes.first().impliedProbBps)
        assertEquals("tok-25", e.outcomes.first().clobTokenId)

        val histJson = """{"history":[{"t":1765843200,"p":0.61},{"t":1765929600,"p":0.685}]}"""
        val pts = svc.parseClobHistoryJson(histJson)
        assertEquals(2, pts.size)
        assertEquals(6100, pts[0].probBps)
        assertEquals(6850, pts[1].probBps)
    }

    // -------------------------------------------------------------------------
    // 8. Multi-Channel Social Sentiment Parser & Keystore Encrypted Token Scrub
    // -------------------------------------------------------------------------
    @Test
    fun socialSentimentParserAndKeystoreTokenEncryptionScrubsSecrets() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val svc = SocialSentimentService(appContext = ctx, secretCipher = InMemorySecretCipher())

        val rawToken = "x_secret_bearer_token_991188"
        svc.saveProviderTokens(redditToken = "reddit_tok_77", xBearerToken = rawToken)
        assertTrue(svc.hasRedditTokenConfigured())
        assertTrue(svc.hasXTokenConfigured())

        // Raw secret must NEVER be stored in plaintext inside SharedPreferences!
        val prefsRaw = ctx.getSharedPreferences("gildstep_social_tokens_enc_v1", Context.MODE_PRIVATE)
            .getString("x_bearer_enc", "").orEmpty()
        assertFalse("Encrypted token must not contain plaintext secret", prefsRaw.contains(rawToken))

        // Error sanitizer must scrub secret token & Bearer headers
        val scrubbed = svc.sanitizeError("HTTP 401 Authorization: Bearer $rawToken failed", secretToScrub = rawToken)
        assertFalse(scrubbed.contains(rawToken))
        assertTrue(scrubbed.contains("[REDACTED]"))

        // Clear tokens
        svc.saveProviderTokens(redditToken = "", xBearerToken = "")
        assertFalse(svc.hasRedditTokenConfigured())
        assertFalse(svc.hasXTokenConfigured())

        // ApeWisdom JSON parsing with canonical English US stock names
        val apeJson = """
            {
              "results": [
                {"ticker": "NVDA", "name": "NVIDIA", "mentions": 420, "upvotes": 2100, "mentions_24h_ago": 280},
                {"ticker": "AAPL", "name": "Apple", "mentions": 150, "upvotes": 300, "mentions_24h_ago": 300}
              ]
            }
        """.trimIndent()
        val parsed = svc.parseApeWisdomJson(apeJson)
        assertEquals(2, parsed.size)
        assertEquals("NVDA", parsed[0].symbol)
        assertTrue("Canonical English US name expected", parsed[0].displayName.contains("NVIDIA", ignoreCase = true))
        assertTrue("Accelerating NVDA should skew bullish", parsed[0].bullishPct > parsed[0].bearishPct)
        assertTrue("Cooling AAPL should skew bearish", parsed[1].bearishPct > parsed[1].bullishPct)
    }

    // -------------------------------------------------------------------------
    // 9. 22-Institution 13F Directory, 13F-NT Exclusion, XXE-Safe XML & PTR Import
    // -------------------------------------------------------------------------
    @Test
    fun sec13FParserSkips13FNTComputesShareVsWeightSeparatelyAndImportsPtr() {
        val svc = DisclosureDirectoryService()
        val catalog = svc.flagship22Institutions()
        assertEquals("Must include all 22 flagship institutions", 22, catalog.size)

        // Submissions parser MUST skip 13F-NT and pick ONLY 13F-HR / 13F-HR/A!
        val subsJson = """
            {
              "filings": {
                "recent": {
                  "form": ["13F-NT", "13F-HR", "4", "13F-HR/A", "13F-HR"],
                  "accessionNumber": ["0001-nt", "0002-q3", "0003-f4", "0004-q2a", "0005-q1"],
                  "filingDate": ["2026-11-15", "2026-11-14", "2026-11-10", "2026-08-14", "2026-05-15"],
                  "reportDate": ["2026-09-30", "2026-09-30", "2026-11-09", "2026-06-30", "2026-03-31"]
                }
              }
            }
        """.trimIndent()
        val refs = svc.extract13FHRFilingsFromSubmissions(subsJson)
        assertEquals(2, refs.size)
        assertEquals("0002-q3", refs[0].accessionNo)
        assertEquals("13F-HR", refs[0].form)
        assertEquals("0004-q2a", refs[1].accessionNo)

        // XXE-safe XML info table parser (aggregates duplicate CUSIPs)
        val xml = """
            <informationTable>
              <infoTable>
                <nameOfIssuer>APPLE INC</nameOfIssuer>
                <cusip>037833100</cusip>
                <value>60000</value>
                <shrsOrPrnAmt><sshPrnamt>300000</sshPrnamt></shrsOrPrnAmt>
              </infoTable>
              <infoTable>
                <nameOfIssuer>APPLE INC</nameOfIssuer>
                <cusip>037833100</cusip>
                <value>40000</value>
                <shrsOrPrnAmt><sshPrnamt>200000</sshPrnamt></shrsOrPrnAmt>
              </infoTable>
              <infoTable>
                <nameOfIssuer>NVIDIA CORP</nameOfIssuer>
                <cusip>67066G104</cusip>
                <value>100000</value>
                <shrsOrPrnAmt><sshPrnamt>1000000</sshPrnamt></shrsOrPrnAmt>
              </infoTable>
            </informationTable>
        """.trimIndent()
        val latestRows = svc.parse13FInfoTableXml(xml)
        assertEquals(2, latestRows.size)
        val aapl = latestRows.first { it.cusip == "037833100" }
        assertEquals(100_000L, aapl.valueThousandsUsd)
        assertEquals(500_000L, aapl.shares)

        val priorRows = listOf(
            DisclosureDirectoryService.Raw13FPosition("APPLE INC", "037833100", 80_000L, 400_000L),
            DisclosureDirectoryService.Raw13FPosition("EXITED CO", "999999999", 20_000L, 100_000L),
        )
        val diff = svc.compute13FDiff(
            institution = catalog.first(),
            latestFilingDate = "2026-11-14",
            latestReportPeriod = "2026-09-30",
            priorReportPeriod = "2026-06-30",
            latestRows = latestRows,
            priorRows = priorRows,
        )
        assertEquals(1, diff.newCount) // NVDA
        assertEquals(1, diff.increasedCount) // AAPL shares 400k -> 500k (+25%)
        assertEquals(0, diff.decreasedCount)
        assertEquals(1, diff.exitedCount) // EXITED CO
        val aaplDiff = diff.holdings.first { it.cusip == "037833100" }
        // Share count increased +25.00% (+2500), while portfolio weight fell from 80% (8000 bps) to 50% (5000 bps = -3000 bps)!
        assertEquals(2500, aaplDiff.shareChangePctX100)
        assertEquals(-3000, aaplDiff.weightDeltaBps)

        // Compliant PTR CSV + JSON import
        val csvTrades = svc.importPtrText("person,chamber,district,party,ticker,type,amountRange,date\nJane Doe,House,CA-11,D,NVDA,Purchase,\"$50,001 - $100,000\",2026-11-01")
        assertEquals(1, csvTrades.size)
        assertEquals("NVDA", csvTrades.first().ticker)
        assertEquals("Jane Doe", csvTrades.first().personName)

        val jsonTrades = svc.importPtrText("""[{"personName":"John Smith","chamber":"Senate","state":"TX","party":"R","ticker":"MSFT","type":"Sale","amount":"$15,001 - $50,000","date":"2026-11-05"}]""")
        assertEquals(1, jsonTrades.size)
        assertEquals("MSFT", jsonTrades.first().ticker)
    }

    // -------------------------------------------------------------------------
    // 10. Round 5 Market Feed: ^XNDX Matrix Gaps, CNN 1Y Trend & EastMoney F10
    // -------------------------------------------------------------------------
    @Test
    fun round5MarketFeedMatrixPreservesBlankGapsAndParsesCnnAndEastMoneyMultiQuarter() {
        val svc = Round5MarketFeedService()

        // Timestamps: 2024-12-31, 2025-01-31 (+10%), 2025-02-28 (-5%), [MISSING 2025-03], 2025-04-30 -> Mar & Apr MUST stay null (gap-safe)!
        val yahooJson = """
            {
              "chart": {
                "result": [
                  {
                    "timestamp": [1735603200, 1738281600, 1740700800, 1745971200],
                    "indicators": {
                      "adjclose": [{"adjclose": [100.0, 110.0, 104.5, 115.0]}]
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        val matrix = svc.buildMonthlyMatrixFromYahooJson(
            symbol = "^XNDX",
            titleZh = "纳斯达克 100 全收益指数 (^XNDX)",
            titleEn = "Nasdaq-100 Total Return (^XNDX)",
            methodology = MatrixMethodology.TOTAL_RETURN,
            rawJson = yahooJson,
        )
        assertEquals(DataQuality.CONFIRMED, matrix.dataQuality)
        assertEquals(MatrixMethodology.TOTAL_RETURN, matrix.methodology)
        val row2025 = matrix.rows.first { it.year == 2025 }
        assertEquals(1000, row2025.monthsBps[0]) // Jan +10.0%
        assertEquals(-500, row2025.monthsBps[1]) // Feb -5.0%
        assertNull("Missing Mar must remain null (blank gap)", row2025.monthsBps[2])
        assertNull("Apr following missing Mar must NOT fabricate cross-gap return", row2025.monthsBps[3])

        // CNN 1Y Fear & Greed JSON parser
        val cnnJson = """
            {
              "fear_and_greed_historical": {
                "data": [
                  {"x": 1735689600000, "y": 38.4, "rating": "fear"},
                  {"x": 1738368000000, "y": 62.7, "rating": "greed"}
                ]
              }
            }
        """.trimIndent()
        val fgPts = svc.parseCnnFearGreedHistoryJson(cnnJson)
        assertEquals(2, fgPts.size)
        assertEquals(38, fgPts[0].score)
        assertEquals(63, fgPts[1].score)

        // EastMoney F10 Multi-Quarter & Semi-Annual Full Holdings HTML parser (Pro P3 & P13)
        val html = """
            <div class='box'>
              <h4>2026年2季度股票投资明细</h4>
              <table>
                <tr><td>1</td><td>NVDA</td><td>NVIDIA</td><td>1</td><td>2</td><td>3</td><td>9.80%</td></tr>
                <tr><td>2</td><td>AAPL</td><td>Apple</td><td>1</td><td>2</td><td>3</td><td>8.50%</td></tr>
              </table>
            </div>
            <div class='box'>
              <h4>2025年年度股票投资明细</h4>
              <table>
                <tr><td>1</td><td>NVDA</td><td>NVIDIA</td><td>1</td><td>2</td><td>3</td><td>9.10%</td></tr>
                <tr><td>2</td><td>MSFT</td><td>Microsoft</td><td>1</td><td>2</td><td>3</td><td>8.20%</td></tr>
                <tr><td>3</td><td>AAPL</td><td>Apple</td><td>1</td><td>2</td><td>3</td><td>7.90%</td></tr>
              </table>
            </div>
        """.trimIndent()
        val evo = svc.parseEastMoneyMultiQuarterHtml("016532", html)
        assertEquals(DataQuality.CONFIRMED, evo.dataQuality)
        assertEquals(2, evo.quarters.size)
        assertEquals("2026Q2", evo.quarters[0].reportPeriod)
        assertEquals("2025FY", evo.fullHoldingsPeriod)
        assertEquals(3, evo.fullHoldingsPositions.size)
    }

    // -------------------------------------------------------------------------
    // 11. Privacy Canary `8362517` Zero-Leak Verification (Ongoing Notification, Daily Brief & Widget)
    // -------------------------------------------------------------------------
    @Test
    fun ongoingNotificationDailyBriefAndWidgetScrubPrivacyCanary8362517() {
        val canaryRaw = "8362517"
        val canaryFormatted = "¥8,362,517.00"
        val canaryPnl = "+¥83,625.17"

        // Case A: Unlocked & unmasked -> private shade shows value, PUBLIC LOCK-SCREEN still redacts 100%!
        val unlocked = LiveValuationNotificationManager.buildPrivacySafeOngoingContent(
            isZh = true,
            isLocked = false,
            privacyMasked = false,
            displayTotalText = canaryFormatted,
            displayTodayPnlText = canaryPnl,
            displayReturnText = "+1.01%",
            marketSummaryText = "纳指100 +0.85%",
            observedTimeText = "14:30",
        )
        assertTrue(unlocked.title.contains(canaryFormatted))
        assertFalse("Lock-screen title must NEVER contain canary", unlocked.publicLockScreenTitle.contains(canaryRaw) || unlocked.publicLockScreenTitle.contains("8,362,517"))
        assertFalse("Lock-screen body must NEVER contain canary", unlocked.publicLockScreenBody.contains(canaryRaw) || unlocked.publicLockScreenBody.contains("8,362,517"))

        // Case B: Privacy Masked = true -> ALL 4 fields MUST contain ZERO canary digits!
        val masked = LiveValuationNotificationManager.buildPrivacySafeOngoingContent(
            isZh = true,
            isLocked = false,
            privacyMasked = true,
            displayTotalText = canaryFormatted,
            displayTodayPnlText = canaryPnl,
            displayReturnText = "+1.01%",
            marketSummaryText = "纳指100 +0.85%",
            observedTimeText = "14:30",
        )
        listOf(masked.title, masked.body, masked.publicLockScreenTitle, masked.publicLockScreenBody).forEach { field ->
            assertFalse("Masked ongoing notification leaked canary: $field", field.contains(canaryRaw) || field.contains("8,362,517") || field.contains("83,625"))
        }

        // Case C: App Locked = true -> ALL 4 fields MUST contain ZERO canary digits!
        val locked = LiveValuationNotificationManager.buildPrivacySafeOngoingContent(
            isZh = false,
            isLocked = true,
            privacyMasked = false,
            displayTotalText = canaryFormatted,
            displayTodayPnlText = canaryPnl,
            displayReturnText = "+1.01%",
            marketSummaryText = "NDX +0.85%",
            observedTimeText = "14:30",
        )
        listOf(locked.title, locked.body, locked.publicLockScreenTitle, locked.publicLockScreenBody).forEach { field ->
            assertFalse("Locked ongoing notification leaked canary: $field", field.contains(canaryRaw) || field.contains("8,362,517") || field.contains("83,625"))
        }

        // Case D: Morning Daily Brief notification strictly redacts balances/PnL
        val brief = ProAlertsAndBriefEngine.generateMorningDailyBrief(
            dateIso = "2026-12-17",
            baseCurrency = "CNY",
            portfolioDailyPnlBaseMinor = 836_251_700L,
            portfolioDailyReturnBps = 185,
            holdings = listOf(
                ComputedHolding(
                    assetId = "a1",
                    accountId = "acc1",
                    instrumentId = "US:NVDA",
                    symbol = "NVDA",
                    name = "NVIDIA Corp. 8362517",
                    market = "US",
                    assetClass = "equity",
                    currency = "USD",
                    includeInInvestment = true,
                    quantityScaled = 100_000_000L,
                    costBasisNativeMinor = 10_000L,
                    costBasisBaseMinor = 70_000L,
                    avgCostUnitPriceScaled = 100_000_000L,
                    marketPriceScaled = 150_000_000L,
                    prevClosePriceScaled = 140_000_000L,
                    marketValueNativeMinor = 15_000L,
                    marketValueBaseMinor = 836_251_700L,
                    unrealizedPnlBaseMinor = 836_251_700L,
                    unrealizedPricePnlBaseMinor = 836_251_700L,
                    unrealizedFxPnlBaseMinor = 0L,
                    returnBps = 200,
                    dailyPnlBaseMinor = 836_251_700L,
                    realizedPricePnlBaseMinor = 0L,
                    realizedFxPnlBaseMinor = 0L,
                    dividendGrossBaseMinor = 0L,
                    uncapitalizedFeeBaseMinor = 0L,
                    missingPrice = false,
                    missingFx = false,
                ),
            ),
            majorIndices = listOf(
                MajorIndexSnapshot(
                    code = "NDX",
                    nameZh = "纳斯达克100",
                    nameEn = "Nasdaq-100",
                    market = "US",
                    priceScaled = 21_500_000_000L,
                    changeBps = 210,
                    peak52wScaled = 22_000_000_000L,
                    drawdownFromPeakBps = -227,
                    isMarketOpen = true,
                    sessionStatusZh = "交易中",
                    sessionStatusEn = "Open",
                    isLive = true,
                ),
            ),
            config = ProAlertsAndBriefEngine.DailyBriefConfig(enabled = true, nasdaqMoveThresholdBps = 150),
        )
        assertTrue(brief.nasdaqThresholdAlertTriggered)
        val (briefTitle, briefBody) = ProAlertsAndBriefEngine.formatPrivacySafeDailyBriefNotification(brief, isZh = true)
        assertFalse(briefTitle.contains(canaryRaw))
        assertFalse(briefBody.contains(canaryRaw))
        assertFalse(briefBody.contains("8,362,517"))

        // Case E: Glance Widget fail-closed store scrubs amounts when showAmounts=false while keeping public marketSummaryText!
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        WidgetSnapshotStore.saveSafeStatus(
            ctx,
            WidgetSafeStatus(
                stateMode = VaultStateMode.READY,
                showAmounts = false,
                displayTotalText = canaryFormatted,
                displayTodayPnlText = canaryPnl,
                marketSummaryText = "纳指100 +2.10%",
            ),
        )
        val savedWidget = WidgetSnapshotStore.readSafeStatus(ctx)
        assertNull("showAmounts=false must scrub displayTotalText", savedWidget.displayTotalText)
        assertNull("showAmounts=false must scrub displayTodayPnlText", savedWidget.displayTodayPnlText)
        assertEquals("Non-sensitive public market summary preserved", "纳指100 +2.10%", savedWidget.marketSummaryText)
    }

    // -------------------------------------------------------------------------
    // 12. SQLite Persistence Round-Trip for Batch 4 & Batch 5 Preferences
    // -------------------------------------------------------------------------
    @Test
    fun batch4And5PreferencesRoundTripInSqlite() = runBlocking {
        val container = newIsolatedContainer()
        val prefs = container.preferencesRepo

        // Prediction bookmarks
        val bm1 = prefs.togglePredictionBookmark("evt-123")
        assertTrue("evt-123" in bm1)
        assertEquals(setOf("evt-123"), prefs.listPredictionBookmarks())
        val bm2 = prefs.togglePredictionBookmark("evt-123")
        assertTrue(bm2.isEmpty())

        // Custom watchlist
        prefs.saveCustomWatchlistCodes(listOf("016532", "513100", "NVDA"))
        assertEquals(listOf("016532", "513100", "NVDA"), prefs.listCustomWatchlistCodes())

        // Disclosure subscriptions
        prefs.toggleDisclosureSubscription("0001067983")
        assertTrue("0001067983" in prefs.listDisclosureSubscriptions())

        // Drawdown rules
        val rules = ProAlertsAndBriefEngine.defaultDrawdownRules()
        prefs.saveDrawdownAlertRules(rules)
        assertEquals(rules.size, prefs.listDrawdownAlertRules().size)

        // Disclosure inbox
        val inboxItem = ProAlertsAndBriefEngine.DisclosureInboxItem(
            filingId = "13F-test-01",
            category = "13F",
            entityId = "0001067983",
            entityName = "Berkshire Hathaway",
            periodOrDate = "2026-09-30",
            summaryZh = "测试披露",
            summaryEn = "Test filing",
            sourceUrl = "https://www.sec.gov/edgar/browse/?CIK=0001067983",
            read = false,
            createdAtUtc = "2026-12-17T00:00:00Z",
        )
        prefs.saveDisclosureInbox(listOf(inboxItem))
        assertEquals(1, prefs.listDisclosureInbox().size)
        assertEquals("13F-test-01", prefs.listDisclosureInbox().first().filingId)

        // Morning Daily Brief
        val brief = ProAlertsAndBriefEngine.MorningDailyBrief(
            id = "brief-2026-12-17",
            dateIso = "2026-12-17",
            baseCurrency = "CNY",
            portfolioDailyPnlBaseMinor = 12345L,
            portfolioDailyReturnBps = 85,
            topContributors = emptyList(),
            topDetractors = emptyList(),
            marketLines = emptyList(),
            nasdaqThresholdAlertTriggered = false,
            generatedAtUtc = "2026-12-17T00:30:00Z",
        )
        prefs.saveMorningDailyBrief(brief)
        assertEquals(1, prefs.listMorningDailyBriefs().size)
        assertEquals("2026-12-17", prefs.listMorningDailyBriefs().first().dateIso)
    }
}
