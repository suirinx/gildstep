import crypto from 'node:crypto'
import type {
  AccountRecord,
  AppSettings,
  CardStatementRecord,
  CashCheckpointRecord,
  CashEntryRecord,
  CashMetricsSummary,
  CreditCardRecord,
  CurrencyCode,
  LedgerEventRecord,
  ObligationInstanceRecord,
  ObligationInstanceWithRemaining,
  PaymentAllocationRecord,
  RecurringObligationRecord,
  RepaymentPaymentRecord,
  StatementRemainingInfo
} from '../../../shared/types/domain'
import { DEFAULT_APP_SETTINGS, RECURRING_OBLIGATION_KINDS } from '../../../shared/types/domain'
import type {
  RecordRepaymentInput,
  UpdateObligationInstanceInput,
  UpsertRecurringObligationInput
} from '../../../shared/types/ipc'

interface UpsertCardInput {
  id?: string
  accountId: string
  cardName: string
  issuer: string
  last4: string
  creditLimitMinor: number
  currency: CurrencyCode
  calendarTz?: string
  statementDay: number
  dueDayType: CreditCardRecord['dueDayType']
  dueDayValue: number
  dueMonthOffset: CreditCardRecord['dueMonthOffset']
  defaultCashAccountId: string
  repayMode: CreditCardRecord['repayMode']
  remindDays: number[]
  remindTimeHhmm: string
  active?: boolean
  notes?: string | null
}

interface UpsertStatementInput {
  id?: string
  cardId: string
  cycleKey: string
  statementDate: string
  dueDate: string
  currency: CurrencyCode
  linkedCashAccountIdSnapshot: string
  priorBalanceCarriedMinor: number
  newChargesMinor: number
  adjustmentsMinor?: number
  unbilledAmountMinor?: number
}
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber,
  validateRepaymentConservation
} from '../../../shared/engine/money'
import {
  buildReversalPlan,
  computeAllCashAccountBalances,
  computeContentFingerprint
} from '../../../shared/engine/ledger'
import { resolveFxRateMicros as resolveFxMapMicros } from '../../../shared/engine/accounting'
import {
  buildFrozenObligationInstance,
  computeCardDebtAndAllocations,
  computeCashMetricsAndShortfalls,
  computeStatementTotalMinor,
  filterActiveDeduplicatedPayments,
  getTodayIsoInTimezone,
  parseIsoDate,
  planRepayment
} from '../../../shared/engine/obligations'
import { META_KEYS } from '../schema'
import { DbEngineError, type SqliteEngine } from '../engine'
import {
  runAtomicWrite,
  type RepositoryOptions,
  type RepositoryWriteGate
} from './settingsAlertsRepo'

// ---------------------------------------------------------------------------
// SQLite Row Types & Mappers
// ---------------------------------------------------------------------------

interface CardRow {
  id: string
  account_id: string
  card_name: string
  issuer: string
  last4: string
  credit_limit_minor: number
  currency: CurrencyCode
  calendar_tz: string
  statement_day: number
  due_day_type: CreditCardRecord['dueDayType']
  due_day_value: number
  due_month_offset: CreditCardRecord['dueMonthOffset']
  default_cash_account_id: string
  repay_mode: CreditCardRecord['repayMode']
  remind_days_json: string
  remind_time_hhmm: string
  active: number
  notes?: string | null
}

interface StatementRow {
  id: string
  card_id: string
  cycle_key: string
  statement_date: string
  due_date: string
  currency: CurrencyCode
  linked_cash_account_id_snapshot: string
  prior_balance_carried_minor: number
  new_charges_minor: number
  adjustments_minor: number
  statement_total_minor: number
  unbilled_amount_minor: number
  unbilled_observed_at?: string | null
  unbilled_includes_prepayment?: number
  status: CardStatementRecord['status']
}

interface RecurringRow {
  id: string
  name: string
  kind: RecurringObligationRecord['kind']
  target_asset_id: string | null
  linked_cash_account_id: string
  amount_minor: number
  currency: CurrencyCode
  day_of_month: number
  repay_mode: RecurringObligationRecord['repayMode']
  remind_days_json: string
  remind_time_hhmm: string
  active: number
}

interface InstanceRow {
  id: string
  obligation_id: string
  cycle_key: string
  due_date: string
  expected_amount_minor: number
  currency: CurrencyCode
  linked_cash_account_id_snapshot: string
  status: ObligationInstanceRecord['status']
}

interface PaymentRow {
  id: string
  target_kind: RepaymentPaymentRecord['targetKind']
  statement_id: string | null
  obligation_instance_id: string | null
  cycle_key: string
  ledger_event_id: string
  idempotency_key: string
  bill_currency: CurrencyCode
  bill_offset_minor: number
  cash_currency: CurrencyCode
  cash_deducted_minor: number
  fx_rate_micros: number
  paid_at: string
  status: RepaymentPaymentRecord['status']
  reverses_payment_id: string | null
}

interface AllocationRow {
  payment_id: string
  statement_id: string
  allocated_minor: number
}

interface AccountRow {
  id: string
  name: string
  institution: string
  account_type: AccountRecord['accountType']
  default_currency: CurrencyCode
  is_liquid_cash: number
  include_in_investment: number
  group_id: string
  notes: string | null
  archived: number
}

interface LedgerEventRow {
  id: string
  event_type: LedgerEventRecord['eventType']
  event_date: string
  seq_in_day: number
  reverses_event_id: string | null
  transfer_pair_id: string | null
  source: LedgerEventRecord['source']
  institution_code: string | null
  external_account_ref: string | null
  external_tx_id: string | null
  content_fingerprint: string
  note: string | null
  created_at: string
}

interface CashEntryRow {
  id: string
  event_id: string
  account_id: string
  group_id_snapshot: string
  include_in_investment_snapshot: number
  currency: CurrencyCode
  amount_delta_minor: number
  tx_fx_rate_micros: number
  base_amount_minor: number
  settlement_status: CashEntryRecord['settlementStatus']
  entry_role: CashEntryRecord['entryRole']
}

interface CashCheckpointRow {
  id: string
  event_id: string
  account_id: string
  currency: CurrencyCode
  observed_total_balance_minor: number
  frozen_balance_minor: number
  observed_date: string
  seq_in_day: number
  note: string | null
}

interface FxRow {
  pair: string
  rate_micros: number
  manual_override_micros: number | null
}

function mapCardRow(r: CardRow): CreditCardRecord {
  return {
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
  }
}

function mapStatementRow(r: StatementRow): CardStatementRecord {
  return {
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
  }
}

function mapRecurringRow(r: RecurringRow): RecurringObligationRecord {
  return {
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
  }
}

function mapInstanceRow(r: InstanceRow): ObligationInstanceRecord {
  return {
    id: r.id,
    obligationId: r.obligation_id,
    cycleKey: r.cycle_key,
    dueDate: r.due_date,
    expectedAmountMinor: r.expected_amount_minor,
    currency: r.currency,
    linkedCashAccountIdSnapshot: r.linked_cash_account_id_snapshot,
    status: r.status
  }
}

function mapPaymentRow(r: PaymentRow): RepaymentPaymentRecord {
  return {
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
  }
}

function mapAllocationRow(r: AllocationRow): PaymentAllocationRecord {
  return {
    paymentId: r.payment_id,
    statementId: r.statement_id,
    allocatedMinor: r.allocated_minor
  }
}

function mapAccountRow(r: AccountRow): AccountRecord {
  return {
    id: r.id,
    name: r.name,
    institution: r.institution,
    accountType: r.account_type,
    defaultCurrency: r.default_currency,
    isLiquidCash: Number(r.is_liquid_cash) === 1,
    includeInInvestment: Number(r.include_in_investment) === 1,
    groupId: r.group_id,
    notes: r.notes,
    archived: Number(r.archived) === 1
  }
}

function mapEventRow(r: LedgerEventRow): LedgerEventRecord {
  return {
    id: r.id,
    eventType: r.event_type,
    eventDate: r.event_date,
    seqInDay: r.seq_in_day,
    reversesEventId: r.reverses_event_id,
    transferPairId: r.transfer_pair_id,
    source: r.source,
    institutionCode: r.institution_code,
    externalAccountRef: r.external_account_ref,
    externalTxId: r.external_tx_id,
    contentFingerprint: r.content_fingerprint,
    note: r.note,
    createdAt: r.created_at
  }
}

