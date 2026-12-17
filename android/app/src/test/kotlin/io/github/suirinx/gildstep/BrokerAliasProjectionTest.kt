package io.github.suirinx.gildstep

import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.sync.conflicts.ConflictResolutionChoice
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BrokerAliasProjectionTest : BrokerAliasFixture() {
    private val mapping = LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_TEST", "Broker", "USD")
    private val peers = mutableListOf<GildstepAppContainer>()

    @After
    fun closePeers() {
        peers.forEach { it.close() }
    }

    private suspend fun peer(): GildstepAppContainer {
        val name = UUID.randomUUID().toString()
        val app = GildstepAppContainer(
            appContext = ApplicationProvider.getApplicationContext(),
            dbName = "$name.db", cacheDbName = "$name-cache.db", secretCipher = InMemorySecretCipher(),
        )
        peers += app
        app.preferencesRepo.load()
        app.trust(a, b)
        return app
    }

    private fun GildstepAppContainer.trust(vararg actors: DeviceIdentityKeys) {
        for (actor in actors) {
            operationStore.registerTrustedDevice(
                TrustedDeviceRecord(
                    deviceId = actor.deviceId, ledgerId = ledger, displayName = "Peer", platform = if (actor == a) "android" else "windows",
                    ed25519PublicKeyB64 = SyncCrypto.b64Encode(actor.ed25519PublicKeyRaw),
                    x25519PublicKeyB64 = SyncCrypto.b64Encode(actor.x25519PublicKeyRaw),
                    currentActorEpoch = 1, minKeyEpoch = 1, maxKeyEpoch = 1, status = "active", pairedAt = "2026-03-01T00:00:00Z",
                ),
            )
        }
    }

    private fun buy(vararg aliases: String) = RecordEconomicEventInput(
        accountId = "", eventType = "BUY", businessDate = "2026-03-10", currency = "USD",
        symbol = "AAPL", market = "US", quantityScaled = 1_000_000_000L, unitPriceScaled = 100_000_000L,
        grossAmountMinor = 100_000L, source = "sync", institutionCode = "ibkr", externalAccountRef = "U_TEST",
        brokerOrderId = aliases.first().substringAfter(':'), namespacedBrokerOrderIds = aliases.toList(),
    )

    private suspend fun GildstepAppContainer.book(vararg rows: RecordEconomicEventInput) =
        ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(rows.map { mapping to it })

    private val GildstepAppContainer.db get() = ledgerDbHelper.writableDatabase
    private fun SQLiteDatabase.number(sql: String, vararg args: String): Long = rawQuery(sql, args).use {
        assertTrue(it.moveToFirst())
        it.getLong(0)
    }

    private fun assertBalances(db: SQLiteDatabase, shares: Long = 10L, cash: Long = -100_000L) {
        assertEquals(shares * 100_000_000L, db.number(
            "SELECT SUM(quantity_delta_scaled) FROM position_entries p JOIN ledger_events e ON e.id = p.event_id WHERE e.materialized_status = 'active'",
        ))
        assertEquals(shares * 10_000L, db.number(
            "SELECT SUM(gross_amount_minor) FROM position_entries p JOIN ledger_events e ON e.id = p.event_id WHERE e.materialized_status = 'active'",
        ))
        assertEquals(cash, db.number(
            "SELECT SUM(amount_delta_minor) FROM cash_entries c JOIN ledger_events e ON e.id = c.event_id WHERE e.materialized_status = 'active'",
        ))
        db.rawQuery("PRAGMA foreign_key_check", null).use { assertEquals(0, it.count) }
    }

    @Test
    fun lateAliasEditConsolidatesTwoProjectedCopiesAndRetainsEveryAlias(): Unit = runBlocking {
        val trade = operation(a, "BUY", "trade", payload("trade:TRD-9"))
        val execution = operation(b, "BUY", "execution", payload("exec:EX-9", "tx:T9", scaled = true))
        val edit = operation(a, "EDIT_NON_ECONOMIC", "trade", buildJsonObject {
            put("institutionCode", "ibkr")
            put("externalAccountRef", "U_TEST")
            put("brokerAliases", JsonArray(listOf(JsonPrimitive("exec:EX-9"))))
        }, trade)
        for ((index, app) in listOf(peer(), peer()).withIndex()) {
            val engine = app.createMergeEngine(ledger)
            if (index == 0) {
                engine.ingestOperations(listOf(trade, edit), "local")
            } else {
                engine.ingestOperations(listOf(execution), "local")
                engine.ingestOperations(listOf(trade), "lan")
                assertBalances(app.db, shares = 20, cash = -200_000)
            }
            val all = listOf(execution, edit, trade)
            val outcome = engine.ingestOperations(if (index == 0) all else all.reversed(), "lan")
            assertTrue(outcome.rejectedOperationIds.isEmpty())
            assertTrue(outcome.evaluation.conflicts.isEmpty())
            assertEquals(1, outcome.duplicateAckOperationIds.size)
            assertEquals(100_000L, outcome.evaluation.positionsByBucket.values.single().costBasisMinor)
            engine.ingestOperations(all, "lan")
            assertEquals(1L, app.db.number("SELECT COUNT(*) FROM ledger_events WHERE event_type = 'BUY'"))
            assertEquals(1L, app.db.number("SELECT COUNT(*) FROM position_entries"))
            assertEquals(1L, app.db.number("SELECT COUNT(*) FROM cash_entries"))
            assertEquals(3, app.book(buy("trade:TRD-9"), buy("exec:EX-9"), buy("tx:T9")).skippedActiveCount)
            assertBalances(app.db)
        }
    }

    @Test
    fun keepLocalReactivatesTheQuarantinedExecutionOnBothPeers(): Unit = runBlocking {
        resolveBrokerMismatch(ConflictResolutionChoice.KEEP_LOCAL)
    }

    @Test
    fun keepRemoteReplacesTheQuarantinedExecutionOnBothPeers(): Unit = runBlocking {
        resolveBrokerMismatch(ConflictResolutionChoice.KEEP_REMOTE)
    }

    private suspend fun resolveBrokerMismatch(choice: ConflictResolutionChoice) {
        val first = peer()
        val second = peer()
        val actor = first.getOrCreateLocalDeviceIdentity()
        first.trust(actor)
        second.trust(actor)
        val local = operation(actor, "BUY", "local", payload("trade:L", "exec:E"))
        val remote = operation(b, "BUY", "remote", buildJsonObject {
            for ((key, value) in payload("exec:E", "tx:R")) put(key, value)
            put("fee", "1.00")
        })
        val (winner, fee) = if (choice == ConflictResolutionChoice.KEEP_LOCAL) local to 0L else remote to 100L
        for ((app, own, other) in listOf(Triple(first, local, remote), Triple(second, remote, local))) {
            val engine = app.createMergeEngine(ledger)
            engine.ingestOperations(listOf(own), "local")
            assertBalances(app.db, cash = if (own == local) -100_000L else -100_100L)
            val result = engine.ingestOperations(listOf(other), "lan")
            assertEquals("broker_order_mismatch", result.evaluation.conflicts.single().conflictKind)
            assertEquals(1L, app.db.number("SELECT COUNT(*) FROM ledger_events WHERE materialized_status = 'quarantined'"))
            app.ledgerDbHelper.close()
            val peerOnly = if (own == local) buy("tx:R").copy(feeMinor = 100L) else buy("trade:L")
            val blocked = app.book(peerOnly)
            assertTrue(blocked.committed.isEmpty())
            assertEquals(1, blocked.reconcileConflictCount)
            assertEquals(1, app.syncStateRepo.listOpenConflicts().size)
            assertBalances(app.db, shares = 0, cash = 0)
        }
        val conflict = first.syncStateRepo.listOpenConflicts().single()
        val receipt = first.createConflictResolver(ledger).resolveOneClick(conflict, choice, ledger, 1, actor)
        val decision = first.operationStore.listAllOperations().single { "winningOpIds" in it.payload }
        assertEquals(JsonArray(listOf(JsonPrimitive(winner.operationId))), decision.payload["winningOpIds"])
        assertTrue(receipt.resolutionOperation.operationId in first.operationStore.listQueuedOutboxOperationIds())
        assertTrue(decision.operationId in first.operationStore.listQueuedOutboxOperationIds())

        suspend fun assertWinner(app: GildstepAppContainer) {
            assertTrue(app.syncStateRepo.listOpenConflicts().isEmpty())
            assertEquals(0L, app.db.number("SELECT COUNT(*) FROM ledger_operations WHERE apply_status != 'applied'"))
            assertEquals(0L, app.db.number("SELECT COUNT(*) FROM sync_cursors WHERE pending_count != 0 OR applied_seq != validated_seq"))
            assertEquals(1L, app.db.number("SELECT COUNT(*) FROM ledger_events WHERE event_type = 'BUY'"))
            assertEquals(3L, app.db.number(
                "SELECT COUNT(*) FROM broker_id_aliases a JOIN ledger_events e ON e.id = a.event_id " +
                    "WHERE e.materialized_status = 'active' AND e.source_operation_id = ?", winner.operationId,
            ))
            assertBalances(app.db, cash = -100_000L - fee)
        }
        assertWinner(first)
        first.ledgerDbHelper.close()
        assertWinner(first)
        repeat(2) {
            for ((sender, receiver) in listOf(first to second, second to first)) {
                val received = receiver.createMergeEngine(ledger)
                    .ingestOperations(sender.operationStore.listAllOperations().reversed(), "lan")
                assertTrue(received.rejectedOperationIds.isEmpty())
                assertTrue(received.evaluation.conflicts.isEmpty())
                assertEquals(100_000L + fee, received.evaluation.positionsByBucket.values.single().costBasisMinor)
                assertWinner(receiver)
                receiver.ledgerDbHelper.close()
                assertWinner(receiver)
            }
        }
        for (app in listOf(first, second)) {
            val rows = listOf("trade:L", "exec:E", "tx:R").map { buy(it).copy(feeMinor = fee) }
            assertEquals(3, app.book(*rows.toTypedArray()).skippedActiveCount)
            assertBalances(app.db, cash = -100_000L - fee)
        }
    }

    @Test
    fun otherBrokerChoicesStillUseTheOriginalResolutionPath(): Unit = runBlocking {
        for (choice in listOf(ConflictResolutionChoice.KEEP_BOTH, ConflictResolutionChoice.RECONCILE_SNAPSHOT)) {
            val app = peer()
            val left = operation(a, "BUY", "left", payload("trade:L"))
            val right = operation(b, "BUY", "right", buildJsonObject {
                for ((key, value) in payload("trade:L", "exec:E")) put(key, value)
                put("fee", "1.00")
            })
            val conflict = app.createMergeEngine(ledger).ingestOperations(listOf(left, right), "lan").evaluation.conflicts.single()
            val receipt = app.createConflictResolver(ledger).resolveOneClick(conflict, choice, ledger, 1, a)
            assertTrue(app.syncStateRepo.listOpenConflicts().isEmpty())
            val stored = app.operationStore.listAllOperations().single { it.opType == "CONFLICT_RESOLVE" }
            assertEquals(receipt.resolutionOperation.operationHash, stored.operationHash)
        }
    }

    @Test
    fun failedReactivationRollsBackDecisionOutboxAndProjectionTogether(): Unit = runBlocking {
        val app = peer()
        val actor = app.getOrCreateLocalDeviceIdentity()
        app.trust(actor)
        val own = operation(actor, "BUY", "mine", payload("trade:L"))
        val other = operation(b, "BUY", "theirs", buildJsonObject {
            for ((key, value) in payload("trade:L", "exec:E")) put(key, value)
            put("fee", "1.00")
        })
        val engine = app.createMergeEngine(ledger)
        engine.ingestOperations(listOf(own), "local")
        engine.ingestOperations(listOf(other), "lan")
        val conflict = app.syncStateRepo.listOpenConflicts().single()
        app.db.execSQL(
            "CREATE TEMP TRIGGER fail_activation BEFORE UPDATE OF materialized_status ON ledger_events " +
                "WHEN NEW.materialized_status = 'active' BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
        )
        suspend fun resolve() = app.createConflictResolver(ledger).resolveOneClick(
            conflict, ConflictResolutionChoice.KEEP_LOCAL, ledger, 1, actor,
        )
        assertTrue(runCatching { resolve() }.isFailure)
        app.ledgerDbHelper.close()
        assertEquals(conflict, app.syncStateRepo.listOpenConflicts().single())
        assertEquals(2, app.operationStore.listAllOperations().size)
        assertTrue(app.operationStore.listQueuedOutboxOperationIds().isEmpty())
        assertBalances(app.db, shares = 0, cash = 0)
        resolve()
        assertTrue(app.syncStateRepo.listOpenConflicts().isEmpty())
        assertBalances(app.db)
    }

    @Test
    fun legacyClosedConflictRecoversOnFirstLedgerReadWithoutSync(): Unit = runBlocking {
        val app = peer()
        val engine = app.createMergeEngine(ledger)
        val local = operation(a, "BUY", "local", payload("trade:L"))
        val remote = operation(b, "BUY", "other", buildJsonObject {
            for ((key, value) in payload("trade:L", "exec:E")) put(key, value)
            put("fee", "1.00")
        })
        engine.ingestOperations(listOf(local), "local")
        val conflict = engine.ingestOperations(listOf(remote), "lan").evaluation.conflicts.single()
        val intent = operation(a, "CONFLICT_RESOLVE", conflict.conflictId, buildJsonObject {
            put("conflictId", conflict.conflictId)
            put("choice", "KEEP_LOCAL")
        }, local, mapOf("${b.deviceId}:1" to 1L))
        assertTrue(app.operationStore.insertOperationIfAbsent(intent))
        app.operationStore.updateOperationApplyStatus(intent.operationId, "applied")
        app.db.execSQL("UPDATE sync_conflicts SET status = 'resolved', resolution_op_id = ?", arrayOf(intent.operationId))
        assertBalances(app.db, shares = 0, cash = 0)
        app.ledgerDbHelper.close()
        assertEquals("active", app.ledgerRepo.listAllEvents().single().materializedStatus)
        assertBalances(app.db)
        assertEquals(1, app.book(buy("exec:E")).skippedActiveCount)
    }

    @Test
    fun lateCompatibleCopyCannotRestoreTheLoserAndContradictoryChoicesReopenReview(): Unit = runBlocking {
        val app = peer()
        val engine = app.createMergeEngine(ledger)
        val local = operation(a, "BUY", "local", payload("trade:L"))
        val remote = operation(b, "BUY", "remote", buildJsonObject {
            for ((key, value) in payload("trade:L", "exec:E")) put(key, value)
            put("fee", "1.00")
        })
        val late = operation(b, "BUY", "late", payload("exec:E"), remote)
        fun selection(winner: String, loser: String) = buildJsonObject {
            put("conflictId", "decision")
            put("choice", "KEEP_LOCAL")
            put("winningOpIds", JsonArray(listOf(JsonPrimitive(winner))))
            put("conflictingOpIds", JsonArray(listOf(JsonPrimitive(winner), JsonPrimitive(loser))))
            put("suppressedOpId", loser)
        }
        val chooseLocal = operation(a, "CONFLICT_RESOLVE", "decision", selection(local.operationId, remote.operationId),
            local, mapOf("${b.deviceId}:1" to 1L))
        val chooseRemote = operation(b, "CONFLICT_RESOLVE", "decision", selection(remote.operationId, local.operationId),
            late, mapOf("${a.deviceId}:1" to 1L))
        engine.ingestOperations(listOf(remote), "local")
        assertBalances(app.db, cash = -100_100L)
        engine.ingestOperations(listOf(late, chooseLocal, local), "lan")
        assertBalances(app.db)
        assertEquals(1L, app.db.number("SELECT COUNT(*) FROM ledger_events WHERE event_type = 'BUY'"))
        assertTrue(app.syncStateRepo.listOpenConflicts().isEmpty())
        repeat(2) {
            engine.ingestOperations(listOf(chooseRemote), "lan")
            app.ledgerDbHelper.close()
            assertBalances(app.db, shares = 0, cash = 0)
            assertEquals("broker_order_mismatch", app.syncStateRepo.listOpenConflicts().single().conflictKind)
        }
    }

    @Test
    fun explicitWinnerFromAnotherBucketFormatAppliesOnlyToItsExactMembers(): Unit = runBlocking {
        val app = peer()
        val mine = operation(a, "BUY", "mine", payload("trade:L"))
        val theirs = operation(b, "BUY", "theirs", buildJsonObject {
            for ((key, value) in payload("trade:L", "exec:E")) put(key, value)
            put("fee", "1.00")
        })
        val decision = operation(b, "CONFLICT_RESOLVE", "alternate-bucket", buildJsonObject {
            put("conflictId", "alternate-bucket")
            put("action", "keep_local")
            put("conflictingOpIds", JsonArray(listOf(JsonPrimitive(theirs.operationId), JsonPrimitive(mine.operationId))))
            put("winningOpIds", JsonArray(listOf(JsonPrimitive(theirs.operationId))))
        }, theirs, mapOf("${a.deviceId}:1" to 1L))
        val engine = app.createMergeEngine(ledger)
        engine.ingestOperations(listOf(mine), "local")
        engine.ingestOperations(listOf(theirs), "lan")
        assertEquals("broker_order_mismatch", app.syncStateRepo.listOpenConflicts().single().conflictKind)
        repeat(2) {
            assertTrue(engine.ingestOperations(listOf(decision), "lan").rejectedOperationIds.isEmpty())
            assertTrue(app.syncStateRepo.listOpenConflicts().isEmpty())
            app.ledgerDbHelper.close()
            assertBalances(app.db, cash = -100_100L)
        }
    }

    @Test
    fun transitiveLinksRequireCanonicalDecimalEqualityAcrossTheWholeComponent(): Unit = runBlocking {
        val app = peer()
        val engine = app.createMergeEngine(ledger)
        fun charged(alias: String, fee: String, tax: String) = buildJsonObject {
            for ((key, value) in payload(alias)) put(key, value)
            put("fee", fee)
            put("tax", tax)
        }
        val left = operation(a, "BUY", "left", charged("trade:L", "1", "0.5"))
        val right = operation(b, "BUY", "right", charged("tx:R", "1.00", "0.50"))
        val bridge = operation(a, "BUY", "bridge", buildJsonObject {
            for ((key, value) in payload("trade:L", "exec:M", "tx:R", scaled = true)) put(key, value)
            put("fee", "1.0")
            put("tax", "0.500")
        }, left)
        val accepted = engine.ingestOperations(listOf(left, right, bridge), "lan")
        assertTrue(accepted.rejectedOperationIds.isEmpty())
        assertEquals(2, accepted.duplicateAckOperationIds.size)
        assertBalances(app.db, cash = -100_150)
        val correction = operation(b, "BUY", "corrected", charged("exec:M", "2.00", "0.50"), right)
        val result = engine.ingestOperations(listOf(correction), "lan").evaluation
        assertEquals("broker_order_mismatch", result.conflicts.single().conflictKind)
        assertEquals(4, result.quarantinedOperationIds.size)
        assertEquals(0L, app.db.number("SELECT COUNT(*) FROM ledger_events WHERE materialized_status = 'active'"))
    }

    @Test
    fun concurrentDuplicateIsReversedButObservedReplacementOwnsAllAliases(): Unit = runBlocking {
        val first = operation(a, "BUY", "first", payload("exec:EX-1", "trade:TRD-1"))
        val duplicate = operation(b, "BUY", "copy", payload("exec:EX-1"))
        val reversal = operation(a, "REVERSAL", "cancel", buildJsonObject { put("reversesEventId", "first") }, first)
        val replacement = operation(a, "BUY", "new", payload("exec:EX-1"), reversal)
        val observed = operation(b, "BUY", "observed", payload("trade:TRD-1"), duplicate, mapOf("${a.deviceId}:1" to 2L))
        for ((index, app) in listOf(peer(), peer()).withIndex()) {
            val engine = app.createMergeEngine(ledger)
            engine.ingestOperations(if (index == 0) listOf(first) else listOf(duplicate), "local")
            val all = listOf(observed, first, duplicate, reversal, replacement)
            val outcome = engine.ingestOperations(if (index == 0) all else all.reversed(), "lan")
            assertTrue(outcome.rejectedOperationIds.isEmpty())
            assertTrue(outcome.evaluation.conflicts.isEmpty())
            assertEquals(2, outcome.duplicateAckOperationIds.size)
            assertEquals(1_000_000_000L, outcome.evaluation.positionsByBucket.values.single().quantityScaled)
            engine.ingestOperations(all, "lan")
            assertEquals(1L, app.db.number("SELECT COUNT(*) FROM ledger_events WHERE materialized_status = 'reversed'"))
            assertEquals(2, app.book(buy("trade:TRD-1"), buy("exec:EX-1")).skippedActiveCount)
            assertBalances(app.db)
        }
    }

    @Test
    fun sameBareIdAcrossNamespacesAndTypedFeesSurviveBothProjectionOrders(): Unit = runBlocking {
        val trade = operation(a, "BUY", "trade", payload("trade:9991"))
        val deposit = operation(b, "DEPOSIT", "deposit", payload("tx:9991", kind = "DEPOSIT"))
        val other = operation(a, "BUY", "exec", payload("exec:9991"), trade)
        val fee = operation(b, "FEE", "fee", payload("exec:9991", kind = "FEE"), deposit)
        for ((index, app) in listOf(peer(), peer()).withIndex()) {
            val engine = app.createMergeEngine(ledger)
            engine.ingestOperations(if (index == 0) listOf(trade) else listOf(deposit), "local")
            engine.ingestOperations(listOf(trade, deposit), "lan")
            assertBalances(app.db, cash = -90_000)
            val outcome = engine.ingestOperations(listOf(fee, other, trade, deposit), "lan")
            assertTrue(outcome.rejectedOperationIds.isEmpty())
            assertTrue(outcome.evaluation.conflicts.isEmpty())
            assertTrue(outcome.duplicateAckOperationIds.isEmpty())
            assertEquals(4L, app.db.number("SELECT COUNT(DISTINCT broker_order_id) FROM ledger_events"))
            assertEquals(2, app.book(buy("trade:9991"), buy("exec:9991")).skippedActiveCount)
            assertBalances(app.db, shares = 20, cash = -190_500)
        }
    }

    @Test
    fun legacyAndTypedOwnershipMigrateTogetherAndFeeIsDebitedOnlyOnce(): Unit = runBlocking {
        val app = peer()
        val trade = buy("exec:EX-COMPAT-1", "trade:TRD-1")
        val fee = trade.copy(
            eventType = "FEE", symbol = null, quantityScaled = 0, unitPriceScaled = 0,
            grossAmountMinor = 0, feeMinor = 500, namespacedBrokerOrderIds = listOf("exec:EX-COMPAT-1"),
        )
        assertEquals(2, app.book(trade, fee).committed.size)
        // Reproduce an old table with an untyped trade key and a fee missing its own ownership row.
        app.db.execSQL("DELETE FROM broker_id_aliases WHERE alias_key LIKE 'FEE|%'")
        app.db.execSQL("UPDATE broker_id_aliases SET alias_key = 'trade:TRD-1' WHERE alias_key = 'BUY|trade:TRD-1'")
        app.db.execSQL("INSERT INTO broker_id_aliases SELECT institution_code, external_account_ref, 'exec:EX-COMPAT-1', event_id FROM broker_id_aliases WHERE alias_key = 'BUY|exec:EX-COMPAT-1'")
        app.ledgerDbHelper.close()
        assertEquals(1, app.book(buy("trade:TRD-1")).skippedActiveCount)
        repeat(3) {
            val result = app.book(fee, trade)
            assertEquals(2, result.skippedActiveCount)
            assertTrue(result.committed.isEmpty())
        }
        assertEquals(3L, app.db.number("SELECT COUNT(*) FROM broker_id_aliases"))
        assertBalances(app.db, cash = -100_500)
    }

    @Test
    fun clearPurgeAndOrphanRecoveryNeverLeaveStaleAliasClaims(): Unit = runBlocking {
        val app = peer()
        val trade = buy("exec:EX-2", "trade:TRD-2")
        assertEquals(1, app.book(trade).committed.size)
        app.ledgerRepo.clearAllLedgerHistory(keepAccounts = true)
        assertEquals(0L, app.db.number("SELECT COUNT(*) FROM broker_id_aliases"))
        app.db.execSQL("INSERT INTO broker_id_aliases VALUES ('ibkr','U_TEST','BUY|trade:TRD-2','missing-owner')")
        assertEquals(1, app.book(trade).committed.size)
        assertEquals(1, app.book(buy("trade:TRD-2")).skippedActiveCount)
        assertBalances(app.db)
        app.ledgerRepo.deleteHoldingPosition(app.accountRepo.listAssets().single().id, purgeAll = true)
        assertEquals(0L, app.db.number("SELECT COUNT(*) FROM broker_id_aliases"))
        assertEquals(1, app.book(trade).committed.size)
        app.accountRepo.deleteAccountCascade(app.accountRepo.listAccounts().single().id, hardDelete = true)
        assertEquals(0L, app.db.number("SELECT COUNT(*) FROM broker_id_aliases"))
    }

    @Test
    fun matchingExecutionRequiresExactCommissionTaxDatePriceAndCashEffect(): Unit = runBlocking {
        val app = peer()
        val trade = buy("exec:EX-3").copy(feeMinor = 100, taxMinor = 50)
        assertEquals(1, app.book(trade).committed.size)
        assertEquals(1, app.book(trade).skippedActiveCount)
        val changed = listOf(
            trade.copy(feeMinor = 0), trade.copy(feeMinor = 200), trade.copy(taxMinor = 0),
            trade.copy(feeMinor = 50, taxMinor = 100), trade.copy(businessDate = "2026-03-11"),
            trade.copy(unitPriceScaled = trade.unitPriceScaled + 1), trade.copy(settleCashAutomatically = false),
        )
        val result = app.book(*changed.toTypedArray())
        assertEquals(changed.size, result.reconcileConflictCount)
        assertTrue(result.committed.isEmpty())
        assertBalances(app.db, cash = -100_150)
        app.db.execSQL("UPDATE cash_entries SET amount_delta_minor = -amount_delta_minor")
        assertEquals(1, app.book(trade).reconcileConflictCount)
    }
}
