// Pure SQLite row interfaces, deterministic row mappers, and shared repository utilities
// extracted from `portfolioRepo.ts` for Gildstep v1.6.0 modularization.

import { tShared, type AppLocale } from '../../../shared/i18n/core'
import { getAppLocale } from '../../../shared/i18n/locale'
import type { SqliteEngine } from '../engine'
import {
  ACCOUNT_TYPES,
  ALL_GROUP_SCOPE_KEY,
  type AccountRecord,
  type AccountType,
  type AssetClass,
  type AssetRecord,
  type AssetTaxonomyAssignmentRecord,
  type BenchmarkDefinitionRecord,
  type BenchmarkKind,
  type BenchmarkPointRecord,
  type BenchmarkRebalanceFreq,
  type CalibrationEntryRecord,
  type CardStatementRecord,
  type CashCheckpointRecord,
  type CashEntryRecord,
  type CreditCardRecord,
  type CurrencyCode,
  type FundDisclosureHolding,
  type FundDisclosureRecord,
  type FundWeightDenominator,
  type FxRateRecord,
  type ImportFeeHandling,
  type ImportRuleMatchField,
  type ImportRuleMatchOperator,
  type ImportRuleRecord,
  type IncomeAnnouncementKind,
  type IncomeAnnouncementRecord,
  type InstrumentRecord,
  type IntelFeedSourceRecord,
  type IntelRegion,
  type IntelSourceKind,
  type KolHoldingItem,
  type KolPortfolioRecord,
  type KolSourceKind,
  type LedgerEventRecord,
  type Market,
  type ObligationInstanceRecord,
  type PortfolioGroupRecord,
  type PortfolioSnapshotRecord,
  type PositionEntryRecord,
  type PriceObservationRecord,
  type PriceObservationType,
  type PriceUnit,
  type QuoteCacheRecord,
  type RebalanceTargetLevel,
  type RebalanceTargetRecord,
  type RecurringObligationRecord,
  type RepaymentPaymentRecord,
  type TaxonomyDimensionRecord,
  type TaxonomyKind,
  type TaxonomyNodeRecord,
  type TradeJournalRecord,
  type ViewScope
} from '../../../shared/types/domain'
import { MoneyMathError } from '../../../shared/engine/money'
import { LedgerEngineError, type ScopeFilter } from '../../../shared/engine/ledger'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import { localizeBenchmark } from '../../../shared/engine/analytics'
import { BUILTIN_TAXONOMY_DIMENSIONS, BUILTIN_TAXONOMY_NODES } from '../../../shared/engine/taxonomy'
import { SEC_13F_WEIGHT_SCOPE_NOTE, getBuiltinIntelFeeds } from '../../../shared/engine/intel'
import { DbEngineError } from '../engine'

// ---------------------------------------------------------------------------
// Exported Full-Ledger Row DTO (Invariant:) & Shared Constants / Utilities
// ---------------------------------------------------------------------------

export interface ExportedLedgerLegRow {
  eventId: string
  eventDate: string
  seqInDay: number
  eventType: LedgerEventRecord['eventType']
  source: LedgerEventRecord['source']
  reversesEventId: string | null
  transferPairId: string | null
  legKind: 'position' | 'cash' | 'cash_checkpoint' | 'calibration' | 'event_only'
  legId: string | null
  accountId: string | null
  accountName: string | null
  groupIdSnapshot: string | null
  includeInInvestmentSnapshot: boolean | null
  assetId: string | null
  assetSymbol: string | null
  assetName: string | null
  currency: CurrencyCode | null
  quantityDeltaScaled: number | null
  unitPriceScaled: number | null
  grossAmountMinor: number | null
  feeMinor: number | null
  taxMinor: number | null
  cashDeltaMinor: number | null
  cashEntryRole: CashEntryRecord['entryRole'] | null
  txFxRateMicros: number | null
  baseAmountMinor: number | null
  pendingStatus: PositionEntryRecord['pendingStatus'] | null
  checkpointObservedTotalMinor: number | null
  checkpointFrozenMinor: number | null
  calibrationEntryKind: CalibrationEntryRecord['entryKind'] | null
  calibrationObservedBalanceMinor: number | null
  calibrationPrincipalCostMinor: number | null
  institutionCode: string | null
  externalAccountRef: string | null
  externalTxId: string | null
  note: string | null
  createdAt: string
}

