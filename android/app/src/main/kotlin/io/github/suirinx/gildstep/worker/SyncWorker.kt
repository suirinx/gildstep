package io.github.suirinx.gildstep.worker

import android.content.Context
import androidx.glance.appwidget.updateAll
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.data.repositories.SyncStateRepository
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Shared process-wide concurrency lock preventing foreground writes and background WorkManager
 * runs from racing (eliminates P0-03).
 */
object SyncExecutionLock {
    val mutex: Mutex = Mutex()
}

/**
 * Unique WorkManager background sync & safe-widget refresh worker (Spec §5.3 #4).
 *
 * - Uses `ExistingWorkPolicy.KEEP` / `ExistingPeriodicWorkPolicy.KEEP` and shared [SyncExecutionLock].
 * - Inspects [CorruptionRecoveryGuard] first — NEVER mutates a corrupted database.
 * - Never writes plaintext financial figures to widgets or notifications.
 * - Honest background cadence: minimum 15-minute WorkManager interval, default 6 hours when enabled.
 */
class SyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = SyncExecutionLock.mutex.withLock {
        val guard = CorruptionRecoveryGuard(applicationContext)
        val boot = guard.inspectAtStartup()

        when (boot) {
            is VaultBootState.CorruptedReadOnly -> {
                WidgetSnapshotStore.saveSafeStatus(
                    applicationContext,
                    WidgetSafeStatus(
                        stateMode = VaultStateMode.CORRUPTED,
                        updatedAt = Instant.now().toString(),
                    ),
                )
            }

            is VaultBootState.CleanNeedsOnboarding -> {
                WidgetSnapshotStore.saveSafeStatus(
                    applicationContext,
                    WidgetSafeStatus(
                        stateMode = VaultStateMode.EMPTY,
                        updatedAt = Instant.now().toString(),
                    ),
                )
            }

            is VaultBootState.HealthyExisting -> {
                val helper = GildstepLedgerDbHelper(applicationContext)
                try {
                    val syncRepo = SyncStateRepository(helper, guard)
                    val pendingOutbox = syncRepo.countPendingOutbox()
                    val openConflicts = syncRepo.listOpenConflicts().size
                    val mode = if (pendingOutbox > 0) VaultStateMode.UNSYNCED else VaultStateMode.READY
                    WidgetSnapshotStore.saveSafeStatus(
                        applicationContext,
                        WidgetSafeStatus(
                            stateMode = mode,
                            pendingOutboxCount = pendingOutbox,
                            openConflictCount = openConflicts,
                            updatedAt = Instant.now().toString(),
                        ),
                    )
                } finally {
                    helper.close()
                }
            }
        }

        try {
            GildstepGlanceWidget().updateAll(applicationContext)
        } catch (_: Exception) {
            // No pinned widget instance
        }
        Result.success()
    }
}

object SyncWorkScheduler {

    private const val UNIQUE_PERIODIC_NAME = "gildstep_periodic_sync_v1"
    private const val UNIQUE_ONETIME_NAME = "gildstep_onetime_sync_v1"

    fun updatePeriodicSchedule(context: Context, enabled: Boolean, intervalHours: Long = 6L) {
        val wm = WorkManager.getInstance(context.applicationContext)
        if (!enabled) {
            wm.cancelUniqueWork(UNIQUE_PERIODIC_NAME)
            return
        }
        val safeMinutes = (intervalHours * 60L).coerceAtLeast(15L)
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .setRequiresBatteryNotLow(true)
            .build()
        val req = PeriodicWorkRequestBuilder<SyncWorker>(safeMinutes, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        wm.enqueueUniquePeriodicWork(
            UNIQUE_PERIODIC_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            req,
        )
    }

    fun enqueueOneTimeSync(context: Context) {
        val wm = WorkManager.getInstance(context.applicationContext)
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val req = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(constraints)
            .build()
        wm.enqueueUniqueWork(
            UNIQUE_ONETIME_NAME,
            ExistingWorkPolicy.KEEP,
            req,
        )
    }
}
