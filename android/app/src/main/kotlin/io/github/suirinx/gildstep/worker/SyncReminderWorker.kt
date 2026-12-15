package io.github.suirinx.gildstep.worker

import android.content.Context
import androidx.core.net.toUri
import androidx.glance.appwidget.updateAll
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.model.AppMode
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.StorageHealthState
import io.github.suirinx.gildstep.storage.LocalVaultStore
import io.github.suirinx.gildstep.sync.PullProjectionResult
import io.github.suirinx.gildstep.sync.SafDirectorySyncTransport
import io.github.suirinx.gildstep.sync.WebDavSyncTransport
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * Polite background sync & widget freshness worker.
 * Strictly OFF by default; runs at most every 6h only when opted in, connected, and battery is not low.
 * Never mutates a corrupted vault and never auto-commits drafts.
 */
class SyncReminderWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val vaultStore = LocalVaultStore(
            vaultDir = File(applicationContext.filesDir, "vault"),
            secretCipher = AndroidKeystoreSecretCipher(),
        )
        val loaded = vaultStore.load()
        if (loaded.health !is StorageHealthState.Healthy) {
            return Result.success()
        }

        val state = loaded.state
        if (!state.preferences.backgroundReminderEnabled) {
            return Result.success()
        }

        if (state.preferences.mode == AppMode.REAL) {
            val config = state.pairingConfig
            val passphrase = loaded.secrets.passphrase?.takeIf { it.length >= 6 }
            if (config != null && passphrase != null) {
                val transport = when (config) {
                    is PairingConfig.WebDav -> {
                        val expectedIdentity = LocalVaultStore.buildWebdavTargetIdentity(config)
                        val boundPass = if (loaded.secrets.boundWebdavTargetIdentity == expectedIdentity) {
                            loaded.secrets.webdavPassword
                        } else {
                            null
                        }
                        WebDavSyncTransport(config = config, password = boundPass)
                    }

                    is PairingConfig.Folder -> {
                        config.treeUri?.takeIf { it.isNotBlank() }?.let { uriStr ->
                            SafDirectorySyncTransport(applicationContext, uriStr.toUri())
                        }
                    }

                    // LAN endpoints are ephemeral per-session; skip politely in background
                    is PairingConfig.Lan -> null
                }

                if (transport != null) {
                    try {
                        val pulled = transport.pullProjection(
                            passphrase = passphrase,
                            lastLoadedRevision = state.lastLoadedRevision,
                            lastLoadedSha256 = state.lastLoadedSha256,
                            lastEtag = state.lastEtag,
                            allowReplaceSameRevisionConflict = false,
                        )
                        if (pulled is PullProjectionResult.Updated) {
                            val payload = pulled.decoded.payload
                            val ackSet = payload.acknowledgedDraftIds.toSet()
                            val remaining = state.pendingDrafts.filterNot { it.draftId in ackSet }
                            val nowIso = Instant.now().toString()
                            val updatedState = state.copy(
                                lastLoadedRevision = pulled.manifest.revision,
                                lastLoadedSha256 = pulled.manifest.sha256,
                                lastEtag = pulled.etag,
                                lastSyncedAt = nowIso,
                                pendingDrafts = remaining,
                            )
                            vaultStore.saveCachedProjection(payload)
                            vaultStore.saveState(updatedState)
                            WidgetSnapshotStore.saveFromProjection(
                                context = applicationContext,
                                projection = payload,
                                revision = pulled.manifest.revision,
                                lastSyncedAt = nowIso,
                                colorConvention = state.preferences.colorConvention,
                                pendingDraftCount = remaining.size,
                                isDemo = false,
                            )
                        }
                    } catch (_: Exception) {
                        // Polite background failure: never wake user or loop aggressively
                    }
                }
            }
        }

        try {
            GildstepGlanceWidget().updateAll(applicationContext)
        } catch (_: Exception) {
            // No active widgets placed yet
        }

        return Result.success()
    }
}

object SyncReminderScheduler {

    private const val UNIQUE_WORK_NAME = "gildstep_polite_sync_reminder"

    fun updateSchedule(context: Context, enabled: Boolean) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        if (!enabled) {
            workManager.cancelUniqueWork(UNIQUE_WORK_NAME)
            return
        }
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .setRequiresBatteryNotLow(true)
            .build()
        val request = PeriodicWorkRequestBuilder<SyncReminderWorker>(6, TimeUnit.HOURS)
            .setConstraints(constraints)
            .build()
        workManager.enqueueUniquePeriodicWork(
            UNIQUE_WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request,
        )
    }
}
