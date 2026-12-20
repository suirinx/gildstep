package io.github.suirinx.gildstep.sync

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import androidx.core.database.sqlite.transaction
import androidx.documentfile.provider.DocumentFile
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefEnvelope
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidationResult
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidator
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

enum class CloudDriveSyncPreset(
    val id: String,
    val labelZh: String,
    val labelEn: String,
    val desktopPathHintZh: String,
    val desktopPathHintEn: String,
) {
    GOOGLE_DRIVE(
        id = "google_drive",
        labelZh = "Google Drive",
        labelEn = "Google Drive",
        desktopPathHintZh = "电脑端路径：Google Drive / GildstepSync / gildstep-sync-snapshot.gsenc",
        desktopPathHintEn = "Desktop path: Google Drive / GildstepSync / gildstep-sync-snapshot.gsenc",
    ),
    ONEDRIVE(
        id = "onedrive",
        labelZh = "OneDrive",
        labelEn = "OneDrive",
        desktopPathHintZh = "电脑端路径：OneDrive / GildstepSync / gildstep-sync-snapshot.gsenc",
        desktopPathHintEn = "Desktop path: OneDrive / GildstepSync / gildstep-sync-snapshot.gsenc",
    ),
    ICLOUD_DRIVE(
        id = "icloud",
        labelZh = "iCloud Drive",
        labelEn = "iCloud Drive",
        desktopPathHintZh = "电脑端路径：iCloud Drive / GildstepSync / gildstep-sync-snapshot.gsenc",
        desktopPathHintEn = "Desktop path: iCloud Drive / GildstepSync / gildstep-sync-snapshot.gsenc",
    ),
    DROPBOX(
        id = "dropbox",
        labelZh = "Dropbox",
        labelEn = "Dropbox",
        desktopPathHintZh = "电脑端路径：Dropbox / GildstepSync / gildstep-sync-snapshot.gsenc",
        desktopPathHintEn = "Desktop path: Dropbox / GildstepSync / gildstep-sync-snapshot.gsenc",
    );

    companion object {
        fun fromId(raw: String?): CloudDriveSyncPreset =
            entries.firstOrNull { it.id.equals(raw?.trim(), ignoreCase = true) } ?: GOOGLE_DRIVE
    }
}

enum class SyncOverwriteDirection(val wireValue: String) {
    PUSH_OVERWRITE_REMOTE("push_overwrite_remote"),
    PULL_OVERWRITE_LOCAL("pull_overwrite_local"),
}

class SyncOverwriteConfirmationRequiredException(
    val errorCode: String = "OVERWRITE_CONFIRMATION_REQUIRED",
    override val message: String = "Explicit user confirmation (confirmedOverwrite=true) is required before overwrite sync.",
) : IllegalStateException(message)

data class SyncOverwritePreview(
    val syncMode: String = OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED,
    val direction: SyncOverwriteDirection,
    val targetLabel: String,
    val fileName: String = OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME,
    val localTimestampUtc: String,
    val remoteTimestampUtc: String?,
    val localNonBrokerAccountCount: Int,
    val localNonBrokerEventCount: Int,
    val remoteNonBrokerAccountCount: Int?,
    val remoteNonBrokerEventCount: Int?,
    val protectedBrokerAccountCount: Int,
    val protectedBrokerAccountNames: List<String>,
    val warningZh: String,
    val warningEn: String,
)

data class OverwriteSyncExecutionResult(
    val syncMode: String = OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED,
    val direction: SyncOverwriteDirection,
    val completedAtUtc: String,
    val syncedAccountCount: Int,
    val syncedEventCount: Int,
    val protectedBrokerAccountCount: Int,
    val preOverwriteBackupFileName: String? = null,
    val ciphertextSha256: String,
    val ciphertextByteLength: Int,
)

@Serializable
data class OverwriteSnapshotCountsV1(
    val accounts: Int = 0,
    val assets: Int = 0,
    val transactions: Int = 0,
    val weeklyBriefs: Int = 0,
)

/**
 * Cross-platform canonical `gildstep_overwrite_snapshot_v1` tables payload aligned 100% with
 * Desktop `snapshotOverwriteService.ts` (`GildstepOverwriteSnapshotV1`) while also carrying
 * extended canonical SQLite tables for Android<->Android fidelity.
 */
@Serializable
data class OverwriteSnapshotTablesV1(
    @SerialName("portfolio_groups") val portfolioGroups: List<JsonObject> = emptyList(),
    @SerialName("accounts") val accounts: List<JsonObject> = emptyList(),
    @SerialName("instruments") val instruments: List<JsonObject> = emptyList(),
    @SerialName("assets") val assets: List<JsonObject> = emptyList(),
    @SerialName("ledger_events") val ledgerEvents: List<JsonObject> = emptyList(),
    @SerialName("position_entries") val positionEntries: List<JsonObject> = emptyList(),
    @SerialName("cash_entries") val cashEntries: List<JsonObject> = emptyList(),
    @SerialName("cash_checkpoints") val cashCheckpoints: List<JsonObject> = emptyList(),
    @SerialName("calibration_entries") val calibrationEntries: List<JsonObject> = emptyList(),
    @SerialName("fx_rates") val fxRates: List<JsonObject> = emptyList(),
    @SerialName("quotes_cache") val quotesCache: List<JsonObject> = emptyList(),
    @SerialName("ai_weekly_briefs") val aiWeeklyBriefs: List<AiWeeklyBriefEnvelope> = emptyList(),
    @SerialName("custom_strategy_tags") val customStrategyTags: List<JsonObject> = emptyList(),
    @SerialName("obligations") val obligations: List<JsonObject> = emptyList(),
    @SerialName("obligation_instances") val obligationInstances: List<JsonObject> = emptyList(),
    @SerialName("tags") val tags: List<JsonObject> = emptyList(),
    @SerialName("entity_tags") val entityTags: List<JsonObject> = emptyList(),
    @SerialName("dividend_tax_rules") val dividendTaxRules: List<JsonObject> = emptyList(),
    @SerialName("income_announcements") val incomeAnnouncements: List<JsonObject> = emptyList(),
)

/**
 * Exact Desktop <-> Android interoperable E2E snapshot envelope wrapped inside `GSBACKUP` v1
 * (`scrypt + HKDF-SHA256 + AES-256-GCM + gzip`) as `gildstep-sync-snapshot.gsenc`.
 */
@Serializable
data class GildstepOverwriteSnapshotV1(
    val schemaVersion: String = OverwriteSnapshotSyncEngine.SNAPSHOT_SCHEMA_VERSION,
    val syncMode: String = OverwriteSnapshotSyncEngine.SYNC_MODE_LOCKED,
    val snapshotId: String = "",
    val exportedAt: String = "",
    val sourceDeviceName: String = "Android",
    val sourcePlatform: String = "android",
    val baseCurrency: String = "CNY",
    val nonBrokerOnly: Boolean = true,
    val excludedBrokerAccountCount: Int = 0,
    val counts: OverwriteSnapshotCountsV1 = OverwriteSnapshotCountsV1(),
    val tables: OverwriteSnapshotTablesV1 = OverwriteSnapshotTablesV1(),
)

/**
 * Locked Snapshot Overwrite Sync Engine (`overwrite_snapshot`):
 * - Uses canonical cross-platform `GSBACKUP` v1 (`scrypt+HKDF-SHA256+AES-256-GCM+gzip`) wrapping
 *   `gildstep_overwrite_snapshot_v1` JSON (`nonBrokerOnly: true`) in `gildstep-sync-snapshot.gsenc`,
 *   interoperating bidirectionally with Desktop (`snapshotOverwriteService.ts`) across Google Drive,
 *   OneDrive, iCloud Drive, and Dropbox!
 * - Strictly isolates Broker API accounts (Charles Schwab / Interactive Brokers Flex & Gateway)
 *   so they are NEVER exported into non-broker snapshots and NEVER overwritten or wiped on pull!
 * - Fail-Closed Confirmation Gate: BOTH push and pull REQUIRE `confirmedOverwrite = true` after
 *   presenting [SyncOverwritePreview], and pull ALWAYS creates a local pre-overwrite recovery backup first.
 * - Hard-blocks ALL preview and execution when Demo Sandbox Mode is active (`DEMO_MODE_SYNC_BLOCKED`).
 */
