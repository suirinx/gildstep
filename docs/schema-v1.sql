-- =============================================================================
-- Gildstep (星阶) v1.0.0 — Canonical Cross-Platform SQLite Schema (schemaVersion = 1)
-- =============================================================================
-- Single Source of Truth for:
--   - Desktop (Electron 45 / Node node:sqlite): %APPDATA%\Gildstep\data\gildstep.db
--   - Android (Kotlin / SQLiteOpenHelper):      gildstep_ledger.db
--   - Rebuildable Market Cache (NEVER synced):  cache/market-cache.db / gildstep_market_cache.db
--
-- Compatibility Invariant:
--   Strictly SQLite 3.19+ compatible (Android minSdk = 26 through API 36 & Node 22+ node:sqlite).
--   Avoids SQLite 3.31+ GENERATED columns and SQLite 3.37+ STRICT table keywords.
--   WAL journal mode & PRAGMA foreign_keys = ON MUST be enabled on every connection.
--
-- Version Lock:
--   app_id                = 'io.github.suirinx.gildstep'
--   schema_version        = 1
--   sync_protocol_version = 1
--   rules_version         = 1
-- =============================================================================

-- =============================================================================
-- SECTION A: MAIN LEDGER DATABASE (gildstep.db / gildstep_ledger.db)
-- =============================================================================

PRAGMA foreign_keys = ON;

-- -----------------------------------------------------------------------------
-- A1. Vault Metadata & Device-Local Preferences (local_preferences NEVER synced)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS local_preferences (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- -----------------------------------------------------------------------------
-- A2. Core Portfolio Entities: Groups, Accounts, Instruments (8-Field), Assets
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS portfolio_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('investment', 'net_worth_only')),
  color TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  institution TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL CHECK (account_type IN (
    'bank', 'broker', 'fund_platform', 'crypto_exchange', 'credit_card', 'cash_wallet', 'other'
  )),
  default_currency TEXT NOT NULL CHECK (default_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  default_tracking_mode TEXT NOT NULL DEFAULT 'transactions_full' CHECK (default_tracking_mode IN (
    'balance_only', 'holdings_snapshot', 'transactions_full'
  )),
  is_liquid_cash INTEGER NOT NULL DEFAULT 1 CHECK (is_liquid_cash IN (0, 1)),
  include_in_investment INTEGER NOT NULL DEFAULT 1 CHECK (include_in_investment IN (0, 1)),
  group_id TEXT NOT NULL REFERENCES portfolio_groups(id),
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instruments (
  id TEXT PRIMARY KEY,
  -- Canonical 4-tuple key: "${market}:${exchange}:${asset_type}:${standard_symbol}"
  identity_key TEXT NOT NULL UNIQUE,
  -- 8-field InstrumentIdentity:
  -- (market, exchange, standard_symbol, asset_type, currency, quote_unit, trading_timezone, provider_symbol_map_json)
  market TEXT NOT NULL CHECK (market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  exchange TEXT NOT NULL,
  standard_symbol TEXT NOT NULL,
  display_symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN (
    'stock', 'etf', 'fund', 'index', 'gold', 'crypto', 'cash', 'bond', 'other'
  )),
  name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  quote_unit TEXT NOT NULL CHECK (quote_unit IN (
    'share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'
  )),
  trading_timezone TEXT NOT NULL DEFAULT 'UTC',
  provider_symbol_map_json TEXT NOT NULL DEFAULT '{}',
  asset_class TEXT NOT NULL CHECK (asset_class IN (
    'equity_cn', 'equity_hk', 'equity_us', 'equity_global', 'etf', 'mutual_fund',
    'cash', 'fixed_income', 'gold', 'crypto', 'bank_wealth', 'real_estate', 'liability', 'other'
  )),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (market != 'GOLD_CN' OR (currency = 'CNY' AND quote_unit = 'gram')),
  CHECK (market != 'GOLD_INTL' OR (currency = 'USD' AND quote_unit = 'oz'))
);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  group_id TEXT REFERENCES portfolio_groups(id),
  symbol TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  asset_class TEXT NOT NULL CHECK (asset_class IN (
    'equity_cn', 'equity_hk', 'equity_us', 'equity_global', 'etf', 'mutual_fund',
    'cash', 'fixed_income', 'gold', 'crypto', 'bank_wealth', 'real_estate', 'liability', 'other'
  )),
  name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  quote_unit TEXT NOT NULL CHECK (quote_unit IN (
    'share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'
  )),
  quote_mode TEXT NOT NULL DEFAULT 'auto' CHECK (quote_mode IN ('auto', 'manual')),
  -- Optional single-asset override of accounts.default_tracking_mode
  tracking_mode_override TEXT CHECK (
    tracking_mode_override IS NULL OR
    tracking_mode_override IN ('balance_only', 'holdings_snapshot', 'transactions_full')
  ),
  lot_size_scaled INTEGER NOT NULL DEFAULT 100000000 CHECK (lot_size_scaled > 0),
  allow_fractional INTEGER NOT NULL DEFAULT 1 CHECK (allow_fractional IN (0, 1)),
  min_trade_minor INTEGER NOT NULL DEFAULT 0 CHECK (min_trade_minor >= 0),
  default_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (default_fee_bps >= 0 AND default_fee_bps <= 10000),
  include_in_investment INTEGER NOT NULL DEFAULT 1 CHECK (include_in_investment IN (0, 1)),
  metadata_json TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (asset_class NOT IN ('real_estate', 'liability') OR include_in_investment = 0),
  CHECK (market != 'GOLD_CN' OR (currency = 'CNY' AND quote_unit = 'gram')),
  CHECK (market != 'GOLD_INTL' OR (currency = 'USD' AND quote_unit = 'oz'))
);

