import crypto from 'node:crypto'
import path from 'node:path'
import {
  CURRENT_SCHEMA_VERSION,
  RULES_VERSION,
  SYNC_PROTOCOL_VERSION,
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AssetClass,
  type CurrencyCode,
  type Market,
  type PriceUnit,
  type ProfileId
} from '../../shared/types/domain'
import {
  buildInstrumentCanonicalKey,
  normalizeInstrumentSymbol
} from '../../shared/engine/checkin'
import { BUILTIN_BENCHMARK_DEFINITIONS } from '../../shared/engine/analytics'
import { BUILTIN_INTEL_FEEDS } from '../../shared/engine/intel'
import {
  BUILTIN_TAXONOMY_DIMENSIONS,
  BUILTIN_TAXONOMY_NODES
} from '../../shared/engine/taxonomy'
import {
  APP_ID,
  LEDGER_EVENTS_INDEX_DDL_STATEMENTS,
  META_KEYS,
  REALTIME_TRANSLATION_CACHE_DDL_STATEMENTS,
  SCHEMA_LATEST_DDL_STATEMENTS,
  SCHEMA_V3_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V4_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V5_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V6_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V7_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V8_REBUILD_TABLES,
  SCHEMA_V9_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V10_NEW_TABLE_DDL_STATEMENTS,
  SCHEMA_V11_NEW_TABLE_DDL_STATEMENTS,
  buildLedgerEventsTableDdl,
  getCanonicalCreateTableDdl
} from './schema'
import { DbEngineError, SqliteEngine, type FolioStoragePaths } from './engine'
import { createVerifiedBackupSync } from './backup'

export const LEGACY_NON_INVESTMENT_GROUP_NAME = '家庭非投资资产'

export interface InitializeFreshDatabaseOptions {
  profile: ProfileId
  baseCurrency?: CurrencyCode
  nowIso?: string
  seedDefaultGroups?: boolean
}

export interface DatabaseMetadata {
  appId: string | null
  schemaVersion: number | null
  profile: ProfileId | null
  baseCurrency: CurrencyCode | null
}

export interface MigrationStep {
  fromVersion: number
  toVersion: number
  description: string
  /** Set true when rebuilding a parent table referenced by foreign keys (toggled outside BEGIN/COMMIT per SQLite rules). */
  disableForeignKeys?: boolean
  up: (engine: SqliteEngine) => void
}

export function getProfilePreMigrationDir(
  paths: FolioStoragePaths,
  profile: ProfileId
): string {
  return profile === 'demo'
    ? path.join(paths.demoBackupsDir, 'pre-migration')
    : paths.preMigrationBackupsDir
}

function extractIsoDate(value: string | null | undefined): string | null {
  if (!value) return null
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim())
  return match ? match[1] : null
}

function deterministicInstrumentId(canonicalKey: string): string {
  return `inst-${crypto.createHash('sha256').update(canonicalKey).digest('hex').slice(0, 16)}`
}

function getTableColumns(engine: SqliteEngine, tableName: string): Set<string> {
  return new Set(
    engine.all<{ name: string }>(`PRAGMA table_info("${tableName}")`).map((c) => c.name)
  )
}

/**
 * Idempotently adds the optional manual `notes TEXT` column to `credit_cards` on existing
 * databases without requiring a destructive table rebuild.
 */
export function ensureCreditCardNotesColumn(engine: SqliteEngine): boolean {
  if (engine.isFrozenReadOnly()) return false
  const cols = getTableColumns(engine, 'credit_cards')
  if (cols.size === 0 || cols.has('notes')) return false
  engine.exec('ALTER TABLE credit_cards ADD COLUMN notes TEXT')
  return true
}

