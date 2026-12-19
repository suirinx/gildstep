package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.domain.analytics.MarketHubAnalytics
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.MarketNewsflashService
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.market.QdiiQuotaAndDisclosureFetcher
import io.github.suirinx.gildstep.market.RealtimeTranslationService
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.market.TranslationStatus
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.market.providers.YahooProvider
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.ui.localizedPortfolioGroupName
import io.github.suirinx.gildstep.ui.screens.localizedSyncNotice
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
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
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Round 2 Verification Suite covering T21, T22, T23, and T24 on Android:
 * - T21: Scheme A `zh-CN` bilingual purity (`strings.xml`, structured sync notices, zero UI jargon English)
 * - T22: `en` zero-Han purity (default groups, catalogs, disclosures, instant locale + Glance widget sync)
 * - T23: Authentic US stock/ETF official English naming across Chinese/pinyin search and online merges
 * - T24: 3-Layer bidirectional real-time news translation with US anchor lock, SQLite cache, and kill-switch
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LanguageSyncAndUsNamingTest {

    private lateinit var server: MockWebServer
    private val loopOpts = PolicyValidationOptions(allowLoopbackForTest = true)
    private val containers = mutableListOf<GildstepAppContainer>()
    private val dbNames = mutableListOf<String>()

    @Before
    fun setUp() {
        server = MockWebServer()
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

    private fun newContainer(): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "lang_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "langc_$db"
        dbNames += db
        dbNames += cache
        return GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
        ).also { containers += it }
    }

    @Test
    fun t21AndT22SchemeAPurityAndZeroHanInEnglishCatalogsAndWidgets() = runBlocking {
        // 1. Default Round 2 safety & translation preferences
        val defaults = UserPreferences()
        assertTrue("Real-time translation should default ON", defaults.realtimeTranslationEnabled)
        assertEquals("US market quotes must default to PUBLIC free feeds", UsMarketDataSource.PUBLIC, defaults.usMarketDataSource)
        assertTrue("Broker Order Limit = 0 read-only lock must default ON", defaults.brokerReadOnlyLock)

        // 2. Built-in default portfolio groups localize cleanly without leaking Chinese in English mode
        assertEquals("投资资产", localizedPortfolioGroupName(AccountRepository.DEFAULT_INVESTMENT_GROUP_ID, "投资资产", isZh = true))
        assertEquals("Investment Portfolio", localizedPortfolioGroupName(AccountRepository.DEFAULT_INVESTMENT_GROUP_ID, "投资资产", isZh = false))
        assertEquals("生活与负债", localizedPortfolioGroupName(AccountRepository.DEFAULT_NET_WORTH_GROUP_ID, "生活与负债", isZh = true))
        assertEquals("Personal & Liabilities", localizedPortfolioGroupName(AccountRepository.DEFAULT_NET_WORTH_GROUP_ID, "生活与负债", isZh = false))

        // 3. Structured sync notices localize cleanly in BOTH zh-CN and en (no raw English error leaks in zh-CN!)
        assertFalse(localizedSyncNotice("PAIRING_FAILED", isZh = true).contains("Pairing failed"))
        assertFalse(localizedSyncNotice("RESTORE_FAILED", isZh = true).contains("Restore failed"))
        assertFalse(UsStockNamePolicy.containsHan(localizedSyncNotice("PAIRING_FAILED", isZh = false)))
        assertFalse(UsStockNamePolicy.containsHan(localizedSyncNotice("SYNC_OK:+2/↑1", isZh = false)))
        for (code in listOf("SYNC_PENDING", "SYNC_CONFLICTS", "INTEGRITY_ERROR", "UNEXPECTED_ERROR")) {
            assertFalse(localizedSyncNotice(code, isZh = true).contains("同步完成"))
            assertFalse(localizedSyncNotice(code, isZh = false).contains("Sync completed"))
        }

        // 4. Every catalog item, QDII quota item, fund disclosure, heatmap tile, and 13F/public disclosure
        //    produces 0 Han characters when rendered in English (`isZh = false`)!
        for (item in SymbolSearchService.CURATED_CATALOG) {
            val enName = item.displayName(isZh = false)
            assertFalse("Catalog item ${item.symbol} leaked Han in en mode: $enName", UsStockNamePolicy.containsHan(enName))
        }
        for (q in QdiiQuotaAndDisclosureFetcher.curatedQdiiQuotaItems()) {
            val enName = q.displayName(isZh = false)
            assertFalse("QDII quota ${q.fundCode} leaked Han in en mode: $enName", UsStockNamePolicy.containsHan(enName))
            assertFalse("QDII noticeEn leaked Han: ${q.limitChangedNoticeEn}", UsStockNamePolicy.containsHan(q.limitChangedNoticeEn.orEmpty()))
        }
        for (code in listOf("016532", "050025", "510300", "513180", "017091", "110011")) {
            val disc = QdiiQuotaAndDisclosureFetcher.curatedFundDisclosure(code)
            assertFalse("Disclosure $code leaked Han in en: ${disc.displayName(false)}", UsStockNamePolicy.containsHan(disc.displayName(false)))
            for (pos in disc.positions) {
                assertFalse("Disclosed holding ${pos.symbol} leaked Han in en: ${pos.displayName(false)}", UsStockNamePolicy.containsHan(pos.displayName(false)))
            }
        }
        for (tile in MarketHubAnalytics.buildMarketSectorHeatmap()) {
            assertFalse("Sector tile ${tile.key} leaked Han in en: ${tile.displayName(false)}", UsStockNamePolicy.containsHan(tile.displayName(false)))
        }
        for (entry in MarketHubAnalytics.defaultCuratedDisclosures()) {
            assertFalse(UsStockNamePolicy.containsHan(entry.displayEntityName(false)))
            assertFalse(UsStockNamePolicy.containsHan(entry.displaySourceName(false)))
        }

        // 5. Runtime locale switch persists localeTag into WidgetSnapshotStore immediately!
        val c = newContainer()
        c.boot()
        c.ledgerRepo.initializeFreshVaultIdentity()
        c.preferencesRepo.update { it.copy(locale = AppLocale.EN) }
        c.refreshSafeWidgetStatusSuspending()
        val statusEn = WidgetSnapshotStore.readSafeStatus(ApplicationProvider.getApplicationContext())
        assertEquals("en", statusEn.localeTag)

        c.preferencesRepo.update { it.copy(locale = AppLocale.ZH_CN) }
        c.refreshSafeWidgetStatusSuspending()
        val statusZh = WidgetSnapshotStore.readSafeStatus(ApplicationProvider.getApplicationContext())
        assertEquals("zh-CN", statusZh.localeTag)
    }

    @Test
    fun t23AuthenticUsStockNamingInLocalChineseSearchAndYahooOverEastMoneyMerge() = runBlocking {
        // 1. ALL US entries in CURATED_CATALOG MUST have authentic official English names (0 Han characters)
        val usEntries = SymbolSearchService.CURATED_CATALOG.filter { UsStockNamePolicy.isUsMarket(it.market) }
        assertTrue(usEntries.size >= 18)
        for (entry in usEntries) {
            assertFalse("US symbol ${entry.symbol} must NOT contain Han characters: ${entry.name}", UsStockNamePolicy.containsHan(entry.name))
            assertEquals(entry.name, entry.displayName(isZh = true))
            assertEquals(entry.name, entry.displayName(isZh = false))
        }

        // 2. Searching by Chinese alias or pinyin ('英伟达', 'ywd', '苹果', 'pg') MUST match & return official English!
        val service = SymbolSearchService()
        val byCnNvda = service.searchLocal("英伟达")
        assertEquals("NVDA", byCnNvda.first().symbol)
        assertEquals("NVIDIA Corp.", byCnNvda.first().name)

        val byPyNvda = service.searchLocal("ywd")
        assertEquals("NVDA", byPyNvda.first().symbol)
        assertEquals("NVIDIA Corp.", byPyNvda.first().name)

        val byCnAapl = service.searchLocal("苹果")
        assertEquals("AAPL", byCnAapl.first().symbol)
        assertEquals("Apple Inc.", byCnAapl.first().name)

        val byFundDiscovery = service.findFundsHoldingSymbol("英伟达")
        assertTrue("Company fund search by Chinese alias '英伟达' must find Nasdaq-100 funds", byFundDiscovery.any { it.symbol == "016532" })

        // 3. Online search merge: EastMoney returns Chinese-translated US stock name, Yahoo returns official English ->
        //    MUST resolve to authentic official English name (0 Han)!
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/api/suggest/get") -> MockResponse().setBody(
                        """{"QuotationCodeTable":{"Data":[{"Code":"CRWD","Name":"众击控股","PinYin":"ZJKG","MktNum":"105","Classify":"UsStock","SecurityTypeName":"美股"},{"Code":"NVDA","Name":"英伟达","PinYin":"YWD","MktNum":"105","Classify":"UsStock","SecurityTypeName":"美股"}]}}""",
                    )
                    p.contains("/FundSearchAPI.ashx") -> MockResponse().setBody("""{"Datas":[]}""")
                    p.contains("/s3/") -> MockResponse().setBody("""v_hint="us~CRWD.OQ~众击~zj~GP";""")
                    p.contains("/v1/finance/search") -> MockResponse().setBody(
                        """{"quotes":[{"symbol":"CRWD","shortname":"CrowdStrike Holdings, Inc.","quoteType":"EQUITY"},{"symbol":"NVDA","shortname":"NVIDIA Corporation","quoteType":"EQUITY"}]}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val onlineSvc = SymbolSearchService(
            eastMoneySearchBaseUrl = baseUrl,
            eastMoneyFundSuggestBaseUrl = baseUrl,
            tencentSmartboxBaseUrl = baseUrl,
            yahooSearchBaseUrl = baseUrl,
            validationOptions = loopOpts,
        )
        val online = onlineSvc.searchOnline("CRWD", allowOnline = true)
        val crwd = online.firstOrNull { it.symbol == "CRWD" }
        assertNotNull(crwd)
        assertEquals("CrowdStrike Holdings, Inc.", crwd!!.name)
        assertFalse(UsStockNamePolicy.containsHan(crwd.name))

        val nvda = online.firstOrNull { it.symbol == "NVDA" }
        assertNotNull(nvda)
        assertEquals("NVIDIA Corp.", nvda!!.name)
    }

    @Test
    fun t24ThreeLayerTranslatorUsAnchorLockSqliteCacheAndKillSwitch() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val cacheName = "tr_cache_${UUID.randomUUID().toString().take(8)}.db"
        dbNames += cacheName
        val cacheHelper = MarketCacheDbHelper(ctx, dbName = cacheName)

        // 1. US Stock Anchor Protection roundtrip
        val srcHeadline = "NVIDIA Corp. (NVDA) and Apple Inc. (AAPL) beat Wall Street earnings estimates"
        val protected = UsStockNamePolicy.protectUsStockNamesForTranslation(srcHeadline)
        assertFalse(protected.protectedText.contains("NVIDIA"))
        assertFalse(protected.protectedText.contains("Apple"))
        assertTrue(protected.tokenMap.isNotEmpty())
        val simulatedMachineZh = protected.protectedText
            .replace("and", "与")
            .replace("beat Wall Street earnings estimates", "业绩超出华尔街预期")
        val restored = UsStockNamePolicy.restoreProtectedUsStockNames(simulatedMachineZh, protected.tokenMap)
        assertTrue("Restored headline must keep NVIDIA Corp. verbatim: $restored", restored.contains("NVIDIA Corp."))
        assertTrue("Restored headline must keep Apple Inc. verbatim: $restored", restored.contains("Apple Inc."))
        assertTrue("Restored headline must keep NVDA verbatim: $restored", restored.contains("NVDA"))
        assertTrue("Restored headline must keep AAPL verbatim: $restored", restored.contains("AAPL"))

        // 2. L1 0ms offline SEC 8-K template (ZERO network calls!)
        val baseUrl = server.url("/").toString().trimEnd('/')
        var myMemoryHits = 0
        var googleHits = 0
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/get?") -> {
                        myMemoryHits += 1
                        val q = request.requestUrl?.queryParameter("q").orEmpty()
                        // Verify ZERO user portfolio data or canary leaked!
                        assertFalse(q.contains("8362517"))
                        if (q.contains("FORCE_FALLBACK")) {
                            MockResponse().setResponseCode(503)
                        } else if (request.requestUrl?.queryParameter("langpair")?.endsWith("|zh-CN") == true) {
                            MockResponse().setBody("""{"responseData":{"translatedText":"$q 发布季度营收强劲增长"}}""")
                        } else {
                            MockResponse().setBody("""{"responseData":{"translatedText":"PBOC maintains steady LPR fixing across 1Y and 5Y tenors"}}""")
                        }
                    }
                    p.contains("/translate_a/single") -> {
                        googleHits += 1
                        val q = request.requestUrl?.queryParameter("q").orEmpty()
                        MockResponse().setBody("""[[["$q 备用通道翻译成功","$q",null,null,10]]]""")
                    }
                    p.contains("/comm/web/getFastNewsList") -> {
                        val freshBjTime = java.time.ZonedDateTime.now(java.time.ZoneId.of("Asia/Shanghai"))
                            .minusHours(2)
                            .format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))
                        MockResponse().setBody(
                            """{"data":{"fastNewsList":[{"code":"em1","title":"央行维持流动性合理充裕","summary":"市场资金面平稳","showTime":"$freshBjTime"}]}}""",
                        )
                    }
                    p.contains("/rss/2.0/headline") -> MockResponse().setBody(
                        """<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><item><title>Apple Inc. (AAPL) announces new silicon roadmap</title><description>Apple Inc. detailed chip architecture updates.</description><guid>y1</guid></item></channel></rss>""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val translator = RealtimeTranslationService(
            cacheDbHelper = cacheHelper,
            myMemoryBaseUrl = baseUrl,
            googleTranslateBaseUrl = baseUrl,
            validationOptions = loopOpts,
        )

        val l1Res = translator.translateText(
            "NVIDIA Corp. (NVDA) Form 8-K Item 2.02: Quarterly Financial Results Filed",
            targetLocale = AppLocale.ZH_CN,
            realtimeTranslationEnabled = true,
        )
        assertEquals(TranslationStatus.L1_TEMPLATE, l1Res.status)
        assertTrue(l1Res.displayText.contains("NVIDIA Corp. (NVDA)"))
        assertTrue(l1Res.displayText.contains("季度/年度财务业绩公告"))
        assertEquals("L1 template must make ZERO network requests", 0, server.requestCount)

        // 3. Settings kill-switch (`realtimeTranslationEnabled = false`) -> ZERO network requests!
        val killedRes = translator.translateText(
            "NVIDIA Corp. announces next-gen Blackwell supply ramp",
            targetLocale = AppLocale.ZH_CN,
            realtimeTranslationEnabled = false,
        )
        assertEquals(TranslationStatus.UNTRANSLATED, killedRes.status)
        assertEquals("Kill-switch must make ZERO outbound translation calls", 0, server.requestCount)

        // 4. L3 MyMemory primary + US Anchor Lock + L2 SQLite Cache hit on 2nd call!
        val liveEnToZh = translator.translateText(
            "NVIDIA Corp. announces next-gen Blackwell supply ramp",
            targetLocale = AppLocale.ZH_CN,
            realtimeTranslationEnabled = true,
        )
        assertEquals(TranslationStatus.TRANSLATED, liveEnToZh.status)
        assertTrue("US official name must be restored verbatim", liveEnToZh.displayText.contains("NVIDIA Corp."))
        assertEquals(1, myMemoryHits)

        // Second identical request MUST hit L2 SQLite cache with ZERO additional HTTP calls!
        val cachedSecond = translator.translateText(
            "NVIDIA Corp. announces next-gen Blackwell supply ramp",
            targetLocale = AppLocale.ZH_CN,
            realtimeTranslationEnabled = true,
        )
        assertEquals(TranslationStatus.CACHED, cachedSecond.status)
        assertEquals(liveEnToZh.displayText, cachedSecond.displayText)
        assertEquals("L2 SQLite cache must prevent duplicate outbound HTTP calls", 1, myMemoryHits)

        // 5. Fallback to Google Translate when MyMemory returns 503
        val fallbackRes = translator.translateText(
            "Apple Inc. FORCE_FALLBACK guidance update",
            targetLocale = AppLocale.ZH_CN,
            realtimeTranslationEnabled = true,
        )
        assertEquals(TranslationStatus.TRANSLATED, fallbackRes.status)
        assertEquals(1, googleHits)
        assertTrue(fallbackRes.displayText.contains("Apple Inc."))

        // 6. Bidirectional ZH -> EN translation + MarketNewsflashService parsing
        val newsSvc = MarketNewsflashService(
            eastMoneyNewsBaseUrl = baseUrl,
            yahooRssBaseUrl = baseUrl,
            sinaLiveBaseUrl = baseUrl,
            validationOptions = loopOpts,
        )
        val rawFlashes = newsSvc.fetchNewsflashes(allowOnline = true, limit = 6)
        assertTrue(rawFlashes.any { it.id == "em724:em1" })
        assertTrue(rawFlashes.any { it.id == "yahoo:y1" })

        val enNews = translator.translateNewsflashes(rawFlashes.filter { it.id == "em724:em1" }, AppLocale.EN, realtimeTranslationEnabled = true)
        assertEquals(1, enNews.size)
        assertEquals(TranslationStatus.TRANSLATED, enNews.first().titleStatus)
        assertFalse(UsStockNamePolicy.containsHan(enNews.first().displayTitle))
        assertTrue(enNews.first().hasOriginalToggle)

        cacheHelper.close()
    }

    @Test
    fun t25OptInUsMarketDataSourceRoutingDefaultsToPublicAndFallsBackCleanly() = runBlocking {
        val baseUrl = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return if (p.contains("/v8/finance/chart/")) {
                    MockResponse().setBody(
                        """{"chart":{"result":[{"meta":{"symbol":"NVDA","currency":"USD","regularMarketPrice":142.50,"chartPreviousClose":140.00,"regularMarketTime":1765890000}}],"error":null}}""",
                    )
                } else {
                    MockResponse().setResponseCode(404)
                }
            }
        }

        val nvdaId = InstrumentIdentityResolver.resolve("NVDA", "US")
        var currentSource = UsMarketDataSource.PUBLIC
        var schwabCalls = 0
        var schwabShouldFail = false

        val quoteSvc = MarketQuoteService(
            marketCacheDbHelper = null,
            yahooProvider = YahooProvider(baseUrl = baseUrl, validationOptions = loopOpts),
            getUsMarketDataSource = { currentSource },
            schwabQuoteProvider = { identity ->
                schwabCalls += 1
                if (schwabShouldFail) {
                    null
                } else {
                    UnifiedQuote(
                        instrumentId = identity.identityKey,
                        source = "schwab",
                        originalSymbol = identity.standardSymbol,
                        market = "US",
                        currency = "USD",
                        priceUnit = "share",
                        priceScaled = 143_250_000L,
                        prevCloseScaled = 140_000_000L,
                        priceType = "spot",
                        marketTradeDate = "2026-12-16",
                        observedAt = "2026-12-16T15:00:00Z",
                        fetchedAt = "2026-12-16T15:00:01Z",
                        firstAvailableAt = "2026-12-16T15:00:00Z",
                    )
                }
            },
        )

        // 1. Default PUBLIC mode -> uses Yahoo, ZERO calls to Schwab!
        val publicQuote = quoteSvc.fetchQuote(nvdaId)
        assertNotNull(publicQuote)
        assertEquals("yahoo", publicQuote!!.source)
        assertEquals(142_500_000L, publicQuote.priceScaled)
        assertEquals("Default PUBLIC mode must NOT invoke Schwab API", 0, schwabCalls)

        // 2. Explicit opt-in SCHWAB mode -> routes to Schwab official quote first!
        currentSource = UsMarketDataSource.SCHWAB
        val schwabQuote = quoteSvc.fetchQuote(nvdaId)
        assertNotNull(schwabQuote)
        assertEquals("schwab", schwabQuote!!.source)
        assertEquals(143_250_000L, schwabQuote.priceScaled)
        assertEquals(1, schwabCalls)

        // 3. When Schwab token expires / fails -> gracefully falls back to public Yahoo!
        schwabShouldFail = true
        val fallbackQuote = quoteSvc.fetchQuote(nvdaId)
        assertNotNull(fallbackQuote)
        assertEquals("yahoo", fallbackQuote!!.source)
        assertEquals(142_500_000L, fallbackQuote.priceScaled)
        assertEquals(2, schwabCalls)
    }
}
