package io.github.suirinx.gildstep.broker

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.Proxy
import java.net.URI
import java.security.KeyFactory
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.X509Certificate
import java.security.spec.PKCS8EncodedKeySpec
import java.time.Instant
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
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
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

data class IbkrAuthStatus(
    val authenticated: Boolean,
    val competing: Boolean = false,
    val connected: Boolean = false,
    val message: String = "",
)

/**
 * Dual-Mode Official Interactive Brokers (IBKR) Web API Client for Android:
 *
 * - **Mode A (`OAUTH2_DIRECT`)**: Zero external dependency for OAuth 2.0-enabled IBKR accounts.
 *   Connects strictly via HTTPS to `https://api.ibkr.com/v1/api`, encrypts `oauthClientId`,
 *   `oauthKeyId`, and RSA PKCS#8 private key PEM inside Android Keystore (`gildstep_ibkr_live_secrets`),
 *   and signs RS256 `private_key_jwt` assertions using pure `java.security.Signature` (`SHA256withRSA`).
 * - **Mode B (`CLIENT_PORTAL_GATEWAY`)**: Retail personal account Client Portal Gateway over
 *   strictly validated local/LAN/Tailscale HTTPS endpoints (`localhost`, `127.0.0.1`, RFC1918
 *   `10.x`/`172.16-31.x`/`192.168.x`, Tailscale `100.64-127.x`/`.ts.net`, `.local`).
 *   Arbitrary public hosts are strictly rejected (`SSRF_BLOCKED`).
 *
 * All order mutations (`placeOrder`, `confirmOrderReply`, `cancelOrder`) are hard-gated by
 * [isReadOnlyLocked] (`READ_ONLY_LOCKED` before any network call).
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
) {
    private val prefs: SharedPreferences =
        (context.applicationContext ?: context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    @Volatile
    private var cachedAccessToken: String? = null

    @Volatile
    private var cachedAccessTokenExpiresAtMs: Long = 0L

    fun loadConfig(): IbkrLiveConfig {
        val mode = runCatching {
            IbkrLiveConnectionMode.valueOf(prefs.getString(KEY_MODE, IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY.name).orEmpty())
        }.getOrDefault(IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY)
        val gatewayUrl = prefs.getString(KEY_GATEWAY_URL, DEFAULT_GATEWAY_BASE_URL).orEmpty()
            .ifBlank { DEFAULT_GATEWAY_BASE_URL }
        val allowSelfSigned = prefs.getBoolean(KEY_ALLOW_SELF_SIGNED, false)
        val clientId = if (isKeystoreLocked()) "" else runCatching { loadDecrypted(KEY_OAUTH_CLIENT_ID) }.getOrNull().orEmpty()
        val keyId = if (isKeystoreLocked()) "" else runCatching { loadDecrypted(KEY_OAUTH_KEY_ID) }.getOrNull().orEmpty()
        val acctId = if (isKeystoreLocked()) "" else runCatching { loadDecrypted(KEY_ACCOUNT_ID) }.getOrNull().orEmpty()
        return IbkrLiveConfig(
            mode = mode,
            gatewayBaseUrl = gatewayUrl,
            allowSelfSignedLanCert = allowSelfSigned,
            oauthClientId = clientId,
            oauthKeyId = keyId,
            accountId = acctId,
        )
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
        if (config.mode == IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY) {
            validateGatewayBaseUrl(config.gatewayBaseUrl, policyOptions.allowLoopbackForTest)
        } else {
            if (config.oauthClientId.isBlank() || config.oauthKeyId.isBlank()) {
                throw BrokerApiException("INVALID_CREDENTIALS", "IBKR OAuth 2.0 Client ID and Key ID are required")
            }
            val cleanPem = privateKeyPem?.trim()
            if (!cleanPem.isNullOrEmpty()) {
                // Verify PEM parses as valid PKCS#8 RSA key before persisting
                parseRsaPrivateKeyFromPem(cleanPem)
                saveEncrypted(KEY_OAUTH_PRIVATE_KEY_PEM, cleanPem)
            } else if (!hasPrivateKeyConfigured()) {
                throw BrokerApiException("INVALID_CREDENTIALS", "IBKR OAuth 2.0 RSA PKCS#8 private key PEM is required")
            }
        }
        prefs.edit()
            .putString(KEY_MODE, config.mode.name)
            .putString(KEY_GATEWAY_URL, config.gatewayBaseUrl.trim().trimEnd('/'))
            .putBoolean(KEY_ALLOW_SELF_SIGNED, config.allowSelfSignedLanCert)
            .putBoolean(KEY_CONFIGURED, true)
            .apply()
        if (config.oauthClientId.isNotBlank()) saveEncrypted(KEY_OAUTH_CLIENT_ID, config.oauthClientId.trim())
        if (config.oauthKeyId.isNotBlank()) saveEncrypted(KEY_OAUTH_KEY_ID, config.oauthKeyId.trim())
        if (config.accountId.isNotBlank()) saveEncrypted(KEY_ACCOUNT_ID, config.accountId.trim())
        cachedAccessToken = null
        cachedAccessTokenExpiresAtMs = 0L
    }

    fun disconnect() {
        cachedAccessToken = null
        cachedAccessTokenExpiresAtMs = 0L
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

    suspend fun checkAuthStatus(): IbkrAuthStatus = withContext(Dispatchers.IO) {
        val raw = executeIbkrRequest("/iserver/auth/status", method = "POST", jsonBody = "{}")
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
            val raw = executeIbkrRequest("/tickle", method = "POST", jsonBody = "{}")
            val obj = parseJsonElement(raw, "tickle") as? JsonObject
            obj?.get("session")?.jsonPrimitive?.contentOrNull?.isNotBlank() == true ||
                obj?.get("iserver")?.jsonObject?.get("authStatus")?.jsonObject?.get("authenticated")?.jsonPrimitive?.booleanOrNull == true
        }.getOrDefault(false)
    }

    suspend fun fetchAccountsAndPositions(): List<BrokerAccountSnapshot> = withContext(Dispatchers.IO) {
        val rawAccounts = executeIbkrRequest("/portfolio/accounts", method = "GET")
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

            val summaryRaw = runCatching {
                executeIbkrRequest("/portfolio/${BrokerParsingUtils.urlEncode(safeAcct)}/summary", method = "GET")
            }.getOrNull()
            val summaryObj = summaryRaw?.let { runCatching { parseJsonElement(it, "summary") as? JsonObject }.getOrNull() }

            fun summaryMinor(vararg keys: String): Long {
                for (k in keys) {
                    val amt = summaryObj?.get(k)?.jsonObject?.get("amount")?.jsonPrimitive?.contentOrNull
                    val parsed = BrokerParsingUtils.parseMinorUnits(amt, currency)
                    if (parsed != null) return parsed
                }
                return 0L
            }

            val netLiq = summaryMinor("netliquidation", "netliquidationvalue")
            val cashBal = summaryMinor("totalcashvalue", "settledcash")
            val buyingPower = summaryMinor("buyingpower", "availablefunds").takeIf { it > 0L } ?: cashBal
            val maintReq = summaryMinor("maintmarginreq", "fullmaintmarginreq")
            val excessLiq = summaryMinor("excessliquidity", "availablefunds")

            val posRaw = runCatching {
                executeIbkrRequest("/portfolio/${BrokerParsingUtils.urlEncode(safeAcct)}/positions/0", method = "GET")
            }.getOrNull()
            val positions = parseIbkrPositions(posRaw, currency)

            if (out.isEmpty()) {
                runCatching { saveEncrypted(KEY_ACCOUNT_ID, safeAcct) }
            }

            out += BrokerAccountSnapshot(
                provider = BrokerProviderId.IBKR_LIVE,
                accountId = safeAcct,
                accountHash = safeAcct,
                accountName = acctName,
                currency = currency,
                netLiquidationMinor = netLiq,
                cashBalanceMinor = cashBal,
                buyingPowerMinor = buyingPower,
                maintenanceRequirementMinor = maintReq,
                excessLiquidityMinor = excessLiq,
                positions = positions,
                fetchedAtUtc = fetchedAt,
            )
        }
        out
    }

    suspend fun fetchLiveOrders(): List<BrokerWorkingOrderItem> = withContext(Dispatchers.IO) {
        val raw = executeIbkrRequest("/iserver/account/orders", method = "GET")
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
            )
        }
        out
    }

    suspend fun resolveConid(symbol: String): Long = withContext(Dispatchers.IO) {
        val clean = symbol.trim().uppercase(Locale.US)
        if (clean.isEmpty()) throw BrokerApiException("INVALID_SYMBOL", "Symbol must not be blank")
        val raw = executeIbkrRequest(
            "/iserver/secdef/search?symbol=${BrokerParsingUtils.urlEncode(clean)}",
            method = "GET",
        )
        val arr = parseJsonElement(raw, "secdef_search") as? JsonArray
            ?: throw BrokerApiException("CONID_NOT_FOUND", "Unable to resolve IBKR contract for $clean")
        val preferred = arr.mapNotNull { it as? JsonObject }.firstOrNull { obj ->
            val sym = obj["symbol"]?.jsonPrimitive?.contentOrNull?.uppercase(Locale.US)
            val sections = obj["sections"] as? JsonArray
            val hasStock = sections?.any { sec ->
                (sec as? JsonObject)?.get("secType")?.jsonPrimitive?.contentOrNull.equals("STK", ignoreCase = true)
            } == true
            sym == clean && hasStock
        } ?: arr.mapNotNull { it as? JsonObject }.firstOrNull { obj ->
            obj["conid"]?.jsonPrimitive?.contentOrNull?.toLongOrNull() != null
        }
        preferred?.get("conid")?.jsonPrimitive?.contentOrNull?.toLongOrNull()
            ?: throw BrokerApiException("CONID_NOT_FOUND", "IBKR contract ID not found for $clean")
    }

    suspend fun previewOrderWhatIf(
        accountId: String,
        draft: BrokerOrderDraft,
    ): BrokerOrderPreviewResult = withContext(Dispatchers.IO) {
        val safeAcct = BrokerParsingUtils.assertSafePathSegment(accountId, "accountId")
        val cleanSym = draft.symbol.trim().uppercase(Locale.US)
        val conid = resolveConid(cleanSym)
        val orderPayload = buildIbkrOrdersBody(safeAcct, conid, draft)
        val raw = executeIbkrRequest(
            "/iserver/account/${BrokerParsingUtils.urlEncode(safeAcct)}/orders/whatif",
            method = "POST",
            jsonBody = orderPayload,
        )
        val obj = parseJsonElement(raw, "whatif") as? JsonObject
            ?: throw BrokerApiException("PREVIEW_FAILED", "Empty what-if preview response")
        val amountObj = obj["amount"] as? JsonObject
        val totalVal = amountObj?.get("total")?.jsonPrimitive?.contentOrNull
            ?.let { BrokerParsingUtils.parseBigDecimal(it)?.toDouble() }
            ?: amountObj?.get("amount")?.jsonPrimitive?.contentOrNull
                ?.let { BrokerParsingUtils.parseBigDecimal(it)?.toDouble() }
        val commStr = amountObj?.get("commission")?.jsonPrimitive?.contentOrNull
        val warnings = buildList {
            obj["warn"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let { add(it) }
            obj["error"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let { add(it) }
            if (isReadOnlyLocked()) {
                add("Read-only safety lock (Order Limit = 0) is currently ON.")
            }
        }
        val hasHardError = !obj["error"]?.jsonPrimitive?.contentOrNull.isNullOrBlank()
        BrokerOrderPreviewResult(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = safeAcct,
            symbol = cleanSym,
            side = draft.side,
            orderType = draft.orderType,
            quantityDecimal = draft.quantityDecimal.trim(),
            estimatedTotalUsd = totalVal,
            commissionEstimate = commStr,
            warnings = warnings,
            canSubmit = !hasHardError && !isReadOnlyLocked(),
        )
    }

    suspend fun placeOrder(
        accountId: String,
        draft: BrokerOrderDraft,
    ): BrokerOrderReceipt {
        assertTradingUnlocked()
        return withContext(Dispatchers.IO) {
            val safeAcct = BrokerParsingUtils.assertSafePathSegment(accountId, "accountId")
            val cleanSym = draft.symbol.trim().uppercase(Locale.US)
            val conid = resolveConid(cleanSym)
            val orderPayload = buildIbkrOrdersBody(safeAcct, conid, draft)
            val raw = executeIbkrRequest(
                "/iserver/account/${BrokerParsingUtils.urlEncode(safeAcct)}/orders",
                method = "POST",
                jsonBody = orderPayload,
            )
            parseIbkrOrderSubmissionReceipt(raw, safeAcct, draft)
        }
    }

    suspend fun confirmOrderReply(
        replyId: String,
        accountId: String = loadConfig().accountId,
        draft: BrokerOrderDraft? = null,
    ): BrokerOrderReceipt {
        assertTradingUnlocked()
        return withContext(Dispatchers.IO) {
            val safeReply = BrokerParsingUtils.assertSafePathSegment(replyId, "replyId")
            val raw = executeIbkrRequest(
                "/iserver/reply/${BrokerParsingUtils.urlEncode(safeReply)}",
                method = "POST",
                jsonBody = """{"confirmed":true}""",
            )
            parseIbkrOrderSubmissionReceipt(
                raw = raw,
                accountId = accountId,
                draft = draft ?: BrokerOrderDraft(provider = BrokerProviderId.IBKR_LIVE, accountId = accountId),
            )
        }
    }

    suspend fun cancelOrder(accountId: String, orderId: String) {
        assertTradingUnlocked()
        withContext(Dispatchers.IO) {
            val safeAcct = BrokerParsingUtils.assertSafePathSegment(accountId, "accountId")
            val safeOrderId = BrokerParsingUtils.assertSafePathSegment(orderId, "orderId")
            executeIbkrRequest(
                "/iserver/account/${BrokerParsingUtils.urlEncode(safeAcct)}/order/${BrokerParsingUtils.urlEncode(safeOrderId)}",
                method = "DELETE",
            )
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

    private fun buildIbkrOrdersBody(accountId: String, conid: Long, draft: BrokerOrderDraft): String {
        val qty = BrokerParsingUtils.parseBigDecimal(draft.quantityDecimal)
        if (qty == null || qty.signum() <= 0) {
            throw BrokerApiException("INVALID_ORDER", "Order quantity must be positive")
        }
        val ibkrOrderType = when (draft.orderType) {
            BrokerOrderType.MARKET -> "MKT"
            BrokerOrderType.LIMIT -> "LMT"
            BrokerOrderType.STOP -> "STP"
            BrokerOrderType.STOP_LIMIT -> "STP_LIMIT"
        }
        val limitBd = draft.limitPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }?.let {
            BrokerParsingUtils.parseBigDecimal(it)
                ?: throw BrokerApiException("INVALID_ORDER", "Limit price is invalid")
        }
        val stopBd = draft.stopPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }?.let {
            BrokerParsingUtils.parseBigDecimal(it)
                ?: throw BrokerApiException("INVALID_ORDER", "Stop price is invalid")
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
                        if (limitBd == null || limitBd.signum() <= 0) {
                            throw BrokerApiException("INVALID_ORDER", "Limit price required")
                        }
                        put("price", limitBd.toDouble())
                    }
                    if (draft.orderType == BrokerOrderType.STOP) {
                        if (stopBd == null || stopBd.signum() <= 0) {
                            throw BrokerApiException("INVALID_ORDER", "Stop price required")
                        }
                        put("price", stopBd.toDouble())
                    }
                    if (draft.orderType == BrokerOrderType.STOP_LIMIT) {
                        if (stopBd == null || stopBd.signum() <= 0) {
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
        val root = parseJsonElement(raw, "ibkr_order")
        val firstObj = when (root) {
            is JsonArray -> root.firstOrNull() as? JsonObject
            is JsonObject -> root
            else -> null
        } ?: throw BrokerApiException("INVALID_ORDER_RESPONSE", "Unexpected IBKR order response")

        val replyId = firstObj["id"]?.jsonPrimitive?.contentOrNull
        val msgList = (firstObj["message"] as? JsonArray)
            ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            ?.filter { it.isNotBlank() }
            .orEmpty()
        val singleMsg = firstObj["message"]?.let { (it as? JsonPrimitive)?.contentOrNull }
        val replyMsg = msgList.joinToString("\n").ifBlank { singleMsg.orEmpty() }.takeIf { it.isNotBlank() }

        val orderId = firstObj["order_id"]?.jsonPrimitive?.contentOrNull
            ?: firstObj["orderId"]?.jsonPrimitive?.contentOrNull
            ?: replyId
            ?: "IBKR-PENDING"
        val status = when {
            replyId != null && firstObj["order_id"] == null && firstObj["orderId"] == null -> "CONFIRMATION_REQUIRED"
            else -> firstObj["order_status"]?.jsonPrimitive?.contentOrNull
                ?: firstObj["status"]?.jsonPrimitive?.contentOrNull
                ?: "SUBMITTED"
        }

        return BrokerOrderReceipt(
            provider = BrokerProviderId.IBKR_LIVE,
            accountId = accountId,
            orderId = orderId,
            status = status,
            symbol = draft.symbol.trim().uppercase(Locale.US),
            side = draft.side,
            orderType = draft.orderType,
            quantityDecimal = draft.quantityDecimal.trim(),
            submittedAtUtc = Instant.now().toString(),
            replyId = if (status == "CONFIRMATION_REQUIRED") replyId else null,
            replyMessage = replyMsg,
        )
    }

    private fun parseIbkrPositions(raw: String?, fallbackCurrency: String): List<BrokerPositionItem> {
        if (raw.isNullOrBlank()) return emptyList()
        val arr = runCatching { parseJsonElement(raw, "positions") as? JsonArray }.getOrNull() ?: return emptyList()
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
                val apiBase = if (normalizedRoot.endsWith("/v1/api")) normalizedRoot else "$normalizedRoot/v1/api"
                val url = "$apiBase$apiPath"
                val gwClient = buildGatewayHttpClient(normalizedRoot, cfg.allowSelfSignedLanCert)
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
            audienceUrl = oauthTokenUrl,
            nowEpochSec = nowMs / 1000L,
        )
        val form = FormBody.Builder()
            .add("grant_type", "client_credentials")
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
                throw BrokerApiException("IBKR_OAUTH_TOKEN_FAILED", "IBKR OAuth token exchange failed (HTTP ${resp.code})", resp.code)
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

    @SuppressLint("CustomX509TrustManager", "TrustAllX509TrustManager")
    private fun buildGatewayHttpClient(validatedGatewayUrl: String, allowSelfSignedLanCert: Boolean): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectTimeout(10_000L, TimeUnit.MILLISECONDS)
            .readTimeout(20_000L, TimeUnit.MILLISECONDS)
            .writeTimeout(20_000L, TimeUnit.MILLISECONDS)
            .proxy(Proxy.NO_PROXY)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)

        if (allowSelfSignedLanCert) {
            val expectedHost = URI(validatedGatewayUrl).host?.lowercase(Locale.US).orEmpty()
            val trustManager = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
                override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
            val sslCtx = SSLContext.getInstance("TLS")
            sslCtx.init(null, arrayOf(trustManager), SecureRandom())
            builder.sslSocketFactory(sslCtx.socketFactory, trustManager)
            builder.hostnameVerifier { hostname, _ ->
                hostname.equals(expectedHost, ignoreCase = true)
            }
        }
        return builder.build()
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
        private const val KEY_CONFIGURED = "ibkr_live_configured"
        private const val KEY_OAUTH_CLIENT_ID = "enc_ibkr_oauth_client_id"
        private const val KEY_OAUTH_KEY_ID = "enc_ibkr_oauth_key_id"
        private const val KEY_OAUTH_PRIVATE_KEY_PEM = "enc_ibkr_oauth_priv_pem"
        private const val KEY_ACCOUNT_ID = "enc_ibkr_live_account_id"

        const val DEFAULT_OAUTH_API_BASE_URL = "https://api.ibkr.com/v1/api"
        const val DEFAULT_OAUTH_TOKEN_URL = "https://api.ibkr.com/oauth2/api/v1/token"
        const val DEFAULT_GATEWAY_BASE_URL = "https://localhost:5000"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        /**
         * Strict SSRF guard for IBKR Client Portal Gateway endpoints:
         * - Requires `https://` (loopback `http://` permitted ONLY when `allowLoopbackForTest == true`).
         * - Forbids embedded credentials and wildcard hosts (`0.0.0.0`, `::`).
         * - Strictly allows ONLY `localhost`/`127.0.0.1`/`::1`, RFC1918 private LAN (`10.x`, `172.16-31.x`,
         *   `192.168.x`), Tailscale CGNAT (`100.64-127.x` / `fd7a:115c:a1e0::/48`), `.local`, or `.ts.net`.
         */
        fun validateGatewayBaseUrl(rawUrl: String, allowLoopbackForTest: Boolean = false): String {
            val trimmed = rawUrl.trim().trimEnd('/')
            val uri = try {
                URI(trimmed)
            } catch (_: Exception) {
                throw BrokerApiException("SSRF_BLOCKED", "Malformed IBKR Gateway URL")
            }
            val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
            val host = uri.host?.lowercase(Locale.US)?.trim('[', ']').orEmpty()
            if (host.isEmpty() || host == "0.0.0.0" || host == "::") {
                throw BrokerApiException("SSRF_BLOCKED", "Invalid IBKR Gateway host")
            }
            if (!uri.userInfo.isNullOrEmpty()) {
                throw BrokerApiException("SSRF_BLOCKED", "URL-embedded credentials are forbidden")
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
            val isAllowedHost = isLoopback ||
                NetworkPolicies.isPrivateLanHost(host) ||
                NetworkPolicies.isTailscaleCgnatOrUla(host) ||
                host.endsWith(".local") ||
                host.endsWith(".ts.net")
            if (!isAllowedHost) {
                throw BrokerApiException(
                    "SSRF_BLOCKED",
                    "Host '$host' is not an allowed local/LAN/Tailscale IBKR Gateway host",
                )
            }
            return trimmed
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

        /**
         * Pure standards-compliant RS256 `private_key_jwt` assertion builder using `java.security.Signature`.
         */
        fun buildRs256ClientAssertion(
            clientId: String,
            keyId: String,
            privateKeyPem: String,
            audienceUrl: String = DEFAULT_OAUTH_TOKEN_URL,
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
