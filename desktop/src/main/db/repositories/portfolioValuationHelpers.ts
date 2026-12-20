// Portfolio valuation, historical point-in-time FX/quote resolution, credit-card debt
// aggregation, overview computation, and Forward-Only TWR daily snapshot helpers
// extracted from `portfolioRepo.ts` for Gildstep v1.6.0 modularization.

import type {
  AccountRecord,
  AppSettings,
  AssetRecord,
  CardStatementRecord,
  CashAccountBalance,
  CashCheckpointRecord,
  ComputedPosition,
  CurrencyCode,
  DisplayCurrencyCode,
  FxRateRecord,
  LedgerEventRecord,
  PaymentAllocationRecord,
  PortfolioGroupRecord,
  PortfolioSnapshotRecord,
  PortfolioSummary,
  QuoteCacheRecord,
  RepaymentPaymentRecord,
  TwrSeriesResult,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../../../shared/types/domain'
import type { GetOverviewInput } from '../../../shared/types/ipc'
import {
  FX_SCALE,
  PRICE_SCALE,
  convertMinorCurrency,
  toSafeNumber
} from '../../../shared/engine/money'
import {
  collectCancelledEventIds,
  compareChronological,
  computeAllCashAccountBalances,
  extractExternalCashflows,
  isInScope,
  type ScopeFilter
} from '../../../shared/engine/ledger'
import {
  computeAssetPositions,
  computePortfolioSummary,
  resolveFxRateMicros
} from '../../../shared/engine/accounting'
import {
  computeForwardTwrSeries,
  parseSnapshotValuationAudit,
  type SnapshotValuationAudit
} from '../../../shared/engine/returns'
import { addDaysIso, computeCardDebtAndAllocations } from '../../../shared/engine/obligations'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  chunkArray,
  mapSnapshotRow,
  pickBestObservationForDate,
  toMarketCalendarDate,
  type AllocationRow,
  type LedgerDataSnapshot,
  type PaymentRow,
  type PriceObservationRow,
  type QuoteRow,
  type SnapshotRow,
  type StatementRow
} from './portfolioRowMappers'

export interface AssetManualPriceHistoryEntry {
  at: string
  effectiveDate: string
  priceScaled: number | null
  kind: 'override' | 'manual_quote'
}

export type AssetManualPriceHistoryMap = Record<string, AssetManualPriceHistoryEntry[]>

export interface LastCleanSnapshotCacheEntry {
  snapshotDate: string
  baseCurrency: CurrencyCode
  totalChanges: number
  snapshots: PortfolioSnapshotRecord[]
}

export interface ResolveTxFxDeps {
  engine: SqliteEngine
  getTodayIso: () => string
  lookupHistoricalFxRate: (
    currency: CurrencyCode,
    eventDate: string,
    baseCurrency: CurrencyCode
  ) => { rateMicros: number } | null
}

export interface PortfolioOverviewDeps {
  engine: SqliteEngine
  getBaseCurrency: () => CurrencyCode
  getSettings: () => AppSettings
  getTodayIso: () => string
  loadAllLedgerData: () => LedgerDataSnapshot
}

export interface RecordDailySnapshotDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getTodayIso: () => string
  getSettings: () => AppSettings
  loadAllLedgerData: () => LedgerDataSnapshot
  listGroups: () => PortfolioGroupRecord[]
  getLastCleanSnapshotCache: () => LastCleanSnapshotCacheEntry | null
  setLastCleanSnapshotCache: (cache: LastCleanSnapshotCacheEntry | null) => void
}

// ---------------------------------------------------------------------------
// Credit Card Debt Aggregation
// ---------------------------------------------------------------------------

export function computeTotalCreditCardDebtBaseMinor(
  engine: SqliteEngine,
  baseCurrency: CurrencyCode,
  fxRateMap: Map<string, FxRateRecord> | Readonly<Record<string, number>>,
  asOfDate: string
): { debtBaseMinor: number; missingFxCurrencies: CurrencyCode[] } {
  const allStatementRows = engine.all<StatementRow>('SELECT * FROM credit_card_statements')
  if (allStatementRows.length === 0) return { debtBaseMinor: 0, missingFxCurrencies: [] }

  const formalStatements: CardStatementRecord[] = []
  for (const r of allStatementRows) {
    if (r.statement_date <= asOfDate) {
      formalStatements.push({
        id: r.id,
        cardId: r.card_id,
        cycleKey: r.cycle_key,
        statementDate: r.statement_date,
        dueDate: r.due_date,
        currency: r.currency,
        linkedCashAccountIdSnapshot: r.linked_cash_account_id_snapshot,
        priorBalanceCarriedMinor: r.prior_balance_carried_minor,
        newChargesMinor: r.new_charges_minor,
        adjustmentsMinor: r.adjustments_minor,
        statementTotalMinor: r.statement_total_minor,
        unbilledAmountMinor: r.unbilled_amount_minor,
        status: r.status
      })
    }
  }

  let totalBase = 0n
  const missingFxSet = new Set<CurrencyCode>()

  const addDebtMinor = (amountMinor: number, currency: CurrencyCode): void => {
    if (amountMinor <= 0) return
    const fx = resolveFxRateMicros(currency, baseCurrency, fxRateMap)
    if (currency !== baseCurrency && fx === null) {
      missingFxSet.add(currency)
      return
    }
    totalBase += BigInt(convertMinorCurrency(amountMinor, currency, baseCurrency, fx ?? FX_SCALE))
  }

  if (formalStatements.length > 0) {
    const payments = engine
      .all<PaymentRow>(
        'SELECT * FROM repayment_payments WHERE substr(paid_at, 1, 10) <= ?',
        asOfDate
      )
      .map((r): RepaymentPaymentRecord => ({
        id: r.id,
        targetKind: r.target_kind,
        statementId: r.statement_id,
        obligationInstanceId: r.obligation_instance_id,
        cycleKey: r.cycle_key,
        ledgerEventId: r.ledger_event_id,
        idempotencyKey: r.idempotency_key,
        billCurrency: r.bill_currency,
        billOffsetMinor: r.bill_offset_minor,
        cashCurrency: r.cash_currency,
        cashDeductedMinor: r.cash_deducted_minor,
        fxRateMicros: r.fx_rate_micros,
        paidAt: r.paid_at,
        status: r.status,
        reversesPaymentId: r.reverses_payment_id
      }))
    const allocations = engine
      .all<AllocationRow>('SELECT * FROM payment_allocations')
      .map((r): PaymentAllocationRecord => ({
        paymentId: r.payment_id,
        statementId: r.statement_id,
        allocatedMinor: r.allocated_minor
      }))

    const { perStatementRemaining } = computeCardDebtAndAllocations(
      formalStatements,
      payments,
      allocations,
      asOfDate
    )
    for (const stmt of perStatementRemaining) {
      addDebtMinor(stmt.remainingMinor, stmt.currency)
    }
  }

  // Include observed unbilled credit card exposure (open cycles prior to statement date,
  // or explicitly observed post-statement unbilled charges). Formal statement creation in
  // ObligationsRepository resets unbilled_amount_minor to 0 so net worth NEVER double-drops!
  const asOfCycle = asOfDate.slice(0, 7)
  for (const r of allStatementRows) {
    if (r.unbilled_amount_minor <= 0) continue
    const observedDate = r.unbilled_observed_at ? r.unbilled_observed_at.slice(0, 10) : null
    if (r.status === 'open') {
      const withinAsOf = observedDate !== null ? observedDate <= asOfDate : r.cycle_key <= asOfCycle
      if (withinAsOf) {
        addDebtMinor(r.unbilled_amount_minor, r.currency)
      }
    } else if (observedDate !== null && r.statement_date <= asOfDate && observedDate <= asOfDate) {
      addDebtMinor(r.unbilled_amount_minor, r.currency)
    }
  }

  return {
    debtBaseMinor: toSafeNumber(totalBase, 'creditCardDebtBaseMinor'),
    missingFxCurrencies: Array.from(missingFxSet).sort()
  }
}

