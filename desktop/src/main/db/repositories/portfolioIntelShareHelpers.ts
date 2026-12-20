// Schema v6 Market Intel Feeds & Cache, KOL / 13F Sandbox, Privacy-Safe Share Card,
// and Personal Emergency Kit data assembly helpers extracted from `portfolioRepo.ts`
// for Gildstep v1.6.0 modularization.

import { tShared } from '../../../shared/i18n/core'
import { getAppLocale } from '../../../shared/i18n/locale'
import type {
  AccountRecord,
  AssetRecord,
  BenchmarkComparisonResult,
  ComputedPosition,
  CreditCardRecord,
  CurrencyCode,
  EmergencyKitExportInput,
  EmergencyKitStructure,
  HeatmapAndRiskResult,
  IntelFeedSourceRecord,
  IntelItemRecord,
  IntelRegion,
  KolHoldingItem,
  KolPortfolioRecord,
  KolSimulationInput,
  KolSimulationResult,
  PortfolioGroupRecord,
  PortfolioSummary,
  ProfileId,
  RecurringObligationRecord,
  ShareCardRequestInput,
  ShareCardWhitelistPayload,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY } from '../../../shared/types/domain'
import type {
  AddCustomIntelFeedInput,
  GetBenchmarkComparisonInput,
  GetHeatmapAndRiskInput,
  GetOverviewInput,
  ImportCustomKolInput,
  ListIntelItemsInput,
  ToggleIntelFeedInput
} from '../../../shared/types/ipc'
import { BPS_SCALE } from '../../../shared/engine/money'
import { computeForwardTwrSeries } from '../../../shared/engine/returns'
import { addDaysIso } from '../../../shared/engine/obligations'
import {
  SEC_13F_WEIGHT_SCOPE_NOTE,
  computeKolSimulation,
  matchLocalHoldingKeywords,
  parseCustomKolTemplateText,
  type LocalHoldingKeyword,
  type UserSimulationPosition
} from '../../../shared/engine/intel'
import {
  assertShareCardHasNoMonetaryAmounts,
  buildShareCardWhitelistPayload
} from '../../../shared/engine/shareCard'
import { buildEmergencyKitStructure } from '../../../shared/engine/emergencyKit'
import { META_KEYS } from '../schema'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  SHARE_CARD_CLASS_COLORS,
  getShareCardClassLabels,
  mapGroupRow,
  mapIntelFeedRow,
  mapKolPortfolioRow,
  mapSnapshotRow,
  toMarketCalendarDate,
  type CardRow,
  type GroupRow,
  type IntelFeedRow,
  type IntelItemCacheRow,
  type KolPortfolioRow,
  type RecurringRow,
  type SnapshotRow
} from './portfolioRowMappers'

export interface PortfolioIntelShareDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getBaseCurrency: () => CurrencyCode
  getTodayIso: () => string
  readMetaJson: <T>(key: string) => T | null
  listGroups: () => PortfolioGroupRecord[]
  listAccounts: (options?: { includeArchived?: boolean }) => AccountRecord[]
  listAssets: (options?: { includeArchived?: boolean }) => AssetRecord[]
  listPositions: (options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }) => ComputedPosition[]
  getOverview: (input: GetOverviewInput) => PortfolioSummary
  getHeatmapAndRisk: (
    input?: GetHeatmapAndRiskInput & { groupId?: string | null }
  ) => HeatmapAndRiskResult
  getBenchmarkComparison: (
    input: GetBenchmarkComparisonInput & { groupId?: string | null }
  ) => BenchmarkComparisonResult
}

// ---------------------------------------------------------------------------
// Market Intel Feeds & Cache
// ---------------------------------------------------------------------------

export function listIntelFeedsHelper(engine: SqliteEngine): IntelFeedSourceRecord[] {
  return engine
    .all<IntelFeedRow>(
      'SELECT * FROM intel_feeds ORDER BY is_builtin DESC, created_at ASC, id ASC'
    )
    .map(mapIntelFeedRow)
}

