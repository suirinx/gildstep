package io.github.suirinx.gildstep.worker

import android.content.Context
import androidx.core.net.toUri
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
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.security.KeystoreResult
import io.github.suirinx.gildstep.sync.DirectPeerEligibility
import io.github.suirinx.gildstep.sync.DirectPeerTargetValidator
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.sync.transports.GoogleDriveTransport
import io.github.suirinx.gildstep.sync.transports.S3AddressingStyle
import io.github.suirinx.gildstep.sync.transports.S3CompatibleSyncClient
import io.github.suirinx.gildstep.sync.transports.SafFolderTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.TailscaleTransport
import io.github.suirinx.gildstep.sync.transports.WebDavTransport
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Shared process-wide concurrency lock preventing foreground writes/sync and background WorkManager
 * runs from racing (eliminates P0-03). Shared directly with `SyncCoordinator.executionMutex`.
 */
object SyncExecutionLock {
    val mutex: Mutex = Mutex()
}

/**
 * Unique WorkManager background sync & safe-widget refresh worker (Spec §5.3 #4).
 *
 * - Uses `ExistingWorkPolicy.KEEP` / `ExistingPeriodicWorkPolicy.KEEP` and shared [SyncExecutionLock].
 * - Inspects [GildstepAppContainer.recoveryGuard] first — NEVER mutates a corrupted database.
 * - Executes enabled transports through `SyncCoordinator` (under the same mutex) ONLY when
 *   Keystore is healthy and vault is healthy.
 * - Never writes plaintext financial figures to widgets or notifications.
 * - Honest background cadence: minimum 15-minute WorkManager interval, default 6 hours when enabled.
 */
class SyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val container = GildstepAppContainer.getInstance(applicationContext)
        // Hard isolation: NEVER run background sync while Demo Sandbox Mode is active!
        if (container.isDemoMode.value) {
            return Result.success()
        }
        val boot = container.recoveryGuard.inspectAtStartup()

        var incomplete = false
        var retryable = false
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
                // P1-10: Ensure cold-start background boot loads dependencies & probes Keystore
                // health WITHOUT spontaneously locking any active foreground session!
                container.ensureBackgroundSyncReady(boot)
                var totalAppliedOps = 0
                val ledgerId = runCatching { container.ledgerRepo.getLedgerId() }.getOrNull()
                if (!ledgerId.isNullOrBlank() && !container.lockManager.state.value.syncAndOAuthLocked) {
                    val coordinator = container.createSyncCoordinator(ledgerId)
                    val identity = runCatching { container.getOrCreateLocalDeviceIdentity() }.getOrNull()
                    val keyManager = runCatching { container.getOrInitializeVaultKeyManager(ledgerId) }.getOrNull()
                    if (identity != null && keyManager != null) {
                        val configs = runCatching { container.syncStateRepo.listTransportConfigs() }
                            .onFailure { incomplete = true }
                            .getOrDefault(emptyList())
                            .filter { it.enabled }
                        val trustedDevices = runCatching { container.syncStateRepo.listTrustedDevices() }
                            .onFailure { incomplete = true }
                            .getOrDefault(emptyList())
                        for (cfg in configs) {
                            val transport = runCatching {
                                buildTransportForConfig(
                                    context = applicationContext,
                                    container = container,
                                    ledgerId = ledgerId,
                                    cfg = cfg,
                                    trustedDevices = trustedDevices,
                                )
                            }.getOrNull()
                            if (transport == null) {
                                incomplete = true
                                continue
                            }
                            val summary = coordinator.syncWithTransport(transport, identity, keyManager)
                            totalAppliedOps += summary.appliedOps
                            if (!summary.succeeded) {
                                incomplete = true
                                if (summary.errorCode in setOf("NETWORK_ERROR", "RATE_LIMITED", "SERVER_ERROR", "LOCKED")) {
                                    retryable = true
                                }
                            }
                        }
                    } else {
                        incomplete = true
                    }
                } else {
                    incomplete = true
                }

                if (totalAppliedOps > 0) {
                    container.ledgerRepo.notifyChanged()
                }

                val pendingOutbox = runCatching { container.syncStateRepo.countPendingOutbox() }.getOrDefault(0)
                val openConflicts = runCatching { container.syncStateRepo.listOpenConflicts().size }.getOrDefault(0)
                val mode = when {
                    container.lockManager.state.value.syncAndOAuthLocked -> VaultStateMode.LOCKED
                    pendingOutbox > 0 -> VaultStateMode.UNSYNCED
                    incomplete -> VaultStateMode.UNKNOWN
                    else -> VaultStateMode.READY
                }
                WidgetSnapshotStore.saveSafeStatus(
                    applicationContext,
                    WidgetSafeStatus(
                        stateMode = mode,
                        pendingOutboxCount = pendingOutbox,
                        openConflictCount = openConflicts,
                        updatedAt = Instant.now().toString(),
                    ),
                )
            }
        }

        try {
            GildstepGlanceWidget().updateAll(applicationContext)
        } catch (_: Exception) {
            // No pinned widget instance
        }
        return when {
            retryable && runAttemptCount < 3 -> Result.retry()
            incomplete -> Result.failure()
            else -> Result.success()
        }
    }

    companion object {
        private val configJson = Json { ignoreUnknownKeys = true }

        internal suspend fun buildTransportForConfig(
            context: Context,
            container: GildstepAppContainer,
            ledgerId: String,
            cfg: SyncTransportConfigRecord,
            trustedDevices: List<TrustedDeviceRecord>,
        ): SyncTransport? {
            val cfgObj = runCatching { configJson.parseToJsonElement(cfg.configJson).jsonObject }.getOrNull()
            val safTree = cfgObj?.get("treeUri")?.jsonPrimitive?.content
            return when (cfg.transportId) {
                "tailscale" -> (DirectPeerTargetValidator.evaluate(cfg, trustedDevices) as? DirectPeerEligibility.Eligible)
                    ?.target
                    ?.let {
                        TailscaleTransport(
                            rawBaseUrl = it.endpointUrl,
                            peerServerEd25519PublicKeyB64 = it.peerEd25519PubB64,
                            expectedServerDeviceId = it.serverDeviceId,
                        )
                    }
                "lan" -> (DirectPeerTargetValidator.evaluate(cfg, trustedDevices) as? DirectPeerEligibility.Eligible)
                    ?.target
                    ?.let {
                        DirectHttpTransport(
                            id = "lan",
                            policy = NetworkPolicyId.LOCAL_LAN_POLICY,
                            rawBaseUrl = it.endpointUrl,
                            peerServerEd25519PublicKeyB64 = it.peerEd25519PubB64,
                            expectedServerDeviceId = it.serverDeviceId,
                        )
                    }
                "google_drive" -> if (container.googleDriveOAuth.isClientIdConfigured && container.googleDriveOAuth.loadTokens() != null) {
                    GoogleDriveTransport(ledgerId, container.googleDriveOAuth)
                } else {
                    null
                }
                "webdav" -> {
                    val baseUrl = (cfgObj?.get("baseUrl") ?: cfgObj?.get("url"))?.jsonPrimitive?.content?.trim()
                    val username = cfgObj?.get("username")?.jsonPrimitive?.content?.trim()
                    val wrappedPwd = cfgObj?.get("wrappedPasswordB64")?.jsonPrimitive?.content?.trim()
                    val password = when {
                        !wrappedPwd.isNullOrBlank() -> (container.keyWrapper.unwrapSecretString(wrappedPwd) as? KeystoreResult.Ok)?.value
                        else -> cfgObj?.get("password")?.jsonPrimitive?.content
                    }
                    val bindingKey = cfgObj?.get("credentialBindingKey")?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
                    val allowPlaintextLanHttp = cfgObj?.get("allowPlaintextLanHttp")?.jsonPrimitive?.booleanOrNull == true
                    val allowLoopbackForTest = cfgObj?.get("allowLoopbackForTest")?.jsonPrimitive?.booleanOrNull == true
                    if (!baseUrl.isNullOrBlank() && !username.isNullOrBlank() && password != null) {
                        WebDavTransport(
                            rawBaseUrl = baseUrl,
                            username = username,
                            password = password,
                            ledgerId = ledgerId,
                            expectedCredentialBindingKey = bindingKey,
                            allowPlaintextLanHttp = allowPlaintextLanHttp,
                            allowLoopbackForTest = allowLoopbackForTest,
                        )
                    } else {
                        null
                    }
                }
                "folder_saf" -> safTree?.let { SafFolderTransport(context, it.toUri(), ledgerId) }
                "s3_compatible" -> {
                    val endpointUrl = cfgObj?.get("endpointUrl")?.jsonPrimitive?.content?.trim()
                    val region = cfgObj?.get("region")?.jsonPrimitive?.content?.trim().orEmpty().ifEmpty { "auto" }
                    val bucket = cfgObj?.get("bucket")?.jsonPrimitive?.content?.trim()
                    val prefix = cfgObj?.get("prefix")?.jsonPrimitive?.content?.trim().orEmpty().ifEmpty { "gildstep/" }
                    val style = S3AddressingStyle.fromWire(cfgObj?.get("addressingStyle")?.jsonPrimitive?.content)
                    val accessKeyId = cfgObj?.get("accessKeyId")?.jsonPrimitive?.content?.trim()
                    val secretKey = container.s3SecretStore.loadSecretAccessKey()
                    if (!endpointUrl.isNullOrBlank() && !bucket.isNullOrBlank() && !accessKeyId.isNullOrBlank() && !secretKey.isNullOrBlank()) {
                        S3CompatibleSyncClient(
                            rawEndpointUrl = endpointUrl,
                            region = region,
                            bucket = bucket,
                            rawPrefix = prefix,
                            addressingStyle = style,
                            accessKeyId = accessKeyId,
                            secretAccessKey = secretKey,
                            ledgerId = ledgerId,
                        )
                    } else {
                        null
                    }
                }
                else -> null
            }
        }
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
