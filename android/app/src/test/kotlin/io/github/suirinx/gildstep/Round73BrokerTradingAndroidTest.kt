package io.github.suirinx.gildstep

import android.content.Context
import android.content.ContextWrapper
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrLiveClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerAccountSnapshot
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerOrderDraft
import io.github.suirinx.gildstep.broker.BrokerOrderReceipt
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerOrderTif
import io.github.suirinx.gildstep.broker.BrokerOrderType
import io.github.suirinx.gildstep.broker.BrokerParsingUtils
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerReadOnlyLockedException
import io.github.suirinx.gildstep.broker.BrokerTransactionItem
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConnectionMode
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.data.repositories.LedgerRepository
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.viewmodel.BrokerConnectTab
import io.github.suirinx.gildstep.viewmodel.BrokerConnectUiState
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
import kotlinx.coroutines.flow.MutableStateFlow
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

    private inline fun assertBrokerBlock(code: String, block: () -> Unit) {
        val error = runCatching(block).exceptionOrNull()
        assertEquals(code, if (error is BrokerApiException) error.errorCode else (error as? IllegalStateException)?.message)
    }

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
                    path == "/v1/api/iserver/contract/265598/info" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"con_id":265598,"symbol":"AAPL","instrument_type":"STK","currency":"USD","listing_exchange":"NASDAQ"}""")
                    path == "/v1/api/iserver/account/orders" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"orders":[{"orderId":"90045678","acct":"U1234567","ticker":"AAPL","conid":265598,"secType":"STK","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":10,"filledQuantity":0}]}""")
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
            ibkr.cancelOrder("U1234567", "90045678", expectedSymbol = "AAPL", expectedConid = 265598L, expectedSide = "BUY")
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

        ibkr.cancelOrder("U1234567", "90045678", expectedSymbol = "AAPL", expectedConid = 265598L, expectedSide = "BUY")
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

        // Default Beta live trading gate is OFF and safety lock is ON
        assertFalse(vm.uiState.value.brokerLiveTradingBetaEnabled)
        vm.toggleReadOnlyLock(locked = false)
        assertEquals("LIVE_TRADING_BETA_DISABLED", vm.uiState.value.statusCode)
        assertTrue(vm.uiState.value.brokerReadOnlyLock)

        // Opt into Beta live trading to exercise read-only lock & preview checks
        container.preferencesRepo.update { it.copy(brokerLiveTradingBetaEnabled = true) }
        waitUntil { vm.uiState.value.brokerLiveTradingBetaEnabled }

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
            schwab.extractAuthCodeFromCallback("${AndroidSchwabClient.DEFAULT_REDIRECT_URI}?code=abc&state=WRONG", requireStateMatch = true)
            fail("Expected OAUTH_STATE_MISMATCH on wrong state")
        } catch (e: BrokerApiException) {
            assertEquals("OAUTH_STATE_MISMATCH", e.errorCode)
        }
        val code = schwab.extractAuthCodeFromCallback("${AndroidSchwabClient.DEFAULT_REDIRECT_URI}?code=auth_ok_1&state=state-xyz-999", requireStateMatch = true)
        assertEquals("auth_ok_1", code)
        // Replay with same state must fail because pending state is single-use!
        try {
            schwab.extractAuthCodeFromCallback("${AndroidSchwabClient.DEFAULT_REDIRECT_URI}?code=auth_ok_1&state=state-xyz-999", requireStateMatch = true)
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
                                {"orderId":"10001","acct":"U111111","ticker":"AAPL","conid":265598,"secType":"STK","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":5,"filledQuantity":0},
                                {"orderId":"20002","acct":"U222222","ticker":"MSFT","conid":272093,"secType":"STK","side":"SELL","orderType":"LMT","status":"Submitted","totalSize":3,"filledQuantity":0}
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

        val aliases = listOf(
            "assetClass" to "OPT", "instrument_type" to "OPT", "primaryExchange" to "LSE",
            "primary_exchange" to "NYSE", "localSymbol" to "OTHER", "ticker" to "OTHER",
            "currency_code" to "GBP", "ccy" to "EUR",
        )
        val valid = """"conid":265598,"symbol":"AAPL","secType":"STK","currency":"USD","listingExchange":"NASDAQ""""
        val sections = """"sections":[{"secType":"STK"},{"secType":"OPT"}]"""
        for ((key, value) in aliases) {
            val conflict = """"$key":"$value""""
            currentSearchResponse = """[{$valid,$sections,$conflict}]"""
            currentSecdefInfoResponse = """[{$valid}]"""
            val before = server.requestCount
            val searchErr = runCatching { ibkr.resolveContract("AAPL") }.exceptionOrNull()
            assertEquals(key, "CONID_NOT_FOUND", (searchErr as? BrokerApiException)?.errorCode)
            assertEquals("Reject $key before fetching details", before + 1, server.requestCount)

            currentSearchResponse = """[{$valid,$sections}]"""
            currentSecdefInfoResponse = """[{$valid,$conflict}]"""
            val detailErr = runCatching { ibkr.resolveContract("AAPL") }.exceptionOrNull()
            assertEquals(key, "CONID_NOT_FOUND", (detailErr as? BrokerApiException)?.errorCode)
        }
        currentSearchResponse = """[{$valid,$sections,"ticker":" ","assetClass":" stk ","ccy":"usd"}]"""
        currentSecdefInfoResponse = """[{$valid,"primaryExchange":"  "}]"""
        assertEquals(265598L, ibkr.resolveContract("AAPL").conid)

        // P0 #4: Multi-account cancel rejects wrong account ownership (U111111 trying to cancel U222222's order 20002)
        try {
            ibkr.cancelOrder("U111111", "20002", expectedSymbol = "MSFT", expectedConid = 272093L, expectedSide = "SELL")
            fail("Expected ORDER_ACCOUNT_MISMATCH when cancelling another account's order")
        } catch (e: BrokerApiException) {
            assertEquals("ORDER_ACCOUNT_MISMATCH", e.errorCode)
        }
        assertTrue("Wrong-account cancel must never send DELETE", deletedPaths.isEmpty())

        // Blank accountId also rejected before HTTP
        try {
            ibkr.cancelOrder("   ", "10001", expectedConid = 265598L)
            fail("Expected INVALID_ACCOUNT_ID for blank account")
        } catch (e: BrokerApiException) {
            assertEquals("INVALID_ACCOUNT_ID", e.errorCode)
        }

        // Matching accountId succeeds
        ibkr.cancelOrder("U222222", "20002", expectedSymbol = "MSFT", expectedConid = 272093L, expectedSide = "SELL")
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
        container.preferencesRepo.update { it.copy(brokerLiveTradingBetaEnabled = true) }
        waitUntil { vm.uiState.value.brokerLiveTradingBetaEnabled }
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
        val state1 = proVm.uiState.value
        val qv1 = state1.watchlistSearchQueryVersion
        assertTrue(qv1 > 0L)
        assertTrue(
            "Watchlist results after query 1 must be empty or already stamped for qv1 (never stale)",
            state1.watchlistSearchResults.isEmpty() || state1.watchlistSearchResultsVersion == qv1,
        )
        proVm.onWatchlistSearchQueryChanged("NVDA")
        val state2 = proVm.uiState.value
        val qv2 = state2.watchlistSearchQueryVersion
        assertTrue("Query version must strictly increase on rapid typing", qv2 > qv1)
        assertTrue(
            "Stale qv1 results MUST be cleared immediately when qv2 starts",
            state2.watchlistSearchResults.isEmpty() || state2.watchlistSearchResultsVersion == qv2,
        )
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
                            """{"orders":[{"orderId":"55501","acct":"U111111","ticker":"AAPL","conid":265598,"secType":"STK","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":5,"filledQuantity":0}]}""",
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
                            """[{"execution_id":"EX-9001","order_id":"55501","order_ref":"USER-REF-X","conid":265598,"account":"U111111","symbol":"AAPL","side":"B","size":"5","price":"220.25","commission":"1.00","trade_time_r":1773154800000}]""",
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

    @Test
    fun finalWaveIbkrContractLseRoutingAndLiveOrderCancelGuards(): Unit = runBlocking {
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var deletedCount = 0

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_fw1","expires_in":3600}""")
                    path == "/v1/api/iserver/accounts" -> MockResponse().setResponseCode(200)
                        .setBody("""{"accounts":["U111111"]}""")
                    request.method == "POST" && path == "/v1/api/iserver/account" -> MockResponse().setResponseCode(200)
                        .setBody("""{"set":true,"acctId":"U111111"}""")
                    path.startsWith("/v1/api/iserver/secdef/search") -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":"77777","symbol":"ACME","currency":"USD","sections":[{"secType":"STK","exchange":"SMART;NYSE"}]}]""")
                    path == "/v1/api/iserver/contract/77777/info" -> MockResponse().setResponseCode(200)
                        // P0 #4: Conflicting non-US primary listingExchange=LSE MUST immediately reject even if search listed SMART;NYSE!
                        .setBody("""{"con_id":77777,"symbol":"ACME","instrument_type":"STK","currency":"USD","listing_exchange":"LSE","valid_exchanges":"SMART,NYSE,LSE"}""")
                    path == "/v1/api/iserver/account/orders" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """{"orders":[
                                {"orderId":"70001","acct":"U111111","ticker":"AAPL","conid":1001,"secType":"OPT","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":1},
                                {"orderId":"70002","acct":"U111111","ticker":"AAPL","conid":1002,"secType":"STK","conidex":"1002;;;1003","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":1},
                                {"orderId":"70003","acct":"U111111","ticker":"AAPL","secType":"STK","side":"BUY","orderType":"LMT","status":"Submitted","totalSize":1},
                                {"orderId":"70004","acct":"U111111","ticker":"AAPL","conid":265598,"secType":"STK","side":"SELL","orderType":"LMT","status":"Submitted","totalSize":5},
                                {"orderId":"70005","acct":"U111111","ticker":"AAPL","conid":265598,"secType":"STK","side":"BUY","orderType":"LMT","status":"PENDING_CUSTOM_UNKNOWN","totalSize":5},
                                {"orderId":"70006","acct":"U111111","ticker":"AAPL","conid":265598,"side":"BUY","orderType":"LMT","status":"Submitted","totalSize":5}
                            ]}""",
                        )
                    request.method == "DELETE" -> {
                        deletedCount++
                        MockResponse().setResponseCode(200).setBody("""{"msg":"cancelled"}""")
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
                oauthClientId = "cid-fw1",
                oauthKeyId = "kid-fw1",
                accountId = "U111111",
            ),
            privateKeyPem = privateKeyPem,
        )

        // P0 #4: SMART;NYSE in search + LSE primary listing in detail -> MUST reject!
        try {
            ibkr.resolveContract("ACME")
            fail("Expected CONID_NOT_FOUND when primary listing is LSE")
        } catch (e: BrokerApiException) {
            assertEquals("CONID_NOT_FOUND", e.errorCode)
        }

        // P0 #5: Live order parsing strictly enforces STK + positive conid + non-combo conidex + exact status allowlist!
        val liveOrders = ibkr.fetchLiveOrders("U111111")
        val byId = liveOrders.associateBy { it.orderId }
        assertFalse("OPT must not be cancellable single-leg equity", byId.getValue("70001").isCancellable)
        assertEquals("OPT", byId.getValue("70001").secType)
        assertFalse("Combination conidex must not be cancellable", byId.getValue("70002").isCancellable)
        assertEquals("BAG", byId.getValue("70002").secType)
        assertFalse("Missing conid must not be cancellable", byId.getValue("70003").isCancellable)
        assertTrue("Valid STK order 70004 must be cancellable", byId.getValue("70004").isCancellable)
        assertEquals("UNKNOWN", byId.getValue("70005").status)
        assertFalse("Unrecognized PENDING_CUSTOM_UNKNOWN must not be cancellable", byId.getValue("70005").isCancellable)
        assertFalse("Missing secType must not be cancellable", byId.getValue("70006").isCancellable)

        // P0 #5: OPT, BAG, missing original conid, changed side, and missing secType -> ALL rejected with ZERO DELETE!
        try { ibkr.cancelOrder("U111111", "70001", "AAPL", expectedConid = 1001L, expectedSide = "BUY"); fail() } catch (e: BrokerApiException) {
            assertEquals("ORDER_NOT_SUPPORTED_EQUITY", e.errorCode)
        }
        try { ibkr.cancelOrder("U111111", "70002", "AAPL", expectedConid = 1002L, expectedSide = "BUY"); fail() } catch (e: BrokerApiException) {
            assertEquals("ORDER_NOT_SUPPORTED_EQUITY", e.errorCode)
        }
        try { ibkr.cancelOrder("U111111", "70003", "AAPL", expectedConid = null, expectedSide = "BUY"); fail() } catch (e: BrokerApiException) {
            assertEquals("ORDER_CONID_MISSING", e.errorCode)
        }
        try { ibkr.cancelOrder("U111111", "70004", "AAPL", expectedConid = 265598L, expectedSide = "BUY"); fail() } catch (e: BrokerApiException) {
            assertEquals("ORDER_SIDE_MISMATCH", e.errorCode)
        }
        try { ibkr.cancelOrder("U111111", "70006", "AAPL", expectedConid = 265598L, expectedSide = "BUY"); fail() } catch (e: BrokerApiException) {
            assertEquals("ORDER_NOT_SUPPORTED_EQUITY", e.errorCode)
        }
        assertEquals("All invalid cancel attempts MUST send ZERO DELETE calls", 0, deletedCount)
    }

    @Test
    fun finalWaveMergeEngineAtomicDuplicateSurvivorAndCrossChannelOverlap(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "fw2_$suffix.db",
            cacheDbName = "fw2c_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()

        // P0 #6: Real-DDL SQLite integration test with identical duplicate broker op + unrelated signed op in ONE batch!
        val ledgerId = "ledger-fw2-$suffix"
        val peerKeys = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.generateDeviceIdentityKeys()
        val peerId = "peer-desktop-$suffix"
        container.operationStore.registerTrustedDevice(
            io.github.suirinx.gildstep.model.TrustedDeviceRecord(
                deviceId = peerId,
                ledgerId = ledgerId,
                displayName = "Desktop Peer",
                platform = "windows",
                ed25519PublicKeyB64 = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.b64Encode(peerKeys.ed25519PublicKeyRaw),
                x25519PublicKeyB64 = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.b64Encode(peerKeys.x25519PublicKeyRaw),
                currentActorEpoch = 1,
                minKeyEpoch = 1,
                maxKeyEpoch = 1,
                status = "active",
                pairedAt = "2026-03-01T00:00:00Z",
            ),
        )
        fun signOp(seq: Long, prevHash: String, opId: String, opType: String, entityId: String, payload: kotlinx.serialization.json.JsonObject): io.github.suirinx.gildstep.sync.operations.WireLedgerOperation {
            val unsigned = io.github.suirinx.gildstep.sync.operations.WireLedgerOperation(
                operationId = opId,
                protocolVersion = 1,
                ledgerId = ledgerId,
                keyEpoch = 1,
                actorId = peerId,
                actorEpoch = 1,
                actorSequence = seq,
                dependencies = emptyMap(),
                hlc = "2026-03-10T10:00:0${seq}Z:0000:$peerId",
                businessDate = "2026-03-10",
                opType = opType,
                entityType = "ledger_event",
                entityId = entityId,
                payload = payload,
                recordedAtUtc = "2026-03-10T10:00:0${seq}Z",
                previousHash = prevHash,
                operationHash = "",
                actorSignatureB64 = "",
            )
            val hash = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.computeOperationHash(unsigned.toBodyWithoutHashOrSig())
            val sig = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.signOperationHash(hash, peerKeys.ed25519SeedRaw)
            return unsigned.copy(operationHash = hash, actorSignatureB64 = sig)
        }

        val brokerPayload = kotlinx.serialization.json.buildJsonObject {
            put("accountId", kotlinx.serialization.json.JsonPrimitive("acc-ibkr-sync"))
            put("accountName", kotlinx.serialization.json.JsonPrimitive("IBKR Sync"))
            put("symbol", kotlinx.serialization.json.JsonPrimitive("AAPL"))
            put("market", kotlinx.serialization.json.JsonPrimitive("US"))
            put("currency", kotlinx.serialization.json.JsonPrimitive("USD"))
            put("quantity", kotlinx.serialization.json.JsonPrimitive("10"))
            put("unitPrice", kotlinx.serialization.json.JsonPrimitive("200"))
            put("grossAmount", kotlinx.serialization.json.JsonPrimitive("2000"))
            put("institutionCode", kotlinx.serialization.json.JsonPrimitive("ibkr"))
            put("externalAccountRef", kotlinx.serialization.json.JsonPrimitive("U111111"))
            put("brokerOrderId", kotlinx.serialization.json.JsonPrimitive("ORD-SYNC-777"))
        }
        val depositPayload = kotlinx.serialization.json.buildJsonObject {
            put("accountId", kotlinx.serialization.json.JsonPrimitive("acc-ibkr-sync"))
            put("currency", kotlinx.serialization.json.JsonPrimitive("USD"))
            put("grossAmount", kotlinx.serialization.json.JsonPrimitive("500"))
        }
        val op1 = signOp(1L, "0".repeat(64), "op-surv-1", "BUY", "evt-surv-1", brokerPayload)
        val op2 = signOp(2L, op1.operationHash, "op-dup-2", "BUY", "evt-dup-2", brokerPayload)
        val op3 = signOp(3L, op2.operationHash, "op-dep-3", "DEPOSIT", "evt-dep-3", depositPayload)

        val mergeEngine = container.createMergeEngine(ledgerId)
        val outcome = mergeEngine.ingestOperations(listOf(op1, op2, op3), "lan_sync")
        assertTrue("Duplicate op2 MUST be tracked in duplicateAckOperationIds", "op-dup-2" in outcome.duplicateAckOperationIds)
        assertTrue("Unrelated op3 MUST be applied", "op-dep-3" in outcome.appliedOperationIds)

        // Verify ZERO UNIQUE rollback: survivor materialized ONCE, duplicate NOT materialized, unrelated deposit materialized!
        db.rawQuery("SELECT COUNT(*) FROM ledger_events WHERE broker_order_id = 'ORD-SYNC-777'", emptyArray()).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Survivor broker trade must be materialized strictly ONCE", 1, c.getInt(0))
        }
        db.rawQuery("SELECT COUNT(*) FROM ledger_events WHERE source_operation_id = 'op-dep-3'", emptyArray()).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Unrelated deposit MUST be materialized in same atomic batch", 1, c.getInt(0))
        }

        // P1 #3 + P0 #2: Manual/non-authoritative local entry followed by Schwab statement import with authoritative activityId -> ZERO double posting!
        val manualAccount = container.accountRepo.createAccount(
            "Schwab Overlap", AccountType.BROKER, "USD", notes = "externalAccountRef:schwab:HASH_OVERLAP",
        )
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = manualAccount.id, eventType = "BUY", businessDate = "2026-03-10", currency = "USD",
                symbol = "NVDA", market = "US", quantityScaled = 500_000_000L, unitPriceScaled = 130_000_000L,
                grossAmountMinor = 65_000L, institutionCode = "schwab", externalAccountRef = "HASH_OVERLAP",
            ),
        )
        // Ensure next batch has distinct recorded_at_utc timestamp from manual entry
        delay(5)
        val overlapRes = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(
            listOf(
                io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec(
                    "schwab", "HASH_OVERLAP", "Schwab Overlap", "USD",
                ) to io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "",
                    eventType = "BUY",
                    businessDate = "2026-03-10",
                    currency = "USD",
                    symbol = "NVDA",
                    market = "US",
                    quantityScaled = 500_000_000L,
                    unitPriceScaled = 130_000_000L,
                    grossAmountMinor = 65_000L,
                    source = "sync",
                    institutionCode = "schwab",
                    externalAccountRef = "HASH_OVERLAP",
                    brokerOrderId = "ACT-SCHWAB-9999",
                ),
            ),
        )
        assertEquals("Cross-channel Schwab activityId overlapping manual fill MUST NOT double-post", 0, overlapRes.committed.size)
        assertEquals(1, overlapRes.skippedOverlapReconcileCount)

        // P0 #3: Flex parser prioritizes `ibExecID` over `tradeID`, keeps `tradeID` as secondary alias, and NEVER includes shared `ibOrderID`!
        val flexClient = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val flexExecXml = """
            <FlexQueryResponse queryName="ExecTest" type="AF">
              <FlexStatements count="1">
                <FlexStatement accountId="U111111" fromDate="20260301" toDate="20260315">
                  <Trades><Trade ibExecID="EX-GW-888" tradeID="TR-999" ibOrderID="55501" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="200" proceeds="-2000" tradeDate="20260310" currency="USD"/></Trades>
                </FlexStatement>
              </FlexStatements>
            </FlexQueryResponse>
        """.trimIndent()
        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
        val flexDoc = dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(flexExecXml)))
        val flexParsed = flexClient.parseFlexQueryResponse(flexDoc, "REF-EXEC")
        val flexTx = flexParsed.transactions.single()
        assertEquals("EX-GW-888", flexTx.externalId)
        assertTrue(flexTx.externalIdAuthoritative)
        assertTrue(flexTx.secondaryExternalIds.contains("TR-999"))
        assertFalse("Shared ibOrderID MUST NOT be included as a trade secondary alias", flexTx.secondaryExternalIds.contains("55501"))
    }

    @Test
    fun finalWavePartialExecAggSessionRevokeAndZeroHttpScopes(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "fw3_$suffix.db",
            cacheDbName = "fw3c_$suffix.db",
            secretCipher = cipher,
        )
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)

        // P1 #2: Strict execution correlation & partial-fill weighted aggregation!
        val baseReceipt = BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = "U111111",
            orderId = "55501",
            status = "SUBMITTED",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10",
            submittedAtUtc = "2026-03-10T15:00:00Z",
            resolvedConid = 265598L,
        )
        // Wrong account, wrong side, blank account, wrong conid, order_ref-only -> ALL ignored!
        val bogusExecs = listOf(
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("E1", "55501", "", "AAPL", "BUY", "10", "200", 0L, "2026-03-10", 1L, conid = 265598L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("E2", "55501", "U999999", "AAPL", "BUY", "10", "200", 0L, "2026-03-10", 2L, conid = 265598L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("E3", "55501", "U111111", "AAPL", "SELL", "10", "200", 0L, "2026-03-10", 3L, conid = 265598L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("E4", "55501", "U111111", "AAPL", "BUY", "10", "200", 0L, "2026-03-10", 4L, conid = 999999L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("E5", "", "U111111", "AAPL", "BUY", "10", "200", 0L, "2026-03-10", 5L, conid = 265598L, orderRef = "55501"),
        )
        val afterBogus = vm.enrichReceiptWithIbkrExecutions(baseReceipt, bogusExecs)!!
        assertEquals("SUBMITTED", afterBogus.status)
        assertFalse(afterBogus.isVerifiedFilledExecution)

        // Two partial fills (3 @ 200 + 2 @ 210 = 5 of 10 shares, weighted avg = 204) -> PARTIALLY_FILLED (NOT FILLED!)
        val partialExecs = listOf(
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("EX-P1", "55501", "U111111", "AAPL", "BUY", "3", "200", 100L, "2026-03-10", 10L, conid = 265598L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("EX-P2", "55501", "U111111", "AAPL", "BUY", "2", "210", 100L, "2026-03-10", 20L, conid = 265598L),
        )
        val afterPartial = vm.enrichReceiptWithIbkrExecutions(baseReceipt, partialExecs)!!
        assertEquals("PARTIALLY_FILLED", afterPartial.status)
        assertFalse("Partial fill MUST NOT be promoted to verified FILLED!", afterPartial.isVerifiedFilledExecution)
        assertEquals("5", afterPartial.filledQuantityDecimal)
        assertEquals("204", afterPartial.avgFillPriceDecimal)

        // Completing remaining 5 @ 220 -> total 10 shares, weighted avg = (600+420+1100)/10 = 212 -> FILLED!
        val fullExecs = partialExecs + io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
            "EX-P3", "55501", "U111111", "AAPL", "BUY", "5", "220", 100L, "2026-03-10", 30L, conid = 265598L,
        )
        val afterFull = vm.enrichReceiptWithIbkrExecutions(baseReceipt, fullExecs)!!
        assertEquals("FILLED", afterFull.status)
        assertTrue(afterFull.isVerifiedFilledExecution)
        assertEquals("10", afterFull.filledQuantityDecimal)
        assertEquals("212", afterFull.avgFillPriceDecimal)
        assertEquals(300L, afterFull.feeMinor)

        // P1 #4: clearSensitiveTransientState increments session version and clears transient receipts & feeds!
        val preVer = vm.uiState.value.connectionSessionVersion
        vm.clearSensitiveTransientState()
        assertTrue(vm.uiState.value.connectionSessionVersion > preVer)
        assertNull(vm.uiState.value.lastOrderReceipt)
        assertNull(vm.uiState.value.ibkrReadableFeed)
        assertNull(vm.uiState.value.schwabReadableFeed)

        // P1 #6: ZERO-HTTP enforcement across all-off Flex, accounts-only Schwab, and client-boundary Schwab quotes/charts!
        var httpCount = 0
        var lastSchwabAccountsPath: String? = null
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                httpCount++
                val path = request.path.orEmpty()
                if (path.startsWith("/trader/v1/accounts")) {
                    lastSchwabAccountsPath = path
                    return MockResponse().setResponseCode(200)
                        .setBody("""[{"hashValue":"H1","securitiesAccount":{"accountNumber":"1234","currentBalances":{"cashBalance":100.0}}}]""")
                }
                if (path == "/v1/oauth/token") {
                    return MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_z","refresh_token":"ref_z","expires_in":1800}""")
                }
                return MockResponse().setResponseCode(200).setBody("{}")
            }
        }
        val baseUrl = server.url("").toString().trimEnd('/')

        // All 5 Flex sections OFF -> 0 HTTP calls!
        val flexZero = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            baseUrl = baseUrl,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        flexZero.saveFlexCredentials("tok-z", "q-z")
        val allOffFlex = io.github.suirinx.gildstep.broker.IbkrFlexReadableScopes(
            openPositions = false, trades = false, cashTransactions = false, corporateActions = false, accountSummary = false,
        )
        try {
            flexZero.fetchStatement(scopes = allOffFlex)
            fail("Expected DISABLED_BY_USER when all 5 Flex sections are OFF")
        } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        assertEquals("All-off Flex MUST make 0 HTTP calls", 0, httpCount)

        // Schwab client-boundary readableScopesProvider blocks quotes & priceHistory with 0 HTTP calls,
        // and accounts-only omits `?fields=positions`!
        var activeSchwabScopes = io.github.suirinx.gildstep.broker.SchwabReadableScopes(
            accountsAndBalances = true, positions = false, quotes = false, priceHistory = false,
        )
        val schwabScoped = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = baseUrl,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            readableScopesProvider = { activeSchwabScopes },
        )
        schwabScoped.saveClientCredentials("cid-z", "csec-z")
        schwabScoped.exchangeAuthorizationCode("code-z")
        httpCount = 0
        try { schwabScoped.fetchExtendedQuotes(listOf("AAPL")); fail() } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        try { schwabScoped.fetchPriceHistory("AAPL", io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval.D1); fail() } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        assertEquals("Disabled Schwab quotes/priceHistory MUST make 0 HTTP calls", 0, httpCount)
        schwabScoped.fetchAccountsWithPositions()
        assertEquals("/trader/v1/accounts", lastSchwabAccountsPath)

        // P1 #7: Verify 23/23 readable scope fields exist & Privacy Canary 8362517 never leaks through masked broker labels/formatting!
        val allReadable = io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.allReadable()
        assertTrue(allReadable.ibkrGateway.quotes && allReadable.ibkrGateway.priceHistory && allReadable.ibkrGateway.contractInfo)
        val canary = "8362517"
        val maskedCanaryAmt = io.github.suirinx.gildstep.domain.PrivacyFormatters.formatMinorCurrency(8_362_517_00L, "USD", privacyMasked = true)
        val maskedCanaryQty = io.github.suirinx.gildstep.domain.PrivacyFormatters.formatQuantityScaled(836_251_700_000_000L, privacyMasked = true)
        assertFalse(maskedCanaryAmt.contains(canary))
        assertFalse(maskedCanaryQty.contains(canary))
        // Verify BrokerConnectScreen applies sensitiveTransformation / PasswordVisualTransformation to config & lookup fields
        val screenSrc = java.io.File("src/main/kotlin/io/github/suirinx/gildstep/ui/screens/BrokerConnectScreen.kt").readText()
        assertTrue("IBKR Gateway 8 switches (quotes/priceHistory/contractInfo) must be exposed", screenSrc.contains("gatewayScopes.quotes") && screenSrc.contains("gatewayScopes.priceHistory") && screenSrc.contains("gatewayScopes.contractInfo"))
        assertTrue(
            "Schwab Client ID, IBKR Gateway URL, Flex Query ID, and Symbol lookup must apply sensitiveTransformation",
            listOf("value = schwabClientId", "value = ibkrGatewayUrl", "value = ibkrQueryId", "value = symbolInput").all { token ->
                screenSrc.contains(token) && screenSrc.substringAfter(token).take(900).contains("sensitiveTransformation")
            },
        )
        assertTrue("Execution preview must hide symbol & side under privacyMasked", screenSrc.contains("Execution symbol, side, and FYI details hidden in Privacy Mask mode"))
    }

    @Test
    fun r2FinalThreeExecFlexDedupExactPartialAndSeparateDeposits(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r2f1_$suffix.db",
            cacheDbName = "r2f1c_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)

        // P1 #8: Exact BigDecimal comparison (ZERO 0.0001 tolerance) — 0.9999 against 1 share MUST stay PARTIALLY_FILLED!
        val oneShareReceipt = BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = "U111111",
            orderId = "66601",
            status = "SUBMITTED",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "1",
            submittedAtUtc = "2026-03-10T15:00:00Z",
            resolvedConid = 265598L,
        )
        val almostFullExec = io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
            "EX-ALMOST-1", "66601", "U111111", "AAPL", "BUY", "0.9999", "200", 0L, "2026-03-10", 10L, conid = 265598L,
        )
        val afterAlmost = vm.enrichReceiptWithIbkrExecutions(oneShareReceipt, listOf(almostFullExec))!!
        assertEquals("0.9999 of 1 share MUST remain PARTIALLY_FILLED (zero tolerance)", "PARTIALLY_FILLED", afterAlmost.status)
        assertFalse(afterAlmost.isVerifiedFilledExecution)
        // Subsequent enrichment with remaining 0.0001 completes exact 1 share -> FILLED!
        val finalFractionExec = io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
            "EX-ALMOST-2", "66601", "U111111", "AAPL", "BUY", "0.0001", "200", 0L, "2026-03-10", 20L, conid = 265598L,
        )
        val afterExact = vm.enrichReceiptWithIbkrExecutions(afterAlmost, listOf(almostFullExec, finalFractionExec))!!
        assertEquals("FILLED", afterExact.status)
        assertTrue(afterExact.isVerifiedFilledExecution)
        assertEquals(2, afterExact.verifiedExecutions.size)

        // P0 #3: Replay 3-execution fixture (3@200 + 2@210 + 5@220 = 10 shares, $2,120) -> book verified fills -> import Flex XML -> EXACTLY 10 shares & $2,120!
        val tenShareReceipt = oneShareReceipt.copy(orderId = "55501", quantityDecimal = "10")
        val threeExecs = listOf(
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("EX-P1", "55501", "U111111", "AAPL", "BUY", "3", "200", 100L, "2026-03-10", 10L, conid = 265598L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("EX-P2", "55501", "U111111", "AAPL", "BUY", "2", "210", 100L, "2026-03-10", 20L, conid = 265598L),
            io.github.suirinx.gildstep.broker.BrokerExecutionFillItem("EX-P3", "55501", "U111111", "AAPL", "BUY", "5", "220", 100L, "2026-03-10", 30L, conid = 265598L),
        )
        val enrichedThree = vm.enrichReceiptWithIbkrExecutions(tenShareReceipt, threeExecs)!!
        assertEquals("FILLED", enrichedThree.status)
        assertEquals(3, enrichedThree.verifiedExecutions.size)
        assertTrue(vm.recordExecutedOrderToLedgerSync(enrichedThree))

        // Now import Flex XML containing those EXACT same 3 ibExecIDs
        val flexClient = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val flex3Xml = """
            <FlexQueryResponse queryName="ThreeExec" type="AF">
              <FlexStatements count="1">
                <FlexStatement accountId="U111111" fromDate="20260301" toDate="20260315">
                  <Trades>
                    <Trade ibExecID="EX-P1" tradeID="T1" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="3" tradePrice="200" proceeds="-600" ibCommission="-1" tradeDate="20260310" currency="USD"/>
                    <Trade ibExecID="EX-P2" tradeID="T2" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="2" tradePrice="210" proceeds="-420" ibCommission="-1" tradeDate="20260310" currency="USD"/>
                    <Trade ibExecID="EX-P3" tradeID="T3" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="5" tradePrice="220" proceeds="-1100" ibCommission="-1" tradeDate="20260310" currency="USD"/>
                  </Trades>
                </FlexStatement>
              </FlexStatements>
            </FlexQueryResponse>
        """.trimIndent()
        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
        val flexParsed = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(flex3Xml))),
            "REF-3EX",
        )
        val flexBatch = flexParsed.transactions.map { tx ->
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U111111", "IBKR", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = tx.eventType, businessDate = tx.businessDate, currency = tx.currency,
                    symbol = tx.symbol, market = "US", quantityScaled = tx.quantityScaled ?: 0L,
                    unitPriceScaled = tx.unitPriceScaled ?: 0L, grossAmountMinor = tx.grossAmountMinor,
                    feeMinor = tx.feeMinor, source = "sync", institutionCode = "ibkr",
                    externalAccountRef = "U111111", brokerOrderId = tx.externalId,
                    secondaryBrokerOrderIds = tx.secondaryExternalIds,
                )
        }
        val before = container.operationStore.listAllOperations()
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") {
            container.ledgerRepo.previewBrokerImport(flexBatch.map { it.second })
        }
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") {
            container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(flexBatch)
        }
        assertEquals(before, container.operationStore.listAllOperations())

        // Verify exact SQLite position totals: 10 shares (1_000_000_000L) and $2,120.00 (212_000L) — NOT 20 shares / $4,240!
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled), SUM(pe.gross_amount_minor) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(1_000_000_000L, c.getLong(0))
            assertEquals(212_000L, c.getLong(1))
        }

        // Aggregate-only receipt with synthetic `ibkr-ord-...` ID without constituent executions MUST fail closed!
        try {
            vm.recordExecutedOrderToLedgerSync(
                tenShareReceipt.copy(
                    status = "FILLED",
                    executionId = "ibkr-ord-55501",
                    filledQuantityDecimal = "10",
                    avgFillPriceDecimal = "212",
                    verifiedExecutions = emptyList(),
                ),
            )
            fail("Expected RECONCILE_REQUIRED_AGGREGATE_FILL for synthetic aggregate order ID")
        } catch (e: BrokerApiException) {
            assertEquals("RECONCILE_REQUIRED_AGGREGATE_FILL", e.errorCode)
        }

        // P0 #5: Two distinct $1,000 statement deposits (DEP-1 in batch 1, DEP-2 in batch 2) MUST yield $2,000 cash (NOT $1,000)!
        val dep1Res = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(
            listOf(
                io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_DEP", "Deposit Acct", "USD") to
                    io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                        accountId = "", eventType = "DEPOSIT", businessDate = "2026-03-10", currency = "USD",
                        grossAmountMinor = 100_000L, note = "Wire In 1", source = "sync",
                        institutionCode = "ibkr", externalAccountRef = "U_DEP", brokerOrderId = "DEP-1",
                    ),
            ),
        )
        val dep2Res = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(
            listOf(
                io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_DEP", "Deposit Acct", "USD") to
                    io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                        accountId = "", eventType = "DEPOSIT", businessDate = "2026-03-10", currency = "USD",
                        grossAmountMinor = 100_000L, note = "Wire In 2", source = "sync",
                        institutionCode = "ibkr", externalAccountRef = "U_DEP", brokerOrderId = "DEP-2",
                    ),
            ),
        )
        assertEquals(1, dep1Res.committed.size)
        assertEquals(1, dep2Res.committed.size)
        assertEquals(0, dep2Res.skippedOverlapReconcileCount)
        db.rawQuery(
            "SELECT SUM(ce.amount_delta_minor) FROM cash_entries ce INNER JOIN ledger_events le ON le.id = ce.event_id WHERE le.external_account_ref = 'U_DEP' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Two distinct statement deposits DEP-1 & DEP-2 MUST total $2,000", 200_000L, c.getLong(0))
        }
    }

    @Test
    fun r2FinalTwoDbDuplicateBrokerReversalConvergence(): Unit = runBlocking {
        // P0 #7: Two-database real-DDL SQLite replay!
        // Device A materializes broker trade under `evtA`, Device B under `evtB`.
        // Both ingest accepted ops + REVERSAL targeting `evtA` -> BOTH MUST converge to EXACTLY 0 shares!
        val suffix = UUID.randomUUID().toString().take(6)
        val ledgerId = "ledger-conv-$suffix"
        val devA = GildstepAppContainer(appContext = context, dbName = "devA_$suffix.db", cacheDbName = "devAc_$suffix.db", secretCipher = cipher)
        val devB = GildstepAppContainer(appContext = context, dbName = "devB_$suffix.db", cacheDbName = "devBc_$suffix.db", secretCipher = cipher)
        val dbA = devA.ledgerDbHelper.writableDatabase
        val dbB = devB.ledgerDbHelper.writableDatabase
        devA.preferencesRepo.load()
        devB.preferencesRepo.load()

        val keysA = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.generateDeviceIdentityKeys()
        val keysB = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.generateDeviceIdentityKeys()
        val actorA = "actor-A-$suffix"
        val actorB = "actor-B-$suffix"

        fun regPeers(c: GildstepAppContainer) {
            c.operationStore.registerTrustedDevice(
                io.github.suirinx.gildstep.model.TrustedDeviceRecord(
                    deviceId = actorA, ledgerId = ledgerId, displayName = "Dev A", platform = "android",
                    ed25519PublicKeyB64 = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.b64Encode(keysA.ed25519PublicKeyRaw),
                    x25519PublicKeyB64 = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.b64Encode(keysA.x25519PublicKeyRaw),
                    currentActorEpoch = 1, minKeyEpoch = 1, maxKeyEpoch = 1, status = "active", pairedAt = "2026-03-01T00:00:00Z",
                ),
            )
            c.operationStore.registerTrustedDevice(
                io.github.suirinx.gildstep.model.TrustedDeviceRecord(
                    deviceId = actorB, ledgerId = ledgerId, displayName = "Dev B", platform = "windows",
                    ed25519PublicKeyB64 = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.b64Encode(keysB.ed25519PublicKeyRaw),
                    x25519PublicKeyB64 = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.b64Encode(keysB.x25519PublicKeyRaw),
                    currentActorEpoch = 1, minKeyEpoch = 1, maxKeyEpoch = 1, status = "active", pairedAt = "2026-03-01T00:00:00Z",
                ),
            )
        }
        regPeers(devA)
        regPeers(devB)

        fun signAs(
            actor: String,
            keys: io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys,
            seq: Long,
            prevHash: String,
            opId: String,
            opType: String,
            entityId: String,
            payload: kotlinx.serialization.json.JsonObject,
        ): io.github.suirinx.gildstep.sync.operations.WireLedgerOperation {
            val unsigned = io.github.suirinx.gildstep.sync.operations.WireLedgerOperation(
                operationId = opId, protocolVersion = 1, ledgerId = ledgerId, keyEpoch = 1,
                actorId = actor, actorEpoch = 1, actorSequence = seq, dependencies = emptyMap(),
                hlc = "2026-03-10T10:00:0${seq}Z:0000:$actor", businessDate = "2026-03-10",
                opType = opType, entityType = "ledger_event", entityId = entityId, payload = payload,
                recordedAtUtc = "2026-03-10T10:00:0${seq}Z", previousHash = prevHash,
                operationHash = "", actorSignatureB64 = "",
            )
            val hash = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.computeOperationHash(unsigned.toBodyWithoutHashOrSig())
            val sig = io.github.suirinx.gildstep.sync.protocol.SyncCrypto.signOperationHash(hash, keys.ed25519SeedRaw)
            return unsigned.copy(operationHash = hash, actorSignatureB64 = sig)
        }

        val tradePayload = kotlinx.serialization.json.buildJsonObject {
            put("accountId", kotlinx.serialization.json.JsonPrimitive("acc-shared-u1"))
            put("accountName", kotlinx.serialization.json.JsonPrimitive("IBKR Shared"))
            put("symbol", kotlinx.serialization.json.JsonPrimitive("AAPL"))
            put("market", kotlinx.serialization.json.JsonPrimitive("US"))
            put("currency", kotlinx.serialization.json.JsonPrimitive("USD"))
            put("quantity", kotlinx.serialization.json.JsonPrimitive("10"))
            put("unitPrice", kotlinx.serialization.json.JsonPrimitive("200"))
            put("grossAmount", kotlinx.serialization.json.JsonPrimitive("2000"))
            put("institutionCode", kotlinx.serialization.json.JsonPrimitive("ibkr"))
            put("externalAccountRef", kotlinx.serialization.json.JsonPrimitive("U111111"))
            put("brokerOrderId", kotlinx.serialization.json.JsonPrimitive("ORD-CONV-1"))
        }
        val opA = signAs(actorA, keysA, 1L, "0".repeat(64), "op-devA-1", "BUY", "evtA", tradePayload)
        val opB = signAs(actorB, keysB, 1L, "0".repeat(64), "op-devB-1", "BUY", "evtB", tradePayload)
        val revPayload = kotlinx.serialization.json.buildJsonObject {
            put("reversesEventId", kotlinx.serialization.json.JsonPrimitive("evtA"))
            put("reason", kotlinx.serialization.json.JsonPrimitive("Cancel erroneous import"))
        }
        val opRev = signAs(actorA, keysA, 2L, opA.operationHash, "op-devA-rev-2", "REVERSAL", "evt-rev-A", revPayload)

        val engineA = devA.createMergeEngine(ledgerId)
        val engineB = devB.createMergeEngine(ledgerId)

        // Step 1: Device A independently materializes evtA; Device B independently materializes evtB!
        engineA.ingestOperations(listOf(opA), "local")
        engineB.ingestOperations(listOf(opB), "local")

        // Step 2: Both devices sync all accepted ops + REVERSAL targeting evtA!
        engineA.ingestOperations(listOf(opB, opRev), "lan_sync")
        engineB.ingestOperations(listOf(opA, opRev), "lan_sync")

        fun activeShares(db: android.database.sqlite.SQLiteDatabase): Long = db.rawQuery(
            "SELECT COALESCE(SUM(pe.quantity_delta_scaled), 0) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.materialized_status = 'active'",
            emptyArray(),
        ).use { c -> if (c.moveToFirst()) c.getLong(0) else -1L }

        assertEquals("Device A MUST converge to 0 active shares after reversal", 0L, activeShares(dbA))
        assertEquals("Device B MUST ALSO converge to 0 active shares when reversal targets duplicate evtA!", 0L, activeShares(dbB))

        // Verify Device B's REVERSAL row linked non-null `reverses_event_id = 'evtB'`!
        dbB.rawQuery("SELECT reverses_event_id FROM ledger_events WHERE event_type = 'REVERSAL' LIMIT 1", emptyArray()).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("evtB", c.getString(0))
        }
    }

    @Test
    fun r2FinalExchangeOnlyRejectWhatIfScopesSchwabOAuthDisconnectBusyAndPrivacy(): Unit = runBlocking {
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var snapshotHits = 0
        var totalIbkrHits = 0
        var schwabAccountNumHits = 0
        var schwabAccountsHits = 0
        val releaseSlowRefresh = kotlinx.coroutines.CompletableDeferred<Unit>()
        val refreshStarted = kotlinx.coroutines.CompletableDeferred<Unit>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                if (path.startsWith("/v1/api/")) totalIbkrHits++
                return when {
                    path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_r2","expires_in":3600}""")
                    path == "/v1/api/iserver/secdef/search?symbol=EXONLY" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":"123","symbol":"EXONLY","currency":"USD","sections":[{"secType":"STK"}]}]""")
                    path == "/v1/api/iserver/contract/123/info" -> MockResponse().setResponseCode(200)
                        // P1 #2: Generic `exchange: "NYSE"` WITHOUT `listingExchange` / `primaryExchange` MUST REJECT!
                        .setBody("""{"con_id":123,"symbol":"EXONLY","assetClass":"STK","exchange":"NYSE","currency":"USD"}""")
                    path.startsWith("/v1/api/iserver/secdef/info?conid=123") -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":123,"symbol":"EXONLY","secType":"STK","exchange":"NYSE","currency":"USD"}]""")
                    path == "/v1/api/iserver/secdef/search?symbol=AAPL" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":"265598","symbol":"AAPL","currency":"USD","sections":[{"secType":"STK"}]}]""")
                    path == "/v1/api/iserver/contract/265598/info" -> MockResponse().setResponseCode(200)
                        .setBody("""{"con_id":265598,"symbol":"AAPL","instrument_type":"STK","listing_exchange":"NASDAQ","currency":"USD"}""")
                    path.startsWith("/v1/api/iserver/marketdata/snapshot") -> {
                        snapshotHits++
                        MockResponse().setResponseCode(200).setBody("""[{"conid":265598,"31":"220.0"}]""")
                    }
                    path == "/v1/api/iserver/account/U111111/orders/whatif" -> MockResponse().setResponseCode(200)
                        .setBody("""{"amount":{"amount":"2,200.00 USD","commission":"1.00 USD","total":"2,201.00 USD"}}""")
                    path == "/v1/api/portfolio/accounts" -> {
                        refreshStarted.complete(Unit)
                        runBlocking { runCatching { kotlinx.coroutines.withTimeout(2_000L) { releaseSlowRefresh.await() } } }
                        MockResponse().setResponseCode(200).setBody("""[{"accountId":"U111111","accountTitle":"IBKR","currency":"USD"}]""")
                    }
                    path == "/v1/oauth/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_s_r2","refresh_token":"ref_s_r2","expires_in":1800}""")
                    path == "/trader/v1/accounts/accountNumbers" -> {
                        schwabAccountNumHits++
                        MockResponse().setResponseCode(200).setBody("""[{"accountNumber":"1111","hashValue":"H1"}]""")
                    }
                    path.startsWith("/trader/v1/accounts") -> {
                        schwabAccountsHits++
                        MockResponse().setResponseCode(200).setBody("""[]""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val baseRoot = server.url("").toString().trimEnd('/')
        var activeIbkrScopes = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(contractInfo = true, quotes = false)
        val ibkr = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            allowUnverifiedOAuth2ForTest = true,
            readableScopesProvider = { activeIbkrScopes },
        )
        ibkr.saveConfig(
            IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                oauthClientId = "cid-r2",
                oauthKeyId = "kid-r2",
                accountId = "U111111",
            ),
            privateKeyPem = privateKeyPem,
        )

        // P1 #2 Android: Generic `exchange: "NYSE"` without `listingExchange` MUST be rejected!
        try {
            ibkr.resolveContract("EXONLY")
            fail("Expected CONID_NOT_FOUND for exchange-only response lacking listingExchange")
        } catch (e: BrokerApiException) {
            assertEquals("CONID_NOT_FOUND", e.errorCode)
        }

        // P1 #6 Android: previewOrderWhatIf with contractInfo=false -> DISABLED_BY_USER with 0 HTTP calls!
        val draft = BrokerOrderDraft(
            provider = BrokerProviderId.IBKR_LIVE, accountId = "U111111", symbol = "AAPL",
            side = BrokerOrderSide.BUY, orderType = BrokerOrderType.LIMIT, quantityDecimal = "10", limitPriceDecimal = "220.00",
        )
        activeIbkrScopes = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(contractInfo = false, quotes = false)
        totalIbkrHits = 0
        try {
            ibkr.previewOrderWhatIf("U111111", draft)
            fail("Expected DISABLED_BY_USER when contractInfo=false")
        } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        assertEquals("previewOrderWhatIf with contractInfo=false MUST make 0 IBKR HTTP calls", 0, totalIbkrHits)

        // P1 #6 Android: previewOrderWhatIf with contractInfo=true, quotes=false -> succeeds with 0 snapshot calls!
        activeIbkrScopes = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(contractInfo = true, quotes = false)
        snapshotHits = 0
        val previewOk = ibkr.previewOrderWhatIf("U111111", draft)
        assertTrue(previewOk.canSubmit)
        assertEquals("previewOrderWhatIf with quotes=false MUST make 0 marketdata/snapshot calls", 0, snapshotHits)

        // P1 #6 Android (Schwab OAuth completion with accountsAndBalances=false -> 0 /accountNumbers or /accounts calls!)
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r2f3_$suffix.db",
            cacheDbName = "r2f3c_$suffix.db",
            secretCipher = cipher,
        )
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        container.preferencesRepo.saveBrokerReadableScopes(
            io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults().copy(
                schwab = io.github.suirinx.gildstep.broker.SchwabReadableScopes(accountsAndBalances = false, positions = false, orders = false, transactions = false),
            ),
        )
        val schwabForOAuth = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = baseRoot,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            readableScopesProvider = { container.preferencesRepo.currentBrokerReadableScopesSync().schwab },
        )
        // Inject test Schwab & IBKR clients onto container via reflection or test VM cleanly
        val schwabField = GildstepAppContainer::class.java.getDeclaredField("schwabClient\$delegate").apply { isAccessible = true }
        schwabField.set(container, lazyOf(schwabForOAuth))
        val ibkrField = GildstepAppContainer::class.java.getDeclaredField("androidIbkrLiveClient\$delegate").apply { isAccessible = true }
        ibkrField.set(container, lazyOf(ibkr))

        schwabForOAuth.saveClientCredentials("cid-oa", "csec-oa")
        val vm = BrokerConnectViewModel(container)
        waitUntil { !vm.uiState.value.isBusy }
        vm.handleSchwabCallbackUri("auth_code_123456")
        waitUntil { vm.uiState.value.statusCode == "SCHWAB_CONNECTED" && !vm.uiState.value.isBusy }
        assertEquals("OAuth completion with accountsAndBalances=false MUST make 0 /accountNumbers calls", 0, schwabAccountNumHits)
        assertEquals("OAuth completion with accountsAndBalances=false MUST make 0 /accounts calls", 0, schwabAccountsHits)

        // P2 #1: Start IBKR refresh -> disconnect mid-flight -> isBusy MUST be false immediately and after job unwinds!
        vm.refreshIbkrLiveAccountsAndOrders()
        waitUntil { refreshStarted.isCompleted }
        vm.disconnectIbkrLive()
        assertFalse("isBusy MUST clear immediately on disconnect mid-refresh", vm.uiState.value.isBusy)
        releaseSlowRefresh.complete(Unit)
        delay(50)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertFalse("isBusy MUST stay false after cancelled refresh job unwinds", vm.uiState.value.isBusy)

        // P1 #7 Android: Verify draft symbol input clearing + preview/receipt symbol & side masking under privacyMasked == true!
        val screenSrc = java.io.File("src/main/kotlin/io/github/suirinx/gildstep/ui/screens/BrokerConnectScreen.kt").readText()
        assertTrue("Draft symbol input must clear value when privacyMasked", screenSrc.contains("value = if (privacyMasked) \"\" else draft.symbol"))
        assertTrue("Order preview must mask symbol and side under privacyMasked", screenSrc.contains("val maskedPreviewSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else preview.symbol") && screenSrc.contains("val maskedPreviewSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else preview.side.name"))
        assertTrue("Order receipt must mask symbol and side under privacyMasked", screenSrc.contains("val maskedReceiptSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else receipt.symbol") && screenSrc.contains("val maskedReceiptSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else receipt.side.name"))
    }

    @Test
    fun r3FinalAuthoritativeMultiFillFlexIdsUnnumberedCashAndSchwabMultiLeg(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r3f1_$suffix.db",
            cacheDbName = "r3f1c_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)

        // P0 #2: Identical-economics fills with distinct authoritative IDs (`E1` 5@$100, then `E2` 5@$100 + `E3` 2@$110)
        // MUST ALL book cleanly -> 12 shares & $1,220 (NEVER suppressed by economic overlap!)
        val receipt1 = BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = "U_R3_MULTI",
            orderId = "ORD-R3-1",
            executionId = "E1",
            status = "FILLED",
            symbol = "MSFT",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "5",
            filledQuantityDecimal = "5",
            avgFillPriceDecimal = "100",
            fillDateIso = "2026-03-11",
            submittedAtUtc = "2026-03-11T14:00:00Z",
            verifiedExecutions = listOf(
                io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
                    "E1", "ORD-R3-1", "U_R3_MULTI", "MSFT", "BUY", "5", "100", 0L, "2026-03-11", 100L, authoritative = true,
                ),
            ),
        )
        assertTrue(vm.recordExecutedOrderToLedgerSync(receipt1))
        delay(5)
        val receipt2 = BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = "U_R3_MULTI",
            orderId = "ORD-R3-2",
            executionId = "E2",
            status = "FILLED",
            symbol = "MSFT",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "7",
            filledQuantityDecimal = "7",
            avgFillPriceDecimal = "102.8571",
            fillDateIso = "2026-03-11",
            submittedAtUtc = "2026-03-11T14:01:00Z",
            verifiedExecutions = listOf(
                io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
                    "E2", "ORD-R3-2", "U_R3_MULTI", "MSFT", "BUY", "5", "100", 0L, "2026-03-11", 200L, authoritative = true,
                ),
                io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
                    "E3", "ORD-R3-2", "U_R3_MULTI", "MSFT", "BUY", "2", "110", 0L, "2026-03-11", 201L, authoritative = true,
                ),
            ),
        )
        assertTrue(vm.recordExecutedOrderToLedgerSync(receipt2))
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled), SUM(pe.gross_amount_minor) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'U_R3_MULTI' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("E1 + E2 + E3 MUST equal 12 shares", 1_200_000_000L, c.getLong(0))
            assertEquals("E1 + E2 + E3 MUST equal $1,220", 122_000L, c.getLong(1))
        }

        // P0 #2 partial-overlap surfaced error: manual non-authoritative fill already booked -> booking receipt overlapping it MUST throw IMPORT_OVERLAP_RECONCILE_REQUIRED
        val manualAccount = container.accountRepo.createAccount(
            "Partial Acct", AccountType.BROKER, "USD", notes = "externalAccountRef:ibkr:U_R3_PARTIAL",
        )
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = manualAccount.id, eventType = "BUY", businessDate = "2026-03-11", currency = "USD",
                symbol = "QQQ", market = "US", quantityScaled = 500_000_000L, unitPriceScaled = 100_000_000L,
                grossAmountMinor = 50_000L, institutionCode = "ibkr", externalAccountRef = "U_R3_PARTIAL",
            ),
        )
        delay(5)
        try {
            vm.recordExecutedOrderToLedgerSync(
                BrokerOrderReceipt(
                    provider = BrokerProviderId.IBKR_LIVE,
                    accountId = "U_R3_PARTIAL",
                    orderId = "ORD-R3-P",
                    executionId = "EP-1",
                    status = "FILLED",
                    symbol = "QQQ",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.LIMIT,
                    quantityDecimal = "7",
                    filledQuantityDecimal = "7",
                    avgFillPriceDecimal = "102.8571",
                    fillDateIso = "2026-03-11",
                    submittedAtUtc = "2026-03-11T14:05:00Z",
                    verifiedExecutions = listOf(
                        io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
                            "EP-1", "ORD-R3-P", "U_R3_PARTIAL", "QQQ", "BUY", "5", "100", 0L, "2026-03-11", 300L, authoritative = true,
                        ),
                        io.github.suirinx.gildstep.broker.BrokerExecutionFillItem(
                            "EP-2", "ORD-R3-P", "U_R3_PARTIAL", "QQQ", "BUY", "2", "110", 0L, "2026-03-11", 301L, authoritative = true,
                        ),
                    ),
                ),
            )
            fail("Expected IMPORT_OVERLAP_RECONCILE_REQUIRED on partial overlap")
        } catch (e: BrokerApiException) {
            assertEquals("IMPORT_OVERLAP_RECONCILE_REQUIRED", e.errorCode)
        }

        // P0 #3: Flex strict ID precedence (`ibExecID > tradeID > transactionID`, NEVER shared `ibOrderID`) + `TRD-1` -> `EX-1`/`TRD-1` dedup!
        val flexClient = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
        val flexPrecedenceXml = """
            <FlexQueryResponse queryName="PrecTest" type="AF">
              <FlexStatements count="1">
                <FlexStatement accountId="U_FLEX_PREC" fromDate="20260301" toDate="20260315">
                  <Trades>
                    <Trade ibExecID="" tradeID="" transactionID="TX-1" ibOrderID="ORDER-1" symbol="NVDA" assetCategory="STK" buySell="BUY" quantity="4" tradePrice="120" proceeds="-480" tradeDate="20260311" currency="USD"/>
                    <Trade ibExecID="" tradeID="" transactionID="" ibOrderID="ORDER-2" symbol="NVDA" assetCategory="STK" buySell="BUY" quantity="3" tradePrice="121" proceeds="-363" tradeDate="20260311" currency="USD"/>
                  </Trades>
                </FlexStatement>
              </FlexStatements>
            </FlexQueryResponse>
        """.trimIndent()
        val precParsed = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(flexPrecedenceXml))),
            "REF-PREC",
        )
        assertEquals(2, precParsed.transactions.size)
        assertEquals("TX-1", precParsed.transactions[0].externalId)
        assertTrue(precParsed.transactions[0].externalIdAuthoritative)
        assertFalse(precParsed.transactions[0].secondaryExternalIds.contains("ORDER-1"))
        assertTrue(precParsed.transactions[1].externalId.startsWith("synthetic:ibkr-trade:"))
        assertFalse(precParsed.transactions[1].externalIdAuthoritative)
        assertFalse(precParsed.transactions[1].secondaryExternalIds.contains("ORDER-2"))

        // Import `TRD-1` (without ibExecID) followed by `ibExecID="EX-1" tradeID="TRD-1"` -> stays 10 shares / $1,000!
        val flexBatch1Xml = """
            <FlexQueryResponse queryName="FlexStep1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_FLEX_DEDUP" fromDate="20260301" toDate="20260315">
                <Trades><Trade tradeID="TRD-1" ibOrderID="ORD-S1" symbol="SPY" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260311" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val flexBatch2Xml = """
            <FlexQueryResponse queryName="FlexStep2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_FLEX_DEDUP" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-1" tradeID="TRD-1" ibOrderID="ORD-S1" symbol="SPY" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260311" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        fun mapFlexBatch(acct: String, xml: String) = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(xml))),
            "REF-MAP",
        ).transactions.map { tx ->
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", acct, "IBKR", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = tx.eventType, businessDate = tx.businessDate, currency = tx.currency,
                    symbol = tx.symbol, market = "US", quantityScaled = tx.quantityScaled ?: 0L,
                    unitPriceScaled = tx.unitPriceScaled ?: 0L, grossAmountMinor = tx.grossAmountMinor,
                    feeMinor = tx.feeMinor, source = "sync", institutionCode = "ibkr",
                    externalAccountRef = acct, brokerOrderId = tx.externalId,
                    secondaryBrokerOrderIds = tx.secondaryExternalIds,
                    externalIdAuthoritative = tx.externalIdAuthoritative,
                )
        }
        assertEquals(1, container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlexBatch("U_FLEX_DEDUP", flexBatch1Xml)).committed.size)
        val flexStep2Res = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlexBatch("U_FLEX_DEDUP", flexBatch2Xml))
        assertEquals(0, flexStep2Res.committed.size)
        assertEquals(1, flexStep2Res.skippedActiveCount)
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled), SUM(pe.gross_amount_minor) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'U_FLEX_DEDUP' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(1_000_000_000L, c.getLong(0))
            assertEquals(100_000L, c.getLong(1))
        }

        // P0 #7: Unnumbered $1,000 Flex deposit gets `synthetic:flex-cash:...` + `externalIdAuthoritative=false`;
        // re-importing in a wider statement where row ordinal shifts MUST reconcile without double-posting ($1,200 total, NOT $2,200)!
        val unnumberedCash1 = """
            <FlexQueryResponse queryName="Cash1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_FLEX_CASH" fromDate="20260310" toDate="20260315">
                <CashTransactions>
                  <CashTransaction type="Deposits/Withdrawals" amount="1000" currency="USD" dateTime="20260310" description="Wire"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val unnumberedCash2 = """
            <FlexQueryResponse queryName="Cash2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_FLEX_CASH" fromDate="20260301" toDate="20260315">
                <CashTransactions>
                  <CashTransaction type="Deposits/Withdrawals" amount="200" currency="USD" dateTime="20260301" description="Earlier Wire"/>
                  <CashTransaction type="Deposits/Withdrawals" amount="1000" currency="USD" dateTime="20260310" description="Wire"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val parsedCash1 = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(unnumberedCash1))),
            "REF-C1",
        )
        assertTrue(parsedCash1.transactions.single().externalId.startsWith("synthetic:flex-cash:"))
        assertFalse(parsedCash1.transactions.single().externalIdAuthoritative)
        assertEquals(1, container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlexBatch("U_FLEX_CASH", unnumberedCash1)).committed.size)
        delay(5)
        val cash2Res = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlexBatch("U_FLEX_CASH", unnumberedCash2))
        assertEquals("Only the earlier $200 wire should commit; shifted-ordinal $1,000 wire MUST reconcile", 1, cash2Res.committed.size)
        assertEquals(1, cash2Res.skippedOverlapReconcileCount)
        db.rawQuery(
            "SELECT SUM(ce.amount_delta_minor) FROM cash_entries ce INNER JOIN ledger_events le ON le.id = ce.event_id WHERE le.external_account_ref = 'U_FLEX_CASH' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Total cash MUST stay $1,200 (not $2,200)", 120_000L, c.getLong(0))
        }

        // P0 #8: 3-leg Schwab order execution without per-leg authoritative `activityId` -> fails closed (`RECONCILE_REQUIRED_AGGREGATE_FILL`),
        // then importing 3 authoritative `/transactions` `activityId`s yields EXACTLY 10 shares & $2,120!
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/oauth/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_3l","refresh_token":"ref_3l","expires_in":1800}""")
                    path == "/trader/v1/accounts/HASH_3L/orders/90003" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            {
                              "orderId": 90003,
                              "status": "FILLED",
                              "filledQuantity": 10,
                              "orderLegCollection": [{"instruction":"BUY","instrument":{"symbol":"AAPL"}}],
                              "orderActivityCollection": [
                                {
                                  "activityType": "EXECUTION",
                                  "activityId": 9001,
                                  "executionType": "FILL",
                                  "executionLegs": [
                                    {"legId": 1, "quantity": 3, "price": 200.0, "time": "2026-03-11T15:00:00Z"},
                                    {"legId": 2, "quantity": 2, "price": 210.0, "time": "2026-03-11T15:00:01Z"},
                                    {"legId": 3, "quantity": 5, "price": 220.0, "time": "2026-03-11T15:00:02Z"}
                                  ]
                                }
                              ]
                            }
                            """.trimIndent(),
                        )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val schwab3L = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            readableScopesProvider = { io.github.suirinx.gildstep.broker.SchwabReadableScopes(orders = true, transactions = true) },
        )
        schwab3L.saveClientCredentials("cid-3l", "csec-3l")
        schwab3L.exchangeAuthorizationCode("code-3l")
        val legs = schwab3L.fetchOrderExecutionLegs("HASH_3L", "90003")
        assertEquals(3, legs.size)
        assertTrue("Multi-leg Schwab execution sharing one activityId MUST be non-authoritative", legs.all { !it.authoritative && it.executionId.startsWith("schwab-agg:") })
        try {
            vm.recordExecutedOrderToLedgerSync(
                BrokerOrderReceipt(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = "HASH_3L",
                    orderId = "90003",
                    executionId = legs.first().executionId,
                    status = "FILLED",
                    symbol = "AAPL",
                    side = BrokerOrderSide.BUY,
                    orderType = BrokerOrderType.LIMIT,
                    quantityDecimal = "10",
                    filledQuantityDecimal = "10",
                    avgFillPriceDecimal = "212",
                    fillDateIso = "2026-03-11",
                    submittedAtUtc = "2026-03-11T15:00:00Z",
                    requiresReconciliation = true,
                    verifiedExecutions = emptyList(),
                ),
            )
            fail("Expected RECONCILE_REQUIRED_AGGREGATE_FILL for non-authoritative Schwab multi-leg fill")
        } catch (e: BrokerApiException) {
            assertEquals("RECONCILE_REQUIRED_AGGREGATE_FILL", e.errorCode)
        }
        // Now import the 3 authoritative Schwab `/transactions` activityIds -> EXACTLY 10 shares & $2,120!
        val schwabTxBatch = listOf(
            Triple("ACT-3L-1", 300_000_000L, 60_000L to 200_000_000L),
            Triple("ACT-3L-2", 200_000_000L, 42_000L to 210_000_000L),
            Triple("ACT-3L-3", 500_000_000L, 110_000L to 220_000_000L),
        ).map { (actId, qty, grossPrice) ->
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("schwab", "HASH_3L", "Schwab 3L", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = "BUY", businessDate = "2026-03-11", currency = "USD",
                    symbol = "AAPL", market = "US", quantityScaled = qty, unitPriceScaled = grossPrice.second,
                    grossAmountMinor = grossPrice.first, source = "sync", institutionCode = "schwab",
                    externalAccountRef = "HASH_3L", brokerOrderId = actId,
                )
        }
        val schwab3LRes = container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(schwabTxBatch)
        assertEquals(3, schwab3LRes.committed.size)
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled), SUM(pe.gross_amount_minor) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'HASH_3L' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(1_000_000_000L, c.getLong(0))
            assertEquals(212_000L, c.getLong(1))
        }
    }

    @Test
    fun r3FinalIbkrContractConflictWhatIfEpochCancelScopePrivacyAndBusyOverlap(): Unit = runBlocking {
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var whatIfPosts = 0
        var cancelHttpHits = 0
        var portfolioAccountsHits = 0
        val refreshStarted = kotlinx.coroutines.CompletableDeferred<Unit>()
        val releaseRefresh = kotlinx.coroutines.CompletableDeferred<Unit>()
        lateinit var ibkrRef: AndroidIbkrLiveClient

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_r3","expires_in":3600}""")
                    path == "/v1/api/iserver/secdef/search?symbol=CONFLICT" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":"777","symbol":"CONFLICT","currency":"USD","sections":[{"secType":"STK"}]}]""")
                    path == "/v1/api/iserver/contract/777/info" -> MockResponse().setResponseCode(200)
                        // Primary contract/info explicitly reports non-US LSE / GBP!
                        .setBody("""{"con_id":777,"symbol":"CONFLICT","instrument_type":"STK","listing_exchange":"LSE","currency":"GBP"}""")
                    path.startsWith("/v1/api/iserver/secdef/info?conid=777") -> MockResponse().setResponseCode(200)
                        // Secondary secdef/info disagrees with NYSE / USD — MUST NEVER override primary conflict!
                        .setBody("""[{"conid":777,"symbol":"CONFLICT","secType":"STK","listingExchange":"NYSE","currency":"USD"}]""")
                    path == "/v1/api/iserver/secdef/search?symbol=AAPL" -> MockResponse().setResponseCode(200)
                        .setBody("""[{"conid":"265598","symbol":"AAPL","currency":"USD","sections":[{"secType":"STK"}]}]""")
                    path == "/v1/api/iserver/contract/265598/info" -> MockResponse().setResponseCode(200)
                        .setBody("""{"con_id":265598,"symbol":"AAPL","instrument_type":"STK","listing_exchange":"NASDAQ","currency":"USD"}""")
                    path.startsWith("/v1/api/iserver/marketdata/snapshot") -> {
                        // Simulate gateway config switch DURING prewarm!
                        ibkrRef.saveConfig(
                            IbkrLiveConfig(
                                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                                oauthClientId = "cid-r3-switched",
                                oauthKeyId = "kid-r3-switched",
                                accountId = "U111111",
                            ),
                            privateKeyPem = privateKeyPem,
                        )
                        MockResponse().setResponseCode(200).setBody("""[{"conid":265598,"31":"220.0"}]""")
                    }
                    path == "/v1/api/iserver/account/U111111/orders/whatif" -> {
                        whatIfPosts++
                        MockResponse().setResponseCode(200).setBody("""{"amount":{"amount":"2,200.00 USD"}}""")
                    }
                    path.startsWith("/v1/api/iserver/account/orders") || path.contains("/order/") -> {
                        cancelHttpHits++
                        MockResponse().setResponseCode(200).setBody("""{"orders":[]}""")
                    }
                    path == "/v1/api/portfolio/accounts" -> {
                        portfolioAccountsHits++
                        refreshStarted.complete(Unit)
                        runBlocking { runCatching { kotlinx.coroutines.withTimeout(2_000L) { releaseRefresh.await() } } }
                        MockResponse().setResponseCode(200).setBody("""[{"accountId":"U111111","accountTitle":"IBKR","currency":"USD"}]""")
                    }
                    else -> MockResponse().setResponseCode(200).setBody("{}")
                }
            }
        }

        val baseRoot = server.url("").toString().trimEnd('/')
        var activeScopes = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(
            accountsAndBalances = true,
            positions = false,
            orders = true,
            executionsAndTrades = false,
            contractInfo = true,
            quotes = true,
        )
        ibkrRef = AndroidIbkrLiveClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            oauthBaseUrl = "$baseRoot/v1/api",
            oauthTokenUrl = "$baseRoot/oauth2/api/v1/token",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            allowUnverifiedOAuth2ForTest = true,
            readableScopesProvider = { activeScopes },
        )
        ibkrRef.saveConfig(
            IbkrLiveConfig(
                mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                oauthClientId = "cid-r3",
                oauthKeyId = "kid-r3",
                accountId = "U111111",
            ),
            privateKeyPem = privateKeyPem,
        )

        // P1 #2 Android: Primary contract/info LSE/GBP conflict MUST reject even when secdef/info claims NYSE/USD!
        try {
            ibkrRef.resolveContract("CONFLICT")
            fail("Expected CONID_NOT_FOUND when primary contract/info reports conflicting LSE/GBP")
        } catch (e: BrokerApiException) {
            assertEquals("CONID_NOT_FOUND", e.errorCode)
        }

        // P1 #2 Android: Switching IBKR config during previewOrderWhatIf prewarm MUST abort with SESSION_ENDPOINT_CHANGED & 0 /whatif POSTs!
        val draft = BrokerOrderDraft(
            provider = BrokerProviderId.IBKR_LIVE, accountId = "U111111", symbol = "AAPL",
            side = BrokerOrderSide.BUY, orderType = BrokerOrderType.LIMIT, quantityDecimal = "10", limitPriceDecimal = "220.00",
        )
        whatIfPosts = 0
        try {
            ibkrRef.previewOrderWhatIf("U111111", draft)
            fail("Expected SESSION_ENDPOINT_CHANGED when gateway config changed during prewarm")
        } catch (e: BrokerApiException) {
            assertEquals("SESSION_ENDPOINT_CHANGED", e.errorCode)
        }
        assertEquals("0 /whatif POSTs allowed after gateway config generation change", 0, whatIfPosts)

        // P1 #5: cancelOrder with `orders = false` MUST fail closed with DISABLED_BY_USER and 0 HTTP calls!
        activeScopes = activeScopes.copy(orders = false)
        cancelHttpHits = 0
        try {
            ibkrRef.cancelOrder("U111111", "999001", expectedSymbol = "AAPL", expectedConid = 265598L, expectedSide = "BUY")
            fail("Expected DISABLED_BY_USER when ibkrGateway.orders is disabled")
        } catch (e: BrokerApiException) {
            assertEquals("DISABLED_BY_USER", e.errorCode)
        }
        assertEquals("cancelOrder with orders=false MUST make 0 HTTP calls", 0, cancelHttpHits)

        // Privacy masking on the remaining order surfaces.
        val screenSrc = java.io.File("src/main/kotlin/io/github/suirinx/gildstep/ui/screens/BrokerConnectScreen.kt").readText()
        assertTrue("Cancel Order dialog must mask symbol & side", screenSrc.contains("val safeCancelSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.symbol") && screenSrc.contains("val safeCancelSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.side"))
        assertFalse("No manual fill entry form", screenSrc.contains("bookingFillPriceText"))
        assertTrue("WorkingOrdersSectionCard must mask symbol & side", screenSrc.contains("val safeOrderSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.symbol") && screenSrc.contains("val safeOrderSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.side"))

        // P2 #1: Overlapping refreshIbkrLiveAccountsAndOrders() while isBusy == true MUST NOT steal busyOwnerToken or cancel active refresh!
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r3f2_$suffix.db",
            cacheDbName = "r3f2c_$suffix.db",
            secretCipher = cipher,
        )
        container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        container.preferencesRepo.saveBrokerReadableScopes(
            io.github.suirinx.gildstep.broker.BrokerReadableScopesConfig.defaults().copy(
                ibkrGateway = io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(
                    accountsAndBalances = true, positions = false, orders = false, executionsAndTrades = false,
                ),
            ),
        )
        val ibkrField = GildstepAppContainer::class.java.getDeclaredField("androidIbkrLiveClient\$delegate").apply { isAccessible = true }
        ibkrField.set(container, lazyOf(ibkrRef))
        val vm = BrokerConnectViewModel(container)
        waitUntil { !vm.uiState.value.isBusy }

        portfolioAccountsHits = 0
        vm.refreshIbkrLiveAccountsAndOrders()
        assertTrue("First refresh must immediately set isBusy=true", vm.uiState.value.isBusy)
        waitUntil { refreshStarted.isCompleted }
        // Overlapping second call while busy MUST be a pure no-op!
        vm.refreshIbkrLiveAccountsAndOrders()
        assertTrue("Overlapping refresh must leave active refresh isBusy=true", vm.uiState.value.isBusy)
        releaseRefresh.complete(Unit)
        waitUntil { !vm.uiState.value.isBusy }
        assertFalse("isBusy MUST clear cleanly to false once the active refresh completes", vm.uiState.value.isBusy)
        assertEquals("Overlapping call MUST NOT trigger a second /portfolio/accounts request", 1, portfolioAccountsHits)
    }

    @Test
    fun r4SignoffAliasPersistenceOrdinalShiftFeeTaxAndSchwabTx(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val dbName = "r4f1_$suffix.db"
        val cacheName = "r4f1c_$suffix.db"
        val container = GildstepAppContainer(
            appContext = context,
            dbName = dbName,
            cacheDbName = cacheName,
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val flexClient = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
        fun mapFlex(acct: String, xml: String) = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(xml))),
            "REF-R4",
        ).transactions.map { tx ->
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", acct, "IBKR R4", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = tx.eventType, businessDate = tx.businessDate, currency = tx.currency,
                    symbol = tx.symbol, market = "US", quantityScaled = tx.quantityScaled ?: 0L,
                    unitPriceScaled = tx.unitPriceScaled ?: 0L, grossAmountMinor = tx.grossAmountMinor,
                    feeMinor = tx.feeMinor, taxMinor = tx.taxMinor, source = "sync", institutionCode = "ibkr",
                    externalAccountRef = acct, brokerOrderId = tx.externalId,
                    secondaryBrokerOrderIds = tx.secondaryExternalIds,
                    namespacedBrokerOrderIds = tx.namespacedExternalIds,
                    externalIdAuthoritative = tx.externalIdAuthoritative,
                )
        }

        // P0 #5a: Reverse import order (`EX-1 + TRD-1` followed by `TRD-1` alone across fresh repo restart) -> EXACTLY 10 shares!
        val xmlExAndTrd = """
            <FlexQueryResponse queryName="Rev1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_REV" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-1" tradeID="TRD-1" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlTrdOnly = """
            <FlexQueryResponse queryName="Rev2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_REV" fromDate="20260301" toDate="20260315">
                <Trades><Trade tradeID="TRD-1" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        assertEquals(1, container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_REV", xmlExAndTrd)).committed.size)
        db.execSQL("DELETE FROM broker_id_aliases WHERE external_account_ref = 'U_R4_REV'")
        // Simulate restart with fresh GildstepAppContainer pointing to the same SQLite DB
        val restarted = GildstepAppContainer(appContext = context, dbName = dbName, cacheDbName = cacheName, secretCipher = cipher)
        val revRes = restarted.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_REV", xmlTrdOnly))
        assertEquals("TRD-1 alone after restart MUST deduplicate via persisted trade:TRD-1 alias", 0, revRes.committed.size)
        assertEquals(1, revRes.skippedActiveCount)
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'U_R4_REV' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(1_000_000_000L, c.getLong(0))
        }

        // Adding a secondary execution ID must not permit dropping the primary trade ID on restart.
        val xmlStep1 = """
            <FlexQueryResponse queryName="T1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_TRANS" fromDate="20260301" toDate="20260315">
                <Trades><Trade tradeID="TRD-2" symbol="MSFT" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="200" proceeds="-2000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlStep2 = """
            <FlexQueryResponse queryName="T2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_TRANS" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-2" tradeID="TRD-2" symbol="MSFT" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="200" proceeds="-2000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlStep3 = """
            <FlexQueryResponse queryName="T3" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_TRANS" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-2" symbol="MSFT" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="200" proceeds="-2000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        assertEquals(1, restarted.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_TRANS", xmlStep1)).committed.size)
        val step2Res = restarted.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_TRANS", xmlStep2))
        assertEquals(0, step2Res.committed.size)
        assertEquals(1, step2Res.skippedActiveCount)
        val restarted2 = GildstepAppContainer(appContext = context, dbName = dbName, cacheDbName = cacheName, secretCipher = cipher)
        val stripped = mapFlex("U_R4_TRANS", xmlStep3)
        assertBrokerBlock("BROKER_IMPORT_FORMAT_MISMATCH") {
            restarted2.ledgerRepo.previewBrokerImport(stripped.map { it.second })
        }
        assertBrokerBlock("BROKER_IMPORT_FORMAT_MISMATCH") {
            restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(stripped)
        }
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'U_R4_TRANS' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(1_000_000_000L, c.getLong(0))
        }

        // P0 #5c: $100 dividend + -$30 withholding sharing `actionID="ACT-1"` with distinct `transactionID`s -> $70 net cash (NOT $100)!
        // The next batch mixes two different primary namespaces on one account.
        val xmlDivAndTax = """
            <FlexQueryResponse queryName="DivTax" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_DIV" fromDate="20260301" toDate="20260315">
                <CashTransactions>
                  <CashTransaction type="Dividends" transactionID="D1" actionID="ACT-1" symbol="AAPL" amount="100" currency="USD" dateTime="20260310" description="AAPL Dividend"/>
                  <CashTransaction type="Withholding Tax" transactionID="W1" actionID="ACT-1" symbol="AAPL" amount="-30" currency="USD" dateTime="20260310" description="AAPL Tax"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val divTaxRes = restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_DIV", xmlDivAndTax))
        assertEquals("Both $100 dividend and -$30 withholding MUST commit despite shared actionID", 2, divTaxRes.committed.size)
        db.rawQuery(
            "SELECT SUM(ce.amount_delta_minor) FROM cash_entries ce INNER JOIN ledger_events le ON le.id = ce.event_id WHERE le.external_account_ref = 'U_R4_DIV' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Net cash MUST be $70 (7,000 cents)", 7_000L, c.getLong(0))
        }
        val xmlCrossNs = """
            <FlexQueryResponse queryName="CrossNs" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_NS" fromDate="20260301" toDate="20260315">
                <Trades>
                  <Trade transactionID="9991" symbol="NVDA" assetCategory="STK" buySell="BUY" quantity="5" tradePrice="100" proceeds="-500" tradeDate="20260310" currency="USD"/>
                  <Trade tradeID="9991" symbol="NVDA" assetCategory="STK" buySell="BUY" quantity="5" tradePrice="100" proceeds="-500" tradeDate="20260310" currency="USD"/>
                </Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        assertBrokerBlock("BROKER_IMPORT_FORMAT_MISMATCH") {
            restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_NS", xmlCrossNs))
        }
        assertFalse(restarted2.accountRepo.listAccounts().any { it.notes.orEmpty().contains("U_R4_NS") })

        // P0 #6: Same-day unnumbered deposit ordinal shift ($1,000 row 0, then prepend NEW $200 row 0 + $1,000 row 1 on SAME date) -> $1,200 cash (NOT $1,000)!
        val xmlSameDay1 = """
            <FlexQueryResponse queryName="SD1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_SD" fromDate="20260310" toDate="20260310">
                <CashTransactions>
                  <CashTransaction type="Deposits/Withdrawals" amount="1000" currency="USD" dateTime="20260310" description="Wire 1000"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlSameDay2 = """
            <FlexQueryResponse queryName="SD2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_SD" fromDate="20260310" toDate="20260310">
                <CashTransactions>
                  <CashTransaction type="Deposits/Withdrawals" amount="200" currency="USD" dateTime="20260310" description="Wire 200"/>
                  <CashTransaction type="Deposits/Withdrawals" amount="1000" currency="USD" dateTime="20260310" description="Wire 1000"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        assertEquals(1, restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_SD", xmlSameDay1)).committed.size)
        // Verify synthetic row stored `broker_order_id = NULL`
        db.rawQuery("SELECT broker_order_id FROM ledger_events WHERE external_account_ref = 'U_R4_SD' LIMIT 1", emptyArray()).use { c ->
            assertTrue(c.moveToFirst())
            assertTrue("Synthetic unnumbered deposit MUST persist broker_order_id = NULL", c.isNull(0))
        }
        delay(5)
        val sd2Res = restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_SD", xmlSameDay2))
        assertEquals("Prepended $200 same-day deposit MUST commit while shifted $1,000 deduplicates", 1, sd2Res.committed.size)
        assertEquals(1, sd2Res.skippedOverlapReconcileCount)
        db.rawQuery(
            "SELECT SUM(ce.amount_delta_minor) FROM cash_entries ce INNER JOIN ledger_events le ON le.id = ce.event_id WHERE le.external_account_ref = 'U_R4_SD' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Final cash MUST be $1,200 (120,000 cents)", 120_000L, c.getLong(0))
        }

        // P0 #7: Zero-gross unnumbered Flex withholding tax (`gross=0, tax=3000`) & fee (`gross=0, fee=500`) re-imported after prepending another row -> debited ONCE!
        val xmlFeeTax1 = """
            <FlexQueryResponse queryName="FT1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_FT" fromDate="20260312" toDate="20260312">
                <CashTransactions>
                  <CashTransaction type="Withholding Tax" amount="-30" currency="USD" dateTime="20260312" description="Tax"/>
                  <CashTransaction type="Other Fees" amount="-5" currency="USD" dateTime="20260312" description="Fee"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlFeeTax2 = """
            <FlexQueryResponse queryName="FT2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_R4_FT" fromDate="20260312" toDate="20260312">
                <CashTransactions>
                  <CashTransaction type="Other Fees" amount="-10" currency="USD" dateTime="20260312" description="New Fee"/>
                  <CashTransaction type="Withholding Tax" amount="-30" currency="USD" dateTime="20260312" description="Tax"/>
                  <CashTransaction type="Other Fees" amount="-5" currency="USD" dateTime="20260312" description="Fee"/>
                </CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        assertEquals(2, restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_FT", xmlFeeTax1)).committed.size)
        delay(5)
        val ft2Res = restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_R4_FT", xmlFeeTax2))
        assertEquals("Only new -$10 fee commits; shifted -$30 tax and -$5 fee MUST reconcile via signed cash delta", 1, ft2Res.committed.size)
        assertEquals(2, ft2Res.skippedOverlapReconcileCount)
        db.rawQuery(
            "SELECT SUM(ce.amount_delta_minor) FROM cash_entries ce INNER JOIN ledger_events le ON le.id = ce.event_id WHERE le.external_account_ref = 'U_R4_FT' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("Total fee+tax debit MUST be -$45 (-4,500 cents), NOT -$80", -4_500L, c.getLong(0))
        }

        // P0 #8: Schwab transaction missing `activityId` gets `schwab-tx-...` + `externalIdAuthoritative = false`,
        // and overlaps a previously verified live fill instead of double-booking!
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/oauth/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_stx","refresh_token":"ref_stx","expires_in":1800}""")
                    path.startsWith("/trader/v1/accounts/HASH_STX/transactions") -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            [
                              {
                                "type": "TRADE",
                                "tradeDate": "2026-03-11T15:00:00Z",
                                "netAmount": -1000.0,
                                "accountNumber": "HASH_STX",
                                "transferItems": [
                                  {"instrument":{"assetType":"EQUITY","symbol":"AAPL"},"amount":5.0,"price":200.0,"cost":-1000.0}
                                ]
                              }
                            ]
                            """.trimIndent(),
                        )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val schwabNoAct = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            readableScopesProvider = { io.github.suirinx.gildstep.broker.SchwabReadableScopes(transactions = true) },
        )
        schwabNoAct.saveClientCredentials("cid-stx", "csec-stx")
        schwabNoAct.exchangeAuthorizationCode("code-stx")
        val parsedSchwabTxs = schwabNoAct.fetchTransactions("HASH_STX", "2026-03-01", "2026-03-15")
        val unnumberedSchwabTx = parsedSchwabTxs.single()
        assertTrue(unnumberedSchwabTx.externalId.startsWith("schwab-tx-"))
        assertFalse("Schwab tx without activityId MUST have externalIdAuthoritative = false", unnumberedSchwabTx.externalIdAuthoritative)

        // Book verified live fill first, then import unnumbered Schwab statement tx -> MUST reconcile (5 shares, NOT 10)!
        val vm = BrokerConnectViewModel(restarted2)
        val liveSchwabReceipt = BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB,
            accountId = "HASH_STX",
            orderId = "88811",
            executionId = "ACT-LIVE-STX",
            status = "FILLED",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "5",
            filledQuantityDecimal = "5",
            avgFillPriceDecimal = "200",
            fillDateIso = "2026-03-11",
            submittedAtUtc = "2026-03-11T15:00:00Z",
        )
        assertTrue(vm.recordExecutedOrderToLedgerSync(liveSchwabReceipt))
        delay(5)
        val schwabOverlapRes = restarted2.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(
            listOf(
                io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("schwab", "HASH_STX", "Schwab STX", "USD") to
                    io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                        accountId = "", eventType = unnumberedSchwabTx.eventType, businessDate = unnumberedSchwabTx.businessDate,
                        currency = unnumberedSchwabTx.currency, symbol = unnumberedSchwabTx.symbol, market = "US",
                        quantityScaled = unnumberedSchwabTx.quantityScaled ?: 0L,
                        unitPriceScaled = unnumberedSchwabTx.unitPriceScaled ?: 0L,
                        grossAmountMinor = unnumberedSchwabTx.grossAmountMinor,
                        source = "sync", institutionCode = "schwab", externalAccountRef = "HASH_STX",
                        brokerOrderId = unnumberedSchwabTx.externalId,
                        namespacedBrokerOrderIds = unnumberedSchwabTx.namespacedExternalIds,
                        externalIdAuthoritative = unnumberedSchwabTx.externalIdAuthoritative,
                    ),
            ),
        )
        assertEquals("Unnumbered schwab-tx- statement row MUST overlap live fill without double-booking", 0, schwabOverlapRes.committed.size)
        assertEquals(1, schwabOverlapRes.skippedOverlapReconcileCount)
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'HASH_STX' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(500_000_000L, c.getLong(0))
        }
    }

    @Test
    fun r4SignoffSchwabManualBlockMultiActivityLegsIbkrImmutableTransportAndConidConflict(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r4f2_$suffix.db",
            cacheDbName = "r4f2c_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)

        // P0 #9: Block aggregate manual fill booking in BOTH UI & ViewModel when `requiresReconciliation == true`!
        val screenSrc = java.io.File("src/main/kotlin/io/github/suirinx/gildstep/ui/screens/BrokerConnectScreen.kt").readText()
        assertFalse(screenSrc.contains("recordManualFillToLedger"))
        assertTrue(screenSrc.contains("brokerBookingGuidance(isZh)"))
        val aggReceipt = BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB,
            accountId = "HASH_MANBLOCK",
            orderId = "90009",
            executionId = "schwab-agg:90009",
            status = "RECONCILE_REQUIRED",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10",
            filledQuantityDecimal = "10",
            avgFillPriceDecimal = "212",
            fillDateIso = "2026-03-11",
            submittedAtUtc = "2026-03-11T15:00:00Z",
            requiresReconciliation = true,
        )
        try {
            vm.recordManualFillToLedgerSync(aggReceipt, "10", "212", "2026-03-11")
            fail("Manual booking must remain disabled for aggregates")
        } catch (e: BrokerApiException) {
            assertEquals("MANUAL_BROKER_FILL_DISABLED", e.errorCode)
        }
        // Importing the 3 authoritative `/transactions` legs (3@200, 2@210, 5@220) yields EXACTLY 10 shares & $2,120!
        val threeLegs = listOf(
            Triple("ACT-MB-1", 300_000_000L, 60_000L to 200_000_000L),
            Triple("ACT-MB-2", 200_000_000L, 42_000L to 210_000_000L),
            Triple("ACT-MB-3", 500_000_000L, 110_000L to 220_000_000L),
        ).map { (actId, qty, grossPrice) ->
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("schwab", "HASH_MANBLOCK", "Schwab MB", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = "BUY", businessDate = "2026-03-11", currency = "USD",
                    symbol = "AAPL", market = "US", quantityScaled = qty, unitPriceScaled = grossPrice.second,
                    grossAmountMinor = grossPrice.first, source = "sync", institutionCode = "schwab",
                    externalAccountRef = "HASH_MANBLOCK", brokerOrderId = actId,
                    namespacedBrokerOrderIds = listOf("act:$actId"),
                )
        }
        assertEquals(3, container.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(threeLegs).committed.size)
        db.rawQuery(
            "SELECT SUM(pe.quantity_delta_scaled), SUM(pe.gross_amount_minor) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = 'HASH_MANBLOCK' AND le.materialized_status = 'active'",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals(1_000_000_000L, c.getLong(0))
            assertEquals(212_000L, c.getLong(1))
        }

        // P1 #1: Schwab order-wide duplicate activityId, invalid leg, and partial-quantity checks!
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/oauth/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_p1","refresh_token":"ref_p1","expires_in":1800}""")
                    path == "/trader/v1/accounts/H_P1/orders/7001" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            {
                              "orderId": 7001, "status": "FILLED", "quantity": 10,
                              "orderLegCollection": [{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}],
                              "orderActivityCollection": [
                                {"activityType":"EXECUTION","activityId":555,"executionLegs":[{"legId":1,"quantity":4,"price":200.0,"time":"2026-03-11T15:00:00Z"}]},
                                {"activityType":"EXECUTION","activityId":555,"executionLegs":[{"legId":2,"quantity":6,"price":201.0,"time":"2026-03-11T15:00:01Z"}]}
                              ]
                            }
                            """.trimIndent(),
                        )
                    path == "/trader/v1/accounts/H_P1/orders/7002" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            {
                              "orderId": 7002, "status": "FILLED", "quantity": 10,
                              "orderLegCollection": [{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}],
                              "orderActivityCollection": [
                                {"activityType":"EXECUTION","activityId":601,"executionLegs":[{"legId":1,"quantity":5,"price":200.0,"time":"2026-03-11T15:00:00Z"}]},
                                {"activityType":"EXECUTION","activityId":602,"executionLegs":[{"legId":2,"quantity":0,"price":200.0,"time":"2026-03-11T15:00:01Z"}]}
                              ]
                            }
                            """.trimIndent(),
                        )
                    path == "/trader/v1/accounts/H_P1/orders/7003" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            {
                              "orderId": 7003, "status": "FILLED", "quantity": 10,
                              "orderLegCollection": [{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}],
                              "orderActivityCollection": [
                                {"activityType":"EXECUTION","activityId":701,"executionLegs":[{"legId":1,"quantity":6,"price":200.0,"time":"2026-03-11T15:00:00Z"}]}
                              ]
                            }
                            """.trimIndent(),
                        )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val schwabP1 = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            readableScopesProvider = { io.github.suirinx.gildstep.broker.SchwabReadableScopes(orders = true) },
        )
        schwabP1.saveClientCredentials("cid-p1", "csec-p1")
        schwabP1.exchangeAuthorizationCode("code-p1")
        val baseSchwabReceipt = BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB, accountId = "H_P1", orderId = "7001", status = "SUBMITTED",
            symbol = "AAPL", side = BrokerOrderSide.BUY, orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10", submittedAtUtc = "2026-03-11T15:00:00Z",
        )
        // Duplicate activityId across 2 activities -> requiresReconciliation=true, NEVER FILLED!
        val dupReport = schwabP1.fetchOrderExecutionReport("H_P1", "7001")
        assertTrue(dupReport.hasDuplicateOrMissingActivityId)
        assertFalse(dupReport.isFullyAuthoritative)
        val enrichedDup = vm.enrichReceiptWithSchwabExecutionReport(baseSchwabReceipt, dupReport)
        assertTrue(enrichedDup.requiresReconciliation)
        assertEquals("RECONCILE_REQUIRED", enrichedDup.status)
        assertFalse(enrichedDup.isVerifiedFilledExecution)

        // Invalid-qty leg -> requiresReconciliation=true, NEVER silently skipped or marked FILLED!
        val invReport = schwabP1.fetchOrderExecutionReport("H_P1", "7002")
        assertTrue(invReport.hasInvalidLeg)
        assertFalse(invReport.isFullyAuthoritative)
        val enrichedInv = vm.enrichReceiptWithSchwabExecutionReport(baseSchwabReceipt.copy(orderId = "7002"), invReport)
        assertTrue(enrichedInv.requiresReconciliation)
        assertEquals("RECONCILE_REQUIRED", enrichedInv.status)
        assertFalse(enrichedInv.isVerifiedFilledExecution)

        // A broker-reported FILLED status with only six of ten shares needs reconciliation.
        val partReport = schwabP1.fetchOrderExecutionReport("H_P1", "7003")
        assertFalse(partReport.isFullyAuthoritative)
        val enrichedPart = vm.enrichReceiptWithSchwabExecutionReport(baseSchwabReceipt.copy(orderId = "7003"), partReport)
        assertEquals("RECONCILE_REQUIRED", enrichedPart.status)
        assertTrue(enrichedPart.requiresReconciliation)
        assertFalse(enrichedPart.isVerifiedFilledExecution)

        // P1 #4 & P1 #5-Android: IBKR immutable transport concurrency guard + primary conid-first / blank-leading secType conflict rejection!
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var serverAWhatIfHits = 0
        var serverBHits = 0
        val serverB = MockWebServer()
        serverB.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                serverBHits++
                return MockResponse().setResponseCode(200).setBody("""{"amount":{"amount":"2,200.00 USD"}}""")
            }
        }
        serverB.start()
        try {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.path.orEmpty()
                    return when {
                        path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                            .setBody("""{"access_token":"tok_r4","expires_in":3600}""")
                        path == "/v1/api/iserver/secdef/search?symbol=CONFLICT" -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":"777","symbol":"CONFLICT","currency":"USD","sections":[{"secType":"STK"}]}]""")
                        path == "/v1/api/iserver/contract/777/info" -> MockResponse().setResponseCode(200)
                            // Primary matches conid=777 with OTHER, blank assetClass before OPT, LSE, GBP!
                            .setBody("""{"conid":777,"symbol":"OTHER","assetClass":"","secType":"OPT","listingExchange":"LSE","currency":"GBP"}""")
                        path.startsWith("/v1/api/iserver/secdef/info?conid=777") -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":777,"symbol":"CONFLICT","secType":"STK","listingExchange":"NYSE","currency":"USD"}]""")
                        path == "/v1/api/iserver/secdef/search?symbol=OPTBLANK" -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":"778","symbol":"OPTBLANK","currency":"USD","sections":[{"secType":"STK"}]}]""")
                        path == "/v1/api/iserver/contract/778/info" -> MockResponse().setResponseCode(200)
                            // Blank leading assetClass="" MUST NOT hide conflicting secType="OPT"!
                            .setBody("""{"conid":778,"symbol":"OPTBLANK","assetClass":"","secType":"OPT","listingExchange":"NYSE","currency":"USD"}""")
                        path == "/v1/api/iserver/secdef/search?symbol=AAPL" -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":"265598","symbol":"AAPL","currency":"USD","sections":[{"secType":"STK"}]}]""")
                        path == "/v1/api/iserver/contract/265598/info" -> MockResponse().setResponseCode(200)
                            .setBody("""{"con_id":265598,"symbol":"AAPL","instrument_type":"STK","listing_exchange":"NASDAQ","currency":"USD"}""")
                        path == "/v1/api/iserver/account/U111111/orders/whatif" -> {
                            serverAWhatIfHits++
                            MockResponse().setResponseCode(200).setBody("""{"amount":{"amount":"2,200.00 USD"}}""")
                        }
                        else -> MockResponse().setResponseCode(200).setBody("{}")
                    }
                }
            }
            val baseA = server.url("").toString().trimEnd('/')
            val baseB = serverB.url("").toString().trimEnd('/')
            val ibkrR4 = AndroidIbkrLiveClient(
                context = context,
                secretCipher = cipher,
                isReadOnlyLocked = { false },
                oauthBaseUrl = "$baseA/v1/api",
                oauthTokenUrl = "$baseA/oauth2/api/v1/token",
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                allowUnverifiedOAuth2ForTest = true,
                readableScopesProvider = { io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(contractInfo = true, quotes = false) },
            )
            ibkrR4.saveConfig(
                IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                    oauthClientId = "cid-r4-a",
                    oauthKeyId = "kid-r4-a",
                    accountId = "U111111",
                ),
                privateKeyPem = privateKeyPem,
            )

            // P1 #5-Android: conid-first primary OTHER/""+OPT/LSE/GBP conflict MUST reject even when secdef returns STK/NYSE/USD!
            try {
                ibkrR4.resolveContract("CONFLICT")
                fail("Expected CONID_NOT_FOUND for same-conid primary conflict")
            } catch (e: BrokerApiException) {
                assertEquals("CONID_NOT_FOUND", e.errorCode)
            }
            // Blank leading `assetClass: ""` MUST NOT hide `secType: "OPT"`!
            try {
                ibkrR4.resolveContract("OPTBLANK")
                fail("Expected CONID_NOT_FOUND when blank assetClass precedes secType=OPT")
            } catch (e: BrokerApiException) {
                assertEquals("CONID_NOT_FOUND", e.errorCode)
            }

            // P1 #4: Concurrent `saveConfig` switching to Gateway B right at `/whatif` dispatch boundary
            // MUST abort with SESSION_ENDPOINT_CHANGED and send 0 requests to serverB AND 0 `/whatif` POSTs to serverA!
            ibkrR4.beforeWhatIfDispatchHookForTest = {
                ibkrR4.saveConfig(
                    IbkrLiveConfig(
                        mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                        gatewayBaseUrl = baseB,
                        allowSelfSignedLanCert = false,
                        accountId = "U222222",
                    ),
                )
            }
            val draft = BrokerOrderDraft(
                provider = BrokerProviderId.IBKR_LIVE, accountId = "U111111", symbol = "AAPL",
                side = BrokerOrderSide.BUY, orderType = BrokerOrderType.LIMIT, quantityDecimal = "10", limitPriceDecimal = "220.00",
            )
            try {
                ibkrR4.previewOrderWhatIf("U111111", draft)
                fail("Expected SESSION_ENDPOINT_CHANGED when saveConfig raced right before /whatif dispatch")
            } catch (e: BrokerApiException) {
                assertEquals("SESSION_ENDPOINT_CHANGED", e.errorCode)
            } finally {
                ibkrR4.beforeWhatIfDispatchHookForTest = null
            }
            assertEquals("0 requests allowed to newly saved Gateway B during stale preview dispatch", 0, serverBHits)
            assertEquals("0 /whatif POSTs allowed to Gateway A after generation change", 0, serverAWhatIfHits)
        } finally {
            serverB.shutdown()
        }
    }

    @Test
    fun r5SignoffSignedAliasSyncAndFeeBuyCompatibility(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val devA = GildstepAppContainer(
            appContext = context,
            dbName = "r5A_$suffix.db",
            cacheDbName = "r5Ac_$suffix.db",
            secretCipher = cipher,
        )
        val devB = GildstepAppContainer(
            appContext = object : ContextWrapper(context) {
                override fun getSharedPreferences(name: String, mode: Int) =
                    super.getSharedPreferences("peer-$suffix-$name", mode)
            },
            dbName = "r5B_$suffix.db",
            cacheDbName = "r5Bc_$suffix.db",
            secretCipher = cipher,
        )
        val dbA = devA.ledgerDbHelper.writableDatabase
        val dbB = devB.ledgerDbHelper.writableDatabase
        devA.preferencesRepo.load()
        devB.preferencesRepo.load()

        val flexClient = io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
        fun mapFlex(acct: String, xml: String) = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(xml))),
            "REF-R5",
        ).transactions.map { tx ->
            io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", acct, "IBKR R5", "USD") to
                io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                    accountId = "", eventType = tx.eventType, businessDate = tx.businessDate, currency = tx.currency,
                    symbol = tx.symbol, market = "US", quantityScaled = tx.quantityScaled ?: 0L,
                    unitPriceScaled = tx.unitPriceScaled ?: 0L, grossAmountMinor = tx.grossAmountMinor,
                    feeMinor = tx.feeMinor, taxMinor = tx.taxMinor, source = "sync", institutionCode = "ibkr",
                    externalAccountRef = acct, brokerOrderId = tx.externalId,
                    secondaryBrokerOrderIds = tx.secondaryExternalIds,
                    namespacedBrokerOrderIds = tx.namespacedExternalIds,
                    externalIdAuthoritative = tx.externalIdAuthoritative,
                )
        }

        // P0 #6 Android: Device A imports `EX-1 + TRD-1` -> emits signed op with camelCase `brokerAliases`!
        val xmlExTrd = """
            <FlexQueryResponse queryName="Sync1" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_SYNC_R5" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-1" tradeID="TRD-1" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val resA = devA.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_SYNC_R5", xmlExTrd))
        assertEquals(1, resA.committed.size)

        // Read Device A's signed operations + ledgerId and pair Device A as a trusted peer on Device B
        val opsA = devA.operationStore.listAllOperations()
        val ledgerIdA = opsA.first().ledgerId
        assertTrue("Signed op payload MUST include camelCase brokerAliases", opsA.any { it.payload.toString().contains("\"brokerAliases\":[\"exec:EX-1\",\"trade:TRD-1\"]") })

        // Copy Device A's trusted device record onto Device B so signature verification succeeds authentically
        dbA.rawQuery(
            "SELECT device_id, display_name, platform, ed25519_public_key_b64, x25519_public_key_b64, current_actor_epoch, min_key_epoch, max_key_epoch, status, paired_at FROM trusted_devices LIMIT 1",
            emptyArray(),
        ).use { c ->
            assertTrue(c.moveToFirst())
            devB.operationStore.registerTrustedDevice(
                io.github.suirinx.gildstep.model.TrustedDeviceRecord(
                    deviceId = c.getString(0), ledgerId = ledgerIdA, displayName = c.getString(1),
                    platform = c.getString(2), ed25519PublicKeyB64 = c.getString(3), x25519PublicKeyB64 = c.getString(4),
                    currentActorEpoch = c.getInt(5), minKeyEpoch = c.getInt(6), maxKeyEpoch = c.getInt(7),
                    status = c.getString(8), pairedAt = c.getString(9),
                ),
            )
        }
        val engineB = devB.createMergeEngine(ledgerIdA)
        engineB.ingestOperations(opsA, "lan_sync")

        // The receiving device may view all ten shares but cannot import the statement.
        val xmlTrdOnly = """
            <FlexQueryResponse queryName="Sync2" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_SYNC_R5" fromDate="20260301" toDate="20260315">
                <Trades><Trade tradeID="TRD-1" symbol="AAPL" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val peerBatch = mapFlex("U_SYNC_R5", xmlTrdOnly)
        assertBrokerBlock("BROKER_IMPORT_OWNER_LOCKED") { devB.ledgerRepo.previewBrokerImport(peerBatch.map { it.second }) }
        assertBrokerBlock("BROKER_IMPORT_OWNER_LOCKED") { devB.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(peerBatch) }
        assertEquals(opsA.size, devB.operationStore.listAllOperations().size)
        fun activeTotals(db: android.database.sqlite.SQLiteDatabase, extRef: String): Pair<Long, Long> = db.rawQuery(
            "SELECT COALESCE(SUM(pe.quantity_delta_scaled), 0), COALESCE(SUM(pe.gross_amount_minor), 0) FROM position_entries pe INNER JOIN ledger_events le ON le.id = pe.event_id WHERE le.external_account_ref = ? AND le.materialized_status = 'active'",
            arrayOf(extRef),
        ).use { c -> if (c.moveToFirst()) c.getLong(0) to c.getLong(1) else 0L to 0L }
        assertEquals(1_000_000_000L to 100_000L, activeTotals(dbA, "U_SYNC_R5"))
        assertEquals(1_000_000_000L to 100_000L, activeTotals(dbB, "U_SYNC_R5"))

        // Also test skipped-duplicate alias discovery emitting signed EDIT_NON_ECONOMIC alias op (`TRD-9` -> `EX-9+TRD-9` -> sync to B -> `EX-9` alone!)
        val xmlTrd9 = """
            <FlexQueryResponse queryName="S9a" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_SYNC_R5B" fromDate="20260301" toDate="20260315">
                <Trades><Trade tradeID="TRD-9" symbol="MSFT" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlExTrd9 = """
            <FlexQueryResponse queryName="S9b" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_SYNC_R5B" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-9" tradeID="TRD-9" symbol="MSFT" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val xmlEx9Only = """
            <FlexQueryResponse queryName="S9c" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_SYNC_R5B" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-9" symbol="MSFT" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        assertEquals(1, devA.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_SYNC_R5B", xmlTrd9)).committed.size)
        val dupA = devA.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_SYNC_R5B", xmlExTrd9))
        assertEquals(0, dupA.committed.size)
        assertEquals(1, dupA.skippedActiveCount)
        val opsA2 = devA.operationStore.listAllOperations()
        assertTrue("Skipped duplicate MUST emit signed EDIT_NON_ECONOMIC op carrying exec:EX-9", opsA2.any { it.opType == "EDIT_NON_ECONOMIC" && it.payload.toString().contains("exec:EX-9") })
        engineB.ingestOperations(opsA2, "lan_sync")
        assertBrokerBlock("BROKER_IMPORT_OWNER_LOCKED") {
            devB.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(mapFlex("U_SYNC_R5B", xmlEx9Only))
        }
        assertEquals(1_000_000_000L to 100_000L, activeTotals(dbB, "U_SYNC_R5B"))

        // P0 #9 Android: Cash rows lacking `transactionID` MUST NOT inherit trade `ibExecID`/`tradeID`,
        // BUY and a separate FEE can share an execution reference, while a corrected BUY blocks the batch.
        val xmlCashWithTradeRef = """
            <FlexQueryResponse queryName="CashRef" type="AF"><FlexStatements count="1">
              <FlexStatement accountId="U_FEE_REF" fromDate="20260301" toDate="20260315">
                <Trades><Trade ibExecID="EX-FEE-1" tradeID="TRD-FEE-1" symbol="NVDA" assetCategory="STK" buySell="BUY" quantity="10" tradePrice="100" proceeds="-1000" tradeDate="20260310" currency="USD"/></Trades>
                <CashTransactions><CashTransaction type="Other Fees" ibExecID="EX-FEE-1" tradeID="TRD-FEE-1" amount="-5" currency="USD" dateTime="20260310" description="Trade Fee"/></CashTransactions>
              </FlexStatement>
            </FlexStatements></FlexQueryResponse>
        """.trimIndent()
        val parsedFeeRef = flexClient.parseFlexQueryResponse(
            dbf.newDocumentBuilder().parse(org.xml.sax.InputSource(java.io.StringReader(xmlCashWithTradeRef))),
            "REF-FR",
        )
        val feeTx = parsedFeeRef.transactions.first { it.eventType == "FEE" }
        assertTrue(feeTx.externalId.startsWith("synthetic:flex-cash:"))
        assertFalse("Cash row lacking transactionID MUST NOT be authoritative", feeTx.externalIdAuthoritative)
        assertTrue(feeTx.namespacedExternalIds.isEmpty())

        // BUY and FEE can share an execution reference. Corrections require a reversal.
        val buyAndFeeRes = devA.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(
            listOf(
                io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_COMPAT", "Compat", "USD") to
                    io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                        accountId = "", eventType = "BUY", businessDate = "2026-03-10", currency = "USD",
                        symbol = "NVDA", market = "US", quantityScaled = 1_000_000_000L, unitPriceScaled = 100_000_000L,
                        grossAmountMinor = 100_000L, source = "sync", institutionCode = "ibkr",
                        externalAccountRef = "U_COMPAT", brokerOrderId = "EX-COMPAT-1",
                        namespacedBrokerOrderIds = listOf("exec:EX-COMPAT-1"),
                    ),
                io.github.suirinx.gildstep.data.repositories.LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_COMPAT", "Compat", "USD") to
                    io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput(
                        accountId = "", eventType = "FEE", businessDate = "2026-03-10", currency = "USD",
                        grossAmountMinor = 0L, feeMinor = 500L, source = "sync", institutionCode = "ibkr",
                        externalAccountRef = "U_COMPAT", brokerOrderId = "EX-COMPAT-1",
                        namespacedBrokerOrderIds = listOf("exec:EX-COMPAT-1"),
                    ),
            ),
        )
        assertEquals("BUY and separate FEE referencing same exec ID MUST BOTH persist", 2, buyAndFeeRes.committed.size)
        val mapping = LedgerRepository.BrokerBatchAccountSpec("ibkr", "U_COMPAT", "Compat", "USD")
        val changed = RecordEconomicEventInput(
            accountId = "", eventType = "BUY", businessDate = "2026-03-10", currency = "USD",
            symbol = "NVDA", market = "US", quantityScaled = 1_000_000_000L, unitPriceScaled = 150_000_000L,
            grossAmountMinor = 150_000L, source = "sync", institutionCode = "ibkr",
            externalAccountRef = "U_COMPAT", brokerOrderId = "EX-COMPAT-1",
            namespacedBrokerOrderIds = listOf("exec:EX-COMPAT-1"),
        )
        assertBrokerBlock("BROKER_BATCH_CONFLICT") {
            devA.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(listOf(mapping to changed))
        }
        assertEquals(1_000_000_000L to 100_000L, activeTotals(dbA, "U_COMPAT"))
    }

    @Test
    fun r5SignoffStaleManualDialogSchwabQtyAgreementAndIbkrGuards(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "r5f2_$suffix.db",
            cacheDbName = "r5f2c_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)

        // There is no dialog or button capable of submitting an aggregate.
        val screenSrc = java.io.File("src/main/kotlin/io/github/suirinx/gildstep/ui/screens/BrokerConnectScreen.kt").readText()
        assertFalse(screenSrc.contains("Manual Fill Entry"))
        assertFalse(screenSrc.contains("bookingReceipt"))

        val initialSubmitted = BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB,
            accountId = "H_STALE",
            orderId = "90055",
            status = "SUBMITTED",
            symbol = "AAPL",
            side = BrokerOrderSide.BUY,
            orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10",
            submittedAtUtc = "2026-03-11T15:00:00Z",
            requiresReconciliation = false,
        )
        vm.setLastOrderReceiptForTest(initialSubmitted)
        vm.recordManualFillToLedger(initialSubmitted, "10", "212", "2026-03-11")
        assertEquals("MANUAL_BROKER_FILL_DISABLED", vm.uiState.value.statusCode)
        val directError = runCatching {
            vm.recordManualFillToLedgerSync(initialSubmitted, "10", "212", "2026-03-11")
        }.exceptionOrNull()
        assertEquals("MANUAL_BROKER_FILL_DISABLED", (directError as? BrokerApiException)?.errorCode)
        val orderOnly = initialSubmitted.copy(status = "FILLED", filledQuantityDecimal = "10", avgFillPriceDecimal = "212")
        assertFalse(orderOnly.isVerifiedFilledExecution)
        assertTrue(runCatching { vm.recordExecutedOrderToLedgerSync(orderOnly) }.exceptionOrNull() is BrokerApiException)
        // Simulate refresh updating live receipt to `requiresReconciliation = true` while dialog still holds `initialSubmitted`
        vm.setLastOrderReceiptForTest(
            initialSubmitted.copy(
                status = "RECONCILE_REQUIRED",
                executionId = "schwab-agg:90055",
                requiresReconciliation = true,
            ),
        )
        try {
            vm.recordManualFillToLedgerSync(initialSubmitted, "10", "212", "2026-03-11")
            fail("Stale manual booking must remain disabled")
        } catch (e: BrokerApiException) {
            assertEquals("MANUAL_BROKER_FILL_DISABLED", e.errorCode)
        }
        db.rawQuery("SELECT COUNT(*) FROM ledger_events WHERE external_account_ref = 'H_STALE'", emptyArray()).use { c ->
            assertTrue(c.moveToFirst())
            assertEquals("0 rows MUST be booked on stale manual dialog rejection", 0, c.getInt(0))
        }

        // P0 #10 + P1 #3: Schwab missing-Location placeOrder sets `requiresReconciliation = true`,
        // AND conflicting top-level qty (6) vs submitted qty (10) with executed qty (6) -> `RECONCILE_REQUIRED` (NOT FILLED)!
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/oauth/token" -> MockResponse().setResponseCode(200)
                        .setBody("""{"access_token":"tok_r5s","refresh_token":"ref_r5s","expires_in":1800}""")
                    path == "/trader/v1/accounts/H_Q/orders" && request.method == "POST" -> MockResponse().setResponseCode(201)
                    path == "/trader/v1/accounts/H_Q/orders/7010" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            {
                              "orderId": 7010, "status": "FILLED", "quantity": 6,
                              "orderLegCollection": [{"instruction":"BUY","quantity":6,"instrument":{"symbol":"AAPL"}}],
                              "orderActivityCollection": [
                                {"activityType":"EXECUTION","activityId":801,"executionLegs":[{"legId":1,"quantity":6,"price":200.0,"time":"2026-03-11T15:00:00Z"}]}
                              ]
                            }
                            """.trimIndent(),
                        )
                    path == "/trader/v1/accounts/H_Q/orders/7011" -> MockResponse().setResponseCode(200)
                        .setBody(
                            """
                            {
                              "orderId": 7011, "status": "FILLED", "quantity": 6,
                              "orderLegCollection": [{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}],
                              "orderActivityCollection": [
                                {"activityType":"EXECUTION","activityId":802,"executionLegs":[{"legId":1,"quantity":6,"price":200.0,"time":"2026-03-11T15:00:00Z"}]}
                              ]
                            }
                            """.trimIndent(),
                        )
                    path.endsWith("/7012") -> MockResponse().setBody(
                        """{"status":"FILLED","quantity":6,"orderLegCollection":[{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}]}""",
                    )
                    path.endsWith("/7013") -> MockResponse().setBody(
                        """{"status":"FILLED","quantity":10,"orderLegCollection":[{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}]}""",
                    )
                    path.endsWith("/7014") -> MockResponse().setBody(
                        """{"status":"FILLED","orderLegCollection":[{"instruction":"BUY","instrument":{"symbol":"AAPL"}}],"orderActivityCollection":[]}""",
                    )
                    path.endsWith("/7015") -> MockResponse().setBody("""{"status":"FILLED"}""")
                    path.endsWith("/7016") -> MockResponse().setBody("""{"status":"WORKING"}""")
                    path.endsWith("/7017") -> MockResponse().setBody(
                        """{"status":"WORKING","quantity":6,"orderLegCollection":[{"quantity":10}]}""",
                    )
                    path.endsWith("/7018") -> MockResponse().setBody(
                        """{"status":"FILLED","quantity":10,
                            "orderLegCollection":[{"instruction":"BUY","quantity":10,"instrument":{"symbol":"AAPL"}}],
                            "orderActivityCollection":[
                                {"activityType":"EXECUTION","activityId":811,"executionLegs":[{"quantity":4,"price":100,"time":"2026-03-11T15:00:00Z"}]},
                                {"activityType":"EXECUTION","activityId":812,"executionLegs":[{"quantity":6,"price":100,"time":"2026-03-11T15:00:00Z"}]}
                            ]}""",
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val schwabR5 = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            readableScopesProvider = { io.github.suirinx.gildstep.broker.SchwabReadableScopes(orders = true) },
        )
        schwabR5.saveClientCredentials("cid-r5s", "csec-r5s")
        schwabR5.exchangeAuthorizationCode("code-r5s")
        val unverifiedReceipt = schwabR5.placeOrder(
            "H_Q",
            BrokerOrderDraft(
                provider = BrokerProviderId.SCHWAB, accountId = "H_Q", symbol = "AAPL",
                side = BrokerOrderSide.BUY, orderType = BrokerOrderType.LIMIT, quantityDecimal = "10", limitPriceDecimal = "200",
            ),
        )
        assertEquals("UNVERIFIED_RECONCILE_REQUIRED", unverifiedReceipt.status)
        assertTrue("UNVERIFIED_RECONCILE_REQUIRED receipt MUST set requiresReconciliation = true", unverifiedReceipt.requiresReconciliation)

        val report7010 = schwabR5.fetchOrderExecutionReport("H_Q", "7010")
        val submitted10 = initialSubmitted.copy(accountId = "H_Q", orderId = "7010", quantityDecimal = "10")
        val enriched7010 = vm.enrichReceiptWithSchwabExecutionReport(submitted10, report7010)
        assertTrue("Top-level qty=6 vs submitted qty=10 MUST require reconciliation", enriched7010.requiresReconciliation)
        assertEquals("RECONCILE_REQUIRED", enriched7010.status)
        assertFalse(enriched7010.isVerifiedFilledExecution)

        val report7011 = schwabR5.fetchOrderExecutionReport("H_Q", "7011")
        assertTrue("Top-level qty=6 vs leg qty=10 MUST set hasOrderedQuantityConflict", report7011.hasOrderedQuantityConflict)
        assertFalse(report7011.isFullyAuthoritative)
        for (id in listOf("7012", "7013", "7014", "7015")) {
            val report = schwabR5.fetchOrderExecutionReport("H_Q", id)
            assertTrue(id, report.brokerReportedFilled)
            assertTrue(id, report.legs.isEmpty())
            if (id == "7012") assertTrue(report.hasOrderedQuantityConflict)
            val receipt = vm.enrichReceiptWithSchwabExecutionReport(submitted10.copy(orderId = id), report)
            assertEquals(id, "RECONCILE_REQUIRED", receipt.status)
            assertTrue(id, receipt.requiresReconciliation)
            assertFalse(id, receipt.isVerifiedFilledExecution)
            assertTrue(id, receipt.verifiedExecutions.isEmpty())
            val blocked = runCatching { vm.recordExecutedOrderToLedgerSync(receipt) }.exceptionOrNull()
            assertEquals(id, "RECONCILE_REQUIRED_AGGREGATE_FILL", (blocked as? BrokerApiException)?.errorCode)
        }
        val pending = schwabR5.fetchOrderExecutionReport("H_Q", "7016")
        assertFalse(pending.brokerReportedFilled)
        assertEquals(submitted10, vm.enrichReceiptWithSchwabExecutionReport(submitted10, pending))
        val flagged = schwabR5.fetchOrderExecutionReport("H_Q", "7017")
        assertTrue(flagged.hasOrderedQuantityConflict)
        assertTrue(vm.enrichReceiptWithSchwabExecutionReport(submitted10, flagged).requiresReconciliation)
        db.rawQuery("SELECT COUNT(*) FROM ledger_events", emptyArray()).use {
            assertTrue(it.moveToFirst())
            assertEquals(0, it.getInt(0))
        }

        val completeReport = schwabR5.fetchOrderExecutionReport("H_Q", "7018")
        val completeReceipt = vm.enrichReceiptWithSchwabExecutionReport(submitted10.copy(orderId = "7018"), completeReport)
        assertTrue(completeReceipt.isVerifiedFilledExecution)
        assertEquals(listOf("811", "812"), completeReceipt.verifiedExecutions.map { it.executionId })
        assertTrue(vm.recordExecutedOrderToLedgerSync(completeReceipt))
        assertFalse(vm.recordExecutedOrderToLedgerSync(completeReceipt))
        assertFalse(completeReceipt.copy(verifiedExecutions = completeReceipt.verifiedExecutions.take(1)).isVerifiedFilledExecution)

        // P1 #4 & P1 #5 Android: blank `conid: ""` masking `con_id: 777`, conflicting `instrument_type: "STK"` + `secType: "OPT"`,
        // and gateway switch during `GET /iserver/accounts` aborting `POST /iserver/account` & `GET /iserver/account/orders`!
        val (_, privateKeyPem) = generateTestRsaKeyPairPem()
        var postAccountHitsA = 0
        var ordersHitsA = 0
        var serverBHits = 0
        val serverB = MockWebServer()
        serverB.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                serverBHits++
                return MockResponse().setResponseCode(200).setBody("""{"orders":[]}""")
            }
        }
        serverB.start()
        lateinit var ibkrR5: AndroidIbkrLiveClient
        try {
            val baseA = server.url("").toString().trimEnd('/')
            val baseB = serverB.url("").toString().trimEnd('/')
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.path.orEmpty()
                    return when {
                        path == "/oauth2/api/v1/token" -> MockResponse().setResponseCode(200)
                            .setBody("""{"access_token":"tok_r5i","expires_in":3600}""")
                        path == "/v1/api/iserver/secdef/search?symbol=BLANKCONID" -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":"777","symbol":"BLANKCONID","currency":"USD","sections":[{"secType":"STK"}]}]""")
                        path == "/v1/api/iserver/contract/777/info" -> MockResponse().setResponseCode(200)
                            // Blank `conid: ""` precedes valid `con_id: 777` carrying conflicting OTHER/OPT/LSE/GBP!
                            .setBody("""{"conid":"","con_id":777,"symbol":"OTHER","secType":"OPT","listingExchange":"LSE","currency":"GBP"}""")
                        path.startsWith("/v1/api/iserver/secdef/info?conid=777") -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":777,"symbol":"BLANKCONID","secType":"STK","listingExchange":"NYSE","currency":"USD"}]""")
                        path == "/v1/api/iserver/secdef/search?symbol=DUALALIAS" -> MockResponse().setResponseCode(200)
                            .setBody("""[{"conid":"779","symbol":"DUALALIAS","currency":"USD","sections":[{"secType":"STK"}]}]""")
                        path == "/v1/api/iserver/contract/779/info" -> MockResponse().setResponseCode(200)
                            // Conflicting `instrument_type: "STK"` AND `secType: "OPT"` on the SAME record!
                            .setBody("""{"conid":779,"symbol":"DUALALIAS","instrument_type":"STK","secType":"OPT","listingExchange":"NYSE","currency":"USD"}""")
                        path == "/v1/api/iserver/accounts" -> {
                            // Switch IBKR gateway to serverB DURING `GET /iserver/accounts`!
                            ibkrR5.saveConfig(
                                IbkrLiveConfig(
                                    mode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
                                    gatewayBaseUrl = baseB,
                                    allowSelfSignedLanCert = false,
                                    accountId = "U222222",
                                ),
                            )
                            MockResponse().setResponseCode(200).setBody("""{"accounts":["U111111"]}""")
                        }
                        path == "/v1/api/iserver/account" -> {
                            postAccountHitsA++
                            MockResponse().setResponseCode(200).setBody("""{"set":true}""")
                        }
                        path == "/v1/api/iserver/account/orders" -> {
                            ordersHitsA++
                            MockResponse().setResponseCode(200).setBody("""{"orders":[]}""")
                        }
                        else -> MockResponse().setResponseCode(200).setBody("{}")
                    }
                }
            }
            ibkrR5 = AndroidIbkrLiveClient(
                context = context,
                secretCipher = cipher,
                isReadOnlyLocked = { false },
                oauthBaseUrl = "$baseA/v1/api",
                oauthTokenUrl = "$baseA/oauth2/api/v1/token",
                policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
                allowUnverifiedOAuth2ForTest = true,
                readableScopesProvider = { io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes(contractInfo = true, orders = true) },
            )
            ibkrR5.saveConfig(
                IbkrLiveConfig(
                    mode = IbkrLiveConnectionMode.OAUTH2_DIRECT,
                    oauthClientId = "cid-r5i",
                    oauthKeyId = "kid-r5i",
                    accountId = "U111111",
                ),
                privateKeyPem = privateKeyPem,
            )

            // Blank `conid: ""` MUST NOT mask `con_id: 777` carrying conflicting OTHER/OPT/LSE/GBP!
            try {
                ibkrR5.resolveContract("BLANKCONID")
                fail("Expected CONID_NOT_FOUND when blank conid precedes con_id=777 with conflicts")
            } catch (e: BrokerApiException) {
                assertEquals("CONID_NOT_FOUND", e.errorCode)
            }
            // Conflicting `instrument_type: "STK"` AND `secType: "OPT"` MUST reject!
            try {
                ibkrR5.resolveContract("DUALALIAS")
                fail("Expected CONID_NOT_FOUND when instrument_type=STK conflicts with secType=OPT")
            } catch (e: BrokerApiException) {
                assertEquals("CONID_NOT_FOUND", e.errorCode)
            }

            // Mid-`/iserver/accounts` gateway switch MUST abort with SESSION_ENDPOINT_CHANGED and 0 POST /account or GET /orders hits!
            try {
                ibkrR5.fetchLiveOrders(targetAccountId = "U111111")
                fail("Expected SESSION_ENDPOINT_CHANGED when gateway switched during /iserver/accounts")
            } catch (e: BrokerApiException) {
                assertEquals("SESSION_ENDPOINT_CHANGED", e.errorCode)
            }
            assertEquals("0 POST /iserver/account calls allowed on Gateway A after switch", 0, postAccountHitsA)
            assertEquals("0 GET /iserver/account/orders calls allowed on Gateway A after switch", 0, ordersHitsA)
            assertEquals("0 requests allowed to newly saved Gateway B after switch", 0, serverBHits)
        } finally {
            serverB.shutdown()
        }
    }

    @Test
    fun conflictingCommissionRejectsWholeBatchAndOpenConflictBlocksTheAccount(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString().take(6)
        val container = GildstepAppContainer(
            appContext = context,
            dbName = "conflicts_$suffix.db",
            cacheDbName = "conflicts_cache_$suffix.db",
            secretCipher = cipher,
        )
        val db = container.ledgerDbHelper.writableDatabase
        container.preferencesRepo.load()
        val vm = BrokerConnectViewModel(container)
        val live = BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE, accountId = "U_FEES", orderId = "5000",
            status = "FILLED", symbol = "AAPL", side = BrokerOrderSide.BUY, orderType = BrokerOrderType.LIMIT,
            quantityDecimal = "10", submittedAtUtc = "2026-03-11T15:00:00Z",
            filledQuantityDecimal = "10", avgFillPriceDecimal = "100", feeMinor = 100L,
            fillDateIso = "2026-03-11", executionId = "EX-FEE",
        )
        assertTrue(vm.recordExecutedOrderToLedgerSync(live))
        assertBrokerBlock("BROKER_BATCH_CONFLICT") { vm.recordExecutedOrderToLedgerSync(live.copy(feeMinor = 200L)) }
        assertEquals("BROKER_BATCH_CONFLICT", vm.uiState.value.statusCode)
        assertEquals(0, vm.uiState.value.importedCount)

        val provider = BrokerProviderId.IBKR_FLEX
        val account = BrokerAccountSnapshot(
            provider = provider, accountId = live.accountId, accountName = "Fees", fetchedAtUtc = live.submittedAtUtc,
        )
        val corrected = BrokerTransactionItem(
            externalId = "EX-FEE", namespacedExternalIds = listOf("exec:EX-FEE"),
            provider = provider, accountId = live.accountId, eventType = "BUY", businessDate = "2026-03-11",
            symbol = "AAPL", quantityScaled = 1_000_000_000L, unitPriceScaled = 100_000_000L,
            grossAmountMinor = 100_000L, feeMinor = 200L,
        )
        val deposit = BrokerTransactionItem(
            externalId = "DEP-1", namespacedExternalIds = listOf("tx:DEP-1"),
            provider = provider, accountId = live.accountId, eventType = "DEPOSIT", businessDate = "2026-03-11",
            grossAmountMinor = 10_000L,
        )
        @Suppress("UNCHECKED_CAST")
        val state = BrokerConnectViewModel::class.java.getDeclaredField("_uiState")
            .apply { isAccessible = true }.get(vm) as MutableStateFlow<BrokerConnectUiState>
        state.value = state.value.copy(ibkrAccount = account, ibkrTransactions = listOf(corrected))
        assertEquals("BROKER_IMPORT_CHANNEL_LOCKED", vm.brokerImportBlock(provider))
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") { vm.importBrokerSnapshotToLedgerSync(provider) }

        val original = corrected.copy(accountId = "U_STATEMENT", feeMinor = 100L)
        val correction = corrected.copy(accountId = original.accountId)
        val newCash = deposit.copy(accountId = original.accountId)
        state.value = state.value.copy(
            ibkrAccount = account.copy(accountId = original.accountId),
            ibkrTransactions = listOf(newCash, original, correction),
        )
        val before = container.operationStore.listAllOperations()
        assertBrokerBlock("BROKER_BATCH_CONFLICT") { vm.importBrokerSnapshotToLedgerSync(provider) }
        assertEquals(before, container.operationStore.listAllOperations())
        assertEquals(1, container.accountRepo.listAccounts().size)
        state.value = state.value.copy(ibkrTransactions = listOf(original))
        assertEquals(1, vm.importBrokerSnapshotToLedgerSync(provider))
        val after = container.operationStore.listAllOperations()
        state.value = state.value.copy(ibkrTransactions = listOf(newCash, correction))
        assertBrokerBlock("BROKER_BATCH_CONFLICT") { vm.importBrokerSnapshotToLedgerSync(provider) }
        assertEquals(after, container.operationStore.listAllOperations())
        assertEquals(0, vm.uiState.value.importedCount)
        state.value = state.value.copy(ibkrTransactions = listOf(original))
        assertEquals(0, vm.importBrokerSnapshotToLedgerSync(provider))
        assertEquals("IMPORT_NO_NEW_ITEMS", vm.uiState.value.statusCode)
        state.value = state.value.copy(ibkrTransactions = listOf(newCash))
        assertNull(vm.brokerImportBlock(provider))
        val id = container.accountRepo.listAccounts().single { it.notes.orEmpty().endsWith("U_STATEMENT") }.id
        val csv = RecordEconomicEventInput(
            accountId = id, source = "csv", institutionCode = "IBKR", externalAccountRef = id,
            eventType = "DEPOSIT", currency = "USD", businessDate = "2026-03-12", grossAmountMinor = 12_300L,
        )
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") { container.ledgerRepo.previewBrokerImport(listOf(csv)) }
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") { container.ledgerRepo.writeOperationAndProject(csv) }
        assertBrokerBlock("MANUAL_BROKER_FILL_DISABLED") {
            container.ledgerRepo.writeBrokerBatchIdempotentInSingleTx(listOf(csv.copy(source = "manual", brokerOrderId = "A1")))
        }
        val otherChannel = csv.copy(source = "sync", institutionCode = "schwab", externalAccountRef = "U_OTHER")
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") { container.ledgerRepo.previewBrokerImport(listOf(otherChannel)) }
        assertBrokerBlock("BROKER_IMPORT_CHANNEL_LOCKED") {
            container.ledgerRepo.writeBrokerBatchIdempotentInSingleTx(listOf(otherChannel))
        }
        assertEquals(after, container.operationStore.listAllOperations())
        db.execSQL(
            """INSERT INTO sync_conflicts(conflict_id, conflict_kind, account_id, bucket_type, bucket_key,
               conflicting_op_ids_json, status, detected_at)
               VALUES('conflict','broker_order_mismatch',?,'entity','other','[]','open','2026-03-12')""",
            arrayOf(id),
        )
        for (status in listOf("open", "escalated")) {
            db.execSQL("UPDATE sync_conflicts SET status = ?", arrayOf(status))
            assertEquals("BROKER_ACCOUNT_CONFLICT_LOCKED", vm.brokerImportBlock(provider))
            assertBrokerBlock("BROKER_ACCOUNT_CONFLICT_LOCKED") { vm.importBrokerSnapshotToLedgerSync(provider) }
            assertEquals(after, container.operationStore.listAllOperations())
        }
        db.rawQuery("SELECT SUM(quantity_delta_scaled), SUM(fee_minor) FROM position_entries", emptyArray()).use {
            assertTrue(it.moveToFirst())
            assertEquals(2_000_000_000L, it.getLong(0))
            assertEquals(200L, it.getLong(1))
        }
        val regular = container.accountRepo.createAccount("Regular", AccountType.BROKER, "USD")
        val unbound = csv.copy(accountId = regular.id, externalAccountRef = regular.id)
        repeat(2) {
            container.ledgerRepo.previewBrokerImport(listOf(unbound))
            val posted = container.ledgerRepo.writeOperationAndProject(unbound.copy(brokerOrderId = "CSV-$it"))
            val op = container.operationStore.listAllOperations().single { it.operationId == posted.operationId }
            assertFalse("brokerImportChannel" in op.payload)
        }
    }

    @Test
    fun sameCashIdentityIsChargedOnceAndMismatchedDebitsLeaveNoWrites(): Unit = runBlocking {
        val suffix = UUID.randomUUID().toString()
        val app = GildstepAppContainer(context, "$suffix.db", "$suffix-cache.db", secretCipher = cipher)
        app.preferencesRepo.load()
        val db = app.ledgerDbHelper.writableDatabase
        for ((broker, prefix) in listOf("ibkr" to "tx", "schwab" to "act")) {
            val ref = "A-$broker"
            val spec = LedgerRepository.BrokerBatchAccountSpec(broker, ref, "Cash", "USD")
            val fee = RecordEconomicEventInput(
                accountId = "", source = "sync", eventType = "FEE", businessDate = "2026-03-10", currency = "USD",
                feeMinor = 500L, institutionCode = broker, externalAccountRef = ref,
                brokerOrderId = "D1", namespacedBrokerOrderIds = listOf("$prefix:D1"),
            )
            val tax = fee.copy(eventType = "DIVIDEND_TAX_ADJUSTMENT", taxMinor = 500L, feeMinor = 0L)
            val dividend = fee.copy(eventType = "DIVIDEND", grossAmountMinor = 10_000L, feeMinor = 0L,
                brokerOrderId = "DIV", namespacedBrokerOrderIds = listOf("$prefix:DIV"))
            suspend fun book(vararg rows: RecordEconomicEventInput) =
                app.ledgerRepo.writeBrokerBatchWithAccountMappingInSingleTx(rows.map { spec to it })
            val initial = app.operationStore.listAllOperations()
            assertBrokerBlock("BROKER_BATCH_CONFLICT") { book(dividend, dividend.copy(eventType = "DEPOSIT")) }
            assertBrokerBlock("BROKER_BATCH_CONFLICT") { book(dividend, fee, tax.copy(taxMinor = 600L)) }
            assertBrokerBlock("BROKER_BATCH_CONFLICT") { book(tax, fee.copy(currency = "EUR"), dividend) }
            assertEquals(initial, app.operationStore.listAllOperations())
            assertEquals(2, book(fee.copy(grossAmountMinor = 500L), dividend, tax).committed.size)
            assertEquals(0, book(tax, fee, dividend).committed.size)
            assertBrokerBlock("BROKER_BATCH_CONFLICT") { book(fee.copy(feeMinor = 600L)) }
            db.rawQuery(
                """SELECT COUNT(*), SUM(c.amount_delta_minor), SUM(e.event_type = 'DIVIDEND_TAX_ADJUSTMENT')
                   FROM ledger_events e JOIN cash_entries c ON c.event_id = e.id WHERE e.external_account_ref = ?""",
                arrayOf(ref),
            ).use {
                assertTrue(it.moveToFirst())
                assertEquals(2, it.getInt(0))
                assertEquals(9500L, it.getLong(1))
                assertEquals(1, it.getInt(2))
            }
        }
        app.close()
    }
}
