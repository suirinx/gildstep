// Canonical SQLite Schema DDL (v1 -> v11) for 星阶 · Gildstep (v1.9.0).

export const APP_ID = 'io.github.suirinx.gildstep' as const

export const META_KEYS = {
  APP_ID: 'app_id',
  SCHEMA_VERSION: 'schema_version',
  SYNC_PROTOCOL_VERSION: 'sync_protocol_version',
  RULES_VERSION: 'rules_version',
  LEDGER_ID: 'ledger_id',
  VALUATION_TIMEZONE: 'valuation_timezone',
  ADMIN_REVOCATION_PUBLIC_KEY_B64: 'admin_revocation_public_key_b64',
  ADMIN_REVOCATION_SALT_B64: 'admin_revocation_salt_b64',
  LOCAL_ACTOR_ID: 'local_actor_id',
  LOCAL_ACTOR_EPOCH: 'local_actor_epoch',
  PROFILE: 'profile',
  BASE_CURRENCY: 'base_currency',
  SETTINGS: 'settings',
  CREDIT_CARD_FEATURE_ENABLED: 'credit_card_feature_enabled',
  CREDIT_CARD_REMINDERS_ENABLED: 'credit_card_reminders_enabled',
  CREATED_AT: 'created_at',
  LEDGER_GENERATION: 'ledger_generation'
} as const

export const SCHEMA_V1_TABLES = [
  'app_meta',
  'portfolio_groups',
  'accounts',
  'assets',
  'ledger_events',
  'position_entries',
  'cash_entries',
  'cash_checkpoints',
  'calibration_entries',
  'trade_journals',
  'quotes_cache',
  'fx_rates',
  'fx_history',
  'portfolio_snapshots',
  'rebalance_targets',
  'credit_cards',
  'credit_card_statements',
  'recurring_obligations',
  'obligation_instances',
  'repayment_payments',
  'payment_allocations',
  'alert_rules',
  'alert_events',
  'reminder_dispatches'
] as const

export const SCHEMA_V3_EXTRA_TABLES = [
  'instruments',
  'price_observations',
  'import_rules',
  'checkin_batches'
] as const

export const SCHEMA_V3_TABLES = [...SCHEMA_V1_TABLES, ...SCHEMA_V3_EXTRA_TABLES] as const

export const SCHEMA_V4_EXTRA_TABLES = [
  'benchmark_definitions',
  'benchmark_points'
] as const

export const SCHEMA_V4_TABLES = [...SCHEMA_V3_TABLES, ...SCHEMA_V4_EXTRA_TABLES] as const

export const SCHEMA_V5_EXTRA_TABLES = [
  'income_announcements',
  'taxonomy_dimensions',
  'taxonomy_nodes',
  'asset_taxonomy_assignments',
  'watchlist_items',
  'fund_disclosures'
] as const

export const SCHEMA_V5_TABLES = [...SCHEMA_V4_TABLES, ...SCHEMA_V5_EXTRA_TABLES] as const

export const SCHEMA_V6_EXTRA_TABLES = [
  'intel_feeds',
  'intel_items_cache',
  'kol_portfolios'
] as const

export const SCHEMA_V6_TABLES = [...SCHEMA_V5_TABLES, ...SCHEMA_V6_EXTRA_TABLES] as const

export const SCHEMA_V7_EXTRA_TABLES = [
  'reconciliation_locks',
  'agent_analysis_reports',
  'decision_signals',
  'decision_signal_outcomes'
] as const

export const SCHEMA_V7_TABLES = [...SCHEMA_V6_TABLES, ...SCHEMA_V7_EXTRA_TABLES] as const
export const SCHEMA_V8_TABLES = SCHEMA_V7_TABLES
export const SCHEMA_V9_EXTRA_TABLES = ['research_memory_entries'] as const
export const SCHEMA_V9_TABLES = [...SCHEMA_V8_TABLES, ...SCHEMA_V9_EXTRA_TABLES] as const
export const SCHEMA_V10_EXTRA_TABLES = ['research_sessions', 'research_messages'] as const
export const SCHEMA_V10_TABLES = [...SCHEMA_V9_TABLES, ...SCHEMA_V10_EXTRA_TABLES] as const
export const SCHEMA_V11_EXTRA_TABLES = [
  'wealth_goals',
  'contribution_limits',
  'sip_plans',
  'dividend_tax_rules',
  'ai_copilot_threads',
  'ai_copilot_messages'
] as const
export const SCHEMA_V11_TABLES = [...SCHEMA_V10_TABLES, ...SCHEMA_V11_EXTRA_TABLES] as const
export const SCHEMA_LATEST_TABLES = SCHEMA_V11_TABLES

export type SchemaV1TableName = (typeof SCHEMA_V1_TABLES)[number]
export type SchemaV3TableName = (typeof SCHEMA_V3_TABLES)[number]
export type SchemaV4TableName = (typeof SCHEMA_V4_TABLES)[number]
export type SchemaV5TableName = (typeof SCHEMA_V5_TABLES)[number]
export type SchemaV6TableName = (typeof SCHEMA_V6_TABLES)[number]
export type SchemaV7TableName = (typeof SCHEMA_V7_TABLES)[number]
export type SchemaV8TableName = (typeof SCHEMA_V8_TABLES)[number]
export type SchemaV9TableName = (typeof SCHEMA_V9_TABLES)[number]
export type SchemaV10TableName = (typeof SCHEMA_V10_TABLES)[number]
export type SchemaV11TableName = (typeof SCHEMA_V11_TABLES)[number]

const CURRENCY_CHECK = "IN ('CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW')"
const MARKET_CHECK =
  "IN ('CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'JP', 'KR', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD')"
const ASSET_CLASS_CHECK =
  "IN ('equity_cn', 'equity_hk', 'equity_us', 'equity_global', 'etf', 'mutual_fund', 'cash', 'fixed_income', 'gold', 'crypto', 'bank_wealth', 'real_estate', 'liability', 'other')"
const PRICE_UNIT_CHECK = "IN ('share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat')"

