package io.github.suirinx.gildstep.broker

import android.annotation.SuppressLint
import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

/**
 * Minimal non-sensitive context persisted while an order outcome is awaiting broker verification.
 * Cleared completely once the user acknowledges verification at their broker.
 */
data class PendingBrokerOrderCheck(
    val broker: String = "",
    val maskedAccountSuffix: String = "",
    val timestampIso: String = "",
    val side: String = "",
    val symbol: String = "",
    val orderId: String? = null,
) {
    companion object {
        fun maskAccountSuffix(rawAccount: String?): String {
            val clean = rawAccount?.trim().orEmpty()
            if (clean.isEmpty()) return ""
            return if (clean.length <= 4) "****$clean" else "****${clean.takeLast(4)}"
        }
    }
}

/**
 * The process shares one guard. Persist a crash-safe marker (plus minimal non-sensitive metadata)
 * synchronously before routing a live order, so a crash, timeout or app lock cannot make an unknown
 * outcome look retryable.
 */
internal class BrokerOrderGuard(private val prefs: SharedPreferences) {
    private val key = "awaiting_broker_check"
    private val keyBroker = "awaiting_broker_check_broker"
    private val keyAccountSuffix = "awaiting_broker_check_acct_suffix"
    private val keyTimestamp = "awaiting_broker_check_ts"
    private val keySide = "awaiting_broker_check_side"
    private val keySymbol = "awaiting_broker_check_symbol"
    private val keyOrderId = "awaiting_broker_check_order_id"

    private val _needsCheck = MutableStateFlow(prefs.getBoolean(key, false))
    val needsCheck = _needsCheck.asStateFlow()

    private val _pendingCheck = MutableStateFlow(readPersistedMeta())
    val pendingCheck = _pendingCheck.asStateFlow()

    private var active = false

    private fun readPersistedMeta(): PendingBrokerOrderCheck? {
        if (!prefs.getBoolean(key, false)) return null
        return PendingBrokerOrderCheck(
            broker = prefs.getString(keyBroker, "").orEmpty(),
            maskedAccountSuffix = prefs.getString(keyAccountSuffix, "").orEmpty(),
            timestampIso = prefs.getString(keyTimestamp, "").orEmpty(),
            side = prefs.getString(keySide, "").orEmpty(),
            symbol = prefs.getString(keySymbol, "").orEmpty(),
            orderId = prefs.getString(keyOrderId, null)?.takeIf { it.isNotBlank() },
        )
    }

    @SuppressLint("ApplySharedPref", "UseKtx")
    private fun commitPendingState(meta: PendingBrokerOrderCheck?): Boolean {
        // Synchronous commit is mandatory before dispatching a live order so a process crash
        // or kill cannot lose the unknown-outcome lock.
        val editor = prefs.edit()
        editor.putBoolean(key, true)
        if (meta != null) {
            editor.putString(keyBroker, meta.broker)
            editor.putString(keyAccountSuffix, meta.maskedAccountSuffix)
            editor.putString(keyTimestamp, meta.timestampIso)
            editor.putString(keySide, meta.side)
            editor.putString(keySymbol, meta.symbol)
            if (meta.orderId.isNullOrBlank()) {
                editor.remove(keyOrderId)
            } else {
                editor.putString(keyOrderId, meta.orderId)
            }
        } else {
            editor.remove(keyBroker)
            editor.remove(keyAccountSuffix)
            editor.remove(keyTimestamp)
            editor.remove(keySide)
            editor.remove(keySymbol)
            editor.remove(keyOrderId)
        }
        return editor.commit()
    }

    @SuppressLint("ApplySharedPref", "UseKtx")
    private fun commitClearState(): Boolean {
        // Synchronous commit ensures clearing is durable before allowing a subsequent order.
        return prefs.edit()
            .remove(key)
            .remove(keyBroker)
            .remove(keyAccountSuffix)
            .remove(keyTimestamp)
            .remove(keySide)
            .remove(keySymbol)
            .remove(keyOrderId)
            .commit()
    }

    @Synchronized
    private fun begin(meta: PendingBrokerOrderCheck?) {
        if (active || _needsCheck.value) unknownOrderOutcome()
        if (!commitPendingState(meta)) {
            _needsCheck.value = true
            _pendingCheck.value = meta ?: PendingBrokerOrderCheck()
            throw BrokerApiException("ORDER_STORAGE_UNAVAILABLE", "Cannot save order status")
        }
        active = true
    }

    @Synchronized
    private fun finish(acknowledged: Boolean) {
        active = false
        val stillNeeds = !acknowledged || !commitClearState()
        _needsCheck.value = stillNeeds
        _pendingCheck.value = if (stillNeeds) readPersistedMeta() ?: PendingBrokerOrderCheck() else null
    }

    @Synchronized
    fun acknowledge() {
        if (!active && _needsCheck.value) finish(acknowledged = true)
    }

    suspend fun <T> dispatch(
        confirmed: (T) -> Boolean,
        meta: PendingBrokerOrderCheck? = null,
        submit: suspend () -> T,
    ): T = withContext(Dispatchers.IO) {
        begin(meta)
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
                "READ_ONLY_LOCKED", "LIVE_TRADING_BETA_DISABLED",
                "ORDER_CONID_MISMATCH", "ORDER_AMBIGUOUS", "ORDER_ACCOUNT_MISMATCH",
                "ORDER_NOT_SUPPORTED_EQUITY", "ORDER_SYMBOL_MISMATCH", "ORDER_SIDE_MISMATCH",
                "INVALID_ACCOUNT_ID",
            )
            throw e
        } finally {
            finish(acknowledged)
        }
    }
}
