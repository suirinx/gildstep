package io.github.suirinx.gildstep.sync.transports

import android.content.SharedPreferences
import androidx.core.content.edit
import io.github.suirinx.gildstep.BuildConfig
import io.github.suirinx.gildstep.security.KeystoreResult
import io.github.suirinx.gildstep.security.KeystoreVaultKeyWrapper
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.IOException
import java.net.URLEncoder
import java.security.MessageDigest
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request

@Serializable
data class GoogleDriveTokenBundle(
    val accessToken: String,
    val refreshToken: String? = null,
    val expiresAtEpochSec: Long,
    val grantedScopes: List<String> = listOf(GoogleDriveOAuthManager.SCOPE_APPDATA),
    val clientId: String,
)

data class PkceAuthRequest(
    val authorizeUrl: String,
    val codeVerifier: String,
    val codeChallenge: String,
    val state: String,
    val redirectUri: String,
    val requestedScopes: List<String>,
)

interface GoogleDriveSecretStore {
    fun loadEncrypted(key: String): String?
    fun saveEncrypted(key: String, value: String)
    fun remove(key: String)
}

class SharedPrefsGoogleDriveSecretStore(
    private val prefs: SharedPreferences,
) : GoogleDriveSecretStore {
    override fun loadEncrypted(key: String): String? = prefs.getString(key, null)
    override fun saveEncrypted(key: String, value: String) {
        prefs.edit { putString(key, value) }
    }

    override fun remove(key: String) {
        prefs.edit { remove(key) }
    }
}

class InMemoryGoogleDriveSecretStore : GoogleDriveSecretStore {
    private val map = linkedMapOf<String, String>()
    override fun loadEncrypted(key: String): String? = map[key]
    override fun saveEncrypted(key: String, value: String) {
        map[key] = value
    }

    override fun remove(key: String) {
        map.remove(key)
    }
}

/**
 * Android OAuth 2.0 PKCE Manager for Google Drive Sync (Task 14-android & Spec §5.4):
 * - Injects `BuildConfig.GDRIVE_OAUTH_CLIENT_ID_ANDROID` (or explicit user BYO Android Client ID).
 * - NEVER embeds a client secret and NEVER spoofs Desktop's OAuth Client ID.
 * - When `effectiveClientId` is blank in an unconfigured prebuilt APK, [isClientIdConfigured] is
 *   honestly `false` so UI directs users to Tailscale / LAN / WebDAV / SAF (or BYO Android Client ID).
 * - Strictly Fail-Closed: tokens are encrypted via [KeystoreVaultKeyWrapper] — NEVER persisted in plaintext.
 * - Default scope is strictly `drive.appdata`; `drive.file` is incremental opt-in ONLY for explicit `.gsbackup` export.
 */
