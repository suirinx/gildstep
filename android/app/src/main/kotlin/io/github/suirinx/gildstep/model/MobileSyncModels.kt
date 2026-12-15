package io.github.suirinx.gildstep.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// ---------------------------------------------------------------------------
// Protocol Constants (100% parity with desktop/src/shared/types/domain/mobileSync.ts)
// ---------------------------------------------------------------------------

object MobileSyncConstants {
    const val GSPROJ_MAGIC = "GSPROJ"
    const val GSDRAFT_MAGIC = "GSDRAFT"
    const val MOBILE_CRYPTO_APP_ID = "io.github.suirinx.gildstep"
    const val MOBILE_CRYPTO_SPEC_LABEL = "scrypt-16384-8-1-aes-256-gcm"

    const val MOBILE_SCRYPT_N = 16384
    const val MOBILE_SCRYPT_R = 8
    const val MOBILE_SCRYPT_P = 1
    const val MOBILE_KEY_LEN = 32
    const val MOBILE_SALT_BYTES = 16
    const val MOBILE_IV_BYTES = 12
    const val MOBILE_AUTH_TAG_BYTES = 16

    const val MOBILE_PROJECTION_SCHEMA_VERSION = 1
    const val MOBILE_DRAFT_SCHEMA_VERSION = 1
    const val MOBILE_PROJECTION_DIR = "mobile"
    const val MOBILE_PROJECTION_MANIFEST_FILENAME = "projection-manifest.json"
    const val MOBILE_DRAFT_INBOX_DIR = "inbox"

    const val MOBILE_PROJECTION_MANIFEST_MAX_BYTES = 64 * 1024 // 64 KiB
    const val MOBILE_PROJECTION_MAX_BYTES = 16 * 1024 * 1024 // 16 MiB
    const val MOBILE_PROJECTION_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024 // 32 MiB zip-bomb cap
    const val MOBILE_DRAFT_MAX_BYTES = 256 * 1024 // 256 KiB

    const val LAN_SYNC_DEFAULT_PORT = 19455
    const val MAX_SAFE_JS_INTEGER = 9_007_199_254_740_991L
    const val SCALE_QTY_PRICE = 100_000_000L // 1e8 fixed-point scale

    val SUPPORTED_CURRENCIES: Set<String> = setOf(
        "CNY", "USD", "HKD", "EUR", "JPY", "GBP", "SGD", "KRW",
    )

    val MOBILE_PROJECTION_MANIFEST_ALLOWED_KEYS: Set<String> = linkedSetOf(
        "formatVersion",
        "packageKind",
        "app",
        "profile",
        "projectionSchemaVersion",
        "sourceLedgerSchemaVersion",
        "revision",
        "sourceLedgerSha256",
        "deviceId",
        "deviceName",
        "updatedAt",
        "latestFile",
        "sha256",
        "sizeBytes",
        "kdf",
        "cipher",
    )

    val MOBILE_DRAFT_KINDS: Set<String> = setOf(
        "transaction_draft",
        "cash_flow_draft",
        "journal_note_draft",
        "reconciliation_flag",
        "edit_activity_draft",
        "reverse_activity_draft",
    )

    val MOBILE_PROJECTION_COMPRESSIONS: Set<String> = setOf("none", "gzip")

    val MOBILE_DRAFT_FILENAME_REGEX =
        Regex("^draft-[a-zA-Z0-9_-]{8,64}-(\\d{8})-[a-f0-9]{12}\\.gsdraft$")

    val MOBILE_PROJECTION_FILENAME_REGEX =
        Regex("^gildstep-mobile-proj-r(\\d{6,})-\\d{8}-\\d{6}-[a-f0-9]{12}\\.gsproj$")
}

// ---------------------------------------------------------------------------
// §6.2 Mobile Read-Only Projection Manifest, Header & Encrypted Payload (GSPROJ v1 & v1.1)
// ---------------------------------------------------------------------------