function mapCashEntryRow(r: CashEntryRow): CashEntryRecord {
  return {
    id: r.id,
    eventId: r.event_id,
    accountId: r.account_id,
    groupIdSnapshot: r.group_id_snapshot,
    includeInInvestmentSnapshot: Number(r.include_in_investment_snapshot) === 1,
    currency: r.currency,
    amountDeltaMinor: r.amount_delta_minor,
    txFxRateMicros: r.tx_fx_rate_micros,
    baseAmountMinor: r.base_amount_minor,
    settlementStatus: r.settlement_status,
    entryRole: r.entry_role
  }
}

function mapCashCheckpointRow(r: CashCheckpointRow): CashCheckpointRecord {
  return {
    id: r.id,
    eventId: r.event_id,
    accountId: r.account_id,
    currency: r.currency,
    observedTotalBalanceMinor: r.observed_total_balance_minor,
    frozenBalanceMinor: r.frozen_balance_minor,
    observedDate: r.observed_date,
    seqInDay: r.seq_in_day,
    note: r.note
  }
}

/**
 * SQLite repository for the 3-layer credit card engine (cards / statements / repayments + FIFO allocations),
 * recurring obligations (`dca | fixed_maturity | other_mandatory`), frozen monthly obligation instances,
 * and 3-metric cash shortfall calculations.
 */
