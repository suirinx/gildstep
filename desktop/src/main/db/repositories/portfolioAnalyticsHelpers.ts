// Schema v4 Benchmarks CRUD & Visual Analytics Workbench helpers (Benchmark Comparison,
// Buy-and-Hold Shadow, Monthly Heatmap & Risk, Holding Contributions, Account-to-Class
// Sankey & Static X-Ray, and Split-Adjusted Asset Review Drawer)
// extracted from `portfolioRepo.ts` for Gildstep v1.6.0 modularization.

import { tShared } from '../../../shared/i18n/core'
import { getAppLocale } from '../../../shared/i18n/locale'
import type {
  AppSettings,
  AssetRecord,
  AssetReviewDrawerData,
  AssetReviewPricePoint,
  AssetReviewTradeMarker,
  BenchmarkBlendComponent,
  BenchmarkComparisonResult,
  BenchmarkDefinitionRecord,
  BenchmarkPointRecord,
  BuyAndHoldComparisonResult,
  CalibrationEntryRecord,
  CardStatementRecord,
  CashEntryRecord,
  ComputedPosition,
  CreateBlendBenchmarkInput,
  CreditCardRecord,
  CurrencyCode,
  FxRateRecord,
  HeatmapAndRiskResult,
  HoldingContributionResult,
  ImportBenchmarkPointsInput,
  LedgerEventRecord,
  LedgerEventWithEntries,
  ObligationInstanceRecord,
  PaymentAllocationRecord,
  PortfolioSnapshotRecord,
  PositionEntryRecord,
  QuoteCacheRecord,
  RecurringObligationRecord,
  RepaymentPaymentRecord,
  SankeyAndXrayResult,
  TwrSeriesResult,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../../../shared/types/domain'
import type {
  GetAssetReviewInput,
  GetBenchmarkComparisonInput,
  GetBuyAndHoldInput,
  GetHeatmapAndRiskInput,
  GetHoldingContributionsInput,
  GetSankeyAndXrayInput,
  ImportBenchmarkPointsResult,
  ListBenchmarksInput
} from '../../../shared/types/ipc'
import {
  BPS_SCALE,
  FX_SCALE,
  PRICE_SCALE,
  QTY_SCALE,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven
} from '../../../shared/engine/money'
import {
  collectCancelledEventIds,
  compareChronological,
  computeAllCashAccountBalances,
  effectiveAssetGroupId,
  effectiveAssetIncludeInInvestment,
  isInScope
} from '../../../shared/engine/ledger'
import { computeAssetPositions, resolveFxRateMicros } from '../../../shared/engine/accounting'
import { computeForwardTwrSeries, parseSnapshotValuationAudit } from '../../../shared/engine/returns'
import { computeCashMetricsAndShortfalls, parseIsoDate } from '../../../shared/engine/obligations'
import {
  computeAccountToClassSankey,
  computeBenchmarkComparison,
  computeBuyAndHoldShadow,
  computeHoldingContributions,
  computeMonthlyHeatmap,
  computeRiskMetrics,
  computeStaticXrayAndFeeDrag,
  computeUnderwaterDrawdown,
  type HoldingContributionDailySlice,
  type HoldingContributionSliceComponent,
  type ShadowCorporateAction,
  type ShadowDayInput,
  type ShadowInitialCash,
  type ShadowInitialHolding
} from '../../../shared/engine/analytics'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  mapBenchmarkDefinitionRow,
  mapBenchmarkPointRow,
  mapSnapshotRow,
  pickBestObservationForDate,
  resolveAnalyticsScope,
  toMarketCalendarDate,
  type AllocationRow,
  type BenchmarkDefinitionRow,
  type BenchmarkPointRow,
  type CardRow,
  type InstanceRow,
  type LedgerDataSnapshot,
  type PaymentRow,
  type PriceObservationRow,
  type QuoteRow,
  type RecurringRow,
  type SnapshotRow,
  type StatementRow
} from './portfolioRowMappers'
import {
  buildHistoricalQuotesForDate,
  computeTotalCreditCardDebtBaseMinor,
  loadAssetManualPriceHistory,
  loadHistoricalFxForDate,
  resolveAssetManualPriceForDate
} from './portfolioValuationHelpers'

export interface PortfolioAnalyticsDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getBaseCurrency: () => CurrencyCode
  getSettings: () => AppSettings
  getTodayIso: () => string
  loadAllLedgerData: () => LedgerDataSnapshot
  getFxRates: () => FxRateRecord[]
  getAssetById: (id: string) => AssetRecord | null
  getTwrSeries: (input: { scope: ViewScope; groupScopeKey?: string }) => TwrSeriesResult
  resolveTxFxForDate: (
    currency: CurrencyCode,
    baseCurrency: CurrencyCode,
    eventDate: string,
    liveFxRates: readonly FxRateRecord[]
  ) => number | null
}

// ---------------------------------------------------------------------------
// Benchmarks CRUD & Point Series
// ---------------------------------------------------------------------------

export function loadBenchmarkPointsHelper(
  engine: SqliteEngine,
  benchmarkId: string,
  fromDate?: string,
  toDate?: string
): BenchmarkPointRecord[] {
  const clauses = ['benchmark_id = ?']
  const params: Array<string | number> = [benchmarkId]
  if (fromDate) {
    clauses.push('point_date >= ?')
    params.push(fromDate)
  }
  if (toDate) {
    clauses.push('point_date <= ?')
    params.push(toDate)
  }
  const rows = engine.all<BenchmarkPointRow>(
    `SELECT * FROM benchmark_points WHERE ${clauses.join(' AND ')} ORDER BY point_date ASC`,
    ...params
  )
  return rows.map(mapBenchmarkPointRow)
}

export function listBenchmarksHelper(
  engine: SqliteEngine,
  input?: ListBenchmarksInput
): BenchmarkDefinitionRecord[] {
  const clauses: string[] = []
  const params: Array<string | number> = []
  if (!input?.includeInactive) {
    clauses.push('active = 1')
  }
  if (input?.kind) {
    clauses.push('kind = ?')
    params.push(input.kind)
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = engine.all<BenchmarkDefinitionRow>(
    `SELECT * FROM benchmark_definitions ${whereSql} ORDER BY is_builtin DESC, created_at ASC, id ASC`,
    ...params
  )
  return rows.map(mapBenchmarkDefinitionRow)
}

export function createBlendBenchmarkHelper(
  deps: Pick<PortfolioAnalyticsDeps, 'engine' | 'writeGate' | 'nowProvider' | 'idGenerator'>,
  input: CreateBlendBenchmarkInput
): BenchmarkDefinitionRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const trimmedName = input.name?.trim() ?? ''
    if (trimmedName.length === 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'Blend benchmark name cannot be empty')
    }
    if (
      !Array.isArray(input.components) ||
      input.components.length < 2 ||
      input.components.length > 10
    ) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'Custom blend benchmark requires between 2 and 10 components'
      )
    }

    const seenIds = new Set<string>()
    let weightSum = 0
    const normalizedComponents: BenchmarkBlendComponent[] = []

    for (const comp of input.components) {
      if (!comp.benchmarkId || typeof comp.benchmarkId !== 'string') {
        throw new DbEngineError('VALIDATION_ERROR', 'Blend component benchmarkId is required')
      }
      if (seenIds.has(comp.benchmarkId)) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Duplicate benchmark component "${comp.benchmarkId}"`
        )
      }
      if (
        !Number.isSafeInteger(comp.weightBps) ||
        comp.weightBps <= 0 ||
        comp.weightBps > BPS_SCALE
      ) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Blend component weightBps must be a positive integer <= 10000, got ${comp.weightBps}`
        )
      }
      const refRow = deps.engine.get<BenchmarkDefinitionRow>(
        'SELECT * FROM benchmark_definitions WHERE id = ?',
        comp.benchmarkId
      )
      if (!refRow) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Referenced component benchmark not found: ${comp.benchmarkId}`
        )
      }
      if (refRow.kind === 'custom_blend') {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Custom blend benchmark cannot reference another blend benchmark ("${refRow.id}")`
        )
      }
      seenIds.add(comp.benchmarkId)
      weightSum += comp.weightBps
      normalizedComponents.push({
        benchmarkId: comp.benchmarkId,
        weightBps: comp.weightBps
      })
    }

    if (weightSum !== BPS_SCALE) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        `Blend component weights must sum strictly to 10000 bps (100.00%), got ${weightSum}`
      )
    }

    const id = `bm-blend-${deps.idGenerator().replace(/-/g, '').slice(0, 12)}`
    const code = `BLEND_${id.slice(-8).toUpperCase()}`
    const nowIso = deps.nowProvider().toISOString()

    deps.engine.run(
      `INSERT INTO benchmark_definitions (
        id, code, name, kind, currency, price_unit, symbol, market,
        provider_source, license_note, blend_components_json, rebalance_freq,
        is_builtin, active, created_at, updated_at
      ) VALUES (?, ?, ?, 'custom_blend', ?, 'share', NULL, NULL, 'custom_blend', ?, ?, ?, 0, 1, ?, ?)`,
      id,
      code,
      trimmedName,
      input.currency,
      getAppLocale() === 'en'
        ? 'Custom weighted composite benchmark (rebalanced on the selected cadence, for personal review only).'
        : '用户自定义加权复合基准（按设定频率再平衡，仅供个人复盘对照）。',
      JSON.stringify(normalizedComponents),
      input.rebalanceFreq,
      nowIso,
      nowIso
    )

    return mapBenchmarkDefinitionRow(
      deps.engine.get<BenchmarkDefinitionRow>('SELECT * FROM benchmark_definitions WHERE id = ?', id)!
    )
  })
}

