package io.github.suirinx.gildstep.widget

import android.content.Context
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.VaultStateMode
import java.io.File
import java.io.FileOutputStream
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Strictly zero-demo, zero-plaintext status payload for [GildstepGlanceWidget].
 *
 * SECURITY REDLINE (Gate #26 & Spec §5.3 #6):
 * NEVER stores monetary balances, holding names, symbols, account names, or sensitive memos
 * on disk or in widget RemoteViews — guaranteeing zero leak of canary `8362517` across widgets
 * and notifications.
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
)

object WidgetSnapshotStore {

    private const val SNAPSHOT_DIR = "widget"
    private const val SNAPSHOT_FILE = "widget-status-safe.json"

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    fun saveSafeStatus(context: Context, status: WidgetSafeStatus) {
        saveSafeStatusToDir(File(context.applicationContext.filesDir, SNAPSHOT_DIR), status)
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
}
