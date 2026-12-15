package io.github.suirinx.gildstep.viewmodel

import android.content.Context
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.crypto.MobileSyncCodecException
import io.github.suirinx.gildstep.crypto.MobileSyncCrypto
import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.OptimisticProjectionMerger
import io.github.suirinx.gildstep.domain.ParsedNlDraft
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppMode
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.LocalDraftUploadStatus
import io.github.suirinx.gildstep.model.LocalPendingDraft
import io.github.suirinx.gildstep.model.MergedPortfolioState
import io.github.suirinx.gildstep.model.MobileDraftEntryPayload
import io.github.suirinx.gildstep.model.MobileDraftPayloadV1
import io.github.suirinx.gildstep.model.MobileProjectionPayloadV1
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.StorageHealthState
import io.github.suirinx.gildstep.model.SyncState
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.storage.CorruptedVaultReadOnlyException
import io.github.suirinx.gildstep.storage.LocalVaultStore
import io.github.suirinx.gildstep.storage.PersistedVaultState
import io.github.suirinx.gildstep.storage.VaultSecrets
import io.github.suirinx.gildstep.sync.LanSyncTransport
import io.github.suirinx.gildstep.sync.PullProjectionResult
import io.github.suirinx.gildstep.sync.SafDirectorySyncTransport
import io.github.suirinx.gildstep.sync.SyncTransport
import io.github.suirinx.gildstep.sync.SyncTransportException
import io.github.suirinx.gildstep.sync.WebDavSyncTransport
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

// ---------------------------------------------------------------------------
// Draft Creation Input Contracts (for Wave 2 Compose UI)
// ---------------------------------------------------------------------------

data class CreateTransactionDraftInput(
    val eventDate: String,
    val eventType: String, // "BUY" | "SELL" | "DIVIDEND" | "INTEREST" | "FEE"
    val currency: String,
    val amountMinor: Long,
    val symbol: String? = null,
    val market: String? = null,
    val quantityScaled: Long? = null,
    val unitPriceScaled: Long? = null,
    val feeMinor: Long? = null,
    val taxMinor: Long? = null,
    val accountRefId: String? = null,
    val assetId: String? = null,
    val note: String? = null,
)

data class CreateCashFlowDraftInput(
    val eventDate: String,
    val eventType: String, // "DEPOSIT" | "WITHDRAW" | "CONTRIBUTION" | "REDEMPTION"
    val currency: String,
    val amountMinor: Long,
    val feeMinor: Long? = null,
    val taxMinor: Long? = null,
    val accountRefId: String? = null,
    val note: String? = null,
)

data class CreateJournalNoteDraftInput(
    val eventDate: String,
    val note: String,
    val currency: String = "CNY",
    val symbol: String? = null,
    val market: String? = null,
    val strategyTag: String? = null,
    val emotionTag: String? = null,
    val accountRefId: String? = null,
)

data class CreateEditDraftInput(
    val targetEventId: String,
    val eventDate: String,
    val currency: String,
    val amountMinor: Long,
    val quantityScaled: Long? = null,
    val priceScaled: Long? = null,
    val feeMinor: Long? = null,
    val taxMinor: Long? = null,
    val note: String? = null,
    val reason: String? = null,
)

data class CreateReverseDraftInput(
    val targetEventId: String,
    val eventDate: String,
    val currency: String = "CNY",
    val amountMinor: Long = 0L,
    val reason: String,
)

// ---------------------------------------------------------------------------
// Unified Reactive UI State
// ---------------------------------------------------------------------------

data class GildstepUiState(
    val isLocked: Boolean = false,
    val privacyMasked: Boolean = true,
    val mode: AppMode = AppMode.DEMO,
    val preferences: UserPreferences = UserPreferences(),
    val storageHealth: StorageHealthState = StorageHealthState.Healthy,
    val syncState: SyncState = SyncState.Idle,
    val pairingConfig: PairingConfig? = null,
    val hasPassphraseSaved: Boolean = false,
    val hasWebdavPasswordSaved: Boolean = false,
    val hasLanTokenSaved: Boolean = false,
    val deviceId: String = "",
    val lastLoadedRevision: Long = 0L,
    val lastLoadedSha256: String? = null,
    val lastSyncedAt: String? = null,
    val hasRealProjectionCached: Boolean = false,
    val portfolio: MergedPortfolioState,
    val pendingDrafts: List<LocalPendingDraft> = emptyList(),
    val lastNlParseResult: ParsedNlDraft? = null,
    val pendingDeepLinkUri: String? = null,
    val statusMessage: String? = null,
)

fun interface SyncTransportFactory {
    fun create(config: PairingConfig, secrets: VaultSecrets): SyncTransport?
}

