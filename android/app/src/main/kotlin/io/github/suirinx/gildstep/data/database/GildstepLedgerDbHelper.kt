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

    override fun onOpen(db: SQLiteDatabase) {
        super.onOpen(db)
        if (!db.isReadOnly) {
            ensureDcaPlansSchemaCompatible(db)
            ensureBrokerAliases(db)
        }
    }

    // Keep the original v1 table and wire aliases. Only the local lookup key is event-typed.
    private fun ensureBrokerAliases(db: SQLiteDatabase) {
        db.beginTransaction()
        try {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS broker_id_aliases (
                    institution_code TEXT NOT NULL,
                    external_account_ref TEXT NOT NULL,
                    alias_key TEXT NOT NULL,
                    event_id TEXT NOT NULL,
                    PRIMARY KEY (institution_code, external_account_ref, alias_key)
                )
                """.trimIndent(),
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_broker_alias_owner ON broker_id_aliases(event_id)")
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS delete_broker_aliases AFTER DELETE ON ledger_events
                BEGIN
                    DELETE FROM broker_id_aliases WHERE event_id = OLD.id;
                END
                """.trimIndent(),
            )
            db.execSQL("DELETE FROM broker_id_aliases WHERE event_id NOT IN (SELECT id FROM ledger_events)")
            db.execSQL(
                """
                INSERT OR IGNORE INTO broker_id_aliases(institution_code, external_account_ref, alias_key, event_id)
                SELECT a.institution_code, a.external_account_ref, e.event_type || '|' || a.alias_key, a.event_id
                FROM broker_id_aliases a JOIN ledger_events e ON e.id = a.event_id
                WHERE instr(a.alias_key, '|') = 0 OR instr(a.alias_key, ':') BETWEEN 1 AND instr(a.alias_key, '|') - 1
                """.trimIndent(),
            )
            db.execSQL("DELETE FROM broker_id_aliases WHERE instr(alias_key, '|') = 0 OR instr(alias_key, ':') BETWEEN 1 AND instr(alias_key, '|') - 1")
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /**
     * Non-destructive idempotent upgrade for v1 ledgers created before `dca_plans` gained
     * `daily_trading_day`, `auto_post_on_nav`, and `last_settled_nav_date` (P0-08).
     */
    private fun ensureDcaPlansSchemaCompatible(db: SQLiteDatabase) {
        val ddl = db.rawQuery(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'dca_plans'",
            null,
        ).use { c -> if (c.moveToFirst()) c.getString(0).orEmpty() else "" }
        if (ddl.isBlank()) return
        val hasDailyTradingDay = ddl.contains("daily_trading_day", ignoreCase = true)
        val hasAutoPost = ddl.contains("auto_post_on_nav", ignoreCase = true)
        val hasLastSettled = ddl.contains("last_settled_nav_date", ignoreCase = true)
        if (hasDailyTradingDay && hasAutoPost && hasLastSettled) return

        db.beginTransaction()
        try {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS dca_plans__v1_migrated (
                  id TEXT PRIMARY KEY,
                  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
                  currency TEXT NOT NULL CHECK (currency IN (
                    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
                  )),
                  frequency TEXT NOT NULL CHECK (frequency IN ('daily_trading_day', 'weekly', 'biweekly', 'monthly')),
                  day_of_period INTEGER NOT NULL CHECK (day_of_period BETWEEN 1 AND 31),
                  next_run_date TEXT NOT NULL,
                  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
                  auto_post_on_nav INTEGER NOT NULL DEFAULT 0 CHECK (auto_post_on_nav IN (0, 1)),
                  last_settled_nav_date TEXT,
                  note TEXT,
                  last_executed_at TEXT,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                )
                """.trimIndent(),
            )
            val autoPostExpr = if (hasAutoPost) "auto_post_on_nav" else "0"
            val lastSettledExpr = if (hasLastSettled) "last_settled_nav_date" else "NULL"
            db.execSQL(
                """
                INSERT INTO dca_plans__v1_migrated (
                  id, asset_id, account_id, amount_minor, currency, frequency, day_of_period,
                  next_run_date, active, auto_post_on_nav, last_settled_nav_date, note,
                  last_executed_at, created_at, updated_at
                )
                SELECT
                  id, asset_id, account_id, amount_minor, currency, frequency, day_of_period,
                  next_run_date, active, $autoPostExpr, $lastSettledExpr, note,
                  last_executed_at, created_at, updated_at
                FROM dca_plans
                """.trimIndent(),
            )
            db.execSQL("DROP TABLE dca_plans")
            db.execSQL("ALTER TABLE dca_plans__v1_migrated RENAME TO dca_plans")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_dca_plans_active_next ON dca_plans(active, next_run_date ASC)")
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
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