-- -----------------------------------------------------------------------------
-- A3. Immutable Operation Log v1 & Deterministic Materialized Ledger Tables
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ledger_operations (
  operation_id TEXT PRIMARY KEY,
  protocol_version INTEGER NOT NULL DEFAULT 1 CHECK (protocol_version = 1),
  ledger_id TEXT NOT NULL,
  key_epoch INTEGER NOT NULL DEFAULT 1 CHECK (key_epoch >= 1),
  actor_id TEXT NOT NULL,
  actor_epoch INTEGER NOT NULL DEFAULT 1 CHECK (actor_epoch >= 1),
  actor_seq INTEGER NOT NULL CHECK (actor_seq >= 1),
  dependencies_json TEXT NOT NULL DEFAULT '{}',
  -- HLC is strictly for non-economic display/LWW tie-breaking; NEVER for economic ordering.
  hlc TEXT NOT NULL,
  batch_id TEXT,
  batch_size INTEGER CHECK (batch_size IS NULL OR batch_size >= 1),
  batch_index INTEGER CHECK (batch_index IS NULL OR batch_index >= 0),
  base_version TEXT,
  -- Exchange / economic calendar date YYYY-MM-DD (separated from recorded_at_utc)
  business_date TEXT NOT NULL,
  intraday_sequence INTEGER,
  rules_version INTEGER NOT NULL DEFAULT 1 CHECK (rules_version >= 1),
  op_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  -- Canonical wire JSON using exact decimal strings for monetary/qty/price/fx values
  payload_json TEXT NOT NULL,
  recorded_at_utc TEXT NOT NULL,
  previous_hash TEXT NOT NULL,
  operation_hash TEXT NOT NULL UNIQUE,
  actor_signature_b64 TEXT NOT NULL,
  apply_status TEXT NOT NULL DEFAULT 'applied' CHECK (apply_status IN (
    'pending', 'applied', 'quarantined', 'rejected'
  )),
  quarantine_conflict_id TEXT,
  UNIQUE (actor_id, actor_epoch, actor_seq)
);

CREATE TABLE IF NOT EXISTS ledger_events (
  id TEXT PRIMARY KEY,
  source_operation_id TEXT REFERENCES ledger_operations(operation_id),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'DIVIDEND_TAX_ADJUSTMENT', 'DRIP', 'FEE', 'SPLIT',
    'TRANSFER_INTERNAL', 'TRANSFER_EXTERNAL', 'OPENING_POSITION', 'LEGACY_MATCHED',
    'DEPOSIT', 'WITHDRAW', 'CONTRIBUTION', 'REDEMPTION', 'VALUATION',
    'FUND_SUBSCRIBE_PENDING', 'FUND_SUBSCRIBE_CONFIRM', 'REPAYMENT', 'CALIBRATION',
    'REVERSAL', 'HOLDINGS_SNAPSHOT', 'CORPORATE_ACTION', 'ADJUSTMENT'
  )),
  business_date TEXT NOT NULL,
  intraday_sequence INTEGER,
  op_priority_rank INTEGER NOT NULL DEFAULT 20,
  operation_hash TEXT NOT NULL,
  recorded_at_utc TEXT NOT NULL,
  reverses_event_id TEXT REFERENCES ledger_events(id),
  batch_id TEXT,
  related_event_id TEXT REFERENCES ledger_events(id),
  is_special_distribution INTEGER NOT NULL DEFAULT 0 CHECK (is_special_distribution IN (0, 1)),
  tax_unknown INTEGER NOT NULL DEFAULT 0 CHECK (tax_unknown IN (0, 1)),
  source TEXT NOT NULL CHECK (source IN ('manual', 'csv', 'ocr', 'nl', 'repayment', 'sync', 'system')),
  institution_code TEXT,
  external_account_ref TEXT,
  broker_order_id TEXT,
  content_fingerprint TEXT NOT NULL,
  note TEXT,
  matched_rule_id TEXT,
  matched_rule_version INTEGER,
  import_preset_id TEXT,
  materialized_status TEXT NOT NULL DEFAULT 'active' CHECK (materialized_status IN (
    'active', 'reversed', 'quarantined'
  ))
);

CREATE TABLE IF NOT EXISTS position_entries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES ledger_events(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  group_id_snapshot TEXT NOT NULL REFERENCES portfolio_groups(id),
  include_in_investment_snapshot INTEGER NOT NULL CHECK (include_in_investment_snapshot IN (0, 1)),
  quantity_delta_scaled INTEGER NOT NULL,
  unit_price_scaled INTEGER NOT NULL CHECK (unit_price_scaled >= 0),
  gross_amount_minor INTEGER NOT NULL,
  fee_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  tx_fx_rate_micros INTEGER NOT NULL CHECK (tx_fx_rate_micros > 0),
  base_amount_minor INTEGER NOT NULL,
  cost_basis_override_minor INTEGER,
  split_ratio_micros INTEGER CHECK (split_ratio_micros IS NULL OR split_ratio_micros > 0),
  pending_status TEXT NOT NULL DEFAULT 'settled' CHECK (pending_status IN (
    'settled', 'pending_confirm', 'cancelled'
  ))
);

CREATE TABLE IF NOT EXISTS cash_entries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES ledger_events(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  group_id_snapshot TEXT NOT NULL REFERENCES portfolio_groups(id),
  include_in_investment_snapshot INTEGER NOT NULL CHECK (include_in_investment_snapshot IN (0, 1)),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  amount_delta_minor INTEGER NOT NULL,
  tx_fx_rate_micros INTEGER NOT NULL CHECK (tx_fx_rate_micros > 0),
  base_amount_minor INTEGER NOT NULL,
  settlement_status TEXT NOT NULL DEFAULT 'settled' CHECK (settlement_status IN (
    'settled', 'unsettled', 'frozen'
  )),
  entry_role TEXT NOT NULL CHECK (entry_role IN (
    'trade_settlement', 'dividend', 'fee_tax', 'deposit_withdraw',
    'contribution_redemption', 'repayment', 'internal_transfer', 'reconcile_adj', 'reversal'
  ))
);

