package io.github.suirinx.gildstep.sync

import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.net.Inet6Address
import java.net.InetAddress
import java.net.Proxy
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

enum class NetworkPolicyId {
    MARKET_DATA_POLICY,
    MARKET_QUOTE_POLICY,
    MARKET_INTEL_POLICY,
    GOOGLE_DRIVE_POLICY,
    TAILSCALE_POLICY,
    LOCAL_LAN_POLICY,
    WEBDAV_POLICY,
    S3_COMPATIBLE_POLICY,
    AI_PROVIDER_POLICY,
    BROKER_API_POLICY,
}

class NetworkPolicyViolationException(
    val policy: NetworkPolicyId,
    override val message: String,
) : SecurityException(message)

data class PolicyValidationOptions(
    val allowLoopbackForTest: Boolean = false,
    val allowServeLoopback: Boolean = false,
    val allowPlaintextLanHttp: Boolean = false,
    val allowPrivateOllamaHttp: Boolean = false,
)

/**
 * Six strictly isolated network silos matching Desktop `NetworkPolicies.ts` and Spec §5.2:
 * 1. `MARKET_DATA_POLICY` — public quote/FX hosts ONLY, zero sync/OAuth credentials
 * 2. `GOOGLE_DRIVE_POLICY` — `googleapis.com` / `accounts.google.com` HTTPS ONLY
 * 3. `TAILSCALE_POLICY` — `100.64.0.0/10`, `fd7a:115c:a1e0::/48`, HTTPS `.ts.net` ONLY; NO proxy, NO redirects
 * 4. `LOCAL_LAN_POLICY` — RFC1918 / ULA / `.local` ONLY; NO proxy, NO redirects
 * 5. `WEBDAV_POLICY` — HTTPS (or explicit LAN opt-in), NO URL credentials, NO 3xx redirects, credential scope binding
 * 6. `AI_PROVIDER_POLICY` — explicit user-configured HTTPS endpoint ONLY
 */
object NetworkPolicies {

    private val GOOGLE_DRIVE_ALLOWED_HOSTS = setOf(
        "www.googleapis.com",
        "oauth2.googleapis.com",
        "accounts.google.com",
    )

    private val BROKER_API_ALLOWED_HOSTS = setOf(
        "api.schwabapi.com",
        "api.ibkr.com",
        "ndcdyn.interactivebrokers.com",
        "gdcdyn.interactivebrokers.com",
    )

    private val MARKET_QUOTE_ALLOWED_HOSTS = setOf(
        "push2.eastmoney.com",
        "push2his.eastmoney.com",
        "searchapi.eastmoney.com",
        "fundsuggest.eastmoney.com",
        "api.fund.eastmoney.com",
        "fundf10.eastmoney.com",
        "fundmobapi.eastmoney.com",
        "smartbox.gtimg.cn",
        "qt.gtimg.cn",
        "web.ifzq.gtimg.cn",
        "query1.finance.yahoo.com",
        "query2.finance.yahoo.com",
        "www.okx.com",
        "api.binance.com",
        "api.coingecko.com",
        "api.frankfurter.app",
        "open.er-api.com",
    )

    private val MARKET_INTEL_ALLOWED_HOSTS = setOf(
        "production.dataviz.cnn.io",
        "api.alternative.me",
        "zhibo.sina.com.cn",
        "gamma-api.polymarket.com",
        "clob.polymarket.com",
        "data.sec.gov",
        "www.sec.gov",
        "www.federalreserve.gov",
        "api.nasdaq.com",
        "finnhub.io",
        "query1.finance.yahoo.com",
        "query2.finance.yahoo.com",
        "feeds.finance.yahoo.com",
        "np-listapi.eastmoney.com",
        "api.fund.eastmoney.com",
        "fundf10.eastmoney.com",
        "api.mymemory.translated.net",
        "translate.googleapis.com",
        "disclosures-clerk.house.gov",
        "efdsearch.senate.gov",
    )

