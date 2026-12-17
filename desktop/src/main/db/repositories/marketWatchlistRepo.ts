// Modular Market Watchlist & Comparison-Pool Repository (Round 5 Batch 1).
// Strictly separates `'watchlist'`, `'comparison'`, and `'radar_pin'` pools inside
// `market_watchlists` so unheld comparison funds NEVER pollute held-portfolio relevance.
// Strictly modular — ZERO lines added to portfolioRepo.ts.

import crypto from 'node:crypto'
import type { CurrencyCode, Market } from '../../../shared/types/domain'
import type { MarketWatchlistPersistedRecord } from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'

export type MarketWatchlistKind = MarketWatchlistPersistedRecord['listKind']

export interface UpsertMarketWatchlistInput {
  id?: string
  listKind?: MarketWatchlistKind
  symbol: string
  market: Market
  displayName: string
  currency: CurrencyCode
  sortOrder?: number
  tags?: string[]
  note?: string | null
}

interface RawMarketWatchlistRow {
  id: string
  list_kind: MarketWatchlistKind
  symbol: string
  market: Market
  display_name: string
  currency: CurrencyCode
  sort_order: number
  tags_json: string
  note: string | null
  created_at: string
  updated_at: string
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export class MarketWatchlistRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date

  constructor(
    engine: SqliteEngine,
    options?: { writeGate?: RepositoryWriteGate; nowProvider?: () => Date }
  ) {
    this.engine = engine
    this.writeGate = options?.writeGate
    this.nowProvider = options?.nowProvider ?? (() => new Date())
    this.ensureSchema()
  }

  private ensureSchema(): void {
    if (this.engine.isFrozenReadOnly()) return
    this.engine.exec(`
      CREATE TABLE IF NOT EXISTS market_watchlists (
        id TEXT PRIMARY KEY,
        list_kind TEXT NOT NULL DEFAULT 'watchlist' CHECK (list_kind IN ('watchlist', 'comparison', 'radar_pin')),
        symbol TEXT NOT NULL,
        market TEXT NOT NULL,
        display_name TEXT NOT NULL,
        currency TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
        tags_json TEXT NOT NULL DEFAULT '[]',
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (list_kind, market, symbol)
      );
    `)
    this.engine.exec(
      'CREATE INDEX IF NOT EXISTS idx_market_watchlists_kind_sort ON market_watchlists(list_kind, sort_order ASC);'
    )
  }

  private mapRow(r: RawMarketWatchlistRow): MarketWatchlistPersistedRecord {
    return {
      id: r.id,
      listKind: r.list_kind,
      symbol: r.symbol,
      market: r.market,
      displayName: r.display_name,
      currency: r.currency,
      sortOrder: r.sort_order,
      tags: parseTags(r.tags_json),
      note: r.note,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }
  }

  public listItems(listKind?: MarketWatchlistKind): MarketWatchlistPersistedRecord[] {
    const rows = listKind
      ? this.engine.all<RawMarketWatchlistRow>(
          'SELECT * FROM market_watchlists WHERE list_kind = ? ORDER BY sort_order ASC, symbol ASC',
          listKind
        )
      : this.engine.all<RawMarketWatchlistRow>(
          'SELECT * FROM market_watchlists ORDER BY list_kind ASC, sort_order ASC, symbol ASC'
        )
    return rows.map((r) => this.mapRow(r))
  }

  public upsertItem(input: UpsertMarketWatchlistInput): MarketWatchlistPersistedRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const listKind: MarketWatchlistKind = input.listKind ?? 'watchlist'
      const symbol = input.symbol.trim().toUpperCase()
      const existing = this.engine.get<RawMarketWatchlistRow>(
        'SELECT * FROM market_watchlists WHERE list_kind = ? AND market = ? AND symbol = ?',
        listKind,
        input.market,
        symbol
      )
      const id = existing?.id ?? input.id?.trim() ?? `mw-${crypto.randomUUID()}`
      const sortOrder = Math.max(0, Math.trunc(input.sortOrder ?? existing?.sort_order ?? 0))
      const tagsJson = JSON.stringify(input.tags ?? (existing ? parseTags(existing.tags_json) : []))