class GoogleDriveOAuthManager(
    private val keyWrapper: KeystoreVaultKeyWrapper,
    private val secretStore: GoogleDriveSecretStore,
    private val buildConfigClientId: String = BuildConfig.GDRIVE_OAUTH_CLIENT_ID_ANDROID,
    private val authEndpoint: String = DEFAULT_AUTH_ENDPOINT,
    private val tokenEndpoint: String = DEFAULT_TOKEN_ENDPOINT,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.GOOGLE_DRIVE_POLICY),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    fun getByoClientId(): String? {
        val wrapped = secretStore.loadEncrypted(KEY_BYO_CLIENT_ID) ?: return null
        return when (val r = keyWrapper.unwrapSecretString(wrapped)) {
            is KeystoreResult.Ok -> r.value.trim().takeIf { it.isNotEmpty() }
            is KeystoreResult.Unavailable -> null
        }
    }

    fun setByoClientId(clientId: String) {
        val trimmed = clientId.trim()
        if (trimmed.isEmpty()) {
            secretStore.remove(KEY_BYO_CLIENT_ID)
            return
        }
        require(!trimmed.contains("desktop", ignoreCase = true)) {
            "Android OAuth must use an Android OAuth Client ID (never spoof Desktop Client ID)"
        }
        when (val wrapped = keyWrapper.wrapSecretString(trimmed)) {
            is KeystoreResult.Ok -> secretStore.saveEncrypted(KEY_BYO_CLIENT_ID, wrapped.value)
            is KeystoreResult.Unavailable -> throw SyncTransportException(
                SyncTransportErrorCode.LOCKED,
                "Keystore unavailable; cannot store BYO OAuth Client ID safely: ${wrapped.reason}",
                retryable = false,
            )
        }
    }

    val effectiveClientId: String
        get() = getByoClientId()?.takeIf { it.isNotBlank() } ?: buildConfigClientId.trim()

    val isClientIdConfigured: Boolean
        get() = effectiveClientId.isNotBlank()

    val isUsingByoClientId: Boolean
        get() = !getByoClientId().isNullOrBlank()

    /**
     * Builds a PKCE S256 OAuth 2.0 authorization request for Android Custom Tab / AppAuth.
     */
    fun buildPkceAuthRequest(
        redirectUri: String = defaultAndroidRedirectUri(),
        includeDriveFileExportScope: Boolean = false,
    ): PkceAuthRequest {
        val cid = requireConfiguredClientId()
        assertPolicyUrl(authEndpoint)

        val verifier = SyncCrypto.b64UrlEncode(SyncCrypto.randomBytes(32))
        val challenge = SyncCrypto.b64UrlEncode(
            MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)),
        )
        val state = SyncCrypto.b64UrlEncode(SyncCrypto.randomBytes(16))
        val scopes = buildList {
            add(SCOPE_APPDATA)
            if (includeDriveFileExportScope) add(SCOPE_DRIVE_FILE)
        }

        val params = listOf(
            "client_id" to cid,
            "redirect_uri" to redirectUri,
            "response_type" to "code",
            "scope" to scopes.joinToString(" "),
            "code_challenge" to challenge,
            "code_challenge_method" to "S256",
            "state" to state,
            "access_type" to "offline",
            "include_granted_scopes" to "true",
            "prompt" to "consent",
        ).joinToString("&") { (k, v) ->
            "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
        }

        return PkceAuthRequest(
            authorizeUrl = "$authEndpoint?$params",
            codeVerifier = verifier,
            codeChallenge = challenge,
            state = state,
            redirectUri = redirectUri,
            requestedScopes = scopes,
        )
    }

    suspend fun exchangeAuthorizationCode(
        code: String,
        codeVerifier: String,
        redirectUri: String = defaultAndroidRedirectUri(),
    ): GoogleDriveTokenBundle = withContext(Dispatchers.IO) {
        val cid = requireConfiguredClientId()
        assertPolicyUrl(tokenEndpoint)

        val form = FormBody.Builder()
            .add("client_id", cid)
            .add("code", code)
            .add("code_verifier", codeVerifier)
            .add("redirect_uri", redirectUri)
            .add("grant_type", "authorization_code")
            .build()

        val respObj = executeTokenPost(form)
        val accessToken = respObj["access_token"]?.jsonPrimitive?.content
            ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "OAuth token response missing access_token", retryable = false)
        val refreshToken = respObj["refresh_token"]?.jsonPrimitive?.content
        val expiresIn = respObj["expires_in"]?.jsonPrimitive?.longOrNull ?: 3600L
        val scopes = respObj["scope"]?.jsonPrimitive?.content
            ?.split(' ')?.filter { it.isNotBlank() }
            ?: listOf(SCOPE_APPDATA)

        val bundle = GoogleDriveTokenBundle(
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresAtEpochSec = nowProvider().epochSecond + expiresIn,
            grantedScopes = scopes,
            clientId = cid,
        )
        saveTokens(bundle)
        bundle
    }

    suspend fun getValidAccessToken(forceRefresh: Boolean = false): String {
        val current = loadTokens()
            ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "Google Drive not signed in", retryable = false)
        val nowSec = nowProvider().epochSecond
        if (!forceRefresh && current.expiresAtEpochSec > nowSec + 60L) {
            return current.accessToken
        }
        return refreshAccessToken(current).accessToken
    }

    suspend fun refreshAccessToken(current: GoogleDriveTokenBundle? = loadTokens()): GoogleDriveTokenBundle =
        withContext(Dispatchers.IO) {
            val bundle = current
                ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "No Google Drive session to refresh", retryable = false)
            val refresh = bundle.refreshToken
                ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REVOKED, "Refresh token missing; sign in again", retryable = false)
            val cid = bundle.clientId.ifBlank { requireConfiguredClientId() }
            assertPolicyUrl(tokenEndpoint)

            val form = FormBody.Builder()
                .add("client_id", cid)
                .add("refresh_token", refresh)
                .add("grant_type", "refresh_token")
                .build()

            val respObj = executeTokenPost(form)
            val accessToken = respObj["access_token"]?.jsonPrimitive?.content
                ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REVOKED, "OAuth refresh failed", retryable = false)
            val expiresIn = respObj["expires_in"]?.jsonPrimitive?.longOrNull ?: 3600L
            val scopes = respObj["scope"]?.jsonPrimitive?.content
                ?.split(' ')?.filter { it.isNotBlank() }
                ?: bundle.grantedScopes

            val updated = bundle.copy(
                accessToken = accessToken,
                expiresAtEpochSec = nowProvider().epochSecond + expiresIn,
                grantedScopes = scopes,
            )
            saveTokens(updated)
            updated
        }

    fun hasDriveFileScope(): Boolean {
        val tokens = loadTokens() ?: return false
        return SCOPE_DRIVE_FILE in tokens.grantedScopes
    }

    fun loadTokens(): GoogleDriveTokenBundle? {
        val wrapped = secretStore.loadEncrypted(KEY_TOKENS) ?: return null
        return when (val unwrapped = keyWrapper.unwrapSecretString(wrapped)) {
            is KeystoreResult.Ok -> runCatching {
                json.decodeFromString(GoogleDriveTokenBundle.serializer(), unwrapped.value)
            }.getOrNull()
            is KeystoreResult.Unavailable -> null
        }
    }

    fun saveTokens(bundle: GoogleDriveTokenBundle) {
        val raw = json.encodeToString(GoogleDriveTokenBundle.serializer(), bundle)
        when (val wrapped = keyWrapper.wrapSecretString(raw)) {
            is KeystoreResult.Ok -> secretStore.saveEncrypted(KEY_TOKENS, wrapped.value)
            is KeystoreResult.Unavailable -> throw SyncTransportException(
                SyncTransportErrorCode.LOCKED,
                "Keystore unavailable; refusing plaintext OAuth token storage: ${wrapped.reason}",
                retryable = false,
            )
        }
    }

    fun clearSession() {
        secretStore.remove(KEY_TOKENS)
    }

    /**
     * Computes Google's native Android reverse-client-ID redirect URI (`com.googleusercontent.apps.<id>:/oauth2redirect`).
     */
    fun defaultAndroidRedirectUri(): String {
        val cid = effectiveClientId
        val prefix = cid.substringBefore(".apps.googleusercontent.com", cid)
        return "com.googleusercontent.apps.$prefix:/oauth2redirect"
    }

    private fun requireConfiguredClientId(): String {
        val cid = effectiveClientId
        if (cid.isBlank()) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "Google Drive OAuth Client ID is not configured in this build. Use Tailscale/LAN/WebDAV/SAF or configure a BYO Android Client ID.",
                retryable = false,
            )
        }
        return cid
    }

    private fun executeTokenPost(form: FormBody): kotlinx.serialization.json.JsonObject {
        val req = Request.Builder().url(tokenEndpoint).post(form).build()
        val resp = try {
            client.newCall(req).execute()
        } catch (e: IOException) {
            throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "OAuth network error: ${e.message}", retryable = true, cause = e)
        }
        return resp.use { r ->
            if (r.code in 300..399) {
                throw SyncTransportException(SyncTransportErrorCode.REDIRECT_BLOCKED, "3xx redirect blocked on Google OAuth", httpStatus = r.code, retryable = false)
            }
            val text = r.body?.string().orEmpty()
            val obj = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
            if (!r.isSuccessful || obj == null) {
                val err = obj?.get("error")?.jsonPrimitive?.content.orEmpty()
                val mapped = when {
                    err == "invalid_grant" || r.code == 400 || r.code == 401 -> SyncTransportErrorCode.AUTH_REVOKED
                    r.code == 429 -> SyncTransportErrorCode.RATE_LIMITED
                    r.code >= 500 -> SyncTransportErrorCode.SERVER_ERROR
                    else -> SyncTransportErrorCode.AUTH_REQUIRED
                }
                throw SyncTransportException(mapped, "OAuth token error ($err / HTTP ${r.code})", httpStatus = r.code)
            }
            obj
        }
    }

    private fun assertPolicyUrl(url: String) {
        try {
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.GOOGLE_DRIVE_POLICY, url, validationOptions)
        } catch (e: NetworkPolicyViolationException) {
            throw SyncTransportException(SyncTransportErrorCode.POLICY_VIOLATION, e.message, retryable = false, cause = e)
        }
    }

    companion object {
        const val SCOPE_APPDATA = "https://www.googleapis.com/auth/drive.appdata"
        const val SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file"
        const val DEFAULT_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
        const val DEFAULT_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
        private const val KEY_TOKENS = "gdrive_oauth_tokens_v1"
        private const val KEY_BYO_CLIENT_ID = "gdrive_byo_android_client_id_v1"
    }
}