CREATE TABLE IF NOT EXISTS corporate_actions (
  id TEXT PRIMARY KEY,
  source_operation_id TEXT REFERENCES ledger_operations(operation_id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  asset_id TEXT REFERENCES assets(id),
  account_id TEXT REFERENCES accounts(id),
  action_type TEXT NOT NULL CHECK (action_type IN (
    'SPLIT', 'REVERSE_SPLIT', 'DIVIDEND', 'STOCK_DIVIDEND', 'SPINOFF', 'BONUS_ISSUE'
  )),
  ex_date TEXT NOT NULL,
  record_date TEXT,
  pay_date TEXT,
  ratio_numerator TEXT,
  ratio_denominator TEXT,
  split_ratio_micros INTEGER CHECK (split_ratio_micros IS NULL OR split_ratio_micros > 0),
  cash_per_unit_scaled INTEGER CHECK (cash_per_unit_scaled IS NULL OR cash_per_unit_scaled >= 0),
  currency TEXT CHECK (currency IS NULL OR currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN (
    'pending_confirm', 'confirmed', 'reversed'
  )),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS holdings_snapshots (
  id TEXT PRIMARY KEY,
  source_operation_id TEXT REFERENCES ledger_operations(operation_id),
  event_id TEXT REFERENCES ledger_events(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  -- Mandatory baseline date YYYY-MM-DD for historical overlap detection & calibration
  as_of_date TEXT NOT NULL,
  quantity_scaled INTEGER NOT NULL CHECK (quantity_scaled >= 0),
  cost_basis_minor INTEGER,
  market_value_minor INTEGER,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  tx_fx_rate_micros INTEGER NOT NULL DEFAULT 1000000 CHECK (tx_fx_rate_micros > 0),
  is_opening_snapshot INTEGER NOT NULL DEFAULT 1 CHECK (is_opening_snapshot IN (0, 1)),
  overlap_calibrated INTEGER NOT NULL DEFAULT 0 CHECK (overlap_calibrated IN (0, 1)),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cash_checkpoints (
  id TEXT PRIMARY KEY,
  source_operation_id TEXT REFERENCES ledger_operations(operation_id),
  event_id TEXT NOT NULL REFERENCES ledger_events(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  observed_total_balance_minor INTEGER NOT NULL,
  frozen_balance_minor INTEGER NOT NULL DEFAULT 0 CHECK (frozen_balance_minor >= 0),
  observed_date TEXT NOT NULL,
  intraday_sequence INTEGER,
  note TEXT
);

CREATE TABLE IF NOT EXISTS calibration_entries (
  id TEXT PRIMARY KEY,
  source_operation_id TEXT REFERENCES ledger_operations(operation_id),
  event_id TEXT NOT NULL REFERENCES ledger_events(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  entry_kind TEXT NOT NULL CHECK (entry_kind IN (
    'CONTRIBUTION', 'REDEMPTION', 'VALUATION', 'CALIBRATION'
  )),
  observed_date TEXT NOT NULL,
  intraday_sequence INTEGER,
  observed_balance_minor INTEGER NOT NULL,
  principal_cost_minor INTEGER NOT NULL CHECK (principal_cost_minor >= 0),
  linked_cash_account_id TEXT REFERENCES accounts(id),
  note TEXT
);

CREATE TABLE IF NOT EXISTS reconciliation_locks (
  id TEXT PRIMARY KEY,
  source_operation_id TEXT REFERENCES ledger_operations(operation_id),
  scope TEXT NOT NULL CHECK (scope IN ('net_worth', 'investment')),
  group_scope_key TEXT NOT NULL DEFAULT 'ALL',
  locked_through_date TEXT NOT NULL,
  expected_net_worth_base_minor INTEGER NOT NULL,
  observed_net_worth_base_minor INTEGER NOT NULL,
  diff_base_minor INTEGER NOT NULL,
  explained_base_minor INTEGER NOT NULL DEFAULT 0,
  unexplained_base_minor INTEGER NOT NULL DEFAULT 0,
  diff_items_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  locked_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (scope, group_scope_key, locked_through_date)
);

CREATE TABLE IF NOT EXISTS trade_journals (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES ledger_events(id),
  thesis TEXT NOT NULL,
  strategy_tag TEXT,
  emotion_tag TEXT,
  target_price_scaled INTEGER,
  stop_loss_price_scaled INTEGER,
  review_notes TEXT,
  reviewed_at TEXT
);

-- -----------------------------------------------------------------------------
-- A4. Planning, Analytics, Tags, Disclosures & Import Presets (Synced Layer)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('emergency', 'home', 'education', 'fire', 'custom')),
  target_amount_minor INTEGER NOT NULL CHECK (target_amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  target_date TEXT NOT NULL,
  linked_account_ids_json TEXT NOT NULL DEFAULT '[]',
  linked_group_id TEXT REFERENCES portfolio_groups(id) ON DELETE SET NULL,
  monthly_contribution_minor INTEGER NOT NULL DEFAULT 0 CHECK (monthly_contribution_minor >= 0),
  expected_annual_return_bps INTEGER NOT NULL DEFAULT 600 CHECK (expected_annual_return_bps BETWEEN -2000 AND 5000),
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dca_plans (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  frequency TEXT NOT NULL CHECK (frequency IN ('DAILY_TRADING_DAY', 'daily_trading_day', 'weekly', 'biweekly', 'monthly')),
  day_of_period INTEGER NOT NULL CHECK (day_of_period BETWEEN 1 AND 31),
  next_run_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  auto_post_on_nav INTEGER NOT NULL DEFAULT 0 CHECK (auto_post_on_nav IN (0, 1)),
  last_settled_nav_date TEXT,
  plan_history_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  last_executed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_cards (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  card_name TEXT NOT NULL,
  issuer TEXT NOT NULL,
  last4 TEXT NOT NULL CHECK (length(last4) = 4),
  credit_limit_minor INTEGER NOT NULL CHECK (credit_limit_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  calendar_tz TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  statement_day INTEGER NOT NULL CHECK (statement_day BETWEEN 1 AND 31),
  due_day_type TEXT NOT NULL CHECK (due_day_type IN ('fixed_day', 'days_after_statement')),
  due_day_value INTEGER NOT NULL CHECK (due_day_value BETWEEN 1 AND 60),
  due_month_offset TEXT NOT NULL CHECK (due_month_offset IN ('same_month', 'next_month', 'auto')),
  default_cash_account_id TEXT NOT NULL REFERENCES accounts(id),
  repay_mode TEXT NOT NULL CHECK (repay_mode IN ('manual', 'auto_debit')),
  remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
  remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS credit_card_statements (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES credit_cards(id),
  cycle_key TEXT NOT NULL,
  statement_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  linked_cash_account_id_snapshot TEXT NOT NULL REFERENCES accounts(id),
  prior_balance_carried_minor INTEGER NOT NULL DEFAULT 0 CHECK (prior_balance_carried_minor >= 0),
  new_charges_minor INTEGER NOT NULL CHECK (new_charges_minor >= 0),
  adjustments_minor INTEGER NOT NULL DEFAULT 0,
  statement_total_minor INTEGER NOT NULL CHECK (
    statement_total_minor = prior_balance_carried_minor + new_charges_minor + adjustments_minor
  ),
  unbilled_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (unbilled_amount_minor >= 0),
  unbilled_observed_at TEXT,
  unbilled_includes_prepayment INTEGER NOT NULL DEFAULT 0 CHECK (unbilled_includes_prepayment IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('open', 'billed', 'partial', 'paid', 'overdue')),
  UNIQUE (card_id, cycle_key)
);

CREATE TABLE IF NOT EXISTS obligations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('dca', 'fixed_maturity', 'credit_card_bill', 'other_mandatory')),
  target_asset_id TEXT REFERENCES assets(id),
  linked_cash_account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  repay_mode TEXT NOT NULL CHECK (repay_mode IN ('manual', 'auto_debit')),
  remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
  remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS obligation_instances (
  id TEXT PRIMARY KEY,
  obligation_id TEXT NOT NULL REFERENCES obligations(id),
  cycle_key TEXT NOT NULL,
  due_date TEXT NOT NULL,
  expected_amount_minor INTEGER NOT NULL CHECK (expected_amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  linked_cash_account_id_snapshot TEXT NOT NULL REFERENCES accounts(id),
  status TEXT NOT NULL CHECK (status IN ('upcoming', 'due', 'partial', 'paid', 'overdue', 'skipped')),
  UNIQUE (obligation_id, cycle_key)
);

CREATE TABLE IF NOT EXISTS repayment_payments (
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('card_statement', 'obligation_instance')),
  statement_id TEXT REFERENCES credit_card_statements(id),
  obligation_instance_id TEXT REFERENCES obligation_instances(id),
  cycle_key TEXT NOT NULL,
  ledger_event_id TEXT NOT NULL REFERENCES ledger_events(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  bill_currency TEXT NOT NULL CHECK (bill_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  bill_offset_minor INTEGER NOT NULL CHECK (bill_offset_minor > 0),
  cash_currency TEXT NOT NULL CHECK (cash_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  cash_deducted_minor INTEGER NOT NULL CHECK (cash_deducted_minor > 0),
  fx_rate_micros INTEGER NOT NULL CHECK (fx_rate_micros > 0),
  paid_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  reverses_payment_id TEXT REFERENCES repayment_payments(id),
  CHECK (
    (target_kind = 'card_statement' AND obligation_instance_id IS NULL) OR
    (target_kind = 'obligation_instance' AND obligation_instance_id IS NOT NULL AND statement_id IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  payment_id TEXT NOT NULL REFERENCES repayment_payments(id),
  statement_id TEXT NOT NULL REFERENCES credit_card_statements(id),
  allocated_minor INTEGER NOT NULL CHECK (allocated_minor > 0),
  PRIMARY KEY (payment_id, statement_id)
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'price_above', 'price_below', 'daily_change_pct', 'drift_bps', 'low_balance', 'shortfall'
  )),
  asset_id TEXT REFERENCES assets(id),
  instrument_id TEXT REFERENCES instruments(id),
  account_id TEXT REFERENCES accounts(id),
  group_scope_key TEXT,
  threshold_value INTEGER NOT NULL,
  cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  triggered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'acknowledged', 'dismissed')),
  context_summary TEXT NOT NULL,
  metrics_json TEXT
);

CREATE TABLE IF NOT EXISTS reminder_dispatches (
  id TEXT PRIMARY KEY,
  trigger_target_key TEXT NOT NULL,
  remind_trigger_key TEXT NOT NULL,
  dispatched_at TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('os_notification', 'in_app')),
  UNIQUE (trigger_target_key, remind_trigger_key)
);

-- CRDT OR-Set watchlist: add/remove operations carry op IDs so concurrent edits converge cleanly
CREATE TABLE IF NOT EXISTS watchlist (
  id TEXT PRIMARY KEY,
  instrument_id TEXT REFERENCES instruments(id),
  market TEXT NOT NULL CHECK (market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  quote_unit TEXT NOT NULL CHECK (quote_unit IN (
    'share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'
  )),
  asset_class TEXT NOT NULL CHECK (asset_class IN (
    'equity_cn', 'equity_hk', 'equity_us', 'equity_global', 'etf', 'mutual_fund',
    'cash', 'fixed_income', 'gold', 'crypto', 'bank_wealth', 'real_estate', 'liability', 'other'
  )),
  target_buy_price_scaled INTEGER CHECK (target_buy_price_scaled IS NULL OR target_buy_price_scaled > 0),
  drawdown_from_high_bps INTEGER CHECK (drawdown_from_high_bps IS NULL OR (drawdown_from_high_bps > 0 AND drawdown_from_high_bps < 10000)),
  high_52w_price_scaled INTEGER CHECK (high_52w_price_scaled IS NULL OR high_52w_price_scaled > 0),
  thesis_note TEXT,
  strategy_tag TEXT,
  alert_rule_id TEXT REFERENCES alert_rules(id) ON DELETE SET NULL,
  crdt_add_tags_json TEXT NOT NULL DEFAULT '[]',
  crdt_remove_tags_json TEXT NOT NULL DEFAULT '[]',
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (market, symbol, currency)
);

-- CRDT OR-Set tags & entity tag memberships (eliminates in-place ledger_events.tags_json mutation)
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#75B89A',
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entity_tags (
  entity_type TEXT NOT NULL CHECK (entity_type IN ('ledger_event', 'asset', 'account', 'watchlist')),
  entity_id TEXT NOT NULL,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  add_op_id TEXT NOT NULL,
  remove_op_id TEXT,
  PRIMARY KEY (entity_type, entity_id, tag_id, add_op_id)
);

CREATE TABLE IF NOT EXISTS fund_disclosures (
  id TEXT PRIMARY KEY,
  instrument_id TEXT REFERENCES instruments(id),
  fund_symbol TEXT NOT NULL,
  fund_name TEXT NOT NULL,
  report_period TEXT NOT NULL,
  disclosed_at TEXT NOT NULL,
  template_version TEXT NOT NULL,
  weight_denominator TEXT NOT NULL CHECK (weight_denominator IN ('nav', 'equity')),
  coverage_bps INTEGER NOT NULL CHECK (coverage_bps >= 0 AND coverage_bps <= 10000),
  source_url TEXT,
  source_name TEXT NOT NULL,
  holdings_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (fund_symbol, report_period)
);

CREATE TABLE IF NOT EXISTS rebalance_targets (
  id TEXT PRIMARY KEY,
  group_scope_key TEXT NOT NULL,
  target_level TEXT NOT NULL CHECK (target_level IN ('asset_class', 'holding')),
  template_name TEXT,
  target_weights_json TEXT NOT NULL,
  drift_threshold_bps INTEGER NOT NULL DEFAULT 500 CHECK (drift_threshold_bps >= 0 AND drift_threshold_bps <= 5000),
  min_trade_minor INTEGER NOT NULL DEFAULT 0 CHECK (min_trade_minor >= 0),
  updated_at TEXT NOT NULL,
  UNIQUE (group_scope_key, target_level)
);

CREATE TABLE IF NOT EXISTS csv_import_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  broker_code TEXT,
  delimiter TEXT NOT NULL DEFAULT ',',
  encoding TEXT NOT NULL DEFAULT 'utf-8',
  header_row_index INTEGER NOT NULL DEFAULT 0 CHECK (header_row_index >= 0),
  column_mapping_json TEXT NOT NULL,
  default_market TEXT CHECK (default_market IS NULL OR default_market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  default_currency TEXT CHECK (default_currency IS NULL OR default_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  date_format TEXT NOT NULL DEFAULT 'YYYY-MM-DD',
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  priority INTEGER NOT NULL DEFAULT 100,
  institution_filter TEXT,
  match_field TEXT NOT NULL CHECK (match_field IN ('any', 'note', 'symbol', 'raw_type', 'counterparty', 'institution')),
  match_operator TEXT NOT NULL CHECK (match_operator IN ('contains', 'equals', 'starts_with')),
  pattern TEXT NOT NULL,
  action_event_type TEXT,
  action_account_id TEXT REFERENCES accounts(id),
  action_fee_handling TEXT NOT NULL DEFAULT 'source_included' CHECK (action_fee_handling IN ('source_included', 'rule_added_bps')),
  action_fee_bps INTEGER CHECK (action_fee_bps IS NULL OR (action_fee_bps >= 0 AND action_fee_bps <= 10000)),
  action_note_append TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Layer-3 batch import deduplication registry (file & row SHA-256 hashes)
CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  file_sha256 TEXT NOT NULL,
  preset_id TEXT,
  row_count INTEGER NOT NULL CHECK (row_count >= 0),
  imported_count INTEGER NOT NULL CHECK (imported_count >= 0),
  skipped_duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_duplicate_count >= 0),
  row_hashes_json TEXT NOT NULL DEFAULT '[]',
  imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dividend_tax_rules (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('market', 'symbol')),
  scope_key TEXT NOT NULL,
  withholding_bps INTEGER NOT NULL CHECK (withholding_bps BETWEEN 0 AND 10000),
  updated_at TEXT NOT NULL,
  UNIQUE (scope_kind, scope_key)
);

CREATE TABLE IF NOT EXISTS contribution_limits (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tax_year INTEGER NOT NULL CHECK (tax_year BETWEEN 1970 AND 2100),
  category TEXT NOT NULL CHECK (category IN ('cn_pension', 'us_ira', 'us_401k', 'hk_mpf', 'custom')),
  annual_limit_minor INTEGER NOT NULL CHECK (annual_limit_minor > 0),
  contributed_minor INTEGER NOT NULL DEFAULT 0 CHECK (contributed_minor >= 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  linked_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  notes TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS taxonomy_dimensions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('allocation', 'free_tag')),
  description TEXT,
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS taxonomy_nodes (
  id TEXT PRIMARY KEY,
  dimension_id TEXT NOT NULL REFERENCES taxonomy_dimensions(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES taxonomy_nodes(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (dimension_id, code)
);

CREATE TABLE IF NOT EXISTS asset_taxonomy_assignments (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  dimension_id TEXT NOT NULL REFERENCES taxonomy_dimensions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES taxonomy_nodes(id) ON DELETE CASCADE,
  weight_bps INTEGER NOT NULL CHECK (weight_bps > 0 AND weight_bps <= 10000),
  effective_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (asset_id, dimension_id, node_id)
);

CREATE TABLE IF NOT EXISTS income_announcements (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  instrument_id TEXT REFERENCES instruments(id),
  kind TEXT NOT NULL CHECK (kind IN ('dividend', 'interest')),
  ex_date TEXT,
  pay_date TEXT NOT NULL,
  per_unit_gross_scaled INTEGER CHECK (per_unit_gross_scaled IS NULL OR per_unit_gross_scaled > 0),
  estimated_total_gross_minor INTEGER NOT NULL CHECK (estimated_total_gross_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  is_special INTEGER NOT NULL DEFAULT 0 CHECK (is_special IN (0, 1)),
  source TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

-- -----------------------------------------------------------------------------
-- A5. Peer-to-Peer Sync Engine, 5-State Cursors, Bucket Conflicts & Key Ring
-- -----------------------------------------------------------------------------

-- Outbound E2EE GSOP1 packets (NEVER stores plaintext business fields on disk)
CREATE TABLE IF NOT EXISTS sync_outbox (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE REFERENCES ledger_operations(operation_id),
  batch_id TEXT,
  key_epoch INTEGER NOT NULL CHECK (key_epoch >= 1),
  packet_hash TEXT NOT NULL,
  encrypted_blob BLOB NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'uploading', 'acked', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error_code TEXT,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Inbound E2EE GSOP1 staging queue (tracks Received -> Validated -> Pending -> Applied/Quarantined/Rejected)
CREATE TABLE IF NOT EXISTS sync_inbox (
  id TEXT PRIMARY KEY,
  transport_id TEXT NOT NULL,
  remote_object_ref TEXT NOT NULL,
  packet_hash TEXT NOT NULL,
  operation_id TEXT,
  actor_id TEXT,
  actor_epoch INTEGER,
  actor_seq INTEGER,
  key_epoch INTEGER,
  batch_id TEXT,
  encrypted_blob BLOB,
  processing_state TEXT NOT NULL DEFAULT 'received' CHECK (processing_state IN (
    'received', 'validated', 'pending', 'applied', 'quarantined', 'rejected'
  )),
  pending_reason TEXT,
  error_code TEXT,
  received_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (transport_id, remote_object_ref)
);

-- 5-State Independent Cursors (NEVER collapsed into a single revision integer!)
CREATE TABLE IF NOT EXISTS sync_cursors (
  transport_id TEXT NOT NULL,
  remote_actor_id TEXT NOT NULL,
  remote_actor_epoch INTEGER NOT NULL DEFAULT 1 CHECK (remote_actor_epoch >= 1),
  received_seq INTEGER NOT NULL DEFAULT 0 CHECK (received_seq >= 0),
  validated_seq INTEGER NOT NULL DEFAULT 0 CHECK (validated_seq >= 0),
  applied_seq INTEGER NOT NULL DEFAULT 0 CHECK (applied_seq >= 0),
  pending_count INTEGER NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  acknowledged_seq INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged_seq >= 0),
  remote_change_token TEXT,
  last_checkpoint_id TEXT,
  last_checkpoint_acked_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (transport_id, remote_actor_id, remote_actor_epoch)
);

-- Bucket-Scoped Conflict Quarantine & Resolution Ledger (14-Case Matrix)
CREATE TABLE IF NOT EXISTS sync_conflicts (
  conflict_id TEXT PRIMARY KEY,
  conflict_kind TEXT NOT NULL CHECK (conflict_kind IN (
    'broker_order_mismatch',
    'concurrent_economic_edit',
    'edit_vs_reversal',
    'concurrent_oversell',
    'archived_account_write',
    'reconciliation_lock_violation',
    'unknown_op_type',
    'operation_hash_tampering',
    'divergent_conflict_resolution',
    'missing_prerequisite_entity',
    'other'
  )),
  bucket_type TEXT NOT NULL CHECK (bucket_type IN (
    'entity', 'position', 'cash', 'account', 'reconciliation_lock', 'security', 'protocol'
  )),
  bucket_key TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  account_id TEXT,
  instrument_id TEXT,
  currency TEXT,
  baseline_op_id TEXT,
  conflicting_op_ids_json TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  local_committed_impacted INTEGER NOT NULL DEFAULT 0 CHECK (local_committed_impacted IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'resolved')),
  resolution_op_id TEXT,
  resolved_decision_json TEXT,
  detected_at TEXT NOT NULL,
  resolved_at TEXT
);

-- Permanent Trusted Device Registry (Ed25519 signing + X25519 key wrapping + revocation)
CREATE TABLE IF NOT EXISTS trusted_devices (
  device_id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('windows', 'android', 'macos', 'ios', 'linux')),
  ed25519_public_key_b64 TEXT NOT NULL UNIQUE,
  x25519_public_key_b64 TEXT NOT NULL UNIQUE,
  current_actor_epoch INTEGER NOT NULL DEFAULT 1 CHECK (current_actor_epoch >= 1),
  min_key_epoch INTEGER NOT NULL DEFAULT 1 CHECK (min_key_epoch >= 1),
  max_key_epoch INTEGER NOT NULL DEFAULT 1 CHECK (max_key_epoch >= 1),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  paired_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  revocation_op_id TEXT,
  revocation_signature_b64 TEXT
);

-- Multi-Epoch Vault Master Key Ring (historical epochs retained so past logs remain readable after rotation)
CREATE TABLE IF NOT EXISTS vault_key_ring (
  key_epoch INTEGER PRIMARY KEY CHECK (key_epoch >= 1),
  ledger_id TEXT NOT NULL,
  wrapped_master_key_b64 TEXT NOT NULL,
  wrap_mechanism TEXT NOT NULL CHECK (wrap_mechanism IN (
    'dpapi', 'android_keystore', 'passphrase_scrypt', 'x25519_ephemeral'
  )),
  key_fingerprint_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  rotated_by_actor_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1))
);

-- Full-History Compacted Checkpoints & Peer ACKs (gating remote chunk pruning)
CREATE TABLE IF NOT EXISTS sync_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL,
  key_epoch INTEGER NOT NULL CHECK (key_epoch >= 1),
  version_vector_json TEXT NOT NULL,
  operation_count INTEGER NOT NULL CHECK (operation_count >= 0),
  covered_chunk_refs_json TEXT NOT NULL DEFAULT '[]',
  packet_sha256 TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  remote_object_ref TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_checkpoint_acks (
  checkpoint_id TEXT NOT NULL REFERENCES sync_checkpoints(checkpoint_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES trusted_devices(device_id) ON DELETE CASCADE,
  acked_at TEXT NOT NULL,
  PRIMARY KEY (checkpoint_id, device_id)
);

-- Non-secret transport settings ONLY (credentials/tokens strictly live in OS DPAPI / Android Keystore)
CREATE TABLE IF NOT EXISTS sync_transport_configs (
  transport_id TEXT PRIMARY KEY CHECK (transport_id IN (
    'google_drive', 'tailscale', 'lan', 'webdav', 'folder_saf'
  )),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  config_json TEXT NOT NULL DEFAULT '{}',
  last_sync_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_error_code TEXT,
  updated_at TEXT NOT NULL
);

-- -----------------------------------------------------------------------------
-- A6. Indexes for Main Ledger DB (100,000+ Event Pagination & Fast Queries)
-- -----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_accounts_group ON accounts(group_id);
CREATE INDEX IF NOT EXISTS idx_accounts_archived ON accounts(archived);
CREATE INDEX IF NOT EXISTS idx_instruments_market_symbol ON instruments(market, standard_symbol);
CREATE INDEX IF NOT EXISTS idx_assets_account ON assets(account_id);
CREATE INDEX IF NOT EXISTS idx_assets_instrument ON assets(instrument_id);
CREATE INDEX IF NOT EXISTS idx_assets_group ON assets(group_id);

CREATE INDEX IF NOT EXISTS idx_ledger_ops_date_order
  ON ledger_operations(business_date ASC, intraday_sequence ASC, operation_hash ASC);
CREATE INDEX IF NOT EXISTS idx_ledger_ops_entity ON ledger_operations(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_ledger_ops_batch ON ledger_operations(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ledger_ops_status ON ledger_operations(apply_status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_events_broker_idempotency
  ON ledger_events(institution_code, external_account_ref, broker_order_id)
  WHERE broker_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ledger_events_date_order
  ON ledger_events(business_date DESC, intraday_sequence DESC, op_priority_rank DESC, operation_hash DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_events_fingerprint ON ledger_events(content_fingerprint);
CREATE INDEX IF NOT EXISTS idx_ledger_events_batch ON ledger_events(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ledger_events_source_op ON ledger_events(source_operation_id);

CREATE INDEX IF NOT EXISTS idx_position_entries_event ON position_entries(event_id);
CREATE INDEX IF NOT EXISTS idx_position_entries_asset ON position_entries(asset_id);
CREATE INDEX IF NOT EXISTS idx_position_entries_account_inst ON position_entries(account_id, instrument_id);
CREATE INDEX IF NOT EXISTS idx_cash_entries_event ON cash_entries(event_id);
CREATE INDEX IF NOT EXISTS idx_cash_entries_account_currency ON cash_entries(account_id, currency);
CREATE INDEX IF NOT EXISTS idx_corporate_actions_inst_ex ON corporate_actions(instrument_id, ex_date DESC);
CREATE INDEX IF NOT EXISTS idx_holdings_snapshots_lookup ON holdings_snapshots(account_id, instrument_id, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_cash_checkpoints_lookup ON cash_checkpoints(account_id, currency, observed_date DESC);
CREATE INDEX IF NOT EXISTS idx_calibration_entries_asset_date ON calibration_entries(asset_id, observed_date DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_locks_scope_date ON reconciliation_locks(scope, group_scope_key, locked_through_date DESC);

CREATE INDEX IF NOT EXISTS idx_goals_archived_date ON goals(archived, target_date ASC);
CREATE INDEX IF NOT EXISTS idx_dca_plans_active_next ON dca_plans(active, next_run_date ASC);

-- =============================================================================
-- Round 5 Modular Tables (Calibration, Watchlists, Hysteresis Alerts, Disclosures, Daily Brief)
-- =============================================================================

CREATE TABLE IF NOT EXISTS fund_valuation_snapshots (
  id TEXT PRIMARY KEY,
  fund_code TEXT NOT NULL,
  share_class TEXT NOT NULL DEFAULT 'DEFAULT',
  trade_date TEXT NOT NULL,
  session TEXT NOT NULL CHECK (session IN ('pre_market', 'intraday', 'after_hours', 'overnight', 'close_estimate')),
  observed_at TEXT NOT NULL,
  estimated_nav_scaled INTEGER CHECK (estimated_nav_scaled IS NULL OR estimated_nav_scaled >= 0),
  estimated_change_bps INTEGER,
  official_nav_scaled INTEGER CHECK (official_nav_scaled IS NULL OR official_nav_scaled >= 0),
  official_change_bps INTEGER,
  official_published_at TEXT,
  fx_to_base_micros INTEGER CHECK (fx_to_base_micros IS NULL OR fx_to_base_micros > 0),
  fx_change_bps INTEGER,
  coverage_bps INTEGER NOT NULL DEFAULT 0 CHECK (coverage_bps BETWEEN 0 AND 10000),
  data_quality TEXT NOT NULL CHECK (data_quality IN ('CONFIRMED', 'REALTIME_ESTIMATE', 'DELAYED', 'CACHED', 'PARTIAL', 'UNAVAILABLE')),
  model_version TEXT NOT NULL,
  credibility_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS estimate_calibrations (
  id TEXT PRIMARY KEY,
  fund_code TEXT NOT NULL,
  share_class TEXT NOT NULL DEFAULT 'DEFAULT',
  sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
  eligible_for_calibration INTEGER NOT NULL DEFAULT 0 CHECK (eligible_for_calibration IN (0, 1)),
  signed_bias_bps INTEGER,
  mae_bps INTEGER CHECK (mae_bps IS NULL OR mae_bps >= 0),
  mae_20d_bps INTEGER CHECK (mae_20d_bps IS NULL OR mae_20d_bps >= 0),
  mae_60d_bps INTEGER CHECK (mae_60d_bps IS NULL OR mae_60d_bps >= 0),
  within_50bps_hit_rate_pct REAL CHECK (within_50bps_hit_rate_pct IS NULL OR (within_50bps_hit_rate_pct >= 0 AND within_50bps_hit_rate_pct <= 100)),
  recommended_shift_bps INTEGER NOT NULL DEFAULT 0 CHECK (recommended_shift_bps BETWEEN -150 AND 150),
  error_trend TEXT NOT NULL DEFAULT 'insufficient_data' CHECK (error_trend IN ('improving', 'stable', 'worsening', 'insufficient_data')),
  model_version TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (fund_code, share_class, model_version)
);

CREATE TABLE IF NOT EXISTS market_watchlists (
  id TEXT PRIMARY KEY,
  list_kind TEXT NOT NULL DEFAULT 'watchlist' CHECK (list_kind IN ('watchlist', 'comparison', 'radar_pin')),
  symbol TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  display_name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  tags_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (list_kind, market, symbol)
);

CREATE TABLE IF NOT EXISTS market_alerts (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  market TEXT CHECK (market IS NULL OR market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  rule_type TEXT NOT NULL CHECK (rule_type IN (
    'price_above', 'price_below', 'intraday_change_above_bps', 'intraday_change_below_bps',
    'drawdown_from_peak_bps', 'qdii_quota_status_change', 'fear_greed_threshold'
  )),
  trigger_threshold INTEGER NOT NULL,
  hysteresis_band INTEGER NOT NULL DEFAULT 0 CHECK (hysteresis_band >= 0),
  cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 0),
  quiet_hours_start TEXT,
  quiet_hours_end TEXT,
  armed_state TEXT NOT NULL DEFAULT 'armed' CHECK (armed_state IN ('armed', 'triggered_waiting_reset', 'paused')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_triggered_at TEXT,
  last_evaluated_value INTEGER,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS disclosure_subscriptions (
  id TEXT PRIMARY KEY,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('institution_13f', 'congress_ptr', 'insider_form4')),
  entity_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  external_identifier TEXT,
  notify_on_new_filing INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_new_filing IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (entity_kind, entity_id)
);

CREATE TABLE IF NOT EXISTS disclosure_inbox_items (
  id TEXT PRIMARY KEY,
  subscription_id TEXT REFERENCES disclosure_subscriptions(id) ON DELETE SET NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('institution_13f', 'congress_ptr', 'insider_form4')),
  entity_id TEXT NOT NULL,
  symbol TEXT,
  title_zh TEXT NOT NULL,
  title_en TEXT NOT NULL,
  summary_zh TEXT,
  summary_en TEXT,
  filing_date TEXT NOT NULL,
  disclosed_at TEXT NOT NULL,
  source_url TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  is_portfolio_related INTEGER NOT NULL DEFAULT 0 CHECK (is_portfolio_related IN (0, 1)),
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_brief_records (
  id TEXT PRIMARY KEY,
  brief_date TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  headline_zh TEXT NOT NULL,
  headline_en TEXT NOT NULL,
  sections_json TEXT NOT NULL DEFAULT '[]',
  credibility_json TEXT NOT NULL DEFAULT '{}',
  generated_at TEXT NOT NULL,
  UNIQUE (brief_date, locale)
);

CREATE INDEX IF NOT EXISTS idx_fund_val_snapshots_lookup ON fund_valuation_snapshots(fund_code, share_class, trade_date DESC, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_estimate_calibrations_fund ON estimate_calibrations(fund_code, share_class);
CREATE INDEX IF NOT EXISTS idx_market_watchlists_kind_sort ON market_watchlists(list_kind, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_market_alerts_enabled_symbol ON market_alerts(enabled, symbol);
CREATE INDEX IF NOT EXISTS idx_disclosure_inbox_date ON disclosure_inbox_items(is_read, disclosed_at DESC);
CREATE INDEX IF NOT EXISTS idx_daily_brief_date ON daily_brief_records(brief_date DESC);
CREATE INDEX IF NOT EXISTS idx_card_statements_card_due ON credit_card_statements(card_id, due_date);
CREATE INDEX IF NOT EXISTS idx_obligation_instances_due ON obligation_instances(due_date, status);
CREATE INDEX IF NOT EXISTS idx_repayment_payments_statement ON repayment_payments(statement_id);
CREATE INDEX IF NOT EXISTS idx_repayment_payments_obligation ON repayment_payments(obligation_instance_id);
CREATE INDEX IF NOT EXISTS idx_alert_events_rule_time ON alert_events(rule_id, triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_watchlist_market_symbol ON watchlist(market, symbol);
CREATE INDEX IF NOT EXISTS idx_entity_tags_lookup ON entity_tags(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_fund_disclosures_symbol_period ON fund_disclosures(fund_symbol, report_period DESC);
CREATE INDEX IF NOT EXISTS idx_import_rules_priority ON import_rules(enabled, priority ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_import_batches_sha ON import_batches(file_sha256);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_state ON sync_outbox(state, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_sync_inbox_state ON sync_inbox(processing_state, updated_at);
CREATE INDEX IF NOT EXISTS idx_sync_inbox_actor_seq ON sync_inbox(actor_id, actor_epoch, actor_seq);
CREATE INDEX IF NOT EXISTS idx_sync_inbox_batch ON sync_inbox(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status_bucket ON sync_conflicts(status, bucket_type, bucket_key);
CREATE INDEX IF NOT EXISTS idx_trusted_devices_status ON trusted_devices(status);

-- =============================================================================
-- SECTION B: REBUILDABLE MARKET CACHE DATABASE (NEVER SYNCED)
-- Desktop: cache/market-cache.db  |  Android: gildstep_market_cache.db
-- =============================================================================

CREATE TABLE IF NOT EXISTS cache_meta (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 13-Field Unified Quote Snapshot Model (observed_at is NULL/'unknown' when provider omits it)
CREATE TABLE IF NOT EXISTS quote_snapshots (
  instrument_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  original_symbol TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  price_unit TEXT NOT NULL CHECK (price_unit IN (
    'share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'
  )),
  price_scaled INTEGER NOT NULL CHECK (price_scaled > 0),
  prev_close_scaled INTEGER CHECK (prev_close_scaled IS NULL OR prev_close_scaled > 0),
  change_bps INTEGER,
  price_type TEXT NOT NULL CHECK (price_type IN ('spot', 'close', 'official_nav', 'manual')),
  market_trade_date TEXT NOT NULL,
  observed_at TEXT NOT NULL DEFAULT 'unknown',
  first_available_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  quality TEXT NOT NULL DEFAULT 'live' CHECK (quality IN (
    'live', 'delayed', 'official_nav', 'pending_nav', 'cached_stale', 'manual'
  )),
  quote_currency_raw TEXT,
  nav_date TEXT,
  manual_override_price_scaled INTEGER CHECK (manual_override_price_scaled IS NULL OR manual_override_price_scaled > 0),
  manual_override_at TEXT
);

CREATE TABLE IF NOT EXISTS fx_snapshots (
  pair TEXT PRIMARY KEY,
  from_currency TEXT NOT NULL CHECK (from_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  to_currency TEXT NOT NULL CHECK (to_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  rate_micros INTEGER NOT NULL CHECK (rate_micros > 0),
  source TEXT NOT NULL,
  is_cnh_offshore INTEGER NOT NULL DEFAULT 0 CHECK (is_cnh_offshore IN (0, 1)),
  reference_type TEXT NOT NULL DEFAULT 'market_spot' CHECK (reference_type IN (
    'market_spot', 'ecb_reference', 'open_reference', 'manual'
  )),
  observed_at TEXT NOT NULL DEFAULT 'unknown',
  first_available_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  quality TEXT NOT NULL DEFAULT 'live' CHECK (quality IN ('live', 'reference', 'cached_stale', 'manual')),
  manual_override_micros INTEGER CHECK (manual_override_micros IS NULL OR manual_override_micros > 0)
);

-- Historical quotes enforcing Redline #8 (No Look-Ahead Bias via first_available_at)
CREATE TABLE IF NOT EXISTS quote_history (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL,
  market_trade_date TEXT NOT NULL,
  observed_at TEXT NOT NULL DEFAULT 'unknown',
  first_available_at TEXT NOT NULL,
  price_scaled INTEGER NOT NULL CHECK (price_scaled > 0),
  prev_close_scaled INTEGER CHECK (prev_close_scaled IS NULL OR prev_close_scaled > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  price_unit TEXT NOT NULL CHECK (price_unit IN (
    'share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'
  )),
  price_type TEXT NOT NULL CHECK (price_type IN ('close', 'official_nav', 'spot', 'manual')),
  source TEXT NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1)),
  is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (instrument_id, market_trade_date, price_type)
);

CREATE TABLE IF NOT EXISTS fx_history (
  pair TEXT NOT NULL,
  rate_date TEXT NOT NULL,
  rate_micros INTEGER NOT NULL CHECK (rate_micros > 0),
  source TEXT NOT NULL,
  is_cnh_offshore INTEGER NOT NULL DEFAULT 0 CHECK (is_cnh_offshore IN (0, 1)),
  observed_at TEXT NOT NULL DEFAULT 'unknown',
  first_available_at TEXT NOT NULL,
  is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
  PRIMARY KEY (pair, rate_date)
);

CREATE TABLE IF NOT EXISTS valuation_snapshots (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('net_worth', 'investment')),
  group_scope_key TEXT NOT NULL DEFAULT 'ALL',
  snapshot_date TEXT NOT NULL,
  base_currency TEXT NOT NULL CHECK (base_currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  rules_version INTEGER NOT NULL DEFAULT 1,
  valuation_as_of TEXT NOT NULL,
  total_assets_minor INTEGER NOT NULL,
  total_liabilities_minor INTEGER NOT NULL,
  net_worth_minor INTEGER NOT NULL,
  bod_external_cashflow_minor INTEGER NOT NULL DEFAULT 0,
  nav_unit_micros INTEGER,
  recalc_dirty INTEGER NOT NULL DEFAULT 0 CHECK (recalc_dirty IN (0, 1)),
  valuation_audit_json TEXT,
  UNIQUE (scope, group_scope_key, snapshot_date, base_currency, rules_version)
);

CREATE TABLE IF NOT EXISTS benchmark_definitions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'index_price', 'index_total_return', 'gold_cn', 'gold_intl', 'cpi_monthly', 'custom_blend'
  )),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  price_unit TEXT NOT NULL CHECK (price_unit IN (
    'share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat'
  )),
  symbol TEXT,
  market TEXT CHECK (market IS NULL OR market IN (
    'CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD'
  )),
  provider_source TEXT NOT NULL,
  license_note TEXT NOT NULL,
  blend_components_json TEXT,
  rebalance_freq TEXT NOT NULL DEFAULT 'none' CHECK (rebalance_freq IN ('none', 'monthly', 'quarterly', 'annual')),
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_points (
  benchmark_id TEXT NOT NULL REFERENCES benchmark_definitions(id) ON DELETE CASCADE,
  point_date TEXT NOT NULL,
  value_scaled INTEGER NOT NULL CHECK (value_scaled > 0),
  currency TEXT NOT NULL CHECK (currency IN (
    'CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'
  )),
  source TEXT NOT NULL,
  is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
  first_available_at TEXT NOT NULL,
  PRIMARY KEY (benchmark_id, point_date)
);

CREATE INDEX IF NOT EXISTS idx_quote_history_inst_date ON quote_history(instrument_id, market_trade_date DESC);
CREATE INDEX IF NOT EXISTS idx_fx_history_pair_date ON fx_history(pair, rate_date DESC);
CREATE INDEX IF NOT EXISTS idx_valuation_snapshots_scope_date ON valuation_snapshots(scope, group_scope_key, snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_benchmark_points_date ON benchmark_points(benchmark_id, point_date DESC);