export class ObligationsRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string

  constructor(engine: SqliteEngine, options: RepositoryOptions = {}) {
    this.engine = engine
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
  }

  private getTodayIso(timeZone = 'Asia/Shanghai'): string {
    return getTodayIsoInTimezone(this.nowProvider(), timeZone)
  }

  private getBaseCurrency(): CurrencyCode {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.BASE_CURRENCY
    )
    if (!row) return DEFAULT_APP_SETTINGS.baseCurrency
    try {
      const parsed: unknown = JSON.parse(row.value_json)
      return typeof parsed === 'string' ? (parsed as CurrencyCode) : DEFAULT_APP_SETTINGS.baseCurrency
    } catch {
      return DEFAULT_APP_SETTINGS.baseCurrency
    }
  }

  private getReserveWindowDays(): number {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.SETTINGS
    )
    if (!row) return DEFAULT_APP_SETTINGS.obligationReserveWindowDays
    try {
      const parsed = JSON.parse(row.value_json) as Partial<AppSettings>
      if (
        typeof parsed.obligationReserveWindowDays === 'number' &&
        parsed.obligationReserveWindowDays >= 1
      ) {
        return parsed.obligationReserveWindowDays
      }
    } catch {
      // fallback to default
    }
    return DEFAULT_APP_SETTINGS.obligationReserveWindowDays
  }

  private toMarketCalendarDate(isoTimestamp: string): string {
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoTimestamp)) return isoTimestamp
    const ms = Date.parse(isoTimestamp)
    if (!Number.isFinite(ms)) return isoTimestamp.slice(0, 10)
    return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai')
  }

  private getFxRecordMap(asOfDate?: string): Record<string, number> {
    const todayIso = this.getTodayIso()
    if (asOfDate && asOfDate < todayIso) {
      const map: Record<string, number> = {}
      const histRows = this.engine.all<{
        pair: string
        rate_micros: number
        first_available_at: string | null
      }>(
        `SELECT pair, rate_micros, first_available_at
         FROM fx_history
         WHERE rate_date <= ?
         ORDER BY rate_date DESC, first_available_at DESC`,
        asOfDate
      )
      for (const r of histRows) {
        if (map[r.pair] !== undefined) continue
        if (r.first_available_at && this.toMarketCalendarDate(r.first_available_at) > asOfDate) {
          continue
        }
        if (r.rate_micros > 0) {
          map[r.pair] = r.rate_micros
        }
      }
      // Fallback to fx_rates ONLY for rows visible on or before asOfDate in Asia/Shanghai (never future spot FX!)
      const cacheRows = this.engine.all<{
        pair: string
        rate_micros: number
        quote_at: string
        fetched_at: string | null
      }>('SELECT pair, rate_micros, quote_at, fetched_at FROM fx_rates')
      for (const r of cacheRows) {
        const quoteDate = this.toMarketCalendarDate(r.quote_at)
        const fetchedDate = r.fetched_at ? this.toMarketCalendarDate(r.fetched_at) : quoteDate
        if (map[r.pair] === undefined && r.rate_micros > 0 && quoteDate <= asOfDate && fetchedDate <= asOfDate) {
          map[r.pair] = r.rate_micros
        }
      }
      return map
    }

    const rows = this.engine.all<FxRow>(
      'SELECT pair, rate_micros, manual_override_micros FROM fx_rates'
    )
    const map: Record<string, number> = {}
    for (const r of rows) {
      map[r.pair] = r.manual_override_micros ?? r.rate_micros
    }
    return map
  }

  private bumpDbLedgerGeneration(): number {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.LEDGER_GENERATION
    )
    let current = 1
    if (row) {
      try {
        const parsed: unknown = JSON.parse(row.value_json)
        if (typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 1) {
          current = parsed
        }
      } catch {
        current = 1
      }
    }
    const next = current + 1
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      META_KEYS.LEDGER_GENERATION,
      JSON.stringify(next),
      nowIso
    )
    return next
  }

  private nextSeqInDay(eventDate: string): number {
    const row = this.engine.get<{ next_seq: number }>(
      'SELECT COALESCE(MAX(seq_in_day), 0) + 1 AS next_seq FROM ledger_events WHERE event_date = ?',
      eventDate
    )
    return row?.next_seq ?? 1
  }

  private markSnapshotsDirtyFrom(fromDate: string): void {
    this.engine.run(
      'UPDATE portfolio_snapshots SET recalc_dirty = 1 WHERE snapshot_date >= ?',
      fromDate
    )
  }

  // -------------------------------------------------------------------------
  // Layer 1: Credit Cards
  // -------------------------------------------------------------------------

  public listCards(options?: { includeInactive?: boolean }): CreditCardRecord[] {
    const whereSql = options?.includeInactive ? '' : 'WHERE active = 1'
    const rows = this.engine.all<CardRow>(
      `SELECT * FROM credit_cards ${whereSql} ORDER BY issuer ASC, card_name ASC, id ASC`
    )
    return rows.map(mapCardRow)
  }

  public getCard(id: string): CreditCardRecord | null {
    const row = this.engine.get<CardRow>('SELECT * FROM credit_cards WHERE id = ?', id)
    return row ? mapCardRow(row) : null
  }

  public upsertCard(input: UpsertCardInput): CreditCardRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = input.id
        ? this.engine.get<CardRow>('SELECT * FROM credit_cards WHERE id = ?', input.id)
        : undefined
      const remindDaysJson = JSON.stringify(input.remindDays)
      const calendarTz = input.calendarTz ?? 'Asia/Shanghai'
      const active = input.active ?? true
      const normalizeNotes = (
        value: string | null | undefined,
        fallback: string | null
      ): string | null => {
        if (value === undefined) return fallback
        if (value === null) return null
        const trimmed = value.trim()
        return trimmed.length > 0 ? trimmed : null
      }

      if (existing) {
        const nextNotes = normalizeNotes(input.notes, existing.notes ?? null)
        this.engine.run(
          `UPDATE credit_cards
           SET account_id = ?,
               card_name = ?,
               issuer = ?,
               last4 = ?,
               credit_limit_minor = ?,
               currency = ?,
               calendar_tz = ?,
               statement_day = ?,
               due_day_type = ?,
               due_day_value = ?,
               due_month_offset = ?,
               default_cash_account_id = ?,
               repay_mode = ?,
               remind_days_json = ?,
               remind_time_hhmm = ?,
               active = ?,
               notes = ?
           WHERE id = ?`,
          input.accountId,
          input.cardName,
          input.issuer,
          input.last4,
          input.creditLimitMinor,
          input.currency,
          calendarTz,
          input.statementDay,
          input.dueDayType,
          input.dueDayValue,
          input.dueMonthOffset,
          input.defaultCashAccountId,
          input.repayMode,
          remindDaysJson,
          input.remindTimeHhmm,
          active ? 1 : 0,
          nextNotes,
          existing.id
        )
        return mapCardRow(
          this.engine.get<CardRow>('SELECT * FROM credit_cards WHERE id = ?', existing.id)!
        )
      }

      const id = input.id ?? this.idGenerator()
      const nextNotes = normalizeNotes(input.notes, null)
      this.engine.run(
        `INSERT INTO credit_cards (
          id, account_id, card_name, issuer, last4, credit_limit_minor, currency,
          calendar_tz, statement_day, due_day_type, due_day_value, due_month_offset,
          default_cash_account_id, repay_mode, remind_days_json, remind_time_hhmm, active, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.accountId,
        input.cardName,
        input.issuer,
        input.last4,
        input.creditLimitMinor,
        input.currency,
        calendarTz,
        input.statementDay,
        input.dueDayType,
        input.dueDayValue,
        input.dueMonthOffset,
        input.defaultCashAccountId,
        input.repayMode,
        remindDaysJson,
        input.remindTimeHhmm,
        active ? 1 : 0,
        nextNotes
      )
      return mapCardRow(this.engine.get<CardRow>('SELECT * FROM credit_cards WHERE id = ?', id)!)
    })
  }

  // -------------------------------------------------------------------------
  // Layer 2: Credit Card Statements (Anti-Double-Count Rollover)
  // -------------------------------------------------------------------------

  public listStatements(cardId?: string): CardStatementRecord[] {
    const rows = cardId
      ? this.engine.all<StatementRow>(
          'SELECT * FROM credit_card_statements WHERE card_id = ? ORDER BY due_date ASC, cycle_key ASC',
          cardId
        )
      : this.engine.all<StatementRow>(
          'SELECT * FROM credit_card_statements ORDER BY due_date ASC, cycle_key ASC'
        )
    return rows.map(mapStatementRow)
  }

  public listStatementsWithRemaining(options?: {
    cardId?: string
    asOfDate?: string
  }): StatementRemainingInfo[] {
    const asOfDate = options?.asOfDate ?? this.getTodayIso()
    const statements = this.listStatements(options?.cardId)
    // Hardening: Historical read paths only apply repayments settled on or before asOfDate
    const payments = this.listPayments().filter((p) => p.paidAt.slice(0, 10) <= asOfDate)
    const allowedPaymentIds = new Set(payments.map((p) => p.id))
    const allocations = this.listPaymentAllocations().filter((a) =>
      allowedPaymentIds.has(a.paymentId)
    )
    return computeCardDebtAndAllocations(statements, payments, allocations, asOfDate)
      .perStatementRemaining
  }

  private refreshCardStatementStatuses(cardId: string, asOfDate?: string): void {
    const statements = this.listStatements(cardId)
    if (statements.length === 0) return
    const payments = this.listPayments()
    const allocations = this.listPaymentAllocations()
    const { perStatementRemaining } = computeCardDebtAndAllocations(
      statements,
      payments,
      allocations,
      asOfDate ?? this.getTodayIso()
    )
    const stmt = this.engine.prepare('UPDATE credit_card_statements SET status = ? WHERE id = ?')
    for (const info of perStatementRemaining) {
      stmt.run(info.status, info.statementId)
    }
  }

  public upsertStatement(input: UpsertStatementInput): CardStatementRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const cardRow = this.engine.get<CardRow>(
        'SELECT * FROM credit_cards WHERE id = ?',
        input.cardId
      )
      if (!cardRow) {
        throw new DbEngineError('NOT_FOUND', `Credit card not found: ${input.cardId}`)
      }

      const adjustmentsMinor = input.adjustmentsMinor ?? 0
      const statementTotalMinor = computeStatementTotalMinor(
        input.priorBalanceCarriedMinor,
        input.newChargesMinor,
        adjustmentsMinor
      )
      const isFormalStatement =
        input.newChargesMinor > 0 || input.priorBalanceCarriedMinor > 0 || statementTotalMinor > 0
      // When a formal statement is created/updated without an explicit positive post-statement unbilled figure,
      // reset unbilled_amount_minor to 0 so personal net worth NEVER double-drops on statement date!
      const unbilledAmountMinor =
        input.unbilledAmountMinor !== undefined && input.unbilledAmountMinor > 0
          ? input.unbilledAmountMinor
          : 0
      const nowIso = this.nowProvider().toISOString()

      const existing = input.id
        ? this.engine.get<StatementRow>(
            'SELECT * FROM credit_card_statements WHERE id = ?',
            input.id
          )
        : this.engine.get<StatementRow>(
            'SELECT * FROM credit_card_statements WHERE card_id = ? AND cycle_key = ?',
            input.cardId,
            input.cycleKey
          )

      const stmtId = existing?.id ?? input.id ?? this.idGenerator()
      const todayIso = this.getTodayIso(cardRow.calendar_tz)
      const initialStatus: CardStatementRecord['status'] =
        !isFormalStatement && todayIso < input.statementDate ? 'open' : 'billed'
      const nextUnbilledObservedAt =
        unbilledAmountMinor > 0 ? nowIso : null
      const nextUnbilledIncludesPrepayment =
        unbilledAmountMinor > 0 ? Number(existing?.unbilled_includes_prepayment ?? 0) : 0

      if (existing) {
        // Hardening: Re-validate active allocations, currency & principal floor inside write tx
        const activePaidRow = this.engine.get<{ active_paid: number }>(
          `SELECT COALESCE(SUM(pa.allocated_minor), 0) AS active_paid
           FROM payment_allocations pa
           JOIN repayment_payments rp ON rp.id = pa.payment_id
           WHERE pa.statement_id = ?
             AND rp.status = 'active'
             AND rp.reverses_payment_id IS NULL`,
          existing.id
        )
        const activePaid = activePaidRow?.active_paid ?? 0
        if (activePaid > 0) {
          if (input.currency !== existing.currency) {
            throw new DbEngineError(
              'CONFLICT',
              `Cannot change statement currency (${existing.currency} -> ${input.currency}) while active repayment allocations exist`
            )
          }
          const earlierStmt = this.engine.get<{ id: string }>(
            `SELECT id FROM credit_card_statements
             WHERE card_id = ?
               AND id != ?
               AND (due_date < ? OR (due_date = ? AND cycle_key < ?))
             LIMIT 1`,
            input.cardId,
            existing.id,
            input.dueDate,
            input.dueDate,
            input.cycleKey
          )
          const cyclePrincipal = earlierStmt
            ? Math.max(0, input.newChargesMinor + adjustmentsMinor)
            : Math.max(0, statementTotalMinor)
          if (cyclePrincipal < activePaid || statementTotalMinor < activePaid) {
            throw new DbEngineError(
              'OVERPAYMENT_ERROR',
              `Cannot reduce statement principal (${cyclePrincipal}) below already-allocated active payments (${activePaid}); reverse a payment first`
            )
          }
        }

        const nextStatus: CardStatementRecord['status'] =
          existing.status === 'open' && (isFormalStatement || todayIso >= input.statementDate)
            ? 'billed'
            : existing.status

        this.engine.run(
          `UPDATE credit_card_statements
           SET statement_date = ?,
               due_date = ?,
               currency = ?,
               linked_cash_account_id_snapshot = ?,
               prior_balance_carried_minor = ?,
               new_charges_minor = ?,
               adjustments_minor = ?,
               statement_total_minor = ?,
               unbilled_amount_minor = ?,
               unbilled_observed_at = ?,
               unbilled_includes_prepayment = ?,
               status = ?
           WHERE id = ?`,
          input.statementDate,
          input.dueDate,
          input.currency,
          input.linkedCashAccountIdSnapshot,
          input.priorBalanceCarriedMinor,
          input.newChargesMinor,
          adjustmentsMinor,
          statementTotalMinor,
          unbilledAmountMinor,
          nextUnbilledObservedAt,
          nextUnbilledIncludesPrepayment,
          nextStatus,
          existing.id
        )
      } else {
        this.engine.run(
          `INSERT INTO credit_card_statements (
            id, card_id, cycle_key, statement_date, due_date, currency,
            linked_cash_account_id_snapshot, prior_balance_carried_minor,
            new_charges_minor, adjustments_minor, statement_total_minor,
            unbilled_amount_minor, unbilled_observed_at, unbilled_includes_prepayment, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          stmtId,
          input.cardId,
          input.cycleKey,
          input.statementDate,
          input.dueDate,
          input.currency,
          input.linkedCashAccountIdSnapshot,
          input.priorBalanceCarriedMinor,
          input.newChargesMinor,
          adjustmentsMinor,
          statementTotalMinor,
          unbilledAmountMinor,
          nextUnbilledObservedAt,
          nextUnbilledIncludesPrepayment,
          initialStatus
        )
      }

      this.refreshCardStatementStatuses(input.cardId, todayIso)

      // Hardening: Creating or editing a statement invalidates family net_worth snapshots from min(old, new) statementDate
      const dirtyFromDate = existing
        ? existing.statement_date < input.statementDate
          ? existing.statement_date
          : input.statementDate
        : input.statementDate
      this.engine.run(
        `UPDATE portfolio_snapshots
         SET recalc_dirty = 1
         WHERE scope = 'net_worth' AND snapshot_date >= ?`,
        dirtyFromDate
      )
      this.bumpDbLedgerGeneration()

      return mapStatementRow(
        this.engine.get<StatementRow>('SELECT * FROM credit_card_statements WHERE id = ?', stmtId)!
      )
    })
  }

  // -------------------------------------------------------------------------
  // Recurring Obligations & Frozen Monthly Instances
  // -------------------------------------------------------------------------

  public listRecurringObligations(options?: {
    includeInactive?: boolean
  }): RecurringObligationRecord[] {
    const clauses = ["kind IN ('dca', 'fixed_maturity', 'other_mandatory')"]
    if (!options?.includeInactive) {
      clauses.push('active = 1')
    }
    const rows = this.engine.all<RecurringRow>(
      `SELECT * FROM recurring_obligations WHERE ${clauses.join(' AND ')} ORDER BY day_of_month ASC, name ASC`
    )
    return rows.map(mapRecurringRow)
  }

  public upsertRecurringObligation(
    input: UpsertRecurringObligationInput
  ): RecurringObligationRecord {
    if (!(RECURRING_OBLIGATION_KINDS as readonly string[]).includes(input.kind)) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        `Unsupported recurring obligation kind "${String(input.kind)}" (allowed: dca | fixed_maturity | other_mandatory)`
      )
    }

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = input.id
        ? this.engine.get<RecurringRow>(
            'SELECT * FROM recurring_obligations WHERE id = ?',
            input.id
          )
        : undefined
      const remindDaysJson = JSON.stringify(input.remindDays)
      const active = input.active ?? true

      if (existing) {
        this.engine.run(
          `UPDATE recurring_obligations
           SET name = ?,
               kind = ?,
               target_asset_id = ?,
               linked_cash_account_id = ?,
               amount_minor = ?,
               currency = ?,
               day_of_month = ?,
               repay_mode = ?,
               remind_days_json = ?,
               remind_time_hhmm = ?,
               active = ?
           WHERE id = ?`,
          input.name,
          input.kind,
          input.targetAssetId ?? null,
          input.linkedCashAccountId,
          input.amountMinor,
          input.currency,
          input.dayOfMonth,
          input.repayMode,
          remindDaysJson,
          input.remindTimeHhmm,
          active ? 1 : 0,
          existing.id
        )
        return mapRecurringRow(
          this.engine.get<RecurringRow>(
            'SELECT * FROM recurring_obligations WHERE id = ?',
            existing.id
          )!
        )
      }

      const id = input.id ?? this.idGenerator()
      this.engine.run(
        `INSERT INTO recurring_obligations (
          id, name, kind, target_asset_id, linked_cash_account_id, amount_minor,
          currency, day_of_month, repay_mode, remind_days_json, remind_time_hhmm, active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.name,
        input.kind,
        input.targetAssetId ?? null,
        input.linkedCashAccountId,
        input.amountMinor,
        input.currency,
        input.dayOfMonth,
        input.repayMode,
        remindDaysJson,
        input.remindTimeHhmm,
        active ? 1 : 0
      )
      return mapRecurringRow(
        this.engine.get<RecurringRow>('SELECT * FROM recurring_obligations WHERE id = ?', id)!
      )
    })
  }

  /**
   * Freezes monthly obligation instances for `asOfDate`'s cycle (and `monthsAhead` upcoming cycles)
   * using `INSERT OR IGNORE` so previously frozen historical instances are NEVER overwritten
   * when future template amounts change (Spec §3.3 & §4.3).
   */
  public ensureMonthlyInstances(
    asOfDate: string,
    monthsAhead = 1
  ): ObligationInstanceWithRemaining[] {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const { year, month } = parseIsoDate(asOfDate)
      const templates = this.listRecurringObligations({ includeInactive: false })
      const horizon = Math.max(0, Math.min(12, Math.trunc(monthsAhead)))

      const insertStmt = this.engine.prepare(
        `INSERT OR IGNORE INTO obligation_instances (
          id, obligation_id, cycle_key, due_date, expected_amount_minor,
          currency, linked_cash_account_id_snapshot, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )

      for (const tpl of templates) {
        for (let offset = 0; offset <= horizon; offset += 1) {
          const totalMonths = year * 12 + (month - 1) + offset
          const targetYear = Math.floor(totalMonths / 12)
          const targetMonth = (totalMonths % 12) + 1
          const inst = buildFrozenObligationInstance(
            tpl,
            targetYear,
            targetMonth,
            this.idGenerator()
          )
          const initialStatus: ObligationInstanceRecord['status'] =
            inst.dueDate < asOfDate
              ? 'overdue'
              : inst.dueDate === asOfDate
                ? 'due'
                : 'upcoming'
          insertStmt.run(
            inst.id,
            inst.obligationId,
            inst.cycleKey,
            inst.dueDate,
            inst.expectedAmountMinor,
            inst.currency,
            inst.linkedCashAccountIdSnapshot,
            initialStatus
          )
        }
      }

      this.engine.run(
        `UPDATE obligation_instances
         SET status = 'overdue'
         WHERE due_date < ? AND status IN ('upcoming', 'due')`,
        asOfDate
      )
      this.engine.run(
        `UPDATE obligation_instances
         SET status = 'due'
         WHERE due_date = ? AND status = 'upcoming'`,
        asOfDate
      )

      return this.listObligationInstancesWithRemaining()
    })
  }

  /**
   * Lists frozen obligation instances enriched with exact `paidMinor` & `remainingMinor`
   * derived from active deduplicated payments (Invariant:& R2 #22 `asOfDate` filtering).
   */
  public listObligationInstancesWithRemaining(filter?: {
    obligationId?: string
    cycleKey?: string
    asOfDate?: string
  }): ObligationInstanceWithRemaining[] {
    const clauses: string[] = ["ro.kind IN ('dca', 'fixed_maturity', 'other_mandatory')"]
    const params: string[] = []
    if (filter?.obligationId) {
      clauses.push('oi.obligation_id = ?')
      params.push(filter.obligationId)
    }
    if (filter?.cycleKey) {
      clauses.push('oi.cycle_key = ?')
      params.push(filter.cycleKey)
    }
    const whereSql = `WHERE ${clauses.join(' AND ')}`
    const rows = this.engine.all<InstanceRow>(
      `SELECT oi.*
       FROM obligation_instances oi
       INNER JOIN recurring_obligations ro ON ro.id = oi.obligation_id
       ${whereSql}
       ORDER BY oi.due_date ASC, oi.cycle_key ASC, oi.id ASC`,
      ...params
    )

    const asOfDate = filter?.asOfDate
    const activePayments = filterActiveDeduplicatedPayments(this.listPayments()).filter(
      (p) =>
        p.targetKind === 'obligation_instance' &&
        p.obligationInstanceId !== null &&
        (!asOfDate || p.paidAt.slice(0, 10) <= asOfDate)
    )
    const paidByInstance = new Map<string, bigint>()
    for (const p of activePayments) {
      const id = p.obligationInstanceId!
      paidByInstance.set(id, (paidByInstance.get(id) ?? 0n) + BigInt(p.billOffsetMinor))
    }

    return rows.map((r) => {
      const base = mapInstanceRow(r)
      const paidBig = paidByInstance.get(r.id) ?? 0n
      const expectedBig = BigInt(r.expected_amount_minor)
      const paidMinor = toSafeNumber(paidBig, 'instancePaidMinor')
      const remainingBig =
        r.status === 'skipped'
          ? 0n
          : expectedBig > paidBig
            ? expectedBig - paidBig
            : 0n
      const remainingMinor = toSafeNumber(remainingBig, 'instanceRemainingMinor')

      let status = base.status
      if (asOfDate && r.status !== 'skipped') {
        if (paidBig >= expectedBig) {
          status = 'paid'
        } else if (paidBig > 0n) {
          status = r.due_date < asOfDate ? 'overdue' : 'partial'
        } else if (r.due_date < asOfDate) {
          status = 'overdue'
        } else if (r.due_date === asOfDate) {
          status = 'due'
        } else {
          status = 'upcoming'
        }
      }

      return {
        ...base,
        status,
        paidMinor,
        remainingMinor
      }
    })
  }

  public listObligationInstances(filter?: {
    obligationId?: string
    cycleKey?: string
    asOfDate?: string
  }): ObligationInstanceWithRemaining[] {
    return this.listObligationInstancesWithRemaining(filter)
  }

  public updateObligationInstance(
    input: UpdateObligationInstanceInput
  ): ObligationInstanceWithRemaining {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<InstanceRow>(
        'SELECT * FROM obligation_instances WHERE id = ?',
        input.instanceId
      )
      if (!existing) {
        throw new DbEngineError('NOT_FOUND', `Obligation instance not found: ${input.instanceId}`)
      }

      // Hardening: Re-validate active payments floor & skipped status conflict inside write tx
      const activePaidRow = this.engine.get<{ active_paid: number }>(
        `SELECT COALESCE(SUM(bill_offset_minor), 0) AS active_paid
         FROM repayment_payments
         WHERE target_kind = 'obligation_instance'
           AND obligation_instance_id = ?
           AND status = 'active'
           AND reverses_payment_id IS NULL`,
        existing.id
      )
      const activePaid = activePaidRow?.active_paid ?? 0
      const nextExpected = input.expectedAmountMinor ?? existing.expected_amount_minor
      if (activePaid > 0 && nextExpected < activePaid) {
        throw new DbEngineError(
          'OVERPAYMENT_ERROR',
          `Cannot reduce obligation expectedAmountMinor (${nextExpected}) below already-paid amount (${activePaid}); reverse a payment first`
        )
      }
      if (activePaid > 0 && input.status === 'skipped') {
        throw new DbEngineError(
          'CONFLICT',
          `Cannot mark obligation instance ${existing.id} as skipped while active payments (${activePaid}) exist`
        )
      }

      this.engine.run(
        `UPDATE obligation_instances
         SET due_date = ?,
             expected_amount_minor = ?,
             linked_cash_account_id_snapshot = ?,
             status = ?
         WHERE id = ?`,
        input.dueDate ?? existing.due_date,
        nextExpected,
        input.linkedCashAccountIdSnapshot ?? existing.linked_cash_account_id_snapshot,
        input.status ?? existing.status,
        existing.id
      )
      if (input.status === undefined && input.expectedAmountMinor !== undefined) {
        this.refreshObligationInstanceStatus(existing.id, this.getTodayIso())
      }
      return this.listObligationInstancesWithRemaining().find((i) => i.id === existing.id)!
    })
  }

  private refreshObligationInstanceStatus(instanceId: string, asOfDate?: string): void {
    const inst = this.engine.get<InstanceRow>(
      'SELECT * FROM obligation_instances WHERE id = ?',
      instanceId
    )
    if (!inst || inst.status === 'skipped') return

    const payments = this.listPayments({ obligationInstanceId: instanceId })
    const active = filterActiveDeduplicatedPayments(payments).filter(
      (p) => p.targetKind === 'obligation_instance' && p.obligationInstanceId === instanceId
    )
    const paid = active.reduce((acc, p) => acc + BigInt(p.billOffsetMinor), 0n)
    const expected = BigInt(inst.expected_amount_minor)
    const today = asOfDate ?? this.getTodayIso()

    let nextStatus: ObligationInstanceRecord['status']
    if (paid >= expected) {
      nextStatus = 'paid'
    } else if (paid > 0n) {
      nextStatus = inst.due_date < today ? 'overdue' : 'partial'
    } else if (inst.due_date < today) {
      nextStatus = 'overdue'
    } else if (inst.due_date === today) {
      nextStatus = 'due'
    } else {
      nextStatus = 'upcoming'
    }

    this.engine.run(
      'UPDATE obligation_instances SET status = ? WHERE id = ?',
      nextStatus,
      instanceId
    )
  }

  // -------------------------------------------------------------------------
  // Layer 3: Independent Repayment Events & Single-Payment Reversal
  // -------------------------------------------------------------------------

  public listPayments(filter?: {
    statementId?: string
    obligationInstanceId?: string
  }): RepaymentPaymentRecord[] {
    if (filter?.statementId) {
      const rows = this.engine.all<PaymentRow>(
        `SELECT DISTINCT rp.*
         FROM repayment_payments rp
         LEFT JOIN payment_allocations pa ON pa.payment_id = rp.id
         WHERE rp.statement_id = ? OR pa.statement_id = ?
         ORDER BY rp.paid_at DESC, rp.id DESC`,
        filter.statementId,
        filter.statementId
      )
      return rows.map(mapPaymentRow)
    }
    if (filter?.obligationInstanceId) {
      const rows = this.engine.all<PaymentRow>(
        `SELECT * FROM repayment_payments
         WHERE obligation_instance_id = ?
         ORDER BY paid_at DESC, id DESC`,
        filter.obligationInstanceId
      )
      return rows.map(mapPaymentRow)
    }
    const rows = this.engine.all<PaymentRow>(
      'SELECT * FROM repayment_payments ORDER BY paid_at DESC, id DESC'
    )
    return rows.map(mapPaymentRow)
  }

  public listPaymentAllocations(paymentId?: string): PaymentAllocationRecord[] {
    const rows = paymentId
      ? this.engine.all<AllocationRow>(
          'SELECT * FROM payment_allocations WHERE payment_id = ?',
          paymentId
        )
      : this.engine.all<AllocationRow>('SELECT * FROM payment_allocations')
    return rows.map(mapAllocationRow)
  }

  /**
   * Atomically records a credit card or recurring obligation repayment:
   * - Enforces `idempotencyKey` deduplication (returns existing payment without duplicate debit)
   * - Recomputes remaining due inside the write transaction and strictly rejects overpayment,
   *   settled/skipped targets, wrong card/currency, or over-allocated manual splits (Invariant:)
   * - Honors actual `bill -> cash` settlement execution FX FIRST when `billCurrency === baseCurrency`
   *   even when a different cached rate exists in `fx_rates` (Invariant:)
   * - Writes `REPAYMENT` `ledger_events` + `cash_entries` freezing `group_id_snapshot`,
   *   `include_in_investment_snapshot`, `tx_fx_rate_micros`, `base_amount_minor`
   * - Writes `repayment_payments` + FIFO/manual `payment_allocations`
   * - Refreshes statement/instance statuses and marks affected snapshots dirty.
   */
  public recordRepayment(input: RecordRepaymentInput): RepaymentPaymentRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      // 1. Strict idempotency guard
      const existingByKey = this.engine.get<PaymentRow>(
        'SELECT * FROM repayment_payments WHERE idempotency_key = ?',
        input.idempotencyKey
      )
      if (existingByKey) {
        return mapPaymentRow(existingByKey)
      }

      const cashAccRow = this.engine.get<AccountRow>(
        'SELECT * FROM accounts WHERE id = ?',
        input.cashAccountId
      )
      if (!cashAccRow) {
        throw new DbEngineError('NOT_FOUND', `Cash account not found: ${input.cashAccountId}`)
      }
      const cashAccount = mapAccountRow(cashAccRow)

      // Hardening: Shared monetary conservation check across schema, repo & backup verification
      if (input.billOffsetMinor <= 0 || input.cashDeductedMinor <= 0 || input.fxRateMicros <= 0) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Repayment requires positive billOffsetMinor, cashDeductedMinor, and fxRateMicros'
        )
      }
      const conservation = validateRepaymentConservation({
        billCurrency: input.billCurrency,
        billOffsetMinor: input.billOffsetMinor,
        cashCurrency: input.cashCurrency,
        cashDeductedMinor: input.cashDeductedMinor,
        fxRateMicros: input.fxRateMicros
      })
      if (!conservation.ok) {
        throw new DbEngineError('VALIDATION_ERROR', conservation.reason)
      }

      // Invariant: Determine cash-to-base settlement FX & base outlay prioritizing ACTUAL execution settlement!
      const baseCurrency = this.getBaseCurrency()
      const fxMap = this.getFxRecordMap(input.paidDate)
      let cashToBaseFxMicros: number
      let cashDeductedBaseMinor: number

      if (input.cashCurrency === baseCurrency) {
        cashToBaseFxMicros = FX_SCALE
        cashDeductedBaseMinor = input.cashDeductedMinor
      } else if (input.billCurrency === baseCurrency) {
        // Bill is in baseCurrency & paid from foreign cash account:
        // ALWAYS honor the actual settlement amount (`billOffsetMinor`) and inverted execution FX
        // regardless of whether `fx_rates` cache has a stale/different spot rate!
        if (input.cashDeductedMinor <= 0 || input.billOffsetMinor <= 0 || input.fxRateMicros <= 0) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            'Cross-currency repayment requires positive billOffsetMinor, cashDeductedMinor, and fxRateMicros'
          )
        }
        const cashFactor = BigInt(currencyMinorFactor(input.cashCurrency))
        const baseFactor = BigInt(currencyMinorFactor(baseCurrency))
        const executionFx = mulDivHalfEven(
          BigInt(input.billOffsetMinor) * cashFactor,
          FX_SCALE_BIGINT,
          BigInt(input.cashDeductedMinor) * baseFactor
        )
        const fallbackInverted = mulDivHalfEven(
          FX_SCALE_BIGINT,
          FX_SCALE_BIGINT,
          BigInt(input.fxRateMicros)
        )
        const chosenFx = executionFx > 0n ? executionFx : fallbackInverted
        if (chosenFx <= 0n) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Invalid cross-currency repayment execution FX for ${input.cashCurrency}/${baseCurrency}`
          )
        }
        cashToBaseFxMicros = toSafeNumber(chosenFx, 'executionCashToBaseFxMicros')
        cashDeductedBaseMinor = input.billOffsetMinor
      } else {
        // 3rd-currency repayment (neither cash nor bill is baseCurrency): require explicit cash->base FX
        const resolved = resolveFxMapMicros(input.cashCurrency, baseCurrency, fxMap)
        if (resolved === null) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Missing FX rate for ${input.cashCurrency}/${baseCurrency} to record 3rd-currency repayment`
          )
        }
        cashToBaseFxMicros = resolved
        cashDeductedBaseMinor = convertMinorCurrency(
          input.cashDeductedMinor,
          input.cashCurrency,
          baseCurrency,
          cashToBaseFxMicros
        )
      }

      const existingPayments = this.listPayments()
      const paymentId = this.idGenerator()
      const ledgerEventId = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()

      let resolvedCardId: string | null = input.cardId ?? null
      let resolvedStatementId: string | null = input.statementId ?? null
      let resolvedObligationInstanceId: string | null = input.obligationInstanceId ?? null
      let cycleKey = input.paidDate.slice(0, 7)

      let openStatementsForPlan: Array<{
        statementId: string
        cardId: string
        dueDate: string
        cycleKey: string
        remainingMinor: number
      }> = []
      const remainingByStmtId = new Map<string, StatementRemainingInfo>()

      if (input.targetKind === 'card_statement') {
        resolvedObligationInstanceId = null
        if (resolvedStatementId) {
          const stmtRow = this.engine.get<StatementRow>(
            'SELECT * FROM credit_card_statements WHERE id = ?',
            resolvedStatementId
          )
          if (!stmtRow) {
            throw new DbEngineError('NOT_FOUND', `Statement not found: ${resolvedStatementId}`)
          }
          if (resolvedCardId && stmtRow.card_id !== resolvedCardId) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `Statement ${resolvedStatementId} does not belong to card ${resolvedCardId}`
            )
          }
          if (stmtRow.currency !== input.billCurrency) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `Statement currency (${stmtRow.currency}) does not match billCurrency (${input.billCurrency})`
            )
          }
          resolvedCardId = stmtRow.card_id
          cycleKey = stmtRow.cycle_key
        }
        if (!resolvedCardId) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            'Card statement repayment requires cardId or statementId'
          )
        }

        const cardStmts = this.listStatements(resolvedCardId)
        const allAllocations = this.listPaymentAllocations()
        // Hardening: Write-tx overpayment check MUST include ALL committed allocations (even those dated after input.paidDate)
        let writeCapAsOfDate = input.paidDate
        for (const p of existingPayments) {
          const pDate = p.paidAt.slice(0, 10)
          if (pDate > writeCapAsOfDate) writeCapAsOfDate = pDate
        }
        const debtInfo = computeCardDebtAndAllocations(
          cardStmts,
          existingPayments,
          allAllocations,
          writeCapAsOfDate
        )

        for (const info of debtInfo.perStatementRemaining) {
          remainingByStmtId.set(info.statementId, info)
        }

        // Invariant: Strict per-statement manual allocation validation inside write transaction
        if (input.manualAllocations && input.manualAllocations.length > 0) {
          let manualSum = 0n
          const seenStmtIds = new Set<string>()
          for (const alloc of input.manualAllocations) {
            if (seenStmtIds.has(alloc.statementId)) {
              throw new DbEngineError(
                'VALIDATION_ERROR',
                `Duplicate statementId in manualAllocations: ${alloc.statementId}`
              )
            }
            seenStmtIds.add(alloc.statementId)
            const info = remainingByStmtId.get(alloc.statementId)
            if (!info) {
              throw new DbEngineError(
                'VALIDATION_ERROR',
                `Manual allocation statement ${alloc.statementId} does not belong to card ${resolvedCardId}`
              )
            }
            if (info.currency !== input.billCurrency) {
              throw new DbEngineError(
                'VALIDATION_ERROR',
                `Manual allocation statement ${alloc.statementId} currency (${info.currency}) mismatches billCurrency (${input.billCurrency})`
              )
            }
            if (alloc.allocatedMinor <= 0 || alloc.allocatedMinor > info.remainingMinor) {
              throw new DbEngineError(
                'OVERPAYMENT_ERROR',
                `Allocation (${alloc.allocatedMinor}) exceeds remaining unpaid balance (${info.remainingMinor}) for statement ${alloc.statementId}`
              )
            }
            manualSum += BigInt(alloc.allocatedMinor)
          }
          if (manualSum !== BigInt(input.billOffsetMinor)) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `Manual allocations sum (${manualSum.toString()}) must equal billOffsetMinor (${input.billOffsetMinor})`
            )
          }
        }

        openStatementsForPlan = debtInfo.perStatementRemaining
          .filter((s) => s.remainingMinor > 0 && s.currency === input.billCurrency)
          .map((s) => ({
            statementId: s.statementId,
            cardId: s.cardId,
            dueDate: s.dueDate,
            cycleKey: s.cycleKey,
            remainingMinor: s.remainingMinor
          }))

        // Invariant: Immediately reject paying an already-settled card/statement or exceeding total remaining due!
        const totalOpenRemaining = openStatementsForPlan.reduce(
          (acc, s) => acc + BigInt(s.remainingMinor),
          0n
        )
        if (totalOpenRemaining === 0n || BigInt(input.billOffsetMinor) > totalOpenRemaining) {
          throw new DbEngineError(
            'OVERPAYMENT_ERROR',
            `Repayment billOffsetMinor (${input.billOffsetMinor}) exceeds total remaining unpaid balance (${totalOpenRemaining.toString()})`
          )
        }
        if (resolvedStatementId && (!input.manualAllocations || input.manualAllocations.length === 0)) {
          const targetInfo = remainingByStmtId.get(resolvedStatementId)
          if (!targetInfo || targetInfo.remainingMinor <= 0) {
            throw new DbEngineError(
              'OVERPAYMENT_ERROR',
              `Target statement ${resolvedStatementId} is already settled (remaining = 0)`
            )
          }
        }

        if (!resolvedStatementId && openStatementsForPlan.length > 0) {
          cycleKey = openStatementsForPlan[0].cycleKey
        }
      } else {
        // targetKind === 'obligation_instance'
        resolvedStatementId = null
        if (!resolvedObligationInstanceId) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            'Obligation repayment requires obligationInstanceId'
          )
        }
        const instRow = this.engine.get<InstanceRow>(
          'SELECT * FROM obligation_instances WHERE id = ?',
          resolvedObligationInstanceId
        )
        if (!instRow) {
          throw new DbEngineError(
            'NOT_FOUND',
            `Obligation instance not found: ${resolvedObligationInstanceId}`
          )
        }
        // Invariant: Verify status, currency & remaining due inside transaction!
        if (instRow.status === 'skipped') {
          throw new DbEngineError(
            'CONFLICT',
            `Obligation instance ${resolvedObligationInstanceId} is skipped and cannot be paid`
          )
        }
        if (instRow.status === 'paid') {
          throw new DbEngineError(
            'OVERPAYMENT_ERROR',
            `Obligation instance ${resolvedObligationInstanceId} is already paid`
          )
        }
        if (instRow.currency !== input.billCurrency) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Obligation instance currency (${instRow.currency}) does not match billCurrency (${input.billCurrency})`
          )
        }
        const activeInstPaid = filterActiveDeduplicatedPayments(existingPayments)
          .filter(
            (p) =>
              p.targetKind === 'obligation_instance' &&
              p.obligationInstanceId === resolvedObligationInstanceId
          )
          .reduce((acc, p) => acc + BigInt(p.billOffsetMinor), 0n)
        const instRemaining = BigInt(instRow.expected_amount_minor) - activeInstPaid
        if (instRemaining <= 0n || BigInt(input.billOffsetMinor) > instRemaining) {
          throw new DbEngineError(
            'OVERPAYMENT_ERROR',
            `Repayment billOffsetMinor (${input.billOffsetMinor}) exceeds obligation instance remaining due (${instRemaining.toString()})`
          )
        }
        cycleKey = instRow.cycle_key
      }

      const planned = planRepayment({
        existingPayments,
        openStatements: openStatementsForPlan,
        paymentId,
        ledgerEventId,
        targetKind: input.targetKind,
        cardId: resolvedCardId,
        statementId: resolvedStatementId,
        obligationInstanceId: resolvedObligationInstanceId,
        cycleKey,
        billCurrency: input.billCurrency,
        billOffsetMinor: input.billOffsetMinor,
        cashCurrency: input.cashCurrency,
        cashDeductedMinor: input.cashDeductedMinor,
        fxRateMicros: input.fxRateMicros,
        paidAt: `${input.paidDate}T12:00:00Z`,
        idempotencyKey: input.idempotencyKey,
        manualAllocations: input.manualAllocations ?? null
      })

      if (planned.isDuplicate && planned.existingPayment) {
        return planned.existingPayment
      }
      if (!planned.payment) {
        throw new DbEngineError('INTERNAL_ERROR', 'Failed to construct repayment plan')
      }

      if (input.targetKind === 'card_statement') {
        let allocatedSum = 0n
        for (const a of planned.allocations) {
          const info = remainingByStmtId.get(a.statementId)
          if (!info || a.allocatedMinor <= 0 || a.allocatedMinor > info.remainingMinor) {
            throw new DbEngineError(
              'OVERPAYMENT_ERROR',
              `Planned allocation (${a.allocatedMinor}) exceeds remaining balance (${info?.remainingMinor ?? 0}) on statement ${a.statementId}`
            )
          }
          allocatedSum += BigInt(a.allocatedMinor)
        }
        if (planned.allocations.length === 0 || allocatedSum !== BigInt(input.billOffsetMinor)) {
          throw new DbEngineError(
            'OVERPAYMENT_ERROR',
            `Card repayment allocation (${allocatedSum.toString()}) does not match billOffsetMinor (${input.billOffsetMinor})`
          )
        }
        if (!planned.payment.statementId && planned.allocations.length > 0) {
          planned.payment.statementId = planned.allocations[0].statementId
        }
      }

      // 2. Persist unified REPAYMENT ledger event + frozen cash_entries
      const seqInDay = this.nextSeqInDay(input.paidDate)
      const fingerprint = computeContentFingerprint({
        eventType: 'REPAYMENT',
        eventDate: input.paidDate,
        accountId: cashAccount.id,
        idempotencyKey: input.idempotencyKey,
        cashDeductedMinor: input.cashDeductedMinor,
        cashCurrency: input.cashCurrency
      })

      this.engine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
          source, institution_code, external_account_ref, external_tx_id,
          content_fingerprint, note, created_at
        ) VALUES (?, 'REPAYMENT', ?, ?, NULL, NULL, 'repayment', NULL, NULL, NULL, ?, ?, ?)`,
        ledgerEventId,
        input.paidDate,
        seqInDay,
        fingerprint,
        input.note ?? null,
        nowIso
      )

      this.engine.run(
        `INSERT INTO cash_entries (
          id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
          currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
          settlement_status, entry_role
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'settled', 'repayment')`,
        this.idGenerator(),
        ledgerEventId,
        cashAccount.id,
        cashAccount.groupId,
        cashAccount.includeInInvestment ? 1 : 0,
        input.cashCurrency,
        -input.cashDeductedMinor,
        cashToBaseFxMicros,
        -cashDeductedBaseMinor
      )

      // 3. Persist repayment_payments + payment_allocations
      const pay = planned.payment
      this.engine.run(
        `INSERT INTO repayment_payments (
          id, target_kind, statement_id, obligation_instance_id, cycle_key,
          ledger_event_id, idempotency_key, bill_currency, bill_offset_minor,
          cash_currency, cash_deducted_minor, fx_rate_micros, paid_at,
          status, reverses_payment_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL)`,
        pay.id,
        pay.targetKind,
        pay.statementId,
        pay.obligationInstanceId,
        pay.cycleKey,
        pay.ledgerEventId,
        pay.idempotencyKey,
        pay.billCurrency,
        pay.billOffsetMinor,
        pay.cashCurrency,
        pay.cashDeductedMinor,
        pay.fxRateMicros,
        pay.paidAt
      )

      if (planned.allocations.length > 0) {
        const allocStmt = this.engine.prepare(
          `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor)
           VALUES (?, ?, ?)`
        )
        for (const alloc of planned.allocations) {
          allocStmt.run(alloc.paymentId, alloc.statementId, alloc.allocatedMinor)
        }
      }

      // 4. Refresh affected statement / obligation instance statuses
      if (input.targetKind === 'card_statement' && resolvedCardId) {
        this.refreshCardStatementStatuses(resolvedCardId, this.getTodayIso())
      } else if (resolvedObligationInstanceId) {
        this.refreshObligationInstanceStatus(resolvedObligationInstanceId, this.getTodayIso())
      }

      this.markSnapshotsDirtyFrom(input.paidDate)
      this.bumpDbLedgerGeneration()

      return mapPaymentRow(
        this.engine.get<PaymentRow>('SELECT * FROM repayment_payments WHERE id = ?', pay.id)!
      )
    })
  }

  /**
   * Atomically reverses a single repayment:
   * - Creates offsetting `REVERSAL` `ledger_events` + positive refund `cash_entries`
   * - Marks original payment `'reversed'` and appends reversal audit row in `repayment_payments`
   * - Re-derives statement / obligation instance statuses cleanly.
   */
  public reverseRepayment(paymentId: string, note?: string | null): RepaymentPaymentRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const origRow = this.engine.get<PaymentRow>(
        'SELECT * FROM repayment_payments WHERE id = ?',
        paymentId
      )
      if (!origRow) {
        throw new DbEngineError('NOT_FOUND', `Repayment payment not found: ${paymentId}`)
      }
      if (origRow.status === 'reversed' || origRow.reverses_payment_id !== null) {
        throw new DbEngineError('CONFLICT', `Repayment payment ${paymentId} is already reversed`)
      }
      const alreadyRev = this.engine.get<{ id: string }>(
        'SELECT id FROM repayment_payments WHERE reverses_payment_id = ?',
        paymentId
      )
      if (alreadyRev) {
        throw new DbEngineError('CONFLICT', `Repayment payment ${paymentId} is already reversed`)
      }

      const origEventRow = this.engine.get<LedgerEventRow>(
        'SELECT * FROM ledger_events WHERE id = ?',
        origRow.ledger_event_id
      )
      if (!origEventRow) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Original ledger event not found for payment ${paymentId}`
        )
      }
      const origEvent = mapEventRow(origEventRow)
      const origCashEntries = this.engine
        .all<CashEntryRow>('SELECT * FROM cash_entries WHERE event_id = ?', origEvent.id)
        .map(mapCashEntryRow)

      const nowIso = this.nowProvider().toISOString()
      const reversalDate = origEvent.eventDate
      const revPlan = buildReversalPlan(
        origEvent,
        { cashEntries: origCashEntries },
        {
          reversalDate,
          seqInDay: this.nextSeqInDay(reversalDate),
          note: note ?? `Reversal of repayment ${paymentId}`,
          idGenerator: this.idGenerator,
          nowIso
        }
      )

      const revEvent = revPlan.events[0]
      this.engine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
          source, institution_code, external_account_ref, external_tx_id,
          content_fingerprint, note, created_at
        ) VALUES (?, 'REVERSAL', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
        revEvent.id,
        revEvent.eventDate,
        revEvent.seqInDay,
        revEvent.reversesEventId,
        revEvent.transferPairId,
        revEvent.source,
        revEvent.contentFingerprint,
        revEvent.note,
        revEvent.createdAt
      )

      const insertCash = this.engine.prepare(
        `INSERT INTO cash_entries (
          id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
          currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
          settlement_status, entry_role
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const ce of revPlan.cashEntries) {
        insertCash.run(
          ce.id,
          ce.eventId,
          ce.accountId,
          ce.groupIdSnapshot,
          ce.includeInInvestmentSnapshot ? 1 : 0,
          ce.currency,
          ce.amountDeltaMinor,
          ce.txFxRateMicros,
          ce.baseAmountMinor,
          ce.settlementStatus,
          ce.entryRole
        )
      }

      this.engine.run(
        `UPDATE repayment_payments SET status = 'reversed' WHERE id = ?`,
        origRow.id
      )

      const revPaymentId = this.idGenerator()
      this.engine.run(
        `INSERT INTO repayment_payments (
          id, target_kind, statement_id, obligation_instance_id, cycle_key,
          ledger_event_id, idempotency_key, bill_currency, bill_offset_minor,
          cash_currency, cash_deducted_minor, fx_rate_micros, paid_at,
          status, reverses_payment_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reversed', ?)`,
        revPaymentId,
        origRow.target_kind,
        origRow.statement_id,
        origRow.obligation_instance_id,
        origRow.cycle_key,
        revEvent.id,
        `reversal:${origRow.id}`,
        origRow.bill_currency,
        origRow.bill_offset_minor,
        origRow.cash_currency,
        origRow.cash_deducted_minor,
        origRow.fx_rate_micros,
        nowIso,
        origRow.id
      )

      if (origRow.target_kind === 'card_statement') {
        const affectedStmtId =
          origRow.statement_id ??
          this.engine.get<{ statement_id: string }>(
            'SELECT statement_id FROM payment_allocations WHERE payment_id = ? LIMIT 1',
            origRow.id
          )?.statement_id ??
          null
        if (affectedStmtId) {
          const stmtRow = this.engine.get<{ card_id: string }>(
            'SELECT card_id FROM credit_card_statements WHERE id = ?',
            affectedStmtId
          )
          if (stmtRow) {
            this.refreshCardStatementStatuses(stmtRow.card_id, this.getTodayIso())
          }
        }
      } else if (origRow.obligation_instance_id) {
        this.refreshObligationInstanceStatus(origRow.obligation_instance_id, this.getTodayIso())
      }

      this.markSnapshotsDirtyFrom(origEvent.eventDate)
      this.bumpDbLedgerGeneration()

      return mapPaymentRow(
        this.engine.get<PaymentRow>('SELECT * FROM repayment_payments WHERE id = ?', origRow.id)!
      )
    })
  }

  // -------------------------------------------------------------------------
  // 3-Metric Cash & Per-Account Cumulative Shortfalls (Missing-FX Safe per Invariant:)
  // -------------------------------------------------------------------------

  public getCashMetrics(asOfDate?: string, windowDays?: number): CashMetricsSummary {
    const effectiveAsOf = asOfDate ?? this.getTodayIso()
    const effectiveWindow = windowDays ?? this.getReserveWindowDays()
    const baseCurrency = this.getBaseCurrency()
    const fxRates = this.getFxRecordMap(effectiveAsOf)

    const accounts = this.engine
      .all<AccountRow>('SELECT * FROM accounts')
      .map(mapAccountRow)
    const events = this.engine
      .all<LedgerEventRow>('SELECT * FROM ledger_events')
      .map(mapEventRow)
    const checkpoints = this.engine
      .all<CashCheckpointRow>('SELECT * FROM cash_checkpoints')
      .map(mapCashCheckpointRow)
    const cashEntries = this.engine
      .all<CashEntryRow>('SELECT * FROM cash_entries')
      .map(mapCashEntryRow)

    const cashBalances = computeAllCashAccountBalances(
      accounts,
      events,
      checkpoints,
      cashEntries,
      effectiveAsOf
    )
    // v1.3.0: Legacy credit_cards / credit_card_statements tables stay untouched in SQLite
    // for backup compatibility, but live cash metrics & shortfalls include non-card obligations only.
    const payments = this.listPayments().filter(
      (p) => p.targetKind === 'obligation_instance' && p.paidAt.slice(0, 10) <= effectiveAsOf
    )
    const recurringObligations = this.listRecurringObligations({ includeInactive: true })
    const obligationInstances = this.listObligationInstancesWithRemaining({
      asOfDate: effectiveAsOf
    })

    // Enrich fxRates with cross-triangulated `${ccy}/${baseCurrency}` pairs via accounting.ts
    // before delegating all cash-metric & shortfall math to shared/engine/obligations.ts (single source of truth).
    const currencies = new Set<CurrencyCode>()
    for (const b of cashBalances) currencies.add(b.currency)
    for (const o of recurringObligations) currencies.add(o.currency)
    for (const inst of obligationInstances) currencies.add(inst.currency)
    for (const ccy of currencies) {
      if (ccy === baseCurrency) continue
      const pair = `${ccy}/${baseCurrency}`
      if (fxRates[pair] === undefined) {
        const resolved = resolveFxMapMicros(ccy, baseCurrency, fxRates)
        if (resolved !== null) {
          fxRates[pair] = resolved
        }
      }
    }

    const summary = computeCashMetricsAndShortfalls({
      cashBalances,
      cards: [],
      statements: [],
      payments,
      allocations: [],
      recurringObligations,
      obligationInstances,
      asOfDate: effectiveAsOf,
      windowDays: effectiveWindow,
      fxRates,
      baseCurrency
    })

    // Also inspect freshness of every FX leg used by active mandatory obligations (4-day window)
    const fxLegMeta = new Map<string, { quoteDate: string; manual: boolean }>()
    const todayIso = this.getTodayIso()
    if (effectiveAsOf < todayIso) {
      const histRows = this.engine.all<{
        pair: string
        rate_date: string
        observed_at: string | null
        first_available_at: string | null
        is_manual: number
      }>(
        `SELECT pair, rate_date, observed_at, first_available_at, is_manual
         FROM fx_history
         WHERE rate_date <= ?
         ORDER BY rate_date DESC, first_available_at DESC`,
        effectiveAsOf
      )
      for (const r of histRows) {
        if (fxLegMeta.has(r.pair)) continue
        if (r.first_available_at && this.toMarketCalendarDate(r.first_available_at) > effectiveAsOf) {
          continue
        }
        const obsDate = r.observed_at ? this.toMarketCalendarDate(r.observed_at) : r.rate_date
        fxLegMeta.set(r.pair, { quoteDate: obsDate, manual: r.is_manual === 1 })
      }
    }
    const liveFxRows = this.engine.all<{
      pair: string
      quote_at: string
      fetched_at: string | null
      manual_override_micros: number | null
    }>('SELECT pair, quote_at, fetched_at, manual_override_micros FROM fx_rates')
    for (const r of liveFxRows) {
      const d = r.quote_at ? this.toMarketCalendarDate(r.quote_at) : ''
      const fd = r.fetched_at ? this.toMarketCalendarDate(r.fetched_at) : d
      if (
        !fxLegMeta.has(r.pair) &&
        (effectiveAsOf >= todayIso || (d <= effectiveAsOf && fd <= effectiveAsOf))
      ) {
        fxLegMeta.set(r.pair, { quoteDate: d, manual: r.manual_override_micros != null })
      }
    }
    const isLegStale = (leg: { quoteDate: string; manual: boolean }): boolean => {
      if (leg.manual) return false
      if (!/^\d{4}-\d{2}-\d{2}$/.test(leg.quoteDate)) return true
      const a = Date.parse(`${leg.quoteDate}T00:00:00Z`)
      const b = Date.parse(`${effectiveAsOf}T00:00:00Z`)
      if (!Number.isFinite(a) || !Number.isFinite(b)) return true
      return Math.floor((b - a) / 86_400_000) > 4
    }
    const resolveLegsMeta = (
      ccy: CurrencyCode
    ): Array<{ quoteDate: string; manual: boolean }> | null => {
      if (ccy === baseCurrency) return []
      const direct = fxLegMeta.get(`${ccy}/${baseCurrency}`) ?? fxLegMeta.get(`${baseCurrency}/${ccy}`)
      if (direct) return [direct]
      for (const pivot of ['CNY', 'USD'] as const) {
        if (pivot === ccy || pivot === baseCurrency) continue
        const l1 = fxLegMeta.get(`${ccy}/${pivot}`) ?? fxLegMeta.get(`${pivot}/${ccy}`)
        const l2 = fxLegMeta.get(`${pivot}/${baseCurrency}`) ?? fxLegMeta.get(`${baseCurrency}/${pivot}`)
        if (l1 && l2) return [l1, l2]
      }
      return null
    }

    const staleObligationFxSet = new Set<CurrencyCode>()
    for (const [key, reservedNative] of Object.entries(summary.reservedByAccountCurrency)) {
      if (reservedNative <= 0) continue
      const sepIdx = key.lastIndexOf(':')
      if (sepIdx <= 0) continue
      const ccy = key.slice(sepIdx + 1) as CurrencyCode
      if (ccy === baseCurrency) continue
      const legs = resolveLegsMeta(ccy)
      if (legs && legs.some(isLegStale)) {
        staleObligationFxSet.add(ccy)
      }
    }

    const missingObligationFxCurrencies = summary.missingObligationFxCurrencies ?? []
    const staleObligationFxCurrencies = Array.from(staleObligationFxSet).sort()
    const obligationFxComplete =
      summary.obligationFxComplete !== false &&
      missingObligationFxCurrencies.length === 0 &&
      staleObligationFxCurrencies.length === 0

    return {
      ...summary,
      obligationFxComplete,
      personalRealInvestableBaseMinor: obligationFxComplete
        ? (summary.personalRealInvestableBaseMinor ?? summary.familyRealInvestableBaseMinor)
        : null,
      mandatoryReservedBaseMinorNullable: obligationFxComplete
        ? (summary.mandatoryReservedBaseMinorNullable ?? summary.totalMandatoryReservedBaseMinor)
        : null,
      ...(missingObligationFxCurrencies.length > 0 ? { missingObligationFxCurrencies } : {}),
      ...(staleObligationFxCurrencies.length > 0 ? { staleObligationFxCurrencies } : {}),
      missingFxCurrencies: summary.missingFxCurrencies ?? []
    }
  }
}
