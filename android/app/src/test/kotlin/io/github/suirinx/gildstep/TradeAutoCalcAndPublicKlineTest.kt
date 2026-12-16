package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartService
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.market.providers.YahooProvider
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import io.github.suirinx.gildstep.viewmodel.MarketHubSection
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Round 3 User-Feedback Sprint verification suite:
 * - Task 1: QuickRecord live price prefill, instant `Quantity × Price = Total Amount` auto-calc,
 *   symbol switching replacing stale price, reverse quantity derivation, and `0` defaults with
 *   zero mandatory nag prompts.
 * - Task 2: Free public-source `PublicMarketChartService` (EastMoney `push2his`, Yahoo `v8/finance/chart`,
 *   EastMoney OTC fund `lsjz`, opt-in Schwab override with automatic public fallback) wired into
 *   `MarketHubViewModel` and `HoldingsViewModel` (`AssetDetailState`).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TradeAutoCalcAndPublicKlineTest {

    private lateinit var server: MockWebServer
    private val loopOpts = PolicyValidationOptions(allowLoopbackForTest = true)
    private val containers = mutableListOf<GildstepAppContainer>()
    private val dbNames = mutableListOf<String>()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = buildMockMarketDispatcher()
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

    private fun buildMockMarketDispatcher(): Dispatcher = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.path.orEmpty()
            return when {
                path.startsWith("/v8/finance/chart/NVDA") -> MockResponse().setResponseCode(200).setBody(YAHOO_NVDA_JSON)
                path.startsWith("/v8/finance/chart/AAPL") -> MockResponse().setResponseCode(200).setBody(YAHOO_AAPL_JSON)
                path.startsWith("/v8/finance/chart/%5EGSPC") || path.startsWith("/v8/finance/chart/^GSPC") ->
                    MockResponse().setResponseCode(200).setBody(YAHOO_SPX_JSON)
                path.startsWith("/api/qt/stock/kline/get") && path.contains("secid=1.600519") ->
                    MockResponse().setResponseCode(200).setBody(EASTMONEY_MOUTAI_KLINE_JSON)
                path.startsWith("/api/qt/stock/kline/get") && path.contains("secid=1.000300") ->
                    MockResponse().setResponseCode(200).setBody(EASTMONEY_CSI300_KLINE_JSON)
                path.startsWith("/f10/lsjz") && path.contains("fundCode=016532") ->
                    MockResponse().setResponseCode(200).setBody(EASTMONEY_FUND_LSJZ_JSON)
                else -> MockResponse().setResponseCode(404).setBody("{}")
            }
        }
    }

    private fun newContainerWithMockMarket(): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "r3_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "r3c_$db"
        dbNames += db
        dbNames += cache

        val baseUrl = server.url("").toString().trimEnd('/')
        val okClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 4_000L, 4_000L)
        val mockQuoteService = MarketQuoteService(
            marketCacheDbHelper = null,
            yahooProvider = YahooProvider(
                baseUrl = baseUrl,
                validationOptions = loopOpts,
                client = okClient,
            ),
        )
        val mockChartService = PublicMarketChartService(
            eastMoneyHisBaseUrl = baseUrl,
            yahooBaseUrl = baseUrl,
            eastMoneyFundApiBaseUrl = baseUrl,
            validationOptions = loopOpts,
            client = okClient,
        )

        return GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
            marketQuoteServiceOverride = mockQuoteService,
            publicMarketChartServiceOverride = mockChartService,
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

    @Test
    fun quickRecordLivePricePrefillAutoCalcAndSwitchSymbol() = runBlocking {
        val container = newContainerWithMockMarket()
        container.boot()
        val vm = QuickRecordViewModel(container)

        // 1. Selecting NVDA fetches live price (135.20) from MockWebServer Yahoo feed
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
        awaitCondition { vm.uiState.value.unitPriceText == "135.20" }
        assertEquals("135.20", vm.uiState.value.referencePriceHint)
        assertEquals("yahoo", vm.uiState.value.referencePriceSourceTag)

        // 2. Typing quantity 10 immediately auto-calculates Total Amount = 1352.00
        vm.onQuantityChanged("10")
        assertEquals("1352.00", vm.uiState.value.amountText)
        assertTrue(vm.uiState.value.isAutoCalculatedAmount)

        // 3. Manually editing price updates Total Amount immediately and marks priceManuallyEdited
        vm.onUnitPriceChanged("140.00")
        assertEquals("1400.00", vm.uiState.value.amountText)
        assertTrue(vm.uiState.value.priceManuallyEdited)
        assertTrue(vm.uiState.value.isAutoCalculatedAmount)

        // 4. Clearing quantity clears auto-calculated amount cleanly
        vm.onQuantityChanged("")
        assertEquals("", vm.uiState.value.amountText)
        assertFalse(vm.uiState.value.isAutoCalculatedAmount)

        // 5. Reverse calculation: typing Total Amount while Quantity is blank derives Quantity
        vm.onAmountChanged("700.00")
        assertEquals("5", vm.uiState.value.quantityText)
        assertTrue(vm.uiState.value.amountManuallyEdited)

        // 6. Switching to AAPL resets stale NVDA price (140.00) and prefills AAPL's live price (245.50)
        vm.selectSearchResult(
            SymbolSearchResult(
                symbol = "AAPL",
                name = "Apple Inc.",
                market = "US",
                exchange = "US",
                assetClass = "equity_us",
                currency = "USD",
                identityKey = "US:US:stock:AAPL",
                pinyinFull = "apple",
                pinyinInitials = "aapl",
            ),
        )
        awaitCondition { vm.uiState.value.unitPriceText == "245.50" }
        assertEquals("1227.50", vm.uiState.value.amountText) // 5 * 245.50
        assertTrue(vm.uiState.value.isAutoCalculatedAmount)
    }

    @Test
    fun quickRecordZeroDefaultSubmissionWithoutMandatoryNagPrompts() = runBlocking {
        val container = newContainerWithMockMarket()
        container.boot()
        val acc = container.accountRepo.createAccount(
            name = "Primary Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
            defaultTrackingMode = TrackingMode.TRANSACTIONS_FULL,
        )
        val vm = QuickRecordViewModel(container)
        vm.refreshAccounts()
        awaitCondition { vm.uiState.value.accounts.isNotEmpty() }

        // 1. BUY with ONLY symbol filled (qty/price/amount/fee/tax/date ALL blank -> defaults to 0 + today)
        vm.updateField {
            it.copy(
                selectedAccountId = acc.id,
                eventType = "BUY",
                symbol = "NVDA",
                market = "US",
                currency = "USD",
                quantityText = "",
                unitPriceText = "",
                amountText = "",
                feeText = "",
                taxText = "",
                businessDate = "",
            )
        }
        vm.submit()
        awaitCondition { !vm.uiState.value.isSubmitting && vm.uiState.value.lastCommittedEventId != null }
        assertNull("Zero-default BUY must not produce validation error", vm.uiState.value.validationError)
        assertEquals(LocalDate.now().toString(), vm.uiState.value.businessDate)

        // 2. DEPOSIT with blank amount/date succeeds cleanly with 0 default
        val firstEventId = vm.uiState.value.lastCommittedEventId
        vm.selectEventType("DEPOSIT")
        vm.updateField { it.copy(amountText = "", feeText = "", taxText = "", businessDate = "") }
        vm.submit()
        awaitCondition {
            !vm.uiState.value.isSubmitting &&
                vm.uiState.value.lastCommittedEventId != null &&
                vm.uiState.value.lastCommittedEventId != firstEventId
        }
        assertNull("Zero-default DEPOSIT must not produce validation error", vm.uiState.value.validationError)

        // 3. CALIBRATE_SHARES with blank quantity (= 0) closes out an existing 10-share position with zero nag!
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "OPENING_POSITION",
                businessDate = LocalDate.now().toString(),
                currency = "USD",
                symbol = "AAPL",
                market = "US",
                assetName = "Apple Inc.",
                quantityScaled = 10L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 200_000_000L,
                grossAmountMinor = 2000_00L,
            ),
        )
        val secondEventId = vm.uiState.value.lastCommittedEventId
        vm.selectEventType("CALIBRATE_SHARES")
        vm.updateField {
            it.copy(
                selectedAccountId = acc.id,
                symbol = "AAPL",
                market = "US",
                currency = "USD",
                quantityText = "",
                unitPriceText = "",
            )
        }
        vm.submit()
        awaitCondition {
            !vm.uiState.value.isSubmitting &&
                vm.uiState.value.lastCommittedEventId != null &&
                vm.uiState.value.lastCommittedEventId != secondEventId
        }
        assertNull("Zero-default CALIBRATE_SHARES must clear position with zero error", vm.uiState.value.validationError)

        // 4. Non-blank unparseable text STILL produces a clean zero-digit-leak validation error
        vm.selectEventType("BUY")
        vm.updateField { it.copy(symbol = "NVDA", quantityText = "not-a-number-8362517") }
        vm.submit()
        awaitCondition { vm.uiState.value.validationError != null }
        assertFalse("Validation error must NEVER echo user digits", vm.uiState.value.validationError!!.contains("8362517"))
    }

    @Test
    fun publicMarketChartServiceParsesEastMoneyYahooFundNavAndSchwabFallback() = runBlocking {
        val baseUrl = server.url("").toString().trimEnd('/')
        val okClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 4_000L, 4_000L)
        var usSource = UsMarketDataSource.PUBLIC
        var schwabShouldFail = false

        val service = PublicMarketChartService(
            eastMoneyHisBaseUrl = baseUrl,
            yahooBaseUrl = baseUrl,
            eastMoneyFundApiBaseUrl = baseUrl,
            validationOptions = loopOpts,
            client = okClient,
            getUsMarketDataSource = { usSource },
            schwabChartProvider = { sym, name, interval ->
                if (schwabShouldFail) {
                    throw RuntimeException("Schwab 503 outage")
                }
                PublicMarketChartSnapshot(
                    symbol = sym,
                    displayName = name,
                    market = "US",
                    currency = "USD",
                    interval = interval,
                    sourceId = "schwab",
                    isOfficialBroker = true,
                    lastPriceScaled = 136_500_000L,
                    prevCloseScaled = 135_000_000L,
                    changeBps = 111,
                    bars = listOf(
                        PublicKlineBar(1734220800000L, "2026-12-15", 135_000_000L, 137_000_000L, 134_500_000L, 136_500_000L, 12_000_000L),
                    ),
                    fetchedAtUtc = Instant.now().toString(),
                )
            },
        )

        // 1. EastMoney push2his CN_A K-line (verifies open/close/high/low column order!)
        val moutai = service.fetchChart("600519", "CN_A", PublicChartInterval.D1, "贵州茅台", "CNY")
        assertNotNull(moutai)
        assertEquals("eastmoney", moutai!!.sourceId)
        assertFalse(moutai.isOfficialBroker)
        assertEquals("公网免费源 · 东方财富", moutai.sourceBadge(isZh = true))
        assertEquals("Public · EastMoney", moutai.sourceBadge(isZh = false))
        assertEquals(2, moutai.bars.size)
        val lastCn = moutai.bars.last()
        assertEquals(1_522_000_000L, lastCn.open)
        assertEquals(1_535_500_000L, lastCn.close)
        assertEquals(1_540_000_000L, lastCn.high)
        assertEquals(1_518_000_000L, lastCn.low)
        assertEquals(28_500L, lastCn.volume)

        // 2. Yahoo v8/finance/chart US stock (default PUBLIC -> zero broker dependency!)
        val nvda = service.fetchChart("NVDA", "US", PublicChartInterval.D1, "英伟达", "USD")
        assertNotNull(nvda)
        assertEquals("yahoo", nvda!!.sourceId)
        assertFalse(nvda.isOfficialBroker)
        assertEquals("NVIDIA Corp.", nvda.displayName)
        assertEquals("Public · Yahoo", nvda.sourceBadge(isZh = false))
        assertEquals(135_200_000L, nvda.lastPriceScaled)
        assertEquals(152_890_000L, nvda.week52HighScaled)
        assertEquals(47_320_000L, nvda.week52LowScaled)
        assertEquals(2, nvda.bars.size)

        // 3. Yahoo v8/finance/chart Global Index (SPX -> ^GSPC)
        val spx = service.fetchChart("SPX", "US", PublicChartInterval.W1, "S&P 500", "USD")
        assertNotNull(spx)
        assertEquals("yahoo", spx!!.sourceId)
        assertEquals("SPX", spx.symbol)
        assertEquals(6_050_250_000L, spx.lastPriceScaled)

        // 4. EastMoney CN OTC Fund NAV curve (`016532`, reversed newest-first -> chronological ascending!)
        val fund = service.fetchChart("016532", "CN_OTC_FUND", PublicChartInterval.D1, "嘉实纳斯达克100ETF联接(QDII)A", "CNY")
        assertNotNull(fund)
        assertEquals("eastmoney_otc_nav", fund!!.sourceId)
        assertFalse(fund.isOfficialBroker)
        assertEquals(2, fund.bars.size)
        assertEquals("2026-12-14", fund.bars.first().dateLabel)
        assertEquals("2026-12-15", fund.bars.last().dateLabel)
        assertEquals(1_682_000L, fund.lastPriceScaled)

        // 5. Opt-in Schwab override when enabled + graceful fallback to Yahoo on Schwab failure
        usSource = UsMarketDataSource.SCHWAB
        val nvdaSchwab = service.fetchChart("NVDA", "US", PublicChartInterval.D1, "NVIDIA Corp.", "USD")
        assertNotNull(nvdaSchwab)
        assertTrue(nvdaSchwab!!.isOfficialBroker)
        assertEquals("schwab", nvdaSchwab.sourceId)
        assertEquals("嘉信官方", nvdaSchwab.sourceBadge(isZh = true))

        schwabShouldFail = true
        val nvdaFallback = service.fetchChart("NVDA", "US", PublicChartInterval.D1, "NVIDIA Corp.", "USD")
        assertNotNull(nvdaFallback)
        assertFalse("Schwab failure must gracefully fall back to public Yahoo feed", nvdaFallback!!.isOfficialBroker)
        assertEquals("yahoo", nvdaFallback.sourceId)
    }

    @Test
    fun marketHubAndHoldingsViewModelsLoadPublicChartsEndToEnd() = runBlocking {
        val container = newContainerWithMockMarket()
        container.boot()

        // 1. MarketHubViewModel jumps to QUOTES_AND_KLINE when selecting CSI 300 index
        val hubVm = MarketHubViewModel(container)
        hubVm.selectChartSymbol(
            symbol = "000300.SH",
            nameZh = "沪深300",
            nameEn = "CSI 300",
            market = "CN_A",
            currency = "CNY",
            switchToTab = true,
        )
        awaitCondition {
            hubVm.uiState.value.activeSection == MarketHubSection.QUOTES_AND_KLINE &&
                !hubVm.uiState.value.isLoadingChart &&
                hubVm.uiState.value.chartSnapshot != null
        }
        val hubSnap = hubVm.uiState.value.chartSnapshot!!
        assertEquals("000300.SH", hubSnap.symbol)
        assertEquals("eastmoney", hubSnap.sourceId)
        assertFalse(hubSnap.isOfficialBroker)
        assertEquals(2, hubSnap.bars.size)

        // 2. HoldingsViewModel auto-loads PublicMarketChartSnapshot inside AssetDetailState
        val holdingsVm = HoldingsViewModel(container)
        val dummyHolding = ComputedHolding(
            assetId = "asset-nvda",
            instrumentId = "inst-nvda",
            accountId = "acc-1",
            symbol = "NVDA",
            name = "NVIDIA Corp.",
            market = "US",
            assetClass = "equity_us",
            currency = "USD",
            includeInInvestment = true,
            quantityScaled = 10L * MoneyMath.QTY_SCALE,
            costBasisNativeMinor = 1200_00L,
            costBasisBaseMinor = 1200_00L,
            avgCostUnitPriceScaled = 120_000_000L,
            marketPriceScaled = 135_200_000L,
            prevClosePriceScaled = 132_000_000L,
            marketValueNativeMinor = 1352_00L,
            marketValueBaseMinor = 1352_00L,
            unrealizedPnlBaseMinor = 152_00L,
            unrealizedPricePnlBaseMinor = 152_00L,
            unrealizedFxPnlBaseMinor = 0L,
            returnBps = 1267,
            dailyPnlBaseMinor = 32_00L,
            realizedPricePnlBaseMinor = 0L,
            realizedFxPnlBaseMinor = 0L,
            dividendGrossBaseMinor = 0L,
            uncapitalizedFeeBaseMinor = 0L,
            missingPrice = false,
            missingFx = false,
        )
        holdingsVm.openAssetDetail(dummyHolding)
        awaitCondition {
            holdingsVm.uiState.value.selectedDetail?.chartSnapshot != null &&
                holdingsVm.uiState.value.selectedDetail?.isLoadingChart == false
        }
        val detailSnap = holdingsVm.uiState.value.selectedDetail!!.chartSnapshot!!
        assertEquals("NVDA", detailSnap.symbol)
        assertEquals("yahoo", detailSnap.sourceId)
        assertFalse(detailSnap.isOfficialBroker)

        holdingsVm.selectAssetDetailChartInterval(PublicChartInterval.W1)
        awaitCondition {
            holdingsVm.uiState.value.selectedDetail?.chartInterval == PublicChartInterval.W1 &&
                holdingsVm.uiState.value.selectedDetail?.isLoadingChart == false
        }
        assertEquals(PublicChartInterval.W1, holdingsVm.uiState.value.selectedDetail!!.chartSnapshot!!.interval)
    }

    @Test
    fun yahooChartParserIgnoresRangeStartChartPreviousCloseAndStalePriorDayOpen() {
        val svc = PublicMarketChartService(
            eastMoneyHisBaseUrl = server.url("/").toString(),
            eastMoneyFundApiBaseUrl = server.url("/").toString(),
            yahooBaseUrl = server.url("/").toString(),
            validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        // Case A: 600519 daily chart where chartPreviousClose=1255.67 is 6 months ago, prior bar close=1525.00
        val sameDayBody = """
            {
              "chart": {
                "result": [
                  {
                    "meta": {
                      "currency": "CNY",
                      "symbol": "600519.SS",
                      "exchangeTimezoneName": "Asia/Shanghai",
                      "regularMarketPrice": 1514.02,
                      "chartPreviousClose": 1255.67,
                      "regularMarketDayHigh": 1528.85,
                      "regularMarketDayLow": 1503.88,
                      "regularMarketTime": 1797404400
                    },
                    "timestamp": [1797318000, 1797404400],
                    "indicators": {
                      "quote": [
                        {
                          "open": [1520.0, 1521.11],
                          "high": [1530.0, 1528.85],
                          "low": [1518.0, 1503.88],
                          "close": [1525.0, 1514.02],
                          "volume": [25000, 28200]
                        }
                      ]
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        val sameDay = svc.parseYahooKlineJson(
            body = sameDayBody,
            symbol = "600519",
            yahooSymbol = "600519.SS",
            market = "CN_A",
            fallbackCurrency = "CNY",
            fallbackDisplayName = "贵州茅台",
            interval = PublicChartInterval.D1,
        )!!
        assertEquals(1525_000_000L, sameDay.prevCloseScaled)
        assertEquals(-72, sameDay.changeBps)
        assertEquals(1521_110_000L, sameDay.openScaled)

        // Case B: NVDA newer live session than last bar, chartPreviousClose=212.45 (6mo ago), regularMarketOpen missing
        val newerSessionBody = """
            {
              "chart": {
                "result": [
                  {
                    "meta": {
                      "currency": "USD",
                      "symbol": "NVDA",
                      "exchangeTimezoneName": "America/New_York",
                      "regularMarketPrice": 119.22,
                      "chartPreviousClose": 212.45,
                      "regularMarketDayHigh": 123.57,
                      "regularMarketDayLow": 119.11,
                      "regularMarketTime": 1797436800
                    },
                    "timestamp": [1797177600, 1797264000],
                    "indicators": {
                      "quote": [
                        {
                          "open": [128.0, 127.31],
                          "high": [130.0, 129.67],
                          "low": [125.0, 123.54],
                          "close": [126.5, 123.62],
                          "volume": [200000000, 213260000]
                        }
                      ]
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        val newer = svc.parseYahooKlineJson(
            body = newerSessionBody,
            symbol = "NVDA",
            yahooSymbol = "NVDA",
            market = "US",
            fallbackCurrency = "USD",
            fallbackDisplayName = "NVIDIA Corp.",
            interval = PublicChartInterval.D1,
        )!!
        assertEquals(123_620_000L, newer.prevCloseScaled)
        assertEquals(-356, newer.changeBps)
        assertNull(newer.openScaled)
    }

    companion object {
        private const val YAHOO_NVDA_JSON = """
            {
              "chart": {
                "result": [
                  {
                    "meta": {
                      "currency": "USD",
                      "symbol": "NVDA",
                      "shortName": "NVIDIA Corporation",
                      "exchangeTimezoneName": "America/New_York",
                      "regularMarketPrice": 135.20,
                      "chartPreviousClose": 132.00,
                      "regularMarketOpen": 133.50,
                      "regularMarketDayHigh": 136.40,
                      "regularMarketDayLow": 132.80,
                      "regularMarketVolume": 45200000,
                      "fiftyTwoWeekHigh": 152.89,
                      "fiftyTwoWeekLow": 47.32,
                      "regularMarketTime": 1734296400
                    },
                    "timestamp": [1734134400, 1734220800],
                    "indicators": {
                      "quote": [
                        {
                          "open": [131.00, 133.50],
                          "high": [133.10, 136.40],
                          "low": [130.50, 132.80],
                          "close": [132.00, 135.20],
                          "volume": [38100000, 45200000]
                        }
                      ]
                    }
                  }
                ]
              }
            }
        """

        private const val YAHOO_AAPL_JSON = """
            {
              "chart": {
                "result": [
                  {
                    "meta": {
                      "currency": "USD",
                      "symbol": "AAPL",
                      "shortName": "Apple Inc.",
                      "exchangeTimezoneName": "America/New_York",
                      "regularMarketPrice": 245.50,
                      "chartPreviousClose": 243.00,
                      "regularMarketTime": 1734296400
                    },
                    "timestamp": [1734134400, 1734220800],
                    "indicators": {
                      "quote": [
                        {
                          "open": [242.00, 244.00],
                          "high": [244.10, 246.20],
                          "low": [241.50, 243.80],
                          "close": [243.00, 245.50],
                          "volume": [31000000, 35500000]
                        }
                      ]
                    }
                  }
                ]
              }
            }
        """

        private const val YAHOO_SPX_JSON = """
            {
              "chart": {
                "result": [
                  {
                    "meta": {
                      "currency": "USD",
                      "symbol": "^GSPC",
                      "shortName": "S&P 500",
                      "exchangeTimezoneName": "America/New_York",
                      "regularMarketPrice": 6050.25,
                      "chartPreviousClose": 6012.00,
                      "fiftyTwoWeekHigh": 6099.97,
                      "fiftyTwoWeekLow": 4682.11,
                      "regularMarketTime": 1734296400
                    },
                    "timestamp": [1734134400, 1734220800],
                    "indicators": {
                      "quote": [
                        {
                          "open": [6005.00, 6020.00],
                          "high": [6030.00, 6060.00],
                          "low": [5995.00, 6010.00],
                          "close": [6012.00, 6050.25],
                          "volume": [2100000000, 2300000000]
                        }
                      ]
                    }
                  }
                ]
              }
            }
        """

        private const val EASTMONEY_MOUTAI_KLINE_JSON = """
            {
              "data": {
                "code": "600519",
                "name": "贵州茅台",
                "decimal": 2,
                "preKPrice": 1510.00,
                "klines": [
                  "2026-12-14,1512.00,1520.00,1525.00,1508.00,24000,364800000.00,1.13,0.66,10.00,0.19",
                  "2026-12-15,1522.00,1535.50,1540.00,1518.00,28500,435600000.00,1.45,1.02,15.50,0.23"
                ]
              }
            }
        """

        private const val EASTMONEY_CSI300_KLINE_JSON = """
            {
              "data": {
                "code": "000300",
                "name": "沪深300",
                "decimal": 2,
                "preKPrice": 3940.00,
                "klines": [
                  "2026-12-14,3942.00,3950.00,3962.00,3935.00,145000000,285000000000.00,0.69,0.25,10.00,0.41",
                  "2026-12-15,3952.00,3965.40,3978.00,3948.00,158000000,310000000000.00,0.76,0.39,15.40,0.45"
                ]
              }
            }
        """

        private const val EASTMONEY_FUND_LSJZ_JSON = """
            {
              "Data": {
                "LSJZList": [
                  {"FSRQ": "2026-12-15", "DWJZ": "1.6820", "LJJZ": "2.1500", "JZZZL": "1.02"},
                  {"FSRQ": "2026-12-14", "DWJZ": "1.6650", "LJJZ": "2.1330", "JZZZL": "0.45"}
                ]
              }
            }
        """
    }
}