// ---------------------------------------------------------------------------
// Per-Asset Manual Price Override / Manual Quote History
// ---------------------------------------------------------------------------

/**
 * Per-asset manual price override / manual quote history stored in `app_meta` (Schema v7, zero DDL change).
 * Preserves exact set/clear timestamps per `assetId` so historical valuation, backfills, and review drawers
 * NEVER leak one account's manual override onto another account sharing `instrument_id`, and NEVER lose a
 * past manual override after a later-day clear (P1-01 / R4-A).
 */
export function loadAssetManualPriceHistory(engine: SqliteEngine): AssetManualPriceHistoryMap {
  try {
    const row = engine.get<{ value_json: string }>(
      "SELECT value_json FROM app_meta WHERE key = 'asset_manual_override_history_v1'"
    )
    if (!row?.value_json) return {}
    const parsed = JSON.parse(row.value_json)
    return parsed && typeof parsed === 'object' ? (parsed as AssetManualPriceHistoryMap) : {}
  } catch {
    return {}
  }
}

export function appendAssetManualPriceHistory(
  engine: SqliteEngine,
  nowProvider: () => Date,
  assetId: string,
  entry: AssetManualPriceHistoryEntry,
  preUpgradeExisting?: QuoteRow
): void {
  const history = loadAssetManualPriceHistory(engine)
  const list = Array.isArray(history[assetId]) ? [...history[assetId]] : []
  // Before recording the first override mutation on a pre-upgrade DB, archive any existing cached
  // manual override so clearing or updating it on a later day never erases historical D-1 overrides (P1-01 C).
  if (
    entry.kind === 'override' &&
    !list.some((e) => e.kind === 'override') &&
    preUpgradeExisting &&
    preUpgradeExisting.manual_override_price_scaled !== null &&
    preUpgradeExisting.manual_override_price_scaled > 0 &&
    preUpgradeExisting.manual_override_at !== null &&
    preUpgradeExisting.manual_override_at < entry.at
  ) {
    list.push({
      at: preUpgradeExisting.manual_override_at,
      effectiveDate: toMarketCalendarDate(preUpgradeExisting.manual_override_at),
      priceScaled: preUpgradeExisting.manual_override_price_scaled,
      kind: 'override'
    })
  }
  list.push(entry)
  list.sort((a, b) => a.at.localeCompare(b.at))
  // Coalesce same-day redundant entries per (effectiveDate, kind) keeping only the chronologically latest
  // state on each calendar date — never drop earlier distinct historical dates (P1-01 C).
  const coalescedByDayKind = new Map<string, AssetManualPriceHistoryEntry>()
  for (const item of list) {
    const key = `${item.kind}:${item.effectiveDate}`
    const prev = coalescedByDayKind.get(key)
    if (!prev || item.at >= prev.at) {
      coalescedByDayKind.set(key, item)
    }
  }
  history[assetId] = Array.from(coalescedByDayKind.values()).sort((a, b) =>
    a.at.localeCompare(b.at)
  )
  engine.run(
    "INSERT OR REPLACE INTO app_meta (key, value_json, updated_at) VALUES ('asset_manual_override_history_v1', ?, ?)",
    JSON.stringify(history),
    nowProvider().toISOString()
  )
}

export function resolveAssetManualPriceForDate(
  assetId: string,
  targetDate: string,
  liveQuote: QuoteCacheRecord | undefined,
  historyMap: AssetManualPriceHistoryMap
): {
  override: { priceScaled: number; at: string; effectiveDate: string } | null
  manualQuote: { priceScaled: number; at: string; effectiveDate: string } | null
} {
  const entries = historyMap[assetId] ?? []
  let sawOverrideHistory = false
  let latestOverride: { at: string; effectiveDate: string; priceScaled: number | null } | null =
    null
  let latestManualQuote: { at: string; effectiveDate: string; priceScaled: number } | null = null

  for (const e of entries) {
    if (toMarketCalendarDate(e.at) > targetDate) continue
    if (e.kind === 'override') {
      sawOverrideHistory = true
      if (!latestOverride || e.at >= latestOverride.at) {
        latestOverride = e
      }
    } else if (
      e.kind === 'manual_quote' &&
      e.priceScaled !== null &&
      e.priceScaled > 0 &&
      e.effectiveDate <= targetDate
    ) {
      if (
        !latestManualQuote ||
        e.effectiveDate > latestManualQuote.effectiveDate ||
        (e.effectiveDate === latestManualQuote.effectiveDate && e.at >= latestManualQuote.at)
      ) {
        latestManualQuote = { at: e.at, effectiveDate: e.effectiveDate, priceScaled: e.priceScaled }
      }
    }
  }

  let override: { priceScaled: number; at: string; effectiveDate: string } | null = null
  if (sawOverrideHistory) {
    if (latestOverride && latestOverride.priceScaled !== null && latestOverride.priceScaled > 0) {
      override = {
        priceScaled: latestOverride.priceScaled,
        at: latestOverride.at,
        effectiveDate: latestOverride.effectiveDate
      }
    }
  } else if (
    liveQuote &&
    liveQuote.manualOverridePriceScaled !== null &&
    liveQuote.manualOverridePriceScaled > 0 &&
    liveQuote.manualOverrideAt !== null &&
    toMarketCalendarDate(liveQuote.manualOverrideAt) <= targetDate
  ) {
    override = {
      priceScaled: liveQuote.manualOverridePriceScaled,
      at: liveQuote.manualOverrideAt,
      effectiveDate: toMarketCalendarDate(liveQuote.manualOverrideAt)
    }
  }

  return { override, manualQuote: latestManualQuote }
}

// ---------------------------------------------------------------------------
// Point-in-Time Historical FX & Quotes Resolution
// ---------------------------------------------------------------------------