export function addCustomIntelFeedHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate' | 'nowProvider' | 'idGenerator'>,
  input: AddCustomIntelFeedInput
): IntelFeedSourceRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const name = input.name.trim()
    const rawUrl = input.url.trim()
    if (!name || !rawUrl) {
      throw new DbEngineError('VALIDATION_ERROR', 'Feed name and HTTPS URL are required')
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(rawUrl)
    } catch {
      throw new DbEngineError('VALIDATION_ERROR', `Invalid feed URL: ${rawUrl}`)
    }
    if (parsedUrl.protocol !== 'https:') {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'Only https:// URLs are permitted for custom RSS feeds'
      )
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new DbEngineError('VALIDATION_ERROR', 'Credentials in feed URLs are forbidden')
    }
    const normalizedUrl = parsedUrl.toString()

    const dup = deps.engine.get<{ id: string }>(
      'SELECT id FROM intel_feeds WHERE url = ?',
      normalizedUrl
    )
    if (dup) {
      throw new DbEngineError('CONFLICT', `Intel feed with URL "${normalizedUrl}" already exists`)
    }

    const id = deps.idGenerator()
    const nowIso = deps.nowProvider().toISOString()
    const region: IntelRegion = input.region ?? 'global'
    const licenseNote = input.licenseNote?.trim() || 'Custom user-supplied RSS/Atom feed'

    deps.engine.run(
      `INSERT INTO intel_feeds (
        id, name, url, kind, region, license_note, is_builtin, enabled,
        etag, last_modified, last_success_at, paused_until, last_error, created_at
      ) VALUES (?, ?, ?, 'custom_rss', ?, ?, 0, 1, NULL, NULL, NULL, NULL, NULL, ?)`,
      id,
      name,
      normalizedUrl,
      region,
      licenseNote,
      nowIso
    )

    return mapIntelFeedRow(
      deps.engine.get<IntelFeedRow>('SELECT * FROM intel_feeds WHERE id = ?', id)!
    )
  })
}

export function toggleIntelFeedHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate'>,
  input: ToggleIntelFeedInput
): IntelFeedSourceRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const existing = deps.engine.get<IntelFeedRow>(
      'SELECT * FROM intel_feeds WHERE id = ?',
      input.id
    )
    if (!existing) {
      throw new DbEngineError('NOT_FOUND', `Intel feed not found: ${input.id}`)
    }
    const enabledInt = input.enabled ? 1 : 0
    const nextPausedUntil = input.enabled ? null : existing.paused_until
    deps.engine.run(
      'UPDATE intel_feeds SET enabled = ?, paused_until = ? WHERE id = ?',
      enabledInt,
      nextPausedUntil,
      existing.id
    )
    return mapIntelFeedRow(
      deps.engine.get<IntelFeedRow>('SELECT * FROM intel_feeds WHERE id = ?', existing.id)!
    )
  })
}

export function deleteIntelFeedHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate'>,
  feedId: string
): { deleted: boolean } {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const existing = deps.engine.get<IntelFeedRow>(
      'SELECT * FROM intel_feeds WHERE id = ?',
      feedId
    )
    if (!existing) {
      return { deleted: false }
    }
    if (Number(existing.is_builtin) === 1) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        `Built-in intel feed "${existing.name}" cannot be deleted; disable it instead`
      )
    }
    const res = deps.engine.run('DELETE FROM intel_feeds WHERE id = ?', feedId)
    return { deleted: Number(res.changes ?? 0) > 0 }
  })
}

export function updateIntelFeedFetchStateHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate'>,
  feedId: string,
  state: {
    etag?: string | null
    lastModified?: string | null
    lastSuccessAt?: string | null
    pausedUntil?: string | null
    lastError?: string | null
  }
): void {
  runAtomicWrite(deps.engine, deps.writeGate, () => {
    const existing = deps.engine.get<IntelFeedRow>(
      'SELECT * FROM intel_feeds WHERE id = ?',
      feedId
    )
    if (!existing) {
      throw new DbEngineError('NOT_FOUND', `Intel feed not found: ${feedId}`)
    }
    deps.engine.run(
      `UPDATE intel_feeds
       SET etag = ?,
           last_modified = ?,
           last_success_at = ?,
           paused_until = ?,
           last_error = ?
       WHERE id = ?`,
      state.etag !== undefined ? state.etag : existing.etag,
      state.lastModified !== undefined ? state.lastModified : existing.last_modified,
      state.lastSuccessAt !== undefined ? state.lastSuccessAt : existing.last_success_at,
      state.pausedUntil !== undefined ? state.pausedUntil : existing.paused_until,
      state.lastError !== undefined ? state.lastError : existing.last_error,
      feedId
    )
  })
}

