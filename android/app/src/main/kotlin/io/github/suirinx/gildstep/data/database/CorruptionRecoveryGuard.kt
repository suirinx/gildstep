package io.github.suirinx.gildstep.data.database

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class VaultReadOnlyRecoveryException(
    val detectedFiles: List<String>,
    override val message: String,
) : IllegalStateException(message)

sealed interface VaultBootState {
    /** Truly clean installation with ZERO ledger/WAL/SHM/recovery traces on disk. */
    data object CleanNeedsOnboarding : VaultBootState

    /** Healthy existing database verified via isolated copy integrity + FK checks. */
    data class HealthyExisting(
        val onboardingCompleted: Boolean,
        val accountCount: Int,
        val eventCount: Int,
    ) : VaultBootState

    /**
     * Fail-Closed Read-Only Recovery state:
     * - Original DB, `-wal`, `-shm`, and any unrecognized ledger traces are preserved untouched.
     * - First-run onboarding is strictly FORBIDDEN.
     * - All writes, sync uploads, and remote pruning are halted.
     */
    data class CorruptedReadOnly(
        val detectedFiles: List<String>,
        val reasonCode: String,
        val detailMessage: String,
    ) : VaultBootState
}

data class LocalBackupReceipt(
    val trigger: AutoBackupTrigger,
    val file: File,
    val sha256Hex: String,
    val byteLength: Long,
    val encrypted: Boolean,
    val createdAtUtc: String,
)

/**
 * Fail-Closed startup detector, isolated-copy integrity verifier, Read-Only Recovery guard,
 * and 4-trigger local automatic backup manager.
 */