export const SCHEMA_V3_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS instruments (
    id TEXT PRIMARY KEY,
    canonical_key TEXT NOT NULL UNIQUE,
    market TEXT NOT NULL CHECK (market ${MARKET_CHECK}),
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit ${PRICE_UNIT_CHECK}),
    asset_class TEXT NOT NULL CHECK (asset_class ${ASSET_CLASS_CHECK}),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS price_observations (
    id TEXT PRIMARY KEY,
    instrument_id TEXT NOT NULL REFERENCES instruments(id),
    trade_date TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    first_available_at TEXT NOT NULL,
    price_scaled INTEGER NOT NULL CHECK (price_scaled > 0),
    prev_close_scaled INTEGER CHECK (prev_close_scaled IS NULL OR prev_close_scaled > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit ${PRICE_UNIT_CHECK}),
    price_type TEXT NOT NULL CHECK (price_type IN ('close', 'official_nav', 'spot', 'manual')),
    source TEXT NOT NULL,
    is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1)),
    is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (instrument_id, trade_date, price_type)
  );`,

  `CREATE TABLE IF NOT EXISTS import_rules (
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
  );`,

  `CREATE TABLE IF NOT EXISTS checkin_batches (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    as_of_date TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_price_observations_instrument_date
    ON price_observations(instrument_id, trade_date DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_import_rules_priority
    ON import_rules(enabled, priority ASC, id ASC);`
]

export const SCHEMA_V4_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS benchmark_definitions (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('index_price', 'index_total_return', 'gold_cn', 'gold_intl', 'cpi_monthly', 'custom_blend')),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit ${PRICE_UNIT_CHECK}),
    symbol TEXT,
    market TEXT CHECK (market IS NULL OR market ${MARKET_CHECK}),
    provider_source TEXT NOT NULL,
    license_note TEXT NOT NULL,
    blend_components_json TEXT,
    rebalance_freq TEXT NOT NULL DEFAULT 'none' CHECK (rebalance_freq IN ('none', 'monthly', 'quarterly', 'annual')),
    is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS benchmark_points (
    benchmark_id TEXT NOT NULL REFERENCES benchmark_definitions(id) ON DELETE CASCADE,
    point_date TEXT NOT NULL,
    value_scaled INTEGER NOT NULL CHECK (value_scaled > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    source TEXT NOT NULL,
    is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
    first_available_at TEXT NOT NULL,
    PRIMARY KEY (benchmark_id, point_date)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_benchmark_points_benchmark_date
    ON benchmark_points(benchmark_id, point_date DESC);`
]

export function buildLedgerEventsTableDdl(tableName = 'ledger_events'): string {
  return `CREATE TABLE IF NOT EXISTS ${tableName} (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL CHECK (event_type IN (
      'BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'DIVIDEND_TAX_ADJUSTMENT', 'DRIP', 'FEE', 'SPLIT',
      'TRANSFER_INTERNAL', 'TRANSFER_EXTERNAL', 'OPENING_POSITION', 'LEGACY_MATCHED',
      'DEPOSIT', 'WITHDRAW', 'CONTRIBUTION', 'REDEMPTION', 'VALUATION',
      'FUND_SUBSCRIBE_PENDING', 'FUND_SUBSCRIBE_CONFIRM', 'REPAYMENT', 'CALIBRATION', 'REVERSAL'
    )),
    event_date TEXT NOT NULL,
    seq_in_day INTEGER NOT NULL DEFAULT 0,
    reverses_event_id TEXT REFERENCES ledger_events(id),
    transfer_pair_id TEXT,
    batch_id TEXT,
    source_operation_id TEXT,
    operation_hash TEXT,
    op_priority_rank INTEGER NOT NULL DEFAULT 20,
    related_event_id TEXT REFERENCES ledger_events(id),
    is_special_distribution INTEGER NOT NULL DEFAULT 0 CHECK (is_special_distribution IN (0, 1)),
    tax_unknown INTEGER NOT NULL DEFAULT 0 CHECK (tax_unknown IN (0, 1)),
    source TEXT NOT NULL CHECK (source IN ('manual', 'csv', 'repayment', 'system')),
    institution_code TEXT,
    external_account_ref TEXT,
    external_tx_id TEXT,
    content_fingerprint TEXT NOT NULL,
    note TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    matched_rule_id TEXT,
    matched_rule_version INTEGER,
    import_preset_id TEXT,
    created_at TEXT NOT NULL
  );`
}

export const LEDGER_EVENTS_INDEX_DDL_STATEMENTS: readonly string[] = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_events_external_idempotency
    ON ledger_events(institution_code, external_account_ref, external_tx_id)
    WHERE external_tx_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_events_date_seq ON ledger_events(event_date, seq_in_day);`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_events_fingerprint ON ledger_events(content_fingerprint);`
]

