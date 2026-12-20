import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  CurrencyCode,
  InstrumentType,
  Market,
  MarketCacheStatus,
  MarketCacheSymbolMeta,
  OhlcvAdjustmentMode,
  OhlcvBarRecord
} from '../../shared/types/domain'

export const MARKET_CACHE_SCHEMA_VERSION = 1 as const

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ADJ_MODE_PRIORITY: readonly OhlcvAdjustmentMode[] = ['qfq', 'none', 'hfq']
const INDEX_CACHE_SYMBOL_PREFIX = 'IDX:'

export interface MarketCacheDbOptions {
  nowProvider?: () => Date
  /** When true, defers opening/creating SQLite file until first read/write (keeps startup non-blocking). */
  lazyOpen?: boolean
}

export interface GetMarketCacheBarsInput {
  market: Market
  symbol: string
  adjMode?: OhlcvAdjustmentMode
  instrumentType?: InstrumentType
  limit?: number
  fromDate?: string
  toDate?: string
}

export interface UpsertMarketCacheBarsMeta {
  market?: Market
  symbol?: string
  adjMode?: OhlcvAdjustmentMode
  instrumentType?: InstrumentType
  source?: string | null
  lastError?: string | null
}

export interface AddTradingDaysResult {
  targetDate: string
  calendarMode: 'trading_day' | 'calendar_day'
}

function normalizeCacheSymbol(symbol: string): string {
  return symbol.trim().toUpperCase()
}

function toStorageCacheSymbol(symbol: string, instrumentType?: InstrumentType): string {
  const normalized = normalizeCacheSymbol(symbol)
  if (normalized.length === 0) return ''
  if (
    instrumentType === 'index' &&
    !normalized.startsWith('^') &&
    !normalized.startsWith(INDEX_CACHE_SYMBOL_PREFIX)
  ) {
    return `${INDEX_CACHE_SYMBOL_PREFIX}${normalized}`
  }
  return normalized
}

function fromStorageCacheSymbol(storedSymbol: string): {
  symbol: string
  isIndexNamespace: boolean
} {
  if (storedSymbol.startsWith(INDEX_CACHE_SYMBOL_PREFIX)) {
    return {
      symbol: storedSymbol.slice(INDEX_CACHE_SYMBOL_PREFIX.length),
      isIndexNamespace: true
    }
  }
  return { symbol: storedSymbol, isIndexNamespace: false }
}

function isValidIsoDate(dateStr: string): boolean {
  if (!ISO_DATE_RE.test(dateStr)) return false
  const dt = parseIsoDateUtc(dateStr)
  return dt !== null
}

function parseIsoDateUtc(isoDate: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim())
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return dt
}

function formatIsoDateUtc(dt: Date): string {
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function isWeekendUtc(dt: Date): boolean {
  const dow = dt.getUTCDay()
  return dow === 0 || dow === 6
}

function calendarDaysBetween(startIso: string, endIso: string): number {
  const s = parseIsoDateUtc(startIso)
  const e = parseIsoDateUtc(endIso)
  if (!s || !e) return Number.POSITIVE_INFINITY
  return Math.round((e.getTime() - s.getTime()) / 86_400_000)
}

function stepWeekdayTradingDays(startDate: string, tradingDays: number): string {
  const parsed = parseIsoDateUtc(startDate)
  if (!parsed) {
    throw new Error(`Invalid ISO startDate for addTradingDays: ${startDate}`)
  }

  const dt = new Date(parsed.getTime())
  const days = Math.max(0, Math.trunc(tradingDays))

  if (days === 0) {
    while (isWeekendUtc(dt)) {
      dt.setUTCDate(dt.getUTCDate() + 1)
    }
    return formatIsoDateUtc(dt)
  }

  let remaining = days
  while (remaining > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1)
    if (!isWeekendUtc(dt)) {
      remaining -= 1
    }
  }
  return formatIsoDateUtc(dt)
}

function safeFileSizeBytes(filePath: string): number {
  try {
    const stat = fs.statSync(filePath)
    return stat.isFile() ? stat.size : 0
  } catch {
    return 0
  }
}

