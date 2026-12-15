package io.github.suirinx.gildstep.data.database

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import io.github.suirinx.gildstep.model.GildstepConstants
import java.time.Instant

/**
 * Rebuildable, strictly non-synced market cache database (`gildstep_market_cache.db`).
 * Stores quote snapshots, FX snapshots, historical quotes (with `first_available_at`),
 * valuation snapshots, and benchmark points.
 */
class MarketCacheDbHelper(
    context: Context,
    dbName: String = GildstepConstants.MARKET_CACHE_DB_NAME,
) : SQLiteOpenHelper(
    context.applicationContext,
    dbName,
    null,
    GildstepConstants.SCHEMA_VERSION,
) {

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
        db.setForeignKeyConstraintsEnabled(true)
        db.rawQuery("PRAGMA synchronous = NORMAL", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA busy_timeout = 3000", null).use { it.moveToFirst() }
    }

    override fun onCreate(db: SQLiteDatabase) {
        SchemaV1Loader.executeStatements(db, SchemaV1Loader.marketCacheStatements)
        val now = Instant.now().toString()
        db.execSQL(
            "INSERT OR IGNORE INTO cache_meta(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf("schema_version", GildstepConstants.SCHEMA_VERSION.toString(), now),
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Cache is rebuildable; recreate cleanly if schema version changes in future releases.
        if (oldVersion != newVersion) {
            val tables = listOf(
                "benchmark_points",
                "benchmark_definitions",
                "valuation_snapshots",
                "fx_history",
                "quote_history",
                "fx_snapshots",
                "quote_snapshots",
                "cache_meta",
            )
            for (table in tables) {
                db.execSQL("DROP TABLE IF EXISTS $table")
            }
            onCreate(db)
        }
    }
}