export function saveIntelItemsBatchHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate'>,
  feedId: string,
  items: readonly IntelItemRecord[]
): { savedCount: number } {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const feed = deps.engine.get<IntelFeedRow>('SELECT * FROM intel_feeds WHERE id = ?', feedId)
    if (!feed) {
      throw new DbEngineError('NOT_FOUND', `Intel feed not found: ${feedId}`)
    }

    if (items.length === 0) {
      return { savedCount: 0 }
    }

    const upsertStmt = deps.engine.prepare(
      `INSERT INTO intel_items_cache (
        id, feed_id, feed_name, region, title, summary_text, link_url, published_at, fetched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        feed_name = excluded.feed_name,
        region = excluded.region,
        title = excluded.title,
        summary_text = excluded.summary_text,
        link_url = excluded.link_url,
        published_at = CASE
          WHEN intel_items_cache.title = excluded.title
           AND COALESCE(intel_items_cache.summary_text, '') = COALESCE(excluded.summary_text, '')
           AND excluded.published_at = excluded.fetched_at
          THEN intel_items_cache.published_at
          ELSE excluded.published_at
        END,
        fetched_at = CASE
          WHEN intel_items_cache.title = excluded.title
           AND COALESCE(intel_items_cache.summary_text, '') = COALESCE(excluded.summary_text, '')
          THEN intel_items_cache.fetched_at
          ELSE excluded.fetched_at
        END`
    )

    let savedCount = 0
    for (const item of items) {
      if (!item.title || !item.linkUrl) continue
      upsertStmt.run(
        item.id,
        feedId,
        item.feedName || feed.name,
        item.region || feed.region,
        item.title,
        item.summaryText ?? '',
        item.linkUrl,
        item.publishedAt,
        item.fetchedAt
      )
      savedCount += 1
    }

    // Bound rebuildable cache to latest 200 items per feed
    deps.engine.run(
      `DELETE FROM intel_items_cache
       WHERE feed_id = ?
         AND id NOT IN (
           SELECT id FROM intel_items_cache
           WHERE feed_id = ?
           ORDER BY published_at DESC, fetched_at DESC, id ASC
           LIMIT 200
         )`,
      feedId,
      feedId
    )

    return { savedCount }
  })
}

