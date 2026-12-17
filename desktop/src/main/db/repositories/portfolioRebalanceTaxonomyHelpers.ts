// Dual-mode rebalance targets/simulation and multi-dimensional taxonomy CRUD,
// breakdown, and single-dimension rebalance helpers extracted from `portfolioRepo.ts`
// for Gildstep v1.6.0 modularization.

import type {
  AppSettings,
  AssetRecord,
  AssetTaxonomyAssignmentRecord,
  CardStatementRecord,
  ComputedPosition,
  CreateTaxonomyDimensionInput,
  CreateTaxonomyNodeInput,
  CreditCardRecord,
  CurrencyCode,
  ObligationInstanceRecord,
  PaymentAllocationRecord,
  RebalancePlanResult,
  RebalanceTargetLevel,
  RebalanceTargetRecord,
  RecurringObligationRecord,
  RepaymentPaymentRecord,
  SetAssetTaxonomyAssignmentsInput,
  TaxonomyBreakdownResult,
  TaxonomyDimensionRecord,
  TaxonomyNodeRecord,
  TaxonomyOverviewResult,
  TaxonomyRebalanceInput,
  TaxonomyRebalanceResult,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../../../shared/types/domain'
import type {
  GetTaxonomyBreakdownInput,
  SaveRebalanceTargetInput,
  SimulateRebalanceInput
} from '../../../shared/types/ipc'
import { BPS_SCALE } from '../../../shared/engine/money'
import { computeAllCashAccountBalances } from '../../../shared/engine/ledger'
import { computeAssetPositions } from '../../../shared/engine/accounting'
import {
  computeCashMetricsAndShortfalls,
  computePortfolioDeployableCashBaseMinor
} from '../../../shared/engine/obligations'
import { computeRebalancePlan, validateTargetWeightsBps } from '../../../shared/engine/rebalance'
import {
  computeSingleDimensionRebalance,
  computeTaxonomyBreakdown,
  validateAllocationAssignments
} from '../../../shared/engine/taxonomy'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  mapAssetTaxonomyAssignmentRow,
  mapRebalanceTargetRow,
  mapTaxonomyDimensionRow,
  mapTaxonomyNodeRow,
  type AllocationRow,
  type AssetTaxonomyAssignmentRow,
  type CardRow,
  type InstanceRow,
  type LedgerDataSnapshot,
  type PaymentRow,
  type RebalanceTargetRow,
  type RecurringRow,
  type StatementRow,
  type TaxonomyDimensionRow,
  type TaxonomyNodeRow
} from './portfolioRowMappers'

export interface PortfolioRebalanceTaxonomyDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getBaseCurrency: () => CurrencyCode
  getSettings: () => AppSettings
  getTodayIso: () => string
  loadAllLedgerData: () => LedgerDataSnapshot
  getAssetById: (id: string) => AssetRecord | null
  listPositions: (options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }) => ComputedPosition[]
}