export function seedBuiltinBenchmarks(engine: SqliteEngine): void {
  const insertBenchmark = engine.prepare(
    `INSERT OR IGNORE INTO benchmark_definitions (
      id, code, name, kind, currency, price_unit, symbol, market,
      provider_source, license_note, blend_components_json, rebalance_freq,
      is_builtin, active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const bm of BUILTIN_BENCHMARK_DEFINITIONS) {
    insertBenchmark.run(
      bm.id,
      bm.code,
      bm.name,
      bm.kind,
      bm.currency,
      bm.priceUnit,
      bm.symbol,
      bm.market,
      bm.providerSource,
      bm.licenseNote,
      bm.blendComponentsJson,
      bm.rebalanceFreq,
      bm.isBuiltin ? 1 : 0,
      bm.active ? 1 : 0,
      bm.createdAt,
      bm.updatedAt
    )
  }
}

export function seedBuiltinTaxonomies(engine: SqliteEngine): void {
  const insertDim = engine.prepare(
    `INSERT OR IGNORE INTO taxonomy_dimensions (
      id, code, name, kind, description, is_builtin, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const dim of BUILTIN_TAXONOMY_DIMENSIONS) {
    insertDim.run(
      dim.id,
      dim.code,
      dim.name,
      dim.kind,
      dim.description,
      dim.isBuiltin ? 1 : 0,
      dim.sortOrder,
      dim.createdAt,
      dim.updatedAt
    )
  }

  // Insert root nodes before child nodes so parent_id FK constraints always resolve cleanly
  const sortedNodes = [...BUILTIN_TAXONOMY_NODES].sort((a, b) => {
    const aIsChild = a.parentId ? 1 : 0
    const bIsChild = b.parentId ? 1 : 0
    if (aIsChild !== bIsChild) return aIsChild - bIsChild
    return a.sortOrder - b.sortOrder
  })
  const insertNode = engine.prepare(
    `INSERT OR IGNORE INTO taxonomy_nodes (
      id, dimension_id, parent_id, code, name, color, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  for (const node of sortedNodes) {
    insertNode.run(
      node.id,
      node.dimensionId,
      node.parentId,
      node.code,
      node.name,
      node.color,
      node.sortOrder
    )
  }
}

const RETIRED_BUILTIN_INTEL_FEED_URLS: Readonly<Record<string, string>> = {
  'https://www.stats.gov.cn/wzgl/rss/tjsj/zxfb/index.xml':
    'https://www.chinanews.com.cn/rss/finance.xml'
}

export function seedBuiltinIntelFeeds(
  engine: SqliteEngine,
  nowIso = '2026-01-01T00:00:00.000Z'
): void {
  const insertFeed = engine.prepare(
    `INSERT OR IGNORE INTO intel_feeds (
      id, name, url, kind, region, license_note, is_builtin, enabled,
      etag, last_modified, last_success_at, paused_until, last_error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, NULL, NULL, NULL, NULL, NULL, ?)`
  )
  for (const feed of BUILTIN_INTEL_FEEDS) {
    const resolvedUrl = RETIRED_BUILTIN_INTEL_FEED_URLS[feed.url] ?? feed.url
    insertFeed.run(
      feed.id,
      feed.name,
      resolvedUrl,
      feed.kind,
      feed.region,
      feed.licenseNote,
      nowIso
    )
  }
  // Idempotently replace retired dead built-in 404 feed URL if untouched (never overwrites user custom URLs)
  for (const [oldUrl, newUrl] of Object.entries(RETIRED_BUILTIN_INTEL_FEED_URLS)) {
    engine.run(
      `UPDATE intel_feeds
       SET url = ?, last_error = NULL, paused_until = NULL
       WHERE is_builtin = 1 AND url = ?`,
      newUrl,
      oldUrl
    )
  }
}

export const BUILTIN_MIGRATIONS: readonly MigrationStep[] = [
  {
    fromVersion: 1,
    toVersion: 2,
    description: 'Add split_ratio_micros column to position_entries for stock/ETF split adjustments',
    up: (engine) => {
      const cols = getTableColumns(engine, 'position_entries')
      if (!cols.has('split_ratio_micros')) {
        engine.exec(
          'ALTER TABLE position_entries ADD COLUMN split_ratio_micros INTEGER CHECK (split_ratio_micros IS NULL OR split_ratio_micros > 0)'
        )
      }
    }
  },
  {
    fromVersion: 2,
    toVersion: 3,
    description:
      'Add Schema v3 instruments, price_observations, import_rules, checkin_batches, forward FX/card/import columns, backfill instruments & observations, and normalize default personal group name',
    up: (engine) => {
      const nowIso = new Date().toISOString()

      // 1. Idempotently create new v3 tables & indexes
      for (const stmt of SCHEMA_V3_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }

      // 2. Idempotently add new columns to existing tables
      const assetCols = getTableColumns(engine, 'assets')
      if (!assetCols.has('instrument_id')) {
        engine.exec('ALTER TABLE assets ADD COLUMN instrument_id TEXT REFERENCES instruments(id)')
      }
      engine.exec('CREATE INDEX IF NOT EXISTS idx_assets_instrument ON assets(instrument_id);')

      const fxHistCols = getTableColumns(engine, 'fx_history')
      if (!fxHistCols.has('observed_at')) {
        engine.exec('ALTER TABLE fx_history ADD COLUMN observed_at TEXT')
      }
      if (!fxHistCols.has('first_available_at')) {
        engine.exec('ALTER TABLE fx_history ADD COLUMN first_available_at TEXT')
      }
      if (!fxHistCols.has('is_manual')) {
        engine.exec(
          'ALTER TABLE fx_history ADD COLUMN is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1))'
        )
      }
      engine.run(
        `UPDATE fx_history
         SET observed_at = COALESCE(observed_at, rate_date || 'T08:00:00.000Z'),
             first_available_at = COALESCE(first_available_at, rate_date || 'T08:00:00.000Z')
         WHERE observed_at IS NULL OR first_available_at IS NULL`
      )

      const stmtCols = getTableColumns(engine, 'credit_card_statements')
      if (!stmtCols.has('unbilled_observed_at')) {
        engine.exec('ALTER TABLE credit_card_statements ADD COLUMN unbilled_observed_at TEXT')
      }
      if (!stmtCols.has('unbilled_includes_prepayment')) {
        engine.exec(
          'ALTER TABLE credit_card_statements ADD COLUMN unbilled_includes_prepayment INTEGER NOT NULL DEFAULT 0 CHECK (unbilled_includes_prepayment IN (0, 1))'
        )
      }

      const eventCols = getTableColumns(engine, 'ledger_events')
      if (!eventCols.has('matched_rule_id')) {
        engine.exec('ALTER TABLE ledger_events ADD COLUMN matched_rule_id TEXT')
      }
      if (!eventCols.has('matched_rule_version')) {
        engine.exec('ALTER TABLE ledger_events ADD COLUMN matched_rule_version INTEGER')
      }
      if (!eventCols.has('import_preset_id')) {
        engine.exec('ALTER TABLE ledger_events ADD COLUMN import_preset_id TEXT')
      }

      // 3. Backfill shared instruments across accounts using canonical key and update assets.instrument_id
      const existingAssets = engine.all<{
        id: string
        symbol: string
        market: Market
        asset_class: AssetClass
        name: string
        currency: CurrencyCode
        price_unit: PriceUnit
        instrument_id: string | null
      }>(
        `SELECT id, symbol, market, asset_class, name, currency, price_unit, instrument_id
         FROM assets
         ORDER BY archived ASC, id ASC`
      )

      const findInstrument = engine.prepare('SELECT id FROM instruments WHERE canonical_key = ?')
      const insertInstrument = engine.prepare(
        `INSERT INTO instruments (
          id, canonical_key, market, symbol, name, currency, price_unit, asset_class, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      const updateAssetInstrument = engine.prepare(
        'UPDATE assets SET instrument_id = ? WHERE id = ?'
      )

      for (const asset of existingAssets) {
        const canonicalKey = buildInstrumentCanonicalKey(
          asset.market,
          asset.symbol,
          asset.currency,
          asset.price_unit
        )
        const existingInst = findInstrument.get(canonicalKey) as { id: string } | undefined
        let instrumentId: string
        if (existingInst) {
          instrumentId = existingInst.id
        } else {
          instrumentId = deterministicInstrumentId(canonicalKey)
          const normalizedSymbol =
            normalizeInstrumentSymbol(asset.market, asset.symbol) || asset.symbol.trim().toUpperCase()
          insertInstrument.run(
            instrumentId,
            canonicalKey,
            asset.market,
            normalizedSymbol,
            asset.name,
            asset.currency,
            asset.price_unit,
            asset.asset_class,
            nowIso,
            nowIso
          )
        }
        if (asset.instrument_id !== instrumentId) {
          updateAssetInstrument.run(instrumentId, asset.id)
        }
      }

      // 4. Backfill initial price_observations from existing quotes_cache rows (freshest first)
      const cachedQuotes = engine.all<{
        asset_id: string
        instrument_id: string | null
        official_price_scaled: number
        prev_close_scaled: number | null
        currency: CurrencyCode
        price_unit: PriceUnit
        quote_at: string
        fetched_at: string
        nav_date: string | null
        source: string
        manual_override_price_scaled: number | null
        manual_override_at: string | null
      }>(
        `SELECT q.asset_id, a.instrument_id, q.official_price_scaled, q.prev_close_scaled,
                q.currency, q.price_unit, q.quote_at, q.fetched_at, q.nav_date, q.source,
                q.manual_override_price_scaled, q.manual_override_at
         FROM quotes_cache q
         JOIN assets a ON a.id = q.asset_id
         WHERE a.instrument_id IS NOT NULL
         ORDER BY q.quote_at DESC, q.fetched_at DESC, q.asset_id ASC`
      )

      const insertObs = engine.prepare(
        `INSERT OR IGNORE INTO price_observations (
          id, instrument_id, trade_date, observed_at, first_available_at,
          price_scaled, prev_close_scaled, currency, price_unit, price_type,
          source, is_stale, is_manual, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )

      for (const q of cachedQuotes) {
        if (!q.instrument_id) continue
        if (q.official_price_scaled > 0) {
          const tradeDate =
            extractIsoDate(q.nav_date) ??
            extractIsoDate(q.quote_at) ??
            extractIsoDate(q.fetched_at) ??
            nowIso.slice(0, 10)
          const priceType = q.nav_date
            ? 'official_nav'
            : q.source === 'manual'
              ? 'manual'
              : 'spot'
          const isManual = q.source === 'manual' ? 1 : 0
          const prevClose =
            q.prev_close_scaled !== null && q.prev_close_scaled > 0 ? q.prev_close_scaled : null
          insertObs.run(
            crypto.randomUUID(),
            q.instrument_id,
            tradeDate,
            q.quote_at || nowIso,
            q.fetched_at || q.quote_at || nowIso,
            q.official_price_scaled,
            prevClose,
            q.currency,
            q.price_unit,
            priceType,
            q.source,
            isManual,
            nowIso
          )
        }

        if (q.manual_override_price_scaled !== null && q.manual_override_price_scaled > 0) {
          const manualAt = q.manual_override_at || q.fetched_at || nowIso
          const manualDate = extractIsoDate(manualAt) ?? nowIso.slice(0, 10)
          insertObs.run(
            crypto.randomUUID(),
            q.instrument_id,
            manualDate,
            manualAt,
            manualAt,
            q.manual_override_price_scaled,
            null,
            q.currency,
            q.price_unit,
            'manual',
            'manual_override',
            1,
            nowIso
          )
        }
      }

      // 5. Rename default net-worth-only group ONLY if still exact factory default (NEVER overwrite user edits!)
      engine.run(
        `UPDATE portfolio_groups
         SET name = '个人非投资资产'
         WHERE id = 'grp-family-assets' AND name = ?`,
        LEGACY_NON_INVESTMENT_GROUP_NAME
      )
    }
  },
  {
    fromVersion: 3,
    toVersion: 4,
    description:
      'Add Schema v4 benchmark_definitions and benchmark_points tables and seed 8 built-in benchmarks',
    up: (engine) => {
      for (const stmt of SCHEMA_V4_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }
      seedBuiltinBenchmarks(engine)
    }
  },
  {
    fromVersion: 4,
    toVersion: 5,
    disableForeignKeys: true,
    description:
      'Rebuild ledger_events for INTEREST/DIVIDEND_TAX_ADJUSTMENT + distribution metadata, add 6 Schema v5 tables (income_announcements, taxonomy_*, watchlist_items, fund_disclosures), and seed builtin taxonomies',
    up: (engine) => {
      // 1. Rebuild ledger_events cleanly if CHECK constraint lacks INTEREST / DIVIDEND_TAX_ADJUSTMENT or new v5 columns
      const ledgerSqlRow = engine.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ledger_events'"
      )
      const ledgerSql = ledgerSqlRow?.sql ?? ''
      const existingCols = getTableColumns(engine, 'ledger_events')
      const needsRebuild =
        !ledgerSql.includes("'INTEREST'") ||
        !ledgerSql.includes("'DIVIDEND_TAX_ADJUSTMENT'") ||
        !existingCols.has('related_event_id') ||
        !existingCols.has('is_special_distribution') ||
        !existingCols.has('tax_unknown')

      if (needsRebuild) {
        engine.exec('DROP TABLE IF EXISTS ledger_events_v5')
        engine.exec(buildLedgerEventsTableDdl('ledger_events_v5'))

        const selectRelated = existingCols.has('related_event_id') ? 'related_event_id' : 'NULL'
        const selectSpecial = existingCols.has('is_special_distribution')
          ? 'COALESCE(is_special_distribution, 0)'
          : '0'
        const selectTaxUnknown = existingCols.has('tax_unknown')
          ? 'COALESCE(tax_unknown, 0)'
          : '0'
        const selectMatchedRuleId = existingCols.has('matched_rule_id')
          ? 'matched_rule_id'
          : 'NULL'
        const selectMatchedRuleVer = existingCols.has('matched_rule_version')
          ? 'matched_rule_version'
          : 'NULL'
        const selectImportPreset = existingCols.has('import_preset_id')
          ? 'import_preset_id'
          : 'NULL'

        engine.exec(
          `INSERT INTO ledger_events_v5 (
            id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
            related_event_id, is_special_distribution, tax_unknown,
            source, institution_code, external_account_ref, external_tx_id,
            content_fingerprint, note, matched_rule_id, matched_rule_version, import_preset_id, created_at
          )
          SELECT
            id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
            ${selectRelated}, ${selectSpecial}, ${selectTaxUnknown},
            source, institution_code, external_account_ref, external_tx_id,
            content_fingerprint, note, ${selectMatchedRuleId}, ${selectMatchedRuleVer}, ${selectImportPreset}, created_at
          FROM ledger_events`
        )

        engine.exec('DROP TABLE ledger_events')
        engine.exec('ALTER TABLE ledger_events_v5 RENAME TO ledger_events')
        for (const idxStmt of LEDGER_EVENTS_INDEX_DDL_STATEMENTS) {
          engine.exec(idxStmt)
        }
      }

      // 2. Create all 6 new Schema v5 tables & indexes
      for (const stmt of SCHEMA_V5_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }

      // 3. Seed built-in taxonomy dimensions & nodes
      seedBuiltinTaxonomies(engine)
    }
  },
  {
    fromVersion: 5,
    toVersion: 6,
    description:
      'Add Schema v6 intel_feeds, intel_items_cache, and kol_portfolios tables and seed builtin intel feeds',
    up: (engine) => {
      for (const stmt of SCHEMA_V6_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }
      seedBuiltinIntelFeeds(engine)
    }
  },
  {
    fromVersion: 6,
    toVersion: 7,
    description:
      'Add Schema v7 reconciliation_locks, agent_analysis_reports, decision_signals, and decision_signal_outcomes tables (additive, idempotent)',
    up: (engine) => {
      for (const stmt of SCHEMA_V7_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }
      const sigCols = getTableColumns(engine, 'decision_signals')
      if (!sigCols.has('asset_id')) {
        engine.exec('ALTER TABLE decision_signals ADD COLUMN asset_id TEXT')
      }
      if (!sigCols.has('currency')) {
        engine.exec('ALTER TABLE decision_signals ADD COLUMN currency TEXT')
      }
      if (!sigCols.has('price_unit')) {
        engine.exec('ALTER TABLE decision_signals ADD COLUMN price_unit TEXT')
      }
      const watchCols = getTableColumns(engine, 'watchlist_items')
      if (!watchCols.has('latest_quote_fetched_at')) {
        engine.exec('ALTER TABLE watchlist_items ADD COLUMN latest_quote_fetched_at TEXT')
      }
      engine.exec(
        `UPDATE watchlist_items
         SET latest_quote_fetched_at = updated_at
         WHERE latest_price_scaled IS NOT NULL
           AND latest_quote_at IS NOT NULL
           AND latest_quote_fetched_at IS NULL`
      )
      engine.exec(
        'CREATE INDEX IF NOT EXISTS idx_decision_signals_asset_lens_status ON decision_signals(asset_id, strategy_lens, status);'
      )
    }
  },
  {
    fromVersion: 7,
    toVersion: 8,
    disableForeignKeys: true,
    description:
      'Upgrade Schema v7 -> v8: expand CURRENCY_CHECK (+KRW) & MARKET_CHECK (+JP, +KR), add watchlist_items.latest_quote_source, and seed Nikkei 225 & KOSPI built-in benchmarks',
    up: (engine) => {
      for (const tableName of SCHEMA_V8_REBUILD_TABLES) {
        const metaRow = engine.get<{ sql: string | null }>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
          tableName
        )
        const currentSql = metaRow?.sql ?? ''
        const existingCols = getTableColumns(engine, tableName)
        const needsCurrencyUpdate = currentSql.includes("'SGD')") && !currentSql.includes("'KRW'")
        const needsMarketUpdate =
          currentSql.includes("'NON_STANDARD')") &&
          (!currentSql.includes("'JP'") || !currentSql.includes("'KR'"))
        const needsWatchlistSourceCol =
          tableName === 'watchlist_items' && !existingCols.has('latest_quote_source')

        if (!needsCurrencyUpdate && !needsMarketUpdate && !needsWatchlistSourceCol) {
          continue
        }

        // Capture all non-autoindex DDL statements on this table before dropping & renaming
        const indexRows = engine.all<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
          tableName
        )

        const canonicalDdl = getCanonicalCreateTableDdl(tableName)
        const tmpName = `${tableName}_v8_tmp`
        const createPrefix = `CREATE TABLE IF NOT EXISTS ${tableName} (`
        const tmpDdl = canonicalDdl.replace(createPrefix, `CREATE TABLE ${tmpName} (`)

        engine.exec(`DROP TABLE IF EXISTS "${tmpName}"`)
        engine.exec(tmpDdl)

        const newCols = getTableColumns(engine, tmpName)
        const commonCols = [...newCols].filter((col) => existingCols.has(col))
        const colsQuoted = commonCols.map((c) => `"${c}"`).join(', ')
        engine.exec(
          `INSERT INTO "${tmpName}" (${colsQuoted}) SELECT ${colsQuoted} FROM "${tableName}"`
        )
        engine.exec(`DROP TABLE "${tableName}"`)
        engine.exec(`ALTER TABLE "${tmpName}" RENAME TO "${tableName}"`)

        for (const idx of indexRows) {
          engine.exec(idx.sql)
        }
      }

      // Seed Nikkei 225 (bm-n225) & KOSPI (bm-kospi) idempotently alongside existing built-ins
      seedBuiltinBenchmarks(engine)
    }
  },
  {
    fromVersion: 8,
    toVersion: 9,
    disableForeignKeys: true,
    description:
      'Upgrade Schema v8 -> v9: add research_memory_entries table and expand decision_signal_outcomes (+60d horizon, trading_day mode, baseline price, benchmark excess & MFE/MAE)',
    up: (engine) => {
      // 1. Create Schema v9 research_memory_entries table & indexes idempotently
      for (const stmt of SCHEMA_V9_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }

      // 2. Rebuild decision_signal_outcomes if CHECK lacks '60d' or auditable columns
      const metaRow = engine.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'decision_signal_outcomes'"
      )
      const currentSql = metaRow?.sql ?? ''
      const existingCols = getTableColumns(engine, 'decision_signal_outcomes')
      const needsOutcomesRebuild =
        !currentSql.includes("'60d'") ||
        !existingCols.has('eval_calendar_mode') ||
        !existingCols.has('baseline_price_scaled') ||
        !existingCols.has('excess_return_bps') ||
        !existingCols.has('mfe_bps') ||
        !existingCols.has('mae_bps')

      if (needsOutcomesRebuild) {
        const indexRows = engine.all<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'decision_signal_outcomes' AND sql IS NOT NULL"
        )
        const canonicalDdl = getCanonicalCreateTableDdl('decision_signal_outcomes')
        const tmpName = 'decision_signal_outcomes_v9_tmp'
        const tmpDdl = canonicalDdl.replace(
          'CREATE TABLE IF NOT EXISTS decision_signal_outcomes (',
          `CREATE TABLE ${tmpName} (`
        )

        engine.exec(`DROP TABLE IF EXISTS "${tmpName}"`)
        engine.exec(tmpDdl)

        const newCols = getTableColumns(engine, tmpName)
        const commonCols = [...newCols].filter((col) => existingCols.has(col))
        const colsQuoted = commonCols.map((c) => `"${c}"`).join(', ')
        engine.exec(
          `INSERT INTO "${tmpName}" (${colsQuoted}) SELECT ${colsQuoted} FROM "decision_signal_outcomes"`
        )
        engine.exec('DROP TABLE "decision_signal_outcomes"')
        engine.exec(`ALTER TABLE "${tmpName}" RENAME TO "decision_signal_outcomes"`)
        for (const idx of indexRows) {
          engine.exec(idx.sql)
        }
        engine.exec(
          'CREATE INDEX IF NOT EXISTS idx_signal_outcomes_pending ON decision_signal_outcomes(outcome_status, target_eval_date);'
        )
      }
    }
  },
  {
    fromVersion: 9,
    toVersion: 10,
    disableForeignKeys: true,
    description:
      'Upgrade Schema v9 -> v10: add research_sessions & research_messages tables and expand agent_analysis_reports provider CHECK (+claude)',
    up: (engine) => {
      // 1. Idempotently create Schema v10 research_sessions & research_messages tables and indexes
      for (const stmt of SCHEMA_V10_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }

      // 2. Idempotently rebuild agent_analysis_reports if provider CHECK lacks 'claude'
      const reportMetaRow = engine.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_analysis_reports'"
      )
      const currentSql = reportMetaRow?.sql ?? ''
      if (currentSql && !currentSql.includes("'claude'")) {
        const existingCols = getTableColumns(engine, 'agent_analysis_reports')
        const indexRows = engine.all<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_analysis_reports' AND sql IS NOT NULL"
        )
        const canonicalDdl = getCanonicalCreateTableDdl('agent_analysis_reports')
        const tmpName = 'agent_analysis_reports_v10_tmp'
        const tmpDdl = canonicalDdl.replace(
          'CREATE TABLE IF NOT EXISTS agent_analysis_reports (',
          `CREATE TABLE ${tmpName} (`
        )

        engine.exec(`DROP TABLE IF EXISTS "${tmpName}"`)
        engine.exec(tmpDdl)

        const newCols = getTableColumns(engine, tmpName)
        const commonCols = [...newCols].filter((col) => existingCols.has(col))
        const colsQuoted = commonCols.map((c) => `"${c}"`).join(', ')
        engine.exec(
          `INSERT INTO "${tmpName}" (${colsQuoted}) SELECT ${colsQuoted} FROM "agent_analysis_reports"`
        )
        engine.exec('DROP TABLE "agent_analysis_reports"')
        engine.exec(`ALTER TABLE "${tmpName}" RENAME TO "agent_analysis_reports"`)
        for (const idx of indexRows) {
          engine.exec(idx.sql)
        }
        engine.exec(
          'CREATE INDEX IF NOT EXISTS idx_agent_reports_created ON agent_analysis_reports(created_at DESC);'
        )
        engine.exec(
          'CREATE INDEX IF NOT EXISTS idx_agent_reports_lens_date ON agent_analysis_reports(strategy_lens, as_of_date DESC);'
        )
      }
    }
  },
  {
    fromVersion: 10,
    toVersion: 11,
    disableForeignKeys: true,
    description:
      'Upgrade Schema v10 -> v11: add wealth_goals, contribution_limits, sip_plans, dividend_tax_rules, ai_copilot_threads & ai_copilot_messages tables, add ledger_events.tags_json, and expand agent_analysis_reports provider CHECK (+ollama)',
    up: (engine) => {
      // 1. Idempotently create Schema v11 wealth planning & AI copilot tables and indexes
      for (const stmt of SCHEMA_V11_NEW_TABLE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }

      // 2. Idempotently add tags_json column to ledger_events for Activities Explorer batch tagging
      const ledgerCols = getTableColumns(engine, 'ledger_events')
      if (!ledgerCols.has('tags_json')) {
        engine.exec("ALTER TABLE ledger_events ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'")
      }

      // 2b. Idempotently ensure credit_cards.notes exists for manual user card notes
      ensureCreditCardNotesColumn(engine)

      // 3. Idempotently rebuild agent_analysis_reports if provider CHECK lacks 'ollama'
      const reportMetaRow = engine.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_analysis_reports'"
      )
      const currentSql = reportMetaRow?.sql ?? ''
      if (currentSql && !currentSql.includes("'ollama'")) {
        const existingCols = getTableColumns(engine, 'agent_analysis_reports')
        const indexRows = engine.all<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_analysis_reports' AND sql IS NOT NULL"
        )
        const canonicalDdl = getCanonicalCreateTableDdl('agent_analysis_reports')
        const tmpName = 'agent_analysis_reports_v11_tmp'
        const tmpDdl = canonicalDdl.replace(
          'CREATE TABLE IF NOT EXISTS agent_analysis_reports (',
          `CREATE TABLE ${tmpName} (`
        )

        engine.exec(`DROP TABLE IF EXISTS "${tmpName}"`)
        engine.exec(tmpDdl)

        const newCols = getTableColumns(engine, tmpName)
        const commonCols = [...newCols].filter((col) => existingCols.has(col))
        const colsQuoted = commonCols.map((c) => `"${c}"`).join(', ')
        engine.exec(
          `INSERT INTO "${tmpName}" (${colsQuoted}) SELECT ${colsQuoted} FROM "agent_analysis_reports"`
        )
        engine.exec('DROP TABLE "agent_analysis_reports"')
        engine.exec(`ALTER TABLE "${tmpName}" RENAME TO "agent_analysis_reports"`)
        for (const idx of indexRows) {
          engine.exec(idx.sql)
        }
        engine.exec(
          'CREATE INDEX IF NOT EXISTS idx_agent_reports_created ON agent_analysis_reports(created_at DESC);'
        )
        engine.exec(
          'CREATE INDEX IF NOT EXISTS idx_agent_reports_lens_date ON agent_analysis_reports(strategy_lens, as_of_date DESC);'
        )
      }
    }
  }
]

export interface RunMigrationsOptions {
  preMigrationDir: string
  targetVersion?: number
  migrations?: readonly MigrationStep[]
  now?: Date
}

export interface RunMigrationsResult {
  migrated: boolean
  fromVersion: number
  toVersion: number
  preMigrationBackupPath: string | null
}

/**
 * Initializes a brand-new database with the full Spec V2.2 v1 schema and canonical app_meta.
 * MUST ONLY be called when pre-init guard has proven ZERO .db/-wal/-shm/-journal files exist!
 */
export function initializeFreshDatabase(
  engine: SqliteEngine,
  options: InitializeFreshDatabaseOptions
): void {
  const baseCurrency: CurrencyCode = options.baseCurrency ?? 'CNY'
  const nowIso = options.nowIso ?? new Date().toISOString()
  const seedDefaultGroups = options.seedDefaultGroups ?? true

  const initialSettings: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    baseCurrency,
    displayCurrency: baseCurrency === 'USD' || baseCurrency === 'HKD' ? baseCurrency : 'CNY',
    activeProfile: options.profile
  }

  engine.transaction(() => {
    for (const stmt of SCHEMA_LATEST_DDL_STATEMENTS) {
      engine.exec(stmt)
    }

    const upsertMeta = engine.prepare(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    upsertMeta.run(META_KEYS.APP_ID, JSON.stringify(APP_ID), nowIso)
    upsertMeta.run(META_KEYS.SCHEMA_VERSION, JSON.stringify(CURRENT_SCHEMA_VERSION), nowIso)
    upsertMeta.run(META_KEYS.SYNC_PROTOCOL_VERSION, JSON.stringify(SYNC_PROTOCOL_VERSION), nowIso)
    upsertMeta.run(META_KEYS.RULES_VERSION, JSON.stringify(RULES_VERSION), nowIso)
    upsertMeta.run(META_KEYS.LEDGER_ID, JSON.stringify(crypto.randomBytes(32).toString('hex')), nowIso)
    upsertMeta.run(META_KEYS.VALUATION_TIMEZONE, JSON.stringify('Asia/Shanghai'), nowIso)
    upsertMeta.run(META_KEYS.PROFILE, JSON.stringify(options.profile), nowIso)
    upsertMeta.run(META_KEYS.BASE_CURRENCY, JSON.stringify(baseCurrency), nowIso)
    upsertMeta.run(META_KEYS.SETTINGS, JSON.stringify(initialSettings), nowIso)
    upsertMeta.run(META_KEYS.CREATED_AT, JSON.stringify(nowIso), nowIso)
    upsertMeta.run(META_KEYS.LEDGER_GENERATION, JSON.stringify(1), nowIso)

    if (seedDefaultGroups) {
      engine.run(
        `INSERT OR IGNORE INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
         VALUES ('grp-default-invest', '默认投资组合', 'investment', '#2563EB', 1, 1)`
      )
      engine.run(
        `INSERT OR IGNORE INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
         VALUES ('grp-family-assets', '个人非投资资产', 'net_worth_only', '#64748B', 2, 0)`
      )
    }

    seedBuiltinBenchmarks(engine)
    seedBuiltinTaxonomies(engine)
    seedBuiltinIntelFeeds(engine, nowIso)
  })
}

export function readDatabaseMetadata(engine: SqliteEngine): DatabaseMetadata {
  const rows = engine.all<{ key: string; value_json: string }>('SELECT key, value_json FROM app_meta')
  const map = new Map(rows.map((r) => [r.key, r.value_json]))

  const parse = (key: string): unknown => {
    const raw = map.get(key)
    if (raw === undefined) return null
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }

  const rawAppId = parse(META_KEYS.APP_ID)
  const rawVersion = parse(META_KEYS.SCHEMA_VERSION)
  const rawProfile = parse(META_KEYS.PROFILE)
  const rawBase = parse(META_KEYS.BASE_CURRENCY)

  return {
    appId: typeof rawAppId === 'string' ? rawAppId : null,
    schemaVersion: typeof rawVersion === 'number' && Number.isInteger(rawVersion) ? rawVersion : null,
    profile: rawProfile === 'real' || rawProfile === 'demo' ? rawProfile : null,
    baseCurrency: typeof rawBase === 'string' ? (rawBase as CurrencyCode) : null
  }
}

/**
 * Synchronously runs versioned schema migrations ONLY on an already verified healthy database.
 * Always writes an isolated `VACUUM INTO` snapshot into the profile's pre-migration directory
 * before mutating schema.
 */
export function runMigrationsIfNeededSync(
  engine: SqliteEngine,
  options: RunMigrationsOptions
): RunMigrationsResult {
  const targetVersion = options.targetVersion ?? CURRENT_SCHEMA_VERSION
  const migrations = options.migrations ?? BUILTIN_MIGRATIONS
  const now = options.now ?? new Date()

  const meta = readDatabaseMetadata(engine)
  if (meta.schemaVersion === null || meta.schemaVersion < 1) {
    throw new DbEngineError(
      'DB_READONLY_CORRUPTED',
      `Cannot migrate database with missing/invalid schema_version: ${String(meta.schemaVersion)}`
    )
  }

  if (meta.schemaVersion > targetVersion) {
    throw new DbEngineError(
      'DB_SCHEMA_TOO_NEW',
      `Database schema version ${meta.schemaVersion} is newer than supported version ${targetVersion}`
    )
  }

  if (meta.schemaVersion === targetVersion) {
    if (!engine.isFrozenReadOnly()) {
      for (const stmt of REALTIME_TRANSLATION_CACHE_DDL_STATEMENTS) {
        engine.exec(stmt)
      }
      ensureCreditCardNotesColumn(engine)
    }
    return {
      migrated: false,
      fromVersion: meta.schemaVersion,
      toVersion: targetVersion,
      preMigrationBackupPath: null
    }
  }

  // Create verified isolated pre-migration rollback snapshot BEFORE running any DDL/DML
  const preBackup = createVerifiedBackupSync(engine, options.preMigrationDir, 'pre_migration', {
    preMigrationFromVersion: meta.schemaVersion,
    now,
    maxSchemaVersion: Math.max(CURRENT_SCHEMA_VERSION, targetVersion),
    expectedProfile: meta.profile ?? undefined
  })

  let currentVersion = meta.schemaVersion
  while (currentVersion < targetVersion) {
    const step = migrations.find(
      (m) => m.fromVersion === currentVersion && m.toVersion === currentVersion + 1
    )
    if (!step) {
      throw new DbEngineError(
        'INTERNAL_ERROR',
        `Missing migration step from schema v${currentVersion} to v${currentVersion + 1}`
      )
    }

    const updatedAt = now.toISOString()
    if (step.disableForeignKeys) {
      engine.exec('PRAGMA foreign_keys = OFF')
    }
    try {
      engine.transaction(() => {
        step.up(engine)
        engine.run(
          `UPDATE app_meta SET value_json = ?, updated_at = ? WHERE key = ?`,
          JSON.stringify(step.toVersion),
          updatedAt,
          META_KEYS.SCHEMA_VERSION
        )
        const settingsRow = engine.get<{ value_json: string }>(
          'SELECT value_json FROM app_meta WHERE key = ?',
          META_KEYS.SETTINGS
        )
        if (settingsRow) {
          try {
            const parsed = JSON.parse(settingsRow.value_json) as Record<string, unknown>
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              parsed.schemaVersion = step.toVersion
              engine.run(
                `UPDATE app_meta SET value_json = ?, updated_at = ? WHERE key = ?`,
                JSON.stringify(parsed),
                updatedAt,
                META_KEYS.SETTINGS
              )
            }
          } catch {
            // leave malformed settings untouched for higher-level normalization
          }
        }

        // Validate DB structural integrity and foreign-key invariants BEFORE final COMMIT
        // so any violation triggers an automatic ROLLBACK leaving the prior schema untouched.
        const ic = engine.pragmaIntegrityCheck()
        if (!ic.ok) {
          throw new DbEngineError(
            'DB_READONLY_CORRUPTED',
            `Integrity check failed after migration to v${step.toVersion}: ${ic.messages.join('; ')}`
          )
        }
        const fk = engine.pragmaForeignKeyCheck()
        if (!fk.ok) {
          throw new DbEngineError(
            'DB_READONLY_CORRUPTED',
            `Foreign key check failed after migration to v${step.toVersion} (${fk.violations.length} violations)`
          )
        }
      })
    } finally {
      if (step.disableForeignKeys) {
        engine.exec('PRAGMA foreign_keys = ON')
      }
    }

    currentVersion = step.toVersion
  }

  if (!engine.isFrozenReadOnly()) {
    for (const stmt of REALTIME_TRANSLATION_CACHE_DDL_STATEMENTS) {
      engine.exec(stmt)
    }
    ensureCreditCardNotesColumn(engine)
  }

  return {
    migrated: true,
    fromVersion: meta.schemaVersion,
    toVersion: currentVersion,
    preMigrationBackupPath: preBackup.fullPath
  }
}

/**
 * Runs versioned schema migrations ONLY on an already verified healthy database.
 * Always writes an isolated `VACUUM INTO` snapshot into `backups/pre-migration/` before mutating schema.
 */
export async function runMigrationsIfNeeded(
  engine: SqliteEngine,
  options: RunMigrationsOptions
): Promise<RunMigrationsResult> {
  return runMigrationsIfNeededSync(engine, options)
}
