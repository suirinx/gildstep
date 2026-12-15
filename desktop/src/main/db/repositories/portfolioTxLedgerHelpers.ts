// Unified Economic Event Ledger query, full unpaginated leg export, position/cash
// projection, trade/calibration/checkpoint recording, pending fund confirmation, and
// atomic reversal helpers extracted from `portfolioRepo.ts` for Gildstep v1.6.0 modularization.

import type {
  AccountRecord,
  ApplyStockSplitInput,
  ApplyStockSplitResponse,
  AssetClass,
  AssetRecord,
  CalibrationEntryRecord,
  CashAccountBalance,
  CashCheckpointRecord,
  CashEntryRecord,
  ComputedPosition,
  CurrencyCode,
  FxRateRecord,
  InstrumentRecord,
  LedgerEventRecord,
  LedgerEventWithEntries,
  Market,
  PendingFundSubscriptionItem,
  PositionEntryRecord,
  PriceUnit,
  TradeJournalRecord,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../../../shared/types/domain'
import type {
  ConfirmPendingFundInput,
  ListEventsFilter,
  RecordCalibrationInput,
  RecordCashCheckpointInput,
  RecordTradeInput
} from '../../../shared/types/ipc'
import {
  buildCalibrationEventPlan,
  buildCashCheckpointPlan,
  buildConfirmPendingFundPlan,
  buildReversalPlan,
  buildTradeEventPlan,
  computeAllCashAccountBalances,
  computeStockSplitRatioMicros,
  type LedgerWritePlan
} from '../../../shared/engine/ledger'
import { computeAssetPositions, resolveFxRateMicros } from '../../../shared/engine/accounting'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  mulDivHalfEven,
  toSafeNumber
} from '../../../shared/engine/money'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  POSITION_PRICED_EVENT_TYPES,
  chunkArray,
  mapAssetRow,
  mapCalibrationRow,
  mapCashCheckpointRow,
  mapCashEntryRow,
  mapEventRow,
  mapJournalRow,
  mapPositionEntryRow,
  translateEngineError,
  type AssetRow,
  type CalibrationEntryRow,
  type CashCheckpointRow,
  type CashEntryRow,
  type ExportedLedgerLegRow,
  type JournalRow,
  type LedgerDataSnapshot,
  type LedgerEventRow,
  type PositionEntryRow
} from './portfolioRowMappers'
import {
  loadRecentPriceSeriesByInstrumentId,
  resolveValuationFxForDate,
  resolveValuationQuotesForDate
} from './portfolioValuationHelpers'

export interface PortfolioTxLedgerDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getBaseCurrency: () => CurrencyCode
  getTodayIso: () => string
  loadAllLedgerData: () => LedgerDataSnapshot
  getFxRates: () => FxRateRecord[]
  getAccountById: (id: string) => AccountRecord | null
  getAssetById: (id: string) => AssetRecord | null
  ensureInstrumentForAssetInternal: (asset: {
    market: Market
    symbol: string
    name: string
    currency: CurrencyCode
    priceUnit: PriceUnit
    assetClass: AssetClass
  }) => InstrumentRecord
  resolveTxFxForDate: (
    currency: CurrencyCode,
    baseCurrency: CurrencyCode,
    eventDate: string,
    liveFxRates: readonly FxRateRecord[]
  ) => number | null
  nextSeqInDay: (eventDate: string) => number
  persistWritePlan: (plan: LedgerWritePlan) => void
  syncSplitDeltasForAssets: (assetIds: Iterable<string>) => void
  markSnapshotsDirtyFrom: (fromDate: string) => void
  bumpDbLedgerGeneration: () => number
}

// ---------------------------------------------------------------------------
// Read Queries & Full Unpaginated Export
// ---------------------------------------------------------------------------

export function getEventWithEntriesHelper(
  engine: SqliteEngine,
  eventId: string
): LedgerEventWithEntries | null {
  const evRow = engine.get<LedgerEventRow>('SELECT * FROM ledger_events WHERE id = ?', eventId)
  if (!evRow) return null
  const positionEntries = engine
    .all<PositionEntryRow>('SELECT * FROM position_entries WHERE event_id = ?', eventId)
    .map(mapPositionEntryRow)
  const cashEntries = engine
    .all<CashEntryRow>('SELECT * FROM cash_entries WHERE event_id = ?', eventId)
    .map(mapCashEntryRow)
  const cashCheckpoints = engine
    .all<CashCheckpointRow>('SELECT * FROM cash_checkpoints WHERE event_id = ?', eventId)
    .map(mapCashCheckpointRow)
  const calibrationEntries = engine
    .all<CalibrationEntryRow>('SELECT * FROM calibration_entries WHERE event_id = ?', eventId)
    .map(mapCalibrationRow)
  const journalRow = engine.get<JournalRow>(
    'SELECT * FROM trade_journals WHERE event_id = ?',
    eventId
  )
  return {
    event: mapEventRow(evRow),
    positionEntries,
    cashEntries,
    cashCheckpoints,
    calibrationEntries,
    journal: journalRow ? mapJournalRow(journalRow) : null
  }
}