      this.engine.run(
        `INSERT INTO market_watchlists (
           id, list_kind, symbol, market, display_name, currency, sort_order, tags_json, note, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(list_kind, market, symbol) DO UPDATE SET
           display_name = excluded.display_name,
           currency = excluded.currency,
           sort_order = excluded.sort_order,
           tags_json = excluded.tags_json,
           note = excluded.note,
           updated_at = excluded.updated_at`,
        id,
        listKind,
        symbol,
        input.market,
        input.displayName.trim(),
        input.currency,
        sortOrder,
        tagsJson,
        input.note ?? existing?.note ?? null,
        existing?.created_at ?? nowIso,
        nowIso
      )

      return this.mapRow(
        this.engine.get<RawMarketWatchlistRow>('SELECT * FROM market_watchlists WHERE id = ?', id)!
      )
    })
  }

  public removeItem(id: string): boolean {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM market_watchlists WHERE id = ?', id)
      return Number(res.changes) > 0
    })
  }

  /**
   * Atomically synchronizes the exact ordered set of items for `listKind` (Round 6 R6-25).
   * - Saving an empty array `[]` truly deletes ALL items for `listKind` in SQLite (never resurrects defaults!).
   * - Saving a reduced list truly deletes every omitted `(market, symbol)` row while preserving
   *   `id` and `created_at` for retained items and preserving full `(symbol, market, currency)` identity.
   */
  public replaceListItems(
    listKind: MarketWatchlistKind,
    items: readonly UpsertMarketWatchlistInput[]
  ): MarketWatchlistPersistedRecord[] {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const existingRows = this.engine.all<RawMarketWatchlistRow>(
        'SELECT * FROM market_watchlists WHERE list_kind = ?',
        listKind
      )
      const existingByKey = new Map<string, RawMarketWatchlistRow>()
      for (const row of existingRows) {
        existingByKey.set(`${row.market}::${row.symbol.trim().toUpperCase()}`, row)
      }

      const retainedKeys = new Set<string>()
      const dedupedItems: Array<{ input: UpsertMarketWatchlistInput; symbol: string; key: string }> = []
      for (const item of items) {
        const symbol = item.symbol.trim().toUpperCase()
        if (!symbol) continue
        const key = `${item.market}::${symbol}`
        if (retainedKeys.has(key)) continue
        retainedKeys.add(key)
        dedupedItems.push({ input: item, symbol, key })
      }

      // Delete every previously persisted row that is no longer present in `items`
      for (const row of existingRows) {
        const key = `${row.market}::${row.symbol.trim().toUpperCase()}`
        if (!retainedKeys.has(key)) {
          this.engine.run('DELETE FROM market_watchlists WHERE id = ?', row.id)
        }
      }

      // Upsert retained & new items in exact order
      for (let idx = 0; idx < dedupedItems.length; idx += 1) {
        const { input, symbol, key } = dedupedItems[idx]
        const existing = existingByKey.get(key)
        const id = existing?.id ?? input.id?.trim() ?? `mw-${crypto.randomUUID()}`
        const sortOrder = Math.max(0, Math.trunc(input.sortOrder ?? idx))
        const tagsJson = JSON.stringify(input.tags ?? (existing ? parseTags(existing.tags_json) : []))
        const note = input.note !== undefined ? input.note : (existing?.note ?? null)

        this.engine.run(
          `INSERT INTO market_watchlists (
             id, list_kind, symbol, market, display_name, currency, sort_order, tags_json, note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(list_kind, market, symbol) DO UPDATE SET
             display_name = excluded.display_name,
             currency = excluded.currency,
             sort_order = excluded.sort_order,
             tags_json = excluded.tags_json,
             note = excluded.note,
             updated_at = excluded.updated_at`,
          id,
          listKind,
          symbol,
          input.market,
          input.displayName.trim(),
          input.currency,
          sortOrder,
          tagsJson,
          note,
          existing?.created_at ?? nowIso,
          nowIso
        )
      }

      return this.listItems(listKind)
    })
  }
}
