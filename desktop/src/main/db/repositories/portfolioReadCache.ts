// Revision-keyed in-memory read snapshot cache for PortfolioRepository (v0.7).
//
// A single dashboard refresh calls getOverview(), listPositions(), listCashBalances(),
// getRiskExposure(), getWaterfallAndHealth() and getFourBuckets() back-to-back. Each of
// those previously executed the full 9-statement `loadAllLedgerData()` table scan
// (27+ full scans per refresh). This cache lets those calls share one snapshot while
// guaranteeing ZERO stale reads:
//
// - The cache key combines `app_meta['ledger_generation']` (economic mutation revision)
//   with SQLite `total_changes()` for the repository connection, so ANY insert/update/delete
//   through this connection (ledger writes, quotes, FX, accounts, assets, settings, ...)
//   invalidates the snapshot, even when it does not bump the ledger generation.
// - Reads issued inside an open transaction bypass the cache entirely (never stored), so
//   uncommitted or rolled-back rows can never leak into a cached snapshot.
// - Callers treat the returned snapshot as read-only; cached snapshots are returned
//   directly without full-ledger `structuredClone` overhead (callers that need to push
//   temporary items during an import clone their own local working array).

import type { SqliteEngine } from '../engine'
import { META_KEYS } from '../schema'

export interface ReadCacheStats {
  hits: number
  misses: number
  bypasses: number
  invalidations: number
}

export interface ReadCacheEngineLike {
  get: SqliteEngine['get']
  isInTransaction: SqliteEngine['isInTransaction']
}

/**
 * Computes the cheap single-statement revision key for the current connection state.
 * Returns `null` when the key cannot be computed (caller must then bypass the cache).
 */
export function readLedgerRevisionKey(engine: ReadCacheEngineLike): string | null {
  try {
    const row = engine.get<{ c: number; g: string | null }>(
      `SELECT total_changes() AS c,
              (SELECT value_json FROM app_meta WHERE key = ?) AS g`,
      META_KEYS.LEDGER_GENERATION
    )
    if (!row || typeof row.c !== 'number') return null
    return `${row.g ?? 'null'}:${row.c}`
  } catch {
    return null
  }
}

export class PortfolioReadCache<T> {
  private entry: { key: string; data: T } | null = null
  private readonly stats: ReadCacheStats = { hits: 0, misses: 0, bypasses: 0, invalidations: 0 }
  private readonly cloneSnapshot?: (data: T) => T

  constructor(
    private readonly engine: ReadCacheEngineLike,
    cloneSnapshot?: (data: T) => T
  ) {
    this.cloneSnapshot = cloneSnapshot
  }

  /**
   * Returns the cached read-only snapshot when the revision key is unchanged,
   * otherwise invokes `loader` and stores the result.
   */
  public getOrLoad(loader: () => T): T {
    if (this.engine.isInTransaction()) {
      this.stats.bypasses += 1
      return loader()
    }
    const key = readLedgerRevisionKey(this.engine)
    if (key === null) {
      this.stats.bypasses += 1
      this.entry = null
      return loader()
    }
    if (this.entry && this.entry.key === key) {
      this.stats.hits += 1
      return this.cloneSnapshot ? this.cloneSnapshot(this.entry.data) : this.entry.data
    }
    this.stats.misses += 1
    const data = loader()
    // Re-read the key AFTER loading: if anything changed concurrently, do not store.
    const keyAfter = readLedgerRevisionKey(this.engine)
    this.entry = keyAfter === key ? { key, data } : null
    if (!this.entry) return data
    return this.cloneSnapshot ? this.cloneSnapshot(data) : data
  }

  public invalidate(): void {
    if (this.entry) {
      this.stats.invalidations += 1
    }
    this.entry = null
  }

  public getStats(): ReadCacheStats {
    return { ...this.stats }
  }
}
