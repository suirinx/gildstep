package io.github.suirinx.gildstep.sync.transports

import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import okhttp3.OkHttpClient

/**
 * Task 15-android: Tailscale Private Direct Sync Transport (`TailscalePolicy`).
 *
 * Strictly allows ONLY:
 * - Tailscale IPv4 CGNAT `100.64.0.0/10`
 * - Tailscale IPv6 ULA `fd7a:115c:a1e0::/48`
 * - Tailscale MagicDNS / Serve HTTPS `.ts.net` endpoints
 * - Optional `allowServeLoopback` for local integration tests
 *
 * Layers full mutual Ed25519/X25519 authentication + `GSOP1` E2EE over Tailscale WireGuard,
 * never routes through system HTTP proxy, never follows redirects, and fails cleanly with
 * retryable `NETWORK_ERROR` when Tailscale disconnects so local offline ledger work never blocks.
 */
class TailscaleTransport(
    rawBaseUrl: String,
    peerServerEd25519PublicKeyB64: String? = null,
    expectedServerDeviceId: String? = null,
    validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.TAILSCALE_POLICY),
    nowProvider: () -> Instant = { Instant.now() },
) : DirectHttpTransport(
    id = "tailscale",
    policy = NetworkPolicyId.TAILSCALE_POLICY,
    rawBaseUrl = rawBaseUrl,
    peerServerEd25519PublicKeyB64 = peerServerEd25519PublicKeyB64,
    expectedServerDeviceId = expectedServerDeviceId,
    validationOptions = validationOptions,
    client = client,
    nowProvider = nowProvider,
)
