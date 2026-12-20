package io.github.suirinx.gildstep.sync

import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

data class ValidatedDirectPeerTarget(
    val config: SyncTransportConfigRecord,
    val transportId: String,
    val endpointUrl: String,
    val serverDeviceId: String,
    val peerDevice: TrustedDeviceRecord,
    val peerEd25519PubB64: String,
)

sealed interface DirectPeerEligibility {
    data class Eligible(val target: ValidatedDirectPeerTarget) : DirectPeerEligibility
    data class Ineligible(
        val reason: String, // "disabled" | "invalid_endpoint" | "missing_peer_id" | "revoked" | "inactive" | "key_mismatch"
        val endpointUrl: String?,
        val serverDeviceId: String?,
        val peerDevice: TrustedDeviceRecord?,
    ) : DirectPeerEligibility
}

/**
 * Single authoritative direct-peer (`tailscale` / `lan`) eligibility validator shared across:
 * - `SyncSettingsScreen` hero card & per-destination rows
 * - `SyncViewModel` manual `syncDirectPeerNow`
 * - `SyncWorker` background sync
 *
 * Strictly enforces:
 * 1. `cfg.enabled == true`
 * 2. `cfg.transportId in ("tailscale", "lan")` with non-blank `endpointUrl`
 * 3. Non-blank `serverDeviceId` matching an exact `active` [TrustedDeviceRecord]
 * 4. Non-blank pinned `peerEd25519PubB64` matching that exact active device's public key
 *    (NEVER falls back to an unrelated active device or orphan cached key).
 */
object DirectPeerTargetValidator {

    private val json = Json { ignoreUnknownKeys = true }

    fun normalizeEndpoint(raw: String): String = raw.trim().trimEnd('/')

    fun evaluate(
        cfg: SyncTransportConfigRecord,
        trustedDevices: List<TrustedDeviceRecord>,
    ): DirectPeerEligibility {
        if (cfg.transportId != "tailscale" && cfg.transportId != "lan") {
            return DirectPeerEligibility.Ineligible("unsupported_transport", null, null, null)
        }
        val cfgObj = runCatching { json.parseToJsonElement(cfg.configJson).jsonObject }.getOrNull()
        val rawEndpoint = cfgObj?.get("endpointUrl")?.jsonPrimitive?.content?.trim().orEmpty()
        val endpoint = normalizeEndpoint(rawEndpoint)
        val serverDeviceId = cfgObj?.get("serverDeviceId")?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotBlank() }
        val pinnedPub = cfgObj?.get("peerEd25519PubB64")?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotBlank() }
        val exactPeer = serverDeviceId?.let { id -> trustedDevices.firstOrNull { it.deviceId == id } }

        if (!cfg.enabled) {
            return DirectPeerEligibility.Ineligible("disabled", endpoint.takeIf { it.isNotBlank() }, serverDeviceId, exactPeer)
        }
        if (endpoint.isBlank()) {
            return DirectPeerEligibility.Ineligible("invalid_endpoint", null, serverDeviceId, exactPeer)
        }
        if (serverDeviceId == null) {
            return DirectPeerEligibility.Ineligible("missing_peer_id", endpoint, null, null)
        }
        if (exactPeer == null) {
            return DirectPeerEligibility.Ineligible("inactive", endpoint, serverDeviceId, null)
        }
        if (exactPeer.status != "active" || cfg.lastErrorCode == "DEVICE_REVOKED") {
            return DirectPeerEligibility.Ineligible("revoked", endpoint, serverDeviceId, exactPeer)
        }
        val activePub = exactPeer.ed25519PublicKeyB64.trim()
        if (activePub.isBlank() || pinnedPub.isNullOrBlank() || pinnedPub != activePub) {
            return DirectPeerEligibility.Ineligible("key_mismatch", endpoint, serverDeviceId, exactPeer)
        }
        return DirectPeerEligibility.Eligible(
            ValidatedDirectPeerTarget(
                config = cfg,
                transportId = cfg.transportId,
                endpointUrl = endpoint,
                serverDeviceId = serverDeviceId,
                peerDevice = exactPeer,
                peerEd25519PubB64 = activePub,
            ),
        )
    }

    fun resolveEligibleForEndpoint(
        transportId: String,
        endpointUrl: String,
        configs: List<SyncTransportConfigRecord>,
        trustedDevices: List<TrustedDeviceRecord>,
    ): ValidatedDirectPeerTarget? {
        val targetEndpoint = normalizeEndpoint(endpointUrl)
        if (targetEndpoint.isBlank()) return null
        return configs
            .asSequence()
            .filter { it.transportId == transportId }
            .sortedByDescending { it.updatedAt }
            .mapNotNull { cfg ->
                (evaluate(cfg, trustedDevices) as? DirectPeerEligibility.Eligible)?.target
            }
            .firstOrNull { it.endpointUrl == targetEndpoint }
    }

    /**
     * Re-validates a queued direct-peer transport immediately before executing network handshakes
     * inside `SyncCoordinator.executionMutex` against freshly read SQLite configs and trusted devices.
     * Requires exact match on transport channel, normalized endpoint, non-blank `serverDeviceId`,
     * active trusted device status, and pinned Ed25519 public key.
     */
    fun resolveEligibleForTarget(
        transportId: String,
        endpointUrl: String,
        expectedServerDeviceId: String?,
        expectedPeerEd25519PubB64: String?,
        configs: List<SyncTransportConfigRecord>,
        trustedDevices: List<TrustedDeviceRecord>,
    ): ValidatedDirectPeerTarget? {
        val targetEndpoint = normalizeEndpoint(endpointUrl)
        val expectedId = expectedServerDeviceId?.trim().orEmpty()
        val expectedPub = expectedPeerEd25519PubB64?.trim().orEmpty()
        if (targetEndpoint.isBlank() || expectedId.isBlank() || expectedPub.isBlank()) return null
        return configs
            .asSequence()
            .filter { it.transportId == transportId }
            .sortedByDescending { it.updatedAt }
            .mapNotNull { cfg ->
                (evaluate(cfg, trustedDevices) as? DirectPeerEligibility.Eligible)?.target
            }
            .firstOrNull {
                it.endpointUrl == targetEndpoint &&
                    it.serverDeviceId == expectedId &&
                    it.peerEd25519PubB64 == expectedPub
            }
    }
}
