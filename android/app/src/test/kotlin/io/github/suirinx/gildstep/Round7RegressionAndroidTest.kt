package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileCodec
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileMeta
import io.github.suirinx.gildstep.domain.analytics.CreditCardReminderEngine
import io.github.suirinx.gildstep.domain.analytics.PortfolioRebalanceEngine
import io.github.suirinx.gildstep.domain.analytics.RebalanceStrategyMode
import io.github.suirinx.gildstep.domain.analytics.RebalanceTargetKind
import io.github.suirinx.gildstep.domain.analytics.RebalanceTargetLine
import io.github.suirinx.gildstep.domain.analytics.TechnicalIndicatorEngine
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.MarketQuoteCoordinator
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.QuoteBatchRefreshReport
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.ObligationRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.TrackingMode
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Round 7 Wave 1 + Wave 2 Android Regression Test Suite:
 * - PortfolioRebalanceEngine (QQQ 50% / VOO 50%, Full vs Incremental Buy-Only, 513100+016532 -> QQQ merge,
 *   10,000 bps normalization, Privacy Canary 8362517 zero-leak)
 * - Credit Card spend & atomic 2-leg repayment -> real unpaidCreditCardBaseMinor -> trueInvestableCashBaseMinor
 * - Direct editHoldingPosition & deleteHoldingPosition (close vs purge w/ auto backup)
 * - Clear All Ledger History (keepAccounts true/false w/ auto backup), deleteAccountCascade, deletePortfolioGroup
 * - Obligations CRUD (create, mark paid/inactive, delete)
 * - MarketQuoteCoordinator.refreshNowAndAwait genuine suspending completion
 * - TechnicalIndicatorEngine MA200/MA250/BOLL/MACD/RSI/KDJ smoke regression
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round7RegressionAndroidTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private data class TestVaultEnv(
        val dbName: String,
        val helper: GildstepLedgerDbHelper,
        val cacheHelper: MarketCacheDbHelper,
        val guard: CorruptionRecoveryGuard,
        val accountRepo: AccountRepository,
        val ledgerRepo: LedgerRepository,
        val prefsRepo: PreferencesRepository,
    )

    private fun createEnv(): TestVaultEnv {
        val id = UUID.randomUUID().toString().take(8)
        val dbName = "gildstep_r7_$id.db"
        val cacheName = "cache_r7_$id.db"
        val tmpRoot = File(System.getProperty("java.io.tmpdir"), "gs-r7-$id").apply { mkdirs() }
        val filesDir = File(tmpRoot, "files").apply { mkdirs() }
        val cacheDir = File(tmpRoot, "cache").apply { mkdirs() }
        val guard = CorruptionRecoveryGuard(
            context = context,
            dbName = dbName,
            cacheDbName = cacheName,
            appFilesDirOverride = filesDir,
            cacheDirOverride = cacheDir,
        )
        val helper = GildstepLedgerDbHelper(context, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(context, dbName = cacheName)
        val accountRepo = AccountRepository(helper, guard)
        val ledgerRepo = LedgerRepository(helper, cacheHelper, accountRepo, guard)
        val prefsRepo = PreferencesRepository(helper, guard)
        return TestVaultEnv(dbName, helper, cacheHelper, guard, accountRepo, ledgerRepo, prefsRepo)
    }

    private fun assertZeroForeignKeyViolations(helper: GildstepLedgerDbHelper) {
        var count = 0
        helper.readableDatabase.rawQuery("PRAGMA foreign_key_check", null).use { c ->
            while (c.moveToNext()) count += 1
        }
        assertEquals("Expected zero SQLite FK violations", 0, count)
    }

    private fun fakeHolding(
        assetId: String,
        symbol: String,
        name: String,
        market: String,
        marketValueBaseMinor: Long,
        assetClass: String = "etf",
    ): ComputedHolding = ComputedHolding(
        assetId = assetId,
        instrumentId = "$market:$symbol",
        accountId = "acc-1",
        symbol = symbol,
        name = name,
        market = market,
        assetClass = assetClass,
        currency = "CNY",
        includeInInvestment = true,
        quantityScaled = 1_000L * MoneyMath.QTY_SCALE,
        costBasisNativeMinor = marketValueBaseMinor,
        costBasisBaseMinor = marketValueBaseMinor,
        avgCostUnitPriceScaled = MoneyMath.PRICE_SCALE,
        marketPriceScaled = MoneyMath.PRICE_SCALE,
        prevClosePriceScaled = MoneyMath.PRICE_SCALE,
        marketValueNativeMinor = marketValueBaseMinor,
        marketValueBaseMinor = marketValueBaseMinor,
        unrealizedPnlBaseMinor = 0L,
        unrealizedPricePnlBaseMinor = 0L,
        unrealizedFxPnlBaseMinor = 0L,
        returnBps = 0,
        dailyPnlBaseMinor = 0L,
        realizedPricePnlBaseMinor = 0L,
        realizedFxPnlBaseMinor = 0L,
        dividendGrossBaseMinor = 0L,
        uncapitalizedFeeBaseMinor = 0L,
        missingPrice = false,
        missingFx = false,
    )

    @Test
    fun rebalanceEngineFullVsIncrementalWithIndexMergeAndCanaryPrivacy() {
        // User holds CN Nasdaq-100 ETF (513100) + Feeder (016532) totaling 100,000.00 CNY (with Canary 8362517!)
        // and holds ZERO VOO.
        val holdings = listOf(
            fakeHolding("a-513100", "513100", "国泰纳斯达克100ETF", "CN_ETF", 8_362_517L),
            fakeHolding("a-016532", "016532", "摩根纳斯达克100指数(QDII)人民币A", "CN_OTC_FUND", 1_637_483L, assetClass = "mutual_fund"),
        )
        val targets = listOf(
            RebalanceTargetLine(key = "US:QQQ", symbol = "QQQ", displayName = "Invesco QQQ", market = "US", targetBps = 5000),
            RebalanceTargetLine(key = "US:VOO", symbol = "VOO", displayName = "Vanguard S&P 500", market = "US", targetBps = 5000),
        )

        // 1. Normalization test on uneven weights
        val normalized = PortfolioRebalanceEngine.normalizeTargetsTo10000Bps(
            listOf(
                RebalanceTargetLine("k1", "QQQ", "QQQ", "US", 3333),
                RebalanceTargetLine("k2", "VOO", "VOO", "US", 3333),
                RebalanceTargetLine("k3", "GLD", "GLD", "US", 3333),
            ),
        )
        assertEquals(10_000, normalized.sumOf { it.targetBps })

        // 2. FULL_REBALANCE with index equivalence merge ON
        val fullRes = PortfolioRebalanceEngine.compute(
            holdings = holdings,
            targets = targets,
            targetKind = RebalanceTargetKind.HOLDING,
            mode = RebalanceStrategyMode.FULL_REBALANCE,
            mergeEquivalentIndices = true,
        )
        assertTrue(fullRes.isTargetSumValid)
        assertEquals(10_000_000L, fullRes.totalCurrentValueBaseMinor)
        assertEquals(0L, fullRes.untargetedHoldingsValueBaseMinor)

        val qqqFull = fullRes.actions.first { it.symbol == "QQQ" }
        val vooFull = fullRes.actions.first { it.symbol == "VOO" }
        assertTrue(qqqFull.mergedSourceSymbols.containsAll(listOf("513100", "016532")))
        assertEquals(10_000_000L, qqqFull.currentValueBaseMinor)
        assertEquals(PortfolioRebalanceEngine.ACTION_SELL, qqqFull.actionKind)
        assertEquals(5_000_000L, qqqFull.suggestedAmountBaseMinor)

        assertEquals(0L, vooFull.currentValueBaseMinor)
        assertEquals(PortfolioRebalanceEngine.ACTION_BUY, vooFull.actionKind)
        assertEquals(5_000_000L, vooFull.suggestedAmountBaseMinor)

        // 3. INCREMENTAL_BUY_ONLY with +20,000.00 CNY new cash -> strictly ZERO SELL, 100% into underweight VOO!
        val incRes = PortfolioRebalanceEngine.compute(
            holdings = holdings,
            targets = targets,
            targetKind = RebalanceTargetKind.HOLDING,
            mode = RebalanceStrategyMode.INCREMENTAL_BUY_ONLY,
            mergeEquivalentIndices = true,
            incrementalCashBaseMinor = 2_000_000L,
        )
        assertEquals(0L, incRes.totalSellAmountBaseMinor)
        assertTrue("Buy-only mode must NEVER emit SELL", incRes.actions.none { it.actionKind == PortfolioRebalanceEngine.ACTION_SELL })
        assertEquals(2_000_000L, incRes.totalBuyAmountBaseMinor)
        val vooInc = incRes.actions.first { it.symbol == "VOO" }
        val qqqInc = incRes.actions.first { it.symbol == "QQQ" }
        assertEquals(PortfolioRebalanceEngine.ACTION_BUY, vooInc.actionKind)
        assertEquals(2_000_000L, vooInc.suggestedAmountBaseMinor)
        assertEquals(PortfolioRebalanceEngine.ACTION_HOLD, qqqInc.actionKind)
        assertEquals(0L, qqqInc.suggestedAmountBaseMinor)

        // 4. Privacy Canary 8362517 zero-leak in masked checklist!
        val maskedChecklist = PortfolioRebalanceEngine.formatChecklistText(
            result = fullRes,
            currency = "CNY",
            privacyMasked = true,
            isZh = true,
        )
        assertFalse(maskedChecklist.contains("8362517"))
        assertFalse(maskedChecklist.contains("83,625.17"))
        assertFalse(maskedChecklist.contains("100,000"))
        assertTrue(maskedChecklist.contains("••••"))
    }

    @Test
    fun creditCardSpendAndRepayFlowUpdatesTrueInvestableCashAccurately() = runBlocking {
        val env = createEnv()
        try {
            env.ledgerRepo.initializeFreshVaultIdentity()
            val bank = env.accountRepo.createAccount(
                name = "招商储蓄卡",
                accountType = AccountType.BANK,
                defaultCurrency = "CNY",
                defaultTrackingMode = TrackingMode.BALANCE_ONLY,
                isLiquidCash = true,
                includeInInvestment = false,
            )
            val card = env.accountRepo.createAccount(
                name = "招行信用卡",
                accountType = AccountType.CREDIT_CARD,
                defaultCurrency = "CNY",
                defaultTrackingMode = TrackingMode.BALANCE_ONLY,
                isLiquidCash = false,
                includeInInvestment = false,
            )

            // Deposit 10,000.00 CNY into bank
            env.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = bank.id,
                    eventType = "DEPOSIT",
                    businessDate = "2026-12-01",
                    currency = "CNY",
                    grossAmountMinor = 1_000_000L,
                ),
            )
            // Credit card spend 3,000.00 CNY
            env.ledgerRepo.recordCreditCardSpend(
                creditCardAccountId = card.id,
                amountMinor = 300_000L,
                currency = "CNY",
                businessDate = "2026-12-02",
                note = "日常消费",
            )

            // Mandatory 30d non-card obligation 1,500.00 CNY
            val now = Instant.now().toString()
            env.ledgerRepo.upsertObligation(
                ObligationRecord(
                    id = "ob-rent",
                    name = "房租",
                    kind = "other_mandatory",
                    linkedCashAccountId = bank.id,
                    amountMinor = 150_000L,
                    currency = "CNY",
                    dayOfMonth = 15,
                    createdAt = now,
                    updatedAt = now,
                ),
            )

            suspend fun computeNetWorthSummary() = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.NET_WORTH,
                asOfDate = "2026-12-10",
                baseCurrency = "CNY",
                accounts = env.accountRepo.listAccounts(),
                assets = env.accountRepo.listAssets(),
                events = env.ledgerRepo.listAllEvents(),
                positionEntries = env.ledgerRepo.listAllPositionEntries(),
                cashEntries = env.ledgerRepo.listAllCashEntries(),
                quoteSnapshots = emptyMap(),
                fxSnapshots = emptyMap(),
                unpaidCreditCardBaseMinor = env.ledgerRepo.listAllCashEntries()
                    .filter { it.accountId == card.id }
                    .let { entries ->
                        val activeIds = env.ledgerRepo.listAllEvents()
                            .filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
                            .map { it.id }
                            .toSet()
                        val sum = entries.filter { it.eventId in activeIds }.sumOf { it.amountDeltaMinor }
                        if (sum < 0L) -sum else 0L
                    },
                mandatory30dObligationsBaseMinor = 150_000L,
                instruments = env.accountRepo.listInstruments(),
            )

            val beforeRepay = computeNetWorthSummary()
            assertEquals(1_000_000L, beforeRepay.liquidAvailableCashBaseMinor)
            assertEquals(300_000L, beforeRepay.totalLiabilitiesBaseMinor)
            assertEquals(300_000L, beforeRepay.unpaidCreditCardBaseMinor)
            assertEquals(550_000L, beforeRepay.trueInvestableCashBaseMinor)

            // Atomic 2-leg Credit Card Repayment of 1,000.00 CNY from bank -> card
            val repayBatchId = env.ledgerRepo.recordCreditCardRepay(
                fromAccountId = bank.id,
                creditCardAccountId = card.id,
                amountMinor = 100_000L,
                currency = "CNY",
                businessDate = "2026-12-05",
                note = "还部分账单",
            )
            assertTrue(repayBatchId.isNotBlank())

            val afterRepay = computeNetWorthSummary()
            assertEquals(900_000L, afterRepay.liquidAvailableCashBaseMinor)
            assertEquals(200_000L, afterRepay.totalLiabilitiesBaseMinor)
            assertEquals(200_000L, afterRepay.unpaidCreditCardBaseMinor)
            // True investable cash stays strictly invariant on repayment: 900k - 200k - 150k = 550k!
            assertEquals(550_000L, afterRepay.trueInvestableCashBaseMinor)

            // Reversing ONE leg of the repayment atomically reverses BOTH legs!
            val oneRepayLeg = env.ledgerRepo.listAllEvents().first { it.batchId == repayBatchId }
            env.ledgerRepo.reverseEvent(oneRepayLeg.id, "Undo repayment")
            val afterReverse = computeNetWorthSummary()
            assertEquals(1_000_000L, afterReverse.liquidAvailableCashBaseMinor)
            assertEquals(300_000L, afterReverse.totalLiabilitiesBaseMinor)
            assertZeroForeignKeyViolations(env.helper)
        } finally {
            env.helper.close()
            env.cacheHelper.close()
        }
    }

    @Test
    fun editAndDeleteHoldingPositionCloseVsPurgeWithAutoBackup() = runBlocking {
        val env = createEnv()
        try {
            env.ledgerRepo.initializeFreshVaultIdentity()
            val broker = env.accountRepo.createAccount(
                name = "US Broker",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                defaultTrackingMode = TrackingMode.TRANSACTIONS_FULL,
            )
            env.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = broker.id,
                    eventType = "DEPOSIT",
                    businessDate = "2026-11-01",
                    currency = "USD",
                    grossAmountMinor = 500_000L, // $5,000
                ),
            )
            env.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = broker.id,
                    eventType = "BUY",
                    businessDate = "2026-11-02",
                    currency = "USD",
                    symbol = "AAPL",
                    market = "US",
                    assetName = "Apple Inc.",
                    quantityScaled = 10L * MoneyMath.QTY_SCALE,
                    unitPriceScaled = 150L * MoneyMath.PRICE_SCALE,
                    grossAmountMinor = 150_000L, // $1,500 -> $3,500 cash left
                    settleCashAutomatically = true,
                ),
            )
            val aaplAsset = env.accountRepo.listAssets().first { it.symbol == "AAPL" }

            // Direct Edit Holding: 25 shares @ $180.00, custom name "Apple Core" — zero cash distortion!
            env.ledgerRepo.editHoldingPosition(
                assetId = aaplAsset.id,
                targetSharesScaled = 25L * MoneyMath.QTY_SCALE,
                avgCostScaled = 180L * MoneyMath.PRICE_SCALE,
                accountId = broker.id,
                customName = "Apple Core",
            )
            val summaryAfterEdit = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.NET_WORTH,
                asOfDate = LocalDate.now().toString(),
                baseCurrency = "USD",
                accounts = env.accountRepo.listAccounts(),
                assets = env.accountRepo.listAssets(),
                events = env.ledgerRepo.listAllEvents(),
                positionEntries = env.ledgerRepo.listAllPositionEntries(),
                cashEntries = env.ledgerRepo.listAllCashEntries(),
                quoteSnapshots = emptyMap(),
                fxSnapshots = emptyMap(),
                instruments = env.accountRepo.listInstruments(),
            )
            val editedHolding = summaryAfterEdit.holdings.first { it.symbol == "AAPL" }
            assertEquals(25L * MoneyMath.QTY_SCALE, editedHolding.quantityScaled)
            assertEquals(180L * MoneyMath.PRICE_SCALE, editedHolding.avgCostUnitPriceScaled)
            assertEquals("Apple Core", editedHolding.name)
            assertEquals(350_000L, summaryAfterEdit.totalCashBaseMinor)

            // Close Position (purgeAll = false) -> 0 shares, preserves historical events
            env.ledgerRepo.deleteHoldingPosition(assetId = aaplAsset.id, purgeAll = false)
            val afterCloseSummary = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.NET_WORTH,
                asOfDate = LocalDate.now().toString(),
                baseCurrency = "USD",
                accounts = env.accountRepo.listAccounts(),
                assets = env.accountRepo.listAssets(),
                events = env.ledgerRepo.listAllEvents(),
                positionEntries = env.ledgerRepo.listAllPositionEntries(),
                cashEntries = env.ledgerRepo.listAllCashEntries(),
                quoteSnapshots = emptyMap(),
                fxSnapshots = emptyMap(),
                instruments = env.accountRepo.listInstruments(),
            )
            assertTrue(afterCloseSummary.holdings.none { it.symbol == "AAPL" })
            assertTrue(env.ledgerRepo.listAllEvents().any { it.eventType == "SELL" })

            // Hard Purge Holding (purgeAll = true) -> creates automatic local backup & purges asset + events!
            env.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = broker.id,
                    eventType = "OPENING_POSITION",
                    businessDate = "2026-11-05",
                    currency = "USD",
                    symbol = "MSFT",
                    market = "US",
                    assetName = "Microsoft",
                    quantityScaled = 5L * MoneyMath.QTY_SCALE,
                    unitPriceScaled = 400L * MoneyMath.PRICE_SCALE,
                    grossAmountMinor = 200_000L,
                    settleCashAutomatically = false,
                ),
            )
            val msftAsset = env.accountRepo.listAssets().first { it.symbol == "MSFT" }
            val backupName = env.ledgerRepo.deleteHoldingPosition(assetId = msftAsset.id, purgeAll = true)
            assertNotNull("Purging holding must create automatic local backup", backupName)
            assertTrue(env.guard.listAutomaticBackups().isNotEmpty())
            assertTrue(env.accountRepo.listAssets().none { it.id == msftAsset.id })
            assertZeroForeignKeyViolations(env.helper)
        } finally {
            env.helper.close()
            env.cacheHelper.close()
        }
    }

    @Test
    fun clearAllLedgerHistoryAndDeleteAccountAndGroupPreserveIntegrity() = runBlocking {
        val env = createEnv()
        try {
            env.ledgerRepo.initializeFreshVaultIdentity()
            env.prefsRepo.update { it.copy(baseCurrency = "USD", onboardingCompleted = true) }

            val customGroup = env.accountRepo.createPortfolioGroup(name = "Custom Tech", scope = "investment")
            val acc1 = env.accountRepo.createAccount(
                name = "Account One",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                groupIdOverride = customGroup.id,
            )
            val acc2 = env.accountRepo.createAccount(
                name = "Account Two",
                accountType = AccountType.BANK,
                defaultCurrency = "USD",
            )
            env.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc1.id,
                    eventType = "OPENING_POSITION",
                    businessDate = "2026-12-01",
                    currency = "USD",
                    symbol = "QQQ",
                    market = "US",
                    assetName = "Invesco QQQ",
                    quantityScaled = 10L * MoneyMath.QTY_SCALE,
                    unitPriceScaled = 500L * MoneyMath.PRICE_SCALE,
                    grossAmountMinor = 500_000L,
                    settleCashAutomatically = false,
                ),
            )
            env.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc2.id,
                    eventType = "DEPOSIT",
                    businessDate = "2026-12-01",
                    currency = "USD",
                    grossAmountMinor = 100_000L,
                ),
            )

            // 1. Delete custom portfolio group -> moves acc1 back to DEFAULT_INVESTMENT_GROUP_ID
            env.accountRepo.deletePortfolioGroup(customGroup.id)
            assertEquals(
                AccountRepository.DEFAULT_INVESTMENT_GROUP_ID,
                env.accountRepo.getAccountById(acc1.id)?.groupId,
            )
            assertTrue(env.accountRepo.listGroups().none { it.id == customGroup.id })

            // 2. Count linked records + hard delete acc1 (creates auto backup)
            val counts = env.accountRepo.countLinkedRecordsForAccount(acc1.id)
            assertEquals(1, counts.assetCount)
            assertEquals(1, counts.eventCount)
            val accDelBackup = env.accountRepo.deleteAccountCascade(acc1.id, hardDelete = true)
            assertNotNull(accDelBackup)
            assertEquals(null, env.accountRepo.getAccountById(acc1.id))
            assertNotNull(env.accountRepo.getAccountById(acc2.id))

            // 3. Clear All Ledger History (keepAccounts = true)
            val clearKeep = env.ledgerRepo.clearAllLedgerHistory(keepAccounts = true)
            assertTrue(clearKeep.deletedEventsCount >= 1)
            assertEquals(0, clearKeep.deletedAccountsCount)
            assertNotNull(clearKeep.backupFileName)
            assertTrue(env.ledgerRepo.listAllEvents().isEmpty())
            assertEquals(1, env.accountRepo.listAccounts().size)

            // 4. Clear All Ledger History (keepAccounts = false) preserves local_preferences!
            val clearWipe = env.ledgerRepo.clearAllLedgerHistory(keepAccounts = false)
            assertEquals(1, clearWipe.deletedAccountsCount)
            assertTrue(env.accountRepo.listAccounts().isEmpty())
            assertEquals("USD", env.prefsRepo.load().baseCurrency)

            assertZeroForeignKeyViolations(env.helper)
            env.helper.close()
            assertTrue(env.guard.inspectAtStartup() is VaultBootState.HealthyExisting)
        } finally {
            env.helper.close()
            env.cacheHelper.close()
        }
    }

    @Test
    fun obligationsCrudUpsertMarkPaidAndDelete() = runBlocking {
        val env = createEnv()
        try {
            val bank = env.accountRepo.createAccount(
                name = "Checking",
                accountType = AccountType.BANK,
                defaultCurrency = "CNY",
            )
            val now = Instant.now().toString()
            val ob = ObligationRecord(
                id = "ob-card-1",
                name = "招行信用卡账单",
                kind = "credit_card_bill",
                linkedCashAccountId = bank.id,
                amountMinor = 250_000L,
                currency = "CNY",
                dayOfMonth = 20,
                repayMode = "manual",
                active = true,
                createdAt = now,
                updatedAt = now,
            )
            env.ledgerRepo.upsertObligation(ob)
            assertEquals(1, env.ledgerRepo.listObligations().size)

            // Mark paid / inactive
            env.ledgerRepo.setObligationActive(ob.id, false)
            assertEquals(0, env.ledgerRepo.listObligations(includeInactive = false).size)
            assertEquals(1, env.ledgerRepo.listObligations(includeInactive = true).size)

            // Delete
            env.ledgerRepo.deleteObligation(ob.id)
            assertEquals(0, env.ledgerRepo.listObligations(includeInactive = true).size)
            assertZeroForeignKeyViolations(env.helper)
        } finally {
            env.helper.close()
            env.cacheHelper.close()
        }
    }

    @Test
    fun marketQuoteCoordinatorRefreshNowAndAwaitReturnsExactCounts() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val nowIso = Instant.now().toString()
        val coordinator = MarketQuoteCoordinator(
            scope = scope,
            refreshAllQuotesFn = {
                delay(40L)
                QuoteBatchRefreshReport(
                    fetchedQuotes = mapOf(
                        "US:NASDAQ:etf:QQQ" to UnifiedQuote(
                            instrumentId = "US:NASDAQ:etf:QQQ",
                            source = "tencent",
                            originalSymbol = "QQQ",
                            market = "US",
                            currency = "USD",
                            priceUnit = "share",
                            priceScaled = 500_000_000L,
                            prevCloseScaled = 495_000_000L,
                            changeBps = 101,
                            priceType = "spot",
                            marketTradeDate = "2026-12-16",
                            observedAt = nowIso,
                            fetchedAt = nowIso,
                            quality = "live",
                        ),
                    ),
                    fetchedFx = emptyMap(),
                    failedInstrumentIds = listOf("CN_OTC_FUND:999999"),
                    unavailableFxPairs = listOf("EUR/CNY"),
                    completedAtUtc = nowIso,
                )
            },
            refreshSingleInstrumentFn = { _, _ -> },
            getRefreshIntervalSec = { 30 },
            isBlockedOrLocked = { false },
            getHeldMarkets = { setOf("US") },
        )

        val outcome = coordinator.refreshNowAndAwait(force = true)
        assertFalse(outcome.skippedDueToLockOrDebounce)
        assertEquals(1, outcome.refreshedQuotesCount)
        assertEquals(listOf("CN_OTC_FUND:999999"), outcome.failedInstrumentIds)
        assertEquals(listOf("EUR/CNY"), outcome.unavailableFxPairs)
        assertEquals(1, coordinator.state.value.lastFetchedQuotesCount)
    }

    @Test
    fun technicalIndicatorsMa200And250AndBollMacdRsiKdjSmokeRegression() {
        val start = LocalDate.of(2025, 1, 1)
        val bars = (0 until 260).map { idx ->
            val base = 100.0 + idx * 0.25 + kotlin.math.sin(idx / 8.0) * 3.0
            val priceScaled = (base * MoneyMath.PRICE_SCALE).toLong()
            PublicKlineBar(
                timestampMs = (1_735_689_600L + idx * 86_400L) * 1000L,
                dateLabel = start.plusDays(idx.toLong()).toString(),
                open = priceScaled - 500_000L,
                high = priceScaled + 1_200_000L,
                low = priceScaled - 1_200_000L,
                close = priceScaled,
                volume = 1_000_000L + idx * 100L,
            )
        }
        val set = TechnicalIndicatorEngine.compute(bars)
        assertNotNull(set.ma5.last())
        assertNotNull(set.ma20.last())
        assertNotNull(set.ma60.last())
        assertNotNull(set.ma200.last())
        assertNotNull(set.ma250.last())
        assertNotNull(set.bollUpper.last())
        assertNotNull(set.bollMiddle.last())
        assertNotNull(set.bollLower.last())
        assertTrue(set.bollUpper.last()!! > set.bollMiddle.last()!!)
        assertTrue(set.bollMiddle.last()!! > set.bollLower.last()!!)
        assertNotNull(set.macdDif.last())
        assertNotNull(set.macdDea.last())
        assertNotNull(set.rsi14.last())
        assertTrue(set.rsi14.last()!! in 0.0..100.0)
        assertNotNull(set.kdjK.last())
        assertNotNull(set.kdjD.last())
        assertNotNull(set.kdjJ.last())
    }

    // -------------------------------------------------------------------------
    // Round 7.2: Credit Card Profile Codec, Due-Date Engine, Offline Dedupe & Privacy Canary 8362517
    // -------------------------------------------------------------------------

    @Test
    fun creditCardProfileCodecRoundTripLegacyMigrationAndManualNotesPreservation() {
        val original = CreditCardProfileMeta(
            issuer = "招商银行 / CMB",
            last4 = "card-8899",
            creditLimitMinor = 5_000_000L, // CNY 50,000.00
            billingDay = 5,
            dueDay = 25,
            remindDaysBefore = listOf(0, 3, 1, 3),
            reminderEnabled = true,
            repayMode = CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT,
            memo = "免年费需年刷满 6 笔\nLinked to CMB checking auto-pay",
        )
        val encoded = CreditCardProfileCodec.encode(original)
        assertTrue(encoded.startsWith(CreditCardProfileCodec.PREFIX))

        val decoded = CreditCardProfileCodec.decode(encoded, currency = "CNY")
        assertEquals("招商银行 / CMB", decoded.issuer)
        assertEquals("8899", decoded.last4)
        assertEquals(5_000_000L, decoded.creditLimitMinor)
        assertEquals(5, decoded.billingDay)
        assertEquals(25, decoded.dueDay)
        assertEquals(listOf(3, 1, 0), decoded.remindDaysBefore)
        assertTrue(decoded.reminderEnabled)
        assertEquals(CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT, decoded.repayMode)
        assertEquals("免年费需年刷满 6 笔\nLinked to CMB checking auto-pay", decoded.memo)

        // Seamless legacy `limit=..;billDay=..;dueDay=..` parsing + extra text preservation
        val legacy = CreditCardProfileCodec.decode(
            rawNotes = "limit=80000;billDay=18;dueDay=6;主刷餐饮与差旅",
            currency = "CNY",
            fallbackInstitution = "工商银行",
        )
        assertEquals(8_000_000L, legacy.creditLimitMinor)
        assertEquals(18, legacy.billingDay)
        assertEquals(6, legacy.dueDay)
        assertEquals("工商银行", legacy.issuer)
        assertEquals("主刷餐饮与差旅", legacy.memo)

        // Pure plain-text note must NEVER be lost
        val plain = CreditCardProfileCodec.decode(
            rawNotes = "备用卡，仅绑定海外订阅服务",
            currency = "USD",
            fallbackInstitution = "Chase",
        )
        assertEquals("Chase", plain.issuer)
        assertEquals("备用卡，仅绑定海外订阅服务", plain.memo)
        assertEquals(null, plain.creditLimitMinor)

        // JPY 0-decimal legacy limit
        val jpyLegacy = CreditCardProfileCodec.decode("limit=500000;billDay=10;dueDay=27", currency = "JPY")
        assertEquals(500_000L, jpyLegacy.creditLimitMinor)
    }

    @Test
    fun creditCardReminderEngineCycleClampingCrossMonthTriggersDedupeAndOfflinePersistence() = runBlocking {
        // 1. Feb 28/29 month-end clamping (`dueDay = 31`)
        val febCommon = CreditCardReminderEngine.computeCycleDates(
            today = LocalDate.of(2026, 2, 25),
            billingDay = 10,
            dueDay = 31,
            usedMinor = 100_00L,
        )
        assertEquals(LocalDate.of(2026, 2, 28), febCommon.nextDueDate)
        assertEquals(3, febCommon.daysUntilDue)
        assertFalse(febCommon.isOverdue)

        val febLeap = CreditCardReminderEngine.computeCycleDates(
            today = LocalDate.of(2028, 2, 26),
            billingDay = 10,
            dueDay = 31,
            usedMinor = 100_00L,
        )
        assertEquals(LocalDate.of(2028, 2, 29), febLeap.nextDueDate)
        assertEquals(3, febLeap.daysUntilDue)
        assertFalse(febLeap.isOverdue)

        // 2. Cross-month cycle (`dueDay < billingDay`: bill day 25, due day 15 -> next month!)
        val crossMonth = CreditCardReminderEngine.computeCycleDates(
            today = LocalDate.of(2026, 2, 26),
            billingDay = 25,
            dueDay = 15,
            usedMinor = 250_00L,
        )
        assertEquals(LocalDate.of(2026, 3, 25), crossMonth.nextStatementDate)
        assertEquals(LocalDate.of(2026, 3, 15), crossMonth.nextDueDate)
        assertEquals(17, crossMonth.daysUntilDue)

        // 3. Real SQLite ledger spend + utilization + T-3 / T-1 / T-0 / Overdue + Dedupe + 90-key cap
        val env = createEnv()
        try {
            val encodedMeta = CreditCardProfileCodec.encode(
                CreditCardProfileMeta(
                    issuer = "招商银行",
                    last4 = "6688",
                    creditLimitMinor = 1_000_000L, // CNY 10,000.00
                    billingDay = 25,
                    dueDay = 15,
                    remindDaysBefore = listOf(3, 1, 0),
                    reminderEnabled = true,
                    repayMode = CreditCardProfileMeta.REPAY_MODE_MANUAL,
                    memo = "日常主刷卡",
                ),
            )
            val card = env.accountRepo.createAccount(
                name = "招行白金卡",
                institution = "招商银行",
                accountType = AccountType.CREDIT_CARD,
                defaultCurrency = "CNY",
                defaultTrackingMode = TrackingMode.BALANCE_ONLY,
                includeInInvestment = false,
                notes = encodedMeta,
            )
            env.ledgerRepo.recordCreditCardSpend(
                creditCardAccountId = card.id,
                amountMinor = 250_000L, // CNY 2,500.00 -> 25.0% utilization (2500 bps)
                currency = "CNY",
                businessDate = "2026-03-01",
                note = "商超消费",
            )

            val accounts = env.accountRepo.listAccounts(includeArchived = false)
            val events = env.ledgerRepo.listAllEvents()
            val cash = env.ledgerRepo.listAllCashEntries()
            val usedByCard = CreditCardReminderEngine.computeCardUsedBalancesMinor(accounts, events, cash, "2026-03-12")
            assertEquals(250_000L, usedByCard[card.id])

            // T-3 (2026-03-12 -> due 2026-03-15)
            val snapT3 = CreditCardReminderEngine.evaluateSnapshots(accounts, usedByCard, LocalDate.of(2026, 3, 12))
            assertEquals(1, snapT3.size)
            assertEquals(250_000L, snapT3[0].usedMinor)
            assertEquals(750_000L, snapT3[0].availableLimitMinor)
            assertEquals(2500, snapT3[0].utilizationBps)
            assertTrue(snapT3[0].isWithinReminderWindow)
            assertTrue(snapT3[0].isUrgentForInAppBanner)

            val remT3 = CreditCardReminderEngine.evaluateDueReminders(snapT3)
            assertEquals(1, remT3.size)
            assertEquals("cc:${card.id}:2026-03-15:T3", remT3[0].dedupeKey)
            // Dedupe suppresses repeat fire for T-3
            assertTrue(CreditCardReminderEngine.evaluateDueReminders(snapT3, firedKeys = setOf(remT3[0].dedupeKey)).isEmpty())

            // T-1 (2026-03-14)
            val remT1 = CreditCardReminderEngine.evaluateDueReminders(
                CreditCardReminderEngine.evaluateSnapshots(accounts, usedByCard, LocalDate.of(2026, 3, 14)),
            )
            assertEquals(1, remT1.size)
            assertEquals("cc:${card.id}:2026-03-15:T1", remT1[0].dedupeKey)

            // T-0 (2026-03-15)
            val remT0 = CreditCardReminderEngine.evaluateDueReminders(
                CreditCardReminderEngine.evaluateSnapshots(accounts, usedByCard, LocalDate.of(2026, 3, 15)),
            )
            assertEquals(1, remT0.size)
            assertEquals("cc:${card.id}:2026-03-15:T0", remT0[0].dedupeKey)

            // Overdue (2026-03-17, 2 days past due with unpaid balance > 0)
            val snapOverdue = CreditCardReminderEngine.evaluateSnapshots(accounts, usedByCard, LocalDate.of(2026, 3, 17))
            assertTrue(snapOverdue[0].isOverdue)
            assertEquals(-2, snapOverdue[0].daysUntilDue)
            val remOverdue = CreditCardReminderEngine.evaluateDueReminders(snapOverdue)
            assertEquals(1, remOverdue.size)
            assertTrue(remOverdue[0].isOverdue)
            assertEquals("cc:${card.id}:2026-03-15:T-2", remOverdue[0].dedupeKey)

            // Once balance is paid off (usedMinor == 0), 2026-03-17 is NOT overdue and rolls to 2026-04-15!
            val snapPaid = CreditCardReminderEngine.evaluateSnapshots(accounts, mapOf(card.id to 0L), LocalDate.of(2026, 3, 17))
            assertFalse(snapPaid[0].isOverdue)
            assertEquals(LocalDate.of(2026, 4, 15), snapPaid[0].nextDueDate)

            // PreferencesRepository fired key persistence & 90-key retention cap
            val hundredKeys = (1..105).map { idx -> "cc:card:2026-03-15:T$idx" }
            env.prefsRepo.saveFiredCreditCardReminderKeys(hundredKeys)
            val persisted = env.prefsRepo.loadFiredCreditCardReminderKeys()
            assertEquals(90, persisted.size)
            assertEquals("cc:card:2026-03-15:T16", persisted.first())
            assertEquals("cc:card:2026-03-15:T105", persisted.last())
        } finally {
            env.helper.close()
            env.cacheHelper.close()
        }
    }

    @Test
    fun creditCardDueReminderNotificationZeroLeakAgainstPrivacyCanary8362517() {
        val canary = "8362517"
        val encodedMeta = CreditCardProfileCodec.encode(
            CreditCardProfileMeta(
                issuer = "测试银行",
                last4 = "1234",
                creditLimitMinor = 83_625_170L, // 836,251.70
                billingDay = 5,
                dueDay = 20,
                remindDaysBefore = listOf(3, 1, 0),
                reminderEnabled = true,
                repayMode = CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT,
                memo = "私密备注含金丝雀 $canary 绝不可出现在锁屏通知中",
            ),
        )
        val fakeCard = AccountRecord(
            id = "acc-canary-cc",
            name = "金丝雀信用卡",
            institution = "测试银行",
            accountType = AccountType.CREDIT_CARD,
            defaultCurrency = "CNY",
            defaultTrackingMode = TrackingMode.BALANCE_ONLY,
            isLiquidCash = false,
            includeInInvestment = false,
            groupId = "grp-net-worth",
            notes = encodedMeta,
            archived = false,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )

        val datesToCheck = listOf(
            LocalDate.of(2026, 3, 17), // T-3
            LocalDate.of(2026, 3, 20), // T-0
            LocalDate.of(2026, 3, 22), // Overdue T-2
        )
        for (d in datesToCheck) {
            val snap = CreditCardReminderEngine.buildSnapshot(
                account = fakeCard,
                usedMinor = 8_362_517L, // CNY 83,625.17 — exact Privacy Canary 8362517!
                today = d,
            )
            val reminders = CreditCardReminderEngine.evaluateDueReminders(listOf(snap))
            assertEquals("Expected reminder to trigger on $d", 1, reminders.size)
            val r = reminders[0]
            val allNotifText = listOf(r.titleZh, r.bodyZh, r.titleEn, r.bodyEn).joinToString(" | ")
            assertFalse("Notification leaked raw canary $canary: $allNotifText", allNotifText.contains(canary))
            assertFalse("Notification leaked formatted canary 83,625: $allNotifText", allNotifText.contains("83,625"))
            assertFalse("Notification leaked formatted canary 83625: $allNotifText", allNotifText.contains("83625"))
            assertFalse("Notification leaked memo text: $allNotifText", allNotifText.contains("私密备注"))
        }

        // Verify PrivacyFormatters masks manual memo cleanly when privacyMasked = true
        val maskedMemo = PrivacyFormatters.maskSensitiveText("私密备注 $canary", privacyMasked = true)
        assertFalse("Masked memo must never leak canary $canary", maskedMemo.contains(canary))
    }

    @Test
    fun creditCardBannerDismissalPersistenceAndSettingsFeatureReminderToggles() = runBlocking {
        val env = createEnv()
        try {
            val encodedMeta = CreditCardProfileCodec.encode(
                CreditCardProfileMeta(
                    issuer = "招商银行",
                    last4 = "9900",
                    creditLimitMinor = 2_000_000L,
                    billingDay = 5,
                    dueDay = 20,
                    remindDaysBefore = listOf(3, 1, 0),
                    reminderEnabled = true,
                    repayMode = CreditCardProfileMeta.REPAY_MODE_MANUAL,
                    memo = "日常主卡",
                ),
            )
            val card = env.accountRepo.createAccount(
                name = "招行测试卡",
                institution = "招商银行",
                accountType = AccountType.CREDIT_CARD,
                defaultCurrency = "CNY",
                defaultTrackingMode = TrackingMode.BALANCE_ONLY,
                includeInInvestment = false,
                notes = encodedMeta,
            )
            val accounts = env.accountRepo.listAccounts(includeArchived = false)
            val snapMar19 = CreditCardReminderEngine.evaluateSnapshots(
                accounts = accounts,
                usedBalanceByAccountId = mapOf(card.id to 50_000L),
                today = LocalDate.of(2026, 3, 19), // T-1 before 2026-03-20
            )

            // Default preferences: both creditCardFeatureEnabled & creditCardRemindersEnabled == true
            val defaultPrefs = env.prefsRepo.load()
            assertTrue(defaultPrefs.creditCardFeatureEnabled)
            assertTrue(defaultPrefs.creditCardRemindersEnabled)

            // (a) Banner dismissal persists by `accountId + dueDateIso` and suppresses re-display for that cycle,
            //     while automatically re-appearing for the NEXT billing cycle (`2026-04-20`)!
            val beforeDismiss = CreditCardReminderEngine.filterUrgentBanners(
                snapshots = snapMar19,
                featureEnabled = true,
                remindersEnabled = true,
                dismissedBannerKeys = env.prefsRepo.loadDismissedCreditCardBannerKeys(),
            )
            assertEquals(1, beforeDismiss.size)
            val dismissKey = CreditCardReminderEngine.bannerDismissKey(card.id, "2026-03-20")
            assertEquals("cc_banner:${card.id}:2026-03-20", dismissKey)

            env.prefsRepo.dismissCreditCardBannerKeys(listOf(dismissKey))
            val persistedDismissed = env.prefsRepo.loadDismissedCreditCardBannerKeys()
            assertTrue(dismissKey in persistedDismissed)

            val afterDismiss = CreditCardReminderEngine.filterUrgentBanners(
                snapshots = snapMar19,
                featureEnabled = true,
                remindersEnabled = true,
                dismissedBannerKeys = persistedDismissed,
            )
            assertTrue("Dismissed cycle banner must remain suppressed", afterDismiss.isEmpty())

            // Next cycle (2026-04-19 -> due 2026-04-20) must reappear cleanly!
            val snapApr19 = CreditCardReminderEngine.evaluateSnapshots(
                accounts = accounts,
                usedBalanceByAccountId = mapOf(card.id to 50_000L),
                today = LocalDate.of(2026, 4, 19),
            )
            val nextCycleVisible = CreditCardReminderEngine.filterUrgentBanners(
                snapshots = snapApr19,
                featureEnabled = true,
                remindersEnabled = true,
                dismissedBannerKeys = persistedDismissed,
            )
            assertEquals(1, nextCycleVisible.size)

            // (b) `creditCardFeatureEnabled = false` suppresses reminders & banners WITHOUT deleting card accounts!
            env.prefsRepo.update { it.copy(creditCardFeatureEnabled = false, creditCardRemindersEnabled = true) }
            val disabledFeaturePrefs = env.prefsRepo.load()
            assertFalse(disabledFeaturePrefs.creditCardFeatureEnabled)
            assertEquals(1, env.accountRepo.listAccounts(includeArchived = false).size)
            assertTrue(
                CreditCardReminderEngine.evaluateDueReminders(
                    snapshots = snapApr19,
                    featureEnabled = disabledFeaturePrefs.creditCardFeatureEnabled,
                    remindersEnabled = disabledFeaturePrefs.creditCardRemindersEnabled,
                ).isEmpty(),
            )
            assertTrue(
                CreditCardReminderEngine.filterUrgentBanners(
                    snapshots = snapApr19,
                    featureEnabled = disabledFeaturePrefs.creditCardFeatureEnabled,
                    remindersEnabled = disabledFeaturePrefs.creditCardRemindersEnabled,
                ).isEmpty(),
            )

            // (c) `creditCardFeatureEnabled = true` + `creditCardRemindersEnabled = false`:
            //     keeps feature enabled while suppressing BOTH reminders and banners!
            env.prefsRepo.update { it.copy(creditCardFeatureEnabled = true, creditCardRemindersEnabled = false) }
            val mutedPrefs = env.prefsRepo.load()
            assertTrue(mutedPrefs.creditCardFeatureEnabled)
            assertFalse(mutedPrefs.creditCardRemindersEnabled)
            assertTrue(
                CreditCardReminderEngine.evaluateDueReminders(
                    snapshots = snapApr19,
                    featureEnabled = mutedPrefs.creditCardFeatureEnabled,
                    remindersEnabled = mutedPrefs.creditCardRemindersEnabled,
                ).isEmpty(),
            )
            assertTrue(
                CreditCardReminderEngine.filterUrgentBanners(
                    snapshots = snapApr19,
                    featureEnabled = mutedPrefs.creditCardFeatureEnabled,
                    remindersEnabled = mutedPrefs.creditCardRemindersEnabled,
                ).isEmpty(),
            )

            // Re-enabling restores reminders immediately with all card data intact!
            env.prefsRepo.update { it.copy(creditCardFeatureEnabled = true, creditCardRemindersEnabled = true) }
            val restoredPrefs = env.prefsRepo.load()
            assertEquals(
                1,
                CreditCardReminderEngine.evaluateDueReminders(
                    snapshots = snapApr19,
                    featureEnabled = restoredPrefs.creditCardFeatureEnabled,
                    remindersEnabled = restoredPrefs.creditCardRemindersEnabled,
                ).size,
            )
        } finally {
            env.helper.close()
            env.cacheHelper.close()
        }
    }
}
