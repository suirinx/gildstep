package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.broker.AndroidIbkrFlexClient
import io.github.suirinx.gildstep.broker.AndroidSchwabClient
import io.github.suirinx.gildstep.broker.BrokerApiException
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerReadOnlyLockedException
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import java.util.Base64
import kotlinx.coroutines.runBlocking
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
import org.robolectric.annotation.Config

/**
 * Comprehensive MockWebServer unit tests for Native Android [AndroidSchwabClient] and
 * [AndroidIbkrFlexClient]:
 * - Encrypted-at-rest SharedPreferences with zero plaintext secrets & fail-closed keystore lock
 * - Strict BROKER_API_POLICY enforcement (host allowlist, HTTPS-only, no custom ports, no creds, no redirects)
 * - Default Order Limit = 0 hard-blocking placeOrder/replaceOrder/cancelOrder before network
 * - All Schwab OAuth 2.0 + Trader & Market Data endpoints (accountNumbers, accounts+positions,
 *   transactions, working orders, extended quotes + fundamentals, option chain + Greeks, price history)
 * - IBKR Flex Web Service 2-step flow, 1019 polling retries, spoofed <Url> rejection, XXE blocking,
 *   and full FlexQueryResponse XML parsing (accounts, cash, equities/ETFs/options, trades, cash tx)
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AndroidBrokerClientsTest {

    private lateinit var context: Context
    private lateinit var server: MockWebServer
    private lateinit var cipher: InMemorySecretCipher

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        context.getSharedPreferences(AndroidIbkrFlexClient.PREFS_NAME, Context.MODE_PRIVATE)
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
        context.getSharedPreferences(AndroidIbkrFlexClient.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
    }

    @Test
    fun brokerApiPolicyBlocksEvilHostsCustomPortsHttpEmbeddedCredsAndRedirects(): Unit = runBlocking {
        // Official allowlisted broker endpoints succeed
        NetworkPolicies.assertOutboundUrl(
            NetworkPolicyId.BROKER_API_POLICY,
            "https://api.schwabapi.com/trader/v1/accounts?fields=positions",
        )
        NetworkPolicies.assertOutboundUrl(
            NetworkPolicyId.BROKER_API_POLICY,
            "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest",
        )
        NetworkPolicies.assertOutboundUrl(
            NetworkPolicyId.BROKER_API_POLICY,
            "https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement",
        )

        // Evil hosts, custom ports, plaintext HTTP, and embedded credentials MUST fail-closed
        val forbiddenUrls = listOf(
            "https://evil.example.com/v1/oauth/token",
            "https://api.schwabapi.com:8443/trader/v1/accounts",
            "http://api.schwabapi.com/trader/v1/accounts",
            "https://user:pass@api.schwabapi.com/trader/v1/accounts",
            "http://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest",
            "https://ndcdyn.interactivebrokers.com:8443/AccountManagement/FlexWebService/SendRequest",
        )
        for (badUrl in forbiddenUrls) {
            try {
                NetworkPolicies.assertOutboundUrl(NetworkPolicyId.BROKER_API_POLICY, badUrl)
                fail("BROKER_API_POLICY must reject $badUrl")
            } catch (e: NetworkPolicyViolationException) {
                assertEquals(NetworkPolicyId.BROKER_API_POLICY, e.policy)
            }
        }

        // Client with non-allowlisted baseUrl under default production policy fails BEFORE any HTTP call
        val evilSchwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            baseUrl = "https://evil.example.com",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = false),
        )
        evilSchwab.saveClientCredentials("cid-policy-test", "csec-policy-test")
        try {
            evilSchwab.exchangeAuthorizationCode("code-123")
            fail("Expected NetworkPolicyViolationException for evil Schwab host")
        } catch (e: NetworkPolicyViolationException) {
            assertEquals(NetworkPolicyId.BROKER_API_POLICY, e.policy)
        }

        // Cross-broker isolation: Schwab client rejects IBKR host even though IBKR is in BROKER_API_POLICY
        val crossBrokerSchwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            baseUrl = "https://ndcdyn.interactivebrokers.com",
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = false),
        )
        try {
            crossBrokerSchwab.buildAuthorizeUrl("state-cross")
            fail("Schwab client must reject non-Schwab host")
        } catch (e: NetworkPolicyViolationException) {
            assertEquals(NetworkPolicyId.BROKER_API_POLICY, e.policy)
        }

        // 3xx redirects MUST be blocked and NEVER followed
        server.enqueue(
            MockResponse()
                .setResponseCode(302)
                .addHeader("Location", "https://evil.example.com/steal-token"),
        )
        val loopbackSchwab = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        loopbackSchwab.saveClientCredentials("cid-redir", "csec-redir")
        try {
            loopbackSchwab.exchangeAuthorizationCode("code-redir")
            fail("Expected 302 redirect to be blocked")
        } catch (e: BrokerApiException) {
            assertEquals("REDIRECT_BLOCKED", e.errorCode)
            assertEquals(302, e.httpStatus)
        }
    }

    @Test
    fun schwabEncryptsAllCredentialsAtRestAndFailsClosedWhenKeystoreLocked(): Unit = runBlocking {
        var keystoreLocked = false
        val client = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isKeystoreLocked = { keystoreLocked },
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )

        val secretClientId = "schwab-client-id-8362517"
        val secretClientSecret = "schwab-client-secret-994411"
        val secretAccessToken = "access-tok-sensitive-778899"
        val secretRefreshToken = "refresh-tok-sensitive-665544"
        val secretAccountHash = "HASH8362517ABCDEF"

        client.saveClientCredentials(secretClientId, secretClientSecret)
        val authUrl = client.buildAuthorizeUrl("csrf-state-xyz")
        assertTrue(authUrl.contains("/v1/oauth/authorize?"))
        assertTrue(authUrl.contains("response_type=code"))
        assertTrue(authUrl.contains("client_id=$secretClientId"))
        assertTrue(authUrl.contains("state=csrf-state-xyz"))

        // Callback parsing for deep link + pasted loopback URL + untrusted rejection
        assertEquals(
            "C0.b2F1dGg.abc123@",
            client.extractAuthCodeFromCallback("${AndroidSchwabClient.DEFAULT_REDIRECT_URI}?code=C0.b2F1dGg.abc123%40&state=csrf-state-xyz"),
        )
        assertEquals(
            "C0.loopback.xyz@",
            client.extractAuthCodeFromCallback("https://127.0.0.1:8182/callback?code=C0.loopback.xyz%40&session=s1"),
        )
        assertNull(client.extractAuthCodeFromCallback("https://evil.example.com/callback?code=stolen"))
        assertNull(client.extractAuthCodeFromCallback("${AndroidSchwabClient.DEFAULT_REDIRECT_URI}?error=access_denied"))

        // Exchange code and fetch accountNumbers to populate all credential fields in SharedPreferences
        server.enqueue(
            MockResponse().setBody(
                """{"access_token":"$secretAccessToken","refresh_token":"$secretRefreshToken","expires_in":1800,"token_type":"Bearer"}""",
            ),
        )
        server.enqueue(
            MockResponse().setBody(
                """[{"accountNumber":"12345678","hashValue":"$secretAccountHash"}]""",
            ),
        )

        val status = client.exchangeAuthorizationCode("C0.b2F1dGg.abc123@")
        assertTrue(status.connected)
        assertEquals(BrokerProviderId.SCHWAB, status.provider)
        assertNotNull(status.tokenExpiresAtEpochMs)
        assertTrue(client.isReadyForQuotes())

        val acctNums = client.fetchAccountNumbers()
        assertEquals(secretAccountHash, acctNums["12345678"])

        // Inspect raw SharedPreferences on disk: ZERO plaintext secrets permitted!
        val rawPrefsMap = context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE).all
        assertTrue("Expected encrypted entries in SharedPreferences", rawPrefsMap.size >= 6)
        val joinedRawValues = rawPrefsMap.values.joinToString("\n") { it.toString() }
        for (plaintextSecret in listOf(
            secretClientId,
            secretClientSecret,
            secretAccessToken,
            secretRefreshToken,
            secretAccountHash,
            status.tokenExpiresAtEpochMs.toString(),
        )) {
            assertFalse(
                "Plaintext secret '$plaintextSecret' leaked into SharedPreferences!",
                joinedRawValues.contains(plaintextSecret),
            )
        }

        // Flip keystore lock -> fail closed everywhere!
        keystoreLocked = true
        val lockedStatus = client.getConnectionStatus()
        assertFalse(lockedStatus.connected)
        assertEquals("KEYSTORE_LOCKED", lockedStatus.lastError)
        assertFalse(client.isReadyForQuotes())

        for (action in listOf<suspend () -> Any?>(
            { client.saveClientCredentials("a", "b") },
            { client.buildAuthorizeUrl("st") },
            { client.exchangeAuthorizationCode("cd") },
            { client.refreshAccessTokenIfNeeded(force = true) },
            { client.fetchAccountNumbers() },
        )) {
            try {
                action()
                fail("Expected BrokerApiException(KEYSTORE_LOCKED)")
            } catch (e: BrokerApiException) {
                assertEquals("KEYSTORE_LOCKED", e.errorCode)
            }
        }

        // Unlock & disconnect wipes credentials cleanly
        keystoreLocked = false
        client.disconnect()
        assertFalse(client.getConnectionStatus().connected)
        assertFalse(client.isReadyForQuotes())
        assertTrue(
            context.getSharedPreferences(AndroidSchwabClient.PREFS_NAME, Context.MODE_PRIVATE).all.isEmpty(),
        )
    }

    @Test
    fun schwabOrderLimitZeroHardBlocksAllOrderMutationsBeforeNetwork(): Unit = runBlocking {
        // Default constructor has isReadOnlyLocked = { true } (Order Limit = 0)
        val readOnlyClient = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        val orderJson = """{"orderType":"LIMIT","price":195.0,"orderLegCollection":[{"instruction":"BUY","quantity":1,"instrument":{"symbol":"AAPL","assetType":"EQUITY"}}]}"""

        try {
            readOnlyClient.placeOrder("HASH001", orderJson)
            fail("placeOrder MUST throw BrokerReadOnlyLockedException under Order Limit = 0")
        } catch (e: BrokerReadOnlyLockedException) {
            assertEquals("ORDER_LIMIT_ZERO_LOCKED", e.errorCode)
        }

        try {
            readOnlyClient.replaceOrder("HASH001", "ORD-1", orderJson)
            fail("replaceOrder MUST throw BrokerReadOnlyLockedException under Order Limit = 0")
        } catch (e: BrokerReadOnlyLockedException) {
            assertEquals("ORDER_LIMIT_ZERO_LOCKED", e.errorCode)
        }

        try {
            readOnlyClient.cancelOrder("HASH001", "ORD-1")
            fail("cancelOrder MUST throw BrokerReadOnlyLockedException under Order Limit = 0")
        } catch (e: BrokerReadOnlyLockedException) {
            assertEquals("ORDER_LIMIT_ZERO_LOCKED", e.errorCode)
        }

        assertEquals("Zero network calls allowed while Order Limit = 0", 0, server.requestCount)

        // When explicitly unlocked (isReadOnlyLocked = { false }), order endpoints send POST/PUT/DELETE
        val unlockedClient = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            isReadOnlyLocked = { false },
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        unlockedClient.saveClientCredentials("cid-ord", "csec-ord")
        server.enqueue(
            MockResponse().setBody("""{"access_token":"tok-ord","refresh_token":"ref-ord","expires_in":1800}"""),
        )
        unlockedClient.exchangeAuthorizationCode("code-ord")

        server.enqueue(
            MockResponse().setResponseCode(201).addHeader("Location", "/trader/v1/accounts/HASH001/orders/900123"),
        )
        server.enqueue(
            MockResponse().setResponseCode(201).addHeader("Location", "/trader/v1/accounts/HASH001/orders/900124"),
        )
        server.enqueue(MockResponse().setResponseCode(200))

        assertEquals("900123", unlockedClient.placeOrder("HASH001", orderJson))
        assertEquals("900124", unlockedClient.replaceOrder("HASH001", "900123", orderJson))
        unlockedClient.cancelOrder("HASH001", "900124")

        // Skip initial token POST, inspect POST / PUT / DELETE order calls
        server.takeRequest()
        val placeReq = server.takeRequest()
        assertEquals("POST", placeReq.method)
        assertEquals("/trader/v1/accounts/HASH001/orders", placeReq.path)
        val replaceReq = server.takeRequest()
        assertEquals("PUT", replaceReq.method)
        assertEquals("/trader/v1/accounts/HASH001/orders/900123", replaceReq.path)
        val cancelReq = server.takeRequest()
        assertEquals("DELETE", cancelReq.method)
        assertEquals("/trader/v1/accounts/HASH001/orders/900124", cancelReq.path)
    }

    @Test
    fun schwabOAuthRefreshAndAllSixTraderAndMarketDataEndpoints(): Unit = runBlocking {
        val tradeTimeRegularMs = Instant.parse("2026-06-15T18:40:00Z").toEpochMilli() // 14:40 EDT
        val afterHoursTimeMs = Instant.parse("2026-06-15T21:30:00Z").toEpochMilli() // 17:30 EDT
        val preMarketTimeMs = Instant.parse("2026-06-15T12:15:00Z").toEpochMilli() // 08:15 EDT
        val day1TsMs = Instant.parse("2026-06-12T05:00:00Z").toEpochMilli()
        val day2TsMs = Instant.parse("2026-06-15T05:00:00Z").toEpochMilli()
        val m5TsMs = Instant.parse("2026-06-15T13:35:00Z").toEpochMilli()

        var tokenRefreshCount = 0
        var triggerOne401 = true
        val recordedRequests = mutableListOf<RecordedRequest>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                recordedRequests.add(request)
                val path = request.path.orEmpty()
                return when {
                    path == "/v1/oauth/token" -> {
                        val body = request.body.readUtf8()
                        val expectedBasic = "Basic " + Base64.getEncoder()
                            .encodeToString("app-key-1:app-secret-2".toByteArray(Charsets.UTF_8))
                        if (request.getHeader("Authorization") != expectedBasic) {
                            return MockResponse().setResponseCode(401)
                        }
                        if (body.contains("grant_type=refresh_token")) {
                            tokenRefreshCount += 1
                            MockResponse().setBody(
                                """{"access_token":"refreshed-tok-$tokenRefreshCount","refresh_token":"rotated-ref-$tokenRefreshCount","expires_in":1800}""",
                            )
                        } else {
                            MockResponse().setBody(
                                """{"access_token":"initial-tok","refresh_token":"initial-ref","expires_in":1800}""",
                            )
                        }
                    }

                    path == "/trader/v1/accounts/accountNumbers" -> {
                        if (triggerOne401) {
                            triggerOne401 = false
                            return MockResponse().setResponseCode(401).setBody("""{"error":"token_expired"}""")
                        }
                        MockResponse().setBody(
                            """[{"accountNumber":"88881234","hashValue":"HASH-8888"}]""",
                        )
                    }

                    path == "/trader/v1/accounts?fields=positions" -> MockResponse().setBody(
                        """
                        [
                          {
                            "securitiesAccount": {
                              "accountNumber": "88881234",
                              "type": "MARGIN",
                              "currentBalances": {
                                "currency": "USD",
                                "liquidationValue": 25400.75,
                                "cashBalance": 18800.75,
                                "buyingPower": 37601.50,
                                "maintenanceRequirement": 1980.00,
                                "availableFunds": 16820.75
                              },
                              "positions": [
                                {
                                  "longQuantity": 15,
                                  "shortQuantity": 0,
                                  "averagePrice": 180.50,
                                  "marketValue": 3000.00,
                                  "longOpenProfitLoss": 292.50,
                                  "instrument": {
                                    "assetType": "EQUITY",
                                    "symbol": "AAPL",
                                    "description": "APPLE INC",
                                    "currency": "USD"
                                  }
                                },
                                {
                                  "longQuantity": 5,
                                  "shortQuantity": 0,
                                  "averagePrice": 450.00,
                                  "marketValue": 2500.00,
                                  "longOpenProfitLoss": 250.00,
                                  "instrument": {
                                    "assetType": "COLLECTIVE_INVESTMENT",
                                    "symbol": "VOO",
                                    "description": "VANGUARD S&P 500 ETF",
                                    "currency": "USD"
                                  }
                                },
                                {
                                  "longQuantity": 2,
                                  "shortQuantity": 0,
                                  "averagePrice": 4.25,
                                  "marketValue": 1100.00,
                                  "longOpenProfitLoss": 250.00,
                                  "instrument": {
                                    "assetType": "OPTION",
                                    "symbol": "AAPL  260619C00200000",
                                    "description": "AAPL Jun 19 2026 200 Call",
                                    "underlyingSymbol": "AAPL",
                                    "putCall": "CALL",
                                    "strikePrice": 200.0,
                                    "maturityDate": "2026-06-19T00:00:00+0000",
                                    "multiplier": 100
                                  }
                                }
                              ]
                            }
                          }
                        ]
                        """.trimIndent(),
                    )

                    path.startsWith("/trader/v1/accounts/HASH-8888/transactions?") -> MockResponse().setBody(
                        """
                        [
                          {
                            "activityId": 70001,
                            "type": "TRADE",
                            "tradeDate": "2026-06-10T14:30:00+0000",
                            "description": "Bought 10 AAPL",
                            "netAmount": -1850.65,
                            "accountNumber": "88881234",
                            "transferItems": [
                              {
                                "feeType": "COMMISSION",
                                "cost": -0.65,
                                "instrument": {"assetType": "CURRENCY", "symbol": "USD"}
                              },
                              {
                                "amount": 10,
                                "price": 185.00,
                                "cost": -1850.00,
                                "positionEffect": "OPENING",
                                "instrument": {"assetType": "EQUITY", "symbol": "AAPL", "description": "APPLE INC"}
                              }
                            ]
                          },
                          {
                            "activityId": 70002,
                            "type": "DIVIDEND_OR_INTEREST",
                            "tradeDate": "2026-06-12T00:00:00+0000",
                            "description": "QUALIFIED DIVIDEND AAPL",
                            "netAmount": 25.00,
                            "accountNumber": "88881234",
                            "transferItems": [
                              {
                                "instrument": {"assetType": "EQUITY", "symbol": "AAPL", "description": "APPLE INC"}
                              }
                            ]
                          },
                          {
                            "activityId": 70003,
                            "type": "ACH_DISBURSEMENT",
                            "tradeDate": "2026-06-13T00:00:00+0000",
                            "description": "ACH Withdrawal",
                            "netAmount": -500.00,
                            "accountNumber": "88881234",
                            "transferItems": []
                          }
                        ]
                        """.trimIndent(),
                    )

                    path.startsWith("/trader/v1/accounts/HASH-8888/orders?") -> MockResponse().setBody(
                        """
                        [
                          {
                            "orderId": 555001,
                            "orderType": "LIMIT",
                            "status": "WORKING",
                            "quantity": 10,
                            "filledQuantity": 2,
                            "price": 192.50,
                            "enteredTime": "2026-06-15T13:45:00+0000",
                            "orderLegCollection": [
                              {
                                "instruction": "BUY",
                                "quantity": 10,
                                "instrument": {"symbol": "AAPL", "assetType": "EQUITY"}
                              }
                            ]
                          }
                        ]
                        """.trimIndent(),
                    )

                    path.startsWith("/marketdata/v1/quotes?") -> MockResponse().setBody(
                        """
                        {
                          "AAPL": {
                            "symbol": "AAPL",
                            "reference": {"description": "Apple Inc."},
                            "quote": {
                              "lastPrice": 200.00,
                              "closePrice": 198.00,
                              "bidPrice": 199.95,
                              "askPrice": 200.05,
                              "totalVolume": 45123456,
                              "tradeTime": $tradeTimeRegularMs
                            },
                            "extended": {
                              "preMarketPrice": 201.96,
                              "afterHoursPrice": 202.00
                            },
                            "fundamental": {
                              "peRatio": 31.425,
                              "divYield": 0.52,
                              "high52": 235.50,
                              "low52": 164.08,
                              "eps": 6.42,
                              "marketCap": 3100000000000
                            }
                          },
                          "MSFT": {
                            "symbol": "MSFT",
                            "reference": {"description": "Microsoft Corp"},
                            "quote": {
                              "lastPrice": 440.00,
                              "closePrice": 438.00,
                              "bidPrice": 439.90,
                              "askPrice": 440.10,
                              "totalVolume": 19000000,
                              "tradeTime": $tradeTimeRegularMs
                            },
                            "extended": {
                              "lastPrice": 444.40,
                              "tradeTime": $afterHoursTimeMs
                            },
                            "fundamental": {}
                          },
                          "NVDA": {
                            "symbol": "NVDA",
                            "reference": {"description": "NVIDIA Corp"},
                            "quote": {
                              "lastPrice": 130.00,
                              "closePrice": 125.00,
                              "totalVolume": 80000000,
                              "tradeTime": $tradeTimeRegularMs
                            },
                            "extended": {
                              "lastPrice": 127.50,
                              "tradeTime": $preMarketTimeMs
                            },
                            "fundamental": {}
                          }
                        }
                        """.trimIndent(),
                    )

                    path.startsWith("/marketdata/v1/chains?") -> MockResponse().setBody(
                        """
                        {
                          "symbol": "AAPL",
                          "underlyingPrice": 200.00,
                          "callExpDateMap": {
                            "2026-06-19:30": {
                              "200.0": [
                                {
                                  "symbol": "AAPL  260619C00200000",
                                  "strikePrice": 200.0,
                                  "bid": 5.40,
                                  "ask": 5.60,
                                  "mark": 5.50,
                                  "volatility": 28.45,
                                  "delta": 0.542,
                                  "gamma": 0.031,
                                  "theta": -0.085,
                                  "vega": 0.214,
                                  "openInterest": 12450,
                                  "totalVolume": 3100,
                                  "inTheMoney": true
                                }
                              ]
                            }
                          },
                          "putExpDateMap": {
                            "2026-06-19:30": {
                              "195.0": [
                                {
                                  "symbol": "AAPL  260619P00195000",
                                  "strikePrice": 195.0,
                                  "bid": 2.90,
                                  "ask": 3.10,
                                  "mark": 3.00,
                                  "volatility": 0.295,
                                  "delta": -0.380,
                                  "gamma": 0.028,
                                  "theta": -0.072,
                                  "vega": 0.198,
                                  "openInterest": 8200,
                                  "totalVolume": 1450,
                                  "inTheMoney": false
                                }
                              ]
                            }
                          }
                        }
                        """.trimIndent(),
                    )

                    path.startsWith("/marketdata/v1/pricehistory?") -> {
                        if (path.contains("frequencyType=minute")) {
                            MockResponse().setBody(
                                """{"symbol":"AAPL","empty":false,"candles":[{"datetime":$m5TsMs,"open":199.5,"high":200.25,"low":199.2,"close":200.0,"volume":125000}]}""",
                            )
                        } else {
                            MockResponse().setBody(
                                """{"symbol":"AAPL","empty":false,"candles":[{"datetime":$day2TsMs,"open":198.5,"high":201.0,"low":197.8,"close":200.0,"volume":45000000},{"datetime":$day1TsMs,"open":195.0,"high":198.8,"low":194.5,"close":198.0,"volume":39000000}]}""",
                            )
                        }
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val client = AndroidSchwabClient(
            context = context,
            secretCipher = cipher,
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
        )
        client.saveClientCredentials("app-key-1", "app-secret-2")
        val conn = client.exchangeAuthorizationCode("auth-code-001")
        assertTrue(conn.connected)

        // 1. fetchAccountNumbers triggers automatic 401 refresh retry!
        val accountMap = client.fetchAccountNumbers()
        assertEquals("HASH-8888", accountMap["88881234"])
        assertEquals(1, tokenRefreshCount)

        // Explicit force refresh rotates access & refresh tokens
        val forcedTok = client.refreshAccessTokenIfNeeded(force = true)
        assertEquals("refreshed-tok-2", forcedTok)
        assertEquals(2, tokenRefreshCount)

        // 2. fetchAccountsWithPositions (equities + ETF + option + balances + captured accountHash)
        val accounts = client.fetchAccountsWithPositions()
        assertEquals(1, accounts.size)
        val acct = accounts.single()
        assertEquals(BrokerProviderId.SCHWAB, acct.provider)
        assertEquals("88881234", acct.accountId)
        assertEquals("HASH-8888", acct.accountHash)
        assertEquals("Schwab ***1234", acct.accountName)
        assertEquals(2_540_075L, acct.netLiquidationMinor)
        assertEquals(1_880_075L, acct.cashBalanceMinor)
        assertEquals(3_760_150L, acct.buyingPowerMinor)
        assertEquals(198_000L, acct.maintenanceRequirementMinor)
        assertEquals(1_682_075L, acct.excessLiquidityMinor)
        assertEquals(3, acct.positions.size)

        val aaplPos = acct.positions.first { it.symbol == "AAPL" }
        assertEquals("EQUITY", aaplPos.assetType)
        assertEquals(1_500_000_000L, aaplPos.quantityScaled)
        assertEquals(180_500_000L, aaplPos.averagePriceScaled)
        assertEquals(200_000_000L, aaplPos.marketPriceScaled)
        assertEquals(300_000L, aaplPos.marketValueMinor)
        assertEquals(29_250L, aaplPos.unrealizedPnlMinor)

        val vooPos = acct.positions.first { it.symbol == "VOO" }
        assertEquals("ETF", vooPos.assetType)
        assertEquals(500_000_000L, vooPos.quantityScaled)

        val optPos = acct.positions.first { it.assetType == "OPTION" }
        assertEquals("AAPL", optPos.underlyingSymbol)
        assertEquals("CALL", optPos.optionType)
        assertEquals(200_000_000L, optPos.strikePriceScaled)
        assertEquals("2026-06-19", optPos.expirationDate)
        assertEquals(100, optPos.multiplier)
        assertEquals(200_000_000L, optPos.quantityScaled)
        assertEquals(4_250_000L, optPos.averagePriceScaled)
        assertEquals(5_500_000L, optPos.marketPriceScaled)

        // 3. fetchTransactions
        val txs = client.fetchTransactions(
            accountHash = "HASH-8888",
            startDateIso = "2026-06-01T00:00:00.000Z",
            endDateIso = "2026-06-16T00:00:00.000Z",
        )
        assertEquals(3, txs.size)
        val buyTx = txs.first { it.externalId == "70001" }
        assertEquals("BUY", buyTx.eventType)
        assertEquals("2026-06-10", buyTx.businessDate)
        assertEquals("AAPL", buyTx.symbol)
        assertEquals(1_000_000_000L, buyTx.quantityScaled)
        assertEquals(185_000_000L, buyTx.unitPriceScaled)
        assertEquals(185_000L, buyTx.grossAmountMinor)
        assertEquals(65L, buyTx.feeMinor)

        val divTx = txs.first { it.externalId == "70002" }
        assertEquals("DIVIDEND", divTx.eventType)
        assertEquals(2_500L, divTx.grossAmountMinor)

        val wdTx = txs.first { it.externalId == "70003" }
        assertEquals("WITHDRAW", wdTx.eventType)
        assertEquals(50_000L, wdTx.grossAmountMinor)

        // 4. fetchWorkingOrders
        val orders = client.fetchWorkingOrders(
            accountHash = "HASH-8888",
            fromEnteredTimeIso = "2026-06-01T00:00:00.000Z",
            toEnteredTimeIso = "2026-06-16T00:00:00.000Z",
        )
        assertEquals(1, orders.size)
        val ord = orders.single()
        assertEquals("555001", ord.orderId)
        assertEquals("AAPL", ord.symbol)
        assertEquals("BUY", ord.side)
        assertEquals("LIMIT", ord.orderType)
        assertEquals("WORKING", ord.status)
        assertEquals(1_000_000_000L, ord.quantityScaled)
        assertEquals(200_000_000L, ord.filledQuantityScaled)
        assertEquals(192_500_000L, ord.limitPriceScaled)

        // 5. fetchExtendedQuotes (quote + reference + extended pre/after + fundamental)
        val quotes = client.fetchExtendedQuotes(listOf("AAPL", "MSFT", "NVDA"))
        assertEquals(3, quotes.size)
        val aaplQ = quotes.getValue("AAPL")
        assertEquals("Apple Inc.", aaplQ.assetName)
        assertEquals(200_000_000L, aaplQ.lastPriceScaled)
        assertEquals(198_000_000L, aaplQ.prevCloseScaled)
        assertEquals(199_950_000L, aaplQ.bidPriceScaled)
        assertEquals(200_050_000L, aaplQ.askPriceScaled)
        assertEquals(45_123_456L, aaplQ.volume)
        assertEquals(201_960_000L, aaplQ.preMarketPriceScaled)
        assertEquals(200, aaplQ.preMarketChangeBps)
        assertEquals(202_000_000L, aaplQ.afterHoursPriceScaled)
        assertEquals(100, aaplQ.afterHoursChangeBps)
        assertEquals(31_425L, aaplQ.peRatioMillis)
        assertEquals(52, aaplQ.divYieldBps)
        assertEquals(235_500_000L, aaplQ.week52HighScaled)
        assertEquals(164_080_000L, aaplQ.week52LowScaled)
        assertEquals(642L, aaplQ.epsMinor)
        assertEquals(310_000_000_000_000L, aaplQ.marketCapMinor)
        assertEquals("2026-06-15", aaplQ.marketTradeDate)

        // Unified Schwab `extended.lastPrice` routed by ET clock
        val msftQ = quotes.getValue("MSFT")
        assertNull(msftQ.preMarketPriceScaled)
        assertEquals(444_400_000L, msftQ.afterHoursPriceScaled)
        assertEquals(100, msftQ.afterHoursChangeBps)

        val nvdaQ = quotes.getValue("NVDA")
        assertEquals(127_500_000L, nvdaQ.preMarketPriceScaled)
        assertEquals(200, nvdaQ.preMarketChangeBps)
        assertNull(nvdaQ.afterHoursPriceScaled)

        // 6. fetchOptionChain (calls + puts + Greeks + IV)
        val chain = client.fetchOptionChain("AAPL", contractType = "ALL", strikeCount = 10)
        assertEquals("AAPL", chain.underlyingSymbol)
        assertEquals(200_000_000L, chain.underlyingPriceScaled)
        assertEquals(listOf("2026-06-19"), chain.expirationDates)
        assertEquals(1, chain.calls.size)
        assertEquals(1, chain.puts.size)

        val call = chain.calls.single()
        assertEquals("AAPL  260619C00200000", call.contractSymbol)
        assertEquals("CALL", call.putCall)
        assertEquals(200_000_000L, call.strikePriceScaled)
        assertEquals(5_400_000L, call.bidScaled)
        assertEquals(5_600_000L, call.askScaled)
        assertEquals(5_500_000L, call.markScaled)
        assertEquals(2845, call.impliedVolatilityBps)
        assertEquals(542, call.deltaMillis)
        assertEquals(31, call.gammaMillis)
        assertEquals(-85, call.thetaMillis)
        assertEquals(214, call.vegaMillis)
        assertEquals(12450L, call.openInterest)
        assertEquals(3100L, call.volume)
        assertTrue(call.inTheMoney)

        val put = chain.puts.single()
        assertEquals("PUT", put.putCall)
        assertEquals(195_000_000L, put.strikePriceScaled)
        assertEquals(2950, put.impliedVolatilityBps)
        assertEquals(-380, put.deltaMillis)
        assertFalse(put.inTheMoney)

        // 7. fetchPriceHistory (D1 ascending sort + M5 intraday)
        val dailyHist = client.fetchPriceHistory("AAPL", BrokerPriceHistoryInterval.D1)
        assertEquals("AAPL", dailyHist.symbol)
        assertEquals(BrokerPriceHistoryInterval.D1, dailyHist.interval)
        assertEquals(2, dailyHist.bars.size)
        assertEquals("2026-06-12", dailyHist.bars[0].dateIso)
        assertEquals(198_000_000L, dailyHist.bars[0].closeScaled)
        assertEquals("2026-06-15", dailyHist.bars[1].dateIso)
        assertEquals(200_000_000L, dailyHist.bars[1].closeScaled)

        val intradayHist = client.fetchPriceHistory("AAPL", BrokerPriceHistoryInterval.M5)
        assertEquals(1, intradayHist.bars.size)
        assertEquals("2026-06-15T13:35:00Z", intradayHist.bars.single().dateIso)
        assertEquals(125_000L, intradayHist.bars.single().volume)

        // Verify query params included required fields & needExtendedHoursData=true
        assertTrue(recordedRequests.any { it.path.orEmpty().contains("fields=quote,reference,extended,fundamental") })
        assertTrue(recordedRequests.any { it.path.orEmpty().contains("needExtendedHoursData=true") })
    }

    @Test
    fun ibkrFlexEncryptsCredentialsAndFailsClosedOnKeystoreLock(): Unit = runBlocking {
        var keystoreLocked = false
        val client = AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            isKeystoreLocked = { keystoreLocked },
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            retryDelayMs = 1L,
        )

        val secretToken = "flex-token-secret-8362517"
        val secretQueryId = "991122"
        client.saveFlexCredentials(secretToken, secretQueryId)

        val status = client.getConnectionStatus()
        assertTrue(status.connected)
        assertEquals(BrokerProviderId.IBKR_FLEX, status.provider)

        val rawPrefs = context.getSharedPreferences(AndroidIbkrFlexClient.PREFS_NAME, Context.MODE_PRIVATE).all
        assertTrue(rawPrefs.size >= 2)
        val joined = rawPrefs.values.joinToString("\n") { it.toString() }
        assertFalse("Plaintext flexToken leaked!", joined.contains(secretToken))
        assertFalse("Plaintext queryId leaked!", joined.contains(secretQueryId))

        keystoreLocked = true
        assertFalse(client.getConnectionStatus().connected)
        assertEquals("KEYSTORE_LOCKED", client.getConnectionStatus().lastError)

        try {
            client.saveFlexCredentials("tok", "qid")
            fail("Expected KEYSTORE_LOCKED on saveFlexCredentials")
        } catch (e: BrokerApiException) {
            assertEquals("KEYSTORE_LOCKED", e.errorCode)
        }
        try {
            client.fetchStatement()
            fail("Expected KEYSTORE_LOCKED on fetchStatement")
        } catch (e: BrokerApiException) {
            assertEquals("KEYSTORE_LOCKED", e.errorCode)
        }

        keystoreLocked = false
        client.disconnect()
        assertFalse(client.getConnectionStatus().connected)
        assertTrue(
            context.getSharedPreferences(AndroidIbkrFlexClient.PREFS_NAME, Context.MODE_PRIVATE).all.isEmpty(),
        )
    }

    @Test
    fun ibkrFlexRetries1019AndParsesAccountPositionsOptionsTradesAndCashTransactions(): Unit = runBlocking {
        val downloadUrl = server.url("/AccountManagement/FlexWebService/GetStatement").toString()
        val flexQueryXml = """
            <?xml version="1.0" encoding="UTF-8"?>
            <FlexQueryResponse queryName="GildstepSync" type="AF">
              <FlexStatements count="1">
                <FlexStatement accountId="U7654321" fromDate="20260601" toDate="20260615">
                  <AccountInformation accountId="U7654321" acctAlias="IBKR Margin" currency="USD" />
                  <CashReport>
                    <CashReportCurrency currency="USD" endingCash="12500.40" endingSettledCash="12500.40" />
                  </CashReport>
                  <OpenPositions>
                    <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="AAPL" description="APPLE INC" currency="USD" listingExchange="NASDAQ" position="10" costBasisPrice="185.00" markPrice="200.00" positionValue="2000.00" fifoPnlUnrealized="150.00" multiplier="1" />
                    <OpenPosition levelOfDetail="LOT" assetCategory="STK" symbol="AAPL" description="APPLE INC" currency="USD" listingExchange="NASDAQ" position="10" costBasisPrice="185.00" markPrice="200.00" positionValue="2000.00" fifoPnlUnrealized="150.00" multiplier="1" />
                    <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" subCategory="ETF" symbol="VOO" description="VANGUARD S&amp;P 500 ETF" currency="USD" listingExchange="ARCA" position="4" costBasisPrice="480.00" markPrice="500.00" positionValue="2000.00" fifoPnlUnrealized="80.00" multiplier="1" />
                    <OpenPosition levelOfDetail="SUMMARY" assetCategory="OPT" symbol="AAPL  260619C00200000" description="AAPL 19JUN26 200 C" underlyingSymbol="AAPL" putCall="C" strike="200" expiry="20260619" multiplier="100" currency="USD" position="2" costBasisPrice="4.10" markPrice="5.50" positionValue="1100.00" fifoPnlUnrealized="280.00" />
                  </OpenPositions>
                  <Trades>
                    <Trade tradeID="T-1001" levelOfDetail="EXECUTION" assetCategory="STK" symbol="AAPL" description="APPLE INC" currency="USD" listingExchange="NASDAQ" buySell="BUY" quantity="10" tradePrice="185.00" proceeds="-1850.00" ibCommission="-1.05" taxes="0.25" tradeDate="20260610" multiplier="1" />
                    <Trade tradeID="T-1002" levelOfDetail="EXECUTION" assetCategory="OPT" symbol="AAPL  260619C00200000" description="AAPL 19JUN26 200 C" currency="USD" buySell="SELL" quantity="-1" tradePrice="5.50" proceeds="550.00" ibCommission="-0.65" taxes="0" tradeDate="20260612" multiplier="100" />
                  </Trades>
                  <CashTransactions>
                    <CashTransaction transactionID="C-1" levelOfDetail="DETAIL" type="Dividends" symbol="AAPL" description="AAPL(US0378331005) CASH DIVIDEND" currency="USD" amount="24.50" dateTime="20260611" />
                    <CashTransaction transactionID="C-2" levelOfDetail="DETAIL" type="Withholding Tax" symbol="AAPL" description="AAPL(US0378331005) US TAX" currency="USD" amount="-3.68" dateTime="20260611" />
                    <CashTransaction transactionID="C-3" levelOfDetail="DETAIL" type="Broker Interest Received" description="USD CREDIT INTEREST" currency="USD" amount="18.20" dateTime="20260612" />
                    <CashTransaction transactionID="C-4" levelOfDetail="DETAIL" type="Broker Interest Paid" description="USD DEBIT INTEREST" currency="USD" amount="-5.10" dateTime="20260612" />
                    <CashTransaction transactionID="C-5" levelOfDetail="DETAIL" type="Deposits/Withdrawals" description="Electronic Fund Transfer" currency="USD" amount="5000.00" dateTime="20260602" />
                    <CashTransaction transactionID="C-6" levelOfDetail="DETAIL" type="Deposits/Withdrawals" description="Wire Out" currency="USD" amount="-1200.00" dateTime="20260614" />
                    <CashTransaction transactionID="C-7" levelOfDetail="DETAIL" type="Other Fees" description="Market Data Fee" currency="USD" amount="-4.50" dateTime="20260615" />
                  </CashTransactions>
                </FlexStatement>
              </FlexStatements>
            </FlexQueryResponse>
        """.trimIndent()

        // Step 1: SendRequest success
        server.enqueue(
            MockResponse().setBody(
                """
                <FlexStatementResponse timestamp="15 June, 2026 02:00 PM EDT">
                  <Status>Success</Status>
                  <ReferenceCode>REF-998877</ReferenceCode>
                  <Url>$downloadUrl</Url>
                </FlexStatementResponse>
                """.trimIndent(),
            ),
        )
        // Step 2 attempts 1 & 2: ErrorCode 1019 (Statement generation in progress)
        val inProgress1019 = """
            <FlexStatementResponse>
              <Status>Fail</Status>
              <ErrorCode>1019</ErrorCode>
              <ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage>
            </FlexStatementResponse>
        """.trimIndent()
        server.enqueue(MockResponse().setBody(inProgress1019))
        server.enqueue(MockResponse().setBody(inProgress1019))
        // Step 2 attempt 3: Full FlexQueryResponse XML
        server.enqueue(MockResponse().setBody(flexQueryXml))

        val client = AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            retryDelayMs = 1L,
        )
        client.saveFlexCredentials("tok-12345", "q-67890")

        val result = client.fetchStatement(maxRetries = 4)
        assertEquals("REF-998877", result.rawReferenceCode)
        assertEquals(4, server.requestCount)

        // Verify SendRequest and GetStatement query params
        val sendReq = server.takeRequest()
        assertTrue(sendReq.path.orEmpty().startsWith("/AccountManagement/FlexWebService/SendRequest?"))
        assertTrue(sendReq.path.orEmpty().contains("t=tok-12345"))
        assertTrue(sendReq.path.orEmpty().contains("q=q-67890"))
        assertTrue(sendReq.path.orEmpty().contains("v=3"))

        val getReq = server.takeRequest()
        assertTrue(getReq.path.orEmpty().startsWith("/AccountManagement/FlexWebService/GetStatement?"))
        assertTrue(getReq.path.orEmpty().contains("q=REF-998877"))
        assertTrue(getReq.path.orEmpty().contains("t=tok-12345"))

        // Account & cash balance
        val acct = result.account
        assertEquals(BrokerProviderId.IBKR_FLEX, acct.provider)
        assertEquals("U7654321", acct.accountId)
        assertEquals("IBKR Margin", acct.accountName)
        assertEquals("USD", acct.currency)
        assertEquals(1_250_040L, acct.cashBalanceMinor)
        // Net liquidation = cash (12500.40) + AAPL (2000) + VOO (2000) + OPT (1100) = 17600.40
        assertEquals(1_760_040L, acct.netLiquidationMinor)

        // OpenPositions: SUMMARY deduplicates LOT (3 positions, not 4)
        assertEquals(3, acct.positions.size)
        val aaplPos = acct.positions.first { it.symbol == "AAPL" }
        assertEquals("EQUITY", aaplPos.assetType)
        assertEquals(1_000_000_000L, aaplPos.quantityScaled)
        assertEquals(185_000_000L, aaplPos.averagePriceScaled)
        assertEquals(200_000_000L, aaplPos.marketPriceScaled)
        assertEquals(200_000L, aaplPos.marketValueMinor)
        assertEquals(15_000L, aaplPos.unrealizedPnlMinor)

        val vooPos = acct.positions.first { it.symbol == "VOO" }
        assertEquals("ETF", vooPos.assetType)

        val optPos = acct.positions.first { it.assetType == "OPTION" }
        assertEquals("AAPL", optPos.underlyingSymbol)
        assertEquals("CALL", optPos.optionType)
        assertEquals(200_000_000L, optPos.strikePriceScaled)
        assertEquals("2026-06-19", optPos.expirationDate)
        assertEquals(100, optPos.multiplier)
        assertEquals(200_000_000L, optPos.quantityScaled)
        assertEquals(110_000L, optPos.marketValueMinor)
        assertEquals(28_000L, optPos.unrealizedPnlMinor)

        // Trades + CashTransactions (2 trades + 7 cash transactions = 9)
        assertEquals(9, result.transactions.size)
        val txById = result.transactions.associateBy { it.externalId }

        val stockBuy = txById.getValue("T-1001")
        assertEquals("BUY", stockBuy.eventType)
        assertEquals("2026-06-10", stockBuy.businessDate)
        assertEquals("AAPL", stockBuy.symbol)
        assertEquals(185_000L, stockBuy.grossAmountMinor)
        assertEquals(105L, stockBuy.feeMinor)
        assertEquals(25L, stockBuy.taxMinor)

        val optSell = txById.getValue("T-1002")
        assertEquals("SELL", optSell.eventType)
        assertEquals("OPTION", optSell.assetType)
        assertEquals(55_000L, optSell.grossAmountMinor)
        assertEquals(65L, optSell.feeMinor)

        assertEquals("DIVIDEND", txById.getValue("C-1").eventType)
        assertEquals(2_450L, txById.getValue("C-1").grossAmountMinor)

        assertEquals("DIVIDEND_TAX_ADJUSTMENT", txById.getValue("C-2").eventType)
        assertEquals(0L, txById.getValue("C-2").grossAmountMinor)
        assertEquals(368L, txById.getValue("C-2").taxMinor)

        assertEquals("INTEREST", txById.getValue("C-3").eventType)
        assertEquals(1_820L, txById.getValue("C-3").grossAmountMinor)

        assertEquals("INTEREST", txById.getValue("C-4").eventType)
        assertEquals(-510L, txById.getValue("C-4").grossAmountMinor)

        assertEquals("DEPOSIT", txById.getValue("C-5").eventType)
        assertEquals(500_000L, txById.getValue("C-5").grossAmountMinor)

        assertEquals("WITHDRAW", txById.getValue("C-6").eventType)
        assertEquals(120_000L, txById.getValue("C-6").grossAmountMinor)

        assertEquals("FEE", txById.getValue("C-7").eventType)
        assertEquals(0L, txById.getValue("C-7").grossAmountMinor)
        assertEquals(450L, txById.getValue("C-7").feeMinor)

        // Verify exhausting 1019 retries throws IBKR_FLEX_1019
        server.enqueue(
            MockResponse().setBody(
                "<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF-EXHAUST</ReferenceCode><Url>$downloadUrl</Url></FlexStatementResponse>",
            ),
        )
        server.enqueue(MockResponse().setBody(inProgress1019))
        server.enqueue(MockResponse().setBody(inProgress1019))
        try {
            client.fetchStatement(maxRetries = 1)
            fail("Expected IBKR_FLEX_1019 when retries exhausted")
        } catch (e: BrokerApiException) {
            assertEquals("IBKR_FLEX_1019", e.errorCode)
        }
    }

    @Test
    fun ibkrFlexRejectsSpoofedDownloadUrlCrossBrokerHostAndXxePayloads(): Unit = runBlocking {
        val client = AndroidIbkrFlexClient(
            context = context,
            secretCipher = cipher,
            baseUrl = server.url("/").toString().trimEnd('/'),
            policyOptions = PolicyValidationOptions(allowLoopbackForTest = true),
            retryDelayMs = 1L,
        )
        client.saveFlexCredentials("tok-ssrf-secret", "q-ssrf-1")

        // 1. Spoofed external host in <Url> MUST be blocked before token is sent!
        server.enqueue(
            MockResponse().setBody(
                """
                <FlexStatementResponse>
                  <Status>Success</Status>
                  <ReferenceCode>REF-SPOOF-1</ReferenceCode>
                  <Url>https://evil.example.com/exfil</Url>
                </FlexStatementResponse>
                """.trimIndent(),
            ),
        )
        try {
            client.fetchStatement()
            fail("Spoofed external <Url> must be rejected by BROKER_API_POLICY")
        } catch (e: NetworkPolicyViolationException) {
            assertEquals(NetworkPolicyId.BROKER_API_POLICY, e.policy)
        }
        assertEquals(1, server.requestCount)

        // 2. Non-IBKR broker host (api.schwabapi.com) in <Url> MUST also be rejected!
        server.enqueue(
            MockResponse().setBody(
                """
                <FlexStatementResponse>
                  <Status>Success</Status>
                  <ReferenceCode>REF-SPOOF-2</ReferenceCode>
                  <Url>https://api.schwabapi.com/steal-ibkr-token</Url>
                </FlexStatementResponse>
                """.trimIndent(),
            ),
        )
        try {
            client.fetchStatement()
            fail("Non-IBKR host in <Url> must be rejected")
        } catch (e: NetworkPolicyViolationException) {
            assertEquals(NetworkPolicyId.BROKER_API_POLICY, e.policy)
        }
        assertEquals(2, server.requestCount)

        // 3. XXE DOCTYPE/ENTITY payload MUST be rejected fail-closed!
        val safeDownloadUrl = server.url("/AccountManagement/FlexWebService/GetStatement").toString()
        server.enqueue(
            MockResponse().setBody(
                """
                <FlexStatementResponse>
                  <Status>Success</Status>
                  <ReferenceCode>REF-XXE</ReferenceCode>
                  <Url>$safeDownloadUrl</Url>
                </FlexStatementResponse>
                """.trimIndent(),
            ),
        )
        server.enqueue(
            MockResponse().setBody(
                """
                <?xml version="1.0" encoding="UTF-8"?>
                <!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
                <FlexQueryResponse><FlexStatements><FlexStatement accountId="&xxe;" /></FlexStatements></FlexQueryResponse>
                """.trimIndent(),
            ),
        )
        try {
            client.fetchStatement()
            fail("XXE DOCTYPE/ENTITY XML must be rejected")
        } catch (e: BrokerApiException) {
            assertEquals("XML_SECURITY_VIOLATION", e.errorCode)
        }
    }
}
