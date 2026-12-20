package io.github.suirinx.gildstep.broker

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import io.github.suirinx.gildstep.BuildConfig
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/**
 * Native Android Charles Schwab OAuth 2.0 + Trader & Market Data API client.
 *
 * Security invariants:
 * - Every credential (`clientId`, `clientSecret`, `accessToken`, `refreshToken`, `accountHash`,
 *   `expiresAtEpochMs`, `redirectUri`, `accountLabel`) is AES-256-GCM encrypted via [SecretCipher]
 *   inside `"gildstep_schwab_secrets"` — zero plaintext secrets on disk.
 * - Fails closed (`BrokerApiException("KEYSTORE_LOCKED", ...)`) whenever [isKeystoreLocked] is true.
 * - Order submission (`placeOrder`, `replaceOrder`, `cancelOrder`) is hard-blocked by default
 *   (`Order Limit = 0`) via [BrokerReadOnlyLockedException] BEFORE any network I/O.
 * - Every outbound request is validated against [NetworkPolicyId.BROKER_API_POLICY] and restricted
 *   to `api.schwabapi.com` (or loopback solely when `policyOptions.allowLoopbackForTest` is true),
 *   with zero 3xx redirect following.
 */
class AndroidSchwabClient(
    context: Context,
    private val secretCipher: SecretCipher,
    private val isKeystoreLocked: () -> Boolean = { false },
    private val isReadOnlyLocked: () -> Boolean = { true },
    baseUrl: String = DEFAULT_BASE_URL,
    private val policyOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val okHttpClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.BROKER_API_POLICY),
    private val readableScopesProvider: () -> SchwabReadableScopes = { BrokerReadableScopesConfig.allReadable().schwab },
) {
    private val prefs: SharedPreferences =
        (context.applicationContext ?: context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = false
    }
    private val normalizedBaseUrl: String = baseUrl.trim().trimEnd('/')
    private val cachedAccountNumberToHash = ConcurrentHashMap<String, String>()
    // P1 #3: Monotonic synchronized credential epoch so delayed OAuth/refresh responses after disconnect() NEVER resurrect session!
    private val credentialEpoch = AtomicLong(1L)
    // P1-15: Single-flight OAuth refresh mutex + monotonic refresh generation so concurrent callers share ONE refresh request.
    private val tokenRefreshMutex = Mutex()
    private val tokenRefreshGeneration = AtomicLong(0L)
    private val tokenLock = Any()

    fun saveClientCredentials(
        clientId: String,
        clientSecret: String,
        redirectUri: String = DEFAULT_REDIRECT_URI,
    ) {
        assertKeystoreUnlocked()
        val cleanId = clientId.trim()
        val cleanSecret = clientSecret.trim()
        val cleanRedirect = redirectUri.trim()
        if (cleanId.isEmpty() || cleanSecret.isEmpty()) {
            throw BrokerApiException(
                errorCode = "INVALID_CREDENTIALS",
                message = "Schwab clientId and clientSecret must not be blank",
            )
        }
        validateRedirectUri(cleanRedirect)
        synchronized(tokenLock) {
            credentialEpoch.incrementAndGet()
            tokenRefreshGeneration.incrementAndGet()
            cachedAccountNumberToHash.clear()
            prefs.edit { clear() }
            saveEncrypted(KEY_CLIENT_ID, cleanId)
            saveEncrypted(KEY_CLIENT_SECRET, cleanSecret)
            saveEncrypted(KEY_REDIRECT_URI, cleanRedirect)
        }
    }

    fun buildAuthorizeUrl(state: String): String {
        assertKeystoreUnlocked()
        val cleanState = state.trim()
        if (cleanState.isEmpty()) {
            throw BrokerApiException(
                errorCode = "INVALID_STATE",
                message = "OAuth state parameter must not be blank",
            )
        }
        val clientId = loadDecrypted(KEY_CLIENT_ID)
            ?: throw BrokerApiException(
                errorCode = "NOT_CONFIGURED",
                message = "Schwab client credentials must be saved before starting OAuth",
            )
        val redirectUri = loadDecrypted(KEY_REDIRECT_URI) ?: DEFAULT_REDIRECT_URI
        // P1-6: persist timed single-use OAuth state for strict CSRF verification on callback
        saveEncrypted(KEY_PENDING_OAUTH_STATE, cleanState)
        saveEncrypted(KEY_PENDING_OAUTH_STATE_AT_MS, System.currentTimeMillis().toString())
        val url = buildString {
            append(normalizedBaseUrl)
            append("/v1/oauth/authorize?response_type=code")
            append("&client_id=").append(BrokerParsingUtils.urlEncode(clientId))
            append("&redirect_uri=").append(BrokerParsingUtils.urlEncode(redirectUri))
            append("&state=").append(BrokerParsingUtils.urlEncode(cleanState))
        }
        assertSchwabUrl(url)
        return url
    }

    /**
     * Extracts and decodes the OAuth authorization `code` from a Schwab callback URI.
     * Strictly accepts `gildstep://schwab/callback` or loopback (`127.0.0.1`/`localhost`) callbacks.
     * When [requireStateMatch] is true, validates that the callback `state` parameter matches
     * the non-expired single-use state persisted by [buildAuthorizeUrl], then consumes it (P1-6).
     */
    fun extractAuthCodeFromCallback(
        callbackUri: String,
        requireStateMatch: Boolean = false,
    ): String? {
        val trimmed = callbackUri.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_CALLBACK_URI_LENGTH) return null
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            return null
        }

        val scheme = uri.scheme?.lowercase(Locale.US) ?: return null
        val host = uri.host?.lowercase(Locale.US)?.trim('[', ']').orEmpty()
        val path = uri.path?.trimEnd('/').orEmpty()
        val isAllowedCallbackTarget = when (scheme) {
            CALLBACK_SCHEME -> host == "schwab" && path == "/callback"
            "https", "http" -> NetworkPolicies.isLoopback(host)
            else -> false
        }
        if (!isAllowedCallbackTarget) return null

        val rawQuery = uri.rawQuery ?: return null
        var extractedCode: String? = null
        var extractedState: String? = null
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val rawKey = if (idx >= 0) pair.substring(0, idx) else pair
            val rawVal = if (idx >= 0) pair.substring(idx + 1) else ""
            val key = runCatching { BrokerParsingUtils.urlDecodeQueryComponent(rawKey) }.getOrNull()
                ?: continue
            if (key == "error" && rawVal.isNotBlank()) {
                return null
            }
            if (key == "code") {
                extractedCode = runCatching { BrokerParsingUtils.urlDecodeQueryComponent(rawVal) }.getOrNull()
            } else if (key == "state") {
                extractedState = runCatching { BrokerParsingUtils.urlDecodeQueryComponent(rawVal) }.getOrNull()
            }
        }

        if (requireStateMatch) {
            val expectedState = runCatching { loadDecrypted(KEY_PENDING_OAUTH_STATE) }.getOrNull()
            val issuedAtMs = runCatching { loadDecrypted(KEY_PENDING_OAUTH_STATE_AT_MS)?.toLongOrNull() }.getOrNull() ?: 0L
            val expired = (System.currentTimeMillis() - issuedAtMs) > OAUTH_STATE_TTL_MS
            if (expectedState.isNullOrBlank() || expired || extractedState.isNullOrBlank() || extractedState != expectedState) {
                throw BrokerApiException(
                    errorCode = "OAUTH_STATE_MISMATCH",
                    message = "Schwab OAuth state verification failed or expired; restart authorization.",
                )
            }
        }

        val cleaned = extractedCode?.trim() ?: return null
        if (cleaned.isEmpty() || cleaned.length > MAX_AUTH_CODE_LENGTH) return null
        if (cleaned.any { it.code < 0x20 || it.code == 0x7F }) return null
        if (requireStateMatch) {
            clearPendingOAuthState()
        }
        return cleaned
    }

    fun clearPendingOAuthState() {
        prefs.edit {
            remove(KEY_PENDING_OAUTH_STATE)
            remove(KEY_PENDING_OAUTH_STATE_AT_MS)
        }
    }

    suspend fun exchangeAuthorizationCode(
        authCode: String,
        redirectUri: String = DEFAULT_REDIRECT_URI,
    ): BrokerConnectionStatus = withContext(Dispatchers.IO) {
        assertKeystoreUnlocked()
        val cleanCode = authCode.trim()
        if (cleanCode.isEmpty()) {
            throw BrokerApiException(
                errorCode = "INVALID_AUTH_CODE",
                message = "Authorization code must not be blank",
            )
        }
        val clientId = loadDecrypted(KEY_CLIENT_ID)
        val clientSecret = loadDecrypted(KEY_CLIENT_SECRET)
        if (clientId.isNullOrBlank() || clientSecret.isNullOrBlank()) {
            throw BrokerApiException(
                errorCode = "NOT_CONFIGURED",
                message = "Schwab clientId and clientSecret must be configured first",
            )
        }
        val effectiveRedirectUri = if (redirectUri != DEFAULT_REDIRECT_URI) {
            redirectUri.trim()
        } else {
            loadDecrypted(KEY_REDIRECT_URI) ?: DEFAULT_REDIRECT_URI
        }
        validateRedirectUri(effectiveRedirectUri)

        val tokenUrl = "$normalizedBaseUrl/v1/oauth/token"
        assertSchwabUrl(tokenUrl)

        val form = FormBody.Builder()
            .add("grant_type", "authorization_code")
            .add("code", cleanCode)
            .add("redirect_uri", effectiveRedirectUri)
            .build()

        val exchangeEpoch = synchronized(tokenLock) { credentialEpoch.incrementAndGet() }
        val respObj = executeTokenRequest(tokenUrl, clientId, clientSecret, form)
        persistTokenPayload(respObj, expectedEpoch = exchangeEpoch)
        getConnectionStatus()
    }

    suspend fun refreshAccessTokenIfNeeded(force: Boolean = false): String =
        refreshAccessTokenIfNeededInternal(force = force, observedRefreshGeneration = null)

    private suspend fun refreshAccessTokenIfNeededInternal(
        force: Boolean,
        observedRefreshGeneration: Long?,
    ): String = withContext(Dispatchers.IO) {
        assertKeystoreUnlocked()
        var initialEpoch = 0L
        var priorRefreshGen = 0L
        if (!force) {
            var fastAccess: String? = null
            var fastExpMs: Long? = null
            synchronized(tokenLock) {
                initialEpoch = credentialEpoch.get()
                priorRefreshGen = tokenRefreshGeneration.get()
                fastAccess = loadDecrypted(KEY_ACCESS_TOKEN)
                fastExpMs = loadDecrypted(KEY_EXPIRES_AT_MS)?.toLongOrNull()
            }
            val fastNow = System.currentTimeMillis()
            if (!fastAccess.isNullOrBlank() &&
                fastExpMs != null &&
                fastExpMs > fastNow + TOKEN_EXPIRY_BUFFER_MS
            ) {
                return@withContext fastAccess
            }
        } else {
            synchronized(tokenLock) {
                initialEpoch = credentialEpoch.get()
                priorRefreshGen = observedRefreshGeneration ?: tokenRefreshGeneration.get()
            }
        }

        // Single-flight lock held across the token refresh HTTP round-trip and persistence so
        // concurrent callers never trigger overlapping refresh_token grants or clobber rotated tokens.
        tokenRefreshMutex.withLock {
            assertKeystoreUnlocked()
            var epoch = 0L
            var currentRefreshGen = 0L
            var accessStr: String? = null
            var expMs: Long? = null
            var cid: String? = null
            var csec: String? = null
            var rtok: String? = null
            synchronized(tokenLock) {
                epoch = credentialEpoch.get()
                currentRefreshGen = tokenRefreshGeneration.get()
                accessStr = loadDecrypted(KEY_ACCESS_TOKEN)
                expMs = loadDecrypted(KEY_EXPIRES_AT_MS)?.toLongOrNull()
                cid = loadDecrypted(KEY_CLIENT_ID)
                csec = loadDecrypted(KEY_CLIENT_SECRET)
                rtok = loadDecrypted(KEY_REFRESH_TOKEN)
            }
            if (epoch != initialEpoch) {
                throw BrokerApiException(
                    errorCode = "SESSION_DISCONNECTED",
                    message = "Schwab credentials changed or disconnected while awaiting token refresh",
                )
            }
            val nowMs = System.currentTimeMillis()
            val tokenStillValid = !accessStr.isNullOrBlank() &&
                expMs != null &&
                expMs > nowMs + TOKEN_EXPIRY_BUFFER_MS

            // Reuse freshly rotated access token if another single-flight caller already refreshed it!
            if (tokenStillValid && (!force || currentRefreshGen != priorRefreshGen)) {
                return@withLock accessStr
            }

            val clientId = cid
            val clientSecret = csec
            val refreshToken = rtok
            if (clientId.isNullOrBlank() || clientSecret.isNullOrBlank() || refreshToken.isNullOrBlank()) {
                throw BrokerApiException(
                    errorCode = "AUTH_REQUIRED",
                    message = "Schwab OAuth session is missing or expired; sign in again",
                )
            }

            val tokenUrl = "$normalizedBaseUrl/v1/oauth/token"
            assertSchwabUrl(tokenUrl)

            val form = FormBody.Builder()
                .add("grant_type", "refresh_token")
                .add("refresh_token", refreshToken)
                .build()

            val respObj = executeTokenRequest(tokenUrl, clientId, clientSecret, form)
            persistTokenPayload(respObj, expectedEpoch = epoch)
        }
    }

    fun getConnectionStatus(): BrokerConnectionStatus {
        if (isKeystoreLocked()) {
            return BrokerConnectionStatus(
                provider = BrokerProviderId.SCHWAB,
                connected = false,
                accountLabel = null,
                tokenExpiresAtEpochMs = null,
                lastError = "KEYSTORE_LOCKED",
            )
        }
        return try {
            val accessToken = loadDecrypted(KEY_ACCESS_TOKEN)
            val refreshToken = loadDecrypted(KEY_REFRESH_TOKEN)
            val expiresAt = loadDecrypted(KEY_EXPIRES_AT_MS)?.toLongOrNull()
            val savedLabel = loadDecrypted(KEY_ACCOUNT_LABEL)
            val savedHash = loadDecrypted(KEY_ACCOUNT_HASH)
            val label = savedLabel ?: savedHash?.let {
                if (it.length > 4) "Schwab ***${it.takeLast(4)}" else "Schwab $it"
            }
            val connected = !accessToken.isNullOrBlank() || !refreshToken.isNullOrBlank()
            BrokerConnectionStatus(
                provider = BrokerProviderId.SCHWAB,
                connected = connected,
                accountLabel = label,
                tokenExpiresAtEpochMs = expiresAt,
                lastError = null,
            )
        } catch (e: BrokerApiException) {
            BrokerConnectionStatus(
                provider = BrokerProviderId.SCHWAB,
                connected = false,
                accountLabel = null,
                tokenExpiresAtEpochMs = null,
                lastError = e.errorCode,
            )
        }
    }

    fun disconnect() {
        synchronized(tokenLock) {
            credentialEpoch.incrementAndGet()
            tokenRefreshGeneration.incrementAndGet()
            cachedAccountNumberToHash.clear()
            prefs.edit { clear() }
        }
    }

    fun isReadyForQuotes(): Boolean {
        if (isKeystoreLocked()) return false
        return try {
            val access = loadDecrypted(KEY_ACCESS_TOKEN)
            if (!access.isNullOrBlank()) return true
            val refresh = loadDecrypted(KEY_REFRESH_TOKEN)
            val clientId = loadDecrypted(KEY_CLIENT_ID)
            val clientSecret = loadDecrypted(KEY_CLIENT_SECRET)
            !refresh.isNullOrBlank() && !clientId.isNullOrBlank() && !clientSecret.isNullOrBlank()
        } catch (_: BrokerApiException) {
            false
        }
    }

    /**
     * Pure deterministic Schwab Trader API v1 equity order JSON builder.
     * Supports `MARKET`, `LIMIT`, `STOP`, and `STOP_LIMIT` with `DAY` / `GTC` duration.
     */
    fun buildSchwabEquityOrderJson(draft: BrokerOrderDraft): String {
        val cleanSym = draft.symbol.trim().uppercase(Locale.US)
        if (cleanSym.isEmpty() || !cleanSym.all { it.isLetterOrDigit() || it == '.' || it == '-' }) {
            throw BrokerApiException("INVALID_ORDER", "Order symbol is invalid")
        }
        val qty = BrokerParsingUtils.parseStrictOrderDecimal(draft.quantityDecimal)
            ?: throw BrokerApiException("INVALID_ORDER", "Order quantity must be a strict positive decimal (max 4dp)")
        val limitBd = draft.limitPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }?.let {
            BrokerParsingUtils.parseStrictOrderDecimal(it)
                ?: throw BrokerApiException("INVALID_ORDER", "Limit price must be a strict positive decimal (max 4dp)")
        }
        val stopBd = draft.stopPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }?.let {
            BrokerParsingUtils.parseStrictOrderDecimal(it)
                ?: throw BrokerApiException("INVALID_ORDER", "Stop price must be a strict positive decimal (max 4dp)")
        }

        when (draft.orderType) {
            BrokerOrderType.LIMIT -> {
                if (limitBd == null || limitBd.signum() <= 0) {
                    throw BrokerApiException("INVALID_ORDER", "Limit order requires a positive limit price")
                }
            }
            BrokerOrderType.STOP -> {
                if (stopBd == null || stopBd.signum() <= 0) {
                    throw BrokerApiException("INVALID_ORDER", "Stop order requires a positive stop price")
                }
            }
            BrokerOrderType.STOP_LIMIT -> {
                if (limitBd == null || limitBd.signum() <= 0 || stopBd == null || stopBd.signum() <= 0) {
                    throw BrokerApiException("INVALID_ORDER", "Stop-limit order requires positive stop and limit prices")
                }
            }
            BrokerOrderType.MARKET -> Unit
        }

        val schwabDuration = when (draft.tif) {
            BrokerOrderTif.DAY -> "DAY"
            BrokerOrderTif.GTC -> "GOOD_TILL_CANCEL"
        }
        val payload = buildJsonObject {
            put("orderType", draft.orderType.name)
            put("session", "NORMAL")
            put("duration", schwabDuration)
            put("orderStrategyType", "SINGLE")
            if (draft.orderType == BrokerOrderType.LIMIT || draft.orderType == BrokerOrderType.STOP_LIMIT) {
                put("price", limitBd!!.stripTrailingZeros().toPlainString())
            }
            if (draft.orderType == BrokerOrderType.STOP || draft.orderType == BrokerOrderType.STOP_LIMIT) {
                put("stopPrice", stopBd!!.stripTrailingZeros().toPlainString())
            }
            putJsonArray("orderLegCollection") {
                addJsonObject {
                    put("instruction", draft.side.name)
                    put("quantity", qty.stripTrailingZeros().toPlainString().toDouble())
                    putJsonObject("instrument") {
                        put("symbol", cleanSym)
                        put("assetType", "EQUITY")
                    }
                }
            }
        }
        return json.encodeToString(JsonObject.serializer(), payload)
    }

    /**
     * Validates a Schwab equity [draft] and estimates notional value using the explicit limit/stop
     * price or a live Schwab quote lookup. Never submits an order.
     */
    suspend fun previewOrder(accountHash: String, draft: BrokerOrderDraft): BrokerOrderPreviewResult {
        val warnings = mutableListOf<String>()
        val cleanHash = accountHash.trim()
        val cleanSym = draft.symbol.trim().uppercase(Locale.US)
        val cleanQty = draft.quantityDecimal.trim()
        val expiresAt = System.currentTimeMillis() + PREVIEW_TTL_MS
        if (cleanHash.isEmpty()) {
            warnings += "Verified Schwab account hash is missing; refresh accounts first."
            return BrokerOrderPreviewResult(
                provider = BrokerProviderId.SCHWAB,
                accountId = "",
                symbol = cleanSym,
                side = draft.side,
                orderType = draft.orderType,
                quantityDecimal = cleanQty,
                estimatedTotalUsd = null,
                commissionEstimate = "$0.00 (Schwab Online US Equity)",
                warnings = warnings,
                canSubmit = false,
                frozenDraft = draft,
                hasBlockingError = true,
                expiresAtEpochMs = expiresAt,
            )
        }
        val validationError = runCatching { buildSchwabEquityOrderJson(draft) }.exceptionOrNull()
        if (validationError != null) {
            warnings += (validationError.message ?: "Invalid order parameters")
            return BrokerOrderPreviewResult(
                provider = BrokerProviderId.SCHWAB,
                accountId = cleanHash,
                symbol = cleanSym,
                side = draft.side,
                orderType = draft.orderType,
                quantityDecimal = cleanQty,
                estimatedTotalUsd = null,
                commissionEstimate = "$0.00 (Schwab Online US Equity)",
                warnings = warnings,
                canSubmit = false,
                frozenDraft = draft,
                hasBlockingError = true,
                expiresAtEpochMs = expiresAt,
            )
        }

        val canonicalQty = BrokerParsingUtils.parseStrictOrderDecimal(cleanQty)!!
        val canonicalLimit = draft.limitPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }
            ?.let { BrokerParsingUtils.parseStrictOrderDecimal(it)?.stripTrailingZeros()?.toPlainString() }
        val canonicalStop = draft.stopPriceDecimal?.trim()?.takeIf { it.isNotEmpty() }
            ?.let { BrokerParsingUtils.parseStrictOrderDecimal(it)?.stripTrailingZeros()?.toPlainString() }
        val canonicalDraft = draft.copy(
            provider = BrokerProviderId.SCHWAB,
            accountId = cleanHash,
            symbol = cleanSym,
            quantityDecimal = canonicalQty.stripTrailingZeros().toPlainString(),
            limitPriceDecimal = canonicalLimit,
            stopPriceDecimal = canonicalStop,
        )

        val qtyDouble = canonicalQty.toDouble()
        val refPrice: Double? = when (draft.orderType) {
            BrokerOrderType.LIMIT, BrokerOrderType.STOP_LIMIT ->
                canonicalLimit?.toDoubleOrNull()
            BrokerOrderType.STOP ->
                canonicalStop?.toDoubleOrNull()
            BrokerOrderType.MARKET -> {
                val live = runCatching { fetchExtendedQuotes(listOf(cleanSym))[cleanSym] }.getOrNull()
                val livePrice = live?.lastPriceScaled?.takeIf { it > 0L }?.let { it.toDouble() / MoneyMath.PRICE_SCALE.toDouble() }
                if (livePrice == null) {
                    warnings += "Market order execution price will be determined at fill time."
                }
                livePrice
            }
        }
        if (draft.orderType == BrokerOrderType.MARKET) {
            warnings += "Market orders execute at prevailing market price and may experience slippage."
        }
        if (isReadOnlyLocked()) {
            warnings += "Trading is off in read-only mode."
        }

        return BrokerOrderPreviewResult(
            provider = BrokerProviderId.SCHWAB,
            accountId = cleanHash,
            symbol = cleanSym,
            side = draft.side,
            orderType = draft.orderType,
            quantityDecimal = canonicalDraft.quantityDecimal,
            estimatedTotalUsd = refPrice?.let { it * qtyDouble },
            commissionEstimate = "$0.00 (Schwab Online US Equity)",
            warnings = warnings,
            canSubmit = !isReadOnlyLocked(),
            frozenDraft = canonicalDraft,
            resolvedExchange = "US",
            resolvedCurrency = "USD",
            hasBlockingError = false,
            expiresAtEpochMs = expiresAt,
        )
    }

    suspend fun placeOrder(accountHash: String, draft: BrokerOrderDraft): BrokerOrderReceipt {
        if (isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        if (accountHash.trim().isEmpty()) {
            throw BrokerApiException("MISSING_ACCOUNT_HASH", "Verified Schwab account hash is required to place orders")
        }
        val orderJson = buildSchwabEquityOrderJson(draft)
        val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
        val verifiedOrderId = withContext(Dispatchers.IO) {
            val url = "$normalizedBaseUrl/trader/v1/accounts/${BrokerParsingUtils.urlEncode(safeHash)}/orders"
            val result = executeAuthedRequest(url = url, method = "POST", jsonBody = orderJson, isMutation = true)
            extractVerifiedOrderIdFromResponse(result, expectedAccountHash = safeHash)
        }
        return BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB,
            accountId = safeHash,
            orderId = verifiedOrderId.orEmpty(),
            status = if (verifiedOrderId != null) "SUBMITTED" else "UNVERIFIED_RECONCILE_REQUIRED",
            symbol = draft.symbol.trim().uppercase(Locale.US),
            side = draft.side,
            orderType = draft.orderType,
            quantityDecimal = draft.quantityDecimal.trim(),
            submittedAtUtc = Instant.now().toString(),
            requiresReconciliation = (verifiedOrderId == null),
        )
    }

    suspend fun replaceOrder(accountHash: String, orderId: String, draft: BrokerOrderDraft): BrokerOrderReceipt {
        if (isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        if (accountHash.trim().isEmpty()) {
            throw BrokerApiException("MISSING_ACCOUNT_HASH", "Verified Schwab account hash is required to replace orders")
        }
        val orderJson = buildSchwabEquityOrderJson(draft)
        val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
        val safeOrderId = BrokerParsingUtils.assertSafePathSegment(orderId, "orderId")
        val verifiedOrderId = withContext(Dispatchers.IO) {
            val url = "$normalizedBaseUrl/trader/v1/accounts/${BrokerParsingUtils.urlEncode(safeHash)}/orders/${BrokerParsingUtils.urlEncode(safeOrderId)}"
            val result = executeAuthedRequest(url = url, method = "PUT", jsonBody = orderJson, isMutation = true)
            extractVerifiedOrderIdFromResponse(result, expectedAccountHash = safeHash)
        }
        return BrokerOrderReceipt(
            provider = BrokerProviderId.SCHWAB,
            accountId = safeHash,
            orderId = verifiedOrderId.orEmpty(),
            status = if (verifiedOrderId != null) "REPLACED" else "UNVERIFIED_RECONCILE_REQUIRED",
            symbol = draft.symbol.trim().uppercase(Locale.US),
            side = draft.side,
            orderType = draft.orderType,
            quantityDecimal = draft.quantityDecimal.trim(),
            submittedAtUtc = Instant.now().toString(),
            requiresReconciliation = (verifiedOrderId == null),
        )
    }

    suspend fun placeOrder(accountHash: String, orderJson: String): String {
        if (isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        return withContext(Dispatchers.IO) {
            val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
            val bodyTrimmed = orderJson.trim()
            if (bodyTrimmed.isEmpty()) {
                throw BrokerApiException("INVALID_ORDER", "Order JSON payload must not be blank")
            }
            val url = "$normalizedBaseUrl/trader/v1/accounts/${BrokerParsingUtils.urlEncode(safeHash)}/orders"
            val result = executeAuthedRequest(url = url, method = "POST", jsonBody = bodyTrimmed, isMutation = true)
            extractVerifiedOrderIdFromResponse(result, expectedAccountHash = safeHash)
                ?: throw BrokerApiException("UNVERIFIED_RECONCILE_REQUIRED", "Schwab accepted order without a verifiable Location order ID; reconcile working orders")
        }
    }

    suspend fun replaceOrder(accountHash: String, orderId: String, orderJson: String): String {
        if (isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        return withContext(Dispatchers.IO) {
            val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
            val safeOrderId = BrokerParsingUtils.assertSafePathSegment(orderId, "orderId")
            val bodyTrimmed = orderJson.trim()
            if (bodyTrimmed.isEmpty()) {
                throw BrokerApiException("INVALID_ORDER", "Replacement order JSON payload must not be blank")
            }
            val url = "$normalizedBaseUrl/trader/v1/accounts/${BrokerParsingUtils.urlEncode(safeHash)}/orders/${BrokerParsingUtils.urlEncode(safeOrderId)}"
            val result = executeAuthedRequest(url = url, method = "PUT", jsonBody = bodyTrimmed, isMutation = true)
            extractVerifiedOrderIdFromResponse(result, expectedAccountHash = safeHash)
                ?: throw BrokerApiException("UNVERIFIED_RECONCILE_REQUIRED", "Schwab accepted order replacement without a verifiable Location order ID; reconcile working orders")
        }
    }

    suspend fun cancelOrder(accountHash: String, orderId: String) {
        if (isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        withContext(Dispatchers.IO) {
            val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
            val safeOrderId = BrokerParsingUtils.assertSafePathSegment(orderId, "orderId")
            val url = "$normalizedBaseUrl/trader/v1/accounts/${BrokerParsingUtils.urlEncode(safeHash)}/orders/${BrokerParsingUtils.urlEncode(safeOrderId)}"
            executeAuthedRequest(url = url, method = "DELETE", jsonBody = null, isMutation = true)
        }
    }

    suspend fun fetchAccountNumbers(): Map<String, String> = withContext(Dispatchers.IO) {
        val epoch = credentialEpoch.get()
        val url = "$normalizedBaseUrl/trader/v1/accounts/accountNumbers"
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "accountNumbers")
        val arr = root as? JsonArray ?: throw BrokerApiException("INVALID_ACCOUNT_ID", "Invalid account list")
        val mapped = linkedMapOf<String, String>()
        for (el in arr) {
            val obj = el as? JsonObject ?: continue
            val acctNum = obj.stringOrNull("accountNumber") ?: continue
            val hash = obj.stringOrNull("hashValue") ?: continue
            if (acctNum.isBlank() || hash.isBlank() || hash == acctNum ||
                (acctNum in mapped && mapped[acctNum] != hash) || mapped.any { it.key != acctNum && it.value == hash }
            ) throw BrokerApiException("INVALID_ACCOUNT_ID", "Conflicting Schwab account details")
            mapped[acctNum] = hash
        }
        synchronized(tokenLock) {
            if (epoch != credentialEpoch.get()) throw BrokerApiException("SESSION_DISCONNECTED", "Account list expired")
            cachedAccountNumberToHash.clear()
            cachedAccountNumberToHash.putAll(mapped)
            mapped.entries.firstOrNull()?.let { (acctNum, hash) ->
                saveEncrypted(KEY_ACCOUNT_HASH, hash)
                saveEncrypted(KEY_ACCOUNT_LABEL, maskAccountLabel(acctNum))
            }
        }
        mapped
    }

    suspend fun fetchAccountsWithPositions(
        scopes: SchwabReadableScopes? = null,
    ): List<BrokerAccountSnapshot> = withContext(Dispatchers.IO) {
        val effectiveScopes = scopes ?: readableScopesProvider()
        if (!effectiveScopes.accountsAndBalances) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab accounts & balances scope is disabled by user")
        }
        val url = if (effectiveScopes.positions) {
            "$normalizedBaseUrl/trader/v1/accounts?fields=positions"
        } else {
            "$normalizedBaseUrl/trader/v1/accounts"
        }
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "accounts")
        val rawAccounts: List<JsonObject> = when (root) {
            is JsonArray -> root.mapNotNull { it as? JsonObject }
            is JsonObject -> listOf(root)
            else -> emptyList()
        }

        val fetchedAt = Instant.now().toString()
        val snapshots = mutableListOf<BrokerAccountSnapshot>()

        for (wrapper in rawAccounts) {
            val secAcct = wrapper.objectOrNull("securitiesAccount") ?: wrapper
            val accountNumber = secAcct.stringOrNull("accountNumber") ?: "SCHWAB"
            // P0-6: strict per-account hashValue mapping; NEVER fall back to another account's savedHash or raw accountNumber
            val hashValue = wrapper.stringOrNull("hashValue")
                ?: secAcct.stringOrNull("hashValue")
                ?: cachedAccountNumberToHash[accountNumber]
                ?: ""

            if (hashValue.isNotBlank() && hashValue != accountNumber) {
                cachedAccountNumberToHash[accountNumber] = hashValue
                if (snapshots.isEmpty()) {
                    saveEncrypted(KEY_ACCOUNT_HASH, hashValue)
                }
            }

            val accountName = secAcct.stringOrNull("nickName") ?: maskAccountLabel(accountNumber)
            saveEncrypted(KEY_ACCOUNT_LABEL, accountName)

            val balances = secAcct.objectOrNull("currentBalances")
                ?: secAcct.objectOrNull("initialBalances")
                ?: JsonObject(emptyMap())
            val currency = BrokerParsingUtils.normalizeCurrency(balances.stringOrNull("currency"), "USD")

            // P1 #18-Schwab: Preserve nullable balances honestly (NEVER default missing netLiq/cash to 0 or copy cash -> buyingPower!)
            val netLiqOpt = BrokerParsingUtils.parseMinorUnits(
                balances.numberStringOrNull("liquidationValue") ?: balances.numberStringOrNull("equity"),
                currency,
            )
            val cashOpt = BrokerParsingUtils.parseMinorUnits(
                balances.numberStringOrNull("cashBalance")
                    ?: balances.numberStringOrNull("cashAvailableForTrading")
                    ?: balances.numberStringOrNull("totalCash")
                    ?: balances.numberStringOrNull("availableFunds"),
                currency,
            )
            val buyingPowerOpt = BrokerParsingUtils.parseMinorUnits(
                balances.numberStringOrNull("buyingPower")
                    ?: balances.numberStringOrNull("buyingPowerNonMarginableTrade"),
                currency,
            )
            val maintenanceReqMinor = BrokerParsingUtils.parseMinorUnits(
                balances.numberStringOrNull("maintenanceRequirement"),
                currency,
            ) ?: 0L
            val equityMinor = BrokerParsingUtils.parseMinorUnits(
                balances.numberStringOrNull("equity"),
                currency,
            ) ?: (netLiqOpt ?: 0L)
            val excessLiqMinor = BrokerParsingUtils.parseMinorUnits(
                balances.numberStringOrNull("excessLiquidity")
                    ?: balances.numberStringOrNull("availableFunds"),
                currency,
            ) ?: (equityMinor - maintenanceReqMinor).coerceAtLeast(0L)

            val positions = if (effectiveScopes.positions) {
                parseSchwabPositions(
                    rawPositions = secAcct.arrayOrNull("positions"),
                    accountCurrency = currency,
                )
            } else {
                emptyList()
            }

            snapshots.add(
                BrokerAccountSnapshot(
                    provider = BrokerProviderId.SCHWAB,
                    accountId = accountNumber,
                    accountHash = hashValue,
                    accountName = accountName,
                    currency = currency,
                    netLiquidationMinor = netLiqOpt ?: 0L,
                    cashBalanceMinor = cashOpt ?: 0L,
                    buyingPowerMinor = buyingPowerOpt ?: 0L,
                    maintenanceRequirementMinor = maintenanceReqMinor,
                    excessLiquidityMinor = excessLiqMinor,
                    positions = positions,
                    fetchedAtUtc = fetchedAt,
                    hasNetLiquidation = netLiqOpt != null,
                    hasCashBalance = cashOpt != null,
                    hasBuyingPower = buyingPowerOpt != null,
                ),
            )
        }
        snapshots
    }

    suspend fun fetchTransactions(
        accountHash: String,
        startDateIso: String,
        endDateIso: String,
        scopes: SchwabReadableScopes = SchwabReadableScopes(),
    ): List<BrokerTransactionItem> = withContext(Dispatchers.IO) {
        if (!scopes.transactions) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab transactions scope is disabled by user")
        }
        val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
        val url = buildString {
            append(normalizedBaseUrl)
            append("/trader/v1/accounts/")
            append(BrokerParsingUtils.urlEncode(safeHash))
            append("/transactions?startDate=")
            append(BrokerParsingUtils.urlEncode(startDateIso.trim()))
            append("&endDate=")
            append(BrokerParsingUtils.urlEncode(endDateIso.trim()))
            append("&types=")
            append(DEFAULT_TRANSACTION_TYPES)
        }
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "transactions")
        val rows = root as? JsonArray ?: return@withContext emptyList()
        val items = mutableListOf<BrokerTransactionItem>()
        rows.forEachIndexed { idx, el ->
            val obj = el as? JsonObject ?: return@forEachIndexed
            parseSchwabTransaction(obj, safeHash, idx + 1)?.let { items.add(it) }
        }
        items
    }

    suspend fun fetchWorkingOrders(
        accountHash: String,
        fromEnteredTimeIso: String,
        toEnteredTimeIso: String,
        scopes: SchwabReadableScopes = SchwabReadableScopes(),
    ): List<BrokerWorkingOrderItem> = withContext(Dispatchers.IO) {
        if (!scopes.orders) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab orders scope is disabled by user")
        }
        val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
        val url = buildString {
            append(normalizedBaseUrl)
            append("/trader/v1/accounts/")
            append(BrokerParsingUtils.urlEncode(safeHash))
            append("/orders?fromEnteredTime=")
            append(BrokerParsingUtils.urlEncode(fromEnteredTimeIso.trim()))
            append("&toEnteredTime=")
            append(BrokerParsingUtils.urlEncode(toEnteredTimeIso.trim()))
        }
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "orders")
        val rows = root as? JsonArray ?: return@withContext emptyList()
        val orders = mutableListOf<BrokerWorkingOrderItem>()

        for (el in rows) {
            val row = el as? JsonObject ?: continue
            val orderId = row.numberStringOrNull("orderId") ?: continue
            val legs = row.arrayOrNull("orderLegCollection")
            val isSingleLeg = (legs?.size ?: 0) == 1
            val firstLeg = legs?.firstOrNull() as? JsonObject
            val inst = firstLeg?.objectOrNull("instrument")
            val assetType = inst?.stringOrNull("assetType")?.uppercase(Locale.US).orEmpty()
            val symbol = (inst?.stringOrNull("symbol") ?: row.stringOrNull("symbol"))
                ?.uppercase(Locale.US)
                ?: continue
            val rawInstruction = firstLeg?.stringOrNull("instruction")?.trim()?.uppercase(Locale.US).orEmpty()
            val side = when (rawInstruction) {
                "BUY" -> "BUY"
                "SELL" -> "SELL"
                else -> "UNKNOWN"
            }
            val supportedSingleLegEquity = isSingleLeg &&
                side in setOf("BUY", "SELL") &&
                assetType in setOf("EQUITY", "ETF")
            val orderType = row.stringOrNull("orderType")?.uppercase(Locale.US) ?: "UNKNOWN"
            val status = row.stringOrNull("status")?.uppercase(Locale.US) ?: "UNKNOWN"
            val quantityScaled = BrokerParsingUtils.parseQuantityScaled(
                row.numberStringOrNull("quantity") ?: firstLeg?.numberStringOrNull("quantity"),
            ) ?: 0L
            val filledScaled = BrokerParsingUtils.parseQuantityScaled(
                row.numberStringOrNull("filledQuantity"),
            ) ?: 0L
            val limitPriceScaled = BrokerParsingUtils.parsePriceScaled(row.numberStringOrNull("price"))
            val enteredTimeUtc = row.stringOrNull("enteredTime").orEmpty()

            orders.add(
                BrokerWorkingOrderItem(
                    orderId = orderId,
                    symbol = symbol,
                    side = side,
                    orderType = orderType,
                    status = status,
                    quantityScaled = quantityScaled,
                    filledQuantityScaled = filledScaled,
                    limitPriceScaled = limitPriceScaled,
                    enteredTimeUtc = enteredTimeUtc,
                    accountId = safeHash,
                    secType = if (!isSingleLeg) "MULTI_LEG" else assetType.ifBlank { "UNKNOWN" },
                    isSupportedSingleLegEquity = supportedSingleLegEquity,
                ),
            )
        }
        orders
    }

    data class SchwabOrderExecutionReport(
        val legs: List<BrokerExecutionFillItem>,
        val orderedQuantityDecimal: String? = null,
        val topLevelOrderedQuantityDecimal: String? = null,
        val legOrderedQuantityDecimal: String? = null,
        val hasOrderedQuantityConflict: Boolean = false,
        val hasInvalidLeg: Boolean = false,
        val hasDuplicateOrMissingActivityId: Boolean = false,
        val brokerReportedFilled: Boolean = true,
    ) {
        val isFullyAuthoritative: Boolean
            get() = brokerReportedFilled && legs.isNotEmpty() &&
                !hasOrderedQuantityConflict &&
                !hasInvalidLeg &&
                !hasDuplicateOrMissingActivityId &&
                legs.all { it.authoritative && it.executionId.isNotBlank() } &&
                legs.map { it.executionId.trim() }.distinct().size == legs.size
    }

    /**
     * Queries a single Schwab order (`GET /trader/v1/accounts/{hash}/orders/{orderId}`) and validates
     * EVERY execution leg across ALL activities:
     * - Requires globally unique authoritative `activityId` across the entire order (NEVER per-activity only).
     * - NEVER silently skips invalid/non-positive quantity or price legs (`hasInvalidLeg = true`).
     * - Demotes all legs to non-authoritative `schwab-agg:` whenever any leg is invalid or lacks a unique ID (P0 #8 & P1 #1).
     */
    suspend fun fetchOrderExecutionReport(
        accountHash: String,
        orderId: String,
        scopes: SchwabReadableScopes? = null,
    ): SchwabOrderExecutionReport = withContext(Dispatchers.IO) {
        val effectiveScopes = scopes ?: readableScopesProvider()
        if (!effectiveScopes.orders) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab orders scope is disabled by user")
        }
        val safeHash = BrokerParsingUtils.assertSafePathSegment(accountHash, "accountHash")
        if (!BrokerParsingUtils.isValidPositiveNumericOrderId(orderId)) {
            return@withContext SchwabOrderExecutionReport(emptyList(), brokerReportedFilled = false)
        }
        val url = "$normalizedBaseUrl/trader/v1/accounts/${BrokerParsingUtils.urlEncode(safeHash)}/orders/${orderId.trim()}"
        val res = executeAuthedRequest(url = url, method = "GET")
        val row = parseJsonElement(res.body, "order_detail") as? JsonObject
            ?: return@withContext SchwabOrderExecutionReport(emptyList(), brokerReportedFilled = false)
        val status = row.stringOrNull("status")?.trim()?.uppercase(Locale.US).orEmpty()
        val legs = row.arrayOrNull("orderLegCollection")
        val firstLeg = legs?.singleOrNull() as? JsonObject
        val topLevelQtyRaw = row.numberStringOrNull("quantity")?.trim()?.takeIf { it.isNotEmpty() }
        val legQtyRaw = firstLeg?.numberStringOrNull("quantity")?.trim()?.takeIf { it.isNotEmpty() }
        val legSumQty = BrokerParsingUtils.parseStrictOrderDecimal(legQtyRaw)
        val topLevelQty = BrokerParsingUtils.parseStrictOrderDecimal(topLevelQtyRaw)
        val hasOrderedQtyConflict = (topLevelQtyRaw != null && topLevelQty == null) ||
            (legQtyRaw != null && legSumQty == null) ||
            (topLevelQty != null && legSumQty != null && topLevelQty.compareTo(legSumQty) != 0)
        val report = SchwabOrderExecutionReport(
            legs = emptyList(),
            orderedQuantityDecimal = topLevelQtyRaw ?: legQtyRaw,
            topLevelOrderedQuantityDecimal = topLevelQtyRaw,
            legOrderedQuantityDecimal = legQtyRaw,
            hasOrderedQuantityConflict = hasOrderedQtyConflict,
            brokerReportedFilled = status == "FILLED",
        )
        if (!report.brokerReportedFilled) return@withContext report
        val sym = firstLeg?.objectOrNull("instrument")?.stringOrNull("symbol")?.trim()?.uppercase(Locale.US)
            ?.takeIf { it.isNotBlank() } ?: return@withContext report.copy(hasInvalidLeg = true)
        val side = when (firstLeg.stringOrNull("instruction")?.trim()?.uppercase(Locale.US)) {
            "BUY" -> "BUY"
            "SELL" -> "SELL"
            else -> return@withContext report.copy(hasInvalidLeg = true)
        }
        val activities = row.arrayOrNull("orderActivityCollection") ?: return@withContext report

        val rawParsedLegs = mutableListOf<BrokerExecutionFillItem>()
        val seenActivityIds = hashSetOf<String>()
        var hasInvalidLeg = false
        var hasDuplicateOrMissingActivityId = false
        val cleanOrderId = orderId.trim()
        val returnedId = row.numberStringOrNull("orderId")?.trim()
        if (returnedId != null && returnedId != cleanOrderId) hasInvalidLeg = true

        for (actEl in activities) {
            val act = actEl as? JsonObject ?: continue
            if (!act.stringOrNull("activityType").equals("EXECUTION", ignoreCase = true)) continue
            val actActivityId = act.numberStringOrNull("activityId")?.trim()?.takeIf { it.isNotEmpty() }
            val execLegs = act.arrayOrNull("executionLegs")
            if (execLegs == null || execLegs.isEmpty()) {
                hasInvalidLeg = true
                continue
            }
            val singleLegInActivity = execLegs.size == 1
            val actIdUnique = if (actActivityId != null && singleLegInActivity) {
                seenActivityIds.add(actActivityId)
            } else {
                false
            }
            if (!actIdUnique) {
                hasDuplicateOrMissingActivityId = true
            }
            execLegs.forEachIndexed { legIdx, legEl ->
                val legObj = legEl as? JsonObject
                if (legObj == null) {
                    hasInvalidLeg = true
                    return@forEachIndexed
                }
                val legQty = BrokerParsingUtils.parseStrictOrderDecimal(legObj.numberStringOrNull("quantity"))
                val legPx = BrokerParsingUtils.parseStrictOrderDecimal(legObj.numberStringOrNull("price"))
                if (legQty == null || legQty.signum() <= 0 || legPx == null || legPx.signum() <= 0) {
                    hasInvalidLeg = true
                    return@forEachIndexed
                }
                val timestamp = legObj.stringOrNull("time")
                val legDate = runCatching {
                    Instant.parse(timestamp).atZone(BrokerParsingUtils.US_EASTERN_ZONE).toLocalDate().toString()
                }.getOrNull() ?: BrokerParsingUtils.normalizeBrokerDate(timestamp)
                if (legDate == null) {
                    hasInvalidLeg = true
                    return@forEachIndexed
                }
                val legId = legObj.numberStringOrNull("legId")?.trim()?.takeIf { it.isNotEmpty() } ?: "${legIdx + 1}"
                val execId = if (actIdUnique && actActivityId != null) {
                    actActivityId
                } else {
                    "schwab-agg:$cleanOrderId-$legId"
                }
                rawParsedLegs += BrokerExecutionFillItem(
                    executionId = execId,
                    orderId = cleanOrderId,
                    accountId = safeHash,
                    symbol = sym,
                    side = side,
                    filledQuantityDecimal = legQty.stripTrailingZeros().toPlainString(),
                    avgFillPriceDecimal = legPx.stripTrailingZeros().toPlainString(),
                    fillDateIso = legDate,
                    authoritative = actIdUnique,
                )
            }
        }

        // Order-wide integrity: if ANY activity had duplicate/missing ID or ANY leg was invalid,
        // demote ALL constituent legs so the order requires reconciliation and NEVER auto-books!
        val reportedQty = topLevelQty ?: legSumQty
        if (reportedQty != null && rawParsedLegs.sumOf { it.filledQuantityDecimal.toBigDecimal() }.compareTo(reportedQty) != 0) {
            hasInvalidLeg = true
        }
        val finalLegs = if (hasInvalidLeg || hasDuplicateOrMissingActivityId || hasOrderedQtyConflict) {
            rawParsedLegs.mapIndexed { idx, leg ->
                leg.copy(
                    executionId = "schwab-agg:$cleanOrderId-${idx + 1}",
                    authoritative = false,
                )
            }
        } else {
            rawParsedLegs
        }
        report.copy(
            legs = finalLegs,
            hasInvalidLeg = hasInvalidLeg,
            hasDuplicateOrMissingActivityId = hasDuplicateOrMissingActivityId,
        )
    }

    suspend fun fetchOrderExecutionLegs(
        accountHash: String,
        orderId: String,
        scopes: SchwabReadableScopes? = null,
    ): List<BrokerExecutionFillItem> = fetchOrderExecutionReport(accountHash, orderId, scopes).legs

    suspend fun fetchOrderExecutionFill(
        accountHash: String,
        orderId: String,
        scopes: SchwabReadableScopes? = null,
    ): BrokerExecutionFillItem? = withContext(Dispatchers.IO) {
        val legs = fetchOrderExecutionLegs(accountHash, orderId, scopes)
        if (legs.isEmpty()) return@withContext null
        var totalQty = java.math.BigDecimal.ZERO
        var weightedSum = java.math.BigDecimal.ZERO
        for (l in legs) {
            val q = BrokerParsingUtils.parseStrictOrderDecimal(l.filledQuantityDecimal) ?: continue
            val p = BrokerParsingUtils.parseStrictOrderDecimal(l.avgFillPriceDecimal) ?: continue
            totalQty = totalQty.add(q)
            weightedSum = weightedSum.add(q.multiply(p))
        }
        if (totalQty.signum() <= 0) return@withContext null
        val avgPx = weightedSum.divide(totalQty, 4, java.math.RoundingMode.HALF_EVEN)
        val singleAuth = legs.singleOrNull()?.takeIf { it.authoritative }
        BrokerExecutionFillItem(
            executionId = singleAuth?.executionId ?: "schwab-agg:${orderId.trim()}",
            orderId = orderId.trim(),
            accountId = legs.first().accountId,
            symbol = legs.first().symbol,
            side = legs.first().side,
            filledQuantityDecimal = totalQty.stripTrailingZeros().toPlainString(),
            avgFillPriceDecimal = avgPx.stripTrailingZeros().toPlainString(),
            fillDateIso = legs.last().fillDateIso,
            authoritative = singleAuth != null,
        )
    }

    /**
     * Official Schwab Market Movers (`GET /marketdata/v1/movers/{index}`) strictly gated by `scopes.movers` (Part B).
     */
    suspend fun fetchMovers(
        indexSymbol: String = "\$SPX",
        scopes: SchwabReadableScopes = SchwabReadableScopes(),
    ): List<BrokerMoverItem> = withContext(Dispatchers.IO) {
        if (!scopes.movers) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab market movers scope is disabled by user")
        }
        val cleanIdx = indexSymbol.trim().ifEmpty { "\$SPX" }
        val url = "$normalizedBaseUrl/marketdata/v1/movers/${BrokerParsingUtils.urlEncode(cleanIdx)}"
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "movers")
        val arr = when (root) {
            is JsonObject -> root.arrayOrNull("screeners") ?: JsonArray(emptyList())
            is JsonArray -> root
            else -> JsonArray(emptyList())
        }
        arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val sym = o.stringOrNull("symbol")?.uppercase(Locale.US) ?: return@mapNotNull null
            BrokerMoverItem(
                symbol = sym,
                description = o.stringOrNull("description").orEmpty(),
                lastPriceScaled = BrokerParsingUtils.parsePriceScaled(o.numberStringOrNull("lastPrice")),
                changeBps = BrokerParsingUtils.parsePercentToBps(o.numberStringOrNull("netPercentChange")),
                volume = BrokerParsingUtils.parseLong(o.numberStringOrNull("totalVolume") ?: o.numberStringOrNull("volume")),
                direction = o.stringOrNull("direction").orEmpty(),
            )
        }
    }

    /**
     * Official Schwab Market Hours (`GET /marketdata/v1/markets`) strictly gated by `scopes.marketHours` (Part B).
     */
    suspend fun fetchMarketHours(
        markets: String = "equity,option",
        scopes: SchwabReadableScopes = SchwabReadableScopes(),
    ): List<BrokerMarketHoursItem> = withContext(Dispatchers.IO) {
        if (!scopes.marketHours) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab market hours scope is disabled by user")
        }
        val url = "$normalizedBaseUrl/marketdata/v1/markets?markets=${BrokerParsingUtils.urlEncode(markets)}"
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "market_hours") as? JsonObject ?: return@withContext emptyList()
        val out = mutableListOf<BrokerMarketHoursItem>()
        for ((mktKey, mktEl) in root) {
            val mktObj = mktEl as? JsonObject ?: continue
            for ((_, prodEl) in mktObj) {
                val p = prodEl as? JsonObject ?: continue
                val regArr = p.objectOrNull("sessionHours")?.arrayOrNull("regularMarket")
                val reg0 = regArr?.firstOrNull() as? JsonObject
                val startStr = reg0?.stringOrNull("start").orEmpty()
                val endStr = reg0?.stringOrNull("end").orEmpty()
                out += BrokerMarketHoursItem(
                    marketType = p.stringOrNull("marketType") ?: mktKey.uppercase(Locale.US),
                    productName = p.stringOrNull("productName") ?: p.stringOrNull("product").orEmpty(),
                    isOpen = p["isOpen"]?.let { (it as? JsonPrimitive)?.booleanOrNull } == true,
                    dateIso = p.stringOrNull("date").orEmpty(),
                    regularHoursLabel = if (startStr.isNotEmpty() && endStr.isNotEmpty()) "$startStr – $endStr" else "",
                )
            }
        }
        out
    }

    /**
     * Official Schwab Instrument Fundamentals (`GET /marketdata/v1/instruments?symbol=...&projection=fundamental`)
     * strictly gated by `scopes.instrumentsAndFundamentals` (Part B).
     */
    suspend fun fetchInstrumentFundamentals(
        symbol: String,
        scopes: SchwabReadableScopes = SchwabReadableScopes(),
    ): BrokerFundamentalSnapshot? = withContext(Dispatchers.IO) {
        if (!scopes.instrumentsAndFundamentals) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab fundamentals scope is disabled by user")
        }
        val clean = symbol.trim().uppercase(Locale.US)
        if (clean.isEmpty()) return@withContext null
        val url = "$normalizedBaseUrl/marketdata/v1/instruments?symbol=${BrokerParsingUtils.urlEncode(clean)}&projection=fundamental"
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "instruments")
        val arr = when (root) {
            is JsonObject -> root.arrayOrNull("instruments") ?: JsonArray(emptyList())
            is JsonArray -> root
            else -> JsonArray(emptyList())
        }
        val match = arr.mapNotNull { it as? JsonObject }
            .firstOrNull { it.stringOrNull("symbol").equals(clean, ignoreCase = true) }
            ?: return@withContext null
        val fund = match.objectOrNull("fundamental") ?: JsonObject(emptyMap())
        BrokerFundamentalSnapshot(
            symbol = clean,
            description = match.stringOrNull("description").orEmpty(),
            exchange = match.stringOrNull("exchange").orEmpty(),
            peRatio = fund.numberStringOrNull("peRatio")?.toDoubleOrNull()?.takeIf { it.isFinite() },
            eps = fund.numberStringOrNull("eps")?.toDoubleOrNull()?.takeIf { it.isFinite() },
            divYieldPct = fund.numberStringOrNull("dividendYield")?.toDoubleOrNull()?.takeIf { it.isFinite() },
            marketCapUsd = fund.numberStringOrNull("marketCap")?.toDoubleOrNull()?.takeIf { it.isFinite() },
            week52High = fund.numberStringOrNull("high52")?.toDoubleOrNull()?.takeIf { it.isFinite() },
            week52Low = fund.numberStringOrNull("low52")?.toDoubleOrNull()?.takeIf { it.isFinite() },
        )
    }

    suspend fun fetchExtendedQuotes(
        symbols: List<String>,
        scopes: SchwabReadableScopes? = null,
    ): Map<String, BrokerExtendedQuote> =
        withContext(Dispatchers.IO) {
            val effectiveScopes = scopes ?: readableScopesProvider()
            if (!effectiveScopes.quotes) {
                throw BrokerApiException("DISABLED_BY_USER", "Schwab quotes scope is disabled by user")
            }
            val cleaned = symbols.map { it.trim().uppercase(Locale.US) }
                .filter { it.isNotEmpty() }
                .distinct()
            if (cleaned.isEmpty()) return@withContext emptyMap()

            val url = buildString {
                append(normalizedBaseUrl)
                append("/marketdata/v1/quotes?symbols=")
                append(BrokerParsingUtils.urlEncode(cleaned.joinToString(",")))
                append("&fields=quote,reference,extended,fundamental")
            }
            val res = executeAuthedRequest(url = url, method = "GET")
            val root = parseJsonElement(res.body, "quotes") as? JsonObject ?: return@withContext emptyMap()
            val fetchedAtUtc = Instant.now().toString()
            val result = linkedMapOf<String, BrokerExtendedQuote>()

            for ((rawKey, value) in root) {
                val entry = value as? JsonObject ?: continue
                val symbol = (entry.stringOrNull("symbol") ?: rawKey).trim().uppercase(Locale.US)
                if (symbol.isEmpty()) continue

                val quote = entry.objectOrNull("quote") ?: entry
                val reference = entry.objectOrNull("reference") ?: JsonObject(emptyMap())
                val extended = entry.objectOrNull("extended") ?: JsonObject(emptyMap())
                val fundamental = entry.objectOrNull("fundamental") ?: JsonObject(emptyMap())

                val currency = BrokerParsingUtils.normalizeCurrency(
                    reference.stringOrNull("currency") ?: quote.stringOrNull("currency"),
                    "USD",
                )
                val assetName = reference.stringOrNull("description")
                    ?: entry.stringOrNull("description")
                    ?: symbol
                val lastPriceScaled = BrokerParsingUtils.parsePriceScaled(
                    quote.numberStringOrNull("lastPrice")
                        ?: quote.numberStringOrNull("mark")
                        ?: quote.numberStringOrNull("closePrice"),
                ) ?: 0L
                val prevCloseScaled = BrokerParsingUtils.parsePriceScaled(
                    quote.numberStringOrNull("closePrice")
                        ?: quote.numberStringOrNull("prevClose")
                        ?: quote.numberStringOrNull("previousClose"),
                )
                val bidPriceScaled = BrokerParsingUtils.parsePriceScaled(quote.numberStringOrNull("bidPrice"))
                val askPriceScaled = BrokerParsingUtils.parsePriceScaled(quote.numberStringOrNull("askPrice"))
                val volume = BrokerParsingUtils.parseLong(
                    quote.numberStringOrNull("totalVolume") ?: quote.numberStringOrNull("volume"),
                )

                var preMarketPriceScaled = BrokerParsingUtils.parsePriceScaled(
                    extended.numberStringOrNull("preMarketPrice")
                        ?: extended.numberStringOrNull("preMarketLastPrice")
                        ?: quote.numberStringOrNull("preMarketPrice"),
                )
                var preMarketChangeBps = BrokerParsingUtils.parsePercentToBps(
                    extended.numberStringOrNull("preMarketPercentChange")
                        ?: extended.numberStringOrNull("preMarketChangePercent"),
                )
                var afterHoursPriceScaled = BrokerParsingUtils.parsePriceScaled(
                    extended.numberStringOrNull("afterHoursPrice")
                        ?: extended.numberStringOrNull("afterHoursLastPrice")
                        ?: quote.numberStringOrNull("afterHoursPrice"),
                )
                var afterHoursChangeBps = BrokerParsingUtils.parsePercentToBps(
                    extended.numberStringOrNull("afterHoursPercentChange")
                        ?: extended.numberStringOrNull("afterHoursChangePercent"),
                )

                // Standard Schwab `extended` object provides unified `lastPrice` + `tradeTime`
                if (preMarketPriceScaled == null && afterHoursPriceScaled == null) {
                    val extLast = BrokerParsingUtils.parsePriceScaled(
                        extended.numberStringOrNull("lastPrice") ?: extended.numberStringOrNull("mark"),
                    )
                    if (extLast != null && extLast > 0L) {
                        val extTimeMs = BrokerParsingUtils.parseLong(
                            extended.numberStringOrNull("tradeTime") ?: extended.numberStringOrNull("quoteTime"),
                        )
                        val isPreMarket = if (extTimeMs != null && extTimeMs > 0L) {
                            val zdt = Instant.ofEpochMilli(extTimeMs).atZone(BrokerParsingUtils.US_EASTERN_ZONE)
                            zdt.hour < 9 || (zdt.hour == 9 && zdt.minute < 30)
                        } else {
                            false
                        }
                        if (isPreMarket) {
                            preMarketPriceScaled = extLast
                        } else {
                            afterHoursPriceScaled = extLast
                        }
                    }
                }

                if (preMarketPriceScaled != null && preMarketChangeBps == null) {
                    preMarketChangeBps = BrokerParsingUtils.computeChangeBps(
                        preMarketPriceScaled,
                        prevCloseScaled ?: lastPriceScaled,
                    )
                }
                if (afterHoursPriceScaled != null && afterHoursChangeBps == null) {
                    afterHoursChangeBps = BrokerParsingUtils.computeChangeBps(
                        afterHoursPriceScaled,
                        lastPriceScaled.takeIf { it > 0L } ?: prevCloseScaled,
                    )
                }

                val peRatioMillis = BrokerParsingUtils.parseMillisLong(fundamental.numberStringOrNull("peRatio"))
                val divYieldBps = BrokerParsingUtils.parsePercentToBps(fundamental.numberStringOrNull("divYield"))
                val week52HighScaled = BrokerParsingUtils.parsePriceScaled(
                    fundamental.numberStringOrNull("high52") ?: quote.numberStringOrNull("52WeekHigh"),
                )
                val week52LowScaled = BrokerParsingUtils.parsePriceScaled(
                    fundamental.numberStringOrNull("low52") ?: quote.numberStringOrNull("52WeekLow"),
                )
                val epsMinor = BrokerParsingUtils.parseMinorUnits(fundamental.numberStringOrNull("eps"), currency)
                val marketCapMinor = BrokerParsingUtils.parseMinorUnits(
                    fundamental.numberStringOrNull("marketCap"),
                    currency,
                )

                val tradeTimeMs = BrokerParsingUtils.parseLong(
                    quote.numberStringOrNull("tradeTime") ?: quote.numberStringOrNull("quoteTime"),
                )
                val marketTradeDate = BrokerParsingUtils.epochMsToTradeDate(tradeTimeMs)

                result[symbol] = BrokerExtendedQuote(
                    symbol = symbol,
                    assetName = assetName,
                    currency = currency,
                    lastPriceScaled = lastPriceScaled,
                    prevCloseScaled = prevCloseScaled,
                    bidPriceScaled = bidPriceScaled,
                    askPriceScaled = askPriceScaled,
                    volume = volume,
                    preMarketPriceScaled = preMarketPriceScaled,
                    preMarketChangeBps = preMarketChangeBps,
                    afterHoursPriceScaled = afterHoursPriceScaled,
                    afterHoursChangeBps = afterHoursChangeBps,
                    peRatioMillis = peRatioMillis,
                    divYieldBps = divYieldBps,
                    week52HighScaled = week52HighScaled,
                    week52LowScaled = week52LowScaled,
                    epsMinor = epsMinor,
                    marketCapMinor = marketCapMinor,
                    marketTradeDate = marketTradeDate,
                    fetchedAtUtc = fetchedAtUtc,
                )
            }
            result
        }

    suspend fun fetchOptionChain(
        symbol: String,
        contractType: String = "ALL",
        strikeCount: Int = 10,
        scopes: SchwabReadableScopes? = null,
    ): BrokerOptionChainSnapshot = withContext(Dispatchers.IO) {
        val effectiveScopes = scopes ?: readableScopesProvider()
        if (!effectiveScopes.optionChains) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab option chains scope is disabled by user")
        }
        val cleanSymbol = symbol.trim().uppercase(Locale.US)
        if (cleanSymbol.isEmpty()) {
            throw BrokerApiException("INVALID_PARAMETER", "Option chain symbol must not be blank")
        }
        val cleanType = when (contractType.trim().uppercase(Locale.US)) {
            "CALL", "PUT", "ALL" -> contractType.trim().uppercase(Locale.US)
            else -> "ALL"
        }
        val clampedStrikes = strikeCount.coerceIn(1, 50)
        val url = buildString {
            append(normalizedBaseUrl)
            append("/marketdata/v1/chains?symbol=")
            append(BrokerParsingUtils.urlEncode(cleanSymbol))
            append("&contractType=")
            append(BrokerParsingUtils.urlEncode(cleanType))
            append("&strikeCount=")
            append(clampedStrikes)
            append("&includeUnderlyingQuote=TRUE")
        }

        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "chains") as? JsonObject ?: JsonObject(emptyMap())
        val fetchedAtUtc = Instant.now().toString()
        val underlyingPriceScaled = BrokerParsingUtils.parsePriceScaled(
            root.numberStringOrNull("underlyingPrice")
                ?: root.objectOrNull("underlying")?.numberStringOrNull("last"),
        )
        val expirationSet = sortedSetOf<String>()
        val calls = parseOptionExpDateMap(
            mapObj = root.objectOrNull("callExpDateMap"),
            underlyingSymbol = cleanSymbol,
            putCall = "CALL",
            expirationSink = expirationSet,
        )
        val puts = parseOptionExpDateMap(
            mapObj = root.objectOrNull("putExpDateMap"),
            underlyingSymbol = cleanSymbol,
            putCall = "PUT",
            expirationSink = expirationSet,
        )

        BrokerOptionChainSnapshot(
            underlyingSymbol = cleanSymbol,
            underlyingPriceScaled = underlyingPriceScaled,
            expirationDates = expirationSet.toList(),
            calls = calls,
            puts = puts,
            fetchedAtUtc = fetchedAtUtc,
        )
    }

    suspend fun fetchPriceHistory(
        symbol: String,
        interval: BrokerPriceHistoryInterval,
        scopes: SchwabReadableScopes? = null,
    ): BrokerPriceHistoryResponse = withContext(Dispatchers.IO) {
        val effectiveScopes = scopes ?: readableScopesProvider()
        if (!effectiveScopes.priceHistory) {
            throw BrokerApiException("DISABLED_BY_USER", "Schwab price history scope is disabled by user")
        }
        val cleanSymbol = symbol.trim().uppercase(Locale.US)
        if (cleanSymbol.isEmpty()) {
            throw BrokerApiException("INVALID_PARAMETER", "Price history symbol must not be blank")
        }
        val url = buildString {
            append(normalizedBaseUrl)
            append("/marketdata/v1/pricehistory?symbol=")
            append(BrokerParsingUtils.urlEncode(cleanSymbol))
            append("&periodType=").append(BrokerParsingUtils.urlEncode(interval.apiPeriodType))
            append("&period=").append(interval.apiPeriod)
            append("&frequencyType=").append(BrokerParsingUtils.urlEncode(interval.apiFrequencyType))
            append("&frequency=").append(interval.apiFrequency)
            append("&needExtendedHoursData=true")
        }
        val res = executeAuthedRequest(url = url, method = "GET")
        val root = parseJsonElement(res.body, "pricehistory") as? JsonObject ?: JsonObject(emptyMap())
        val candles = root.arrayOrNull("candles") ?: JsonArray(emptyList())
        val isDailyOrHigher = interval == BrokerPriceHistoryInterval.D1 ||
            interval == BrokerPriceHistoryInterval.W1 ||
            interval == BrokerPriceHistoryInterval.MO1

        val bars = mutableListOf<BrokerPriceHistoryBar>()
        for (el in candles) {
            val candle = el as? JsonObject ?: continue
            val tsMs = BrokerParsingUtils.parseLong(candle.numberStringOrNull("datetime")) ?: continue
            val openScaled = BrokerParsingUtils.parsePriceScaled(candle.numberStringOrNull("open")) ?: 0L
            val highScaled = BrokerParsingUtils.parsePriceScaled(candle.numberStringOrNull("high")) ?: 0L
            val lowScaled = BrokerParsingUtils.parsePriceScaled(candle.numberStringOrNull("low")) ?: 0L
            val closeScaled = BrokerParsingUtils.parsePriceScaled(candle.numberStringOrNull("close")) ?: 0L
            val volume = BrokerParsingUtils.parseLong(candle.numberStringOrNull("volume")) ?: 0L
            val instant = Instant.ofEpochMilli(tsMs)
            val dateIso = if (isDailyOrHigher) {
                instant.atZone(ZoneOffset.UTC).toLocalDate().toString()
            } else {
                instant.toString()
            }
            bars.add(
                BrokerPriceHistoryBar(
                    timestampEpochMs = tsMs,
                    dateIso = dateIso,
                    openScaled = openScaled,
                    highScaled = highScaled,
                    lowScaled = lowScaled,
                    closeScaled = closeScaled,
                    volume = volume,
                ),
            )
        }
        bars.sortBy { it.timestampEpochMs }

        BrokerPriceHistoryResponse(
            symbol = cleanSymbol,
            interval = interval,
            bars = bars,
            fetchedAtUtc = Instant.now().toString(),
        )
    }

    // -------------------------------------------------------------------------
    // Internal parsing helpers
    // -------------------------------------------------------------------------

    private fun parseSchwabPositions(
        rawPositions: JsonArray?,
        accountCurrency: String,
    ): List<BrokerPositionItem> {
        if (rawPositions == null) return emptyList()
        val items = mutableListOf<BrokerPositionItem>()
        for (el in rawPositions) {
            val pos = el as? JsonObject ?: continue
            val inst = pos.objectOrNull("instrument") ?: JsonObject(emptyMap())
            val symbol = (inst.stringOrNull("symbol") ?: pos.stringOrNull("symbol"))
                ?.uppercase(Locale.US)
                ?: continue
            val rawAssetType = inst.stringOrNull("assetType")?.uppercase(Locale.US).orEmpty()
            val description = inst.stringOrNull("description") ?: symbol
            val occ = BrokerParsingUtils.parseOccOptionSymbol(symbol)
            val isOption = rawAssetType == "OPTION" || (rawAssetType.isEmpty() && occ != null)

            val assetType = when {
                isOption -> "OPTION"
                rawAssetType == "ETF" || rawAssetType == "COLLECTIVE_INVESTMENT" ||
                    description.uppercase(Locale.US).contains("ETF") -> "ETF"
                rawAssetType == "MUTUAL_FUND" -> "MUTUAL_FUND"
                rawAssetType.isNotEmpty() -> rawAssetType
                else -> "EQUITY"
            }

            val longQty = BrokerParsingUtils.parseQuantityScaled(
                pos.numberStringOrNull("longQuantity")
                    ?: pos.numberStringOrNull("settledLongQuantity")
                    ?: pos.numberStringOrNull("quantity"),
            ) ?: 0L
            val shortQty = BrokerParsingUtils.parseQuantityScaled(
                pos.numberStringOrNull("shortQuantity")
                    ?: pos.numberStringOrNull("settledShortQuantity"),
            ) ?: 0L
            val quantityScaled = longQty - kotlin.math.abs(shortQty)
            if (quantityScaled == 0L) continue

            val currency = BrokerParsingUtils.normalizeCurrency(
                inst.stringOrNull("currency") ?: pos.stringOrNull("currency"),
                accountCurrency,
            )
            val market = BrokerParsingUtils.inferMarket(
                symbol = symbol,
                exchange = inst.stringOrNull("exchange"),
                currency = currency,
            )
            val avgPriceScaled = BrokerParsingUtils.parsePriceScaled(
                pos.numberStringOrNull("averagePrice")
                    ?: pos.numberStringOrNull("averageLongPrice")
                    ?: pos.numberStringOrNull("averageShortPrice")
                    ?: pos.numberStringOrNull("costBasisPrice"),
            ) ?: 0L
            val marketValueMinor = BrokerParsingUtils.parseMinorUnits(
                pos.numberStringOrNull("marketValue"),
                currency,
            )
            val multiplier = BrokerParsingUtils.parseLong(inst.numberStringOrNull("multiplier"))
                ?.toInt()
                ?.takeIf { it > 0 }
                ?: if (isOption) 100 else 1

            val explicitUnrealizedPnlMinor = BrokerParsingUtils.parseMinorUnits(
                pos.numberStringOrNull("longOpenProfitLoss")
                    ?: pos.numberStringOrNull("shortOpenProfitLoss")
                    ?: pos.numberStringOrNull("openProfitLoss"),
                currency,
            )
            val unrealizedPnlMinor = explicitUnrealizedPnlMinor ?: if (marketValueMinor != null && avgPriceScaled > 0L) {
                val costBasisMinor = BrokerParsingUtils.calcGrossMinor(
                    quantityScaled = quantityScaled,
                    unitPriceScaled = avgPriceScaled,
                    multiplier = multiplier,
                    currency = currency,
                )
                if (quantityScaled >= 0L) marketValueMinor - costBasisMinor else costBasisMinor + marketValueMinor
            } else {
                BrokerParsingUtils.parseMinorUnits(
                    pos.numberStringOrNull("currentDayProfitLoss"),
                    currency,
                )
            }

            val marketPriceScaled = BrokerParsingUtils.parsePriceScaled(
                pos.numberStringOrNull("marketPrice")
                    ?: pos.numberStringOrNull("currentPrice")
                    ?: inst.numberStringOrNull("closingPrice"),
            ) ?: BrokerParsingUtils.deriveUnitPriceScaled(
                marketValueMinor = marketValueMinor,
                quantityScaled = quantityScaled,
                multiplier = multiplier,
                currency = currency,
            )

            val underlyingSymbol = if (isOption) {
                inst.stringOrNull("underlyingSymbol")?.uppercase(Locale.US) ?: occ?.underlyingSymbol
            } else {
                null
            }
            val optionType = if (isOption) {
                BrokerParsingUtils.normalizeOptionPutCall(inst.stringOrNull("putCall")) ?: occ?.putCall
            } else {
                null
            }
            val strikePriceScaled = if (isOption) {
                BrokerParsingUtils.parsePriceScaled(
                    inst.numberStringOrNull("strikePrice") ?: inst.numberStringOrNull("strike"),
                ) ?: occ?.strikePriceScaled
            } else {
                null
            }
            val expirationDate = if (isOption) {
                BrokerParsingUtils.normalizeBrokerDate(
                    inst.stringOrNull("maturityDate") ?: inst.stringOrNull("expirationDate"),
                ) ?: occ?.expirationDate
            } else {
                null
            }

            items.add(
                BrokerPositionItem(
                    symbol = symbol,
                    assetName = description,
                    assetType = assetType,
                    market = market,
                    currency = currency,
                    quantityScaled = quantityScaled,
                    averagePriceScaled = kotlin.math.abs(avgPriceScaled),
                    marketPriceScaled = marketPriceScaled?.let { kotlin.math.abs(it) },
                    marketValueMinor = marketValueMinor,
                    unrealizedPnlMinor = unrealizedPnlMinor,
                    underlyingSymbol = underlyingSymbol,
                    optionType = optionType,
                    strikePriceScaled = strikePriceScaled,
                    expirationDate = expirationDate,
                    multiplier = multiplier,
                ),
            )
        }
        return items
    }

    private fun parseSchwabTransaction(
        txObj: JsonObject,
        fallbackAccountId: String,
        seq: Int,
    ): BrokerTransactionItem? {
        val apiType = txObj.stringOrNull("type")?.uppercase(Locale.US) ?: return null
        val description = txObj.stringOrNull("description").orEmpty()
        val descLower = description.lowercase(Locale.US)
        val businessDate = BrokerParsingUtils.normalizeBrokerDate(
            txObj.stringOrNull("tradeDate")
                ?: txObj.stringOrNull("time")
                ?: txObj.stringOrNull("settlementDate"),
        ) ?: return null

        val currency = BrokerParsingUtils.normalizeCurrency(txObj.stringOrNull("currency"), "USD")
        val netAmountMinor = BrokerParsingUtils.parseMinorUnits(
            txObj.numberStringOrNull("netAmount"),
            currency,
        ) ?: 0L

        val transferItems = txObj.arrayOrNull("transferItems")
            ?.mapNotNull { it as? JsonObject }
            .orEmpty()

        var feeMinor = 0L
        var taxMinor = 0L
        var primaryItem: JsonObject? = null
        for (item in transferItems) {
            val feeType = item.stringOrNull("feeType").orEmpty()
            val inst = item.objectOrNull("instrument")
            val instAssetType = inst?.stringOrNull("assetType")?.uppercase(Locale.US).orEmpty()
            if (feeType.isNotEmpty()) {
                val feeVal = BrokerParsingUtils.parseMinorUnits(
                    item.numberStringOrNull("cost") ?: item.numberStringOrNull("amount"),
                    currency,
                ) ?: 0L
                val feeTypeLower = feeType.lowercase(Locale.US)
                if (feeTypeLower.contains("tax") || feeTypeLower.contains("withholding")) {
                    taxMinor += kotlin.math.abs(feeVal)
                } else {
                    feeMinor += kotlin.math.abs(feeVal)
                }
                continue
            }
            if (instAssetType == "CURRENCY") continue
            if (primaryItem == null) {
                primaryItem = item
            }
        }

        val primaryInst = primaryItem?.objectOrNull("instrument")
        val rawAssetType = primaryInst?.stringOrNull("assetType")?.uppercase(Locale.US)
        val assetType = when (rawAssetType) {
            "COLLECTIVE_INVESTMENT" -> "ETF"
            null, "" -> null
            else -> rawAssetType
        }
        val symbol = (primaryInst?.stringOrNull("symbol") ?: txObj.stringOrNull("symbol"))
            ?.uppercase(Locale.US)
        val assetName = primaryInst?.stringOrNull("description")
            ?: if (symbol != null) description.ifBlank { symbol } else null
        val market = if (symbol != null) {
            BrokerParsingUtils.inferMarket(symbol, primaryInst?.stringOrNull("exchange"), currency)
        } else {
            "US"
        }

        var quantityScaled: Long? = null
        var unitPriceScaled: Long? = null
        var grossAmountMinor = kotlin.math.abs(netAmountMinor)

        val eventType = when (apiType) {
            "TRADE" -> {
                val signedQty = BrokerParsingUtils.parseQuantityScaled(primaryItem?.numberStringOrNull("amount"))
                val posEffect = primaryItem?.stringOrNull("positionEffect")?.uppercase(Locale.US).orEmpty()
                val side = when {
                    signedQty != null && signedQty < 0L -> "SELL"
                    signedQty != null && signedQty > 0L -> "BUY"
                    posEffect == "CLOSING" -> "SELL"
                    netAmountMinor > 0L -> "SELL"
                    else -> "BUY"
                }
                val tradeQty = signedQty?.let { kotlin.math.abs(it) } ?: 0L
                val tradePrice = BrokerParsingUtils.parsePriceScaled(
                    primaryItem?.numberStringOrNull("price"),
                )?.let { kotlin.math.abs(it) } ?: 0L
                quantityScaled = tradeQty
                unitPriceScaled = tradePrice
                val multiplier = BrokerParsingUtils.parseLong(primaryInst?.numberStringOrNull("multiplier"))
                    ?.toInt()
                    ?.takeIf { it > 0 }
                    ?: if (assetType == "OPTION") 100 else 1
                val itemCostMinor = BrokerParsingUtils.parseMinorUnits(
                    primaryItem?.numberStringOrNull("cost"),
                    currency,
                )?.let { kotlin.math.abs(it) }
                grossAmountMinor = when {
                    itemCostMinor != null && itemCostMinor > 0L -> itemCostMinor
                    tradeQty > 0L && tradePrice > 0L ->
                        BrokerParsingUtils.calcGrossMinor(tradeQty, tradePrice, multiplier, currency)
                    else -> kotlin.math.abs(netAmountMinor)
                }
                side
            }

            "DIVIDEND_OR_INTEREST" -> {
                when {
                    descLower.contains("tax") || descLower.contains("withholding") || descLower.contains("nra") -> {
                        grossAmountMinor = 0L
                        taxMinor = if (taxMinor > 0L) taxMinor else kotlin.math.abs(netAmountMinor)
                        "DIVIDEND_TAX_ADJUSTMENT"
                    }
                    descLower.contains("interest") -> {
                        grossAmountMinor = netAmountMinor
                        "INTEREST"
                    }
                    else -> {
                        grossAmountMinor = kotlin.math.abs(netAmountMinor)
                        "DIVIDEND"
                    }
                }
            }

            "ACH_RECEIPT", "WIRE_IN", "CASH_RECEIPT" -> "DEPOSIT"
            "ACH_DISBURSEMENT", "WIRE_OUT", "CASH_DISBURSEMENT" -> "WITHDRAW"
            "ELECTRONIC_FUND", "JOURNAL" -> if (netAmountMinor < 0L) "WITHDRAW" else "DEPOSIT"
            "RECEIVE_AND_DELIVER" -> if (descLower.contains("split")) "SPLIT" else "TRANSFER_EXTERNAL"
            "TAX" -> {
                grossAmountMinor = 0L
                taxMinor = if (taxMinor > 0L) taxMinor else kotlin.math.abs(netAmountMinor)
                "DIVIDEND_TAX_ADJUSTMENT"
            }
            "FEE", "MEMORANDUM" -> {
                grossAmountMinor = 0L
                feeMinor = if (feeMinor > 0L) feeMinor else kotlin.math.abs(netAmountMinor)
                "FEE"
            }
            else -> apiType
        }

        val activityId = txObj.numberStringOrNull("activityId")?.trim()?.takeIf { it.isNotEmpty() }
        val externalId = activityId ?: "schwab-tx-$businessDate-$eventType-$seq"
        val accountId = txObj.stringOrNull("accountNumber") ?: fallbackAccountId

        return BrokerTransactionItem(
            externalId = externalId,
            provider = BrokerProviderId.SCHWAB,
            accountId = accountId,
            eventType = eventType,
            businessDate = businessDate,
            symbol = symbol,
            assetName = assetName,
            assetType = assetType,
            market = market,
            currency = currency,
            quantityScaled = quantityScaled,
            unitPriceScaled = unitPriceScaled,
            grossAmountMinor = grossAmountMinor,
            feeMinor = feeMinor,
            taxMinor = taxMinor,
            note = description.ifBlank { apiType },
            namespacedExternalIds = if (activityId != null) listOf("act:$activityId") else emptyList(),
            externalIdAuthoritative = activityId != null,
        )
    }

    private fun parseOptionExpDateMap(
        mapObj: JsonObject?,
        underlyingSymbol: String,
        putCall: String,
        expirationSink: MutableSet<String>,
    ): List<BrokerOptionContract> {
        if (mapObj == null) return emptyList()
        val contracts = mutableListOf<BrokerOptionContract>()
        for ((expKey, strikesVal) in mapObj) {
            val expDate = expKey.substringBefore(':').trim()
            if (expDate.isNotEmpty()) {
                expirationSink.add(expDate)
            }
            val strikesObj = strikesVal as? JsonObject ?: continue
            for ((strikeKey, listVal) in strikesObj) {
                val list = listVal as? JsonArray ?: continue
                for (el in list) {
                    val c = el as? JsonObject ?: continue
                    val strikeScaled = BrokerParsingUtils.parsePriceScaled(
                        c.numberStringOrNull("strikePrice") ?: strikeKey,
                    ) ?: 0L
                    val contractSymbol = c.stringOrNull("symbol")
                        ?: "${underlyingSymbol}_${expDate}_${putCall}_$strikeKey"
                    contracts.add(
                        BrokerOptionContract(
                            contractSymbol = contractSymbol,
                            underlyingSymbol = underlyingSymbol,
                            putCall = putCall,
                            expirationDate = expDate,
                            strikePriceScaled = strikeScaled,
                            bidScaled = BrokerParsingUtils.parsePriceScaled(c.numberStringOrNull("bid")),
                            askScaled = BrokerParsingUtils.parsePriceScaled(c.numberStringOrNull("ask")),
                            markScaled = BrokerParsingUtils.parsePriceScaled(c.numberStringOrNull("mark")),
                            impliedVolatilityBps = BrokerParsingUtils.parseImpliedVolatilityToBps(
                                c.numberStringOrNull("volatility"),
                            ),
                            deltaMillis = BrokerParsingUtils.parseGreekMillisInt(c.numberStringOrNull("delta")),
                            gammaMillis = BrokerParsingUtils.parseGreekMillisInt(c.numberStringOrNull("gamma")),
                            thetaMillis = BrokerParsingUtils.parseGreekMillisInt(c.numberStringOrNull("theta")),
                            vegaMillis = BrokerParsingUtils.parseGreekMillisInt(c.numberStringOrNull("vega")),
                            openInterest = BrokerParsingUtils.parseLong(c.numberStringOrNull("openInterest")) ?: 0L,
                            volume = BrokerParsingUtils.parseLong(
                                c.numberStringOrNull("totalVolume") ?: c.numberStringOrNull("volume"),
                            ) ?: 0L,
                            inTheMoney = (c["inTheMoney"] as? JsonPrimitive)?.booleanOrNull ?: false,
                        ),
                    )
                }
            }
        }
        return contracts
    }

    // -------------------------------------------------------------------------
    // HTTP & security helpers
    // -------------------------------------------------------------------------

    private data class HttpCallResult(
        val code: Int,
        val body: String,
        val locationHeader: String?,
    )

    private fun executeTokenRequest(
        tokenUrl: String,
        clientId: String,
        clientSecret: String,
        form: FormBody,
    ): JsonObject {
        val basicAuth = Base64.getEncoder()
            .encodeToString("$clientId:$clientSecret".toByteArray(Charsets.UTF_8))
        val request = Request.Builder()
            .url(tokenUrl)
            .header("Authorization", "Basic $basicAuth")
            .header("Accept", "application/json")
            .post(form)
            .build()

        val result = executeRawHttp(request, tokenUrl)
        if (result.code !in 200..299) {
            throw BrokerApiException(
                errorCode = if (result.code == 400 || result.code == 401) "AUTH_FAILED" else "TOKEN_ERROR",
                message = "Schwab OAuth token request failed with HTTP ${result.code}",
                httpStatus = result.code,
            )
        }
        return parseJsonElement(result.body, "oauth_token") as? JsonObject
            ?: throw BrokerApiException(
                errorCode = "INVALID_RESPONSE",
                message = "Schwab OAuth token response was not a JSON object",
                httpStatus = result.code,
            )
    }

    private fun persistTokenPayload(respObj: JsonObject, expectedEpoch: Long): String {
        val accessToken = respObj.stringOrNull("access_token")
            ?: throw BrokerApiException(
                errorCode = "INVALID_TOKEN_RESPONSE",
                message = "Schwab OAuth response missing access_token",
            )
        val refreshToken = respObj.stringOrNull("refresh_token")
        val expiresInSec = BrokerParsingUtils.parseLong(respObj.numberStringOrNull("expires_in"))
            ?.takeIf { it > 0L }
            ?: DEFAULT_EXPIRES_IN_SEC
        val expiresAtEpochMs = System.currentTimeMillis() + expiresInSec * 1_000L

        synchronized(tokenLock) {
            if (credentialEpoch.get() != expectedEpoch) {
                throw BrokerApiException(
                    errorCode = "SESSION_DISCONNECTED",
                    message = "Schwab credentials changed or disconnected while token request was in flight",
                )
            }
            saveEncrypted(KEY_ACCESS_TOKEN, accessToken)
            if (!refreshToken.isNullOrBlank()) {
                saveEncrypted(KEY_REFRESH_TOKEN, refreshToken)
            }
            saveEncrypted(KEY_EXPIRES_AT_MS, expiresAtEpochMs.toString())
            tokenRefreshGeneration.incrementAndGet()
        }
        return accessToken
    }

    private suspend fun executeAuthedRequest(
        url: String,
        method: String,
        jsonBody: String? = null,
        isMutation: Boolean = false,
    ): HttpCallResult {
        assertSchwabUrl(url)
        if (isMutation && isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        val reqEpoch = credentialEpoch.get()
        var token = refreshAccessTokenIfNeeded(force = false)
        val usedTokenGen = tokenRefreshGeneration.get()
        if (credentialEpoch.get() != reqEpoch) {
            throw BrokerApiException("SESSION_DISCONNECTED", "Schwab session changed before dispatch")
        }
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        var result = performAuthedOnce(url, method, token, jsonBody, isMutation)
        // Only repeat reads. A refused write must always return to the user for confirmation.
        if (!isMutation && result.code == 401) {
            if (credentialEpoch.get() != reqEpoch) {
                throw BrokerApiException("SESSION_DISCONNECTED", "Schwab session disconnected before 401 retry")
            }
            token = refreshAccessTokenIfNeededInternal(force = true, observedRefreshGeneration = usedTokenGen)
            if (credentialEpoch.get() != reqEpoch) {
                throw BrokerApiException("SESSION_DISCONNECTED", "Schwab session disconnected during 401 refresh")
            }
            result = performAuthedOnce(url, method, token, jsonBody, isMutation)
        }
        if (result.code !in 200..299) {
            if (isMutation && result.code !in setOf(401, 403, 429)) unknownOrderOutcome()
            throw BrokerApiException(
                errorCode = when (result.code) {
                    401 -> "UNAUTHORIZED"
                    403 -> "FORBIDDEN"
                    429 -> "RATE_LIMITED"
                    else -> "HTTP_${result.code}"
                },
                message = "Schwab API request failed (${BrokerParsingUtils.redactUrlForLog(url)}) with HTTP ${result.code}",
                httpStatus = result.code,
            )
        }
        return result
    }

    private fun performAuthedOnce(
        url: String,
        method: String,
        accessToken: String,
        jsonBody: String?,
        isMutation: Boolean = false,
    ): HttpCallResult {
        assertSchwabUrl(url)
        // P0-10: final transport read-only lock re-check immediately before HTTP dispatch (including 401 retry)
        if (isMutation && isReadOnlyLocked()) {
            throw BrokerReadOnlyLockedException()
        }
        val builder = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $accessToken")
            .header("Accept", "application/json")
        when (method) {
            "GET" -> builder.get()
            "POST" -> builder.post((jsonBody ?: "{}").toRequestBody(JSON_MEDIA_TYPE))
            "PUT" -> builder.put((jsonBody ?: "{}").toRequestBody(JSON_MEDIA_TYPE))
            "DELETE" -> builder.delete()
            else -> throw BrokerApiException("UNSUPPORTED_METHOD", "Unsupported HTTP method: $method")
        }
        val request = builder.build()
        val outgoing = if (isMutation) {
            assertKeystoreUnlocked()
            request.newBuilder().method(method, (request.body ?: "".toRequestBody()).oneShotOrderBody()).build()
        } else request
        return brokerDispatch(isMutation) { executeRawHttp(outgoing, url) }
    }

    private fun executeRawHttp(request: Request, url: String): HttpCallResult {
        val response = try {
            okHttpClient.newCall(request).execute()
        } catch (e: IOException) {
            throw BrokerApiException(
                errorCode = "NETWORK_ERROR",
                message = "Schwab API network error (${BrokerParsingUtils.redactUrlForLog(url)}): ${e.message}",
                cause = e,
            )
        }
        return response.use { resp ->
            if (resp.code in 300..399) {
                throw BrokerApiException(
                    errorCode = "REDIRECT_BLOCKED",
                    message = "HTTP ${resp.code} redirect blocked on Schwab broker endpoint",
                    httpStatus = resp.code,
                )
            }
            HttpCallResult(
                code = resp.code,
                body = readBoundedBody(resp),
                locationHeader = resp.header("Location"),
            )
        }
    }

    private fun readBoundedBody(response: Response): String {
        val body = response.body ?: return ""
        val stream = body.byteStream()
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val read = stream.read(buf)
            if (read == -1) break
            total += read
            if (total > MAX_RESPONSE_BYTES) {
                throw BrokerApiException(
                    errorCode = "RESPONSE_TOO_LARGE",
                    message = "Schwab API response exceeded maximum allowed size ($MAX_RESPONSE_BYTES bytes)",
                    httpStatus = response.code,
                )
            }
            out.write(buf, 0, read)
        }
        return String(out.toByteArray(), Charsets.UTF_8)
    }

    private fun extractVerifiedOrderIdFromResponse(
        result: HttpCallResult,
        expectedAccountHash: String,
    ): String? {
        var locationOrderId: String? = null
        val rawLoc = result.locationHeader?.trim()
        if (!rawLoc.isNullOrEmpty()) {
            val parsedUri = runCatching { URI(rawLoc) }.getOrNull()
            if (parsedUri != null) {
                val scheme = parsedUri.scheme?.lowercase(Locale.US)
                val host = parsedUri.host?.lowercase(Locale.US)?.trim('[', ']')
                val originValid = when {
                    scheme == null && host == null -> rawLoc.startsWith("/") // strict relative path
                    scheme == "https" && host == SCHWAB_ALLOWED_HOST -> true
                    policyOptions.allowLoopbackForTest && (scheme == "http" || scheme == "https") &&
                        host != null && NetworkPolicies.isLoopback(host) -> true
                    else -> false
                }
                if (originValid) {
                    val path = parsedUri.path.orEmpty()
                    val expectedPrefix = "/trader/v1/accounts/$expectedAccountHash/orders/"
                    val encodedPrefix = "/trader/v1/accounts/${BrokerParsingUtils.urlEncode(expectedAccountHash)}/orders/"
                    val remainder = when {
                        path.startsWith(expectedPrefix) -> path.removePrefix(expectedPrefix)
                        path.startsWith(encodedPrefix) -> path.removePrefix(encodedPrefix)
                        else -> null
                    }
                    // Strictly reject extra trailing path segments (e.g. /orders/12345/sub)!
                    if (remainder != null && !remainder.contains('/') && BrokerParsingUtils.isValidPositiveNumericOrderId(remainder)) {
                        locationOrderId = remainder
                    }
                }
            }
        }

        var bodyOrderId: String? = null
        if (result.body.isNotBlank()) {
            val obj = runCatching { json.parseToJsonElement(result.body) as? JsonObject }.getOrNull()
            if (obj == null || !obj.stringOrNull("error").isNullOrBlank() ||
                obj.stringOrNull("status")?.trim()?.uppercase(Locale.US) in setOf("REJECTED", "FAILED", "CANCELED", "CANCELLED")
            ) return null
            val fromBody = obj.numberStringOrNull("orderId")
            if ("orderId" in obj && !BrokerParsingUtils.isValidPositiveNumericOrderId(fromBody)) return null
            bodyOrderId = fromBody
        }

        // Conflict between Location orderId and body orderId -> fail closed (unverified reconcile)!
        if (!rawLoc.isNullOrEmpty() && locationOrderId == null) return null
        if (locationOrderId != null && bodyOrderId != null && locationOrderId != bodyOrderId) {
            return null
        }
        return locationOrderId ?: bodyOrderId
    }

    private fun parseJsonElement(raw: String, label: String): JsonElement {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return JsonObject(emptyMap())
        return try {
            json.parseToJsonElement(trimmed)
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "INVALID_JSON",
                message = "Failed to parse Schwab $label JSON payload",
                cause = e,
            )
        }
    }

    private fun assertSchwabUrl(url: String) {
        val uri = NetworkPolicies.assertOutboundUrl(NetworkPolicyId.BROKER_API_POLICY, url, policyOptions)
        val host = uri.host?.lowercase(Locale.US)?.trim('[', ']').orEmpty()
        if (policyOptions.allowLoopbackForTest && NetworkPolicies.isLoopback(host)) {
            return
        }
        if (host != SCHWAB_ALLOWED_HOST) {
            throw NetworkPolicyViolationException(
                NetworkPolicyId.BROKER_API_POLICY,
                "Schwab client strictly permits host '$SCHWAB_ALLOWED_HOST', rejected '$host'",
            )
        }
    }

    private fun validateRedirectUri(redirectUri: String) {
        if (redirectUri.isEmpty() || redirectUri.any { it.code < 0x20 || it.code == 0x7F }) {
            throw BrokerApiException("INVALID_REDIRECT_URI", "Schwab redirectUri cannot be blank or contain control characters")
        }
        val uri = try {
            URI(redirectUri)
        } catch (e: Exception) {
            throw BrokerApiException("INVALID_REDIRECT_URI", "Schwab redirectUri is malformed", cause = e)
        }
        if (!uri.userInfo.isNullOrEmpty()) {
            throw BrokerApiException("INVALID_REDIRECT_URI", "Schwab redirectUri must not contain embedded credentials")
        }
        val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
        val host = uri.host?.lowercase(Locale.US)?.trim('[', ']').orEmpty()
        val allowed = when (scheme) {
            CALLBACK_SCHEME -> host == "schwab" && uri.path == "/callback"
            "https", "http" -> NetworkPolicies.isLoopback(host)
            else -> false
        }
        if (!allowed) {
            throw BrokerApiException(
                errorCode = "INVALID_REDIRECT_URI",
                message = "Use the callback for this build or a loopback address",
            )
        }
    }

    private fun assertKeystoreUnlocked() {
        if (isKeystoreLocked()) {
            throw BrokerApiException(
                errorCode = "KEYSTORE_LOCKED",
                message = "Keystore is locked; Schwab credentials cannot be accessed",
            )
        }
    }

    private fun saveEncrypted(key: String, plaintext: String) {
        assertKeystoreUnlocked()
        val encrypted = try {
            secretCipher.encryptString(plaintext)
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "KEYSTORE_LOCKED",
                message = "Failed to encrypt Schwab credential in keystore",
                cause = e,
            )
        }
        prefs.edit { putString(key, encrypted) }
    }

    private fun loadDecrypted(key: String): String? {
        assertKeystoreUnlocked()
        val encoded = prefs.getString(key, null) ?: return null
        return try {
            secretCipher.decryptString(encoded).takeIf { it.isNotEmpty() }
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "KEYSTORE_LOCKED",
                message = "Failed to decrypt Schwab credential from keystore",
                cause = e,
            )
        }
    }

    private fun maskAccountLabel(accountNumber: String): String {
        val trimmed = accountNumber.trim()
        return if (trimmed.length > 4) "Schwab ***${trimmed.takeLast(4)}" else "Schwab $trimmed"
    }

    private fun JsonObject.stringOrNull(key: String): String? {
        val el = this[key] ?: return null
        if (el is JsonNull) return null
        val prim = el as? JsonPrimitive ?: return null
        return prim.content.trim().takeIf { it.isNotEmpty() }
    }

    private fun JsonObject.numberStringOrNull(key: String): String? {
        val el = this[key] ?: return null
        if (el is JsonNull) return null
        val prim = el as? JsonPrimitive ?: return null
        val s = prim.content.trim()
        return s.takeIf { it.isNotEmpty() && !it.equals("NaN", ignoreCase = true) }
    }

    private fun JsonObject.objectOrNull(key: String): JsonObject? = this[key] as? JsonObject

    private fun JsonObject.arrayOrNull(key: String): JsonArray? = this[key] as? JsonArray

    companion object {
        const val DEFAULT_BASE_URL = "https://api.schwabapi.com"
        private val CALLBACK_SCHEME = if (BuildConfig.LAB_BUILD) "gildstep-lab" else "gildstep"
        val DEFAULT_REDIRECT_URI = "$CALLBACK_SCHEME://schwab/callback"
        const val PREFS_NAME = "gildstep_schwab_secrets"

        private const val SCHWAB_ALLOWED_HOST = "api.schwabapi.com"
        private const val DEFAULT_TRANSACTION_TYPES =
            "TRADE,DIVIDEND_OR_INTEREST,RECEIVE_AND_DELIVER,ACH_RECEIPT,ACH_DISBURSEMENT,WIRE_IN,WIRE_OUT"
        private const val TOKEN_EXPIRY_BUFFER_MS = 60_000L
        private const val OAUTH_STATE_TTL_MS = 15 * 60_000L
        private const val PREVIEW_TTL_MS = 120_000L
        private const val DEFAULT_EXPIRES_IN_SEC = 1_800L
        private const val MAX_RESPONSE_BYTES = 15 * 1024 * 1024
        private const val MAX_CALLBACK_URI_LENGTH = 8_192
        private const val MAX_AUTH_CODE_LENGTH = 4_096
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        private const val KEY_CLIENT_ID = "schwab_client_id_enc"
        private const val KEY_CLIENT_SECRET = "schwab_client_secret_enc"
        private const val KEY_REDIRECT_URI = "schwab_redirect_uri_enc"
        private const val KEY_ACCESS_TOKEN = "schwab_access_token_enc"
        private const val KEY_REFRESH_TOKEN = "schwab_refresh_token_enc"
        private const val KEY_ACCOUNT_HASH = "schwab_account_hash_enc"
        private const val KEY_ACCOUNT_LABEL = "schwab_account_label_enc"
        private const val KEY_EXPIRES_AT_MS = "schwab_expires_at_ms_enc"
        private const val KEY_PENDING_OAUTH_STATE = "schwab_pending_oauth_state_enc"
        private const val KEY_PENDING_OAUTH_STATE_AT_MS = "schwab_pending_oauth_state_at_ms_enc"
    }
}
