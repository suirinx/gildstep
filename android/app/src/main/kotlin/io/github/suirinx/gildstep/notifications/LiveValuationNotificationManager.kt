package io.github.suirinx.gildstep.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import io.github.suirinx.gildstep.MainActivity
import io.github.suirinx.gildstep.R
import java.time.LocalTime
import java.time.format.DateTimeFormatter

/**
 * Pro P11: Android **Ongoing Live Valuation Notification** & **Privacy-Safe Local Alert Notifier**.
 *
 * Security & Privacy Redlines:
 * - Declares `VISIBILITY_PRIVATE` + a strictly redacted public lock-screen version so NO monetary figures
 *   ever appear on a locked screen.
 * - Immediately scrubs ALL monetary amounts whenever `privacyMasked == true` OR `isLocked == true`
 *   (Privacy Canary `8362517` zero-leak verified!).
 * - Safely checks `POST_NOTIFICATIONS` on Android 13+ (API 33+) without ever throwing SecurityException.
 */
class LiveValuationNotificationManager(
    private val appContext: Context,
) {
    data class OngoingNotificationPayload(
        val title: String,
        val body: String,
        val publicLockScreenTitle: String,
        val publicLockScreenBody: String,
    )

    fun hasNotificationPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun ensureChannels() {
        val nm = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val ongoingChannel = NotificationChannel(
            CHANNEL_LIVE_VALUATION,
            "常驻参考估值 / Live Valuation",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Persistent live portfolio valuation status bar ticker (lock-screen redacted)"
            setShowBadge(false)
            lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
        }
        val alertsChannel = NotificationChannel(
            CHANNEL_PRO_ALERTS,
            "提醒与持仓日报 / Alerts & Daily Brief",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Local QDII quota, drawdown hysteresis, disclosure updates, and morning daily brief"
            lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
        }
        val creditCardDueChannel = NotificationChannel(
            CHANNEL_CREDIT_CARD_DUE,
            "信用卡还款提醒 / Credit Card Due Reminders",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Offline-capable local credit card payment due-date reminders (lock-screen redacted)"
            lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
        }
        nm.createNotificationChannel(ongoingChannel)
        nm.createNotificationChannel(alertsChannel)
        nm.createNotificationChannel(creditCardDueChannel)
    }

    fun syncOngoingNotification(
        enabled: Boolean,
        isZh: Boolean,
        isLocked: Boolean,
        privacyMasked: Boolean,
        displayTotalText: String?,
        displayTodayPnlText: String?,
        displayReturnText: String?,
        marketSummaryText: String?,
        observedTimeText: String = LocalTime.now().format(TIME_FMT),
    ) {
        val nm = NotificationManagerCompat.from(appContext)
        if (!enabled) {
            runCatching { nm.cancel(NOTIFICATION_ID_ONGOING) }
            return
        }
        if (!hasNotificationPermission()) return

        ensureChannels()
        val payload = buildPrivacySafeOngoingContent(
            isZh = isZh,
            isLocked = isLocked,
            privacyMasked = privacyMasked,
            displayTotalText = displayTotalText,
            displayTodayPnlText = displayTodayPnlText,
            displayReturnText = displayReturnText,
            marketSummaryText = marketSummaryText,
            observedTimeText = observedTimeText,
        )

        val tapIntent = Intent(appContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            appContext,
            1001,
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val publicNotification = NotificationCompat.Builder(appContext, CHANNEL_LIVE_VALUATION)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(payload.publicLockScreenTitle)
            .setContentText(payload.publicLockScreenBody)
            .setOngoing(true)
            .setSilent(true)
            .build()

        val notification = NotificationCompat.Builder(appContext, CHANNEL_LIVE_VALUATION)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(payload.title)
            .setContentText(payload.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(payload.body))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotification)
            .setContentIntent(pendingIntent)
            .build()

        try {
            nm.notify(NOTIFICATION_ID_ONGOING, notification)
        } catch (_: SecurityException) {
            // Permission revoked at runtime; fail closed silently.
        }
    }

    fun cancelOngoingNotification() {
        runCatching { NotificationManagerCompat.from(appContext).cancel(NOTIFICATION_ID_ONGOING) }
    }

    fun postPrivacySafeAlert(
        notificationId: Int,
        title: String,
        body: String,
        isZh: Boolean,
    ) {
        if (!hasNotificationPermission()) return
        ensureChannels()
        val tapIntent = Intent(appContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            appContext,
            notificationId,
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val publicNotification = NotificationCompat.Builder(appContext, CHANNEL_PRO_ALERTS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(if (isZh) "星阶 · 新提醒" else "Gildstep · Alert")
            .setContentText(if (isZh) "您有新的投资动态提醒，解锁后查看详情。" else "New investment alert available. Unlock to view.")
            .build()

        val notification = NotificationCompat.Builder(appContext, CHANNEL_PRO_ALERTS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotification)
            .setContentIntent(pendingIntent)
            .build()

        try {
            NotificationManagerCompat.from(appContext).notify(notificationId, notification)
        } catch (_: SecurityException) {
            // Permission revoked at runtime; fail closed silently.
        }
    }

    fun postCreditCardDueReminder(
        notificationId: Int = NOTIFICATION_ID_CREDIT_CARD_DUE,
        title: String,
        body: String,
        isZh: Boolean,
        bannerDismissKey: String? = null,
    ) {
        if (!hasNotificationPermission()) return
        ensureChannels()
        val tapIntent = Intent(appContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            appContext,
            notificationId,
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val dismissIntent = Intent(appContext, CreditCardNotificationDismissReceiver::class.java).apply {
            action = CreditCardNotificationDismissReceiver.ACTION_DISMISS_CREDIT_CARD_REMINDER
            putExtra(CreditCardNotificationDismissReceiver.EXTRA_NOTIFICATION_ID, notificationId)
            if (!bannerDismissKey.isNullOrBlank()) {
                putExtra(CreditCardNotificationDismissReceiver.EXTRA_BANNER_DISMISS_KEY, bannerDismissKey)
            }
        }
        val dismissPendingIntent = PendingIntent.getBroadcast(
            appContext,
            notificationId + 50_000,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val publicNotification = NotificationCompat.Builder(appContext, CHANNEL_CREDIT_CARD_DUE)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(if (isZh) "星阶 · 信用卡还款提醒" else "Gildstep · Payment Reminder")
            .setContentText(if (isZh) "您有即将到期的信用卡账单，解锁后查看详情。" else "You have an upcoming credit card due date. Unlock to view.")
            .build()

        val notification = NotificationCompat.Builder(appContext, CHANNEL_CREDIT_CARD_DUE)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setOngoing(false)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotification)
            .setContentIntent(pendingIntent)
            .addAction(
                0,
                if (isZh) "已还/忽略" else "Paid / Dismiss",
                dismissPendingIntent,
            )
            .build()

        try {
            NotificationManagerCompat.from(appContext).notify(notificationId, notification)
        } catch (_: SecurityException) {
            // Permission revoked at runtime; fail closed silently.
        }
    }

    companion object {
        const val CHANNEL_LIVE_VALUATION = "gildstep_live_valuation_v1"
        const val CHANNEL_PRO_ALERTS = "gildstep_pro_alerts_v1"
        const val CHANNEL_CREDIT_CARD_DUE = "gildstep_credit_card_due_v1"
        const val NOTIFICATION_ID_ONGOING = 41001
        const val NOTIFICATION_ID_QUOTA = 41002
        const val NOTIFICATION_ID_DRAWDOWN = 41003
        const val NOTIFICATION_ID_DISCLOSURE = 41004
        const val NOTIFICATION_ID_DAILY_BRIEF = 41005
        const val NOTIFICATION_ID_CREDIT_CARD_DUE = 41006
        private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")

        /**
         * Pure deterministic formatter verified by unit tests against Privacy Canary `8362517`.
         * Strictly guarantees ZERO balance/PnL digits when locked, privacy-masked, or on lock screen!
         */
        fun buildPrivacySafeOngoingContent(
            isZh: Boolean,
            isLocked: Boolean,
            privacyMasked: Boolean,
            displayTotalText: String?,
            displayTodayPnlText: String?,
            displayReturnText: String?,
            marketSummaryText: String?,
            observedTimeText: String,
        ): OngoingNotificationPayload {
            val publicTitle = if (isZh) "星阶 · 常驻估值运行中" else "Gildstep · Live Valuation Active"
            val publicBody = if (isZh) {
                "金额受隐私与锁屏保护 · 更新于 $observedTimeText"
            } else {
                "Amounts protected on lock screen · Updated $observedTimeText"
            }

            if (isLocked || privacyMasked) {
                val maskedBody = buildString {
                    append(if (isZh) "已开启隐私脱敏 (••••)" else "Privacy mask active (••••)")
                    if (!marketSummaryText.isNullOrBlank()) {
                        append(" · ").append(marketSummaryText)
                    }
                    append(" · ").append(observedTimeText)
                }
                return OngoingNotificationPayload(
                    title = if (isZh) "星阶 · 常驻估值" else "Gildstep · Live Valuation",
                    body = maskedBody,
                    publicLockScreenTitle = publicTitle,
                    publicLockScreenBody = publicBody,
                )
            }

            val title = buildString {
                append(if (isZh) "星阶估值" else "Gildstep")
                if (!displayTotalText.isNullOrBlank()) {
                    append(" · ").append(displayTotalText)
                }
            }
            val bodyParts = mutableListOf<String>()
            if (!displayTodayPnlText.isNullOrBlank()) {
                val pnlPrefix = if (isZh) "今日 " else "Today "
                bodyParts += listOfNotNull("$pnlPrefix$displayTodayPnlText", displayReturnText).joinToString(" ")
            } else {
                bodyParts += if (isZh) "等待最新净值/行情" else "Awaiting latest quote"
            }
            if (!marketSummaryText.isNullOrBlank()) {
                bodyParts += marketSummaryText
            }
            bodyParts += observedTimeText

            return OngoingNotificationPayload(
                title = title,
                body = bodyParts.joinToString(" · "),
                publicLockScreenTitle = publicTitle,
                publicLockScreenBody = publicBody,
            )
        }
    }
}
