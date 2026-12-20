package io.github.suirinx.gildstep.data.database

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.core.database.sqlite.transaction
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

    internal var projectBrokerResolutionInTx: ((String, String) -> Unit)? = null

    /**
     * When non-null (Physically Isolated Demo Sandbox Mode), ALL repository reads/writes
     * route transparently to `gildstep_demo.db` while the real `gildstep_ledger.db` stays closed & untouched!
     */
    @Volatile
    internal var demoDelegate: GildstepLedgerDbHelper? = null

    override fun getWritableDatabase(): SQLiteDatabase =
        demoDelegate?.writableDatabase ?: super.getWritableDatabase()

    override fun getReadableDatabase(): SQLiteDatabase =
        demoDelegate?.readableDatabase ?: super.getReadableDatabase()

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
        db.setForeignKeyConstraintsEnabled(true)
        db.rawQuery("PRAGMA synchronous = FULL", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA busy_timeout = 5000", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA cache_size = -8192", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA temp_store = MEMORY", null).use { it.moveToFirst() }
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
            ensureV14SchemaCompatible(db)
            ensureBrokerAliases(db)
            stageLocalBrokerDecisions(db)
        }
    }

    // The v1 resolver writes its local intent before calling the conflict repository.
    // Keep that intent connection-local until the choice and its projection can commit
    // together. Received operations enter as pending and never pass through this trigger.
    private fun stageLocalBrokerDecisions(db: SQLiteDatabase) {
        val columns = db.rawQuery("PRAGMA table_info(ledger_operations)", null).use { c ->
            buildList { while (c.moveToNext()) add("NEW.\"" + c.getString(1).replace("\"", "\"\"") + "\"") }
        }
        db.execSQL("CREATE TEMP TABLE IF NOT EXISTS staged_broker_decisions AS SELECT * FROM ledger_operations WHERE 0")
        db.execSQL(
            """
            CREATE TEMP TRIGGER IF NOT EXISTS stage_broker_decision BEFORE INSERT ON main.ledger_operations
            WHEN NEW.op_type = 'CONFLICT_RESOLVE' AND NEW.entity_type = 'sync_conflict' AND NEW.apply_status = 'applied'
                AND (instr(NEW.payload_json, '"choice":"KEEP_LOCAL"') > 0
                     OR instr(NEW.payload_json, '"choice":"KEEP_REMOTE"') > 0)
                AND EXISTS (SELECT 1 FROM sync_conflicts WHERE conflict_id = NEW.entity_id AND conflict_kind = 'broker_order_mismatch')
            BEGIN
                INSERT INTO staged_broker_decisions VALUES (${columns.joinToString()});
                SELECT RAISE(IGNORE);
            END
            """.trimIndent(),
        )
    }

    // Keep the original v1 table and wire aliases. Only the local lookup key is event-typed.
    // Performance optimization (#372): Skip write transaction on warm boots when sentinel is present
    // AND read-only scan confirms zero orphan/legacy alias rows need migration.
    private fun ensureBrokerAliases(db: SQLiteDatabase) {
        val sentinelReady = runCatching {
            db.rawQuery(
                "SELECT value_json FROM app_meta WHERE key = 'broker_aliases_v2_ready'",
                null,
            ).use { c -> c.moveToFirst() && c.getString(0) == "1" }
        }.getOrDefault(false)

        if (sentinelReady) {
            val tablesPresent = runCatching {
                db.rawQuery(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('broker_id_aliases', 'broker_pending_aliases')",
                    null,
                ).use { c -> c.moveToFirst() && c.getInt(0) == 2 }
            }.getOrDefault(false)
            if (tablesPresent) {
                val needsCleanup = runCatching {
                    db.rawQuery(
                        """
                        SELECT 1 FROM broker_id_aliases
                        WHERE event_id NOT IN (SELECT id FROM ledger_events)
                           OR instr(alias_key, '|') = 0
                           OR instr(alias_key, ':') BETWEEN 1 AND instr(alias_key, '|') - 1
                        LIMIT 1
                        """.trimIndent(),
                        null,
                    ).use { it.moveToFirst() }
                }.getOrDefault(true)
                if (!needsCleanup) return
            }
        }

        db.transaction {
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
            // A contradictory bridge is evidence to review, never an additional posting.
            // Multiple owners may be involved, so keep its claims separate from active IDs.
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS broker_pending_aliases (
                    institution_code TEXT NOT NULL,
                    external_account_ref TEXT NOT NULL,
                    alias_key TEXT NOT NULL,
                    event_id TEXT NOT NULL REFERENCES ledger_events(id) ON DELETE CASCADE,
                    PRIMARY KEY (institution_code, external_account_ref, alias_key, event_id)
                )
                """.trimIndent(),
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_broker_pending_owner ON broker_pending_aliases(event_id)")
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
            db.execSQL(
                "INSERT OR REPLACE INTO app_meta(key, value_json, updated_at) VALUES ('broker_aliases_v2_ready', '1', ?)",
                arrayOf(Instant.now().toString()),
            )
        }
    }

    /**
     * Non-destructive idempotent v1.4 upgrade ensuring `ai_weekly_briefs` exists and
     * `sync_transport_configs` accepts `'s3_compatible'` on ledgers created in v1.0–v1.3.
     */
    private fun ensureV14SchemaCompatible(db: SQLiteDatabase) {
        val hasBriefsTable = db.rawQuery(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_weekly_briefs'",
            null,
        ).use { it.moveToFirst() }
        val transportDdl = db.rawQuery(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sync_transport_configs'",
            null,
        ).use { c -> if (c.moveToFirst()) c.getString(0).orEmpty() else "" }
        val hasS3Transport = transportDdl.isBlank() || transportDdl.contains("s3_compatible", ignoreCase = true)

        if (hasBriefsTable && hasS3Transport) return

        db.transaction {
            if (!hasBriefsTable) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS ai_weekly_briefs (
                      brief_id TEXT PRIMARY KEY,
                      schema_version TEXT NOT NULL DEFAULT 'ai_weekly_brief_v1',
                      generated_at TEXT NOT NULL,
                      locale TEXT NOT NULL DEFAULT 'zh-CN',
                      source_device TEXT NOT NULL,
                      period_label TEXT NOT NULL,
                      audit_issue_count INTEGER NOT NULL DEFAULT 0 CHECK (audit_issue_count >= 0),
                      rebalance_drift_max_bps INTEGER NOT NULL DEFAULT 0 CHECK (rebalance_drift_max_bps >= 0),
                      upcoming_earnings_count INTEGER NOT NULL DEFAULT 0 CHECK (upcoming_earnings_count >= 0),
                      headline TEXT NOT NULL,
                      envelope_json TEXT NOT NULL,
                      updated_at TEXT NOT NULL
                    )
                    """.trimIndent(),
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS idx_ai_weekly_briefs_generated ON ai_weekly_briefs(generated_at DESC)")
            }
            if (!hasS3Transport) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS sync_transport_configs__v14_migrated (
                      transport_id TEXT PRIMARY KEY CHECK (transport_id IN (
                        'google_drive', 'tailscale', 'lan', 'webdav', 'folder_saf', 's3_compatible'
                      )),
                      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
                      config_json TEXT NOT NULL DEFAULT '{}',
                      last_sync_at TEXT,
                      last_status TEXT NOT NULL DEFAULT 'idle',
                      last_error_code TEXT,
                      updated_at TEXT NOT NULL
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    """
                    INSERT INTO sync_transport_configs__v14_migrated (
                      transport_id, enabled, config_json, last_sync_at, last_status, last_error_code, updated_at
                    )
                    SELECT transport_id, enabled, config_json, last_sync_at, last_status, last_error_code, updated_at
                    FROM sync_transport_configs
                    """.trimIndent(),
                )
                db.execSQL("DROP TABLE sync_transport_configs")
                db.execSQL("ALTER TABLE sync_transport_configs__v14_migrated RENAME TO sync_transport_configs")
            }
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

        db.transaction {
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

    data class WalCheckpointResult(
        val busy: Int,
        val logFrames: Int,
        val checkpointedFrames: Int,
    ) {
        val isFullyCheckpointed: Boolean
            get() = busy == 0 && (logFrames <= 0 || checkpointedFrames >= logFrames)
    }

    fun runWalCheckpointFull(): WalCheckpointResult =
        writableDatabase.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { c ->
            if (c.moveToFirst()) {
                WalCheckpointResult(
                    busy = c.getInt(0),
                    logFrames = c.getInt(1),
                    checkpointedFrames = c.getInt(2),
                )
            } else {
                WalCheckpointResult(busy = 1, logFrames = -1, checkpointedFrames = 0)
            }
        }
}
