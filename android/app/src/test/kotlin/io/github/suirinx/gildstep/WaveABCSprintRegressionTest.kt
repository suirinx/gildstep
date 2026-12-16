package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.ledger.AttributionCalculator
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.sync.protocol.SyncCryptoException
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
import java.time.Instant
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
 * Comprehensive Wave A + Wave B + Wave C regression test suite covering:
 * - A01 default unmasked + A02 screenshots allowed by default + manual canary zero-leak
 * - A11 (P0-08) 100x paste/single-sentence import amount fix
 * - A13 (P0-10) atomic two-leg transfer reversal, local oversell guard, atomic edit, share calibration
 * - A14 (P0-12) unified instrumentId <-> identityKey quote matching & zero phantom loss
 * - A17 (P0-15) deposits not counted as return & closed-position realized attribution retained
 * - A20 (P0-17) ACCOUNT_CREATE signed wire op emission with reconciled #47 keys
 * - A22 (P0-18) passphrase-encrypted .gsbackup roundtrip & wrong-passphrase rejection
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WaveABCSprintRegressionTest {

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

    private fun newContainer(): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = "w_${UUID.randomUUID().toString().take(8)}.db"
        val cache = "wc_$db"
        dbNames += db
        dbNames += cache
        val c = GildstepAppContainer(
            appContext = ctx,
            dbName = db,
            cacheDbName = cache,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
        )
        containers += c
        return c
    }

    @Test
    fun a01DefaultUnmaskedAndA02ScreenshotDefaults() = runBlocking {
        val defaults = UserPreferences()
        assertFalse("A01: fresh install must show amounts by default", defaults.privacyDefaultMasked)
        assertFalse("A02: screenshots must be allowed by default", defaults.blockScreenshots)
        assertFalse("A02: recents blur must be off by default", defaults.blurRecentsPreview)
        assertFalse("C06: widget amounts must default masked", defaults.widgetShowAmounts)
        assertTrue(defaults.allowOnlineSymbolSearch)
        assertTrue(defaults.qdiiEstimateEnabled)

        val c = newContainer()
        c.boot()
        assertFalse("Boot on fresh install must stay unmasked", c.privacyMasked.value)

        // Manual Privacy Mask ON still strictly masks canary 8362517
        c.setPrivacyMasked(true)
        assertTrue(c.privacyMasked.value)
        val masked = PrivacyFormatters.formatMinorCurrency(836_251_700L, "CNY", privacyMasked = true)
        assertFalse(masked.contains("8362517"))
        assertFalse(masked.any { it.isDigit() })

        // WidgetSnapshotStore sanitizes any stray display text when showAmounts == false
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        WidgetSnapshotStore.saveSafeStatus(
            ctx,
            WidgetSafeStatus(
                stateMode = VaultStateMode.READY,
                showAmounts = false,
                displayTotalText = "¥8,362,517.00",
                updatedAt = Instant.now().toString(),
            ),
        )
        val disk = File(ctx.filesDir, "widget/widget-status-safe.json").readText(Charsets.UTF_8)
        assertFalse(disk.contains("8362517"))
        assertFalse(disk.contains("8,362,517"))
        assertFalse(disk.contains("holding"))
    }

    @Test
    fun a11P008PasteSingleSentenceNo100xInflation() {
        val raw = "买入 600519 10股 金额1000元"
        val parsed = NlBookkeepingParser.parse(raw, defaultCurrency = "CNY")
        assertEquals(100_000L, parsed.amountMinor) // ¥1,000.00 in fen

        val candidate = ImportOcrViewModel.buildSingleSentenceCandidate(parsed, raw)
        assertEquals("1000.00", candidate.amountText)
        assertEquals(100_000L, candidate.grossAmountMinor)

        val reparsed = MoneyMath.parseMinorUnits(candidate.amountText!!, "CNY") as MoneyParseResult.Ok
        assertEquals("Re-parsing amountText in QuickRecord must stay exact ¥1,000.00 (no 100x bug!)", 100_000L, reparsed.value)
    }

    @Test
    fun a13P010TransferReversalOversellEditCalibrate() = runBlocking {
        val c = newContainer()
        c.ledgerRepo.initializeFreshVaultIdentity()
        val accA = c.accountRepo.createAccount("Broker A", AccountType.BROKER, "CNY")
        val accB = c.accountRepo.createAccount("Bank B", AccountType.BANK, "CNY")

        // Deposit 10,000 into A
        c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(accA.id, "DEPOSIT", "2026-06-01", "CNY", grossAmountMinor = 1_000_000L),
        )
        // Atomic two-leg transfer 3,000 from A -> B
        val batchId = c.ledgerRepo.recordAtomicTransfer(
            fromAccountId = accA.id,
            toAccountId = accB.id,
            businessDate = "2026-06-02",
            fromCurrency = "CNY",
            fromAmountMinor = 300_000L,
        )
        val transferLegs = c.ledgerRepo.listAllEvents().filter { it.batchId == batchId && it.materializedStatus == "active" }
        assertEquals(2, transferLegs.size)

        // Reverse ONLY ONE leg -> BOTH legs MUST reverse atomically!
        c.ledgerRepo.reverseEvent(transferLegs.first().id, "Undo transfer")
        val remainingActive = c.ledgerRepo.listAllEvents().filter { it.batchId == batchId && it.materializedStatus == "active" }
        assertEquals("Both transfer legs must be reversed atomically", 0, remainingActive.size)

        // Buy 100 shares of 600519 at ¥10.00
        val buyReceipt = c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = accA.id,
                eventType = "BUY",
                businessDate = "2026-06-03",
                currency = "CNY",
                symbol = "600519",
                market = "CN_A",
                quantityScaled = 100_00000000L,
                unitPriceScaled = 10_000000L,
                grossAmountMinor = 100_000L,
            ),
        )

        // Local oversell guard MUST reject selling 150 shares when only 100 held!
        try {
            c.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = accA.id,
                    eventType = "SELL",
                    businessDate = "2026-06-04",
                    currency = "CNY",
                    symbol = "600519",
                    market = "CN_A",
                    quantityScaled = 150_00000000L,
                    unitPriceScaled = 11_000000L,
                    grossAmountMinor = 165_000L,
                ),
            )
            fail("Local oversell guard must block selling more than held quantity")
        } catch (_: IllegalArgumentException) {
            // expected
        }

        // Atomic Edit: revise buy from 100 shares -> 120 shares
        c.ledgerRepo.editEventAtomically(
            targetEventId = buyReceipt.eventId,
            replacementInput = RecordEconomicEventInput(
                accountId = accA.id,
                eventType = "BUY",
                businessDate = "2026-06-03",
                currency = "CNY",
                symbol = "600519",
                market = "CN_A",
                quantityScaled = 120_00000000L,
                unitPriceScaled = 10_000000L,
                grossAmountMinor = 120_000L,
            ),
        )

        // Share Calibration: adjust total shares from 120 -> 150 with ZERO cash deduction!
        val cashBeforeCal = c.ledgerRepo.listAllCashEntries().size
        c.ledgerRepo.calibrateSharesAtomically(
            accountId = accA.id,
            symbol = "600519",
            market = "CN_A",
            assetName = "贵州茅台",
            targetQuantityScaled = 150_00000000L,
            unitPriceScaled = 10_000000L,
            currency = "CNY",
            businessDate = "2026-06-05",
        )
        assertEquals("Calibrating shares must not create cash entries", cashBeforeCal, c.ledgerRepo.listAllCashEntries().size)

        val summary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-06-05",
            baseCurrency = "CNY",
            accounts = c.accountRepo.listAccounts(),
            assets = c.accountRepo.listAssets(),
            events = c.ledgerRepo.listAllEvents(),
            positionEntries = c.ledgerRepo.listAllPositionEntries(),
            cashEntries = c.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = c.accountRepo.listInstruments(),
        )
        val holding = summary.holdings.single()
        assertEquals(150_00000000L, holding.quantityScaled)
    }

    @Test
    fun a14P012UnifiedQuoteKeyMatchingAndNoPhantomLoss() = runBlocking {
        val c = newContainer()
        c.ledgerRepo.initializeFreshVaultIdentity()
        val acc = c.accountRepo.createAccount("BSE Broker", AccountType.BROKER, "CNY")
        c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "OPENING_POSITION",
                businessDate = "2026-06-01",
                currency = "CNY",
                symbol = "920001",
                market = "CN_A",
                assetName = "BSE Demo",
                quantityScaled = 100_00000000L,
                unitPriceScaled = 10_000000L,
                grossAmountMinor = 100_000L,
                settleCashAutomatically = false,
            ),
        )

        val resolved = InstrumentIdentityResolver.resolve("920001", "CN_A")
        assertEquals("CN_A:BJ:stock:920001", resolved.identityKey)

        // Store quote strictly keyed by canonical identityKey (just like MarketQuoteService does!)
        val quoteByIdentityKey = mapOf(
            resolved.identityKey to QuoteSnapshotRecord(
                instrumentId = resolved.identityKey,
                source = "tencent",
                originalSymbol = "bj920001",
                market = "CN_A",
                currency = "CNY",
                priceUnit = "share",
                priceScaled = 12_500000L,
                prevCloseScaled = 12_000000L,
                marketTradeDate = "2026-06-10",
                firstAvailableAt = "2026-06-10T01:30:00Z",
                fetchedAt = "2026-06-10T07:00:00Z",
            ),
        )

        val summary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-06-10",
            baseCurrency = "CNY",
            accounts = c.accountRepo.listAccounts(),
            assets = c.accountRepo.listAssets(),
            events = c.ledgerRepo.listAllEvents(),
            positionEntries = c.ledgerRepo.listAllPositionEntries(),
            cashEntries = c.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = quoteByIdentityKey,
            fxSnapshots = emptyMap(),
            instruments = c.accountRepo.listInstruments(),
        )
        assertEquals(1, summary.valuedHoldingCount)
        assertEquals(1, summary.totalHoldingCount)
        assertTrue(summary.missingPriceSymbols.isEmpty())
        val h = summary.holdings.single()
        assertFalse(h.missingPrice)
        assertEquals(125_000L, h.marketValueBaseMinor) // 100 * 12.50 = ¥1,250.00
        assertEquals(25_000L, h.unrealizedPnlBaseMinor)
    }

    @Test
    fun a17P015DepositsZeroReturnAndClosedPnlRetained() = runBlocking {
        // 1. Depositing ¥10,000 on day 2 with 0 price change -> 0 bps TWR (NEVER +100%!)
        val twr = ReturnsCalculator.computeTwrBps(
            listOf(
                DailyValuationPoint("2026-06-01", closingNetWorthMinor = 1_000_000L, bodExternalCashflowMinor = 1_000_000L),
                DailyValuationPoint("2026-06-02", closingNetWorthMinor = 2_000_000L, bodExternalCashflowMinor = 1_000_000L),
            ),
        )
        assertEquals(0, twr)

        // 2. Closed position retains realized P&L inside AttributionCalculator waterfall!
        val c = newContainer()
        c.ledgerRepo.initializeFreshVaultIdentity()
        val acc = c.accountRepo.createAccount("Trade Acc", AccountType.BROKER, "CNY")
        c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(acc.id, "DEPOSIT", "2026-06-01", "CNY", grossAmountMinor = 200_000L),
        )
        c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-06-02",
                currency = "CNY",
                symbol = "600519",
                market = "CN_A",
                quantityScaled = 100_00000000L,
                unitPriceScaled = 10_000000L,
                grossAmountMinor = 100_000L,
            ),
        )
        c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "SELL",
                businessDate = "2026-06-03",
                currency = "CNY",
                symbol = "600519",
                market = "CN_A",
                quantityScaled = 100_00000000L,
                unitPriceScaled = 15_000000L,
                grossAmountMinor = 150_000L,
            ),
        )

        val summary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-06-03",
            baseCurrency = "CNY",
            accounts = c.accountRepo.listAccounts(),
            assets = c.accountRepo.listAssets(),
            events = c.ledgerRepo.listAllEvents(),
            positionEntries = c.ledgerRepo.listAllPositionEntries(),
            cashEntries = c.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = c.accountRepo.listInstruments(),
        )
        assertTrue("Position is fully closed", summary.holdings.isEmpty())
        assertEquals(50_000L, summary.realizedPricePnlBaseMinor)
        val waterfall = AttributionCalculator.computeWaterfall(summary, c.ledgerRepo.listAllEvents(), "2026")
        assertEquals("Closed-position realized P&L must appear in Attribution Waterfall", 50_000L, waterfall.priceChangeBaseMinor)
        assertEquals(50_000L, waterfall.netProfitBaseMinor)
    }

    @Test
    fun a20AccountSyncOpAndA22GsbackupRoundtrip() = runBlocking {
        val c = newContainer()
        c.ledgerRepo.initializeFreshVaultIdentity()
        val acc = c.accountRepo.createAccount(
            name = "Synced Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
            institution = "IBKR",
        )

        // A20: Verify ACCOUNT_CREATE operation was emitted into ledger_operations + sync_outbox
        val ops = c.operationStore.listAllOperations()
        val accCreate = ops.firstOrNull { it.opType == "ACCOUNT_CREATE" && it.entityId == acc.id }
        assertNotNull("ACCOUNT_CREATE must be emitted for cross-device sync (#47)", accCreate)
        assertTrue(c.syncStateRepo.countPendingOutbox() >= 1)

        // A22 / P0-18: Passphrase-encrypted .gsbackup roundtrip & wrong-passphrase rejection
        val receipt = c.recoveryGuard.createPassphraseEncryptedGsbackup(
            dbHelper = c.ledgerDbHelper,
            passphrase = "CorrectHorseBattery99!",
        )
        assertTrue(receipt.encrypted)
        assertTrue(receipt.file.name.endsWith(".gsbackup"))
        val rawBytes = receipt.file.readBytes()
        assertEquals("GSBACKUP", String(rawBytes.copyOfRange(0, 8), Charsets.US_ASCII))

        // Wrong passphrase MUST fail cleanly
        try {
            c.recoveryGuard.restoreFromGsbackupBytes(rawBytes, "WrongPassphrase!")
            fail("Wrong passphrase must fail decryption")
        } catch (_: SyncCryptoException) {
            // expected
        }

        // Close open SQLite handle cleanly before atomic DB file swap (prevents stale page cache / Windows lock)
        c.ledgerDbHelper.close()

        // Correct passphrase decrypts, verifies SQLite integrity, and restores cleanly
        val restored = c.recoveryGuard.restoreFromGsbackupBytes(rawBytes, "CorrectHorseBattery99!")
        assertTrue(restored is io.github.suirinx.gildstep.data.database.VaultBootState.HealthyExisting)
        assertNotNull(c.accountRepo.getAccountById(acc.id))
    }
}