class CorruptionRecoveryGuard(
    private val context: Context,
    private val dbName: String = GildstepConstants.LEDGER_DB_NAME,
    private val cacheDbName: String = GildstepConstants.MARKET_CACHE_DB_NAME,
    private val databaseDirOverride: File? = null,
    private val appFilesDirOverride: File? = null,
    private val cacheDirOverride: File? = null,
) {
    private val dbDir: File
        get() = databaseDirOverride ?: context.getDatabasePath(dbName).parentFile!!

    private val mainDbFile: File
        get() = File(dbDir, dbName)

    private val walFile: File
        get() = File(dbDir, "$dbName-wal")

    private val shmFile: File
        get() = File(dbDir, "$dbName-shm")

    private val journalFile: File
        get() = File(dbDir, "$dbName-journal")

    private val appFilesDir: File
        get() = appFilesDirOverride ?: context.filesDir

    private val cacheDir: File
        get() = cacheDirOverride ?: context.cacheDir

    val autoBackupDir: File
        get() = File(appFilesDir, "backups/auto")

    val quarantineBackupDir: File
        get() = File(appFilesDir, "backups/quarantine")

    /** Shared DB-swap lock serializing backups and verified restores against concurrent file replacement. */
    val dbSwapMutex: Mutex = Mutex()

    private val _bootState = MutableStateFlow<VaultBootState?>(null)
    val bootState: StateFlow<VaultBootState?> = _bootState.asStateFlow()

    val isWriteBlocked: Boolean
        get() = _bootState.value is VaultBootState.CorruptedReadOnly

    /**
     * Inspects the ledger directory BEFORE any SQLiteOpenHelper opens the main database.
     *
     * Rules (Spec §4.2 & Review Focus #1):
     * 1. If ANY orphan `-wal`, `-shm`, `-journal`, recovery log, or unrecognized ledger file exists
     *    without a valid main DB -> IMMEDIATELY enter [VaultBootState.CorruptedReadOnly] and FORBID onboarding.
     * 2. If `gildstep_ledger.db` exists -> copy DB + `-wal` + `-shm` into an isolated temp directory,
     *    run `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, and core schema probe ONLY on the copy,
     *    leaving original on-disk files 100% untouched.
     * 3. Only when ZERO ledger traces exist may the app return [VaultBootState.CleanNeedsOnboarding].
     */
    suspend fun inspectAtStartup(): VaultBootState = withContext(Dispatchers.IO) {
        val state = inspectAtStartupBlocking()
        _bootState.value = state
        state
    }

    fun inspectAtStartupBlocking(): VaultBootState {
        val traces = detectLedgerFileTraces()
        if (traces.isEmpty()) {
            return VaultBootState.CleanNeedsOnboarding.also { _bootState.value = it }
        }

        val hasMainDb = mainDbFile.isFile
        val unrecognizedOrOrphan = traces.filter { file ->
            file.name != dbName &&
                file.name != "$dbName-wal" &&
                file.name != "$dbName-shm" &&
                file.name != "$dbName-journal"
        }

        // Case 1: Orphan -wal / -shm / -journal / recovery log / unrecognized ledger file without main DB
        if (!hasMainDb) {
            return VaultBootState.CorruptedReadOnly(
                detectedFiles = traces.map { it.name }.sorted(),
                reasonCode = "ORPHAN_LEDGER_FILES",
                detailMessage = "Detected residual ledger files (${traces.joinToString { it.name }}) without main database. " +
                    "First-run onboarding is blocked and original files have been preserved untouched.",
            ).also { _bootState.value = it }
        }

        // Case 2: Unrecognized/incomplete recovery artifact alongside main DB -> fail-closed!
        if (unrecognizedOrOrphan.isNotEmpty()) {
            return VaultBootState.CorruptedReadOnly(
                detectedFiles = traces.map { it.name }.sorted(),
                reasonCode = "UNRECOGNIZED_LEDGER_ARTIFACTS",
                detailMessage = "Detected unrecognized or interrupted recovery files (${unrecognizedOrOrphan.joinToString { it.name }}). " +
                    "Entered read-only recovery mode with all original files preserved.",
            ).also { _bootState.value = it }
        }

        // Case 3: Validate SQLite magic header on raw bytes before copying
        if (!hasValidSqliteHeader(mainDbFile)) {
            return VaultBootState.CorruptedReadOnly(
                detectedFiles = traces.map { it.name }.sorted(),
                reasonCode = "INVALID_SQLITE_HEADER",
                detailMessage = "Main ledger file header is corrupted or truncated. Original files preserved untouched.",
            ).also { _bootState.value = it }
        }

        // Case 4: Copy DB + companion -wal/-shm/-journal to isolated staging directory & probe copy ONLY
        if (!cacheDir.exists()) cacheDir.mkdirs()
        val probeDir = File(cacheDir, "p-${UUID.randomUUID().toString().take(8)}")
        try {
            if (!probeDir.mkdirs()) {
                return VaultBootState.CorruptedReadOnly(
                    detectedFiles = traces.map { it.name }.sorted(),
                    reasonCode = "PROBE_DIR_UNAVAILABLE",
                    detailMessage = "Unable to allocate isolated integrity verification workspace.",
                ).also { _bootState.value = it }
            }
            val copiedMain = copyFileExact(mainDbFile, File(probeDir, dbName))
            if (walFile.isFile) copyFileExact(walFile, File(probeDir, walFile.name))
            if (shmFile.isFile) copyFileExact(shmFile, File(probeDir, shmFile.name))
            if (journalFile.isFile) copyFileExact(journalFile, File(probeDir, journalFile.name))

            val result = verifyIsolatedDatabaseFile(copiedMain, traces.map { it.name }.sorted())
            _bootState.value = result
            return result
        } catch (e: Exception) {
            return VaultBootState.CorruptedReadOnly(
                detectedFiles = traces.map { it.name }.sorted(),
                reasonCode = "INTEGRITY_PROBE_EXCEPTION",
                detailMessage = "Isolated integrity verification failed: ${e.message ?: e::class.simpleName}",
            ).also { _bootState.value = it }
        } finally {
            probeDir.deleteRecursively()
        }
    }

    /**
     * Marks corruption detected at runtime (e.g., from [FailClosedDatabaseErrorHandler]).
     * Immediately halts all writes and sync while preserving every file on disk.
     */
    fun markRuntimeCorruption(reasonCode: String, detail: String) {
        val traces = detectLedgerFileTraces().map { it.name }.ifEmpty { listOf(dbName) }
        _bootState.value = VaultBootState.CorruptedReadOnly(
            detectedFiles = traces.sorted(),
            reasonCode = reasonCode,
            detailMessage = detail,
        )
    }

    fun ensureWritable() {
        val current = _bootState.value
        if (current is VaultBootState.CorruptedReadOnly) {
            throw VaultReadOnlyRecoveryException(
                detectedFiles = current.detectedFiles,
                message = "Write blocked: vault is in Read-Only Recovery mode (${current.reasonCode})",
            )
        }
    }

    /**
     * Exports a read-only diagnostic copy of the raw DB + `-wal`/`-shm` files without mutating originals.
     */
    suspend fun exportDiagnosticCopy(destinationDir: File): List<File> = withContext(Dispatchers.IO) {
        if (!destinationDir.exists()) destinationDir.mkdirs()
        val exported = mutableListOf<File>()
        for (trace in detectLedgerFileTraces()) {
            if (trace.isFile) {
                exported += copyFileExact(trace, File(destinationDir, trace.name))
            }
        }
        exported
    }

    /**
     * Verifies a staged SQLite database file in isolation (`SQLite format 3\0` + `PRAGMA integrity_check`
     * + `PRAGMA foreign_key_check`), invokes [beforeReplace] (closing live DB handles cleanly) under
     * [dbSwapMutex], archives existing files into quarantine, and atomically swaps it in.
     */
    suspend fun restoreFromVerifiedStagingFile(
        stagedDbFile: File,
        beforeReplace: (() -> Unit)? = null,
    ): VaultBootState = withContext(Dispatchers.IO) {
        dbSwapMutex.withLock {
            require(stagedDbFile.isFile) { "Staged restore file does not exist" }
            require(hasValidSqliteHeader(stagedDbFile)) { "Staged restore file is not a valid SQLite 3 database" }

            val verification = verifyIsolatedDatabaseFile(stagedDbFile, listOf(stagedDbFile.name))
            if (verification is VaultBootState.CorruptedReadOnly) {
                throw IllegalArgumentException("Staged backup failed verification: ${verification.detailMessage}")
            }

            // Close open DB handles cleanly BEFORE replacing files on disk (P1-9).
            beforeReplace?.invoke()

            // Preserve any previous corrupted files in quarantine before swapping
            val existingTraces = detectLedgerFileTraces()
            if (existingTraces.isNotEmpty()) {
                val stamp = BACKUP_TS_FMT.format(Instant.now())
                val qDir = File(quarantineBackupDir, "pre-restore-$stamp")
                qDir.mkdirs()
                for (f in existingTraces) {
                    if (f.isFile) {
                        copyFileExact(f, File(qDir, f.name))
                    }
                }
                for (f in existingTraces) {
                    if (f.isFile) f.delete()
                }
            }

            if (!dbDir.exists()) dbDir.mkdirs()
            val tmpTarget = File(dbDir, "$dbName.restore.tmp")
            copyFileExact(stagedDbFile, tmpTarget)
            atomicMove(tmpTarget, mainDbFile)

            inspectAtStartupBlocking()
        }
    }

    /**
     * P0-18 + P2-7: Authenticates, decrypts, and streams a passphrase-protected portable `.gsbackup`
     * archive directly into an isolated temp SQLite file (avoiding redundant full-file copies in heap),
     * verifies `SQLite format 3\0` + `PRAGMA integrity_check` + `PRAGMA foreign_key_check`,
     * quarantines existing files, and atomically restores it.
     */
    suspend fun restoreFromGsbackupBytes(
        archiveBytes: ByteArray,
        passphrase: String,
        beforeReplace: (() -> Unit)? = null,
    ): VaultBootState = withContext(Dispatchers.IO) {
        require(passphrase.isNotEmpty()) { "Passphrase is required to decrypt a .gsbackup archive." }
        if (!cacheDir.exists()) cacheDir.mkdirs()
        val stagedFile = File(cacheDir, "gsb-restore-${UUID.randomUUID().toString().take(8)}.db")
        try {
            SyncCrypto.decodeGsbackupToFile(archiveBytes, stagedFile, passphrase)
            restoreFromVerifiedStagingFile(stagedFile, beforeReplace = beforeReplace)
        } finally {
            stagedFile.delete()
        }
    }

    /**
     * P2-7: File-backed streaming `.gsbackup` restore avoiding even the initial in-memory archive copy.
     */
    suspend fun restoreFromGsbackupFile(
        archiveFile: File,
        passphrase: String,
        beforeReplace: (() -> Unit)? = null,
    ): VaultBootState = withContext(Dispatchers.IO) {
        require(passphrase.isNotEmpty()) { "Passphrase is required to decrypt a .gsbackup archive." }
        if (!cacheDir.exists()) cacheDir.mkdirs()
        val stagedFile = File(cacheDir, "gsb-restore-${UUID.randomUUID().toString().take(8)}.db")
        try {
            SyncCrypto.decodeGsbackupFileToFile(archiveFile, stagedFile, passphrase)
            restoreFromVerifiedStagingFile(stagedFile, beforeReplace = beforeReplace)
        } finally {
            stagedFile.delete()
        }
    }

    /**
     * P0-18 + P2-7: Streams a portable passphrase-encrypted `.gsbackup` archive (`scrypt + HKDF + AES-256-GCM`)
     * directly from the verified SQLite staging snapshot to disk without materializing uncompressed +
     * compressed + encrypted byte arrays simultaneously in heap.
     */
    suspend fun createPassphraseEncryptedGsbackup(
        dbHelper: GildstepLedgerDbHelper,
        passphrase: String,
        trigger: AutoBackupTrigger = AutoBackupTrigger.DAILY,
        maxRetainedBackups: Int = 12,
    ): LocalBackupReceipt = createAutomaticLocalBackupInternal(
        dbHelper = dbHelper,
        trigger = trigger,
        encrypted = true,
        maxRetainedBackups = maxRetainedBackups,
    ) { stageFile, tmpFinal ->
        val res = SyncCrypto.encodeGsbackupFile(
            sourceFile = stageFile,
            destFile = tmpFinal,
            passphrase = passphrase,
            compression = "gzip",
        )
        res.sha256 to res.byteLength
    }

    /**
     * Explicitly archives corrupted files into quarantine and resets the active DB slot ONLY after
     * double user confirmation in [RecoveryScreen]. Originals are moved to quarantine (not silently wiped).
     */
    suspend fun archiveCorruptedAndStartFresh(): VaultBootState = withContext(Dispatchers.IO) {
        val traces = detectLedgerFileTraces()
        if (traces.isNotEmpty()) {
            val stamp = BACKUP_TS_FMT.format(Instant.now())
            val qDir = File(quarantineBackupDir, "archived-$stamp")
            qDir.mkdirs()
            for (f in traces) {
                if (f.isFile) {
                    copyFileExact(f, File(qDir, f.name))
                    f.delete()
                }
            }
        }
        VaultBootState.CleanNeedsOnboarding.also { _bootState.value = it }
    }

    /**
     * Executes one of the 4 mandatory automatic local backup triggers:
     * 1. [AutoBackupTrigger.DAILY]
     * 2. [AutoBackupTrigger.PRE_SCHEMA_UPGRADE]
     * 3. [AutoBackupTrigger.PRE_BATCH_IMPORT]
     * 4. [AutoBackupTrigger.PRE_BULK_RECALC]
     *
     * When [encryptTransform] is null (no Recovery Passphrase configured yet), writes a verified
     * standalone SQLite snapshot inside app-private `backups/auto/`.
     * When [encryptTransform] is provided (Recovery Passphrase configured), encrypts the verified
     * snapshot into `.gsbackup`.
     */
    suspend fun createAutomaticLocalBackup(
        dbHelper: GildstepLedgerDbHelper,
        trigger: AutoBackupTrigger,
        encryptTransform: ((ByteArray) -> ByteArray)? = null,
        maxRetainedBackups: Int = 12,
    ): LocalBackupReceipt = createAutomaticLocalBackupInternal(
        dbHelper = dbHelper,
        trigger = trigger,
        encrypted = encryptTransform != null,
        maxRetainedBackups = maxRetainedBackups,
    ) { stageFile, tmpFinal ->
        if (encryptTransform != null) {
            val raw = stageFile.readBytes()
            val encryptedBytes = try {
                encryptTransform(raw)
            } finally {
                raw.fill(0)
            }
            try {
                FileOutputStream(tmpFinal).use { fos ->
                    fos.write(encryptedBytes)
                    fos.flush()
                    fos.fd.sync()
                }
                sha256Hex(encryptedBytes) to encryptedBytes.size.toLong()
            } finally {
                encryptedBytes.fill(0)
            }
        } else {
            copyFileWithSha256(stageFile, tmpFinal)
        }
    }

    private suspend fun createAutomaticLocalBackupInternal(
        dbHelper: GildstepLedgerDbHelper,
        trigger: AutoBackupTrigger,
        encrypted: Boolean,
        maxRetainedBackups: Int,
        writeAndHash: (stageFile: File, tmpFinal: File) -> Pair<String, Long>,
    ): LocalBackupReceipt = withContext(Dispatchers.IO) {
        dbSwapMutex.withLock {
            ensureWritable()
            if (!autoBackupDir.exists()) autoBackupDir.mkdirs()

            val now = Instant.now()
            val stamp = BACKUP_TS_FMT.format(now)
            if (!cacheDir.exists()) cacheDir.mkdirs()
            val stageFile = File(cacheDir, "b-${UUID.randomUUID().toString().take(8)}.db")
            val ext = if (encrypted) "gsbackup" else "sqlite.bak"
            val finalFile = File(autoBackupDir, "gildstep-${trigger.code}-$stamp.$ext")
            val tmpFinal = File(autoBackupDir, "${finalFile.name}.tmp")
            try {
                // P1-13: Prefer SQLite `VACUUM INTO` for a transactionally consistent standalone snapshot
                // including all committed WAL frames even under concurrent reads; fall back cleanly on
                // SQLite < 3.27 to verified `PRAGMA wal_checkpoint(TRUNCATE)` + WAL-safe isolated copy!
                val vacuumConsistent = runCatching {
                    if (stageFile.exists()) stageFile.delete()
                    val escapedPath = stageFile.absolutePath.replace("'", "''")
                    dbHelper.writableDatabase.execSQL("VACUUM INTO '$escapedPath'")
                    stageFile.isFile && stageFile.length() > 0L
                }.getOrDefault(false)

                if (!vacuumConsistent) {
                    if (stageFile.exists()) stageFile.delete()
                    var ckpt = dbHelper.runWalCheckpointFull()
                    var attempts = 1
                    while (!ckpt.isFullyCheckpointed && attempts < 3) {
                        Thread.sleep(25L)
                        ckpt = dbHelper.runWalCheckpointFull()
                        attempts += 1
                    }
                    if (ckpt.isFullyCheckpointed) {
                        copyFileExact(mainDbFile, stageFile)
                    } else {
                        // WAL still had active readers: copy main + companion -wal/-shm into isolated staging dir
                        // and checkpoint the isolated copy so zero committed WAL frames are ever lost!
                        val walStageDir = File(cacheDir, "wal-bak-${UUID.randomUUID().toString().take(8)}")
                        walStageDir.mkdirs()
                        try {
                            val copiedMain = copyFileExact(mainDbFile, File(walStageDir, dbName))
                            if (walFile.isFile) copyFileExact(walFile, File(walStageDir, walFile.name))
                            if (shmFile.isFile) copyFileExact(shmFile, File(walStageDir, shmFile.name))
                            val isolatedDb = SQLiteDatabase.openDatabase(
                                copiedMain.absolutePath,
                                null,
                                SQLiteDatabase.OPEN_READWRITE,
                            )
                            try {
                                isolatedDb.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
                            } finally {
                                isolatedDb.close()
                            }
                            copyFileExact(copiedMain, stageFile)
                        } finally {
                            walStageDir.deleteRecursively()
                        }
                    }
                }

                val check = verifyIsolatedDatabaseFile(stageFile, listOf(stageFile.name))
                if (check is VaultBootState.CorruptedReadOnly) {
                    throw IllegalStateException("Automatic backup snapshot failed integrity check: ${check.detailMessage}")
                }

                val (sha256, byteLength) = writeAndHash(stageFile, tmpFinal)
                atomicMove(tmpFinal, finalFile)
                pruneOldAutoBackups(maxRetainedBackups)

                LocalBackupReceipt(
                    trigger = trigger,
                    file = finalFile,
                    sha256Hex = sha256,
                    byteLength = byteLength,
                    encrypted = encrypted,
                    createdAtUtc = now.toString(),
                )
            } finally {
                tmpFinal.delete()
                stageFile.delete()
            }
        }
    }

    fun listAutomaticBackups(): List<File> {
        if (!autoBackupDir.isDirectory) return emptyList()
        return autoBackupDir.listFiles { f ->
            f.isFile && (f.name.endsWith(".gsbackup") || f.name.endsWith(".sqlite.bak"))
        }?.sortedByDescending { it.lastModified() } ?: emptyList()
    }

    internal fun detectLedgerFileTraces(): List<File> {
        val traces = mutableListOf<File>()
        if (dbDir.isDirectory) {
            val files = dbDir.listFiles() ?: emptyArray()
            val dbBase = dbName.removeSuffix(".db")
            for (file in files) {
                val name = file.name
                // Ignore strictly unrelated Android/SDK DBs and our rebuildable market cache
                if (name.startsWith(cacheDbName) ||
                    name.startsWith(GildstepConstants.MARKET_CACHE_DB_NAME) ||
                    name.startsWith("androidx.work.") ||
                    name.startsWith("google_app_measurement") ||
                    name.startsWith("com.google.android.datatransport")
                ) {
                    continue
                }
                val isLedgerTrace = name == dbName ||
                    name == "$dbName-wal" ||
                    name == "$dbName-shm" ||
                    name == "$dbName-journal" ||
                    name.startsWith("$dbName.") ||
                    name.startsWith("$dbName-") ||
                    (dbBase.isNotEmpty() && name.startsWith("${dbBase}_")) ||
                    (dbName == GildstepConstants.LEDGER_DB_NAME && name.startsWith("gildstep_ledger")) ||
                    name.endsWith(".gsop") ||
                    name.endsWith(".gsbackup") ||
                    name.endsWith(".gsbackup.staging") ||
                    name.endsWith(".sqlite.bak") ||
                    name.startsWith("recovery-")
                if (isLedgerTrace) {
                    traces += file
                }
            }
        }
        // Also check app files dir for interrupted recovery logs or staging markers
        val recoveryDir = File(appFilesDir, "recovery")
        if (recoveryDir.isDirectory) {
            recoveryDir.listFiles()?.filter { it.isFile }?.let { traces.addAll(it) }
        }
        return traces
    }

    private fun verifyIsolatedDatabaseFile(
        isolatedDbFile: File,
        reportedFiles: List<String>,
    ): VaultBootState {
        val probeHandler = FailClosedDatabaseErrorHandler()
        var db: SQLiteDatabase? = null
        return try {
            db = SQLiteDatabase.openDatabase(
                isolatedDbFile.absolutePath,
                null,
                SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
                probeHandler,
            )
            if (probeHandler.corruptionDetected) {
                return VaultBootState.CorruptedReadOnly(
                    detectedFiles = reportedFiles,
                    reasonCode = "SQLITE_CORRUPTION_CALLBACK",
                    detailMessage = "SQLite reported database corruption during isolated open.",
                )
            }

            // 1. PRAGMA integrity_check
            val integrityResults = mutableListOf<String>()
            db.rawQuery("PRAGMA integrity_check", null).use { c ->
                while (c.moveToNext()) {
                    integrityResults += c.getString(0) ?: ""
                }
            }
            if (integrityResults.size != 1 || !integrityResults[0].equals("ok", ignoreCase = true)) {
                return VaultBootState.CorruptedReadOnly(
                    detectedFiles = reportedFiles,
                    reasonCode = "INTEGRITY_CHECK_FAILED",
                    detailMessage = "Database integrity check failed: ${integrityResults.take(3).joinToString("; ")}",
                )
            }

            // 2. PRAGMA foreign_key_check
            var fkViolations = 0
            db.rawQuery("PRAGMA foreign_key_check", null).use { c ->
                while (c.moveToNext()) {
                    fkViolations += 1
                }
            }
            if (fkViolations > 0) {
                return VaultBootState.CorruptedReadOnly(
                    detectedFiles = reportedFiles,
                    reasonCode = "FOREIGN_KEY_CHECK_FAILED",
                    detailMessage = "Database foreign key integrity check found $fkViolations violation(s).",
                )
            }

            // 3. Verify core canonical tables exist
            val requiredTables = setOf("app_meta", "accounts", "ledger_operations", "ledger_events", "local_preferences")
            val presentTables = mutableSetOf<String>()
            db.rawQuery(
                "SELECT name FROM sqlite_master WHERE type='table'",
                null,
            ).use { c ->
                while (c.moveToNext()) {
                    presentTables += c.getString(0)
                }
            }
            val missing = requiredTables - presentTables
            if (missing.isNotEmpty()) {
                return VaultBootState.CorruptedReadOnly(
                    detectedFiles = reportedFiles,
                    reasonCode = "MISSING_SCHEMA_TABLES",
                    detailMessage = "Ledger database is missing required tables: ${missing.sorted().joinToString(", ")}",
                )
            }

            val accountCount = querySingleLong(db, "SELECT COUNT(*) FROM accounts").toInt()
            val eventCount = querySingleLong(db, "SELECT COUNT(*) FROM ledger_events").toInt()
            val onboardingFlag = db.rawQuery(
                "SELECT value_json FROM local_preferences WHERE key = 'onboarding_completed'",
                null,
            ).use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
            val onboardingCompleted = onboardingFlag == "true" || accountCount > 0 || eventCount > 0

            VaultBootState.HealthyExisting(
                onboardingCompleted = onboardingCompleted,
                accountCount = accountCount,
                eventCount = eventCount,
            )
        } catch (e: Exception) {
            VaultBootState.CorruptedReadOnly(
                detectedFiles = reportedFiles,
                reasonCode = "SQLITE_OPEN_OR_QUERY_FAILED",
                detailMessage = "Isolated ledger verification threw ${e::class.simpleName}: ${e.message}",
            )
        } finally {
            try {
                db?.close()
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    private fun querySingleLong(db: SQLiteDatabase, sql: String): Long =
        db.rawQuery(sql, null).use { c ->
            if (c.moveToFirst()) c.getLong(0) else 0L
        }

    private fun hasValidSqliteHeader(file: File): Boolean {
        if (!file.isFile || file.length() < SQLITE_HEADER_MAGIC.size) return false
        val header = ByteArray(SQLITE_HEADER_MAGIC.size)
        FileInputStream(file).use { fis ->
            val read = fis.read(header)
            if (read != SQLITE_HEADER_MAGIC.size) return false
        }
        return header.contentEquals(SQLITE_HEADER_MAGIC)
    }

    private fun pruneOldAutoBackups(maxRetained: Int) {
        val backups = listAutomaticBackups()
        if (backups.size > maxRetained) {
            backups.drop(maxRetained).forEach { it.delete() }
        }
    }

    private fun copyFileWithSha256(src: File, dst: File): Pair<String, Long> {
        dst.parentFile?.let { if (!it.exists()) it.mkdirs() }
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        var total = 0L
        FileInputStream(src).use { input ->
            FileOutputStream(dst).use { output ->
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                    digest.update(buf, 0, n)
                    total += n.toLong()
                }
                output.flush()
                output.fd.sync()
            }
        }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return hex to total
    }

    private fun copyFileExact(src: File, dst: File): File {
        dst.parentFile?.let { if (!it.exists()) it.mkdirs() }
        FileInputStream(src).use { input ->
            FileOutputStream(dst).use { output ->
                input.copyTo(output)
                output.flush()
                output.fd.sync()
            }
        }
        return dst
    }

    private fun atomicMove(src: File, dst: File) {
        try {
            Files.move(
                src.toPath(),
                dst.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
                StandardCopyOption.ATOMIC_MOVE,
            )
        } catch (_: Exception) {
            Files.move(
                src.toPath(),
                dst.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
            )
        }
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256")
            .digest(bytes)
            .joinToString("") { "%02x".format(it) }

    companion object {
        private val SQLITE_HEADER_MAGIC = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)
        private val BACKUP_TS_FMT = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(ZoneOffset.UTC)
    }
}
