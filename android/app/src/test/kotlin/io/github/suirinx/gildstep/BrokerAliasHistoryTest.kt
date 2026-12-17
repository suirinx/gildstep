package io.github.suirinx.gildstep

import android.content.Context
import android.content.ContextWrapper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.util.UUID
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BrokerAliasHistoryTest {
    private val context by lazy { ApplicationProvider.getApplicationContext<Context>() }
    private val client by lazy { AndroidIbkrFlexClient(context, InMemorySecretCipher()) }
    private val mapping = LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_TEST", "Broker", "USD")
    private val peers = mutableListOf<Peer>()

    @After
    fun closePeers() = peers.forEach { it.app.close() }

    private inner class Peer {
        private val name = UUID.randomUUID().toString()
        private val cipher = InMemorySecretCipher()
        // Two installations sharing the test application must keep independent, persistent actor identities.
        private val deviceContext = object : ContextWrapper(context) {
            override fun getSharedPreferences(key: String, mode: Int) =
                super.getSharedPreferences("${this@Peer.name}-$key", mode)
        }
        private fun open() = GildstepAppContainer(deviceContext, "$name.db", "$name-cache.db", secretCipher = cipher)
        var app = open()
            private set
        val db get() = app.ledgerDbHelper.writableDatabase
        val ops get() = app.operationStore.listAllOperations()

        suspend fun restart() {
            val previous = app.getOrCreateLocalDeviceIdentity().deviceId
            app.close()
            app = open()
            app.preferencesRepo.load()
            assertEquals(previous, app.getOrCreateLocalDeviceIdentity().deviceId)
        }

        suspend fun book(vararg rows: RecordEconomicEventInput) =
            app.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(rows.map { mapping to it })

        suspend fun receive(from: Peer) {
            val incoming = from.ops
            assertTrue(incoming.isNotEmpty())
            val ledger = requireNotNull(app.ledgerRepo.getLedgerId())
            val result = app.createMergeEngine(ledger).ingestOperations(incoming, "lan")
            assertTrue(result.rejectedOperationIds.toString(), result.rejectedOperationIds.isEmpty())
            assertTrue(result.pendingOperationIds.toString(), result.pendingOperationIds.isEmpty())
            assertTrue(result.evaluation.conflicts.toString(), result.evaluation.conflicts.isEmpty())
            assertTrue(app.syncStateRepo.listOpenConflicts().isEmpty())
        }

        fun number(sql: String): Long = db.rawQuery(sql, null).use {
            assertTrue(it.moveToFirst())
            it.getLong(0)
        }

        fun balances(shares: Long, cash: Long) {
            assertEquals(shares * 100_000_000L, number(
                """SELECT COALESCE(SUM(p.quantity_delta_scaled), 0) FROM position_entries p
                   JOIN ledger_events e ON e.id = p.event_id WHERE e.materialized_status = 'active'""",
            ))
            assertEquals(cash, number(
                """SELECT COALESCE(SUM(c.amount_delta_minor), 0) FROM cash_entries c
                   JOIN ledger_events e ON e.id = c.event_id WHERE e.materialized_status = 'active'""",
            ))
            db.rawQuery("PRAGMA foreign_key_check", null).use { assertEquals(0, it.count) }
        }

        fun singleBuy(cash: Long) {
            balances(10, cash)
            assertEquals(1L, number("SELECT COUNT(*) FROM ledger_events WHERE event_type = 'BUY' AND materialized_status = 'active'"))
            assertEquals(2L, number(
                """SELECT COUNT(*) FROM broker_id_aliases a JOIN ledger_events e ON e.id = a.event_id
                   WHERE e.materialized_status = 'active' AND a.alias_key IN ('BUY|trade:T1', 'BUY|exec:E1')""",
            ))
        }
    }

    private suspend fun peer(ledger: String? = null): Peer {
        val peer = Peer()
        peers += peer
        peer.app.preferencesRepo.load()
        if (ledger != null) {
            peer.db.execSQL(
                "INSERT OR REPLACE INTO app_meta(key,value_json,updated_at) VALUES('ledger_id',?,?)",
                arrayOf("\"$ledger\"", "2026-03-10T00:00:00Z"),
            )
        }
        peer.app.ledgerRepo.initializeFreshVaultIdentity()
        return peer
    }

    private suspend fun pair(): Pair<Peer, Peer> {
        val a = peer()
        val recordA = a.app.operationStore.listTrustedDevices().single()
        val b = peer(recordA.ledgerId)
        val recordB = b.app.operationStore.listTrustedDevices().single()
        assertNotEquals(recordA.deviceId, recordB.deviceId)
        a.app.operationStore.registerTrustedDevice(recordB)
        b.app.operationStore.registerTrustedDevice(recordA)
        return a to b
    }

    private fun parse(rows: String): List<RecordEconomicEventInput> {
        val xml = """<FlexQueryResponse><FlexStatements><FlexStatement accountId="U_TEST">
            $rows
            </FlexStatement></FlexStatements></FlexQueryResponse>"""
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(xml.byteInputStream())
        return client.parseFlexQueryResponse(doc, "REF").transactions.map { tx ->
            RecordEconomicEventInput(
                accountId = "", source = "sync", institutionCode = "ibkr", externalAccountRef = tx.accountId,
                eventType = tx.eventType, businessDate = tx.businessDate, currency = tx.currency,
                symbol = tx.symbol, market = tx.market, quantityScaled = tx.quantityScaled ?: 0L,
                unitPriceScaled = tx.unitPriceScaled ?: 0L, grossAmountMinor = tx.grossAmountMinor,
                feeMinor = tx.feeMinor, taxMinor = tx.taxMinor, brokerOrderId = tx.externalId,
                secondaryBrokerOrderIds = tx.secondaryExternalIds, namespacedBrokerOrderIds = tx.namespacedExternalIds,
                externalIdAuthoritative = tx.externalIdAuthoritative,
            )
        }
    }

    private val exec = "ibExecID=\"E1\""
    private val trade = "tradeID=\"T1\""
    private val commission = "ibCommission=\"-1\""
    private fun buy(ids: String, correction: String = "", price: Int = 100) = parse(
        """<Trades><Trade $ids $correction symbol="AAPL" assetCategory="STK" buySell="BUY"
            quantity="10" tradePrice="$price" tradeDate="20260310" currency="USD"/></Trades>""",
    ).single()

    private suspend fun Peer.reverseOriginal() {
        val original = book(buy("$exec $trade")).committed.single()
        app.ledgerRepo.reverseEvent(original.eventId, "Correction")
        balances(0, 0)
    }

    private suspend fun Peer.replace(first: String, second: String, correction: String) {
        val cash = if (correction.isEmpty()) -100_000L else -100_100L
        val replacement = buy(first, correction)
        assertEquals(1, book(replacement).committed.size)
        singleBuy(cash)
        restart()
        assertEquals(1, book(buy(second, correction)).skippedActiveCount)
        singleBuy(cash)
        assertEquals(1L, number(
            """SELECT COUNT(*) FROM position_entries p JOIN ledger_events e ON e.id = p.event_id
               WHERE e.materialized_status = 'active' AND p.fee_minor = ${replacement.feeMinor}
                 AND p.tax_minor = ${replacement.taxMinor}""",
        ))
    }

    @Test
    fun commissionAndTaxCorrectionsInEitherOrderInheritAllReversedAliases(): Unit = runBlocking {
        for (correction in listOf(commission, "taxes=\"-1\"")) {
            for ((first, second) in listOf(exec to trade, trade to exec)) {
                val local = peer()
                local.reverseOriginal()
                local.replace(first, second, correction)
            }
        }
    }

    @Test
    fun firstSyncWithBuyAndReversalSurvivesRestartAndReplacementOnAnotherActor(): Unit = runBlocking {
        for (correction in listOf("", commission)) {
            for ((first, second) in listOf(exec to trade, trade to exec)) {
                val (a, b) = pair()
                a.reverseOriginal()
                assertEquals(setOf("BUY", "REVERSAL"), a.ops.map { it.opType }.toSet())
                assertTrue(b.ops.isEmpty())
                b.receive(a)
                b.restart()
                b.balances(0, 0)
                b.replace(first, second, correction)
                a.receive(b)
                b.receive(a)
                for (peer in listOf(a, b)) {
                    peer.restart()
                    peer.singleBuy(if (correction.isEmpty()) -100_000L else -100_100L)
                }
            }
        }
    }

    private val withholding = """<CashTransaction transactionID="W1" actionID="D" type="Withholding Tax"
        amount="-5" symbol="AAPL" currency="USD" dateTime="20260310"/>"""
    private val dividend = """<CashTransaction transactionID="D1" actionID="D" type="Dividends"
        amount="100" symbol="AAPL" currency="USD" dateTime="20260310"/>"""
    private val tax by lazy { parse("<CashTransactions>$withholding</CashTransactions>").single() }
    private val overlap by lazy { parse("<CashTransactions>$dividend$withholding</CashTransactions>").toTypedArray() }

    private suspend fun Peer.assertNetDividend() {
        restart()
        balances(0, 9_500)
        assertEquals(2L, number(
            """SELECT COUNT(*) FROM cash_entries c JOIN ledger_events e ON c.event_id = e.id
               WHERE e.materialized_status = 'active'""",
        ))
        assertEquals(1L, number(
            """SELECT COUNT(*) FROM ledger_events t JOIN cash_entries c ON c.event_id = t.id
               JOIN ledger_events d ON d.id = t.related_event_id
               WHERE c.amount_delta_minor = -500 AND d.event_type = 'DIVIDEND'
                 AND d.materialized_status = 'active' AND t.materialized_status = 'active'""",
        ))
        assertEquals(2, book(*overlap).skippedActiveCount)
        balances(0, 9_500)
    }

    @Test
    fun standaloneWithholdingAndLegacyFeesLinkToDividendOnceAcrossPeerReplays(): Unit = runBlocking {
        val fee = tax.copy(eventType = "FEE")
        val representations = listOf(
            tax,
            fee,
            fee.copy(taxMinor = 0, feeMinor = 500),
            fee.copy(taxMinor = 0, grossAmountMinor = 500, symbol = null),
        )
        for (standalone in representations) {
            val (a, b) = pair()
            assertEquals(1, a.book(standalone).committed.size)
            b.receive(a)
            b.restart()
            b.balances(0, -500)
            if (standalone.eventType == "FEE") {
                val mismatch = b.book(tax.copy(taxMinor = 600))
                assertEquals(1, mismatch.reconcileConflictCount)
                assertTrue(mismatch.committed.isEmpty())
                b.balances(0, -500)
            }
            val imported = b.book(*overlap)
            assertEquals(1, imported.committed.size)
            assertEquals(1, imported.skippedActiveCount)
            assertEquals(0, imported.reconcileConflictCount)
            repeat(2) {
                a.receive(b)
                b.receive(a)
                a.assertNetDividend()
                b.assertNetDividend()
            }
        }
    }

    @Test
    fun offlineLegacyFeeAndIndependentTaxImportConvergeToOneDebit(): Unit = runBlocking {
        val (a, b) = pair()
        assertEquals(1, a.book(tax.copy(eventType = "FEE", feeMinor = 500, taxMinor = 0)).committed.size)
        assertEquals(2, b.book(*overlap).committed.size)
        repeat(2) {
            b.receive(a)
            a.receive(b)
            b.assertNetDividend()
            a.assertNetDividend()
        }
    }

    @Test
    fun executionBeforeConflictingBridgeInOneBatchCannotPostAheadOfReview(): Unit = runBlocking {
        val local = peer()
        val original = local.book(buy(trade, price = 200)).committed.single()
        val corrected = buy(exec, commission, 200)
        val result = local.book(corrected, buy("$exec $trade", commission, 200))
        assertTrue(result.committed.isEmpty())
        assertTrue(result.reconcileConflictCount > 0)
        local.restart()
        assertEquals(1, local.book(corrected).reconcileConflictCount)
        local.balances(10, -200_000)
        local.app.ledgerRepo.reverseEvent(original.eventId, "Reviewed batch")
        assertEquals(1, local.book(corrected).committed.size)
        local.restart()
        assertEquals(1, local.book(buy(trade, commission, 200)).skippedActiveCount)
        local.singleBuy(-200_100)
    }

    @Test
    fun conflictingBridgeBlocksEveryAliasAcrossRestartsUntilReviewedReplacement(): Unit = runBlocking {
        val (a, b) = pair()
        val original = a.book(buy(trade, price = 200)).committed.single()
        val bridge = a.book(buy("$exec $trade", commission, 200))
        assertTrue(bridge.committed.isEmpty())
        assertEquals(1, bridge.reconcileConflictCount)
        b.receive(a)
        for (peer in listOf(a, b)) {
            peer.restart()
            for (alias in listOf(exec, trade)) {
                val blocked = peer.book(buy(alias, commission, 200))
                assertTrue(blocked.committed.isEmpty())
                assertEquals(1, blocked.reconcileConflictCount)
                peer.balances(10, -200_000)
            }
            assertEquals(2L, peer.number(
                "SELECT COUNT(*) FROM broker_pending_aliases WHERE alias_key IN ('BUY|trade:T1', 'BUY|exec:E1')",
            ))
        }
        a.app.ledgerRepo.reverseEvent(original.eventId, "Reviewed correction")
        assertEquals(1, a.book(buy(exec, commission, 200)).committed.size)
        b.receive(a)
        a.receive(b)
        for (peer in listOf(a, b)) {
            peer.restart()
            assertEquals(0L, peer.number("SELECT COUNT(*) FROM broker_pending_aliases"))
            assertEquals(1, peer.book(buy(trade, commission, 200)).skippedActiveCount)
            peer.singleBuy(-200_100)
        }
    }

    @Test
    fun pendingBridgeAlsoBlocksAnOfflineExecutionUntilTheOriginalIsReversed(): Unit = runBlocking {
        val (a, b) = pair()
        val original = a.book(buy(trade, price = 200)).committed.single()
        val corrected = buy(exec, commission, 200)
        assertEquals(1, a.book(buy("$trade $exec", commission, 200)).reconcileConflictCount)
        assertEquals(1, b.book(corrected).committed.size)
        b.balances(10, -200_100)
        a.receive(b)
        b.receive(a)
        for (peer in listOf(a, b)) {
            peer.restart()
            peer.balances(10, -200_000)
            assertEquals(2L, peer.number("SELECT COUNT(*) FROM broker_pending_aliases"))
            assertEquals(1, peer.book(corrected).reconcileConflictCount)
        }
        a.app.ledgerRepo.reverseEvent(original.eventId, "Reviewed offline correction")
        b.receive(a)
        b.restart()
        b.balances(0, 0)
        assertEquals(0L, b.number("SELECT COUNT(*) FROM broker_pending_aliases"))
        assertEquals(1, a.book(corrected).committed.size)
        repeat(2) {
            b.receive(a)
            a.receive(b)
            for (peer in listOf(a, b)) {
                peer.restart()
                assertEquals(0L, peer.number("SELECT COUNT(*) FROM broker_pending_aliases"))
                peer.singleBuy(-200_100)
            }
        }
    }

    @Test
    fun pendingClaimsExtendTransitivelyAfterUpgradeAndClearWithHistory(): Unit = runBlocking {
        val local = peer()
        assertEquals(1, local.book(buy(trade)).committed.size)
        // Open a v1 ledger from before the pending claims table existed.
        local.db.execSQL("DROP TABLE broker_pending_aliases")
        local.restart()
        val tx = "transactionID=\"X1\""
        assertEquals(1, local.book(buy("$trade $exec", commission)).reconcileConflictCount)
        assertEquals(1, local.book(buy("$exec $tx", commission)).reconcileConflictCount)
        local.restart()
        assertEquals(1, local.book(buy(tx)).reconcileConflictCount)
        local.balances(10, -100_000)
        assertEquals(3L, local.number("SELECT COUNT(*) FROM broker_pending_aliases"))
        local.app.ledgerRepo.clearAllLedgerHistory(keepAccounts = true)
        local.restart()
        assertEquals(0L, local.number("SELECT COUNT(*) FROM broker_pending_aliases"))
        assertEquals(1, local.book(buy(tx)).committed.size)
        local.balances(10, -100_000)
    }
}
