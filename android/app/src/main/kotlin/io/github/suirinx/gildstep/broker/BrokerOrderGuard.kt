package io.github.suirinx.gildstep.broker

import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

/**
 * The process shares one guard. Persist only a boolean before routing a live order,
 * so a crash, timeout or app lock cannot make an unknown outcome look retryable.
 */
internal class BrokerOrderGuard(private val prefs: SharedPreferences) {
    private val key = "awaiting_broker_check"
    private val _needsCheck = MutableStateFlow(prefs.getBoolean(key, false))
    val needsCheck = _needsCheck.asStateFlow()
    private var active = false

    @Synchronized
    private fun begin() {
        if (active || _needsCheck.value) unknownOrderOutcome()
        if (!prefs.edit().putBoolean(key, true).commit()) {
            _needsCheck.value = true
            throw BrokerApiException("ORDER_STORAGE_UNAVAILABLE", "Cannot save order status")
        }
        active = true
    }

    @Synchronized
    private fun finish(acknowledged: Boolean) {
        active = false
        _needsCheck.value = !acknowledged || !prefs.edit().remove(key).commit()
    }

    @Synchronized
    fun acknowledge() {
        if (!active && _needsCheck.value) finish(acknowledged = true)
    }

    suspend fun <T> dispatch(
        confirmed: (T) -> Boolean,
        submit: suspend () -> T,
    ): T = withContext(Dispatchers.IO) {
        begin()
        var acknowledged = false
        try {
            currentCoroutineContext().ensureActive()
            val result = submit()
            currentCoroutineContext().ensureActive()
            acknowledged = confirmed(result)
            result
        } catch (e: BrokerReadOnlyLockedException) {
            acknowledged = true
            throw e
        } catch (e: BrokerApiException) {
            // These are explicit rejections or known local pre-flight stops.
            acknowledged = e.errorCode in setOf(
                "IBKR_ORDER_REJECTED", "UNAUTHORIZED", "FORBIDDEN", "IBKR_AUTH_REQUIRED",
                "RATE_LIMITED", "IBKR_HTTP_429", "INVALID_ORDER", "INVALID_ORDER_ID",
                "ORDER_NOT_FOUND", "ORDER_NOT_CANCELLABLE", "ORDER_VERIFY_FAILED", "DISABLED_BY_USER",
                "OAUTH2_DIRECT_UNVERIFIED", "SESSION_ENDPOINT_CHANGED", "ORDER_CONID_MISSING",
            )
            throw e
        } finally {
            finish(acknowledged)
        }
    }
}