export function loadHistoricalFxForDate(
  engine: SqliteEngine,
  todayIso: string,
  targetDate: string,
  storedAuditFx?: Record<string, number>,
  sameDateLiveFxRates?: readonly FxRateRecord[]
): { fxRateMap: Map<string, FxRateRecord>; fxRecordMap: Record<string, number> } {
  const fxRateMap = new Map<string, FxRateRecord>()
  const fxRecordMap: Record<string, number> = {}

  const histRows = engine.all<{
    pair: string
    rate_micros: number
    rate_date: string
    source: string
    observed_at: string | null
    first_available_at: string | null
    is_manual: number
  }>(
    `SELECT pair, rate_micros, rate_date, source, observed_at, first_available_at, is_manual
     FROM fx_history
     WHERE rate_date <= ?
     ORDER BY rate_date DESC, first_available_at DESC`,
    targetDate
  )
  for (const r of histRows) {
    if (fxRecordMap[r.pair] !== undefined) continue
    // Enforce point-in-time visibility: never use an FX rate whose first_available_at is after targetDate.
    if (r.first_available_at && toMarketCalendarDate(r.first_available_at) > targetDate) {
      continue
    }
    fxRecordMap[r.pair] = r.rate_micros
    const quoteTs = r.observed_at ?? `${r.rate_date}T16:00:00Z`
    fxRateMap.set(r.pair, {
      pair: r.pair,
      rateMicros: r.rate_micros,
      quoteAt: quoteTs,
      fetchedAt: r.first_available_at ?? quoteTs,
      source: r.source,
      manualOverrideMicros: r.is_manual === 1 ? r.rate_micros : null
    })
  }

  // When creating a brand-new backfill snapshot for targetDate, allow live fx_rates rows
  // whose quoteAt AND fetchedAt are strictly valid on targetDate in Asia/Shanghai (never next-day rates!).
  // For historical dates (< today), NEVER apply live manualOverrideMicros because fx_rates has no
  // manual_override_at timestamp — legitimate same-day manual overrides are already recorded in fx_history.
  if (sameDateLiveFxRates) {
    const allowManualOverride = targetDate >= todayIso
    for (const fx of sameDateLiveFxRates) {
      const quoteDate = toMarketCalendarDate(fx.quoteAt)
      const fetchedDate = fx.fetchedAt ? toMarketCalendarDate(fx.fetchedAt) : quoteDate
      if (quoteDate !== targetDate || fetchedDate > targetDate) continue
      const eff = allowManualOverride ? (fx.manualOverrideMicros ?? fx.rateMicros) : fx.rateMicros
      if (fxRecordMap[fx.pair] === undefined && eff > 0) {
        fxRecordMap[fx.pair] = eff
        fxRateMap.set(fx.pair, allowManualOverride ? fx : { ...fx, manualOverrideMicros: null })
      }
    }
  }

  if (storedAuditFx) {
    for (const [pair, rateMicros] of Object.entries(storedAuditFx)) {
      if (!Number.isSafeInteger(rateMicros) || rateMicros <= 0) continue
      fxRecordMap[pair] = rateMicros
      fxRateMap.set(pair, {
        pair,
        rateMicros,
        quoteAt: `${targetDate}T16:00:00Z`,
        fetchedAt: `${targetDate}T16:00:00Z`,
        source: 'snapshot_audit',
        manualOverrideMicros: null
      })
    }
  }

  return { fxRateMap, fxRecordMap }
}

/**
 * Resolves date-consistent FX maps without lookahead bias:
 * - For `asOfDate >= todayIso`, uses current `fx_rates` (honoring manual overrides).
 * - For historical `asOfDate < todayIso`, uses `fx_history <= asOfDate` first, and falls back
 *   to `fx_rates.rateMicros` ONLY when `quoteAt <= asOfDate` (never future spot rates or overrides).
 */
export function resolveValuationFxForDate(
  engine: SqliteEngine,
  todayIso: string,
  asOfDate: string,
  liveFxRates: readonly FxRateRecord[]
): { fxRateMap: Map<string, FxRateRecord>; fxRecordMap: Record<string, number> } {
  if (asOfDate >= todayIso) {
    const fxRateMap = new Map<string, FxRateRecord>()
    const fxRecordMap: Record<string, number> = {}
    for (const fx of liveFxRates) {
      fxRecordMap[fx.pair] = fx.manualOverrideMicros ?? fx.rateMicros
      fxRateMap.set(fx.pair, fx)
    }
    return { fxRateMap, fxRecordMap }
  }

  const hist = loadHistoricalFxForDate(engine, todayIso, asOfDate)
  for (const fx of liveFxRates) {
    if (hist.fxRecordMap[fx.pair] !== undefined) continue
    const quoteDate = toMarketCalendarDate(fx.quoteAt)
    const fetchedDate = fx.fetchedAt ? toMarketCalendarDate(fx.fetchedAt) : quoteDate
    if (quoteDate <= asOfDate && fetchedDate <= asOfDate && fx.rateMicros > 0) {
      hist.fxRecordMap[fx.pair] = fx.rateMicros
      hist.fxRateMap.set(fx.pair, {
        ...fx,
        manualOverrideMicros: null
      })
    }
  }
  return hist
}

/**
 * Resolves date-consistent asset quotes for historical `asOfDate < todayIso` without lookahead:
 * - Queries non-manual `price_observations` with effective market date `<= asOfDate` and `first_available_at <= asOfDate`.
 * - Never leaks another account's manual override across shared `instrument_id` (P1-01 / R4-A).
 * - Applies each asset's own manual override history (`<= asOfDate`) and `quotes_cache` (`<= asOfDate`).
 */
