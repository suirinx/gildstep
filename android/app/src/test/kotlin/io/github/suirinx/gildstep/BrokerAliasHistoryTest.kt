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
            app.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(rows.map {
                mapping.copy(institutionCode = requireNotNull(it.institutionCode)) to it
            })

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

    private suspend fun Peer.blocked(code: String, vararg rows: RecordEconomicEventInput) {
        val before = ops
        if (code != "BROKER_BATCH_CONFLICT") {
            assertEquals(code, runCatching { app.ledgerRepo.previewBrokerImport(rows.toList()) }.exceptionOrNull()?.message)
        }
        assertEquals(code, runCatching { book(*rows) }.exceptionOrNull()?.message)
        assertEquals(before, ops)
        assertEquals(0L, number("SELECT COUNT(*) FROM broker_pending_aliases"))
    }

    @Test
    fun onlySamePrimaryFormatCanReplaceReversedTrades(): Unit = runBlocking {
        for (correction in listOf(commission, "taxes=\"-1\"")) {
            val local = peer()
            local.reverseOriginal()
            local.blocked("BROKER_IMPORT_FORMAT_MISMATCH", buy(exec, correction))
            local.replace(trade, "$exec $trade", correction)
        }
        val local = peer()
        local.blocked("BROKER_IMPORT_FORMAT_MISMATCH", buy(exec), buy(trade))
        assertEquals(0L, local.number("SELECT COUNT(*) FROM accounts"))
        local.book(buy(exec))
        local.restart()
        local.blocked("BROKER_IMPORT_FORMAT_MISMATCH", buy(trade))
        local.balances(10, -100_000)
    }

    @Test
    fun ownerChannelAndFormatSurviveFirstSyncWithReversalAndRestart(): Unit = runBlocking {
        val (a, b) = pair()
        a.reverseOriginal()
        assertEquals(setOf("BUY", "REVERSAL"), a.ops.map { it.opType }.toSet())
        b.receive(a)
        b.restart()
        b.balances(0, 0)
        b.blocked("BROKER_IMPORT_OWNER_LOCKED", buy(trade, commission))
        a.blocked("BROKER_IMPORT_CHANNEL_LOCKED", buy(trade).copy(brokerChannelKind = "ibkr_gateway"))
        a.replace(trade, "$exec $trade", commission)
        b.receive(a)
        a.receive(b)
        for (peer in listOf(a, b)) {
            peer.restart()
            peer.singleBuy(-100_100L)
        }
        b.blocked("BROKER_IMPORT_OWNER_LOCKED", buy(trade, commission))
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
                a.blocked("BROKER_BATCH_CONFLICT", tax.copy(taxMinor = 600))
                a.balances(0, -500)
            }
            b.blocked("BROKER_IMPORT_OWNER_LOCKED", *overlap)
            val imported = a.book(*overlap)
            assertEquals(1, imported.committed.size)
            assertEquals(1, imported.skippedActiveCount)
            repeat(2) {
                a.receive(b)
                b.receive(a)
                a.assertNetDividend()
                assertEquals(2, a.book(*overlap).skippedActiveCount)
                b.assertNetDividend()
            }
        }
    }

    @Test
    fun oneStatementDebitsMatchingCashIdOnlyOnceAndRejectsDifferentAmounts(): Unit = runBlocking {
        for ((institution, prefix) in listOf("ibkr" to "tx", "schwab" to "act")) {
            val local = peer()
            val adjustment = tax.copy(institutionCode = institution, namespacedBrokerOrderIds = listOf("$prefix:W1"))
            val fee = adjustment.copy(eventType = "FEE", grossAmountMinor = 500, feeMinor = 500, taxMinor = 0)
            val income = overlap.single { it.eventType == "DIVIDEND" }
                .copy(institutionCode = institution, namespacedBrokerOrderIds = listOf("$prefix:D1"))
            local.blocked("BROKER_BATCH_CONFLICT", income, fee.copy(feeMinor = 600), adjustment)
            local.blocked("BROKER_BATCH_CONFLICT", income, adjustment, fee.copy(currency = "HKD"))
            local.balances(0, 0)
            assertEquals(0L, local.number("SELECT COUNT(*) FROM accounts"))
            assertEquals(2, local.book(fee, income, adjustment).committed.size)
            local.assertNetDividend()
            assertEquals(0, local.book(adjustment, income, fee).committed.size)
            local.assertNetDividend()
        }
    }

    @Test
    fun failedBridgeNeverRegistersPendingAliasesOrCommitsUnrelatedRows(): Unit = runBlocking {
        val local = peer()
        val original = local.book(buy(trade, price = 200)).committed.single()
        val corrected = buy("$exec $trade", commission, 200)
        val next = buy("tradeID=\"T2\"")
        local.blocked("BROKER_BATCH_CONFLICT", next, corrected)
        local.blocked("BROKER_BATCH_CONFLICT", next, next.copy(feeMinor = 100))
        local.blocked("BROKER_IMPORT_FORMAT_MISMATCH", buy(exec), corrected)
        local.restart()
        local.blocked("BROKER_IMPORT_FORMAT_MISMATCH", buy(exec, commission, 200))
        local.balances(10, -200_000)
        assertEquals(1L, local.number("SELECT COUNT(*) FROM broker_id_aliases"))
        local.app.ledgerRepo.reverseEvent(original.eventId, "Reviewed batch")
        assertEquals(1, local.book(corrected).committed.size)
        local.restart()
        assertEquals(1, local.book(buy(trade, commission, 200)).skippedActiveCount)
        local.singleBuy(-200_100)
    }

    @Test
    fun missingAliasesRecoverFromImmutableTradeAndEditsAfterUpgrade(): Unit = runBlocking {
        val local = peer()
        assertEquals(1, local.book(buy(trade)).committed.size)
        assertEquals(1, local.book(buy("$trade $exec")).skippedActiveCount)
        local.db.execSQL("DELETE FROM broker_id_aliases")
        local.db.execSQL("DROP TABLE broker_pending_aliases")
        local.restart()
        assertEquals(1, local.book(buy(trade)).skippedActiveCount)
        local.singleBuy(-100_000)
        local.app.ledgerRepo.clearAllLedgerHistory(keepAccounts = true)
        local.restart()
        assertEquals(0L, local.number("SELECT COUNT(*) FROM broker_pending_aliases"))
        assertEquals(1, local.book(buy(trade)).committed.size)
        local.balances(10, -100_000)
    }
}