export function listIntelItemsHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'getTodayIso'>,
  input?: ListIntelItemsInput & { onlyMatched?: boolean }
): IntelItemRecord[] {
  const clauses: string[] = []
  const params: Array<string> = []
  if (input?.feedId) {
    clauses.push('feed_id = ?')
    params.push(input.feedId)
  }
  if (input?.region) {
    clauses.push('region = ?')
    params.push(input.region)
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const rawRows = deps.engine.all<IntelItemCacheRow>(
    `SELECT * FROM intel_items_cache
     ${whereSql}
     ORDER BY published_at DESC, fetched_at DESC, id ASC`,
    ...params
  )

  const asOfDateCutoff =
    input?.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate) ? input.asOfDate : null
  const filteredRows = asOfDateCutoff
    ? rawRows.filter((r) => {
        // Enforce Asia/Shanghai calendar date on BOTH published_at and fetched_at so UTC cross-day
        // headlines and later headline edits never back-contaminate earlier historical asOfDate packs.
        const pubDate = r.published_at ? toMarketCalendarDate(r.published_at) : null
        const fetchDate = r.fetched_at ? toMarketCalendarDate(r.fetched_at) : null
        if (pubDate && pubDate > asOfDateCutoff) return false
        if (fetchDate && fetchDate > asOfDateCutoff) return false
        return true
      })
    : rawRows

  const baseItems: IntelItemRecord[] = filteredRows.map((r) => ({
    id: r.id,
    feedId: r.feed_id,
    feedName: r.feed_name,
    region: r.region,
    title: r.title,
    summaryText: r.summary_text,
    linkUrl: r.link_url,
    publishedAt: r.published_at,
    matchedSymbols: [],
    fetchedAt: r.fetched_at
  }))

  // 100% local keyword matching against holdings + watchlist items visible as of asOfDateCutoff (NEVER sent externally!)
  // On historical queries (< today), Schema v7 `assets` has no `updated_at`, so omit mutable asset `name`
  // (match immutable `symbol` only) to prevent later renames from retroactively altering historical matches (#8).
  const isHistoricalIntelQuery = asOfDateCutoff !== null && asOfDateCutoff < deps.getTodayIso()
  const activeAssets: Array<{ symbol: string; name: string | null }> = isHistoricalIntelQuery
    ? deps.engine
        .all<{ symbol: string }>(
          `SELECT DISTINCT a.symbol
           FROM assets a
           WHERE a.archived = 0
             AND (
               EXISTS (
                 SELECT 1 FROM position_entries pe
                 JOIN ledger_events le ON le.id = pe.event_id
                 WHERE pe.asset_id = a.id
                   AND le.event_date <= ?
                   AND le.reverses_event_id IS NULL
                   AND NOT EXISTS (
                     SELECT 1 FROM ledger_events rev
                     WHERE rev.reverses_event_id = le.id AND rev.event_date <= ?
                   )
               )
               OR EXISTS (
                 SELECT 1 FROM calibration_entries ce
                 JOIN ledger_events le ON le.id = ce.event_id
                 WHERE ce.asset_id = a.id
                   AND le.event_date <= ?
                   AND le.reverses_event_id IS NULL
                   AND NOT EXISTS (
                     SELECT 1 FROM ledger_events rev
                     WHERE rev.reverses_event_id = le.id AND rev.event_date <= ?
                   )
               )
             )`,
          asOfDateCutoff,
          asOfDateCutoff,
          asOfDateCutoff,
          asOfDateCutoff
        )
        .map((r) => ({ symbol: r.symbol, name: null }))
    : deps.engine.all<{ symbol: string; name: string }>(
        'SELECT symbol, name FROM assets WHERE archived = 0'
      )
  const rawWatchlistRows = deps.engine.all<{
    symbol: string
    name: string
    created_at: string | null
    updated_at: string | null
  }>('SELECT symbol, name, created_at, updated_at FROM watchlist_items')
  const watchlistRows: Array<{ symbol: string; name: string | null }> = rawWatchlistRows
    .filter(
      (w) =>
        !isHistoricalIntelQuery ||
        !w.created_at ||
        toMarketCalendarDate(w.created_at) <= asOfDateCutoff
    )
    .map((w) => ({
      symbol: w.symbol,
      // Omit mutable watchlist name on historical intel queries when updated after asOfDateCutoff
      name:
        isHistoricalIntelQuery &&
        w.updated_at &&
        toMarketCalendarDate(w.updated_at) > asOfDateCutoff
          ? null
          : w.name
    }))
  const keywordMap = new Map<string, LocalHoldingKeyword>()
  for (const row of [...activeAssets, ...watchlistRows]) {
    const sym = row.symbol.trim().toUpperCase()
    if (!sym) continue
    const existing = keywordMap.get(sym)
    if (!existing) {
      keywordMap.set(sym, { symbol: sym, name: row.name })
    } else if (row.name && existing.name !== row.name) {
      const aliases = existing.aliases ?? []
      if (!aliases.includes(row.name)) {
        aliases.push(row.name)
        existing.aliases = aliases
      }
    }
  }

  let matched = matchLocalHoldingKeywords(baseItems, Array.from(keywordMap.values()))

  const matchedOnly = input?.matchedOnly === true || input?.onlyMatched === true
  if (matchedOnly) {
    matched = matched.filter((item) => item.matchedSymbols.length > 0)
  }

  const search = input?.search?.trim().toLowerCase()
  if (search) {
    matched = matched.filter(
      (item) =>
        item.title.toLowerCase().includes(search) ||
        item.summaryText.toLowerCase().includes(search) ||
        item.feedName.toLowerCase().includes(search) ||
        item.matchedSymbols.some((s) => s.toLowerCase().includes(search))
    )
  }

  const limit = Math.max(1, Math.min(500, Math.floor(input?.limit ?? 100)))
  return matched.slice(0, limit)
}

// ---------------------------------------------------------------------------
// KOL / 13F Sandbox
// ---------------------------------------------------------------------------

export function listKolPortfoliosHelper(engine: SqliteEngine): KolPortfolioRecord[] {
  return engine
    .all<KolPortfolioRow>(
      'SELECT * FROM kol_portfolios ORDER BY source_kind ASC, disclosed_at DESC, updated_at DESC, id ASC'
    )
    .map(mapKolPortfolioRow)
}

