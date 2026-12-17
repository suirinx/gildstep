package io.github.suirinx.gildstep

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderReceipt
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerOrderTif
import io.github.suirinx.gildstep.broker.BrokerOrderType
import io.github.suirinx.gildstep.broker.BrokerParsingUtils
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
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.UUID
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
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

        // Blocked public hosts, plaintext HTTP, embedded creds, wildcard hosts, bare suffixes, query/fragment
        val blockedGateways = listOf(
            "https://evil.example.com:5000",
            "https://8.8.8.8:5000",
            "https://1.1.1.1:5000",
            "http://192.168.1.42:5000",
            "http://localhost:5000",
            "https://user:pass@192.168.1.42:5000",
            "https://0.0.0.0:5000",
            "https://api.ibkr.com:5000",
            "https://.local:5000",
            "https://.ts.net:5000",
            "https://192.168.1.42:5000?foo=bar",
            "https://192.168.1.42:5000#frag",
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
                        .setBody("""[{"conid":"265598","symbol":"AAPL","description":"NASDAQ","currency":"USD","sections":[{"secType":"STK","exchange":"NASDAQ"}]}]""")
                    path == "/v1/api/iserver/account/orders" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"orders":[{"orderId":"90045678","acct":"U1234567","ticker":"AAPL","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":10,"filledQuantity":0}]}""")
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
            allowUnverifiedOAuth2ForTest = true,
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
        // Warm writable SQLite schema & preferences before ViewModel starts
        container.ledgerDbHelper.writableDatabase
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

    @Test
    fun brokerRemediationStrictDecimalIbkrCancelAllMinusOneStpLmtAndOAuth2DirectGate(): Unit = runBlocking {
        // P0-7: Strict live order decimal parser rejects locale commas ("1,5"), spaces, zero, negatives, >4dp, overflow
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("1,5"))
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("1,000"))
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("10 0"))
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("0"))
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("-5"))
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("1.12345"))
        assertNull(BrokerParsingUtils.parseStrictOrderDecimal("1000000001"))
        assertEquals("12.3456", BrokerParsingUtils.parseStrictOrderDecimal("12.3456")?.toPlainString())

        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        val baseRoot = server.url("").toString().trimEnd('/')
        val prodIbkr = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            allowUnverifiedOAuth2ForTest = false,
        )
        prodIbkr.saveConfig(
            config = IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                oauthClientId = "cid-prod",
                oauthKeyId = "kid-prod",
                accountId = "U1234567",
            ),
            privateKeyPem = privateKeyPem,
        )

        // P1-1: Production OAuth2 Direct must fail closed with OAUTH2_DIRECT_UNVERIFIED on mutations
        try {
            prodIbkr.placeOrder(
                "U1234567",
                BrokerOrderDraft(
                    provider = BrokerProviderId.IBKR_LIVE,
                    accountId = "U1234567",
                    symbol = "AAPL",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.LIMIT,
                    quantityDecimal = "5",
                    limitPriceDecimal = "220.00",
                ),
                frozenConid = 265598L,
            )
            fail("Expected OAUTH2_DIRECT_UNVERIFIED in production mode")
        } catch (e: BrokerApiException) {
            assertEquals("OAUTH2_DIRECT_UNVERIFIED", e.errorCode)
        }

        // Switch to test-enabled Gateway/IBKR to test P0-3 (-1 cancel-all), P1-2 (STP/STP LMT), and P0-11 pinned cert
        val gwIbkr = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            allowUnverifiedOAuth2ForTest = true,
        )

        // P0-3: Reject IBKR cancel-all `-1`, `0`, and non-numeric orderId BEFORE any HTTP request
        for (badId in listOf("-1", "0", "abc", "12-34", "")) {
            try {
                gwIbkr.cancelOrder("U1234567", badId)
                fail("Expected INVALID_ORDER_ID for '$badId'")
            } catch (e: BrokerApiException) {
                assertEquals("INVALID_ORDER_ID", e.errorCode)
            }
        }

        // P1-2: STP uses `price = stopPrice`, STOP_LIMIT uses `orderType = "STP LMT"`, `price = limitPrice`, `auxPrice = stopPrice`
        val stpObj = json.parseToJsonElement(
            gwIbkr.buildIbkrOrdersBody(
                accountId = "U1234567",
                conid = 265598L,
                draft = BrokerOrderDraft(
                    provider = BrokerProviderId.IBKR_LIVE,
                    accountId = "U1234567",
                    symbol = "AAPL",
                    side = BrokerOrderSide.SELL,
                    orderType = BrokerOrderType.STOP,
                    quantityDecimal = "4",
                    stopPriceDecimal = "210.50",
                ),
            ),
        ).jsonObject["orders"]!!.jsonArray[0].jsonObject
        assertEquals("STP", stpObj["orderType"]?.jsonPrimitive?.content)
        assertEquals(210.5, stpObj["price"]!!.jsonPrimitive.content.toDouble(), 0.0001)
        assertNull(stpObj["auxPrice"])

        val stpLmtObj = json.parseToJsonElement(
            gwIbkr.buildIbkrOrdersBody(
                accountId = "U1234567",
                conid = 265598L,
                draft = BrokerOrderDraft(
                    provider = BrokerProviderId.IBKR_LIVE,
                    accountId = "U1234567",
                    symbol = "AAPL",
                    side = BrokerOrderSide.SELL,
                    orderType = BrokerOrderType.STOP_LIMIT,
                    quantityDecimal = "4",
                    limitPriceDecimal = "209.25",
                    stopPriceDecimal = "210.50",
                ),
            ),
        ).jsonObject["orders"]!!.jsonArray[0].jsonObject
        assertEquals("STP LMT", stpLmtObj["orderType"]?.jsonPrimitive?.content)
        assertEquals(209.25, stpLmtObj["price"]!!.jsonPrimitive.content.toDouble(), 0.0001)
        assertEquals(210.5, stpLmtObj["auxPrice"]!!.jsonPrimitive.content.toDouble(), 0.0001)

        // P0-11: Self-signed LAN gateway WITHOUT 64-hex pinned SHA-256 MUST fail closed
        try {
            gwIbkr.saveConfig(
                IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                    gatewayBaseUrl = "https://192.168.1.50:5000",
                    allowSelfSignedLanCert = true,
                    pinnedCertSha256 = "",
                ),
            )
            fail("Expected IBKR_GATEWAY_CERT_UNTRUSTED when allowSelfSignedLanCert=true without pinned SHA-256")
        } catch (e: BrokerApiException) {
            assertEquals("IBKR_GATEWAY_CERT_UNTRUSTED", e.errorCode)
        }

        // P0-11: Pinned leaf TrustManager strictly rejects mismatched cert and accepts exact matching SHA-256
        val fakeCertBytes = "test-gateway-leaf-cert-der-bytes".toByteArray(Charsets.UTF_8)
        val fakeDigest = MessageDigest.getInstance("SHA-256").digest(fakeCertBytes)
        val wrongDigest = MessageDigest.getInstance("SHA-256").digest("different-cert".toByteArray(Charsets.UTF_8))
        val stubCert = object : X509Certificate() {
            override fun getEncoded(): ByteArray = fakeCertBytes
            override fun verify(key: java.security.PublicKey?) = Unit
            override fun verify(key: java.security.PublicKey?, sigProvider: String?) = Unit
            override fun toString(): String = "StubCert"
            override fun getPublicKey(): java.security.PublicKey = generateTestRsaKeyPairPem().first
            override fun hasUnsupportedCriticalExtension(): Boolean = false
            override fun getCriticalExtensionOIDs(): MutableSet<String>? = null
            override fun getNonCriticalExtensionOIDs(): MutableSet<String>? = null
            override fun getExtensionValue(oid: String?): ByteArray? = null
            override fun checkValidity() = Unit
            override fun checkValidity(date: java.util.Date?) = Unit
            override fun getVersion(): Int = 3
            override fun getSerialNumber(): java.math.BigInteger = java.math.BigInteger.ONE
            override fun getIssuerDN(): java.security.Principal = java.security.Principal { "CN=Gateway" }
            override fun getSubjectDN(): java.security.Principal = java.security.Principal { "CN=Gateway" }
            override fun getNotBefore(): java.util.Date = java.util.Date(0)
            override fun getNotAfter(): java.util.Date = java.util.Date(Long.MAX_VALUE)
            override fun getTBSCertificate(): ByteArray = fakeCertBytes
            override fun getSignature(): ByteArray = ByteArray(0)
            override fun getSigAlgName(): String = "SHA256withRSA"
            override fun getSigAlgOID(): String = "1.2.840.113549.1.1.11"
            override fun getSigAlgParams(): ByteArray? = null
            override fun getIssuerUniqueID(): BooleanArray? = null
            override fun getSubjectUniqueID(): BooleanArray? = null
            override fun getKeyUsage(): BooleanArray? = null
            override fun getBasicConstraints(): Int = -1
        }
        val matchingTm = AndroidIbkrLiveClient.createPinnedLeafTrustManager(fakeDigest)
        matchingTm.checkServerTrusted(arrayOf(stubCert), "RSA") // passes!
        val mismatchTm = AndroidIbkrLiveClient.createPinnedLeafTrustManager(wrongDigest)
        try {
            mismatchTm.checkServerTrusted(arrayOf(stubCert), "RSA")
            fail("Expected CertificateException on SHA-256 pin mismatch")
        } catch (_: CertificateException) {
            // expected
        }
    }

    @Test
    fun schwabStateHashIsolationUnverifiedLocAndSqliteSync(): Unit = runBlocking {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path == "/v1/oauth/token" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"access_token":"tok_s2","refresh_token":"ref_s2","expires_in":1800}""")
                    request.path == "/trader/v1/accounts/accountNumbers" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""[{"accountNumber":"11110001","hashValue":"HASH_A"}]""")
                    request.path == "/trader/v1/accounts?fields=positions" -> MockResponse()
                        .setResponseCode(200)
                        .setBody(
                            """[
                                {"securitiesAccount":{"accountNumber":"11110001","currentBalances":{"cashBalance":5000,"liquidationValue":5000}}},
                                {"securitiesAccount":{"accountNumber":"22220002","currentBalances":{"cashBalance":8000,"liquidationValue":8000}}}
                            ]""",
                        )
                    request.method == "POST" && request.path == "/trader/v1/accounts/HASH_A/orders" -> MockResponse()
                        .setResponseCode(201) // Intentionally missing Location header!
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val schwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        schwab.saveClientCredentials("cid-state", "csec-state")

        // P1-6: Schwab OAuth single-use state verification & exact callback path
        schwab.buildAuthorizeUrl(state = "state-xyz-999")
        assertNull(schwab.extractAuthCodeFromCallback("gildstep://other/path?code=abc&state=state-xyz-999", requireStateMatch = true))
        try {
            schwab.extractAuthCodeFromCallback("gildstep://schwab/callback?code=abc&state=WRONG", requireStateMatch = true)
            fail("Expected OAUTH_STATE_MISMATCH on wrong state")
        } catch (e: BrokerApiException) {
            assertEquals("OAUTH_STATE_MISMATCH", e.errorCode)
        }
        val code = schwab.extractAuthCodeFromCallback("gildstep://schwab/callback?code=auth_ok_1&state=state-xyz-999", requireStateMatch = true)
        assertEquals("auth_ok_1", code)
        // Replay with same state must fail because pending state is single-use!
        try {
            schwab.extractAuthCodeFromCallback("gildstep://schwab/callback?code=auth_ok_1&state=state-xyz-999", requireStateMatch = true)
            fail("Expected OAUTH_STATE_MISMATCH on single-use state replay")
        } catch (e: BrokerApiException) {
            assertEquals("OAUTH_STATE_MISMATCH", e.errorCode)
        }

        schwab.exchangeAuthorizationCode(code!!)
        // P0-6: Per-account hash isolation (account 22220002 has NO hash -> must stay "", NEVER inherit HASH_A!)
        schwab.fetchAccountNumbers()
        val accounts = schwab.fetchAccountsWithPositions()
        assertEquals(2, accounts.size)
        assertEquals("HASH_A", accounts[0].accountHash)
        assertEquals("", accounts[1].accountHash)

        // P1-5: Missing Location header on typed placeOrder returns UNVERIFIED_RECONCILE_REQUIRED (no fake orderId!)
        val unverifiedReceipt = schwab.placeOrder(
            accountHash = "HASH_A",
            draft = BrokerOrderDraft(
                provider = BrokerProviderId.SCHWAB,
                accountId = "HASH_A",
                symbol = "AAPL",
                side = BrokerOrderSide.BUY,
                orderType = BrokerOrderType.LIMIT,
                quantityDecimal = "2",
                limitPriceDecimal = "220.00",
            ),
        )
        assertEquals("UNVERIFIED_RECONCILE_REQUIRED", unverifiedReceipt.status)
        assertEquals("", unverifiedReceipt.orderId)

        // P1 #9 + P1 #11 + SQLITE: SUBMITTED receipt MUST be rejected; verified FILLED succeeds and emits canonical op metadata!
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r73_$suffix.db",
            cacheDbName = "r73c_$suffix.db",
            secretCipher = cipher,
        )
        // Open writable SQLite DB first so Robolectric initializes schema-v1.sql + WAL cleanly
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)
        val unverifiedSubmitted = BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB,
            accountId = "HASH_A",
            orderId = "90012345",
            status = "SUBMITTED",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "2",
            submittedAtUtc = "2026-03-10T15:00:00Z",
        )
        try {
            vm.recordExecutedOrderToLedgerSync(unverifiedSubmitted)
            fail("Expected EXECUTION_NOT_FILLED when attempting to auto-book unverified SUBMITTED receipt")
        } catch (e: BrokerApiException) {
            assertEquals("EXECUTION_NOT_FILLED", e.errorCode)
        }

        val filledReceiptA = unverifiedSubmitted.copy(
            status = "FILLED",
            filledQuantityDecimal = "2",
            avgFillPriceDecimal = "220.50",
            fillDateIso = "2026-03-10",
            executionId = "90012345",
        )
        val firstInserted = vm.recordExecutedOrderToLedgerSync(filledReceiptA)
        assertTrue("First verified FILLED ledger booking must succeed under schema-v1.sql CHECK(source='sync')", firstInserted)

        // Verify persisted row directly in SQLite `ledger_events`
        val db = container.ledgerDbHelper.readableDatabase
        db.rawQuery(
            "SELECT source, institution_code, external_account_ref, broker_order_id FROM ledger_events WHERE broker_order_id = ? AND materialized_status = 'active'",
            arrayOf("90012345"),
        ).use { c ->
            assertTrue("Expected persisted ledger_events row", c.moveToFirst())
            assertEquals("sync", c.getString(0))
            assertEquals("schwab", c.getString(1))
            assertEquals("HASH_A", c.getString(2))
            assertEquals("90012345", c.getString(3))
        }

        // P1 #11: Verify canonical `ledger_operations.payload_json` includes institutionCode, externalAccountRef, brokerOrderId!
        db.rawQuery(
            "SELECT payload_json FROM ledger_operations ORDER BY rowid DESC LIMIT 1",
            emptyArray(),
        ).use { c ->
            assertTrue("Expected persisted ledger_operations row", c.moveToFirst())
            val payloadJson = c.getString(0)
            assertTrue("Canonical payload must include institutionCode", payloadJson.contains("\"institutionCode\":\"schwab\""))
            assertTrue("Canonical payload must include externalAccountRef", payloadJson.contains("\"externalAccountRef\":\"HASH_A\""))
            assertTrue("Canonical payload must include brokerOrderId", payloadJson.contains("\"brokerOrderId\":\"90012345\""))
        }

        // Second booking of same (inst, extAcct, brokerOrderId) MUST be idempotent (returns false, zero duplicate row!)
        val secondInserted = vm.recordExecutedOrderToLedgerSync(filledReceiptA)
        assertFalse("Duplicate broker_order_id on same account must be skipped idempotently", secondInserted)

        // P1 #10: SAME brokerOrderId on a DIFFERENT account (HASH_B) MUST create a separate mapped account & book cleanly!
        val filledReceiptB = filledReceiptA.copy(accountId = "HASH_B")
        val secondAccountInserted = vm.recordExecutedOrderToLedgerSync(filledReceiptB)
        assertTrue("Same brokerOrderId on distinct account HASH_B must NOT collide with HASH_A", secondAccountInserted)
        db.rawQuery(
            "SELECT COUNT(DISTINCT external_account_ref) FROM ledger_events WHERE broker_order_id = ? AND materialized_status = 'active'",
            arrayOf("90012345"),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(2, c.getInt(0))
        }
        val mappedBrokerAccounts = container.accountRepo.listAccounts(includeArchived = false)
            .filter { it.notes.orEmpty().contains("externalAccountRef:schwab:") }
        assertEquals("Distinct Schwab external accounts HASH_A and HASH_B must map to 2 separate local accounts", 2, mappedBrokerAccounts.size)
    }

    @Test
    fun ibkrStrictContractResolutionMultiAcctCancelWhatIfAndPagination(): Unit = runBlocking {
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var currentSearchResponse = ""
        var currentSecdefInfoResponse = ""
        var currentWhatIfResponse = ""
        val deletedPaths = mutableListOf<String>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_r3","expires_in":3600}""")
                    path.startsWith("/v1/api/iserver/secdef/search") -> MockResponse().setResponseCode(200)
                        .setBody(currentSearchResponse)
                    path.startsWith("/v1/api/iserver/secdef/info") -> MockResponse().setResponseCode(200)
                        .setBody(currentSecdefInfoResponse)
                    path == "/v1/api/iserver/account/U111111/orders/whatif" -> MockResponse().setResponseCode(200)
                        .setBody(currentWhatIfResponse)
                    path == "/v1/api/iserver/account/orders" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """{"orders":[
                                {"orderId":"10001","acct":"U111111","ticker":"AAPL","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":5,"filledQuantity":0},
                                {"orderId":"20002","acct":"U222222","ticker":"MSFT","side":"SELL","orderType":"LMT","status":"Submitted","totalSize":3,"filledQuantity":0}
                            ]}""",
                        )
                    request.method == "DELETE" && path.startsWith("/v1/api/iserver/account/") -> {
                        deletedPaths += path
                        MockResponse().setResponseCode(200).setBody("""{"msg":"cancelled"}""")
                    }
                    path == "/v1/api/portfolio/accounts" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"accountId":"U111111","accountTitle":"IBKR Main","currency":"USD"}]""")
                    path == "/v1/api/portfolio/U111111/summary" -> MockResponse().setResponseCode(200)
                        // Intentionally omit buyingpower to verify honest nullable balance reporting (P1 #26)
                        .setBody("""{"netliquidation":{"amount":50000.0},"totalcashvalue":{"amount":12000.0}}""")
                    path == "/v1/api/portfolio/U111111/positions/0" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"contractDesc":"AAPL","position":10,"mktPrice":220.0,"mktValue":2200.0,"currency":"USD"}]""")
                    path == "/v1/api/portfolio/U111111/positions/1" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"contractDesc":"NVDA","position":5,"mktPrice":130.0,"mktValue":650.0,"currency":"USD"}]""")
                    path == "/v1/api/portfolio/U111111/positions/2" -> MockResponse().setResponseCode(200)
                        .setBody("""[]""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val baseRoot = server.url("").toString().trimEnd('/')
        val ibkr = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            allowUnverifiedOAuth2ForTest = true,
        )
        ibkr.saveConfig(
            IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                oauthClientId = "cid-r3",
                oauthKeyId = "kid-r3",
                accountId = "U111111",
            ),
            privateKeyPem = privateKeyPem,
        )

        // P0 #3: Sole non-US (LSE / GBP) candidate MUST fail closed with CONID_NOT_FOUND
        currentSearchResponse = """[{"conid":"99999","symbol":"VOD","description":"LSE","currency":"GBP","sections":[{"secType":"STK","exchange":"LSE"}]}]"""
        try {
            ibkr.resolveContract("VOD")
            fail("Expected CONID_NOT_FOUND for sole LSE GBP candidate")
        } catch (e: BrokerApiException) {
            assertEquals("CONID_NOT_FOUND", e.errorCode)
        }

        // P0 #3: Candidate missing currency/exchange falls back to /secdef/info; non-USD secdef/info still rejected!
        currentSearchResponse = """[{"conid":"88888","symbol":"SHOP","sections":[{"secType":"STK"}]}]"""
        currentSecdefInfoResponse = """[{"conid":88888,"symbol":"SHOP","secType":"STK","currency":"CAD","listingExchange":"TSX"}]"""
        try {
            ibkr.resolveContract("SHOP")
            fail("Expected CONID_NOT_FOUND for CAD/TSX secdef/info result")
        } catch (e: BrokerApiException) {
            assertEquals("CONID_NOT_FOUND", e.errorCode)
        }

        // P0 #3: Valid US equity verified via /secdef/info succeeds with exact primary exchange & USD
        currentSearchResponse = """[{"conid":"265598","symbol":"AAPL","sections":[{"secType":"STK"}]}]"""
        currentSecdefInfoResponse = """[{"conid":265598,"symbol":"AAPL","secType":"STK","currency":"USD","listingExchange":"NASDAQ"}]"""
        val resolved = ibkr.resolveContract("AAPL")
        assertEquals(265598L, resolved.conid)
        assertEquals("NASDAQ", resolved.exchange)
        assertEquals("USD", resolved.currency)

        // P0 #4: Multi-account cancel rejects wrong account ownership (U111111 trying to cancel U222222's order 20002)
        try {
            ibkr.cancelOrder("U111111", "20002")
            fail("Expected ORDER_ACCOUNT_MISMATCH when cancelling another account's order")
        } catch (e: BrokerApiException) {
            assertEquals("ORDER_ACCOUNT_MISMATCH", e.errorCode)
        }
        assertTrue("Wrong-account cancel must never send DELETE", deletedPaths.isEmpty())

        // Blank accountId also rejected before HTTP
        try {
            ibkr.cancelOrder("   ", "10001")
            fail("Expected INVALID_ACCOUNT_ID for blank account")
        } catch (e: BrokerApiException) {
            assertEquals("INVALID_ACCOUNT_ID", e.errorCode)
        }

        // Matching accountId succeeds
        ibkr.cancelOrder("U222222", "20002")
        assertEquals(listOf("/v1/api/iserver/account/U222222/order/20002"), deletedPaths)

        // P1 #6: Official IBKR What-If currency-formatted strings ("1,977.60 USD", "1.00 USD") + empty amount fail-closed
        val draft = BrokerOrderDraft(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = "U111111",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10",
            limitPriceDecimal = "197.76",
        )
        currentWhatIfResponse = """{"amount":{"amount":"1,977.60 USD","commission":"1.00 USD","total":"1,978.60 USD"},"warning":"Outside RTH"}"""
        val parsedWhatIf = ibkr.previewOrderWhatIf("U111111", draft)
        assertTrue(parsedWhatIf.canSubmit)
        assertFalse(parsedWhatIf.hasBlockingError)
        assertEquals(1977.60, parsedWhatIf.orderAmountUsd!!, 0.01)
        assertEquals(1.00, parsedWhatIf.commissionUsd!!, 0.01)
        assertEquals(1978.60, parsedWhatIf.estimatedTotalUsd!!, 0.01)
        assertTrue(parsedWhatIf.warnings.any { it.contains("Outside RTH") })

        // Empty `amount: {}` MUST fail closed (`hasBlockingError = true`, `canSubmit = false`)
        currentWhatIfResponse = """{"amount":{}}"""
        val emptyWhatIf = ibkr.previewOrderWhatIf("U111111", draft)
        assertTrue("Empty What-If amount must set hasBlockingError=true", emptyWhatIf.hasBlockingError)
        assertFalse("Empty What-If amount must block submit", emptyWhatIf.canSubmit)

        // P1 #14: PrivateGatewayDns rejects public IPs and accepts RFC1918/Tailscale/loopback
        assertTrue(AndroidIbkrLiveClient.isAllowedGatewayInetAddress(java.net.InetAddress.getByName("127.0.0.1")))
        assertTrue(AndroidIbkrLiveClient.isAllowedGatewayInetAddress(java.net.InetAddress.getByName("192.168.1.25")))
        assertTrue(AndroidIbkrLiveClient.isAllowedGatewayInetAddress(java.net.InetAddress.getByName("100.64.10.2")))
        assertFalse(AndroidIbkrLiveClient.isAllowedGatewayInetAddress(java.net.InetAddress.getByName("8.8.8.8")))
        assertFalse(AndroidIbkrLiveClient.isAllowedGatewayInetAddress(java.net.InetAddress.getByName("1.1.1.1")))

        // P1 #26: Multi-page positions pagination & honest nullable buying power (no fake 0 / cash overwrite!)
        val accounts = ibkr.fetchAccountsAndPositions()
        assertEquals(1, accounts.size)
        val acc = accounts.single()
        assertEquals(listOf("AAPL", "NVDA"), acc.positions.map { it.symbol })
        assertTrue(acc.hasNetLiquidation)
        assertTrue(acc.hasCashBalance)
        assertFalse("Missing buyingpower must NOT be faked as cash or 0", acc.hasBuyingPower)
        assertNull(acc.buyingPowerMinorOpt)
    }

    @Test
    fun ibkrSessionRevocationAndChainedReplyFrozenDraftPreservation(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r73s_$suffix.db",
            cacheDbName = "r73sc_$suffix.db",
            secretCipher = cipher,
        )
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)
        waitUntil { !vm.uiState.value.isBusy }

        // P0 #5: Toggling read-only lock or disconnecting revokes sessionVersion cleanly
        val v1 = vm.uiState.value.connectionSessionVersion
        vm.disconnectIbkrLive()
        waitUntil { !vm.uiState.value.isBusy && vm.uiState.value.connectionSessionVersion > v1 }
        val v2 = vm.uiState.value.connectionSessionVersion
        assertTrue("disconnectIbkrLive must increment connectionSessionVersion", v2 > v1)
        assertNull(vm.uiState.value.orderPreview)
        assertNull(vm.uiState.value.pendingIbkrReply)

        // P1 #15: Privacy mask blocks submitLiveOrder, confirmIbkrOrderReply, and cancelLiveOrder at VM level
        vm.toggleReadOnlyLock(false)
        waitUntil { !vm.uiState.value.brokerReadOnlyLock }
        vm.submitLiveOrder(privacyMasked = true)
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)
        vm.confirmIbkrOrderReply("reply-1", privacyMasked = true)
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)
        vm.cancelLiveOrder(BrokerProviderId.IBKR_LIVE, "U111111", "10001", privacyMasked = true)
        assertEquals("PRIVACY_MASK_BLOCKS_SUBMIT", vm.uiState.value.statusCode)
    }

    @Test
    fun vmStoreCleanupUncappedPtrPersistenceAndWatchlistSearchClear(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r73u_$suffix.db",
            cacheDbName = "r73uc_$suffix.db",
            secretCipher = cipher,
        )
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        // P1 #19: ViewModelStore.clear() deterministically cancels viewModelScope across lock/unlock cycles!
        val store1 = androidx.lifecycle.ViewModelStore()
        val factory = io.github.suirinx.gildstep.ui.GildstepContainerViewModelFactory(container)
        val vm1 = androidx.lifecycle.ViewModelProvider(store1, factory)[io.github.suirinx.gildstep.viewmodel.Round5ProViewModel::class.java]
        assertTrue(
            "ViewModelScope should be active before store.clear()",
            vm1.viewModelScope.coroutineContext.isActive,
        )
        store1.clear()
        assertFalse(
            "ViewModelScope MUST be cancelled after ViewModelStore.clear() on lock/sign-out",
            vm1.viewModelScope.coroutineContext.isActive,
        )

        // P1 #25: saveImportedPtrTrades persists > 300 distinct records with ZERO silent truncation!
        val trades350 = (1..350).map { i ->
            io.github.suirinx.gildstep.market.PtrPoliticianTrade(
                id = "ptr-$i",
                personName = "Rep $i",
                chamber = "House",
                districtOrState = "CA01",
                party = "—",
                ticker = "NVDA",
                txType = "Purchase",
                amountRangeRaw = if (i % 2 == 0) "$15,001 - $50,000" else "$50,001 - $100,000",
                txDateIso = "2026-03-01",
                officialUrl = "https://disclosures-clerk.house.gov/",
            )
        }
        val savedCount = container.preferencesRepo.saveImportedPtrTrades(trades350)
        assertEquals(350, savedCount)
        assertEquals(350, container.preferencesRepo.listImportedPtrTrades().size)

        // P2 #6: Rapid watchlist search query transition clears stale candidates immediately & increments query version!
        val store2 = androidx.lifecycle.ViewModelStore()
        val proVm = androidx.lifecycle.ViewModelProvider(store2, factory)[io.github.suirinx.gildstep.viewmodel.Round5ProViewModel::class.java]
        proVm.onWatchlistSearchQueryChanged("NV")
        val qv1 = proVm.uiState.value.watchlistSearchQueryVersion
        assertTrue(qv1 > 0L)
        assertTrue(proVm.uiState.value.watchlistSearchResults.isEmpty())
        proVm.onWatchlistSearchQueryChanged("NVDA")
        val qv2 = proVm.uiState.value.watchlistSearchQueryVersion
        assertTrue("Query version must strictly increase on rapid typing", qv2 > qv1)
        assertTrue("Stale results MUST be cleared immediately when a new query starts", proVm.uiState.value.watchlistSearchResults.isEmpty())
        store2.clear()
    }

    @Test
    fun round3HardeningIbkrFailClosedCancelContractMismatchMonetaryAndScopes(): Unit = runBlocking {
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var ordersFailWith500 = true
        var deletedCount = 0
        var fyiHitCount = 0
        var execHitCount = 0
        var iserverAccountsHit = 0
        var iserverSelectAcctHit = 0

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_h3","expires_in":3600}""")
                    path == "/v1/api/iserver/accounts" -> {
                        iserverAccountsHit++
                        MockResponse().setResponseCode(200).setBody("""{"accounts":["U111111"]}""")
                    }
                    request.method == "POST" && path == "/v1/api/iserver/account" -> {
                        iserverSelectAcctHit++
                        MockResponse().setResponseCode(200).setBody("""{"set":true,"acctId":"U111111"}""")
                    }
                    path == "/v1/api/iserver/account/orders" -> {
                        if (ordersFailWith500) MockResponse().setResponseCode(500)
                        else MockResponse().setResponseCode(200).setBody(
                            """{"orders":[{"orderId":"55501","acct":"U111111","ticker":"AAPL","conid":265598,"side":"BUY","orderType":"LMT","status":"Submitted","totalSize":5,"filledQuantity":0}]}""",
                        )
                    }
                    request.method == "DELETE" && path.startsWith("/v1/api/iserver/account/") -> {
                        deletedCount++
                        MockResponse().setResponseCode(200)
                            .setBody("""{"order_id":"55501","account":"U111111","msg":"Request was submitted to cancel order."}""")
                    }
                    path.startsWith("/v1/api/iserver/secdef/search") -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":"123","symbol":"AAA","sections":[{"secType":"STK"}]}]""")
                    path == "/v1/api/iserver/contract/123/info" -> MockResponse().setResponseCode(200)
                        // Malicious/wrong-contract [0] entry (BBB conid 555) MUST NOT be borrowed for AAA conid 123!
                        .setBody("""[{"conid":555,"symbol":"BBB","secType":"STK","currency":"USD","listingExchange":"NYSE"}]""")
                    path.startsWith("/v1/api/iserver/account/trades") -> {
                        execHitCount++
                        MockResponse().setResponseCode(200).setBody(
                            """[{"execution_id":"EX-9001","order_ref":"55501","account":"U111111","symbol":"AAPL","side":"B","size":"5","price":"220.25","commission":"1.00","trade_time_r":1773154800000}]""",
                        )
                    }
                    path == "/v1/api/fyi/unreadnumber" -> {
                        fyiHitCount++
                        MockResponse().setResponseCode(200).setBody("""{"BN":2}""")
                    }
                    path.startsWith("/v1/api/fyi/notifications") -> {
                        fyiHitCount++
                        MockResponse().setResponseCode(200).setBody("""[{"ID":"FYI-1","MS":"Dividend Notice","MD":"AAPL cash dividend","R":"0"}]""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val baseRoot = server.url("").toString().trimEnd('/')
        val ibkr = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            allowUnverifiedOAuth2ForTest = true,
        )
        ibkr.saveConfig(
            IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                oauthClientId = "cid-h3",
                oauthKeyId = "kid-h3",
                accountId = "U111111",
            ),
            privateKeyPem = privateKeyPem,
        )

        // P0 #2 + P1 #7: Live-orders HTTP 500 MUST fail closed (ORDER_VERIFY_FAILED) with ZERO DELETE calls!
        try {
            ibkr.cancelOrder("U111111", "55501", expectedSymbol = "AAPL", expectedConid = 265598L)
            fail("Expected ORDER_VERIFY_FAILED when live orders query fails")
        } catch (e: BrokerApiException) {
            assertEquals("ORDER_VERIFY_FAILED", e.errorCode)
        }
        assertEquals("Failed verification must send ZERO DELETE calls", 0, deletedCount)
        assertTrue("Expected /iserver/accounts initialization", iserverAccountsHit >= 1)
        assertTrue("Expected POST /iserver/account selection", iserverSelectAcctHit >= 1)

        // When live orders return valid unique match, cancel succeeds and returns CANCEL_REQUESTED!
        ordersFailWith500 = false
        val cancelRes = ibkr.cancelOrder("U111111", "55501", expectedSymbol = "AAPL", expectedConid = 265598L)
        assertEquals("CANCEL_REQUESTED", cancelRes.status)
        assertEquals(1, deletedCount)

        // P0 #4: AAA conid 123 MUST NOT borrow BBB conid 555's NYSE/USD metadata!
        try {
            ibkr.resolveContract("AAA")
            fail("Expected CONID_NOT_FOUND when /contract/123/info returns wrong conid 555")
        } catch (e: BrokerApiException) {
            assertEquals("CONID_NOT_FOUND", e.errorCode)
        }

        // P1 #5: Strict IBKR monetary parser rejects malformed grouping & non-USD currencies!
        assertNull("Malformed grouping '1,97 USD' must be rejected", AndroidIbkrLiveClient.parseIbkrMonetaryField("1,97 USD"))
        assertEquals("CAD", AndroidIbkrLiveClient.parseIbkrMonetaryField("100 CAD")?.currency)
        assertNull("Non-USD '100 CAD' must fail USD check", AndroidIbkrLiveClient.parseIbkrFormattedAmount("100 CAD", "USD"))
        assertNull("Non-USD '100 HKD' must fail USD check", AndroidIbkrLiveClient.parseIbkrFormattedAmount("100 HKD", "USD"))
        assertEquals(1977.60, AndroidIbkrLiveClient.parseIbkrFormattedAmount("1,977.60 USD", "USD")!!, 0.001)

        // Part B: Disabled IBKR readable scopes make ZERO HTTP calls!
        val disabledScopes = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(
            executionsAndTrades = false,
            fyiNotifications = false,
        )
        try {
            ibkr.fetchRecentExecutions(7, disabledScopes)
            fail("Expected DISABLED_BY_USER when executionsAndTrades=false")
        } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        try {
            ibkr.fetchFyiNotifications(disabledScopes)
            fail("Expected DISABLED_BY_USER when fyiNotifications=false")
        } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        assertEquals(0, execHitCount)
        assertEquals(0, fyiHitCount)

        // Enabled IBKR readable scopes parse 7D executions & FYI notifications cleanly!
        val enabledScopes = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(
            executionsAndTrades = true,
            fyiNotifications = true,
        )
        val execs = ibkr.fetchRecentExecutions(7, enabledScopes)
        assertEquals(1, execs.size)
        assertEquals("EX-9001", execs.single().executionId)
        assertEquals("220.25", execs.single().avgFillPriceDecimal)
        val (unread, fyiItems) = ibkr.fetchFyiNotifications(enabledScopes)
        assertEquals(2, unread)
        assertEquals(1, fyiItems.size)
        assertEquals("Dividend Notice", fyiItems.single().title)
    }

    @Test
    fun schwabEpochDisconnectNullableBalancesFlexMultiStmtRealDdlAndMerge(): Unit = runBlocking {
        var moversHits = 0
        var hoursHits = 0
        var fundHits = 0
        lateinit var schwabClientRef: AndroidSchwabClient
        var disconnectDuringTokenExchange = false

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/oauth/token" -> {
                        if (disconnectDuringTokenExchange) {
                            schwabClientRef.disconnect()
                        }
                        MockResponse().setResponseCode(200)
                            .setBody("""{"access_token":"tok_late","refresh_token":"ref_late","expires_in":1800}""")
                    }
                    path == "/trader/v1/accounts?fields=positions" -> MockResponse().setResponseCode(200)
                        // Omit liquidationValue & buyingPower to verify P1 #18-Schwab nullable balances!
                        .setBody("""[{"hashValue":"H_NULL","securitiesAccount":{"accountNumber":"99990001","currentBalances":{"cashBalance":2500.0}}}]""")
                    path.startsWith("/marketdata/v1/movers/") -> {
                        moversHits++
                        MockResponse().setResponseCode(200)
                            .setBody("""{"screeners":[{"symbol":"NVDA","description":"NVIDIA","lastPrice":135.5,"netPercentChange":4.25,"totalVolume":50000000,"direction":"up"}]}""")
                    }
                    path.startsWith("/marketdata/v1/markets") -> {
                        hoursHits++
                        MockResponse().setResponseCode(200)
                            .setBody("""{"equity":{"EQ":{"marketType":"EQUITY","productName":"US Equities","isOpen":true,"date":"2026-03-10","sessionHours":{"regularMarket":[{"start":"09:30","end":"16:00"}]}}}}""")
                    }
                    path.startsWith("/marketdata/v1/instruments") -> {
                        fundHits++
                        MockResponse().setResponseCode(200)
                            .setBody("""{"instruments":[{"symbol":"AAPL","description":"Apple Inc","exchange":"NASDAQ","fundamental":{"peRatio":31.5,"eps":6.9,"dividendYield":0.45,"marketCap":3400000000000.0,"high52":250.0,"low52":165.0}}]}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val schwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        schwabClientRef = schwab
        schwab.saveClientCredentials("cid-ep", "csec-ep")

        // P1 #3: Disconnect mid-flight during token exchange MUST throw SESSION_DISCONNECTED and NOT resurrect session!
        disconnectDuringTokenExchange = true
        try {
            schwab.exchangeAuthorizationCode("code-race")
            fail("Expected SESSION_DISCONNECTED when disconnect() happened mid-flight")
        } catch (e: BrokerApiException) {
            assertEquals("SESSION_DISCONNECTED", e.errorCode)
        }
        assertFalse("Delayed token response after disconnect() must NEVER leave Schwab connected", schwab.getConnectionStatus().connected)

        // Reconnect cleanly to test nullable balances + Part B readable scopes!
        disconnectDuringTokenExchange = false
        schwab.saveClientCredentials("cid-ep", "csec-ep")
        schwab.exchangeAuthorizationCode("code-ok")
        val accounts = schwab.fetchAccountsWithPositions()
        assertEquals(1, accounts.size)
        assertFalse("Missing Schwab netLiquidation must remain null", accounts.single().hasNetLiquidation)
        assertTrue("Present Schwab cashBalance must be true", accounts.single().hasCashBalance)
        assertFalse("Missing Schwab buyingPower must NOT copy cashBalance", accounts.single().hasBuyingPower)

        // Part B: Disabled Schwab readable scopes make ZERO HTTP calls!
        val defaultScopes = io.github.suirinx.gildstep.broker.SchwabReadableScopes()
        try { schwab.fetchMovers("\$SPX", defaultScopes); fail() } catch (e: BrokerApiException) { assertEquals("DISABLED_BY_USER", e.errorCode) }
        try { schwab.fetchMarketHours("equity", defaultScopes); fail() } catch (e: BrokerApiException) { assertEquals("DISABLED_BY_USER", e.errorCode) }
        try { schwab.fetchInstrumentFundamentals("AAPL", defaultScopes); fail() } catch (e: BrokerApiException) { assertEquals("DISABLED_BY_USER", e.errorCode) }
        assertEquals(0, moversHits + hoursHits + fundHits)

        val allOn = io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.allReadable().schwab
        assertEquals("NVDA", schwab.fetchMovers("\$SPX", allOn).single().symbol)
        assertTrue(schwab.fetchMarketHours("equity", allOn).single().isOpen)
        assertEquals(31.5, schwab.fetchInstrumentFundamentals("AAPL", allOn)!!.peRatio!!, 0.01)

        // P1 #13: Multi-statement IBKR Flex XML WITHOUT row-level accountId isolates BOTH accounts!
        val flexClient = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val multiFlexXml = """
            <FlexQueryResponse queryName="Multi" type="AF">
              <FlexStatements count="2">
                <FlexStatement accountId="U111111" fromDate="20260101" toDate="20260301">
                  <AccountInformation accountId="U111111" acctAlias="Main IRA" currency="USD"/>
                  <OpenPositions><OpenPosition symbol="AAPL" assetCategory="STK" position="10" costBasisPrice="200" markPrice="220" positionValue="2200" currency="USD"/></OpenPositions>
                  <Trades><Trade tradeID="T-101" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="200" proceeds="-2000" ibCommission="-1" tradeDate="20260201" currency="USD"/></Trades>
                </FlexStatement>
                <FlexStatement accountId="U222222" fromDate="20260101" toDate="20260301">
                  <AccountInformation accountId="U222222" acctAlias="Margin" currency="USD"/>
                  <OpenPositions><OpenPosition symbol="NVDA" assetCategory="STK" position="5" costBasisPrice="120" markPrice="130" positionValue="650" currency="USD"/></OpenPositions>
                  <CashTransactions><CashTransaction transactionID="C-202" type="Withholding Tax" symbol="NVDA" amount="-15.00" dateTime="20260210" currency="USD"/></CashTransactions>
                </FlexStatement>
              </FlexStatements>
            </FlexQueryResponse>
        """.trimIndent()
        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
        val flexDoc = dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(multiFlexXml)))
        val flexRes = flexClient.parseFlexQueryResponse(flexDoc, "REF-MULTI")
        assertEquals(2, flexRes.accounts.size)
        assertEquals(listOf("U111111", "U222222"), flexRes.accounts.map { it.accountId })
        assertEquals("U111111", flexRes.transactions.first { it.externalId == "T-101" }.accountId)
        val taxTx = flexRes.transactions.first { it.externalId == "C-202" }
        assertEquals("U222222", taxTx.accountId)
        assertEquals("DIVIDEND_TAX_ADJUSTMENT", taxTx.eventType)

        // P1 #11 + #12 + #16: Real-DDL SQLite mixed BUY+SELL+DIVIDEND+TAX+TRANSFER + exact prefix-safe mapping + reverse->re-import skip!
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r73d_$suffix.db",
            cacheDbName = "r73dc_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)

        // Seed existing account with U12345678 and verify U1234567 creates a SEPARATE account (zero prefix collision!)
        val itemsMixed = listOf(
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U12345678", "Long Acct", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = "BUY", businessDate = "2026-02-01", currency = "USD",
                    symbol = "AAPL", market = "US", quantityScaled = 100_000_000L, unitPriceScaled = 200_000_000L,
                    grossAmountMinor = 20_000L, source = "sync", institutionCode = "ibkr",
                    externalAccountRef = "U12345678", brokerOrderId = "ORD-MIX-1",
                ),
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U1234567", "Short Acct", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = vm.normalizeBrokerEventTypeForSchema(
                        io.github.suirinx.gildstep.broker.BrokerTransactionItem("TX-2", BrokerProviderId.IBKR_FLEX, "U1234567", "TAX", "2026-02-02", "AAPL", null, null, "US", "USD", null, null, 0L, 0L, 500L),
                    )!!,
                    businessDate = "2026-02-02", currency = "USD", symbol = "AAPL", market = "US",
                    grossAmountMinor = 0L, taxMinor = 500L, source = "sync", institutionCode = "ibkr",
                    externalAccountRef = "U1234567", brokerOrderId = "ORD-TAX-2",
                ),
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U1234567", "Short Acct", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = vm.normalizeBrokerEventTypeForSchema(
                        io.github.suirinx.gildstep.broker.BrokerTransactionItem("TX-3", BrokerProviderId.SCHWAB, "U1234567", "TRANSFER", "2026-02-03", null, null, null, "US", "USD", null, null, 100_000L),
                    )!!,
                    businessDate = "2026-02-03", currency = "USD", grossAmountMinor = 100_000L,
                    source = "sync", institutionCode = "ibkr", externalAccountRef = "U1234567", brokerOrderId = "ORD-XFER-3",
                ),
        )
        val firstBatch = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(itemsMixed)
        assertEquals(3, firstBatch.committed.size)
        val ibkrAccounts = container.accountRepo.listAccounts(includeArchived = false)
            .filter { it.notes.orEmpty().startsWith("externalAccountRef:ibkr:") }
        assertEquals("U12345678 and U1234567 must NEVER collide via prefix match", 2, ibkrAccounts.size)

        // P1 #16: Mark ORD-MIX-1 as reversed -> re-import MUST skip cleanly with skippedReversedCount == 1 (ZERO UNIQUE failure!)
        db.execSQL("UPDATE ledger_events SET materialized_status = 'reversed' WHERE broker_order_id = 'ORD-MIX-1'")
        val reimportRes = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(itemsMixed)
        assertEquals(0, reimportRes.committed.size)
        assertEquals(1, reimportRes.skippedReversedCount)
        assertEquals(2, reimportRes.skippedActiveCount)
    }
}
