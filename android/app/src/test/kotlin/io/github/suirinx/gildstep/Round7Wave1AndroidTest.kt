package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.MajorIndexSnapshot
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.TechnicalIndicatorEngine
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.MarketNewsflashService
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.market.MarketSourceProbeService
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartService
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.SentimentCurvePoint
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.market.UsSentimentDimensionId
import io.github.suirinx.gildstep.market.models.MarketRedlineException
import io.github.suirinx.gildstep.market.providers.EastMoneyProvider
import io.github.suirinx.gildstep.market.providers.TencentProvider
import io.github.suirinx.gildstep.market.providers.YahooProvider
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.ui.screens.market.HeatmapAreaMode
import io.github.suirinx.gildstep.ui.screens.market.UsHeatmapModelBuilder
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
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

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round7Wave1AndroidTest {

    private lateinit var server: MockWebServer
    private val loopOpts = PolicyValidationOptions(allowLoopbackForTest = true)
    private lateinit var tempDir: File

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        tempDir = File(ctx.cacheDir, "r7_w1_${UUID.randomUUID()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
        runCatching { tempDir.deleteRecursively() }
    }

    // -------------------------------------------------------------------------
    // Pillar 1: Network Allowlist + Manual Data Source Switcher + 6-Source Probe
    // -------------------------------------------------------------------------
    @Test
    fun networkAllowlistsAnd6SourceConnectivityProbeAndDataSourceRouting() = runBlocking {
        // Verify new Round 7 hosts pass strict policies
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_QUOTE_POLICY, "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh600519,day,,,360,qfq")
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, "https://api.alternative.me/fng/?limit=365")
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, "https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=25&zhibo_id=152")

        val base = server.url("/").toString().trimEnd('/')
        var tencentHits = 0
        var eastMoneyHits = 0
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.startsWith("/q=") -> {
                        tencentHits += 1
                        MockResponse().setBody("""v_sh600519="1~贵州茅台~600519~1550.00~1520.00~1525.00~12000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261217145500~30.00~1.97";""")
                    }
                    p.contains("/api/qt/stock/get") -> {
                        eastMoneyHits += 1
                        MockResponse().setBody("""{"data":{"f43":154500,"f60":152000,"f58":"贵州茅台"}}""")
                    }
                    p.contains("/api/qt/stock/kline/get") -> MockResponse().setBody("""{"data":{"klines":["2026-12-16,3900,3920,3940,3890,1000","2026-12-17,3920,3950,3960,3910,1200"]}}""")
                    p.contains("/v8/finance/chart/") -> MockResponse().setBody("""{"chart":{"result":[{"meta":{"regularMarketPrice":230.5,"previousClose":228.0}}]}}""")
                    p.contains("/submissions/") -> MockResponse().setBody("""{"cik":"0001067983","filings":{"recent":{}}}""")
                    p.contains("/api/analyst/") -> MockResponse().setBody("""{"data":{"announcement":"Earnings announcement for AAPL: Apr 30, 2026"}}""")
                    p.contains("/index/fearandgreed/") -> MockResponse().setBody("""{"fear_and_greed":{"score":55.0}}""")
                    else -> MockResponse().setResponseCode(500)
                }
            }
        }

        // 1. 6-Source Probe Service
        val probeSvc = MarketSourceProbeService(
            yahooBaseUrl = base,
            tencentBaseUrl = base,
            eastMoneyBaseUrl = base,
            secBaseUrl = base,
            nasdaqBaseUrl = base,
            cnnBaseUrl = base,
            validationOptions = loopOpts,
        )
        val probes = probeSvc.probeAll()
        assertEquals(6, probes.size)
        assertTrue("All 6 mocked public probes should succeed", probes.all { it.ok && it.latencyMs >= 1L })

        // 2. MarketDataSourcePreference.TENCENT routes CN_A quote to Tencent first
        tencentHits = 0
        eastMoneyHits = 0
        var activePref = MarketDataSourcePreference.TENCENT
        val quoteSvc = MarketQuoteService(
            marketCacheDbHelper = null,
            eastMoneyProvider = EastMoneyProvider(baseUrl = base, validationOptions = loopOpts),
            tencentProvider = TencentProvider(baseUrl = base, validationOptions = loopOpts),
            yahooProvider = YahooProvider(baseUrl = base, validationOptions = loopOpts),
            getMarketDataSourcePreference = { activePref },
        )
        val moutaiId = InstrumentIdentityResolver.resolve("600519", "CN_A")
        val qTc = quoteSvc.fetchQuote(moutaiId)
        assertNotNull(qTc)
        assertEquals("tencent", qTc!!.source)
        assertEquals(1, tencentHits)

        // Futures holdings remain STRICTLY blocked in MarketQuoteService!
        try {
            quoteSvc.fetchQuote(InstrumentIdentityResolver.resolve("NQ=F", "US"))
            fail("MarketQuoteService must still reject futures holdings!")
        } catch (_: MarketRedlineException) {
            // expected!
        }
    }

    // -------------------------------------------------------------------------
    // Pillar 2: TechnicalIndicatorEngine + 360D+ K-Line + Tencent fqkline + Reference Futures Chart
    // -------------------------------------------------------------------------
    @Test
    fun technicalIndicatorEngineAnd360DayChartAndReferenceFuturesSpec() = runBlocking {
        // 1. Verify TechnicalIndicatorEngine on 260 synthetic daily bars
        val bars = (0 until 260).map { i ->
            val baseClose = 100.0 + i * 0.5 + (if (i % 4 == 0) 2.0 else -1.0)
            val scaledC = (baseClose * MoneyMath.PRICE_SCALE).toLong()
            val scaledH = ((baseClose + 3.0) * MoneyMath.PRICE_SCALE).toLong()
            val scaledL = ((baseClose - 2.5) * MoneyMath.PRICE_SCALE).toLong()
            PublicKlineBar(
                timestampMs = 1_700_000_000_000L + i * 86_400_000L,
                dateLabel = LocalDate.of(2025, 1, 1).plusDays(i.toLong()).toString(),
                open = scaledC - 500_000L,
                high = scaledH,
                low = scaledL,
                close = scaledC,
                volume = 1_000_000L + i * 1000L,
            )
        }
        val ind = TechnicalIndicatorEngine.compute(bars)
        assertEquals(260, ind.barCount)
        assertNull(ind.ma5[3])
        assertNotNull(ind.ma5[4])
        assertNull(ind.ma200[198])
        assertNotNull(ind.ma200[199])
        assertNull(ind.ma250[248])
        assertNotNull(ind.ma250[249])

        // BOLL(20, 2): upper > middle > lower at index 25
        assertNull(ind.bollUpper[18])
        assertTrue(ind.bollUpper[25]!! > ind.bollMiddle[25]!!)
        assertTrue(ind.bollMiddle[25]!! > ind.bollLower[25]!!)

        // MACD(12, 26, 9): hist == (dif - dea) * 2
        val difLast = ind.macdDif.last()!!
        val deaLast = ind.macdDea.last()!!
        val histLast = ind.macdHist.last()!!
        assertEquals((difLast - deaLast) * 2.0, histLast, 1e-6)

        // RSI(14): in [0, 100] and bullish (> 55) on rising trend
        assertNull(ind.rsi14[13])
        assertTrue(ind.rsi14.last()!! in 55.0..100.0)

        // KDJ(9, 3, 3): J == 3K - 2D
        val k = ind.kdjK.last()!!
        val d = ind.kdjD.last()!!
        val j = ind.kdjJ.last()!!
        assertEquals(3.0 * k - 2.0 * d, j, 1e-6)

        // 2. Verify PublicChartInterval 360D+ ranges + Index/Futures specs + Tencent fqkline parser
        assertEquals("2y", PublicChartInterval.D1.yahooRange)
        assertEquals(360, PublicChartInterval.D1.eastMoneyLimit)

        val base = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/appstock/app/fqkline/get") -> MockResponse().setBody(
                        """{"code":0,"data":{"sh000300":{"qfqday":[["2026-12-15","3900.0","3920.0","3935.0","3895.0","150000"],["2026-12-16","3922.0","3960.0","3970.0","3915.0","180000"]]}}}""",
                    )
                    p.contains("/v8/finance/chart/NQ%3DF") || p.contains("/v8/finance/chart/NQ=F") -> MockResponse().setBody(
                        """{"chart":{"result":[{"meta":{"symbol":"NQ=F","currency":"USD","instrumentType":"FUTURE","regularMarketPrice":21850.5,"previousClose":21600.0,"exchangeTimezoneName":"America/New_York"},"timestamp":[1765800000,1765886400],"indicators":{"quote":[{"open":[21550.0,21610.0],"high":[21700.0,21900.0],"low":[21500.0,21580.0],"close":[21600.0,21850.5],"volume":[50000,62000]}]}}]}}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val chartSvc = PublicMarketChartService(
            eastMoneyHisBaseUrl = base,
            yahooBaseUrl = base,
            tencentKlineBaseUrl = base,
            validationOptions = loopOpts,
            getMarketDataSourcePreference = { MarketDataSourcePreference.TENCENT },
        )
        // Verify 000300.SS / HSTECH.HK / ^RUT / ^SOX / ^GDAXI / ^FTSE / NQ=F mapped!
        assertNotNull(chartSvc.resolveMajorIndexSpec("000300.SS"))
        assertNotNull(chartSvc.resolveMajorIndexSpec("HSTECH.HK"))
        assertNotNull(chartSvc.resolveMajorIndexSpec("^RUT"))
        assertNotNull(chartSvc.resolveMajorIndexSpec("^SOX"))
        assertNotNull(chartSvc.resolveMajorIndexSpec("^GDAXI"))
        assertNotNull(chartSvc.resolveMajorIndexSpec("^FTSE"))
        assertTrue(chartSvc.resolveMajorIndexSpec("NQ=F")!!.isReferenceFutures)

        // Tencent K-line fetch & symbol matching for "000300.SS"
        val csi300 = chartSvc.fetchChart("000300.SS", "CN_A", PublicChartInterval.D1, "沪深300", "CNY")
        assertNotNull(csi300)
        assertEquals("tencent", csi300!!.sourceId)
        assertTrue(csi300.matchesSymbol("000300.SS"))
        assertEquals(2, csi300.bars.size)

        // Read-only reference index futures K-line works cleanly and carries `期货参考` badge!
        val nqChart = chartSvc.fetchChart("NQ=F", "US", PublicChartInterval.D1, "纳指期货", "USD")
        assertNotNull(nqChart)
        assertTrue(nqChart!!.isReferenceFutures)
        assertTrue(nqChart.sourceBadge(isZh = true).contains("期货参考"))
    }

    // -------------------------------------------------------------------------
    // Pillar 3: 8-Dimension US Market Sentiment Cockpit + Multi-Source Index Fallback
    // -------------------------------------------------------------------------
    @Test
    fun eightDimensionUsSentimentCockpitAndMultiSourceIndexFallback() = runBlocking {
        val svc = Round5MarketFeedService(allowLoopbackForTest = true)

        // 1. VIX / VIX3M Backwardation warning (> 1.0)
        val vixPts = listOf(
            SentimentCurvePoint("2026-12-15", 18.0),
            SentimentCurvePoint("2026-12-16", 24.5),
        )
        val vix3mPts = listOf(
            SentimentCurvePoint("2026-12-15", 20.0),
            SentimentCurvePoint("2026-12-16", 21.0),
        )
        val term = svc.buildVixTermDimension(vixPts, vix3mPts)
        assertEquals(DataQuality.CONFIRMED, term.dataQuality)
        assertTrue("VIX 24.5 / VIX3M 21.0 > 1.0 must flag Backwardation warning", term.isBackwardationWarning)
        assertEquals(24.5 / 21.0, term.currentValue!!, 1e-4)

        // 2. Credit Risk HYG/TLT & US 10Y normalization & SPX 200D SMA deviation
        val spx2Y = (0 until 220).map { i ->
            SentimentCurvePoint(LocalDate.of(2025, 4, 1).plusDays(i.toLong()).toString(), 5000.0 + i * 5.0)
        }
        val spxDim = svc.buildSpxMa200Dimension(spx2Y)
        assertEquals(DataQuality.CONFIRMED, spxDim.dataQuality)
        assertTrue("Rising SPX must be positive % above 200D SMA", spxDim.currentValue!! > 0.0)

        // 3. Alternative.me Crypto Fear & Greed parser
        val cryptoJson = """{"data":[{"value":"72","value_classification":"Greed","timestamp":"1765843200"},{"value":"64","value_classification":"Greed","timestamp":"1765756800"}]}"""
        val crypto = svc.parseAlternativeMeCryptoFngJson(cryptoJson)
        assertNotNull(crypto)
        assertEquals(UsSentimentDimensionId.CRYPTO_FNG, crypto!!.id)
        assertEquals(72.0, crypto.currentValue!!, 1e-4)
        assertEquals(2, crypto.points.size)

        // 4. Multi-source Tencent index fallback fixes CSI300 & HSTECH when Yahoo returns 500!
        val base = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.startsWith("/q=") -> MockResponse().setBody(
                        """v_sh000300="1~沪深300~000300~3950.50~3900.00~3910.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261217150000~50.50~1.29";""" + "\n" +
                            """v_hkHSTECH="100~恒生科技指数~HSTECH~4520.00~4400.00~4410.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261217160000~120.00~2.73";""",
                    )
                    else -> MockResponse().setResponseCode(500)
                }
            }
        }
        val feedSvc = Round5MarketFeedService(
            yahooBaseUrl = base,
            tencentQuoteBaseUrl = base,
            eastMoneyHisBaseUrl = base,
            getMarketDataSourcePreference = { MarketDataSourcePreference.TENCENT },
            allowLoopbackForTest = true,
        )
        val fetched = feedSvc.fetchPriorityIndices(setOf("CSI300", "HSTECH"), allowOnline = true)
        val csi = fetched.first { it.code == "CSI300" }
        val hst = fetched.first { it.code == "HSTECH" }
        assertEquals(DataQuality.CONFIRMED, csi.dataQuality)
        assertEquals(3950.50, csi.lastPrice!!, 0.01)
        assertEquals(129, csi.changeBps)
        assertEquals(DataQuality.CONFIRMED, hst.dataQuality)
        assertEquals(4520.00, hst.lastPrice!!, 0.01)
        assertEquals(273, hst.changeBps)
    }

    // -------------------------------------------------------------------------
    // Pillar 4: 3-Mode Top-30 US Heatmap + Tencent Real marketCapUsd Parsing
    // -------------------------------------------------------------------------
    @Test
    fun threeModeTop30UsHeatmapAndTencentRealMarketCaps() {
        assertEquals(30, Round5MarketFeedService.TOP_30_US_HEATMAP_SYMBOLS.size)

        // Parse real marketCapUsd from Tencent US batch response (field index 45 = 亿 USD = 1e8 USD!)
        val colsNvda = MutableList(50) { "0" }.apply {
            this[2] = "NVDA.OQ"
            this[3] = "142.50"
            this[4] = "138.00"
            this[32] = "3.26"
            this[45] = "34905.00" // 34,905 亿 USD = $3.4905T
        }
        val colsAapl = MutableList(50) { "0" }.apply {
            this[2] = "AAPL.OQ"
            this[3] = "248.00"
            this[4] = "247.50"
            this[32] = "0.20"
            this[45] = "37400.00" // 37,400 亿 USD = $3.74T
        }
        val feedSvc = Round5MarketFeedService(allowLoopbackForTest = true)
        val body = """v_usNVDA="${colsNvda.joinToString("~")}";""" + "\n" + """v_usAAPL="${colsAapl.joinToString("~")}";"""
        val parsed = feedSvc.parseTencentUsExtendedBatchBody(body)
        assertEquals(3_490_500_000_000.0, parsed["NVDA"]!!.marketCapUsd!!, 1e6)
        assertEquals(326, parsed["NVDA"]!!.regularChangeBps)
        assertEquals(3_740_000_000_000.0, parsed["AAPL"]!!.marketCapUsd!!, 1e6)

        // Mode 1: BY_CHANGE_ABS -> area = max(0.35, abs(changeBps / 100.0))
        val byMove = UsHeatmapModelBuilder.buildHotUsTiles(
            usTiles = emptyList(),
            extendedQuotes = parsed,
            isZh = true,
            limit = 30,
            areaMode = HeatmapAreaMode.BY_CHANGE_ABS,
        )
        assertEquals(30, byMove.size)
        val nvdaMove = byMove.first { it.input.id == "NVDA" }
        val aaplMove = byMove.first { it.input.id == "AAPL" }
        assertEquals(3.26, nvdaMove.input.areaWeight!!, 1e-4)
        assertEquals(0.35, aaplMove.input.areaWeight!!, 1e-4) // floor at 0.35 for +0.20%!

        // Mode 2: BY_MARKET_CAP -> uses real marketCapUsd for >= 12 capped stocks instead of equal-area!
        val bigExtMap = Round5MarketFeedService.TOP_30_US_HEATMAP_SYMBOLS.take(24).mapIndexed { idx, sym ->
            sym to UsExtendedQuoteSnapshot(
                symbol = sym,
                regularPrice = 100.0 + idx,
                regularChangeBps = 100 - idx * 5,
                preMarketPrice = null,
                preMarketChangeBps = null,
                postMarketPrice = null,
                postMarketChangeBps = null,
                sessionState = io.github.suirinx.gildstep.market.ExtendedSessionState.REGULAR,
                degradedFromOvernight = false,
                marketCapUsd = (3_500.0 - idx * 100.0) * 1e9,
                dataQuality = DataQuality.CONFIRMED,
            )
        }.toMap()
        val byCap = UsHeatmapModelBuilder.buildHotUsTiles(
            usTiles = emptyList(),
            extendedQuotes = bigExtMap,
            isZh = true,
            limit = 30,
            areaMode = HeatmapAreaMode.BY_MARKET_CAP,
        )
        assertEquals(24, byCap.size)
        assertTrue(byCap.all { (it.input.areaWeight ?: 0.0) > 1e11 })
    }

    // -------------------------------------------------------------------------
    // Pillar 5: 48h News, MarketHub Clobber Race, Top 50 Earnings, Form 4 XML & House 2026 PTR ZIP/PDF
    // -------------------------------------------------------------------------
    @Test
    fun news48hFilteringTop50EarningsAndMarketHubOfflineClobberFix() = runBlocking {
        val nowFixed = Instant.parse("2026-12-17T12:00:00Z")
        val base = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/api/zhibo/feed") -> MockResponse().setBody(
                        """{"result":{"data":{"feed":{"list":[
                            {"id":"s1","rich_text":"【美联储议息观察】市场聚焦利率路径","create_time":"2026-12-17 18:00:00"},
                            {"id":"s_old","rich_text":"【过时旧闻】三天前的消息应被48h过滤","create_time":"2026-12-13 08:00:00"}
                        ]}}}}""",
                    )
                    p.contains("/api/analyst/NVDA/earnings-date") -> MockResponse().setBody(
                        """{"data":{"announcement":"Earnings announcement for NVDA: May 28, 2026"}}""",
                    )
                    p.contains("/api/analyst/AAPL/earnings-date") -> MockResponse().setBody(
                        """{"data":{"announcement":"Earnings announcement* for AAPL: Apr 30, 2026","notification":"Derived from Zacks algorithm"}}""",
                    )
                    p.contains("/api/analyst/TSLA/earnings-date") -> MockResponse().setBody(
                        """{"data":{"announcement":""}}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        // 1. Newsflash 48h filter + zero static fallback offline!
        val newsSvc = MarketNewsflashService(
            eastMoneyNewsBaseUrl = base,
            yahooRssBaseUrl = base,
            sinaLiveBaseUrl = base,
            validationOptions = loopOpts,
            nowProvider = { nowFixed },
        )
        assertTrue("Offline newsflashes must be empty (zero fabricated fallback)", newsSvc.fetchNewsflashes(allowOnline = false).isEmpty())
        val liveNews = newsSvc.fetchNewsflashes(allowOnline = true, limit = 20)
        assertEquals(1, liveNews.size)
        assertEquals("sina724:s1", liveNews.first().id)

        // 2. US Top 50 Next Earnings parser (`官方排期 / Zacks 预估 / 待公告`)
        val radarSvc = MarketRadarService(
            nasdaqCalendarBaseUrl = base,
            validationOptions = loopOpts,
            nowProvider = { nowFixed },
        )
        val top3 = radarSvc.fetchTop50NextEarnings(
            symbols = listOf("NVDA", "AAPL", "TSLA"),
            allowOnline = true,
            referenceDate = java.time.LocalDate.of(2026, 4, 1),
        )
        assertEquals(3, top3.size)
        val nvdaEv = top3.first { it.symbol == "NVDA" }
        val aaplEv = top3.first { it.symbol == "AAPL" }
        val tslaEv = top3.first { it.symbol == "TSLA" }
        assertEquals("2026-05-28", nvdaEv.dateIso)
        assertEquals("官方排期", nvdaEv.sourceLabel)
        assertEquals("2026-04-30", aaplEv.dateIso)
        assertEquals("Zacks 预估", aaplEv.sourceLabel)
        assertEquals("TBD", tslaEv.dateIso)
        assertEquals("待公告", tslaEv.sourceLabel)

        // 3. MarketHubViewModel offline clobber-race regression: live indices/heatmap MUST survive `recompute(allowOnline = false)`!
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val container = GildstepAppContainer(
            appContext = ctx,
            dbName = "r7_hub_${UUID.randomUUID()}.db",
            cacheDbName = "r7_hub_cache_${UUID.randomUUID()}.db",
            databaseDirOverride = tempDir,
            secretCipher = object : SecretCipher {
                override fun encrypt(plaintext: ByteArray): ByteArray = plaintext.copyOf()
                override fun decrypt(ciphertext: ByteArray): ByteArray = ciphertext.copyOf()
            },
        )
        container.boot()
        val hubVm = MarketHubViewModel(container)
        val liveTile = UsHeatmapQuoteTile("NVDA", "NVIDIA Corp.", UsHeatmapCategory.TECH, "NV", 1200, 142_500_000L, 326, isLive = true)
        val liveIdx = MajorIndexSnapshot("NDX", "纳斯达克100", "Nasdaq-100", "US", 21_500_000_000L, 145, 22_000_000_000L, -227, true, "交易中", "Open", isLive = true)
        // Simulate live state arrived from concurrent refresh, then trigger offline recompute
        val stateField = MarketHubViewModel::class.java.getDeclaredField("_uiState").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        val mutableFlow = stateField.get(hubVm) as kotlinx.coroutines.flow.MutableStateFlow<io.github.suirinx.gildstep.viewmodel.MarketHubUiState>
        mutableFlow.value = mutableFlow.value.copy(
            majorIndices = listOf(liveIdx),
            usHeatmapTiles = listOf(liveTile),
            hotConceptThemes = MarketRadarAnalytics.computeConceptThemePerformance(heatmapTiles = listOf(liveTile)),
        )
        hubVm.recompute(allowOnline = false)
        assertTrue("Live majorIndices must NOT be clobbered by offline recompute!", hubVm.uiState.value.majorIndices.any { it.code == "NDX" && it.isLive })
        assertTrue("Live usHeatmapTiles must NOT be clobbered by offline recompute!", hubVm.uiState.value.usHeatmapTiles.any { it.symbol == "NVDA" && it.isLive })
        assertTrue("buildMarketSectorHeatmap() default must have ZERO fake numbers", MarketHubAnalytics.buildMarketSectorHeatmap().isEmpty())
    }

    @Test
    fun form4XmlParserAndHouseClerk2026ZipAndElectronicPdfExtractor() {
        val svc = DisclosureDirectoryService(allowLoopbackForTest = true)

        // 1. Expanded 22+ Form 4 executive directory + user held US tickers
        assertTrue(DisclosureDirectoryService.DEFAULT_FORM4_DIRECTORY.size >= 20)
        val withHeld = svc.buildForm4Directory(setOf("NVDA", "COIN"))
        assertTrue(withHeld.first { it.companySymbol == "NVDA" }.isHeldCompany)
        assertTrue(withHeld.any { it.companySymbol == "COIN" && it.isHeldCompany })

        // 2. XXE-safe SEC Form 4 XML parser
        val sampleForm4Xml = """<?xml version="1.0"?>
<ownershipDocument>
  <reportingOwner>
    <reportingOwnerId><rptOwnerName>HUANG JEN HSUN</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><officerTitle>President and CEO</officerTitle></reportingOwnerRelationship>
  </reportingOwner>
  <nonDerivativeTable>
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-12-10</value></transactionDate>
      <transactionCoding><transactionCode>S</transactionCode></transactionCoding>
      <transactionAmounts>
        <transactionShares><value>120000</value></transactionShares>
        <transactionPricePerShare><value>142.35</value></transactionPricePerShare>
      </transactionAmounts>
      <postTransactionAmounts>
        <sharesOwnedFollowingTransaction><value>75400000</value></sharesOwnedFollowingTransaction>
      </postTransactionAmounts>
    </nonDerivativeTransaction>
  </nonDerivativeTable>
</ownershipDocument>"""
        val f4Trades = svc.parseForm4Xml(sampleForm4Xml, "2026-12-12", "https://www.sec.gov/Archives/edgar/data/1045810/doc.xml")
        assertEquals(1, f4Trades.size)
        val tx = f4Trades.first()
        assertEquals("HUANG JEN HSUN", tx.reportingOwnerName)
        assertEquals("President and CEO", tx.officerTitle)
        assertEquals("S", tx.actionCode)
        assertEquals(120_000L, tx.shares)
        assertEquals(142.35, tx.priceUsd!!, 0.001)
        assertEquals(75_400_000L, tx.postTradeShares)

        // 3. House Clerk 2026FD.zip ZipInputStream parser (FilingType P & A only)
        val tsv = "Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID\n" +
            "Hon.\tPelosi\tNancy\t\tP\tCA11\t2026\t06/15/2026\t20026543\n" +
            "Hon.\tKhanna\tRo\t\tA\tCA17\t2026\t05/12/2026\t10061234\n" +
            "Hon.\tSkipped\tTest\t\tX\tNY01\t2026\t01/10/2026\t99999999\n"
        val zipBytes = ByteArrayOutputStream().use { baos ->
            ZipOutputStream(baos).use { zos ->
                zos.putNextEntry(ZipEntry("2026FD.txt"))
                zos.write(tsv.toByteArray(Charsets.UTF_8))
                zos.closeEntry()
            }
            baos.toByteArray()
        }
        val members = svc.parseHouseClerkIndexZip(zipBytes, year = 2026)
        assertEquals(2, members.size)
        val pelosi = members.first { it.memberName.contains("Pelosi") }
        assertTrue(pelosi.isFeatured)
        assertEquals("2026-06-15", pelosi.latestFilingDateIso)
        assertTrue(pelosi.filings.first().pdfUrl.endsWith("/public_disc/ptr-pdfs/2026/20026543.pdf"))

        // 4. Native FlateDecode Electronic PTR PDF text extraction vs Scanned PDF detection
        val pdfTextStream = "BT [(NVIDIA Corporation (NVDA) [ST] Purchase 06/10/2026 \$1,000,001 - \$5,000,000)] TJ ET"
        val compressed = ByteArrayOutputStream().use { out ->
            val deflater = Deflater()
            deflater.setInput(pdfTextStream.toByteArray(Charsets.ISO_8859_1))
            deflater.finish()
            val buf = ByteArray(1024)
            while (!deflater.finished()) {
                val n = deflater.deflate(buf)
                out.write(buf, 0, n)
            }
            deflater.end()
            out.toByteArray()
        }
        val electronicPdfBytes = ("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n".toByteArray(Charsets.ISO_8859_1) +
            compressed + "\nendstream\nendobj\n%%EOF".toByteArray(Charsets.ISO_8859_1))
        val elecRes = svc.parsePtrPdfBytes(electronicPdfBytes, "20026543", "https://disclosures-clerk.house.gov/p.pdf", "Nancy Pelosi", "CA11", "2026-06-15")
        assertFalse("Electronic PDF with extracted trade must NOT be flagged scanned", elecRes.isScannedPdf)
        assertEquals(1, elecRes.trades.size)
        assertEquals("NVDA", elecRes.trades.first().ticker)
        assertEquals("Purchase", elecRes.trades.first().txType)
        assertEquals("\$1,000,001 - \$5,000,000", elecRes.trades.first().amountRangeRaw)
        assertEquals("2026-06-10", elecRes.trades.first().txDateIso)

        val scannedPdfBytes = "%PDF-1.4\n1 0 obj\n<< /Subtype /Image >>\nstream\nBINARY_SCAN_PIXELS\nendstream\n%%EOF".toByteArray(Charsets.ISO_8859_1)
        val scannedRes = svc.parsePtrPdfBytes(scannedPdfBytes, "20029999", "https://disclosures-clerk.house.gov/scan.pdf", "John Doe", "TX01", "2026-06-16")
        assertTrue("Image-only PDF must be flagged isScannedPdf = true for Offline ML Kit OCR!", scannedRes.isScannedPdf)
        assertTrue(scannedRes.trades.isEmpty())
    }

    @Test
    fun nasdaqLiveReportTextParsesEmbeddedMmDdYyyyAndNullFallsThroughToSurprise() = runBlocking {
        val observedHeaders = mutableListOf<Pair<String?, String?>>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                synchronized(observedHeaders) {
                    observedHeaders += (request.getHeader("Origin") to request.getHeader("Referer"))
                }
                return when {
                    path.contains("/api/analyst/AAPL/earnings-date") -> MockResponse().setBody(
                        """{"data":{"announcement":null,"reportText":"Apple Inc. Common Stock is estimated to report earnings on 02/04/2027. The upcoming earnings date is derived from an algorithm based on a company's historical reporting dates."}}""",
                    )
                    path.contains("/api/analyst/NVDA/earnings-date") -> MockResponse().setBody(
                        """{"data":{"announcement":null,"reportText":"NVIDIA Corporation upcoming earnings date has not been announced yet."}}""",
                    )
                    path.contains("/api/company/NVDA/earnings-surprise") -> MockResponse().setBody(
                        """{"data":{"earningsSurpriseTable":{"rows":[{"dateReported":"11/19/2026","eps":"1.30"}]}}}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val baseUrl = server.url("/").toString().trimEnd('/')
        val radar = MarketRadarService(
            nasdaqCalendarBaseUrl = baseUrl,
            validationOptions = loopOpts,
        )
        // 1. Direct unit check of parseNasdaqAnalystEarningsDateJson with live `reportText`
        val aaplBody = """{"data":{"announcement":null,"reportText":"Apple Inc. Common Stock is estimated to report earnings on 02/04/2027. The upcoming earnings date is derived from an algorithm based on a company's historical reporting dates."}}"""
        val aaplEvent = radar.parseNasdaqAnalystEarningsDateJson("AAPL", aaplBody)
        assertNotNull(aaplEvent)
        assertEquals("2027-02-04", aaplEvent!!.dateIso)
        assertEquals("Zacks 预估", aaplEvent.timeLabelZh)
        assertEquals("Zacks 预估", aaplEvent.sourceLabel)
        assertFalse(aaplEvent.verified)

        // 2. Missing date in `reportText` must return null so `fetchTop50NextEarnings` falls through to `earnings-surprise`
        val noDateBody = """{"data":{"announcement":null,"reportText":"NVIDIA Corporation upcoming earnings date has not been announced yet."}}"""
        assertNull(radar.parseNasdaqAnalystEarningsDateJson("NVDA", noDateBody))

        // 3. End-to-end `fetchTop50NextEarnings` for AAPL + NVDA (verifying Origin/Referer headers too)
        val events = radar.fetchTop50NextEarnings(symbols = listOf("AAPL", "NVDA"), allowOnline = true)
        assertEquals(2, events.size)
        val aapl = events.first { it.symbol == "AAPL" }
        assertEquals("2027-02-04", aapl.dateIso)
        assertEquals("Zacks 预估", aapl.timeLabelZh)
        assertEquals("Zacks 预估", aapl.sourceLabel)

        val nvda = events.first { it.symbol == "NVDA" }
        assertEquals("TBD", nvda.dateIso)
        assertEquals("待公告", nvda.timeLabelZh)
        assertEquals("待公告", nvda.sourceLabel)
        assertTrue("Should preserve last reported date from earnings-surprise fallback", nvda.summaryZh.contains("11/19/2026"))

        assertEquals(3, observedHeaders.size)
        assertTrue(
            "All Nasdaq API calls must send Origin + Referer headers",
            observedHeaders.all { it.first == "https://www.nasdaq.com" && it.second == "https://www.nasdaq.com/" },
        )
    }
}
