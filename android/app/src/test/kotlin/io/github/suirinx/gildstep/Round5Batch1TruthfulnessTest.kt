package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import android.provider.CalendarContract
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.analytics.EstimateDeviationRecord
import io.github.suirinx.gildstep.domain.analytics.EstimateVsOfficialTracker
import io.github.suirinx.gildstep.domain.analytics.FearGreedMarketFallbackInput
import io.github.suirinx.gildstep.domain.analytics.HistoricalPricePoint
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.QdiiEstimateInput
import io.github.suirinx.gildstep.domain.analytics.QdiiHoldingMeta
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimator
import io.github.suirinx.gildstep.domain.ledger.DailyAssetContribution
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartService
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.FxHistoryRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.ui.components.buildNaturalMonthCalendarSlots
import io.github.suirinx.gildstep.ui.localizedDcaFrequency
import io.github.suirinx.gildstep.ui.localizedMarketLabel
import io.github.suirinx.gildstep.ui.screens.buildSystemCalendarInsertIntent
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import io.github.suirinx.gildstep.viewmodel.PlanViewModel
import io.github.suirinx.gildstep.viewmodel.ReturnsViewModel
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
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
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Round 5 Batch 1 — P0 Truthfulness, Safety & Contracts verification suite on Native Android:
 * - P0-02: Honest full-portfolio QDII valuation (cross-account aggregation, >6 funds, zero fake demo/FX/deviations, >=10 bias threshold, honest Fear & Greed)
 * - P0-03: Zero fabricated `today + N` calendar events, real timed system-calendar intent, zero unheld comparison-fund pollution in "与我相关"
 * - P0-04: Real-only historical DCA backtest with `DAILY_TRADING_DAY`, cross-currency missing-FX fail-closed, offline error+retry state
 * - P0-05: Full 52-fund bounded concurrent QDII probing prioritizing held funds, honest unverified/open-cap copy, real 52W peak (`f174`) vs day-high honesty
 * - P0-07: Compounded daily TWR monthly calendar, date-aligned historical FX + missing-FX warning, natural Mon–Sun grid, latest default month, gap-safe monthly matrix
 * - P0-08: `MARKET_QUOTE_POLICY` vs `MARKET_INTEL_POLICY` split, `dca_plans` schema + paused plans + legacy migration, Privacy Canary `8362517` widget scrub, pure `zh-CN` labels
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round5Batch1TruthfulnessTest {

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

    private fun newContainer(
        radarOverride: MarketRadarService? = null,
    ): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "r5_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "r5c_$db"
        dbNames += db
        dbNames += cache
        return GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
            marketRadarServiceOverride = radarOverride,
        ).also { containers += it }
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

    // -------------------------------------------------------------------------
    // P0-02: Honest Full-Portfolio QDII Valuation & Honest Fear & Greed
    // -------------------------------------------------------------------------

    @Test
    fun p002FullPortfolioQdiiAggregationMissingFxAndBiasSampleThreshold() = runBlocking {
        val now = Instant.parse("2026-12-16T07:00:00Z")

        // 1. Unknown fund with no disclosed holding quotes and no proxy MUST be UNAVAILABLE (never default NDX!)
        val unknownEst = QdiiReferenceEstimator.estimate(
            QdiiEstimateInput(
                fundCode = "999999",
                fundName = "Custom Private Fund",
                prevOfficialNavScaled = 1_200_000L,
                disclosedHoldings = emptyList(),
                proxyChangeBps = null,
                disclosureDate = "2026-09-30",
                currency = "CNY",
            ),
            nowUtc = now,
        )
        assertEquals(DataQuality.UNAVAILABLE, unknownEst.dataQuality)
        assertFalse(unknownEst.isOfficialNav)
        assertNotNull(unknownEst.unavailableReasonZh)

        // 2. USD-share QDII fund missing FX rate MUST fail closed on base conversion (never fake 7.25 or 1:1!)
        val usdEst = QdiiReferenceEstimator.estimate(
            QdiiEstimateInput(
                fundCode = "017641",
                fundName = "JPMorgan S&P 500 Index (QDII) USD",
                prevOfficialNavScaled = 2_000_000L,
                proxyChangeBps = 100,
                disclosureDate = "2026-09-30",
                currency = "USD",
            ),
            nowUtc = now,
        )
        val missingFxMeta = QdiiHoldingMeta(
            fundCode = "017641",
            fundName = usdEst.fundName,
            holdingQuantityScaled = 1_000L * MoneyMath.QTY_SCALE,
            prevOfficialNavScaled = 2_000_000L,
            currency = "USD",
            fxToBaseMicros = null,
        )
        val summaryMissingFx = MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
            estimates = listOf(usdEst),
            holdingsMeta = listOf(missingFxMeta),
            baseCurrency = "CNY",
            deviationStats = null,
            applyBiasCalibration = true,
        )
        assertEquals(1, summaryMissingFx.missingFxFundCount)
        assertEquals(0L, summaryMissingFx.totalEstimatedPnlBaseMinor)
        assertTrue(summaryMissingFx.cards.first().missingFx)
        assertNull(summaryMissingFx.cards.first().closeOrIntradayPnlBaseMinor)
        assertFalse("Bias calibration must be disabled with 0 samples", summaryMissingFx.canCalibrateBias)
        assertFalse(summaryMissingFx.isCalibratedReference)

        // 3. < 10 deviation samples MUST NOT enable bias calibration; >= 10 enables it cleanly
        val nineSamples = EstimateVsOfficialTracker.computeStats(
            (1..9).map { d -> EstimateDeviationRecord.of("2026-12-${"%02d".format(d)}", "016532", 150, 100) },
        )
        val summary9 = MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
            estimates = listOf(usdEst),
            holdingsMeta = listOf(missingFxMeta.copy(fxToBaseMicros = 7_200_000L)),
            baseCurrency = "CNY",
            deviationStats = nineSamples,
            applyBiasCalibration = true,
        )
        assertFalse("9 samples must NOT unlock bias calibration", summary9.canCalibrateBias)
        assertEquals(0, summary9.appliedBiasShiftBps)

        val tenSamples = EstimateVsOfficialTracker.computeStats(
            (1..10).map { d -> EstimateDeviationRecord.of("2026-12-${"%02d".format(d)}", "016532", 150, 100) },
        )
        val summary10 = MarketRadarAnalytics.computeQdiiPortfolioEstimateSummary(
            estimates = listOf(usdEst),
            holdingsMeta = listOf(missingFxMeta.copy(fxToBaseMicros = 7_200_000L)),
            baseCurrency = "CNY",
            deviationStats = tenSamples,
            applyBiasCalibration = true,
        )
        assertTrue("10 real samples must unlock bias calibration", summary10.canCalibrateBias)
        assertEquals(-50, summary10.appliedBiasShiftBps)

        // 4. MarketHubViewModel: 0 held funds -> ZERO fake demo cards, ZERO fabricated 5-day deviations!
        val containerEmpty = newContainer()
        containerEmpty.boot()
        containerEmpty.preferencesRepo.update { it.copy(allowOnlineSymbolSearch = false) }
        val vmEmpty = MarketHubViewModel(containerEmpty)
        awaitCondition { !vmEmpty.uiState.value.isLoading }
        assertTrue("Empty portfolio must show 0 QDII estimate cards (never fake 2 demo cards)", vmEmpty.uiState.value.qdiiEstimates.isEmpty())
        assertTrue(vmEmpty.uiState.value.qdiiPortfolioSummary?.cards.orEmpty().isEmpty())
        assertNull("Must NOT fabricate 5-day deviation samples", vmEmpty.uiState.value.qdiiDeviationStats)

        // 5. MarketHubViewModel: 8 held funds across 2 accounts (including duplicate code 016532 across accounts)
        val containerFull = newContainer()
        containerFull.boot()
        containerFull.preferencesRepo.update { it.copy(allowOnlineSymbolSearch = false) }
        val acc1 = containerFull.accountRepo.createAccount("Broker A", AccountType.BROKER, "CNY", TrackingMode.TRANSACTIONS_FULL, "InstA", true)
        val acc2 = containerFull.accountRepo.createAccount("Broker B", AccountType.BROKER, "CNY", TrackingMode.TRANSACTIONS_FULL, "InstB", true)
        val codes = listOf("016532", "270042", "040046", "050025", "019304", "017091", "012348", "161116")
        val today = LocalDate.now().toString()
        for (code in codes) {
            containerFull.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc1.id,
                    eventType = "BUY",
                    businessDate = today,
                    currency = "CNY",
                    symbol = code,
                    market = "CN_OTC_FUND",
                    assetName = "Fund $code",
                    quantityScaled = 100L * MoneyMath.QTY_SCALE,
                    unitPriceScaled = 1_500_000L,
                    settleCashAutomatically = false,
                ),
            )
        }
        // Hold 016532 in a SECOND account to verify cross-account aggregation (no duplicate cards & full quantity!)
        containerFull.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc2.id,
                eventType = "BUY",
                businessDate = today,
                currency = "CNY",
                symbol = "016532",
                market = "CN_OTC_FUND",
                assetName = "Fund 016532",
                quantityScaled = 250L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 1_500_000L,
                settleCashAutomatically = false,
            ),
        )
        val vmFull = MarketHubViewModel(containerFull)
        awaitCondition { !vmFull.uiState.value.isLoading && vmFull.uiState.value.qdiiEstimates.size == 8 }
        assertEquals("All 8 distinct held funds must appear (no .take(4)/.take(6) truncation!)", 8, vmFull.uiState.value.qdiiEstimates.size)
        assertEquals(8, vmFull.uiState.value.qdiiPortfolioSummary?.cards?.size)

        // 6. Honest Fear & Greed fallback: 0 inputs -> UNAVAILABLE (no hardcoded 56/62/64/58/55 or fake -2/-5/+4/-8 offsets!)
        val emptyFg = MarketRadarAnalytics.computeFallbackFearGreedFromMarketData(
            FearGreedMarketFallbackInput(),
            "2026-12-16T00:00:00Z",
        )
        assertFalse(emptyFg.isAvailable)
        assertEquals(DataQuality.UNAVAILABLE, emptyFg.dataQuality)
        assertTrue(emptyFg.factors.isEmpty())
        assertNull(emptyFg.previousCloseScore)
        assertNull(emptyFg.oneWeekAgoScore)
        assertNull(emptyFg.oneMonthAgoScore)
        assertNull(emptyFg.oneYearAgoScore)

        val partialFg = MarketRadarAnalytics.computeFallbackFearGreedFromMarketData(
            FearGreedMarketFallbackInput(vixLevel = 15.0, spyPriceVsMa125Pct = 4.0),
            "2026-12-16T00:00:00Z",
        )
        assertTrue(partialFg.isAvailable)
        assertEquals(2, partialFg.factors.size)
        assertNull("Fallback model must NEVER fabricate 1D offset", partialFg.previousCloseScore)
        assertNull("Fallback model must NEVER fabricate 1W offset", partialFg.oneWeekAgoScore)
        assertNull("Fallback model must NEVER fabricate 1M offset", partialFg.oneMonthAgoScore)
        assertNull("Fallback model must NEVER fabricate 1Y offset", partialFg.oneYearAgoScore)
    }

    // -------------------------------------------------------------------------
    // P0-03: Zero Fabricated Calendar Events & Zero Unheld Comparison Pollution
    // -------------------------------------------------------------------------

    @Test
    fun p003ZeroFabricatedCalendarDatesTimedExportAndZeroRelevancePollution() = runBlocking {
        // Calling defaultCuratedCalendarEvents on two adjacent dates MUST NOT shift event dates by today+N!
        val calDay1 = MarketHubAnalytics.defaultCuratedCalendarEvents(LocalDate.of(2026, 12, 1))
        val calDay2 = MarketHubAnalytics.defaultCuratedCalendarEvents(LocalDate.of(2026, 12, 2))
        assertTrue("Curated offline calendar must NEVER fabricate company earnings/dividends", calDay1.none { it.symbol != null })
        assertTrue("All curated statutory/FOMC events must be verified", calDay1.all { it.verified && it.dataQuality == DataQuality.CONFIRMED })
        val fomc1 = calDay1.firstOrNull { it.id.startsWith("cal-fomc-") }
        val fomc2 = calDay2.firstOrNull { it.id.startsWith("cal-fomc-") }
        assertNotNull(fomc1)
        assertEquals("Official FOMC date must remain fixed, never relative to today+N", fomc1!!.dateIso, fomc2!!.dateIso)
        assertNotNull(fomc1.startEpochMs)
        assertNotNull(fomc1.endEpochMs)
        assertTrue(fomc1.endEpochMs!! > fomc1.startEpochMs!!)

        // System calendar export MUST emit timed event (EXTRA_EVENT_ALL_DAY = false) with real timestamps
        val intent = buildSystemCalendarInsertIntent(fomc1, isZh = true)
        assertFalse(intent.getBooleanExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true))
        assertEquals(fomc1.startEpochMs, intent.getLongExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, -1L))
        assertEquals(fomc1.endEpochMs, intent.getLongExtra(CalendarContract.EXTRA_EVENT_END_TIME, -1L))

        // Unheld comparison funds (016532, 513100...) MUST NOT pollute portfolioRelevantSymbols when portfolio is empty!
        val container = newContainer()
        container.boot()
        container.preferencesRepo.update { it.copy(allowOnlineSymbolSearch = false) }
        val vm = MarketHubViewModel(container)
        awaitCondition { !vm.uiState.value.isLoading }
        assertTrue("Overlap comparer still loads comparison disclosures", vm.uiState.value.fundDisclosures.size >= 2)
        assertTrue(
            "Empty portfolio must have ZERO relevant symbols (comparison funds must NOT leak into '与我相关'!)",
            vm.uiState.value.portfolioRelevantSymbols.isEmpty(),
        )
    }

    // -------------------------------------------------------------------------
    // P0-04: Real-Only DCA Backtest (Error + Retry Offline, Daily Trading Day)
    // -------------------------------------------------------------------------

    @Test
    fun p004RealOnlyDcaBacktestOfflineErrorAndRetryWithNoSyntheticWaveform() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val service = MarketRadarService(context = ctx)
        val offlineRes = service.fetchDcaHistoricalSeries(
            symbol = "QQQ",
            market = "US",
            years = 3,
            allowOnline = false,
            frequency = DcaBacktestFrequency.DAILY_TRADING_DAY,
        )
        assertFalse("Offline DCA series must NOT return synthetic sample points", offlineRes.isAvailable)
        assertTrue(offlineRes.points.isEmpty())
        assertEquals(DataQuality.UNAVAILABLE, offlineRes.dataQuality)
        assertNotNull(offlineRes.errorReasonZh)
        assertNotNull(offlineRes.errorReasonEn)

        // PlanViewModel offline -> honest error state (zero fake curve/result)
        val container = newContainer(radarOverride = service)
        container.boot()
        container.preferencesRepo.update { it.copy(allowOnlineSymbolSearch = false) }
        val planVm = PlanViewModel(container)
        awaitCondition { !planVm.uiState.value.isRunningDcaBacktest && planVm.uiState.value.dcaErrorZh != null }
        assertNull("PlanViewModel must NOT fabricate synthetic DCA result offline", planVm.uiState.value.dcaBacktestResult)
        assertNotNull(planVm.uiState.value.dcaErrorZh)
        assertNotNull(planVm.uiState.value.dcaErrorEn)
    }

    // -------------------------------------------------------------------------
    // P0-05: Full 52-Fund QDII Probing, Honest Unknown Limit & True 52W Peak
    // -------------------------------------------------------------------------

    @Test
    fun p005QdiiFullCatalogProbingHonestOpenCapAndTrue52wPeak() = runBlocking {
        val server = MockWebServer().also { servers += it }
        val probedCodes = mutableSetOf<String>()
        val requestCounter = AtomicInteger(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                if (p.contains("/f10/lsjz")) {
                    val code = Regex("""fundCode=(\d+)""").find(p)?.groupValues?.get(1).orEmpty()
                    synchronized(probedCodes) { probedCodes += code }
                    requestCounter.incrementAndGet()
                    return when (code) {
                        "017641" -> MockResponse().setBody("""{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.3100","SGZT":"开放申购"}]}}""")
                        "016532" -> MockResponse().setBody("""{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.8520","SGZT":"限制大额申购"}]}}""")
                        "160719" -> MockResponse().setBody("""{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.1200","SGZT":"限大额（单日限额3000元）"}]}}""")
                        else -> MockResponse().setResponseCode(503)
                    }
                }
                return MockResponse().setResponseCode(404)
            }
        }
        server.start()
        val baseUrl = server.url("/").toString().trimEnd('/')
        val fetcher = QdiiQuotaAndDisclosureFetcher(
            fundApiBaseUrl = baseUrl,
            fundF10BaseUrl = baseUrl,
            push2BaseUrl = baseUrl,
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            nowProvider = { Instant.parse("2026-12-16T08:00:00Z") },
        )

        val items = fetcher.fetchQdiiQuotaList(allowOnline = true, priorityFundCodes = setOf("160719"))
        assertEquals(52, items.size)
        assertTrue("Full 52-fund catalog must be probed (not capped at 12!)", probedCodes.size == 52)

        // OPEN without explicit limit MUST NEVER claim "不限购" / "Unlimited"
        val openFund = items.first { it.fundCode == "017641" }
        assertTrue(openFund.isLive)
        assertEquals(QdiiQuotaStatus.OPEN, openFund.status)
        assertFalse(openFund.limitVerified)
        assertNull(openFund.dailyLimitMinor)
        val openNoticeZh = openFund.limitChangedNoticeZh!!
        assertTrue(openNoticeZh.contains("待核实"))
        assertFalse(openNoticeZh.contains("不限购"))
        assertFalse(openFund.limitChangedNoticeEn!!.contains("Unlimited", ignoreCase = true))
        assertEquals("2026-12-16T08:00:00Z", openFund.verifiedAtUtc)

        // LIMITED without numeric amount MUST NOT reuse stale baseline limit
        val cappedNoNum = items.first { it.fundCode == "016532" }
        assertTrue(cappedNoNum.isLive)
        assertEquals(QdiiQuotaStatus.LIMITED, cappedNoNum.status)
        assertNull(cappedNoNum.dailyLimitMinor)
        assertFalse(cappedNoNum.limitVerified)
        assertEquals(DataQuality.PARTIAL, cappedNoNum.dataQuality)

        // LIMITED with explicit numeric amount IS verified
        val cappedVerified = items.first { it.fundCode == "160719" }
        assertTrue(cappedVerified.isLive)
        assertEquals(3_000_00L, cappedVerified.dailyLimitMinor)
        assertTrue(cappedVerified.limitVerified)
        assertEquals(DataQuality.CONFIRMED, cappedVerified.dataQuality)

        // Failed/503 funds remain UNAVAILABLE and NOT live
        val failedFund = items.first { it.fundCode == "270042" }
        assertFalse(failedFund.isLive)
        assertEquals(DataQuality.UNAVAILABLE, failedFund.dataQuality)
        assertNull(failedFund.verifiedAtUtc)
        assertNull(failedFund.dailyLimitMinor)

        // Index 52W peak honesty: f174 present -> peak52wVerified=true; absent -> peak52wVerified=false (never stale baseline!)
        val withF174 = fetcher.parseEastMoneyIndexBatchJson(
            """{"data":{"diff":[{"f12":"NDX","f14":"纳斯达克100","f2":20000.0,"f3":0.5,"f15":20100.0,"f18":19900.0,"f174":25000.0}]}}""",
        ).single()
        assertTrue(withF174.peak52wVerified)
        assertEquals(-2_000, withF174.drawdownFromPeakBps)

        val withoutF174 = fetcher.parseEastMoneyIndexBatchJson(
            """{"data":{"diff":[{"f12":"NDX","f14":"纳斯达克100","f2":20000.0,"f3":0.5,"f15":20000.0,"f18":19900.0}]}}""",
        ).single()
        assertFalse("Absent f174 must NOT anchor against hardcoded 22133 baseline peak", withoutF174.peak52wVerified)
        assertEquals(0, withoutF174.drawdownFromPeakBps)
    }

    // -------------------------------------------------------------------------
    // P0-07: Official Returns TWR Calendar, Historical FX, Natural Grid & Gap-Safe Matrix
    // -------------------------------------------------------------------------

    @Test
    fun p007CompoundedTwrCalendarHistoricalFxNaturalGridAndGapSafeMonthlyMatrix() = runBlocking {
        // 1. Compounded daily TWR monthReturnBps immune to massive mid-month deposit!
        // Day 1: 100.00 -> Day 2: 110.00 (+10%) -> Day 3: +1000.00 deposit -> close 1110.00 (0%) -> Day 4: 1221.00 (+10%)
        // Exact compounded TWR = 1.10 * 1.00 * 1.10 - 1 = +21.00% (+2100 bps)
        // Old naive formula gave 121.00 / 100.00 = +121.00% (+12100 bps)!
        val points = listOf(
            DailyValuationPoint("2026-12-01", 10_000L, 10_000L),
            DailyValuationPoint("2026-12-02", 11_000L, 0L),
            DailyValuationPoint("2026-12-03", 111_000L, 100_000L),
            DailyValuationPoint("2026-12-04", 122_100L, 0L),
        )
        val contribMap = mapOf(
            "2026-12-02" to listOf(DailyAssetContribution("a1", "016532", "Harvest NDX", 1_000L, 10_000)),
        )
        val cal = ReturnsCalculator.buildReturnCalendar(points, contribMap)
        assertEquals(1, cal.size)
        assertEquals(2_100, cal.first().monthReturnBps)
        assertEquals(12_100L, cal.first().monthPnlMinor)
        assertEquals(1, cal.first().days.first { it.date == "2026-12-02" }.assetContributions.size)

        // 2. Natural Mon–Sun calendar layout preserves exact weekday column even with sparse dates
        val slots = buildNaturalMonthCalendarSlots("2026-12", cal.first().days)
        // 2026-12-01 is Tuesday (Monday=0, Tuesday=1 -> 1 leading null slot + 31 days = 32 slots)
        assertEquals(32, slots.size)
        assertNull("Monday before Dec 1, 2026 must be empty leading slot", slots[0])
        assertEquals("2026-12-01", slots[1]!!.dateIso)
        assertEquals("2026-12-05", slots[5]!!.dateIso)
        assertNull("Saturday Dec 5 with no data renders placeholder preserving column alignment", slots[5]!!.data)
        assertEquals("2026-12-07", slots[7]!!.dateIso)

        // 3. ReturnsViewModel: historical FX alignment, missing-FX warning, chronological ascending calendarMonths!
        val container = newContainer()
        container.boot()
        container.preferencesRepo.update { it.copy(baseCurrency = "CNY") }
        val accUsd = container.accountRepo.createAccount("US Broker", AccountType.BROKER, "USD", TrackingMode.TRANSACTIONS_FULL, "Broker", true)
        val accEur = container.accountRepo.createAccount("EU Broker", AccountType.BROKER, "EUR", TrackingMode.TRANSACTIONS_FULL, "Broker", true)
        val d1 = LocalDate.now().minusMonths(1).withDayOfMonth(5).toString()
        val d2 = LocalDate.now().toString()
        // Historical USD/CNY = 7.00 on d1, current USD/CNY = 7.30 on today (EUR/CNY intentionally missing!)
        container.ledgerRepo.upsertFxHistory(
            FxHistoryRecord(
                pair = "USD/CNY",
                rateDate = d1,
                rateMicros = 7_000_000L,
                source = "ecb",
                firstAvailableAt = "${d1}T16:00:00Z",
            ),
        )
        container.ledgerRepo.upsertFxSnapshot(
            FxSnapshotRecord(
                pair = "USD/CNY",
                fromCurrency = "USD",
                toCurrency = "CNY",
                rateMicros = 7_300_000L,
                source = "live",
                firstAvailableAt = "${d2}T01:00:00Z",
                fetchedAt = "${d2}T01:00:00Z",
            ),
        )
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = accUsd.id,
                eventType = "DEPOSIT",
                businessDate = d1,
                currency = "USD",
                grossAmountMinor = 100_00L,
                settleCashAutomatically = true,
            ),
        )
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = accEur.id,
                eventType = "DEPOSIT",
                businessDate = d1,
                currency = "EUR",
                grossAmountMinor = 50_00L,
                settleCashAutomatically = true,
            ),
        )

        val returnsVm = ReturnsViewModel(container)
        awaitCondition { !returnsVm.uiState.value.isLoading && returnsVm.uiState.value.calendarMonths.isNotEmpty() }
        val rState = returnsVm.uiState.value
        assertTrue("EUR missing FX must be surfaced, never silently dropped", "EUR" in rState.missingFxCashflowCurrencies)
        assertFalse("XIRR must be hidden when any external cashflow lacks FX", rState.xirrResult?.available == true)
        // Chronological ascending order -> last() is the LATEST month (current month!)
        assertEquals(d2.take(7), rState.calendarMonths.last().yearMonth)
        if (rState.calendarMonths.size >= 2) {
            assertTrue(rState.calendarMonths.first().yearMonth < rState.calendarMonths.last().yearMonth)
        }
        // Historical FX date-alignment check: on d1, $100 deposit used 7.00 (¥700.00 = 70_000 minor), NOT today's 7.30!
        val d1Point = rState.curvePoints.firstOrNull { it.date == d1 }
        if (d1Point != null) {
            assertEquals(70_000L, d1Point.bodExternalCashflowMinor)
        }

        // 4. Gap-safe Monthly Returns Matrix: missing Feb skips Mar return (leaves null!) instead of collapsing 2 months
        val gappedBars = listOf(
            PublicKlineBar(1L, "2026-01-30", 100_000_000L, 100_000_000L, 100_000_000L, 100_000_000L, 0L),
            // 2026-02 MISSING!
            PublicKlineBar(2L, "2026-03-31", 120_000_000L, 120_000_000L, 120_000_000L, 120_000_000L, 0L),
            PublicKlineBar(3L, "2026-04-30", 132_000_000L, 132_000_000L, 132_000_000L, 132_000_000L, 0L),
        )
        val matrix = MarketRadarAnalytics.computeMonthlyReturnsMatrix(
            symbol = "NDX",
            labelZh = "纳斯达克100",
            labelEn = "Nasdaq-100",
            monthlyBars = gappedBars,
            isLive = true,
            currentYearMonth = YearMonth.of(2026, 4),
        )
        val row2026 = matrix.years.single { it.year == 2026 }
        assertNull("March must be null because February is missing (no multi-month collapse)", row2026.monthsBps[2])
        assertEquals("April is consecutive after March (+10.00% = +1000 bps)", 1_000, row2026.monthsBps[3])
        assertTrue("Current year row flagged as YTD", row2026.isYtd)
        assertEquals(4, row2026.inProgressMonth)
        assertNull("In-progress current month excluded from historical average", matrix.avgByMonthBps[3])
    }

    // -------------------------------------------------------------------------
    // P0-08: Network Policy Split, dca_plans Schema/Paused/Migration, Privacy Canary & i18n
    // -------------------------------------------------------------------------

    @Test
    fun p008NetworkPolicySplitDcaPlansSchemaPrivacyCanaryAndZhCnPurity() = runBlocking {
        // 1. NetworkPolicy split: intel hosts allowed under MARKET_INTEL_POLICY and BLOCKED under MARKET_QUOTE_POLICY!
        val intelUrls = listOf(
            "https://production.dataviz.cnn.io/index/fearandgreed/graphdata",
            "https://gamma-api.polymarket.com/markets",
            "https://data.sec.gov/submissions/CIK0001067983.json",
            "https://api.nasdaq.com/api/calendar/earnings?date=2026-12-16",
        )
        for (url in intelUrls) {
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url)
            try {
                NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, url)
                fail("Intel URL $url must be rejected under MARKET_QUOTE_POLICY")
            } catch (_: NetworkPolicyViolationException) {
                // Expected
            }
        }
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, "https://push2.eastmoney.com/api/qt/ulist.np/get")

        // 2. dca_plans: daily_trading_day, auto_post_on_nav, last_settled_nav_date, and listDcaPlans returns paused + active!
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val container = newContainer()
        container.boot()
        container.preferencesRepo.update { it.copy(baseCurrency = "CNY") }
        val acc = container.accountRepo.createAccount("Fund Account", AccountType.BROKER, "CNY", TrackingMode.TRANSACTIONS_FULL, "Bank", true)
        val today = LocalDate.now().toString()
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = today,
                currency = "CNY",
                symbol = "016532",
                market = "CN_OTC_FUND",
                assetName = "嘉实纳指100A",
                quantityScaled = 100L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 1_500_000L,
                settleCashAutomatically = false,
            ),
        )
        val asset = container.accountRepo.listAssets().first()
        val nowIso = Instant.now().toString()
        container.ledgerRepo.upsertDcaPlan(
            DcaPlanRecord(
                id = "dca-active-daily",
                assetId = asset.id,
                accountId = acc.id,
                amountMinor = 200_00L,
                currency = "CNY",
                frequency = "daily_trading_day",
                dayOfPeriod = 1,
                nextRunDate = today,
                active = true,
                autoPostOnNav = true,
                lastSettledNavDate = "2026-12-15",
                createdAt = nowIso,
                updatedAt = nowIso,
            ),
        )
        container.ledgerRepo.upsertDcaPlan(
            DcaPlanRecord(
                id = "dca-paused-weekly",
                assetId = asset.id,
                accountId = acc.id,
                amountMinor = 500_00L,
                currency = "CNY",
                frequency = "weekly",
                dayOfPeriod = 3,
                nextRunDate = today,
                active = false,
                autoPostOnNav = false,
                lastSettledNavDate = null,
                createdAt = nowIso,
                updatedAt = nowIso,
            ),
        )
        val allPlans = container.ledgerRepo.listDcaPlans()
        assertEquals("listDcaPlans must return BOTH active and paused plans", 2, allPlans.size)
        val dailyPlan = allPlans.first { it.id == "dca-active-daily" }
        assertEquals("daily_trading_day", dailyPlan.frequency)
        assertTrue(dailyPlan.autoPostOnNav)
        assertEquals("2026-12-15", dailyPlan.lastSettledNavDate)
        assertFalse(allPlans.first { it.id == "dca-paused-weekly" }.active)

        // 3. Privacy Canary 8362517: enabling privacy mask MUST immediately scrub widget snapshot storage!
        container.preferencesRepo.update { it.copy(baseCurrency = "CNY", widgetShowAmounts = true) }
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = today,
                currency = "CNY",
                grossAmountMinor = 8_362_517_00L,
                settleCashAutomatically = true,
            ),
        )
        container.ledgerRepo.upsertQuoteSnapshot(
            QuoteSnapshotRecord(
                instrumentId = asset.instrumentId,
                source = "test",
                originalSymbol = "016532",
                market = "CN_OTC_FUND",
                currency = "CNY",
                priceUnit = "unit_nav",
                priceScaled = 1_500_000L,
                marketTradeDate = today,
                firstAvailableAt = nowIso,
                fetchedAt = nowIso,
            ),
        )
        // Re-inspect boot state so ledger is recognized as HealthyExisting (matching real app with holdings)
        container.boot()
        container.setPrivacyMasked(false)
        container.refreshSafeWidgetStatusSuspending()
        val visibleSnap = WidgetSnapshotStore.readSafeStatus(ctx)
        assertTrue("Unmasked widget displays formatted total: ${visibleSnap.displayTotalText}", visibleSnap.displayTotalText?.contains("8,362") == true)

        container.setPrivacyMasked(true)
        awaitCondition { WidgetSnapshotStore.readSafeStatus(ctx).displayTotalText == null }
        val maskedSnap = WidgetSnapshotStore.readSafeStatus(ctx)
        assertNull("Privacy mask MUST scrub widget total amount immediately", maskedSnap.displayTotalText)
        assertNull(maskedSnap.displayTodayPnlText)
        assertNull(maskedSnap.displayReturnText)
        assertFalse(maskedSnap.toString().contains("8362517"))
        assertFalse(maskedSnap.toString().contains("8,362,517"))

        // 4. zh-CN i18n purity helpers (zero leaked raw enum strings!)
        assertEquals("场外基金", localizedMarketLabel("CN_OTC_FUND", isZh = true))
        assertEquals("A股", localizedMarketLabel("CN_A", isZh = true))
        assertEquals("场内ETF", localizedMarketLabel("CN_ETF", isZh = true))
        assertEquals("美股", localizedMarketLabel("US", isZh = true))
        assertEquals("每个交易日", localizedDcaFrequency("daily_trading_day", isZh = true))
        assertEquals("Each Trading Day", localizedDcaFrequency("daily_trading_day", isZh = false))
    }

    @Test
    fun p008LegacyV1DcaPlansDbMigratesNonDestructivelyOnOpen() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val dbName = "r5_legacy_dca_${UUID.randomUUID().toString().take(8)}.db"
        dbNames += dbName

        // Create a v1 DB with a real account + asset, then replace dca_plans with the legacy schema
        val helper1 = GildstepLedgerDbHelper(ctx, dbName)
        val db1 = helper1.writableDatabase
        db1.execSQL(
            """
            INSERT INTO portfolio_groups(id, name, scope, color, sort_order, is_default, created_at, updated_at)
            VALUES ('grp-1', 'Inv', 'investment', '#D6B872', 0, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
            """.trimIndent(),
        )
        db1.execSQL(
            """
            INSERT INTO accounts(id, name, institution, account_type, default_currency, default_tracking_mode, is_liquid_cash, include_in_investment, group_id, archived, created_at, updated_at)
            VALUES ('acc-1', 'Broker', 'Inst', 'broker', 'CNY', 'transactions_full', 1, 1, 'grp-1', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
            """.trimIndent(),
        )
        db1.execSQL(
            """
            INSERT INTO instruments(id, identity_key, market, exchange, standard_symbol, display_symbol, asset_type, name, currency, quote_unit, asset_class, created_at, updated_at)
            VALUES ('inst-1', 'CN_OTC_FUND:OTC:fund:016532', 'CN_OTC_FUND', 'OTC', '016532', '016532', 'fund', 'Fund', 'CNY', 'unit_nav', 'mutual_fund', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
            """.trimIndent(),
        )
        db1.execSQL(
            """
            INSERT INTO assets(id, instrument_id, account_id, group_id, symbol, name, market, asset_class, currency, quote_unit, include_in_investment, archived, created_at, updated_at)
            VALUES ('asset-1', 'inst-1', 'acc-1', 'grp-1', '016532', 'Fund', 'CN_OTC_FUND', 'mutual_fund', 'CNY', 'unit_nav', 1, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
            """.trimIndent(),
        )
        db1.execSQL("DROP TABLE dca_plans")
        db1.execSQL(
            """
            CREATE TABLE dca_plans (
              id TEXT PRIMARY KEY,
              asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
              account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
              amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
              currency TEXT NOT NULL,
              frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'monthly')),
              day_of_period INTEGER NOT NULL,
              next_run_date TEXT NOT NULL,
              active INTEGER NOT NULL DEFAULT 1,
              note TEXT,
              last_executed_at TEXT,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
            """.trimIndent(),
        )
        db1.execSQL(
            """
            INSERT INTO dca_plans(id, asset_id, account_id, amount_minor, currency, frequency, day_of_period, next_run_date, active, created_at, updated_at)
            VALUES ('legacy-1', 'asset-1', 'acc-1', 100000, 'CNY', 'monthly', 15, '2026-12-15', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
            """.trimIndent(),
        )
        helper1.close()

        // Reopen with GildstepLedgerDbHelper -> onOpen upgrades dca_plans non-destructively preserving legacy-1!
        val helper2 = GildstepLedgerDbHelper(ctx, dbName)
        try {
            val db2 = helper2.writableDatabase
            val preserved = db2.rawQuery("SELECT id, frequency, auto_post_on_nav, last_settled_nav_date FROM dca_plans WHERE id = 'legacy-1'", null).use { c ->
                assertTrue(c.moveToFirst())
                Triple(c.getString(0), c.getString(1), c.getInt(2))
            }
            assertEquals("legacy-1", preserved.first)
            assertEquals("monthly", preserved.second)
            assertEquals(0, preserved.third)

            // Verify upgraded CHECK constraint accepts 'daily_trading_day' with full FK enforcement ON!
            db2.execSQL(
                """
                INSERT INTO dca_plans(id, asset_id, account_id, amount_minor, currency, frequency, day_of_period, next_run_date, active, auto_post_on_nav, last_settled_nav_date, created_at, updated_at)
                VALUES ('new-daily', 'asset-1', 'acc-1', 50000, 'CNY', 'daily_trading_day', 1, '2026-12-17', 1, 1, '2026-12-16', '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z')
                """.trimIndent(),
            )
            val count = db2.rawQuery("SELECT COUNT(*) FROM dca_plans", null).use { c ->
                c.moveToFirst()
                c.getInt(0)
            }
            assertEquals(2, count)
        } finally {
            helper2.close()
        }
    }
}
