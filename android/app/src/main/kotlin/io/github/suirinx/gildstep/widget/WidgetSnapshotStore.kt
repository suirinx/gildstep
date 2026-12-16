package io.github.suirinx.gildstep.widget

import android.content.Context
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.VaultStateMode
import java.io.File
import java.io.FileOutputStream
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Privacy-safe snapshot payload for [GildstepGlanceWidget] (C06 + Gate #26).
 *
 * SECURITY REDLINE (Gate #26 & Spec §5.3 #6):
 * - By default (`showAmounts = false`), NEVER stores monetary balances, holding names,
 *   symbols, account names, or sensitive memos on disk or in widget RemoteViews —
 *   guaranteeing zero leak of canary `8362517` across widgets and notifications.
 * - Optional amount display fields (`displayTotalText`, `displayTodayPnlText`, `displayReturnText`)
 *   are ONLY populated when the user explicitly toggles Settings -> `桌面小组件显示金额` ON
 *   AND the app is unlocked AND Privacy Mask is OFF; otherwise they are strictly `null`.
 */
@Serializable
data class WidgetSafeStatus(
    val stateMode: VaultStateMode = VaultStateMode.EMPTY,
    val lastSyncedAt: String? = null,
    val pendingOutboxCount: Int = 0,
    val openConflictCount: Int = 0,
    val colorConvention: ColorConvention = ColorConvention.CN_RED_UP,
    val isDarkTheme: Boolean = true,
    val updatedAt: String = "",
    val showAmounts: Boolean = false,
    val positionCount: Int = 0,
    val accountCount: Int = 0,
    val displayTotalText: String? = null,
    val displayTodayPnlText: String? = null,
    val displayReturnText: String? = null,
    val displayTodayDirection: Int = 0, // >0 up, <0 down, 0 flat
    val localeTag: String = "zh-CN",
    // Public market index summary (non-personal, safe to display even when amounts are masked!)
    val marketSummaryText: String? = null,
)

object WidgetSnapshotStore {

    private const val SNAPSHOT_DIR = "widget"
    private const val SNAPSHOT_FILE = "widget-status-safe.json"

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    fun saveSafeStatus(context: Context, status: WidgetSafeStatus) {
        // Double fail-closed sanitization: NEVER persist plaintext amounts unless showAmounts == true
        // and state is neither LOCKED nor CORRUPTED!
        val sanitized = if (!status.showAmounts ||
            status.stateMode == VaultStateMode.LOCKED ||
            status.stateMode == VaultStateMode.CORRUPTED ||
            status.stateMode == VaultStateMode.EMPTY
        ) {
            status.copy(
                showAmounts = false,
                displayTotalText = null,
                displayTodayPnlText = null,
                displayReturnText = null,
                displayTodayDirection = 0,
            )
        } else {
            status
        }
        saveSafeStatusToDir(File(context.applicationContext.filesDir, SNAPSHOT_DIR), sanitized)
    }

    fun saveSafeStatusToDir(dir: File, status: WidgetSafeStatus) {
        try {
            if (!dir.exists()) dir.mkdirs()
            val target = File(dir, SNAPSHOT_FILE)
            val tmp = File(dir, "$SNAPSHOT_FILE.tmp")
            val serialized = json.encodeToString(WidgetSafeStatus.serializer(), status)
                .toByteArray(Charsets.UTF_8)
            FileOutputStream(tmp).use { fos ->
                fos.write(serialized)
                fos.flush()
            }
            if (!tmp.renameTo(target)) {
                target.writeBytes(serialized)
                tmp.delete()
            }
        } catch (_: Exception) {
            // Best-effort safe status update; never crash main UI or widget
        }
    }

    fun readSafeStatus(context: Context): WidgetSafeStatus =
        readSafeStatusFromDir(File(context.applicationContext.filesDir, SNAPSHOT_DIR))

    fun readSafeStatusFromDir(dir: File): WidgetSafeStatus {
        return try {
            val file = File(dir, SNAPSHOT_FILE)
            if (file.isFile) {
                json.decodeFromString(WidgetSafeStatus.serializer(), file.readText(Charsets.UTF_8))
            } else {
                WidgetSafeStatus(stateMode = VaultStateMode.EMPTY)
            }
        } catch (_: Exception) {
            // P1-03: Never fabricate demo data when cache is absent or unreadable!
            WidgetSafeStatus(stateMode = VaultStateMode.UNKNOWN)
        }
    }

    /**
     * Builds a strictly redacted notification body with ZERO monetary amounts or memos (Gate #26).
     */
    fun formatZeroPlaintextNotificationBody(
        isZh: Boolean,
        pendingOutboxCount: Int,
        openConflictCount: Int,
    ): String = when {
        openConflictCount > 0 -> if (isZh) {
            "星阶发现 $openConflictCount 项待核对记录，请打开应用查看。"
        } else {
            "Gildstep has $openConflictCount item(s) awaiting your review."
        }

        pendingOutboxCount > 0 -> if (isZh) {
            "星阶有 $pendingOutboxCount 笔本地记录待同步，打开应用即可完成同步。"
        } else {
            "Gildstep has $pendingOutboxCount local change(s) ready to sync."
        }

        else -> if (isZh) {
            "星阶本地账本状态正常，所有资产数字均受隐私保护。"
        } else {
            "Gildstep local ledger is up to date. All amounts remain private."
        }
    }

    /**
     * C12 + C06: Builds a strictly privacy-safe local notification for Price / NAV / QDII Quota alerts
     * or persistent market ticker (ZERO user balances, ZERO holding quantities, ZERO memos!).
     */
    fun formatPrivacySafeAlertNotification(
        isZh: Boolean,
        alertCategory: String, // "price" | "nav" | "quota" | "ticker"
        symbolLabel: String,
    ): Pair<String, String> = when (alertCategory) {
        "quota" -> if (isZh) {
            "星阶 · 限购额度变动提醒" to "$symbolLabel 申购限额状态有更新，点击查看详情。"
        } else {
            "Gildstep · Subscription Limit Update" to "Quota status updated for $symbolLabel. Tap to view."
        }

        "nav" -> if (isZh) {
            "星阶 · 官方净值已更新" to "$symbolLabel 最新官方净值已公布，打开应用查看。"
        } else {
            "Gildstep · Official NAV Published" to "Latest official NAV for $symbolLabel is ready."
        }

        "ticker" -> if (isZh) {
            "星阶 · 行情常驻提醒" to "已开启隐私保护模式，点按打开查看今日资产波动。"
        } else {
            "Gildstep · Live Market Status" to "Privacy protected. Tap to view today's portfolio change."
        }

        else -> if (isZh) {
            "星阶 · 标的提醒触发" to "$symbolLabel 达到您设定的提醒条件，点按打开查看。"
        } else {
            "Gildstep · Price Alert Triggered" to "$symbolLabel reached your alert threshold. Tap to view."
        }
    }
}