function loadObligationTablesForReserves(
  engine: SqliteEngine,
  asOfDate: string
): {
  cards: CreditCardRecord[]
  statements: CardStatementRecord[]
  payments: RepaymentPaymentRecord[]
  allocations: PaymentAllocationRecord[]
  recurringObligations: RecurringObligationRecord[]
  obligationInstances: ObligationInstanceRecord[]
} {
  const cards = engine.all<CardRow>('SELECT * FROM credit_cards').map((r): CreditCardRecord => ({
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
  const statements = engine
    .all<StatementRow>('SELECT * FROM credit_card_statements')
    .map((r): CardStatementRecord => ({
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
    }))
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
  const recurringObligations = engine
    .all<RecurringRow>('SELECT * FROM recurring_obligations')
    .map((r): RecurringObligationRecord => ({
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
  const obligationInstances = engine
    .all<InstanceRow>('SELECT * FROM obligation_instances')
    .map((r): ObligationInstanceRecord => ({
      id: r.id,
      obligationId: r.obligation_id,
      cycleKey: r.cycle_key,
      dueDate: r.due_date,
      expectedAmountMinor: r.expected_amount_minor,
      currency: r.currency,
      linkedCashAccountIdSnapshot: r.linked_cash_account_id_snapshot,
      status: r.status
    }))
  return {
    cards,
    statements,
    payments,
    allocations,
    recurringObligations,
    obligationInstances
  }
}

// ---------------------------------------------------------------------------
// 5. Dual-Mode Rebalance Targets & Simulation
// ---------------------------------------------------------------------------

export function getRebalanceTargetHelper(
  engine: SqliteEngine,
  groupScopeKey: string,
  targetLevel: RebalanceTargetLevel
): RebalanceTargetRecord | null {
  const row = engine.get<RebalanceTargetRow>(
    `SELECT * FROM rebalance_targets
     WHERE group_scope_key = ? AND target_level = ?`,
    groupScopeKey,
    targetLevel
  )
  return row ? mapRebalanceTargetRow(row) : null
}

export function listRebalanceTargetsHelper(engine: SqliteEngine): RebalanceTargetRecord[] {
  return engine
    .all<RebalanceTargetRow>('SELECT * FROM rebalance_targets ORDER BY group_scope_key ASC')
    .map(mapRebalanceTargetRow)
}

export function saveRebalanceTargetHelper(
  deps: Pick<PortfolioRebalanceTaxonomyDeps, 'engine' | 'writeGate' | 'nowProvider' | 'idGenerator'>,
  input: SaveRebalanceTargetInput
): RebalanceTargetRecord {
  try {
    validateTargetWeightsBps(input.targetWeightsBps)
  } catch (err) {
    throw new DbEngineError(
      'VALIDATION_ERROR',
      err instanceof Error ? err.message : 'Invalid target weights'
    )
  }

  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const nowIso = deps.nowProvider().toISOString()
    const weightsJson = JSON.stringify(input.targetWeightsBps)
    const existing = deps.engine.get<RebalanceTargetRow>(
      `SELECT * FROM rebalance_targets
       WHERE group_scope_key = ? AND target_level = ?`,
      input.groupScopeKey,
      input.targetLevel
    )

    if (existing) {
      deps.engine.run(
        `UPDATE rebalance_targets
         SET template_name = ?,
             target_weights_json = ?,
             drift_threshold_bps = ?,
             min_trade_minor = ?,
             updated_at = ?
         WHERE id = ?`,
        input.templateName ?? null,
        weightsJson,
        input.driftThresholdBps,
        input.minTradeMinor,
        nowIso,
        existing.id
      )
      return mapRebalanceTargetRow(
        deps.engine.get<RebalanceTargetRow>(
          'SELECT * FROM rebalance_targets WHERE id = ?',
          existing.id
        )!
      )
    }

    const id = deps.idGenerator()
    deps.engine.run(
      `INSERT INTO rebalance_targets (
        id, group_scope_key, target_level, template_name, target_weights_json,
        drift_threshold_bps, min_trade_minor, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.groupScopeKey,
      input.targetLevel,
      input.templateName ?? null,
      weightsJson,
      input.driftThresholdBps,
      input.minTradeMinor,
      nowIso
    )
    return mapRebalanceTargetRow(
      deps.engine.get<RebalanceTargetRow>('SELECT * FROM rebalance_targets WHERE id = ?', id)!
    )
  })
}

export function simulateRebalanceHelper(
  deps: Pick<
    PortfolioRebalanceTaxonomyDeps,
    'engine' | 'getSettings' | 'getTodayIso' | 'loadAllLedgerData'
  >,
  input: SimulateRebalanceInput
): RebalancePlanResult {
  const settings = deps.getSettings()
  const baseCurrency = settings.baseCurrency
  const asOfDate = deps.getTodayIso()
  const data = deps.loadAllLedgerData()

  const savedTarget = getRebalanceTargetHelper(deps.engine, input.groupScopeKey, input.mode)
  let targetWeightsBps: Record<string, number>
  if (input.targetWeightsBps) {
    targetWeightsBps = input.targetWeightsBps
  } else if (savedTarget) {
    targetWeightsBps = JSON.parse(savedTarget.targetWeightsJson) as Record<string, number>
  } else {
    throw new DbEngineError(
      'NOT_FOUND',
      `No saved rebalance target found for (${input.groupScopeKey}, ${input.mode})`
    )
  }

  const positions = computeAssetPositions(
    data.assets,
    data.events,
    data.positionEntries,
    data.calibrationEntries,
    data.quotes,
    data.fxRateMap,
    baseCurrency,
    { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate }
  ).filter(
    (p) =>
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (input.groupScopeKey === ALL_GROUP_SCOPE_KEY || p.effectiveGroupId === input.groupScopeKey)
  )

  const cashBalances = computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    asOfDate
  )

  // Compute exact reserved bills per (accountId, currency) so portfolio_cash NEVER raids bill reserves!
  const obligationTables = loadObligationTablesForReserves(deps.engine, asOfDate)
  const cashMetrics = computeCashMetricsAndShortfalls({
    cashBalances,
    ...obligationTables,
    asOfDate,
    windowDays: settings.obligationReserveWindowDays,
    fxRates: data.fxRecordMap,
    baseCurrency
  })

  const deployable = computePortfolioDeployableCashBaseMinor(
    cashBalances,
    cashMetrics.reservedByAccountCurrency,
    input.groupScopeKey,
    data.fxRecordMap,
    baseCurrency,
    data.accounts
  )

  // Hardening: Collect all non-zero in-scope holdings with missing price or FX
  const unvaluedAssetSymbols = positions
    .filter((p) => {
      const hasExposure =
        p.quantityScaled > 0 ||
        p.pendingBuyAmountMinor > 0 ||
        (p.asset.trackingMode === 'calibration' &&
          (p.costBasisMinor > 0 || (p.marketValueMinor ?? 0) > 0))
      return hasExposure && (p.missingPrice || p.missingFx || p.marketValueBaseMinor === null)
    })
    .map((p) => p.asset.symbol)

  return computeRebalancePlan({
    mode: input.mode,
    fundingSource: input.fundingSource,
    strategy: input.strategy,
    positions,
    catalogAssets: data.assets,
    portfolioCashTotalBaseMinor: deployable.totalPortfolioCashBaseMinor,
    portfolioCashAvailableBaseMinor: deployable.availablePortfolioCashBaseMinor,
    reservedBillsBaseMinor: deployable.reservedPortfolioBillsBaseMinor,
    portfolioBillShortfallBaseMinor: deployable.shortfallPortfolioBillsBaseMinor,
    requestedCashBaseMinor: input.deployableCashBaseMinor,
    unvaluedAssetSymbols,
    targetWeightsBps,
    driftThresholdBps: input.driftThresholdBps ?? savedTarget?.driftThresholdBps ?? 0,
    minTradeMinor: input.minTradeMinor ?? savedTarget?.minTradeMinor ?? 0,
    baseCurrency
  })
}

// ---------------------------------------------------------------------------
// Schema v5: Multi-Dimensional Taxonomy, Free Tags & Rebalance
// ---------------------------------------------------------------------------

export function listTaxonomyHelper(engine: SqliteEngine): TaxonomyOverviewResult {
  const dimensions = engine
    .all<TaxonomyDimensionRow>('SELECT * FROM taxonomy_dimensions ORDER BY sort_order ASC, id ASC')
    .map(mapTaxonomyDimensionRow)
  const nodes = engine
    .all<TaxonomyNodeRow>(
      'SELECT * FROM taxonomy_nodes ORDER BY dimension_id ASC, sort_order ASC, id ASC'
    )
    .map(mapTaxonomyNodeRow)
  const assignments = engine
    .all<AssetTaxonomyAssignmentRow>(
      'SELECT * FROM asset_taxonomy_assignments ORDER BY asset_id ASC, dimension_id ASC, node_id ASC'
    )
    .map(mapAssetTaxonomyAssignmentRow)
  return { dimensions, nodes, assignments }
}

export function createTaxonomyDimensionHelper(
  deps: Pick<PortfolioRebalanceTaxonomyDeps, 'engine' | 'writeGate' | 'nowProvider' | 'idGenerator'>,
  input: CreateTaxonomyDimensionInput
): TaxonomyDimensionRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const code = input.code.trim()
    const name = input.name.trim()
    if (!code || !name) {
      throw new DbEngineError('VALIDATION_ERROR', 'Taxonomy dimension code and name are required')
    }
    const dup = deps.engine.get<{ id: string }>(
      'SELECT id FROM taxonomy_dimensions WHERE code = ?',
      code
    )
    if (dup) {
      throw new DbEngineError('CONFLICT', `Taxonomy dimension code "${code}" already exists`)
    }
    const id = deps.idGenerator()
    const nowIso = deps.nowProvider().toISOString()
    const maxOrder = deps.engine.get<{ m: number }>(
      'SELECT COALESCE(MAX(sort_order), 0) AS m FROM taxonomy_dimensions'
    )
    const sortOrder = input.sortOrder ?? (maxOrder?.m ?? 0) + 1

    deps.engine.run(
      `INSERT INTO taxonomy_dimensions (
        id, code, name, kind, description, is_builtin, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      id,
      code,
      name,
      input.kind,
      input.description ?? null,
      sortOrder,
      nowIso,
      nowIso
    )

    return mapTaxonomyDimensionRow(
      deps.engine.get<TaxonomyDimensionRow>('SELECT * FROM taxonomy_dimensions WHERE id = ?', id)!
    )
  })
}

export function createTaxonomyNodeHelper(
  deps: Pick<PortfolioRebalanceTaxonomyDeps, 'engine' | 'writeGate' | 'idGenerator'>,
  input: CreateTaxonomyNodeInput
): TaxonomyNodeRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const dim = deps.engine.get<TaxonomyDimensionRow>(
      'SELECT * FROM taxonomy_dimensions WHERE id = ?',
      input.dimensionId
    )
    if (!dim) {
      throw new DbEngineError('NOT_FOUND', `Taxonomy dimension not found: ${input.dimensionId}`)
    }
    const code = input.code.trim()
    const name = input.name.trim()
    if (!code || !name) {
      throw new DbEngineError('VALIDATION_ERROR', 'Taxonomy node code and name are required')
    }
    if (input.parentId) {
      const parent = deps.engine.get<TaxonomyNodeRow>(
        'SELECT * FROM taxonomy_nodes WHERE id = ?',
        input.parentId
      )
      if (!parent || parent.dimension_id !== dim.id) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Parent node "${input.parentId}" does not exist in dimension "${dim.id}"`
        )
      }
    }
    const dup = deps.engine.get<{ id: string }>(
      'SELECT id FROM taxonomy_nodes WHERE dimension_id = ? AND code = ?',
      dim.id,
      code
    )
    if (dup) {
      throw new DbEngineError(
        'CONFLICT',
        `Taxonomy node code "${code}" already exists in dimension "${dim.id}"`
      )
    }

    const id = deps.idGenerator()
    const maxOrder = deps.engine.get<{ m: number }>(
      'SELECT COALESCE(MAX(sort_order), 0) AS m FROM taxonomy_nodes WHERE dimension_id = ?',
      dim.id
    )
    const sortOrder = input.sortOrder ?? (maxOrder?.m ?? 0) + 1

    deps.engine.run(
      `INSERT INTO taxonomy_nodes (
        id, dimension_id, parent_id, code, name, color, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      dim.id,
      input.parentId ?? null,
      code,
      name,
      input.color,
      sortOrder
    )

    return mapTaxonomyNodeRow(
      deps.engine.get<TaxonomyNodeRow>('SELECT * FROM taxonomy_nodes WHERE id = ?', id)!
    )
  })
}

export function setAssetTaxonomyAssignmentsHelper(
  deps: Pick<
    PortfolioRebalanceTaxonomyDeps,
    'engine' | 'writeGate' | 'nowProvider' | 'idGenerator' | 'getTodayIso' | 'getAssetById'
  >,
  input: SetAssetTaxonomyAssignmentsInput
): AssetTaxonomyAssignmentRecord[] {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const asset = deps.getAssetById(input.assetId)
    if (!asset) {
      throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
    }
    const dimRow = deps.engine.get<TaxonomyDimensionRow>(
      'SELECT * FROM taxonomy_dimensions WHERE id = ?',
      input.dimensionId
    )
    if (!dimRow) {
      throw new DbEngineError('NOT_FOUND', `Taxonomy dimension not found: ${input.dimensionId}`)
    }
    const dimension = mapTaxonomyDimensionRow(dimRow)
    const dimNodes = deps.engine
      .all<TaxonomyNodeRow>(
        'SELECT * FROM taxonomy_nodes WHERE dimension_id = ? ORDER BY sort_order ASC, id ASC',
        dimension.id
      )
      .map(mapTaxonomyNodeRow)

    const validation = validateAllocationAssignments(input.assignments, dimNodes, dimension.kind)
    if (!validation.ok) {
      throw new DbEngineError('VALIDATION_ERROR', validation.errors.join('; '))
    }

    const nowIso = deps.nowProvider().toISOString()
    const effectiveDate = input.effectiveDate ?? deps.getTodayIso()

    deps.engine.run(
      'DELETE FROM asset_taxonomy_assignments WHERE asset_id = ? AND dimension_id = ?',
      asset.id,
      dimension.id
    )

    const insertStmt = deps.engine.prepare(
      `INSERT INTO asset_taxonomy_assignments (
        id, asset_id, dimension_id, node_id, weight_bps, effective_date, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )

    for (const item of input.assignments) {
      const persistedWeight =
        dimension.kind === 'free_tag' && item.weightBps === 0 ? BPS_SCALE : item.weightBps
      insertStmt.run(
        deps.idGenerator(),
        asset.id,
        dimension.id,
        item.nodeId,
        persistedWeight,
        effectiveDate,
        nowIso
      )
    }

    return deps.engine
      .all<AssetTaxonomyAssignmentRow>(
        `SELECT * FROM asset_taxonomy_assignments
         WHERE asset_id = ? AND dimension_id = ?
         ORDER BY node_id ASC`,
        asset.id,
        dimension.id
      )
      .map(mapAssetTaxonomyAssignmentRow)
  })
}

export function getTaxonomyBreakdownHelper(
  deps: Pick<PortfolioRebalanceTaxonomyDeps, 'engine' | 'getTodayIso' | 'listPositions'>,
  input: GetTaxonomyBreakdownInput
): TaxonomyBreakdownResult {
  const dimRow = deps.engine.get<TaxonomyDimensionRow>(
    'SELECT * FROM taxonomy_dimensions WHERE id = ?',
    input.dimensionId
  )
  if (!dimRow) {
    throw new DbEngineError('NOT_FOUND', `Taxonomy dimension not found: ${input.dimensionId}`)
  }
  const dimension = mapTaxonomyDimensionRow(dimRow)
  const nodes = deps.engine
    .all<TaxonomyNodeRow>(
      'SELECT * FROM taxonomy_nodes WHERE dimension_id = ? ORDER BY sort_order ASC, id ASC',
      dimension.id
    )
    .map(mapTaxonomyNodeRow)
  const assignments = deps.engine
    .all<AssetTaxonomyAssignmentRow>(
      'SELECT * FROM asset_taxonomy_assignments WHERE dimension_id = ?',
      dimension.id
    )
    .map(mapAssetTaxonomyAssignmentRow)

  const asOfDate = input.asOfDate ?? deps.getTodayIso()
  const scope: ViewScope = input.scope ?? 'investment'
  const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const positions = deps.listPositions({ scope, groupScopeKey, asOfDate })

  return computeTaxonomyBreakdown({
    dimension,
    nodes,
    assignments,
    positions,
    asOfDate
  })
}

export function simulateTaxonomyRebalanceHelper(
  deps: Pick<
    PortfolioRebalanceTaxonomyDeps,
    'engine' | 'getSettings' | 'getBaseCurrency' | 'getTodayIso' | 'loadAllLedgerData'
  >,
  input: TaxonomyRebalanceInput
): TaxonomyRebalanceResult {
  const dimRow = deps.engine.get<TaxonomyDimensionRow>(
    'SELECT * FROM taxonomy_dimensions WHERE id = ?',
    input.dimensionId
  )
  if (!dimRow) {
    throw new DbEngineError('NOT_FOUND', `Taxonomy dimension not found: ${input.dimensionId}`)
  }
  const dimension = mapTaxonomyDimensionRow(dimRow)
  if (dimension.kind !== 'allocation') {
    throw new DbEngineError(
      'VALIDATION_ERROR',
      `Taxonomy rebalance only supports "allocation" dimensions, got "${dimension.kind}"`
    )
  }

  const nodes = deps.engine
    .all<TaxonomyNodeRow>(
      'SELECT * FROM taxonomy_nodes WHERE dimension_id = ? ORDER BY sort_order ASC, id ASC',
      dimension.id
    )
    .map(mapTaxonomyNodeRow)
  const assignments = deps.engine
    .all<AssetTaxonomyAssignmentRow>(
      'SELECT * FROM asset_taxonomy_assignments WHERE dimension_id = ?',
      dimension.id
    )
    .map(mapAssetTaxonomyAssignmentRow)

  const settings = deps.getSettings()
  const baseCurrency = deps.getBaseCurrency()
  const asOfDate = input.asOfDate ?? deps.getTodayIso()
  const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const data = deps.loadAllLedgerData()

  const positions = computeAssetPositions(
    data.assets,
    data.events,
    data.positionEntries,
    data.calibrationEntries,
    data.quotes,
    data.fxRateMap,
    baseCurrency,
    { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate }
  ).filter(
    (p) =>
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (groupScopeKey === ALL_GROUP_SCOPE_KEY || p.effectiveGroupId === groupScopeKey)
  )

  const cashBalances = computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    asOfDate
  )

  // Compute REAL bill-reserved deployable cash so taxonomy rebalance NEVER raids credit card / mandatory bills!
  const obligationTables = loadObligationTablesForReserves(deps.engine, asOfDate)
  const cashMetrics = computeCashMetricsAndShortfalls({
    cashBalances,
    ...obligationTables,
    asOfDate,
    windowDays: settings.obligationReserveWindowDays,
    fxRates: data.fxRecordMap,
    baseCurrency
  })

  const deployable = computePortfolioDeployableCashBaseMinor(
    cashBalances,
    cashMetrics.reservedByAccountCurrency,
    groupScopeKey,
    data.fxRecordMap,
    baseCurrency,
    data.accounts
  )

  try {
    return computeSingleDimensionRebalance({
      dimension,
      nodes,
      assignments,
      positions,
      catalogAssets: data.assets,
      targetWeightsBps: input.targetWeightsBps,
      fundingMode: input.fundingMode,
      deployableCashBaseMinor: Math.max(0, deployable.deployableCashBaseMinor),
      externalCashBaseMinor: input.externalCashBaseMinor,
      baseCurrency,
      asOfDate
    })
  } catch (err) {
    if (err instanceof DbEngineError) throw err
    throw new DbEngineError(
      'VALIDATION_ERROR',
      err instanceof Error ? err.message : 'Taxonomy rebalance validation failed',
      err
    )
  }
}
