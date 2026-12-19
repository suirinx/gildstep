package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.*
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.util.UUID
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import io.github.suirinx.gildstep.viewmodel.BrokerConnectUiState
import io.github.suirinx.gildstep.ui.screens.localizedBrokerStatusMessage
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BrokerOrderIntegrityTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val cipher = InMemorySecretCipher()
    private val server = MockWebServer().apply { start() }
    private val loopback = PolicyValidationOptions(allowLoopbackForTest = true)
    private val draft = BrokerOrderDraft(
        provider = BrokerProviderId.IBKR_LIVE, accountId = "U01", symbol = "AAPL",
        quantityDecimal = "1", limitPriceDecimal = "100",
    )

    private fun gateway() = AndroidIbkrLiveClient(
        context, cipher, isReadOnlyLocked = { false }, policyOptions = loopback,
    ).also { it.saveConfig(IbkrLiveConfig(gatewayBaseUrl = server.url("/").toString().trimEnd('/'))) }

    private suspend fun schwab() = AndroidSchwabClient(
        context, cipher, isReadOnlyLocked = { false }, policyOptions = loopback,
        baseUrl = server.url("/").toString().trimEnd('/'),
    ).also {
        it.saveClientCredentials("test-id", "test-secret")
        server.enqueue(MockResponse().setBody("""{"access_token":"test","refresh_token":"mock","expires_in":1800}"""))
        it.exchangeAuthorizationCode("test")
    }

    @After
    fun closeServer() {
        server.shutdown()
    }

    @Test
    fun noAutomaticResendForSchwabMutations(): Unit = runBlocking {
        val client = schwab()
        val stock = draft.copy(provider = BrokerProviderId.SCHWAB)
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0"))
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"orderId":987}"""))
        assertEquals("UNAUTHORIZED", (runCatching { client.placeOrder("U01", stock) }.exceptionOrNull() as? BrokerApiException)?.errorCode)
        assertEquals(2, server.requestCount)
        val err = runCatching { client.replaceOrder("U01", "123", stock) }.exceptionOrNull()
        assertEquals("UNVERIFIED_RECONCILE_REQUIRED", (err as? BrokerApiException)?.errorCode)
        assertEquals(3, server.requestCount)
        assertEquals("987", client.placeOrder("U01", stock).orderId)
    }

    @Test
    fun disallowMismatchedLocationEvenIfBodyLooksValid(): Unit = runBlocking {
        val client = schwab()
        server.enqueue(MockResponse().setResponseCode(201)
            .addHeader("Location", "/trader/v1/accounts/U02/orders/456").setBody("""{"orderId":456}"""))
        val receipt = client.placeOrder("U01", draft.copy(provider = BrokerProviderId.SCHWAB))
        assertTrue(receipt.requiresReconciliation)
        assertTrue(receipt.orderId.isBlank())
    }

    @Test
    fun ambiguousOrRejectedReplyNeverLooksLikeAnAcceptedOrder(): Unit = runBlocking {
        val client = gateway()
        val uncertain = listOf(
            """[{"order_id":"1","order_status":"Submitted"},{"error":"conflict"}]""",
            """{"order_id":"-1","order_status":"Submitted"}""",
            """{"order_id":"1","order_status":"Submitted","acct":"U02"}""",
            """{"order_id":"1","orderId":"2","order_status":"Submitted"}""",
            """{"id":"question","message":[]}""",
            """{"order_id":"1"}""",
            """{"order_id":"1","order_status":"Rejected","status":"Submitted"}""",
            """{"order_id":"1","order_status":"Submitted","side":"SELL"}""",
            """{"order_id":"1","order_status":"Queued","symbol":"QQQ"}""",
            """{"order_id":"1","order_status":"Rejected"}""",
        )
        for (response in uncertain) {
            server.enqueue(MockResponse().setBody(response))
            val error = runCatching { client.confirmOrderReply("q1", draft.accountId, draft) }.exceptionOrNull()
            val expected = if (response == uncertain.last()) "IBKR_ORDER_REJECTED" else "UNVERIFIED_RECONCILE_REQUIRED"
            assertEquals(response, expected, (error as? BrokerApiException)?.errorCode)
        }
        assertEquals(uncertain.size, server.requestCount)
    }

    @Test
    fun neverRetryIbkrOrderOrTreatNegativeCancellationTextAsSuccess(): Unit = runBlocking {
        val client = gateway()
        server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0"))
        server.enqueue(MockResponse().setBody("""{"msg":"Cannot cancel this order."}"""))
        val err = runCatching { client.placeOrder("U01", draft, frozenConid = 123) }.exceptionOrNull()
        assertEquals("UNVERIFIED_RECONCILE_REQUIRED", (err as? BrokerApiException)?.errorCode)
        assertEquals(1, server.requestCount)
        val cancel = client.cancelOrder("U01", "123", verifyOrderOwnership = false)
        assertEquals("UNVERIFIED_RECONCILE_REQUIRED", cancel.status)
    }

    @Test
    fun labAndProductionCallbacksAreDistinct() {
        val client = AndroidSchwabClient(context, cipher, policyOptions = loopback)
        val ours = if (BuildConfig.LAB_BUILD) "gildstep-lab" else "gildstep"
        val other = if (BuildConfig.LAB_BUILD) "gildstep" else "gildstep-lab"
        assertEquals("$ours://schwab/callback", AndroidSchwabClient.DEFAULT_REDIRECT_URI)
        assertEquals("test", client.extractAuthCodeFromCallback("$ours://schwab/callback?code=test"))
        assertNull(client.extractAuthCodeFromCallback("$other://schwab/callback?code=test"))
    }

    private fun viewModel(): BrokerConnectViewModel {
        val suffix = UUID.randomUUID().toString().take(8)
        return BrokerConnectViewModel(GildstepAppContainer(
            appContext = context, dbName = "integrity_$suffix.db", cacheDbName = "cache_$suffix.db", secretCipher = cipher,
        ))
    }

    private val receipt = BrokerOrderReceipt(
        BrokerProviderId.IBKR_LIVE, "U01", "501", "SUBMITTED", "AAPL", BrokerOrderSide.BUY,
        BrokerOrderType.LIMIT, "1", "2026-03-10T15:00:00Z", resolvedConid = 123L,
    )
    private val fill = BrokerExecutionFillItem(
        "E1", "501", "U01", "AAPL", "BUY", "1", "100", 20L, "2026-03-10", conid = 123L,
    )

    @Test
    fun conflictingExecutionsCannotBecomeVerified() {
        val vm = viewModel()
        val exact = vm.enrichReceiptWithIbkrExecutions(receipt, listOf(fill, fill))!!
        assertTrue(exact.isVerifiedFilledExecution)
        for (bad in listOf(
            fill.copy(avgFillPriceDecimal = "99"), fill.copy(executionId = "E2"),
            fill.copy(feeMinor = 10), fill.copy(fillDateIso = "2026-02-29"),
            fill.copy(symbol = "B"), fill.copy(conid = 999), fill.copy(side = "SELL"),
        )) {
            val disputed = vm.enrichReceiptWithIbkrExecutions(receipt, listOf(fill, bad))!!
            assertFalse(disputed.isVerifiedFilledExecution)
            assertTrue(disputed.requiresReconciliation)
            if (bad.executionId == fill.executionId) assertFalse(exact.copy(verifiedExecutions = listOf(bad)).isVerifiedFilledExecution)
        }
        assertTrue(vm.enrichReceiptWithIbkrExecutions(exact, listOf(fill.copy(feeMinor = 10)))!!.requiresReconciliation)
        assertTrue(vm.enrichReceiptWithIbkrExecutions(receipt, listOf(fill.copy(filledQuantityDecimal = "1.0001")))!!.requiresReconciliation)
        assertFalse(exact.copy(verifiedExecutions = listOf(fill.copy(orderId = "502"))).isVerifiedFilledExecution)
        assertFalse(exact.copy(verifiedExecutions = listOf(fill.copy(accountId = "U02"))).isVerifiedFilledExecution)
    }

    @Test
    fun partialFillsSurviveWindowBoundariesAndOverflowIsBlocked() {
        val vm = viewModel()
        val first = fill.copy(filledQuantityDecimal = "0.4")
        val second = fill.copy(executionId = "E2", filledQuantityDecimal = "0.6", avgFillPriceDecimal = "95")
        val partial = vm.enrichReceiptWithIbkrExecutions(receipt, listOf(first))!!
        assertFalse(partial.isVerifiedFilledExecution)
        val complete = vm.enrichReceiptWithIbkrExecutions(partial, listOf(second))!!
        assertTrue(complete.isVerifiedFilledExecution)
        assertEquals("97", complete.avgFillPriceDecimal)
        assertEquals(40L, complete.feeMinor)
        val overflow = vm.enrichReceiptWithIbkrExecutions(partial, listOf(second.copy(feeMinor = Long.MAX_VALUE)))!!
        assertTrue(overflow.requiresReconciliation)
    }

    @Test
    fun executionWithMissingDateOrForeignCurrencyCannotBeBooked(): Unit = runBlocking {
        val client = gateway()
        val fields = """"execution_id":"e","order_id":"501","account":"U01","conid":123,"symbol":"AAPL","side":"B","size":"1","price":"100""""
        server.enqueue(MockResponse().setBody("""[
            {$fields,"commission":1},
            {$fields,"commission":1,"currency":"CAD","trade_time_r":1773154800000},
            {$fields,"trade_time_r":1773154800000}
        ]"""))
        val rows = client.fetchRecentExecutions()
        assertEquals(3, rows.size)
        assertTrue(rows.none { it.authoritative })
        assertNull(BrokerParsingUtils.normalizeBrokerDate("20260229"))
    }

    @Test
    fun schwabCannotBookOtherOrderOrDateMissingLeg(): Unit = runBlocking {
        val client = schwab()
        val fields = """"status":"FILLED","quantity":1,"orderLegCollection":[{"instruction":"BUY","quantity":1,"instrument":{"symbol":"AAPL"}}]"""
        for (leg in listOf(
            """{"quantity":1,"price":100}""",
            """{"quantity":1,"price":100,"time":"2026-03-10T15:00:00Z"}""",
        )) {
            val returnedId = if (leg.contains("time")) 502 else 501
            server.enqueue(MockResponse().setBody("""{$fields,"orderId":$returnedId,"orderActivityCollection":[
                {"activityType":"EXECUTION","activityId":5011,"executionLegs":[$leg]}
            ]}"""))
            assertFalse(client.fetchOrderExecutionReport("U01", "501").isFullyAuthoritative)
        }
    }

    private fun statement(body: String): IbkrFlexStatementResult {
        val xml = """<FlexQueryResponse><FlexStatement accountId="U01">$body</FlexStatement></FlexQueryResponse>"""
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(xml.byteInputStream())
        return AndroidIbkrFlexClient(context, cipher, policyOptions = loopback).parseFlexQueryResponse(doc, "mock")
    }

    @Test
    fun mixedAccountsBlockImportAndMissingExchangeRatesDoNotInflateTotals() {
        for (section in listOf("AccountInformation", "Trade", "CashTransaction", "OpenPosition", "CashReportCurrency")) {
            val error = runCatching { statement("""<$section accountId="U02"/>""") }.exceptionOrNull()
            assertEquals(section, "IBKR_FLEX_ACCOUNT_CONFLICT", (error as? BrokerApiException)?.errorCode)
        }
        val account = """<AccountInformation accountId="U01" currency="USD"/>"""
        val cad = """<CashReportCurrency currency="CAD" endingCash="800"/>"""
        val mixed = statement("""$account$cad""").account
        assertNull(mixed.cashBalanceMinorOpt)
        assertNull(mixed.netLiquidationMinorOpt)
        val withBase = statement("""$account$cad<CashReportCurrency currency="BASE_SUMMARY" endingCash="560"/>
            <OpenPositions>
               <OpenPosition levelOfDetail="SUMMARY" symbol="AAPL" currency="USD" position="1" positionValue="100"/>
               <OpenPosition levelOfDetail="LOT" symbol="BNS" currency="CAD" position="1" positionValue="90"/>
            </OpenPositions>""").account
        assertEquals(2, withBase.positions.size)
        assertEquals(56000L, withBase.cashBalanceMinorOpt)
        assertNull(withBase.netLiquidationMinorOpt)
        assertNull(withBase.buyingPowerMinorOpt)
    }

    @Test
    fun concurrentOrderAndInterruptedOrderAreBlockedEvenAfterRestart(): Unit = runBlocking {
        val prefs = context.getSharedPreferences("guard_" + UUID.randomUUID(), Context.MODE_PRIVATE)
        val guard = BrokerOrderGuard(prefs)
        val entered = CompletableDeferred<Unit>()
        var dispatches = 0
        val first = async {
            guard.dispatch<Boolean>({ it }) {
                dispatches++
                entered.complete(Unit)
                awaitCancellation()
            }
        }
        entered.await()
        assertTrue(BrokerOrderGuard(prefs).needsCheck.value)
        guard.acknowledge()
        val pending = runCatching { guard.dispatch<Boolean>({ it }) { dispatches++; true } }
        assertTrue(pending.isFailure)
        first.cancelAndJoin()
        assertTrue(guard.needsCheck.value)
        val restarted = BrokerOrderGuard(prefs)
        assertTrue(runCatching { restarted.dispatch<Boolean>({ it }) { dispatches++; true } }.isFailure)
        assertEquals(1, dispatches)
        restarted.acknowledge()
        assertTrue(restarted.dispatch<Boolean>({ it }) { dispatches++; true })
        assertEquals(2, dispatches)
        assertFalse(BrokerOrderGuard(prefs).needsCheck.value)
        assertTrue(prefs.all.isEmpty())
    }

    @Test
    fun unverifiedReceiptStopsTradingButExplicitRefusalAllowsNewReview(): Unit = runBlocking {
        val prefs = context.getSharedPreferences("guard_" + UUID.randomUUID(), Context.MODE_PRIVATE)
        val guard = BrokerOrderGuard(prefs)
        runCatching {
            guard.dispatch<Boolean>({ it }) { throw BrokerApiException("IBKR_ORDER_REJECTED", "rejected") }
        }
        assertFalse(guard.needsCheck.value)
        guard.dispatch<Boolean>({ it }) { false }
        assertTrue(guard.needsCheck.value)
        guard.acknowledge()
        runCatching { guard.dispatch<Boolean>({ it }) { throw java.net.SocketTimeoutException() } }
        assertTrue(guard.needsCheck.value)
        assertTrue(localizedBrokerStatusMessage("UNVERIFIED_RECONCILE_REQUIRED", 0, true).contains("核对"))
        assertFalse(localizedBrokerStatusMessage("UNVERIFIED_RECONCILE_REQUIRED", 0, false).contains("retry"))
    }

    @Test
    fun switchingCredentialsClearsPreviouslyAuthorizedSession(): Unit = runBlocking {
        val client = schwab()
        assertTrue(client.getConnectionStatus().connected)
        client.saveClientCredentials("replacement-client", "replacement-secret")
        assertFalse(client.getConnectionStatus().connected)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun draftCannotUseUnlistedOrAmbiguousAccount() {
        val vm = viewModel()
        val initial = BrokerConnectUiState()
        assertTrue(initial.brokerReadOnlyLock)
        val account = BrokerAccountSnapshot(
            BrokerProviderId.IBKR_LIVE, draft.accountId, accountName = "test", fetchedAtUtc = "2026-03-10T15:00:00Z",
        )
        val verified = initial.copy(ibkrLiveAccounts = listOf(account))
        assertTrue(vm.isCurrentAccount(verified, draft))
        val schwab = verified.copy(orderDraft = draft.copy(provider = BrokerProviderId.SCHWAB, accountId = "SCHWAB_HASH"))
        assertEquals("U01", schwab.ibkrOrderAccount())
        val multiple = schwab.copy(ibkrLiveAccounts = listOf(account, account.copy(accountId = "U02")))
        assertNull(multiple.ibkrOrderAccount())
        assertEquals("U02", multiple.copy(ibkrLiveConfig = IbkrLiveConfig(accountId = "U02")).ibkrOrderAccount())
        assertNull(multiple.copy(orderDraft = draft.copy(accountId = "expired")).ibkrOrderAccount())
        assertEquals("U01", multiple.copy(orderDraft = draft).ibkrOrderAccount())
        assertFalse(vm.isCurrentAccount(initial, draft))
        assertFalse(vm.isCurrentAccount(verified, draft.copy(accountId = "U02")))
        assertFalse(vm.isCurrentAccount(verified, draft.copy(provider = BrokerProviderId.SCHWAB)))
        assertFalse(vm.isCurrentAccount(verified.copy(ibkrLiveAccounts = listOf(account, account)), draft))
    }

    @Test
    fun snapshotRequiresMatchingPreviewAndLockClearsFlexData(): Unit = runBlocking {
        val vm = viewModel()
        @Suppress("UNCHECKED_CAST")
        val state = BrokerConnectViewModel::class.java.getDeclaredField("_uiState")
            .apply { isAccessible = true }.get(vm) as MutableStateFlow<BrokerConnectUiState>
        val item = BrokerPositionItem(
            symbol = "AAPL", assetName = "AAPL", assetType = "EQUITY",
            quantityScaled = 100_000_000L, averagePriceScaled = 100_000_000L,
        )
        val account = BrokerAccountSnapshot(
            BrokerProviderId.IBKR_FLEX, "U01", accountName = "test", positions = listOf(item),
            fetchedAtUtc = "2026-03-10T15:00:00Z",
        )
        state.value = state.value.copy(ibkrAccount = account)
        val error = runCatching { vm.importBrokerSnapshotToLedgerSync(BrokerProviderId.IBKR_FLEX, true) }.exceptionOrNull()
        assertEquals("SNAPSHOT_STALE", (error as? BrokerApiException)?.errorCode)
        state.value = state.value.copy(ibkrAccount = account.copy(positions = listOf(item, item)))
        assertEquals("SNAPSHOT_REVIEW_REQUIRED", vm.brokerImportBlock(BrokerProviderId.IBKR_FLEX, snapshot = true))
        vm.revokeSensitiveStateOnLock()
        assertNull(state.value.ibkrAccount)
        assertTrue(state.value.ibkrTransactions.isEmpty())
    }
}