export function importCustomKolPortfolioHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate' | 'nowProvider' | 'idGenerator'>,
  input: ImportCustomKolInput
): KolPortfolioRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const name = input.name.trim()
    if (!name) {
      throw new DbEngineError('VALIDATION_ERROR', 'KOL portfolio name is required')
    }

    let holdings: KolHoldingItem[] = []
    if (Array.isArray(input.holdings) && input.holdings.length > 0) {
      holdings = input.holdings.map((h) => ({
        symbol: h.symbol.trim().toUpperCase(),
        name: h.name.trim() || h.symbol.trim().toUpperCase(),
        market: h.market ?? null,
        cusip: h.cusip ?? null,
        weightBps: Math.max(0, Math.min(BPS_SCALE, Math.round(h.weightBps))),
        changeKind: h.changeKind ?? null,
        weightNote: h.weightNote ?? null
      }))
    } else if (input.rawText && input.rawText.trim().length > 0) {
      holdings = parseCustomKolTemplateText(input.rawText)
    }

    if (holdings.length === 0) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'At least one valid holding row is required to import a KOL template'
      )
    }

    const nowIso = deps.nowProvider().toISOString()
    const disclosedAt = input.disclosedAt?.trim() || nowIso.slice(0, 10)
    const weightScopeNote =
      input.weightScopeNote?.trim() ||
      (getAppLocale() === 'en'
        ? 'Custom model portfolio template (simulated from local import date).'
        : '自定义大V/策略模板（按本地导入日基准模拟）')
    const id = deps.idGenerator()

    deps.engine.run(
      `INSERT INTO kol_portfolios (
        id, name, source_kind, cik, report_period, accession_no, amendment_type,
        disclosed_at, weight_scope_note, source_url, holdings_json, created_at, updated_at
      ) VALUES (?, ?, 'custom_template', NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      disclosedAt,
      weightScopeNote,
      input.sourceUrl ?? null,
      JSON.stringify(holdings),
      nowIso,
      nowIso
    )

    return mapKolPortfolioRow(
      deps.engine.get<KolPortfolioRow>('SELECT * FROM kol_portfolios WHERE id = ?', id)!
    )
  })
}

export function upsertSec13fPortfolioHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate' | 'nowProvider' | 'idGenerator'>,
  record: Omit<KolPortfolioRecord, 'id' | 'createdAt' | 'updatedAt'>
): KolPortfolioRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const cik = record.cik?.trim() || null
    const reportPeriod = record.reportPeriod?.trim() || null
    const accessionNo = record.accessionNo?.trim() || null
    const amendmentUpper = (record.amendmentType ?? '').toUpperCase()

    // Guard: 13F-NT notice filings contain no holdings table and MUST NEVER overwrite prior holdings as a liquidation!
    if (amendmentUpper.includes('13F-NT') || record.holdings.length === 0) {
      if (cik) {
        const existingLatest = deps.engine.get<KolPortfolioRow>(
          `SELECT * FROM kol_portfolios
           WHERE source_kind = 'sec_13f' AND cik = ?
           ORDER BY disclosed_at DESC, updated_at DESC
           LIMIT 1`,
          cik
        )
        if (existingLatest) {
          return mapKolPortfolioRow(existingLatest)
        }
      }
      throw new DbEngineError(
        'VALIDATION_ERROR',
        '13F-NT notice filing or empty 13F holdings ignored (non-liquidation guard)'
      )
    }

    const nowIso = deps.nowProvider().toISOString()
    const weightScopeNote = record.weightScopeNote?.trim() || SEC_13F_WEIGHT_SCOPE_NOTE
    const holdingsJson = JSON.stringify(record.holdings)

    if (cik && reportPeriod && accessionNo) {
      const existing = deps.engine.get<KolPortfolioRow>(
        `SELECT * FROM kol_portfolios
         WHERE cik = ? AND report_period = ? AND accession_no = ?`,
        cik,
        reportPeriod,
        accessionNo
      )
      if (existing) {
        deps.engine.run(
          `UPDATE kol_portfolios
           SET name = ?,
               amendment_type = ?,
               disclosed_at = ?,
               weight_scope_note = ?,
               source_url = ?,
               holdings_json = ?,
               updated_at = ?
           WHERE id = ?`,
          record.name.trim(),
          record.amendmentType ?? null,
          record.disclosedAt,
          weightScopeNote,
          record.sourceUrl ?? null,
          holdingsJson,
          nowIso,
          existing.id
        )
        return mapKolPortfolioRow(
          deps.engine.get<KolPortfolioRow>('SELECT * FROM kol_portfolios WHERE id = ?', existing.id)!
        )
      }
    }

    const id = deps.idGenerator()
    deps.engine.run(
      `INSERT INTO kol_portfolios (
        id, name, source_kind, cik, report_period, accession_no, amendment_type,
        disclosed_at, weight_scope_note, source_url, holdings_json, created_at, updated_at
      ) VALUES (?, ?, 'sec_13f', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      record.name.trim(),
      cik,
      reportPeriod,
      accessionNo,
      record.amendmentType ?? null,
      record.disclosedAt,
      weightScopeNote,
      record.sourceUrl ?? null,
      holdingsJson,
      nowIso,
      nowIso
    )

    return mapKolPortfolioRow(
      deps.engine.get<KolPortfolioRow>('SELECT * FROM kol_portfolios WHERE id = ?', id)!
    )
  })
}

