package io.github.suirinx.gildstep.broker

import android.content.Context
import android.content.SharedPreferences
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URI
import java.net.UnknownHostException
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.security.spec.PKCS8EncodedKeySpec
import java.time.Instant
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.Dns
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.internal.tls.OkHostnameVerifier

data class IbkrAuthStatus(
    val authenticated: Boolean,
    val competing: Boolean = false,
    val connected: Boolean = false,
    val message: String = "",
)

data class ResolvedIbkrContract(
    val conid: Long,
    val symbol: String,
    val exchange: String,
    val currency: String,
)

/**
 * Dual-Mode Official Interactive Brokers (IBKR) Web API Client for Android:
 *
 * - **Mode A (`CLIENT_PORTAL_GATEWAY`)** *(Recommended for Retail Accounts)*:
 *   Connects strictly over HTTPS to a user-hosted local/LAN/Tailscale Client Portal Gateway
 *   (`localhost`, `127.0.0.1`, RFC1918 `10.x`/`172.16-31.x`/`192.168.x`, Tailscale
 *   `100.64-127.x`/`.ts.net`, `.local`). Enforces BOTH URL validation AND private-IP DNS resolution
 *   verification (`PrivateGatewayDns`) before every socket connect (both live requests & cert probe).
 *   Optional self-signed LAN TLS requires an explicit 64-hex SHA-256 leaf cert fingerprint verified
 *   in constant time (`MessageDigest.isEqual`) PLUS real TLS SAN/hostname verification via
 *   `OkHostnameVerifier.INSTANCE`.
 * - **Mode B (`OAUTH2_DIRECT`)** *(Institutional OAuth 2.0 SSO accounts)*:
 *   Connects strictly via HTTPS to `https://api.ibkr.com/v1/api`, encrypts credentials in Android
 *   Keystore (`gildstep_ibkr_live_secrets`), and signs RS256 `private_key_jwt` assertions
 *   (`aud = "/token"`, `scope = "live"`). Production mutations fail closed (`OAUTH2_DIRECT_UNVERIFIED`).
 */
