package io.github.suirinx.gildstep.data.database

import android.content.ContentValues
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

    @Volatile
    internal var demoDelegate: MarketCacheDbHelper? = null

    override fun getWritableDatabase(): SQLiteDatabase =
        demoDelegate?.writableDatabase ?: super.getWritableDatabase()

    override fun getReadableDatabase(): SQLiteDatabase =
        demoDelegate?.readableDatabase ?: super.getReadableDatabase()

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
        db.setForeignKeyConstraintsEnabled(true)
        db.rawQuery("PRAGMA synchronous = NORMAL", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA busy_timeout = 3000", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA cache_size = -4096", null).use { it.moveToFirst() }
        db.rawQuery("PRAGMA temp_store = MEMORY", null).use { it.moveToFirst() }
    }

    override fun onCreate(db: SQLiteDatabase) {
        SchemaV1Loader.executeStatements(db, SchemaV1Loader.marketCacheStatements)
        ensureRealtimeTranslationCacheTable(db)
        val now = Instant.now().toString()
        db.execSQL(
            "INSERT OR IGNORE INTO cache_meta(key, value_json, updated_at) VALUES (?, ?, ?)",
            arrayOf("schema_version", GildstepConstants.SCHEMA_VERSION.toString(), now),
        )
    }

    override fun onOpen(db: SQLiteDatabase) {
        super.onOpen(db)
        if (!db.isReadOnly) {
            ensureRealtimeTranslationCacheTable(db)
        }
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Cache is rebuildable; recreate cleanly if schema version changes in future releases.
        if (oldVersion != newVersion) {
            val tables = listOf(
                "realtime_translation_cache",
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

    private fun ensureRealtimeTranslationCacheTable(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS realtime_translation_cache (
                cache_key TEXT PRIMARY KEY,
                source_hash TEXT NOT NULL,
                target_locale TEXT NOT NULL,
                translated_text TEXT NOT NULL,
                provider TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """.trimIndent(),
        )
    }

    data class CachedTranslationRow(
        val cacheKey: String,
        val sourceHash: String,
        val targetLocale: String,
        val translatedText: String,
        val provider: String,
        val updatedAt: String,
    )

    fun readCachedTranslation(
        cacheKey: String,
        maxAgeMs: Long = DEFAULT_TRANSLATION_TTL_MS,
        nowUtc: Instant = Instant.now(),
    ): CachedTranslationRow? {
        val db = readableDatabase
        return runCatching {
            db.rawQuery(
                "SELECT cache_key, source_hash, target_locale, translated_text, provider, updated_at FROM realtime_translation_cache WHERE cache_key = ?",
                arrayOf(cacheKey),
            ).use { c ->
                if (!c.moveToFirst()) return@use null
                val row = CachedTranslationRow(
                    cacheKey = c.getString(0),
                    sourceHash = c.getString(1),
                    targetLocale = c.getString(2),
                    translatedText = c.getString(3),
                    provider = c.getString(4),
                    updatedAt = c.getString(5),
                )
                val updatedInstant = runCatching { Instant.parse(row.updatedAt) }.getOrNull() ?: return@use null
                val ageMs = nowUtc.toEpochMilli() - updatedInstant.toEpochMilli()
                if (ageMs in 0..maxAgeMs) row else null
            }
        }.getOrNull()
    }

    fun writeCachedTranslation(
        cacheKey: String,
        sourceHash: String,
        targetLocale: String,
        translatedText: String,
        provider: String,
        nowUtc: Instant = Instant.now(),
    ) {
        runCatching {
            val db = writableDatabase
            val cv = ContentValues().apply {
                put("cache_key", cacheKey)
                put("source_hash", sourceHash)
                put("target_locale", targetLocale)
                put("translated_text", translatedText)
                put("provider", provider)
                put("updated_at", nowUtc.toString())
            }
            db.insertWithOnConflict(
                "realtime_translation_cache",
                null,
                cv,
                SQLiteDatabase.CONFLICT_REPLACE,
            )
        }
    }

    companion object {
        const val DEFAULT_TRANSLATION_TTL_MS: Long = 7L * 24L * 60L * 60L * 1000L
    }
}
