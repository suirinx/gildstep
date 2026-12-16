package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.domain.analytics.AutoSipSettlementEngine
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.EstimateDeviationRecord
import io.github.suirinx.gildstep.domain.analytics.EstimateVsOfficialTracker
import io.github.suirinx.gildstep.domain.analytics.FundDiscoveryWizardEngine
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.PersistedValuationDeviation
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.ui.PrimaryTab
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Round 5 Batch 2 + Batch 3 Android Automated Verification Suite:
 * 1. 5-tab PrimaryTab architecture (`估值 · 行情 · ＋记一笔 · 账本 · 更多`)
 * 2. Multi-Fund Auto-SIP scheduling, holiday deferral, quota warning, BigInteger Half-Even shares,
 *    official-NAV-only gate, and SQLite WAL idempotent `lastSettledNavDate` settlement
 * 3. Actual-market-value-weighted Portfolio Composition (zero equal-weight distortion!)
 * 4. 4-in-1 Fund Discovery (direction counts, up to 8 companies ALL/ANY, 10-fund overlap cap,
 *    multi-quarter `本期未列` vs missing prior quarter)
 * 5. Real persisted Valuation Calibration & strict `>= 10` sample gate
 * 6. UI Customization preference round-trip persistence
 * 7. Privacy Canary `8362517` zero-leak verification on Share Cards
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round5Batch2And3AndroidTest {

    private val containers = mutableListOf<GildstepAppContainer>()
    private val dbNames = mutableListOf<String>()

    @After
    fun tearDown() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        containers.forEach { runCatching { it.close() } }
        containers.clear()
        dbNames.forEach { runCatching { ctx.deleteDatabase(it) } }
        dbNames.clear()
    }

    private suspend fun newIsolatedDbHarness(): Triple<PreferencesRepository, AccountRepository, LedgerRepository> {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "r5b23_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "r5b23c_$db"
        dbNames += db
        dbNames += cache
        val container = GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
        ).also { containers += it }
        container.boot()
        return Triple(container.preferencesRepo, container.accountRepo, container.ledgerRepo)
    }

    @Test
    fun primaryTabsMatchNewFiveTabArchitecture() {
        val routes = PrimaryTab.entries.map { it.route }
        assertEquals(listOf("valuation", "market", "record", "book", "more"), routes)
        val tags = PrimaryTab.entries.map { it.tag }
        assertEquals(
            listOf("nav_tab_valuation", "nav_tab_market", "nav_tab_record", "nav_tab_book", "nav_tab_more"),
            tags,
        )
    }

    @Test
    fun autoSipDefersHolidaysChecksQuotaComputesHalfEvenSharesAndIsIdempotentInSqlite() = runBlocking {
        // 1. Holiday / weekend deferral
        val saturday = LocalDate.of(2026, 12, 19)
        assertFalse(AutoSipSettlementEngine.isTradingDay(saturday, "CN"))
        assertEquals(LocalDate.of(2026, 12, 21), AutoSipSettlementEngine.adjustToTradingDay(saturday, "CN"))

        // 2. Exact fixed-scale BigInteger Half-Even shares calculation
        val sharesCny = AutoSipSettlementEngine.computeSharesForOfficialNav(
            amountMinor = 100_000L, // 1000.00 CNY
            currency = "CNY",
            officialNavScaled = 2_500_000L, // 2.500000 NAV
        )
        assertEquals(40_000_000_000L, sharesCny) // 400.00000000 shares

        val sharesJpy = AutoSipSettlementEngine.computeSharesForOfficialNav(
            amountMinor = 1_000L, // 1000 JPY (0-decimal currency!)
            currency = "JPY",
            officialNavScaled = 250_000_000L, // 250.000000 NAV
        )
        assertEquals(400_000_000L, sharesJpy) // 4.00000000 shares

        // 3. End-to-end SQLite WAL settlement + idempotency guard on lastSettledNavDate
        val (_, accountRepo, ledgerRepo) = newIsolatedDbHarness()
        val acc = accountRepo.createAccount(
            name = "Fund Account",
            institution = "Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "CNY",
            defaultTrackingMode = TrackingMode.TRANSACTIONS_FULL,
        )
        val instAndAsset = accountRepo.upsertInstrumentAndAsset(
            accountId = acc.id,
            symbol = "016532",
            market = "CN_OTC_FUND",
            name = "Nasdaq-100 QDII Class A",
            currencyOverride = "CNY",
            assetType = "fund",
        )
        val now = Instant.now().toString()
        val plan = DcaPlanRecord(
            id = "sip-nasdaq-daily",
            assetId = instAndAsset.second.id,
            accountId = acc.id,
            amountMinor = 100_000L, // 1000 CNY
            currency = "CNY",
            frequency = AutoSipSettlementEngine.FREQ_DAILY_TRADING_DAY,
            dayOfPeriod = 1,
            nextRunDate = "2026-12-16",
            active = true,
            autoPostOnNav = true,
            lastSettledNavDate = null,
            createdAt = now,
            updatedAt = now,
        )
        ledgerRepo.upsertDcaPlan(plan)

        val quotaMap = mapOf(
            "016532" to QdiiQuotaItem(
                fundCode = "016532",
                fundName = "纳指100 QDII A",
                fundNameEn = "Nasdaq-100 QDII Class A",
                category = QdiiCategory.NASDAQ100,
                status = QdiiQuotaStatus.LIMITED,
                dailyLimitMinor = 50_000L, // 500.00 CNY cap
                currency = "CNY",
                updatedDate = "2026-12-16",
                proxySymbol = "NDX",
            ),
        )

        // Intraday reference estimate MUST NOT settle!
        val estimateOnlyQuote = QuoteSnapshotRecord(
            instrumentId = instAndAsset.first.id,
            source = "est",
            originalSymbol = "016532",
            market = "CN_OTC_FUND",
            currency = "CNY",
            priceUnit = "nav",
            priceScaled = 2_000_000L,
            priceType = "reference_estimate",
            marketTradeDate = "2026-12-16",
            firstAvailableAt = now,
            fetchedAt = now,
        )
        val estCandidates = AutoSipSettlementEngine.evaluateDueSettlements(
            plans = listOf(plan),
            assetsById = mapOf(instAndAsset.second.id to instAndAsset.second),
            officialQuotesByInstrumentId = mapOf(instAndAsset.first.id to estimateOnlyQuote),
            quotaByFundCode = quotaMap,
            todayIso = "2026-12-16",
        )
        assertTrue("Reference estimate must never trigger Auto-SIP settlement", estCandidates.isEmpty())

        // Confirmed Official NAV triggers candidate + flags daily quota warning (1000 > 500 CNY cap)
        val officialNavQuote = QuoteSnapshotRecord(
            instrumentId = instAndAsset.first.id,
            source = "official_nav",
            originalSymbol = "016532",
            market = "CN_OTC_FUND",
            currency = "CNY",
            priceUnit = "nav",
            priceScaled = 2_000_000L,
            priceType = "official_nav",
            marketTradeDate = "2026-12-16",
            firstAvailableAt = now,
            fetchedAt = now,
        )
        val due = AutoSipSettlementEngine.evaluateDueSettlements(
            plans = listOf(plan),
            assetsById = mapOf(instAndAsset.second.id to instAndAsset.second),
            officialQuotesByInstrumentId = mapOf(instAndAsset.first.id to officialNavQuote),
            quotaByFundCode = quotaMap,
            todayIso = "2026-12-16",
        )
        assertEquals(1, due.size)
        assertTrue(due.first().quotaWarning.exceedsDailyLimit)
        assertEquals(50_000_000_000L, due.first().computedSharesScaled) // 1000 / 2.00 = 500 shares

        // First settlement posts exactly 1 BUY event and records lastSettledNavDate = 2026-12-16
        val receipt1 = ledgerRepo.settleAutoSipCandidate(due.first())
        assertNotNull(receipt1)
        assertEquals(1, ledgerRepo.listAllEvents().count { it.eventType == "BUY" })
        val updatedPlan = ledgerRepo.listDcaPlans().first { it.id == plan.id }
        assertEquals("2026-12-16", updatedPlan.lastSettledNavDate)
        assertEquals("2026-12-17", updatedPlan.nextRunDate)

        // Second attempt for the SAME candidate MUST be idempotent (returns null, zero duplicate BUY!)
        val receipt2 = ledgerRepo.settleAutoSipCandidate(due.first())
        assertNull(receipt2)
        assertEquals(1, ledgerRepo.listAllEvents().count { it.eventType == "BUY" })
    }

    @Test
    fun portfolioCompositionWeightsStrictlyByActualMarketValueNotEqualWeight() {
        val h1 = ComputedHolding(
            assetId = "a1",
            instrumentId = "i1",
            accountId = "acc1",
            symbol = "016532",
            name = "纳斯达克100指数QDII A",
            market = "CN_OTC_FUND",
            assetClass = "fund",
            currency = "CNY",
            includeInInvestment = true,
            quantityScaled = 10_000_000_000L,
            costBasisNativeMinor = 8_000_000L,
            costBasisBaseMinor = 8_000_000L,
            avgCostUnitPriceScaled = 1_000_000L,
            marketPriceScaled = 1_800_000L,
            prevClosePriceScaled = 1_780_000L,
            marketValueNativeMinor = 9_000_000L, // 90,000 CNY -> 90% weight
            marketValueBaseMinor = 9_000_000L,
            unrealizedPnlBaseMinor = 1_000_000L,
            unrealizedPricePnlBaseMinor = 1_000_000L,
            unrealizedFxPnlBaseMinor = 0L,
            returnBps = 1250,
            dailyPnlBaseMinor = 100_000L,
            realizedPricePnlBaseMinor = 0L,
            realizedFxPnlBaseMinor = 0L,
            dividendGrossBaseMinor = 0L,
            uncapitalizedFeeBaseMinor = 0L,
            missingPrice = false,
            missingFx = false,
        )
        val h2 = h1.copy(
            assetId = "a2",
            instrumentId = "i2",
            symbol = "518880",
            market = "CN_ETF",
            assetClass = "etf",
            name = "黄金ETF",
            marketValueNativeMinor = 1_000_000L, // 10,000 CNY -> 10% weight
            marketValueBaseMinor = 1_000_000L,
        )
        val summary = PortfolioValuationSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-12-16",
            baseCurrency = "CNY",
            holdings = listOf(h1, h2),
            cashBuckets = emptyList(),
            totalHoldingsMarketValueBaseMinor = 10_000_000L,
            totalCashBaseMinor = 0L,
            totalAssetsBaseMinor = 10_000_000L,
            totalLiabilitiesBaseMinor = 0L,
            netWorthBaseMinor = 10_000_000L,
            dailyPnlBaseMinor = 100_000L,
            dailyReturnBps = 100,
            realizedPnlBaseMinor = 0L,
            unrealizedPnlBaseMinor = 1_000_000L,
            dividendInterestBaseMinor = 0L,
            feesAndTaxBaseMinor = 0L,
            netCashInflowBaseMinor = 9_000_000L,
            trueInvestableCashBaseMinor = 0L,
            missingPriceSymbols = emptyList(),
            missingFxCurrencies = emptyList(),
            quarantinedBucketKeys = emptySet(),
        )

        val comp = PortfolioCompositionEngine.compute(summary = summary, isZh = true)
        assertEquals(10_000_000L, comp.totalValuedBaseMinor)
        assertEquals(2, comp.productCount)
        assertEquals(9000, comp.largestSingleWeightBps) // Strictly 90.0%, NOT 50.0% equal-weight!
        assertEquals(10_000, comp.top3ConcentrationBps)
        assertEquals(9000, comp.byDirection.first { it.key == "nasdaq100" }.weightBps)
        assertEquals(1000, comp.byDirection.first { it.key == "gold" }.weightBps)
    }

    @Test
    fun fundDiscoverySupportsEightCompaniesTenFundCapAndTruthfulMultiQuarterDiff() {
        val stocks = listOf("NVDA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "AVGO", "TSLA", "NFLX", "AMD")
        val disclosures = (1..12).map { i ->
            val code = "0165${i.toString().padStart(2, '0')}"
            val held = if (i <= 2) stocks.take(8) else stocks.take(3)
            FundTopHoldingsDisclosure(
                fundCode = code,
                fundName = "纳斯达克精选基金 $i A",
                fundNameEn = "Nasdaq Select Fund $i A",
                reportPeriod = "2026Q3",
                disclosureDate = "2026-10-25",
                coverageBps = 6200,
                positions = held.mapIndexed { idx, sym ->
                    DisclosedStockPosition(
                        symbol = sym,
                        name = sym,
                        market = "US",
                        weightBps = 900 - idx * 30,
                        nameEn = sym,
                    )
                },
            )
        }

        // 1. Up to 8 companies ALL vs ANY match (passing 10 symbols gracefully caps at 8)
        val allMatches = FundDiscoveryWizardEngine.findByCompanies(
            selectedSymbols = stocks, // 10 passed -> capped at first 8
            matchMode = FundDiscoveryWizardEngine.CompanyMatchMode.ALL,
            disclosures = disclosures,
            quotaItems = emptyList(),
        )
        assertEquals(2, allMatches.size)
        assertEquals(8, allMatches.first().matchedCompanyCount)

        val anyMatches = FundDiscoveryWizardEngine.findByCompanies(
            selectedSymbols = listOf("NVDA", "TSLA"),
            matchMode = FundDiscoveryWizardEngine.CompanyMatchMode.ANY,
            disclosures = disclosures,
            quotaItems = emptyList(),
        )
        assertEquals(12, anyMatches.size)
        assertEquals(2, anyMatches.first().matchedCompanyCount) // Funds holding BOTH rank ahead!

        // 2. 10-fund overlap matrix cap verified
        assertEquals(10, FundDiscoveryWizardEngine.MAX_COMPARE_FUNDS)
        val overlap10 = MarketRadarAnalytics.computeCustomFundsOverlap(
            selectedFundCodes = disclosures.take(10).map { it.fundCode },
            allDisclosures = disclosures,
            isZh = true,
        )
        assertNotNull(overlap10)
        assertEquals(10, overlap10!!.selectedFundCodes.size)

        // 3. Multi-quarter diff: missing prior report MUST NOT fabricate NEW_ENTRY!
        val noPrior = FundDiscoveryWizardEngine.computeQuarterHoldingDiff(disclosures.first(), null)
        assertFalse(noPrior.hasPriorQuarter)
        assertTrue(noPrior.rows.all { it.status == FundDiscoveryWizardEngine.QuarterDiffStatus.NO_PRIOR_REPORT })
        assertTrue(noPrior.notInTop10Rows.isEmpty())

        // 4. Multi-quarter diff with prior quarter distinguishes NEW_ENTRY & NOT_IN_CURRENT_TOP10 (`本期未列`)
        val prior = disclosures.first().copy(
            reportPeriod = "2026Q2",
            positions = listOf(
                DisclosedStockPosition(symbol = "NVDA", name = "NVDA", market = "US", weightBps = 800, nameEn = "NVIDIA"),
                DisclosedStockPosition(symbol = "ORCL", name = "ORCL", market = "US", weightBps = 400, nameEn = "Oracle"),
            ),
        )
        val curr = disclosures.first().copy(
            reportPeriod = "2026Q3",
            positions = listOf(
                DisclosedStockPosition(symbol = "NVDA", name = "NVDA", market = "US", weightBps = 950, nameEn = "NVIDIA"),
                DisclosedStockPosition(symbol = "AAPL", name = "AAPL", market = "US", weightBps = 700, nameEn = "Apple"),
            ),
        )
        val diff = FundDiscoveryWizardEngine.computeQuarterHoldingDiff(curr, prior)
        assertTrue(diff.hasPriorQuarter)
        assertEquals(FundDiscoveryWizardEngine.QuarterDiffStatus.INCREASED, diff.rows.first { it.symbol == "NVDA" }.status)
        assertEquals(150, diff.rows.first { it.symbol == "NVDA" }.deltaWeightBps)
        assertEquals(FundDiscoveryWizardEngine.QuarterDiffStatus.NEW_ENTRY, diff.rows.first { it.symbol == "AAPL" }.status)
        assertEquals(1, diff.notInTop10Rows.size)
        assertEquals("ORCL", diff.notInTop10Rows.first().symbol)
        assertEquals(FundDiscoveryWizardEngine.QuarterDiffStatus.NOT_IN_CURRENT_TOP10, diff.notInTop10Rows.first().status)
    }

    @Test
    fun realValuationDeviationPersistenceEnforcesTenSampleGateAndUiCustomizationRoundTrips() = runBlocking {
        val (prefsRepo, _, _) = newIsolatedDbHarness()

        // 1. UI customization round-trip persistence
        prefsRepo.update {
            it.copy(
                defaultLandingTab = "book",
                hideTrendCharts = true,
                hiddenBottomTabs = listOf("market"),
                watchedQuotaFundCodes = listOf("016532", "050025"),
                overviewModuleOrder = listOf("qdii_reference", "hero_net_worth"),
            )
        }
        val reloaded = prefsRepo.load()
        assertEquals("book", reloaded.defaultLandingTab)
        assertTrue(reloaded.hideTrendCharts)
        assertEquals(listOf("market"), reloaded.hiddenBottomTabs)
        assertEquals(listOf("016532", "050025"), reloaded.watchedQuotaFundCodes)
        assertEquals(listOf("qdii_reference", "hero_net_worth"), reloaded.overviewModuleOrder)

        // 2. Real persisted valuation deviations: 9 samples < gate (10), 10th unlocks gate!
        for (day in 1..9) {
            prefsRepo.recordValuationDeviation(
                PersistedValuationDeviation(
                    id = "d-$day",
                    fundCode = "016532",
                    fundName = "Nasdaq-100 A",
                    tradeDate = "2026-12-${day.toString().padStart(2, '0')}",
                    estimatedChangeBps = 120,
                    officialChangeBps = 100,
                    deviationBps = 20,
                    recordedAtUtc = Instant.now().toString(),
                ),
            )
        }
        val nine = prefsRepo.listValuationDeviations()
        assertEquals(9, nine.size)
        assertTrue(nine.size < MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES)

        prefsRepo.recordValuationDeviation(
            PersistedValuationDeviation(
                id = "d-10",
                fundCode = "016532",
                fundName = "Nasdaq-100 A",
                tradeDate = "2026-12-10",
                estimatedChangeBps = 130,
                officialChangeBps = 100,
                deviationBps = 30,
                recordedAtUtc = Instant.now().toString(),
            ),
        )
        val ten = prefsRepo.listValuationDeviations()
        assertEquals(10, ten.size)
        assertTrue(ten.size >= MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES)

        val stats = EstimateVsOfficialTracker.computeStats(
            ten.map { EstimateDeviationRecord(it.tradeDate, it.fundCode, it.estimatedChangeBps, it.officialChangeBps, it.deviationBps) },
        )
        assertEquals(10, stats.sampleCount)
        assertEquals(21, stats.meanAbsoluteErrorBps)
        assertEquals(21, stats.biasBps)
        assertEquals(100, stats.within50BpsHitRatePercent)
    }

    @Test
    fun privacyCanary8362517NeverLeaksInMaskedFundShareCard() {
        val canaryMinor = 836_251_700L // ¥8,362,517.00
        val maskedZh = FundDiscoveryWizardEngine.formatPrivacySafeShareCard(
            fundName = "纳斯达克100指数QDII A",
            fundCode = "016532",
            officialNavText = "¥2.1500",
            estimateChangeBps = 145,
            returnBps = 2480,
            holdingValueMinor = canaryMinor,
            holdingPnlMinor = 123_456_00L,
            currency = "CNY",
            privacyMasked = true,
            isZh = true,
        )
        assertFalse(maskedZh.contains("8362517"))
        assertFalse(maskedZh.contains("8,362,517"))
        assertFalse(maskedZh.contains("123,456"))
        assertTrue(maskedZh.contains("••••"))

        val maskedEn = FundDiscoveryWizardEngine.formatPrivacySafeShareCard(
            fundName = "Nasdaq-100 QDII A",
            fundCode = "016532",
            officialNavText = "¥2.1500",
            estimateChangeBps = 145,
            returnBps = 2480,
            holdingValueMinor = canaryMinor,
            holdingPnlMinor = 123_456_00L,
            currency = "CNY",
            privacyMasked = true,
            isZh = false,
        )
        assertFalse(maskedEn.contains("8362517"))
        assertFalse(maskedEn.contains("8,362,517"))
        assertFalse(maskedEn.any { it in '\u4E00'..'\u9FFF' })

        val unmasked = FundDiscoveryWizardEngine.formatPrivacySafeShareCard(
            fundName = "Nasdaq-100 QDII A",
            fundCode = "016532",
            officialNavText = "¥2.1500",
            estimateChangeBps = 145,
            returnBps = 2480,
            holdingValueMinor = canaryMinor,
            holdingPnlMinor = 123_456_00L,
            currency = "CNY",
            privacyMasked = false,
            isZh = false,
        )
        assertTrue(unmasked.contains("8,362,517"))
    }
}