export interface LedgerDataSnapshot {
  accounts: AccountRecord[]
  assets: AssetRecord[]
  events: LedgerEventRecord[]
  positionEntries: PositionEntryRecord[]
  cashEntries: CashEntryRecord[]
  cashCheckpoints: CashCheckpointRecord[]
  calibrationEntries: CalibrationEntryRecord[]
  quotes: QuoteCacheRecord[]
  fxRates: FxRateRecord[]
  fxRecordMap: Record<string, number>
  fxRateMap: Map<string, FxRateRecord>
}

export const POSITION_PRICED_EVENT_TYPES: ReadonlySet<LedgerEventRecord['eventType']> = new Set([
  'BUY',
  'SELL',
  'DRIP',
  'SPLIT',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'FUND_SUBSCRIBE_PENDING'
])

export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }
  return chunks
}

export function compareIsoTimestamps(a: string, b: string): number {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    return ta < tb ? -1 : ta > tb ? 1 : 0
  }
  return a.localeCompare(b)
}

export function translateEngineError(err: unknown): never {
  if (err instanceof DbEngineError) throw err
  if (err instanceof LedgerEngineError) {
    throw new DbEngineError(err.code, err.message, err)
  }
  if (err instanceof MoneyMathError) {
    const code = err.code === 'OVERSELL_ERROR' ? 'OVERSELL_ERROR' : 'VALIDATION_ERROR'
    throw new DbEngineError(code, err.message, err)
  }
  throw err
}

export function toMarketCalendarDate(isoTimestamp: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoTimestamp)) return isoTimestamp
  const ms = Date.parse(isoTimestamp)
  if (!Number.isFinite(ms)) return isoTimestamp.slice(0, 10)
  return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai')
}

export function resolveAnalyticsScope(input?: {
  scope?: ViewScope
  groupScopeKey?: string
  groupId?: string | null
}): ScopeFilter {
  const scope: ViewScope = input?.scope ?? 'investment'
  const rawGroup = input?.groupScopeKey ?? input?.groupId ?? ALL_GROUP_SCOPE_KEY
  const groupScopeKey =
    rawGroup && rawGroup.trim().length > 0 ? rawGroup.trim() : ALL_GROUP_SCOPE_KEY
  return { scope, groupScopeKey }
}