    fun assertOutboundUrl(
        policy: NetworkPolicyId,
        rawUrl: String,
        options: PolicyValidationOptions = PolicyValidationOptions(),
    ): URI {
        val uri = try {
            URI(rawUrl.trim())
        } catch (e: Exception) {
            throw NetworkPolicyViolationException(policy, "Malformed URL: $rawUrl")
        }
        val scheme = uri.scheme?.lowercase() ?: throw NetworkPolicyViolationException(policy, "Missing URL scheme")
        val rawHost = uri.host?.lowercase()?.trim('[', ']')
            ?: throw NetworkPolicyViolationException(policy, "Missing URL host")

        if (!uri.userInfo.isNullOrEmpty()) {
            throw NetworkPolicyViolationException(policy, "URL-embedded credentials are strictly forbidden under $policy")
        }
        if (rawHost == "0.0.0.0" || rawHost == "::") {
            throw NetworkPolicyViolationException(policy, "Wildcard address $rawHost is forbidden")
        }

        when (policy) {
            NetworkPolicyId.GOOGLE_DRIVE_POLICY -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "GoogleDrivePolicy requires HTTPS")
                }
                if (rawHost !in GOOGLE_DRIVE_ALLOWED_HOSTS) {
                    throw NetworkPolicyViolationException(policy, "Host '$rawHost' is not allowlisted for GoogleDrivePolicy")
                }
            }

            NetworkPolicyId.TAILSCALE_POLICY -> {
                if ((options.allowLoopbackForTest || options.allowServeLoopback) && isLoopback(rawHost) &&
                    (scheme == "http" || scheme == "https")
                ) {
                    return uri
                }
                val isTsNet = rawHost.endsWith(".ts.net")
                val isTsIp = isTailscaleCgnatOrUla(rawHost)
                if (isTsNet) {
                    if (scheme != "https") {
                        throw NetworkPolicyViolationException(policy, "Tailscale *.ts.net endpoints require HTTPS")
                    }
                } else if (isTsIp) {
                    if (scheme != "http" && scheme != "https") {
                        throw NetworkPolicyViolationException(policy, "TailscalePolicy requires http or https")
                    }
                } else {
                    throw NetworkPolicyViolationException(
                        policy,
                        "Host '$rawHost' is outside TailscalePolicy (allowed: 100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net)",
                    )
                }
            }

            NetworkPolicyId.LOCAL_LAN_POLICY -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme != "http" && scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "LocalLanPolicy requires http or https")
                }
                val isPrivate = isPrivateLanHost(rawHost) || rawHost.endsWith(".local")
                if (!isPrivate) {
                    throw NetworkPolicyViolationException(policy, "Host '$rawHost' is outside LocalLanPolicy (RFC1918/ULA/.local only)")
                }
            }

            NetworkPolicyId.WEBDAV_POLICY -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme == "https") {
                    return uri
                }
                if (scheme == "http" && options.allowPlaintextLanHttp && isPrivateLanHost(rawHost)) {
                    return uri
                }
                throw NetworkPolicyViolationException(policy, "WebDavPolicy requires HTTPS (or explicit LAN HTTP opt-in)")
            }

            NetworkPolicyId.MARKET_DATA_POLICY,
            NetworkPolicyId.MARKET_QUOTE_POLICY,
            -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "MarketQuotePolicy requires HTTPS")
                }
                if (rawHost !in MARKET_QUOTE_ALLOWED_HOSTS) {
                    throw NetworkPolicyViolationException(policy, "Host '$rawHost' is not in MarketQuotePolicy allowlist")
                }
            }

            NetworkPolicyId.MARKET_INTEL_POLICY -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "MarketIntelPolicy requires HTTPS")
                }
                if (rawHost !in MARKET_INTEL_ALLOWED_HOSTS) {
                    throw NetworkPolicyViolationException(policy, "Host '$rawHost' is not in MarketIntelPolicy allowlist")
                }
            }

            NetworkPolicyId.S3_COMPATIBLE_POLICY -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "S3CompatiblePolicy strictly requires HTTPS")
                }
                if (isLinkLocalOrMetadata(rawHost) || isLoopback(rawHost) || isPrivateLanHost(rawHost)) {
                    throw NetworkPolicyViolationException(
                        policy,
                        "S3CompatiblePolicy blocks loopback, RFC1918, and link-local/metadata addresses ($rawHost)",
                    )
                }
            }

            NetworkPolicyId.AI_PROVIDER_POLICY -> {
                if (isLinkLocalOrMetadata(rawHost)) {
                    throw NetworkPolicyViolationException(
                        policy,
                        "AiProviderPolicy blocks link-local/metadata host '$rawHost'",
                    )
                }
                if (isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme == "http" && options.allowPrivateOllamaHttp &&
                    (isPrivateLanHost(rawHost) || isTailscaleCgnatOrUla(rawHost) || rawHost.endsWith(".local"))
                ) {
                    return uri
                }
                if (scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "AiProviderPolicy requires HTTPS (or loopback/explicit private Ollama)")
                }
            }

            NetworkPolicyId.BROKER_API_POLICY -> {
                if (options.allowLoopbackForTest && isLoopback(rawHost) && (scheme == "http" || scheme == "https")) {
                    return uri
                }
                if (scheme != "https") {
                    throw NetworkPolicyViolationException(policy, "BrokerApiPolicy requires HTTPS")
                }
                if (uri.port != -1 && uri.port != 443) {
                    throw NetworkPolicyViolationException(policy, "Custom ports are forbidden under BrokerApiPolicy")
                }
                if (rawHost !in BROKER_API_ALLOWED_HOSTS) {
                    throw NetworkPolicyViolationException(policy, "Host '$rawHost' is not allowlisted for BrokerApiPolicy")
                }
            }
        }
        return uri
    }

    /**
     * Computes strict WebDAV credential binding scope key (`scheme|host|port|username|basePath`)
     * so credentials can never be silently replayed against a different host/path.
     */
    fun computeWebDavCredentialBindingKey(baseUrl: String, username: String): String {
        val uri = URI(baseUrl.trim())
        val scheme = uri.scheme?.lowercase().orEmpty()
        val host = uri.host?.lowercase().orEmpty()
        val port = if (uri.port > 0) uri.port else if (scheme == "https") 443 else 80
        val path = (uri.path ?: "/").trimEnd('/').ifEmpty { "/" }
        return SyncCrypto.sha256Hex("$scheme|$host|$port|${username.trim()}|$path".toByteArray(Charsets.UTF_8))
    }

    // Per-silo lazily initialized base OkHttpClients preserving strict network-policy isolation
    // (zero cross-silo connection/proxy/cookie sharing) while consolidating redundant thread & connection pools!
    private val siloBaseClients = ConcurrentHashMap<NetworkPolicyId, OkHttpClient>()

    private fun canonicalSiloKey(policy: NetworkPolicyId): NetworkPolicyId = when (policy) {
        NetworkPolicyId.MARKET_QUOTE_POLICY -> NetworkPolicyId.MARKET_DATA_POLICY
        else -> policy
    }

    private fun baseClientFor(policy: NetworkPolicyId): OkHttpClient {
        val key = canonicalSiloKey(policy)
        return siloBaseClients.computeIfAbsent(key) { silo ->
            val builder = OkHttpClient.Builder()
                .retryOnConnectionFailure(false)
            when (silo) {
                NetworkPolicyId.LOCAL_LAN_POLICY,
                NetworkPolicyId.TAILSCALE_POLICY,
                -> {
                    // Direct peer silos: NEVER route through system HTTP proxy, NEVER auto-follow redirects
                    builder.proxy(Proxy.NO_PROXY)
                    builder.followRedirects(false)
                    builder.followSslRedirects(false)
                }

                NetworkPolicyId.WEBDAV_POLICY,
                NetworkPolicyId.S3_COMPATIBLE_POLICY,
                NetworkPolicyId.GOOGLE_DRIVE_POLICY,
                NetworkPolicyId.BROKER_API_POLICY,
                NetworkPolicyId.AI_PROVIDER_POLICY,
                -> {
                    // Strict zero-redirect policy prevents credential / API-key leakage across 3xx redirects
                    builder.followRedirects(false)
                    builder.followSslRedirects(false)
                }

                NetworkPolicyId.MARKET_DATA_POLICY,
                NetworkPolicyId.MARKET_QUOTE_POLICY,
                NetworkPolicyId.MARKET_INTEL_POLICY,
                -> {
                    builder.followRedirects(true)
                    builder.followSslRedirects(true)
                }
            }
            builder.build()
        }
    }

    /**
     * Derives an isolated `OkHttpClient` from the policy's shared per-silo base client,
     * preserving 100% network-policy isolation while reusing connection pools and HTTP/2 sockets.
     */
    fun buildClient(
        policy: NetworkPolicyId,
        connectTimeoutMs: Long = 10_000L,
        readTimeoutMs: Long = 20_000L,
    ): OkHttpClient = baseClientFor(policy).newBuilder()
        .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
        .writeTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
        .build()

    /**
     * Evicts idle keep-alive sockets across all isolated silos under Android `onTrimMemory`.
     */
    fun evictIdleConnections() {
        for (client in siloBaseClients.values) {
            runCatching { client.connectionPool.evictAll() }
        }
    }

    fun isLinkLocalOrMetadata(host: String): Boolean {
        val ipv4 = parseLiteralIpv4(host)
        if (ipv4 != null) {
            val b0 = ipv4[0].toInt() and 0xFF
            val b1 = ipv4[1].toInt() and 0xFF
            // 169.254.0.0/16 (AWS/GCP/Azure metadata & IPv4 link-local)
            return b0 == 169 && b1 == 254
        }
        if (host.contains(':')) {
            val addr = runCatching { InetAddress.getByName(host) }.getOrNull() as? Inet6Address ?: return false
            val b = addr.address
            val b0 = b[0].toInt() and 0xFF
            val b1 = b[1].toInt() and 0xFF
            // fe80::/10 IPv6 link-local
            return b0 == 0xFE && (b1 and 0xC0) == 0x80
        }
        return false
    }

    fun isLoopback(host: String): Boolean =
        host == "127.0.0.1" || host == "localhost" || host == "::1"

    fun isTailscaleCgnatOrUla(host: String): Boolean {
        val ipv4 = parseLiteralIpv4(host)
        if (ipv4 != null) {
            // 100.64.0.0/10 -> first octet 100, second octet 64..127
            val b0 = ipv4[0].toInt() and 0xFF
            val b1 = ipv4[1].toInt() and 0xFF
            return b0 == 100 && (b1 in 64..127)
        }
        if (host.contains(':')) {
            val addr = runCatching { InetAddress.getByName(host) }.getOrNull() as? Inet6Address ?: return false
            val b = addr.address
            // fd7a:115c:a1e0::/48
            return (b[0].toInt() and 0xFF) == 0xFD &&
                (b[1].toInt() and 0xFF) == 0x7A &&
                (b[2].toInt() and 0xFF) == 0x11 &&
                (b[3].toInt() and 0xFF) == 0x5C &&
                (b[4].toInt() and 0xFF) == 0xA1 &&
                (b[5].toInt() and 0xFF) == 0xE0
        }
        return false
    }

    fun isPrivateLanHost(host: String): Boolean {
        val ipv4 = parseLiteralIpv4(host)
        if (ipv4 != null) {
            val b0 = ipv4[0].toInt() and 0xFF
            val b1 = ipv4[1].toInt() and 0xFF
            return b0 == 10 ||
                (b0 == 172 && b1 in 16..31) ||
                (b0 == 192 && b1 == 168)
        }
        if (host.contains(':')) {
            val addr = runCatching { InetAddress.getByName(host) }.getOrNull() as? Inet6Address ?: return false
            val b0 = addr.address[0].toInt() and 0xFF
            // IPv6 ULA fc00::/7 (excluding Tailscale fd7a:115c:a1e0::/48)
            return (b0 and 0xFE) == 0xFC && !isTailscaleCgnatOrUla(host)
        }
        return false
    }

    private fun parseLiteralIpv4(host: String): ByteArray? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val out = ByteArray(4)
        for (i in 0 until 4) {
            val v = parts[i].toIntOrNull() ?: return null
            if (v !in 0..255) return null
            out[i] = v.toByte()
        }
        return out
    }
}
