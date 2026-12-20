package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEventKind
import io.github.suirinx.gildstep.domain.analytics.MatchedCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.TechnicalIndicatorEngine
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.DisclosureDirectoryService
import io.github.suirinx.gildstep.market.MarketRadarService
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartService
import io.github.suirinx.gildstep.market.PtrPdfParseResult
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.ui.screens.filterTop50Next7Days
import java.io.File
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Round 7.3 Wave 1 Android Fixes Verification Suite:
 * 1. P0 Search Crash Fix: canonical `(market, symbol)` deduplication across local holdings + online results
 * 2. Heatmap Market Cap 10× Inflation Fix: Tencent US `fields[45]`/`fields[44]` in 亿 USD (`1e8`) + `BRK.B` + Yahoo preservation
 * 3. Congress PTR Offline OCR: hardened parser (`(NVDA)`, `[AAPL]`, spaced parens, bare OCR tickers), diagnostic fields & ProGuard ML Kit keep rules
 * 4. US Top-50 Earnings Calendar: strictly next 7 days (`todayIso..today+7d`) + nearest upcoming beyond 7D
 * 5. K-Line Full-Width `VOL | MACD | RSI | KDJ` + `MA | BOLL` indicator & layout invariants
 */
class Round73FixesAndroidTest {

    // -------------------------------------------------------------------------
    // Fix 1: P0 Search Crash — Canonical `(market, symbol)` Deduplication
    // -------------------------------------------------------------------------
    @Test
    fun searchDeduplicatesLocalEtfAndOnlineStockForSameMarketAndSymbol() = runBlocking {
        val searchSvc = SymbolSearchService(validationOptions = PolicyValidationOptions(allowLoopbackForTest = true))

        // Exact crash repro: local `US:US:etf:QQQ` + online EastMoney `US:US:stock:QQQ`
        val localQqq = SymbolSearchResult(
            symbol = "QQQ",
            name = "Invesco QQQ Trust",
            market = "US",
            exchange = "NASDAQ",
            assetClass = "etf",
            currency = "USD",
            identityKey = "US:US:etf:QQQ",
            pinyinFull = "nasdaq100etf",
            pinyinInitials = "nsdk",
            themes = listOf("nasdaq100"),
            isLocalHolding = true,
            isOnlineResult = false,
            nameEn = "Invesco QQQ Trust",
        )
        val onlineQqqStock = SymbolSearchResult(
            symbol = "QQQ",
            name = "纳斯达克100ETF",
            market = "US",
            exchange = "NASDAQ",
            assetClass = "equity",
            currency = "USD",
            identityKey = "US:US:stock:QQQ",
            pinyinFull = "",
            pinyinInitials = "qqq",
            isLocalHolding = false,
            isOnlineResult = true,
            lastPriceScaled = 512_340_000L,
        )

        val merged = searchSvc.mergeLocalAndOnlineResults(
            localResults = listOf(localQqq),
            onlineResults = listOf(onlineQqqStock),
            limit = 20,
        )
        assertEquals("Local ETF + Online Stock for US QQQ must collapse into 1 unique entry!", 1, merged.size)
        val only = merged.single()
        assertEquals("QQQ", only.symbol)
        assertEquals("US", only.market)
        assertEquals("etf", only.assetClass)
        assertTrue(only.isLocalHolding)
        assertEquals(512_340_000L, only.lastPriceScaled)
        assertEquals("Invesco QQQ Trust", only.name)
        assertEquals("nsdk", only.pinyinInitials)

        // Also verify `searchLocal` with a local holding whose assetClass differs from curated catalog (`equity` vs `etf`)
        val localAsset = AssetRecord(
            id = "asset-qqq",
            instrumentId = "inst-qqq",
            accountId = "acc-1",
            groupId = "grp-inv",
            symbol = "QQQ",
            market = "US",
            assetClass = "equity",
            name = "QQQ Holding",
            currency = "USD",
            quoteUnit = "share",
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )
        val localMatches = searchSvc.searchLocal("q", localAssets = listOf(localAsset), limit = 30)
        val distinctMarketSymbols = localMatches.map { "${it.market.uppercase()}_${it.symbol.uppercase()}" }
        assertEquals(
            "searchLocal(\"q\") must NEVER emit duplicate (market, symbol) keys!",
            distinctMarketSymbols.distinct().size,
            distinctMarketSymbols.size,
        )
        val qqqEntry = localMatches.first { it.market == "US" && it.symbol == "QQQ" }
        assertTrue("Matched curated QQQ should inherit isLocalHolding=true", qqqEntry.isLocalHolding)

        // Also verify `searchOnline` deduplicates overlapping EastMoney (stock) + Yahoo (ETF) responses
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path.orEmpty()
                return when {
                    p.contains("/api/suggest/get") -> MockResponse().setBody(
                        """{"QuotationCodeTable":{"Data":[{"Code":"QQQ","Name":"景顺QQQ","Classify":"UsStock","SecurityTypeName":"美股","MktNum":"105","PinYin":"jsqqq"}]}}""",
                    )
                    p.contains("/v1/finance/search") -> MockResponse().setBody(
                        """{"quotes":[{"symbol":"QQQ","shortname":"Invesco QQQ Trust","quoteType":"ETF"}]}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        try {
            val base = server.url("/").toString().trimEnd('/')
            val onlineSvc = SymbolSearchService(
                eastMoneySearchBaseUrl = base,
                eastMoneyFundSuggestBaseUrl = base,
                tencentSmartboxBaseUrl = base,
                yahooSearchBaseUrl = base,
                validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )
            val online = onlineSvc.searchOnline("QQQ", allowOnline = true, limit = 15)
            assertEquals("Online EastMoney stock + Yahoo ETF for QQQ must collapse to 1 item", 1, online.size)
            assertEquals("etf", online.single().assetClass)
            assertEquals("Invesco QQQ Trust", online.single().name)
        } finally {
            server.shutdown()
        }
    }

    // -------------------------------------------------------------------------
    // Fix 2: Heatmap Market Cap 10× Inflation Fix + `BRK.B` Normalization
    // -------------------------------------------------------------------------
    @Test
    fun tencentUsMarketCapUses1e8UsdAndHandlesBrkBAndYahooExactUsd() {
        val svc = Round5MarketFeedService(allowLoopbackForTest = true)

        fun buildTencentLine(varName: String, name: String, code: String, price: String, prev: String, pct: String, field44: String, field45: String): String {
            val cols = MutableList(50) { "0" }
            cols[0] = "200"
            cols[1] = name
            cols[2] = code
            cols[3] = price
            cols[4] = prev
            cols[32] = pct
            cols[44] = field44
            cols[45] = field45
            return """v_$varName="${cols.joinToString("~")}";"""
        }

        val body = listOf(
            // NVDA: 29587.20 亿 USD -> $2.95872T (NOT $29.59T!)
            buildTencentLine("usNVDA", "英伟达", "NVDA.OQ", "121.50", "120.00", "1.25", "29000.00", "29587.20"),
            // AAPL: 47457.75 亿 USD -> $4.745775T
            buildTencentLine("usAAPL", "苹果", "AAPL.OQ", "242.10", "240.00", "0.88", "47000.00", "47457.75"),
            // MSFT: field45 blank -> falls back cleanly to field44 (31200.50 亿 USD -> $3.12005T)
            buildTencentLine("usMSFT", "微软", "MSFT.OQ", "420.00", "418.00", "0.48", "31200.50", ""),
            // BRK.B.N -> canonical "BRK.B" with 10500.00 亿 USD -> $1.05T
            buildTencentLine("usBRK_B", "伯克希尔-B", "BRK.B.N", "485.00", "480.00", "1.04", "10200.00", "10500.00"),
        ).joinToString("\n")

        val parsed = svc.parseTencentUsExtendedBatchBody(body, Instant.parse("2026-03-10T15:00:00Z"))
        assertEquals(4, parsed.size)

        val nvdaCap = parsed["NVDA"]?.marketCapUsd
        assertNotNull(nvdaCap)
        assertEquals(2_958_720_000_000.0, nvdaCap!!, 1_000.0)

        val aaplCap = parsed["AAPL"]?.marketCapUsd
        assertNotNull(aaplCap)
        assertEquals(4_745_775_000_000.0, aaplCap!!, 1_000.0)

        val msftCap = parsed["MSFT"]?.marketCapUsd
        assertNotNull(msftCap)
        assertEquals(3_120_050_000_000.0, msftCap!!, 1_000.0)

        val brk = parsed["BRK.B"]
        assertNotNull("BRK.B.N must normalize to canonical BRK.B", brk)
        assertEquals(1_050_000_000_000.0, brk!!.marketCapUsd!!, 1_000.0)

        // Yahoo exact USD `marketCap` must NOT be re-multiplied
        val yahooRaw = """{"chart":{"result":[{"meta":{"regularMarketPrice":121.5,"chartPreviousClose":120.0,"marketCap":2958720000000,"marketState":"REGULAR","regularMarketTime":1773154800},"timestamp":[1773068400,1773154800],"indicators":{"quote":[{"close":[120.0,121.5]}]}}]}}"""
        val yahooSnap = svc.parseYahooExtendedChartMeta("NVDA", yahooRaw, Instant.parse("2026-03-10T15:00:00Z"))
        assertNotNull(yahooSnap)
        assertEquals(2_958_720_000_000.0, yahooSnap!!.marketCapUsd!!, 1.0)
    }

    // -------------------------------------------------------------------------
    // Fix 3: Congress PTR Offline OCR Parser, Diagnostics & ProGuard Keep Rules
    // -------------------------------------------------------------------------
    @Test
    fun ptrOcrParserHandlesBracketsSpacedParensBareTickersAndDiagnosticsAndProguard() {
        val svc = DisclosureDirectoryService(allowLoopbackForTest = true)

        val noisyOcrText = """
            PERIODIC TRANSACTION REPORT
            Asset: NVIDIA Corporation ( NVDA ) [ST] Purchase 01/15/2026 $100,001 - $250,000
            Asset: Apple Inc [AAPL] Sale (partial) 01/18/2026 $15,001 - $50,000
            Asset: Berkshire Hathaway (BRK-B) Purchase 01/20/2026 $50,001 - $100,000
            Alphabet Inc Class A GOOGL Sale 01/22/2026 $250,001 – $500,000
            TOTAL STOCK CLASS USD Purchase $1,001 - $15,000
        """.trimIndent()

        val parsed = svc.parsePtrExtractedText(
            extractedText = noisyOcrText,
            docId = "20031234",
            pdfUrl = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20031234.pdf",
            memberName = "Nancy Pelosi",
            stateDst = "CA11",
            fallbackDateIso = "2026-01-25",
        )

        val tickers = parsed.trades.map { it.ticker }
        assertTrue("Should extract spaced-paren ( NVDA )", "NVDA" in tickers)
        assertTrue("Should extract bracketed [AAPL]", "AAPL" in tickers)
        assertTrue("Should normalize (BRK-B) -> BRK.B", "BRK.B" in tickers)
        assertTrue("Should extract bare OCR ticker GOOGL", "GOOGL" in tickers)
        assertFalse("Must NOT false-match stop word TOTAL/STOCK/USD", tickers.any { it in setOf("TOTAL", "STOCK", "CLASS", "USD") })
        assertEquals(4, parsed.trades.size)

        val googl = parsed.trades.first { it.ticker == "GOOGL" }
        assertEquals("Sale", googl.txType)
        assertEquals("2026-01-22", googl.txDateIso)
        assertEquals("$250,001 - $500,000", googl.amountRangeRaw)

        // Default diagnostic fields on PtrPdfParseResult
        val diag = PtrPdfParseResult(
            docId = "20039999",
            pdfUrl = "https://disclosures-clerk.house.gov/test.pdf",
            trades = emptyList(),
            activeDisclosedTickers = emptyList(),
            isScannedPdf = true,
            rawExtractedPreview = "OCR raw text sample",
            ocrAttempted = true,
            ocrEngineUsed = true,
            ocrErrorDetail = "OCR_ENGINE_ERROR: mock",
            pagesScanned = 3,
        )
        assertTrue(diag.ocrAttempted)
        assertTrue(diag.ocrEngineUsed)
        assertEquals(3, diag.pagesScanned)
        assertEquals("OCR_ENGINE_ERROR: mock", diag.ocrErrorDetail)

        // Verify (GS) ticker is allowed while [GS] asset-type marker is filtered,
        // and rows lacking explicit Purchase/Sale/Exchange token are NOT defaulted to Purchase
        val gsAndNoSide = svc.parsePtrExtractedText(
            extractedText = """
                Goldman Sachs Group (GS) [ST] Purchase 02/10/2026 $15,001 - $50,000
                US Treasury Note [GS] Purchase 02/11/2026 $50,001 - $100,000
                Some Holding (MSFT) [ST] 02/12/2026 $100,001 - $250,000
            """.trimIndent(),
            docId = "20031235",
            pdfUrl = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20031235.pdf",
            memberName = "Test Member",
            stateDst = "NY01",
            fallbackDateIso = "2026-02-15",
        )
        assertEquals(listOf("GS"), gsAndNoSide.trades.map { it.ticker })
        assertEquals("Purchase", gsAndNoSide.trades.single().txType)

        // Strict PTR JSON importer: non-primitive fields must not crash, untrusted officialUrl falls back to official portal
        val importRes = svc.importPtrTextStrict(
            """[
                {"personName":"Jane Doe","chamber":"House","ticker":"NVDA","txType":"Purchase","amountRangeRaw":"$15,001 - $50,000","txDateIso":"2026-02-01","officialUrl":"https://evil.example.com/phish","party":{"nested":1}}
            ]""",
        )
        assertEquals(1, importRes.imported.size)
        assertEquals("https://disclosures-clerk.house.gov/", importRes.imported.single().officialUrl)

        // Tencent US symbol normalization must preserve BRK.B (`BRK.B.N` -> `BRK.B`, not `BRK`)
        val searchSvc = SymbolSearchService(validationOptions = PolicyValidationOptions(allowLoopbackForTest = true))
        val parsedTencent = searchSvc.parseTencentSmartboxPayload("""v_hint="us~BRK.B.N~Berkshire Hathaway~bks~GP^us~AAPL.OQ~Apple~pg~GP";""")
        assertEquals(listOf("BRK.B", "AAPL"), parsedTencent.map { it.symbol })

        // Verify ProGuard rules explicitly protect ML Kit classes in Release builds
        val proguardCandidates = listOf(
            File("proguard-rules.pro"),
            File("app/proguard-rules.pro"),
            File("android/app/proguard-rules.pro"),
        )
        val proguardFile = proguardCandidates.firstOrNull { it.exists() }
        assertNotNull("Expected proguard-rules.pro to exist", proguardFile)
        val rulesText = proguardFile!!.readText()
        assertTrue(rulesText.contains("-keep class com.google.mlkit.vision.text.TextRecognition"))
        assertTrue(rulesText.contains("-keep class com.google.mlkit.vision.text.chinese.**"))
        assertTrue(rulesText.contains("-keep class com.google.mlkit.vision.text.bundled.**"))
        assertTrue(rulesText.contains("-keep class com.google.mlkit.vision.common.InputImage"))
        assertFalse("Blanket ZXing keep rule must stay removed for R8 slimming", rulesText.contains("-keep class com.google.zxing.**"))
    }

    // -------------------------------------------------------------------------
    // Fix 4: US Top-50 Earnings Strictly Next 7 Days + Nearest Upcoming Beyond 7D
    // -------------------------------------------------------------------------
    @Test
    fun top50EarningsStrictlyFiltersToNext7DaysAndSurfacesNearestUpcoming() {
        fun makeMatched(symbol: String, dateIso: String): MatchedCalendarEvent = MatchedCalendarEvent(
            event = MarketCalendarEvent(
                id = "cal-top50-$dateIso-$symbol",
                dateIso = dateIso,
                kind = MarketCalendarEventKind.EARNINGS,
                symbol = symbol,
                titleZh = "$symbol 财报",
                titleEn = "$symbol Earnings",
                summaryZh = "排期 $dateIso",
                summaryEn = "Scheduled $dateIso",
                market = "US",
                verified = true,
                dataQuality = DataQuality.CONFIRMED,
                sourceLabel = "官方排期",
            ),
            isDirectHolding = false,
            heldByFundNames = emptyList(),
            heldByFundCount = 0,
            isRelevantToMe = false,
        )

        // Verify exact 50-symbol sync with Desktop `realCalendarService.ts:46-97`
        assertEquals(50, MarketRadarService.TOP_50_US_EARNINGS_SYMBOLS.size)
        assertEquals("AAPL", MarketRadarService.TOP_50_US_EARNINGS_SYMBOLS.first())
        assertEquals("BKNG", MarketRadarService.TOP_50_US_EARNINGS_SYMBOLS.last())

        val today = LocalDate.of(2026, 3, 10)
        val all = listOf(
            makeMatched("META", "2026-03-09"), // yesterday -> EXCLUDED
            makeMatched("TSLA", "TBD"), // TBD -> EXCLUDED
            makeMatched("ORCL", "2026-03-16"), // day +6 (7th calendar day inclusive boundary) -> INCLUDED
            makeMatched("NVDA", "2026-03-17"), // day +7 (8th calendar day!) -> EXCLUDED from 7D, becomes nextUpcoming!
            makeMatched("MSFT", "2026-03-12"), // day +2 (higher market cap rank than AVGO) -> INCLUDED
            makeMatched("AVGO", "2026-03-12"), // day +2 (same date, lower market cap rank) -> INCLUDED
            makeMatched("AAPL", "2026-03-10"), // day 0 (today boundary) -> INCLUDED
            makeMatched("AMZN", "2026-04-02"), // day +23 -> EXCLUDED
        )

        val window = filterTop50Next7Days(all, todayDate = today)
        assertEquals(listOf("AAPL", "MSFT", "AVGO", "ORCL"), window.within7Days.map { it.event.symbol })
        assertEquals("NVDA", window.nextUpcoming?.event?.symbol)
        assertEquals("2026-03-17", window.nextUpcoming?.event?.dateIso)
        assertFalse(window.hasOnlyUnavailableOrTbd)

        // When 0 companies report within 7 days, within7Days is empty & nextUpcoming surfaces cleanly
        val emptyWindow = filterTop50Next7Days(
            listOf(makeMatched("TSLA", "TBD"), makeMatched("AMZN", "2026-04-02"), makeMatched("NVDA", "2026-03-17")),
            todayDate = today,
        )
        assertTrue(emptyWindow.within7Days.isEmpty())
        assertEquals("NVDA", emptyWindow.nextUpcoming?.event?.symbol)
        assertFalse(emptyWindow.hasOnlyUnavailableOrTbd)

        // When all are TBD/UNAVAILABLE, hasOnlyUnavailableOrTbd must be true (not confused with verified 0 earnings!)
        val tbdOnly = filterTop50Next7Days(listOf(makeMatched("TSLA", "TBD")), todayDate = today)
        assertTrue(tbdOnly.within7Days.isEmpty())
        assertNull(tbdOnly.nextUpcoming)
        assertTrue(tbdOnly.hasOnlyUnavailableOrTbd)
    }

    // -------------------------------------------------------------------------
    // Fix 5: K-Line Full-Width 4-Equal-Column `VOL | MACD | RSI | KDJ` + `MA | BOLL`
    // -------------------------------------------------------------------------
    @Test
    fun klineIndicatorsAndUnclipped4ColumnSubChartControlsInvariants() {
        // Verify full TechnicalIndicatorEngine produces MA/BOLL/MACD/RSI/KDJ cleanly
        val start = LocalDate.of(2025, 1, 1)
        val bars = (0 until 260).map { i ->
            val p = 150.0 + i * 0.3 + kotlin.math.cos(i / 6.0) * 4.0
            val c = (p * MoneyMath.PRICE_SCALE).toLong()
            PublicKlineBar(
                timestampMs = (1_735_689_600L + i * 86_400L) * 1000L,
                dateLabel = start.plusDays(i.toLong()).toString(),
                open = c - 400_000L,
                high = c + 1_000_000L,
                low = c - 1_000_000L,
                close = c,
                volume = 2_000_000L + i * 500L,
            )
        }
        val ind = TechnicalIndicatorEngine.compute(bars)
        assertNotNull(ind.ma5.last())
        assertNotNull(ind.ma200.last())
        assertNotNull(ind.ma250.last())
        assertNotNull(ind.bollUpper.last())
        assertNotNull(ind.macdDif.last())
        assertNotNull(ind.rsi14.last())
        // Verify KDJ 9-bar warmup window aligns with Desktop `technicalIndicators.ts:257` (0..7 null, index 8 first value)
        for (warmupIdx in 0 until 8) {
            assertNull("KDJ K[$warmupIdx] must be null during 9-bar warmup", ind.kdjK[warmupIdx])
            assertNull("KDJ D[$warmupIdx] must be null during 9-bar warmup", ind.kdjD[warmupIdx])
            assertNull("KDJ J[$warmupIdx] must be null during 9-bar warmup", ind.kdjJ[warmupIdx])
        }
        assertNotNull("KDJ K[8] must be first valid value after 9-bar warmup", ind.kdjK[8])
        assertNotNull(ind.kdjK.last())
        assertNotNull(ind.kdjD.last())
        assertNotNull(ind.kdjJ.last())

        // Verify source layout invariants for unclipped 4-pill `VOL | MACD | RSI | KDJ` bar
        val commonComp = listOf(
            File("src/main/kotlin/io/github/suirinx/gildstep/ui/components/CommonComponents.kt"),
            File("app/src/main/kotlin/io/github/suirinx/gildstep/ui/components/CommonComponents.kt"),
        ).firstOrNull { it.exists() }
        assertNotNull(commonComp)
        assertTrue(
            "SegmentedPillBar must support equalWidth for 2..4 items",
            commonComp!!.readText().contains("items.size in 2..4"),
        )

        val klineCard = listOf(
            File("src/main/kotlin/io/github/suirinx/gildstep/ui/components/PublicQuoteKlineCard.kt"),
            File("app/src/main/kotlin/io/github/suirinx/gildstep/ui/components/PublicQuoteKlineCard.kt"),
        ).firstOrNull { it.exists() }
        assertNotNull(klineCard)
        val klineText = klineCard!!.readText()
        assertTrue(klineText.contains("pill_kline_sub_vol"))
        assertTrue(klineText.contains("pill_kline_sub_macd"))
        assertTrue(klineText.contains("pill_kline_sub_rsi"))
        assertTrue(klineText.contains("pill_kline_sub_kdj"))
        assertTrue(klineText.contains("MACD(12,26,9)"))
        assertTrue(klineText.contains("RSI(14)"))
        assertTrue(klineText.contains("KDJ(9,3,3)"))
        assertTrue(klineText.contains("equalWidth = true"))
    }

    // -------------------------------------------------------------------------
    // Round 7.3 Final Hardening Regression Tests (P1 #20, #22, #23, #24, P2 #3, #4)
    // -------------------------------------------------------------------------
    @Test
    fun intradayChartDoesNotFabricateDailyOr52WeekStats() {
        val svc = PublicMarketChartService(validationOptions = PolicyValidationOptions(allowLoopbackForTest = true))
        val emIntradayJson = """
            {
              "data": {
                "name": "NVIDIA",
                "klines": [
                  "2026-03-10 09:35,120.00,121.00,122.00,119.50,100000",
                  "2026-03-10 09:40,121.00,121.50,122.50,120.80,120000"
                ]
              }
            }
        """.trimIndent()
        val snap = svc.parseEastMoneyKlineJson(
            body = emIntradayJson,
            symbol = "NVDA",
            market = "US",
            currency = "USD",
            fallbackDisplayName = "NVIDIA",
            interval = PublicChartInterval.M5,
            timezone = "America/New_York",
        )
        assertNotNull(snap)
        assertNull("Intraday bars must NEVER fabricate daily prevClose from prior 5m bar", snap!!.prevCloseScaled)
        assertNull("Intraday bars must NEVER fabricate daily open from single 5m bar", snap.openScaled)
        assertNull("Intraday bars must NEVER fabricate 52W High from 2 intraday bars", snap.week52HighScaled)
        assertNull("Intraday bars must NEVER fabricate 52W Low from 2 intraday bars", snap.week52LowScaled)
    }

    @Test
    fun top50EarningsNyTimezoneAndPartialCoverageHonesty() {
        // 2026-03-11 02:00 UTC is 2026-03-11 10:00 HKT, STILL 2026-03-10 22:00 America/New_York!
        val crossMidnightInstant = java.time.Instant.parse("2026-03-11T02:00:00Z")
        val nyDate = MarketRadarService.usMarketToday(crossMidnightInstant)
        assertEquals(LocalDate.of(2026, 3, 10), nyDate)

        val partialCov = io.github.suirinx.gildstep.viewmodel.Top50EarningsCoverageSummary(
            totalCount = 50,
            coveredCount = 30,
            pendingCount = 5,
            failedCount = 10,
            timedOutCount = 5,
            referenceDateNyIso = nyDate.toString(),
        )
        assertFalse(partialCov.isFullyCovered)
        val win = filterTop50Next7Days(emptyList(), todayDate = nyDate, coverage = partialCov)
        assertTrue("Partial coverage must set isPartialCoverage=true and block verified-empty claim", win.isPartialCoverage)
    }

    @Test
    fun ptrRowStrictBindingNoCrossRowBorrowNoFabricatedDateAndPartialOcr() {
        val svc = DisclosureDirectoryService(allowLoopbackForTest = true)
        val text = """
            Apple Inc (AAPL) [ST] $15,001 - $50,000
            Microsoft Corp (MSFT) [ST] Sale 03/01/2026 $50,001 - $100,000
            NVIDIA Corp (NVDA) [ST] Purchase $100,001 - $250,000
        """.trimIndent()
        val parsed = svc.parsePtrExtractedText(
            extractedText = text,
            docId = "20099901",
            pdfUrl = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20099901.pdf",
            memberName = "Test Rep",
            stateDst = "CA01",
            fallbackDateIso = "2026-03-10",
        )
        // Row 1 (AAPL) has NO explicit Purchase/Sale token -> MUST NOT borrow "Sale" from Row 2 (MSFT)!
        assertFalse("AAPL row without explicit side must NOT borrow Sale from MSFT", parsed.trades.any { it.ticker == "AAPL" })
        val msft = parsed.trades.firstOrNull { it.ticker == "MSFT" }
        assertNotNull(msft)
        assertEquals("Sale", msft!!.txType)
        assertEquals("2026-03-01", msft.txDateIso)
        assertFalse(msft.needsManualReview)

        // Row 3 (NVDA) has NO explicit trade date -> MUST NOT fabricate filingDate 2026-03-10!
        val nvda = parsed.trades.firstOrNull { it.ticker == "NVDA" }
        assertNotNull(nvda)
        assertEquals("", nvda!!.txDateIso)
        assertTrue("Missing tradeDate must flag needsManualReview=true", nvda.needsManualReview)

        // Partial OCR metadata helper
        val partialResult = PtrPdfParseResult(
            docId = "20099902",
            pdfUrl = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20099902.pdf",
            trades = emptyList(),
            activeDisclosedTickers = emptyList(),
            isScannedPdf = true,
            totalPages = 8,
            succeededPages = 4,
            failedPages = 1,
            truncated = true,
            ocrStatus = "PARTIAL_SUCCESS",
        )
        assertTrue(partialResult.isPartialOcr)
    }

    @Test
    fun heatmapSyntheticBucketsExcludedFromKlineNavigation() {
        val composition = io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine.PortfolioCompositionSnapshot(
            baseCurrency = "USD",
            totalValuedBaseMinor = 100_000L,
            productCount = 3,
            unvaluedHoldingCount = 0,
            valuationCoverageBps = 10_000,
            largestSingleName = "NVIDIA",
            largestSingleWeightBps = 6_000,
            top3ConcentrationBps = 10_000,
            top5ConcentrationBps = 10_000,
            byProductType = emptyList(),
            byDirection = emptyList(),
            byHolding = emptyList(),
            byRegion = emptyList(),
            byCurrency = emptyList(),
            byLookthrough = listOf(
                io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine.CompositionSlice(
                    key = "US:NVDA",
                    labelZh = "英伟达 (NVDA)",
                    labelEn = "NVIDIA (NVDA)",
                    valueBaseMinor = 60_000L,
                    weightBps = 6_000,
                    itemCount = 1,
                ),
                io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine.CompositionSlice(
                    key = "__index_tail_ndx__",
                    labelZh = "纳指剩余成份 (QQQ)",
                    labelEn = "NDX Tail (QQQ)",
                    valueBaseMinor = 25_000L,
                    weightBps = 2_500,
                    itemCount = 1,
                ),
                io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine.CompositionSlice(
                    key = "__cash_buffer__",
                    labelZh = "现金缓冲 (USD)",
                    labelEn = "Cash Buffer (USD)",
                    valueBaseMinor = 15_000L,
                    weightBps = 1_500,
                    itemCount = 1,
                ),
            ),
        )
        val tiles = io.github.suirinx.gildstep.ui.screens.market.UsHeatmapModelBuilder.buildMyHoldingsTiles(
            composition = composition,
            extendedQuotes = emptyMap(),
            usTiles = emptyList(),
            isZh = true,
        )
        val nvdaTile = tiles.firstOrNull { it.input.label == "NVDA" }
        assertNotNull(nvdaTile)
        assertEquals("US:NVDA", nvdaTile!!.input.id)
        assertFalse("Real equity NVDA must not be synthetic", nvdaTile.isSyntheticBucket)
        assertTrue("Real equity NVDA must allow K-line navigation", nvdaTile.canOpenKline)
        assertEquals("US", nvdaTile.market)

        val syntheticTiles = tiles.filter { it.isSyntheticBucket }
        assertEquals("Both synthetic index tail and cash buffer must be flagged synthetic", 2, syntheticTiles.size)
        assertTrue("Synthetic buckets must NEVER allow K-line navigation", syntheticTiles.all { !it.canOpenKline })
    }

    // -------------------------------------------------------------------------
    // Round 3 Final Pre-Launch Hardening Tests (P1 #19/#20/#21/#22, P2 #4/#8)
    // -------------------------------------------------------------------------
    @Test
    fun trailing52WeekSliceExcludes100WeekOutlierAndFundNavAggregatesWeeklyMonthly() {
        val svc = PublicMarketChartService(validationOptions = PolicyValidationOptions(allowLoopbackForTest = true))
        val startDate = LocalDate.of(2024, 1, 5)
        val weeklyBars = (0 until 100).map { i ->
            val d = startDate.plusWeeks(i.toLong())
            val tsMs = d.atStartOfDay(java.time.ZoneId.of("America/New_York")).toInstant().toEpochMilli()
            val highVal = if (i == 0) 999_000_000L else 120_000_000L + i * 100_000L
            PublicKlineBar(
                timestampMs = tsMs,
                dateLabel = d.toString(),
                open = 100_000_000L,
                high = highVal,
                low = 95_000_000L,
                close = 110_000_000L,
                volume = 1_000_000L,
            )
        }
        // P2 #4: 100-week outlier 999 at week 0 MUST be excluded from trailing 365-day 52W High!
        val trailing52w = PublicMarketChartService.sliceTrailing52WeekBars(weeklyBars, PublicChartInterval.W1)
        assertTrue(trailing52w.isNotEmpty())
        assertTrue("52W High must NOT include 100-week-old 999 outlier", trailing52w.maxOf { it.high } < 200_000_000L)

        // P1 #20: EastMoney OTC fund daily NAV aggregates into real calendar W1 & MO1 OHLC bars!
        val navJson = """
            {
              "Data": {
                "LSJZList": [
                  {"FSRQ":"2026-03-02","DWJZ":"1.3000","JZZZL":"1.56"},
                  {"FSRQ":"2026-02-27","DWJZ":"1.2800","JZZZL":"0.79"},
                  {"FSRQ":"2026-02-25","DWJZ":"1.2700","JZZZL":"1.60"},
                  {"FSRQ":"2026-02-24","DWJZ":"1.2500","JZZZL":"0.81"}
                ]
              }
            }
        """.trimIndent()
        val w1Snap = svc.parseEastMoneyFundNavJson(navJson, "110011", "Test Fund", PublicChartInterval.W1)
        assertNotNull(w1Snap)
        // 2026-02-24/25/27 are all in ISO week 2026-W09 -> 1 bar; 2026-03-02 is 2026-W10 -> 1 bar => total 2 weekly bars!
        assertEquals(2, w1Snap!!.bars.size)
        assertEquals(1_250_000L, w1Snap.bars[0].open)
        assertEquals(1_280_000L, w1Snap.bars[0].close)

        val mo1Snap = svc.parseEastMoneyFundNavJson(navJson, "110011", "Test Fund", PublicChartInterval.MO1)
        assertNotNull(mo1Snap)
        // Feb 2026 (3 days) + Mar 2026 (1 day) => 2 monthly bars!
        assertEquals(2, mo1Snap!!.bars.size)
        assertNull("MO1 fund chart must not fabricate daily open", mo1Snap.openScaled)
    }

    @Test
    fun ptrBareTickerLine2NeverMergesOntoLine1AndGlobalIndexMetadataPreserved() {
        val svc = DisclosureDirectoryService(allowLoopbackForTest = true)
        val mixed = """
            NVIDIA Corporation (NVDA) [ST]
            AAPL Sale 01/22/2026 $1,001 - $15,000
        """.trimIndent()
        val parsed = svc.parsePtrExtractedText(
            extractedText = mixed,
            docId = "20099988",
            pdfUrl = "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20099988.pdf",
            memberName = "Rep Test",
            stateDst = "CA01",
            fallbackDateIso = "2026-02-01",
        )
        assertFalse("Line 1 (NVDA) [ST] must NEVER steal Line 2 AAPL Sale!", parsed.trades.any { it.ticker == "NVDA" })
        assertEquals(listOf("AAPL"), parsed.trades.map { it.ticker })
        assertEquals("Sale", parsed.trades.single().txType)

        // P2 #8: Global index canonical market & currency mapping (Nikkei -> JP/JPY, DAX -> EU/EUR, HSTECH -> HK/HKD)
        val nikkei = io.github.suirinx.gildstep.market.CategorizedIndexItem(
            code = "N225", yahooSymbol = "^N225", nameZh = "日经225", nameEn = "Nikkei 225",
            category = io.github.suirinx.gildstep.market.IndexDirectoryCategory.GLOBAL,
            lastPrice = null, changeBps = null, high52w = null, drawdown52wBps = null,
        )
        val dax = io.github.suirinx.gildstep.market.CategorizedIndexItem(
            code = "DAX", yahooSymbol = "^GDAXI", nameZh = "德国DAX", nameEn = "DAX",
            category = io.github.suirinx.gildstep.market.IndexDirectoryCategory.GLOBAL,
            lastPrice = null, changeBps = null, high52w = null, drawdown52wBps = null,
        )
        val hstech = io.github.suirinx.gildstep.market.CategorizedIndexItem(
            code = "HSTECH", yahooSymbol = "HSTECH.HK", nameZh = "恒生科技", nameEn = "Hang Seng TECH",
            category = io.github.suirinx.gildstep.market.IndexDirectoryCategory.GLOBAL,
            lastPrice = null, changeBps = null, high52w = null, drawdown52wBps = null,
        )
        assertEquals("JP" to "JPY", io.github.suirinx.gildstep.ui.screens.market.resolveCanonicalIndexMarketAndCurrency(nikkei))
        assertEquals("EU" to "EUR", io.github.suirinx.gildstep.ui.screens.market.resolveCanonicalIndexMarketAndCurrency(dax))
        assertEquals("HK" to "HKD", io.github.suirinx.gildstep.ui.screens.market.resolveCanonicalIndexMarketAndCurrency(hstech))
    }

    @Test
    fun top50PrimaryFailureNeverMaskedBySurpriseFallback(): Unit = runBlocking {
        val mockServer = MockWebServer()
        mockServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path.contains("/api/analyst/AAPL/earnings-date") -> MockResponse().setResponseCode(200)
                        .setBody("""{"data":{"reportDate":"Apr 30, 2026","announcement":"Official"}}""")
                    path.contains("/earnings-date") -> MockResponse().setResponseCode(500)
                    else -> MockResponse().setResponseCode(200).setBody("""{"data":{"earningsSurpriseTable":{"rows":[{"dateReported":"01/20/2026"}]}}}""")
                }
            }
        }
        mockServer.start()
        try {
            val radar = MarketRadarService(
                context = null,
                nasdaqCalendarBaseUrl = mockServer.url("").toString().trimEnd('/'),
                validationOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            )
            val res = radar.fetchTop50NextEarningsWithCoverage(
                symbols = listOf("AAPL", "MSFT", "NVDA"),
                allowOnline = true,
                referenceDate = LocalDate.of(2026, 3, 10),
            )
            assertEquals(3, res.totalCount)
            assertEquals(1, res.coveredCount)
            assertEquals(2, res.failedCount)
            assertFalse("Primary /earnings-date failures must report incomplete coverage", res.isFullyCovered)
        } finally {
            mockServer.shutdown()
        }
    }
}