export function deleteKolPortfolioHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'writeGate'>,
  id: string
): { deleted: boolean } {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const res = deps.engine.run('DELETE FROM kol_portfolios WHERE id = ?', id)
    return { deleted: Number(res.changes ?? 0) > 0 }
  })
}

export function simulateKolPortfolioHelper(
  deps: Pick<PortfolioIntelShareDeps, 'engine' | 'listPositions'>,
  input: KolSimulationInput
): KolSimulationResult {
  // Strictly read-only sandbox: NEVER writes to SQLite or bumps ledger_generation!
  const kolRow = deps.engine.get<KolPortfolioRow>(
    'SELECT * FROM kol_portfolios WHERE id = ?',
    input.kolPortfolioId
  )
  if (!kolRow) {
    throw new DbEngineError('NOT_FOUND', `KOL portfolio not found: ${input.kolPortfolioId}`)
  }
  const kol = mapKolPortfolioRow(kolRow)
  const positions = deps.listPositions({
    scope: input.scope ?? 'investment',
    groupScopeKey: input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY,
    asOfDate: input.asOfDate
  })
  const userPositions: UserSimulationPosition[] = positions
    .filter((p) => (p.marketValueBaseMinor ?? 0) > 0)
    .map((p) => ({
      symbol: p.asset.symbol,
      name: p.asset.name,
      valueBaseMinor: p.marketValueBaseMinor ?? 0
    }))

  return computeKolSimulation(kol, userPositions, input)
}

// ---------------------------------------------------------------------------
// Privacy-Safe Share Card & Personal Emergency Kit
// ---------------------------------------------------------------------------

