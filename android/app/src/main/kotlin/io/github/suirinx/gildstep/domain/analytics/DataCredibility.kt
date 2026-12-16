package io.github.suirinx.gildstep.domain.analytics

import kotlinx.serialization.Serializable

/**
 * Unified credibility quality tier shared across quotes, FX, QDII estimates,
 * market intel, calendar events, and backtest historical series (P0-08).
 *
 * Honesty redline:
 * - [UNAVAILABLE] must be used whenever live/verified inputs are missing; never
 *   fabricate fallback numbers or pretend stale/unverified values are live.
 */
@Serializable
enum class DataQuality {
    CONFIRMED,
    REALTIME_ESTIMATE,
    DELAYED,
    CACHED,
    PARTIAL,
    UNAVAILABLE,
}

/**
 * Canonical provenance & freshness metadata attached to market radar, QDII estimate,
 * quota, calendar, and backtest payloads.
 */
@Serializable
data class DataCredibility(
    val source: String,
    val sourceUrl: String? = null,
    val observedAt: String? = null,
    val publishedAt: String? = null,
    val fetchedAt: String? = null,
    val effectiveDate: String? = null,
    val firstAvailableAt: String? = null,
    val dataQuality: DataQuality,
    val coverageBps: Int? = null,
    val currency: String? = null,
    val methodology: String? = null,
    val modelVersion: String? = null,
    val unavailableReasonZh: String? = null,
    val unavailableReasonEn: String? = null,
) {
    fun displayUnavailableReason(isZh: Boolean): String? =
        if (isZh) unavailableReasonZh else unavailableReasonEn
}