@Serializable
data class MobileProjectionManifestV1(
    val formatVersion: Int = 1,
    val packageKind: String = "mobile_readonly_projection",
    val app: String = "Gildstep",
    val profile: String = "real",
    val projectionSchemaVersion: Int = MobileSyncConstants.MOBILE_PROJECTION_SCHEMA_VERSION,
    val sourceLedgerSchemaVersion: Int,
    val revision: Long,
    val sourceLedgerSha256: String,
    val deviceId: String,
    val deviceName: String,
    val updatedAt: String,
    val latestFile: String,
    val sha256: String,
    val sizeBytes: Long,
    val kdf: String = "scrypt",
    val cipher: String = "aes-256-gcm",
)

@Serializable
data class MobileProjectionHeaderV1(
    val magic: String = MobileSyncConstants.GSPROJ_MAGIC,
    val version: Int = 1,
    val kdf: String = "scrypt",
    val scryptN: Int = MobileSyncConstants.MOBILE_SCRYPT_N,
    val scryptR: Int = MobileSyncConstants.MOBILE_SCRYPT_R,
    val scryptP: Int = MobileSyncConstants.MOBILE_SCRYPT_P,
    val keyLen: Int = MobileSyncConstants.MOBILE_KEY_LEN,
    val saltBase64: String,
    val ivBase64: String,
    val createdAt: String,
    val appId: String = MobileSyncConstants.MOBILE_CRYPTO_APP_ID,
    val profile: String = "real",
    val projectionSchemaVersion: Int = MobileSyncConstants.MOBILE_PROJECTION_SCHEMA_VERSION,
    val sourceLedgerRevision: Long,
    val sourceLedgerSha256: String,
    val compression: String = "none",
)

@Serializable
data class MobileProjectionOverview(
    val netWorthBaseMinor: Long,
    val totalAssetsBaseMinor: Long,
    val portfolioMarketValueBaseMinor: Long,
    val totalLiabilitiesBaseMinor: Long,
    val dailyChangeBaseMinor: Long? = null,
    val dailyChangeRatioBps: Int? = null,
    val dailyChangeIsStale: Boolean = false,
    val fromDate: String? = null,
    val toDate: String? = null,
    val missingFxCurrencies: List<String> = emptyList(),
)

@Serializable
data class MobileProjectionCashMetrics(
    val cashTotalBaseMinor: Long,
    val cashFrozenBaseMinor: Long,
    val creditCardUnpaidBaseMinor: Long,
    val mandatoryDue30dBaseMinor: Long,
    val trueInvestableCashBaseMinor: Long? = null,
    val reserveWindowDays: Int = 30,
    val missingFxCurrencies: List<String> = emptyList(),
)

@Serializable
data class MobileProjectionAccountItem(
    val id: String,
    val name: String,
    val institution: String,
    val accountType: String,
    val defaultCurrency: String,
    val isLiquidCash: Boolean,
    val includeInInvestment: Boolean,
    val groupId: String,
    val cashTotalMinor: Long,
    val cashFrozenMinor: Long,
    val cashAvailableMinor: Long,
)

@Serializable
data class MobileProjectionHoldingItem(
    val assetId: String,
    val accountId: String,
    val symbol: String,
    val name: String,
    val market: String,
    val assetClass: String,
    val currency: String,
    val quantityScaled: Long,
    val avgCostUnitPriceScaled: Long,
    val marketPriceScaled: Long? = null,
    val costBasisMinor: Long,
    val costBasisBaseMinor: Long,
    val marketValueMinor: Long? = null,
    val marketValueBaseMinor: Long? = null,
    val unrealizedPnlBaseMinor: Long,
    val returnRatioBps: Int? = null,
    val missingPrice: Boolean = false,
    val missingFx: Boolean = false,
)

@Serializable
data class MobileProjectionObligationItem(
    val id: String,
    val kind: String, // "credit_card_statement" | "recurring_obligation"
    val title: String,
    val dueDate: String,
    val currency: String,
    val remainingMinor: Long,
    val isOverdue: Boolean = false,
    val status: String,
)

@Serializable
data class MobileProjectionFxRateItem(
    val pair: String,
    val rateMicros: Long,
    val fetchedAt: String,
)

@Serializable
data class MobileProjectionReturnCalendarDay(
    val date: String,
    val pnlMinor: Long,
    val returnBps: Int? = null,
    val closingNetWorthMinor: Long,
)