export function resolveValuationQuotesForDate(
  engine: SqliteEngine,
  todayIso: string,
  assets: readonly AssetRecord[],
  liveQuotes: readonly QuoteCacheRecord[],
  asOfDate: string
): QuoteCacheRecord[] {
  if (asOfDate >= todayIso) {
    return [...liveQuotes]
  }

  const manualHistory = loadAssetManualPriceHistory(engine)
  const liveQuoteByAssetId = new Map(liveQuotes.map((q) => [q.assetId, q]))
  const quoteByAssetId = new Map<string, { quote: QuoteCacheRecord; effectiveDate: string }>()

  const obsRows = engine.all<PriceObservationRow>(
    `SELECT * FROM price_observations
     WHERE trade_date <= ?
       AND is_manual = 0
       AND price_type != 'manual'
       AND price_scaled > 0
     ORDER BY trade_date DESC, first_available_at ASC`,
    asOfDate
  )
  const obsByInstAndDate = new Map<string, { latestDate: string; rows: PriceObservationRow[] }>()
  for (const row of obsRows) {
    if (row.first_available_at && toMarketCalendarDate(row.first_available_at) > asOfDate) {
      continue
    }
    const effectiveObsDate =
      row.price_type === 'official_nav' || row.price_type === 'close'
        ? row.trade_date
        : toMarketCalendarDate(row.observed_at)
    if (effectiveObsDate > asOfDate) continue
    const current = obsByInstAndDate.get(row.instrument_id)
    if (!current || effectiveObsDate > current.latestDate) {
      obsByInstAndDate.set(row.instrument_id, { latestDate: effectiveObsDate, rows: [row] })
    } else if (effectiveObsDate === current.latestDate) {
      current.rows.push(row)
    }
  }

  for (const asset of assets) {
    if (!asset.instrumentId) continue
    const entry = obsByInstAndDate.get(asset.instrumentId)
    if (!entry) continue
    const obs = pickBestObservationForDate(entry.rows)
    if (!obs || obs.price_scaled <= 0) continue
    quoteByAssetId.set(asset.id, {
      effectiveDate: entry.latestDate,
      quote: {
        assetId: asset.id,
        officialPriceScaled: obs.price_scaled,
        prevCloseScaled: obs.prev_close_scaled,
        changeBps: null,
        currency: obs.currency,
        priceUnit: obs.price_unit,
        quoteAt: obs.observed_at,
        fetchedAt: obs.first_available_at,
        navDate: obs.price_type === 'official_nav' ? obs.trade_date : null,
        source: obs.source,
        priceType: obs.price_type,
        isStale: Number(obs.is_stale) === 1,
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    })
  }

  for (const q of liveQuotes) {
    const effectiveDate = q.navDate ?? toMarketCalendarDate(q.quoteAt)
    const availableDate = q.fetchedAt ? toMarketCalendarDate(q.fetchedAt) : effectiveDate
    if (effectiveDate > asOfDate || availableDate > asOfDate) continue
    const sanitizedQuote: QuoteCacheRecord = {
      ...q,
      manualOverridePriceScaled: null,
      manualOverrideAt: null
    }
    const existing = quoteByAssetId.get(q.assetId)
    if (!existing || effectiveDate > existing.effectiveDate) {
      quoteByAssetId.set(q.assetId, { effectiveDate, quote: sanitizedQuote })
    }
  }

  // Overlay per-asset manual override & manual quote history strictly for THIS exact asset.id (P1-01)
  for (const asset of assets) {
    const { override, manualQuote } = resolveAssetManualPriceForDate(
      asset.id,
      asOfDate,
      liveQuoteByAssetId.get(asset.id),
      manualHistory
    )
    if (manualQuote) {
      const existing = quoteByAssetId.get(asset.id)
      if (!existing || manualQuote.effectiveDate >= existing.effectiveDate) {
        quoteByAssetId.set(asset.id, {
          effectiveDate: manualQuote.effectiveDate,
          quote: {
            assetId: asset.id,
            officialPriceScaled: manualQuote.priceScaled,
            prevCloseScaled: null,
            changeBps: null,
            currency: asset.currency,
            priceUnit: asset.priceUnit,
            quoteAt: manualQuote.at,
            fetchedAt: manualQuote.at,
            navDate: null,
            source: 'manual',
            manualOverridePriceScaled: null,
            manualOverrideAt: null
          }
        })
      }
    }
    if (override) {
      const existing = quoteByAssetId.get(asset.id)
      if (existing) {
        existing.quote = {
          ...existing.quote,
          manualOverridePriceScaled: override.priceScaled,
          manualOverrideAt: override.at
        }
      } else {
        quoteByAssetId.set(asset.id, {
          effectiveDate: override.effectiveDate,
          quote: {
            assetId: asset.id,
            officialPriceScaled: override.priceScaled,
            prevCloseScaled: null,
            changeBps: null,
            currency: asset.currency,
            priceUnit: asset.priceUnit,
            quoteAt: override.at,
            fetchedAt: override.at,
            navDate: null,
            source: 'manual',
            manualOverridePriceScaled: override.priceScaled,
            manualOverrideAt: override.at
          }
        })
      }
    }
  }

  return Array.from(quoteByAssetId.values()).map((entry) => entry.quote)
}

/**
 * Loads up to `maxDays` (default 30) genuine non-manual daily close/NAV prices per `instrument_id`
 * in oldest -> newest chronological order from `price_observations` using one batched SQL query.
 * NEVER synthesizes fake prices: instruments with fewer than 2 distinct genuine daily points are
 * omitted from the returned map so illiquid assets render an honest Return Magnitude Bar.
 */
export function loadRecentPriceSeriesByInstrumentId(
  engine: SqliteEngine,
  instrumentIds: readonly string[],
  options?: { maxDays?: number; asOfDate?: string }
): Map<string, number[]> {
  const result = new Map<string, number[]>()
  const uniqueIds = Array.from(
    new Set(instrumentIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
  )
  if (uniqueIds.length === 0) return result

  const maxDays = Math.max(2, Math.min(365, Math.trunc(options?.maxDays ?? 30)))
  const asOfDate = options?.asOfDate
  const rowsByInstDate = new Map<string, Map<string, PriceObservationRow[]>>()

  for (const idChunk of chunkArray(uniqueIds, 450)) {
    const ph = idChunk.map(() => '?').join(', ')
    const rows = asOfDate
      ? engine.all<PriceObservationRow>(
          `SELECT * FROM price_observations
           WHERE instrument_id IN (${ph})
             AND trade_date <= ?
             AND is_manual = 0
             AND price_type != 'manual'
             AND price_scaled > 0
           ORDER BY instrument_id ASC, trade_date DESC, first_available_at ASC`,
          ...idChunk,
          asOfDate
        )
      : engine.all<PriceObservationRow>(
          `SELECT * FROM price_observations
           WHERE instrument_id IN (${ph})
             AND is_manual = 0
             AND price_type != 'manual'
             AND price_scaled > 0
           ORDER BY instrument_id ASC, trade_date DESC, first_available_at ASC`,
          ...idChunk
        )

    for (const row of rows) {
      if (asOfDate && row.first_available_at && toMarketCalendarDate(row.first_available_at) > asOfDate) {
        continue
      }
      const effectiveObsDate =
        row.price_type === 'official_nav' || row.price_type === 'close'
          ? row.trade_date
          : toMarketCalendarDate(row.observed_at)
      if (asOfDate && effectiveObsDate > asOfDate) continue

      let dateMap = rowsByInstDate.get(row.instrument_id)
      if (!dateMap) {
        dateMap = new Map<string, PriceObservationRow[]>()
        rowsByInstDate.set(row.instrument_id, dateMap)
      }
      // Since rows arrive ordered by trade_date DESC, stop accumulating older dates once we have
      // a safe buffer (maxDays + 3) beyond the requested window to handle timezone boundary rows.
      if (!dateMap.has(effectiveObsDate) && dateMap.size >= maxDays + 3) {
        continue
      }
      const list = dateMap.get(effectiveObsDate)
      if (list) {
        list.push(row)
      } else {
        dateMap.set(effectiveObsDate, [row])
      }
    }
  }

  for (const [instrumentId, dateMap] of rowsByInstDate.entries()) {
    if (dateMap.size < 2) continue
    const recentDates = Array.from(dateMap.keys())
      .sort((a, b) => a.localeCompare(b))
      .slice(-maxDays)
    const series: number[] = []
    for (const date of recentDates) {
      const best = pickBestObservationForDate(dateMap.get(date) ?? [])
      if (!best || best.price_scaled <= 0) continue
      const price = best.price_scaled / PRICE_SCALE
      if (Number.isFinite(price) && price > 0) {
        series.push(price)
      }
    }
    if (series.length >= 2) {
      result.set(instrumentId, series)
    }
  }

  return result
}

/**
 * Resolves transaction/event FX strictly without forward lookahead:
 * - For historical `eventDate < todayIso`: uses `fx_history <= eventDate` (direct/inverse/cross)
 *   or `fx_rates` strictly dated `<= eventDate`; NEVER silently mixes future spot FX.
 * - For `eventDate >= todayIso`: resolves from live `fx_rates`.
 */
export function resolveTxFxForDate(
  deps: ResolveTxFxDeps,
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  eventDate: string,
  liveFxRates: readonly FxRateRecord[]
): number | null {
  if (currency === baseCurrency) {
    return FX_SCALE
  }
  const todayIso = deps.getTodayIso()
  if (eventDate < todayIso) {
    const histDirect = deps.lookupHistoricalFxRate(currency, eventDate, baseCurrency)
    if (histDirect && histDirect.rateMicros > 0) {
      return histDirect.rateMicros
    }
    const histValuationFx = resolveValuationFxForDate(deps.engine, todayIso, eventDate, liveFxRates)
    return resolveFxRateMicros(currency, baseCurrency, histValuationFx.fxRateMap)
  }
  const liveMap = new Map(liveFxRates.map((f) => [f.pair, f]))
  return resolveFxRateMicros(currency, baseCurrency, liveMap)
}

export function buildHistoricalQuotesForDate(
  engine: SqliteEngine,
  assets: readonly AssetRecord[],
  targetDate: string,
  nowIso: string,
  storedAuditPrices?: Record<string, number>,
  sameDateLiveQuotes?: readonly QuoteCacheRecord[]
): QuoteCacheRecord[] {
  const quotes: QuoteCacheRecord[] = []
  const covered = new Set<string>()
  if (storedAuditPrices) {
    for (const asset of assets) {
      const priceScaled = storedAuditPrices[asset.id]
      if (priceScaled !== undefined && Number.isSafeInteger(priceScaled) && priceScaled >= 0) {
        covered.add(asset.id)
        quotes.push({
          assetId: asset.id,
          officialPriceScaled: priceScaled,
          prevCloseScaled: null,
          changeBps: null,
          currency: asset.currency,
          priceUnit: asset.priceUnit,
          quoteAt: `${targetDate}T16:00:00Z`,
          fetchedAt: nowIso,
          navDate: targetDate,
          source: 'snapshot_audit',
          manualOverridePriceScaled: null,
          manualOverrideAt: null
        })
      }
    }
  }
  // For a brand-new historical backfill snapshot (no existing frozen audit), accept ONLY
  // quotes whose effective market date equals targetDate AND whose fetchedAt / manualOverrideAt
  // were actually visible on or before targetDate in Asia/Shanghai (never future NAV/spot revisions!).
  if (sameDateLiveQuotes) {
    const manualHistory = loadAssetManualPriceHistory(engine)
    const sameDateLiveQuotesByAssetId = new Map(sameDateLiveQuotes.map((q) => [q.assetId, q]))
    for (const q of sameDateLiveQuotes) {
      if (covered.has(q.assetId)) continue
      const effectiveDate = q.navDate ?? toMarketCalendarDate(q.quoteAt)
      const availableDate = q.fetchedAt ? toMarketCalendarDate(q.fetchedAt) : effectiveDate
      if (effectiveDate !== targetDate || availableDate > targetDate) continue
      const { override, manualQuote } = resolveAssetManualPriceForDate(
        q.assetId,
        targetDate,
        q,
        manualHistory
      )
      covered.add(q.assetId)
      quotes.push({
        ...q,
        ...(manualQuote && manualQuote.effectiveDate === targetDate
          ? { officialPriceScaled: manualQuote.priceScaled, source: 'manual' }
          : {}),
        manualOverridePriceScaled: override ? override.priceScaled : null,
        manualOverrideAt: override ? override.at : null
      })
    }

    // Fallback to NON-MANUAL official/spot price_observations on targetDate whose first_available_at <= targetDate
    // so a later same-price re-fetch (which advances quotes_cache.fetched_at) never hides a legitimate
    // observation that was already visible on targetDate (R3-A), while NEVER leaking another account's
    // manual override across shared instrument_id (R4-A / P1-01). Also checks targetDate - 1 for legacy UTC-dated
    // spot rows whose Asia/Shanghai observed_at calendar date equals targetDate.
    const uncoveredAssets = assets.filter((a) => !covered.has(a.id) && a.instrumentId)
    if (uncoveredAssets.length > 0) {
      const prevDateMs = Date.parse(`${targetDate}T00:00:00Z`) - 86_400_000
      const prevDateIso = Number.isFinite(prevDateMs)
        ? new Date(prevDateMs).toISOString().slice(0, 10)
        : targetDate
      const obsRows = engine.all<PriceObservationRow>(
        `SELECT * FROM price_observations
         WHERE trade_date IN (?, ?)
           AND is_manual = 0
           AND price_type != 'manual'
           AND price_scaled > 0
         ORDER BY first_available_at ASC`,
        targetDate,
        prevDateIso
      )
      const obsByInst = new Map<string, PriceObservationRow[]>()
      for (const r of obsRows) {
        if (toMarketCalendarDate(r.first_available_at) > targetDate) continue
        const effectiveObsDate =
          r.price_type === 'official_nav' || r.price_type === 'close'
            ? r.trade_date
            : toMarketCalendarDate(r.observed_at)
        if (effectiveObsDate !== targetDate) continue
        const list = obsByInst.get(r.instrument_id) ?? []
        list.push(r)
        obsByInst.set(r.instrument_id, list)
      }
      for (const asset of uncoveredAssets) {
        const ownCache = sameDateLiveQuotesByAssetId.get(asset.id)
        const { override, manualQuote } = resolveAssetManualPriceForDate(
          asset.id,
          targetDate,
          ownCache,
          manualHistory
        )
        const rows = obsByInst.get(asset.instrumentId!)
        const picked = rows && rows.length > 0 ? pickBestObservationForDate(rows) : null
        // Unified single-asset precedence (P1-01 D): override > same-date manualQuote > non-manual official observation
        if (manualQuote && manualQuote.effectiveDate === targetDate) {
          covered.add(asset.id)
          quotes.push({
            assetId: asset.id,
            officialPriceScaled: manualQuote.priceScaled,
            prevCloseScaled: picked?.prev_close_scaled ?? null,
            changeBps: null,
            currency: asset.currency,
            priceUnit: asset.priceUnit,
            quoteAt: manualQuote.at,
            fetchedAt: manualQuote.at,
            navDate: null,
            source: 'manual',
            manualOverridePriceScaled: override ? override.priceScaled : null,
            manualOverrideAt: override ? override.at : null
          })
        } else if (picked && picked.price_scaled > 0) {
          covered.add(asset.id)
          quotes.push({
            assetId: asset.id,
            officialPriceScaled: picked.price_scaled,
            prevCloseScaled: picked.prev_close_scaled,
            changeBps: null,
            currency: picked.currency,
            priceUnit: picked.price_unit,
            quoteAt: picked.observed_at,
            fetchedAt: picked.first_available_at,
            navDate: picked.price_type === 'official_nav' ? picked.trade_date : null,
            source: picked.source,
            priceType: picked.price_type,
            isStale: Number(picked.is_stale) === 1,
            manualOverridePriceScaled: override ? override.priceScaled : null,
            manualOverrideAt: override ? override.at : null
          })
        } else if (override && override.effectiveDate === targetDate) {
          // Preserve this specific asset's own targetDate manual override even after a later-day clear (P1-01)
          covered.add(asset.id)
          quotes.push({
            assetId: asset.id,
            officialPriceScaled: override.priceScaled,
            prevCloseScaled: null,
            changeBps: null,
            currency: asset.currency,
            priceUnit: asset.priceUnit,
            quoteAt: override.at,
            fetchedAt: override.at,
            navDate: null,
            source: 'manual',
            manualOverridePriceScaled: override.priceScaled,
            manualOverrideAt: override.at
          })
        }
      }
    }
  }
  return quotes
}

/**
 * Hardening: Per-checkpoint pre-observation derived balance check.
 * Compares EVERY active cash checkpoint in `(prevSnapshotDate, targetDate]` against the
 * derived cash balance strictly BEFORE that checkpoint — including a brand-new account's
 * very first non-zero checkpoint (where pre-checkpoint derived balance is 0)!
 */
export function hasUnexplainedCashCalibrationBreak(
  target: ScopeFilter,
  prevSnapshotDate: string,
  targetDate: string,
  data: LedgerDataSnapshot,
  accountsById: ReadonlyMap<string, AccountRecord>
): boolean {
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(data.events, targetDate)
  const activeEventsById = new Map<string, LedgerEventRecord>()
  for (const ev of data.events) {
    if (ev.eventDate > targetDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    activeEventsById.set(ev.id, ev)
  }

  const activeCheckpoints = data.cashCheckpoints.filter((cp) => {
    if (cp.observedDate > targetDate) return false
    if (reversedEventIds.has(cp.eventId) || reversalEventIds.has(cp.eventId)) return false
    return true
  })

  const activePeriodCheckpoints = activeCheckpoints.filter((cp) => {
    if (cp.observedDate <= prevSnapshotDate || cp.observedDate > targetDate) return false
    const acct = accountsById.get(cp.accountId)
    if (!acct) return false
    return isInScope(acct.includeInInvestment, acct.groupId, target)
  })
  if (activePeriodCheckpoints.length === 0) return false

  for (const cp of activePeriodCheckpoints) {
    // Find latest active checkpoint for the same (accountId, currency) strictly BEFORE cp
    let prevCp: CashCheckpointRecord | null = null
    for (const cand of activeCheckpoints) {
      if (cand.accountId !== cp.accountId || cand.currency !== cp.currency) continue
      if (
        compareChronological(
          cand.observedDate,
          cand.seqInDay,
          cand.id,
          cp.observedDate,
          cp.seqInDay,
          cp.id
        ) < 0
      ) {
        if (
          !prevCp ||
          compareChronological(
            cand.observedDate,
            cand.seqInDay,
            cand.id,
            prevCp.observedDate,
            prevCp.seqInDay,
            prevCp.id
          ) > 0
        ) {
          prevCp = cand
        }
      }
    }

    let derivedBeforeCp = prevCp ? BigInt(prevCp.observedTotalBalanceMinor) : 0n
    for (const ce of data.cashEntries) {
      if (ce.accountId !== cp.accountId || ce.currency !== cp.currency) continue
      const ev = activeEventsById.get(ce.eventId)
      if (!ev) continue
      const cmpToCp = compareChronological(
        ev.eventDate,
        ev.seqInDay,
        ev.id,
        cp.observedDate,
        cp.seqInDay,
        cp.eventId
      )
      if (cmpToCp >= 0) continue
      if (prevCp) {
        const cmpToPrev = compareChronological(
          ev.eventDate,
          ev.seqInDay,
          ev.id,
          prevCp.observedDate,
          prevCp.seqInDay,
          prevCp.eventId
        )
        if (cmpToPrev <= 0) continue
      }
      derivedBeforeCp += BigInt(ce.amountDeltaMinor)
    }

    if (BigInt(cp.observedTotalBalanceMinor) !== derivedBeforeCp) {
      return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Overview, Forward-Only TWR & Daily Snapshots
// ---------------------------------------------------------------------------

export function getTwrSeriesHelper(
  deps: Pick<PortfolioOverviewDeps, 'engine' | 'getBaseCurrency'>,
  input: { scope: ViewScope; groupScopeKey?: string }
): TwrSeriesResult {
  const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const baseCurrency = deps.getBaseCurrency()
  const rows = deps.engine.all<SnapshotRow>(
    `SELECT * FROM portfolio_snapshots
     WHERE scope = ? AND group_scope_key = ? AND base_currency = ?
     ORDER BY snapshot_date ASC, version ASC`,
    input.scope,
    groupScopeKey,
    baseCurrency
  )
  return computeForwardTwrSeries(rows.map(mapSnapshotRow))
}

export function getOverviewHelper(
  deps: PortfolioOverviewDeps,
  input: GetOverviewInput
): PortfolioSummary {
  const settings = deps.getSettings()
  const baseCurrency = settings.baseCurrency
  const displayCurrency: DisplayCurrencyCode = input.displayCurrency ?? settings.displayCurrency
  const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const todayIso = deps.getTodayIso()
  const asOfDate = input.asOfDate ?? todayIso
  const isHistorical = asOfDate < todayIso

  const data = deps.loadAllLedgerData()
  const quotesForDate = isHistorical
    ? resolveValuationQuotesForDate(deps.engine, todayIso, data.assets, data.quotes, asOfDate)
    : data.quotes
  const fxResolved = isHistorical
    ? resolveValuationFxForDate(deps.engine, todayIso, asOfDate, data.fxRates)
    : { fxRateMap: data.fxRateMap, fxRecordMap: data.fxRecordMap }

  const positions = computeAssetPositions(
    data.assets,
    data.events,
    data.positionEntries,
    data.calibrationEntries,
    quotesForDate,
    fxResolved.fxRateMap,
    baseCurrency,
    { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate }
  )
  const cashBalances = computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    asOfDate
  )

  const assetsById = new Map(data.assets.map((a) => [a.id, a]))
  const accountsById = new Map(data.accounts.map((a) => [a.id, a]))
  const externalCashflows = extractExternalCashflows(
    data.events,
    data.positionEntries,
    data.cashEntries,
    { scope: input.scope, groupScopeKey },
    {
      calibrationEntries: data.calibrationEntries,
      assetsById,
      accountsById,
      baseCurrency,
      fxRatesByPair: fxResolved.fxRecordMap,
      toDate: asOfDate
    }
  )

  const cardDebt =
    input.scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY
      ? computeTotalCreditCardDebtBaseMinor(
          deps.engine,
          baseCurrency,
          fxResolved.fxRateMap,
          asOfDate
        )
      : { debtBaseMinor: 0, missingFxCurrencies: [] as CurrencyCode[] }

  const snapshots = deps.engine
    .all<SnapshotRow>(
      `SELECT * FROM portfolio_snapshots
       WHERE scope = ? AND group_scope_key = ? AND base_currency = ? AND snapshot_date <= ?
       ORDER BY snapshot_date ASC, version ASC`,
      input.scope,
      groupScopeKey,
      baseCurrency,
      asOfDate
    )
    .map(mapSnapshotRow)

  return computePortfolioSummary(
    input.scope,
    groupScopeKey,
    positions,
    cashBalances,
    cardDebt.debtBaseMinor,
    0,
    fxResolved.fxRateMap,
    baseCurrency,
    displayCurrency,
    {
      asOf: asOfDate,
      externalCashflows,
      snapshots,
      events: data.events,
      positionEntries: data.positionEntries,
      cashEntries: data.cashEntries,
      missingFxCurrencies: cardDebt.missingFxCurrencies
    }
  )
}

export function recordDailySnapshotHelper(
  deps: RecordDailySnapshotDeps,
  asOfDate?: string
): PortfolioSnapshotRecord[] {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const todayIso = deps.getTodayIso()
    const snapshotDate = asOfDate ?? todayIso
    if (snapshotDate > todayIso) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        `Cannot record portfolio snapshot for future date ${snapshotDate} (today is ${todayIso})`
      )
    }

    const settings = deps.getSettings()
    const baseCurrency = settings.baseCurrency
    const nowIso = deps.nowProvider().toISOString()

    // Short-circuit redundant back-to-back clean snapshot recomputation on the same date when
    // zero SQLite writes occurred since the last clean commit (prevents scheduler/IPC double work).
    const totalChangesBefore =
      deps.engine.get<{ c: number }>('SELECT total_changes() AS c')?.c ?? -1
    const lastClean = deps.getLastCleanSnapshotCache()
    if (
      lastClean &&
      lastClean.snapshotDate === snapshotDate &&
      lastClean.baseCurrency === baseCurrency &&
      totalChangesBefore >= 0 &&
      lastClean.totalChanges === totalChangesBefore
    ) {
      const dirtyRow = deps.engine.get<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM portfolio_snapshots WHERE recalc_dirty = 1'
      )
      if ((dirtyRow?.cnt ?? 1) === 0) {
        return lastClean.snapshots.map((s) => ({ ...s }))
      }
    }

    const data = deps.loadAllLedgerData()
    const assetsById = new Map(data.assets.map((a) => [a.id, a]))
    const accountsById = new Map(data.accounts.map((a) => [a.id, a]))

    const todayPositions =
      snapshotDate === todayIso
        ? computeAssetPositions(
            data.assets,
            data.events,
            data.positionEntries,
            data.calibrationEntries,
            data.quotes,
            data.fxRateMap,
            baseCurrency,
            { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate: todayIso }
          )
        : null
    const todayCashBalances =
      snapshotDate === todayIso
        ? computeAllCashAccountBalances(
            data.accounts,
            data.events,
            data.cashCheckpoints,
            data.cashEntries,
            todayIso
          )
        : null
    const todayCardDebt =
      snapshotDate === todayIso
        ? computeTotalCreditCardDebtBaseMinor(deps.engine, baseCurrency, data.fxRateMap, todayIso)
        : null

    const allGroups = deps.listGroups()
    const investmentGroups = allGroups.filter((g) => g.scope === 'investment')
    const rawScopes: Array<{ scope: ViewScope; groupScopeKey: string }> = [
      { scope: 'net_worth', groupScopeKey: ALL_GROUP_SCOPE_KEY },
      ...allGroups.map((g) => ({ scope: 'net_worth' as const, groupScopeKey: g.id })),
      { scope: 'investment', groupScopeKey: ALL_GROUP_SCOPE_KEY },
      ...investmentGroups.map((g) => ({ scope: 'investment' as const, groupScopeKey: g.id }))
    ]
    const seenScopes = new Set<string>()
    const scopes: Array<{ scope: ViewScope; groupScopeKey: string }> = []
    for (const entry of rawScopes) {
      const key = `${entry.scope}:${entry.groupScopeKey}`
      if (seenScopes.has(key)) continue
      seenScopes.add(key)
      scopes.push(entry)
    }

    const computeSnapshotPayload = (
      target: ScopeFilter,
      targetDate: string,
      prevSnapshotDate: string | null,
      isLiveToday: boolean,
      hasExistingSnapshot: boolean,
      storedAudit: SnapshotValuationAudit | null
    ): {
      totalAssetsMinor: number
      totalLiabilitiesMinor: number
      netWorthMinor: number
      bodExternalCashflowMinor: number
      valuationAuditJson: string | null
    } => {
      let positions: ComputedPosition[]
      let cashBalances: CashAccountBalance[]
      let cardDebt: { debtBaseMinor: number; missingFxCurrencies: CurrencyCode[] }
      let fxRateMapForDate: Map<string, FxRateRecord>
      let fxRecordMapForDate: Record<string, number>

      if (isLiveToday && todayPositions && todayCashBalances && todayCardDebt) {
        positions = todayPositions
        cashBalances = todayCashBalances
        cardDebt =
          target.scope === 'net_worth' && target.groupScopeKey === ALL_GROUP_SCOPE_KEY
            ? todayCardDebt
            : { debtBaseMinor: 0, missingFxCurrencies: [] }
        fxRateMapForDate = data.fxRateMap
        fxRecordMapForDate = data.fxRecordMap
      } else {
        // Hardening: Historical date (< todayIso) NEVER pulls later-day live spot prices/FX!
        // If an existing snapshot is being re-evaluated/rebuilt, use strictly its frozen audit + fx_history.
        // If creating a brand-new historical backfill snapshot, accept only exact-date quotes/FX matching targetDate.
        const histFx = loadHistoricalFxForDate(
          deps.engine,
          todayIso,
          targetDate,
          storedAudit?.fxRatesMicros,
          hasExistingSnapshot ? undefined : data.fxRates
        )
        fxRateMapForDate = histFx.fxRateMap
        fxRecordMapForDate = histFx.fxRecordMap
        const histQuotes = buildHistoricalQuotesForDate(
          deps.engine,
          data.assets,
          targetDate,
          nowIso,
          storedAudit?.assetPricesScaled,
          hasExistingSnapshot ? undefined : data.quotes
        )
        positions = computeAssetPositions(
          data.assets,
          data.events,
          data.positionEntries,
          data.calibrationEntries,
          histQuotes,
          fxRateMapForDate,
          baseCurrency,
          { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate: targetDate }
        )
        cashBalances = computeAllCashAccountBalances(
          data.accounts,
          data.events,
          data.cashCheckpoints,
          data.cashEntries,
          targetDate
        )
        cardDebt =
          target.scope === 'net_worth' && target.groupScopeKey === ALL_GROUP_SCOPE_KEY
            ? computeTotalCreditCardDebtBaseMinor(
                deps.engine,
                baseCurrency,
                fxRateMapForDate,
                targetDate
              )
            : { debtBaseMinor: 0, missingFxCurrencies: [] }
      }

      const summary = computePortfolioSummary(
        target.scope,
        target.groupScopeKey,
        positions,
        cashBalances,
        cardDebt.debtBaseMinor,
        0,
        fxRateMapForDate,
        baseCurrency,
        settings.displayCurrency,
        {
          asOf: targetDate,
          events: data.events,
          positionEntries: data.positionEntries,
          cashEntries: data.cashEntries,
          missingFxCurrencies: cardDebt.missingFxCurrencies
        }
      )

      const dayCfs = extractExternalCashflows(
        data.events,
        data.positionEntries,
        data.cashEntries,
        target,
        {
          calibrationEntries: data.calibrationEntries,
          assetsById,
          accountsById,
          baseCurrency,
          fxRatesByPair: fxRecordMapForDate,
          fromDate: targetDate,
          toDate: targetDate
        }
      )
      const bodExternalCashflowMinor = toSafeNumber(
        dayCfs.reduce((acc, item) => acc + BigInt(item.amountBaseMinor), 0n),
        'bodExternalCashflowMinor'
      )

      const missingAssets: string[] = []
      const missingFxPairs = new Set<string>()
      const assetPricesScaled: Record<string, number> = {}

      for (const pos of positions) {
        const posInclude = isNonInvestmentAssetClass(pos.asset.assetClass)
          ? false
          : pos.includeInInvestment
        if (!isInScope(posInclude, pos.effectiveGroupId, target)) continue
        if (pos.missingPrice) missingAssets.push(pos.assetId)
        if (pos.missingFx) missingFxPairs.add(`${pos.asset.currency}/${baseCurrency}`)
        if (
          pos.asset.trackingMode === 'ledger' &&
          pos.quantityScaled > 0 &&
          pos.marketPriceScaled !== null
        ) {
          assetPricesScaled[pos.assetId] = pos.marketPriceScaled
        }
      }
      for (const cash of cashBalances) {
        if (!isInScope(cash.includeInInvestment, cash.groupId, target)) continue
        if (cash.totalMinor === 0 || cash.currency === baseCurrency) continue
        if (resolveFxRateMicros(cash.currency, baseCurrency, fxRateMapForDate) === null) {
          missingFxPairs.add(`${cash.currency}/${baseCurrency}`)
        }
      }
      for (const ccy of cardDebt.missingFxCurrencies) {
        if (ccy !== baseCurrency) {
          missingFxPairs.add(`${ccy}/${baseCurrency}`)
        }
      }

      // Preserve any previously recorded prices/FX from stored audit for historical rebuilds
      if (!isLiveToday && storedAudit?.assetPricesScaled) {
        for (const [assetId, price] of Object.entries(storedAudit.assetPricesScaled)) {
          if (assetPricesScaled[assetId] === undefined) {
            assetPricesScaled[assetId] = price
          }
        }
      }
      const fxRatesMicros: Record<string, number> = { ...fxRecordMapForDate }

      // Detect period-transition breaks when valuation itself is complete
      let breakReason: string | null = null
      if (
        prevSnapshotDate !== null &&
        missingAssets.length === 0 &&
        missingFxPairs.size === 0
      ) {
        if (
          hasUnexplainedCashCalibrationBreak(
            target,
            prevSnapshotDate,
            targetDate,
            data,
            accountsById
          )
        ) {
          breakReason = 'unexplained_calibration'
        } else {
          const midStart = addDaysIso(prevSnapshotDate, 1)
          const midEnd = addDaysIso(targetDate, -1)
          if (midStart <= midEnd) {
            const midCfs = extractExternalCashflows(
              data.events,
              data.positionEntries,
              data.cashEntries,
              target,
              {
                calibrationEntries: data.calibrationEntries,
                assetsById,
                accountsById,
                baseCurrency,
                fxRatesByPair: fxRecordMapForDate,
                fromDate: midStart,
                toDate: midEnd
              }
            )
            if (midCfs.some((cf) => cf.amountBaseMinor !== 0)) {
              breakReason = 'unperiodized_cashflow'
            }
          }
        }
      }

      const auditObj: SnapshotValuationAudit = {}
      if (missingAssets.length > 0) {
        auditObj.missingPrice = true
        auditObj.missingAssets = missingAssets
      }
      if (missingFxPairs.size > 0) {
        auditObj.missingFx = true
        auditObj.missingFxPairs = Array.from(missingFxPairs).sort()
      }
      if (breakReason) {
        auditObj.breakReason = breakReason
      }
      if (Object.keys(assetPricesScaled).length > 0) {
        auditObj.assetPricesScaled = assetPricesScaled
      }
      if (Object.keys(fxRatesMicros).length > 0) {
        auditObj.fxRatesMicros = fxRatesMicros
      }

      return {
        totalAssetsMinor: summary.totalAssetsBaseMinor,
        totalLiabilitiesMinor: summary.totalLiabilitiesBaseMinor,
        netWorthMinor: summary.netWorthBaseMinor,
        bodExternalCashflowMinor,
        valuationAuditJson: Object.keys(auditObj).length > 0 ? JSON.stringify(auditObj) : null
      }
    }

    const persisted: PortfolioSnapshotRecord[] = []

    for (const target of scopes) {
      const existingRows = deps.engine.all<SnapshotRow>(
        `SELECT * FROM portfolio_snapshots
         WHERE scope = ? AND group_scope_key = ? AND base_currency = ?
         ORDER BY snapshot_date ASC, version ASC`,
        target.scope,
        target.groupScopeKey,
        baseCurrency
      )
      const existingByDate = new Map<string, SnapshotRow>()
      for (const row of existingRows) {
        existingByDate.set(row.snapshot_date, row)
      }
      const insertingNewDate = !existingByDate.has(snapshotDate)
      const allDates = Array.from(new Set([...existingByDate.keys(), snapshotDate])).sort((a, b) =>
        a.localeCompare(b)
      )

      let snapId = existingByDate.get(snapshotDate)?.id ?? deps.idGenerator()
      let prevDate: string | null = null

      for (const date of allDates) {
        const existing = existingByDate.get(date)
        const isTargetDate = date === snapshotDate
        const isLiveToday = date === todayIso
        const needsRebuild =
          isTargetDate ||
          (existing !== undefined && Number(existing.recalc_dirty) === 1) ||
          (insertingNewDate && prevDate === snapshotDate)

        if (needsRebuild) {
          const storedAudit = parseSnapshotValuationAudit(existing?.valuation_audit_json ?? null)
          const payload = computeSnapshotPayload(
            target,
            date,
            prevDate,
            isLiveToday,
            existing !== undefined,
            storedAudit
          )

          if (existing) {
            deps.engine.run(
              `UPDATE portfolio_snapshots
               SET valuation_as_of = ?,
                   total_assets_minor = ?,
                   total_liabilities_minor = ?,
                   net_worth_minor = ?,
                   bod_external_cashflow_minor = ?,
                   recalc_dirty = 0,
                   valuation_audit_json = ?
               WHERE id = ?`,
              nowIso,
              payload.totalAssetsMinor,
              payload.totalLiabilitiesMinor,
              payload.netWorthMinor,
              payload.bodExternalCashflowMinor,
              payload.valuationAuditJson,
              existing.id
            )
            if (isTargetDate) snapId = existing.id
          } else {
            deps.engine.run(
              `INSERT INTO portfolio_snapshots (
                id, scope, group_scope_key, snapshot_date, base_currency, version,
                valuation_as_of, total_assets_minor, total_liabilities_minor, net_worth_minor,
                bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
              ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, 0, ?)`,
              snapId,
              target.scope,
              target.groupScopeKey,
              date,
              baseCurrency,
              nowIso,
              payload.totalAssetsMinor,
              payload.totalLiabilitiesMinor,
              payload.netWorthMinor,
              payload.bodExternalCashflowMinor,
              payload.valuationAuditJson
            )
          }
        }

        prevDate = date
      }

      // Recompute Forward-Only TWR NAV chain & persist nav_unit_micros
      const allScopeSnaps = deps.engine
        .all<SnapshotRow>(
          `SELECT * FROM portfolio_snapshots
           WHERE scope = ? AND group_scope_key = ? AND base_currency = ?
           ORDER BY snapshot_date ASC, version ASC`,
          target.scope,
          target.groupScopeKey,
          baseCurrency
        )
        .map(mapSnapshotRow)
      const twr = computeForwardTwrSeries(allScopeSnaps)
      const updateNav = deps.engine.prepare(
        `UPDATE portfolio_snapshots
         SET nav_unit_micros = ?, recalc_dirty = 0
         WHERE scope = ? AND group_scope_key = ? AND snapshot_date = ? AND base_currency = ?`
      )
      for (const pt of twr.points) {
        const navMicros = pt.navUnit !== null ? Math.round(pt.navUnit * FX_SCALE) : null
        updateNav.run(
          navMicros,
          target.scope,
          target.groupScopeKey,
          pt.snapshotDate,
          baseCurrency
        )
      }

      persisted.push(
        mapSnapshotRow(
          deps.engine.get<SnapshotRow>('SELECT * FROM portfolio_snapshots WHERE id = ?', snapId)!
        )
      )
    }

    const totalChangesAfter =
      deps.engine.get<{ c: number }>('SELECT total_changes() AS c')?.c ?? -1
    if (totalChangesAfter >= 0) {
      deps.setLastCleanSnapshotCache({
        snapshotDate,
        baseCurrency,
        totalChanges: totalChangesAfter,
        snapshots: persisted.map((s) => ({ ...s }))
      })
    }

    return persisted
  })
}
