package io.github.suirinx.gildstep.data.database

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import io.github.suirinx.gildstep.model.GildstepConstants
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Custom Fail-Closed [DatabaseErrorHandler] that NEVER deletes a corrupted database file.
 * Unlike Android's `DefaultDatabaseErrorHandler`, it preserves the original DB plus `-wal`/`-shm`
 * byte-for-byte and records the corruption event so the app forces Read-Only Recovery.
 */
class FailClosedDatabaseErrorHandler(
    private val onCorruptionDetected: ((String) -> Unit)? = null,
) : DatabaseErrorHandler {

    private val corruptedFlag = AtomicBoolean(false)
    private val corruptedPathRef = AtomicReference<String?>(null)

    val corruptionDetected: Boolean
        get() = corruptedFlag.get()

    val corruptedPath: String?
        get() = corruptedPathRef.get()

    override fun onCorruption(dbObj: SQLiteDatabase) {
        val path = try {
            dbObj.path
        } catch (_: Exception) {
            GildstepConstants.LEDGER_DB_NAME
        }
        corruptedFlag.set(true)
        corruptedPathRef.set(path)
        // CRITICAL: Deliberately do NOT call SQLiteDatabase.deleteDatabase(...)!
        // Close handle best-effort without touching on-disk DB / -wal / -shm files.
        try {
            if (dbObj.isOpen) {
                dbObj.close()
            }
        } catch (_: Exception) {
            // Ignore close failure on corrupted handle
        }
        onCorruptionDetected?.invoke(path)
    }

    fun resetFlagForVerifiedRestore() {
        corruptedFlag.set(false)
        corruptedPathRef.set(null)
    }
}

/**
 * Native SQLite WAL helper for the canonical `gildstep_ledger.db` (`schemaVersion = 1`).
 *
 * Enforces Room-equivalent guardrails with zero KSP conflicts:
 * - WAL journal mode + `PRAGMA foreign_keys = ON` + `PRAGMA synchronous = FULL`
 * - Custom [FailClosedDatabaseErrorHandler] (never deletes corrupted DB files)
 * - Strictly forbids destructive migrations or silent downgrades
 */
class GildstepLedgerDbHelper(
    context: Context,
    dbName: String = GildstepConstants.LEDGER_DB_NAME,
    val errorHandler: FailClosedDatabaseErrorHandler = FailClosedDatabaseErrorHandler(),
) : SQLiteOpenHelper(
    context.applicationContext,
    dbName,
    null,
    GildstepConstants.SCHEMA_VERSION,
    errorHandler,
) {

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
        db.setForeignKeyConstraintsEnabled(true)
        db.rawQuery("PRAGMA synchronous = FULL", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA busy_timeout = 5000", null).use { it.moveToFirst() }
    }

    override fun onCreate(db: SQLiteDatabase) {
        SchemaV1Loader.executeStatements(db, SchemaV1Loader.mainLedgerStatements)
        val now = Instant.now().toString()
        val metaEntries = listOf(
            "app_id" to "\"${GildstepConstants.APP_ID}\"",
            "schema_version" to GildstepConstants.SCHEMA_VERSION.toString(),
            "sync_protocol_version" to GildstepConstants.SYNC_PROTOCOL_VERSION.toString(),
            "rules_version" to GildstepConstants.RULES_VERSION.toString(),
        )
        for ((k, v) in metaEntries) {
            db.execSQL(
                "INSERT OR IGNORE INTO app_meta(key, value_json, updated_at) VALUES (?, ?, ?)",
                arrayOf(k, v, now),
            )
        }
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Destructive migration is strictly forbidden. Future schema versions must run
        // explicit transactional migrations after a pre-schema-upgrade local backup.
        if (oldVersion != newVersion) {
            throw IllegalStateException(
                "Unsupported schema upgrade from v$oldVersion to v$newVersion without verified migration",
            )
        }
    }

    override fun onDowngrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        throw IllegalStateException(
            "Destructive schema downgrade from v$oldVersion to v$newVersion is strictly forbidden",
        )
    }

    fun runWalCheckpointFull() {
        writableDatabase.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
    }
}