export function deleteBenchmarkHelper(
  deps: Pick<PortfolioAnalyticsDeps, 'engine' | 'writeGate'>,
  benchmarkId: string
): { deleted: boolean } {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const existing = deps.engine.get<BenchmarkDefinitionRow>(
      'SELECT * FROM benchmark_definitions WHERE id = ?',
      benchmarkId
    )
    if (!existing) {
      return { deleted: false }
    }
    if (Number(existing.is_builtin) === 1) {
      throw new DbEngineError(
        'CONFLICT',
        `Built-in benchmark "${existing.code}" cannot be deleted`
      )
    }
    const res = deps.engine.run('DELETE FROM benchmark_definitions WHERE id = ?', benchmarkId)
    return { deleted: Number(res.changes) > 0 }
  })
}

export function importBenchmarkPointsHelper(
  deps: Pick<PortfolioAnalyticsDeps, 'engine' | 'writeGate' | 'nowProvider'>,
  input: ImportBenchmarkPointsInput
): ImportBenchmarkPointsResult {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const bmRow = deps.engine.get<BenchmarkDefinitionRow>(
      'SELECT * FROM benchmark_definitions WHERE id = ?',
      input.benchmarkId
    )
    if (!bmRow) {
      throw new DbEngineError('NOT_FOUND', `Benchmark not found: ${input.benchmarkId}`)
    }
    if (bmRow.kind === 'custom_blend') {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'Cannot import raw data points into a custom_blend benchmark'
      )
    }
    if (!Array.isArray(input.points) || input.points.length === 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'At least one benchmark point is required')
    }

    const nowIso = deps.nowProvider().toISOString()
    const checkExists = deps.engine.prepare(
      'SELECT 1 AS ok FROM benchmark_points WHERE benchmark_id = ? AND point_date = ?'
    )
    const upsertStmt = deps.engine.prepare(
      `INSERT INTO benchmark_points (
        benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(benchmark_id, point_date) DO UPDATE SET
        value_scaled = excluded.value_scaled,
        currency = excluded.currency,
        source = excluded.source,
        is_manual = excluded.is_manual,
        first_available_at = excluded.first_available_at`
    )

    let importedCount = 0
    let updatedCount = 0

    // Deduplicate by pointDate within batch (last write wins)
    const deduped = new Map<string, { pointDate: string; valueScaled: number; source: string }>()
    for (const pt of input.points) {
      try {
        parseIsoDate(pt.pointDate)
      } catch {
        throw new DbEngineError('VALIDATION_ERROR', `Invalid benchmark pointDate: "${pt.pointDate}"`)
      }
      if (!Number.isSafeInteger(pt.valueScaled) || pt.valueScaled <= 0) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Benchmark valueScaled must be a positive safe integer on ${pt.pointDate}`
        )
      }
      deduped.set(pt.pointDate, {
        pointDate: pt.pointDate,
        valueScaled: pt.valueScaled,
        source: pt.source && pt.source.trim().length > 0 ? pt.source.trim() : 'manual_import'
      })
    }

    for (const pt of deduped.values()) {
      const existed = checkExists.get(bmRow.id, pt.pointDate) !== undefined
      upsertStmt.run(
        bmRow.id,
        pt.pointDate,
        pt.valueScaled,
        bmRow.currency,
        pt.source,
        1,
        nowIso
      )
      if (existed) {
        updatedCount += 1
      } else {
        importedCount += 1
      }
    }

    return {
      benchmarkId: bmRow.id,
      importedCount,
      updatedCount
    }
  })
}

export function saveBenchmarkPointsBatchHelper(
  deps: Pick<PortfolioAnalyticsDeps, 'engine' | 'writeGate'>,
  points: readonly BenchmarkPointRecord[]
): { savedCount: number } {
  if (points.length === 0) return { savedCount: 0 }
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const findBm = deps.engine.prepare('SELECT id, currency FROM benchmark_definitions WHERE id = ?')
    const upsertStmt = deps.engine.prepare(
      `INSERT INTO benchmark_points (
        benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(benchmark_id, point_date) DO UPDATE SET
        value_scaled = excluded.value_scaled,
        currency = excluded.currency,
        source = excluded.source,
        is_manual = excluded.is_manual,
        first_available_at = excluded.first_available_at`
    )
    let savedCount = 0
    for (const pt of points) {
      if (!Number.isSafeInteger(pt.valueScaled) || pt.valueScaled <= 0) continue
      const bm = findBm.get(pt.benchmarkId) as { id: string; currency: CurrencyCode } | undefined
      if (!bm) continue
      upsertStmt.run(
        pt.benchmarkId,
        pt.pointDate,
        pt.valueScaled,
        pt.currency ?? bm.currency,
        pt.source,
        pt.isManual ? 1 : 0,
        pt.firstAvailableAt
      )
      savedCount += 1
    }
    return { savedCount }
  })
}

// ---------------------------------------------------------------------------
// Visual Analytics Workbench Queries
// ---------------------------------------------------------------------------

export function getBenchmarkComparisonHelper(
  deps: Pick<
    PortfolioAnalyticsDeps,
    'engine' | 'getBaseCurrency' | 'getTwrSeries' | 'getFxRates' | 'resolveTxFxForDate'
  >,
  input: GetBenchmarkComparisonInput & { groupId?: string | null }
): BenchmarkComparisonResult {
  const bmRow = deps.engine.get<BenchmarkDefinitionRow>(
    'SELECT * FROM benchmark_definitions WHERE id = ?',
    input.benchmarkId
  )
  if (!bmRow) {
    throw new DbEngineError('NOT_FOUND', `Benchmark not found: ${input.benchmarkId}`)
  }
  const benchmark = mapBenchmarkDefinitionRow(bmRow)
  const target = resolveAnalyticsScope(input)
  const baseCurrency = deps.getBaseCurrency()
  const twr = deps.getTwrSeries({
    scope: target.scope,
    groupScopeKey: target.groupScopeKey
  })

  if (benchmark.kind === 'custom_blend') {
    const componentPointsByBenchmarkId: Record<string, BenchmarkPointRecord[]> = {}
    const componentDefinitionsById: Record<string, BenchmarkDefinitionRecord> = {}
    if (benchmark.blendComponentsJson) {
      try {
        const parsed = JSON.parse(benchmark.blendComponentsJson) as BenchmarkBlendComponent[]
        if (Array.isArray(parsed)) {
          for (const comp of parsed) {
            const compRow = deps.engine.get<BenchmarkDefinitionRow>(
              'SELECT * FROM benchmark_definitions WHERE id = ?',
              comp.benchmarkId
            )
            if (compRow) {
              componentDefinitionsById[comp.benchmarkId] = mapBenchmarkDefinitionRow(compRow)
              componentPointsByBenchmarkId[comp.benchmarkId] = loadBenchmarkPointsHelper(
                deps.engine,
                comp.benchmarkId
              )
            }
          }
        }
      } catch {
        // Handled safely by computeBenchmarkComparison
      }
    }
    return computeBenchmarkComparison({
      benchmark,
      twrPoints: twr.points,
      componentPointsByBenchmarkId,
      componentDefinitionsById,
      fromDate: input.fromDate,
      toDate: input.toDate
    })
  }

  const benchmarkPoints = loadBenchmarkPointsHelper(deps.engine, benchmark.id)
  let fxRateToBaseByDate: Record<string, number> | undefined
  if (input.convertToBaseCurrency && benchmark.currency !== baseCurrency) {
    fxRateToBaseByDate = {}
    const liveFxRates = deps.getFxRates()
    const allDates = new Set<string>([
      ...twr.points.map((p) => p.snapshotDate),
      ...benchmarkPoints.map((p) => p.pointDate)
    ])
    for (const dt of allDates) {
      const rate = deps.resolveTxFxForDate(benchmark.currency, baseCurrency, dt, liveFxRates)
      if (rate !== null && rate > 0) {
        fxRateToBaseByDate[dt] = rate
      }
    }
  }

  return computeBenchmarkComparison({
    benchmark,
    twrPoints: twr.points,
    benchmarkPoints,
    fxRateToBaseByDate,
    fromDate: input.fromDate,
    toDate: input.toDate
  })
}

export function getBuyAndHoldComparisonHelper(
  deps: Pick<
    PortfolioAnalyticsDeps,
    'engine' | 'getBaseCurrency' | 'getTodayIso' | 'nowProvider' | 'loadAllLedgerData'
  >,
  input?: GetBuyAndHoldInput & { groupId?: string | null }
): BuyAndHoldComparisonResult {
  const target = resolveAnalyticsScope(input)
  const baseCurrency = deps.getBaseCurrency()
  const todayIso = deps.getTodayIso()
  const nowIso = deps.nowProvider().toISOString()

  const clauses = ['scope = ?', 'group_scope_key = ?', 'base_currency = ?']
  const params: Array<string | number> = [target.scope, target.groupScopeKey, baseCurrency]
  if (input?.fromDate) {
    clauses.push('snapshot_date >= ?')
    params.push(input.fromDate)
  }
  if (input?.toDate) {
    clauses.push('snapshot_date <= ?')
    params.push(input.toDate)
  }

  const snapRows = deps.engine
    .all<SnapshotRow>(
      `SELECT * FROM portfolio_snapshots
       WHERE ${clauses.join(' AND ')}
       ORDER BY snapshot_date ASC, version ASC`,
      ...params
    )
    .map(mapSnapshotRow)

  const twr = computeForwardTwrSeries(snapRows)
  const latestSnapByDate = new Map<string, PortfolioSnapshotRecord>()
  for (const s of snapRows) {
    latestSnapByDate.set(s.snapshotDate, s)
  }

  const startIndex = twr.points.findIndex(
    (pt) => pt.navUnit !== null && pt.navUnit > 0 && pt.breakReason === null
  )
  if (startIndex < 0 || twr.points.length - startIndex < 2) {
    return computeBuyAndHoldShadow({
      baseCurrency,
      initialHoldings: [],
      initialCash: [],
      days: []
    })
  }

  const activeTwrPoints = twr.points.slice(startIndex)
  const startDate = activeTwrPoints[0].snapshotDate
  const endDate = activeTwrPoints[activeTwrPoints.length - 1].snapshotDate

  const data = deps.loadAllLedgerData()
  const assetsById = new Map(data.assets.map((a) => [a.id, a]))
  const assetIdsByInstrumentId = new Map<string, string[]>()
  for (const asset of data.assets) {
    const instId = asset.instrumentId ?? asset.id
    const list = assetIdsByInstrumentId.get(instId) ?? []
    list.push(asset.id)
    assetIdsByInstrumentId.set(instId, list)
  }

  // Load non-manual price_observations up to endDate grouped by instrumentId -> effective market date
  // (excludes shared manual observations to prevent cross-account bleed, P1-01).
  const manualHistory = loadAssetManualPriceHistory(deps.engine)
  const liveQuoteByAssetId = new Map(data.quotes.map((q) => [q.assetId, q]))
  const obsRows = deps.engine.all<PriceObservationRow>(
    `SELECT * FROM price_observations
     WHERE trade_date <= ?
       AND is_manual = 0
       AND price_type != 'manual'
       AND price_scaled > 0
     ORDER BY instrument_id ASC, trade_date ASC, first_available_at ASC`,
    endDate
  )
  const obsByInstAndDate = new Map<string, Map<string, PriceObservationRow[]>>()
  for (const row of obsRows) {
    const effectiveDate =
      row.price_type === 'official_nav' || row.price_type === 'close'
        ? row.trade_date
        : toMarketCalendarDate(row.observed_at)
    let byDate = obsByInstAndDate.get(row.instrument_id)
    if (!byDate) {
      byDate = new Map<string, PriceObservationRow[]>()
      obsByInstAndDate.set(row.instrument_id, byDate)
    }
    const list = byDate.get(effectiveDate) ?? []
    list.push(row)
    byDate.set(effectiveDate, list)
  }

  const resolveAssetPriceOnDate = (
    assetId: string,
    instrumentId: string,
    date: string,
    auditPrices?: Record<string, number>
  ): number | null => {
    // 1. Prefer this exact asset's frozen snapshot valuation_audit_json price first so multi-account
    //    overrides stay aligned with actual snapshot valuation and later price revisions never alter history.
    const frozenPrice = auditPrices?.[assetId]
    if (typeof frozenPrice === 'number' && Number.isFinite(frozenPrice) && frozenPrice > 0) {
      return frozenPrice
    }
    // 2. Check this exact asset's own manual override / same-date manual quote history (unified precedence P1-01 D)
    const { override, manualQuote } = resolveAssetManualPriceForDate(
      assetId,
      date,
      liveQuoteByAssetId.get(assetId),
      manualHistory
    )
    if (override && override.priceScaled > 0) {
      return override.priceScaled
    }
    if (manualQuote && manualQuote.effectiveDate === date && manualQuote.priceScaled > 0) {
      return manualQuote.priceScaled
    }
    // 3. Otherwise accept only non-manual observations actually visible on or before `date` (Asia/Shanghai calendar date).
    const exactRows = (obsByInstAndDate.get(instrumentId)?.get(date) ?? []).filter(
      (r) => toMarketCalendarDate(r.first_available_at) <= date
    )
    const picked = exactRows.length > 0 ? pickBestObservationForDate(exactRows) : null
    if (picked && picked.price_scaled > 0) {
      return picked.price_scaled
    }
    // For today's date only, allow live quotes_cache for this asset
    if (date === todayIso) {
      const q = liveQuoteByAssetId.get(assetId)
      if (q) {
        const eff = q.manualOverridePriceScaled ?? q.officialPriceScaled
        if (eff > 0) return eff
      }
    }
    return null
  }

  // Compute initial positions & cash balances strictly as of startDate
  const startSnap = latestSnapByDate.get(startDate)
  const startAudit = parseSnapshotValuationAudit(startSnap?.valuationAuditJson ?? null)
  const startFx = loadHistoricalFxForDate(
    deps.engine,
    todayIso,
    startDate,
    startAudit?.fxRatesMicros,
    startDate === todayIso ? data.fxRates : undefined
  )
  const startQuotes = buildHistoricalQuotesForDate(
    deps.engine,
    data.assets,
    startDate,
    nowIso,
    startAudit?.assetPricesScaled,
    startDate === todayIso ? data.quotes : undefined
  )
  // Enrich startQuotes from price_observations on startDate for assets not in audit
  const coveredStartAssets = new Set(startQuotes.map((q) => q.assetId))
  for (const asset of data.assets) {
    if (coveredStartAssets.has(asset.id)) continue
    const instId = asset.instrumentId ?? asset.id
    const obsPrice = resolveAssetPriceOnDate(
      asset.id,
      instId,
      startDate,
      startAudit?.assetPricesScaled
    )
    if (obsPrice !== null && obsPrice > 0) {
      startQuotes.push({
        assetId: asset.id,
        officialPriceScaled: obsPrice,
        prevCloseScaled: null,
        changeBps: null,
        currency: asset.currency,
        priceUnit: asset.priceUnit,
        quoteAt: `${startDate}T16:00:00Z`,
        fetchedAt: nowIso,
        navDate: startDate,
        source: 'price_observations',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      })
    }
  }

  const startPositions = computeAssetPositions(
    data.assets,
    data.events,
    data.positionEntries,
    data.calibrationEntries,
    startQuotes,
    startFx.fxRateMap,
    baseCurrency,
    { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate: startDate }
  )
  const startCashBalances = computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    startDate
  )

  const accountsById = new Map(data.accounts.map((a) => [a.id, a]))
  const initialHoldings: ShadowInitialHolding[] = []
  const initialCash: ShadowInitialCash[] = []
  const frozenLedgerAssets: Array<{ assetId: string; instrumentId: string; shadowKey: string }> = []
  const frozenCalibrationAssets: AssetRecord[] = []
  const neededCurrencies = new Set<CurrencyCode>([baseCurrency])

  for (const pos of startPositions) {
    const posInclude = isNonInvestmentAssetClass(pos.asset.assetClass)
      ? false
      : pos.includeInInvestment
    if (!isInScope(posInclude, pos.effectiveGroupId, target)) continue

    if (pos.asset.trackingMode === 'ledger') {
      if (pos.quantityScaled > 0) {
        const instId = pos.asset.instrumentId ?? pos.assetId
        const shadowKey = `asset:${pos.assetId}`
        frozenLedgerAssets.push({ assetId: pos.assetId, instrumentId: instId, shadowKey })
        neededCurrencies.add(pos.asset.currency)
        initialHoldings.push({
          instrumentId: shadowKey,
          symbol: pos.asset.symbol,
          currency: pos.asset.currency,
          quantityScaled: pos.quantityScaled,
          priceUnit: pos.asset.priceUnit
        })
      }
      if (pos.pendingBuyAmountMinor > 0) {
        neededCurrencies.add(pos.asset.currency)
        initialCash.push({
          currency: pos.asset.currency,
          amountMinor: pos.pendingBuyAmountMinor
        })
      }
    } else if (pos.asset.trackingMode === 'calibration') {
      if (pos.marketValueMinor !== null && pos.marketValueMinor > 0) {
        const virtualInstId = `cal:${pos.assetId}`
        frozenCalibrationAssets.push(pos.asset)
        neededCurrencies.add(pos.asset.currency)
        initialHoldings.push({
          instrumentId: virtualInstId,
          symbol: pos.asset.symbol,
          currency: pos.asset.currency,
          quantityScaled: QTY_SCALE,
          priceUnit: 'fiat'
        })
      }
    }
  }

  for (const cb of startCashBalances) {
    const acc = accountsById.get(cb.accountId)
    if (acc?.accountType === 'credit_card') continue
    if (!isInScope(cb.includeInInvestment, cb.groupId, target)) continue
    if (cb.totalMinor !== 0) {
      neededCurrencies.add(cb.currency)
      initialCash.push({
        currency: cb.currency,
        amountMinor: cb.totalMinor
      })
    }
  }

  // Collect non-reversed SPLIT & DIVIDEND corporate actions strictly in (startDate, endDate]
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(data.events, endDate)
  const activeEventsById = new Map<string, LedgerEventRecord>()
  for (const ev of data.events) {
    if (ev.eventDate > endDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    activeEventsById.set(ev.id, ev)
  }

  const corporateActions: ShadowCorporateAction[] = []
  const seenSplitKeys = new Set<string>()
  const frozenShadowKeySet = new Set(frozenLedgerAssets.map((f) => f.shadowKey))

  // Pre-group active position entries per asset in chronological order so dividend per-unit
  // calculations use exact shares held strictly BEFORE the dividend event (handling same-day sell-all & splits, R4-C / P1-03).
  const activeEntriesByAsset = new Map<
    string,
    Array<{ ev: LedgerEventRecord; pe: PositionEntryRecord }>
  >()
  for (const pe of data.positionEntries) {
    if (pe.pendingStatus === 'cancelled') continue
    const ev = activeEventsById.get(pe.eventId)
    if (!ev) continue
    const list = activeEntriesByAsset.get(pe.assetId) ?? []
    list.push({ ev, pe })
    activeEntriesByAsset.set(pe.assetId, list)
  }
  for (const list of activeEntriesByAsset.values()) {
    list.sort((a, b) =>
      compareChronological(
        a.ev.eventDate,
        a.ev.seqInDay,
        a.ev.id,
        b.ev.eventDate,
        b.ev.seqInDay,
        b.ev.id
      )
    )
  }

  // Collect SPLIT & DIVIDEND corporate actions into a SINGLE unified list sorted strictly by
  // (eventDate, seqInDay, id) so same-day dividend-before-split replays in exact ledger order (P1-03).
  type RawCorpEvent =
    | {
        kind: 'SPLIT'
        ev: LedgerEventRecord
        shadowKey: string
        splitRatioMicros: number
      }
    | {
        kind: 'DIVIDEND'
        ev: LedgerEventRecord
        pe: PositionEntryRecord
        assetId: string
        shadowKey: string
        currency: CurrencyCode
        grossMinor: number
      }
  const rawCorpEvents: RawCorpEvent[] = []

  for (const pe of data.positionEntries) {
    if (pe.pendingStatus === 'cancelled') continue
    const ev = activeEventsById.get(pe.eventId)
    if (!ev || ev.eventDate <= startDate || ev.eventDate > endDate) continue
    const asset = assetsById.get(pe.assetId)
    if (!asset || asset.trackingMode !== 'ledger') continue
    const shadowKey = `asset:${asset.id}`
    // Attribute corporate actions strictly to the specific frozen asset/account (pe.assetId) so
    // multi-account dividends/splits paid on different dates never double-count across sibling accounts.
    if (!frozenShadowKeySet.has(shadowKey)) continue

    if (ev.eventType === 'SPLIT' && pe.splitRatioMicros != null && pe.splitRatioMicros > 0) {
      rawCorpEvents.push({
        kind: 'SPLIT',
        ev,
        shadowKey,
        splitRatioMicros: pe.splitRatioMicros
      })
    } else if (ev.eventType === 'DIVIDEND' && pe.grossAmountMinor > 0) {
      rawCorpEvents.push({
        kind: 'DIVIDEND',
        ev,
        pe,
        assetId: asset.id,
        shadowKey,
        currency: pe.currency,
        grossMinor: pe.grossAmountMinor
      })
    }
  }

  rawCorpEvents.sort((a, b) =>
    compareChronological(
      a.ev.eventDate,
      a.ev.seqInDay,
      a.ev.id,
      b.ev.eventDate,
      b.ev.seqInDay,
      b.ev.id
    )
  )

  for (const item of rawCorpEvents) {
    if (item.kind === 'SPLIT') {
      const splitKey = `${item.ev.eventDate}:${item.shadowKey}:${item.splitRatioMicros}:${item.ev.id}`
      if (!seenSplitKeys.has(splitKey)) {
        seenSplitKeys.add(splitKey)
        corporateActions.push({
          date: item.ev.eventDate,
          instrumentId: item.shadowKey,
          type: 'SPLIT',
          splitRatioMicros: item.splitRatioMicros
        })
      }
      continue
    }

    // Compute exact held quantity strictly BEFORE this dividend event (eventDate, seqInDay, id)
    // so selling all shares later on the same day never zeroes out the dividend per share (R4-C).
    // Also track start-of-day shares adjusted for any prior same-day splits (for same-day sell-before-dividend);
    // if no positive share count can be recovered for a real dividend on a frozen holding, fail closed as uncomparable.
    const history = activeEntriesByAsset.get(item.assetId) ?? []
    let heldQtyScaled = 0n
    let sodQtyScaled = 0n
    for (const h of history) {
      if (
        compareChronological(
          h.ev.eventDate,
          h.ev.seqInDay,
          h.ev.id,
          item.ev.eventDate,
          item.ev.seqInDay,
          item.ev.id
        ) >= 0
      ) {
        break
      }
      if (
        h.ev.eventType === 'SPLIT' &&
        h.pe.splitRatioMicros != null &&
        h.pe.splitRatioMicros > 0
      ) {
        heldQtyScaled = mulDivHalfEven(heldQtyScaled, BigInt(h.pe.splitRatioMicros), 1_000_000n)
        // Apply both prior-day AND earlier same-day splits to the start-of-day share basis (P1-03)
        sodQtyScaled = mulDivHalfEven(sodQtyScaled, BigInt(h.pe.splitRatioMicros), 1_000_000n)
      } else if (h.pe.pendingStatus !== 'pending_confirm' && h.pe.quantityDeltaScaled !== 0) {
        heldQtyScaled += BigInt(h.pe.quantityDeltaScaled)
        if (h.ev.eventDate < item.ev.eventDate) {
          sodQtyScaled += BigInt(h.pe.quantityDeltaScaled)
        }
      }
    }
    const effectiveQtyScaled = heldQtyScaled > 0n ? heldQtyScaled : sodQtyScaled
    if (effectiveQtyScaled <= 0n) {
      return {
        startDate,
        frozenHoldingsCount: initialHoldings.length,
        ruleSummary: '',
        points: [],
        actualTotalReturn: null,
        shadowTotalReturn: null,
        timingAlpha: null,
        status: 'insufficient_data',
        statusReason: `Cannot recover dividend-per-share for ${item.ev.eventDate}: zero held shares before dividend event`
      }
    }
    const minorFactor = currencyMinorFactor(item.currency)
    const heldUnits = Number(effectiveQtyScaled) / QTY_SCALE
    const divPerUnit = item.grossMinor / minorFactor / heldUnits
    const dividendPerUnitScaled = Math.round(divPerUnit * PRICE_SCALE)
    // Preserve exact rational (grossMinor / effectiveQtyScaled) so micro-dividends avoid per-share rounding drift (P2-01)
    corporateActions.push({
      date: item.ev.eventDate,
      instrumentId: item.shadowKey,
      type: 'DIVIDEND',
      dividendPerUnitScaled,
      dividendGrossMinor: item.grossMinor,
      dividendBasisQtyScaled: Number(effectiveQtyScaled),
      currency: item.currency
    })
  }

  // Active non-reversed calibration entries for Track B virtual shadow prices
  const activeCalByAsset = new Map<string, CalibrationEntryRecord[]>()
  for (const cal of data.calibrationEntries) {
    if (cal.observedDate > endDate) continue
    if (reversedEventIds.has(cal.eventId) || reversalEventIds.has(cal.eventId)) continue
    const list = activeCalByAsset.get(cal.assetId) ?? []
    list.push(cal)
    activeCalByAsset.set(cal.assetId, list)
  }
  for (const list of activeCalByAsset.values()) {
    list.sort((a, b) =>
      compareChronological(a.observedDate, a.seqInDay, a.id, b.observedDate, b.seqInDay, b.id)
    )
  }

  // Assemble ShadowDayInput for each snapshot day from startDate to endDate
  const days: ShadowDayInput[] = activeTwrPoints.map((pt) => {
    const snap = latestSnapByDate.get(pt.snapshotDate)
    const audit = parseSnapshotValuationAudit(snap?.valuationAuditJson ?? null)
    const pricesByInstrumentId: Record<string, number | null> = {}

    for (const entry of frozenLedgerAssets) {
      pricesByInstrumentId[entry.shadowKey] = resolveAssetPriceOnDate(
        entry.assetId,
        entry.instrumentId,
        pt.snapshotDate,
        audit?.assetPricesScaled
      )
    }

    for (const calAsset of frozenCalibrationAssets) {
      const entries = activeCalByAsset.get(calAsset.id) ?? []
      let latestBal: number | null = null
      for (const c of entries) {
        if (c.observedDate <= pt.snapshotDate) {
          latestBal = c.observedBalanceMinor
        } else {
          break
        }
      }
      const virtualInstId = `cal:${calAsset.id}`
      if (latestBal !== null && latestBal > 0) {
        pricesByInstrumentId[virtualInstId] = Math.round(
          (latestBal / currencyMinorFactor(calAsset.currency)) * PRICE_SCALE
        )
      } else {
        pricesByInstrumentId[virtualInstId] = null
      }
    }

    const dayFx = loadHistoricalFxForDate(
      deps.engine,
      todayIso,
      pt.snapshotDate,
      audit?.fxRatesMicros,
      pt.snapshotDate === todayIso ? data.fxRates : undefined
    )
    const fxToBaseByCurrency: Record<string, number | null> = {
      [baseCurrency]: FX_SCALE
    }
    for (const ccy of neededCurrencies) {
      if (ccy === baseCurrency) continue
      // Never leak current live spot FX back into historical snapshot dates when historical FX is absent.
      const resolved = resolveFxRateMicros(ccy, baseCurrency, dayFx.fxRateMap)
      fxToBaseByCurrency[ccy] = resolved
    }

    return {
      date: pt.snapshotDate,
      actualNav: pt.navUnit,
      actualBreakReason: pt.breakReason,
      bodExternalCashflowBaseMinor: pt.bodExternalCashflowBaseMinor,
      pricesByInstrumentId,
      fxToBaseByCurrency
    }
  })

  return computeBuyAndHoldShadow({
    baseCurrency,
    initialHoldings,
    initialCash,
    days,
    corporateActions
  })
}

export function getHeatmapAndRiskHelper(
  deps: Pick<PortfolioAnalyticsDeps, 'getTodayIso' | 'getTwrSeries'>,
  input?: GetHeatmapAndRiskInput & { groupId?: string | null }
): HeatmapAndRiskResult {
  const target = resolveAnalyticsScope(input)
  const asOfDate = input?.asOfDate ?? deps.getTodayIso()
  const twr = deps.getTwrSeries({
    scope: target.scope,
    groupScopeKey: target.groupScopeKey
  })
  const filteredPoints = twr.points.filter((pt) => pt.snapshotDate <= asOfDate)
  const heatmap = computeMonthlyHeatmap(filteredPoints, asOfDate)
  const underwater = computeUnderwaterDrawdown(filteredPoints)
  const risk = computeRiskMetrics(heatmap, underwater, {
    riskFreeRateAnnualBps: input?.riskFreeRateAnnualBps,
    targetReturnAnnualBps: input?.targetReturnAnnualBps
  })
  return { heatmap, underwater, risk }
}

export function getHoldingContributionsHelper(
  deps: Pick<
    PortfolioAnalyticsDeps,
    | 'engine'
    | 'getBaseCurrency'
    | 'getTodayIso'
    | 'nowProvider'
    | 'loadAllLedgerData'
    | 'resolveTxFxForDate'
  >,
  input?: GetHoldingContributionsInput & { groupId?: string | null }
): HoldingContributionResult {
  const locale = getAppLocale()
  const target = resolveAnalyticsScope(input)
  const baseCurrency = deps.getBaseCurrency()
  const todayIso = deps.getTodayIso()
  const nowIso = deps.nowProvider().toISOString()

  const clauses = ['scope = ?', 'group_scope_key = ?', 'base_currency = ?']
  const params: Array<string | number> = [target.scope, target.groupScopeKey, baseCurrency]
  if (input?.fromDate) {
    clauses.push('snapshot_date >= ?')
    params.push(input.fromDate)
  }
  if (input?.toDate) {
    clauses.push('snapshot_date <= ?')
    params.push(input.toDate)
  }

  const snapRows = deps.engine
    .all<SnapshotRow>(
      `SELECT * FROM portfolio_snapshots
       WHERE ${clauses.join(' AND ')}
       ORDER BY snapshot_date ASC, version ASC`,
      ...params
    )
    .map(mapSnapshotRow)

  const twr = computeForwardTwrSeries(snapRows)
  if (twr.points.length < 2) {
    return computeHoldingContributions([])
  }

  const latestSnapByDate = new Map<string, PortfolioSnapshotRecord>()
  for (const s of snapRows) {
    latestSnapByDate.set(s.snapshotDate, s)
  }

  const data = deps.loadAllLedgerData()
  const assetsById = new Map(data.assets.map((a) => [a.id, a]))
  const accountsById = new Map(data.accounts.map((a) => [a.id, a]))
  const endDate = twr.points[twr.points.length - 1].snapshotDate
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(data.events, endDate)

  const activeEventsById = new Map<string, LedgerEventRecord>()
  for (const ev of data.events) {
    if (ev.eventDate > endDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    activeEventsById.set(ev.id, ev)
  }

  // Load NON-MANUAL price_observations up to endDate grouped by effective market date (P1-01 A:
  // excludes shared manual observations to prevent cross-account bleed in holding contributions!)
  const manualHistory = loadAssetManualPriceHistory(deps.engine)
  const liveQuoteByAssetId = new Map(data.quotes.map((q) => [q.assetId, q]))
  const obsRows = deps.engine.all<PriceObservationRow>(
    `SELECT * FROM price_observations
     WHERE trade_date <= ?
       AND is_manual = 0
       AND price_type != 'manual'
       AND price_scaled > 0
     ORDER BY instrument_id ASC, trade_date ASC, first_available_at ASC`,
    endDate
  )
  const obsByInstAndDate = new Map<string, Map<string, PriceObservationRow[]>>()
  const obsDatesByInst = new Map<string, string[]>()
  for (const row of obsRows) {
    const effectiveDate =
      row.price_type === 'official_nav' || row.price_type === 'close'
        ? row.trade_date
        : toMarketCalendarDate(row.observed_at)
    let byDate = obsByInstAndDate.get(row.instrument_id)
    if (!byDate) {
      byDate = new Map<string, PriceObservationRow[]>()
      obsByInstAndDate.set(row.instrument_id, byDate)
    }
    const list = byDate.get(effectiveDate)
    if (list) {
      list.push(row)
    } else {
      byDate.set(effectiveDate, [row])
      const dates = obsDatesByInst.get(row.instrument_id) ?? []
      dates.push(effectiveDate)
      obsDatesByInst.set(row.instrument_id, dates)
    }
  }
  for (const dates of obsDatesByInst.values()) {
    dates.sort()
  }

  const computePositionsAtDate = (date: string): Map<string, ComputedPosition> => {
    const snap = latestSnapByDate.get(date)
    const audit = parseSnapshotValuationAudit(snap?.valuationAuditJson ?? null)
    // Strict point-in-time FX: only allow live fx_rates on today's date; historical dates rely solely on
    // dated fx_history <= date and that snapshot's archived valuation_audit_json.
    const histFx = loadHistoricalFxForDate(
      deps.engine,
      todayIso,
      date,
      audit?.fxRatesMicros,
      date === todayIso ? data.fxRates : undefined
    )
    const mergedFxMap = histFx.fxRateMap

    const quotes: QuoteCacheRecord[] = []
    const covered = new Set<string>()
    for (const asset of data.assets) {
      const auditPrice = audit?.assetPricesScaled?.[asset.id]
      if (typeof auditPrice === 'number' && auditPrice > 0) {
        covered.add(asset.id)
        quotes.push({
          assetId: asset.id,
          officialPriceScaled: auditPrice,
          prevCloseScaled: null,
          changeBps: null,
          currency: asset.currency,
          priceUnit: asset.priceUnit,
          quoteAt: `${date}T16:00:00Z`,
          fetchedAt: nowIso,
          navDate: date,
          source: 'snapshot_audit',
          manualOverridePriceScaled: null,
          manualOverrideAt: null
        })
        continue
      }
      const { override, manualQuote } = resolveAssetManualPriceForDate(
        asset.id,
        date,
        liveQuoteByAssetId.get(asset.id),
        manualHistory
      )
      const instId = asset.instrumentId ?? asset.id
      const byDate = obsByInstAndDate.get(instId)
      let picked: PriceObservationRow | null = null
      let pickedDate: string | null = null
      if (byDate) {
        // Only accept observations whose first_available_at was visible on or before `date`.
        // If an observation row exists for `date` itself yet ALL rows for `date` were revised/available
        // AFTER `date`, do NOT fall back to an earlier date (which would shift asset PnL into cash_fx);
        // leave it uncovered so holding contributions fail closed to `insufficient_data`.
        const exactAll = byDate.get(date) ?? []
        let chosenRows = exactAll.filter(
          (r) => toMarketCalendarDate(r.first_available_at) <= date
        )
        if (chosenRows.length > 0) {
          pickedDate = date
        } else if (exactAll.length === 0) {
          // Weekend / holiday carry-forward: latest observation < date visible on or before `date`
          const dates = obsDatesByInst.get(instId) ?? []
          for (let di = dates.length - 1; di >= 0; di -= 1) {
            const d = dates[di]
            if (d > date) continue
            const visibleRows = (byDate.get(d) ?? []).filter(
              (r) => toMarketCalendarDate(r.first_available_at) <= date
            )
            if (visibleRows.length > 0) {
              chosenRows = visibleRows
              pickedDate = d
              break
            }
          }
        }
        picked = chosenRows.length > 0 ? pickBestObservationForDate(chosenRows) : null
      }

      // Unified single-asset precedence (P1-01 A & D): override > manualQuote (>= pickedDate) > non-manual observation
      if (manualQuote && (!pickedDate || manualQuote.effectiveDate >= pickedDate)) {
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
          manualOverridePriceScaled: override ? override.priceScaled : null,
          manualOverrideAt: override ? override.at : null
        })
      } else if (override && override.priceScaled > 0) {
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
    if (date === todayIso) {
      for (const q of data.quotes) {
        if (!covered.has(q.assetId)) {
          quotes.push(q)
        }
      }
    }

    const positions = computeAssetPositions(
      data.assets,
      data.events,
      data.positionEntries,
      data.calibrationEntries,
      quotes,
      mergedFxMap,
      baseCurrency,
      { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate: date }
    )
    const map = new Map<string, ComputedPosition>()
    for (const p of positions) {
      const posInclude = isNonInvestmentAssetClass(p.asset.assetClass)
        ? false
        : p.includeInInvestment
      if (!isInScope(posInclude, p.effectiveGroupId, target)) continue
      map.set(p.assetId, p)
    }
    return map
  }

  // Determine final closed status as of endDate
  const endPositions = computePositionsAtDate(endDate)
  const isAssetClosedAtEnd = (assetId: string): boolean => {
    const endPos = endPositions.get(assetId)
    if (!endPos) return true
    if (endPos.asset.trackingMode === 'calibration') {
      return (endPos.marketValueMinor ?? 0) <= 0
    }
    return endPos.quantityScaled <= 0 && endPos.pendingBuyAmountMinor <= 0
  }

  // Group active positionEntries, cashEntries, calibrationEntries by eventDate for fast period lookup
  const posEntriesByDate = new Map<
    string,
    Array<{ ev: LedgerEventRecord; pe: PositionEntryRecord }>
  >()
  for (const pe of data.positionEntries) {
    if (pe.pendingStatus === 'cancelled') continue
    const ev = activeEventsById.get(pe.eventId)
    if (!ev) continue
    const list = posEntriesByDate.get(ev.eventDate) ?? []
    list.push({ ev, pe })
    posEntriesByDate.set(ev.eventDate, list)
  }

  const cashEntriesByDate = new Map<string, Array<{ ev: LedgerEventRecord; ce: CashEntryRecord }>>()
  for (const ce of data.cashEntries) {
    const ev = activeEventsById.get(ce.eventId)
    if (!ev) continue
    const list = cashEntriesByDate.get(ev.eventDate) ?? []
    list.push({ ev, ce })
    cashEntriesByDate.set(ev.eventDate, list)
  }

  const calEntriesByDate = new Map<
    string,
    Array<{ ev: LedgerEventRecord; cal: CalibrationEntryRecord }>
  >()
  for (const cal of data.calibrationEntries) {
    const ev = activeEventsById.get(cal.eventId)
    if (!ev) continue
    const list = calEntriesByDate.get(ev.eventDate) ?? []
    list.push({ ev, cal })
    calEntriesByDate.set(ev.eventDate, list)
  }

  const dailySlices: HoldingContributionDailySlice[] = []
  let prevPositions = computePositionsAtDate(twr.points[0].snapshotDate)
  let missingValuationDate: string | null = null

  const hasIncompleteActiveValuation = (posMap: Map<string, ComputedPosition>): boolean => {
    for (const pos of posMap.values()) {
      const activeExposure =
        pos.quantityScaled > 0 ||
        pos.pendingBuyAmountMinor > 0 ||
        pos.asset.trackingMode === 'calibration'
      if (!activeExposure) continue
      if (pos.marketValueBaseMinor === null || pos.missingPrice || pos.missingFx) {
        return true
      }
    }
    return false
  }

  if (hasIncompleteActiveValuation(prevPositions)) {
    missingValuationDate = twr.points[0].snapshotDate
  }

  for (let i = 1; i < twr.points.length; i += 1) {
    const prevPt = twr.points[i - 1]
    const currPt = twr.points[i]
    const currPositions = computePositionsAtDate(currPt.snapshotDate)
    if (!missingValuationDate && hasIncompleteActiveValuation(currPositions)) {
      missingValuationDate = currPt.snapshotDate
    }

    if (currPt.dailyReturn === null || currPt.breakReason !== null) {
      prevPositions = currPositions
      continue
    }

    const prevTotal =
      target.scope === 'investment' ? prevPt.totalAssetsBaseMinor : prevPt.netWorthBaseMinor
    const bodCf = currPt.bodExternalCashflowBaseMinor
    const denom = prevTotal + bodCf
    if (denom <= 0) {
      prevPositions = currPositions
      continue
    }

    const totalDayPnlBaseMinor = denom * currPt.dailyReturn

    // Collect net invested flows & dividends per asset and standalone fees in (prevDate, currDate]
    const netInvestedByAsset = new Map<string, number>()
    const dividendByAsset = new Map<string, number>()
    const touchedAssets = new Set<string>([...prevPositions.keys(), ...currPositions.keys()])
    let standaloneFeePnlBaseMinor = 0

    // Gather all dates strictly in (prevPt.snapshotDate, currPt.snapshotDate]
    for (const [evDate, items] of posEntriesByDate.entries()) {
      if (evDate <= prevPt.snapshotDate || evDate > currPt.snapshotDate) continue
      for (const { ev, pe } of items) {
        const asset = assetsById.get(pe.assetId)
        if (!asset) continue
        const peInclude = isNonInvestmentAssetClass(asset.assetClass)
          ? false
          : pe.includeInInvestmentSnapshot
        if (!isInScope(peInclude, pe.groupIdSnapshot, target)) continue

        if (ev.eventType === 'FEE') {
          const rawFee = pe.feeMinor + pe.taxMinor + pe.grossAmountMinor
          const feeBase =
            pe.currency === baseCurrency
              ? rawFee
              : convertMinorCurrency(rawFee, pe.currency, baseCurrency, pe.txFxRateMicros)
          standaloneFeePnlBaseMinor -= Math.abs(feeBase)
          continue
        }

        touchedAssets.add(pe.assetId)

        if (
          ev.eventType === 'BUY' ||
          ev.eventType === 'OPENING_POSITION' ||
          ev.eventType === 'LEGACY_MATCHED' ||
          ev.eventType === 'TRANSFER_EXTERNAL' ||
          ev.eventType === 'DRIP'
        ) {
          netInvestedByAsset.set(
            pe.assetId,
            (netInvestedByAsset.get(pe.assetId) ?? 0) + Math.abs(pe.baseAmountMinor)
          )
        } else if (ev.eventType === 'SELL') {
          netInvestedByAsset.set(
            pe.assetId,
            (netInvestedByAsset.get(pe.assetId) ?? 0) - Math.abs(pe.baseAmountMinor)
          )
        } else if (ev.eventType === 'DIVIDEND') {
          dividendByAsset.set(
            pe.assetId,
            (dividendByAsset.get(pe.assetId) ?? 0) + Math.abs(pe.baseAmountMinor)
          )
        } else if (ev.eventType === 'TRANSFER_INTERNAL') {
          const signedFlow =
            pe.quantityDeltaScaled >= 0
              ? Math.abs(pe.baseAmountMinor)
              : -Math.abs(pe.baseAmountMinor)
          netInvestedByAsset.set(
            pe.assetId,
            (netInvestedByAsset.get(pe.assetId) ?? 0) + signedFlow
          )
        } else if (ev.eventType === 'FUND_SUBSCRIBE_PENDING') {
          netInvestedByAsset.set(
            pe.assetId,
            (netInvestedByAsset.get(pe.assetId) ?? 0) + Math.abs(pe.baseAmountMinor)
          )
        }
      }
    }

    // Standalone account-level FEE events (no position_entries)
    for (const [evDate, items] of cashEntriesByDate.entries()) {
      if (evDate <= prevPt.snapshotDate || evDate > currPt.snapshotDate) continue
      for (const { ev, ce } of items) {
        if (ev.eventType !== 'FEE') continue
        if (!isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, target)) continue
        const hasPosLeg = (posEntriesByDate.get(evDate) ?? []).some((x) => x.ev.id === ev.id)
        if (!hasPosLeg) {
          standaloneFeePnlBaseMinor -= Math.abs(ce.baseAmountMinor)
        }
      }
    }

    // Track B calibration CONTRIBUTION / REDEMPTION flows in (prevDate, currDate]
    for (const [evDate, items] of calEntriesByDate.entries()) {
      if (evDate <= prevPt.snapshotDate || evDate > currPt.snapshotDate) continue
      for (const { cal } of items) {
        if (cal.entryKind !== 'CONTRIBUTION' && cal.entryKind !== 'REDEMPTION') continue
        const asset = assetsById.get(cal.assetId)
        if (!asset) continue
        const acct = accountsById.get(asset.accountId)
        const grpId = acct
          ? effectiveAssetGroupId(asset, acct)
          : (asset.groupId ?? ALL_GROUP_SCOPE_KEY)
        const inc = effectiveAssetIncludeInInvestment(asset)
        if (!isInScope(inc, grpId, target)) continue
        touchedAssets.add(cal.assetId)
        // Find prior calibration principal to determine net principal delta
        let prevPrincipal = 0
        for (const prevCal of data.calibrationEntries) {
          if (prevCal.assetId !== cal.assetId) continue
          if (reversedEventIds.has(prevCal.eventId) || reversalEventIds.has(prevCal.eventId))
            continue
          if (
            compareChronological(
              prevCal.observedDate,
              prevCal.seqInDay,
              prevCal.id,
              cal.observedDate,
              cal.seqInDay,
              cal.id
            ) < 0
          ) {
            prevPrincipal = prevCal.principalCostMinor
          }
        }
        const deltaMinor = cal.principalCostMinor - prevPrincipal
        // Prefer frozen baseAmountMinor captured on the calibration's position/cash ledger leg so missing
        // historical FX never drops principal flow (which would falsely convert principal into return!).
        const frozenPosLeg = data.positionEntries.find(
          (pe) => pe.eventId === cal.eventId && pe.assetId === cal.assetId
        )
        const frozenCashLeg = data.cashEntries.find((ce) => ce.eventId === cal.eventId)
        let deltaBase: number | null = null
        if (frozenPosLeg && frozenPosLeg.baseAmountMinor !== 0) {
          deltaBase = frozenPosLeg.baseAmountMinor
        } else if (frozenCashLeg && frozenCashLeg.baseAmountMinor !== 0) {
          deltaBase = -frozenCashLeg.baseAmountMinor
        } else if (deltaMinor !== 0) {
          // Prefer frozen snapshot audit FX for evDate so later FX history edits never drift from
          // frozen snapshot valuation, then fall back to point-in-time historical FX (never live spot FX).
          let fxMicros: number | null = null
          if (asset.currency === baseCurrency) {
            fxMicros = FX_SCALE
          } else {
            const evSnap =
              latestSnapByDate.get(evDate) ??
              (evDate === currPt.snapshotDate
                ? latestSnapByDate.get(currPt.snapshotDate)
                : undefined)
            const evAudit = parseSnapshotValuationAudit(evSnap?.valuationAuditJson ?? null)
            if (evAudit?.fxRatesMicros) {
              const auditFx = loadHistoricalFxForDate(
                deps.engine,
                todayIso,
                evDate,
                evAudit.fxRatesMicros
              )
              fxMicros = resolveFxRateMicros(asset.currency, baseCurrency, auditFx.fxRateMap)
            }
            if (fxMicros === null) {
              fxMicros =
                deps.resolveTxFxForDate(
                  asset.currency,
                  baseCurrency,
                  evDate,
                  evDate === todayIso ? data.fxRates : []
                ) ??
                (frozenPosLeg && frozenPosLeg.txFxRateMicros > 0
                  ? frozenPosLeg.txFxRateMicros
                  : null) ??
                (frozenCashLeg && frozenCashLeg.txFxRateMicros > 0
                  ? frozenCashLeg.txFxRateMicros
                  : null)
            }
          }
          if (fxMicros !== null && fxMicros > 0) {
            deltaBase = convertMinorCurrency(deltaMinor, asset.currency, baseCurrency, fxMicros)
          } else if (!missingValuationDate) {
            missingValuationDate = evDate
          }
        }
        if (deltaBase !== null && deltaBase !== 0) {
          netInvestedByAsset.set(
            cal.assetId,
            (netInvestedByAsset.get(cal.assetId) ?? 0) + deltaBase
          )
        }
      }
    }

    const components: HoldingContributionSliceComponent[] = []
    let sumAssetPnl = 0

    for (const assetId of touchedAssets) {
      const asset = assetsById.get(assetId)
      if (!asset) continue
      const prevPos = prevPositions.get(assetId)
      const currPos = currPositions.get(assetId)
      const prevVal = prevPos?.marketValueBaseMinor ?? 0
      const currVal = currPos?.marketValueBaseMinor ?? 0
      const netInv = netInvestedByAsset.get(assetId) ?? 0
      const div = dividendByAsset.get(assetId) ?? 0

      const assetPnl = currVal - prevVal - netInv + div
      if (Math.abs(assetPnl) < 1e-6) continue

      sumAssetPnl += assetPnl
      components.push({
        key: `asset:${assetId}`,
        label: asset.name || asset.symbol,
        kind: 'asset',
        assetId: asset.id,
        instrumentId: asset.instrumentId ?? null,
        symbol: asset.symbol,
        isClosed: isAssetClosedAtEnd(assetId),
        pnlBaseMinor: assetPnl
      })
    }

    if (Math.abs(standaloneFeePnlBaseMinor) >= 1e-6) {
      components.push({
        key: 'standalone_fee',
        label: tShared(locale, 'backend:contributionFees'),
        kind: 'standalone_fee',
        assetId: null,
        instrumentId: null,
        symbol: null,
        isClosed: false,
        pnlBaseMinor: standaloneFeePnlBaseMinor
      })
    }

    const cashFxPnl = totalDayPnlBaseMinor - sumAssetPnl - standaloneFeePnlBaseMinor
    if (Math.abs(cashFxPnl) >= 1e-6) {
      components.push({
        key: 'cash_fx',
        label: tShared(locale, 'backend:contributionCash'),
        kind: 'cash_fx',
        assetId: null,
        instrumentId: null,
        symbol: null,
        isClosed: false,
        pnlBaseMinor: cashFxPnl
      })
    }

    dailySlices.push({
      date: currPt.snapshotDate,
      prevTotalBaseMinor: prevTotal,
      bodExternalFlowBaseMinor: bodCf,
      periodReturnRatio: currPt.dailyReturn,
      components
    })

    prevPositions = currPositions
  }

  if (missingValuationDate) {
    return {
      startDate: twr.points[0].snapshotDate,
      endDate,
      totalTwrBps: null,
      sumContributionBps: 0,
      reconciliationDeltaBps: 0,
      items: [],
      status: 'insufficient_data',
      statusReason: tShared(locale, 'backend:contributionInvalid', { date: missingValuationDate })
    }
  }

  return computeHoldingContributions(dailySlices)
}

export function getSankeyAndXrayHelper(
  deps: Pick<
    PortfolioAnalyticsDeps,
    'engine' | 'getSettings' | 'getTodayIso' | 'loadAllLedgerData'
  >,
  input?: GetSankeyAndXrayInput & { groupId?: string | null }
): SankeyAndXrayResult {
  const target = resolveAnalyticsScope(input)
  const settings = deps.getSettings()
  const baseCurrency = settings.baseCurrency
  const asOfDate = input?.asOfDate ?? deps.getTodayIso()
  const data = deps.loadAllLedgerData()

  const allPositions = computeAssetPositions(
    data.assets,
    data.events,
    data.positionEntries,
    data.calibrationEntries,
    data.quotes,
    data.fxRateMap,
    baseCurrency,
    { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate }
  )
  const allCashBalances = computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    asOfDate
  )

  const scopedPositions = allPositions.filter((pos) => {
    const posInclude = isNonInvestmentAssetClass(pos.asset.assetClass)
      ? false
      : pos.includeInInvestment
    return isInScope(posInclude, pos.effectiveGroupId, target)
  })

  const scopedCashBalances = allCashBalances.filter((cb) =>
    isInScope(cb.includeInInvestment, cb.groupId, target)
  )

  // Liabilities strictly isolated from asset flow conservation
  let totalLiabilitiesBaseMinor = 0
  if (target.scope === 'net_worth') {
    for (const pos of scopedPositions) {
      if (pos.asset.assetClass === 'liability' && pos.marketValueBaseMinor !== null) {
        totalLiabilitiesBaseMinor += Math.abs(pos.marketValueBaseMinor)
      }
    }
    if (target.groupScopeKey === ALL_GROUP_SCOPE_KEY) {
      const cardDebt = computeTotalCreditCardDebtBaseMinor(
        deps.engine,
        baseCurrency,
        data.fxRateMap,
        asOfDate
      )
      totalLiabilitiesBaseMinor += cardDebt.debtBaseMinor
    }
  }

  const sankey = computeAccountToClassSankey(
    scopedPositions,
    scopedCashBalances,
    data.accounts,
    totalLiabilitiesBaseMinor,
    asOfDate,
    { baseCurrency, fxRates: data.fxRateMap }
  )

  // Compute available liquid cash (in net_worth/ALL, deduct mandatory obligation reserves within window)
  let availableLiquidCashBaseMinor: number | undefined
  if (target.scope === 'net_worth' && target.groupScopeKey === ALL_GROUP_SCOPE_KEY) {
    const cards = deps.engine.all<CardRow>('SELECT * FROM credit_cards').map((r): CreditCardRecord => ({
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
    const statements = deps.engine.all<StatementRow>('SELECT * FROM credit_card_statements').map(
      (r): CardStatementRecord => ({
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
    )
    const payments = deps.engine.all<PaymentRow>('SELECT * FROM repayment_payments').map(
      (r): RepaymentPaymentRecord => ({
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
      })
    )
    const allocations = deps.engine.all<AllocationRow>('SELECT * FROM payment_allocations').map(
      (r): PaymentAllocationRecord => ({
        paymentId: r.payment_id,
        statementId: r.statement_id,
        allocatedMinor: r.allocated_minor
      })
    )
    const recurring = deps.engine.all<RecurringRow>('SELECT * FROM recurring_obligations').map(
      (r): RecurringObligationRecord => ({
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
      })
    )
    const instances = deps.engine.all<InstanceRow>('SELECT * FROM obligation_instances').map(
      (r): ObligationInstanceRecord => ({
        id: r.id,
        obligationId: r.obligation_id,
        cycleKey: r.cycle_key,
        dueDate: r.due_date,
        expectedAmountMinor: r.expected_amount_minor,
        currency: r.currency,
        linkedCashAccountIdSnapshot: r.linked_cash_account_id_snapshot,
        status: r.status
      })
    )
    const cashMetrics = computeCashMetricsAndShortfalls({
      cashBalances: allCashBalances,
      cards,
      statements,
      payments,
      allocations,
      recurringObligations: recurring,
      obligationInstances: instances,
      asOfDate,
      windowDays: settings.obligationReserveWindowDays,
      fxRates: data.fxRecordMap,
      baseCurrency
    })
    availableLiquidCashBaseMinor = Math.max(0, cashMetrics.familyRealInvestableBaseMinor)
  }

  // Build in-scope LedgerEventWithEntries for zero-double-count fee drag extraction
  const assetsById = new Map(data.assets.map((a) => [a.id, a]))
  const posByEvent = new Map<string, PositionEntryRecord[]>()
  for (const pe of data.positionEntries) {
    const asset = assetsById.get(pe.assetId)
    const peInclude =
      asset && isNonInvestmentAssetClass(asset.assetClass)
        ? false
        : pe.includeInInvestmentSnapshot
    if (!isInScope(peInclude, pe.groupIdSnapshot, target)) continue
    const list = posByEvent.get(pe.eventId) ?? []
    list.push(pe)
    posByEvent.set(pe.eventId, list)
  }
  const cashByEvent = new Map<string, CashEntryRecord[]>()
  for (const ce of data.cashEntries) {
    if (!isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, target)) continue
    const list = cashByEvent.get(ce.eventId) ?? []
    list.push(ce)
    cashByEvent.set(ce.eventId, list)
  }
  const ledgerEvents: LedgerEventWithEntries[] = data.events.map((ev) => ({
    event: ev,
    positionEntries: posByEvent.get(ev.id) ?? [],
    cashEntries: cashByEvent.get(ev.id) ?? [],
    cashCheckpoints: [],
    calibrationEntries: [],
    journal: null
  }))

  const navBaseMinor = Math.max(0, sankey.totalAssetsBaseMinor - sankey.totalLiabilitiesBaseMinor)
  const { xrayChecks, feeDrag } = computeStaticXrayAndFeeDrag({
    positions: scopedPositions,
    cashBalances: scopedCashBalances,
    accounts: data.accounts,
    asOfDate,
    baseCurrency,
    fxRates: data.fxRateMap,
    monthlyExpenseBaseMinor: input?.monthlyExpenseBaseMinor,
    availableLiquidCashBaseMinor,
    navBaseMinor,
    ledgerEvents
  })

  return { sankey, xrayChecks, feeDrag }
}

export function getAssetReviewDrawerHelper(
  deps: Pick<PortfolioAnalyticsDeps, 'engine' | 'getAssetById'>,
  input: GetAssetReviewInput
): AssetReviewDrawerData {
  const asset = deps.getAssetById(input.assetId)
  if (!asset) {
    throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
  }

  const instrumentId = asset.instrumentId ?? null
  const wantSplitAdjusted = input.splitAdjusted !== false

  // 1. Load ALL active (non-reversed) SPLIT events for this asset so split adjustment is exact
  const activeSplits = deps.engine.all<{ event_date: string; split_ratio_micros: number }>(
    `SELECT le.event_date, pe.split_ratio_micros
     FROM position_entries pe
     JOIN ledger_events le ON le.id = pe.event_id
     WHERE pe.asset_id = ?
       AND le.event_type = 'SPLIT'
       AND pe.pending_status = 'settled'
       AND pe.split_ratio_micros IS NOT NULL
       AND pe.split_ratio_micros > 0
       AND le.id NOT IN (
         SELECT reverses_event_id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
       )
     ORDER BY le.event_date ASC, le.seq_in_day ASC`,
    asset.id
  )

  const splitAdjusted = wantSplitAdjusted && activeSplits.length > 0

  const futureSplitMultiplier = (date: string): number => {
    if (!splitAdjusted) return 1
    let mult = 1
    for (const sp of activeSplits) {
      if (sp.event_date > date) {
        mult *= sp.split_ratio_micros / FX_SCALE
      }
    }
    return mult
  }

  // 2. Load ordered NON-MANUAL price_observations for instrumentId grouped by effective market date
  //    (Asia/Shanghai for spot quotes, explicit trade_date for official_nav/close), excluding cross-account
  //    manual observations (P1-01) and future-available points beyond toDate (P1-02).
  const priceByDate = new Map<string, AssetReviewPricePoint>()
  if (instrumentId) {
    const clauses = [
      'instrument_id = ?',
      'is_manual = 0',
      "price_type != 'manual'",
      'price_scaled > 0'
    ]
    const params: Array<string | number> = [instrumentId]
    if (input.fromDate) {
      const prevMs = Date.parse(`${input.fromDate}T00:00:00Z`) - 86_400_000
      const queryFrom = Number.isFinite(prevMs)
        ? new Date(prevMs).toISOString().slice(0, 10)
        : input.fromDate
      clauses.push('trade_date >= ?')
      params.push(queryFrom)
    }
    if (input.toDate) {
      clauses.push('trade_date <= ?')
      params.push(input.toDate)
    }
    const rows = deps.engine.all<PriceObservationRow>(
      `SELECT * FROM price_observations
       WHERE ${clauses.join(' AND ')}
       ORDER BY trade_date ASC, first_available_at ASC`,
      ...params
    )
    const grouped = new Map<string, PriceObservationRow[]>()
    for (const r of rows) {
      const effectiveDate =
        r.price_type === 'official_nav' || r.price_type === 'close'
          ? r.trade_date
          : toMarketCalendarDate(r.observed_at)
      const availDate = toMarketCalendarDate(r.first_available_at)
      if (input.fromDate && effectiveDate < input.fromDate) continue
      if (input.toDate && (effectiveDate > input.toDate || availDate > input.toDate)) continue
      const list = grouped.get(effectiveDate) ?? []
      list.push(r)
      grouped.set(effectiveDate, list)
    }
    for (const [effectiveDate, dayRows] of grouped.entries()) {
      const best = pickBestObservationForDate(dayRows)
      if (!best || best.price_scaled <= 0) continue
      const mult = futureSplitMultiplier(effectiveDate)
      priceByDate.set(effectiveDate, {
        date: effectiveDate,
        priceScaled: Math.max(1, Math.round(best.price_scaled / mult)),
        source: best.source,
        isManual: false
      })
    }
  }

  // Fallback to THIS asset's own quotes_cache official price using Asia/Shanghai effective date & fetched_at (P1-02)
  const quoteRow = deps.engine.get<QuoteRow>(
    'SELECT * FROM quotes_cache WHERE asset_id = ?',
    asset.id
  )
  if (quoteRow && quoteRow.official_price_scaled > 0 && quoteRow.source !== 'manual') {
    const officialDate = quoteRow.nav_date ?? toMarketCalendarDate(quoteRow.quote_at)
    const officialAvailDate = quoteRow.fetched_at
      ? toMarketCalendarDate(quoteRow.fetched_at)
      : officialDate
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(officialDate) &&
      (!input.fromDate || officialDate >= input.fromDate) &&
      (!input.toDate || (officialDate <= input.toDate && officialAvailDate <= input.toDate)) &&
      !priceByDate.has(officialDate)
    ) {
      const mult = futureSplitMultiplier(officialDate)
      priceByDate.set(officialDate, {
        date: officialDate,
        priceScaled: Math.max(1, Math.round(quoteRow.official_price_scaled / mult)),
        source: quoteRow.source,
        isManual: false
      })
    }
  }

  // Overlay THIS specific asset.id's own manual override / manual quote history at its own effective date (P1-01 & P1-02)
  const manualHistory = loadAssetManualPriceHistory(deps.engine)[asset.id] ?? []
  const latestManualByDate = new Map<
    string,
    { at: string; priceScaled: number | null; kind: 'override' | 'manual_quote' }
  >()
  for (const entry of manualHistory) {
    const atDate = toMarketCalendarDate(entry.at)
    if (input.toDate && (entry.effectiveDate > input.toDate || atDate > input.toDate)) continue
    if (input.fromDate && entry.effectiveDate < input.fromDate) continue
    const prev = latestManualByDate.get(entry.effectiveDate)
    if (!prev || entry.at >= prev.at) {
      latestManualByDate.set(entry.effectiveDate, {
        at: entry.at,
        priceScaled: entry.priceScaled,
        kind: entry.kind
      })
    }
  }
  for (const [manualDate, entry] of latestManualByDate.entries()) {
    if (entry.priceScaled !== null && entry.priceScaled > 0) {
      const mult = futureSplitMultiplier(manualDate)
      priceByDate.set(manualDate, {
        date: manualDate,
        priceScaled: Math.max(1, Math.round(entry.priceScaled / mult)),
        source: entry.kind === 'override' ? 'manual_override' : 'manual',
        isManual: true
      })
    }
  }
  if (
    quoteRow &&
    quoteRow.manual_override_price_scaled !== null &&
    quoteRow.manual_override_price_scaled > 0 &&
    quoteRow.manual_override_at !== null
  ) {
    const manualDate = toMarketCalendarDate(quoteRow.manual_override_at)
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(manualDate) &&
      (!input.fromDate || manualDate >= input.fromDate) &&
      (!input.toDate || manualDate <= input.toDate) &&
      !latestManualByDate.has(manualDate)
    ) {
      const mult = futureSplitMultiplier(manualDate)
      priceByDate.set(manualDate, {
        date: manualDate,
        priceScaled: Math.max(1, Math.round(quoteRow.manual_override_price_scaled / mult)),
        source: 'manual_override',
        isManual: true
      })
    }
  } else if (
    quoteRow &&
    quoteRow.source === 'manual' &&
    quoteRow.official_price_scaled > 0
  ) {
    const manualDate = quoteRow.nav_date ?? toMarketCalendarDate(quoteRow.quote_at)
    const manualAvailDate = quoteRow.fetched_at
      ? toMarketCalendarDate(quoteRow.fetched_at)
      : manualDate
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(manualDate) &&
      (!input.fromDate || manualDate >= input.fromDate) &&
      (!input.toDate || (manualDate <= input.toDate && manualAvailDate <= input.toDate)) &&
      !latestManualByDate.has(manualDate) &&
      !priceByDate.has(manualDate)
    ) {
      const mult = futureSplitMultiplier(manualDate)
      priceByDate.set(manualDate, {
        date: manualDate,
        priceScaled: Math.max(1, Math.round(quoteRow.official_price_scaled / mult)),
        source: 'manual',
        isManual: true
      })
    }
  }

  const priceSeries = Array.from(priceByDate.values()).sort((a, b) => a.date.localeCompare(b.date))

  // 3. Load non-reversed BUY / SELL / DIVIDEND / DRIP / SPLIT events joined with trade_journals
  const markerClauses = [
    'pe.asset_id = ?',
    "pe.pending_status != 'cancelled'",
    "le.event_type IN ('BUY', 'SELL', 'DIVIDEND', 'DRIP', 'SPLIT')",
    `le.id NOT IN (
      SELECT reverses_event_id FROM ledger_events
      WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
    )`
  ]
  const markerParams: Array<string | number> = [asset.id]
  if (input.fromDate) {
    markerClauses.push('le.event_date >= ?')
    markerParams.push(input.fromDate)
  }
  if (input.toDate) {
    markerClauses.push('le.event_date <= ?')
    markerParams.push(input.toDate)
  }

  interface ReviewTradeRow {
    event_id: string
    event_date: string
    event_type: LedgerEventRecord['eventType']
    quantity_delta_scaled: number
    unit_price_scaled: number
    gross_amount_minor: number
    currency: CurrencyCode
    thesis: string | null
    strategy_tag: string | null
    emotion_tag: string | null
    target_price_scaled: number | null
    stop_loss_price_scaled: number | null
    review_notes: string | null
  }

  const tradeRows = deps.engine.all<ReviewTradeRow>(
    `SELECT le.id AS event_id,
            le.event_date,
            le.event_type,
            pe.quantity_delta_scaled,
            pe.unit_price_scaled,
            pe.gross_amount_minor,
            pe.currency,
            tj.thesis,
            tj.strategy_tag,
            tj.emotion_tag,
            tj.target_price_scaled,
            tj.stop_loss_price_scaled,
            tj.review_notes
     FROM position_entries pe
     JOIN ledger_events le ON le.id = pe.event_id
     LEFT JOIN trade_journals tj ON tj.event_id = le.id
     WHERE ${markerClauses.join(' AND ')}
     ORDER BY le.event_date ASC, le.seq_in_day ASC, le.id ASC`,
    ...markerParams
  )

  const tradeMarkers: AssetReviewTradeMarker[] = tradeRows.map((r) => {
    const mult = futureSplitMultiplier(r.event_date)
    const rawPrice = r.unit_price_scaled > 0 ? r.unit_price_scaled : null
    const adjustedPrice =
      rawPrice !== null ? Math.max(1, Math.round(rawPrice / mult)) : null
    const hasJournal =
      r.thesis !== null ||
      r.strategy_tag !== null ||
      r.emotion_tag !== null ||
      r.target_price_scaled !== null ||
      r.stop_loss_price_scaled !== null ||
      r.review_notes !== null

    return {
      eventId: r.event_id,
      eventDate: r.event_date,
      eventType: r.event_type,
      quantityScaled: r.quantity_delta_scaled,
      unitPriceScaled: adjustedPrice,
      amountMinor: r.gross_amount_minor,
      currency: r.currency,
      journal: hasJournal
        ? {
            thesis: r.thesis,
            strategyTag: r.strategy_tag,
            emotionTag: r.emotion_tag,
            targetPriceScaled: r.target_price_scaled,
            stopLossPriceScaled: r.stop_loss_price_scaled,
            reviewNotes: r.review_notes
          }
        : null
    }
  })

  // 4. Identify trade dates missing a matching priceSeries observation
  const missingSet = new Set<string>()
  for (const marker of tradeMarkers) {
    if (!priceByDate.has(marker.eventDate)) {
      missingSet.add(marker.eventDate)
    }
  }
  const missingPriceDates = Array.from(missingSet).sort((a, b) => a.localeCompare(b))

  return {
    assetId: asset.id,
    instrumentId,
    symbol: asset.symbol,
    name: asset.name,
    market: asset.market,
    currency: asset.currency,
    priceUnit: asset.priceUnit,
    priceSeries,
    tradeMarkers,
    splitAdjusted,
    missingPriceDates
  }
}
