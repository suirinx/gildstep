package io.github.suirinx.gildstep.market

import androidx.compose.runtime.Immutable
import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class QuoteRefreshOutcome(
    val refreshedQuotesCount: Int,
    val failedInstrumentIds: List<String>,
    val refreshedFxCount: Int,
    val unavailableFxPairs: List<String>,
    val completedAtUtc: String,
    val skippedDueToLockOrDebounce: Boolean = false,
    val errorMessage: String? = null,
)

@Immutable
data class MarketQuoteCoordinatorState(
    val isRefreshing: Boolean = false,
    val lastUpdatedAtUtc: String? = null,
    val lastFetchedQuotesCount: Int = 0,
    val lastFetchedFxCount: Int = 0,
    val anyMarketOpen: Boolean = false,
    val isOfflineOrCached: Boolean = false,
    val lastError: String? = null,
) {
    val lastRefreshAtUtc: String? get() = lastUpdatedAtUtc
    val pollingActive: Boolean get() = anyMarketOpen
}

/**
 * Lifecycle-aware live market quote & FX refresh coordinator (A14 / A15 / A16 / A21 / B12):
 * - Immediate async refresh after boot/unlock (cached prices render immediately with zero cold-start block)
 * - Refresh on `ON_RESUME` when cache is stale (> 45s)
 * - Immediate targeted single-instrument refresh right after adding a holding or recording a trade
 * - Foreground adaptive market-hours polling (configurable 15s/30s/60s/300s; pauses when backgrounded,
 *   locked, corrupted/read-only, or all held markets are closed)
 * - Triggers ONLY `marketRevision` (never forces full ledger event/account SQLite reloads!)
 */
