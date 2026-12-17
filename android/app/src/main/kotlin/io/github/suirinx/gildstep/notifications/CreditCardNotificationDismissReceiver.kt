package io.github.suirinx.gildstep.notifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Internal-only (`android:exported="false"`) broadcast receiver for 1-tap dismissal
 * (`已还/忽略` / `Paid / Dismiss`) on Credit Card Due-Date system notifications.
 * Cancels the active notification immediately and persists the cycle's banner dismissal key.
 */
class CreditCardNotificationDismissReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_DISMISS_CREDIT_CARD_REMINDER) return
        val notificationId = intent.getIntExtra(
            EXTRA_NOTIFICATION_ID,
            LiveValuationNotificationManager.NOTIFICATION_ID_CREDIT_CARD_DUE,
        )
        runCatching {
            NotificationManagerCompat.from(context.applicationContext).cancel(notificationId)
        }

        val bannerKey = intent.getStringExtra(EXTRA_BANNER_DISMISS_KEY)?.trim().orEmpty()
        if (bannerKey.isNotEmpty()) {
            val pending = goAsync()
            CoroutineScope(Dispatchers.IO).launch {
                try {
                    val container = GildstepAppContainer.getInstance(context.applicationContext)
                    container.boot()
                    if (!container.recoveryGuard.isWriteBlocked) {
                        container.preferencesRepo.dismissCreditCardBannerKeys(listOf(bannerKey))
                    }
                } catch (_: Throwable) {
                    // Best-effort persistence; notification is already dismissed cleanly.
                } finally {
                    pending.finish()
                }
            }
        }
    }

    companion object {
        const val ACTION_DISMISS_CREDIT_CARD_REMINDER =
            "io.github.suirinx.gildstep.action.DISMISS_CREDIT_CARD_REMINDER"
        const val EXTRA_NOTIFICATION_ID = "extra_notification_id"
        const val EXTRA_BANNER_DISMISS_KEY = "extra_banner_dismiss_key"
    }
}