export const SCHEMA_V5_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS income_announcements (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES assets(id),
    instrument_id TEXT REFERENCES instruments(id),
    kind TEXT NOT NULL CHECK (kind IN ('dividend', 'interest')),
    ex_date TEXT,
    pay_date TEXT NOT NULL,
    per_unit_gross_scaled INTEGER CHECK (per_unit_gross_scaled IS NULL OR per_unit_gross_scaled > 0),
    estimated_total_gross_minor INTEGER NOT NULL CHECK (estimated_total_gross_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    is_special INTEGER NOT NULL DEFAULT 0 CHECK (is_special IN (0, 1)),
    source TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS taxonomy_dimensions (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('allocation', 'free_tag')),
    description TEXT,
    is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS taxonomy_nodes (
    id TEXT PRIMARY KEY,
    dimension_id TEXT NOT NULL REFERENCES taxonomy_dimensions(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES taxonomy_nodes(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    UNIQUE (dimension_id, code)
  );`,

  `CREATE TABLE IF NOT EXISTS asset_taxonomy_assignments (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    dimension_id TEXT NOT NULL REFERENCES taxonomy_dimensions(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES taxonomy_nodes(id) ON DELETE CASCADE,
    weight_bps INTEGER NOT NULL CHECK (weight_bps > 0 AND weight_bps <= 10000),
    effective_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (asset_id, dimension_id, node_id)
  );`,

  `CREATE TABLE IF NOT EXISTS watchlist_items (
    id TEXT PRIMARY KEY,
    instrument_id TEXT REFERENCES instruments(id),
    market TEXT NOT NULL CHECK (market ${MARKET_CHECK}),
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit ${PRICE_UNIT_CHECK}),
    asset_class TEXT NOT NULL CHECK (asset_class ${ASSET_CLASS_CHECK}),
    target_buy_price_scaled INTEGER CHECK (target_buy_price_scaled IS NULL OR target_buy_price_scaled > 0),
    drawdown_from_high_bps INTEGER CHECK (drawdown_from_high_bps IS NULL OR (drawdown_from_high_bps > 0 AND drawdown_from_high_bps < 10000)),
    high_52w_price_scaled INTEGER CHECK (high_52w_price_scaled IS NULL OR high_52w_price_scaled > 0),
    thesis_note TEXT,
    strategy_tag TEXT,
    latest_price_scaled INTEGER CHECK (latest_price_scaled IS NULL OR latest_price_scaled > 0),
    latest_quote_at TEXT,
    latest_quote_fetched_at TEXT,
    latest_quote_source TEXT,
    alert_rule_id TEXT REFERENCES alert_rules(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (market, symbol, currency)
  );`,

  `CREATE TABLE IF NOT EXISTS fund_disclosures (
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
    UNIQUE (fund_symbol, report_period)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_income_announcements_asset_pay
    ON income_announcements(asset_id, pay_date);`,

  `CREATE INDEX IF NOT EXISTS idx_taxonomy_nodes_dimension
    ON taxonomy_nodes(dimension_id, sort_order ASC);`,

  `CREATE INDEX IF NOT EXISTS idx_asset_taxonomy_dim_asset
    ON asset_taxonomy_assignments(dimension_id, asset_id);`,

  `CREATE INDEX IF NOT EXISTS idx_watchlist_items_market_symbol
    ON watchlist_items(market, symbol);`,

  `CREATE INDEX IF NOT EXISTS idx_fund_disclosures_symbol_period
    ON fund_disclosures(fund_symbol, report_period DESC);`
]

export const SCHEMA_V6_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS intel_feeds (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('official_rss', 'finance_rss', 'custom_rss')),
    region TEXT NOT NULL CHECK (region IN ('cn', 'global')),
    license_note TEXT NOT NULL,
    is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    etag TEXT,
    last_modified TEXT,
    last_success_at TEXT,
    paused_until TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS intel_items_cache (
    id TEXT PRIMARY KEY,
    feed_id TEXT NOT NULL REFERENCES intel_feeds(id) ON DELETE CASCADE,
    feed_name TEXT NOT NULL,
    region TEXT NOT NULL CHECK (region IN ('cn', 'global')),
    title TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    link_url TEXT NOT NULL,
    published_at TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS kol_portfolios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('sec_13f', 'custom_template')),
    cik TEXT,
    report_period TEXT,
    accession_no TEXT,
    amendment_type TEXT,
    disclosed_at TEXT NOT NULL,
    weight_scope_note TEXT NOT NULL,
    source_url TEXT,
    holdings_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_kol_portfolios_sec13f_unique
    ON kol_portfolios(cik, report_period, accession_no)
    WHERE cik IS NOT NULL AND accession_no IS NOT NULL;`,

  `CREATE INDEX IF NOT EXISTS idx_intel_items_cache_feed_pub
    ON intel_items_cache(feed_id, published_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_intel_items_cache_pub
    ON intel_items_cache(published_at DESC);`
]

// Schema v7: Month-End Reconciliation Locks, Local Agent Research Reports,
// Decision Signals & 3d/7d/30d Signal Outcomes (v0.7).
export const SCHEMA_V7_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS reconciliation_locks (
    id TEXT PRIMARY KEY,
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
  );`,

  `CREATE INDEX IF NOT EXISTS idx_reconciliation_locks_scope_date
    ON reconciliation_locks(scope, group_scope_key, locked_through_date DESC);`,

  `CREATE TABLE IF NOT EXISTS agent_analysis_reports (
    id TEXT PRIMARY KEY,
    profile TEXT NOT NULL CHECK (profile IN ('real', 'demo')),
    target_type TEXT NOT NULL DEFAULT 'portfolio' CHECK (target_type IN ('portfolio', 'symbol', 'watchlist')),
    symbol TEXT,
    asset_name TEXT,
    strategy_lens TEXT NOT NULL CHECK (strategy_lens IN ('rebalance_value', 'quality_growth', 'trend_anti_chase', 'crisis_hedge', 'dividend_cashflow')),
    provider TEXT NOT NULL CHECK (provider IN ('agy', 'codex', 'claude', 'ollama', 'custom_cli', 'manual_paste')),
    model_label TEXT,
    scope TEXT NOT NULL CHECK (scope IN ('net_worth', 'investment')),
    group_scope_key TEXT NOT NULL DEFAULT 'ALL',
    privacy_mode TEXT NOT NULL CHECK (privacy_mode IN ('full_amounts', 'privacy_ratio_only')),
    include_amounts INTEGER NOT NULL DEFAULT 1 CHECK (include_amounts IN (0, 1)),
    as_of_date TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    raw_score INTEGER,
    adjusted_score INTEGER,
    raw_action TEXT,
    final_action TEXT,
    guardrail_reason TEXT,
    artifact_json TEXT NOT NULL,
    raw_response_text TEXT,
    prompt_hash TEXT NOT NULL,
    signal_count INTEGER NOT NULL DEFAULT 0 CHECK (signal_count >= 0),
    context_pack_summary_json TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_agent_reports_created
    ON agent_analysis_reports(created_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_agent_reports_lens_date
    ON agent_analysis_reports(strategy_lens, as_of_date DESC);`,

  `CREATE TABLE IF NOT EXISTS decision_signals (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL REFERENCES agent_analysis_reports(id) ON DELETE CASCADE,
    asset_id TEXT,
    symbol TEXT NOT NULL,
    asset_name TEXT NOT NULL,
    market TEXT,
    currency TEXT,
    price_unit TEXT,
    strategy_lens TEXT NOT NULL CHECK (strategy_lens IN ('rebalance_value', 'quality_growth', 'trend_anti_chase', 'crisis_hedge', 'dividend_cashflow')),
    raw_score INTEGER NOT NULL CHECK (raw_score BETWEEN 0 AND 100),
    adjusted_score INTEGER NOT NULL CHECK (adjusted_score BETWEEN 0 AND 100),
    raw_action TEXT NOT NULL,
    final_action TEXT NOT NULL CHECK (final_action IN ('strong_buy', 'buy', 'watch', 'reduce', 'sell')),
    guardrail_applied INTEGER NOT NULL DEFAULT 0 CHECK (guardrail_applied IN (0, 1)),
    guardrail_reason TEXT,
    confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('high', 'medium', 'low')),
    thesis TEXT NOT NULL,
    invalidation_condition TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'invalidated', 'closed', 'archived')),
    status_reason TEXT,
    horizon_days INTEGER NOT NULL DEFAULT 30 CHECK (horizon_days BETWEEN 1 AND 365),
    entry_date TEXT NOT NULL,
    entry_price_scaled INTEGER CHECK (entry_price_scaled IS NULL OR entry_price_scaled > 0),
    entry_currency TEXT,
    target_price_scaled INTEGER CHECK (target_price_scaled IS NULL OR target_price_scaled > 0),
    stop_loss_price_scaled INTEGER CHECK (stop_loss_price_scaled IS NULL OR stop_loss_price_scaled > 0),
    target_buy_note TEXT,
    stop_loss_note TEXT,
    expires_at TEXT,
    invalidated_by_signal_id TEXT REFERENCES decision_signals(id) ON DELETE SET NULL,
    invalidation_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_decision_signals_report
    ON decision_signals(report_id);`,

  `CREATE INDEX IF NOT EXISTS idx_decision_signals_symbol_lens_status
    ON decision_signals(symbol, strategy_lens, status);`,

  `CREATE INDEX IF NOT EXISTS idx_decision_signals_asset_lens_status
    ON decision_signals(asset_id, strategy_lens, status);`,

  `CREATE INDEX IF NOT EXISTS idx_decision_signals_status_created
    ON decision_signals(status, created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS decision_signal_outcomes (
    id TEXT PRIMARY KEY,
    signal_id TEXT NOT NULL REFERENCES decision_signals(id) ON DELETE CASCADE,
    horizon TEXT NOT NULL CHECK (horizon IN ('3d', '7d', '30d', '60d')),
    horizon_days INTEGER NOT NULL CHECK (horizon_days IN (3, 7, 30, 60)),
    target_eval_date TEXT NOT NULL,
    observed_date TEXT,
    evaluated_at TEXT,
    observed_price_scaled INTEGER CHECK (observed_price_scaled IS NULL OR observed_price_scaled > 0),
    return_bps INTEGER,
    outcome_status TEXT NOT NULL DEFAULT 'pending' CHECK (outcome_status IN ('hit', 'miss', 'neutral', 'pending')),
    eval_calendar_mode TEXT NOT NULL DEFAULT 'trading_day' CHECK (eval_calendar_mode IN ('trading_day', 'calendar_day')),
    baseline_price_scaled INTEGER CHECK (baseline_price_scaled IS NULL OR baseline_price_scaled > 0),
    benchmark_code TEXT,
    benchmark_return_bps INTEGER,
    excess_return_bps INTEGER,
    mfe_bps INTEGER,
    mae_bps INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE (signal_id, horizon_days)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_signal_outcomes_pending
    ON decision_signal_outcomes(outcome_status, target_eval_date);`
]

// Schema v9: Auditable Research Memory & Enhanced 3d/7d/30d/60d Signal Evaluation (v0.11).
export const SCHEMA_V9_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS research_memory_entries (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    market TEXT CHECK (market IS NULL OR market ${MARKET_CHECK}),
    strategy_lens TEXT NOT NULL CHECK (strategy_lens IN ('rebalance_value', 'quality_growth', 'trend_anti_chase', 'crisis_hedge', 'dividend_cashflow')),
    report_id TEXT REFERENCES agent_analysis_reports(id) ON DELETE CASCADE,
    signal_id TEXT REFERENCES decision_signals(id) ON DELETE SET NULL,
    as_of_date TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('strong_buy', 'buy', 'watch', 'reduce', 'sell')),
    adjusted_score INTEGER NOT NULL CHECK (adjusted_score BETWEEN 0 AND 100),
    thesis_summary TEXT NOT NULL,
    invalidation_condition TEXT,
    key_risks_json TEXT NOT NULL DEFAULT '[]',
    key_catalysts_json TEXT NOT NULL DEFAULT '[]',
    technical_regime TEXT,
    outcome_30d_verdict TEXT CHECK (outcome_30d_verdict IS NULL OR outcome_30d_verdict IN ('hit', 'miss', 'neutral', 'pending')),
    outcome_30d_return_bps INTEGER,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_research_memory_symbol_date
    ON research_memory_entries(symbol, market, as_of_date DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_research_memory_signal
    ON research_memory_entries(signal_id);`
]

// Schema v10: Persistent Multi-Turn Research Sessions & Messages (v1.2.0).
export const SCHEMA_V10_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS research_sessions (
    id TEXT PRIMARY KEY,
    identity_key TEXT NOT NULL,
    symbol TEXT NOT NULL,
    market TEXT NOT NULL,
    title TEXT NOT NULL,
    strategy_lens TEXT NOT NULL DEFAULT 'rebalance_value',
    privacy_mode TEXT NOT NULL CHECK (privacy_mode IN ('full_amounts', 'privacy_ratio_only')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS research_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    prompt_hash TEXT,
    provider TEXT,
    warnings_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_research_sessions_identity_updated
    ON research_sessions(identity_key, updated_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_research_sessions_updated
    ON research_sessions(updated_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_research_messages_session_created
    ON research_messages(session_id, created_at ASC);`
]

// Schema v11: Wealth Goals, Contribution Limits, SIP/DCA Plans, Dividend Tax Rules,
// and Persistent AI Copilot Threads & Messages (v1.9.0).
export const SCHEMA_V11_NEW_TABLE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS wealth_goals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('emergency', 'home', 'education', 'fire', 'custom')),
    target_amount_minor INTEGER NOT NULL CHECK (target_amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    target_date TEXT NOT NULL,
    linked_account_ids_json TEXT NOT NULL DEFAULT '[]',
    linked_group_id TEXT REFERENCES portfolio_groups(id) ON DELETE SET NULL,
    monthly_contribution_minor INTEGER NOT NULL DEFAULT 0 CHECK (monthly_contribution_minor >= 0),
    expected_annual_return_bps INTEGER NOT NULL DEFAULT 600 CHECK (expected_annual_return_bps BETWEEN -2000 AND 5000),
    notes TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS contribution_limits (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tax_year INTEGER NOT NULL CHECK (tax_year BETWEEN 1970 AND 2100),
    category TEXT NOT NULL CHECK (category IN ('cn_pension', 'us_ira', 'us_401k', 'hk_mpf', 'custom')),
    annual_limit_minor INTEGER NOT NULL CHECK (annual_limit_minor > 0),
    contributed_minor INTEGER NOT NULL DEFAULT 0 CHECK (contributed_minor >= 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    linked_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    notes TEXT,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS sip_plans (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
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
  );`,

  `CREATE TABLE IF NOT EXISTS dividend_tax_rules (
    id TEXT PRIMARY KEY,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('market', 'symbol')),
    scope_key TEXT NOT NULL,
    withholding_bps INTEGER NOT NULL CHECK (withholding_bps BETWEEN 0 AND 10000),
    updated_at TEXT NOT NULL,
    UNIQUE (scope_kind, scope_key)
  );`,

  `CREATE TABLE IF NOT EXISTS ai_copilot_threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    context_scope TEXT NOT NULL DEFAULT 'overview',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS ai_copilot_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES ai_copilot_threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    provider TEXT,
    model_label TEXT,
    proposed_actions_json TEXT,
    cited_symbols_json TEXT,
    created_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_wealth_goals_archived_date
    ON wealth_goals(archived, target_date ASC);`,

  `CREATE INDEX IF NOT EXISTS idx_contribution_limits_year
    ON contribution_limits(tax_year DESC, category);`,

  `CREATE INDEX IF NOT EXISTS idx_sip_plans_active_next
    ON sip_plans(active, next_run_date ASC);`,

  `CREATE INDEX IF NOT EXISTS idx_dividend_tax_rules_scope
    ON dividend_tax_rules(scope_kind, scope_key);`,

  `CREATE INDEX IF NOT EXISTS idx_ai_copilot_threads_updated
    ON ai_copilot_threads(updated_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_ai_copilot_messages_thread_created
    ON ai_copilot_messages(thread_id, created_at ASC);`
]

export const SCHEMA_V1_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS portfolio_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('investment', 'net_worth_only')),
    color TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
  );`,

  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    institution TEXT NOT NULL,
    account_type TEXT NOT NULL CHECK (account_type IN (
      'bank', 'broker', 'fund_platform', 'crypto_exchange', 'credit_card', 'cash_wallet', 'other'
    )),
    default_currency TEXT NOT NULL CHECK (default_currency ${CURRENCY_CHECK}),
    default_tracking_mode TEXT NOT NULL DEFAULT 'transactions_full' CHECK (default_tracking_mode IN ('balance_only', 'holdings_snapshot', 'transactions_full')),
    is_liquid_cash INTEGER NOT NULL DEFAULT 1 CHECK (is_liquid_cash IN (0, 1)),
    include_in_investment INTEGER NOT NULL DEFAULT 1 CHECK (include_in_investment IN (0, 1)),
    group_id TEXT NOT NULL REFERENCES portfolio_groups(id),
    notes TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
  );`,

  `CREATE TABLE IF NOT EXISTS instruments (
    id TEXT PRIMARY KEY,
    canonical_key TEXT NOT NULL UNIQUE,
    market TEXT NOT NULL CHECK (market ${MARKET_CHECK}),
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit ${PRICE_UNIT_CHECK}),
    asset_class TEXT NOT NULL CHECK (asset_class ${ASSET_CLASS_CHECK}),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    market TEXT NOT NULL CHECK (market ${MARKET_CHECK}),
    asset_class TEXT NOT NULL CHECK (asset_class ${ASSET_CLASS_CHECK}),
    name TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit IN ('share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat')),
    quote_mode TEXT NOT NULL CHECK (quote_mode IN ('auto', 'manual')),
    tracking_mode TEXT NOT NULL CHECK (tracking_mode IN ('ledger', 'calibration')),
    lot_size_scaled INTEGER NOT NULL DEFAULT 100000000 CHECK (lot_size_scaled > 0),
    allow_fractional INTEGER NOT NULL DEFAULT 1 CHECK (allow_fractional IN (0, 1)),
    min_trade_minor INTEGER NOT NULL DEFAULT 0 CHECK (min_trade_minor >= 0),
    default_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (default_fee_bps >= 0 AND default_fee_bps <= 10000),
    include_in_investment INTEGER NOT NULL DEFAULT 1 CHECK (include_in_investment IN (0, 1)),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    group_id TEXT REFERENCES portfolio_groups(id),
    instrument_id TEXT REFERENCES instruments(id),
    metadata_json TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    CHECK (asset_class NOT IN ('real_estate', 'liability') OR include_in_investment = 0),
    CHECK (market != 'GOLD_CN' OR (currency = 'CNY' AND price_unit = 'gram')),
    CHECK (market != 'GOLD_INTL' OR (currency = 'USD' AND price_unit = 'oz'))
  );`,

  buildLedgerEventsTableDdl('ledger_events'),

  `CREATE TABLE IF NOT EXISTS position_entries (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES ledger_events(id),
    asset_id TEXT NOT NULL REFERENCES assets(id),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    group_id_snapshot TEXT NOT NULL REFERENCES portfolio_groups(id),
    include_in_investment_snapshot INTEGER NOT NULL CHECK (include_in_investment_snapshot IN (0, 1)),
    quantity_delta_scaled INTEGER NOT NULL,
    unit_price_scaled INTEGER NOT NULL CHECK (unit_price_scaled >= 0),
    gross_amount_minor INTEGER NOT NULL,
    fee_minor INTEGER NOT NULL DEFAULT 0,
    tax_minor INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    tx_fx_rate_micros INTEGER NOT NULL CHECK (tx_fx_rate_micros > 0),
    base_amount_minor INTEGER NOT NULL,
    cost_basis_override_minor INTEGER,
    split_ratio_micros INTEGER CHECK (split_ratio_micros IS NULL OR split_ratio_micros > 0),
    pending_status TEXT NOT NULL DEFAULT 'settled' CHECK (pending_status IN ('settled', 'pending_confirm', 'cancelled'))
  );`,

  `CREATE TABLE IF NOT EXISTS cash_entries (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES ledger_events(id),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    group_id_snapshot TEXT NOT NULL REFERENCES portfolio_groups(id),
    include_in_investment_snapshot INTEGER NOT NULL CHECK (include_in_investment_snapshot IN (0, 1)),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    amount_delta_minor INTEGER NOT NULL,
    tx_fx_rate_micros INTEGER NOT NULL CHECK (tx_fx_rate_micros > 0),
    base_amount_minor INTEGER NOT NULL,
    settlement_status TEXT NOT NULL DEFAULT 'settled' CHECK (settlement_status IN ('settled', 'unsettled', 'frozen')),
    entry_role TEXT NOT NULL CHECK (entry_role IN (
      'trade_settlement', 'dividend', 'fee_tax', 'deposit_withdraw',
      'contribution_redemption', 'repayment', 'internal_transfer', 'reconcile_adj', 'reversal'
    ))
  );`,

  `CREATE TABLE IF NOT EXISTS cash_checkpoints (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES ledger_events(id),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    observed_total_balance_minor INTEGER NOT NULL,
    frozen_balance_minor INTEGER NOT NULL DEFAULT 0 CHECK (frozen_balance_minor >= 0),
    observed_date TEXT NOT NULL,
    seq_in_day INTEGER NOT NULL DEFAULT 0,
    note TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS calibration_entries (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES ledger_events(id),
    asset_id TEXT NOT NULL REFERENCES assets(id),
    entry_kind TEXT NOT NULL CHECK (entry_kind IN ('CONTRIBUTION', 'REDEMPTION', 'VALUATION', 'CALIBRATION')),
    observed_date TEXT NOT NULL,
    seq_in_day INTEGER NOT NULL DEFAULT 0,
    observed_balance_minor INTEGER NOT NULL,
    principal_cost_minor INTEGER NOT NULL CHECK (principal_cost_minor >= 0),
    linked_cash_account_id TEXT REFERENCES accounts(id),
    note TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS trade_journals (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE REFERENCES ledger_events(id),
    thesis TEXT NOT NULL,
    strategy_tag TEXT,
    emotion_tag TEXT,
    target_price_scaled INTEGER,
    stop_loss_price_scaled INTEGER,
    review_notes TEXT,
    reviewed_at TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS quotes_cache (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id),
    official_price_scaled INTEGER NOT NULL CHECK (official_price_scaled >= 0),
    prev_close_scaled INTEGER,
    change_bps INTEGER,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit IN ('share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat')),
    quote_at TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    nav_date TEXT,
    source TEXT NOT NULL,
    manual_override_price_scaled INTEGER,
    manual_override_at TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS fx_rates (
    pair TEXT PRIMARY KEY,
    rate_micros INTEGER NOT NULL CHECK (rate_micros > 0),
    quote_at TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    source TEXT NOT NULL,
    manual_override_micros INTEGER CHECK (manual_override_micros IS NULL OR manual_override_micros > 0)
  );`,

  `CREATE TABLE IF NOT EXISTS fx_history (
    pair TEXT NOT NULL,
    rate_date TEXT NOT NULL,
    rate_micros INTEGER NOT NULL CHECK (rate_micros > 0),
    source TEXT NOT NULL,
    observed_at TEXT,
    first_available_at TEXT,
    is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
    PRIMARY KEY (pair, rate_date)
  );`,

  `CREATE TABLE IF NOT EXISTS price_observations (
    id TEXT PRIMARY KEY,
    instrument_id TEXT NOT NULL REFERENCES instruments(id),
    trade_date TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    first_available_at TEXT NOT NULL,
    price_scaled INTEGER NOT NULL CHECK (price_scaled > 0),
    prev_close_scaled INTEGER CHECK (prev_close_scaled IS NULL OR prev_close_scaled > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    price_unit TEXT NOT NULL CHECK (price_unit ${PRICE_UNIT_CHECK}),
    price_type TEXT NOT NULL CHECK (price_type IN ('close', 'official_nav', 'spot', 'manual')),
    source TEXT NOT NULL,
    is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1)),
    is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (instrument_id, trade_date, price_type)
  );`,

  `CREATE TABLE IF NOT EXISTS portfolio_snapshots (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('net_worth', 'investment')),
    group_scope_key TEXT NOT NULL,
    snapshot_date TEXT NOT NULL,
    base_currency TEXT NOT NULL CHECK (base_currency ${CURRENCY_CHECK}),
    version INTEGER NOT NULL DEFAULT 1,
    valuation_as_of TEXT NOT NULL,
    total_assets_minor INTEGER NOT NULL,
    total_liabilities_minor INTEGER NOT NULL,
    net_worth_minor INTEGER NOT NULL,
    bod_external_cashflow_minor INTEGER NOT NULL DEFAULT 0,
    nav_unit_micros INTEGER,
    recalc_dirty INTEGER NOT NULL DEFAULT 0 CHECK (recalc_dirty IN (0, 1)),
    valuation_audit_json TEXT,
    UNIQUE (scope, group_scope_key, snapshot_date, base_currency, version)
  );`,

  `CREATE TABLE IF NOT EXISTS rebalance_targets (
    id TEXT PRIMARY KEY,
    group_scope_key TEXT NOT NULL,
    target_level TEXT NOT NULL CHECK (target_level IN ('asset_class', 'holding')),
    template_name TEXT,
    target_weights_json TEXT NOT NULL,
    drift_threshold_bps INTEGER NOT NULL DEFAULT 500 CHECK (drift_threshold_bps >= 0 AND drift_threshold_bps <= 5000),
    min_trade_minor INTEGER NOT NULL DEFAULT 0 CHECK (min_trade_minor >= 0),
    updated_at TEXT NOT NULL,
    UNIQUE (group_scope_key, target_level)
  );`,

  `CREATE TABLE IF NOT EXISTS credit_cards (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    card_name TEXT NOT NULL,
    issuer TEXT NOT NULL,
    last4 TEXT NOT NULL CHECK (length(last4) = 4),
    credit_limit_minor INTEGER NOT NULL CHECK (credit_limit_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    calendar_tz TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    statement_day INTEGER NOT NULL CHECK (statement_day BETWEEN 1 AND 31),
    due_day_type TEXT NOT NULL CHECK (due_day_type IN ('fixed_day', 'days_after_statement')),
    due_day_value INTEGER NOT NULL CHECK (due_day_value BETWEEN 1 AND 60),
    due_month_offset TEXT NOT NULL CHECK (due_month_offset IN ('same_month', 'next_month', 'auto')),
    default_cash_account_id TEXT NOT NULL REFERENCES accounts(id),
    repay_mode TEXT NOT NULL CHECK (repay_mode IN ('manual', 'auto_debit')),
    remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
    remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    notes TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS credit_card_statements (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES credit_cards(id),
    cycle_key TEXT NOT NULL,
    statement_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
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
  );`,

  `CREATE TABLE IF NOT EXISTS recurring_obligations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dca', 'fixed_maturity', 'other_mandatory')),
    target_asset_id TEXT REFERENCES assets(id),
    linked_cash_account_id TEXT NOT NULL REFERENCES accounts(id),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
    repay_mode TEXT NOT NULL CHECK (repay_mode IN ('manual', 'auto_debit')),
    remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
    remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
  );`,

  `CREATE TABLE IF NOT EXISTS obligation_instances (
    id TEXT PRIMARY KEY,
    obligation_id TEXT NOT NULL REFERENCES recurring_obligations(id),
    cycle_key TEXT NOT NULL,
    due_date TEXT NOT NULL,
    expected_amount_minor INTEGER NOT NULL CHECK (expected_amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    linked_cash_account_id_snapshot TEXT NOT NULL REFERENCES accounts(id),
    status TEXT NOT NULL CHECK (status IN ('upcoming', 'due', 'partial', 'paid', 'overdue', 'skipped')),
    UNIQUE (obligation_id, cycle_key)
  );`,

  `CREATE TABLE IF NOT EXISTS repayment_payments (
    id TEXT PRIMARY KEY,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('card_statement', 'obligation_instance')),
    statement_id TEXT REFERENCES credit_card_statements(id),
    obligation_instance_id TEXT REFERENCES obligation_instances(id),
    cycle_key TEXT NOT NULL,
    ledger_event_id TEXT NOT NULL REFERENCES ledger_events(id),
    idempotency_key TEXT NOT NULL UNIQUE,
    bill_currency TEXT NOT NULL CHECK (bill_currency ${CURRENCY_CHECK}),
    bill_offset_minor INTEGER NOT NULL CHECK (bill_offset_minor > 0),
    cash_currency TEXT NOT NULL CHECK (cash_currency ${CURRENCY_CHECK}),
    cash_deducted_minor INTEGER NOT NULL CHECK (cash_deducted_minor > 0),
    fx_rate_micros INTEGER NOT NULL CHECK (fx_rate_micros > 0),
    paid_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
    reverses_payment_id TEXT REFERENCES repayment_payments(id),
    CHECK (
      (target_kind = 'card_statement' AND obligation_instance_id IS NULL) OR
      (target_kind = 'obligation_instance' AND obligation_instance_id IS NOT NULL AND statement_id IS NULL)
    )
  );`,

  `CREATE TABLE IF NOT EXISTS payment_allocations (
    payment_id TEXT NOT NULL REFERENCES repayment_payments(id),
    statement_id TEXT NOT NULL REFERENCES credit_card_statements(id),
    allocated_minor INTEGER NOT NULL CHECK (allocated_minor > 0),
    PRIMARY KEY (payment_id, statement_id)
  );`,

  `CREATE TABLE IF NOT EXISTS alert_rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (
      'price_above', 'price_below', 'daily_change_pct', 'drift_bps', 'low_balance', 'shortfall'
    )),
    asset_id TEXT REFERENCES assets(id),
    account_id TEXT REFERENCES accounts(id),
    group_scope_key TEXT,
    threshold_value INTEGER NOT NULL,
    cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 1),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS alert_events (
    id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
    triggered_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'acknowledged', 'dismissed')),
    context_summary TEXT NOT NULL,
    metrics_json TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS reminder_dispatches (
    id TEXT PRIMARY KEY,
    trigger_target_key TEXT NOT NULL,
    remind_trigger_key TEXT NOT NULL,
    dispatched_at TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('os_notification', 'in_app')),
    UNIQUE (trigger_target_key, remind_trigger_key)
  );`,

  `CREATE TABLE IF NOT EXISTS import_rules (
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
  );`,

  `CREATE TABLE IF NOT EXISTS checkin_batches (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    as_of_date TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,

  // Indexes (including critical Spec §3.3 partial unique index for bank/broker idempotency)
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_events_external_idempotency
    ON ledger_events(institution_code, external_account_ref, external_tx_id)
    WHERE external_tx_id IS NOT NULL;`,

  `CREATE INDEX IF NOT EXISTS idx_accounts_group ON accounts(group_id);`,
  `CREATE INDEX IF NOT EXISTS idx_assets_account ON assets(account_id);`,
  `CREATE INDEX IF NOT EXISTS idx_assets_group ON assets(group_id);`,
  `CREATE INDEX IF NOT EXISTS idx_assets_instrument ON assets(instrument_id);`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_events_date_seq ON ledger_events(event_date, seq_in_day);`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_events_fingerprint ON ledger_events(content_fingerprint);`,
  `CREATE INDEX IF NOT EXISTS idx_position_entries_event ON position_entries(event_id);`,
  `CREATE INDEX IF NOT EXISTS idx_position_entries_asset ON position_entries(asset_id);`,
  `CREATE INDEX IF NOT EXISTS idx_cash_entries_event ON cash_entries(event_id);`,
  `CREATE INDEX IF NOT EXISTS idx_cash_entries_account_currency ON cash_entries(account_id, currency);`,
  `CREATE INDEX IF NOT EXISTS idx_cash_checkpoints_lookup ON cash_checkpoints(account_id, currency, observed_date, seq_in_day);`,
  `CREATE INDEX IF NOT EXISTS idx_calibration_entries_asset_date ON calibration_entries(asset_id, observed_date, seq_in_day);`,
  `CREATE INDEX IF NOT EXISTS idx_snapshots_scope_date ON portfolio_snapshots(scope, group_scope_key, snapshot_date);`,
  `CREATE INDEX IF NOT EXISTS idx_card_statements_card_due ON credit_card_statements(card_id, due_date);`,
  `CREATE INDEX IF NOT EXISTS idx_obligation_instances_due ON obligation_instances(due_date, status);`,
  `CREATE INDEX IF NOT EXISTS idx_repayment_payments_statement ON repayment_payments(statement_id);`,
  `CREATE INDEX IF NOT EXISTS idx_repayment_payments_obligation ON repayment_payments(obligation_instance_id);`,
  `CREATE INDEX IF NOT EXISTS idx_repayment_payments_ledger ON repayment_payments(ledger_event_id);`,
  `CREATE INDEX IF NOT EXISTS idx_alert_events_rule_time ON alert_events(rule_id, triggered_at);`,
  `CREATE INDEX IF NOT EXISTS idx_price_observations_instrument_date ON price_observations(instrument_id, trade_date DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_import_rules_priority ON import_rules(enabled, priority ASC, id ASC);`,
  ...SCHEMA_V4_NEW_TABLE_DDL_STATEMENTS,
  ...SCHEMA_V5_NEW_TABLE_DDL_STATEMENTS,
  ...SCHEMA_V6_NEW_TABLE_DDL_STATEMENTS,
  ...SCHEMA_V7_NEW_TABLE_DDL_STATEMENTS,
  ...SCHEMA_V9_NEW_TABLE_DDL_STATEMENTS,
  ...SCHEMA_V10_NEW_TABLE_DDL_STATEMENTS,
  ...SCHEMA_V11_NEW_TABLE_DDL_STATEMENTS
]


export const SCHEMA_ROUND5_TABLES = [
  'valuation_snapshots',
  'estimate_calibrations',
  'market_watchlists',
  'market_alerts',
  'disclosure_subscriptions',
  'disclosure_inbox_items',
  'daily_brief_records'
] as const

export const SCHEMA_V1_GILDSTEP_EXTRA_TABLES = [
  'local_preferences',
  'ledger_operations',
  'corporate_actions',
  'holdings_snapshots',
  'goals',
  'dca_plans',
  'obligations',
  'watchlist',
  'tags',
  'entity_tags',
  'csv_import_presets',
  'import_batches',
  'sync_outbox',
  'sync_inbox',
  'sync_cursors',
  'sync_conflicts',
  'trusted_devices',
  'vault_key_ring',
  'sync_checkpoints',
  'sync_checkpoint_acks',
  'sync_transport_configs',
  ...SCHEMA_ROUND5_TABLES
] as const

export const SCHEMA_V1_GILDSTEP_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS local_preferences (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS ledger_operations (
    operation_id TEXT PRIMARY KEY,
    protocol_version INTEGER NOT NULL DEFAULT 1 CHECK (protocol_version = 1),
    ledger_id TEXT NOT NULL,
    key_epoch INTEGER NOT NULL DEFAULT 1 CHECK (key_epoch >= 1),
    actor_id TEXT NOT NULL,
    actor_epoch INTEGER NOT NULL DEFAULT 1 CHECK (actor_epoch >= 1),
    actor_seq INTEGER NOT NULL CHECK (actor_seq >= 1),
    dependencies_json TEXT NOT NULL DEFAULT '{}',
    hlc TEXT NOT NULL,
    batch_id TEXT,
    batch_size INTEGER CHECK (batch_size IS NULL OR batch_size >= 1),
    batch_index INTEGER CHECK (batch_index IS NULL OR batch_index >= 0),
    base_version TEXT,
    business_date TEXT NOT NULL,
    intraday_sequence INTEGER,
    rules_version INTEGER NOT NULL DEFAULT 1 CHECK (rules_version >= 1),
    op_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    recorded_at_utc TEXT NOT NULL,
    previous_hash TEXT NOT NULL,
    operation_hash TEXT NOT NULL UNIQUE,
    actor_signature_b64 TEXT NOT NULL DEFAULT '',
    apply_status TEXT NOT NULL DEFAULT 'applied' CHECK (apply_status IN ('pending', 'applied', 'quarantined', 'rejected')),
    quarantine_conflict_id TEXT,
    UNIQUE (actor_id, actor_epoch, actor_seq)
  );`,

  `CREATE TABLE IF NOT EXISTS corporate_actions (
    id TEXT PRIMARY KEY,
    source_operation_id TEXT REFERENCES ledger_operations(operation_id),
    instrument_id TEXT REFERENCES instruments(id),
    asset_id TEXT REFERENCES assets(id),
    account_id TEXT REFERENCES accounts(id),
    action_type TEXT NOT NULL CHECK (action_type IN ('SPLIT', 'REVERSE_SPLIT', 'DIVIDEND', 'STOCK_DIVIDEND', 'SPINOFF', 'BONUS_ISSUE')),
    ex_date TEXT NOT NULL,
    record_date TEXT,
    pay_date TEXT,
    ratio_numerator TEXT,
    ratio_denominator TEXT,
    split_ratio_micros INTEGER CHECK (split_ratio_micros IS NULL OR split_ratio_micros > 0),
    cash_per_unit_scaled INTEGER CHECK (cash_per_unit_scaled IS NULL OR cash_per_unit_scaled >= 0),
    currency TEXT CHECK (currency IS NULL OR currency ${CURRENCY_CHECK}),
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending_confirm', 'confirmed', 'reversed')),
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS holdings_snapshots (
    id TEXT PRIMARY KEY,
    source_operation_id TEXT REFERENCES ledger_operations(operation_id),
    event_id TEXT REFERENCES ledger_events(id),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    asset_id TEXT NOT NULL REFERENCES assets(id),
    instrument_id TEXT REFERENCES instruments(id),
    as_of_date TEXT NOT NULL,
    quantity_scaled INTEGER NOT NULL CHECK (quantity_scaled >= 0),
    cost_basis_minor INTEGER,
    market_value_minor INTEGER,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    tx_fx_rate_micros INTEGER NOT NULL DEFAULT 1000000 CHECK (tx_fx_rate_micros > 0),
    is_opening_snapshot INTEGER NOT NULL DEFAULT 1 CHECK (is_opening_snapshot IN (0, 1)),
    overlap_calibrated INTEGER NOT NULL DEFAULT 0 CHECK (overlap_calibrated IN (0, 1)),
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('emergency', 'home', 'education', 'fire', 'custom')),
    target_amount_minor INTEGER NOT NULL CHECK (target_amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    target_date TEXT NOT NULL,
    linked_account_ids_json TEXT NOT NULL DEFAULT '[]',
    linked_group_id TEXT REFERENCES portfolio_groups(id) ON DELETE SET NULL,
    monthly_contribution_minor INTEGER NOT NULL DEFAULT 0 CHECK (monthly_contribution_minor >= 0),
    expected_annual_return_bps INTEGER NOT NULL DEFAULT 600 CHECK (expected_annual_return_bps BETWEEN -2000 AND 5000),
    notes TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS dca_plans (
    id TEXT PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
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
  );`,

  `CREATE TABLE IF NOT EXISTS obligations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dca', 'fixed_maturity', 'credit_card_bill', 'other_mandatory')),
    target_asset_id TEXT REFERENCES assets(id),
    linked_cash_account_id TEXT NOT NULL REFERENCES accounts(id),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
    repay_mode TEXT NOT NULL CHECK (repay_mode IN ('manual', 'auto_debit')),
    remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
    remind_time_hhmm TEXT NOT NULL DEFAULT '09:00',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS watchlist (
    id TEXT PRIMARY KEY,
    instrument_id TEXT REFERENCES instruments(id),
    market TEXT NOT NULL CHECK (market ${MARKET_CHECK}),
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    quote_unit TEXT NOT NULL CHECK (quote_unit ${PRICE_UNIT_CHECK}),
    asset_class TEXT NOT NULL CHECK (asset_class ${ASSET_CLASS_CHECK}),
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
  );`,

  `CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '#75B89A',
    is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS entity_tags (
    entity_type TEXT NOT NULL CHECK (entity_type IN ('ledger_event', 'asset', 'account', 'watchlist')),
    entity_id TEXT NOT NULL,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    add_op_id TEXT NOT NULL,
    remove_op_id TEXT,
    PRIMARY KEY (entity_type, entity_id, tag_id, add_op_id)
  );`,

  `CREATE TABLE IF NOT EXISTS csv_import_presets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    broker_code TEXT,
    delimiter TEXT NOT NULL DEFAULT ',',
    encoding TEXT NOT NULL DEFAULT 'utf-8',
    header_row_index INTEGER NOT NULL DEFAULT 0 CHECK (header_row_index >= 0),
    column_mapping_json TEXT NOT NULL,
    default_market TEXT CHECK (default_market IS NULL OR default_market ${MARKET_CHECK}),
    default_currency TEXT CHECK (default_currency IS NULL OR default_currency ${CURRENCY_CHECK}),
    date_format TEXT NOT NULL DEFAULT 'YYYY-MM-DD',
    is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS import_batches (
    id TEXT PRIMARY KEY,
    file_sha256 TEXT NOT NULL,
    preset_id TEXT,
    row_count INTEGER NOT NULL CHECK (row_count >= 0),
    imported_count INTEGER NOT NULL CHECK (imported_count >= 0),
    skipped_duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_duplicate_count >= 0),
    row_hashes_json TEXT NOT NULL DEFAULT '[]',
    imported_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS sync_outbox (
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
  );`,

  `CREATE TABLE IF NOT EXISTS sync_inbox (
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
    processing_state TEXT NOT NULL DEFAULT 'received' CHECK (processing_state IN ('received', 'validated', 'pending', 'applied', 'quarantined', 'rejected')),
    pending_reason TEXT,
    error_code TEXT,
    received_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (transport_id, remote_object_ref)
  );`,

  `CREATE TABLE IF NOT EXISTS sync_cursors (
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
  );`,

  `CREATE TABLE IF NOT EXISTS sync_conflicts (
    conflict_id TEXT PRIMARY KEY,
    conflict_kind TEXT NOT NULL CHECK (conflict_kind IN (
      'broker_order_mismatch', 'concurrent_economic_edit', 'edit_vs_reversal',
      'concurrent_oversell', 'archived_account_write', 'reconciliation_lock_violation',
      'unknown_op_type', 'operation_hash_tampering', 'divergent_conflict_resolution',
      'missing_prerequisite_entity', 'other'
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
  );`,

  `CREATE TABLE IF NOT EXISTS trusted_devices (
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
  );`,

  `CREATE TABLE IF NOT EXISTS vault_key_ring (
    key_epoch INTEGER PRIMARY KEY CHECK (key_epoch >= 1),
    ledger_id TEXT NOT NULL,
    wrapped_master_key_b64 TEXT NOT NULL,
    wrap_mechanism TEXT NOT NULL CHECK (wrap_mechanism IN ('dpapi', 'android_keystore', 'passphrase_scrypt', 'x25519_ephemeral')),
    key_fingerprint_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    rotated_by_actor_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1))
  );`,

  `CREATE TABLE IF NOT EXISTS sync_checkpoints (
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
  );`,

  `CREATE TABLE IF NOT EXISTS sync_checkpoint_acks (
    checkpoint_id TEXT NOT NULL REFERENCES sync_checkpoints(checkpoint_id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES trusted_devices(device_id) ON DELETE CASCADE,
    acked_at TEXT NOT NULL,
    PRIMARY KEY (checkpoint_id, device_id)
  );`,

  `CREATE TABLE IF NOT EXISTS sync_transport_configs (
    transport_id TEXT PRIMARY KEY CHECK (transport_id IN ('google_drive', 'tailscale', 'lan', 'webdav', 'folder_saf')),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    config_json TEXT NOT NULL DEFAULT '{}',
    last_sync_at TEXT,
    last_status TEXT NOT NULL DEFAULT 'idle',
    last_error_code TEXT,
    updated_at TEXT NOT NULL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_ledger_ops_date_order ON ledger_operations(business_date ASC, intraday_sequence ASC, operation_hash ASC);`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_ops_batch ON ledger_operations(batch_id) WHERE batch_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_ops_entity ON ledger_operations(entity_type, entity_id);`,
  `CREATE INDEX IF NOT EXISTS idx_corporate_actions_asset_ex ON corporate_actions(asset_id, ex_date DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_holdings_snapshots_lookup ON holdings_snapshots(account_id, asset_id, as_of_date DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_entity_tags_lookup ON entity_tags(entity_type, entity_id);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_outbox_state ON sync_outbox(state, next_retry_at);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_inbox_state ON sync_inbox(processing_state, updated_at);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_inbox_batch ON sync_inbox(batch_id) WHERE batch_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status_bucket ON sync_conflicts(status, bucket_type, bucket_key);`,
  `CREATE INDEX IF NOT EXISTS idx_trusted_devices_status ON trusted_devices(status);`,

  `CREATE TABLE IF NOT EXISTS realtime_translation_cache (
    cache_key TEXT PRIMARY KEY,
    source_hash TEXT NOT NULL,
    target_locale TEXT NOT NULL CHECK (target_locale IN ('zh-CN', 'en')),
    translated_text TEXT NOT NULL,
    provider TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_realtime_translation_cache_updated ON realtime_translation_cache(updated_at DESC);`
]

export const REALTIME_TRANSLATION_CACHE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS realtime_translation_cache (
    cache_key TEXT PRIMARY KEY,
    source_hash TEXT NOT NULL,
    target_locale TEXT NOT NULL CHECK (target_locale IN ('zh-CN', 'en')),
    translated_text TEXT NOT NULL,
    provider TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_realtime_translation_cache_updated ON realtime_translation_cache(updated_at DESC);`
]

export const SCHEMA_ROUND5_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS valuation_snapshots (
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
  );`,

  `CREATE TABLE IF NOT EXISTS estimate_calibrations (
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
  );`,

  `CREATE TABLE IF NOT EXISTS market_watchlists (
    id TEXT PRIMARY KEY,
    list_kind TEXT NOT NULL DEFAULT 'watchlist' CHECK (list_kind IN ('watchlist', 'comparison', 'radar_pin')),
    symbol TEXT NOT NULL,
    market TEXT NOT NULL CHECK (market ${MARKET_CHECK}),
    display_name TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency ${CURRENCY_CHECK}),
    sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    tags_json TEXT NOT NULL DEFAULT '[]',
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (list_kind, market, symbol)
  );`,

  `CREATE TABLE IF NOT EXISTS market_alerts (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    market TEXT CHECK (market IS NULL OR market ${MARKET_CHECK}),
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
  );`,

  `CREATE TABLE IF NOT EXISTS disclosure_subscriptions (
    id TEXT PRIMARY KEY,
    entity_kind TEXT NOT NULL CHECK (entity_kind IN ('institution_13f', 'congress_ptr', 'insider_form4')),
    entity_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    external_identifier TEXT,
    notify_on_new_filing INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_new_filing IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (entity_kind, entity_id)
  );`,

  `CREATE TABLE IF NOT EXISTS disclosure_inbox_items (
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
  );`,

  `CREATE TABLE IF NOT EXISTS daily_brief_records (
    id TEXT PRIMARY KEY,
    brief_date TEXT NOT NULL,
    locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en')),
    headline_zh TEXT NOT NULL,
    headline_en TEXT NOT NULL,
    sections_json TEXT NOT NULL DEFAULT '[]',
    credibility_json TEXT NOT NULL DEFAULT '{}',
    generated_at TEXT NOT NULL,
    UNIQUE (brief_date, locale)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_valuation_snapshots_fund_date ON valuation_snapshots(fund_code, share_class, trade_date DESC, observed_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_estimate_calibrations_fund ON estimate_calibrations(fund_code, share_class);`,
  `CREATE INDEX IF NOT EXISTS idx_market_watchlists_kind_sort ON market_watchlists(list_kind, sort_order ASC);`,
  `CREATE INDEX IF NOT EXISTS idx_market_alerts_enabled_symbol ON market_alerts(enabled, symbol);`,
  `CREATE INDEX IF NOT EXISTS idx_disclosure_inbox_date ON disclosure_inbox_items(is_read, disclosed_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_daily_brief_date ON daily_brief_records(brief_date DESC);`
]

export const SCHEMA_LATEST_DDL_STATEMENTS: readonly string[] = [
  ...SCHEMA_V1_DDL_STATEMENTS,
  ...SCHEMA_V1_GILDSTEP_DDL_STATEMENTS,
  ...SCHEMA_ROUND5_DDL_STATEMENTS
]

/**
 * Tables carrying CURRENCY_CHECK or MARKET_CHECK (plus watchlist_items.latest_quote_source)
 * rebuilt cleanly in Schema v7 -> v8 so KRW currency & JP/KR markets are accepted everywhere.
 */
export const SCHEMA_V8_REBUILD_TABLES = [
  'accounts',
  'instruments',
  'assets',
  'position_entries',
  'cash_entries',
  'cash_checkpoints',
  'quotes_cache',
  'price_observations',
  'portfolio_snapshots',
  'credit_cards',
  'credit_card_statements',
  'recurring_obligations',
  'obligation_instances',
  'repayment_payments',
  'benchmark_definitions',
  'benchmark_points',
  'income_announcements',
  'watchlist_items'
] as const

export function getCanonicalCreateTableDdl(tableName: string): string {
  const prefix = `CREATE TABLE IF NOT EXISTS ${tableName} (`
  const found = SCHEMA_LATEST_DDL_STATEMENTS.find((stmt) => stmt.trimStart().startsWith(prefix))
  if (!found) {
    throw new Error(`Missing canonical DDL for table "${tableName}"`)
  }
  return found
}