function removeCacheCompanionFiles(dbPath: string): void {
  if (dbPath === ':memory:') return
  const companions = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]
  for (const filePath of companions) {
    if (!fs.existsSync(filePath)) continue
    try {
      fs.rmSync(filePath, { force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // Fallback: move corrupt cache file aside inside same cache dir and unlink best-effort
      try {
        const aside = `${filePath}.corrupt-${Date.now()}`
        fs.renameSync(filePath, aside)
        fs.rmSync(aside, { force: true, maxRetries: 3, retryDelay: 20 })
      } catch {
        // Ignore best-effort cleanup failure
      }
    }
  }
}

const MARKET_CACHE_SCHEMA_V1_DDL = `
CREATE TABLE IF NOT EXISTS cache_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ohlcv_bars (
  market TEXT NOT NULL,
  symbol TEXT NOT NULL,
  adj_mode TEXT NOT NULL CHECK (adj_mode IN ('none', 'qfq', 'hfq')),
  bar_date TEXT NOT NULL,
  open_scaled INTEGER NOT NULL,
  high_scaled INTEGER NOT NULL,
  low_scaled INTEGER NOT NULL,
  close_scaled INTEGER NOT NULL,
  adj_close_scaled INTEGER,
  volume REAL,
  turnover_minor INTEGER,
  turnover_rate_pct REAL,
  bar_status TEXT NOT NULL DEFAULT 'confirmed',
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (market, symbol, adj_mode, bar_date)
);

CREATE INDEX IF NOT EXISTS idx_ohlcv_bars_lookup
  ON ohlcv_bars (market, symbol, adj_mode, bar_date DESC);

CREATE TABLE IF NOT EXISTS market_calendars (
  market TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (market, trade_date)
);

CREATE TABLE IF NOT EXISTS cache_sync_meta (
  market TEXT NOT NULL,
  symbol TEXT NOT NULL,
  adj_mode TEXT NOT NULL CHECK (adj_mode IN ('none', 'qfq', 'hfq')),
  last_bar_date TEXT,
  bar_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  source TEXT,
  last_error TEXT,
  PRIMARY KEY (market, symbol, adj_mode)
);
`

interface OhlcvBarSqlRow {
  market: Market
  symbol: string
  adj_mode: OhlcvAdjustmentMode
  bar_date: string
  open_scaled: number
  high_scaled: number
  low_scaled: number
  close_scaled: number
  adj_close_scaled: number | null
  volume: number | null
  turnover_minor: number | null
  turnover_rate_pct: number | null
  bar_status: string | null
  currency: CurrencyCode
  source: string
  fetched_at: string
}

function migrateOhlcvBarsColumns(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(ohlcv_bars)').all() as Array<{ name?: string }>
  const existing = new Set(
    columns.map((col) => col.name).filter((name): name is string => typeof name === 'string')
  )
  if (!existing.has('turnover_rate_pct')) {
    db.exec('ALTER TABLE ohlcv_bars ADD COLUMN turnover_rate_pct REAL;')
  }
  if (!existing.has('bar_status')) {
    db.exec("ALTER TABLE ohlcv_bars ADD COLUMN bar_status TEXT NOT NULL DEFAULT 'confirmed';")
  }
}

interface CacheSyncMetaSqlRow {
  market: Market
  symbol: string
  adj_mode: OhlcvAdjustmentMode
  last_bar_date: string | null
  bar_count: number
  last_synced_at: string | null
  source: string | null
  last_error: string | null
}

/**
 * Independent rebuildable SQLite cache database (`<userData>/cache/market-cache.db`) for daily
 * OHLCV candles and exchange trading calendars. Strictly isolated from user ledgers and backups;
 * automatically self-heals on corruption without ever entering read-only recovery mode.
 */
export class MarketCacheDb {
  private readonly dbPath: string
  private readonly nowProvider: () => Date
  private db: DatabaseSync | null = null
  private explicitlyClosed = false

  constructor(dbPath: string, options?: MarketCacheDbOptions) {
    this.dbPath = dbPath
    this.nowProvider = options?.nowProvider ?? (() => new Date())

    if (options?.lazyOpen !== true || dbPath === ':memory:') {
      this.ensureOpen()
    }
  }

  public isConnectionOpen(): boolean {
    return Boolean(this.db && this.db.isOpen)
  }

  private ensureOpen(): DatabaseSync {
    if (this.explicitlyClosed) {
      throw new Error('MarketCacheDb connection is closed')
    }
    if (this.db && this.db.isOpen) {
      return this.db
    }
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })
    }
    try {
      this.db = this.openAndInitialize(false)
    } catch {
      if (this.dbPath === ':memory:') {
        throw new Error('Failed to initialize in-memory MarketCacheDb')
      }
      // Self-heal: wipe ONLY corrupt cache companion files and recreate cleanly
      removeCacheCompanionFiles(this.dbPath)
      this.db = this.openAndInitialize(true)
    }
    return this.db
  }

  private nowIso(): string {
    return this.nowProvider().toISOString()
  }

  private openAndInitialize(recordRebuiltAt: boolean): DatabaseSync {
    let opened: DatabaseSync | null = null
    try {
      opened = new DatabaseSync(this.dbPath, {
        timeout: 5000,
        enableForeignKeyConstraints: true
      })

      opened.exec('PRAGMA busy_timeout = 5000;')
      opened.exec('PRAGMA foreign_keys = ON;')
      opened.exec('PRAGMA cache_size = -4000;')
      opened.exec('PRAGMA temp_store = MEMORY;')

      // Fast-path integrity probe: PRAGMA quick_check(1), escalating to full integrity_check only on anomaly
      const quickRows = opened.prepare('PRAGMA quick_check(1)').all() as Array<{
        quick_check?: string
      }>
      const quickMsgs = quickRows
        .map((r) => (typeof r.quick_check === 'string' ? r.quick_check : String(r)))
        .filter((m) => m.length > 0)
      if (quickMsgs.length !== 1 || quickMsgs[0].toLowerCase() !== 'ok') {
        const checkRows = opened.prepare('PRAGMA integrity_check').all() as Array<{
          integrity_check?: string
        }>
        const messages = checkRows
          .map((r) => (typeof r.integrity_check === 'string' ? r.integrity_check : String(r)))
          .filter((m) => m.length > 0)
        if (messages.length !== 1 || messages[0].toLowerCase() !== 'ok') {
          throw new Error(`Market cache integrity_check failed: ${messages.join('; ')}`)
        }
      }

      if (this.dbPath !== ':memory:') {
        opened.exec('PRAGMA journal_mode = WAL;')
        opened.exec('PRAGMA journal_size_limit = 4194304;')
      }
      opened.exec('PRAGMA synchronous = NORMAL;')

      // Validate schema version if cache_meta already exists
      let existingVerMatched = false
      let hasCreatedAt = false
      const metaTable = opened
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cache_meta'")
        .get() as { name?: string } | undefined
      if (metaTable?.name === 'cache_meta') {
        const verRow = opened
          .prepare("SELECT value FROM cache_meta WHERE key = 'schema_version'")
          .get() as { value?: string } | undefined
        if (verRow?.value !== undefined) {
          const parsedVer = Number.parseInt(verRow.value, 10)
          if (!Number.isInteger(parsedVer) || parsedVer <= 0 || parsedVer > MARKET_CACHE_SCHEMA_VERSION) {
            throw new Error(`Unsupported market cache schema_version: ${verRow.value}`)
          }
          existingVerMatched = parsedVer === MARKET_CACHE_SCHEMA_VERSION
        }
        const createdRow = opened
          .prepare("SELECT value FROM cache_meta WHERE key = 'created_at'")
          .get() as { value?: string } | undefined
        hasCreatedAt = Boolean(createdRow?.value)
      }

      opened.exec(MARKET_CACHE_SCHEMA_V1_DDL)
      migrateOhlcvBarsColumns(opened)

      if (!existingVerMatched || !hasCreatedAt || recordRebuiltAt) {
        const now = this.nowIso()
        if (!existingVerMatched) {
          opened
            .prepare(
              `INSERT INTO cache_meta (key, value, updated_at)
               VALUES ('schema_version', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .run(String(MARKET_CACHE_SCHEMA_VERSION), now)
        }
        if (!hasCreatedAt) {
          opened
            .prepare(
              `INSERT OR IGNORE INTO cache_meta (key, value, updated_at)
               VALUES ('created_at', ?, ?)`
            )
            .run(now, now)
        }
        if (recordRebuiltAt) {
          opened
            .prepare(
              `INSERT INTO cache_meta (key, value, updated_at)
               VALUES ('rebuilt_at', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .run(now, now)
        }
      }

      return opened
    } catch (err) {
      if (opened && opened.isOpen) {
        try {
          opened.close()
        } catch {
          // ignore close error on failed init
        }
      }
      throw err
    }
  }

  private assertOpen(): DatabaseSync {
    return this.ensureOpen()
  }

  private resolveEffectiveAdjMode(
    market: Market,
    symbol: string,
    requestedAdjMode?: OhlcvAdjustmentMode
  ): OhlcvAdjustmentMode | null {
    if (requestedAdjMode) return requestedAdjMode
    const db = this.ensureOpen()
    const rows = db
      .prepare('SELECT DISTINCT adj_mode FROM ohlcv_bars WHERE market = ? AND symbol = ?')
      .all(market, symbol) as Array<{ adj_mode: OhlcvAdjustmentMode }>
    if (rows.length === 0) return null
    const available = new Set(rows.map((r) => r.adj_mode))
    for (const candidate of ADJ_MODE_PRIORITY) {
      if (available.has(candidate)) return candidate
    }
    return rows[0].adj_mode
  }

  public getBars(input: GetMarketCacheBarsInput): OhlcvBarRecord[] {
    const db = this.assertOpen()
    const storageSymbol = toStorageCacheSymbol(input.symbol, input.instrumentType)
    if (storageSymbol.length === 0) return []

    const adjMode = this.resolveEffectiveAdjMode(input.market, storageSymbol, input.adjMode)
    if (!adjMode) return []

    const clauses: string[] = ['market = ?', 'symbol = ?', 'adj_mode = ?']
    const params: Array<string | number> = [input.market, storageSymbol, adjMode]

    if (input.fromDate && isValidIsoDate(input.fromDate)) {
      clauses.push('bar_date >= ?')
      params.push(input.fromDate)
    }
    if (input.toDate && isValidIsoDate(input.toDate)) {
      clauses.push('bar_date <= ?')
      params.push(input.toDate)
    }

    const whereSql = clauses.join(' AND ')
    const hasLimit =
      typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0

    let rows: OhlcvBarSqlRow[]
    if (hasLimit) {
      const limitInt = Math.trunc(input.limit!)
      rows = db
        .prepare(
          `SELECT market, symbol, adj_mode, bar_date, open_scaled, high_scaled, low_scaled,
                  close_scaled, adj_close_scaled, volume, turnover_minor, turnover_rate_pct,
                  bar_status, currency, source, fetched_at
           FROM ohlcv_bars
           WHERE ${whereSql}
           ORDER BY bar_date DESC
           LIMIT ?`
        )
        .all(...params, limitInt) as unknown as OhlcvBarSqlRow[]
      rows.reverse()
    } else {
      rows = db
        .prepare(
          `SELECT market, symbol, adj_mode, bar_date, open_scaled, high_scaled, low_scaled,
                  close_scaled, adj_close_scaled, volume, turnover_minor, turnover_rate_pct,
                  bar_status, currency, source, fetched_at
           FROM ohlcv_bars
           WHERE ${whereSql}
           ORDER BY bar_date ASC`
        )
        .all(...params) as unknown as OhlcvBarSqlRow[]
    }

    return rows.map((row) => {
      const decoded = fromStorageCacheSymbol(row.symbol)
      const turnoverRatePct =
        row.turnover_rate_pct !== null &&
        row.turnover_rate_pct !== undefined &&
        Number.isFinite(row.turnover_rate_pct) &&
        row.turnover_rate_pct >= 0
          ? row.turnover_rate_pct
          : null
      const barStatus: 'confirmed' | 'provisional' =
        row.bar_status === 'provisional' ? 'provisional' : 'confirmed'

      const record: OhlcvBarRecord = {
        market: row.market,
        symbol: decoded.symbol,
        adjMode: row.adj_mode,
        barDate: row.bar_date,
        openScaled: row.open_scaled,
        highScaled: row.high_scaled,
        lowScaled: row.low_scaled,
        closeScaled: row.close_scaled,
        adjCloseScaled: row.adj_close_scaled,
        volume: row.volume,
        turnoverMinor: row.turnover_minor,
        turnoverRatePct,
        barStatus,
        currency: row.currency,
        source: row.source,
        fetchedAt: row.fetched_at
      }

      if (decoded.isIndexNamespace || input.instrumentType === 'index' || decoded.symbol.startsWith('^')) {
        record.instrumentType = 'index'
      } else if (input.instrumentType) {
        record.instrumentType = input.instrumentType
      }

      return record
    })
  }

  public getBarStats(
    input: Pick<GetMarketCacheBarsInput, 'market' | 'symbol' | 'adjMode' | 'instrumentType'>
  ): { count: number; latestBarDate: string | null } {
    const db = this.assertOpen()
    const storageSymbol = toStorageCacheSymbol(input.symbol, input.instrumentType)
    if (storageSymbol.length === 0) return { count: 0, latestBarDate: null }

    const adjMode = this.resolveEffectiveAdjMode(input.market, storageSymbol, input.adjMode)
    if (!adjMode) return { count: 0, latestBarDate: null }

    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt, MAX(bar_date) AS max_date
         FROM ohlcv_bars
         WHERE market = ? AND symbol = ? AND adj_mode = ?`
      )
      .get(input.market, storageSymbol, adjMode) as
      | { cnt?: number; max_date?: string | null }
      | undefined

    return {
      count: typeof row?.cnt === 'number' ? row.cnt : 0,
      latestBarDate: typeof row?.max_date === 'string' ? row.max_date : null
    }
  }

  public getSyncMeta(
    market: Market,
    symbol: string,
    adjMode?: OhlcvAdjustmentMode,
    instrumentType?: InstrumentType
  ): MarketCacheSymbolMeta | null {
    const db = this.assertOpen()
    const storageSymbol = toStorageCacheSymbol(symbol, instrumentType)
    if (storageSymbol.length === 0) return null

    const row = adjMode
      ? (db
          .prepare(
            `SELECT market, symbol, adj_mode, last_bar_date, bar_count, last_synced_at, source, last_error
             FROM cache_sync_meta
             WHERE market = ? AND symbol = ? AND adj_mode = ?`
          )
          .get(market, storageSymbol, adjMode) as CacheSyncMetaSqlRow | undefined)
      : (db
          .prepare(
            `SELECT market, symbol, adj_mode, last_bar_date, bar_count, last_synced_at, source, last_error
             FROM cache_sync_meta
             WHERE market = ? AND symbol = ?
             ORDER BY CASE adj_mode WHEN 'qfq' THEN 0 WHEN 'none' THEN 1 ELSE 2 END ASC
             LIMIT 1`
          )
          .get(market, storageSymbol) as CacheSyncMetaSqlRow | undefined)

    if (!row) return null
    return {
      market: row.market,
      symbol: fromStorageCacheSymbol(row.symbol).symbol,
      adjMode: row.adj_mode,
      lastBarDate: row.last_bar_date,
      barCount: row.bar_count,
      lastSyncedAt: row.last_synced_at,
      source: row.source,
      lastError: row.last_error
    }
  }

  public upsertBars(bars: readonly OhlcvBarRecord[], meta?: UpsertMarketCacheBarsMeta): number {
    const db = this.assertOpen()
    const now = this.nowIso()

    const upsertBarStmt = db.prepare(
      `INSERT INTO ohlcv_bars (
         market, symbol, adj_mode, bar_date,
         open_scaled, high_scaled, low_scaled, close_scaled, adj_close_scaled,
         volume, turnover_minor, turnover_rate_pct, bar_status, currency, source, fetched_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(market, symbol, adj_mode, bar_date) DO UPDATE SET
         open_scaled = excluded.open_scaled,
         high_scaled = excluded.high_scaled,
         low_scaled = excluded.low_scaled,
         close_scaled = excluded.close_scaled,
         adj_close_scaled = excluded.adj_close_scaled,
         volume = excluded.volume,
         turnover_minor = excluded.turnover_minor,
         turnover_rate_pct = excluded.turnover_rate_pct,
         bar_status = excluded.bar_status,
         currency = excluded.currency,
         source = excluded.source,
         fetched_at = excluded.fetched_at`
    )

    const upsertCalStmt = db.prepare(
      `INSERT INTO market_calendars (market, trade_date, source, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(market, trade_date) DO UPDATE SET
         source = excluded.source,
         updated_at = excluded.updated_at`
    )

    const statsStmt = db.prepare(
      `SELECT COUNT(*) AS cnt, MAX(bar_date) AS max_date
       FROM ohlcv_bars
       WHERE market = ? AND symbol = ? AND adj_mode = ?`
    )

    const upsertMetaStmt = db.prepare(
      `INSERT INTO cache_sync_meta (
         market, symbol, adj_mode, last_bar_date, bar_count, last_synced_at, source, last_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(market, symbol, adj_mode) DO UPDATE SET
         last_bar_date = excluded.last_bar_date,
         bar_count = excluded.bar_count,
         last_synced_at = excluded.last_synced_at,
         source = COALESCE(excluded.source, cache_sync_meta.source),
         last_error = excluded.last_error`
    )

    const affectedGroups = new Map<
      string,
      { market: Market; symbol: string; adjMode: OhlcvAdjustmentMode; source: string | null }
    >()
    const calendarEntries = new Map<string, { market: Market; tradeDate: string; source: string }>()

    let upsertedCount = 0

    db.exec('BEGIN IMMEDIATE')
    try {
      for (const bar of bars) {
        const effectiveInstrumentType = bar.instrumentType ?? meta?.instrumentType
        const symbol = toStorageCacheSymbol(bar.symbol, effectiveInstrumentType)
        if (symbol.length === 0 || !isValidIsoDate(bar.barDate)) continue
        if (
          !Number.isSafeInteger(bar.openScaled) ||
          !Number.isSafeInteger(bar.highScaled) ||
          !Number.isSafeInteger(bar.lowScaled) ||
          !Number.isSafeInteger(bar.closeScaled) ||
          bar.closeScaled <= 0
        ) {
          continue
        }

        const volume =
          bar.volume !== null && Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : null
        const turnoverMinor =
          bar.turnoverMinor !== null && Number.isSafeInteger(bar.turnoverMinor)
            ? bar.turnoverMinor
            : null
        const turnoverRatePct =
          bar.turnoverRatePct !== null &&
          bar.turnoverRatePct !== undefined &&
          Number.isFinite(bar.turnoverRatePct) &&
          bar.turnoverRatePct >= 0
            ? bar.turnoverRatePct
            : null
        const barStatus: 'confirmed' | 'provisional' =
          bar.barStatus === 'provisional' ? 'provisional' : 'confirmed'
        const adjCloseScaled =
          bar.adjCloseScaled !== null &&
          Number.isSafeInteger(bar.adjCloseScaled) &&
          bar.adjCloseScaled > 0
            ? bar.adjCloseScaled
            : null
        const source = bar.source || meta?.source || 'unknown'
        const fetchedAt = bar.fetchedAt || now

        upsertBarStmt.run(
          bar.market,
          symbol,
          bar.adjMode,
          bar.barDate,
          bar.openScaled,
          bar.highScaled,
          bar.lowScaled,
          bar.closeScaled,
          adjCloseScaled,
          volume,
          turnoverMinor,
          turnoverRatePct,
          barStatus,
          bar.currency,
          source,
          fetchedAt
        )
        upsertedCount += 1

        const groupKey = `${bar.market}|${symbol}|${bar.adjMode}`
        affectedGroups.set(groupKey, {
          market: bar.market,
          symbol,
          adjMode: bar.adjMode,
          source: meta?.source ?? source
        })

        const calKey = `${bar.market}|${bar.barDate}`
        calendarEntries.set(calKey, {
          market: bar.market,
          tradeDate: bar.barDate,
          source
        })
      }

      for (const cal of calendarEntries.values()) {
        upsertCalStmt.run(cal.market, cal.tradeDate, cal.source, now)
      }

      if (affectedGroups.size === 0 && meta?.market && meta?.symbol) {
        const normalizedSym = toStorageCacheSymbol(meta.symbol, meta.instrumentType)
        if (normalizedSym.length > 0) {
          const adjMode = meta.adjMode ?? 'qfq'
          affectedGroups.set(`${meta.market}|${normalizedSym}|${adjMode}`, {
            market: meta.market,
            symbol: normalizedSym,
            adjMode,
            source: meta.source ?? null
          })
        }
      }

      for (const group of affectedGroups.values()) {
        const stats = statsStmt.get(group.market, group.symbol, group.adjMode) as
          | { cnt?: number; max_date?: string | null }
          | undefined
        upsertMetaStmt.run(
          group.market,
          group.symbol,
          group.adjMode,
          stats?.max_date ?? null,
          stats?.cnt ?? 0,
          now,
          group.source,
          meta?.lastError ?? null
        )
      }

      db.exec('COMMIT')
    } catch (err) {
      if (db.isTransaction) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // ignore rollback error
        }
      }
      throw err
    }

    return upsertedCount
  }

  public recordCalendarDates(market: Market, dates: readonly string[], source: string): void {
    const db = this.assertOpen()
    const validDates = Array.from(new Set(dates.map((d) => d.trim()).filter(isValidIsoDate)))
    if (validDates.length === 0) return

    const now = this.nowIso()
    const resolvedSource = source.trim() || 'manual'
    const stmt = db.prepare(
      `INSERT INTO market_calendars (market, trade_date, source, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(market, trade_date) DO UPDATE SET
         source = excluded.source,
         updated_at = excluded.updated_at`
    )

    db.exec('BEGIN IMMEDIATE')
    try {
      for (const tradeDate of validDates) {
        stmt.run(market, tradeDate, resolvedSource, now)
      }
      db.exec('COMMIT')
    } catch (err) {
      if (db.isTransaction) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // ignore rollback error
        }
      }
      throw err
    }
  }

  public addTradingDays(
    market: Market,
    startDate: string,
    tradingDays: number
  ): AddTradingDaysResult {
    const db = this.assertOpen()
    const days = Math.max(0, Math.trunc(tradingDays))
    if (!isValidIsoDate(startDate)) {
      throw new Error(`Invalid ISO startDate for addTradingDays: ${startDate}`)
    }

    if (days === 0) {
      const startDt = parseIsoDateUtc(startDate)!
      if (!isWeekendUtc(startDt)) {
        return { targetDate: startDate, calendarMode: 'trading_day' }
      }
      return {
        targetDate: stepWeekdayTradingDays(startDate, 0),
        calendarMode: 'trading_day'
      }
    }

    const futureRows = db
      .prepare(
        `SELECT trade_date
         FROM market_calendars
         WHERE market = ? AND trade_date > ?
         ORDER BY trade_date ASC
         LIMIT ?`
      )
      .all(market, startDate, days) as Array<{ trade_date: string }>

    if (futureRows.length === days) {
      const candidate = futureRows[days - 1].trade_date
      const candidateDt = parseIsoDateUtc(candidate)
      // Guard against sparse/gappy cached dates (allow generous holiday buffer: 1.8x + 14 cal days)
      const maxSpanCalendarDays = Math.ceil(days * 1.8) + 14
      const span = calendarDaysBetween(startDate, candidate)
      if (candidateDt && !isWeekendUtc(candidateDt) && span > 0 && span <= maxSpanCalendarDays) {
        return {
          targetDate: candidate,
          calendarMode: 'trading_day'
        }
      }
    }

    return {
      targetDate: stepWeekdayTradingDays(startDate, days),
      calendarMode: 'trading_day'
    }
  }

  public getStatus(): MarketCacheStatus {
    if (this.explicitlyClosed) {
      return {
        healthy: false,
        schemaVersion: MARKET_CACHE_SCHEMA_VERSION,
        symbolCount: 0,
        totalBars: 0,
        calendarDaysCount: 0,
        cacheSizeBytes: this.dbPath === ':memory:' ? 0 : safeFileSizeBytes(this.dbPath),
        walSizeBytes: this.dbPath === ':memory:' ? 0 : safeFileSizeBytes(`${this.dbPath}-wal`),
        latestSyncedAt: null,
        rebuiltAt: null,
        symbols: []
      }
    }
    const db = this.ensureOpen()

    const totalBarsRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM ohlcv_bars')
      .get() as { cnt?: number } | undefined
    const symbolCountRow = db
      .prepare("SELECT COUNT(DISTINCT market || ':' || symbol) AS cnt FROM ohlcv_bars")
      .get() as { cnt?: number } | undefined
    const calCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM market_calendars')
      .get() as { cnt?: number } | undefined
    const latestSyncRow = db
      .prepare('SELECT MAX(last_synced_at) AS latest FROM cache_sync_meta')
      .get() as { latest?: string | null } | undefined
    const rebuiltRow = db
      .prepare("SELECT value FROM cache_meta WHERE key = 'rebuilt_at'")
      .get() as { value?: string } | undefined

    const metaRows = db
      .prepare(
        `SELECT market, symbol, adj_mode, last_bar_date, bar_count, last_synced_at, source, last_error
         FROM cache_sync_meta
         ORDER BY last_synced_at DESC, market ASC, symbol ASC`
      )
      .all() as unknown as CacheSyncMetaSqlRow[]

    const symbols: MarketCacheSymbolMeta[] = metaRows.map((row) => ({
      market: row.market,
      symbol: row.symbol,
      adjMode: row.adj_mode,
      lastBarDate: row.last_bar_date,
      barCount: row.bar_count,
      lastSyncedAt: row.last_synced_at,
      source: row.source,
      lastError: row.last_error
    }))

    return {
      healthy: true,
      schemaVersion: MARKET_CACHE_SCHEMA_VERSION,
      symbolCount: symbolCountRow?.cnt ?? 0,
      totalBars: totalBarsRow?.cnt ?? 0,
      calendarDaysCount: calCountRow?.cnt ?? 0,
      cacheSizeBytes: this.dbPath === ':memory:' ? 0 : safeFileSizeBytes(this.dbPath),
      walSizeBytes: this.dbPath === ':memory:' ? 0 : safeFileSizeBytes(`${this.dbPath}-wal`),
      latestSyncedAt: latestSyncRow?.latest ?? null,
      rebuiltAt: rebuiltRow?.value ?? null,
      symbols
    }
  }

  public shrinkMemoryIfOpen(): void {
    if (this.db && this.db.isOpen) {
      try {
        this.db.exec('PRAGMA shrink_memory;')
      } catch {
        // Best-effort memory release
      }
    }
  }

  public rebuild(): MarketCacheStatus {
    this.close()
    this.explicitlyClosed = false
    if (this.dbPath !== ':memory:') {
      removeCacheCompanionFiles(this.dbPath)
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })
    }
    this.db = this.openAndInitialize(true)
    return this.getStatus()
  }

  public close(): void {
    this.explicitlyClosed = true
    if (this.db && this.db.isOpen) {
      this.db.close()
    }
  }
}