@Serializable
data class MobileProjectionReturnCalendarMonth(
    val yearMonth: String,
    val monthPnlMinor: Long,
    val monthReturnBps: Int? = null,
    val winDays: Int,
    val lossDays: Int,
    val days: List<MobileProjectionReturnCalendarDay> = emptyList(),
)

@Serializable
data class MobileProjectionReturnCalendar(
    val months: List<MobileProjectionReturnCalendarMonth> = emptyList(),
)

@Serializable
data class MobileProjectionPerformancePoint(
    val date: String,
    val netWorthMinor: Long,
    val cumulativeReturnBps: Int? = null,
)

@Serializable
data class MobileProjectionAnnualAttribution(
    val year: String,
    val marketPriceMinor: Long,
    val dividendsInterestMinor: Long,
    val fxImpactMinor: Long,
    val feesTaxMinor: Long,
    val netPnlMinor: Long,
    val reconciled: Boolean,
)

@Serializable
data class MobileProjectionActivityItem(
    val id: String,
    val eventDate: String,
    val eventType: String,
    val accountId: String,
    val accountName: String,
    val symbol: String? = null,
    val market: String? = null,
    val assetName: String? = null,
    val quantityScaled: String? = null,
    val priceScaled: String? = null,
    val amountMinor: Long,
    val currency: String,
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val note: String? = null,
    val reversible: Boolean = false,
)

@Serializable
data class MobileProjectionWatchlistItem(
    val symbol: String,
    val market: String,
    val name: String,
    val lastPrice: String? = null,
    val changeBps: Int? = null,
    val currency: String? = null,
)

@Serializable
data class MobileProjectionGoalSummaryItem(
    val id: String,
    val name: String,
    val category: String,
    val currentMinor: Long,
    val targetMinor: Long,
    val currency: String,
    val targetDate: String? = null,
)

@Serializable
data class MobileProjectionXrayWarningItem(
    val id: String,
    val severity: String,
    val title: String,
)

@Serializable
data class MobileProjectionXraySummary(
    val score: Int,
    val passedCount: Int,
    val totalCount: Int,
    val topWarnings: List<MobileProjectionXrayWarningItem> = emptyList(),
)

@Serializable
data class MobileProjectionResearchBriefItem(
    val id: String,
    val createdAt: String,
    val title: String,
    val symbol: String? = null,
    val summary: String,
    val stance: String? = null,
)

@Serializable
data class MobileProjectionPayloadV1(
    val payloadVersion: Int? = null,
    val generatedAt: String,
    val asOfDate: String,
    val baseCurrency: String,
    val displayCurrency: String,
    val privacyDefaultMasked: Boolean = true,
    val overview: MobileProjectionOverview,
    val cashMetrics: MobileProjectionCashMetrics,
    val accounts: List<MobileProjectionAccountItem> = emptyList(),
    val holdings: List<MobileProjectionHoldingItem> = emptyList(),
    val obligationsUpcoming: List<MobileProjectionObligationItem> = emptyList(),
    val fxRatesSnapshot: List<MobileProjectionFxRateItem> = emptyList(),
    val acknowledgedDraftIds: List<String> = emptyList(),
    // GSPROJ v1.1 backward-compatible rich mobile fields (payloadVersion == 2)
    val returnCalendar: MobileProjectionReturnCalendar? = null,
    val performanceSeries: List<MobileProjectionPerformancePoint>? = null,
    val annualAttribution: MobileProjectionAnnualAttribution? = null,
    val recentActivities: List<MobileProjectionActivityItem>? = null,
    val watchlist: List<MobileProjectionWatchlistItem>? = null,
    val goalsSummary: List<MobileProjectionGoalSummaryItem>? = null,
    val xraySummary: MobileProjectionXraySummary? = null,
    val latestResearchBriefs: List<MobileProjectionResearchBriefItem>? = null,
)

// ---------------------------------------------------------------------------
// §6.3 & §6.4 Encrypted Mobile Draft Inbox Envelope (GSDRAFT v1 & v1.1)
// ---------------------------------------------------------------------------

