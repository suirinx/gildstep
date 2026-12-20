package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.core.net.toUri
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.model.SyncCursorRecord
import io.github.suirinx.gildstep.model.SyncTransportConfigRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.security.KeystoreResult
import io.github.suirinx.gildstep.sync.CloudDriveSyncPreset
import io.github.suirinx.gildstep.sync.DirectPeerEligibility
import io.github.suirinx.gildstep.sync.DirectPeerTargetValidator
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.OverwriteSnapshotSyncEngine
import io.github.suirinx.gildstep.sync.SyncOverwriteDirection
import io.github.suirinx.gildstep.sync.SyncOverwritePreview
import io.github.suirinx.gildstep.sync.conflicts.ConflictResolutionChoice
import io.github.suirinx.gildstep.sync.pairing.DevicePairingQrPayload
import io.github.suirinx.gildstep.sync.transports.DirectHttpTransport
import io.github.suirinx.gildstep.sync.transports.PairingInitiateResult
import io.github.suirinx.gildstep.sync.transports.S3AddressingStyle
import io.github.suirinx.gildstep.sync.transports.S3CompatibleSyncClient
import io.github.suirinx.gildstep.sync.transports.S3CompatibleSyncConfig
import io.github.suirinx.gildstep.sync.transports.SafFolderTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportErrorCode
import io.github.suirinx.gildstep.sync.transports.SyncTransportException
import io.github.suirinx.gildstep.sync.transports.TailscaleTransport
import java.io.File
import java.net.URI
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Immutable
data class SyncDestinationProgress(
    val transportId: String,
    val targetName: String,
    val endpointUrl: String,
    val isTailscale: Boolean,
    val lastSuccessAt: String?,
    val pendingUploadCount: Int?,
    val status: String, // "syncing" | "error" | "pending" | "synced" | "paired" | "revoked" | "inactive"
    val canSync: Boolean = true,
    val lastErrorCode: String? = null,
)

data class SyncUiState(
    val isLoading: Boolean = true,
    val isSyncing: Boolean = false,
    val syncingTransportId: String? = null,
    val isBackupBusy: Boolean = false,
    val ledgerIdShort: String = "",
    val pendingOutboxCount: Int = 0,
    val openConflicts: List<SyncConflictRecord> = emptyList(),
    val trustedDevices: List<TrustedDeviceRecord> = emptyList(),
    val transportConfigs: List<SyncTransportConfigRecord> = emptyList(),
    val cursors: List<SyncCursorRecord> = emptyList(),
    val destinationProgress: List<SyncDestinationProgress> = emptyList(),
    val syncAndOAuthLockedByKeystore: Boolean = false,
    val googleDriveClientConfigured: Boolean = false,
    val isDemoMode: Boolean = false,
    val syncMode: String = OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED,
    val selectedCloudDrivePreset: CloudDriveSyncPreset = CloudDriveSyncPreset.GOOGLE_DRIVE,
    val s3Config: S3CompatibleSyncConfig = S3CompatibleSyncConfig(),
    val safTreeUri: String? = null,
    val safFileUri: String? = null,
    val protectedBrokerAccounts: List<String> = emptyList(),
    val pendingOverwritePreview: SyncOverwritePreview? = null,
    val pendingSasCode: String? = null,
    val pendingPeerEndpoint: String? = null,
    val lastBackupAt: String? = null,
    val lastBackupFileName: String? = null,
    val recentBackups: List<File> = emptyList(),
    val statusNotice: String? = null,
)

/**
 * Task-scoped ViewModel for Multi-Device Sync (Tailscale / LAN / WebDAV / SAF / Google Drive),
 * Zero-Secret QR + 6-Digit SAS Pairing, 1-Click Conflict Resolution, and clearly separated
 * local `.sqlite.bak` snapshots vs portable passphrase-encrypted `.gsbackup` archives (P0-18).
 */
class SyncViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(SyncUiState())
    val uiState: StateFlow<SyncUiState> = _uiState.asStateFlow()

    private val json = Json { ignoreUnknownKeys = true }

    private var activePairingQr: DevicePairingQrPayload? = null
    private var activePairingTransport: DirectHttpTransport? = null
    private var activePairingInit: PairingInitiateResult? = null
    private var pendingOverwritePassphrase: String? = null
    private var pendingOverwriteRemoteBytes: ByteArray? = null
    private val manualTrigger = MutableStateFlow(0L)

    init {
        viewModelScope.launch {
            container.ledgerRevision.collectLatest {
                loadState()
            }
        }
        viewModelScope.launch {
            manualTrigger.collectLatest {
                if (it > 0L) loadState()
            }
        }
        viewModelScope.launch {
            container.preferencesRevision.collectLatest {
                if (it > 0L) loadState()
            }
        }
    }

    /**
     * Step 1 of QR/SAS Pairing: parses zero-secret `gildstep://pair/v1?...` URI, selects the best
     * Tailscale or LAN endpoint, connects to `/v1/handshake` (`pair`), and surfaces the 6-digit SAS code.
     */
    fun startQrPairing(rawQrUri: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (container.lockManager.state.value.syncAndOAuthLocked) {
                _uiState.update { it.copy(statusNotice = "KEYSTORE_LOCKED") }
                return@launch
            }
            if (_uiState.value.isSyncing) return@launch
            _uiState.update { it.copy(isSyncing = true, statusNotice = null) }
            runCatching {
                val qr = container.pairingManager.parseZeroSecretQrPayload(rawQrUri)
                val endpoint = qr.candidateAddresses.firstOrNull()
                    ?: error("QR pairing payload contains no candidate addresses")
                val host = URI(endpoint).host.orEmpty().lowercase()
                val isTailscale = host.endsWith(".ts.net") || NetworkPolicies.isTailscaleCgnatOrUla(host)
                val transport = if (isTailscale) {
                    TailscaleTransport(rawBaseUrl = endpoint)
                } else {
                    DirectHttpTransport(id = "lan", policy = NetworkPolicyId.LOCAL_LAN_POLICY, rawBaseUrl = endpoint)
                }
                val identity = container.getOrCreateLocalDeviceIdentity()
                val initiated = transport.initiatePairing(qr, identity, container.localDeviceDisplayName)
                activePairingQr = qr
                activePairingTransport = transport
                activePairingInit = initiated
                initiated to endpoint
            }.onSuccess { (initiated, endpoint) ->
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        pendingSasCode = initiated.sasCode,
                        pendingPeerEndpoint = endpoint,
                        statusNotice = "SAS_READY",
                    )
                }
            }.onFailure {
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        pendingSasCode = null,
                        statusNotice = "PAIRING_FAILED",
                    )
                }
            }
        }
    }

    /**
     * Step 2 of QR/SAS Pairing: after both screens confirm the identical 6-digit SAS code,
     * retrieves Desktop's encrypted `VaultBootstrapPayload`, installs `vault_key_ring` & `trusted_devices`,
     * and saves the peer endpoint for daily QR-free sync.
     */
    fun confirmSasAndCompletePairing() {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            val qr = activePairingQr ?: return@launch
            val transport = activePairingTransport ?: return@launch
            val initiated = activePairingInit ?: return@launch
            val endpoint = _uiState.value.pendingPeerEndpoint ?: return@launch

            _uiState.update { it.copy(isSyncing = true) }
            runCatching {
                val identity = container.getOrCreateLocalDeviceIdentity()
                val (_, bootstrap) = transport.completePairingAfterSasConfirm(
                    qr = qr,
                    localIdentity = identity,
                    localDisplayName = container.localDeviceDisplayName,
                    initiated = initiated,
                )
                val keyManager = container.createVaultKeyManagerForBootstrap(bootstrap.ledgerId)
                container.pairingManager.applyPairingBootstrap(
                    bootstrap = bootstrap,
                    localIdentity = identity,
                    localDisplayName = container.localDeviceDisplayName,
                    keyManager = keyManager,
                    wrapMasterKeyForStorage = { rawKey ->
                        when (val res = container.keyWrapper.wrapMasterKey(rawKey)) {
                            is KeystoreResult.Ok -> res.value to "android_keystore"
                            is KeystoreResult.Unavailable -> error("Keystore unavailable: ${res.reason}")
                        }
                    },
                )
                container.installAdoptedVaultKeyManager(keyManager)
                val cfgJson = buildJsonObject {
                    put("endpointUrl", JsonPrimitive(endpoint))
                    put("peerEd25519PubB64", JsonPrimitive(bootstrap.serverDevice.ed25519PublicKeyB64))
                    put("serverDeviceId", JsonPrimitive(bootstrap.serverDevice.deviceId))
                }.toString()
                container.syncStateRepo.upsertTransportConfig(
                    SyncTransportConfigRecord(
                        transportId = transport.id,
                        enabled = true,
                        configJson = cfgJson,
                        lastSyncAt = null,
                        lastStatus = "paired",
                        updatedAt = Instant.now().toString(),
                    ),
                )
                transport.disconnect()
                container.ledgerRepo.notifyChanged()
            }.onSuccess {
                activePairingQr = null
                activePairingTransport = null
                activePairingInit = null
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        pendingSasCode = null,
                        pendingPeerEndpoint = null,
                        statusNotice = "PAIRING_COMPLETE",
                    )
                }
                refresh()
            }.onFailure {
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        statusNotice = "SAS_CONFIRM_FAILED",
                    )
                }
            }
        }
    }

    fun cancelPendingPairing() {
        viewModelScope.launch {
            runCatching { activePairingTransport?.disconnect() }
            activePairingQr = null
            activePairingTransport = null
            activePairingInit = null
            _uiState.update { it.copy(pendingSasCode = null, pendingPeerEndpoint = null) }
        }
    }

    fun syncDirectPeerNow(endpointUrl: String, isTailscale: Boolean) {
        val transportId = if (isTailscale) "tailscale" else "lan"
        launchSync(transportId = transportId) { _, _ ->
            val configs = runCatching { container.syncStateRepo.listTransportConfigs() }.getOrDefault(emptyList())
            val devices = runCatching { container.syncStateRepo.listTrustedDevices() }.getOrDefault(emptyList())
            val target = DirectPeerTargetValidator.resolveEligibleForEndpoint(
                transportId = transportId,
                endpointUrl = endpointUrl,
                configs = configs,
                trustedDevices = devices,
            ) ?: throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REVOKED,
                "Direct sync target is disabled, revoked, or missing matching trusted peer key",
                retryable = false,
            )
            if (isTailscale) {
                TailscaleTransport(
                    rawBaseUrl = target.endpointUrl,
                    peerServerEd25519PublicKeyB64 = target.peerEd25519PubB64,
                    expectedServerDeviceId = target.serverDeviceId,
                )
            } else {
                DirectHttpTransport(
                    id = "lan",
                    policy = NetworkPolicyId.LOCAL_LAN_POLICY,
                    rawBaseUrl = target.endpointUrl,
                    peerServerEd25519PublicKeyB64 = target.peerEd25519PubB64,
                    expectedServerDeviceId = target.serverDeviceId,
                )
            }
        }
    }

    internal fun syncWithTransport(transport: SyncTransport) {
        launchSync(transportId = transport.id) { _, _ -> transport }
    }

    private fun launchSync(
        transportId: String? = null,
        buildTransport: suspend (ledgerId: String, localDeviceId: String) -> SyncTransport,
    ) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (container.recoveryGuard.isWriteBlocked) return@launch
            if (_uiState.value.isSyncing) return@launch
            _uiState.update { it.copy(isSyncing = true, syncingTransportId = transportId, statusNotice = null) }
            runCatching {
                withContext(Dispatchers.IO) {
                    val ledgerId = container.ledgerRepo.getLedgerId()
                        ?: container.ledgerRepo.initializeFreshVaultIdentity()
                    val identity = container.getOrCreateLocalDeviceIdentity()
                    val keyManager = container.getOrInitializeVaultKeyManager(ledgerId)
                    val transport = buildTransport(ledgerId, identity.deviceId)
                    val coordinator = container.createSyncCoordinator(ledgerId)
                    coordinator.syncWithTransport(transport, identity, keyManager)
                }
            }.onSuccess { summary ->
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        syncingTransportId = null,
                        statusNotice = when {
                            !summary.succeeded -> summary.errorCode?.takeIf { code -> code.isNotBlank() } ?: "SYNC_FAILED"
                            summary.quarantinedConflicts > 0 -> "SYNC_CONFLICTS"
                            summary.pendingOps > 0 -> "SYNC_PENDING"
                            else -> "SYNC_OK:+${summary.appliedOps}/↑${summary.uploadedOps}"
                        },
                    )
                }
                refresh()
            }.onFailure { err ->
                val errorNotice = when (err) {
                    is SyncTransportException -> err.code.name
                    else -> "SYNC_FAILED"
                }
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        syncingTransportId = null,
                        statusNotice = errorNotice,
                    )
                }
            }
        }
    }

    fun saveS3Config(
        endpointUrl: String,
        region: String,
        bucket: String,
        prefix: String,
        addressingStyle: S3AddressingStyle,
        accessKeyId: String,
        secretAccessKeyInput: String?,
        enabled: Boolean = true,
    ) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (container.lockManager.state.value.syncAndOAuthLocked) {
                _uiState.update { it.copy(statusNotice = "KEYSTORE_LOCKED") }
                return@launch
            }
            runCatching {
                withContext(Dispatchers.IO) {
                    val trimmedEndpoint = endpointUrl.trim().trimEnd('/')
                    val trimmedBucket = bucket.trim()
                    val trimmedRegion = region.trim().ifEmpty { "auto" }
                    val trimmedKey = accessKeyId.trim()
                    NetworkPolicies.assertOutboundUrl(NetworkPolicyId.S3_COMPATIBLE_POLICY, trimmedEndpoint)
                    io.github.suirinx.gildstep.sync.transports.AwsSigV4Signer.validateBucket(trimmedBucket, addressingStyle)
                    if (!secretAccessKeyInput.isNullOrBlank()) {
                        container.s3SecretStore.saveSecretAccessKey(secretAccessKeyInput.trim())
                    }
                    val hasSecret = container.s3SecretStore.hasSecretAccessKey()
                    require(trimmedKey.isNotEmpty() && hasSecret) { "S3_CREDENTIALS_REQUIRED" }
                    val cleanCfg = S3CompatibleSyncConfig(
                        endpointUrl = trimmedEndpoint,
                        region = trimmedRegion,
                        bucket = trimmedBucket,
                        prefix = prefix.trim().ifEmpty { "gildstep/" },
                        addressingStyle = addressingStyle.wireValue,
                        accessKeyId = trimmedKey,
                        hasSecretAccessKey = true,
                    )
                    container.syncStateRepo.upsertTransportConfig(
                        SyncTransportConfigRecord(
                            transportId = "s3_compatible",
                            enabled = enabled,
                            configJson = json.encodeToString(S3CompatibleSyncConfig.serializer(), cleanCfg),
                            lastStatus = "idle",
                            updatedAt = Instant.now().toString(),
                        ),
                    )
                }
            }.onSuccess {
                _uiState.update { it.copy(statusNotice = "S3_CONFIG_SAVED") }
                refresh()
            }.onFailure { err ->
                _uiState.update { it.copy(statusNotice = "S3_CONFIG_INVALID:${err.message?.take(48).orEmpty()}") }
            }
        }
    }

    fun syncS3Now() {
        launchSync(transportId = "s3_compatible") { ledgerId, _ ->
            val cfg = _uiState.value.s3Config
            val secret = container.s3SecretStore.loadSecretAccessKey()
                ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "S3 secret missing", retryable = false)
            S3CompatibleSyncClient(
                rawEndpointUrl = cfg.endpointUrl,
                region = cfg.region,
                bucket = cfg.bucket,
                rawPrefix = cfg.prefix,
                addressingStyle = S3AddressingStyle.fromWire(cfg.addressingStyle),
                accessKeyId = cfg.accessKeyId,
                secretAccessKey = secret,
                ledgerId = ledgerId,
            )
        }
    }

    fun selectCloudDrivePreset(preset: CloudDriveSyncPreset) {
        _uiState.update { it.copy(selectedCloudDrivePreset = preset) }
        viewModelScope.launch {
            if (container.isDemoMode.value) return@launch
            runCatching {
                withContext(Dispatchers.IO) {
                    val cur = _uiState.value
                    val cfgJson = buildJsonObject {
                        cur.safTreeUri?.let { put("treeUri", JsonPrimitive(it)) }
                        cur.safFileUri?.let { put("fileUri", JsonPrimitive(it)) }
                        put("cloudDrivePreset", JsonPrimitive(preset.id))
                        put("syncMode", JsonPrimitive(OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED))
                    }.toString()
                    container.syncStateRepo.upsertTransportConfig(
                        SyncTransportConfigRecord(
                            transportId = "folder_saf",
                            enabled = !cur.safTreeUri.isNullOrBlank() || !cur.safFileUri.isNullOrBlank(),
                            configJson = cfgJson,
                            lastStatus = "idle",
                            updatedAt = Instant.now().toString(),
                        ),
                    )
                }
            }
        }
    }

    fun saveSafFolderUri(treeUri: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            val clean = treeUri.trim()
            if (clean.isEmpty()) return@launch
            runCatching {
                withContext(Dispatchers.IO) {
                    val preset = _uiState.value.selectedCloudDrivePreset
                    val cfgJson = buildJsonObject {
                        put("treeUri", JsonPrimitive(clean))
                        put("cloudDrivePreset", JsonPrimitive(preset.id))
                        put("syncMode", JsonPrimitive(OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED))
                    }.toString()
                    container.syncStateRepo.upsertTransportConfig(
                        SyncTransportConfigRecord(
                            transportId = "folder_saf",
                            enabled = true,
                            configJson = cfgJson,
                            lastStatus = "idle",
                            updatedAt = Instant.now().toString(),
                        ),
                    )
                }
            }.onSuccess {
                _uiState.update { it.copy(statusNotice = "SAF_FOLDER_SAVED") }
                refresh()
            }.onFailure {
                _uiState.update { it.copy(statusNotice = "SAF_FOLDER_SAVE_FAILED") }
            }
        }
    }

    fun saveSafFileUri(fileUri: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            val clean = fileUri.trim()
            if (clean.isEmpty()) return@launch
            runCatching {
                withContext(Dispatchers.IO) {
                    val preset = _uiState.value.selectedCloudDrivePreset
                    val cfgJson = buildJsonObject {
                        put("fileUri", JsonPrimitive(clean))
                        put("cloudDrivePreset", JsonPrimitive(preset.id))
                        put("syncMode", JsonPrimitive(OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED))
                    }.toString()
                    container.syncStateRepo.upsertTransportConfig(
                        SyncTransportConfigRecord(
                            transportId = "folder_saf",
                            enabled = true,
                            configJson = cfgJson,
                            lastStatus = "idle",
                            updatedAt = Instant.now().toString(),
                        ),
                    )
                }
            }.onSuccess {
                _uiState.update { it.copy(statusNotice = "SAF_FILE_SAVED") }
                refresh()
            }.onFailure {
                _uiState.update { it.copy(statusNotice = "SAF_FOLDER_SAVE_FAILED") }
            }
        }
    }

    fun prepareCloudOverwritePush(passphrase: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (passphrase.length < 8) {
                _uiState.update { it.copy(statusNotice = "PASSPHRASE_TOO_SHORT") }
                return@launch
            }
            val st = _uiState.value
            if (st.safTreeUri.isNullOrBlank() && st.safFileUri.isNullOrBlank()) {
                _uiState.update { it.copy(statusNotice = "SAF_FOLDER_NOT_CONFIGURED") }
                return@launch
            }
            _uiState.update { it.copy(isSyncing = true, statusNotice = null) }
            runCatching {
                val existingBytes = withContext(Dispatchers.IO) { readCurrentSafSnapshotBytes(st) }
                val targetLabel = "${st.selectedCloudDrivePreset.labelEn} (${OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME})"
                container.overwriteSyncEngine.previewPushOverwrite(
                    targetLabel = targetLabel,
                    existingRemoteBytes = existingBytes,
                    passphrase = passphrase,
                )
            }.onSuccess { preview ->
                pendingOverwritePassphrase = passphrase
                pendingOverwriteRemoteBytes = null
                _uiState.update { it.copy(isSyncing = false, pendingOverwritePreview = preview) }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        statusNotice = if (err.message == "DEMO_MODE_SYNC_BLOCKED") "DEMO_MODE_SYNC_BLOCKED" else "OVERWRITE_PREVIEW_FAILED",
                    )
                }
            }
        }
    }

    fun prepareCloudOverwritePull(passphrase: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (passphrase.isBlank()) {
                _uiState.update { it.copy(statusNotice = "PASSPHRASE_TOO_SHORT") }
                return@launch
            }
            val st = _uiState.value
            if (st.safTreeUri.isNullOrBlank() && st.safFileUri.isNullOrBlank()) {
                _uiState.update { it.copy(statusNotice = "SAF_FOLDER_NOT_CONFIGURED") }
                return@launch
            }
            _uiState.update { it.copy(isSyncing = true, statusNotice = null) }
            runCatching {
                val remoteBytes = withContext(Dispatchers.IO) { readCurrentSafSnapshotBytes(st) }
                    ?: error("REMOTE_SNAPSHOT_NOT_FOUND")
                val targetLabel = "${st.selectedCloudDrivePreset.labelEn} (${OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME})"
                val preview = container.overwriteSyncEngine.previewPullOverwrite(
                    targetLabel = targetLabel,
                    remoteBytes = remoteBytes,
                    passphrase = passphrase,
                )
                preview to remoteBytes
            }.onSuccess { (preview, remoteBytes) ->
                pendingOverwritePassphrase = passphrase
                pendingOverwriteRemoteBytes = remoteBytes
                _uiState.update { it.copy(isSyncing = false, pendingOverwritePreview = preview) }
            }.onFailure { err ->
                val code = when (err.message) {
                    "DEMO_MODE_SYNC_BLOCKED" -> "DEMO_MODE_SYNC_BLOCKED"
                    "REMOTE_SNAPSHOT_NOT_FOUND" -> "REMOTE_SNAPSHOT_NOT_FOUND"
                    else -> "OVERWRITE_DECRYPT_FAILED"
                }
                _uiState.update { it.copy(isSyncing = false, statusNotice = code) }
            }
        }
    }

    fun confirmAndExecutePendingOverwrite() {
        val preview = _uiState.value.pendingOverwritePreview ?: return
        val passphrase = pendingOverwritePassphrase
        val remoteBytes = pendingOverwriteRemoteBytes
        pendingOverwritePassphrase = null
        pendingOverwriteRemoteBytes = null
        _uiState.update { it.copy(pendingOverwritePreview = null, isSyncing = true, statusNotice = null) }

        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(isSyncing = false, statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (passphrase.isNullOrBlank()) {
                _uiState.update { it.copy(isSyncing = false, statusNotice = "PASSPHRASE_TOO_SHORT") }
                return@launch
            }
            val st = _uiState.value
            runCatching {
                when (preview.direction) {
                    SyncOverwriteDirection.PUSH_OVERWRITE_REMOTE -> {
                        container.overwriteSyncEngine.executePushOverwrite(
                            passphrase = passphrase,
                            confirmedOverwrite = true,
                            sourceDeviceName = container.localDeviceDisplayName,
                            writeEncryptedBytes = { bytes -> writeCurrentSafSnapshotBytes(st, bytes) },
                        )
                    }
                    SyncOverwriteDirection.PULL_OVERWRITE_LOCAL -> {
                        val bytes = remoteBytes ?: error("REMOTE_SNAPSHOT_NOT_FOUND")
                        container.overwriteSyncEngine.executePullOverwrite(
                            remoteBytes = bytes,
                            passphrase = passphrase,
                            confirmedOverwrite = true,
                        )
                    }
                }
            }.onSuccess { res ->
                val notice = if (res.direction == SyncOverwriteDirection.PUSH_OVERWRITE_REMOTE) {
                    "OVERWRITE_PUSH_OK:${res.syncedAccountCount}:${res.syncedEventCount}:${res.protectedBrokerAccountCount}"
                } else {
                    "OVERWRITE_PULL_OK:${res.syncedAccountCount}:${res.syncedEventCount}:${res.protectedBrokerAccountCount}"
                }
                _uiState.update { it.copy(isSyncing = false, statusNotice = notice) }
                refresh()
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isSyncing = false,
                        statusNotice = if (err.message == "DEMO_MODE_SYNC_BLOCKED") "DEMO_MODE_SYNC_BLOCKED" else "OVERWRITE_SYNC_FAILED",
                    )
                }
            }
        }
    }

    fun cancelPendingOverwrite() {
        pendingOverwritePassphrase = null
        pendingOverwriteRemoteBytes = null
        _uiState.update { it.copy(pendingOverwritePreview = null) }
    }

    private fun readCurrentSafSnapshotBytes(st: SyncUiState): ByteArray? = when {
        !st.safFileUri.isNullOrBlank() ->
            OverwriteSnapshotSyncEngine.readSnapshotFromSafDocument(container.appContext, st.safFileUri.toUri())
        !st.safTreeUri.isNullOrBlank() ->
            OverwriteSnapshotSyncEngine.readSnapshotFromSafTree(container.appContext, st.safTreeUri.toUri())
        else -> null
    }

    private fun writeCurrentSafSnapshotBytes(st: SyncUiState, bytes: ByteArray) {
        when {
            !st.safFileUri.isNullOrBlank() ->
                OverwriteSnapshotSyncEngine.writeSnapshotToSafDocument(container.appContext, st.safFileUri.toUri(), bytes)
            !st.safTreeUri.isNullOrBlank() ->
                OverwriteSnapshotSyncEngine.writeSnapshotToSafTree(container.appContext, st.safTreeUri.toUri(), bytes)
            else -> error("SAF_FOLDER_NOT_CONFIGURED")
        }
    }

    fun syncSafFolderNow() {
        val tree = _uiState.value.safTreeUri
        if (tree.isNullOrBlank()) {
            _uiState.update { it.copy(statusNotice = "SAF_FOLDER_NOT_CONFIGURED") }
            return
        }
        launchSync(transportId = "folder_saf") { ledgerId, _ ->
            SafFolderTransport(container.appContext, tree.toUri(), ledgerId)
        }
    }

    fun saveByoGoogleDriveClientId(clientId: String) {
        viewModelScope.launch {
            runCatching {
                container.googleDriveOAuth.setByoClientId(clientId)
            }.onSuccess {
                _uiState.update { it.copy(statusNotice = "GDRIVE_BYO_SAVED") }
                refresh()
            }.onFailure {
                _uiState.update { it.copy(statusNotice = "GDRIVE_SAVE_FAILED") }
            }
        }
    }

    fun resolveConflictOneClick(conflictId: String, choice: String) {
        viewModelScope.launch {
            runCatching {
                val conflict = _uiState.value.openConflicts.firstOrNull { it.conflictId == conflictId }
                    ?: error("Conflict not found")
                val ledgerId = container.ledgerRepo.getLedgerId()
                    ?: container.ledgerRepo.initializeFreshVaultIdentity()
                val identity = container.getOrCreateLocalDeviceIdentity()
                val keyManager = container.getOrInitializeVaultKeyManager(ledgerId)
                val parsedChoice = runCatching { ConflictResolutionChoice.valueOf(choice.trim().uppercase()) }
                    .getOrElse { throw IllegalArgumentException("INVALID_CONFLICT_CHOICE:$choice") }
                container.createConflictResolver(ledgerId).resolveOneClick(
                    conflict = conflict,
                    choice = parsedChoice,
                    ledgerId = ledgerId,
                    keyEpoch = keyManager.activeKeyEpoch,
                    localIdentity = identity,
                )
            }.onSuccess {
                _uiState.update { it.copy(statusNotice = "CONFLICT_RESOLVED") }
                refresh()
            }.onFailure {
                _uiState.update { it.copy(statusNotice = "CONFLICT_RESOLVE_FAILED") }
            }
        }
    }

    /** Local unencrypted SQLite snapshot (`.sqlite.bak`, device-local only). */
    fun triggerLocalAutoBackup() {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (_uiState.value.isBackupBusy) return@launch
            _uiState.update { it.copy(isBackupBusy = true, statusNotice = null) }
            runCatching {
                val receipt = container.recoveryGuard.createAutomaticLocalBackup(
                    dbHelper = container.ledgerDbHelper,
                    trigger = AutoBackupTrigger.DAILY,
                )
                container.preferencesRepo.update {
                    it.copy(lastBackupAt = receipt.createdAtUtc, lastBackupPath = receipt.file.name)
                }
                receipt
            }.onSuccess { receipt ->
                _uiState.update {
                    it.copy(
                        isBackupBusy = false,
                        lastBackupFileName = receipt.file.name,
                        statusNotice = "SQLITE_SNAPSHOT_SAVED:${receipt.file.name}",
                    )
                }
                refresh()
            }.onFailure {
                _uiState.update { it.copy(isBackupBusy = false, statusNotice = "BACKUP_FAILED") }
            }
        }
    }

    /**
     * P0-18: Creates a portable passphrase-encrypted `.gsbackup` archive (`scrypt + AES-256-GCM`)
     * interoperable with Desktop & Android recovery.
     */
    fun createPassphraseEncryptedGsbackup(passphrase: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (_uiState.value.isBackupBusy) return@launch
            if (passphrase.length < 8) {
                _uiState.update { it.copy(statusNotice = "PASSPHRASE_TOO_SHORT") }
                return@launch
            }
            _uiState.update { it.copy(isBackupBusy = true, statusNotice = null) }
            runCatching {
                val receipt = withContext(Dispatchers.Default) {
                    container.recoveryGuard.createPassphraseEncryptedGsbackup(
                        dbHelper = container.ledgerDbHelper,
                        passphrase = passphrase,
                    )
                }
                container.preferencesRepo.update {
                    it.copy(lastBackupAt = receipt.createdAtUtc, lastBackupPath = receipt.file.name)
                }
                receipt
            }.onSuccess { receipt ->
                _uiState.update {
                    it.copy(
                        isBackupBusy = false,
                        lastBackupFileName = receipt.file.name,
                        statusNotice = "GSBACKUP_SAVED:${receipt.file.name}",
                    )
                }
                refresh()
            }.onFailure {
                _uiState.update { it.copy(isBackupBusy = false, statusNotice = "BACKUP_FAILED") }
            }
        }
    }

    /** P0-18 + P1-9: Restores a portable `.gsbackup` archive using its passphrase under the centralized DB-swap lock. */
    fun restorePassphraseEncryptedGsbackup(archiveBytes: ByteArray, passphrase: String) {
        viewModelScope.launch {
            if (container.isDemoMode.value) {
                _uiState.update { it.copy(statusNotice = "DEMO_MODE_SYNC_BLOCKED") }
                return@launch
            }
            if (_uiState.value.isBackupBusy) return@launch
            _uiState.update { it.copy(isBackupBusy = true, statusNotice = null) }
            runCatching {
                withContext(Dispatchers.Default) {
                    container.restoreLedgerFromGsbackupBytes(archiveBytes, passphrase)
                }
            }.onSuccess {
                _uiState.update {
                    it.copy(
                        isBackupBusy = false,
                        statusNotice = "GSBACKUP_RESTORED",
                    )
                }
                refresh()
            }.onFailure {
                _uiState.update {
                    it.copy(
                        isBackupBusy = false,
                        statusNotice = "RESTORE_FAILED",
                    )
                }
            }
        }
    }

    fun refresh() {
        manualTrigger.value += 1L
    }

    private data class SyncDbSnapshot(
        val ledgerIdShort: String,
        val pendingOutboxCount: Int,
        val openConflicts: List<SyncConflictRecord>,
        val trustedDevices: List<TrustedDeviceRecord>,
        val transportConfigs: List<SyncTransportConfigRecord>,
        val cursors: List<SyncCursorRecord>,
        val destinationProgress: List<SyncDestinationProgress>,
        val syncAndOAuthLockedByKeystore: Boolean,
        val googleDriveClientConfigured: Boolean,
        val isDemoMode: Boolean,
        val selectedCloudDrivePreset: CloudDriveSyncPreset,
        val s3Config: S3CompatibleSyncConfig,
        val safTreeUri: String?,
        val safFileUri: String?,
        val protectedBrokerAccounts: List<String>,
        val lastBackupAt: String?,
        val lastBackupFileName: String?,
        val recentBackups: List<File>,
    )

    private fun buildDestinationProgress(
        ledgerId: String,
        localDeviceId: String?,
        configs: List<SyncTransportConfigRecord>,
        devices: List<TrustedDeviceRecord>,
    ): List<SyncDestinationProgress> {
        return configs
            .filter { it.transportId == "tailscale" || it.transportId == "lan" }
            .sortedByDescending { it.updatedAt }
            .mapNotNull { cfg ->
                val eligibility = DirectPeerTargetValidator.evaluate(cfg, devices)
                val endpoint = when (eligibility) {
                    is DirectPeerEligibility.Eligible -> eligibility.target.endpointUrl
                    is DirectPeerEligibility.Ineligible -> eligibility.endpointUrl.orEmpty()
                }
                if (endpoint.isBlank()) return@mapNotNull null

                val peerDevice = when (eligibility) {
                    is DirectPeerEligibility.Eligible -> eligibility.target.peerDevice
                    is DirectPeerEligibility.Ineligible -> eligibility.peerDevice
                }
                val canSync = eligibility is DirectPeerEligibility.Eligible
                val hostFallback = runCatching { URI(endpoint).host }.getOrNull()?.takeIf { it.isNotBlank() } ?: endpoint
                val targetName = peerDevice?.displayName?.takeIf { it.isNotBlank() } ?: hostFallback
                val isTailscale = cfg.transportId == "tailscale"

                // Direct LAN/Tailscale per-peer delivery scope (null/unknown until first confirmed direct sync!)
                val perTargetPending: Int? = if (eligibility is DirectPeerEligibility.Eligible &&
                    ledgerId.isNotBlank() &&
                    !localDeviceId.isNullOrBlank()
                ) {
                    val scope = DirectHttpTransport.directDeliveryScopeKey(
                        ledgerId = ledgerId,
                        transportId = cfg.transportId,
                        rawEndpointUrl = endpoint,
                        serverDeviceId = eligibility.target.serverDeviceId,
                    )
                    runCatching {
                        if (container.operationStore.hasDeliveryScope(scope)) {
                            container.operationStore.listUndelivered(scope, ledgerId, localDeviceId).size
                        } else {
                            null
                        }
                    }.getOrNull()
                } else {
                    null
                }

                // Never treat pairing timestamp as a completed sync timestamp!
                val lastSuccessAt = cfg.lastSyncAt?.takeIf { it.isNotBlank() && cfg.lastStatus != "paired" }
                val status = when (eligibility) {
                    is DirectPeerEligibility.Ineligible -> when (eligibility.reason) {
                        "revoked" -> "revoked"
                        else -> "inactive"
                    }
                    is DirectPeerEligibility.Eligible -> when {
                        cfg.lastStatus == "error" -> "error"
                        perTargetPending != null && perTargetPending > 0 -> "pending"
                        !lastSuccessAt.isNullOrBlank() -> "synced"
                        else -> "paired"
                    }
                }
                SyncDestinationProgress(
                    transportId = cfg.transportId,
                    targetName = targetName,
                    endpointUrl = endpoint,
                    isTailscale = isTailscale,
                    lastSuccessAt = lastSuccessAt,
                    pendingUploadCount = perTargetPending,
                    status = status,
                    canSync = canSync,
                    lastErrorCode = cfg.lastErrorCode,
                )
            }
    }

    private suspend fun loadState() {
        if (container.recoveryGuard.isWriteBlocked) return
        val snapshot = withContext(Dispatchers.IO) {
            val ledgerId = container.ledgerRepo.getLedgerId().orEmpty()
            val prefs = container.preferencesRepo.preferences.value
            val backups = container.recoveryGuard.listAutomaticBackups()
            val pendingOutbox = container.syncStateRepo.countPendingOutbox()
            val openConflicts = container.syncStateRepo.listOpenConflicts()
            val trustedDevices = container.syncStateRepo.listTrustedDevices()
            val transportConfigs = container.syncStateRepo.listTransportConfigs()
            val cursors = container.syncStateRepo.listCursors()
            // Strictly read-only: NEVER call getOrCreateLocalDeviceIdentity() from loadState()!
            val localDeviceId = container.readLocalDeviceIdReadOnly()
            val destinationProgress = buildDestinationProgress(
                ledgerId = ledgerId,
                localDeviceId = localDeviceId,
                configs = transportConfigs,
                devices = trustedDevices,
            )
            val s3Raw = transportConfigs.firstOrNull { it.transportId == "s3_compatible" }?.configJson
            val parsedS3 = (s3Raw?.let { runCatching { json.decodeFromString(S3CompatibleSyncConfig.serializer(), it) }.getOrNull() }
                ?: S3CompatibleSyncConfig()).copy(hasSecretAccessKey = container.s3SecretStore.hasSecretAccessKey())
            val safRaw = transportConfigs.firstOrNull { it.transportId == "folder_saf" }?.configJson
            val safObj = safRaw?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }
            val safUri = safObj?.get("treeUri")?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
            val safFileUri = safObj?.get("fileUri")?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
            val drivePreset = CloudDriveSyncPreset.fromId(safObj?.get("cloudDrivePreset")?.jsonPrimitive?.content)
            val protectedBrokers = runCatching {
                container.overwriteSyncEngine.listProtectedBrokerAccounts().map { it.second }
            }.getOrDefault(emptyList())

            SyncDbSnapshot(
                ledgerIdShort = ledgerId.take(8),
                pendingOutboxCount = pendingOutbox,
                openConflicts = openConflicts,
                trustedDevices = trustedDevices,
                transportConfigs = transportConfigs,
                cursors = cursors,
                destinationProgress = destinationProgress,
                syncAndOAuthLockedByKeystore = container.lockManager.state.value.syncAndOAuthLocked,
                googleDriveClientConfigured = container.googleDriveOAuth.isClientIdConfigured,
                isDemoMode = container.isDemoMode.value,
                selectedCloudDrivePreset = drivePreset,
                s3Config = parsedS3,
                safTreeUri = safUri,
                safFileUri = safFileUri,
                protectedBrokerAccounts = protectedBrokers,
                lastBackupAt = prefs.lastBackupAt,
                lastBackupFileName = prefs.lastBackupPath,
                recentBackups = backups.take(8),
            )
        }
        // Merge strictly via atomic `update` so live transient flags (`isSyncing`, `isBackupBusy`,
        // `pendingSasCode`, `pendingPeerEndpoint`, `statusNotice`) are NEVER clobbered by a
        // concurrent `ledgerRevision` reload that began before an action finished!
        _uiState.update { current ->
            current.copy(
                isLoading = false,
                ledgerIdShort = snapshot.ledgerIdShort,
                pendingOutboxCount = snapshot.pendingOutboxCount,
                openConflicts = snapshot.openConflicts,
                trustedDevices = snapshot.trustedDevices,
                transportConfigs = snapshot.transportConfigs,
                cursors = snapshot.cursors,
                destinationProgress = snapshot.destinationProgress,
                syncAndOAuthLockedByKeystore = snapshot.syncAndOAuthLockedByKeystore,
                googleDriveClientConfigured = snapshot.googleDriveClientConfigured,
                isDemoMode = snapshot.isDemoMode,
                selectedCloudDrivePreset = snapshot.selectedCloudDrivePreset,
                s3Config = snapshot.s3Config,
                safTreeUri = snapshot.safTreeUri,
                safFileUri = snapshot.safFileUri,
                protectedBrokerAccounts = snapshot.protectedBrokerAccounts,
                lastBackupAt = snapshot.lastBackupAt,
                lastBackupFileName = snapshot.lastBackupFileName,
                recentBackups = snapshot.recentBackups,
            )
        }
    }
}
