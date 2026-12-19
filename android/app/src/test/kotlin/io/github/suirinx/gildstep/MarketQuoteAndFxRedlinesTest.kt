package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.market.CircuitBreaker
import io.github.suirinx.gildstep.market.CircuitState
import io.github.suirinx.gildstep.market.FxResolutionResult
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.market.models.MarketRedlineException
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.market.models.UnifiedFxQuote
import io.github.suirinx.gildstep.market.providers.CnFundOfficialNavProvider
import io.github.suirinx.gildstep.market.providers.CryptoProvider
import io.github.suirinx.gildstep.market.providers.EastMoneyProvider
import io.github.suirinx.gildstep.market.providers.FxProvider
import io.github.suirinx.gildstep.market.providers.TencentProvider
import io.github.suirinx.gildstep.market.providers.YahooProvider
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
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
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Comprehensive verification of Task 13-android (Independent Real-Time Quotes & FX Engine)
 * covering ALL 6 providers, CircuitBreaker, MarketQuoteService persistence, and ALL 8 Financial Redlines!
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MarketQuoteAndFxRedlinesTest {

    private lateinit var server: MockWebServer
    private lateinit var cacheDb: MarketCacheDbHelper
    private val loopOpts = PolicyValidationOptions(allowLoopbackForTest = true)

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        cacheDb = MarketCacheDbHelper(ctx, dbName = "mc-${UUID.randomUUID().toString().take(6)}.db")
    }

    @After
    fun tearDown() {
        runCatching { cacheDb.close() }
        runCatching { server.shutdown() }
    }

    @Test
    fun `Redline 1 - SGE GOLD_CN CNY per gram and LBMA GOLD_INTL USD per oz stay strictly isolated`() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("secid=118.AU9999") -> MockResponse().setBody("""{"data":{"f43":62580,"f59":2,"f60":62000,"f86":1765857600}}""")
                    p.contains("XAUUSD%3DX") || p.contains("XAUUSD=X") -> MockResponse().setBody(
                        """{"chart":{"result":[{"meta":{"currency":"USD","regularMarketPrice":2685.40,"chartPreviousClose":2660.00,"regularMarketTime":1765857600,"instrumentType":"CURRENCY"}}]}}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val em = EastMoneyProvider(baseUrl = baseUrl, validationOptions = loopOpts)
        val yahoo = YahooProvider(baseUrl = baseUrl, validationOptions = loopOpts)

        val sgeGold = InstrumentIdentityResolver.resolve("AU99.99", "GOLD_CN")
        val intlGold = InstrumentIdentityResolver.resolve("XAU", "GOLD_INTL")

        val qCn = em.fetchQuote(sgeGold)!!
        val qIntl = yahoo.fetchQuote(intlGold)!!

        assertEquals("CNY", qCn.currency)
        assertEquals("gram", qCn.priceUnit)
        assertEquals(625_800000L, qCn.priceScaled)

        assertEquals("USD", qIntl.currency)
        assertEquals("oz", qIntl.priceUnit)
        assertEquals(2685_400000L, qIntl.priceScaled)
    }

    @Test
    fun `Redline 2 and 3 - rejects futures GC=F and crypto SWAP perpetuals and distinguishes USDT vs USD`() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("okx") || p.contains("/api/v5/market/ticker") -> MockResponse().setBody(
                        """{"code":"0","data":[{"instType":"SPOT","instId":"BTC-USDT","last":"98500.25","open24h":"97000.00","ts":"1765857600000"}]}""",
                    )
                    p.contains("/api/v3/simple/price") -> MockResponse().setBody(
                        """{"bitcoin":{"usd":98490.00,"usd_24h_change":1.54,"last_updated_at":1765857600}}""",
                    )
                    p.contains("v8/finance/chart") -> MockResponse().setBody(
                        """{"chart":{"result":[{"meta":{"currency":"USD","regularMarketPrice":2700.0,"instrumentType":"FUTURE"}}]}}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val crypto = CryptoProvider(okxBaseUrl = baseUrl, binanceBaseUrl = baseUrl, coinGeckoBaseUrl = baseUrl, validationOptions = loopOpts)
        val btc = InstrumentIdentityResolver.resolve("BTC", "CRYPTO")

        // Redline #2: Reject perpetual swap
        try {
            crypto.fetchFromOkx(btc, instIdOverride = "BTC-USD-SWAP")
            fail("Redline #2: Must reject BTC-USD-SWAP perpetual contract")
        } catch (_: MarketRedlineException) {
            // expected
        }

        // Redline #2: Reject futures instrumentType returned by Yahoo
        val yahoo = YahooProvider(baseUrl = baseUrl, validationOptions = loopOpts)
        try {
            yahoo.fetchQuote(InstrumentIdentityResolver.resolve("GC=F", "US"))
            fail("Redline #2: Must reject futures symbol GC=F")
        } catch (_: MarketRedlineException) {
            // expected
        }

        // Redline #3: Explicitly differentiate USDT vs fiat USD raw quote currency!
        val okxQuote = crypto.fetchFromOkx(btc)!!
        assertEquals("USDT", okxQuote.quoteCurrencyRaw)
        assertEquals(98500_250000L, okxQuote.priceScaled)

        val cgQuote = crypto.fetchFromCoinGecko(btc)!!
        assertEquals("USD", cgQuote.quoteCurrencyRaw)
    }

    @Test
    fun `Redline 4, 5, and 6 - explicit CNY vs CNH, zero 1 to 1 FX fallback, and JPY per 100 normalization`() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/latest?from=USD&to=CNY") -> MockResponse().setBody("""{"base":"USD","date":"2026-12-16","rates":{"CNY":7.2450}}""")
                    p.contains("USDCNH=X") -> MockResponse().setBody(
                        """{"chart":{"result":[{"meta":{"regularMarketPrice":7.2680,"regularMarketTime":1765857600}}]}}""",
                    )
                    else -> MockResponse().setResponseCode(503)
                }
            }
        }

        val fxProvider = FxProvider(
            frankfurterBaseUrl = baseUrl,
            openErBaseUrl = baseUrl,
            yahooBaseUrl = baseUrl,
            validationOptions = loopOpts,
        )
        val service = MarketQuoteService(marketCacheDbHelper = cacheDb, fxProvider = fxProvider)

        // Redline #4: Onshore CNY vs Offshore CNH explicitly distinguished
        val onshore = (service.fetchFxRate("USD", "CNY", useOffshoreCnh = false) as FxResolutionResult.Available).quote
        assertFalse(onshore.isCnhOffshore)
        assertEquals("USD/CNY", onshore.pair)
        assertEquals(7_245000L, onshore.rateMicros)

        val offshore = (service.fetchFxRate("USD", "CNY", useOffshoreCnh = true) as FxResolutionResult.Available).quote
        assertTrue(offshore.isCnhOffshore)
        assertEquals("USD/CNH", offshore.pair)
        assertEquals(7_268000L, offshore.rateMicros)

        // Redline #5: Unavailable FX pair (EUR/CNY returns 503 across all providers) MUST NEVER fall back to 1:1!
        val missing = service.fetchFxRate("EUR", "CNY")
        assertTrue("Redline #5: missing FX MUST return Unavailable, never 1:1!", missing is FxResolutionResult.Unavailable)

        // Redline #6: JPY/100 normalization (4.85 CNY per 100 JPY -> 0.048500 CNY per 1 JPY = 48500 micros!)
        val jpyFx = FxProvider.fromPer100Quote("JPY", "CNY", ratePer100 = 4.85, source = "boc_reference")
        assertEquals(48_500L, jpyFx.rateMicros)
    }

    @Test
    fun `Redline 7 and 8 - OTC fund pending NAV never fabricates shares, observedAt null when omitted, and firstAvailableAt blocks look-ahead`() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/f10/lsjz") -> MockResponse().setBody(
                        """{"Data":{"LSJZList":[{"FSRQ":"2026-12-16","DWJZ":"1.2500"},{"FSRQ":"2026-12-15","DWJZ":"1.2400"}]}}""",
                    )
                    p.contains("/js/110011.js") -> MockResponse().setBody(
                        """jsonpgz({"fundcode":"110011","name":"E Fund","jzrq":"2026-12-15","dwjz":"1.2400","gsz":"1.2650","gztime":"2026-12-16 14:30"});""",
                    )
                    p.contains("v8/finance/chart/AAPL") -> MockResponse().setBody(
                        // Intentionally OMIT regularMarketTime!
                        """{"chart":{"result":[{"meta":{"currency":"USD","regularMarketPrice":235.50,"instrumentType":"EQUITY"}}]}}""",
                    )
                    p.contains("/q=bj920001") -> MockResponse().setBody(
                        """v_bj920001="51~BSE920~920001~12.34~12.00~12.10~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261216145500~";""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val fundProvider = CnFundOfficialNavProvider(officialNavBaseUrl = baseUrl, validationOptions = loopOpts)
        val yahoo = YahooProvider(baseUrl = baseUrl, validationOptions = loopOpts)
        val tencent = TencentProvider(baseUrl = baseUrl, validationOptions = loopOpts)
        val service = MarketQuoteService(
            marketCacheDbHelper = cacheDb,
            tencentProvider = tencent,
            yahooProvider = yahoo,
            cnFundNavProvider = fundProvider,
        )

        val fund = InstrumentIdentityResolver.resolve("110011", "CN_OTC_FUND")
        val estQuote = CnFundOfficialNavProvider.buildIsolatedReferenceEstimateQuote(
            identity = fund,
            estimatedNavScaled = 1_265000L,
            prevOfficialNavScaled = 1_240000L,
            tradeDate = "2026-12-16",
            observedAtUtc = "2026-12-16T06:30:00Z",
            fetchedAtUtc = "2026-12-16T06:30:00Z",
        )
        assertTrue(estQuote.isEstimatedNav)
        assertEquals("pending_nav", estQuote.quality)

        // Redline #7: Estimated NAV MUST NOT confirm pending subscription shares!
        try {
            CnFundOfficialNavProvider.confirmPendingSubscriptionShares(
                netSubscriptionAmountMinor = 1000_00L,
                subscriptionTradeDate = "2026-12-16",
                candidateQuote = estQuote,
            )
            fail("Redline #7: Must refuse confirming shares with estimated NAV")
        } catch (_: MarketRedlineException) {
            // expected
        }

        // Official confirmed NAV confirms exact shares (1000.00 / 1.2500 = 800.00000000 shares)
        val official = service.fetchQuote(fund)!!
        assertEquals("official_nav", official.priceType)
        assertFalse(official.isEstimatedNav)
        val confirmed = CnFundOfficialNavProvider.confirmPendingSubscriptionShares(1000_00L, "2026-12-16", official)
        assertTrue(confirmed.confirmed)
        assertEquals(800_00000000L, confirmed.confirmedSharesScaled)

        // Redline #8: No look-ahead bias! Official NAV firstAvailableAt = 2026-12-16T13:00:00Z (21:00 CST).
        // Querying as of 2026-12-16T06:00:00Z (14:00 CST) MUST NOT see evening NAV!
        val middayReplay = service.queryPointInTimeQuote(fund.identityKey, "2026-12-16", "2026-12-16T06:00:00Z")
        assertNull(middayReplay)
        val eveningReplay = service.queryPointInTimeQuote(fund.identityKey, "2026-12-16", "2026-12-16T14:00:00Z")
        assertNotNull(eveningReplay)
        assertEquals(1_250000L, eveningReplay!!.priceScaled)

        // 13-field contract: observedAt MUST be null when provider omits regularMarketTime!
        val aaplQuote = yahoo.fetchQuote(InstrumentIdentityResolver.resolve("AAPL", "US"))!!
        assertNull("observedAt must remain null when provider omits timestamp", aaplQuote.observedAt)
        assertEquals(235_500000L, aaplQuote.priceScaled)

        // BSE 920xxx Tencent quote parsing
        val bseQuote = tencent.fetchQuote(InstrumentIdentityResolver.resolve("920001", "CN_A"))!!
        assertEquals("bj920001", bseQuote.originalSymbol)
        assertEquals(12_340000L, bseQuote.priceScaled)
    }

    @Test
    fun staleResponsesCannotOverwriteManualPricesOrNewerHistory() = runBlocking {
        val service = MarketQuoteService(cacheDb)
        val t = "2026-12-16T15:00:00Z"
        val next = "2026-12-16T15:00:00.123Z"
        val quote = UnifiedQuote("US:A", "yahoo", "A", "US", "USD", "share", 100L, priceType = "spot",
            marketTradeDate = "2026-12-16", observedAt = t, fetchedAt = t)
        val fx = UnifiedFxQuote("USD/CNY", "USD", "CNY", 7000000, "ecb", observedAt = t, firstAvailableAt = t, fetchedAt = t)
        assertTrue(service.persistQuoteIfConfirmed(quote))
        assertTrue(service.persistFx(fx))
        val db = cacheDb.writableDatabase
        db.execSQL("UPDATE quote_snapshots SET manual_override_price_scaled = 88")
        db.execSQL("UPDATE fx_snapshots SET manual_override_micros = 777")
        assertTrue(service.persistQuoteIfConfirmed(quote.copy(observedAt = next, fetchedAt = next, priceScaled = 120)))
        assertTrue(service.persistFx(fx.copy(observedAt = next, fetchedAt = next, rateMicros = 7000123)))
        assertFalse(service.persistQuoteIfConfirmed(quote.copy(fetchedAt = next)))
        assertFalse(service.persistFx(fx.copy(fetchedAt = next)))
        fun number(sql: String) = db.rawQuery(sql, null).use { c -> assertTrue(c.moveToFirst()); c.getLong(0) }
        assertEquals(88L, number("SELECT manual_override_price_scaled FROM quote_snapshots"))
        assertEquals(777L, number("SELECT manual_override_micros FROM fx_snapshots"))
        assertEquals(120L, number("SELECT price_scaled FROM quote_history"))
        assertEquals(7000123L, number("SELECT rate_micros FROM fx_history"))
        db.execSQL("CREATE TRIGGER force_rollback BEFORE INSERT ON quote_history BEGIN SELECT RAISE(ABORT, 'test'); END")
        assertTrue(runCatching { service.persistQuoteIfConfirmed(quote.copy(observedAt = next, fetchedAt = next, priceScaled = 140)) }.isFailure)
        assertEquals(120L, number("SELECT price_scaled FROM quote_snapshots"))
    }

    @Test
    fun expiredBatchReportsEveryMissingItemOnce() = runBlocking {
        val service = MarketQuoteService(cacheDb, batchTimeoutMs = 0)
        val stock = InstrumentIdentityResolver.resolve("AAPL", "US")
        val pairs = listOf("USD" to "CNY", "USD" to "CNY")
        val report = service.refreshBatch(listOf(stock, stock), pairs)
        assertEquals(listOf(stock.identityKey), report.failedInstrumentIds)
        assertEquals(listOf("USD/CNY"), report.unavailableFxPairs)
        assertTrue(report.fetchedFx.isEmpty() && report.fetchedQuotes.isEmpty())
    }

    @Test
    fun `CircuitBreaker opens after threshold failures and transitions to HALF_OPEN after cooldown`() {
        var clockMs = 1_000L
        val cb = CircuitBreaker(failureThreshold = 2, cooldownMs = 30_000L, nowMsProvider = { clockMs })
        assertEquals(CircuitState.CLOSED, cb.state("yahoo"))
        cb.recordFailure("yahoo")
        assertTrue(cb.allowRequest("yahoo"))
        cb.recordFailure("yahoo")
        assertEquals(CircuitState.OPEN, cb.state("yahoo"))
        assertFalse(cb.allowRequest("yahoo"))

        clockMs += 31_000L
        assertEquals(CircuitState.HALF_OPEN, cb.state("yahoo"))
        assertTrue(cb.allowRequest("yahoo"))
        cb.recordSuccess("yahoo")
        assertEquals(CircuitState.CLOSED, cb.state("yahoo"))
    }
}