private fun createEmptyProjection(): MobileProjectionPayloadV1 = MobileProjectionPayloadV1(
    payloadVersion = 2,
    generatedAt = "",
    asOfDate = "",
    baseCurrency = "CNY",
    displayCurrency = "CNY",
    privacyDefaultMasked = true,
    overview = io.github.suirinx.gildstep.model.MobileProjectionOverview(
        netWorthBaseMinor = 0L,
        totalAssetsBaseMinor = 0L,
        portfolioMarketValueBaseMinor = 0L,
        totalLiabilitiesBaseMinor = 0L,
    ),
    cashMetrics = io.github.suirinx.gildstep.model.MobileProjectionCashMetrics(
        cashTotalBaseMinor = 0L,
        cashFrozenBaseMinor = 0L,
        creditCardUnpaidBaseMinor = 0L,
        mandatoryDue30dBaseMinor = 0L,
    ),
)

class GildstepViewModel(
    private val vaultStore: LocalVaultStore,
    private val transportFactory: SyncTransportFactory,
    private val demoProjectionProvider: () -> MobileProjectionPayloadV1 = ::createEmptyProjection,
) : ViewModel() {

    private var persistedState: PersistedVaultState
    private var secrets: VaultSecrets
    private var cachedRealProjection: MobileProjectionPayloadV1?
    private val demoProjection: MobileProjectionPayloadV1 = demoProjectionProvider()
    private var demoPreviewDrafts: List<LocalPendingDraft> = emptyList()
    private var demoNextSeq: Int = 1

    private val _uiState: MutableStateFlow<GildstepUiState>
    val uiState: StateFlow<GildstepUiState>

    init {
        val loaded = vaultStore.load()
        persistedState = loaded.state
        secrets = loaded.secrets
        cachedRealProjection = loaded.cachedProjection

        val initialMode = if (persistedState.preferences.mode == AppMode.REAL &&
            (cachedRealProjection != null || persistedState.pairingConfig != null)
        ) {
            AppMode.REAL
        } else {
            AppMode.DEMO
        }

        val initialPortfolio = computeMergedPortfolio(initialMode)
        _uiState = MutableStateFlow(
            GildstepUiState(
                isLocked = persistedState.preferences.biometricLockEnabled,
                privacyMasked = persistedState.preferences.privacyDefaultMasked,
                mode = initialMode,
                preferences = persistedState.preferences.copy(mode = initialMode),
                storageHealth = loaded.health,
                syncState = SyncState.Idle,
                pairingConfig = persistedState.pairingConfig,
                hasPassphraseSaved = !secrets.passphrase.isNullOrEmpty(),
                hasWebdavPasswordSaved = !secrets.webdavPassword.isNullOrEmpty(),
                hasLanTokenSaved = !secrets.lanToken.isNullOrEmpty(),
                deviceId = persistedState.deviceId,
                lastLoadedRevision = persistedState.lastLoadedRevision,
                lastLoadedSha256 = persistedState.lastLoadedSha256,
                lastSyncedAt = persistedState.lastSyncedAt,
                hasRealProjectionCached = cachedRealProjection != null,
                portfolio = initialPortfolio,
                pendingDrafts = activeDraftList(initialMode),
            ),
        )
        uiState = _uiState.asStateFlow()
    }

    // -----------------------------------------------------------------------
    // Privacy, Biometric Lock & Mode Switching
    // -----------------------------------------------------------------------

    fun togglePrivacyMask() {
        _uiState.update { it.copy(privacyMasked = !it.privacyMasked) }
    }

    fun setPrivacyMasked(masked: Boolean) {
        _uiState.update { it.copy(privacyMasked = masked) }
    }

    fun unlockWithBiometric() {
        _uiState.update { it.copy(isLocked = false) }
    }

    fun lockApp() {
        if (persistedState.preferences.biometricLockEnabled) {
            _uiState.update { it.copy(isLocked = true) }
        }
    }

    fun switchMode(mode: AppMode) {
        updatePreferences { it.copy(mode = mode) }
        refreshUiSnapshot(modeOverride = mode)
    }

    // -----------------------------------------------------------------------
    // Pairing URI & Credentials Management
    // -----------------------------------------------------------------------

    fun handleIncomingDeepLink(uri: String?) {
        if (uri.isNullOrBlank()) return
        _uiState.update { it.copy(pendingDeepLinkUri = uri) }
        applyPairingUri(uri)
    }

    fun applyPairingUri(uri: String): Result<PairingConfig> {
        val parsed = try {
            MobileSyncCrypto.parsePairingUri(uri)
        } catch (e: MobileSyncCodecException) {
            _uiState.update {
                it.copy(
                    syncState = SyncState.Error(e.code.name, e.message),
                    statusMessage = e.message,
                )
            }
            return Result.failure(e)
        }

        if (isCorruptedReadOnly()) {
            val err = CorruptedVaultReadOnlyException(
                (vaultStore.currentHealth as? StorageHealthState.CorruptedReadOnly)?.corruptedFiles.orEmpty(),
                "Vault is in read-only recovery mode; reset before saving pairing config",
            )
            _uiState.update { it.copy(statusMessage = err.message) }
            return Result.failure(err)
        }

        val previousConfig = persistedState.pairingConfig
        val nextConfig = when (val newCfg = parsed.config) {
            is PairingConfig.Folder -> {
                // Preserve previously granted SAF treeUri if re-pairing same folder hint
                val prevTree = (previousConfig as? PairingConfig.Folder)
                    ?.takeIf { it.folderHint == newCfg.folderHint }
                    ?.treeUri
                newCfg.copy(treeUri = prevTree)
            }

            is PairingConfig.WebDav -> {
                val prevUser = (previousConfig as? PairingConfig.WebDav)
                    ?.takeIf {
                        it.webdavOrigin == newCfg.webdavOrigin &&
                            it.webdavBasePath == newCfg.webdavBasePath &&
                            it.webdavRemoteDir == newCfg.webdavRemoteDir
                    }
                    ?.username
                newCfg.copy(username = prevUser)
            }

            is PairingConfig.Lan -> newCfg
        }

        // Unbind WebDAV password if target identity changed (strict credential isolation §2.3)
        var nextSecrets = secrets
        if (nextConfig is PairingConfig.WebDav) {
            val newIdentity = LocalVaultStore.buildWebdavTargetIdentity(nextConfig)
            if (nextSecrets.boundWebdavTargetIdentity != null &&
                nextSecrets.boundWebdavTargetIdentity != newIdentity
            ) {
                nextSecrets = nextSecrets.copy(
                    webdavPassword = null,
                    boundWebdavTargetIdentity = null,
                )
            }
        }
        if (parsed.ephemeralLanToken != null) {
            nextSecrets = nextSecrets.copy(lanToken = parsed.ephemeralLanToken)
        }

        val targetChanged = previousConfig != nextConfig
        val nextState = persistedState.copy(
            pairingConfig = nextConfig,
            preferences = persistedState.preferences.copy(mode = AppMode.REAL),
            lastEtag = if (targetChanged) null else persistedState.lastEtag,
            lastLoadedRevision = if (targetChanged) 0L else persistedState.lastLoadedRevision,
            lastLoadedSha256 = if (targetChanged) null else persistedState.lastLoadedSha256,
        )

        return try {
            vaultStore.saveSecrets(nextSecrets)
            vaultStore.saveState(nextState)
            secrets = nextSecrets
            persistedState = nextState
            refreshUiSnapshot(
                modeOverride = AppMode.REAL,
                statusMessage = "Paired with ${nextConfig.deviceName}",
                clearDeepLink = true,
            )
            Result.success(nextConfig)
        } catch (e: Exception) {
            _uiState.update { it.copy(statusMessage = e.message) }
            Result.failure(e)
        }
    }

    fun bindSafFolderUri(treeUri: String): Result<Unit> {
        val currentCfg = persistedState.pairingConfig
        val updatedCfg = when (currentCfg) {
            is PairingConfig.Folder -> currentCfg.copy(treeUri = treeUri)
            else -> PairingConfig.Folder(
                deviceName = currentCfg?.deviceName ?: "Sync-Folder",
                folderHint = "Gildstep-Sync",
                treeUri = treeUri,
            )
        }
        return persistStateChange(
            persistedState.copy(
                pairingConfig = updatedCfg,
                preferences = persistedState.preferences.copy(mode = AppMode.REAL),
                lastEtag = null,
            ),
            statusMessage = "SAF sync directory bound",
        )
    }

    fun savePassphraseAndCredentials(
        passphrase: String? = null,
        webdavUsername: String? = null,
        webdavPassword: String? = null,
        lanToken: String? = null,
    ): Result<Unit> {
        if (isCorruptedReadOnly()) {
            val msg = "Vault is in read-only recovery mode; reset before saving credentials"
            _uiState.update { it.copy(statusMessage = msg) }
            return Result.failure(IllegalStateException(msg))
        }

        var nextState = persistedState
        var nextSecrets = secrets

        if (passphrase != null) {
            if (passphrase.length < 6) {
                val msg = "Sync passphrase must be at least 6 characters"
                _uiState.update { it.copy(statusMessage = msg) }
                return Result.failure(IllegalArgumentException(msg))
            }
            nextSecrets = nextSecrets.copy(passphrase = passphrase)
        }

        val currentCfg = nextState.pairingConfig
        if (currentCfg is PairingConfig.WebDav) {
            val updatedWebDav = if (webdavUsername != null) {
                currentCfg.copy(username = webdavUsername.trim())
            } else {
                currentCfg
            }
            val newIdentity = LocalVaultStore.buildWebdavTargetIdentity(updatedWebDav)
            val identityChanged = nextSecrets.boundWebdavTargetIdentity != null &&
                nextSecrets.boundWebdavTargetIdentity != newIdentity

            nextState = nextState.copy(pairingConfig = updatedWebDav)
            nextSecrets = when {
                webdavPassword != null -> nextSecrets.copy(
                    webdavPassword = webdavPassword,
                    boundWebdavTargetIdentity = newIdentity,
                )

                identityChanged -> nextSecrets.copy(
                    webdavPassword = null,
                    boundWebdavTargetIdentity = null,
                )

                else -> nextSecrets
            }
        }

        if (lanToken != null) {
            nextSecrets = nextSecrets.copy(lanToken = lanToken.trim())
        }

        return try {
            vaultStore.saveSecrets(nextSecrets)
            vaultStore.saveState(nextState)
            secrets = nextSecrets
            persistedState = nextState
            refreshUiSnapshot(statusMessage = "Encrypted credentials saved to Android Keystore")
            Result.success(Unit)
        } catch (e: Exception) {
            _uiState.update { it.copy(statusMessage = e.message) }
            Result.failure(e)
        }
    }

    // -----------------------------------------------------------------------
    // Bidirectional Sync (Upload Real Drafts + Pull Encrypted Projection)
    // -----------------------------------------------------------------------

    fun syncNow(allowReplaceSameRevisionConflict: Boolean = false) {
        viewModelScope.launch {
            syncNowSuspend(allowReplaceSameRevisionConflict)
        }
    }

    suspend fun syncNowSuspend(allowReplaceSameRevisionConflict: Boolean = false): SyncState {
        if (isCorruptedReadOnly()) {
            val err = SyncState.Error(
                "VAULT_CORRUPTED_READ_ONLY",
                "Local vault is in read-only recovery mode; reset before syncing",
            )
            _uiState.update { it.copy(syncState = err, statusMessage = err.message) }
            return err
        }

        // Demo mode NEVER writes or pulls against external real sync channels (§2.1 redline)
        if (_uiState.value.mode == AppMode.DEMO) {
            val nowIso = Instant.now().toString()
            val state = SyncState.UpToDate(
                revision = 0L,
                sha256 = "demo-local",
                syncedAt = nowIso,
                notModified = true,
            )
            _uiState.update { it.copy(syncState = state, statusMessage = "Demo portfolio refreshed locally") }
            return state
        }

        val config = persistedState.pairingConfig
            ?: return failSync("NOT_PAIRED", "Scan a Desktop pairing QR code or configure a sync channel first")
        val passphrase = secrets.passphrase?.takeIf { it.isNotEmpty() }
            ?: return failSync("MISSING_PASSPHRASE", "Enter your Desktop sync passphrase on-device before syncing")
        val transport = try {
            transportFactory.create(config, secrets)
        } catch (e: SyncTransportException) {
            return failSync(e.code.name, e.message)
        } catch (e: Exception) {
            return failSync("TRANSPORT_INIT_FAILED", e.message ?: "Failed to initialize sync transport")
        } ?: return failSync("TRANSPORT_UNAVAILABLE", "Complete channel binding (e.g. pick SAF folder or LAN token)")

        _uiState.update { it.copy(syncState = SyncState.Syncing("uploading_drafts")) }

        var workingState = persistedState
        var uploadedCount = 0

        // 1. Push any queued un-uploaded real drafts (write-once, never silent overwrite)
        val updatedDrafts = workingState.pendingDrafts.toMutableList()
        var seqCursor = workingState.nextDraftSeq
        for (idx in updatedDrafts.indices) {
            val draft = updatedDrafts[idx]
            if (draft.uploadStatus == LocalDraftUploadStatus.UPLOADED_AWAITING_REVIEW) continue
            val attemptSeq = maxOf(draft.seq, seqCursor)
            try {
                val pushed = transport.pushDraft(
                    draftPayload = draft.draftPayload,
                    initialSeq = attemptSeq,
                    passphrase = passphrase,
                )
                updatedDrafts[idx] = draft.copy(
                    seq = pushed.finalSeq,
                    fileName = pushed.encoded.fileName,
                    frameSha256 = pushed.encoded.sha256Hex,
                    uploadStatus = LocalDraftUploadStatus.UPLOADED_AWAITING_REVIEW,
                    lastAttemptAt = Instant.now().toString(),
                    lastError = null,
                )
                seqCursor = maxOf(seqCursor, pushed.finalSeq + 1)
                uploadedCount += 1
            } catch (e: Exception) {
                updatedDrafts[idx] = draft.copy(
                    uploadStatus = LocalDraftUploadStatus.UPLOAD_FAILED,
                    lastAttemptAt = Instant.now().toString(),
                    lastError = e.message,
                )
                workingState = workingState.copy(pendingDrafts = updatedDrafts.toList(), nextDraftSeq = seqCursor)
                vaultStore.saveState(workingState)
                persistedState = workingState
                val code = (e as? SyncTransportException)?.code?.name ?: "DRAFT_UPLOAD_FAILED"
                return failSync(code, e.message ?: "Failed to upload encrypted draft")
            }
        }
        workingState = workingState.copy(pendingDrafts = updatedDrafts.toList(), nextDraftSeq = seqCursor)

        // 2. Pull encrypted projection + verify integrity + reconcile acknowledgedDraftIds
        _uiState.update { it.copy(syncState = SyncState.Syncing("pulling_projection")) }
        val pullResult = try {
            transport.pullProjection(
                passphrase = passphrase,
                lastLoadedRevision = workingState.lastLoadedRevision,
                lastLoadedSha256 = workingState.lastLoadedSha256,
                lastEtag = workingState.lastEtag,
                allowReplaceSameRevisionConflict = allowReplaceSameRevisionConflict,
            )
        } catch (e: MobileSyncCodecException) {
            vaultStore.saveState(workingState)
            persistedState = workingState
            return failSync(e.code.name, e.message)
        } catch (e: SyncTransportException) {
            vaultStore.saveState(workingState)
            persistedState = workingState
            return failSync(e.code.name, e.message)
        } catch (e: Exception) {
            vaultStore.saveState(workingState)
            persistedState = workingState
            return failSync("SYNC_FAILED", e.message ?: "Projection sync failed")
        }

        val nowIso = Instant.now().toString()
        return when (pullResult) {
            is PullProjectionResult.NotModified -> {
                workingState = workingState.copy(
                    lastEtag = pullResult.etag ?: workingState.lastEtag,
                    lastSyncedAt = nowIso,
                )
                vaultStore.saveState(workingState)
                persistedState = workingState
                val okState = SyncState.UpToDate(
                    revision = workingState.lastLoadedRevision,
                    sha256 = workingState.lastLoadedSha256.orEmpty(),
                    syncedAt = nowIso,
                    uploadedDraftCount = uploadedCount,
                    notModified = true,
                )
                refreshUiSnapshot(syncStateOverride = okState)
                okState
            }

            is PullProjectionResult.RevisionHashConflict -> {
                vaultStore.saveState(workingState)
                persistedState = workingState
                val conflictState = SyncState.RevisionHashConflict(
                    revision = pullResult.manifest.revision,
                    expectedSha256 = pullResult.expectedSha256,
                    remoteSha256 = pullResult.remoteSha256,
                    message = "Same revision r${pullResult.manifest.revision} has a different SHA-256 hash; explicit refresh confirmation required",
                )
                refreshUiSnapshot(syncStateOverride = conflictState, statusMessage = conflictState.message)
                conflictState
            }

            is PullProjectionResult.Updated -> {
                val payload = pullResult.decoded.payload
                val ackSet = payload.acknowledgedDraftIds.toSet()
                val remainingPending = workingState.pendingDrafts.filterNot { it.draftId in ackSet }
                workingState = workingState.copy(
                    lastLoadedRevision = pullResult.manifest.revision,
                    lastLoadedSha256 = pullResult.manifest.sha256,
                    lastEtag = pullResult.etag,
                    lastSyncedAt = nowIso,
                    pendingDrafts = remainingPending,
                )
                vaultStore.saveCachedProjection(payload)
                vaultStore.saveState(workingState)
                cachedRealProjection = payload
                persistedState = workingState

                val okState = SyncState.UpToDate(
                    revision = pullResult.manifest.revision,
                    sha256 = pullResult.manifest.sha256,
                    syncedAt = nowIso,
                    uploadedDraftCount = uploadedCount,
                    notModified = false,
                )
                refreshUiSnapshot(syncStateOverride = okState)
                okState
            }
        }
    }

    // -----------------------------------------------------------------------
    // Draft Creation (Create / Cash Flow / Journal / Edit / Reverse)
    // -----------------------------------------------------------------------

    fun createTransactionDraft(input: CreateTransactionDraftInput): Result<LocalPendingDraft> =
        enqueueDraft(
            draftKind = "transaction_draft",
            entry = MobileDraftEntryPayload(
                eventDate = input.eventDate,
                currency = input.currency,
                amountMinor = input.amountMinor,
                eventType = input.eventType.uppercase(),
                symbol = input.symbol?.trim()?.takeIf { it.isNotEmpty() },
                market = input.market,
                quantityScaled = input.quantityScaled,
                unitPriceScaled = input.unitPriceScaled,
                feeMinor = input.feeMinor,
                taxMinor = input.taxMinor,
                accountRefId = input.accountRefId,
                assetId = input.assetId,
                note = input.note?.trim()?.takeIf { it.isNotEmpty() },
            ),
        )

    fun createCashFlowDraft(input: CreateCashFlowDraftInput): Result<LocalPendingDraft> =
        enqueueDraft(
            draftKind = "cash_flow_draft",
            entry = MobileDraftEntryPayload(
                eventDate = input.eventDate,
                currency = input.currency,
                amountMinor = input.amountMinor,
                eventType = input.eventType.uppercase(),
                feeMinor = input.feeMinor,
                taxMinor = input.taxMinor,
                accountRefId = input.accountRefId,
                note = input.note?.trim()?.takeIf { it.isNotEmpty() },
            ),
        )

    fun createJournalNoteDraft(input: CreateJournalNoteDraftInput): Result<LocalPendingDraft> =
        enqueueDraft(
            draftKind = "journal_note_draft",
            entry = MobileDraftEntryPayload(
                eventDate = input.eventDate,
                currency = input.currency,
                amountMinor = 0L,
                symbol = input.symbol?.trim()?.takeIf { it.isNotEmpty() },
                market = input.market,
                accountRefId = input.accountRefId,
                strategyTag = input.strategyTag?.trim()?.takeIf { it.isNotEmpty() },
                emotionTag = input.emotionTag?.trim()?.takeIf { it.isNotEmpty() },
                note = input.note.trim(),
            ),
        )

    fun createEditDraft(input: CreateEditDraftInput): Result<LocalPendingDraft> =
        enqueueDraft(
            draftKind = "edit_activity_draft",
            entry = MobileDraftEntryPayload(
                eventDate = input.eventDate,
                currency = input.currency,
                amountMinor = input.amountMinor,
                quantityScaled = input.quantityScaled,
                priceScaled = input.priceScaled,
                feeMinor = input.feeMinor,
                taxMinor = input.taxMinor,
                targetEventId = input.targetEventId.trim(),
                reason = input.reason?.trim()?.takeIf { it.isNotEmpty() },
                note = input.note?.trim()?.takeIf { it.isNotEmpty() },
            ),
        )

    fun createReverseDraft(input: CreateReverseDraftInput): Result<LocalPendingDraft> =
        enqueueDraft(
            draftKind = "reverse_activity_draft",
            entry = MobileDraftEntryPayload(
                eventDate = input.eventDate,
                currency = input.currency,
                amountMinor = input.amountMinor,
                targetEventId = input.targetEventId.trim(),
                reason = input.reason.trim(),
            ),
        )

    fun parseNlInput(sentence: String, today: LocalDate = LocalDate.now()): ParsedNlDraft {
        val defaultCurrency = _uiState.value.portfolio.baseProjection.baseCurrency
        val parsed = NlBookkeepingParser.parse(sentence, today = today, defaultCurrency = defaultCurrency)
        _uiState.update { it.copy(lastNlParseResult = parsed) }
        return parsed
    }

    // -----------------------------------------------------------------------
    // Appearance, Locale & Security Preferences
    // -----------------------------------------------------------------------

    fun setThemePreset(preset: AppThemePreset) {
        updatePreferences { it.copy(themePreset = preset) }
    }

    fun setThemeMode(mode: ThemeMode) {
        updatePreferences { it.copy(themeMode = mode) }
    }

    fun setColorConvention(convention: ColorConvention) {
        updatePreferences { it.copy(colorConvention = convention) }
    }

    fun setLocale(locale: AppLocale) {
        updatePreferences { it.copy(locale = locale) }
    }

    fun setPrivacyDefaultMasked(enabled: Boolean) {
        updatePreferences { it.copy(privacyDefaultMasked = enabled) }
        _uiState.update { it.copy(privacyMasked = enabled) }
    }

    fun setBiometricLockEnabled(enabled: Boolean) {
        updatePreferences { it.copy(biometricLockEnabled = enabled) }
    }

    fun setBackgroundReminderEnabled(enabled: Boolean) {
        updatePreferences { it.copy(backgroundReminderEnabled = enabled) }
    }

    fun clearStatusMessage() {
        _uiState.update { it.copy(statusMessage = null) }
    }

    // -----------------------------------------------------------------------
    // Explicit Corrupted Vault Recovery Reset (ONLY after user confirmation)
    // -----------------------------------------------------------------------

    fun resetCorruptedVaultAfterUserConfirmation() {
        val reset = vaultStore.resetCorruptedVaultAfterUserConfirmation()
        persistedState = reset.state
        secrets = reset.secrets
        cachedRealProjection = reset.cachedProjection
        demoPreviewDrafts = emptyList()
        demoNextSeq = 1
        refreshUiSnapshot(
            modeOverride = AppMode.DEMO,
            syncStateOverride = SyncState.Idle,
            statusMessage = "Local vault reset cleanly; switched to Demo portfolio",
        )
    }

    // -----------------------------------------------------------------------
    // Internal Helpers
    // -----------------------------------------------------------------------

    private fun enqueueDraft(
        draftKind: String,
        entry: MobileDraftEntryPayload,
    ): Result<LocalPendingDraft> {
        val currentMode = _uiState.value.mode
        val draftId = UUID.randomUUID().toString()
        val nowIso = Instant.now().toString()

        // In Demo mode, keep drafts purely in-memory so demo data NEVER reaches real inbox/
        if (currentMode == AppMode.DEMO) {
            val seq = demoNextSeq++
            val draftPayload = MobileDraftPayloadV1(
                draftId = draftId,
                idempotencyKey = "demo-idem-${seq.toString().padStart(8, '0')}",
                deviceId = persistedState.deviceId,
                createdAt = nowIso,
                baseLedgerRevision = 0L,
                draftKind = draftKind,
                payload = entry,
            )
            return try {
                MobileSyncCrypto.validateDraftPayload(draftPayload)
                val preview = LocalPendingDraft(
                    draftId = draftId,
                    seq = seq,
                    fileName = "demo-preview-$seq.gsdraft",
                    frameSha256 = "0".repeat(64),
                    draftPayload = draftPayload,
                    uploadStatus = LocalDraftUploadStatus.QUEUED_LOCAL,
                )
                demoPreviewDrafts = demoPreviewDrafts + preview
                refreshUiSnapshot(statusMessage = MergedPortfolioState.PENDING_DESKTOP_REVIEW_NOTICE)
                Result.success(preview)
            } catch (e: Exception) {
                _uiState.update { it.copy(statusMessage = e.message) }
                Result.failure(e)
            }
        }

        if (isCorruptedReadOnly()) {
            val msg = "Vault is in read-only recovery mode; reset before queuing real drafts"
            _uiState.update { it.copy(statusMessage = msg) }
            return Result.failure(IllegalStateException(msg))
        }

        val seq = persistedState.nextDraftSeq
        val draftPayload = MobileDraftPayloadV1(
            draftId = draftId,
            idempotencyKey = "mob-idem-${persistedState.deviceId}-${seq.toString().padStart(8, '0')}",
            deviceId = persistedState.deviceId,
            createdAt = nowIso,
            baseLedgerRevision = persistedState.lastLoadedRevision,
            draftKind = draftKind,
            payload = entry,
        )

        return try {
            val validated = MobileSyncCrypto.validateDraftPayload(draftPayload)
            // Compute placeholder or real frame filename/hash when passphrase is already saved
            val passphrase = secrets.passphrase
            val (fileName, frameSha) = if (!passphrase.isNullOrEmpty() && passphrase.length >= 6) {
                val previewEnc = MobileSyncCrypto.encodeHfDraft(validated, seq, passphrase)
                previewEnc.fileName to previewEnc.sha256Hex
            } else {
                val placeholderHash = MobileSyncCrypto.sha256Hex(draftId.toByteArray(Charsets.UTF_8))
                MobileSyncCrypto.buildDraftFilename(persistedState.deviceId, seq, placeholderHash) to placeholderHash
            }
            val pending = LocalPendingDraft(
                draftId = draftId,
                seq = seq,
                fileName = fileName,
                frameSha256 = frameSha,
                draftPayload = validated,
                uploadStatus = LocalDraftUploadStatus.QUEUED_LOCAL,
            )
            val nextState = persistedState.copy(
                nextDraftSeq = seq + 1,
                pendingDrafts = persistedState.pendingDrafts + pending,
            )
            vaultStore.saveState(nextState)
            persistedState = nextState
            refreshUiSnapshot(statusMessage = MergedPortfolioState.PENDING_DESKTOP_REVIEW_NOTICE)
            Result.success(pending)
        } catch (e: Exception) {
            _uiState.update { it.copy(statusMessage = e.message) }
            Result.failure(e)
        }
    }

    private fun updatePreferences(transform: (UserPreferences) -> UserPreferences) {
        val nextPrefs = transform(persistedState.preferences)
        val nextState = persistedState.copy(preferences = nextPrefs)
        if (!isCorruptedReadOnly()) {
            try {
                vaultStore.saveState(nextState)
                persistedState = nextState
            } catch (e: Exception) {
                _uiState.update { it.copy(statusMessage = e.message) }
                return
            }
        } else {
            // Allow transient in-memory UI toggle (e.g. theme/locale) without writing over corrupted disk files
            persistedState = nextState
        }
        refreshUiSnapshot()
    }

    private fun persistStateChange(
        nextState: PersistedVaultState,
        statusMessage: String? = null,
    ): Result<Unit> {
        if (isCorruptedReadOnly()) {
            val msg = "Vault is in read-only recovery mode; write blocked"
            _uiState.update { it.copy(statusMessage = msg) }
            return Result.failure(IllegalStateException(msg))
        }
        return try {
            vaultStore.saveState(nextState)
            persistedState = nextState
            refreshUiSnapshot(statusMessage = statusMessage)
            Result.success(Unit)
        } catch (e: Exception) {
            _uiState.update { it.copy(statusMessage = e.message) }
            Result.failure(e)
        }
    }

    private fun failSync(code: String, message: String): SyncState.Error {
        val err = SyncState.Error(code, message)
        _uiState.update { it.copy(syncState = err, statusMessage = message) }
        return err
    }

    private fun isCorruptedReadOnly(): Boolean =
        vaultStore.currentHealth is StorageHealthState.CorruptedReadOnly

    private fun activeDraftList(mode: AppMode): List<LocalPendingDraft> =
        if (mode == AppMode.DEMO) demoPreviewDrafts else persistedState.pendingDrafts

    private fun computeMergedPortfolio(mode: AppMode): MergedPortfolioState {
        val base = if (mode == AppMode.REAL && cachedRealProjection != null) {
            cachedRealProjection!!
        } else {
            demoProjection
        }
        return OptimisticProjectionMerger.merge(base, activeDraftList(mode))
    }

    private fun refreshUiSnapshot(
        modeOverride: AppMode? = null,
        syncStateOverride: SyncState? = null,
        statusMessage: String? = null,
        clearDeepLink: Boolean = false,
    ) {
        val resolvedMode = modeOverride ?: _uiState.value.mode
        val merged = computeMergedPortfolio(resolvedMode)
        _uiState.update { prev ->
            prev.copy(
                mode = resolvedMode,
                preferences = persistedState.preferences.copy(mode = resolvedMode),
                storageHealth = vaultStore.currentHealth,
                syncState = syncStateOverride ?: prev.syncState,
                pairingConfig = persistedState.pairingConfig,
                hasPassphraseSaved = !secrets.passphrase.isNullOrEmpty(),
                hasWebdavPasswordSaved = !secrets.webdavPassword.isNullOrEmpty(),
                hasLanTokenSaved = !secrets.lanToken.isNullOrEmpty(),
                deviceId = persistedState.deviceId,
                lastLoadedRevision = persistedState.lastLoadedRevision,
                lastLoadedSha256 = persistedState.lastLoadedSha256,
                lastSyncedAt = persistedState.lastSyncedAt,
                hasRealProjectionCached = cachedRealProjection != null,
                portfolio = merged,
                pendingDrafts = activeDraftList(resolvedMode),
                pendingDeepLinkUri = if (clearDeepLink) null else prev.pendingDeepLinkUri,
                statusMessage = statusMessage ?: prev.statusMessage,
            )
        }
    }

    class Factory(private val appContext: Context) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            require(modelClass.isAssignableFrom(GildstepViewModel::class.java)) {
                "Unknown ViewModel class: ${modelClass.name}"
            }
            val context = appContext.applicationContext
            val vaultStore = LocalVaultStore(
                vaultDir = File(context.filesDir, "vault"),
                secretCipher = AndroidKeystoreSecretCipher(),
            )
            val transportFactory = SyncTransportFactory { config, secrets ->
                when (config) {
                    is PairingConfig.WebDav -> {
                        val expectedIdentity = LocalVaultStore.buildWebdavTargetIdentity(config)
                        val boundPassword = if (secrets.boundWebdavTargetIdentity == expectedIdentity) {
                            secrets.webdavPassword
                        } else {
                            null
                        }
                        WebDavSyncTransport(config = config, password = boundPassword)
                    }

                    is PairingConfig.Lan -> {
                        val token = secrets.lanToken?.takeIf { it.isNotBlank() } ?: return@SyncTransportFactory null
                        LanSyncTransport(config = config, lanToken = token)
                    }

                    is PairingConfig.Folder -> {
                        val tree = config.treeUri?.takeIf { it.isNotBlank() } ?: return@SyncTransportFactory null
                        SafDirectorySyncTransport(context = context, treeUri = Uri.parse(tree))
                    }
                }
            }
            return GildstepViewModel(
                vaultStore = vaultStore,
                transportFactory = transportFactory,
            ) as T
        }
    }
}
