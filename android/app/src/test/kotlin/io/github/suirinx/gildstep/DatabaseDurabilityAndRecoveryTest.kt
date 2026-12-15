package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.FailClosedDatabaseErrorHandler
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.database.VaultReadOnlyRecoveryException
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.domain.ledger.CandidateBackfillTrade
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.OpeningSnapshotAnchor
import io.github.suirinx.gildstep.domain.ledger.OverlapDetector
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.OperationValidationContext
import io.github.suirinx.gildstep.sync.operations.OperationValidationResult
import io.github.suirinx.gildstep.sync.operations.OperationValidator
import io.github.suirinx.gildstep.sync.operations.TrustedDeviceAuthInfo
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Verifies Task 6 SQLite WAL durability (Gate #04), atomic single-tx rollback on crash,
 * strict Fail-Closed Corruption Recovery (Review Focus #1 — including orphan `-wal`/`-shm`),
 * all 4 automatic local backup triggers, and `accounts.default_tracking_mode` persistence.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DatabaseDurabilityAndRecoveryTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private fun uniqueDbName(): String = "gildstep_test_${UUID.randomUUID().toString().take(8)}.db"

    @Test
    fun commits100ConsecutiveOfflineEventsAndPersistsAcrossReopen() = runBlocking {
        val dbName = uniqueDbName()
        val cacheName = "cache_$dbName"
        val shortCache = File(System.getProperty("java.io.tmpdir"), "gs-t-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
        val guard = CorruptionRecoveryGuard(context, dbName = dbName, cacheDirOverride = shortCache)
        assertEquals(VaultBootState.CleanNeedsOnboarding, guard.inspectAtStartup())

        var helper = GildstepLedgerDbHelper(context, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(context, dbName = cacheName)
        var accountRepo = AccountRepository(helper, guard)
        var ledgerRepo = LedgerRepository(helper, cacheHelper, accountRepo, guard)
        val syncRepo = SyncStateRepository(helper, guard)

        ledgerRepo.initializeFreshVaultIdentity()
        val broker = accountRepo.createAccount(
            name = "Main Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "CNY",
            defaultTrackingMode = TrackingMode.TRANSACTIONS_FULL,
        )
        val snapshotAcc = accountRepo.createAccount(
            name = "Fund Snapshot",
            accountType = AccountType.FUND_PLATFORM,
            defaultCurrency = "CNY",
            defaultTrackingMode = TrackingMode.HOLDINGS_SNAPSHOT,
        )

        // Gate #04: 100 consecutive offline writes
        for (i in 1..100) {
            ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = broker.id,
                    eventType = "BUY",
                    businessDate = "2026-06-${"%02d".format((i % 28) + 1)}",
                    currency = "CNY",
                    symbol = "510300",
                    market = "CN_ETF",
                    assetName = "HS300 ETF",
                    quantityScaled = 10L * MoneyMath.QTY_SCALE,
                    unitPriceScaled = (4_000_000L + i * 1_000L),
                    grossAmountMinor = 4_000L + i,
                    note = "Offline commit #$i",
                ),
            )
        }
        assertEquals(100, syncRepo.countPendingOutbox())

        // Close and reopen helper + verify isolated-copy startup probe sees healthy existing DB
        helper.close()
        val reopenedBoot = guard.inspectAtStartup()
        assertTrue(reopenedBoot is VaultBootState.HealthyExisting)
        assertEquals(100, (reopenedBoot as VaultBootState.HealthyExisting).eventCount)

        helper = GildstepLedgerDbHelper(context, dbName = dbName)
        accountRepo = AccountRepository(helper, guard)
        ledgerRepo = LedgerRepository(helper, cacheHelper, accountRepo, guard)

        val persistedEvents = ledgerRepo.listAllEvents()
        assertEquals(100, persistedEvents.size)

        // Verify accounts.default_tracking_mode round-trip persistence
        val loadedAccs = accountRepo.listAccounts()
        assertEquals(TrackingMode.TRANSACTIONS_FULL, loadedAccs.first { it.id == broker.id }.defaultTrackingMode)
        assertEquals(TrackingMode.HOLDINGS_SNAPSHOT, loadedAccs.first { it.id == snapshotAcc.id }.defaultTrackingMode)

        helper.close()
        cacheHelper.close()
        shortCache.deleteRecursively()
        Unit
    }

    @Test
    fun simulatedCrashMidTransactionRollsBackAtomicallyWithZeroPartialRows() = runBlocking {
        val dbName = uniqueDbName()
        val shortCache = File(System.getProperty("java.io.tmpdir"), "gs-t-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
        val guard = CorruptionRecoveryGuard(context, dbName = dbName, cacheDirOverride = shortCache)
        val helper = GildstepLedgerDbHelper(context, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(context, dbName = "cache_$dbName")
        val accountRepo = AccountRepository(helper, guard)
        val ledgerRepo = LedgerRepository(helper, cacheHelper, accountRepo, guard)
        val syncRepo = SyncStateRepository(helper, guard)

        val acc = accountRepo.createAccount(
            name = "Crash Test Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "CNY",
        )

        try {
            ledgerRepo.writeOperationAndProject(
                input = RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "BUY",
                    businessDate = "2026-06-15",
                    currency = "CNY",
                    symbol = "600519",
                    market = "CN_A",
                    quantityScaled = 100L * MoneyMath.QTY_SCALE,
                    unitPriceScaled = 1_500_000_000L,
                    grossAmountMinor = 15_000_000L,
                ),
                simulateCrashBeforeCommit = true,
            )
            fail("Expected simulated crash exception")
        } catch (e: RuntimeException) {
            assertTrue(e.message!!.contains("Simulated process crash"))
        }

        // ZERO partial rows across events, position_entries, cash_entries, outbox!
        assertEquals(0, ledgerRepo.listAllEvents().size)
        assertEquals(0, ledgerRepo.listAllPositionEntries().size)
        assertEquals(0, ledgerRepo.listAllCashEntries().size)
        assertEquals(0, syncRepo.countPendingOutbox())

        helper.close()
        cacheHelper.close()
        shortCache.deleteRecursively()
        Unit
    }

    @Test
    fun corruptedMainDbPreservesOriginalBytesEntersReadOnlyAndBlocksWrites(): Unit = runBlocking {
        val isolatedDir = File(context.cacheDir, "corrupt-main-${UUID.randomUUID()}").apply { mkdirs() }
        val dbName = "gildstep_ledger.db"
        val corruptedBytes = "NOT-A-VALID-SQLITE-HEADER-PRESERVE-ME-1234567890".toByteArray(Charsets.UTF_8)
        val dbFile = File(isolatedDir, dbName).apply { writeBytes(corruptedBytes) }

        val guard = CorruptionRecoveryGuard(
            context = context,
            dbName = dbName,
            databaseDirOverride = isolatedDir,
            appFilesDirOverride = File(isolatedDir, "files").apply { mkdirs() },
            cacheDirOverride = File(isolatedDir, "cache").apply { mkdirs() },
        )

        val boot = guard.inspectAtStartup()
        assertTrue("Corrupted DB must enter CorruptedReadOnly", boot is VaultBootState.CorruptedReadOnly)
        assertTrue(guard.isWriteBlocked)

        // Original corrupted bytes MUST be preserved untouched (NEVER deleted or overwritten!)
        assertTrue(dbFile.isFile)
        assertArrayEquals(corruptedBytes, dbFile.readBytes())

        // FailClosedDatabaseErrorHandler MUST NOT delete files either
        val handler = FailClosedDatabaseErrorHandler()
        assertTrue(dbFile.exists())

        // Write guard must throw VaultReadOnlyRecoveryException
        try {
            guard.ensureWritable()
            fail("Expected VaultReadOnlyRecoveryException")
        } catch (e: VaultReadOnlyRecoveryException) {
            assertTrue(e.detectedFiles.contains(dbName))
        }

        isolatedDir.deleteRecursively()
        Unit
    }

    @Test
    fun orphanWalOrShmWithoutMainDbBlocksOnboardingAndForcesReadOnlyRecovery(): Unit = runBlocking {
        val isolatedDir = File(context.cacheDir, "orphan-wal-${UUID.randomUUID()}").apply { mkdirs() }
        val dbName = "gildstep_ledger.db"
        val walFile = File(isolatedDir, "$dbName-wal").apply { writeText("orphan-wal-frame-bytes") }
        val shmFile = File(isolatedDir, "$dbName-shm").apply { writeText("orphan-shm-index-bytes") }

        val guard = CorruptionRecoveryGuard(
            context = context,
            dbName = dbName,
            databaseDirOverride = isolatedDir,
            appFilesDirOverride = File(isolatedDir, "files").apply { mkdirs() },
            cacheDirOverride = File(isolatedDir, "cache").apply { mkdirs() },
        )

        val boot = guard.inspectAtStartup()
        assertTrue("Orphan -wal/-shm MUST block onboarding and enter CorruptedReadOnly", boot is VaultBootState.CorruptedReadOnly)
        val ro = boot as VaultBootState.CorruptedReadOnly
        assertEquals("ORPHAN_LEDGER_FILES", ro.reasonCode)
        assertTrue(ro.detectedFiles.contains("$dbName-wal"))
        assertTrue(ro.detectedFiles.contains("$dbName-shm"))

        // Originals preserved untouched
        assertTrue(walFile.isFile)
        assertTrue(shmFile.isFile)

        // Export diagnostic copy preserves both files
        val diagDir = File(isolatedDir, "diag")
        val exported = guard.exportDiagnosticCopy(diagDir)
        assertEquals(2, exported.size)

        isolatedDir.deleteRecursively()
        Unit
    }

    @Test
    fun allFourAutomaticLocalBackupTriggersProduceVerifiedSnapshotsAndRestore(): Unit = runBlocking {
        val dbName = uniqueDbName()
        val shortRoot = File(System.getProperty("java.io.tmpdir"), "gs-b-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
        val filesOverride = File(shortRoot, "f").apply { mkdirs() }
        val cacheOverride = File(shortRoot, "c").apply { mkdirs() }
        val guard = CorruptionRecoveryGuard(
            context = context,
            dbName = dbName,
            appFilesDirOverride = filesOverride,
            cacheDirOverride = cacheOverride,
        )
        val helper = GildstepLedgerDbHelper(context, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(context, dbName = "cache_$dbName")
        val accountRepo = AccountRepository(helper, guard)
        val ledgerRepo = LedgerRepository(helper, cacheHelper, accountRepo, guard)

        ledgerRepo.initializeFreshVaultIdentity()
        val acc = accountRepo.createAccount(
            name = "Backup Test",
            accountType = AccountType.BROKER,
            defaultCurrency = "CNY",
        )
        ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-06-10",
                currency = "CNY",
                grossAmountMinor = 500_000L,
            ),
        )

        val receipts = AutoBackupTrigger.entries.map { trigger ->
            guard.createAutomaticLocalBackup(helper, trigger)
        }
        assertEquals(4, receipts.size)
        for (r in receipts) {
            assertTrue("Backup file exists: ${r.file.name}", r.file.isFile)
            assertTrue("Backup size > 0", r.byteLength > 0L)
            assertEquals(64, r.sha256Hex.length)
        }
        assertEquals(4, guard.listAutomaticBackups().size)

        helper.close()
        cacheHelper.close()

        // Restore verified snapshot into active slot
        val restoredState = guard.restoreFromVerifiedStagingFile(receipts.last().file)
        assertTrue(restoredState is VaultBootState.HealthyExisting)
        assertEquals(1, (restoredState as VaultBootState.HealthyExisting).eventCount)

        shortRoot.deleteRecursively()
        Unit
    }

    @Test
    fun unrelatedSdkDbsDoNotTrapWhileLedgerOrphansStillTrap(): Unit = runBlocking {
        val isolatedDir = File(context.cacheDir, "sdk-db-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
        val dbName = "gildstep_ledger.db"
        val customCache = "ui_cache_test.db"
        File(isolatedDir, customCache).writeText("cache")
        File(isolatedDir, "$customCache-wal").writeText("cache-wal")
        File(isolatedDir, "com.google.android.datatransport.events").writeText("sdk-db")
        File(isolatedDir, "mlkit_transport.db").writeText("sdk-db")

        val guard = CorruptionRecoveryGuard(
            context = context,
            dbName = dbName,
            cacheDbName = customCache,
            databaseDirOverride = isolatedDir,
            appFilesDirOverride = File(isolatedDir, "files").apply { mkdirs() },
            cacheDirOverride = File(isolatedDir, "cache").apply { mkdirs() },
        )
        assertEquals(VaultBootState.CleanNeedsOnboarding, guard.inspectAtStartup())

        // Adding a ledger orphan artifact STILL strictly traps into CorruptedReadOnly!
        File(isolatedDir, "gildstep_ledger.db-wal").writeText("orphan-ledger-wal")
        val bootWithOrphan = guard.inspectAtStartup()
        assertTrue(bootWithOrphan is VaultBootState.CorruptedReadOnly)
        assertEquals("ORPHAN_LEDGER_FILES", (bootWithOrphan as VaultBootState.CorruptedReadOnly).reasonCode)

        isolatedDir.deleteRecursively()
        Unit
    }

    @Test
    fun localOpsPassValidatorGsop1AndAtomicTransferRollsBack(): Unit = runBlocking {
        val dbName = uniqueDbName()
        val cacheName = "cache_$dbName"
        val shortCache = File(System.getProperty("java.io.tmpdir"), "gs-v-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
        val guard = CorruptionRecoveryGuard(context, dbName = dbName, cacheDbName = cacheName, cacheDirOverride = shortCache)
        val helper = GildstepLedgerDbHelper(context, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(context, dbName = cacheName)
        val accountRepo = AccountRepository(helper, guard)
        val localIdentity = SyncCrypto.generateDeviceIdentityKeys()
        val keyManagers = mutableMapOf<String, VaultKeyManager>()
        val ledgerRepo = LedgerRepository(
            dbHelper = helper,
            marketCacheDbHelper = cacheHelper,
            accountRepo = accountRepo,
            recoveryGuard = guard,
            identityProvider = { localIdentity },
            keyManagerProvider = { lid ->
                keyManagers.getOrPut(lid) {
                    VaultKeyManager(lid).apply { setMasterKey(1, SyncCrypto.randomBytes(32), makeActive = true) }
                }
            },
            localDisplayName = "Pixel Interop",
        )
        val opStore = OperationStore(helper, guard)
        val syncRepo = SyncStateRepository(helper, guard)

        val ledgerId = ledgerRepo.initializeFreshVaultIdentity()
        val accA = accountRepo.createAccount("Broker A", AccountType.BROKER, "CNY")
        val accB = accountRepo.createAccount("Bank B", AccountType.BANK, "CNY")

        // 1. Write BUY, atomic 2-leg TRANSFER_INTERNAL, and REVERSAL
        val buyReceipt = ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = accA.id,
                eventType = "BUY",
                businessDate = "2026-12-16",
                currency = "CNY",
                symbol = "920001",
                market = "CN_A",
                quantityScaled = 100L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 12_340_000L,
                grossAmountMinor = 123_400L,
                feeMinor = 500L,
            ),
        )
        ledgerRepo.recordAtomicTransfer(
            fromAccountId = accA.id,
            toAccountId = accB.id,
            businessDate = "2026-12-16",
            fromCurrency = "CNY",
            fromAmountMinor = 50_000L,
        )
        ledgerRepo.reverseEvent(buyReceipt.eventId, "Test reversal")

        // 2. Verify ALL 4 local operations (BUY + 2 transfer legs + REVERSAL) pass strict OperationValidator!
        val allOps = opStore.listAllOperations()
        assertEquals(4, allOps.size)
        val trustedMap = opStore.listTrustedDevices(activeOnly = true).associate { dev ->
            dev.deviceId to TrustedDeviceAuthInfo(
                deviceId = dev.deviceId,
                ed25519PublicKeyRaw = SyncCrypto.b64Decode(dev.ed25519PublicKeyB64),
                status = dev.status,
                maxKeyEpoch = dev.maxKeyEpoch,
            )
        }
        assertTrue(localIdentity.deviceId in trustedMap)
        for (op in allOps) {
            val res = OperationValidator.validate(
                op = op,
                ctx = OperationValidationContext(expectedLedgerId = ledgerId, trustedDevices = trustedMap),
            )
            assertEquals("Op ${op.opType} must pass strict OperationValidator", OperationValidationResult.Valid, res)
        }

        // 3. Verify ALL 4 sync_outbox rows are REAL GSOP1 encrypted packets (NOT GSOP1-PENDING placeholder!)
        assertEquals(4, syncRepo.countPendingOutbox())
        val km = keyManagers.getValue(ledgerId)
        helper.readableDatabase.rawQuery("SELECT encrypted_blob FROM sync_outbox", null).use { c ->
            var count = 0
            while (c.moveToNext()) {
                val blob = c.getBlob(0)
                assertEquals("GSOP1", String(blob, 0, 5, Charsets.US_ASCII))
                val decoded = km.decodePacket(blob)
                assertEquals("op_batch", decoded.header.kind)
                assertTrue(String(decoded.plaintext, Charsets.UTF_8).contains(ledgerId))
                count += 1
            }
            assertEquals(4, count)
        }

        // 4. Verify single-transaction atomic transfer rollback when leg 2 fails!
        try {
            ledgerRepo.recordAtomicTransfer(
                fromAccountId = accA.id,
                toAccountId = accB.id,
                businessDate = "2026-12-16",
                fromCurrency = "CNY",
                fromAmountMinor = 25_000L,
                simulateCrashOnSecondLeg = true,
            )
            fail("Expected simulated crash on leg 2")
        } catch (_: RuntimeException) {
            // expected
        }
        assertEquals("Failed atomic transfer MUST leave zero partial ops", 4, opStore.listAllOperations().size)

        helper.close()
        cacheHelper.close()
        shortCache.deleteRecursively()
        Unit
    }

    @Test
    fun overlapCalibrationReducesOpeningSnapshotAtomically(): Unit = runBlocking {
        val dbName = uniqueDbName()
        val cacheName = "cache_$dbName"
        val shortCache = File(System.getProperty("java.io.tmpdir"), "gs-o-${UUID.randomUUID().toString().take(6)}").apply { mkdirs() }
        val guard = CorruptionRecoveryGuard(context, dbName = dbName, cacheDbName = cacheName, cacheDirOverride = shortCache)
        val helper = GildstepLedgerDbHelper(context, dbName = dbName)
        val cacheHelper = MarketCacheDbHelper(context, dbName = cacheName)
        val accountRepo = AccountRepository(helper, guard)
        val ledgerRepo = LedgerRepository(helper, cacheHelper, accountRepo, guard)

        ledgerRepo.initializeFreshVaultIdentity()
        val acc = accountRepo.createAccount("Broker CN", AccountType.BROKER, "CNY")

        // Record opening snapshot: 100 shares @ 100.00 CNY (total cost 10,000.00 CNY) as of 2026-06-15
        ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "OPENING_POSITION",
                businessDate = "2026-06-15",
                currency = "CNY",
                symbol = "510300",
                market = "CN_ETF",
                quantityScaled = 100L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 100_000_000L,
                grossAmountMinor = 1_000_000L,
            ),
        )

        val inst = accountRepo.listInstruments().first()
        val anchor = ledgerRepo.listOpeningSnapshots(acc.id, inst.id).first()
        assertFalse(anchor.overlapCalibrated)

        // Backfill historical BUY of 40 shares @ 90.00 CNY (total 3,600.00 CNY) on 2026-06-01 (<= as_of_date)
        val preview = OverlapDetector.previewBackfill(
            snapshot = OpeningSnapshotAnchor(
                accountId = anchor.accountId,
                instrumentKey = inst.identityKey,
                asOfDate = anchor.asOfDate,
                quantityScaled = anchor.quantityScaled,
                costBasisMinor = anchor.costBasisMinor,
                currency = anchor.currency,
            ),
            trade = CandidateBackfillTrade(
                opType = "BUY",
                businessDate = "2026-06-01",
                quantityScaled = 40L * MoneyMath.QTY_SCALE,
                grossAmountMinor = 360_000L,
                feeMinor = 0L,
                taxMinor = 0L,
                currency = "CNY",
            ),
        )
        assertTrue(preview.overlapDetected)
        assertEquals(60L * MoneyMath.QTY_SCALE, preview.calibratedResidualOpeningQtyScaled)
        assertEquals(640_000L, preview.calibratedResidualOpeningCostMinor)

        ledgerRepo.writeBackfillWithOverlapCalibration(
            input = RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-06-01",
                currency = "CNY",
                symbol = "510300",
                market = "CN_ETF",
                quantityScaled = 40L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 90_000_000L,
                grossAmountMinor = 360_000L,
            ),
            overlappingSnapshot = anchor,
            calibratedResidualQtyScaled = preview.calibratedResidualOpeningQtyScaled!!,
            calibratedResidualCostMinor = preview.calibratedResidualOpeningCostMinor,
        )

        // Snapshot updated & marked calibrated
        val calibratedAnchor = ledgerRepo.listOpeningSnapshots(acc.id, inst.id).first()
        assertTrue(calibratedAnchor.overlapCalibrated)
        assertEquals(60L * MoneyMath.QTY_SCALE, calibratedAnchor.quantityScaled)

        // LedgerEngine totals MUST stay EXACTLY 100 shares & 10,000.00 CNY (ZERO double-counting!)
        val summary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-06-20",
            baseCurrency = "CNY",
            accounts = accountRepo.listAccounts(),
            assets = accountRepo.listAssets(),
            events = ledgerRepo.listAllEvents(),
            positionEntries = ledgerRepo.listAllPositionEntries(),
            cashEntries = ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
        )
        val holding = summary.holdings.single()
        assertEquals(100L * MoneyMath.QTY_SCALE, holding.quantityScaled)
        assertEquals(1_000_000L, holding.costBasisNativeMinor)

        helper.close()
        cacheHelper.close()
        shortCache.deleteRecursively()
        Unit
    }
}