class OverwriteSnapshotSyncEngine(
    private val dbHelper: GildstepLedgerDbHelper,
    private val recoveryGuard: CorruptionRecoveryGuard,
    private val isDemoModeProvider: () -> Boolean,
    private val onLedgerMutated: () -> Unit = {},
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    suspend fun listProtectedBrokerAccounts(): List<Pair<String, String>> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val (ids, namesById) = partitionBrokerApiAccounts(db)
        ids.mapNotNull { id -> namesById[id]?.let { id to it } }.sortedBy { it.second }
    }

    suspend fun previewPushOverwrite(
        targetLabel: String,
        existingRemoteBytes: ByteArray? = null,
        passphrase: String? = null,
    ): SyncOverwritePreview = withContext(Dispatchers.IO) {
        assertNotDemoMode()
        val now = Instant.now().toString()
        val localStats = readLocalPartitionStats(dbHelper.readableDatabase)
        val remoteDecoded = if (existingRemoteBytes != null && !passphrase.isNullOrBlank()) {
            runCatching { decodeEncryptedSnapshot(existingRemoteBytes, passphrase) }.getOrNull()
        } else {
            null
        }
        SyncOverwritePreview(
            direction = SyncOverwriteDirection.PUSH_OVERWRITE_REMOTE,
            targetLabel = targetLabel,
            localTimestampUtc = now,
            remoteTimestampUtc = remoteDecoded?.exportedAt?.takeIf { it.isNotBlank() },
            localNonBrokerAccountCount = localStats.nonBrokerAccountCount,
            localNonBrokerEventCount = localStats.nonBrokerEventCount,
            remoteNonBrokerAccountCount = remoteDecoded?.let { it.counts.accounts.takeIf { c -> c > 0 } ?: it.tables.accounts.size },
            remoteNonBrokerEventCount = remoteDecoded?.let { it.counts.transactions.takeIf { c -> c > 0 } ?: it.tables.ledgerEvents.size },
            protectedBrokerAccountCount = localStats.protectedBrokerNames.size,
            protectedBrokerAccountNames = localStats.protectedBrokerNames,
            warningZh = "确认推送后，将使用本机非券商 API 账本（${localStats.nonBrokerAccountCount} 个账户，${localStats.nonBrokerEventCount} 条记录）端到端加密覆盖云端快照文件（$SNAPSHOT_FILE_NAME）。本机 ${localStats.protectedBrokerNames.size} 个券商 API 账户已独立分区保护，不会混入云端快照。",
            warningEn = "Confirming will overwrite the remote encrypted snapshot ($SNAPSHOT_FILE_NAME) with this device's non-broker ledger (${localStats.nonBrokerAccountCount} accounts, ${localStats.nonBrokerEventCount} events). ${localStats.protectedBrokerNames.size} Broker API account(s) are isolated separately and excluded.",
        )
    }

    suspend fun previewPullOverwrite(
        targetLabel: String,
        remoteBytes: ByteArray,
        passphrase: String,
    ): SyncOverwritePreview = withContext(Dispatchers.IO) {
        assertNotDemoMode()
        require(passphrase.isNotBlank()) { "PASSPHRASE_REQUIRED" }
        val decoded = decodeEncryptedSnapshot(remoteBytes, passphrase)
        val localStats = readLocalPartitionStats(dbHelper.readableDatabase)
        val remoteAccCount = decoded.tables.accounts.size
        val remoteEvtCount = decoded.tables.ledgerEvents.size
        SyncOverwritePreview(
            direction = SyncOverwriteDirection.PULL_OVERWRITE_LOCAL,
            targetLabel = targetLabel,
            localTimestampUtc = Instant.now().toString(),
            remoteTimestampUtc = decoded.exportedAt.takeIf { it.isNotBlank() },
            localNonBrokerAccountCount = localStats.nonBrokerAccountCount,
            localNonBrokerEventCount = localStats.nonBrokerEventCount,
            remoteNonBrokerAccountCount = remoteAccCount,
            remoteNonBrokerEventCount = remoteEvtCount,
            protectedBrokerAccountCount = localStats.protectedBrokerNames.size,
            protectedBrokerAccountNames = localStats.protectedBrokerNames,
            warningZh = "确认拉取后，系统将先自动创建一份本机恢复备份，再用云端快照（$remoteAccCount 个账户，$remoteEvtCount 条记录）覆盖本机手动/CSV/OCR 账本。本机 ${localStats.protectedBrokerNames.size} 个券商 API 账户及其持仓与成交记录将 100% 保留不受影响。",
            warningEn = "Confirming will first save an automatic local recovery snapshot, then overwrite local manual/CSV/OCR history with the remote snapshot ($remoteAccCount accounts, $remoteEvtCount events). Your ${localStats.protectedBrokerNames.size} Broker API account(s) and their positions/trades remain 100% protected.",
        )
    }

    suspend fun executePushOverwrite(
        passphrase: String,
        confirmedOverwrite: Boolean,
        sourceDeviceName: String = "Android",
        writeEncryptedBytes: suspend (ByteArray) -> Unit,
    ): OverwriteSyncExecutionResult = withContext(Dispatchers.IO) {
        assertNotDemoMode()
        if (!confirmedOverwrite) {
            throw SyncOverwriteConfirmationRequiredException()
        }
        require(passphrase.isNotBlank()) { "PASSPHRASE_REQUIRED" }

        val now = Instant.now().toString()
        val payload = exportNonBrokerSnapshot(dbHelper.readableDatabase, now, sourceDeviceName)
        val plaintextBytes = json.encodeToString(GildstepOverwriteSnapshotV1.serializer(), payload).toByteArray(Charsets.UTF_8)
        val encoded = try {
            SyncCrypto.encodeGsbackupArchive(
                plaintextBytes = plaintextBytes,
                passphrase = passphrase,
                compression = "gzip",
                createdAt = now,
            )
        } finally {
            plaintextBytes.fill(0)
        }

        writeEncryptedBytes(encoded.frame)

        OverwriteSyncExecutionResult(
            direction = SyncOverwriteDirection.PUSH_OVERWRITE_REMOTE,
            completedAtUtc = now,
            syncedAccountCount = payload.counts.accounts,
            syncedEventCount = payload.counts.transactions,
            protectedBrokerAccountCount = payload.excludedBrokerAccountCount,
            ciphertextSha256 = encoded.sha256,
            ciphertextByteLength = encoded.frame.size,
        )
    }

    suspend fun executePullOverwrite(
        remoteBytes: ByteArray,
        passphrase: String,
        confirmedOverwrite: Boolean,
    ): OverwriteSyncExecutionResult = withContext(Dispatchers.IO) {
        assertNotDemoMode()
        recoveryGuard.ensureWritable()
        if (!confirmedOverwrite) {
            throw SyncOverwriteConfirmationRequiredException()
        }
        require(passphrase.isNotBlank()) { "PASSPHRASE_REQUIRED" }

        // Decrypt & validate BEFORE creating backups or touching SQLite
        val payload = decodeEncryptedSnapshot(remoteBytes, passphrase)

        // Automatic pre-overwrite local recovery snapshot
        val backupReceipt = recoveryGuard.createAutomaticLocalBackup(
            dbHelper = dbHelper,
            trigger = AutoBackupTrigger.PRE_BULK_RECALC,
        )

        val protectedCount = applyNonBrokerSnapshotPreservingBrokerApi(dbHelper.writableDatabase, payload)
        onLedgerMutated()

        OverwriteSyncExecutionResult(
            direction = SyncOverwriteDirection.PULL_OVERWRITE_LOCAL,
            completedAtUtc = Instant.now().toString(),
            syncedAccountCount = payload.tables.accounts.size,
            syncedEventCount = payload.tables.ledgerEvents.size,
            protectedBrokerAccountCount = protectedCount,
            preOverwriteBackupFileName = backupReceipt.file.name,
            ciphertextSha256 = SyncCrypto.sha256Hex(remoteBytes),
            ciphertextByteLength = remoteBytes.size,
        )
    }

    fun decodeEncryptedSnapshot(frameBytes: ByteArray, passphrase: String): GildstepOverwriteSnapshotV1 {
        val decoded = SyncCrypto.decodeGsbackupArchive(frameBytes, passphrase)
        val text = String(decoded.plaintext, Charsets.UTF_8)
        val payload = json.decodeFromString(GildstepOverwriteSnapshotV1.serializer(), text)
        require(payload.schemaVersion == SNAPSHOT_SCHEMA_VERSION) {
            "UNSUPPORTED_SNAPSHOT_SCHEMA:${payload.schemaVersion}"
        }
        require(payload.nonBrokerOnly) { "SNAPSHOT_MUST_BE_NON_BROKER_ONLY" }
        return payload
    }

    private fun assertNotDemoMode() {
        check(!isDemoModeProvider()) { "DEMO_MODE_SYNC_BLOCKED" }
    }

    private data class LocalPartitionStats(
        val nonBrokerAccountCount: Int,
        val nonBrokerEventCount: Int,
        val protectedBrokerIds: Set<String>,
        val protectedBrokerNames: List<String>,
    )

    private fun readLocalPartitionStats(db: SQLiteDatabase): LocalPartitionStats {
        val (brokerIds, brokerNamesById) = partitionBrokerApiAccounts(db)
        val allAccountIds = mutableSetOf<String>()
        db.rawQuery("SELECT id FROM accounts", null).use { c ->
            while (c.moveToNext()) allAccountIds += c.getString(0)
        }
        val nonBrokerAccountCount = allAccountIds.count { it !in brokerIds }
        val brokerEventIds = collectBrokerEventIds(db, brokerIds)
        val allEventCount = db.rawQuery("SELECT COUNT(*) FROM ledger_events", null).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }
        return LocalPartitionStats(
            nonBrokerAccountCount = nonBrokerAccountCount,
            nonBrokerEventCount = (allEventCount - brokerEventIds.size).coerceAtLeast(0),
            protectedBrokerIds = brokerIds,
            protectedBrokerNames = brokerIds.mapNotNull { brokerNamesById[it] }.sorted(),
        )
    }

    private fun exportNonBrokerSnapshot(
        db: SQLiteDatabase,
        exportedAtUtc: String,
        sourceDeviceName: String,
    ): GildstepOverwriteSnapshotV1 {
        val (brokerAccountIds, _) = partitionBrokerApiAccounts(db)
        val brokerEventIds = collectBrokerEventIds(db, brokerAccountIds)

        val baseCurrency = runCatching {
            db.rawQuery("SELECT value_json FROM app_meta WHERE key = 'base_currency'", null).use { c ->
                if (c.moveToFirst()) c.getString(0).trim('"').uppercase().ifBlank { "CNY" } else "CNY"
            }
        }.getOrDefault("CNY")

        val groups = queryAllRowsAsJson(db, "SELECT * FROM portfolio_groups ORDER BY sort_order ASC, id ASC")
        val accounts = queryAllRowsAsJson(db, "SELECT * FROM accounts ORDER BY id ASC")
            .filter { it.str("id") !in brokerAccountIds }
        val exportedAccountIds = accounts.mapNotNull { it.str("id") }.toSet()

        val assets = queryAllRowsAsJson(db, "SELECT * FROM assets ORDER BY id ASC")
            .filter { it.str("account_id") in exportedAccountIds }
        val exportedAssetIds = assets.mapNotNull { it.str("id") }.toSet()
        val neededInstrumentIds = assets.mapNotNull { it.str("instrument_id") }.toMutableSet()

        val events = queryAllRowsAsJson(db, "SELECT * FROM ledger_events ORDER BY business_date ASC, id ASC")
            .filter { it.str("id") !in brokerEventIds }
        val exportedEventIds = events.mapNotNull { it.str("id") }.toSet()

        val positions = queryAllRowsAsJson(db, "SELECT * FROM position_entries ORDER BY id ASC")
            .filter { it.str("event_id") in exportedEventIds && it.str("account_id") in exportedAccountIds }
        positions.forEach { row -> row.str("instrument_id")?.let { neededInstrumentIds += it } }

        val cashEntries = queryAllRowsAsJson(db, "SELECT * FROM cash_entries ORDER BY id ASC")
            .filter { it.str("event_id") in exportedEventIds && it.str("account_id") in exportedAccountIds }

        val instruments = queryAllRowsAsJson(db, "SELECT * FROM instruments ORDER BY id ASC")
            .filter { it.str("id") in neededInstrumentIds }

        val cashCheckpoints = runCatching {
            queryAllRowsAsJson(db, "SELECT * FROM cash_checkpoints ORDER BY id ASC")
                .filter { it.str("account_id") in exportedAccountIds && it.str("event_id") in exportedEventIds }
        }.getOrDefault(emptyList())

        val calibrationEntries = runCatching {
            queryAllRowsAsJson(db, "SELECT * FROM calibration_entries ORDER BY id ASC")
                .filter { it.str("asset_id") in exportedAssetIds && it.str("event_id") in exportedEventIds }
        }.getOrDefault(emptyList())

        val obligations = queryAllRowsAsJson(db, "SELECT * FROM obligations ORDER BY id ASC")
            .filter { row ->
                val linkedAcc = row.str("linked_cash_account_id")
                val targetAsset = row.str("target_asset_id")
                linkedAcc in exportedAccountIds && (targetAsset == null || targetAsset in exportedAssetIds)
            }
        val exportedObligationIds = obligations.mapNotNull { it.str("id") }.toSet()

        val obligationInstances = queryAllRowsAsJson(db, "SELECT * FROM obligation_instances ORDER BY id ASC")
            .filter { it.str("obligation_id") in exportedObligationIds }

        val tags = queryAllRowsAsJson(db, "SELECT * FROM tags ORDER BY id ASC")
        val entityTags = queryAllRowsAsJson(db, "SELECT * FROM entity_tags ORDER BY entity_type, entity_id, tag_id")
            .filter { row ->
                val et = row.str("entity_type")
                val eid = row.str("entity_id")
                when (et) {
                    "account" -> eid !in brokerAccountIds
                    "asset" -> eid in exportedAssetIds
                    "ledger_event" -> eid in exportedEventIds
                    else -> true
                }
            }

        val taxRules = queryAllRowsAsJson(db, "SELECT * FROM dividend_tax_rules ORDER BY id ASC")
        val announcements = queryAllRowsAsJson(db, "SELECT * FROM income_announcements ORDER BY id ASC")
            .filter { it.str("asset_id") in exportedAssetIds }

        val briefs = mutableListOf<AiWeeklyBriefEnvelope>()
        runCatching {
            db.rawQuery("SELECT envelope_json FROM ai_weekly_briefs ORDER BY generated_at DESC", null).use { c ->
                while (c.moveToNext()) {
                    val raw = c.getString(0)
                    val obj = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: continue
                    when (val res = AiWeeklyBriefValidator.validatePayloadJson(obj)) {
                        is AiWeeklyBriefValidationResult.Valid -> briefs += res.brief
                        is AiWeeklyBriefValidationResult.Invalid -> Unit
                    }
                }
            }
        }

        val customStrategyTags = tags.filter { (it.intVal("is_deleted") ?: 0) == 0 }.map { t ->
            buildJsonObject {
                put("id", JsonPrimitive(t.str("id").orEmpty()))
                put("nameZh", JsonPrimitive(t.str("name").orEmpty()))
                put("nameEn", JsonPrimitive(t.str("name").orEmpty()))
                put("color", JsonPrimitive(t.str("color") ?: "#1D7A5F"))
                put("kind", JsonPrimitive("strategy"))
            }
        }

        return GildstepOverwriteSnapshotV1(
            schemaVersion = SNAPSHOT_SCHEMA_VERSION,
            syncMode = SYNC_MODE_LOCKED,
            snapshotId = UUID.randomUUID().toString(),
            exportedAt = exportedAtUtc,
            sourceDeviceName = sourceDeviceName,
            sourcePlatform = "android",
            baseCurrency = baseCurrency,
            nonBrokerOnly = true,
            excludedBrokerAccountCount = brokerAccountIds.size,
            counts = OverwriteSnapshotCountsV1(
                accounts = accounts.size,
                assets = assets.size,
                transactions = events.size,
                weeklyBriefs = briefs.size,
            ),
            tables = OverwriteSnapshotTablesV1(
                portfolioGroups = groups,
                accounts = accounts,
                instruments = instruments,
                assets = assets,
                ledgerEvents = events,
                positionEntries = positions,
                cashEntries = cashEntries,
                cashCheckpoints = cashCheckpoints,
                calibrationEntries = calibrationEntries,
                aiWeeklyBriefs = briefs,
                customStrategyTags = customStrategyTags,
                obligations = obligations,
                obligationInstances = obligationInstances,
                tags = tags,
                entityTags = entityTags,
                dividendTaxRules = taxRules,
                incomeAnnouncements = announcements,
            ),
        )
    }

    /**
     * Atomically replaces ALL non-broker ledger data with [payload] (accepting BOTH Desktop-exported
     * and Android-exported `gildstep_overwrite_snapshot_v1` rows) while keeping ALL local Broker API
     * accounts (Charles Schwab / Interactive Brokers), their assets, positions, cash entries, events,
     * and broker alias mappings 100% untouched!
     */
    private fun applyNonBrokerSnapshotPreservingBrokerApi(
        db: SQLiteDatabase,
        payload: GildstepOverwriteSnapshotV1,
    ): Int {
        var protectedBrokerCount = 0
        val now = Instant.now().toString()
        val t = payload.tables

        db.transaction {
            val (brokerAccountIds, _) = partitionBrokerApiAccounts(this)
            protectedBrokerCount = brokerAccountIds.size
            val brokerAssetIds = collectBrokerAssetIds(this, brokerAccountIds)
            val brokerEventIds = collectBrokerEventIds(this, brokerAccountIds, brokerAssetIds)

            // 1. Delete or nullify ALL non-broker child rows in strict FK-safe child-to-parent order
            //    so PRAGMA foreign_keys = ON NEVER fails when optional child tables contain rows.
            cleanupOptionalNonBrokerChildren(this, brokerAccountIds, brokerAssetIds, brokerEventIds)

            deleteNotIn(this, "income_announcements", "asset_id", brokerAssetIds)
            deleteNotIn(this, "cash_checkpoints", "account_id", brokerAccountIds)
            deleteNotIn(this, "cash_checkpoints", "event_id", brokerEventIds)
            deleteNotIn(this, "calibration_entries", "asset_id", brokerAssetIds)
            deleteNotIn(this, "calibration_entries", "event_id", brokerEventIds)
            nullifyColumnNotIn(this, "calibration_entries", "linked_cash_account_id", brokerAccountIds)
            deleteNotIn(this, "position_entries", "event_id", brokerEventIds)
            deleteNotIn(this, "position_entries", "account_id", brokerAccountIds)
            deleteNotIn(this, "position_entries", "asset_id", brokerAssetIds)
            deleteNotIn(this, "cash_entries", "event_id", brokerEventIds)
            deleteNotIn(this, "cash_entries", "account_id", brokerAccountIds)

            if (brokerEventIds.isEmpty()) {
                execSQL("UPDATE ledger_events SET reverses_event_id = NULL, related_event_id = NULL")
            } else {
                val ph = brokerEventIds.joinToString(",") { "?" }
                execSQL(
                    "UPDATE ledger_events SET reverses_event_id = NULL, related_event_id = NULL WHERE id NOT IN ($ph)",
                    brokerEventIds.toTypedArray<Any>(),
                )
            }
            deleteNotIn(this, "ledger_events", "id", brokerEventIds)
            deleteNotIn(this, "assets", "account_id", brokerAccountIds)
            deleteNotIn(this, "accounts", "id", brokerAccountIds)

            if (brokerAssetIds.isEmpty() && brokerAccountIds.isEmpty() && brokerEventIds.isEmpty()) {
                execSQL("DELETE FROM entity_tags")
            } else {
                execSQL("DELETE FROM entity_tags WHERE entity_type NOT IN ('asset', 'account', 'ledger_event')")
                deleteEntityTagsNotIn(this, "account", brokerAccountIds)
                deleteEntityTagsNotIn(this, "asset", brokerAssetIds)
                deleteEntityTagsNotIn(this, "ledger_event", brokerEventIds)
            }
            execSQL("DELETE FROM dividend_tax_rules")
            runCatching { execSQL("DELETE FROM ai_weekly_briefs") }

            // 2. Upsert portfolio_groups IN-PLACE (NEVER DELETE+INSERT via CONFLICT_REPLACE,
            //    which would trigger FK error 787 when a protected Broker API account shares the group ID!)
            val validGroupIds = mutableSetOf<String>()
            rawQuery("SELECT id FROM portfolio_groups", null).use { c ->
                while (c.moveToNext()) validGroupIds += c.getString(0)
            }
            for (g in t.portfolioGroups) {
                val id = g.str("id") ?: continue
                validGroupIds += id
                val scope = g.str("scope")?.takeIf { it in setOf("investment", "net_worth_only") } ?: "investment"
                upsertByIdInPlace(
                    db = this,
                    table = "portfolio_groups",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("name", g.str("name") ?: "Portfolio")
                        put("scope", scope)
                        put("color", g.str("color") ?: "#D6B872")
                        put("sort_order", g.intVal("sort_order") ?: 0)
                        put("is_default", (g.intVal("is_default") ?: 0).coerceIn(0, 1))
                        put("created_at", g.str("created_at") ?: now)
                        put("updated_at", g.str("updated_at") ?: now)
                    },
                )
            }
            val fallbackGroupId = validGroupIds.firstOrNull() ?: "grp-default-investment".also { gid ->
                validGroupIds += gid
                insertWithOnConflict(
                    "portfolio_groups",
                    null,
                    ContentValues().apply {
                        put("id", gid)
                        put("name", "投资资产")
                        put("scope", "investment")
                        put("color", "#D6B872")
                        put("sort_order", 0)
                        put("is_default", 1)
                        put("created_at", now)
                        put("updated_at", now)
                    },
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }

            // 3. Upsert instruments (accepts BOTH Android `identity_key`/`standard_symbol`/`quote_unit`
            //    AND Desktop `canonical_key`/`symbol`/`price_unit`, resolving identity collisions cleanly!)
            val instIdMap = mutableMapOf<String, String>()
            val existingInstrumentIds = mutableSetOf<String>()
            rawQuery("SELECT id FROM instruments", null).use { c ->
                while (c.moveToNext()) existingInstrumentIds += c.getString(0)
            }
            for (inst in t.instruments) {
                val id = inst.str("id") ?: continue
                val market = (inst.str("market") ?: "US").takeIf { it in VALID_MARKETS } ?: "NON_STANDARD"
                val rawSym = inst.str("standard_symbol") ?: inst.str("symbol") ?: id
                val rawCurrency = inst.str("currency")
                val resolved = InstrumentIdentityResolver.resolve(
                    symbol = rawSym,
                    market = market,
                    assetType = inst.str("asset_type"),
                    currencyOverride = rawCurrency,
                )
                val identityKey = inst.str("identity_key") ?: inst.str("canonical_key") ?: resolved.identityKey
                val currency = normalizeCurrencyForMarket(market, rawCurrency ?: resolved.currency)
                val quoteUnit = normalizeQuoteUnitForMarket(
                    market = market,
                    rawUnit = inst.str("quote_unit") ?: inst.str("price_unit"),
                    fallback = resolved.quoteUnit,
                )
                val assetType = inst.str("asset_type")?.takeIf { it in VALID_ASSET_TYPES } ?: resolved.assetType
                val assetClass = inst.str("asset_class")?.takeIf { it in VALID_ASSET_CLASSES } ?: resolved.defaultAssetClass

                val existingId = rawQuery(
                    "SELECT id FROM instruments WHERE identity_key = ?",
                    arrayOf(identityKey),
                ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
                if (existingId != null) {
                    instIdMap[id] = existingId
                } else {
                    instIdMap[id] = id
                    existingInstrumentIds += id
                    insertWithOnConflict(
                        "instruments",
                        null,
                        ContentValues().apply {
                            put("id", id)
                            put("identity_key", identityKey)
                            put("market", market)
                            put("exchange", inst.str("exchange")?.takeIf { it.isNotBlank() } ?: resolved.exchange)
                            put("standard_symbol", inst.str("standard_symbol") ?: resolved.standardSymbol)
                            put("display_symbol", inst.str("display_symbol") ?: inst.str("symbol") ?: resolved.displaySymbol)
                            put("asset_type", assetType)
                            put("name", inst.str("name") ?: rawSym)
                            put("currency", currency)
                            put("quote_unit", quoteUnit)
                            put("trading_timezone", inst.str("trading_timezone")?.takeIf { it.isNotBlank() } ?: resolved.tradingTimezone)
                            put("provider_symbol_map_json", inst.str("provider_symbol_map_json") ?: "{}")
                            put("asset_class", assetClass)
                            put("created_at", inst.str("created_at") ?: now)
                            put("updated_at", inst.str("updated_at") ?: now)
                        },
                        SQLiteDatabase.CONFLICT_IGNORE,
                    )
                }
            }

            // 4. Upsert non-broker accounts (never overwriting a protected local broker account!)
            val insertedAccountIds = mutableSetOf<String>()
            for (a in t.accounts) {
                val id = a.str("id") ?: continue
                if (id in brokerAccountIds) continue
                val groupId = a.str("group_id")?.takeIf { it in validGroupIds } ?: fallbackGroupId
                val acctType = (a.str("account_type") ?: a.str("type") ?: "other")
                    .takeIf { it in VALID_ACCOUNT_TYPES } ?: "other"
                val trackingMode = normalizeTrackingMode(a.str("default_tracking_mode") ?: a.str("tracking_mode"))
                    ?: "transactions_full"
                val defaultCurrency = (a.str("default_currency") ?: "CNY").takeIf { it in VALID_CURRENCIES } ?: "CNY"
                insertedAccountIds += id
                upsertByIdInPlace(
                    db = this,
                    table = "accounts",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("name", a.str("name") ?: id)
                        put("institution", a.str("institution") ?: a.str("institution_name") ?: "")
                        put("account_type", acctType)
                        put("default_currency", defaultCurrency)
                        put("default_tracking_mode", trackingMode)
                        put("is_liquid_cash", (a.intVal("is_liquid_cash") ?: 1).coerceIn(0, 1))
                        put("include_in_investment", (a.intVal("include_in_investment") ?: 1).coerceIn(0, 1))
                        put("group_id", groupId)
                        put("notes", a.str("notes"))
                        put("archived", (a.intVal("archived") ?: 0).coerceIn(0, 1))
                        put("created_at", a.str("created_at") ?: now)
                        put("updated_at", a.str("updated_at") ?: now)
                    },
                )
            }

            // 5. Upsert non-broker assets (handles Desktop nullable `instrument_id`, `price_unit`,
            //    and `tracking_mode`, and tracks `assetIdToInstId` for Desktop `position_entries`!)
            val insertedAssetIds = mutableSetOf<String>()
            val assetIdToInstId = mutableMapOf<String, String>()
            for (asst in t.assets) {
                val id = asst.str("id") ?: continue
                val accountId = asst.str("account_id") ?: continue
                if (accountId !in insertedAccountIds || id in brokerAssetIds) continue

                val market = (asst.str("market") ?: "US").takeIf { it in VALID_MARKETS } ?: "NON_STANDARD"
                val symbol = asst.str("symbol") ?: id
                val rawAssetClass = asst.str("asset_class")
                val resolved = InstrumentIdentityResolver.resolve(
                    symbol = symbol,
                    market = market,
                    currencyOverride = asst.str("currency"),
                )
                val currency = normalizeCurrencyForMarket(market, asst.str("currency") ?: resolved.currency)
                val quoteUnit = normalizeQuoteUnitForMarket(
                    market = market,
                    rawUnit = asst.str("quote_unit") ?: asst.str("price_unit"),
                    fallback = resolved.quoteUnit,
                )
                val assetClass = rawAssetClass?.takeIf { it in VALID_ASSET_CLASSES } ?: resolved.defaultAssetClass
                val includeInInvestment = if (assetClass in setOf("real_estate", "liability")) {
                    0
                } else {
                    (asst.intVal("include_in_investment") ?: 1).coerceIn(0, 1)
                }

                val rawInstId = asst.str("instrument_id")
                val candidateInstId = rawInstId?.let { instIdMap[it] ?: it }
                val mappedInstId = if (candidateInstId != null && candidateInstId in existingInstrumentIds) {
                    candidateInstId
                } else {
                    ensureInstrumentForAssetInTx(
                        db = this,
                        preferredId = candidateInstId,
                        symbol = symbol,
                        market = market,
                        name = asst.str("name") ?: symbol,
                        currency = currency,
                        quoteUnit = quoteUnit,
                        assetClass = assetClass,
                        now = now,
                    ).also { ensuredId ->
                        existingInstrumentIds += ensuredId
                        if (rawInstId != null) instIdMap[rawInstId] = ensuredId
                    }
                }

                val groupId = asst.str("group_id")?.takeIf { it in validGroupIds } ?: fallbackGroupId
                val trackingOverride = normalizeTrackingMode(asst.str("tracking_mode_override") ?: asst.str("tracking_mode"))
                insertedAssetIds += id
                assetIdToInstId[id] = mappedInstId
                upsertByIdInPlace(
                    db = this,
                    table = "assets",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("instrument_id", mappedInstId)
                        put("account_id", accountId)
                        put("group_id", groupId)
                        put("symbol", symbol)
                        put("market", market)
                        put("asset_class", assetClass)
                        put("name", asst.str("name") ?: symbol)
                        put("currency", currency)
                        put("quote_unit", quoteUnit)
                        put("quote_mode", asst.str("quote_mode")?.takeIf { it in setOf("auto", "manual") } ?: "auto")
                        put("tracking_mode_override", trackingOverride)
                        put("lot_size_scaled", (asst.longVal("lot_size_scaled") ?: 100_000_000L).coerceAtLeast(1L))
                        put("allow_fractional", (asst.intVal("allow_fractional") ?: 1).coerceIn(0, 1))
                        put("min_trade_minor", (asst.longVal("min_trade_minor") ?: 0L).coerceAtLeast(0L))
                        put("default_fee_bps", (asst.intVal("default_fee_bps") ?: 0).coerceIn(0, 10_000))
                        put("include_in_investment", includeInInvestment)
                        put("metadata_json", asst.str("metadata_json"))
                        put("archived", (asst.intVal("archived") ?: 0).coerceIn(0, 1))
                        put("created_at", asst.str("created_at") ?: now)
                        put("updated_at", asst.str("updated_at") ?: now)
                    },
                )
            }

            // 6. Upsert non-broker ledger_events (accepts both Android `business_date`/`recorded_at_utc`
            //    and Desktop `event_date`/`created_at`/`seq_in_day`)
            val insertedEventIds = mutableSetOf<String>()
            for (e in t.ledgerEvents) {
                val id = e.str("id") ?: continue
                if (id in brokerEventIds) continue
                val eventType = e.str("event_type")?.takeIf { it in VALID_EVENT_TYPES } ?: "ADJUSTMENT"
                val bizDate = e.str("business_date") ?: e.str("event_date") ?: continue
                val source = normalizeEventSource(e.str("source"))
                val matStatus = e.str("materialized_status")?.takeIf { it in setOf("active", "reversed", "quarantined") } ?: "active"
                insertedEventIds += id
                upsertByIdInPlace(
                    db = this,
                    table = "ledger_events",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("event_type", eventType)
                        put("business_date", bizDate)
                        (e.intVal("intraday_sequence") ?: e.intVal("seq_in_day"))?.let { put("intraday_sequence", it) }
                        put("op_priority_rank", e.intVal("op_priority_rank") ?: 20)
                        put("operation_hash", e.str("operation_hash") ?: "ovw-$id")
                        put("recorded_at_utc", e.str("recorded_at_utc") ?: e.str("created_at") ?: now)
                        put("batch_id", e.str("batch_id"))
                        put("is_special_distribution", (e.intVal("is_special_distribution") ?: 0).coerceIn(0, 1))
                        put("tax_unknown", (e.intVal("tax_unknown") ?: 0).coerceIn(0, 1))
                        put("source", source)
                        put("institution_code", e.str("institution_code"))
                        put("external_account_ref", e.str("external_account_ref"))
                        put("broker_order_id", e.str("broker_order_id") ?: e.str("external_tx_id"))
                        put("content_fingerprint", e.str("content_fingerprint") ?: "ovw-fp-$id")
                        put("note", e.str("note"))
                        put("import_preset_id", e.str("import_preset_id"))
                        put("materialized_status", matStatus)
                    },
                )
            }
            for (e in t.ledgerEvents) {
                val id = e.str("id") ?: continue
                if (id !in insertedEventIds) continue
                val rev = e.str("reverses_event_id")?.takeIf { it in insertedEventIds }
                val rel = e.str("related_event_id")?.takeIf { it in insertedEventIds }
                if (rev != null || rel != null) {
                    update(
                        "ledger_events",
                        ContentValues().apply {
                            if (rev != null) put("reverses_event_id", rev)
                            if (rel != null) put("related_event_id", rel)
                        },
                        "id = ?",
                        arrayOf(id),
                    )
                }
            }

            // 7. Upsert position_entries & cash_entries (resolves missing `instrument_id` on Desktop
            //    `position_entries` cleanly via `assetIdToInstId[assetId]`!)
            for (p in t.positionEntries) {
                val id = p.str("id") ?: continue
                val eventId = p.str("event_id") ?: continue
                val assetId = p.str("asset_id") ?: continue
                val accountId = p.str("account_id") ?: continue
                if (eventId !in insertedEventIds || assetId !in insertedAssetIds || accountId !in insertedAccountIds) continue
                val rawInstId = p.str("instrument_id")
                val mappedInstId = rawInstId?.let { instIdMap[it] ?: it }?.takeIf { it in existingInstrumentIds }
                    ?: assetIdToInstId[assetId]
                    ?: continue
                val groupSnap = p.str("group_id_snapshot")?.takeIf { it in validGroupIds } ?: fallbackGroupId
                val ccy = (p.str("currency") ?: "CNY").takeIf { it in VALID_CURRENCIES } ?: "CNY"
                upsertByIdInPlace(
                    db = this,
                    table = "position_entries",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("event_id", eventId)
                        put("asset_id", assetId)
                        put("instrument_id", mappedInstId)
                        put("account_id", accountId)
                        put("group_id_snapshot", groupSnap)
                        put("include_in_investment_snapshot", (p.intVal("include_in_investment_snapshot") ?: 1).coerceIn(0, 1))
                        put("quantity_delta_scaled", p.longVal("quantity_delta_scaled") ?: 0L)
                        put("unit_price_scaled", (p.longVal("unit_price_scaled") ?: 0L).coerceAtLeast(0L))
                        put("gross_amount_minor", p.longVal("gross_amount_minor") ?: 0L)
                        put("fee_minor", p.longVal("fee_minor") ?: 0L)
                        put("tax_minor", p.longVal("tax_minor") ?: 0L)
                        put("currency", ccy)
                        put("tx_fx_rate_micros", (p.longVal("tx_fx_rate_micros") ?: 1_000_000L).coerceAtLeast(1L))
                        put("base_amount_minor", p.longVal("base_amount_minor") ?: (p.longVal("gross_amount_minor") ?: 0L))
                        p.longVal("cost_basis_override_minor")?.let { put("cost_basis_override_minor", it) }
                        p.longVal("split_ratio_micros")?.takeIf { it > 0L }?.let { put("split_ratio_micros", it) }
                        put("pending_status", p.str("pending_status")?.takeIf { it in setOf("settled", "pending_confirm", "cancelled") } ?: "settled")
                    },
                )
            }

            for (ce in t.cashEntries) {
                val id = ce.str("id") ?: continue
                val eventId = ce.str("event_id") ?: continue
                val accountId = ce.str("account_id") ?: continue
                if (eventId !in insertedEventIds || accountId !in insertedAccountIds) continue
                val groupSnap = ce.str("group_id_snapshot")?.takeIf { it in validGroupIds } ?: fallbackGroupId
                val deltaMinor = ce.longVal("amount_delta_minor") ?: ce.longVal("delta_minor") ?: 0L
                val entryRole = ce.str("entry_role")?.takeIf { it in VALID_CASH_ENTRY_ROLES } ?: "deposit_withdraw"
                val ccy = (ce.str("currency") ?: "CNY").takeIf { it in VALID_CURRENCIES } ?: "CNY"
                upsertByIdInPlace(
                    db = this,
                    table = "cash_entries",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("event_id", eventId)
                        put("account_id", accountId)
                        put("group_id_snapshot", groupSnap)
                        put("include_in_investment_snapshot", (ce.intVal("include_in_investment_snapshot") ?: 1).coerceIn(0, 1))
                        put("currency", ccy)
                        put("amount_delta_minor", deltaMinor)
                        put("tx_fx_rate_micros", (ce.longVal("tx_fx_rate_micros") ?: 1_000_000L).coerceAtLeast(1L))
                        put("base_amount_minor", ce.longVal("base_amount_minor") ?: deltaMinor)
                        put("settlement_status", ce.str("settlement_status")?.takeIf { it in setOf("settled", "unsettled", "frozen") } ?: "settled")
                        put("entry_role", entryRole)
                    },
                )
            }

            // 8. Re-insert cash_checkpoints & calibration_entries (P0 #2 fix: zero data loss on pull!)
            for (cp in t.cashCheckpoints) {
                val id = cp.str("id") ?: continue
                val eventId = cp.str("event_id") ?: continue
                val accountId = cp.str("account_id") ?: continue
                if (eventId !in insertedEventIds || accountId !in insertedAccountIds) continue
                val ccy = (cp.str("currency") ?: "CNY").takeIf { it in VALID_CURRENCIES } ?: "CNY"
                upsertByIdInPlace(
                    db = this,
                    table = "cash_checkpoints",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("event_id", eventId)
                        put("account_id", accountId)
                        put("currency", ccy)
                        put("observed_total_balance_minor", cp.longVal("observed_total_balance_minor") ?: 0L)
                        put("frozen_balance_minor", (cp.longVal("frozen_balance_minor") ?: 0L).coerceAtLeast(0L))
                        put("observed_date", cp.str("observed_date") ?: now.take(10))
                        (cp.intVal("intraday_sequence") ?: cp.intVal("seq_in_day"))?.let { put("intraday_sequence", it) }
                        put("note", cp.str("note"))
                    },
                )
            }

            for (cal in t.calibrationEntries) {
                val id = cal.str("id") ?: continue
                val eventId = cal.str("event_id") ?: continue
                val assetId = cal.str("asset_id") ?: continue
                if (eventId !in insertedEventIds || assetId !in insertedAssetIds) continue
                val entryKind = cal.str("entry_kind")?.takeIf { it in VALID_CALIBRATION_KINDS } ?: "CALIBRATION"
                val linkedCashAcc = cal.str("linked_cash_account_id")?.takeIf { it in insertedAccountIds || it in brokerAccountIds }
                upsertByIdInPlace(
                    db = this,
                    table = "calibration_entries",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("event_id", eventId)
                        put("asset_id", assetId)
                        put("entry_kind", entryKind)
                        put("observed_date", cal.str("observed_date") ?: now.take(10))
                        (cal.intVal("intraday_sequence") ?: cal.intVal("seq_in_day"))?.let { put("intraday_sequence", it) }
                        put("observed_balance_minor", cal.longVal("observed_balance_minor") ?: 0L)
                        put("principal_cost_minor", (cal.longVal("principal_cost_minor") ?: 0L).coerceAtLeast(0L))
                        put("linked_cash_account_id", linkedCashAcc)
                        put("note", cal.str("note"))
                    },
                )
            }

            // 9. Obligations, tags, dividend tax rules, income announcements & AI weekly briefs
            val insertedOblIds = mutableSetOf<String>()
            for (o in t.obligations) {
                val id = o.str("id") ?: continue
                val linkedAcc = o.str("linked_cash_account_id") ?: continue
                val targetAsset = o.str("target_asset_id")
                if (linkedAcc !in insertedAccountIds) continue
                if (targetAsset != null && targetAsset !in insertedAssetIds) continue
                insertedOblIds += id
                upsertByIdInPlace(
                    db = this,
                    table = "obligations",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("name", o.str("name") ?: id)
                        put("kind", o.str("kind") ?: "other_mandatory")
                        put("target_asset_id", targetAsset)
                        put("linked_cash_account_id", linkedAcc)
                        put("amount_minor", (o.longVal("amount_minor") ?: 1L).coerceAtLeast(1L))
                        put("currency", (o.str("currency") ?: "CNY").takeIf { it in VALID_CURRENCIES } ?: "CNY")
                        put("day_of_month", (o.intVal("day_of_month") ?: 1).coerceIn(1, 31))
                        put("repay_mode", o.str("repay_mode")?.takeIf { it in setOf("manual", "auto_debit") } ?: "manual")
                        put("remind_days_json", o.str("remind_days_json") ?: "[3,1,0]")
                        put("remind_time_hhmm", o.str("remind_time_hhmm") ?: "09:00")
                        put("active", (o.intVal("active") ?: 1).coerceIn(0, 1))
                        put("created_at", o.str("created_at") ?: now)
                        put("updated_at", o.str("updated_at") ?: now)
                    },
                )
            }
            for (oi in t.obligationInstances) {
                val id = oi.str("id") ?: continue
                val oblId = oi.str("obligation_id") ?: continue
                val accSnap = oi.str("linked_cash_account_id_snapshot") ?: continue
                if (oblId !in insertedOblIds || accSnap !in insertedAccountIds) continue
                upsertByIdInPlace(
                    db = this,
                    table = "obligation_instances",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("obligation_id", oblId)
                        put("cycle_key", oi.str("cycle_key") ?: now.take(7))
                        put("due_date", oi.str("due_date") ?: now.take(10))
                        put("expected_amount_minor", (oi.longVal("expected_amount_minor") ?: 1L).coerceAtLeast(1L))
                        put("currency", (oi.str("currency") ?: "CNY").takeIf { it in VALID_CURRENCIES } ?: "CNY")
                        put("linked_cash_account_id_snapshot", accSnap)
                        put("status", oi.str("status") ?: "upcoming")
                    },
                )
            }

            for (tag in t.tags) {
                val id = tag.str("id") ?: continue
                val name = tag.str("name") ?: continue
                insertWithOnConflict(
                    "tags",
                    null,
                    ContentValues().apply {
                        put("id", id)
                        put("name", name)
                        put("color", tag.str("color") ?: "#1D7A5F")
                        put("is_deleted", (tag.intVal("is_deleted") ?: 0).coerceIn(0, 1))
                        put("created_at", tag.str("created_at") ?: now)
                        put("updated_at", tag.str("updated_at") ?: now)
                    },
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }
            for (ct in t.customStrategyTags) {
                val id = ct.str("id") ?: continue
                val name = ct.str("nameZh") ?: ct.str("nameEn") ?: continue
                insertWithOnConflict(
                    "tags",
                    null,
                    ContentValues().apply {
                        put("id", id)
                        put("name", name)
                        put("color", ct.str("color") ?: "#1D7A5F")
                        put("is_deleted", 0)
                        put("created_at", now)
                        put("updated_at", now)
                    },
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }
            for (et in t.entityTags) {
                val entityType = et.str("entity_type") ?: continue
                val entityId = et.str("entity_id") ?: continue
                val tagId = et.str("tag_id") ?: continue
                if (entityType == "account" && entityId !in insertedAccountIds) continue
                if (entityType == "asset" && entityId !in insertedAssetIds) continue
                if (entityType == "ledger_event" && entityId !in insertedEventIds) continue
                insertWithOnConflict(
                    "entity_tags",
                    null,
                    ContentValues().apply {
                        put("entity_type", entityType)
                        put("entity_id", entityId)
                        put("tag_id", tagId)
                        put("add_op_id", et.str("add_op_id") ?: "ovw-tag")
                        put("remove_op_id", et.str("remove_op_id"))
                    },
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }

            for (tr in t.dividendTaxRules) {
                val id = tr.str("id") ?: continue
                upsertByIdInPlace(
                    db = this,
                    table = "dividend_tax_rules",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("scope_kind", tr.str("scope_kind") ?: "market")
                        put("scope_key", tr.str("scope_key") ?: "US")
                        put("withholding_bps", (tr.intVal("withholding_bps") ?: 0).coerceIn(0, 10_000))
                        put("updated_at", tr.str("updated_at") ?: now)
                    },
                )
            }

            for (ann in t.incomeAnnouncements) {
                val id = ann.str("id") ?: continue
                val assetId = ann.str("asset_id") ?: continue
                if (assetId !in insertedAssetIds) continue
                val mappedInstId = ann.str("instrument_id")?.let { instIdMap[it] ?: it }?.takeIf { it in existingInstrumentIds }
                    ?: assetIdToInstId[assetId]
                upsertByIdInPlace(
                    db = this,
                    table = "income_announcements",
                    idColumn = "id",
                    idValue = id,
                    cv = ContentValues().apply {
                        put("id", id)
                        put("asset_id", assetId)
                        put("instrument_id", mappedInstId)
                        put("kind", ann.str("kind") ?: "dividend")
                        put("ex_date", ann.str("ex_date"))
                        put("pay_date", ann.str("pay_date") ?: now.take(10))
                        ann.longVal("per_unit_gross_scaled")?.takeIf { it > 0L }?.let { put("per_unit_gross_scaled", it) }
                        put("estimated_total_gross_minor", (ann.longVal("estimated_total_gross_minor") ?: 1L).coerceAtLeast(1L))
                        put("currency", (ann.str("currency") ?: "USD").takeIf { it in VALID_CURRENCIES } ?: "USD")
                        put("is_special", (ann.intVal("is_special") ?: 0).coerceIn(0, 1))
                        put("source", ann.str("source") ?: "sync")
                        put("note", ann.str("note"))
                        put("created_at", ann.str("created_at") ?: now)
                    },
                )
            }

            for (brief in t.aiWeeklyBriefs) {
                val validated = when (val res = AiWeeklyBriefValidator.validatePayloadJson(AiWeeklyBriefValidator.toPayloadJsonObject(brief))) {
                    is AiWeeklyBriefValidationResult.Valid -> res.brief
                    is AiWeeklyBriefValidationResult.Invalid -> continue
                }
                if (tableExists(this, "ai_weekly_briefs")) {
                    upsertByIdInPlace(
                        db = this,
                        table = "ai_weekly_briefs",
                        idColumn = "brief_id",
                        idValue = validated.briefId,
                        cv = ContentValues().apply {
                            put("brief_id", validated.briefId)
                            put("schema_version", validated.schemaVersion)
                            put("generated_at", validated.generatedAt)
                            put("locale", validated.locale)
                            put("source_device", validated.sourceDevice)
                            put("period_label", validated.periodLabel)
                            put("audit_issue_count", validated.auditIssueCount)
                            put("rebalance_drift_max_bps", validated.rebalanceDriftMaxBps)
                            put("upcoming_earnings_count", validated.upcomingEarningsCount)
                            put("headline", validated.headline)
                            put("envelope_json", AiWeeklyBriefValidator.encodeEnvelopeJson(validated))
                            put("updated_at", now)
                        },
                    )
                }
            }
        }
        return protectedBrokerCount
    }

    /**
     * Removes or nullifies ALL optional child rows referencing non-broker `ledger_events`, `assets`,
     * or `accounts` in strict FK child-to-parent order so `PRAGMA foreign_keys = ON` never fails.
     */
    private fun cleanupOptionalNonBrokerChildren(
        db: SQLiteDatabase,
        brokerAccountIds: Set<String>,
        brokerAssetIds: Set<String>,
        brokerEventIds: Set<String>,
    ) {
        // 1. Repayment payments & payment allocations -> credit_card_statements -> credit_cards
        val nonBrokerCardIds = queryIdsWhereNotIn(db, "credit_cards", "id", listOf("account_id" to brokerAccountIds, "default_cash_account_id" to brokerAccountIds))
        val nonBrokerStmtIds = mutableSetOf<String>()
        nonBrokerStmtIds += queryIdsWhereNotIn(db, "credit_card_statements", "id", listOf("linked_cash_account_id_snapshot" to brokerAccountIds))
        if (nonBrokerCardIds.isNotEmpty()) {
            nonBrokerStmtIds += queryIdsWhereIn(db, "credit_card_statements", "id", "card_id", nonBrokerCardIds)
        }

        val nonBrokerOblIds = mutableSetOf<String>()
        nonBrokerOblIds += queryIdsWhereNotIn(db, "obligations", "id", listOf("linked_cash_account_id" to brokerAccountIds))
        nonBrokerOblIds += queryIdsWhereNotInNullable(db, "obligations", "id", "target_asset_id", brokerAssetIds)
        val nonBrokerOblInstIds = mutableSetOf<String>()
        nonBrokerOblInstIds += queryIdsWhereNotIn(db, "obligation_instances", "id", listOf("linked_cash_account_id_snapshot" to brokerAccountIds))
        if (nonBrokerOblIds.isNotEmpty()) {
            nonBrokerOblInstIds += queryIdsWhereIn(db, "obligation_instances", "id", "obligation_id", nonBrokerOblIds)
        }

        val nonBrokerPaymentIds = mutableSetOf<String>()
        nonBrokerPaymentIds += queryIdsWhereNotIn(db, "repayment_payments", "id", listOf("ledger_event_id" to brokerEventIds))
        if (nonBrokerStmtIds.isNotEmpty()) {
            nonBrokerPaymentIds += queryIdsWhereIn(db, "repayment_payments", "id", "statement_id", nonBrokerStmtIds)
        }
        if (nonBrokerOblInstIds.isNotEmpty()) {
            nonBrokerPaymentIds += queryIdsWhereIn(db, "repayment_payments", "id", "obligation_instance_id", nonBrokerOblInstIds)
        }

        if (nonBrokerPaymentIds.isNotEmpty()) {
            deleteIn(db, "payment_allocations", "payment_id", nonBrokerPaymentIds)
            // Clear self-reference reverses_payment_id before deleting repayment_payments
            val ph = nonBrokerPaymentIds.joinToString(",") { "?" }
            db.execSQL("UPDATE repayment_payments SET reverses_payment_id = NULL WHERE id IN ($ph) OR reverses_payment_id IN ($ph)", (nonBrokerPaymentIds.toList() + nonBrokerPaymentIds.toList()).toTypedArray<Any>())
        }
        if (nonBrokerStmtIds.isNotEmpty()) {
            deleteIn(db, "payment_allocations", "statement_id", nonBrokerStmtIds)
        }
        if (nonBrokerPaymentIds.isNotEmpty()) {
            deleteIn(db, "repayment_payments", "id", nonBrokerPaymentIds)
        }
        if (nonBrokerStmtIds.isNotEmpty()) {
            deleteIn(db, "credit_card_statements", "id", nonBrokerStmtIds)
        }
        if (nonBrokerCardIds.isNotEmpty()) {
            deleteIn(db, "credit_cards", "id", nonBrokerCardIds)
        }
        if (nonBrokerOblInstIds.isNotEmpty()) {
            deleteIn(db, "obligation_instances", "id", nonBrokerOblInstIds)
        }
        if (nonBrokerOblIds.isNotEmpty()) {
            deleteIn(db, "obligations", "id", nonBrokerOblIds)
        }

        // 2. Alert rules & alert events (plus nullable watchlist.alert_rule_id pointer)
        val nonBrokerAlertRuleIds = mutableSetOf<String>()
        nonBrokerAlertRuleIds += queryIdsWhereNotInNullable(db, "alert_rules", "id", "account_id", brokerAccountIds)
        nonBrokerAlertRuleIds += queryIdsWhereNotInNullable(db, "alert_rules", "id", "asset_id", brokerAssetIds)
        if (nonBrokerAlertRuleIds.isNotEmpty()) {
            val ph = nonBrokerAlertRuleIds.joinToString(",") { "?" }
            db.execSQL("UPDATE watchlist SET alert_rule_id = NULL WHERE alert_rule_id IN ($ph)", nonBrokerAlertRuleIds.toTypedArray<Any>())
            deleteIn(db, "alert_events", "rule_id", nonBrokerAlertRuleIds)
            deleteIn(db, "alert_rules", "id", nonBrokerAlertRuleIds)
        }

        // 3. Nullable account FKs in import_rules & contribution_limits
        nullifyColumnNotIn(db, "import_rules", "action_account_id", brokerAccountIds)
        nullifyColumnNotIn(db, "contribution_limits", "linked_account_id", brokerAccountIds)

        // 4. Trade journals, holdings snapshots, corporate actions, DCA plans, asset taxonomy assignments
        deleteNotIn(db, "trade_journals", "event_id", brokerEventIds)
        deleteNotIn(db, "holdings_snapshots", "account_id", brokerAccountIds)
        deleteNotIn(db, "holdings_snapshots", "asset_id", brokerAssetIds)
        deleteNotIn(db, "holdings_snapshots", "event_id", brokerEventIds, allowNull = true)
        deleteNotIn(db, "corporate_actions", "account_id", brokerAccountIds, allowNull = true)
        deleteNotIn(db, "corporate_actions", "asset_id", brokerAssetIds, allowNull = true)
        deleteNotIn(db, "dca_plans", "account_id", brokerAccountIds)
        deleteNotIn(db, "dca_plans", "asset_id", brokerAssetIds)
        deleteNotIn(db, "asset_taxonomy_assignments", "asset_id", brokerAssetIds)
    }

    private fun ensureInstrumentForAssetInTx(
        db: SQLiteDatabase,
        preferredId: String?,
        symbol: String,
        market: String,
        name: String,
        currency: String,
        quoteUnit: String,
        assetClass: String,
        now: String,
    ): String {
        val resolved = InstrumentIdentityResolver.resolve(
            symbol = symbol,
            market = market,
            currencyOverride = currency,
        )
        db.rawQuery(
            "SELECT id FROM instruments WHERE identity_key = ?",
            arrayOf(resolved.identityKey),
        ).use { c ->
            if (c.moveToFirst()) return c.getString(0)
        }
        val instId = preferredId?.takeIf { it.isNotBlank() }
            ?: "inst-sync-${SyncCrypto.sha256Hex(resolved.identityKey.toByteArray(Charsets.UTF_8)).take(12)}"
        db.insertWithOnConflict(
            "instruments",
            null,
            ContentValues().apply {
                put("id", instId)
                put("identity_key", resolved.identityKey)
                put("market", market)
                put("exchange", resolved.exchange)
                put("standard_symbol", resolved.standardSymbol)
                put("display_symbol", resolved.displaySymbol)
                put("asset_type", resolved.assetType)
                put("name", name)
                put("currency", currency)
                put("quote_unit", quoteUnit)
                put("trading_timezone", resolved.tradingTimezone)
                put("provider_symbol_map_json", "{}")
                put("asset_class", assetClass)
                put("created_at", now)
                put("updated_at", now)
            },
            SQLiteDatabase.CONFLICT_IGNORE,
        )
        return instId
    }

    private fun normalizeCurrencyForMarket(market: String, rawCurrency: String): String = when (market) {
        "GOLD_CN" -> "CNY"
        "GOLD_INTL" -> "USD"
        else -> rawCurrency.trim().uppercase().takeIf { it in VALID_CURRENCIES } ?: "CNY"
    }

    private fun normalizeQuoteUnitForMarket(market: String, rawUnit: String?, fallback: String): String = when (market) {
        "GOLD_CN" -> "gram"
        "GOLD_INTL" -> "oz"
        else -> rawUnit?.trim()?.lowercase()?.takeIf { it in VALID_QUOTE_UNITS }
            ?: fallback.takeIf { it in VALID_QUOTE_UNITS }
            ?: "share"
    }

    private fun normalizeTrackingMode(raw: String?): String? = when (raw?.trim()?.lowercase()) {
        "balance_only", "calibration" -> "balance_only"
        "holdings_snapshot" -> "holdings_snapshot"
        "transactions_full", "ledger" -> "transactions_full"
        else -> null
    }

    private fun normalizeEventSource(raw: String?): String = when (raw?.trim()?.lowercase()) {
        in VALID_EVENT_SOURCES -> raw!!.trim().lowercase()
        else -> "sync"
    }

    private fun queryIdsWhereNotIn(
        db: SQLiteDatabase,
        table: String,
        idColumn: String,
        checks: List<Pair<String, Set<String>>>,
    ): Set<String> {
        val out = mutableSetOf<String>()
        for ((col, protectedIds) in checks) {
            runCatching {
                val sql = if (protectedIds.isEmpty()) {
                    "SELECT $idColumn FROM $table"
                } else {
                    val ph = protectedIds.joinToString(",") { "?" }
                    "SELECT $idColumn FROM $table WHERE $col NOT IN ($ph)"
                }
                val args = if (protectedIds.isEmpty()) null else protectedIds.toTypedArray()
                db.rawQuery(sql, args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
            }
        }
        return out
    }

    private fun queryIdsWhereNotInNullable(
        db: SQLiteDatabase,
        table: String,
        idColumn: String,
        col: String,
        protectedIds: Set<String>,
    ): Set<String> {
        val out = mutableSetOf<String>()
        runCatching {
            val sql = if (protectedIds.isEmpty()) {
                "SELECT $idColumn FROM $table WHERE $col IS NOT NULL"
            } else {
                val ph = protectedIds.joinToString(",") { "?" }
                "SELECT $idColumn FROM $table WHERE $col IS NOT NULL AND $col NOT IN ($ph)"
            }
            val args = if (protectedIds.isEmpty()) null else protectedIds.toTypedArray()
            db.rawQuery(sql, args).use { c ->
                while (c.moveToNext()) out += c.getString(0)
            }
        }
        return out
    }

    private fun queryIdsWhereIn(
        db: SQLiteDatabase,
        table: String,
        idColumn: String,
        col: String,
        matchIds: Set<String>,
    ): Set<String> {
        if (matchIds.isEmpty()) return emptySet()
        val out = mutableSetOf<String>()
        runCatching {
            val ph = matchIds.joinToString(",") { "?" }
            db.rawQuery("SELECT $idColumn FROM $table WHERE $col IN ($ph)", matchIds.toTypedArray()).use { c ->
                while (c.moveToNext()) out += c.getString(0)
            }
        }
        return out
    }

    private fun upsertByIdInPlace(
        db: SQLiteDatabase,
        table: String,
        idColumn: String,
        idValue: String,
        cv: ContentValues,
    ) {
        val updated = db.update(table, cv, "$idColumn = ?", arrayOf(idValue))
        if (updated == 0) {
            db.insertOrThrow(table, null, cv)
        }
    }

    private fun tableExists(db: SQLiteDatabase, table: String): Boolean =
        db.rawQuery(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            arrayOf(table),
        ).use { it.moveToFirst() }

    private fun deleteIn(db: SQLiteDatabase, table: String, column: String, ids: Set<String>) {
        if (ids.isEmpty() || !tableExists(db, table)) return
        val ph = ids.joinToString(",") { "?" }
        db.execSQL("DELETE FROM $table WHERE $column IN ($ph)", ids.toTypedArray<Any>())
    }

    private fun nullifyColumnNotIn(db: SQLiteDatabase, table: String, column: String, protectedIds: Set<String>) {
        if (!tableExists(db, table)) return
        if (protectedIds.isEmpty()) {
            db.execSQL("UPDATE $table SET $column = NULL WHERE $column IS NOT NULL")
        } else {
            val ph = protectedIds.joinToString(",") { "?" }
            db.execSQL("UPDATE $table SET $column = NULL WHERE $column IS NOT NULL AND $column NOT IN ($ph)", protectedIds.toTypedArray<Any>())
        }
    }

    private fun queryAllRowsAsJson(db: SQLiteDatabase, sql: String): List<JsonObject> {
        val out = mutableListOf<JsonObject>()
        db.rawQuery(sql, null).use { c ->
            val colCount = c.columnCount
            val colNames = Array(colCount) { idx -> c.getColumnName(idx) }
            while (c.moveToNext()) {
                out += buildJsonObject {
                    for (i in 0 until colCount) {
                        when (c.getType(i)) {
                            Cursor.FIELD_TYPE_NULL -> put(colNames[i], JsonNull)
                            Cursor.FIELD_TYPE_INTEGER -> put(colNames[i], JsonPrimitive(c.getLong(i)))
                            Cursor.FIELD_TYPE_FLOAT -> put(colNames[i], JsonPrimitive(c.getDouble(i)))
                            Cursor.FIELD_TYPE_STRING -> put(colNames[i], JsonPrimitive(c.getString(i)))
                            else -> put(colNames[i], JsonNull)
                        }
                    }
                }
            }
        }
        return out
    }

    private fun JsonObject.str(key: String): String? {
        val elem = this[key] ?: return null
        if (elem is JsonNull) return null
        return runCatching { elem.jsonPrimitive.content }.getOrNull()
    }

    private fun JsonObject.intVal(key: String): Int? {
        val elem = this[key] ?: return null
        if (elem is JsonNull) return null
        return runCatching { elem.jsonPrimitive.intOrNull }.getOrNull()
    }

    private fun JsonObject.longVal(key: String): Long? {
        val elem = this[key] ?: return null
        if (elem is JsonNull) return null
        return runCatching { elem.jsonPrimitive.longOrNull }.getOrNull()
    }

    private fun deleteNotIn(
        db: SQLiteDatabase,
        table: String,
        column: String,
        protectedIds: Set<String>,
        allowNull: Boolean = false,
    ) {
        if (!tableExists(db, table)) return
        if (protectedIds.isEmpty()) {
            if (allowNull) {
                db.execSQL("DELETE FROM $table WHERE $column IS NOT NULL")
            } else {
                db.execSQL("DELETE FROM $table")
            }
        } else {
            val ph = protectedIds.joinToString(",") { "?" }
            val cond = if (allowNull) "$column IS NOT NULL AND $column NOT IN ($ph)" else "$column NOT IN ($ph)"
            db.execSQL("DELETE FROM $table WHERE $cond", protectedIds.toTypedArray<Any>())
        }
    }

    private fun deleteEntityTagsNotIn(db: SQLiteDatabase, entityType: String, protectedIds: Set<String>) {
        if (protectedIds.isEmpty()) {
            db.execSQL("DELETE FROM entity_tags WHERE entity_type = ?", arrayOf<Any>(entityType))
        } else {
            val ph = protectedIds.joinToString(",") { "?" }
            val args: Array<Any> = (listOf<Any>(entityType) + protectedIds).toTypedArray()
            db.execSQL("DELETE FROM entity_tags WHERE entity_type = ? AND entity_id NOT IN ($ph)", args)
        }
    }

    companion object {
        const val SYNC_MODE_LOCKED = "overwrite_snapshot"
        const val SNAPSHOT_SCHEMA_VERSION = "gildstep_overwrite_snapshot_v1"
        const val SNAPSHOT_FOLDER_NAME = "GildstepSync"
        const val SNAPSHOT_FILE_NAME = "gildstep-sync-snapshot.gsenc"

        private val VALID_CURRENCIES = setOf("CNY", "USD", "HKD", "EUR", "JPY", "GBP", "SGD", "KRW")
        private val VALID_MARKETS = setOf(
            "CN_A", "CN_ETF", "CN_OTC_FUND", "HK", "US", "JP", "KR", "CASH_FI", "GOLD_CN", "GOLD_INTL", "CRYPTO", "NON_STANDARD",
        )
        private val VALID_QUOTE_UNITS = setOf("share", "unit_nav", "gram", "oz", "coin", "fiat")
        private val VALID_ASSET_TYPES = setOf("stock", "etf", "fund", "index", "gold", "crypto", "cash", "bond", "other")
        private val VALID_ASSET_CLASSES = setOf(
            "equity_cn", "equity_hk", "equity_us", "equity_global", "etf", "mutual_fund",
            "cash", "fixed_income", "gold", "crypto", "bank_wealth", "real_estate", "liability", "other",
        )
        private val VALID_ACCOUNT_TYPES = setOf("bank", "broker", "fund_platform", "crypto_exchange", "credit_card", "cash_wallet", "other")
        private val VALID_EVENT_TYPES = setOf(
            "BUY", "SELL", "DIVIDEND", "INTEREST", "DIVIDEND_TAX_ADJUSTMENT", "DRIP", "FEE", "SPLIT",
            "TRANSFER_INTERNAL", "TRANSFER_EXTERNAL", "OPENING_POSITION", "LEGACY_MATCHED",
            "DEPOSIT", "WITHDRAW", "CONTRIBUTION", "REDEMPTION", "VALUATION",
            "FUND_SUBSCRIBE_PENDING", "FUND_SUBSCRIBE_CONFIRM", "REPAYMENT", "CALIBRATION",
            "REVERSAL", "HOLDINGS_SNAPSHOT", "CORPORATE_ACTION", "ADJUSTMENT",
        )
        private val VALID_EVENT_SOURCES = setOf("manual", "csv", "ocr", "nl", "repayment", "sync", "system")
        private val VALID_CASH_ENTRY_ROLES = setOf(
            "trade_settlement", "dividend", "fee_tax", "deposit_withdraw",
            "contribution_redemption", "repayment", "internal_transfer", "reconcile_adj", "reversal",
        )
        private val VALID_CALIBRATION_KINDS = setOf("CONTRIBUTION", "REDEMPTION", "VALUATION", "CALIBRATION")

        /**
         * Canonical predicate determining whether an account belongs to the isolated
         * Broker API partition (Charles Schwab / Interactive Brokers API).
         */
        fun isBrokerApiAccount(
            account: AccountRecord,
            brokerLinkedAccountIds: Set<String> = emptySet(),
        ): Boolean = isBrokerApiAccountRaw(
            accountId = account.id,
            institution = account.institution,
            notes = account.notes,
            brokerLinkedAccountIds = brokerLinkedAccountIds,
        )

        fun isBrokerApiAccountRaw(
            accountId: String,
            institution: String?,
            notes: String?,
            brokerLinkedAccountIds: Set<String> = emptySet(),
        ): Boolean {
            if (accountId in brokerLinkedAccountIds) return true
            val instLower = institution.orEmpty().trim().lowercase()
            val lines = notes.orEmpty().lineSequence().map { it.trim() }
            for (line in lines) {
                val lower = line.lowercase()
                if (lower.startsWith("externalaccountref:schwab:") ||
                    lower.startsWith("externalaccountref:ibkr:") ||
                    lower.startsWith("externalaccountref:ibkr_flex:") ||
                    lower.startsWith("externalaccountref:ibkr_gateway:") ||
                    lower.startsWith("externalaccountref:firstrade:")
                ) {
                    return true
                }
                if (lower.startsWith("externalaccountref:") &&
                    (instLower.contains("schwab") || instLower.contains("interactive brokers") || instLower.contains("ibkr") || instLower.contains("firstrade"))
                ) {
                    return true
                }
            }
            return false
        }

        internal fun partitionBrokerApiAccounts(db: SQLiteDatabase): Pair<Set<String>, Map<String, String>> {
            val eventBrokerAccounts = mutableSetOf<String>()
            val query = """
                SELECT DISTINCT pe.account_id
                FROM position_entries pe
                INNER JOIN ledger_events le ON le.id = pe.event_id
                WHERE LOWER(COALESCE(le.institution_code, '')) IN ('schwab', 'ibkr', 'ibkr_flex', 'ibkr_gateway', 'firstrade')
                  AND le.broker_order_id IS NOT NULL
                  AND LOWER(COALESCE(le.source, '')) != 'csv'
                UNION
                SELECT DISTINCT ce.account_id
                FROM cash_entries ce
                INNER JOIN ledger_events le ON le.id = ce.event_id
                WHERE LOWER(COALESCE(le.institution_code, '')) IN ('schwab', 'ibkr', 'ibkr_flex', 'ibkr_gateway', 'firstrade')
                  AND le.broker_order_id IS NOT NULL
                  AND LOWER(COALESCE(le.source, '')) != 'csv'
            """.trimIndent()
            runCatching {
                db.rawQuery(query, null).use { c ->
                    while (c.moveToNext()) eventBrokerAccounts += c.getString(0)
                }
            }

            val brokerIds = mutableSetOf<String>()
            val namesById = mutableMapOf<String, String>()
            db.rawQuery("SELECT id, name, institution, notes FROM accounts", null).use { c ->
                while (c.moveToNext()) {
                    val id = c.getString(0)
                    val name = c.getString(1)
                    val inst = if (c.isNull(2)) null else c.getString(2)
                    val notes = if (c.isNull(3)) null else c.getString(3)
                    if (isBrokerApiAccountRaw(id, inst, notes, eventBrokerAccounts)) {
                        brokerIds += id
                        namesById[id] = name
                    }
                }
            }
            return brokerIds to namesById
        }

        internal fun collectBrokerAssetIds(db: SQLiteDatabase, brokerAccountIds: Set<String>): Set<String> {
            if (brokerAccountIds.isEmpty()) return emptySet()
            val out = mutableSetOf<String>()
            val ph = brokerAccountIds.joinToString(",") { "?" }
            db.rawQuery("SELECT id FROM assets WHERE account_id IN ($ph)", brokerAccountIds.toTypedArray()).use { c ->
                while (c.moveToNext()) out += c.getString(0)
            }
            return out
        }

        internal fun collectBrokerEventIds(
            db: SQLiteDatabase,
            brokerAccountIds: Set<String>,
            brokerAssetIds: Set<String> = collectBrokerAssetIds(db, brokerAccountIds),
        ): Set<String> {
            val out = mutableSetOf<String>()
            db.rawQuery(
                """
                SELECT id FROM ledger_events
                WHERE LOWER(COALESCE(institution_code, '')) IN ('schwab', 'ibkr', 'ibkr_flex', 'ibkr_gateway', 'firstrade')
                  AND broker_order_id IS NOT NULL
                  AND LOWER(COALESCE(source, '')) != 'csv'
                """.trimIndent(),
                null,
            ).use { c ->
                while (c.moveToNext()) out += c.getString(0)
            }
            if (brokerAccountIds.isNotEmpty()) {
                val ph = brokerAccountIds.joinToString(",") { "?" }
                val args = brokerAccountIds.toTypedArray()
                db.rawQuery("SELECT DISTINCT event_id FROM position_entries WHERE account_id IN ($ph)", args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
                db.rawQuery("SELECT DISTINCT event_id FROM cash_entries WHERE account_id IN ($ph)", args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
                db.rawQuery("SELECT DISTINCT event_id FROM cash_checkpoints WHERE account_id IN ($ph)", args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
                db.rawQuery("SELECT DISTINCT event_id FROM holdings_snapshots WHERE event_id IS NOT NULL AND account_id IN ($ph)", args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
            }
            if (brokerAssetIds.isNotEmpty()) {
                val ph = brokerAssetIds.joinToString(",") { "?" }
                val args = brokerAssetIds.toTypedArray()
                db.rawQuery("SELECT DISTINCT event_id FROM calibration_entries WHERE asset_id IN ($ph)", args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
                db.rawQuery("SELECT DISTINCT event_id FROM holdings_snapshots WHERE event_id IS NOT NULL AND asset_id IN ($ph)", args).use { c ->
                    while (c.moveToNext()) out += c.getString(0)
                }
            }
            // Transitive closure over reverses_event_id / related_event_id so protected broker events
            // NEVER lose a referenced reversal/related event under PRAGMA foreign_keys = ON.
            if (out.isNotEmpty()) {
                val links = mutableListOf<Triple<String, String?, String?>>()
                db.rawQuery("SELECT id, reverses_event_id, related_event_id FROM ledger_events WHERE reverses_event_id IS NOT NULL OR related_event_id IS NOT NULL", null).use { c ->
                    while (c.moveToNext()) {
                        links += Triple(
                            c.getString(0),
                            if (c.isNull(1)) null else c.getString(1),
                            if (c.isNull(2)) null else c.getString(2),
                        )
                    }
                }
                var changed = true
                while (changed) {
                    changed = false
                    for ((id, rev, rel) in links) {
                        if (id in out) {
                            if (rev != null && out.add(rev)) changed = true
                            if (rel != null && out.add(rel)) changed = true
                        } else if ((rev != null && rev in out) || (rel != null && rel in out)) {
                            if (out.add(id)) changed = true
                        }
                    }
                }
            }
            return out
        }

        /**
         * Reads `gildstep-sync-snapshot.gsenc` from an Android SAF tree URI (`ACTION_OPEN_DOCUMENT_TREE`),
         * checking both `<tree>/gildstep-sync-snapshot.gsenc` and `<tree>/GildstepSync/gildstep-sync-snapshot.gsenc`.
         */
        fun readSnapshotFromSafTree(context: Context, treeUri: Uri): ByteArray? {
            val root = DocumentFile.fromTreeUri(context, treeUri) ?: return null
            val direct = root.findFile(SNAPSHOT_FILE_NAME)
            val target = when {
                direct != null && direct.isFile -> direct
                else -> root.findFile(SNAPSHOT_FOLDER_NAME)?.findFile(SNAPSHOT_FILE_NAME)?.takeIf { it.isFile }
            } ?: return null
            return context.contentResolver.openInputStream(target.uri)?.use { it.readBytes() }
        }

        /**
         * Writes `gildstep-sync-snapshot.gsenc` into an Android SAF tree URI (`ACTION_OPEN_DOCUMENT_TREE`).
         * If the picked folder is already named `GildstepSync`, writes directly inside it; otherwise
         * creates/uses a `GildstepSync` child folder so Desktop & Android match identically!
         */
        fun writeSnapshotToSafTree(context: Context, treeUri: Uri, encryptedBytes: ByteArray) {
            val root = DocumentFile.fromTreeUri(context, treeUri)
                ?: error("SAF_TREE_UNAVAILABLE")
            val targetDir = if (root.name.equals(SNAPSHOT_FOLDER_NAME, ignoreCase = true)) {
                root
            } else {
                root.findFile(SNAPSHOT_FOLDER_NAME)?.takeIf { it.isDirectory }
                    ?: root.createDirectory(SNAPSHOT_FOLDER_NAME)
                    ?: root
            }
            val existing = targetDir.findFile(SNAPSHOT_FILE_NAME)
            val targetDoc = existing ?: targetDir.createFile("application/octet-stream", SNAPSHOT_FILE_NAME)
                ?: error("SAF_CREATE_SNAPSHOT_FAILED")
            context.contentResolver.openOutputStream(targetDoc.uri, "wt")?.use { out ->
                out.write(encryptedBytes)
                out.flush()
            } ?: error("SAF_WRITE_SNAPSHOT_FAILED")
        }

        /** Reads `gildstep-sync-snapshot.gsenc` from a direct SAF single-document URI (`ACTION_OPEN_DOCUMENT`). */
        fun readSnapshotFromSafDocument(context: Context, docUri: Uri): ByteArray? =
            context.contentResolver.openInputStream(docUri)?.use { it.readBytes() }

        /** Writes `gildstep-sync-snapshot.gsenc` to a direct SAF single-document URI (`ACTION_OPEN_DOCUMENT`/`ACTION_CREATE_DOCUMENT`). */
        fun writeSnapshotToSafDocument(context: Context, docUri: Uri, encryptedBytes: ByteArray) {
            context.contentResolver.openOutputStream(docUri, "wt")?.use { out ->
                out.write(encryptedBytes)
                out.flush()
            } ?: error("SAF_DOCUMENT_WRITE_FAILED")
        }

        /** Atomic local file write (`<dir>/gildstep-sync-snapshot.gsenc`) for local folder sync & tests. */
        fun writeSnapshotToLocalFile(file: File, encryptedBytes: ByteArray) {
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "${file.name}.tmp")
            FileOutputStream(tmp).use { fos ->
                fos.write(encryptedBytes)
                fos.flush()
                fos.fd.sync()
            }
            try {
                Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: Exception) {
                Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        }
    }
}