@Serializable
data class MobileDraftHeaderV1(
    val magic: String = MobileSyncConstants.GSDRAFT_MAGIC,
    val version: Int = 1,
    val kdf: String = "scrypt",
    val scryptN: Int = MobileSyncConstants.MOBILE_SCRYPT_N,
    val scryptR: Int = MobileSyncConstants.MOBILE_SCRYPT_R,
    val scryptP: Int = MobileSyncConstants.MOBILE_SCRYPT_P,
    val keyLen: Int = MobileSyncConstants.MOBILE_KEY_LEN,
    val saltBase64: String,
    val ivBase64: String,
    val createdAt: String,
    val appId: String = MobileSyncConstants.MOBILE_CRYPTO_APP_ID,
    val profile: String = "real",
    val draftSchemaVersion: Int = MobileSyncConstants.MOBILE_DRAFT_SCHEMA_VERSION,
    val deviceId: String,
    val seq: Int,
    val draftId: String,
)

/**
 * Property order matches `desktop/src/shared/engine/mobileSyncCodec.ts` byte-for-byte
 * for golden vector compatibility when serialized with `explicitNulls = false`.
 */
@Serializable
data class MobileDraftEntryPayload(
    val eventDate: String,
    val currency: String,
    val amountMinor: Long,
    val eventType: String? = null,
    val symbol: String? = null,
    val market: String? = null,
    val quantityScaled: Long? = null,
    val unitPriceScaled: Long? = null,
    val priceScaled: Long? = null,
    val feeMinor: Long? = null,
    val taxMinor: Long? = null,
    val accountRefId: String? = null,
    val assetId: String? = null,
    val relatedEventId: String? = null,
    val targetEventId: String? = null,
    val reason: String? = null,
    val strategyTag: String? = null,
    val emotionTag: String? = null,
    val note: String? = null,
)

@Serializable
data class MobileDraftPayloadV1(
    val draftId: String,
    val idempotencyKey: String,
    val deviceId: String,
    val createdAt: String,
    val baseLedgerRevision: Long,
    val draftKind: String,
    val payload: MobileDraftEntryPayload,
)

// ---------------------------------------------------------------------------
// Pairing Configuration (Folder / WebDAV / LAN Wi-Fi)
// ---------------------------------------------------------------------------

@Serializable
sealed interface PairingConfig {
    val protocolVersion: Int
    val appId: String
    val deviceName: String
    val cryptoSpec: String
    val passphraseRequiredOnDevice: Boolean

    @Serializable
    @SerialName("folder")
    data class Folder(
        override val protocolVersion: Int = 1,
        override val appId: String = MobileSyncConstants.MOBILE_CRYPTO_APP_ID,
        override val deviceName: String,
        val folderHint: String,
        val treeUri: String? = null,
        override val cryptoSpec: String = MobileSyncConstants.MOBILE_CRYPTO_SPEC_LABEL,
        override val passphraseRequiredOnDevice: Boolean = true,
    ) : PairingConfig

    @Serializable
    @SerialName("webdav")
    data class WebDav(
        override val protocolVersion: Int = 1,
        override val appId: String = MobileSyncConstants.MOBILE_CRYPTO_APP_ID,
        override val deviceName: String,
        val webdavOrigin: String,
        val webdavBasePath: String = "/",
        val webdavRemoteDir: String = "Gildstep-Sync",
        val allowLocalHttpWebdav: Boolean = false,
        val username: String? = null,
        override val cryptoSpec: String = MobileSyncConstants.MOBILE_CRYPTO_SPEC_LABEL,
        override val passphraseRequiredOnDevice: Boolean = true,
    ) : PairingConfig

    @Serializable
    @SerialName("lan")
    data class Lan(
        override val protocolVersion: Int = 1,
        override val appId: String = MobileSyncConstants.MOBILE_CRYPTO_APP_ID,
        override val deviceName: String,
        val lanUrl: String,
        /** Ephemeral per-session Bearer token (stored encrypted in LocalVaultStore secrets; NEVER in plaintext config). */
        val hasSessionToken: Boolean = true,
        override val cryptoSpec: String = MobileSyncConstants.MOBILE_CRYPTO_SPEC_LABEL,
        override val passphraseRequiredOnDevice: Boolean = true,
    ) : PairingConfig
}

/**
 * Parsed pairing URI result carrying the non-secret [PairingConfig] plus optional ephemeral
 * [ephemeralLanToken] (ONLY populated for `channel=lan`; NEVER contains sync passphrase/PIN/password).
 */
