package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.PreferencesRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.MarketHolidayStatus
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
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.protocol.SyncCryptoException
import io.github.suirinx.gildstep.sync.transports.DiscoveredChanges
import io.github.suirinx.gildstep.sync.transports.DownloadedSyncObject
import io.github.suirinx.gildstep.sync.transports.EncryptedSyncObject
import io.github.suirinx.gildstep.sync.transports.RemoteObjectRef
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportCapabilities
import io.github.suirinx.gildstep.sync.transports.TransportCursor
import io.github.suirinx.gildstep.sync.transports.UploadReceipt
import io.github.suirinx.gildstep.ui.screens.compactExchangeSessionPillLabel
import io.github.suirinx.gildstep.ui.screens.formatIndexLevel2dp
import io.github.suirinx.gildstep.ui.screens.formatNavLevel4dp
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay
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
import org.robolectric.Shadows.shadowOf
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

    @Test
    fun syncViewModelLedgerRevisionDuringSyncNeverSticksIsSyncingOrWipesStatusNotice() = runBlocking {
        val c = newContainer()
        c.boot()
        c.ledgerRepo.initializeFreshVaultIdentity()
        val acc = c.accountRepo.createAccount("Sync Broker", AccountType.BROKER, "CNY")

        val vm = SyncViewModel(c)
        val uploadCalls = AtomicInteger(0)

        val racingTransport = object : SyncTransport {
            override val id: String = "lan"
            override val policy: NetworkPolicyId = NetworkPolicyId.LOCAL_LAN_POLICY
            override val capabilities: SyncTransportCapabilities = SyncTransportCapabilities(
                supportsIncrementalChangeFeed = true,
                supportsResumableUpload = false,
                supportsDirectBidirectionalHttp = true,
                supportsConditionalWrite = false,
            )

            override suspend fun connect() {
                // Trigger concurrent ledgerRevision storm while isSyncing == true!
                c.ledgerRepo.notifyChanged()
                delay(20)
            }

            override suspend fun disconnect() = Unit

            override suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges {
                c.ledgerRepo.notifyChanged()
                delay(20)
                return DiscoveredChanges(refs = emptyList(), nextChangeToken = "tok-${uploadCalls.get()}", fullRescanPerformed = false)
            }

            override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> {
                uploadCalls.incrementAndGet()
                // Fire ledgerRevision right before returning so loadState() races on Dispatchers.IO!
                c.ledgerRepo.notifyChanged()
                delay(15)
                return objects.map { obj ->
                    UploadReceipt(
                        objectId = obj.objectName,
                        objectName = obj.objectName,
                        packetSha256 = obj.packetSha256,
                        etag = "etag-${obj.objectName}",
                    )
                }
            }

            override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = emptyList()
        }

        val mainLooper = shadowOf(Looper.getMainLooper())
        fun awaitCondition(timeoutMs: Long = 5_000L, predicate: () -> Boolean) {
            val deadline = System.currentTimeMillis() + timeoutMs
            while (!predicate()) {
                mainLooper.idleFor(java.time.Duration.ofMillis(25))
                if (System.currentTimeMillis() >= deadline) {
                    fail("Timed out after ${timeoutMs}ms waiting for SyncViewModel state: ${vm.uiState.value}")
                }
                Thread.sleep(15)
            }
            mainLooper.idleFor(java.time.Duration.ofMillis(25))
        }

        // Wait for initial loadState() to finish
        awaitCondition { !vm.uiState.value.isLoading }
        assertTrue("Initial outbox should contain ACCOUNT_CREATE op", vm.uiState.value.pendingOutboxCount >= 1)

        // SYNC 1: fire sync while concurrent ledgerRevision reloads race with loadState()
        vm.syncWithTransport(racingTransport)
        awaitCondition { vm.uiState.value.statusNotice != null && !vm.uiState.value.isSyncing }
        // Pump Main Looper while any in-flight Dispatchers.IO loadState() finishes and verify it NEVER clobbers isSyncing/statusNotice!
        repeat(15) {
            Thread.sleep(15)
            mainLooper.idleFor(java.time.Duration.ofMillis(25))
        }
        assertFalse("Blocker #2: isSyncing MUST NOT be clobbered back to true by racing loadState()", vm.uiState.value.isSyncing)
        assertTrue(
            "Blocker #2: statusNotice MUST NOT be wiped to null by racing loadState() (was=${vm.uiState.value.statusNotice})",
            vm.uiState.value.statusNotice?.startsWith("SYNC_OK:") == true,
        )
        assertEquals(0, vm.uiState.value.pendingOutboxCount)
        val firstUploads = uploadCalls.get()
        assertTrue(firstUploads >= 1)

        // Record a local DEPOSIT (exact T19 Android -> Desktop reverse-push scenario!)
        c.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-12-16",
                currency = "CNY",
                grossAmountMinor = 836_251_700L,
            ),
        )
        awaitCondition { vm.uiState.value.pendingOutboxCount >= 1 }

        // SYNC 2: MUST NOT be permanently disabled; MUST push the new local deposit cleanly!
        vm.syncWithTransport(racingTransport)
        awaitCondition { uploadCalls.get() > firstUploads && !vm.uiState.value.isSyncing }
        repeat(15) {
            Thread.sleep(15)
            mainLooper.idleFor(java.time.Duration.ofMillis(25))
        }
        assertFalse("Second consecutive sync must also settle with isSyncing=false", vm.uiState.value.isSyncing)
        assertTrue(vm.uiState.value.statusNotice?.startsWith("SYNC_OK:") == true)
        assertEquals(0, vm.uiState.value.pendingOutboxCount)
        assertTrue("Second sync must actually upload new Android ops", uploadCalls.get() > firstUploads)
    }

    @Test
    fun marketHubFormatting2dpIndexAndCompactNonTruncatingSessionPills() {
        assertEquals("3,625.19", formatIndexLevel2dp(3_625_190_000L))
        assertEquals("18,942.50", formatIndexLevel2dp(18_942_505_000L)) // Half-Even rounding
        assertEquals("523.00", formatIndexLevel2dp(523_000_000L))
        assertEquals("1.6520", formatNavLevel4dp(1_652_000L))

        val open = MarketHolidayStatus("US", isOpenNow = true, statusLabelZh = "交易中", statusLabelEn = "Market Open", nextEventHintZh = "", nextEventHintEn = "")
        val lunch = MarketHolidayStatus("CN", isOpenNow = false, statusLabelZh = "午间休市", statusLabelEn = "Midday Break", nextEventHintZh = "", nextEventHintEn = "")
        val weekend = MarketHolidayStatus("HK", isOpenNow = false, statusLabelZh = "周末休市", statusLabelEn = "Weekend Closed", nextEventHintZh = "", nextEventHintEn = "")
        val pre = MarketHolidayStatus("JP", isOpenNow = false, statusLabelZh = "盘前待开盘", statusLabelEn = "Pre-Open", nextEventHintZh = "", nextEventHintEn = "")
        val holiday = MarketHolidayStatus("KR", isOpenNow = false, statusLabelZh = "节假日休市", statusLabelEn = "Holiday Closed", nextEventHintZh = "", nextEventHintEn = "")

        assertEquals("Open", compactExchangeSessionPillLabel(open, isZh = false))
        assertEquals("开盘", compactExchangeSessionPillLabel(open, isZh = true))
        assertEquals("Lunch", compactExchangeSessionPillLabel(lunch, isZh = false))
        assertEquals("午休", compactExchangeSessionPillLabel(lunch, isZh = true))
        assertEquals("Closed", compactExchangeSessionPillLabel(weekend, isZh = false))
        assertEquals("休市", compactExchangeSessionPillLabel(weekend, isZh = true))
        assertEquals("Pre", compactExchangeSessionPillLabel(pre, isZh = false))
        assertEquals("盘前", compactExchangeSessionPillLabel(pre, isZh = true))
        assertEquals("Holiday", compactExchangeSessionPillLabel(holiday, isZh = false))
        assertEquals("假日", compactExchangeSessionPillLabel(holiday, isZh = true))
    }
}
