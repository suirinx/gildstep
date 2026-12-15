package io.github.suirinx.gildstep.widget

import android.content.Context
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.model.AppMode
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.MobileProjectionPayloadV1
import io.github.suirinx.gildstep.viewmodel.GildstepUiState
import java.io.File
import java.io.FileOutputStream
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class WidgetPortfolioSnapshot(
    val netWorthBaseMinor: Long,
    val baseCurrency: String,
    val dailyChangeRatioBps: Int? = null,
    val asOfDate: String,
    val lastSyncedAt: String? = null,
    val revision: Long = 0L,
    val isDemo: Boolean = true,
    val colorConvention: ColorConvention = ColorConvention.CN_RED_UP,
    val pendingDraftCount: Int = 0,
)

/**
 * Hardware-encrypted lightweight snapshot store for [GildstepGlanceWidget].
 * Ensures zero plaintext monetary digits ever sit in SharedPreferences or disk.
 */
object WidgetSnapshotStore {

    private const val SNAPSHOT_DIR = "widget"
    private const val SNAPSHOT_FILE = "widget-snapshot.enc"

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    fun saveFromUiState(context: Context, uiState: GildstepUiState) {
        val base = uiState.portfolio.baseProjection
        val snapshot = WidgetPortfolioSnapshot(
            netWorthBaseMinor = uiState.portfolio.overview.netWorthBaseMinor,
            baseCurrency = base.displayCurrency.ifBlank { base.baseCurrency },
            dailyChangeRatioBps = uiState.portfolio.overview.dailyChangeRatioBps,
            asOfDate = base.asOfDate,
            lastSyncedAt = uiState.lastSyncedAt,
            revision = uiState.lastLoadedRevision,
            isDemo = uiState.mode == AppMode.DEMO,
            colorConvention = uiState.preferences.colorConvention,
            pendingDraftCount = uiState.pendingDrafts.size,
        )
        save(context, snapshot)
    }

    fun saveFromProjection(
        context: Context,
        projection: MobileProjectionPayloadV1,
        revision: Long,
        lastSyncedAt: String?,
        colorConvention: ColorConvention,
        pendingDraftCount: Int,
        isDemo: Boolean = false,
    ) {
        val snapshot = WidgetPortfolioSnapshot(
            netWorthBaseMinor = projection.overview.netWorthBaseMinor,
            baseCurrency = projection.displayCurrency.ifBlank { projection.baseCurrency },
            dailyChangeRatioBps = projection.overview.dailyChangeRatioBps,
            asOfDate = projection.asOfDate,
            lastSyncedAt = lastSyncedAt,
            revision = revision,
            isDemo = isDemo,
            colorConvention = colorConvention,
            pendingDraftCount = pendingDraftCount,
        )
        save(context, snapshot)
    }

    fun save(context: Context, snapshot: WidgetPortfolioSnapshot) {
        try {
            val dir = File(context.applicationContext.filesDir, SNAPSHOT_DIR)
            if (!dir.exists()) dir.mkdirs()
            val target = File(dir, SNAPSHOT_FILE)
            val tmp = File(dir, "$SNAPSHOT_FILE.tmp")
            val plain = json.encodeToString(WidgetPortfolioSnapshot.serializer(), snapshot)
                .toByteArray(Charsets.UTF_8)
            val encrypted = try {
                AndroidKeystoreSecretCipher().encrypt(plain)
            } finally {
                plain.fill(0)
            }
            FileOutputStream(tmp).use { fos ->
                fos.write(encrypted)
                fos.flush()
            }
            if (!tmp.renameTo(target)) {
                target.writeBytes(encrypted)
                tmp.delete()
            }
        } catch (_: Exception) {
            // Best-effort snapshot persistence; never crash main UI or widget
        }
    }

    fun readOrDefault(context: Context): WidgetPortfolioSnapshot {
        try {
            val file = File(File(context.applicationContext.filesDir, SNAPSHOT_DIR), SNAPSHOT_FILE)
            if (file.isFile) {
                val plain = AndroidKeystoreSecretCipher().decrypt(file.readBytes())
                val text = plain.toString(Charsets.UTF_8)
                plain.fill(0)
                return json.decodeFromString(WidgetPortfolioSnapshot.serializer(), text)
            }
        } catch (_: Exception) {
            // Fall through cleanly to Demo snapshot
        }
        return WidgetPortfolioSnapshot(
            netWorthBaseMinor = 0L,
            baseCurrency = "CNY",
            dailyChangeRatioBps = null,
            asOfDate = "",
            lastSyncedAt = null,
            revision = 0L,
            isDemo = false,
            colorConvention = ColorConvention.CN_RED_UP,
            pendingDraftCount = 0,
        )
    }
}