data class ParsedPairingUri(
    val config: PairingConfig,
    val ephemeralLanToken: String? = null,
)

// ---------------------------------------------------------------------------
// App Preferences & Theme/Locale Models
// ---------------------------------------------------------------------------

@Serializable
enum class AppThemePreset {
    N1_BRASS,
    N2_SLATE,
    K1_LAVENDER,
    K2_STONE,
}

@Serializable
enum class ThemeMode {
    SYSTEM,
    DARK,
    LIGHT,
}

@Serializable
enum class ColorConvention {
    CN_RED_UP,
    INTL_GREEN_UP,
    KR_RED_BLUE,
}

@Serializable
enum class AppLocale(val languageTag: String) {
    ZH_CN("zh-CN"),
    EN("en"),
}

@Serializable
enum class AppMode {
    DEMO,
    REAL,
}

@Serializable
data class UserPreferences(
    val themePreset: AppThemePreset = AppThemePreset.N1_BRASS,
    val themeMode: ThemeMode = ThemeMode.SYSTEM,
    val colorConvention: ColorConvention = ColorConvention.CN_RED_UP,
    val locale: AppLocale = AppLocale.ZH_CN,
    val privacyDefaultMasked: Boolean = true,
    val biometricLockEnabled: Boolean = false,
    val backgroundReminderEnabled: Boolean = false,
    val mode: AppMode = AppMode.DEMO,
)

// ---------------------------------------------------------------------------
// Pending Draft Queue, Optimistic Merge, Vault Health & Sync State
// ---------------------------------------------------------------------------

@Serializable
enum class LocalDraftUploadStatus {
    QUEUED_LOCAL,
    UPLOADED_AWAITING_REVIEW,
    UPLOAD_FAILED,
}

@Serializable
data class LocalPendingDraft(
    val draftId: String,
    val seq: Int,
    val fileName: String,
    val frameSha256: String,
    val draftPayload: MobileDraftPayloadV1,
    val uploadStatus: LocalDraftUploadStatus = LocalDraftUploadStatus.QUEUED_LOCAL,
    val lastAttemptAt: String? = null,
    val lastError: String? = null,
)

data class MergedActivityItem(
    val activity: MobileProjectionActivityItem,
    val isPendingSync: Boolean = false,
    val pendingDraftId: String? = null,
    val pendingActionLabel: String? = null,
    val isSupersededByEdit: Boolean = false,
    val isPendingReversal: Boolean = false,
)

data class MergedPortfolioState(
    val baseProjection: MobileProjectionPayloadV1,
    val overview: MobileProjectionOverview,
    val cashMetrics: MobileProjectionCashMetrics,
    val accounts: List<MobileProjectionAccountItem>,
    val holdings: List<MobileProjectionHoldingItem>,
    val mergedActivities: List<MergedActivityItem>,
    val activePendingDrafts: List<LocalPendingDraft>,
    val newlyAcknowledgedDraftIds: List<String>,
    val pendingReviewNotice: String = PENDING_DESKTOP_REVIEW_NOTICE,
) {
    val hasPendingDrafts: Boolean
        get() = activePendingDrafts.isNotEmpty()

    companion object {
        const val PENDING_DESKTOP_REVIEW_NOTICE =
            "Desktop PC review required before main ledger commit"
    }
}

sealed interface StorageHealthState {
    data object Healthy : StorageHealthState

    /**
     * Mandatory corrupted-storage read-only recovery state: raw corrupted files are NEVER
     * silently deleted or overwritten; user must explicitly confirm reset.
     */
    data class CorruptedReadOnly(
        val corruptedFiles: List<String>,
        val message: String,
    ) : StorageHealthState
}

sealed interface SyncState {
    data object Idle : SyncState
    data class Syncing(val stage: String = "syncing") : SyncState
    data class UpToDate(
        val revision: Long,
        val sha256: String,
        val syncedAt: String,
        val uploadedDraftCount: Int = 0,
        val notModified: Boolean = false,
    ) : SyncState

    data class RevisionHashConflict(
        val revision: Long,
        val expectedSha256: String,
        val remoteSha256: String,
        val message: String,
    ) : SyncState

    data class Error(
        val code: String,
        val message: String,
    ) : SyncState
}