class AndroidIbkrLiveClient(
    context: Context,
    private val secretCipher: SecretCipher,
    private val isKeystoreLocked: () -> Boolean = { false },
    private val isReadOnlyLocked: () -> Boolean = { true },
    private val oauthBaseUrl: String = DEFAULT_OAUTH_API_BASE_URL,
    private val oauthTokenUrl: String = DEFAULT_OAUTH_TOKEN_URL,
    private val policyOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val baseOkHttpClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.BROKER_API_POLICY),
    private val allowUnverifiedOAuth2ForTest: Boolean = false,
    private val gatewayDns: Dns = PrivateGatewayDns,
) {
    private val prefs: SharedPreferences =
        (context.applicationContext ?: context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val gatewayClientCache = ConcurrentHashMap<String, OkHttpClient>()

    @Volatile
    private var cachedAccessToken: String? = null

    @Volatile
    private var cachedAccessTokenExpiresAtMs: Long = 0L

    fun loadConfig(): IbkrLiveConfig {
        val mode = runCatching {
            IbkrLiveConnectionMode.valueOf(
                prefs.getString(KEY_MODE, IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY.name).orEmpty(),
            )
        }.getOrDefault(IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY)
        val gatewayUrl = prefs.getString(KEY_GATEWAY_URL, DEFAULT_GATEWAY_BASE_URL).orEmpty()
            .ifBlank { DEFAULT_GATEWAY_BASE_URL }
        val allowSelfSigned = prefs.getBoolean(KEY_ALLOW_SELF_SIGNED, false)
        val pinnedSha256 = prefs.getString(KEY_PINNED_CERT_SHA256, "").orEmpty()
        val clientId = if (isKeystoreLocked()) "" else runCatching { loadDecrypted(KEY_OAUTH_CLIENT_ID) }.getOrNull().orEmpty()
        val keyId = if (isKeystoreLocked()) "" else runCatching { loadDecrypted(KEY_OAUTH_KEY_ID) }.getOrNull().orEmpty()
        val acctId = if (isKeystoreLocked()) "" else runCatching { loadDecrypted(KEY_ACCOUNT_ID) }.getOrNull().orEmpty()
        return IbkrLiveConfig(
            mode = mode,
            gatewayBaseUrl = gatewayUrl,
            allowSelfSignedLanCert = allowSelfSigned,
            pinnedCertSha256 = pinnedSha256,
            oauthClientId = clientId,
            oauthKeyId = keyId,
            accountId = acctId,
        )
    }

    /**
     * Normalized endpoint fingerprint bound into every frozen preview & pending reply
     * so switching gateway URL, TLS pin, or mode immediately invalidates old approvals (P0 #5).
     */
    fun currentEndpointFingerprint(): String {
        val cfg = loadConfig()
        return when (cfg.mode) {
            IbkrLiveConnectionMode.OAUTH2_DIRECT -> "OAUTH2|${oauthBaseUrl.trim().trimEnd('/')}|${cfg.oauthClientId}"
            IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY -> {
                val gw = runCatching {
                    validateGatewayBaseUrl(cfg.gatewayBaseUrl, policyOptions.allowLoopbackForTest)
                }.getOrDefault(cfg.gatewayBaseUrl.trim().trimEnd('/'))
                "GW|$gw|${cfg.allowSelfSignedLanCert}|${normalizeSha256Hex(cfg.pinnedCertSha256).orEmpty()}"
            }
        }
    }

    fun hasPrivateKeyConfigured(): Boolean {
        if (isKeystoreLocked()) return false
        return runCatching { !loadDecrypted(KEY_OAUTH_PRIVATE_KEY_PEM).isNullOrBlank() }.getOrDefault(false)
    }

    fun saveConfig(
        config: IbkrLiveConfig,
        privateKeyPem: String? = null,
    ) {
        assertKeystoreUnlocked()
        var normalizedGateway = DEFAULT_GATEWAY_BASE_URL
        val normalizedPin = normalizeSha256Hex(config.pinnedCertSha256).orEmpty()

        if (config.mode == IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY) {
            normalizedGateway = validateGatewayBaseUrl(config.gatewayBaseUrl, policyOptions.allowLoopbackForTest)
            if (config.allowSelfSignedLanCert && normalizedPin.isEmpty()) {
                throw BrokerApiException(
                    errorCode = "IBKR_GATEWAY_CERT_UNTRUSTED",
                    message = "A 64-character SHA-256 certificate fingerprint is required when allowing self-signed LAN TLS",
                )
            }
            if (config.pinnedCertSha256.isNotBlank() && normalizedPin.isEmpty()) {
                throw BrokerApiException(
                    errorCode = "IBKR_GATEWAY_CERT_UNTRUSTED",
                    message = "Pinned certificate fingerprint must be a valid 64-hex SHA-256 digest",
                )
            }
        } else {
            if (config.oauthClientId.isBlank() || config.oauthKeyId.isBlank()) {
                throw BrokerApiException("INVALID_CREDENTIALS", "IBKR OAuth 2.0 Client ID and Key ID are required")
            }
            val cleanPem = privateKeyPem?.trim()
            if (!cleanPem.isNullOrEmpty()) {
                parseRsaPrivateKeyFromPem(cleanPem)
                saveEncrypted(KEY_OAUTH_PRIVATE_KEY_PEM, cleanPem)
            } else if (!hasPrivateKeyConfigured()) {
                throw BrokerApiException("INVALID_CREDENTIALS", "IBKR OAuth 2.0 RSA PKCS#8 private key PEM is required")
            }
            if (config.gatewayBaseUrl.isNotBlank()) {
                normalizedGateway = runCatching {
                    validateGatewayBaseUrl(config.gatewayBaseUrl, policyOptions.allowLoopbackForTest)
                }.getOrDefault(DEFAULT_GATEWAY_BASE_URL)
            }
        }

        prefs.edit()
            .putString(KEY_MODE, config.mode.name)
            .putString(KEY_GATEWAY_URL, normalizedGateway)
            .putBoolean(KEY_ALLOW_SELF_SIGNED, config.allowSelfSignedLanCert)
            .putString(KEY_PINNED_CERT_SHA256, normalizedPin)
            .putBoolean(KEY_CONFIGURED, true)
            .apply()
        if (config.oauthClientId.isNotBlank()) saveEncrypted(KEY_OAUTH_CLIENT_ID, config.oauthClientId.trim())
        if (config.oauthKeyId.isNotBlank()) saveEncrypted(KEY_OAUTH_KEY_ID, config.oauthKeyId.trim())
        if (config.accountId.isNotBlank()) saveEncrypted(KEY_ACCOUNT_ID, config.accountId.trim())
        gatewayClientCache.clear()
        cachedAccessToken = null
        cachedAccessTokenExpiresAtMs = 0L
    }

    fun disconnect() {
        cachedAccessToken = null
        cachedAccessTokenExpiresAtMs = 0L
        gatewayClientCache.clear()
        prefs.edit().clear().apply()
    }

    fun getConnectionStatus(): BrokerConnectionStatus {
        if (isKeystoreLocked()) {
            return BrokerConnectionStatus(
                provider = BrokerProviderId.IBKR_LIVE,
                connected = false,
                lastError = "KEYSTORE_LOCKED",
            )
        }
        val configured = prefs.getBoolean(KEY_CONFIGURED, false)
        if (!configured) {
            return BrokerConnectionStatus(provider = BrokerProviderId.IBKR_LIVE, connected = false)
        }
        val cfg = loadConfig()
        val label = when (cfg.mode) {
            IbkrLiveConnectionMode.OAUTH2_DIRECT -> cfg.accountId.ifBlank { "OAuth 2.0 (${cfg.oauthClientId.take(8)})" }
            IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY -> cfg.accountId.ifBlank { BrokerParsingUtils.redactUrlForLog(cfg.gatewayBaseUrl) }
        }
        return BrokerConnectionStatus(
            provider = BrokerProviderId.IBKR_LIVE,
            connected = true,
            accountLabel = label,
            tokenExpiresAtEpochMs = cachedAccessTokenExpiresAtMs.takeIf { it > 0L },
        )
    }

    /**
     * Connects strictly via [gatewayDns] (validating every resolved IP is private/loopback/Tailscale)
     * to inspect the peer leaf X.509 certificate SHA-256 fingerprint.
     * Returned fingerprint is UNVERIFIED until the user compares it against their gateway console (P1 #13/#14).
     */
    suspend fun probeGatewayCertificateSha256(gatewayUrl: String): String = withContext(Dispatchers.IO) {
        val normalized = validateGatewayBaseUrl(gatewayUrl, allowLoopbackForTest = false)
        val uri = URI(normalized)
        val host = uri.host?.trim('[', ']').orEmpty()
        val port = if (uri.port > 0) uri.port else 443
        val resolvedAddresses = try {
            gatewayDns.lookup(host)
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "SSRF_BLOCKED",
                message = "Gateway host resolved to a disallowed public IP or failed DNS validation",
                cause = e,
            )
        }
        val targetAddr = resolvedAddresses.firstOrNull()
            ?: throw BrokerApiException("SSRF_BLOCKED", "No private IP resolved for gateway host")

        var capturedSha256: String? = null
        val inspectorTm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("Client certificates not supported")
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull()
                    ?: throw CertificateException("Gateway returned empty certificate chain")
                capturedSha256 = sha256HexOfCert(leaf)
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val sslCtx = SSLContext.getInstance("TLS")
        sslCtx.init(null, arrayOf<TrustManager>(inspectorTm), SecureRandom())
        val socket = sslCtx.socketFactory.createSocket() as SSLSocket
        try {
            socket.connect(InetSocketAddress(targetAddr, port), 8_000)
            socket.soTimeout = 8_000
            socket.startHandshake()
        } finally {
            runCatching { socket.close() }
        }
        capturedSha256 ?: throw BrokerApiException(
            errorCode = "IBKR_GATEWAY_CERT_UNTRUSTED",
            message = "Unable to read gateway TLS certificate fingerprint",
        )
    }

    suspend fun checkAuthStatus(): IbkrAuthStatus = withContext(Dispatchers.IO) {
        val raw = executeIbkrRequest("/iserver/auth/status", method = "POST", jsonBody = "{}", isMutation = false)
        val obj = parseJsonElement(raw, "auth_status") as? JsonObject
            ?: return@withContext IbkrAuthStatus(authenticated = false, connected = false)
        IbkrAuthStatus(
            authenticated = obj["authenticated"]?.jsonPrimitive?.booleanOrNull == true,
            competing = obj["competing"]?.jsonPrimitive?.booleanOrNull == true,
            connected = obj["connected"]?.jsonPrimitive?.booleanOrNull == true,
            message = obj["message"]?.jsonPrimitive?.contentOrNull.orEmpty(),
        )
    }

    suspend fun tickle(): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val raw = executeIbkrRequest("/tickle", method = "POST", jsonBody = "{}", isMutation = false)
            val obj = parseJsonElement(raw, "tickle") as? JsonObject
            obj?.get("session")?.jsonPrimitive?.contentOrNull?.isNotBlank() == true ||
                obj?.get("iserver")?.jsonObject?.get("authStatus")?.jsonObject?.get("authenticated")?.jsonPrimitive?.booleanOrNull == true
        }.getOrDefault(false)
    }

    /**
     * Fetches IBKR accounts, honest nullable balance fields (no fake 0 / no cash->buyingPower overwrite),
     * and paginated positions (`/portfolio/{acctId}/positions/{page}` from 0 until empty, cap 20 pages
     * with duplicate-page guard) (P1 #26-Android).
     */
    suspend fun fetchAccountsAndPositions(): List<BrokerAccountSnapshot> = withContext(Dispatchers.IO) {
        val rawAccounts = executeIbkrRequest("/portfolio/accounts", method = "GET", isMutation = false)
        val arr = parseJsonElement(rawAccounts, "portfolio_accounts") as? JsonArray ?: return@withContext emptyList()
        val fetchedAt = Instant.now().toString()
        val out = mutableListOf<BrokerAccountSnapshot>()

        for (el in arr) {
            val obj = el as? JsonObject ?: continue
            val acctId = obj["accountId"]?.jsonPrimitive?.contentOrNull
                ?: obj["id"]?.jsonPrimitive?.contentOrNull
                ?: continue
            val safeAcct = BrokerParsingUtils.assertSafePathSegment(acctId, "accountId")
            val acctName = obj["accountTitle"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
                ?: obj["displayName"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
                ?: "IBKR $safeAcct"
            val currency = BrokerParsingUtils.normalizeCurrency(obj["currency"]?.jsonPrimitive?.contentOrNull, "USD")

            val summaryRaw = executeIbkrRequest(
                "/portfolio/${BrokerParsingUtils.urlEncode(safeAcct)}/summary",
                method = "GET",
                isMutation = false,
            )
            val summaryObj = parseJsonElement(summaryRaw, "summary") as? JsonObject

            fun summaryMinorOrNull(vararg keys: String): Long? {
                for (k in keys) {
                    val fieldObj = summaryObj?.get(k) as? JsonObject ?: continue
                    val amt = fieldObj["amount"]?.jsonPrimitive?.contentOrNull
                    val parsed = BrokerParsingUtils.parseMinorUnits(amt, currency)
                    if (parsed != null) return parsed
                }
                return null
            }

            val netLiqOpt = summaryMinorOrNull("netliquidation", "netliquidationvalue")
            val cashBalOpt = summaryMinorOrNull("totalcashvalue", "settledcash")
            // Do NOT overwrite missing buyingPower with cashBal!
            val buyingPowerOpt = summaryMinorOrNull("buyingpower", "availablefunds")
            val maintReq = summaryMinorOrNull("maintmarginreq", "fullmaintmarginreq") ?: 0L
            val excessLiq = summaryMinorOrNull("excessliquidity", "availablefunds") ?: 0L

            // Paginate `/portfolio/{acct}/positions/{page}` from 0 until empty array (cap 20 + duplicate-page guard)
            val allPositions = mutableListOf<BrokerPositionItem>()
            val seenPageSignatures = hashSetOf<String>()
            var truncated = false
            for (pageIdx in 0 until MAX_POSITION_PAGES) {
                val posRaw = executeIbkrRequest(
                    "/portfolio/${BrokerParsingUtils.urlEncode(safeAcct)}/positions/$pageIdx",
                    method = "GET",
                    isMutation = false,
                )
                val pageItems = parseIbkrPositions(posRaw, currency)
                if (pageItems.isEmpty()) break
                val pageSig = pageItems.joinToString("|") { "${it.symbol}:${it.quantityScaled}:${it.assetType}" }
                if (!seenPageSignatures.add(pageSig)) {
                    break
                }
                allPositions += pageItems
                if (pageIdx == MAX_POSITION_PAGES - 1) {
                    truncated = true
                }
            }

            if (out.isEmpty()) {
                runCatching { saveEncrypted(KEY_ACCOUNT_ID, safeAcct) }
            }

            out += BrokerAccountSnapshot(
                provider = BrokerProviderId.IBKR_LIVE,
                accountId = safeAcct,
                accountHash = safeAcct,
                accountName = acctName,
                currency = currency,
                netLiquidationMinor = netLiqOpt ?: 0L,
                cashBalanceMinor = cashBalOpt ?: 0L,
                buyingPowerMinor = buyingPowerOpt ?: 0L,
                maintenanceRequirementMinor = maintReq,
                excessLiquidityMinor = excessLiq,
                positions = allPositions,
                fetchedAtUtc = fetchedAt,
                hasNetLiquidation = netLiqOpt != null,
                hasCashBalance = cashBalOpt != null,
                hasBuyingPower = buyingPowerOpt != null,
                positionsTruncated = truncated,
            )
        }
        out
    }

    suspend fun fetchLiveOrders(): List<BrokerWorkingOrderItem> = withContext(Dispatchers.IO) {
        val raw = executeIbkrRequest("/iserver/account/orders", method = "GET", isMutation = false)
        val root = parseJsonElement(raw, "live_orders")
        val ordersArr = when (root) {
            is JsonObject -> root["orders"]?.jsonArray ?: JsonArray(emptyList())
            is JsonArray -> root
            else -> JsonArray(emptyList())
        }
        val out = mutableListOf<BrokerWorkingOrderItem>()
        for (el in ordersArr) {
            val o = el as? JsonObject ?: continue
            val orderId = o["orderId"]?.jsonPrimitive?.contentOrNull
                ?: o["order_id"]?.jsonPrimitive?.contentOrNull
                ?: continue
            val ticker = o["ticker"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US)
                ?: o["symbol"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US)
                ?: continue
            // P0 #4: NEVER fallback missing order accountId to loadConfig().accountId!
            val acctId = o["acct"]?.jsonPrimitive?.contentOrNull?.trim()
                ?: o["account"]?.jsonPrimitive?.contentOrNull?.trim()
                ?: ""
            val side = o["side"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US) ?: "BUY"
            val orderType = o["orderType"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US)
                ?: o["origOrderType"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US)
                ?: "LMT"
            val status = o["status"]?.jsonPrimitive?.contentOrNull ?: "Submitted"
            val totalQty = BrokerParsingUtils.parseQuantityScaled(
                o["totalSize"]?.jsonPrimitive?.contentOrNull
                    ?: o["remainingQuantity"]?.jsonPrimitive?.contentOrNull,
            ) ?: 0L
            val filledQty = BrokerParsingUtils.parseQuantityScaled(
                o["filledQuantity"]?.jsonPrimitive?.contentOrNull,
            ) ?: 0L
            val limitPrice = BrokerParsingUtils.parsePriceScaled(
                o["price"]?.jsonPrimitive?.contentOrNull ?: o["auxPrice"]?.jsonPrimitive?.contentOrNull,
            )
            val ts = o["lastExecutionTime_r"]?.jsonPrimitive?.longOrNull?.let { Instant.ofEpochMilli(it).toString() }
                ?: o["lastExecutionTime"]?.jsonPrimitive?.contentOrNull.orEmpty()
            out += BrokerWorkingOrderItem(
                orderId = orderId,
                symbol = ticker,
                side = side,
                orderType = orderType,
                status = status,
                quantityScaled = totalQty,
                filledQuantityScaled = filledQty,
                limitPriceScaled = limitPrice,
                enteredTimeUtc = ts,
                accountId = acctId,
            )
        }
        out
    }

    /**
     * Strictly resolves an IBKR US/USD equity contract (`STK`) with ZERO `USD`/`SMART` guessing (P0 #3):
     * - Requires positive integer `conid > 0`, exact `symbol`, exact `secType == "STK"`,
     *   verified US primary listing exchange (`NASDAQ`, `NYSE`, `ARCA`, `BATS`, `IEX`, `AMEX`, `ISLAND`),
     *   and verified `currency == "USD"`.
     * - When `/iserver/secdef/search` lacks `currency` or verified US primary exchange, queries
     *   `/iserver/secdef/info?conid=...` to confirm. If still unverified, non-US, or ambiguous -> hard reject!
     */
    suspend fun resolveContract(symbol: String): ResolvedIbkrContract = withContext(Dispatchers.IO) {
        val clean = symbol.trim().uppercase(Locale.US)
        if (clean.isEmpty()) throw BrokerApiException("INVALID_SYMBOL", "Symbol must not be blank")
        val raw = executeIbkrRequest(
            "/iserver/secdef/search?symbol=${BrokerParsingUtils.urlEncode(clean)}",
            method = "GET",
            isMutation = false,
        )
        val arr = parseJsonElement(raw, "secdef_search") as? JsonArray
            ?: throw BrokerApiException("CONID_NOT_FOUND", "Unable to resolve IBKR contract for $clean")

        data class RawCandidate(
            val conid: Long,
            val symbol: String,
            val exchange: String,
            val currency: String,
        )

        val candidates = mutableListOf<RawCandidate>()
        for (el in arr) {
            val obj = el as? JsonObject ?: continue
            val sym = obj["symbol"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US) ?: continue
            if (sym != clean) continue
            val conid = obj["conid"]?.jsonPrimitive?.contentOrNull?.toLongOrNull() ?: continue
            if (conid <= 0L) continue
            val sections = obj["sections"] as? JsonArray
            val stkSection = sections?.mapNotNull { it as? JsonObject }?.firstOrNull { sec ->
                sec["secType"]?.jsonPrimitive?.contentOrNull.equals("STK", ignoreCase = true)
            } ?: continue
            // Extract explicit exchange and currency ONLY — NEVER infer USD or SMART!
            val exchange = stkSection["exchange"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US).orEmpty()
                .ifBlank { obj["companyHeader"]?.jsonPrimitive?.contentOrNull?.substringAfterLast("-")?.trim()?.uppercase(Locale.US).orEmpty() }
                .ifBlank { obj["description"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US).orEmpty() }
            val currency = obj["currency"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US).orEmpty()
            candidates += RawCandidate(conid = conid, symbol = clean, exchange = exchange, currency = currency)
        }

        if (candidates.isEmpty()) {
            throw BrokerApiException("CONID_NOT_FOUND", "No exact STK contract found on IBKR for $clean")
        }

        val distinct = candidates.distinctBy { it.conid }
        val verifiedUs = mutableListOf<ResolvedIbkrContract>()

        for (cand in distinct) {
            var resolvedExchange = normalizeVerifiedUsPrimaryExchange(cand.exchange)
            var resolvedCurrency = cand.currency.takeIf { it.isNotBlank() }

            // If currency or primary US exchange is absent/unverified, inspect `/iserver/secdef/info?conid=...`
            if (resolvedExchange == null || resolvedCurrency == null) {
                val infoRaw = runCatching {
                    executeIbkrRequest("/iserver/secdef/info?conid=${cand.conid}", method = "GET", isMutation = false)
                }.getOrNull()
                if (!infoRaw.isNullOrBlank()) {
                    val infoRoot = runCatching { parseJsonElement(infoRaw, "secdef_info") }.getOrNull()
                    val infoObj = when (infoRoot) {
                        is JsonArray -> infoRoot.firstOrNull() as? JsonObject
                        is JsonObject -> infoRoot
                        else -> null
                    }
                    if (infoObj != null) {
                        val infoSecType = infoObj["secType"]?.jsonPrimitive?.contentOrNull
                            ?: infoObj["assetClass"]?.jsonPrimitive?.contentOrNull
                            ?: infoObj["instrumentType"]?.jsonPrimitive?.contentOrNull
                        if (!infoSecType.isNullOrBlank() && !infoSecType.equals("STK", ignoreCase = true)) {
                            continue
                        }
                        val infoExch = infoObj["listingExchange"]?.jsonPrimitive?.contentOrNull
                            ?: infoObj["validExchanges"]?.jsonPrimitive?.contentOrNull
                            ?: infoObj["exchange"]?.jsonPrimitive?.contentOrNull
                        val infoCur = infoObj["currency"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US)
                        if (resolvedExchange == null && !infoExch.isNullOrBlank()) {
                            resolvedExchange = normalizeVerifiedUsPrimaryExchange(infoExch)
                        }
                        if (resolvedCurrency == null && !infoCur.isNullOrBlank()) {
                            resolvedCurrency = infoCur
                        }
                    }
                }
            }

            if (resolvedExchange != null && resolvedCurrency == "USD") {
                verifiedUs += ResolvedIbkrContract(
                    conid = cand.conid,
                    symbol = clean,
                    exchange = resolvedExchange,
                    currency = "USD",
                )
            }
        }

        when {
            verifiedUs.isEmpty() -> throw BrokerApiException(
                "CONID_NOT_FOUND",
                "No verified US primary-exchange USD STK contract found on IBKR for $clean",
            )
            verifiedUs.size > 1 -> throw BrokerApiException(
                "CONID_AMBIGUOUS",
                "Multiple verified US USD STK contracts match $clean; refusing ambiguous conid",
            )
            else -> verifiedUs.first()
        }
    }

    suspend fun resolveConid(symbol: String): Long = resolveContract(symbol).conid

    /**
     * Parses official IBKR What-If preview response (`"1,977.60 USD"`, `"1.00 USD"`, `warn`/`warning`),
     * strictly separating `orderAmountUsd`, `commissionUsd`, and `estimatedTotalUsd`, and failing closed
     * (`hasBlockingError = true`, `canSubmit = false`) whenever `orderAmountUsd` is absent or unparseable (P1 #6).
     */
    suspend fun previewOrderWhatIf(
        accountId: String,
        draft: BrokerOrderDraft,
        sessionVersion: Long = 0L,
    ): BrokerOrderPreviewResult = withContext(Dispatchers.IO) {
        val safeAcct = BrokerParsingUtils.assertSafePathSegment(accountId, "accountId")
        val cleanSym = draft.symbol.trim().uppercase(Locale.US)
        val contract = resolveContract(cleanSym)
        val canonicalQty = BrokerParsingUtils.parseStrictOrderDecimal(draft.quantityDecimal)
            ?: throw BrokerApiException("INVALID_ORDER", "Order quantity must be a strict positive decimal (max 4dp)")
        val canonicalLimit = draft.limitPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }
            ?.let {
                BrokerParsingUtils.parseStrictOrderDecimal(it)?.stripTrailingZeros()?.toPlainString()
                    ?: throw BrokerApiException("INVALID_ORDER", "Limit price must be a strict positive decimal (max 4dp)")
            }
        val canonicalStop = draft.stopPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }
            ?.let {
                BrokerParsingUtils.parseStrictOrderDecimal(it)?.stripTrailingZeros()?.toPlainString()
                    ?: throw BrokerApiException("INVALID_ORDER", "Stop price must be a strict positive decimal (max 4dp)")
            }
        val canonicalDraft = draft.copy(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = safeAcct,
            symbol = cleanSym,
            quantityDecimal = canonicalQty.stripTrailingZeros().toPlainString(),
            limitPriceDecimal = canonicalLimit,
            stopPriceDecimal = canonicalStop,
        )

        // Pre-warm IBKR market data snapshot before what-if preview
        runCatching {
            executeIbkrRequest(
                "/iserver/marketdata/snapshot?conids=${contract.conid}&fields=31",
                method = "GET",
                isMutation = false,
            )
        }

        val orderPayload = buildIbkrOrdersBody(safeAcct, contract.conid, canonicalDraft)
        val raw = executeIbkrRequest(
            "/iserver/account/${BrokerParsingUtils.urlEncode(safeAcct)}/orders/whatif",
            method = "POST",
            jsonBody = orderPayload,
            isMutation = false,
        )
        val obj = parseJsonElement(raw, "whatif") as? JsonObject
            ?: throw BrokerApiException("PREVIEW_FAILED", "Empty what-if preview response")
        val errText = obj["error"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val amountObj = obj["amount"] as? JsonObject
        val rawOrderAmt = amountObj?.get("amount")?.jsonPrimitive?.contentOrNull
        val rawCommission = amountObj?.get("commission")?.jsonPrimitive?.contentOrNull
        val rawTotal = amountObj?.get("total")?.jsonPrimitive?.contentOrNull

        val orderAmountUsd = parseIbkrFormattedAmount(rawOrderAmt)
        val commissionUsd = parseIbkrFormattedAmount(rawCommission)
        val totalCostUsd = parseIbkrFormattedAmount(rawTotal)
            ?: if (orderAmountUsd != null) orderAmountUsd + (commissionUsd ?: 0.0) else null

        val cfg = loadConfig()
        val oauthBlocked = cfg.mode == IbkrLiveConnectionMode.OAUTH2_DIRECT && !allowUnverifiedOAuth2ForTest
        val amountUnparseable = orderAmountUsd == null || orderAmountUsd <= 0.0
        val warnings = buildList {
            obj["warn"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
            obj["warning"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }?.let { w ->
                if (w !in this) add(w)
            }
            if (errText.isNotEmpty()) add(errText)
            if (amountUnparseable && errText.isEmpty()) {
                add("IBKR what-if preview did not return a valid order notional amount.")
            }
            if (oauthBlocked) {
                add("IBKR OAuth 2.0 Direct live order submission requires institutional SSO verification. Use Client Portal Gateway (pinned cert) or Schwab.")
            }
            if (isReadOnlyLocked()) {
                add("Read-only safety lock (Order Limit = 0) is currently ON.")
            }
        }
        val hasHardError = errText.isNotEmpty() || oauthBlocked || amountUnparseable
        BrokerOrderPreviewResult(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = safeAcct,
            symbol = cleanSym,
            side = canonicalDraft.side,
            orderType = canonicalDraft.orderType,
            quantityDecimal = canonicalDraft.quantityDecimal,
            orderAmountUsd = orderAmountUsd,
            commissionUsd = commissionUsd,
            estimatedTotalUsd = totalCostUsd,
            commissionEstimate = rawCommission?.trim()?.takeIf { it.isNotEmpty() },
            warnings = warnings,
            canSubmit = !hasHardError && !isReadOnlyLocked(),
            frozenDraft = canonicalDraft,
            resolvedConid = contract.conid,
            resolvedExchange = contract.exchange,
            resolvedCurrency = contract.currency,
            hasBlockingError = hasHardError,
            sessionVersion = sessionVersion,
            endpointFingerprint = currentEndpointFingerprint(),
            expiresAtEpochMs = System.currentTimeMillis() + PREVIEW_TTL_MS,
        )
    }

    suspend fun placeOrder(
        accountId: String,
        draft: BrokerOrderDraft,
        frozenConid: Long? = null,
        expectedEndpointFingerprint: String? = null,
    ): BrokerOrderReceipt {
        assertTradingUnlocked()
        assertLiveModeOrderSupported()
        assertEndpointMatches(expectedEndpointFingerprint)
        return withContext(Dispatchers.IO) {
            val safeAcct = BrokerParsingUtils.assertSafePathSegment(accountId, "accountId")
            val cleanSym = draft.symbol.trim().uppercase(Locale.US)
            val conid = frozenConid ?: resolveContract(cleanSym).conid
            val orderPayload = buildIbkrOrdersBody(safeAcct, conid, draft)
            val raw = executeIbkrRequest(
                "/iserver/account/${BrokerParsingUtils.urlEncode(safeAcct)}/orders",
                method = "POST",
                jsonBody = orderPayload,
                isMutation = true,
            )
            parseIbkrOrderSubmissionReceipt(raw, safeAcct, draft)
        }
    }

    suspend fun confirmOrderReply(
        replyId: String,
        accountId: String,
        frozenDraft: BrokerOrderDraft,
        expectedEndpointFingerprint: String? = null,
    ): BrokerOrderReceipt {
        assertTradingUnlocked()
        assertLiveModeOrderSupported()
        assertEndpointMatches(expectedEndpointFingerprint)
        if (accountId.trim().isEmpty()) {
            throw BrokerApiException("INVALID_ACCOUNT_ID", "Explicit accountId is required to confirm IBKR reply")
        }
        return withContext(Dispatchers.IO) {
            val safeReply = BrokerParsingUtils.assertSafePathSegment(replyId, "replyId")
            val raw = executeIbkrRequest(
                "/iserver/reply/${BrokerParsingUtils.urlEncode(safeReply)}",
                method = "POST",
                jsonBody = """{"confirmed":true}""",
                isMutation = true,
            )
            parseIbkrOrderSubmissionReceipt(
                raw = raw,
                accountId = accountId.trim(),
                draft = frozenDraft,
            )
        }
    }

    suspend fun cancelOrder(
        accountId: String,
        orderId: String,
        verifyOrderOwnership: Boolean = true,
    ) {
        assertTradingUnlocked()
        assertLiveModeOrderSupported()
        val cleanAcct = accountId.trim()
        if (cleanAcct.isEmpty()) {
            throw BrokerApiException(
                errorCode = "INVALID_ACCOUNT_ID",
                message = "Explicit non-blank accountId is required to cancel an IBKR order",
            )
        }
        if (!BrokerParsingUtils.isValidPositiveNumericOrderId(orderId)) {
            throw BrokerApiException(
                errorCode = "INVALID_ORDER_ID",
                message = "Single-order cancellation requires a positive numeric order ID (reserved '-1' cancel-all is forbidden)",
            )
        }
        withContext(Dispatchers.IO) {
            val safeAcct = BrokerParsingUtils.assertSafePathSegment(cleanAcct, "accountId")
            val safeOrderId = orderId.trim()

            // P0 #4: Re-verify order ownership against live orders when available before sending DELETE
            if (verifyOrderOwnership) {
                val liveOrders = runCatching { fetchLiveOrders() }.getOrNull()
                if (liveOrders != null) {
                    val matched = liveOrders.firstOrNull { it.orderId == safeOrderId }
                    if (matched != null && matched.accountId.isNotBlank() && !matched.accountId.equals(safeAcct, ignoreCase = true)) {
                        throw BrokerApiException(
                            errorCode = "ORDER_ACCOUNT_MISMATCH",
                            message = "Order #$safeOrderId belongs to a different IBKR account; cancel aborted",
                        )
                    }
                }
            }

            val raw = executeIbkrRequest(
                "/iserver/account/${BrokerParsingUtils.urlEncode(safeAcct)}/order/${BrokerParsingUtils.urlEncode(safeOrderId)}",
                method = "DELETE",
                isMutation = true,
            )
            val root = runCatching { parseJsonElement(raw, "cancel_order") }.getOrNull()
            val errObj = root as? JsonObject
            val errMsg = errObj?.get("error")?.jsonPrimitive?.contentOrNull?.trim()
            if (!errMsg.isNullOrEmpty()) {
                throw BrokerApiException("IBKR_ORDER_REJECTED", errMsg)
            }
        }
    }

    private fun assertTradingUnlocked() {
        if (isReadOnlyLocked()) {
            throw BrokerApiException(
                errorCode = "READ_ONLY_LOCKED",
                message = "Broker order submission is locked (Order Limit = 0)",
            )
        }
    }

    private fun assertLiveModeOrderSupported() {
        val cfg = loadConfig()
        if (cfg.mode == IbkrLiveConnectionMode.OAUTH2_DIRECT && !allowUnverifiedOAuth2ForTest) {
            throw BrokerApiException(
                errorCode = "OAUTH2_DIRECT_UNVERIFIED",
                message = "IBKR OAuth 2.0 Direct order submission requires institutional SSO verification; use Client Portal Gateway (pinned cert)",
            )
        }
    }

    private fun assertEndpointMatches(expectedEndpointFingerprint: String?) {
        if (!expectedEndpointFingerprint.isNullOrBlank() && expectedEndpointFingerprint != currentEndpointFingerprint()) {
            throw BrokerApiException(
                errorCode = "SESSION_ENDPOINT_CHANGED",
                message = "IBKR gateway endpoint or session configuration changed since preview; preview again",
            )
        }
    }

    internal fun buildIbkrOrdersBody(accountId: String, conid: Long, draft: BrokerOrderDraft): String {
        val qty = BrokerParsingUtils.parseStrictOrderDecimal(draft.quantityDecimal)
            ?: throw BrokerApiException("INVALID_ORDER", "Order quantity must be a strict positive decimal (max 4dp)")
        val ibkrOrderType = when (draft.orderType) {
            BrokerOrderType.MARKET -> "MKT"
            BrokerOrderType.LIMIT -> "LMT"
            BrokerOrderType.STOP -> "STP"
            BrokerOrderType.STOP_LIMIT -> "STP LMT"
        }
        val limitBd = draft.limitPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }?.let {
            BrokerParsingUtils.parseStrictOrderDecimal(it)
                ?: throw BrokerApiException("INVALID_ORDER", "Limit price must be a strict positive decimal (max 4dp)")
        }
        val stopBd = draft.stopPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }?.let {
            BrokerParsingUtils.parseStrictOrderDecimal(it)
                ?: throw BrokerApiException("INVALID_ORDER", "Stop price must be a strict positive decimal (max 4dp)")
        }
        val payload = buildJsonObject {
            putJsonArray("orders") {
                addJsonObject {
                    put("acctId", accountId)
                    put("conid", conid)
                    put("secType", "$conid:STK")
                    put("orderType", ibkrOrderType)
                    put("side", draft.side.name)
                    put("quantity", qty.toDouble())
                    put("tif", draft.tif.name)
                    if (draft.orderType == BrokerOrderType.LIMIT || draft.orderType == BrokerOrderType.STOP_LIMIT) {
                        if (limitBd == null) {
                            throw BrokerApiException("INVALID_ORDER", "Limit price required")
                        }
                        put("price", limitBd.toDouble())
                    }
                    if (draft.orderType == BrokerOrderType.STOP) {
                        if (stopBd == null) {
                            throw BrokerApiException("INVALID_ORDER", "Stop price required")
                        }
                        put("price", stopBd.toDouble())
                    }
                    if (draft.orderType == BrokerOrderType.STOP_LIMIT) {
                        if (stopBd == null) {
                            throw BrokerApiException("INVALID_ORDER", "Stop price required")
                        }
                        put("auxPrice", stopBd.toDouble())
                    }
                }
            }
        }
        return json.encodeToString(JsonObject.serializer(), payload)
    }

    private fun parseIbkrOrderSubmissionReceipt(
        raw: String,
        accountId: String,
        draft: BrokerOrderDraft,
    ): BrokerOrderReceipt {
        if (raw.isBlank()) {
            throw BrokerApiException("INVALID_ORDER_RESPONSE", "Empty IBKR order submission response")
        }
        val root = parseJsonElement(raw, "ibkr_order")
        val firstObj = when (root) {
            is JsonArray -> root.firstOrNull() as? JsonObject
            is JsonObject -> root
            else -> null
        } ?: throw BrokerApiException("INVALID_ORDER_RESPONSE", "Unexpected IBKR order response")

        val errorMsg = firstObj["error"]?.jsonPrimitive?.contentOrNull?.trim()
        if (!errorMsg.isNullOrEmpty()) {
            throw BrokerApiException("IBKR_ORDER_REJECTED", errorMsg)
        }

        val replyId = firstObj["id"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        val msgList = (firstObj["message"] as? JsonArray)
            ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            ?.filter { it.isNotBlank() }
            .orEmpty()
        val singleMsg = firstObj["message"]?.let { (it as? JsonPrimitive)?.contentOrNull }
        val replyMsg = msgList.joinToString("\n").ifBlank { singleMsg.orEmpty() }.takeIf { it.isNotBlank() }

        val orderId = firstObj["order_id"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
            ?: firstObj["orderId"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

        if (orderId == null && replyId == null) {
            throw BrokerApiException("INVALID_ORDER_RESPONSE", "IBKR response contained neither order_id nor reply id")
        }

        val isPendingReply = orderId == null && replyId != null
        val status = if (isPendingReply) {
            "CONFIRMATION_REQUIRED"
        } else {
            firstObj["order_status"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                ?: firstObj["status"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                ?: "Submitted"
        }

        return BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = accountId,
            orderId = orderId ?: replyId.orEmpty(),
            status = status,
            symbol = draft.symbol.trim().uppercase(Locale.US),
            side = draft.side,
            orderType = draft.orderType,
            quantityDecimal = draft.quantityDecimal.trim(),
            submittedAtUtc = Instant.now().toString(),
            replyId = if (isPendingReply) replyId else null,
            replyMessage = replyMsg,
        )
    }

    private fun parseIbkrPositions(raw: String?, fallbackCurrency: String): List<BrokerPositionItem> {
        if (raw.isNullOrBlank()) return emptyList()
        val arr = parseJsonElement(raw, "positions") as? JsonArray ?: return emptyList()
        val out = mutableListOf<BrokerPositionItem>()
        for (el in arr) {
            val o = el as? JsonObject ?: continue
            val symbol = o["ticker"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US)
                ?: o["contractDesc"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(Locale.US)
                ?: continue
            val qty = BrokerParsingUtils.parseQuantityScaled(o["position"]?.jsonPrimitive?.contentOrNull) ?: continue
            if (qty == 0L) continue
            val cur = BrokerParsingUtils.normalizeCurrency(o["currency"]?.jsonPrimitive?.contentOrNull, fallbackCurrency)
            val avgCost = BrokerParsingUtils.parsePriceScaled(o["avgCost"]?.jsonPrimitive?.contentOrNull) ?: 0L
            val mktPrice = BrokerParsingUtils.parsePriceScaled(o["mktPrice"]?.jsonPrimitive?.contentOrNull)
            val mktVal = BrokerParsingUtils.parseMinorUnits(o["mktValue"]?.jsonPrimitive?.contentOrNull, cur)
            val unreal = BrokerParsingUtils.parseMinorUnits(o["unrealizedPnl"]?.jsonPrimitive?.contentOrNull, cur)
            val assetClass = o["assetClass"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US) ?: "STK"
            out += BrokerPositionItem(
                symbol = symbol,
                assetName = o["fullName"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: symbol,
                assetType = if (assetClass == "OPT") "OPTION" else "EQUITY",
                market = BrokerParsingUtils.inferMarket(symbol, o["listingExchange"]?.jsonPrimitive?.contentOrNull, cur),
                currency = cur,
                quantityScaled = qty,
                averagePriceScaled = avgCost,
                marketPriceScaled = mktPrice,
                marketValueMinor = mktVal,
                unrealizedPnlMinor = unreal,
            )
        }
        return out
    }

    private fun executeIbkrRequest(
        apiPath: String,
        method: String,
        jsonBody: String? = null,
        isMutation: Boolean = false,
    ): String {
        assertKeystoreUnlocked()
        val cfg = loadConfig()
        val (fullUrl, httpClient, authHeader) = when (cfg.mode) {
            IbkrLiveConnectionMode.OAUTH2_DIRECT -> {
                val base = oauthBaseUrl.trim().trimEnd('/')
                val url = "$base$apiPath"
                NetworkPolicies.assertOutboundUrl(NetworkPolicyId.BROKER_API_POLICY, url, policyOptions)
                val token = obtainOAuthAccessToken(cfg)
                Triple(url, baseOkHttpClient, "Bearer $token")
            }
            IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY -> {
                val normalizedRoot = validateGatewayBaseUrl(cfg.gatewayBaseUrl, policyOptions.allowLoopbackForTest)
                val url = "$normalizedRoot/v1/api$apiPath"
                val gwClient = getOrCreateGatewayHttpClient(
                    validatedGatewayUrl = normalizedRoot,
                    allowSelfSignedLanCert = cfg.allowSelfSignedLanCert,
                    pinnedCertSha256 = cfg.pinnedCertSha256,
                )
                Triple(url, gwClient, null)
            }
        }

        val reqBuilder = Request.Builder()
            .url(fullUrl)
            .header("Accept", "application/json")
            .header("User-Agent", "Gildstep-Android/1.0")
        if (!authHeader.isNullOrBlank()) {
            reqBuilder.header("Authorization", authHeader)
        }
        val body = jsonBody?.toRequestBody(JSON_MEDIA_TYPE)
        when (method.uppercase(Locale.US)) {
            "POST" -> reqBuilder.post(body ?: "{}".toRequestBody(JSON_MEDIA_TYPE))
            "DELETE" -> reqBuilder.delete()
            else -> reqBuilder.get()
        }

        if (isMutation) {
            assertTradingUnlocked()
            if (cfg.mode == IbkrLiveConnectionMode.OAUTH2_DIRECT && !allowUnverifiedOAuth2ForTest) {
                throw BrokerApiException(
                    errorCode = "OAUTH2_DIRECT_UNVERIFIED",
                    message = "IBKR OAuth 2.0 Direct order submission requires institutional SSO verification",
                )
            }
        }

        return httpClient.newCall(reqBuilder.build()).execute().use { resp ->
            val respBody = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                throw BrokerApiException(
                    errorCode = when (resp.code) {
                        401, 403 -> "IBKR_AUTH_REQUIRED"
                        else -> "IBKR_HTTP_${resp.code}"
                    },
                    message = "IBKR request failed with HTTP ${resp.code}",
                    httpStatus = resp.code,
                )
            }
            respBody
        }
    }

    private fun obtainOAuthAccessToken(cfg: IbkrLiveConfig): String {
        val nowMs = System.currentTimeMillis()
        val cached = cachedAccessToken
        if (!cached.isNullOrBlank() && nowMs + 30_000L < cachedAccessTokenExpiresAtMs) {
            return cached
        }
        val clientId = cfg.oauthClientId.ifBlank { loadDecrypted(KEY_OAUTH_CLIENT_ID).orEmpty() }
        val keyId = cfg.oauthKeyId.ifBlank { loadDecrypted(KEY_OAUTH_KEY_ID).orEmpty() }
        val pem = loadDecrypted(KEY_OAUTH_PRIVATE_KEY_PEM).orEmpty()
        if (clientId.isBlank() || keyId.isBlank() || pem.isBlank()) {
            throw BrokerApiException("MISSING_CREDENTIALS", "IBKR OAuth 2.0 credentials not configured")
        }

        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.BROKER_API_POLICY, oauthTokenUrl, policyOptions)
        val assertion = buildRs256ClientAssertion(
            clientId = clientId,
            keyId = keyId,
            privateKeyPem = pem,
            audienceUrl = DEFAULT_OAUTH_JWT_AUDIENCE,
            nowEpochSec = nowMs / 1000L,
        )
        val form = FormBody.Builder()
            .add("grant_type", "client_credentials")
            .add("scope", "live")
            .add("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer")
            .add("client_assertion", assertion)
            .build()
        val req = Request.Builder()
            .url(oauthTokenUrl)
            .header("Accept", "application/json")
            .post(form)
            .build()
        baseOkHttpClient.newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                throw BrokerApiException(
                    "IBKR_OAUTH_TOKEN_FAILED",
                    "IBKR OAuth token exchange failed (HTTP ${resp.code})",
                    resp.code,
                )
            }
            val obj = parseJsonElement(raw, "oauth_token") as? JsonObject
                ?: throw BrokerApiException("IBKR_OAUTH_TOKEN_FAILED", "Malformed IBKR OAuth token response")
            val accessToken = obj["access_token"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
                ?: throw BrokerApiException("IBKR_OAUTH_TOKEN_FAILED", "Missing access_token in IBKR OAuth response")
            val expiresIn = obj["expires_in"]?.jsonPrimitive?.longOrNull?.coerceIn(60L, 86_400L) ?: 300L
            cachedAccessToken = accessToken
            cachedAccessTokenExpiresAtMs = nowMs + expiresIn * 1000L
            return accessToken
        }
    }

    /**
     * Derives & caches a gateway [OkHttpClient] from [baseOkHttpClient.newBuilder] enforcing:
     * - Private-IP DNS resolution guard ([gatewayDns]) rejecting any public IP before connect (P1 #14).
     * - No proxy, no redirects.
     * - When [allowSelfSignedLanCert] is true: exact 64-hex leaf cert SHA-256 pin (`MessageDigest.isEqual`)
     *   PLUS real TLS SAN/hostname verification via `OkHostnameVerifier.INSTANCE` (P1 #13).
     */
    internal fun getOrCreateGatewayHttpClient(
        validatedGatewayUrl: String,
        allowSelfSignedLanCert: Boolean,
        pinnedCertSha256: String,
    ): OkHttpClient {
        val expectedHost = URI(validatedGatewayUrl).host?.lowercase(Locale.US)?.trim('[', ']').orEmpty()
        val normalizedPin = if (allowSelfSignedLanCert) {
            normalizeSha256Hex(pinnedCertSha256)
                ?: throw BrokerApiException(
                    errorCode = "IBKR_GATEWAY_CERT_UNTRUSTED",
                    message = "Pinned 64-hex SHA-256 certificate fingerprint is required for self-signed LAN gateway TLS",
                )
        } else {
            ""
        }
        val cacheKey = "$expectedHost|$allowSelfSignedLanCert|$normalizedPin"
        return gatewayClientCache.computeIfAbsent(cacheKey) {
            val builder = baseOkHttpClient.newBuilder()
                .connectTimeout(10_000L, TimeUnit.MILLISECONDS)
                .readTimeout(20_000L, TimeUnit.MILLISECONDS)
                .writeTimeout(20_000L, TimeUnit.MILLISECONDS)
                .dns(gatewayDns)
                .proxy(Proxy.NO_PROXY)
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)

            if (allowSelfSignedLanCert) {
                val expectedDigest = hexToBytes(normalizedPin)
                val pinnedTm = createPinnedLeafTrustManager(expectedDigest)
                val sslCtx = SSLContext.getInstance("TLS")
                sslCtx.init(null, arrayOf<TrustManager>(pinnedTm), SecureRandom())
                builder.sslSocketFactory(sslCtx.socketFactory, pinnedTm)
                // Enforce BOTH expected host match AND real X.509 certificate SAN verification!
                builder.hostnameVerifier { hostname, session ->
                    hostname.equals(expectedHost, ignoreCase = true) &&
                        OkHostnameVerifier.verify(hostname, session)
                }
            }
            builder.build()
        }
    }

    private fun assertKeystoreUnlocked() {
        if (isKeystoreLocked()) {
            throw BrokerApiException("KEYSTORE_LOCKED", "Keystore is locked; broker credentials unavailable")
        }
    }

    private fun saveEncrypted(key: String, plaintext: String) {
        val encrypted = secretCipher.encrypt(plaintext.toByteArray(Charsets.UTF_8))
        val b64 = Base64.getEncoder().encodeToString(encrypted)
        prefs.edit().putString(key, b64).apply()
    }

    private fun loadDecrypted(key: String): String? {
        val b64 = prefs.getString(key, null) ?: return null
        val cipherBytes = Base64.getDecoder().decode(b64)
        return String(secretCipher.decrypt(cipherBytes), Charsets.UTF_8)
    }

    private fun parseJsonElement(raw: String, label: String): JsonElement {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return JsonObject(emptyMap())
        return try {
            json.parseToJsonElement(trimmed)
        } catch (e: Exception) {
            throw BrokerApiException("MALFORMED_JSON", "Malformed IBKR JSON in $label", cause = e)
        }
    }

    companion object {
        private const val PREFS_NAME = "gildstep_ibkr_live_secrets"
        private const val KEY_MODE = "ibkr_live_mode"
        private const val KEY_GATEWAY_URL = "ibkr_live_gateway_url"
        private const val KEY_ALLOW_SELF_SIGNED = "ibkr_live_allow_self_signed"
        private const val KEY_PINNED_CERT_SHA256 = "ibkr_live_pinned_cert_sha256"
        private const val KEY_CONFIGURED = "ibkr_live_configured"
        private const val KEY_OAUTH_CLIENT_ID = "enc_ibkr_oauth_client_id"
        private const val KEY_OAUTH_KEY_ID = "enc_ibkr_oauth_key_id"
        private const val KEY_OAUTH_PRIVATE_KEY_PEM = "enc_ibkr_oauth_priv_pem"
        private const val KEY_ACCOUNT_ID = "enc_ibkr_live_account_id"

        const val DEFAULT_OAUTH_API_BASE_URL = "https://api.ibkr.com/v1/api"
        const val DEFAULT_OAUTH_TOKEN_URL = "https://api.ibkr.com/oauth2/api/v1/token"
        const val DEFAULT_OAUTH_JWT_AUDIENCE = "/token"
        const val DEFAULT_GATEWAY_BASE_URL = "https://localhost:5000"
        private const val PREVIEW_TTL_MS = 120_000L
        private const val MAX_POSITION_PAGES = 20
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val SHA256_HEX_RE = Regex("^[0-9a-f]{64}$")
        private val IBKR_FORMATTED_AMOUNT_RE = Regex("^[-+]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?")

        // Strict US primary listing exchanges ONLY — NEVER SMART alone! (P0 #3)
        private val VERIFIED_US_PRIMARY_EXCHANGES = setOf(
            "NASDAQ",
            "NYSE",
            "ARCA",
            "NYSE ARCA",
            "BATS",
            "IEX",
            "AMEX",
            "ISLAND",
        )

        internal fun normalizeVerifiedUsPrimaryExchange(raw: String?): String? {
            if (raw.isNullOrBlank()) return null
            val tokens = raw.uppercase(Locale.US)
                .split(',', ';', '/', '|')
                .map { it.trim() }
                .filter { it.isNotEmpty() }
            for (tok in tokens) {
                if (tok in VERIFIED_US_PRIMARY_EXCHANGES) {
                    return if (tok == "ISLAND") "NASDAQ" else tok
                }
            }
            return null
        }

        /**
         * Parses official IBKR What-If formatted numeric strings such as `"1,977.60 USD"`,
         * `"1.00 USD"`, `"2250.00"`, or `"-5.50 USD"` into a finite `Double?` (P1 #6).
         */
        internal fun parseIbkrFormattedAmount(raw: String?): Double? {
            if (raw.isNullOrBlank()) return null
            val trimmed = raw.trim()
            if (trimmed.equals("N/A", ignoreCase = true) || trimmed == "--") return null
            val cleanedPrefix = trimmed.removePrefix("$").trim()
            val match = IBKR_FORMATTED_AMOUNT_RE.find(cleanedPrefix) ?: return null
            val numericStr = match.value.replace(",", "")
            return numericStr.toDoubleOrNull()?.takeIf { it.isFinite() }
        }

        /**
         * Checks if a resolved [InetAddress] is strictly loopback (`127/8`, `::1`),
         * RFC1918 private LAN (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, `fe80::/10`),
         * or Tailscale CGNAT/ULA (`100.64/10`, `fd7a:115c:a1e0::/48`) (P1 #14).
         */
        fun isAllowedGatewayInetAddress(addr: InetAddress): Boolean {
            if (addr.isLoopbackAddress || addr.isLinkLocalAddress) return true
            return when (addr) {
                is Inet4Address -> {
                    val b = addr.address
                    val b0 = b[0].toInt() and 0xFF
                    val b1 = b[1].toInt() and 0xFF
                    b0 == 127 ||
                        b0 == 10 ||
                        (b0 == 172 && b1 in 16..31) ||
                        (b0 == 192 && b1 == 168) ||
                        (b0 == 169 && b1 == 254) ||
                        (b0 == 100 && b1 in 64..127)
                }
                is Inet6Address -> {
                    val b = addr.address
                    val b0 = b[0].toInt() and 0xFF
                    val b1 = b[1].toInt() and 0xFF
                    val b2 = b[2].toInt() and 0xFF
                    val b3 = b[3].toInt() and 0xFF
                    val b4 = b[4].toInt() and 0xFF
                    val b5 = b[5].toInt() and 0xFF
                    // Tailscale ULA fd7a:115c:a1e0::/48
                    b0 == 0xFD && b1 == 0x7A && b2 == 0x11 && b3 == 0x5C && b4 == 0xA1 && b5 == 0xE0
                }
                else -> false
            }
        }

        /**
         * Custom DNS resolver rejecting any gateway hostname that resolves to a public IP
         * (prevents DNS rebinding or rogue `.local` / `.ts.net` pointing to public internet) (P1 #14).
         */
        val PrivateGatewayDns: Dns = createPrivateGatewayDns(Dns.SYSTEM)

        internal fun createPrivateGatewayDns(delegate: Dns): Dns = object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                val resolved = delegate.lookup(hostname)
                if (resolved.isEmpty()) {
                    throw UnknownHostException("No addresses resolved for IBKR Gateway host")
                }
                val disallowed = resolved.filterNot { isAllowedGatewayInetAddress(it) }
                if (disallowed.isNotEmpty()) {
                    throw UnknownHostException("SSRF_BLOCKED: IBKR Gateway host resolved to non-private IP")
                }
                return resolved
            }
        }

        fun normalizeSha256Hex(raw: String?): String? {
            if (raw.isNullOrBlank()) return null
            val cleaned = raw.trim()
                .removePrefix("sha256:")
                .removePrefix("SHA256:")
                .replace(":", "")
                .replace(" ", "")
                .replace("-", "")
                .lowercase(Locale.US)
            return cleaned.takeIf { SHA256_HEX_RE.matches(it) }
        }

        fun sha256HexOfCert(cert: X509Certificate): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(cert.encoded)
            return digest.joinToString("") { "%02x".format(it) }
        }

        private fun hexToBytes(hex: String): ByteArray {
            val out = ByteArray(hex.length / 2)
            for (i in out.indices) {
                val hi = Character.digit(hex[i * 2], 16)
                val lo = Character.digit(hex[i * 2 + 1], 16)
                out[i] = ((hi shl 4) or lo).toByte()
            }
            return out
        }

        internal fun createPinnedLeafTrustManager(expectedSha256Digest: ByteArray): X509TrustManager {
            return object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                    throw CertificateException("Client authentication is not supported")
                }

                override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                    val leaf = chain?.firstOrNull()
                        ?: throw CertificateException("IBKR Gateway presented an empty TLS certificate chain")
                    val actualDigest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                    if (!MessageDigest.isEqual(actualDigest, expectedSha256Digest)) {
                        throw CertificateException("IBKR Gateway TLS leaf certificate SHA-256 does not match pinned fingerprint")
                    }
                }

                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
        }

        fun validateGatewayBaseUrl(rawUrl: String, allowLoopbackForTest: Boolean = false): String {
            val trimmed = rawUrl.trim().trimEnd('/')
            val uri = try {
                URI(trimmed)
            } catch (_: Exception) {
                throw BrokerApiException("SSRF_BLOCKED", "Malformed IBKR Gateway URL")
            }
            val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
            val rawHost = uri.host?.lowercase(Locale.US).orEmpty()
            val host = rawHost.trim('[', ']')
            if (host.isEmpty() || host == "0.0.0.0" || host == "::") {
                throw BrokerApiException("SSRF_BLOCKED", "Invalid IBKR Gateway host")
            }
            if (!uri.userInfo.isNullOrEmpty()) {
                throw BrokerApiException("SSRF_BLOCKED", "URL-embedded credentials are forbidden")
            }
            if (!uri.rawQuery.isNullOrEmpty() || !uri.rawFragment.isNullOrEmpty()) {
                throw BrokerApiException("SSRF_BLOCKED", "IBKR Gateway URL must not include query or fragment")
            }
            val isLoopback = NetworkPolicies.isLoopback(host)
            val isAllowedScheme = if (allowLoopbackForTest && isLoopback) {
                scheme == "https" || scheme == "http"
            } else {
                scheme == "https"
            }
            if (!isAllowedScheme) {
                throw BrokerApiException("SSRF_BLOCKED", "IBKR Client Portal Gateway requires HTTPS")
            }
            val hasValidLocalSuffix = host.endsWith(".local") && host.removeSuffix(".local").let {
                it.isNotEmpty() && !it.startsWith(".") && !it.endsWith(".")
            }
            val hasValidTsNetSuffix = host.endsWith(".ts.net") && host.removeSuffix(".ts.net").let {
                it.isNotEmpty() && !it.startsWith(".") && !it.endsWith(".")
            }
            val isAllowedHost = isLoopback ||
                NetworkPolicies.isPrivateLanHost(host) ||
                NetworkPolicies.isTailscaleCgnatOrUla(host) ||
                hasValidLocalSuffix ||
                hasValidTsNetSuffix
            if (!isAllowedHost) {
                throw BrokerApiException(
                    "SSRF_BLOCKED",
                    "Host is not an allowed local/LAN/Tailscale IBKR Gateway host",
                )
            }
            val formattedHost = if (host.contains(':') && !rawHost.startsWith("[")) "[$host]" else rawHost
            val portPart = if (uri.port > 0) ":${uri.port}" else ""
            return "$scheme://$formattedHost$portPart"
        }

        fun parseRsaPrivateKeyFromPem(pem: String): java.security.PrivateKey {
            val stripped = pem
                .replace("-----BEGIN PRIVATE KEY-----", "")
                .replace("-----END PRIVATE KEY-----", "")
                .replace(Regex("\\s+"), "")
            if (stripped.isEmpty()) {
                throw BrokerApiException("INVALID_PRIVATE_KEY", "RSA PKCS#8 private key PEM is blank")
            }
            return try {
                val der = Base64.getDecoder().decode(stripped)
                val spec = PKCS8EncodedKeySpec(der)
                KeyFactory.getInstance("RSA").generatePrivate(spec)
            } catch (e: Exception) {
                throw BrokerApiException("INVALID_PRIVATE_KEY", "Invalid RSA PKCS#8 private key PEM", cause = e)
            }
        }

        fun buildRs256ClientAssertion(
            clientId: String,
            keyId: String,
            privateKeyPem: String,
            audienceUrl: String = DEFAULT_OAUTH_JWT_AUDIENCE,
            nowEpochSec: Long = Instant.now().epochSecond,
            jti: String = UUID.randomUUID().toString(),
        ): String {
            val encoder = Base64.getUrlEncoder().withoutPadding()
            val headerObj = buildJsonObject {
                put("alg", "RS256")
                put("typ", "JWT")
                put("kid", keyId.trim())
            }
            val payloadObj = buildJsonObject {
                put("iss", clientId.trim())
                put("sub", clientId.trim())
                put("aud", audienceUrl.trim())
                put("jti", jti)
                put("iat", nowEpochSec)
                put("exp", nowEpochSec + 300L)
            }
            val headerB64 = encoder.encodeToString(headerObj.toString().toByteArray(Charsets.UTF_8))
            val payloadB64 = encoder.encodeToString(payloadObj.toString().toByteArray(Charsets.UTF_8))
            val signingInput = "$headerB64.$payloadB64"
            val privateKey = parseRsaPrivateKeyFromPem(privateKeyPem)
            val sig = Signature.getInstance("SHA256withRSA")
            sig.initSign(privateKey)
            sig.update(signingInput.toByteArray(Charsets.UTF_8))
            val sigB64 = encoder.encodeToString(sig.sign())
            return "$signingInput.$sigB64"
        }
    }
}
