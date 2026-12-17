package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.sync.conflicts.ConflictResolutionChoice
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AndroidSlimmingAndFailClosedGuardsTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    private val testCipher = InMemorySecretCipher()

    private fun newContainer(prefix: String): GildstepAppContainer {
        val suffix = UUID.randomUUID().toString().take(8)
        return GildstepAppContainer(
            appContext = context,
            dbName = "${prefix}_$suffix.db",
            cacheDbName = "${prefix}_c_$suffix.db",
            secretCipher = testCipher,
        )
    }

    @Test
    fun importOcrTargetAccountFailClosedRejectsInvalidOrArchivedSelection(): Unit = runBlocking {
        val container = newContainer("imp_fc")
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val importVm = ImportOcrViewModel(container)

        // When zero accounts exist and targetAccountId is blank -> auto-creates default broker account
        val autoCreatedId = importVm.ensureTargetAccountExists("")
        assertTrue(autoCreatedId.isNotBlank())

        // Create second active account and archive the first
        val activeB = container.accountRepo.createAccount(
            name = "Active Broker B",
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
        )
        container.ledgerDbHelper.writableDatabase.execSQL(
            "UPDATE accounts SET archived = 1 WHERE id = ?",
            arrayOf(autoCreatedId),
        )

        // Explicitly selected archived account MUST fail-closed (NEVER silently fall back to activeB!)
        try {
            importVm.ensureTargetAccountExists(autoCreatedId)
            fail("Expected fail-closed rejection for explicitly selected archived account")
        } catch (e: IllegalStateException) {
            assertTrue(e.message.orEmpty().isNotBlank())
        }

        // Explicitly selected non-existent account MUST fail-closed
        try {
            importVm.ensureTargetAccountExists("missing-account-id")
            fail("Expected fail-closed rejection for non-existent targetAccountId")
        } catch (e: IllegalStateException) {
            assertTrue(e.message.orEmpty().isNotBlank())
        }

        // Explicitly selected valid active account succeeds
        assertEquals(activeB.id, importVm.ensureTargetAccountExists(activeB.id))

        // Blank targetAccountId still auto-selects an existing active account
        assertEquals(activeB.id, importVm.ensureTargetAccountExists(""))
    }

    @Test
    fun syncConflictResolutionFailClosedRejectsUnknownAndNonSingleWinnerBrokerChoices(): Unit = runBlocking {
        val container = newContainer("cfl_fc")
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        val identity = container.getOrCreateLocalDeviceIdentity()
        val keyManager = container.getOrInitializeVaultKeyManager(ledgerId)
        val now = Instant.now().toString()

        val brokerConflict = SyncConflictRecord(
            conflictId = "cfl-broker-1",
            conflictKind = "broker_order_mismatch",
            bucketType = "entity",
            bucketKey = "ibkr|U1|ORD-1",
            entityType = "ledger_event",
            entityId = "evt-1",
            conflictingOpIdsJson = """["op-a","op-b"]""",
            detailsJson = """{"reason":"mismatch"}""",
            status = "open",
            detectedAt = now,
        )
        val editConflict = SyncConflictRecord(
            conflictId = "cfl-edit-1",
            conflictKind = "concurrent_economic_edit",
            bucketType = "entity",
            bucketKey = "evt-2",
            entityType = "ledger_event",
            entityId = "evt-2",
            conflictingOpIdsJson = """["op-c","op-d"]""",
            detailsJson = """{"reason":"edit"}""",
            status = "open",
            detectedAt = now,
        )
        container.syncStateRepo.upsertConflict(brokerConflict)
        container.syncStateRepo.upsertConflict(editConflict)
        assertEquals(2, container.syncStateRepo.countOpenConflicts())

        // 1. ConflictResolver rejects non-single-winner RECONCILE_SNAPSHOT on broker conflicts
        val resolver = container.createConflictResolver(ledgerId)
        try {
            resolver.resolveOneClick(
                conflict = brokerConflict,
                choice = ConflictResolutionChoice.RECONCILE_SNAPSHOT,
                ledgerId = ledgerId,
                keyEpoch = keyManager.activeKeyEpoch,
                localIdentity = identity,
            )
            fail("Expected BROKER_CONFLICT_SINGLE_WINNER_REQUIRED for RECONCILE_SNAPSHOT on broker conflict")
        } catch (e: IllegalStateException) {
            assertEquals("BROKER_CONFLICT_SINGLE_WINNER_REQUIRED", e.message)
        }

        // 2. SyncStateRepository rejects non-single-winner and unknown choices on broker conflicts
        try {
            container.syncStateRepo.resolveConflict(
                conflictId = brokerConflict.conflictId,
                decisionJson = """{"choice":"RECONCILE_SNAPSHOT"}""",
                resolutionOpId = "op-bad-1",
            )
            fail("Expected BROKER_CONFLICT_SINGLE_WINNER_REQUIRED in SyncStateRepository")
        } catch (e: IllegalArgumentException) {
            assertEquals("BROKER_CONFLICT_SINGLE_WINNER_REQUIRED", e.message)
        }
        try {
            container.syncStateRepo.resolveConflict(
                conflictId = brokerConflict.conflictId,
                decisionJson = """{"choice":"BOGUS"}""",
                resolutionOpId = "op-bad-2",
            )
            fail("Expected BROKER_CONFLICT_SINGLE_WINNER_REQUIRED for bogus choice on broker conflict")
        } catch (e: IllegalArgumentException) {
            assertEquals("BROKER_CONFLICT_SINGLE_WINNER_REQUIRED", e.message)
        }

        // 3. SyncStateRepository rejects unknown choice strings on non-broker conflicts
        try {
            container.syncStateRepo.resolveConflict(
                conflictId = editConflict.conflictId,
                decisionJson = """{"choice":"NOT_A_REAL_CHOICE"}""",
                resolutionOpId = "op-bad-3",
            )
            fail("Expected INVALID_CONFLICT_CHOICE in SyncStateRepository")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message.orEmpty().startsWith("INVALID_CONFLICT_CHOICE"))
        }

        // 4. SyncViewModel NEVER silently falls back to KEEP_LOCAL on unknown choice string
        val syncVm = SyncViewModel(container)
        repeat(40) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            if (syncVm.uiState.value.openConflicts.size == 2) return@repeat
            delay(15)
        }
        assertEquals(2, syncVm.uiState.value.openConflicts.size)

        syncVm.resolveConflictOneClick(editConflict.conflictId, "INVALID_GARBAGE_CHOICE")
        repeat(40) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            if (syncVm.uiState.value.statusNotice == "CONFLICT_RESOLVE_FAILED") return@repeat
            delay(15)
        }
        assertEquals("CONFLICT_RESOLVE_FAILED", syncVm.uiState.value.statusNotice)
        assertEquals("Both conflicts MUST remain open after rejected invalid choices", 2, container.syncStateRepo.countOpenConflicts())
    }

    @Test
    fun lightweightSqlCountsNarrowPreferencesLoadAndSharedMarketDataClient(): Unit = runBlocking {
        val container = newContainer("slim_opt")
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        // Narrow local_preferences load preserves user_preferences & onboarding_completed while ignoring extra keys
        container.preferencesRepo.setKeyValue("custom_extra_blob", """{"huge":true}""")
        container.preferencesRepo.update { it.copy(baseCurrency = "USD", onboardingCompleted = true) }
        val reloaded = container.preferencesRepo.load()
        assertEquals("USD", reloaded.baseCurrency)
        assertTrue(reloaded.onboardingCompleted)

        // Lightweight SQL account & non-cash asset counts match exact domain list filter semantics
        val acctActive = container.accountRepo.createAccount("Main", AccountType.BROKER, "USD")
        val acctArchived = container.accountRepo.createAccount("Old", AccountType.BROKER, "USD")
        val db = container.ledgerDbHelper.writableDatabase
        db.execSQL("UPDATE accounts SET archived = 1 WHERE id = ?", arrayOf(acctArchived.id))

        val now = Instant.now().toString()
        val aaplInst = container.accountRepo.upsertInstrumentInTx(
            db = db,
            resolved = InstrumentIdentityResolver.resolve(symbol = "AAPL", market = "US", assetType = "stock", currencyOverride = "USD"),
            name = "Apple Inc.",
            assetClass = "equity_us",
            now = now,
        )
        val cashInst = container.accountRepo.upsertInstrumentInTx(
            db = db,
            resolved = InstrumentIdentityResolver.resolve(symbol = "USD_CASH", market = "CASH_FI", assetType = "cash", currencyOverride = "USD"),
            name = "USD Cash",
            assetClass = "cash",
            now = now,
        )
        container.accountRepo.upsertAssetInTx(db, aaplInst, acctActive, "Apple Inc.", "equity_us", true, null, now)
        container.accountRepo.upsertAssetInTx(db, cashInst, acctActive, "USD Cash", "cash", true, null, now)

        assertEquals(container.accountRepo.listAccounts(includeArchived = false).size, container.accountRepo.countActiveAccounts())
        assertEquals(1, container.accountRepo.countActiveAccounts())
        assertEquals(
            container.accountRepo.listAssets().count { !it.archived && it.assetClass != "cash" },
            container.accountRepo.countActiveNonCashAssets(),
        )
        assertEquals(1, container.accountRepo.countActiveNonCashAssets())

        // Shared MARKET_DATA_POLICY OkHttpClient across all 6 public quote providers (6 -> 1)
        val quoteSvc = MarketQuoteService(marketCacheDbHelper = null)
        fun providerClient(fieldName: String): Any {
            val provField = MarketQuoteService::class.java.getDeclaredField(fieldName).apply { isAccessible = true }
            val prov = provField.get(quoteSvc)!!
            val clientField = prov.javaClass.getDeclaredField("client").apply { isAccessible = true }
            return clientField.get(prov)!!
        }
        val expectedClient = providerClient("eastMoneyProvider")
        for (f in listOf("tencentProvider", "yahooProvider", "cnFundNavProvider", "cryptoProvider", "fxProvider")) {
            assertSame("Provider $f must share single MARKET_DATA_POLICY OkHttpClient", expectedClient, providerClient(f))
        }
    }
}