export function getShareCardPayloadHelper(
  deps: Pick<
    PortfolioIntelShareDeps,
    | 'engine'
    | 'getTodayIso'
    | 'getBaseCurrency'
    | 'readMetaJson'
    | 'listPositions'
    | 'getOverview'
    | 'getHeatmapAndRisk'
    | 'getBenchmarkComparison'
  >,
  input?: ShareCardRequestInput
): ShareCardWhitelistPayload {
  const locale = getAppLocale()
  const scope: ViewScope = input?.scope ?? 'investment'
  const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const todayIso = deps.getTodayIso()
  const baseCurrency = deps.getBaseCurrency()

  const overview = deps.getOverview({ scope, groupScopeKey, asOfDate: todayIso })
  const snapshots = deps.engine
    .all<SnapshotRow>(
      `SELECT * FROM portfolio_snapshots
       WHERE scope = ? AND group_scope_key = ? AND base_currency = ? AND snapshot_date <= ?
       ORDER BY snapshot_date ASC, version ASC`,
      scope,
      groupScopeKey,
      baseCurrency,
      todayIso
    )
    .map(mapSnapshotRow)
  const hasDirtySnapshots = snapshots.some((snap) => snap.recalcDirty)
  const twr = computeForwardTwrSeries(snapshots)
  const heatmapRisk = deps.getHeatmapAndRisk({ scope, groupScopeKey, asOfDate: todayIso })

  // P1-05: Slice target window BEFORE filtering nulls so broken TWR gaps are NEVER silently
  // bridged across discontinuous segments, dirty snapshots never emit stale TWR/NAV, and an
  // explicit rangeDays with < 2 points NEVER silently falls back to full history.
  const hasExplicitRange = Boolean(input?.rangeDays && input.rangeDays > 0)
  let windowPoints = twr.points
  if (hasExplicitRange && windowPoints.length > 0) {
    const latestDate = windowPoints[windowPoints.length - 1].snapshotDate
    const cutoffDate = addDaysIso(latestDate, -input!.rangeDays!)
    windowPoints = windowPoints.filter((pt) => pt.snapshotDate >= cutoffDate)
  }

  const insufficientExplicitRange = hasExplicitRange && windowPoints.length < 2
  const hasWindowBreak =
    (!hasExplicitRange && twr.hasBreaks) ||
    windowPoints.some(
      (pt) =>
        pt.breakReason !== null ||
        pt.navUnit === null ||
        !Number.isFinite(pt.navUnit) ||
        pt.navUnit <= 0
    )
  const canReportContinuousTwr =
    !hasDirtySnapshots && !hasWindowBreak && !insufficientExplicitRange
  const validTwrPoints = canReportContinuousTwr ? windowPoints : []

  let portfolioReturnPct: number | null = null
  if (canReportContinuousTwr) {
    if (validTwrPoints.length >= 2) {
      const firstNav = validTwrPoints[0].navUnit!
      const lastNav = validTwrPoints[validTwrPoints.length - 1].navUnit!
      if (firstNav > 0) {
        portfolioReturnPct = ((lastNav - firstNav) / firstNav) * 100
      }
    } else if (
      !hasExplicitRange &&
      twr.cumulativeTwr !== null &&
      Number.isFinite(twr.cumulativeTwr)
    ) {
      portfolioReturnPct = twr.cumulativeTwr * 100
    }
  }

  const xirrPct =
    overview.xirr.status === 'ok' && overview.xirr.rate !== null
      ? overview.xirr.rate * 100
      : null

  const maxDrawdownRatio = canReportContinuousTwr
    ? (heatmapRisk.underwater.maxDrawdownRatio ?? twr.maxDrawdown)
    : null
  const maxDrawdownPct =
    maxDrawdownRatio !== null && Number.isFinite(maxDrawdownRatio)
      ? maxDrawdownRatio * 100
      : null

  let benchmarkName: string | null = null
  let benchmarkReturnPct: number | null = null
  let rawNavPoints: Array<{
    date: string
    portfolioValue: number
    benchmarkValue?: number | null
  }> = validTwrPoints.map((pt) => ({
    date: pt.snapshotDate,
    portfolioValue: pt.navUnit!,
    benchmarkValue: null
  }))

  if (input?.benchmarkId) {
    try {
      const fromDate = validTwrPoints.length > 0 ? validTwrPoints[0].snapshotDate : undefined
      const toDate =
        validTwrPoints.length > 0
          ? validTwrPoints[validTwrPoints.length - 1].snapshotDate
          : todayIso
      const cmp = deps.getBenchmarkComparison({
        benchmarkId: input.benchmarkId,
        scope,
        groupScopeKey,
        fromDate,
        toDate
      })
      benchmarkName = cmp.benchmarkName
      if (cmp.benchmarkTotalReturn !== null && Number.isFinite(cmp.benchmarkTotalReturn)) {
        benchmarkReturnPct = cmp.benchmarkTotalReturn * 100
      }
      if (canReportContinuousTwr && cmp.status === 'ok') {
        const hasBenchmarkCurveBreak = cmp.points.some(
          (p) => p.portfolioNav === null || !Number.isFinite(p.portfolioNav) || p.portfolioNav <= 0
        )
        if (!hasBenchmarkCurveBreak && cmp.points.length >= 2) {
          if (cmp.portfolioTotalReturn !== null && Number.isFinite(cmp.portfolioTotalReturn)) {
            portfolioReturnPct = cmp.portfolioTotalReturn * 100
          }
          rawNavPoints = cmp.points.map((p) => ({
            date: p.date,
            portfolioValue: p.portfolioNav!,
            benchmarkValue: p.benchmarkNav
          }))
        }
      }
    } catch {
      // Ignore missing/invalid optional benchmark gracefully
    }
  }

  const shareCardClassLabels = getShareCardClassLabels(locale)
  const rawAllocations = overview.assetClassBreakdown.map((item) => ({
    label: shareCardClassLabels[item.assetClass] ?? item.assetClass,
    valueBaseMinor: item.valueBaseMinor,
    color: SHARE_CARD_CLASS_COLORS[item.assetClass] ?? '#64748B'
  }))

  let scopeLabel =
    scope === 'investment'
      ? tShared(locale, 'backend:shareScope')
      : tShared(locale, 'backend:reportNetWorth')
  if (groupScopeKey !== ALL_GROUP_SCOPE_KEY) {
    const grp = deps.engine.get<GroupRow>(
      'SELECT * FROM portfolio_groups WHERE id = ?',
      groupScopeKey
    )
    if (grp?.name) {
      let groupName = mapGroupRow(grp).name
      // An existing demo can have been seeded in the other language. Keep custom names intact.
      if (deps.readMetaJson<ProfileId>(META_KEYS.PROFILE) === 'demo') {
        const seed = ['demo:groupCore', 'demo:groupGlobal', 'demo:groupPersonal'].find(
          (key) => tShared(locale === 'en' ? 'zh-CN' : 'en', key) === groupName
        )
        if (seed) groupName = tShared(locale, seed)
      }
      scopeLabel = `${scopeLabel} · ${groupName}`
    }
  }

  const payload = buildShareCardWhitelistPayload(
    {
      title: input?.title,
      subtitle: input?.subtitle,
      generatedDate: todayIso,
      scopeLabel,
      portfolioReturnPct,
      xirrPct,
      maxDrawdownPct,
      benchmarkName,
      benchmarkReturnPct,
      rawNavPoints,
      rawAllocations,
      customNote: input?.customNote
    },
    locale
  )

  // Runtime monetary leakage self-audit: collect raw monetary figures & assert ZERO appear in payload!
  const positions = deps.listPositions({ scope, groupScopeKey, asOfDate: todayIso })
  const forbiddenNumbers: number[] = [
    overview.totalAssetsBaseMinor,
    overview.totalLiabilitiesBaseMinor,
    overview.netWorthBaseMinor,
    overview.cashTotalBaseMinor,
    overview.cashAvailableBaseMinor,
    overview.creditCardDebtBaseMinor
  ]
  for (const pos of positions) {
    if (pos.marketValueBaseMinor && pos.marketValueBaseMinor > 0) {
      forbiddenNumbers.push(pos.marketValueBaseMinor)
    }
    if (pos.costBasisBaseMinor > 0) {
      forbiddenNumbers.push(pos.costBasisBaseMinor)
    }
  }

  try {
    assertShareCardHasNoMonetaryAmounts(payload, forbiddenNumbers)
  } catch (err) {
    throw new DbEngineError('VALIDATION_ERROR', tShared(locale, 'shareCard:auditFailed'), err)
  }

  return payload
}

