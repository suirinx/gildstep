package io.github.suirinx.gildstep.data.database

import android.database.sqlite.SQLiteDatabase

/**
 * Parses the canonical `schema-v1.sql` classpath resource into ordered DDL statements
 * for Section A (Main Ledger DB) and Section B (Rebuildable Market Cache DB).
 * Keeps Android SQLite 100% in sync with `docs/schema-v1.sql` with zero transcription drift.
 */
object SchemaV1Loader {

    private const val RESOURCE_PATH = "schema-v1.sql"
    private const val SECTION_B_MARKER = "-- SECTION B:"

    private val rawSchemaSql: String by lazy {
        val stream = SchemaV1Loader::class.java.classLoader?.getResourceAsStream(RESOURCE_PATH)
            ?: error("Missing canonical schema resource '$RESOURCE_PATH' on classpath")
        stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    val mainLedgerStatements: List<String> by lazy {
        val splitIdx = rawSchemaSql.indexOf(SECTION_B_MARKER)
        require(splitIdx > 0) { "schema-v1.sql is missing '$SECTION_B_MARKER' divider" }
        parseSqlStatements(rawSchemaSql.substring(0, splitIdx))
    }

    val marketCacheStatements: List<String> by lazy {
        val splitIdx = rawSchemaSql.indexOf(SECTION_B_MARKER)
        require(splitIdx > 0) { "schema-v1.sql is missing '$SECTION_B_MARKER' divider" }
        parseSqlStatements(rawSchemaSql.substring(splitIdx))
    }

    internal fun parseSqlStatements(sqlSection: String): List<String> {
        val stripped = sqlSection
            .lineSequence()
            .map { line ->
                val commentIdx = findLineCommentStart(line)
                if (commentIdx >= 0) line.substring(0, commentIdx) else line
            }
            .joinToString("\n")

        val statements = mutableListOf<String>()
        val current = StringBuilder()
        var inSingleQuote = false

        var i = 0
        while (i < stripped.length) {
            val ch = stripped[i]
            if (ch == '\'') {
                current.append(ch)
                if (inSingleQuote && i + 1 < stripped.length && stripped[i + 1] == '\'') {
                    current.append('\'')
                    i += 2
                    continue
                }
                inSingleQuote = !inSingleQuote
            } else if (ch == ';' && !inSingleQuote) {
                val stmt = current.toString().trim()
                if (stmt.isNotEmpty() && !stmt.startsWith("PRAGMA ", ignoreCase = true)) {
                    statements += stmt
                }
                current.setLength(0)
            } else {
                current.append(ch)
            }
            i += 1
        }
        val tail = current.toString().trim()
        if (tail.isNotEmpty() && !tail.startsWith("PRAGMA ", ignoreCase = true)) {
            statements += tail
        }
        return statements
    }

    private fun findLineCommentStart(line: String): Int {
        var inQuote = false
        var i = 0
        while (i < line.length) {
            val ch = line[i]
            if (ch == '\'') {
                inQuote = !inQuote
            } else if (!inQuote && ch == '-' && i + 1 < line.length && line[i + 1] == '-') {
                return i
            }
            i += 1
        }
        return -1
    }

    fun executeStatements(db: SQLiteDatabase, statements: List<String>) {
        for (sql in statements) {
            db.execSQL(sql)
        }
    }
}
