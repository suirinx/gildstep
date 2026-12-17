package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerOrderTif
import io.github.suirinx.gildstep.broker.BrokerOrderType
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerReadOnlyLockedException
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConnectionMode
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.viewmodel.BrokerConnectTab
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Round 7.3 Wave 2 unit tests:
 * - Schwab equity order JSON serialization (`MARKET`/`LIMIT`/`STOP`/`STOP_LIMIT`),
 *   read-only lock hard-blocking `placeOrder`/`replaceOrder`/`cancelOrder`, and unlocked
 *   order placement + replacement returning `BrokerOrderReceipt` with Location `orderId`.
 * - Dual-mode IBKR Live client (`AndroidIbkrLiveClient`):
 *   - Strict SSRF guard (`validateGatewayBaseUrl` blocking public hosts & plaintext HTTP;
 *     allowing `localhost`, RFC1918 LAN, Tailscale CGNAT/ULA, `.local`, `.ts.net`; and
 *     `NetworkPolicies.BROKER_API_POLICY` allowing `https://api.ibkr.com/v1/api`).
 *   - RS256 `private_key_jwt` assertion construction & cryptographic signature verification.
 *   - End-to-end OAuth 2.0 Direct token exchange, `whatif` preview, `placeOrder` -> `replyId`
 *     -> `confirmOrderReply` -> `cancelOrder` against `MockWebServer`, plus `READ_ONLY_LOCKED` gate.
 * - `BrokerConnectViewModel` read-only lock toggle, `prefillOrderDraft`, preview/submit gating,
 *   and Privacy Canary `8362517` zero-leak error mapping.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Round73BrokerTradingAndroidTest {

    private lateinit var context: Context
    private lateinit var server: MockWebServer
    private lateinit var cipher: InMemorySecretCipher
    private val json = Json { ignoreUnknownKeys = true }

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        context.getSharedPreferences("gildstep_ibkr_live_secrets", Context.MODE_PRIVATE)
            .edit().clear().commit()
        cipher = InMemorySecretCipher()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
        context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        context.getSharedPreferences("gildstep_ibkr_live_secrets", Context.MODE_PRIVATE)
            .edit().clear().commit()
    }

    private fun generateTestRsaKeyPairPem(): Pair<java.security.PublicKey, String> {
        val kpg = KeyPairGenerator.getInstance("RSA")
        kpg.initialize(2048)
        val kp = kpg.generateKeyPair()
        val pkcs8B64 = Base64.getMimeEncoder(64, "\n".toByteArray())
            .encodeToString(kp.private.encoded)
        val pem = "-----BEGIN PRIVATE KEY-----\n$pkcs8B64\n-----END PRIVATE KEY-----"
        return kp.public to pem
    }

    @Test
    fun schwabBuildEquityOrderJsonSupportsAllOrderTypesAndValidatesInputs() {
        val schwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )

        // 1. MARKET
        val marketJson = json.parseToJsonElement(
            schwab.buildSchwabEquityOrderJson(
                BrokerOrderDraft(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH1",
                    symbol = "aapl",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.MARKET,
                    quantityDecimal = "5",
                    tif = BrokerOrderTif.DAY,
                ),
            ),
        ).jsonObject
        assertEquals("MARKET", marketJson["orderType"]?.jsonPrimitive?.content)
        assertEquals("DAY", marketJson["duration"]?.jsonPrimitive?.content)
        assertEquals("NORMAL", marketJson["session"]?.jsonPrimitive?.content)
        assertEquals("SINGLE", marketJson["orderStrategyType"]?.jsonPrimitive?.content)
        assertNull(marketJson["price"])
        assertNull(marketJson["stopPrice"])
        val leg0 = marketJson["orderLegCollection"]!!.jsonArray[0].jsonObject
        assertEquals("BUY", leg0["instruction"]?.jsonPrimitive?.content)
        assertEquals("AAPL", leg0["instrument"]!!.jsonObject["symbol"]?.jsonPrimitive?.content)

        // 2. LIMIT + GTC
        val limitJson = json.parseToJsonElement(
            schwab.buildSchwabEquityOrderJson(
                BrokerOrderDraft(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH1",
                    symbol = "NVDA",
                    side = BrokerOrderSide.SELL,
                    orderType = BrokerOrderType.LIMIT,
                    quantityDecimal = "10",
                    limitPriceDecimal = "142.50",
                    tif = BrokerOrderTif.GTC,
                ),
            ),
        ).jsonObject
        assertEquals("LIMIT", limitJson["orderType"]?.jsonPrimitive?.content)
        assertEquals("GOOD_TILL_CANCEL", limitJson["duration"]?.jsonPrimitive?.content)
        assertEquals(142.50, limitJson["price"]!!.jsonPrimitive.content.toDouble(), 0.0001)
        assertNull(limitJson["stopPrice"])

        // 3. STOP
        val stopJson = json.parseToJsonElement(
            schwab.buildSchwabEquityOrderJson(
                BrokerOrderDraft(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH1",
                    symbol = "MSFT",
                    side = BrokerOrderSide.SELL,
                    orderType = BrokerOrderType.STOP,
                    quantityDecimal = "2",
                    stopPriceDecimal = "395.00",
                    tif = BrokerOrderTif.DAY,
                ),
            ),
        ).jsonObject
        assertEquals("STOP", stopJson["orderType"]?.jsonPrimitive?.content)
        assertEquals(395.00, stopJson["stopPrice"]!!.jsonPrimitive.content.toDouble(), 0.0001)
        assertNull(stopJson["price"])

        // 4. STOP_LIMIT
        val stopLimitJson = json.parseToJsonElement(
            schwab.buildSchwabEquityOrderJson(
                BrokerOrderDraft(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH1",
                    symbol = "SPY",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.STOP_LIMIT,
                    quantityDecimal = "3",
                    limitPriceDecimal = "585.25",
                    stopPriceDecimal = "584.00",
                    tif = BrokerOrderTif.GTC,
                ),
            ),
        ).jsonObject
        assertEquals("STOP_LIMIT", stopLimitJson["orderType"]?.jsonPrimitive?.content)
        assertEquals(585.25, stopLimitJson["price"]!!.jsonPrimitive.content.toDouble(), 0.0001)
        assertEquals(584.00, stopLimitJson["stopPrice"]!!.jsonPrimitive.content.toDouble(), 0.0001)

        // 5. Missing limit price for LIMIT order must fail validation
        try {
            schwab.buildSchwabEquityOrderJson(
                BrokerOrderDraft(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH1",
                    symbol = "AAPL",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.LIMIT,
                    quantityDecimal = "1",
                    limitPriceDecimal = "",
                ),
            )
            fail("Expected BrokerApiException when LIMIT price is missing")
        } catch (e: BrokerApiException) {
            assertEquals("INVALID_ORDER", e.errorCode)
        }
    }

    @Test
    fun schwabReadOnlyLockBlocksOrderMutationsAndUnlockedSubmitsReceipt(): Unit = runBlocking {
        var readOnlyLocked = true
        val recorded = mutableListOf<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                recorded += "${request.method} ${request.path}"
                return when {
                    request.path == "/v1/oauth/token" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"access_token":"tok_live_1","refresh_token":"ref_1","expires_in":1800}""")
                    request.method == "POST" && request.path == "/trader/v1/accounts/HASH001/orders" -> MockResponse()
                        .setResponseCode(201)
                        .addHeader("Location", "https://api.schwabapi.com/trader/v1/accounts/HASH001/orders/777888")
                    request.method == "PUT" && request.path == "/trader/v1/accounts/HASH001/orders/777888" -> MockResponse()
                        .setResponseCode(201)
                        .addHeader("Location", "https://api.schwabapi.com/trader/v1/accounts/HASH001/orders/777999")
                    request.method == "DELETE" && request.path == "/trader/v1/accounts/HASH001/orders/777999" -> MockResponse()
                        .setResponseCode(200)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val schwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { readOnlyLocked },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        schwab.saveClientCredentials("cid-test", "csec-test")
        schwab.exchangeAuthorizationCode("auth-code-1")
        recorded.clear()

        val draft = BrokerOrderDraft(
            provider = BrokerProviderId.SCHWAB,
            accountId = "HASH001",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "4",
            limitPriceDecimal = "220.50",
            tif = BrokerOrderTif.DAY,
        )

        // When locked: preview works with canSubmit=false, and place/replace/cancel ALL throw BEFORE network
        val lockedPreview = schwab.previewOrder("HASH001", draft)
        assertFalse(lockedPreview.canSubmit)
        assertEquals(882.0, lockedPreview.estimatedTotalUsd!!, 0.01)

        try {
            schwab.placeOrder("HASH001", draft)
            fail("Expected BrokerReadOnlyLockedException on placeOrder when locked")
        } catch (_: BrokerReadOnlyLockedException) {
            // expected
        }
        try {
            schwab.replaceOrder("HASH001", "777888", draft)
            fail("Expected BrokerReadOnlyLockedException on replaceOrder when locked")
        } catch (_: BrokerReadOnlyLockedException) {
            // expected
        }
        try {
            schwab.cancelOrder("HASH001", "777888")
            fail("Expected BrokerReadOnlyLockedException on cancelOrder when locked")
        } catch (_: BrokerReadOnlyLockedException) {
            // expected
        }
        assertTrue("Zero HTTP requests must be sent while read-only lock is ON", recorded.isEmpty())

        // Unlock -> preview canSubmit=true, placeOrder + replaceOrder + cancelOrder succeed
        readOnlyLocked = false
        val unlockedPreview = schwab.previewOrder("HASH001", draft)
        assertTrue(unlockedPreview.canSubmit)

        val receipt = schwab.placeOrder("HASH001", draft)
        assertEquals(BrokerProviderId.SCHWAB, receipt.provider)
        assertEquals("777888", receipt.orderId)
        assertEquals("SUBMITTED", receipt.status)
        assertEquals("AAPL", receipt.symbol)

        val replaced = schwab.replaceOrder("HASH001", "777888", draft.copy(limitPriceDecimal = "221.00"))
        assertEquals("777999", replaced.orderId)
        assertEquals("REPLACED", replaced.status)

        schwab.cancelOrder("HASH001", "777999")
        assertEquals(
            listOf(
                "POST /trader/v1/accounts/HASH001/orders",
                "PUT /trader/v1/accounts/HASH001/orders/777888",
                "DELETE /trader/v1/accounts/HASH001/orders/777999",
            ),
            recorded,
        )
    }

    @Test
    fun ibkrLiveSsrfGuardAndBrokerApiPolicyEnforceStrictBoundaries() {
        // Official IBKR OAuth2 Web API host is allowlisted in BROKER_API_POLICY
        NetworkPolicies.assertOutboundUrl(
            NetworkPolicyId.BROKER_API_POLICY,
            "https://api.ibkr.com/v1/api/iserver/auth/status",
        )
        NetworkPolicies.assertOutboundUrl(
            NetworkPolicyId.BROKER_API_POLICY,
            "https://api.ibkr.com/oauth2/api/v1/token",
        )

        // Allowed local / RFC1918 / Tailscale / .local / .ts.net HTTPS gateway URLs
        val allowedGateways = listOf(
            "https://localhost:5000",
            "https://127.0.0.1:5000/",
            "https://192.168.1.42:5000",
            "https://10.0.0.8:5000",
            "https://172.16.4.20:5000",
            "https://100.88.12.34:5000",
            "https://mac-mini.local:5000",
            "https://home-gateway.ts.net:5000",
        )
        for (okUrl in allowedGateways) {
            val normalized = AndroidIbkrLiveClient.validateGatewayBaseUrl(okUrl, allowLoopbackForTest = false)
            assertFalse("Trailing slash should be stripped", normalized.endsWith("/"))
        }

        // Blocked public hosts, plaintext HTTP, embedded creds, wildcard hosts
        val blockedGateways = listOf(
            "https://evil.example.com:5000",
            "https://8.8.8.8:5000",
            "https://1.1.1.1:5000",
            "http://192.168.1.42:5000",
            "http://localhost:5000",
            "https://user:pass@192.168.1.42:5000",
            "https://0.0.0.0:5000",
            "https://api.ibkr.com:5000",
        )
        for (badUrl in blockedGateways) {
            try {
                AndroidIbkrLiveClient.validateGatewayBaseUrl(badUrl, allowLoopbackForTest = false)
                fail("Expected SSRF_BLOCKED for $badUrl")
            } catch (e: BrokerApiException) {
                assertEquals("SSRF_BLOCKED", e.errorCode)
            }
        }
    }

    @Test
    fun ibkrRs256ClientAssertionProducesValidCryptographicallyVerifiableJwt() {
        val (publicKey, privateKeyPem) = generateTestRsaKeyPairPem()
        val jwt = AndroidIbkrLiveClient.buildRs256ClientAssertion(
            clientId = "ibkr-client-42",
            keyId = "kid-2026-main",
            privateKeyPem = privateKeyPem,
            audienceUrl = AndroidIbkrLiveClient.DEFAULT_OAUTH_TOKEN_URL,
            nowEpochSec = 1_765_000_000L,
            jti = "test-jti-001",
        )
        val parts = jwt.split(".")
        assertEquals(3, parts.size)

        val urlDecoder = Base64.getUrlDecoder()
        val header = json.parseToJsonElement(String(urlDecoder.decode(parts[0]), Charsets.UTF_8)).jsonObject
        val payload = json.parseToJsonElement(String(urlDecoder.decode(parts[1]), Charsets.UTF_8)).jsonObject

        assertEquals("RS256", header["alg"]?.jsonPrimitive?.content)
        assertEquals("JWT", header["typ"]?.jsonPrimitive?.content)
        assertEquals("kid-2026-main", header["kid"]?.jsonPrimitive?.content)

        assertEquals("ibkr-client-42", payload["iss"]?.jsonPrimitive?.content)
        assertEquals("ibkr-client-42", payload["sub"]?.jsonPrimitive?.content)
        assertEquals(AndroidIbkrLiveClient.DEFAULT_OAUTH_TOKEN_URL, payload["aud"]?.jsonPrimitive?.content)
        assertEquals("test-jti-001", payload["jti"]?.jsonPrimitive?.content)
        assertEquals("1765000000", payload["iat"]?.jsonPrimitive?.content)
        assertEquals("1765000300", payload["exp"]?.jsonPrimitive?.content)

        // Verify cryptographic RS256 signature using public key
        val verifier = Signature.getInstance("SHA256withRSA")
        verifier.initVerify(publicKey)
        verifier.update("${parts[0]}.${parts[1]}".toByteArray(Charsets.UTF_8))
        val sigBytes = urlDecoder.decode(parts[2])
        assertTrue("RS256 signature must verify against generated RSA public key", verifier.verify(sigBytes))
    }

    @Test
    fun ibkrOAuth2DirectFlowWhatIfPlaceReplyConfirmCancelAndReadOnlyGuard(): Unit = runBlocking {
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var readOnlyLocked = true
        var lastTokenAssertion: String? = null

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/oauth2/api/v1/token" -> {
                        val body = request.body.readUtf8()
                        lastTokenAssertion = body
                        MockResponse().setResponseCode(200)
                            .setBody("""{"access_token":"ibkr_bearer_tok","expires_in":3600}""")
                    }
                    path == "/v1/api/iserver/auth/status" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"authenticated":true,"competing":false,"connected":true}""")
                    path.startsWith("/v1/api/iserver/secdef/search") -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""[{"conid":"265598","symbol":"AAPL","sections":[{"secType":"STK"}]}]""")
                    path == "/v1/api/iserver/account/U1234567/orders/whatif" -> MockResponse()
                        .setResponseCode(200)
                        .setBody(
                            """{
                                "amount":{"amount":"2250.00","commission":"1.00","total":"2251.00"},
                                "warn":"Order will use margin if cash settles T+1"
                            }""",
                        )
                    request.method == "POST" && path == "/v1/api/iserver/account/U1234567/orders" -> MockResponse()
                        .setResponseCode(200)
                        .setBody(
                            """[{
                                "id":"reply-abc-99",
                                "message":["Price exceeds 3% away from market. Confirm?"]
                            }]""",
                        )
                    request.method == "POST" && path == "/v1/api/iserver/reply/reply-abc-99" -> MockResponse()
                        .setResponseCode(200)
                        .setBody(
                            """[{
                                "order_id":"90045678",
                                "order_status":"Submitted"
                            }]""",
                        )
                    request.method == "DELETE" && path == "/v1/api/iserver/account/U1234567/order/90045678" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"msg":"Request was submitted to cancel order."}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val baseRoot = server.url("").toString().trimEnd('/')
        val ibkr = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { readOnlyLocked },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        ibkr.saveConfig(
            config = IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                oauthClientId = "ibkr-oauth-client",
                oauthKeyId = "ibkr-kid-1",
                accountId = "U1234567",
            ),
            privateKeyPem = privateKeyPem,
        )

        // Verify private key PEM is encrypted at rest (no plaintext PEM header in SharedPreferences)
        val rawPrefs = context.getSharedPreferences("gildstep_ibkr_live_secrets", Context.MODE_PRIVATE).all
        val allValues = rawPrefs.values.joinToString("\n")
        assertFalse("Private key PEM must never be stored in plaintext", allValues.contains("BEGIN PRIVATE KEY"))
        assertTrue(ibkr.hasPrivateKeyConfigured())

        // Auth check triggers RS256 private_key_jwt token exchange
        val authStatus = ibkr.checkAuthStatus()
        assertTrue(authStatus.authenticated)
        assertTrue(lastTokenAssertion.orEmpty().contains("client_assertion_type="))
        assertTrue(lastTokenAssertion.orEmpty().contains("client_assertion="))

        val draft = BrokerOrderDraft(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = "U1234567",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10",
            limitPriceDecimal = "225.00",
            tif = BrokerOrderTif.DAY,
        )

        // Locked: what-if preview works with canSubmit=false; placeOrder/confirmOrderReply/cancelOrder fail closed
        val lockedPreview = ibkr.previewOrderWhatIf("U1234567", draft)
        assertFalse(lockedPreview.canSubmit)
        assertEquals(2251.0, lockedPreview.estimatedTotalUsd!!, 0.01)
        assertEquals("1.00", lockedPreview.commissionEstimate)

        try {
            ibkr.placeOrder("U1234567", draft)
            fail("Expected READ_ONLY_LOCKED when readOnlyLocked=true")
        } catch (e: BrokerApiException) {
            assertEquals("READ_ONLY_LOCKED", e.errorCode)
        }
        try {
            ibkr.confirmOrderReply("reply-abc-99", "U1234567", draft)
            fail("Expected READ_ONLY_LOCKED on confirmOrderReply when locked")
        } catch (e: BrokerApiException) {
            assertEquals("READ_ONLY_LOCKED", e.errorCode)
        }
        try {
            ibkr.cancelOrder("U1234567", "90045678")
            fail("Expected READ_ONLY_LOCKED on cancelOrder when locked")
        } catch (e: BrokerApiException) {
            assertEquals("READ_ONLY_LOCKED", e.errorCode)
        }

        // Unlock -> whatif canSubmit=true, placeOrder returns replyId, confirmOrderReply returns orderId, cancel succeeds
        readOnlyLocked = false
        val unlockedPreview = ibkr.previewOrderWhatIf("U1234567", draft)
        assertTrue(unlockedPreview.canSubmit)

        val pendingReceipt = ibkr.placeOrder("U1234567", draft)
        assertEquals("CONFIRMATION_REQUIRED", pendingReceipt.status)
        assertEquals("reply-abc-99", pendingReceipt.replyId)
        assertTrue(pendingReceipt.replyMessage.orEmpty().contains("3%"))

        val confirmedReceipt = ibkr.confirmOrderReply("reply-abc-99", "U1234567", draft)
        assertEquals("90045678", confirmedReceipt.orderId)
        assertEquals("Submitted", confirmedReceipt.status)
        assertNull(confirmedReceipt.replyId)

        ibkr.cancelOrder("U1234567", "90045678")
    }

    private suspend fun waitUntil(timeoutMs: Long = 3_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            if (predicate()) return
            delay(25)
        }
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun brokerConnectViewModelToggleReadOnlyPrefillGatingAndPrivacyCanaryZeroLeak(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(8)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "test_r73_broker_$suffix.db",
            cacheDbName = "test_r73_cache_$suffix.db",
            secretCipher = cipher,
        )
        // Warm SQLite schema & preferences before ViewModel starts
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)
        waitUntil { !vm.uiState.value.isBusy }

        // Default safety lock is ON
        vm.toggleReadOnlyLock(locked = true)
        waitUntil { vm.uiState.value.brokerReadOnlyLock && vm.uiState.value.statusCode == "READ_ONLY_LOCK_ON" }
        assertTrue(vm.uiState.value.brokerReadOnlyLock)

        // Prefill switches directly to LIVE_TRADE tab with normalized uppercase ticker
        vm.prefillOrderDraft(symbol = "tsla", side = BrokerOrderSide.SELL)
        assertEquals(BrokerConnectTab.LIVE_TRADE, vm.uiState.value.activeTab)
        assertEquals("TSLA", vm.uiState.value.orderDraft.symbol)
        assertEquals(BrokerOrderSide.SELL, vm.uiState.value.orderDraft.side)

        // Submitting while locked is hard-blocked
        vm.submitLiveOrder()
        assertEquals("ORDER_LIMIT_ZERO_LOCKED", vm.uiState.value.statusCode)

        // Unlock -> submitting without preview is blocked
        vm.toggleReadOnlyLock(locked = false)
        waitUntil { !vm.uiState.value.brokerReadOnlyLock }
        assertFalse(vm.uiState.value.brokerReadOnlyLock)
        vm.submitLiveOrder()
        assertEquals("ORDER_PREVIEW_REQUIRED", vm.uiState.value.statusCode)

        // Privacy Canary 8362517: invalid gateway URL containing canary digits must NEVER echo canary in statusCode
        vm.saveIbkrLiveConfig(
            config = IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                gatewayBaseUrl = "https://evil-8362517.example.com:5000",
            ),
            privateKeyPem = null,
        )
        waitUntil { !vm.uiState.value.isBusy && vm.uiState.value.statusCode == "SSRF_BLOCKED" }
        val code = vm.uiState.value.statusCode.orEmpty()
        assertEquals("SSRF_BLOCKED", code)
        assertFalse("Privacy canary 8362517 must NEVER leak into ViewModel statusCode", code.contains("8362517"))

        // Restore default safety lock ON so test leaves DB clean
        vm.toggleReadOnlyLock(locked = true)
        waitUntil { vm.uiState.value.brokerReadOnlyLock }
        assertTrue(vm.uiState.value.brokerReadOnlyLock)
    }
}