export function listEventsHelper(
  engine: SqliteEngine,
  filter?: ListEventsFilter
): LedgerEventWithEntries[] {
  const clauses: string[] = []
  const params: Array<string | number> = []

  if (filter?.fromDate) {
    clauses.push('le.event_date >= ?')
    params.push(filter.fromDate)
  }
  if (filter?.toDate) {
    clauses.push('le.event_date <= ?')
    params.push(filter.toDate)
  }
  if (filter?.eventTypes && filter.eventTypes.length > 0) {
    const placeholders = filter.eventTypes.map(() => '?').join(', ')
    clauses.push(`le.event_type IN (${placeholders})`)
    params.push(...filter.eventTypes)
  }
  if (filter?.accountId) {
    clauses.push(
      `(EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.account_id = ?)
        OR EXISTS (SELECT 1 FROM cash_entries ce WHERE ce.event_id = le.id AND ce.account_id = ?)
        OR EXISTS (SELECT 1 FROM cash_checkpoints cc WHERE cc.event_id = le.id AND cc.account_id = ?))`
    )
    params.push(filter.accountId, filter.accountId, filter.accountId)
  }
  if (filter?.assetId) {
    clauses.push(
      `(EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.asset_id = ?)
        OR EXISTS (SELECT 1 FROM calibration_entries cal WHERE cal.event_id = le.id AND cal.asset_id = ?))`
    )
    params.push(filter.assetId, filter.assetId)
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const limit = Math.max(1, Math.min(500, filter?.limit ?? 200))
  const offset = Math.max(0, filter?.offset ?? 0)

  const eventRows = engine.all<LedgerEventRow>(
    `SELECT le.*
     FROM ledger_events le
     ${whereSql}
     ORDER BY le.event_date DESC, le.seq_in_day DESC, le.id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset
  )

  if (eventRows.length === 0) return []

  const ids = eventRows.map((r) => r.id)
  const ph = ids.map(() => '?').join(', ')

  const posMap = new Map<string, PositionEntryRecord[]>()
  for (const row of engine.all<PositionEntryRow>(
    `SELECT * FROM position_entries WHERE event_id IN (${ph})`,
    ...ids
  )) {
    const list = posMap.get(row.event_id) ?? []
    list.push(mapPositionEntryRow(row))
    posMap.set(row.event_id, list)
  }

  const cashMap = new Map<string, CashEntryRecord[]>()
  for (const row of engine.all<CashEntryRow>(
    `SELECT * FROM cash_entries WHERE event_id IN (${ph})`,
    ...ids
  )) {
    const list = cashMap.get(row.event_id) ?? []
    list.push(mapCashEntryRow(row))
    cashMap.set(row.event_id, list)
  }

  const cpMap = new Map<string, CashCheckpointRecord[]>()
  for (const row of engine.all<CashCheckpointRow>(
    `SELECT * FROM cash_checkpoints WHERE event_id IN (${ph})`,
    ...ids
  )) {
    const list = cpMap.get(row.event_id) ?? []
    list.push(mapCashCheckpointRow(row))
    cpMap.set(row.event_id, list)
  }

  const calMap = new Map<string, CalibrationEntryRecord[]>()
  for (const row of engine.all<CalibrationEntryRow>(
    `SELECT * FROM calibration_entries WHERE event_id IN (${ph})`,
    ...ids
  )) {
    const list = calMap.get(row.event_id) ?? []
    list.push(mapCalibrationRow(row))
    calMap.set(row.event_id, list)
  }

  const journalMap = new Map<string, TradeJournalRecord>()
  for (const row of engine.all<JournalRow>(
    `SELECT * FROM trade_journals WHERE event_id IN (${ph})`,
    ...ids
  )) {
    journalMap.set(row.event_id, mapJournalRow(row))
  }

  return eventRows.map((evRow) => ({
    event: mapEventRow(evRow),
    positionEntries: posMap.get(evRow.id) ?? [],
    cashEntries: cashMap.get(evRow.id) ?? [],
    cashCheckpoints: cpMap.get(evRow.id) ?? [],
    calibrationEntries: calMap.get(evRow.id) ?? [],
    journal: journalMap.get(evRow.id) ?? null
  }))
}

export function listPendingFundSubscriptionsHelper(
  engine: SqliteEngine
): PendingFundSubscriptionItem[] {
  const rows = engine.all<{
    event_id: string
    position_entry_id: string
    asset_id: string
    asset_symbol: string
    asset_name: string
    account_id: string
    account_name: string
    event_date: string
    seq_in_day: number
    gross_amount_minor: number
    fee_minor: number
    currency: CurrencyCode
    tx_fx_rate_micros: number
    base_amount_minor: number
    note: string | null
  }>(
    `SELECT le.id AS event_id,
            pe.id AS position_entry_id,
            pe.asset_id AS asset_id,
            a.symbol AS asset_symbol,
            a.name AS asset_name,
            pe.account_id AS account_id,
            acc.name AS account_name,
            le.event_date AS event_date,
            le.seq_in_day AS seq_in_day,
            pe.gross_amount_minor AS gross_amount_minor,
            pe.fee_minor AS fee_minor,
            pe.currency AS currency,
            pe.tx_fx_rate_micros AS tx_fx_rate_micros,
            pe.base_amount_minor AS base_amount_minor,
            le.note AS note
     FROM ledger_events le
     JOIN position_entries pe ON pe.event_id = le.id AND pe.pending_status = 'pending_confirm'
     JOIN assets a ON a.id = pe.asset_id
     JOIN accounts acc ON acc.id = pe.account_id
     WHERE le.event_type = 'FUND_SUBSCRIBE_PENDING'
       AND le.id NOT IN (
         SELECT reverses_event_id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
       )
       AND NOT EXISTS (
         SELECT 1 FROM ledger_events conf
         WHERE conf.event_type = 'FUND_SUBSCRIBE_CONFIRM'
           AND conf.transfer_pair_id = le.id
           AND conf.id NOT IN (
             SELECT reverses_event_id FROM ledger_events
             WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
           )
       )
     ORDER BY le.event_date DESC, le.seq_in_day DESC, le.id DESC`
  )

  return rows.map((r) => ({
    eventId: r.event_id,
    positionEntryId: r.position_entry_id,
    assetId: r.asset_id,
    assetSymbol: r.asset_symbol,
    assetName: r.asset_name,
    accountId: r.account_id,
    accountName: r.account_name,
    eventDate: r.event_date,
    seqInDay: r.seq_in_day,
    grossAmountMinor: r.gross_amount_minor,
    feeMinor: r.fee_minor,
    currency: r.currency,
    txFxRateMicros: r.tx_fx_rate_micros,
    baseAmountMinor: r.base_amount_minor,
    note: r.note
  }))
}

export function exportAllLedgerRowsHelper(
  engine: SqliteEngine,
  filter?: Omit<ListEventsFilter, 'limit' | 'offset'>
): ExportedLedgerLegRow[] {
  return engine.transaction(() => {
    const clauses: string[] = []
    const params: Array<string | number> = []

    if (filter?.fromDate) {
      clauses.push('le.event_date >= ?')
      params.push(filter.fromDate)
    }
    if (filter?.toDate) {
      clauses.push('le.event_date <= ?')
      params.push(filter.toDate)
    }
    if (filter?.eventTypes && filter.eventTypes.length > 0) {
      const placeholders = filter.eventTypes.map(() => '?').join(', ')
      clauses.push(`le.event_type IN (${placeholders})`)
      params.push(...filter.eventTypes)
    }
    if (filter?.accountId) {
      clauses.push(
        `(EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.account_id = ?)
          OR EXISTS (SELECT 1 FROM cash_entries ce WHERE ce.event_id = le.id AND ce.account_id = ?)
          OR EXISTS (SELECT 1 FROM cash_checkpoints cc WHERE cc.event_id = le.id AND cc.account_id = ?)
          OR EXISTS (
            SELECT 1 FROM calibration_entries cal
            JOIN assets a ON a.id = cal.asset_id
            WHERE cal.event_id = le.id AND (a.account_id = ? OR cal.linked_cash_account_id = ?)
          ))`
      )
      params.push(
        filter.accountId,
        filter.accountId,
        filter.accountId,
        filter.accountId,
        filter.accountId
      )
    }
    if (filter?.assetId) {
      clauses.push(
        `(EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id AND pe.asset_id = ?)
          OR EXISTS (SELECT 1 FROM calibration_entries cal WHERE cal.event_id = le.id AND cal.asset_id = ?))`
      )
      params.push(filter.assetId, filter.assetId)
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const eventRows = engine.all<LedgerEventRow>(
      `SELECT le.*
       FROM ledger_events le
       ${whereSql}
       ORDER BY le.event_date ASC, le.seq_in_day ASC, le.id ASC`,
      ...params
    )
    if (eventRows.length === 0) return []

    const accountNameById = new Map<string, string>()
    for (const acc of engine.all<{ id: string; name: string }>('SELECT id, name FROM accounts')) {
      accountNameById.set(acc.id, acc.name)
    }

    const assetMetaById = new Map<
      string,
      { symbol: string; name: string; accountId: string; currency: CurrencyCode }
    >()
    for (const a of engine.all<{
      id: string
      symbol: string
      name: string
      account_id: string
      currency: CurrencyCode
    }>('SELECT id, symbol, name, account_id, currency FROM assets')) {
      assetMetaById.set(a.id, {
        symbol: a.symbol,
        name: a.name,
        accountId: a.account_id,
        currency: a.currency
      })
    }

    const posMap = new Map<string, PositionEntryRecord[]>()
    const cashMap = new Map<string, CashEntryRecord[]>()
    const cpMap = new Map<string, CashCheckpointRecord[]>()
    const calMap = new Map<string, CalibrationEntryRecord[]>()

    const idChunks = chunkArray(
      eventRows.map((r) => r.id),
      500
    )
    for (const ids of idChunks) {
      const ph = ids.map(() => '?').join(', ')
      for (const row of engine.all<PositionEntryRow>(
        `SELECT * FROM position_entries WHERE event_id IN (${ph}) ORDER BY id ASC`,
        ...ids
      )) {
        const list = posMap.get(row.event_id) ?? []
        list.push(mapPositionEntryRow(row))
        posMap.set(row.event_id, list)
      }
      for (const row of engine.all<CashEntryRow>(
        `SELECT * FROM cash_entries WHERE event_id IN (${ph}) ORDER BY id ASC`,
        ...ids
      )) {
        const list = cashMap.get(row.event_id) ?? []
        list.push(mapCashEntryRow(row))
        cashMap.set(row.event_id, list)
      }
      for (const row of engine.all<CashCheckpointRow>(
        `SELECT * FROM cash_checkpoints WHERE event_id IN (${ph}) ORDER BY id ASC`,
        ...ids
      )) {
        const list = cpMap.get(row.event_id) ?? []
        list.push(mapCashCheckpointRow(row))
        cpMap.set(row.event_id, list)
      }
      for (const row of engine.all<CalibrationEntryRow>(
        `SELECT * FROM calibration_entries WHERE event_id IN (${ph}) ORDER BY id ASC`,
        ...ids
      )) {
        const list = calMap.get(row.event_id) ?? []
        list.push(mapCalibrationRow(row))
        calMap.set(row.event_id, list)
      }
    }

    const out: ExportedLedgerLegRow[] = []
    for (const evRow of eventRows) {
      const ev = mapEventRow(evRow)
      const baseFields = {
        eventId: ev.id,
        eventDate: ev.eventDate,
        seqInDay: ev.seqInDay,
        eventType: ev.eventType,
        source: ev.source,
        reversesEventId: ev.reversesEventId,
        transferPairId: ev.transferPairId,
        institutionCode: ev.institutionCode,
        externalAccountRef: ev.externalAccountRef,
        externalTxId: ev.externalTxId,
        note: ev.note,
        createdAt: ev.createdAt
      }

      const posLegs = posMap.get(ev.id) ?? []
      const cashLegs = cashMap.get(ev.id) ?? []
      const cpLegs = cpMap.get(ev.id) ?? []
      const calLegs = calMap.get(ev.id) ?? []

      for (const p of posLegs) {
        const assetMeta = assetMetaById.get(p.assetId)
        out.push({
          ...baseFields,
          legKind: 'position',
          legId: p.id,
          accountId: p.accountId,
          accountName: accountNameById.get(p.accountId) ?? null,
          groupIdSnapshot: p.groupIdSnapshot,
          includeInInvestmentSnapshot: p.includeInInvestmentSnapshot,
          assetId: p.assetId,
          assetSymbol: assetMeta?.symbol ?? null,
          assetName: assetMeta?.name ?? null,
          currency: p.currency,
          quantityDeltaScaled: p.quantityDeltaScaled,
          unitPriceScaled: p.unitPriceScaled,
          grossAmountMinor: p.grossAmountMinor,
          feeMinor: p.feeMinor,
          taxMinor: p.taxMinor,
          cashDeltaMinor: null,
          cashEntryRole: null,
          txFxRateMicros: p.txFxRateMicros,
          baseAmountMinor: p.baseAmountMinor,
          pendingStatus: p.pendingStatus,
          checkpointObservedTotalMinor: null,
          checkpointFrozenMinor: null,
          calibrationEntryKind: null,
          calibrationObservedBalanceMinor: null,
          calibrationPrincipalCostMinor: null
        })
      }

      for (const c of cashLegs) {
        out.push({
          ...baseFields,
          legKind: 'cash',
          legId: c.id,
          accountId: c.accountId,
          accountName: accountNameById.get(c.accountId) ?? null,
          groupIdSnapshot: c.groupIdSnapshot,
          includeInInvestmentSnapshot: c.includeInInvestmentSnapshot,
          assetId: null,
          assetSymbol: null,
          assetName: null,
          currency: c.currency,
          quantityDeltaScaled: null,
          unitPriceScaled: null,
          grossAmountMinor: null,
          feeMinor: null,
          taxMinor: null,
          cashDeltaMinor: c.amountDeltaMinor,
          cashEntryRole: c.entryRole,
          txFxRateMicros: c.txFxRateMicros,
          baseAmountMinor: c.baseAmountMinor,
          pendingStatus: null,
          checkpointObservedTotalMinor: null,
          checkpointFrozenMinor: null,
          calibrationEntryKind: null,
          calibrationObservedBalanceMinor: null,
          calibrationPrincipalCostMinor: null
        })
      }

      for (const cp of cpLegs) {
        out.push({
          ...baseFields,
          legKind: 'cash_checkpoint',
          legId: cp.id,
          accountId: cp.accountId,
          accountName: accountNameById.get(cp.accountId) ?? null,
          groupIdSnapshot: null,
          includeInInvestmentSnapshot: null,
          assetId: null,
          assetSymbol: null,
          assetName: null,
          currency: cp.currency,
          quantityDeltaScaled: null,
          unitPriceScaled: null,
          grossAmountMinor: null,
          feeMinor: null,
          taxMinor: null,
          cashDeltaMinor: null,
          cashEntryRole: null,
          txFxRateMicros: null,
          baseAmountMinor: null,
          pendingStatus: null,
          checkpointObservedTotalMinor: cp.observedTotalBalanceMinor,
          checkpointFrozenMinor: cp.frozenBalanceMinor,
          calibrationEntryKind: null,
          calibrationObservedBalanceMinor: null,
          calibrationPrincipalCostMinor: null
        })
      }

      for (const cal of calLegs) {
        const assetMeta = assetMetaById.get(cal.assetId)
        const calAcctId = assetMeta?.accountId ?? cal.linkedCashAccountId ?? null
        out.push({
          ...baseFields,
          legKind: 'calibration',
          legId: cal.id,
          accountId: calAcctId,
          accountName: calAcctId ? (accountNameById.get(calAcctId) ?? null) : null,
          groupIdSnapshot: null,
          includeInInvestmentSnapshot: null,
          assetId: cal.assetId,
          assetSymbol: assetMeta?.symbol ?? null,
          assetName: assetMeta?.name ?? null,
          currency: assetMeta?.currency ?? null,
          quantityDeltaScaled: null,
          unitPriceScaled: null,
          grossAmountMinor: null,
          feeMinor: null,
          taxMinor: null,
          cashDeltaMinor: null,
          cashEntryRole: null,
          txFxRateMicros: null,
          baseAmountMinor: null,
          pendingStatus: null,
          checkpointObservedTotalMinor: null,
          checkpointFrozenMinor: null,
          calibrationEntryKind: cal.entryKind,
          calibrationObservedBalanceMinor: cal.observedBalanceMinor,
          calibrationPrincipalCostMinor: cal.principalCostMinor
        })
      }

      if (
        posLegs.length === 0 &&
        cashLegs.length === 0 &&
        cpLegs.length === 0 &&
        calLegs.length === 0
      ) {
        out.push({
          ...baseFields,
          legKind: 'event_only',
          legId: null,
          accountId: null,
          accountName: null,
          groupIdSnapshot: null,
          includeInInvestmentSnapshot: null,
          assetId: null,
          assetSymbol: null,
          assetName: null,
          currency: null,
          quantityDeltaScaled: null,
          unitPriceScaled: null,
          grossAmountMinor: null,
          feeMinor: null,
          taxMinor: null,
          cashDeltaMinor: null,
          cashEntryRole: null,
          txFxRateMicros: null,
          baseAmountMinor: null,
          pendingStatus: null,
          checkpointObservedTotalMinor: null,
          checkpointFrozenMinor: null,
          calibrationEntryKind: null,
          calibrationObservedBalanceMinor: null,
          calibrationPrincipalCostMinor: null
        })
      }
    }

    return out
  })
}

export function listPositionsHelper(
  deps: Pick<
    PortfolioTxLedgerDeps,
    'engine' | 'getBaseCurrency' | 'getTodayIso' | 'loadAllLedgerData'
  >,
  options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }
): ComputedPosition[] {
  const baseCurrency = deps.getBaseCurrency()
  const data = deps.loadAllLedgerData()
  const effectiveAsOf = options?.asOfDate
  const todayIso = deps.getTodayIso()
  const isHistorical = effectiveAsOf !== undefined && effectiveAsOf < todayIso
  const quotesForDate = isHistorical
    ? resolveValuationQuotesForDate(deps.engine, todayIso, data.assets, data.quotes, effectiveAsOf)
    : data.quotes
  const fxForDate = isHistorical
    ? resolveValuationFxForDate(deps.engine, todayIso, effectiveAsOf, data.fxRates).fxRateMap
    : data.fxRateMap
  const computed = computeAssetPositions(
    data.assets,
    data.events,
    data.positionEntries,
    data.calibrationEntries,
    quotesForDate,
    fxForDate,
    baseCurrency,
    {
      accounts: data.accounts,
      cashEntries: data.cashEntries,
      asOfDate: effectiveAsOf
    }
  )

  const scope = options?.scope
  const groupKey = options?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const filtered =
    !scope && groupKey === ALL_GROUP_SCOPE_KEY
      ? computed
      : computed.filter((pos) => {
          if (
            scope === 'investment' &&
            (!pos.includeInInvestment || isNonInvestmentAssetClass(pos.asset.assetClass))
          ) {
            return false
          }
          if (groupKey !== ALL_GROUP_SCOPE_KEY && pos.effectiveGroupId !== groupKey) {
            return false
          }
          return true
        })

  const instrumentIds = filtered
    .map((pos) => pos.asset.instrumentId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
  if (instrumentIds.length === 0) {
    return filtered
  }

  const seriesByInstrument = loadRecentPriceSeriesByInstrumentId(deps.engine, instrumentIds, {
    maxDays: 30,
    asOfDate: effectiveAsOf
  })
  if (seriesByInstrument.size === 0) {
    return filtered
  }

  return filtered.map((pos) => {
    const instId = pos.asset.instrumentId
    const series = instId ? seriesByInstrument.get(instId) : undefined
    if (!series || series.length < 2) {
      return pos
    }
    return {
      ...pos,
      recentPriceSeries: series
    }
  })
}

export function listCashBalancesHelper(
  deps: Pick<PortfolioTxLedgerDeps, 'loadAllLedgerData'>,
  options?: { asOfDate?: string }
): CashAccountBalance[] {
  const data = deps.loadAllLedgerData()
  return computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    options?.asOfDate
  )
}

// ---------------------------------------------------------------------------
// Atomic Ledger Writes & Reversals
// ---------------------------------------------------------------------------

export function recordTradeHelper(
  deps: PortfolioTxLedgerDeps,
  input: RecordTradeInput,
  meta?: {
    source?: LedgerEventRecord['source']
    institutionCode?: string | null
    externalAccountRef?: string | null
    externalTxId?: string | null
    contentFingerprintOverride?: string | null
  }
): LedgerEventWithEntries {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const sourceAccount = deps.getAccountById(input.accountId)
      if (!sourceAccount) {
        throw new DbEngineError('NOT_FOUND', `Source account not found: ${input.accountId}`)
      }
      const cashAccount = input.cashAccountId
        ? deps.getAccountById(input.cashAccountId)
        : sourceAccount
      if (input.cashAccountId && !cashAccount) {
        throw new DbEngineError('NOT_FOUND', `Cash account not found: ${input.cashAccountId}`)
      }
      const targetAccount = input.targetAccountId
        ? deps.getAccountById(input.targetAccountId)
        : null
      if (input.targetAccountId && !targetAccount) {
        throw new DbEngineError('NOT_FOUND', `Target account not found: ${input.targetAccountId}`)
      }

      const asset = input.assetId ? deps.getAssetById(input.assetId) : null
      if (input.assetId && !asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      }

      // Invariant: Strict account/trackingMode/currency invariants before touching the ledger
      if (asset) {
        if (asset.accountId !== sourceAccount.id) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Asset "${asset.symbol}" (${asset.id}) belongs to account "${asset.accountId}", not "${sourceAccount.id}"`
          )
        }
        if (asset.trackingMode !== 'ledger') {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Asset "${asset.symbol}" uses calibration tracking mode and cannot accept Track A event "${input.eventType}"; use recordCalibration instead`
          )
        }
        if (POSITION_PRICED_EVENT_TYPES.has(input.eventType) && input.currency !== asset.currency) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Event currency "${input.currency}" does not match asset "${asset.symbol}" currency "${asset.currency}"`
          )
        }
      }

      let targetAsset: AssetRecord | null = null
      if (input.eventType === 'TRANSFER_INTERNAL') {
        if (!targetAccount) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            'TRANSFER_INTERNAL requires targetAccountId'
          )
        }
        if (targetAccount.id === sourceAccount.id) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            'TRANSFER_INTERNAL targetAccountId must differ from source accountId'
          )
        }
        if (asset) {
          if (input.targetAssetId) {
            const explicitTarget = deps.getAssetById(input.targetAssetId)
            if (!explicitTarget) {
              throw new DbEngineError(
                'NOT_FOUND',
                `Target asset not found: ${input.targetAssetId}`
              )
            }
            if (
              explicitTarget.accountId !== targetAccount.id ||
              explicitTarget.market !== asset.market ||
              explicitTarget.symbol !== asset.symbol ||
              explicitTarget.currency !== asset.currency ||
              explicitTarget.trackingMode !== 'ledger'
            ) {
              throw new DbEngineError(
                'VALIDATION_ERROR',
                `Target asset "${explicitTarget.id}" does not match destination account or source asset identity (${asset.market}:${asset.symbol}:${asset.currency}:ledger)`
              )
            }
            targetAsset = explicitTarget
          } else {
            const matchingTarget = deps.engine.get<AssetRow>(
              `SELECT * FROM assets
               WHERE account_id = ?
                 AND market = ?
                 AND symbol = ?
                 AND currency = ?
                 AND tracking_mode = 'ledger'
                 AND archived = 0
               LIMIT 1`,
              targetAccount.id,
              asset.market,
              asset.symbol,
              asset.currency
            )
            if (matchingTarget) {
              targetAsset = mapAssetRow(matchingTarget)
            } else {
              // Atomically create a distinct AssetRecord in targetAccount sharing the same canonical instrument_id
              const newTargetAssetId = deps.idGenerator()
              const sharedInstrumentId =
                asset.instrumentId ??
                deps.ensureInstrumentForAssetInternal({
                  market: asset.market,
                  symbol: asset.symbol,
                  name: asset.name,
                  currency: asset.currency,
                  priceUnit: asset.priceUnit,
                  assetClass: asset.assetClass
                }).id
              const includeInInvestment = isNonInvestmentAssetClass(asset.assetClass)
                ? 0
                : asset.includeInInvestment
                  ? 1
                  : 0
              deps.engine.run(
                `INSERT INTO assets (
                  id, symbol, market, asset_class, name, currency, price_unit, quote_mode,
                  tracking_mode, lot_size_scaled, allow_fractional, min_trade_minor,
                  default_fee_bps, include_in_investment, account_id, group_id, instrument_id, metadata_json, archived
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
                newTargetAssetId,
                asset.symbol,
                asset.market,
                asset.assetClass,
                asset.name,
                asset.currency,
                asset.priceUnit,
                asset.quoteMode,
                asset.trackingMode,
                asset.lotSizeScaled,
                asset.allowFractional ? 1 : 0,
                asset.minTradeMinor,
                asset.defaultFeeBps,
                includeInInvestment,
                targetAccount.id,
                targetAccount.groupId,
                sharedInstrumentId,
                asset.metadataJson
              )
              // Copy ONLY non-manual official quote if present so newly materialized target asset retains
              // immediate official valuation without leaking the source account's manual override (P1-01 B)
              deps.engine.run(
                `INSERT OR IGNORE INTO quotes_cache (
                  asset_id, official_price_scaled, prev_close_scaled, change_bps, currency,
                  price_unit, quote_at, fetched_at, nav_date, source,
                  manual_override_price_scaled, manual_override_at
                )
                SELECT ?, official_price_scaled, prev_close_scaled, change_bps, currency,
                       price_unit, quote_at, fetched_at, nav_date, source,
                       NULL, NULL
                FROM quotes_cache
                WHERE asset_id = ?
                  AND source != 'manual'`,
                newTargetAssetId,
                asset.id
              )
              targetAsset = mapAssetRow(
                deps.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', newTargetAssetId)!
              )
            }
          }
        }
      }

      const baseCurrency = deps.getBaseCurrency()
      const data = deps.loadAllLedgerData()

      // Resolve FX rate if cross-currency and omitted in input (historical dates never fall back to future spot FX)
      let txFxRateMicros = input.txFxRateMicros
      if (input.currency !== baseCurrency && !txFxRateMicros) {
        const resolved = deps.resolveTxFxForDate(
          input.currency,
          baseCurrency,
          input.eventDate,
          data.fxRates
        )
        if (resolved !== null) {
          txFxRateMicros = resolved
        } else if (input.eventDate < deps.getTodayIso()) {
          throw new DbEngineError(
            'MISSING_HISTORICAL_FX',
            `Missing historical FX rate for ${input.currency}/${baseCurrency} on or before ${input.eventDate}; refusing silent spot fallback`
          )
        }
      }

      // Invariant: Allocate seqInDay first, then evaluate holdings strictly BEFORE (eventDate, seqInDay)
      const seqInDay = deps.nextSeqInDay(input.eventDate)
      let currentPositionQtyScaled: number | undefined
      let currentPositionCostBasisMinor: number | undefined
      if (
        asset &&
        (input.eventType === 'SELL' ||
          input.eventType === 'SPLIT' ||
          input.eventType === 'TRANSFER_INTERNAL')
      ) {
        const posList = computeAssetPositions(
          [asset],
          data.events,
          data.positionEntries,
          data.calibrationEntries,
          data.quotes,
          data.fxRateMap,
          baseCurrency,
          {
            accounts: data.accounts,
            cashEntries: data.cashEntries,
            asOfCutoff: { date: input.eventDate, seqInDay, inclusive: false }
          }
        )
        currentPositionQtyScaled = posList[0]?.quantityScaled ?? 0
        currentPositionCostBasisMinor = posList[0]?.costBasisMinor ?? 0
      }

      const plan = buildTradeEventPlan({
        input: { ...input, txFxRateMicros },
        sourceAccount,
        cashAccount,
        targetAccount,
        asset,
        targetAsset,
        baseCurrency,
        seqInDay,
        currentPositionQtyScaled,
        currentPositionCostBasisMinor,
        source: meta?.source ?? 'manual',
        institutionCode: meta?.institutionCode ?? null,
        externalAccountRef: meta?.externalAccountRef ?? null,
        externalTxId: meta?.externalTxId ?? null,
        idGenerator: deps.idGenerator,
        nowIso: deps.nowProvider().toISOString()
      })

      if (meta?.contentFingerprintOverride && plan.events.length > 0) {
        plan.events[0] = {
          ...plan.events[0],
          contentFingerprint: meta.contentFingerprintOverride
        }
      }

      deps.persistWritePlan(plan)

      // Invariant:& R2 #11: Sync any split deltas & run full post-insert chronological replay
      // across ALL affected assets (no asOfDate cap) so backdated edits/splits never leave negative or phantom qty!
      if (plan.positionEntries.length > 0) {
        const affectedAssetIds = new Set(plan.positionEntries.map((p) => p.assetId))
        deps.syncSplitDeltasForAssets(affectedAssetIds)
        const afterData = deps.loadAllLedgerData()
        const affectedAssets = afterData.assets.filter((a) => affectedAssetIds.has(a.id))
        computeAssetPositions(
          affectedAssets,
          afterData.events,
          afterData.positionEntries,
          afterData.calibrationEntries,
          afterData.quotes,
          afterData.fxRateMap,
          baseCurrency,
          { accounts: afterData.accounts, cashEntries: afterData.cashEntries }
        )
      }

      deps.markSnapshotsDirtyFrom(input.eventDate)
      deps.bumpDbLedgerGeneration()

      return {
        event: plan.events[0],
        positionEntries: plan.positionEntries,
        cashEntries: plan.cashEntries,
        cashCheckpoints: plan.cashCheckpoints,
        calibrationEntries: plan.calibrationEntries,
        journal: plan.journal
      }
    })
  } catch (err) {
    translateEngineError(err)
  }
}

/**
 * Deterministic, double-entry-safe stock split / reverse split corporate action.
 * Scales quantity multiplicatively (`qty * numerator / denominator`) while preserving total
 * cost basis unchanged (`grossAmountMinor = 0`, `baseAmountMinor = 0`, `cashEntries = []`),
 * guaranteeing zero external cashflow, zero TWR/XIRR discontinuity, and full `REVERSAL` support.
 */
export function applyStockSplitHelper(
  deps: PortfolioTxLedgerDeps,
  input: ApplyStockSplitInput
): ApplyStockSplitResponse {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const asset = deps.getAssetById(input.assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      }
      if (asset.trackingMode !== 'ledger') {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Asset "${asset.symbol}" uses calibration tracking mode and cannot accept a stock split`
        )
      }
      const sourceAccount = deps.getAccountById(asset.accountId)
      if (!sourceAccount) {
        throw new DbEngineError('NOT_FOUND', `Source account not found: ${asset.accountId}`)
      }

      const splitRatioMicros = computeStockSplitRatioMicros(
        input.ratioNumerator,
        input.ratioDenominator
      )

      const baseCurrency = deps.getBaseCurrency()
      const data = deps.loadAllLedgerData()

      // Stock splits generate zero cash/cost delta; resolve historical FX if present,
      // otherwise safely fall back to live FX or unity scale so historical corporate actions
      // on foreign equities are never blocked by missing historical FX rows.
      let txFxRateMicros = FX_SCALE
      if (asset.currency !== baseCurrency) {
        const histFx = deps.resolveTxFxForDate(
          asset.currency,
          baseCurrency,
          input.eventDate,
          data.fxRates
        )
        const liveFx = resolveFxRateMicros(asset.currency, baseCurrency, data.fxRateMap)
        txFxRateMicros = histFx ?? liveFx ?? FX_SCALE
      }

      const seqInDay = deps.nextSeqInDay(input.eventDate)
      const prePositions = computeAssetPositions(
        [asset],
        data.events,
        data.positionEntries,
        data.calibrationEntries,
        data.quotes,
        data.fxRateMap,
        baseCurrency,
        {
          accounts: data.accounts,
          cashEntries: data.cashEntries,
          asOfCutoff: { date: input.eventDate, seqInDay, inclusive: false }
        }
      )
      const previousQuantityScaled = prePositions[0]?.quantityScaled ?? 0
      const costBasisMinor = prePositions[0]?.costBasisMinor ?? 0
      if (previousQuantityScaled <= 0) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Cannot apply stock split to "${asset.symbol}" because open quantity prior to ${input.eventDate} is zero`
        )
      }

      const newQuantityScaled = toSafeNumber(
        mulDivHalfEven(
          BigInt(previousQuantityScaled),
          BigInt(splitRatioMicros),
          FX_SCALE_BIGINT
        ),
        'newQuantityScaled'
      )
      if (newQuantityScaled <= 0) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Stock split results in zero shares; check ratioNumerator and ratioDenominator'
        )
      }

      const plan = buildTradeEventPlan({
        input: {
          eventType: 'SPLIT',
          eventDate: input.eventDate,
          accountId: sourceAccount.id,
          assetId: asset.id,
          linkCashAccount: false,
          grossAmountMinor: 0,
          currency: asset.currency,
          txFxRateMicros,
          splitRatioNumerator: input.ratioNumerator,
          splitRatioDenominator: input.ratioDenominator,
          note: input.note ?? null
        },
        sourceAccount,
        cashAccount: sourceAccount,
        targetAccount: null,
        asset,
        targetAsset: null,
        baseCurrency,
        seqInDay,
        currentPositionQtyScaled: previousQuantityScaled,
        currentPositionCostBasisMinor: costBasisMinor,
        source: 'manual',
        idGenerator: deps.idGenerator,
        nowIso: deps.nowProvider().toISOString()
      })

      deps.persistWritePlan(plan)
      deps.syncSplitDeltasForAssets([asset.id])

      // Full chronological replay across entire asset history (rolls back atomically if a
      // backdated reverse split would cause oversell on any subsequent SELL event).
      const afterData = deps.loadAllLedgerData()
      const afterAsset = afterData.assets.filter((a) => a.id === asset.id)
      computeAssetPositions(
        afterAsset,
        afterData.events,
        afterData.positionEntries,
        afterData.calibrationEntries,
        afterData.quotes,
        afterData.fxRateMap,
        baseCurrency,
        { accounts: afterData.accounts, cashEntries: afterData.cashEntries }
      )

      deps.markSnapshotsDirtyFrom(input.eventDate)
      deps.bumpDbLedgerGeneration()

      const eventRecord = plan.events[0]
      const persistedEvent = getEventWithEntriesHelper(deps.engine, eventRecord.id) ?? {
        event: eventRecord,
        positionEntries: plan.positionEntries,
        cashEntries: plan.cashEntries,
        cashCheckpoints: plan.cashCheckpoints,
        calibrationEntries: plan.calibrationEntries,
        journal: plan.journal
      }

      return {
        eventId: eventRecord.id,
        assetId: asset.id,
        eventDate: input.eventDate,
        ratioNumerator: input.ratioNumerator,
        ratioDenominator: input.ratioDenominator,
        splitRatioMicros,
        previousQuantityScaled,
        newQuantityScaled,
        costBasisMinor,
        event: persistedEvent
      }
    })
  } catch (err) {
    translateEngineError(err)
  }
}

export function confirmPendingFundHelper(
  deps: Pick<
    PortfolioTxLedgerDeps,
    | 'engine'
    | 'writeGate'
    | 'nowProvider'
    | 'idGenerator'
    | 'getBaseCurrency'
    | 'nextSeqInDay'
    | 'persistWritePlan'
    | 'syncSplitDeltasForAssets'
    | 'loadAllLedgerData'
    | 'markSnapshotsDirtyFrom'
    | 'bumpDbLedgerGeneration'
  >,
  input: ConfirmPendingFundInput
): LedgerEventWithEntries {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const pendingEvRow = deps.engine.get<LedgerEventRow>(
        'SELECT * FROM ledger_events WHERE id = ?',
        input.pendingEventId
      )
      if (!pendingEvRow) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Pending fund event not found: ${input.pendingEventId}`
        )
      }

      const alreadyReversed = deps.engine.get<{ id: string }>(
        `SELECT id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id = ?`,
        input.pendingEventId
      )
      if (alreadyReversed) {
        throw new DbEngineError(
          'CONFLICT',
          `Pending fund event ${input.pendingEventId} was already reversed`
        )
      }

      const alreadyConfirmed = deps.engine.get<{ id: string }>(
        `SELECT id FROM ledger_events
         WHERE event_type = 'FUND_SUBSCRIBE_CONFIRM'
           AND transfer_pair_id = ?
           AND id NOT IN (
             SELECT reverses_event_id FROM ledger_events
             WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
           )`,
        input.pendingEventId
      )
      if (alreadyConfirmed) {
        throw new DbEngineError(
          'CONFLICT',
          `Pending fund event ${input.pendingEventId} has already been confirmed or cancelled`
        )
      }

      const pendingPosRow = deps.engine.get<PositionEntryRow>(
        'SELECT * FROM position_entries WHERE event_id = ? LIMIT 1',
        input.pendingEventId
      )
      if (!pendingPosRow) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Position entry not found for pending fund event: ${input.pendingEventId}`
        )
      }
      const pendingCashRow = deps.engine.get<CashEntryRow>(
        'SELECT * FROM cash_entries WHERE event_id = ? LIMIT 1',
        input.pendingEventId
      )

      const plan = buildConfirmPendingFundPlan({
        input,
        pendingEvent: mapEventRow(pendingEvRow),
        pendingPositionEntry: mapPositionEntryRow(pendingPosRow),
        pendingCashEntry: pendingCashRow ? mapCashEntryRow(pendingCashRow) : null,
        baseCurrency: deps.getBaseCurrency(),
        seqInDay: deps.nextSeqInDay(input.confirmDate),
        idGenerator: deps.idGenerator,
        nowIso: deps.nowProvider().toISOString()
      })

      deps.persistWritePlan(plan)
      if (plan.positionEntries.length > 0) {
        const affectedAssetIds = new Set(plan.positionEntries.map((p) => p.assetId))
        deps.syncSplitDeltasForAssets(affectedAssetIds)
        const afterData = deps.loadAllLedgerData()
        const affectedAssets = afterData.assets.filter((a) => affectedAssetIds.has(a.id))
        computeAssetPositions(
          affectedAssets,
          afterData.events,
          afterData.positionEntries,
          afterData.calibrationEntries,
          afterData.quotes,
          afterData.fxRateMap,
          deps.getBaseCurrency(),
          { accounts: afterData.accounts, cashEntries: afterData.cashEntries }
        )
      }
      deps.markSnapshotsDirtyFrom(input.confirmDate)
      deps.bumpDbLedgerGeneration()

      return {
        event: plan.events[0],
        positionEntries: plan.positionEntries,
        cashEntries: plan.cashEntries,
        cashCheckpoints: plan.cashCheckpoints,
        calibrationEntries: plan.calibrationEntries,
        journal: null
      }
    })
  } catch (err) {
    translateEngineError(err)
  }
}

export function recordCalibrationHelper(
  deps: Pick<
    PortfolioTxLedgerDeps,
    | 'engine'
    | 'writeGate'
    | 'nowProvider'
    | 'idGenerator'
    | 'getBaseCurrency'
    | 'getTodayIso'
    | 'getFxRates'
    | 'getAccountById'
    | 'getAssetById'
    | 'resolveTxFxForDate'
    | 'nextSeqInDay'
    | 'persistWritePlan'
    | 'markSnapshotsDirtyFrom'
    | 'bumpDbLedgerGeneration'
  >,
  input: RecordCalibrationInput
): LedgerEventWithEntries {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const asset = deps.getAssetById(input.assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      }
      // Invariant: Reject Track B calibration entries on Track A ledger assets
      if (asset.trackingMode !== 'calibration') {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Asset "${asset.symbol}" uses ledger tracking mode and cannot accept calibration entry`
        )
      }
      const assetAccount = deps.getAccountById(asset.accountId)
      if (!assetAccount) {
        throw new DbEngineError('NOT_FOUND', `Asset account not found: ${asset.accountId}`)
      }
      const linkedCashAccount = input.linkedCashAccountId
        ? deps.getAccountById(input.linkedCashAccountId)
        : null
      if (input.linkedCashAccountId && !linkedCashAccount) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Linked cash account not found: ${input.linkedCashAccountId}`
        )
      }

      // Invariant: Allocate seqInDay first, then query predecessor strictly BEFORE (observedDate, seqInDay)
      const seqInDay = deps.nextSeqInDay(input.observedDate)
      const prevRow = deps.engine.get<CalibrationEntryRow>(
        `SELECT ce.*
         FROM calibration_entries ce
         WHERE ce.asset_id = ?
           AND (ce.observed_date < ? OR (ce.observed_date = ? AND ce.seq_in_day < ?))
           AND ce.event_id NOT IN (
             SELECT reverses_event_id FROM ledger_events
             WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
           )
         ORDER BY ce.observed_date DESC, ce.seq_in_day DESC, ce.id DESC
         LIMIT 1`,
        asset.id,
        input.observedDate,
        input.observedDate,
        seqInDay
      )

      const baseCurrency = deps.getBaseCurrency()
      let txFxRateMicros = input.txFxRateMicros
      if (asset.currency !== baseCurrency && !txFxRateMicros) {
        const resolved = deps.resolveTxFxForDate(
          asset.currency,
          baseCurrency,
          input.observedDate,
          deps.getFxRates()
        )
        if (resolved !== null) {
          txFxRateMicros = resolved
        } else if (input.observedDate < deps.getTodayIso()) {
          throw new DbEngineError(
            'MISSING_HISTORICAL_FX',
            `Missing historical FX rate for ${asset.currency}/${baseCurrency} on or before ${input.observedDate}; refusing silent spot fallback`
          )
        }
      }

      const plan = buildCalibrationEventPlan({
        input: { ...input, txFxRateMicros },
        asset,
        assetAccount,
        linkedCashAccount,
        baseCurrency,
        seqInDay,
        previousCalibration: prevRow ? mapCalibrationRow(prevRow) : null,
        idGenerator: deps.idGenerator,
        nowIso: deps.nowProvider().toISOString()
      })

      deps.persistWritePlan(plan)
      deps.markSnapshotsDirtyFrom(input.observedDate)
      deps.bumpDbLedgerGeneration()

      return {
        event: plan.events[0],
        positionEntries: plan.positionEntries,
        cashEntries: plan.cashEntries,
        cashCheckpoints: plan.cashCheckpoints,
        calibrationEntries: plan.calibrationEntries,
        journal: null
      }
    })
  } catch (err) {
    translateEngineError(err)
  }
}

export function recordCashCheckpointHelper(
  deps: Pick<
    PortfolioTxLedgerDeps,
    | 'engine'
    | 'writeGate'
    | 'nowProvider'
    | 'idGenerator'
    | 'getAccountById'
    | 'nextSeqInDay'
    | 'persistWritePlan'
    | 'markSnapshotsDirtyFrom'
    | 'bumpDbLedgerGeneration'
  >,
  input: RecordCashCheckpointInput
): LedgerEventWithEntries {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const account = deps.getAccountById(input.accountId)
      if (!account) {
        throw new DbEngineError('NOT_FOUND', `Account not found: ${input.accountId}`)
      }
      const plan = buildCashCheckpointPlan({
        input,
        account,
        seqInDay: deps.nextSeqInDay(input.observedDate),
        idGenerator: deps.idGenerator,
        nowIso: deps.nowProvider().toISOString()
      })

      deps.persistWritePlan(plan)
      deps.markSnapshotsDirtyFrom(input.observedDate)
      deps.bumpDbLedgerGeneration()

      return {
        event: plan.events[0],
        positionEntries: plan.positionEntries,
        cashEntries: plan.cashEntries,
        cashCheckpoints: plan.cashCheckpoints,
        calibrationEntries: plan.calibrationEntries,
        journal: null
      }
    })
  } catch (err) {
    translateEngineError(err)
  }
}

export function reverseEventHelper(
  deps: Pick<
    PortfolioTxLedgerDeps,
    | 'engine'
    | 'writeGate'
    | 'nowProvider'
    | 'idGenerator'
    | 'getBaseCurrency'
    | 'nextSeqInDay'
    | 'persistWritePlan'
    | 'syncSplitDeltasForAssets'
    | 'loadAllLedgerData'
    | 'markSnapshotsDirtyFrom'
    | 'bumpDbLedgerGeneration'
  >,
  eventId: string,
  note?: string | null
): LedgerEventWithEntries {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const original = getEventWithEntriesHelper(deps.engine, eventId)
      if (!original) {
        throw new DbEngineError('NOT_FOUND', `Ledger event not found: ${eventId}`)
      }
      if (original.event.eventType === 'REVERSAL') {
        throw new DbEngineError('CONFLICT', `Event ${eventId} is already a REVERSAL`)
      }
      if (original.event.eventType === 'REPAYMENT') {
        throw new DbEngineError(
          'CONFLICT',
          `Repayment event ${eventId} must be reversed via ObligationsRepository.reverseRepayment`
        )
      }
      const existingRev = deps.engine.get<{ id: string }>(
        `SELECT id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id = ?`,
        eventId
      )
      if (existingRev) {
        throw new DbEngineError('CONFLICT', `Event ${eventId} has already been reversed`)
      }

      // Invariant: Refuse reversing a parent FUND_SUBSCRIBE_PENDING while an active confirmation exists
      if (original.event.eventType === 'FUND_SUBSCRIBE_PENDING') {
        const activeConfirm = deps.engine.get<{ id: string }>(
          `SELECT id FROM ledger_events
           WHERE event_type = 'FUND_SUBSCRIBE_CONFIRM'
             AND transfer_pair_id = ?
             AND id NOT IN (
               SELECT reverses_event_id FROM ledger_events
               WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
             )
           LIMIT 1`,
          eventId
        )
        if (activeConfirm) {
          throw new DbEngineError(
            'CONFLICT',
            `Cannot reverse FUND_SUBSCRIBE_PENDING (${eventId}) while active FUND_SUBSCRIBE_CONFIRM (${activeConfirm.id}) exists; reverse the confirmation first`
          )
        }
      }

      // If reversing one leg of an atomic DRIP pair (DIVIDEND + BUY sharing transferPairId),
      // also reverse the paired leg atomically so cash & shares remain balanced.
      const eventsToReverse: LedgerEventWithEntries[] = [original]
      if (
        original.event.transferPairId &&
        (original.event.eventType === 'DIVIDEND' || original.event.eventType === 'BUY')
      ) {
        const siblingRows = deps.engine.all<LedgerEventRow>(
          `SELECT * FROM ledger_events
           WHERE transfer_pair_id = ? AND id != ? AND event_type IN ('DIVIDEND', 'BUY')`,
          original.event.transferPairId,
          original.event.id
        )
        for (const sibRow of siblingRows) {
          const sibRev = deps.engine.get<{ id: string }>(
            `SELECT id FROM ledger_events
             WHERE event_type = 'REVERSAL' AND reverses_event_id = ?`,
            sibRow.id
          )
          if (!sibRev) {
            const sibFull = getEventWithEntriesHelper(deps.engine, sibRow.id)
            if (sibFull) eventsToReverse.push(sibFull)
          }
        }
      }

      const nowIso = deps.nowProvider().toISOString()
      const allAffectedAssetIds = new Set<string>()
      let primaryPlan: LedgerWritePlan | null = null

      for (const targetEv of eventsToReverse) {
        const reversalDate = targetEv.event.eventDate
        const plan = buildReversalPlan(
          targetEv.event,
          {
            positionEntries: targetEv.positionEntries,
            cashEntries: targetEv.cashEntries,
            cashCheckpoints: targetEv.cashCheckpoints,
            calibrationEntries: targetEv.calibrationEntries
          },
          {
            reversalDate,
            seqInDay: deps.nextSeqInDay(reversalDate),
            note: note ?? null,
            idGenerator: deps.idGenerator,
            nowIso
          }
        )
        deps.persistWritePlan(plan)
        if (!primaryPlan) primaryPlan = plan
        for (const p of targetEv.positionEntries) {
          allAffectedAssetIds.add(p.assetId)
        }
      }

      // Hardening: Sync dependent SPLIT deltas and verify reversing does NOT leave negative settled position
      if (allAffectedAssetIds.size > 0) {
        deps.syncSplitDeltasForAssets(allAffectedAssetIds)
        const affectedAssetIds = Array.from(allAffectedAssetIds)
        const data = deps.loadAllLedgerData()
        const affectedAssets = data.assets.filter((a) => affectedAssetIds.includes(a.id))
        computeAssetPositions(
          affectedAssets,
          data.events,
          data.positionEntries,
          data.calibrationEntries,
          data.quotes,
          data.fxRateMap,
          deps.getBaseCurrency(),
          { accounts: data.accounts, cashEntries: data.cashEntries }
        )
      }

      deps.markSnapshotsDirtyFrom(original.event.eventDate)
      deps.bumpDbLedgerGeneration()

      const plan = primaryPlan!
      return {
        event: plan.events[0],
        positionEntries: plan.positionEntries,
        cashEntries: plan.cashEntries,
        cashCheckpoints: plan.cashCheckpoints,
        calibrationEntries: plan.calibrationEntries,
        journal: null
      }
    })
  } catch (err) {
    translateEngineError(err)
  }
}