export function buildEmergencyKitDataHelper(
  deps: Pick<
    PortfolioIntelShareDeps,
    'engine' | 'nowProvider' | 'listGroups' | 'listAccounts' | 'listAssets'
  >,
  input: Omit<EmergencyKitExportInput, 'passphrase'>
): EmergencyKitStructure {
  const groups = deps.listGroups()
  const accounts = deps.listAccounts({ includeArchived: false })
  const assets = deps.listAssets({ includeArchived: false })
  const creditCards: CreditCardRecord[] = deps.engine
    .all<CardRow>('SELECT * FROM credit_cards WHERE active = 1 ORDER BY issuer ASC, card_name ASC')
    .map((r) => ({
      id: r.id,
      accountId: r.account_id,
      cardName: r.card_name,
      issuer: r.issuer,
      last4: r.last4,
      creditLimitMinor: r.credit_limit_minor,
      currency: r.currency,
      calendarTz: r.calendar_tz,
      statementDay: r.statement_day,
      dueDayType: r.due_day_type,
      dueDayValue: r.due_day_value,
      dueMonthOffset: r.due_month_offset,
      defaultCashAccountId: r.default_cash_account_id,
      repayMode: r.repay_mode,
      remindDaysJson: r.remind_days_json,
      remindTimeHhmm: r.remind_time_hhmm,
      active: Number(r.active) === 1,
      notes: r.notes ?? null
    }))
  const recurringObligations: RecurringObligationRecord[] = deps.engine
    .all<RecurringRow>(
      'SELECT * FROM recurring_obligations WHERE active = 1 ORDER BY day_of_month ASC, name ASC'
    )
    .map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      targetAssetId: r.target_asset_id,
      linkedCashAccountId: r.linked_cash_account_id,
      amountMinor: r.amount_minor,
      currency: r.currency,
      dayOfMonth: r.day_of_month,
      repayMode: r.repay_mode,
      remindDaysJson: r.remind_days_json,
      remindTimeHhmm: r.remind_time_hhmm,
      active: Number(r.active) === 1
    }))

  return buildEmergencyKitStructure({
    request: {
      ...input,
      passphrase: ''
    },
    generatedAt: deps.nowProvider().toISOString(),
    accounts,
    groups,
    assets,
    creditCards,
    recurringObligations
  })
}
