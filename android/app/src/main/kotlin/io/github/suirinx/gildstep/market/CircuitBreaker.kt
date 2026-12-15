package io.github.suirinx.gildstep.market

import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

enum class CircuitState {
    CLOSED,
    OPEN,
    HALF_OPEN,
}

/**
 * Per-source Circuit Breaker for real-time market quote & FX providers (Spec §5.5).
 * Opens after [failureThreshold] consecutive failures and allows a half-open probe after [cooldownMs].
 */
class CircuitBreaker(
    private val failureThreshold: Int = 3,
    private val cooldownMs: Long = 60_000L,
    private val nowMsProvider: () -> Long = { Instant.now().toEpochMilli() },
) {
    private data class SourceStatus(
        var consecutiveFailures: Int = 0,
        var openedAtMs: Long? = null,
    )

    private val statuses = ConcurrentHashMap<String, SourceStatus>()

    fun state(source: String): CircuitState {
        val st = statuses[source] ?: return CircuitState.CLOSED
        val openedAt = st.openedAtMs ?: return CircuitState.CLOSED
        val elapsed = nowMsProvider() - openedAt
        return if (elapsed >= cooldownMs) CircuitState.HALF_OPEN else CircuitState.OPEN
    }

    fun allowRequest(source: String): Boolean = state(source) != CircuitState.OPEN

    fun recordSuccess(source: String) {
        statuses[source] = SourceStatus(consecutiveFailures = 0, openedAtMs = null)
    }

    fun recordFailure(source: String) {
        val st = statuses.computeIfAbsent(source) { SourceStatus() }
        synchronized(st) {
            st.consecutiveFailures += 1
            if (st.consecutiveFailures >= failureThreshold) {
                st.openedAtMs = nowMsProvider()
            }
        }
    }

    fun reset(source: String? = null) {
        if (source == null) statuses.clear() else statuses.remove(source)
    }
}