export function pickBestObservationForDate(
  rows: readonly PriceObservationRow[]
): PriceObservationRow | null {
  if (rows.length === 0) return null
  const rank = (pt: PriceObservationType): number => {
    switch (pt) {
      case 'manual':
        return 4
      case 'official_nav':
        return 3
      case 'close':
        return 2
      case 'spot':
        return 1
    }
  }
  let best = rows[0]
  for (let i = 1; i < rows.length; i += 1) {
    const cur = rows[i]
    const rDiff = rank(cur.price_type) - rank(best.price_type)
    if (
      rDiff > 0 ||
      (rDiff === 0 && compareIsoTimestamps(cur.first_available_at, best.first_available_at) > 0)
    ) {
      best = cur
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// SQLite Row Interfaces
// ---------------------------------------------------------------------------

export interface GroupRow {
  id: string
  name: string
  scope: PortfolioGroupRecord['scope']
  color: string
  sort_order: number
  is_default: number
}

export interface AccountRow {
  id: string
  name: string
  institution: string
  account_type: string
  default_currency: CurrencyCode
  is_liquid_cash: number
  include_in_investment: number
  group_id: string
  notes: string | null
  archived: number
}

export interface AssetRow {
  id: string
  symbol: string
  market: AssetRecord['market']
  asset_class: AssetRecord['assetClass']
  name: string
  currency: CurrencyCode
  price_unit: AssetRecord['priceUnit']
  quote_mode: AssetRecord['quoteMode']
  tracking_mode: AssetRecord['trackingMode']
  lot_size_scaled: number
  allow_fractional: number
  min_trade_minor: number
  default_fee_bps: number
  include_in_investment: number
  account_id: string
  group_id: string | null
  instrument_id?: string | null
  metadata_json: string | null
  archived: number
}

export interface InstrumentRow {
  id: string
  canonical_key: string
  market: Market
  symbol: string
  name: string
  currency: CurrencyCode
  price_unit: PriceUnit
  asset_class: AssetClass
  created_at: string
  updated_at: string
}

export interface PriceObservationRow {
  id: string
  instrument_id: string
  trade_date: string
  observed_at: string
  first_available_at: string
  price_scaled: number
  prev_close_scaled: number | null
  currency: CurrencyCode
  price_unit: PriceUnit
  price_type: PriceObservationType
  source: string
  is_stale: number
  is_manual: number
  created_at: string
}

export interface ImportRuleRow {
  id: string
  name: string
  enabled: number
  priority: number
  institution_filter: string | null
  match_field: ImportRuleMatchField
  match_operator: ImportRuleMatchOperator
  pattern: string
  action_event_type: LedgerEventRecord['eventType'] | null
  action_account_id: string | null
  action_fee_handling: ImportFeeHandling
  action_fee_bps: number | null
  action_note_append: string | null
  version: number
  created_at: string
  updated_at: string
}

export interface CheckinBatchRow {
  id: string
  idempotency_key: string
  as_of_date: string
  result_json: string
  created_at: string
}

export interface BenchmarkDefinitionRow {
  id: string
  code: string
  name: string
  kind: BenchmarkKind
  currency: CurrencyCode
  price_unit: PriceUnit
  symbol: string | null
  market: Market | null
  provider_source: string
  license_note: string
  blend_components_json: string | null
  rebalance_freq: BenchmarkRebalanceFreq
  is_builtin: number
  active: number
  created_at: string
  updated_at: string
}

export interface BenchmarkPointRow {
  benchmark_id: string
  point_date: string
  value_scaled: number
  currency: CurrencyCode
  source: string
  is_manual: number
  first_available_at: string
}

export interface LedgerEventRow {
  id: string
  event_type: LedgerEventRecord['eventType']
  event_date: string
  seq_in_day: number
  reverses_event_id: string | null
  transfer_pair_id: string | null
  related_event_id?: string | null
  is_special_distribution?: number
  tax_unknown?: number
  source: LedgerEventRecord['source']
  institution_code: string | null
  external_account_ref: string | null
  external_tx_id: string | null
  content_fingerprint: string
  note: string | null
  created_at: string
}

export interface IncomeAnnouncementRow {
  id: string
  asset_id: string
  instrument_id: string | null
  kind: IncomeAnnouncementKind
  ex_date: string | null
  pay_date: string
  per_unit_gross_scaled: number | null
  estimated_total_gross_minor: number
  currency: CurrencyCode
  is_special: number
  source: string
  note: string | null
  created_at: string
}

export interface TaxonomyDimensionRow {
  id: string
  code: string
  name: string
  kind: TaxonomyKind
  description: string | null
  is_builtin: number
  sort_order: number
  created_at: string
  updated_at: string
}

export interface TaxonomyNodeRow {
  id: string
  dimension_id: string
  parent_id: string | null
  code: string
  name: string
  color: string
  sort_order: number
}

export interface AssetTaxonomyAssignmentRow {
  id: string
  asset_id: string
  dimension_id: string
  node_id: string
  weight_bps: number
  effective_date: string
  created_at: string
}

export interface FundDisclosureRow {
  id: string
  instrument_id: string | null
  fund_symbol: string
  fund_name: string
  report_period: string
  disclosed_at: string
  template_version: string
  weight_denominator: FundWeightDenominator
  coverage_bps: number
  source_url: string | null
  source_name: string
  holdings_json: string
  created_at: string
}

export interface PositionEntryRow {
  id: string
  event_id: string
  asset_id: string
  account_id: string
  group_id_snapshot: string
  include_in_investment_snapshot: number
  quantity_delta_scaled: number
  unit_price_scaled: number
  gross_amount_minor: number
  fee_minor: number
  tax_minor: number
  currency: CurrencyCode
  tx_fx_rate_micros: number
  base_amount_minor: number
  cost_basis_override_minor: number | null
  split_ratio_micros?: number | null
  pending_status: PositionEntryRecord['pendingStatus']
}

export interface CashEntryRow {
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

export interface CashCheckpointRow {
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

export interface CalibrationEntryRow {
  id: string
  event_id: string
  asset_id: string
  entry_kind: CalibrationEntryRecord['entryKind']
  observed_date: string
  seq_in_day: number
  observed_balance_minor: number
  principal_cost_minor: number
  linked_cash_account_id: string | null
  note: string | null
}

export interface JournalRow {
  id: string
  event_id: string
  thesis: string
  strategy_tag: string | null
  emotion_tag: string | null
  target_price_scaled: number | null
  stop_loss_price_scaled: number | null
  review_notes: string | null
  reviewed_at: string | null
}

export interface QuoteRow {
  asset_id: string
  official_price_scaled: number
  prev_close_scaled: number | null
  change_bps: number | null
  currency: CurrencyCode
  price_unit: QuoteCacheRecord['priceUnit']
  quote_at: string
  fetched_at: string
  nav_date: string | null
  source: string
  manual_override_price_scaled: number | null
  manual_override_at: string | null
  asset_market?: Market | null
  obs_price_type?: QuoteCacheRecord['priceType']
  obs_is_stale?: number | null
  obs_observed_at?: string | null
}

export interface FxRow {
  pair: string
  rate_micros: number
  quote_at: string
  fetched_at: string
  source: string
  manual_override_micros: number | null
}

export interface SnapshotRow {
  id: string
  scope: ViewScope
  group_scope_key: string
  snapshot_date: string
  base_currency: CurrencyCode
  version: number
  valuation_as_of: string
  total_assets_minor: number
  total_liabilities_minor: number
  net_worth_minor: number
  bod_external_cashflow_minor: number
  nav_unit_micros: number | null
  recalc_dirty: number
  valuation_audit_json: string | null
}

export interface RebalanceTargetRow {
  id: string
  group_scope_key: string
  target_level: RebalanceTargetLevel
  template_name: string | null
  target_weights_json: string
  drift_threshold_bps: number
  min_trade_minor: number
  updated_at: string
}

export interface CardRow {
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

export interface StatementRow {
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

export interface PaymentRow {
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

export interface AllocationRow {
  payment_id: string
  statement_id: string
  allocated_minor: number
}

export interface RecurringRow {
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

export interface InstanceRow {
  id: string
  obligation_id: string
  cycle_key: string
  due_date: string
  expected_amount_minor: number
  currency: CurrencyCode
  linked_cash_account_id_snapshot: string
  status: ObligationInstanceRecord['status']
}

export interface IntelFeedRow {
  id: string
  name: string
  url: string
  kind: IntelSourceKind
  region: IntelRegion
  license_note: string
  is_builtin: number
  enabled: number
  etag: string | null
  last_modified: string | null
  last_success_at: string | null
  paused_until: string | null
  last_error: string | null
  created_at: string
}

export interface IntelItemCacheRow {
  id: string
  feed_id: string
  feed_name: string
  region: IntelRegion
  title: string
  summary_text: string
  link_url: string
  published_at: string
  fetched_at: string
}

export interface KolPortfolioRow {
  id: string
  name: string
  source_kind: KolSourceKind
  cik: string | null
  report_period: string | null
  accession_no: string | null
  amendment_type: string | null
  disclosed_at: string
  weight_scope_note: string
  source_url: string | null
  holdings_json: string
  created_at: string
  updated_at: string
}

// ---------------------------------------------------------------------------
// Deterministic Row Mappers
// ---------------------------------------------------------------------------

export function mapGroupRow(r: GroupRow): PortfolioGroupRecord {
  const key = r.id === 'grp-default-invest' ? 'taxonomy:defaultGroup'
    : r.id === 'grp-family-assets' ? 'taxonomy:otherAssets' : null
  return {
    id: r.id,
    name: key && r.name === tShared('zh-CN', key) ? tShared(getAppLocale(), key) : r.name,
    scope: r.scope,
    color: r.color,
    sortOrder: r.sort_order,
    isDefault: Number(r.is_default) === 1
  }
}

export function mapAccountRow(r: AccountRow): AccountRecord {
  const accountType: AccountType = (ACCOUNT_TYPES as readonly string[]).includes(r.account_type)
    ? (r.account_type as AccountType)
    : 'other'
  return {
    id: r.id,
    name: r.name,
    institution: r.institution,
    accountType,
    defaultCurrency: r.default_currency,
    isLiquidCash: Number(r.is_liquid_cash) === 1,
    includeInInvestment: Number(r.include_in_investment) === 1,
    groupId: r.group_id,
    notes: r.notes,
    archived: Number(r.archived) === 1
  }
}

export function mapAssetRow(r: AssetRow): AssetRecord {
  return {
    id: r.id,
    symbol: r.symbol,
    market: r.market,
    assetClass: r.asset_class,
    name: r.name,
    currency: r.currency,
    priceUnit: r.price_unit,
    quoteMode: r.quote_mode,
    trackingMode: r.tracking_mode,
    lotSizeScaled: r.lot_size_scaled,
    allowFractional: Number(r.allow_fractional) === 1,
    minTradeMinor: r.min_trade_minor,
    defaultFeeBps: r.default_fee_bps,
    includeInInvestment: Number(r.include_in_investment) === 1,
    accountId: r.account_id,
    groupId: r.group_id,
    instrumentId: r.instrument_id ?? null,
    metadataJson: r.metadata_json,
    archived: Number(r.archived) === 1
  }
}

export function mapInstrumentRow(r: InstrumentRow): InstrumentRecord {
  return {
    id: r.id,
    canonicalKey: r.canonical_key,
    market: r.market,
    symbol: r.symbol,
    name: r.name,
    currency: r.currency,
    priceUnit: r.price_unit,
    assetClass: r.asset_class,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function mapPriceObservationRow(r: PriceObservationRow): PriceObservationRecord {
  return {
    id: r.id,
    instrumentId: r.instrument_id,
    tradeDate: r.trade_date,
    observedAt: r.observed_at,
    firstAvailableAt: r.first_available_at,
    priceScaled: r.price_scaled,
    prevCloseScaled: r.prev_close_scaled,
    currency: r.currency,
    priceUnit: r.price_unit,
    priceType: r.price_type,
    source: r.source,
    isStale: Number(r.is_stale) === 1,
    isManual: Number(r.is_manual) === 1,
    createdAt: r.created_at
  }
}

export function mapImportRuleRow(r: ImportRuleRow): ImportRuleRecord {
  return {
    id: r.id,
    name: r.name,
    enabled: Number(r.enabled) === 1,
    priority: r.priority,
    institutionFilter: r.institution_filter,
    matchField: r.match_field,
    matchOperator: r.match_operator,
    pattern: r.pattern,
    actionEventType: r.action_event_type,
    actionAccountId: r.action_account_id,
    actionFeeHandling: r.action_fee_handling,
    actionFeeBps: r.action_fee_bps,
    actionNoteAppend: r.action_note_append,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function mapBenchmarkDefinitionRow(r: BenchmarkDefinitionRow): BenchmarkDefinitionRecord {
  return localizeBenchmark({
    id: r.id,
    code: r.code,
    name: r.name,
    kind: r.kind,
    currency: r.currency,
    priceUnit: r.price_unit,
    symbol: r.symbol,
    market: r.market,
    providerSource: r.provider_source,
    licenseNote: r.license_note,
    blendComponentsJson: r.blend_components_json,
    rebalanceFreq: r.rebalance_freq,
    isBuiltin: Number(r.is_builtin) === 1,
    active: Number(r.active) === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  })
}

export function mapBenchmarkPointRow(r: BenchmarkPointRow): BenchmarkPointRecord {
  return {
    benchmarkId: r.benchmark_id,
    pointDate: r.point_date,
    valueScaled: r.value_scaled,
    currency: r.currency,
    source: r.source,
    isManual: Number(r.is_manual) === 1,
    firstAvailableAt: r.first_available_at
  }
}

export function mapEventRow(r: LedgerEventRow): LedgerEventRecord {
  return {
    id: r.id,
    eventType: r.event_type,
    eventDate: r.event_date,
    seqInDay: r.seq_in_day,
    reversesEventId: r.reverses_event_id,
    transferPairId: r.transfer_pair_id,
    relatedEventId: r.related_event_id ?? null,
    isSpecialDistribution: Number(r.is_special_distribution ?? 0) === 1,
    taxUnknown: Number(r.tax_unknown ?? 0) === 1,
    source: r.source,
    institutionCode: r.institution_code,
    externalAccountRef: r.external_account_ref,
    externalTxId: r.external_tx_id,
    contentFingerprint: r.content_fingerprint,
    note: r.note,
    createdAt: r.created_at
  }
}

export function mapIncomeAnnouncementRow(r: IncomeAnnouncementRow): IncomeAnnouncementRecord {
  return {
    id: r.id,
    assetId: r.asset_id,
    instrumentId: r.instrument_id,
    kind: r.kind,
    exDate: r.ex_date,
    payDate: r.pay_date,
    perUnitGrossScaled: r.per_unit_gross_scaled,
    estimatedTotalGrossMinor: r.estimated_total_gross_minor,
    currency: r.currency,
    isSpecial: Number(r.is_special) === 1,
    source: r.source,
    note: r.note,
    createdAt: r.created_at
  }
}

// Only translate pristine built-in metadata. Keep edited labels and all persistent IDs intact.
export function mapTaxonomyDimensionRow(r: TaxonomyDimensionRow): TaxonomyDimensionRecord {
  const original = Number(r.is_builtin) === 1
    ? BUILTIN_TAXONOMY_DIMENSIONS.find((d) => d.id === r.id)
    : undefined
  return {
    id: r.id,
    code: r.code,
    name: original && r.name === original.name ? tShared(getAppLocale(), 'demo:' + r.id) : r.name,
    kind: r.kind,
    description: original && r.description === original.description
      ? tShared(getAppLocale(), 'demo:' + r.id + 'Description')
      : r.description,
    isBuiltin: Number(r.is_builtin) === 1,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function mapTaxonomyNodeRow(r: TaxonomyNodeRow): TaxonomyNodeRecord {
  const original = BUILTIN_TAXONOMY_NODES.find((n) => n.id === r.id && n.dimensionId === r.dimension_id)
  return {
    id: r.id,
    dimensionId: r.dimension_id,
    parentId: r.parent_id,
    code: r.code,
    name: original && r.name === original.name ? tShared(getAppLocale(), 'demo:' + r.id) : r.name,
    color: r.color,
    sortOrder: r.sort_order
  }
}

export function mapAssetTaxonomyAssignmentRow(
  r: AssetTaxonomyAssignmentRow
): AssetTaxonomyAssignmentRecord {
  return {
    id: r.id,
    assetId: r.asset_id,
    dimensionId: r.dimension_id,
    nodeId: r.node_id,
    weightBps: r.weight_bps,
    effectiveDate: r.effective_date,
    createdAt: r.created_at
  }
}

export function mapFundDisclosureRow(r: FundDisclosureRow): FundDisclosureRecord {
  let holdings: FundDisclosureHolding[] = []
  try {
    const parsed = JSON.parse(r.holdings_json)
    if (Array.isArray(parsed)) {
      holdings = parsed as FundDisclosureHolding[]
    }
  } catch {
    holdings = []
  }
  return {
    id: r.id,
    instrumentId: r.instrument_id,
    fundSymbol: r.fund_symbol,
    fundName: r.fund_name,
    reportPeriod: r.report_period,
    disclosedAt: r.disclosed_at,
    templateVersion: r.template_version,
    weightDenominator: r.weight_denominator,
    coverageBps: r.coverage_bps,
    sourceUrl: r.source_url,
    sourceName: r.source_name,
    holdings,
    createdAt: r.created_at
  }
}

export function mapPositionEntryRow(r: PositionEntryRow): PositionEntryRecord {
  return {
    id: r.id,
    eventId: r.event_id,
    assetId: r.asset_id,
    accountId: r.account_id,
    groupIdSnapshot: r.group_id_snapshot,
    includeInInvestmentSnapshot: Number(r.include_in_investment_snapshot) === 1,
    quantityDeltaScaled: r.quantity_delta_scaled,
    unitPriceScaled: r.unit_price_scaled,
    grossAmountMinor: r.gross_amount_minor,
    feeMinor: r.fee_minor,
    taxMinor: r.tax_minor,
    currency: r.currency,
    txFxRateMicros: r.tx_fx_rate_micros,
    baseAmountMinor: r.base_amount_minor,
    costBasisOverrideMinor: r.cost_basis_override_minor,
    splitRatioMicros: r.split_ratio_micros ?? null,
    pendingStatus: r.pending_status
  }
}

export function mapCashEntryRow(r: CashEntryRow): CashEntryRecord {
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

export function mapCashCheckpointRow(r: CashCheckpointRow): CashCheckpointRecord {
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

export function mapCalibrationRow(r: CalibrationEntryRow): CalibrationEntryRecord {
  return {
    id: r.id,
    eventId: r.event_id,
    assetId: r.asset_id,
    entryKind: r.entry_kind,
    observedDate: r.observed_date,
    seqInDay: r.seq_in_day,
    observedBalanceMinor: r.observed_balance_minor,
    principalCostMinor: r.principal_cost_minor,
    linkedCashAccountId: r.linked_cash_account_id,
    note: r.note
  }
}

export function mapJournalRow(r: JournalRow): TradeJournalRecord {
  return {
    id: r.id,
    eventId: r.event_id,
    thesis: r.thesis,
    strategyTag: r.strategy_tag,
    emotionTag: r.emotion_tag,
    targetPriceScaled: r.target_price_scaled,
    stopLossPriceScaled: r.stop_loss_price_scaled,
    reviewNotes: r.review_notes,
    reviewedAt: r.reviewed_at
  }
}

const QUOTE_STALE_DEFAULT_MS = 7 * 86_400_000
const QUOTE_STALE_OTC_FUND_MS = 10 * 86_400_000

function parseQuoteTimestampMs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T16:00:00Z` : trimmed
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

export function readQuotesCacheWithObservations(
  engine: Pick<SqliteEngine, 'all'>,
  nowMs: number,
  assetId?: string
): QuoteCacheRecord[] {
  const baseSql = `WITH latest_obs AS (
      SELECT
        instrument_id,
        price_type,
        is_stale,
        observed_at,
        ROW_NUMBER() OVER (
          PARTITION BY instrument_id
          ORDER BY
            CASE WHEN price_type = 'manual' THEN 1 ELSE 0 END ASC,
            observed_at DESC,
            first_available_at DESC,
            created_at DESC
        ) AS rn
      FROM price_observations
    )
    SELECT
      q.*,
      a.market AS asset_market,
      lo.price_type AS obs_price_type,
      lo.is_stale AS obs_is_stale,
      lo.observed_at AS obs_observed_at
    FROM quotes_cache q
    LEFT JOIN assets a ON a.id = q.asset_id
    LEFT JOIN latest_obs lo ON lo.instrument_id = a.instrument_id AND lo.rn = 1`
  const rows = assetId
    ? engine.all<QuoteRow>(`${baseSql} WHERE q.asset_id = ?`, assetId)
    : engine.all<QuoteRow>(`${baseSql} ORDER BY q.asset_id ASC`)
  return rows.map((row) => mapQuoteRow(row, nowMs))
}

export function mapQuoteRow(r: QuoteRow, nowMs?: number): QuoteCacheRecord {
  const hasManualOverride =
    r.manual_override_price_scaled !== null && r.manual_override_price_scaled > 0
  const isManualSource = r.source === 'manual'
  const priceType: QuoteCacheRecord['priceType'] = hasManualOverride
    ? 'manual'
    : (r.obs_price_type ?? (r.nav_date ? 'official_nav' : isManualSource ? 'manual' : null))

  let isStale = false
  if (!hasManualOverride && !isManualSource) {
    if (Number(r.obs_is_stale) === 1) {
      isStale = true
    } else if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      const observedMs =
        r.asset_market === 'CN_OTC_FUND' && r.nav_date
          ? (parseQuoteTimestampMs(r.nav_date) ??
            parseQuoteTimestampMs(r.obs_observed_at) ??
            parseQuoteTimestampMs(r.quote_at))
          : (parseQuoteTimestampMs(r.obs_observed_at) ?? parseQuoteTimestampMs(r.quote_at))
      if (observedMs !== null) {
        const thresholdMs =
          r.asset_market === 'CN_OTC_FUND' || priceType === 'official_nav'
            ? QUOTE_STALE_OTC_FUND_MS
            : QUOTE_STALE_DEFAULT_MS
        isStale = nowMs - observedMs > thresholdMs
      }
    }
  }

  return {
    assetId: r.asset_id,
    officialPriceScaled: r.official_price_scaled,
    prevCloseScaled: r.prev_close_scaled,
    changeBps: r.change_bps,
    currency: r.currency,
    priceUnit: r.price_unit,
    quoteAt: r.quote_at,
    fetchedAt: r.fetched_at,
    navDate: r.nav_date,
    source: r.source,
    priceType,
    isStale,
    manualOverridePriceScaled: r.manual_override_price_scaled,
    manualOverrideAt: r.manual_override_at
  }
}

export function mapFxRow(r: FxRow): FxRateRecord {
  return {
    pair: r.pair,
    rateMicros: r.rate_micros,
    quoteAt: r.quote_at,
    fetchedAt: r.fetched_at,
    source: r.source,
    manualOverrideMicros: r.manual_override_micros
  }
}

export function mapSnapshotRow(r: SnapshotRow): PortfolioSnapshotRecord {
  return {
    id: r.id,
    scope: r.scope,
    groupScopeKey: r.group_scope_key,
    snapshotDate: r.snapshot_date,
    baseCurrency: r.base_currency,
    version: r.version,
    valuationAsOf: r.valuation_as_of,
    totalAssetsMinor: r.total_assets_minor,
    totalLiabilitiesMinor: r.total_liabilities_minor,
    netWorthMinor: r.net_worth_minor,
    bodExternalCashflowMinor: r.bod_external_cashflow_minor,
    navUnitMicros: r.nav_unit_micros,
    recalcDirty: Number(r.recalc_dirty) === 1,
    valuationAuditJson: r.valuation_audit_json
  }
}

export function mapRebalanceTargetRow(r: RebalanceTargetRow): RebalanceTargetRecord {
  return {
    id: r.id,
    groupScopeKey: r.group_scope_key,
    targetLevel: r.target_level,
    templateName: r.template_name,
    targetWeightsJson: r.target_weights_json,
    driftThresholdBps: r.drift_threshold_bps,
    minTradeMinor: r.min_trade_minor,
    updatedAt: r.updated_at
  }
}

export function mapCardRow(r: CardRow): CreditCardRecord {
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

export function mapIntelFeedRow(row: IntelFeedRow): IntelFeedSourceRecord {
  const original = Number(row.is_builtin) === 1
    ? getBuiltinIntelFeeds('zh-CN').find((f) => f.id === row.id) : undefined
  const localized = original ? getBuiltinIntelFeeds().find((f) => f.id === row.id) : undefined
  return {
    id: row.id,
    name: localized && row.name === original?.name ? localized.name : row.name,
    url: row.url,
    kind: row.kind,
    region: row.region,
    licenseNote: localized && row.license_note === original?.licenseNote
      ? localized.licenseNote : row.license_note,
    isBuiltin: Number(row.is_builtin) === 1,
    enabled: Number(row.enabled) === 1,
    etag: row.etag,
    lastModified: row.last_modified,
    lastSuccessAt: row.last_success_at,
    pausedUntil: row.paused_until,
    lastError: row.last_error,
    createdAt: row.created_at
  }
}

export function mapKolPortfolioRow(row: KolPortfolioRow): KolPortfolioRecord {
  let holdings: KolHoldingItem[] = []
  try {
    const parsed = JSON.parse(row.holdings_json)
    if (Array.isArray(parsed)) {
      holdings = parsed as KolHoldingItem[]
    }
  } catch {
    holdings = []
  }
  // Keep stored filing metadata language-independent. Localize only known built-in annotations.
  const locale = getAppLocale()
  let weightScopeNote = row.weight_scope_note
  if (row.source_kind === 'sec_13f') {
    if (weightScopeNote === SEC_13F_WEIGHT_SCOPE_NOTE) {
      weightScopeNote = tShared(locale, 'market:weightScope')
    } else if (weightScopeNote === tShared('zh-CN', 'market:notice13f')) {
      weightScopeNote = tShared(locale, 'market:notice13f')
    }
    const optionNote = tShared('zh-CN', 'market:options13f')
    holdings = holdings.map((holding) => holding?.weightNote === optionNote
      ? { ...holding, weightNote: tShared(locale, 'market:options13f') }
      : holding
    )
  } else if (weightScopeNote === tShared('zh-CN', 'backend:userTemplate')) {
    weightScopeNote = tShared(locale, 'backend:userTemplate')
  }
  return {
    id: row.id,
    name: row.name,
    sourceKind: row.source_kind,
    cik: row.cik,
    reportPeriod: row.report_period,
    accessionNo: row.accession_no,
    amendmentType: row.amendment_type,
    disclosedAt: row.disclosed_at,
    weightScopeNote,
    sourceUrl: row.source_url,
    holdings,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

// ---------------------------------------------------------------------------
// Share-Card Display Labels & Colors
// ---------------------------------------------------------------------------

export function getShareCardClassLabels(locale: AppLocale): Readonly<Record<AssetClass, string>> {
  return {
    equity_cn: tShared(locale, 'backend:classMainland'),
    equity_hk: tShared(locale, 'backend:classHk'),
    equity_us: tShared(locale, 'backend:classUs'),
    equity_global: tShared(locale, 'backend:classGlobal'),
    etf: tShared(locale, 'backend:classListedEtf'),
    mutual_fund: tShared(locale, 'backend:classMutualFund'),
    cash: tShared(locale, 'backend:shareCash'),
    fixed_income: tShared(locale, 'backend:shareFixedIncome'),
    gold: tShared(locale, 'backend:classGold'),
    crypto: tShared(locale, 'backend:shareCrypto'),
    bank_wealth: tShared(locale, 'backend:classBank'),
    real_estate: tShared(locale, 'backend:classRealEstate'),
    liability: tShared(locale, 'backend:classDebt'),
    other: tShared(locale, 'backend:classOther')
  }
}

export const SHARE_CARD_CLASS_COLORS: Readonly<Record<AssetClass, string>> = {
  equity_cn: '#2563EB',
  equity_hk: '#0D9488',
  equity_us: '#4F46E5',
  equity_global: '#0284C7',
  etf: '#3B82F6',
  mutual_fund: '#6366F1',
  cash: '#10B981',
  fixed_income: '#059669',
  gold: '#D97706',
  crypto: '#7C3AED',
  bank_wealth: '#14B8A6',
  real_estate: '#64748B',
  liability: '#DC2626',
  other: '#94A3B8'
}