class MarketQuoteCoordinator(
    private val scope: CoroutineScope,
    private val refreshAllQuotesFn: suspend () -> QuoteBatchRefreshReport,
    private val refreshSingleInstrumentFn: suspend (InstrumentIdentity, String) -> Unit,
    private val getRefreshIntervalSec: () -> Int,
    private val isBlockedOrLocked: () -> Boolean,
    private val getHeldMarkets: suspend () -> Set<String>,
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val _state = MutableStateFlow(MarketQuoteCoordinatorState())
    val state: StateFlow<MarketQuoteCoordinatorState> = _state.asStateFlow()

    private val foregrounded = AtomicBoolean(false)
    private val refreshingGuard = AtomicBoolean(false)
    private var pollingJob: Job? = null
    @Volatile
    private var lastRefreshEpochMs: Long = 0L

    fun onBootCompleted() {
        if (isBlockedOrLocked()) return
        triggerRefreshNow(force = true)
        if (foregrounded.get()) {
            startAdaptivePollingLoop()
        }
    }

    fun onAppForegrounded() {
        foregrounded.set(true)
        if (isBlockedOrLocked()) return
        val ageMs = nowProvider().toEpochMilli() - lastRefreshEpochMs
        if (ageMs >= STALE_ON_RESUME_MS) {
            triggerRefreshNow(force = false)
        }
        startAdaptivePollingLoop()
    }

    fun onAppBackgrounded() {
        foregrounded.set(false)
        pollingJob?.cancel()
        pollingJob = null
    }

    fun onAppUnlocked() {
        onBootCompleted()
    }

    fun refreshNow(force: Boolean = true) {
        triggerRefreshNow(force = force)
    }

    /**
     * Round 7 Wave 2: Suspending quote & FX refresh that genuinely awaits network completion
     * and returns exact refreshed/failed counts for Data Health Center repair workflows.
     */
    suspend fun refreshNowAndAwait(force: Boolean = true): QuoteRefreshOutcome = withContext(Dispatchers.IO) {
        if (isBlockedOrLocked()) {
            return@withContext QuoteRefreshOutcome(
                refreshedQuotesCount = 0,
                failedInstrumentIds = emptyList(),
                refreshedFxCount = 0,
                unavailableFxPairs = emptyList(),
                completedAtUtc = nowProvider().toString(),
                skippedDueToLockOrDebounce = true,
            )
        }
        val nowMs = nowProvider().toEpochMilli()
        if (!force && (nowMs - lastRefreshEpochMs) < MIN_DEBOUNCE_MS) {
            return@withContext QuoteRefreshOutcome(
                refreshedQuotesCount = _state.value.lastFetchedQuotesCount,
                failedInstrumentIds = emptyList(),
                refreshedFxCount = _state.value.lastFetchedFxCount,
                unavailableFxPairs = emptyList(),
                completedAtUtc = _state.value.lastUpdatedAtUtc ?: nowProvider().toString(),
                skippedDueToLockOrDebounce = true,
            )
        }
        // If a background refresh is already in flight, wait up to 4s for its slot when force=true
        var attempts = 0
        while (!refreshingGuard.compareAndSet(false, true)) {
            if (!force || attempts >= 40) {
                return@withContext QuoteRefreshOutcome(
                    refreshedQuotesCount = _state.value.lastFetchedQuotesCount,
                    failedInstrumentIds = emptyList(),
                    refreshedFxCount = _state.value.lastFetchedFxCount,
                    unavailableFxPairs = emptyList(),
                    completedAtUtc = _state.value.lastUpdatedAtUtc ?: nowProvider().toString(),
                    skippedDueToLockOrDebounce = true,
                )
            }
            delay(100L)
            attempts += 1
        }
        executeRefreshLocked()
    }

    fun triggerRefreshNow(force: Boolean = true) {
        if (isBlockedOrLocked()) return
        val nowMs = nowProvider().toEpochMilli()
        if (!force && (nowMs - lastRefreshEpochMs) < MIN_DEBOUNCE_MS) return
        if (!refreshingGuard.compareAndSet(false, true)) return

        scope.launch(Dispatchers.IO) {
            executeRefreshLocked()
        }
    }

    private suspend fun executeRefreshLocked(): QuoteRefreshOutcome {
        _state.value = _state.value.copy(isRefreshing = true, lastError = null)
        return try {
            val markets = runCatching { getHeldMarkets() }.getOrDefault(emptySet())
            val anyOpen = isAnyHeldMarketOpen(markets, nowProvider())
            val report = refreshAllQuotesFn()
            lastRefreshEpochMs = nowProvider().toEpochMilli()
            val fetchedAny = report.fetchedQuotes.isNotEmpty() || report.fetchedFx.isNotEmpty()
            val hadAttempts = fetchedAny || report.failedInstrumentIds.isNotEmpty() || report.unavailableFxPairs.isNotEmpty()
            _state.value = MarketQuoteCoordinatorState(
                isRefreshing = false,
                lastUpdatedAtUtc = if (fetchedAny) report.completedAtUtc else _state.value.lastUpdatedAtUtc,
                lastFetchedQuotesCount = report.fetchedQuotes.size,
                lastFetchedFxCount = report.fetchedFx.size,
                anyMarketOpen = anyOpen,
                isOfflineOrCached = hadAttempts && !fetchedAny,
                lastError = null,
            )
            QuoteRefreshOutcome(
                refreshedQuotesCount = report.fetchedQuotes.size,
                failedInstrumentIds = report.failedInstrumentIds,
                refreshedFxCount = report.fetchedFx.size,
                unavailableFxPairs = report.unavailableFxPairs,
                completedAtUtc = report.completedAtUtc,
            )
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                isRefreshing = false,
                isOfflineOrCached = true,
                lastError = e.message,
            )
            QuoteRefreshOutcome(
                refreshedQuotesCount = 0,
                failedInstrumentIds = emptyList(),
                refreshedFxCount = 0,
                unavailableFxPairs = emptyList(),
                completedAtUtc = nowProvider().toString(),
                errorMessage = e.message ?: e::class.simpleName,
            )
        } finally {
            refreshingGuard.set(false)
        }
    }

    /**
     * Immediately fetches a fresh quote + FX pair for a newly added holding or recorded trade
     * so the user sees live pricing right after commit instead of waiting for the next poll tick!
     */
    fun triggerTargetedRefresh(identity: InstrumentIdentity, baseCurrency: String) {
        if (isBlockedOrLocked()) return
        scope.launch(Dispatchers.IO) {
            runCatching {
                refreshSingleInstrumentFn(identity, baseCurrency)
                _state.value = _state.value.copy(
                    lastUpdatedAtUtc = nowProvider().toString(),
                    isOfflineOrCached = false,
                )
            }
        }
    }

    private fun startAdaptivePollingLoop() {
        pollingJob?.cancel()
        pollingJob = scope.launch(Dispatchers.IO) {
            while (isActive && foregrounded.get()) {
                val configuredSec = getRefreshIntervalSec().coerceIn(15, 300)
                delay(configuredSec * 1000L)
                if (!foregrounded.get() || isBlockedOrLocked()) continue

                val markets = runCatching { getHeldMarkets() }.getOrDefault(emptySet())
                if (markets.isEmpty()) continue
                val anyOpen = isAnyHeldMarketOpen(markets, nowProvider())
                _state.value = _state.value.copy(anyMarketOpen = anyOpen)
                if (anyOpen) {
                    triggerRefreshNow(force = false)
                }
            }
        }
    }

    companion object {
        private const val MIN_DEBOUNCE_MS = 3_000L
        private const val STALE_ON_RESUME_MS = 45_000L

        /**
         * Determines whether at least one held market is currently in active trading hours
         * (Crypto is 24/7; CN_A/CN_ETF, HK, US, JP, KR check standard local session hours).
         */
        fun isAnyHeldMarketOpen(markets: Set<String>, now: Instant = Instant.now()): Boolean {
            if (markets.isEmpty()) return false
            for (mkt in markets) {
                when (mkt.uppercase()) {
                    "CRYPTO", "GOLD_INTL" -> return true
                    "CN_A", "CN_ETF", "GOLD_CN" -> {
                        val zdt = ZonedDateTime.ofInstant(now, ZoneId.of("Asia/Shanghai"))
                        if (isWeekday(zdt.dayOfWeek)) {
                            val t = zdt.toLocalTime()
                            if ((t >= LocalTime.of(9, 15) && t <= LocalTime.of(11, 35)) ||
                                (t >= LocalTime.of(12, 55) && t <= LocalTime.of(15, 10))
                            ) return true
                        }
                    }
                    "HK" -> {
                        val zdt = ZonedDateTime.ofInstant(now, ZoneId.of("Asia/Hong_Kong"))
                        if (isWeekday(zdt.dayOfWeek)) {
                            val t = zdt.toLocalTime()
                            if ((t >= LocalTime.of(9, 15) && t <= LocalTime.of(12, 5)) ||
                                (t >= LocalTime.of(12, 55) && t <= LocalTime.of(16, 15))
                            ) return true
                        }
                    }
                    "US" -> {
                        val zdt = ZonedDateTime.ofInstant(now, ZoneId.of("America/New_York"))
                        if (isWeekday(zdt.dayOfWeek)) {
                            val t = zdt.toLocalTime()
                            // Includes US pre-market & after-hours window (04:00 - 20:00 ET)
                            if (t >= LocalTime.of(4, 0) && t <= LocalTime.of(20, 0)) return true
                        }
                    }
                    "JP" -> {
                        val zdt = ZonedDateTime.ofInstant(now, ZoneId.of("Asia/Tokyo"))
                        if (isWeekday(zdt.dayOfWeek)) {
                            val t = zdt.toLocalTime()
                            if (t >= LocalTime.of(8, 55) && t <= LocalTime.of(15, 35)) return true
                        }
                    }
                    "KR" -> {
                        val zdt = ZonedDateTime.ofInstant(now, ZoneId.of("Asia/Seoul"))
                        if (isWeekday(zdt.dayOfWeek)) {
                            val t = zdt.toLocalTime()
                            if (t >= LocalTime.of(8, 55) && t <= LocalTime.of(15, 35)) return true
                        }
                    }
                    "CN_OTC_FUND" -> {
                        // CN OTC fund evening NAV release window (19:00 - 23:00 CST) or CN/US trading
                        val zdt = ZonedDateTime.ofInstant(now, ZoneId.of("Asia/Shanghai"))
                        if (isWeekday(zdt.dayOfWeek)) {
                            val t = zdt.toLocalTime()
                            if (t >= LocalTime.of(9, 25) && t <= LocalTime.of(23, 0)) return true
                        }
                    }
                }
            }
            return false
        }

        private fun isWeekday(dow: DayOfWeek): Boolean =
            dow != DayOfWeek.SATURDAY && dow != DayOfWeek.SUNDAY
    }
}
