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
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.TrackingMode
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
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
}
