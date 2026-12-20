// Pure MCP Tool Category Constants, Allowlists & JSON Schema Builders for Gildstep v1.4.0
// (P2-05 Modularization).
// Extracted so `mcpService.ts` can import tool catalog constants, category lookups,
// security guard keysets, and JSON schema descriptors with zero runtime behavior change.

import { tShared } from '../../../shared/i18n/core'
import {
  ACCOUNT_TYPES,
  AGENT_UI_COMMAND_ACTIONS,
  ASSET_CLASSES,
  BROKER_LIVE_ORDER_SIDES,
  BROKER_LIVE_ORDER_TIFS,
  BROKER_LIVE_ORDER_TYPES,
  BROKER_LIVE_PROVIDER_IDS,
  BROKER_TRADE_ACTIONS,
  COLOR_CONVENTIONS,
  CONTRADICTION_RULE_CODES,
  CURRENCIES,
  DECISION_SIGNAL_STATUSES,
  DISPLAY_CURRENCIES,
  LEDGER_EVENT_TYPES,
  MARKET_DATA_SOURCE_PREFERENCES,
  MARKETS,
  OHLCV_ADJUSTMENT_MODES,
  PRICE_UNITS,
  QUANT_FACTOR_STRATEGIES,
  QUOTE_MODES,
  REBALANCE_TARGET_LEVELS,
  RUNTIME_HEALTH_EVENT_KINDS,
  RUNTIME_HEALTH_SEVERITIES,
  STRATEGY_LENS_IDS,
  THEME_MODES,
  TRACKING_MODES,
  type McpDomainPermissionKey
} from '../../../shared/types/domain'

// ---------------------------------------------------------------------------
// 1. Runtime & Transport Constants
// ---------------------------------------------------------------------------

export const MCP_DEFAULT_HTTP_PORT = 19450
export const MCP_HTTP_RATE_LIMIT_PER_MINUTE = 60
export const MCP_OFFLINE_BOUNDARY_NOTE = tShared('zh-CN', 'market:mcpBoundary')
export const MCP_DEFAULT_APPROVAL_TIMEOUT_MS = 60_000
export const MCP_PRE_WRITE_BACKUP_THROTTLE_MS = 5 * 60 * 1000
export const MCP_ACTION_AUDIT_FILE_NAME = 'mcp-action-audit.jsonl' as const

// ---------------------------------------------------------------------------
// 2. Tool Category Constants & Lookup Helpers
// ---------------------------------------------------------------------------

export const MCP_READ_ONLY_TOOLS = [
  'get_portfolio_ratios',
  'get_allocation_breakdown',
  'get_risk_and_performance',
  'get_cashflow_status',
  'get_anonymized_journals',
  'get_watchlist_status',
  'get_risk_exposure',
  'get_analysis_context_pack',
  'list_research_reports',
  'get_instrument_dossier',
  'get_ohlcv_indicators',
  'get_signal_evaluation_stats',
  'get_research_memory',
  'get_market_regime_snapshot',
  'get_data_diagnostics',
  'simulate_pretrade_impact',
  'get_quant_signals_snapshot',
  'get_trading_behavior_summary',
  'get_chip_distribution',
  'get_short_term_sentiment',
  'get_fundamentals_snapshot',
  'get_symbol_catalysts',
  'get_annual_attribution',
  'get_cross_asset_context',
  'parse_nl_bookkeeping_drafts',
  'get_portfolio_xray',
  'get_broker_live_status',
  'get_broker_live_positions_and_analytics',
  'get_broker_live_orders',
  'get_broker_live_quotes_or_options',
  'preview_broker_order_whatif',
  'trigger_broker_sync_preview',
  // MCP v2 Read / Audit / Coaching / Diagnostics (6 tools)
  'list_ledger_events',
  'audit_ledger_contradictions',
  'get_beginner_portfolio_brief',
  'get_runtime_health_feed',
  'get_ui_runtime_state',
  'run_system_doctor'
] as const

export const MCP_WRITE_TOOLS = [
  'record_trade_event',
  'manage_watchlist',
  'manage_asset_or_account',
  'trigger_market_sync',
  'manage_paper_execution',
  'update_signal_or_reassess',
  'save_research_session_note',
  'create_verified_backup',
  'update_app_preferences',
  'manage_wealth_goals_or_sip',
  // MCP v2 UI Control, Self-Healing, Snapshot-Backed Ledger Repairs & Rollback (12 tools)
  'navigate_desktop_ui',
  'switch_quote_source',
  'edit_ledger_event',
  'reverse_ledger_event',
  'batch_repair_ledger',
  'link_transfer_pairs',
  'apply_stock_split',
  'confirm_pending_fund',
  'set_manual_price_or_fx',
  'manage_rebalance_targets',
  'manage_credit_cards_or_bills',
  'undo_last_agent_action'
] as const

export const MCP_V2_READ_TOOLS = [
  'list_ledger_events',
  'audit_ledger_contradictions',
  'get_beginner_portfolio_brief',
  'get_runtime_health_feed',
  'get_ui_runtime_state',
  'run_system_doctor'
] as const

export const MCP_V2_WRITE_TOOLS = [
  'navigate_desktop_ui',
  'switch_quote_source',
  'edit_ledger_event',
  'reverse_ledger_event',
  'batch_repair_ledger',
  'link_transfer_pairs',
  'apply_stock_split',
  'confirm_pending_fund',
  'set_manual_price_or_fx',
  'manage_rebalance_targets',
  'manage_credit_cards_or_bills',
  'undo_last_agent_action'
] as const

export type McpV2ReadToolName = (typeof MCP_V2_READ_TOOLS)[number]
export type McpV2WriteToolName = (typeof MCP_V2_WRITE_TOOLS)[number]

export interface McpResourceDescriptor {
  readonly uri: string
  readonly name: string
  readonly description: string
  readonly mimeType: 'application/json'
}

export const MCP_RESOURCES: readonly McpResourceDescriptor[] = [
  {
    uri: 'gildstep://runtime/health-feed',
    name: 'Runtime Health Feed',
    description:
      'Privacy-sanitized real-time runtime telemetry buffer (errors, degraded quotes, sync issues, self-heal actions)',
    mimeType: 'application/json'
  },
  {
    uri: 'gildstep://runtime/ui-state',
    name: 'Desktop UI Runtime State',
    description:
      'Sanitized desktop renderer view/modal/symbol snapshot and live agent takeover status',
    mimeType: 'application/json'
  },
  {
    uri: 'gildstep://audit/ledger-contradictions',
    name: '12-Rule Ledger Contradiction Audit',
    description:
      'Deterministic 12-rule historical ledger contradiction report with beginner explanations and repair suggestions (redacted in privacy_ratio_only)',
    mimeType: 'application/json'
  },
  {
    uri: 'gildstep://agent/undo-journal',
    name: 'Agent Session Rollback Journal',
    description:
      'Bounded 15-entry snapshot rollback journal of recent agent ledger mutations (zero filesystem paths)',
    mimeType: 'application/json'
  }
] as const

export const MCP_DESTRUCTIVE_TOOLS = [
  'destructive_delete_entity',
  'destructive_restore_or_reset'
] as const

export const MCP_BROKER_TRADE_TOOLS = [
  'request_broker_live_order',
  'request_broker_cancel_order'
] as const

export const MCP_SUPPORTED_TOOLS = [
  ...MCP_READ_ONLY_TOOLS,
  ...MCP_WRITE_TOOLS,
  ...MCP_DESTRUCTIVE_TOOLS,
  ...MCP_BROKER_TRADE_TOOLS
] as const

export type McpReadOnlyToolName = (typeof MCP_READ_ONLY_TOOLS)[number]
export type McpWriteToolName = (typeof MCP_WRITE_TOOLS)[number]
export type McpDestructiveToolName = (typeof MCP_DESTRUCTIVE_TOOLS)[number]
export type McpBrokerTradeToolName = (typeof MCP_BROKER_TRADE_TOOLS)[number]
export type McpToolName = (typeof MCP_SUPPORTED_TOOLS)[number]
export type McpToolCategory = 'read' | 'write' | 'destructive' | 'broker_trade'

const READ_ONLY_TOOL_SET = new Set<string>(MCP_READ_ONLY_TOOLS)
const WRITE_TOOL_SET = new Set<string>(MCP_WRITE_TOOLS)
const DESTRUCTIVE_TOOL_SET = new Set<string>(MCP_DESTRUCTIVE_TOOLS)
const BROKER_TRADE_TOOL_SET = new Set<string>(MCP_BROKER_TRADE_TOOLS)
const SUPPORTED_TOOL_SET = new Set<string>(MCP_SUPPORTED_TOOLS)

export function getMcpToolCategory(toolName: string): McpToolCategory | null {
  if (READ_ONLY_TOOL_SET.has(toolName)) return 'read'
  if (WRITE_TOOL_SET.has(toolName)) return 'write'
  if (DESTRUCTIVE_TOOL_SET.has(toolName)) return 'destructive'
  if (BROKER_TRADE_TOOL_SET.has(toolName)) return 'broker_trade'
  return null
}

export function isMcpSupportedTool(toolName: string): toolName is McpToolName {
  return SUPPORTED_TOOL_SET.has(toolName)
}

// ---------------------------------------------------------------------------
// 3. Tag Allowlists & Forbidden Argument / Secret Key Guards
// ---------------------------------------------------------------------------

export const MCP_ALLOWED_STRATEGY_TAGS = new Set<string>([
  '核心底仓',
  '核心价值',
  '核心宽基定投',
  '全球质量成长',
  '危机对冲',
  '网格波段',
  '左侧定投',
  '财报事件',
  '估值再平衡',
  '止盈降仓',
  '定投',
  '价值投资',
  '趋势跟随',
  '再平衡',
  '对冲'
])

export const MCP_ALLOWED_EMOTION_TAGS = new Set<string>([
  '冷静',
  '冷静计划内',
  '冷静纪律',
  '耐心持有',
  '理性配置',
  '谨慎乐观',
  '恐慌抄底',
  'FOMO 追高',
  '止损复盘',
  '贪婪',
  '恐惧',
  '焦虑'
])

export const MCP_FORBIDDEN_ARG_KEYS = new Set<string>([
  'sql',
  'query',
  'filepath',
  'file_path',
  'dbpath',
  'db_path',
  'path'
])

export const MCP_FORBIDDEN_SECRET_EXACT_KEYS = new Set<string>([
  'pin',
  'oldpin',
  'newpin',
  'currentpin',
  'passphrase',
  'password',
  'secret',
  'apikey',
  'api_key',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'cookie',
  'cookies',
  'privatekey',
  'private_key',
  'dpapi',
  'lockconfig',
  'lock_config',
  'securitydir',
  'security_dir'
])

export const MCP_FORBIDDEN_SECRET_SUBSTRING_RE =
  /(passphrase|password|secret|apikey|api_key|privatekey|private_key|credential|webdav|dpapi)/i
export const MCP_FORBIDDEN_PIN_KEY_RE = /(?:^|_)pin(?:$|_)|Pin$/
export const MCP_FORBIDDEN_BROKER_POLICY_KEY_RE =
  /(transfer|withdraw|withdrawal|ach|wire|bank[_-]?account|routing[_-]?number|iban|swift|beneficiary|destination[_-]?account|to[_-]?account|external[_-]?account|funding|deposit|disburse|payout|cash[_-]?out|acats?|nonce|bypass[_-]?approval|auto[_-]?approve|skip[_-]?confirm|human[_-]?confirmed|oauth|bearer|authorization|flex[_-]?token|client[_-]?secret|session[_-]?cookie)/i
export const MCP_FORBIDDEN_BROKER_POLICY_VALUE_RE =
  /^(transfer|internal_transfer|bank_transfer|withdraw|withdrawal|ach|wire|deposit|funding|disburse|payout|cash_out|move_funds|acats?|live_bridge|execute_direct)$/i

// ---------------------------------------------------------------------------
// 4. Reusable Strict JSON Schema Builder Helpers
// ---------------------------------------------------------------------------

export interface StrictObjectToolSchema {
  readonly type: 'object'
  readonly required?: ReadonlyArray<string>
  readonly properties: Readonly<Record<string, unknown>>
  readonly additionalProperties: false
}

export function buildStrictObjectSchema(
  properties: Readonly<Record<string, unknown>>,
  required?: ReadonlyArray<string>
): StrictObjectToolSchema {
  return required && required.length > 0
    ? {
        type: 'object',
        required: [...required],
        properties: { ...properties },
        additionalProperties: false
      }
    : {
        type: 'object',
        properties: { ...properties },
        additionalProperties: false
      }
}

export const MCP_SCOPE_GROUP_PROPERTIES = {
  scope: {
    type: 'string',
    enum: ['investment', 'net_worth'],
    description: 'Portfolio valuation scope ("investment" or "net_worth")'
  },
  groupScopeKey: {
    type: 'string',
    description: 'Portfolio group filter ("ALL" or specific group ID)'
  }
} as const

export function buildSymbolMarketProperties(options?: {
  symbolDescription?: string
  marketDescription?: string
}): Readonly<Record<string, unknown>> {
  return {
    symbol: {
      type: 'string',
      minLength: 1,
      maxLength: 32,
      description: options?.symbolDescription ?? 'Instrument ticker symbol'
    },
    market: {
      type: 'string',
      enum: [...MARKETS],
      description: options?.marketDescription ?? 'Market identifier'
    }
  }
}

export const MCP_SCOPE_GROUP_INPUT_SCHEMA = buildStrictObjectSchema(MCP_SCOPE_GROUP_PROPERTIES)
export const MCP_EMPTY_OBJECT_INPUT_SCHEMA = buildStrictObjectSchema({})

// ---------------------------------------------------------------------------
// 5. Canonical MCP Tool Schemas & Metadata Registry (35 Tools)
// ---------------------------------------------------------------------------

const CONTEXT_PACK_INPUT_SCHEMA = buildStrictObjectSchema({
  ...MCP_SCOPE_GROUP_PROPERTIES,
  strategyLens: {
    type: 'string',
    enum: [...STRATEGY_LENS_IDS],
    description: 'Strategy lens used to frame the analysis context'
  },
  focusSymbols: {
    type: 'array',
    items: { type: 'string', maxLength: 32 },
    maxItems: 20,
    description: 'Optional symbols to emphasise'
  }
})

const LIST_REPORTS_INPUT_SCHEMA = buildStrictObjectSchema({
  strategyLens: {
    type: 'string',
    enum: [...STRATEGY_LENS_IDS],
    description: 'Filter by strategy lens'
  },
  limit: {
    type: 'integer',
    minimum: 1,
    maximum: 50,
    description: 'Maximum number of reports (default 20)'
  }
})

const INSTRUMENT_DOSSIER_INPUT_SCHEMA = buildStrictObjectSchema(
  buildSymbolMarketProperties({
    marketDescription: 'Optional market identifier for cross-market disambiguation'
  }),
  ['symbol']
)

const OHLCV_INDICATORS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    ...buildSymbolMarketProperties(),
    adjMode: {
      type: 'string',
      enum: [...OHLCV_ADJUSTMENT_MODES],
      description: 'Price adjustment mode ("none", "qfq", or "hfq", default "qfq")'
    }
  },
  ['symbol', 'market']
)

const SIGNAL_STATS_INPUT_SCHEMA = buildStrictObjectSchema({
  strategyLens: {
    type: 'string',
    enum: [...STRATEGY_LENS_IDS],
    description: 'Optional strategy lens filter'
  },
  includeArchived: {
    type: 'boolean',
    description: 'Include archived signals in statistics (default false)'
  }
})

const RESEARCH_MEMORY_INPUT_SCHEMA = buildStrictObjectSchema({
  ...buildSymbolMarketProperties({
    symbolDescription: 'Optional instrument ticker symbol filter',
    marketDescription: 'Optional market filter'
  }),
  strategyLens: {
    type: 'string',
    enum: [...STRATEGY_LENS_IDS],
    description: 'Optional strategy lens filter'
  },
  limit: {
    type: 'integer',
    minimum: 1,
    maximum: 50,
    description: 'Maximum number of memory entries (default 20)'
  }
})

const PRETRADE_IMPACT_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    ...buildSymbolMarketProperties(),
    action: {
      type: 'string',
      enum: ['buy', 'sell'],
      description: 'Planned trade side ("buy" or "sell")'
    },
    plannedAmountMinor: {
      type: 'integer',
      minimum: 1,
      description: 'Optional planned trade amount in minor currency units'
    },
    plannedQuantityScaled: {
      type: 'integer',
      minimum: 1,
      description: 'Optional planned trade quantity scaled by 1e8'
    },
    unitPriceScaled: {
      type: 'integer',
      minimum: 1,
      description: 'Optional assumed unit price scaled by 1e6'
    },
    tranches: {
      type: 'integer',
      minimum: 1,
      maximum: 5,
      description: 'Optional number of staged tranches (1..5)'
    },
    plannedPortfolioWeightBps: {
      type: 'integer',
      minimum: 100,
      maximum: 2500,
      description:
        'Optional relative portfolio allocation slice in bps (quantized to coarse 500 bps / 5% buckets in privacy_ratio_only mode)'
    },
    ...MCP_SCOPE_GROUP_PROPERTIES
  },
  ['symbol', 'market', 'action']
)

const QUANT_SIGNALS_INPUT_SCHEMA = buildStrictObjectSchema({
  strategyId: {
    type: 'string',
    enum: [...QUANT_FACTOR_STRATEGIES],
    description:
      'Multi-factor screener strategy ("quality_value", "low_vol_dividend", or "momentum_anti_chase")'
  },
  limit: {
    type: 'integer',
    minimum: 1,
    maximum: 30,
    description: 'Maximum number of ranked screener symbols (default 10)'
  },
  topN: {
    type: 'integer',
    minimum: 1,
    maximum: 10,
    description: 'Top N ETFs for dual-momentum rotation (default 2)'
  },
  lookbackShortDays: {
    type: 'integer',
    minimum: 5,
    maximum: 120,
    description: 'Short lookback window in trading days (default 20)'
  },
  lookbackLongDays: {
    type: 'integer',
    minimum: 10,
    maximum: 252,
    description: 'Long lookback window in trading days (default 60)'
  },
  roundTripCostBps: {
    type: 'integer',
    minimum: 0,
    maximum: 500,
    description: 'Estimated round-trip switch cost in basis points (default 30)'
  }
})

const TRADING_BEHAVIOR_INPUT_SCHEMA = buildStrictObjectSchema({
  ...MCP_SCOPE_GROUP_PROPERTIES,
  fromDate: {
    type: 'string',
    description: 'Optional ISO start date filter (YYYY-MM-DD)'
  },
  toDate: {
    type: 'string',
    description: 'Optional ISO end date filter (YYYY-MM-DD)'
  }
})

const CHIP_DISTRIBUTION_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    ...buildSymbolMarketProperties(),
    adjMode: {
      type: 'string',
      enum: [...OHLCV_ADJUSTMENT_MODES],
      description: 'Price adjustment mode ("none", "qfq", or "hfq", default "qfq")'
    },
    bucketCount: {
      type: 'integer',
      minimum: 12,
      maximum: 120,
      description: 'Optional number of uniform price bins (default 60)'
    }
  },
  ['symbol', 'market']
)

const FUNDAMENTALS_SNAPSHOT_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    ...buildSymbolMarketProperties(),
    forceRefresh: {
      type: 'boolean',
      description: 'Optional flag to bypass the 15-minute fundamentals cache (default false)'
    }
  },
  ['symbol', 'market']
)

const SYMBOL_CATALYSTS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    ...buildSymbolMarketProperties(),
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 50,
      description: 'Maximum number of recent catalyst items to return (default 10, max 50)'
    },
    forceRefresh: {
      type: 'boolean',
      description: 'Optional flag to bypass the 15-minute symbol catalyst cache (default false)'
    }
  },
  ['symbol', 'market']
)

const RECORD_TRADE_EVENT_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    eventType: {
      type: 'string',
      enum: ['BUY', 'SELL', 'DIVIDEND', 'INTEREST'],
      description: 'Trade event type ("BUY", "SELL", "DIVIDEND", or "INTEREST")'
    },
    eventDate: {
      type: 'string',
      description: 'ISO trade date (YYYY-MM-DD); future dates are strictly rejected'
    },
    accountId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Target account identifier'
    },
    assetId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Optional target asset identifier (required for BUY/SELL)'
    },
    cashAccountId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Optional settlement cash account identifier'
    },
    linkCashAccount: {
      type: 'boolean',
      description: 'Whether to settle against linked cash account (default true)'
    },
    quantityScaled: {
      type: 'integer',
      minimum: 1,
      description: 'Trade quantity scaled by 1e8'
    },
    unitPriceScaled: {
      type: 'integer',
      minimum: 1,
      description: 'Unit execution price scaled by 1e6'
    },
    grossAmountMinor: {
      type: 'integer',
      minimum: 1,
      description: 'Gross trade amount in minor currency units'
    },
    feeMinor: {
      type: 'integer',
      minimum: 0,
      description: 'Fee amount in minor currency units (default 0)'
    },
    taxMinor: {
      type: 'integer',
      minimum: 0,
      description: 'Tax amount in minor currency units (default 0)'
    },
    currency: {
      type: 'string',
      enum: [...CURRENCIES],
      description: 'Trade settlement currency'
    },
    txFxRateMicros: {
      type: 'integer',
      minimum: 1,
      description: 'Optional explicit FX rate scaled by 1e6'
    },
    note: {
      type: 'string',
      maxLength: 500,
      description: 'Optional trade note'
    },
    journal: {
      type: 'object',
      properties: {
        thesis: { type: 'string', minLength: 1, maxLength: 2000 },
        strategyTag: { type: 'string', maxLength: 80 },
        emotionTag: { type: 'string', maxLength: 80 },
        targetPriceScaled: { type: 'integer', minimum: 1 },
        stopLossPriceScaled: { type: 'integer', minimum: 1 }
      },
      additionalProperties: false
    }
  },
  ['eventType', 'eventDate', 'accountId', 'grossAmountMinor', 'currency']
)

const MANAGE_WATCHLIST_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    action: {
      type: 'string',
      enum: ['add', 'update', 'remove'],
      description: 'Watchlist mutation action'
    },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    symbol: { type: 'string', minLength: 1, maxLength: 32 },
    market: { type: 'string', enum: [...MARKETS] },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    currency: { type: 'string', enum: [...CURRENCIES] },
    priceUnit: { type: 'string', enum: [...PRICE_UNITS] },
    assetClass: { type: 'string', enum: [...ASSET_CLASSES] },
    targetBuyPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    drawdownFromHighBps: { type: ['integer', 'null'], minimum: 0, maximum: 10000 },
    high52wPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    thesisNote: { type: ['string', 'null'], maxLength: 1000 },
    strategyTag: { type: ['string', 'null'], maxLength: 80 },
    latestPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    latestQuoteAt: { type: ['string', 'null'], maxLength: 64 },
    alertRuleId: { type: ['string', 'null'], maxLength: 120 }
  },
  ['action']
)

const MANAGE_ASSET_OR_ACCOUNT_ITEM_PROPERTIES = {
  entityKind: {
    type: 'string',
    enum: ['account', 'asset'],
    description: 'Non-destructive create/update entity kind ("account" or "asset")'
  },
  refKey: {
    type: 'string',
    minLength: 1,
    maxLength: 80,
    description: 'Optional local batch reference key for an account created in the same batchItems call'
  },
  accountRef: {
    type: 'string',
    minLength: 1,
    maxLength: 80,
    description: 'Optional refKey of an account created earlier in the same batchItems call'
  },
  id: { type: 'string', minLength: 1, maxLength: 120 },
  name: { type: 'string', minLength: 1, maxLength: 120 },
  institution: { type: 'string', maxLength: 120 },
  accountType: { type: 'string', enum: [...ACCOUNT_TYPES] },
  defaultCurrency: { type: 'string', enum: [...CURRENCIES] },
  isLiquidCash: { type: 'boolean' },
  includeInInvestment: { type: 'boolean' },
  groupId: { type: 'string', minLength: 1, maxLength: 120 },
  notes: { type: ['string', 'null'], maxLength: 500 },
  symbol: { type: 'string', minLength: 1, maxLength: 32 },
  market: { type: 'string', enum: [...MARKETS] },
  assetClass: { type: 'string', enum: [...ASSET_CLASSES] },
  currency: { type: 'string', enum: [...CURRENCIES] },
  priceUnit: { type: 'string', enum: [...PRICE_UNITS] },
  quoteMode: { type: 'string', enum: [...QUOTE_MODES] },
  trackingMode: { type: 'string', enum: [...TRACKING_MODES] },
  accountId: { type: 'string', minLength: 1, maxLength: 120 },
  lotSizeScaled: { type: 'integer', minimum: 1 },
  allowFractional: { type: 'boolean' },
  minTradeMinor: { type: 'integer', minimum: 0 },
  defaultFeeBps: { type: 'integer', minimum: 0, maximum: 10000 },
  openingQuantityScaled: {
    type: 'integer',
    minimum: 1,
    description: 'Optional opening position quantity scaled by 1e8 (asset onboarding only)'
  },
  openingUnitPriceScaled: {
    type: 'integer',
    minimum: 1,
    description: 'Optional opening position unit cost price scaled by 1e6'
  },
  openingAmountMinor: {
    type: 'integer',
    minimum: 1,
    description: 'Optional opening position total cost basis in minor currency units'
  },
  openingDate: {
    type: 'string',
    description: 'Optional ISO opening position date (YYYY-MM-DD, defaults to today, future dates rejected)'
  },
  openingCurrency: {
    type: 'string',
    enum: [...CURRENCIES],
    description: 'Optional opening position settlement currency (defaults to asset currency)'
  },
  openingNote: {
    type: ['string', 'null'],
    maxLength: 500,
    description: 'Optional note attached to the opening position event'
  }
} as const

const MANAGE_ASSET_OR_ACCOUNT_INPUT_SCHEMA = buildStrictObjectSchema({
  ...MANAGE_ASSET_OR_ACCOUNT_ITEM_PROPERTIES,
  dryRun: {
    type: 'boolean',
    description: 'When true, validates and previews onboarding changes without writing to SQLite'
  },
  batchItems: {
    type: 'array',
    minItems: 1,
    maxItems: 50,
    description:
      'Optional batch onboarding list of accounts, assets, and optional opening holdings (accounts processed before assets)',
    items: {
      type: 'object',
      required: ['entityKind'],
      properties: { ...MANAGE_ASSET_OR_ACCOUNT_ITEM_PROPERTIES },
      additionalProperties: false
    }
  }
})

const TRIGGER_MARKET_SYNC_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    target: {
      type: 'string',
      enum: ['ohlcv', 'quotes', 'watchlist_quotes', 'short_term_sentiment'],
      description: 'Market cache/quote refresh target'
    },
    symbol: { type: 'string', minLength: 1, maxLength: 32 },
    market: { type: 'string', enum: [...MARKETS] },
    adjMode: { type: 'string', enum: [...OHLCV_ADJUSTMENT_MODES] },
    rangeDays: { type: 'integer', minimum: 30, maximum: 3650 },
    currency: { type: 'string', enum: [...CURRENCIES] },
    scope: { type: 'string', enum: ['all', 'watchlist', 'holdings'] },
    symbols: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 32 },
      maxItems: 50
    },
    tradeDate: { type: 'string', description: 'Optional ISO trade date (YYYY-MM-DD)' }
  },
  ['target']
)

const MANAGE_PAPER_EXECUTION_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    action: {
      type: 'string',
      enum: ['upsert_rule', 'delete_rule', 'place_order', 'confirm_order', 'cancel_order'],
      description: 'Isolated paper-trading execution action (live_bridge strictly forbidden)'
    },
    executionMode: {
      type: 'string',
      enum: ['paper'],
      description: 'Must be "paper"; "live_bridge" is unconditionally rejected even in full_control'
    },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    ruleId: { type: 'string', minLength: 1, maxLength: 120 },
    orderId: { type: 'string', minLength: 1, maxLength: 120 },
    symbol: { type: 'string', minLength: 1, maxLength: 32 },
    market: { type: 'string', enum: [...MARKETS] },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    side: { type: 'string', enum: ['buy', 'sell'] },
    ruleKind: {
      type: 'string',
      enum: ['limit_up_breakout', 'pullback_buy', 'stop_profit_loss', 'manual_conditional']
    },
    triggerPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    stopLossPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    triggerPctBps: { type: ['integer', 'null'] },
    limitPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    quantityShares: { type: 'integer', minimum: 1 },
    maxAmountMinor: { type: 'integer', minimum: 1 },
    requireHumanConfirm: { type: 'boolean' },
    status: { type: 'string', enum: ['active', 'paused', 'triggered', 'cancelled', 'expired'] },
    note: { type: ['string', 'null'], maxLength: 300 },
    idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 },
    bypassConfirmIfAllowed: { type: 'boolean' },
    approve: { type: 'boolean' },
    approved: { type: 'boolean' }
  },
  ['action']
)

const UPDATE_SIGNAL_OR_REASSESS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    action: {
      type: 'string',
      enum: ['update_status', 'evaluate_outcomes'],
      description: 'Signal status transition or outcome evaluation trigger'
    },
    signalId: { type: 'string', minLength: 1, maxLength: 120 },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    status: { type: 'string', enum: [...DECISION_SIGNAL_STATUSES] },
    statusReason: { type: ['string', 'null'], maxLength: 500 },
    asOfDate: { type: 'string', description: 'Optional ISO evaluation date (YYYY-MM-DD)' },
    signalIds: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 120 },
      maxItems: 100
    },
    neutralBandBps: { type: 'integer', minimum: 0, maximum: 5000 }
  },
  ['action']
)

const SAVE_RESEARCH_SESSION_NOTE_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    sessionId: { type: ['string', 'null'], maxLength: 120 },
    symbol: { type: 'string', minLength: 1, maxLength: 32 },
    market: { type: 'string', enum: [...MARKETS] },
    strategyLens: { type: 'string', enum: [...STRATEGY_LENS_IDS] },
    question: { type: 'string', minLength: 1, maxLength: 4000 },
    answerText: { type: ['string', 'null'], maxLength: 16000 },
    note: { type: 'string', minLength: 1, maxLength: 16000 },
    provider: {
      type: 'string',
      enum: ['agy', 'codex', 'claude', 'ollama', 'custom_cli', 'copy_only']
    },
    warnings: {
      type: 'array',
      items: { type: 'string', maxLength: 300 },
      maxItems: 20
    }
  },
  ['symbol', 'market']
)

const CREATE_VERIFIED_BACKUP_INPUT_SCHEMA = buildStrictObjectSchema({
  label: { type: 'string', maxLength: 80 },
  category: { type: 'string', enum: ['manual', 'auto', 'pre_restore'] }
})

const UPDATE_APP_PREFERENCES_INPUT_SCHEMA = buildStrictObjectSchema({
  displayCurrency: { type: 'string', enum: [...DISPLAY_CURRENCIES] },
  theme: { type: 'string', enum: [...THEME_MODES] },
  colorConvention: { type: 'string', enum: [...COLOR_CONVENTIONS] },
  obligationReserveWindowDays: { type: 'integer', minimum: 1, maximum: 365 },
  quoteRefreshIntervalMinutes: { type: 'integer', minimum: 1, maximum: 1440 },
  privacyBlurDefault: { type: 'boolean' },
  privacyBlurOnUnfocus: { type: 'boolean' },
  autoLockIdleMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
  lockOnSystemSleep: { type: 'boolean' }
})

const DESTRUCTIVE_DELETE_ENTITY_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    entityKind: {
      type: 'string',
      enum: ['account', 'asset', 'research_report', 'research_session', 'paper_account_reset'],
      description: 'High-risk entity deletion or reset kind (requires Desktop popup confirmation)'
    },
    id: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Target entity ID (required except for paper_account_reset)'
    },
    reason: {
      type: 'string',
      minLength: 1,
      maxLength: 300,
      description: 'Human-readable justification shown in the Desktop confirmation modal'
    },
    initialCashMinor: {
      type: 'integer',
      minimum: 1_000_000,
      description: 'Optional initial cash minor units when entityKind is "paper_account_reset"'
    }
  },
  ['entityKind', 'reason']
)

const DESTRUCTIVE_RESTORE_OR_RESET_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    action: {
      type: 'string',
      enum: ['reset_demo_profile', 'restore_verified_backup'],
      description: 'Critical database restore or demo reset action (requires Desktop popup confirmation)'
    },
    backupPath: {
      type: 'string',
      minLength: 1,
      maxLength: 500,
      description: 'Verified backup archive path (required when action is "restore_verified_backup")'
    },
    reason: {
      type: 'string',
      minLength: 1,
      maxLength: 300,
      description: 'Human-readable justification shown in the Desktop confirmation modal'
    }
  },
  ['action', 'reason']
)

const ANNUAL_ATTRIBUTION_INPUT_SCHEMA = buildStrictObjectSchema({
  ...MCP_SCOPE_GROUP_PROPERTIES,
  period: {
    oneOf: [
      { type: 'integer', minimum: 1970, maximum: 2100 },
      { type: 'string', enum: ['trailing_12m', 'all_time'] }
    ],
    description:
      'Attribution period: calendar year integer (e.g. 2026), "trailing_12m", or "all_time" (defaults to current year)'
  },
  usDividendWithholdingRateBps: {
    type: 'integer',
    minimum: 0,
    maximum: 5000,
    description:
      'Optional informational US dividend withholding rate in bps for untaxed US dividends (default 1000 = 10%)'
  },
  rebalanceLookbackDays: {
    type: 'integer',
    minimum: 1,
    maximum: 365,
    description: 'Lookback window in calendar days for recent rebalance trades (default 30)'
  }
})

const CROSS_ASSET_CONTEXT_INPUT_SCHEMA = buildStrictObjectSchema({
  market: {
    type: 'string',
    enum: [...MARKETS],
    description: 'Optional target market (e.g. CN_A, HK, US, JP, KR) for tailored macro-to-market transmission notes'
  },
  sector: {
    type: 'string',
    minLength: 1,
    maxLength: 80,
    description: 'Optional target sector or industry keyword (e.g. tech, financials, energy, gold, dividend)'
  },
  assetClass: {
    type: 'string',
    enum: [...ASSET_CLASSES],
    description: 'Optional target asset class for tailored transmission framing'
  },
  forceRefresh: {
    type: 'boolean',
    description: 'Optional flag to force refreshing live public macro indicators (default false)'
  },
  includeNewsflash: {
    type: 'boolean',
    description: 'Optional flag to attach fail-open public market newsflash items (default false)'
  },
  newsflashScope: {
    type: 'string',
    enum: ['all', 'cn', 'global'],
    description: 'Optional newsflash scope when includeNewsflash is true ("all", "cn", or "global", default "all")'
  },
  newsflashLimit: {
    type: 'integer',
    minimum: 1,
    maximum: 50,
    description: 'Maximum number of public newsflash items to attach (default 10, max 50)'
  }
})

const PARSE_NL_BOOKKEEPING_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    rawText: {
      type: 'string',
      minLength: 1,
      maxLength: 8000,
      description: 'Natural-language Chinese or English bookkeeping / alert / SIP / goal command(s)'
    },
    referenceDate: {
      type: 'string',
      description: 'Optional ISO reference date (YYYY-MM-DD) for resolving relative dates like yesterday'
    }
  },
  ['rawText']
)

const MANAGE_WEALTH_GOALS_OR_SIP_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    entityKind: {
      type: 'string',
      enum: ['goal', 'sip'],
      description: 'Wealth planning entity kind ("goal" or "sip")'
    },
    action: {
      type: 'string',
      enum: ['upsert', 'delete'],
      description: 'Mutation action ("upsert" or "delete")'
    },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    category: {
      type: 'string',
      enum: ['emergency', 'home', 'education', 'fire', 'custom']
    },
    targetAmountMinor: { type: 'integer', minimum: 1 },
    currency: { type: 'string', enum: [...CURRENCIES] },
    targetDate: { type: ['string', 'null'], maxLength: 10 },
    linkedAccountIds: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 120 },
      maxItems: 50
    },
    linkedGroupId: { type: ['string', 'null'], maxLength: 120 },
    monthlyContributionMinor: { type: 'integer', minimum: 0 },
    expectedAnnualReturnBps: { type: 'integer', minimum: -5000, maximum: 5000 },
    notes: { type: ['string', 'null'], maxLength: 500 },
    archived: { type: 'boolean' },
    assetId: { type: 'string', minLength: 1, maxLength: 120 },
    accountId: { type: 'string', minLength: 1, maxLength: 120 },
    amountMinor: { type: 'integer', minimum: 1 },
    frequency: { type: 'string', enum: ['weekly', 'biweekly', 'monthly'] },
    dayOfPeriod: { type: 'integer', minimum: 1, maximum: 31 },
    nextRunDate: { type: 'string', maxLength: 10 },
    active: { type: 'boolean' },
    note: { type: ['string', 'null'], maxLength: 500 }
  },
  ['entityKind', 'action']
)

const BROKER_LIVE_STATUS_INPUT_SCHEMA = buildStrictObjectSchema({
  provider: {
    type: 'string',
    enum: [...BROKER_LIVE_PROVIDER_IDS],
    description: 'Optional broker filter ("ibkr" or "schwab")'
  }
})

const BROKER_LIVE_POSITIONS_ANALYTICS_INPUT_SCHEMA = buildStrictObjectSchema({
  providers: {
    type: 'array',
    items: { type: 'string', enum: [...BROKER_LIVE_PROVIDER_IDS] },
    maxItems: 2,
    description: 'Optional broker filter list (e.g. ["ibkr", "schwab"])'
  },
  includeLocalLedgerDiff: {
    type: 'boolean',
    description: 'Include live broker vs local SQLite ledger position diff (default true)'
  },
  forceRefresh: {
    type: 'boolean',
    description: 'Force refreshing live broker snapshot instead of cached snapshot (default false)'
  }
})

const BROKER_LIVE_ORDERS_INPUT_SCHEMA = buildStrictObjectSchema({
  provider: {
    type: 'string',
    enum: [...BROKER_LIVE_PROVIDER_IDS],
    description: 'Optional broker filter ("ibkr" or "schwab")'
  }
})

const BROKER_LIVE_QUOTES_OR_OPTIONS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    provider: {
      type: 'string',
      enum: [...BROKER_LIVE_PROVIDER_IDS],
      description: 'Target broker market data provider ("schwab" or "ibkr")'
    },
    mode: {
      type: 'string',
      enum: ['quotes', 'option_chain'],
      description: 'Query mode ("quotes" or "option_chain", default "quotes")'
    },
    symbol: {
      type: 'string',
      minLength: 1,
      maxLength: 32,
      description: 'Single ticker symbol (required for option_chain, optional shorthand for quotes)'
    },
    symbols: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 32 },
      maxItems: 30,
      description: 'List of ticker symbols for quotes mode'
    },
    contractType: {
      type: 'string',
      enum: ['ALL', 'CALL', 'PUT'],
      description: 'Optional option chain contract type filter ("ALL", "CALL", or "PUT")'
    },
    strikeCount: {
      type: 'integer',
      minimum: 1,
      maximum: 40,
      description: 'Optional number of strikes around ATM (1..40)'
    },
    fromDate: {
      type: 'string',
      description: 'Optional option expiration start date (YYYY-MM-DD)'
    },
    toDate: {
      type: 'string',
      description: 'Optional option expiration end date (YYYY-MM-DD)'
    }
  },
  ['provider']
)

const PREVIEW_BROKER_ORDER_WHATIF_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    provider: {
      type: 'string',
      enum: [...BROKER_LIVE_PROVIDER_IDS],
      description: 'Target broker ("ibkr" or "schwab")'
    },
    accountId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Target broker account identifier'
    },
    action: {
      type: 'string',
      enum: [...BROKER_TRADE_ACTIONS],
      description: 'Order preview action ("BUY", "SELL", "REPLACE", or "CANCEL")'
    },
    orderId: {
      type: ['string', 'null'],
      maxLength: 120,
      description: 'Existing broker order ID (for REPLACE or CANCEL preview)'
    },
    symbol: {
      type: 'string',
      minLength: 1,
      maxLength: 32,
      description: 'Instrument ticker symbol'
    },
    conid: {
      type: ['string', 'null'],
      maxLength: 64,
      description: 'Optional IBKR contract identifier'
    },
    side: {
      type: 'string',
      enum: [...BROKER_LIVE_ORDER_SIDES],
      description: 'Order side ("BUY" or "SELL")'
    },
    quantity: {
      type: 'number',
      exclusiveMinimum: 0,
      description: 'Order share/contract quantity (read-only What-If preview, zero execution)'
    },
    orderType: {
      type: 'string',
      enum: [...BROKER_LIVE_ORDER_TYPES],
      description: 'Order type ("MKT", "LMT", "STP", or "STP_LMT")'
    },
    limitPrice: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      description: 'Optional limit price'
    },
    stopPrice: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      description: 'Optional stop price'
    },
    tif: {
      type: 'string',
      enum: [...BROKER_LIVE_ORDER_TIFS],
      description: 'Time-in-force ("DAY", "GTC", or "IOC")'
    },
    currency: {
      type: 'string',
      enum: [...CURRENCIES],
      description: 'Optional settlement currency (default "USD")'
    },
    reason: {
      type: ['string', 'null'],
      maxLength: 300,
      description: 'Optional preview rationale'
    }
  },
  ['provider', 'accountId', 'action', 'symbol']
)

const TRIGGER_BROKER_SYNC_PREVIEW_INPUT_SCHEMA = buildStrictObjectSchema({
  providers: {
    type: 'array',
    items: { type: 'string', enum: [...BROKER_LIVE_PROVIDER_IDS] },
    maxItems: 2,
    description: 'Optional broker filter list (e.g. ["ibkr", "schwab"])'
  },
  forceRefresh: {
    type: 'boolean',
    description: 'Force refreshing live broker snapshot before computing local ledger diff (default true)'
  }
})

const REQUEST_BROKER_LIVE_ORDER_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    provider: {
      type: 'string',
      enum: [...BROKER_LIVE_PROVIDER_IDS],
      description: 'Target broker ("ibkr" or "schwab")'
    },
    accountId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Target broker account identifier'
    },
    action: {
      type: 'string',
      enum: ['BUY', 'SELL', 'REPLACE'],
      description: 'Order intent action ("BUY", "SELL", or "REPLACE"; transfers/withdrawals strictly forbidden)'
    },
    orderId: {
      type: ['string', 'null'],
      maxLength: 120,
      description: 'Existing broker order ID (required when action is "REPLACE")'
    },
    symbol: {
      type: 'string',
      minLength: 1,
      maxLength: 32,
      description: 'Instrument ticker symbol'
    },
    conid: {
      type: ['string', 'null'],
      maxLength: 64,
      description: 'Optional IBKR contract identifier'
    },
    side: {
      type: 'string',
      enum: [...BROKER_LIVE_ORDER_SIDES],
      description: 'Order side ("BUY" or "SELL")'
    },
    quantity: {
      type: 'number',
      exclusiveMinimum: 0,
      description: 'Order share/contract quantity'
    },
    orderType: {
      type: 'string',
      enum: [...BROKER_LIVE_ORDER_TYPES],
      description: 'Order type ("MKT", "LMT", "STP", or "STP_LMT")'
    },
    limitPrice: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      description: 'Limit price (required for LMT / STP_LMT)'
    },
    stopPrice: {
      type: ['number', 'null'],
      exclusiveMinimum: 0,
      description: 'Stop price (required for STP / STP_LMT)'
    },
    tif: {
      type: 'string',
      enum: [...BROKER_LIVE_ORDER_TIFS],
      description: 'Time-in-force ("DAY", "GTC", or "IOC", default "DAY")'
    },
    currency: {
      type: 'string',
      enum: [...CURRENCIES],
      description: 'Optional settlement currency (default "USD")'
    },
    reason: {
      type: ['string', 'null'],
      maxLength: 300,
      description: 'Human-readable rationale shown in the Desktop Plan A confirmation modal'
    }
  },
  ['provider', 'accountId', 'action', 'symbol', 'quantity']
)

const REQUEST_BROKER_CANCEL_ORDER_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    provider: {
      type: 'string',
      enum: [...BROKER_LIVE_PROVIDER_IDS],
      description: 'Target broker ("ibkr" or "schwab")'
    },
    accountId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Target broker account identifier'
    },
    orderId: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Broker working order ID to request cancellation for'
    },
    symbol: {
      type: 'string',
      minLength: 1,
      maxLength: 32,
      description: 'Instrument ticker symbol for the working order'
    },
    conid: {
      type: ['string', 'null'],
      maxLength: 64,
      description: 'Optional IBKR contract identifier'
    },
    reason: {
      type: ['string', 'null'],
      maxLength: 300,
      description: 'Human-readable cancellation rationale shown in the Desktop Plan A confirmation modal'
    }
  },
  ['provider', 'accountId', 'orderId', 'symbol']
)

// ---------------------------------------------------------------------------
// MCP v2 Input Schemas (18 Tools: 6 Read + 12 Write)
// ---------------------------------------------------------------------------

const LIST_LEDGER_EVENTS_INPUT_SCHEMA = buildStrictObjectSchema({
  accountId: { type: 'string', minLength: 1, maxLength: 120 },
  assetId: { type: 'string', minLength: 1, maxLength: 120 },
  eventTypes: {
    type: 'array',
    items: { type: 'string', enum: [...LEDGER_EVENT_TYPES] },
    maxItems: 25
  },
  fromDate: { type: 'string', description: 'Optional ISO start date (YYYY-MM-DD)' },
  toDate: { type: 'string', description: 'Optional ISO end date (YYYY-MM-DD)' },
  search: { type: 'string', maxLength: 120 },
  includeReversed: { type: 'boolean' },
  limit: { type: 'integer', minimum: 1, maximum: 200 },
  offset: { type: 'integer', minimum: 0, maximum: 10000 }
})

const AUDIT_LEDGER_CONTRADICTIONS_INPUT_SCHEMA = buildStrictObjectSchema({
  asOfDate: { type: 'string', description: 'Optional ISO evaluation date (YYYY-MM-DD)' },
  rulesFilter: {
    type: 'array',
    items: { type: 'string', enum: [...CONTRADICTION_RULE_CODES] },
    maxItems: 12,
    description: 'Optional subset of the 12 contradiction rule codes to evaluate'
  }
})

const GET_BEGINNER_PORTFOLIO_BRIEF_INPUT_SCHEMA = buildStrictObjectSchema({
  ...MCP_SCOPE_GROUP_PROPERTIES,
  asOfDate: { type: 'string', description: 'Optional ISO date (YYYY-MM-DD)' }
})

const GET_RUNTIME_HEALTH_FEED_INPUT_SCHEMA = buildStrictObjectSchema({
  limit: { type: 'integer', minimum: 1, maximum: 200 },
  severity: { type: 'string', enum: [...RUNTIME_HEALTH_SEVERITIES] },
  kind: { type: 'string', enum: [...RUNTIME_HEALTH_EVENT_KINDS] },
  since: { type: 'string', maxLength: 64 }
})

const RUN_SYSTEM_DOCTOR_INPUT_SCHEMA = buildStrictObjectSchema({
  includeProxyProbe: { type: 'boolean' }
})

const NAVIGATE_DESKTOP_UI_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    action: {
      type: 'string',
      enum: [...AGENT_UI_COMMAND_ACTIONS],
      description: 'Allowlisted desktop UI action'
    },
    view: {
      type: 'string',
      enum: [
        'overview',
        'holdings',
        'journal',
        'returns',
        'plan',
        'market',
        'tools',
        'rebalance',
        'obligations',
        'alerts',
        'intel',
        'short_term',
        'settings'
      ]
    },
    modal: {
      type: 'string',
      enum: [
        'command_palette',
        'quick_transaction',
        'calibration',
        'quick_checkin',
        'credit_card',
        'repayment',
        'csv_import',
        'backup',
        'share_card',
        'transfer_review',
        'health_center',
        'conflict_center',
        'find_fund'
      ]
    },
    symbol: { type: 'string', minLength: 1, maxLength: 32 },
    market: { type: 'string', enum: [...MARKETS] },
    eventIds: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 120 },
      maxItems: 50
    },
    reasonZh: { type: 'string', maxLength: 160 },
    reasonEn: { type: 'string', maxLength: 160 }
  },
  ['action']
)

const SWITCH_QUOTE_SOURCE_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    preference: {
      type: 'string',
      enum: [...MARKET_DATA_SOURCE_PREFERENCES],
      description: 'Target market data source preference ("auto", "tencent", "yahoo", "eastmoney")'
    },
    refreshQuotesNow: {
      type: 'boolean',
      description: 'Optional flag to immediately trigger a quote refresh after switching'
    }
  },
  ['preference']
)

const EDIT_LEDGER_EVENT_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    eventId: { type: 'string', minLength: 1, maxLength: 120 },
    eventDate: { type: 'string', description: 'Optional updated ISO date (YYYY-MM-DD)' },
    quantityScaled: { type: ['integer', 'null'], minimum: 1 },
    unitPriceScaled: { type: ['integer', 'null'], minimum: 1 },
    amountMinor: { type: ['integer', 'null'], minimum: 1 },
    feeMinor: { type: ['integer', 'null'], minimum: 0 },
    taxMinor: { type: ['integer', 'null'], minimum: 0 },
    note: { type: ['string', 'null'], maxLength: 500 }
  },
  ['eventId']
)

const REVERSE_LEDGER_EVENT_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    eventId: { type: 'string', minLength: 1, maxLength: 120 },
    reason: { type: ['string', 'null'], maxLength: 300 }
  },
  ['eventId']
)

const BATCH_REPAIR_LEDGER_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    dryRun: {
      type: 'boolean',
      description: 'When true, validates and previews all repair operations without mutating SQLite'
    },
    operations: {
      type: 'array',
      minItems: 1,
      maxItems: 30,
      items: {
        type: 'object',
        required: ['action', 'params'],
        properties: {
          action: {
            type: 'string',
            enum: [
              'edit_ledger_event',
              'reverse_ledger_event',
              'link_transfer_pairs',
              'apply_stock_split',
              'confirm_pending_fund',
              'set_manual_fx'
            ]
          },
          params: {
            type: 'object'
          }
        },
        additionalProperties: false
      }
    }
  },
  ['operations']
)

const LINK_TRANSFER_PAIRS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    pairs: {
      type: 'array',
      minItems: 1,
      maxItems: 30,
      items: {
        type: 'object',
        required: ['outflowEventId', 'inflowEventId'],
        properties: {
          outflowEventId: { type: 'string', minLength: 1, maxLength: 120 },
          inflowEventId: { type: 'string', minLength: 1, maxLength: 120 }
        },
        additionalProperties: false
      }
    }
  },
  ['pairs']
)

const APPLY_STOCK_SPLIT_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    assetId: { type: 'string', minLength: 1, maxLength: 120 },
    eventDate: { type: 'string', description: 'ISO split effective date (YYYY-MM-DD)' },
    ratioNumerator: { type: 'integer', minimum: 1, maximum: 1000 },
    ratioDenominator: { type: 'integer', minimum: 1, maximum: 1000 },
    note: { type: ['string', 'null'], maxLength: 300 }
  },
  ['assetId', 'eventDate', 'ratioNumerator', 'ratioDenominator']
)

const CONFIRM_PENDING_FUND_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    pendingEventId: { type: 'string', minLength: 1, maxLength: 120 },
    confirmDate: { type: 'string', description: 'ISO confirmation date (YYYY-MM-DD)' },
    officialNavScaled: { type: 'integer', minimum: 1 },
    confirmedUnitsScaled: { type: 'integer', minimum: 1 },
    feeMinor: { type: 'integer', minimum: 0 },
    status: { type: 'string', enum: ['confirmed', 'cancelled'] },
    note: { type: ['string', 'null'], maxLength: 300 }
  },
  ['pendingEventId', 'confirmDate', 'officialNavScaled', 'confirmedUnitsScaled', 'status']
)

const SET_MANUAL_PRICE_OR_FX_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    kind: { type: 'string', enum: ['price', 'fx'] },
    assetId: { type: 'string', minLength: 1, maxLength: 120 },
    symbol: { type: 'string', minLength: 1, maxLength: 32 },
    market: { type: 'string', enum: [...MARKETS] },
    priceScaled: { type: 'integer', minimum: 1 },
    currency: { type: 'string', enum: [...CURRENCIES] },
    asOfDate: { type: 'string' },
    pair: { type: 'string', minLength: 5, maxLength: 12, description: 'FX pair such as USD/CNY' },
    rateMicros: { type: ['integer', 'null'], minimum: 1 }
  },
  ['kind']
)

const MANAGE_REBALANCE_TARGETS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    groupScopeKey: { type: 'string', minLength: 1, maxLength: 120 },
    targetLevel: { type: 'string', enum: [...REBALANCE_TARGET_LEVELS] },
    templateName: { type: ['string', 'null'], maxLength: 120 },
    targetWeightsBps: {
      type: 'object',
      additionalProperties: { type: 'integer', minimum: 0, maximum: 10000 }
    },
    driftThresholdBps: { type: 'integer', minimum: 10, maximum: 5000 },
    minTradeMinor: { type: 'integer', minimum: 0 }
  },
  ['groupScopeKey', 'targetLevel', 'targetWeightsBps', 'driftThresholdBps', 'minTradeMinor']
)

const MANAGE_CREDIT_CARDS_OR_BILLS_INPUT_SCHEMA = buildStrictObjectSchema(
  {
    action: {
      type: 'string',
      enum: ['upsert_card', 'upsert_statement', 'record_repayment', 'record_card_activity']
    },
    payload: {
      type: 'object',
      description: 'Action-specific credit card, statement, repayment, or card activity fields'
    }
  },
  ['action', 'payload']
)

const UNDO_LAST_AGENT_ACTION_INPUT_SCHEMA = buildStrictObjectSchema({
  entryId: {
    type: 'string',
    minLength: 1,
    maxLength: 120,
    description: 'Optional specific rollback journal entryId (defaults to latest undoable snapshot)'
  }
})

export interface McpToolMetadataEntry {
  readonly category: McpToolCategory
  readonly domain: McpDomainPermissionKey
  readonly description: string
  readonly inputSchema: StrictObjectToolSchema
}

export const MCP_TOOL_METADATA: Readonly<Record<McpToolName, McpToolMetadataEntry>> = {
  get_portfolio_ratios: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only portfolio return metrics and asset-class weight ratios',
    inputSchema: MCP_SCOPE_GROUP_INPUT_SCHEMA
  },
  get_allocation_breakdown: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only allocation breakdown by asset class and currency',
    inputSchema: MCP_SCOPE_GROUP_INPUT_SCHEMA
  },
  get_risk_and_performance: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only drawdown, volatility, Sharpe/Sortino/Calmar, and monthly win/loss counts',
    inputSchema: MCP_SCOPE_GROUP_INPUT_SCHEMA
  },
  get_cashflow_status: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only upcoming obligation shortfall and overdue status counts',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  get_anonymized_journals: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only aggregated trade journal counts and allowlisted strategy/emotion tag counts',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  get_watchlist_status: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only watchlist trigger status, distance-to-target ratios and next-action hints',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  get_risk_exposure: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only six-flag portfolio risk status with market/currency/asset-class exposure weights',
    inputSchema: MCP_SCOPE_GROUP_INPUT_SCHEMA
  },
  get_analysis_context_pack: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only redacted analysis context pack (holdings weights, watchlist, risk, cashflow status)',
    inputSchema: CONTEXT_PACK_INPUT_SCHEMA
  },
  list_research_reports: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only local research report metadata with decision signal summaries',
    inputSchema: LIST_REPORTS_INPUT_SCHEMA
  },
  get_instrument_dossier: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only single-instrument research dossier overview, signals, report diff, and multi-lens consensus',
    inputSchema: INSTRUMENT_DOSSIER_INPUT_SCHEMA
  },
  get_ohlcv_indicators: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only deterministic MA/RSI/MACD/Bollinger/ATR/volume ratio/buy-zone technical indicators',
    inputSchema: OHLCV_INDICATORS_INPUT_SCHEMA
  },
  get_signal_evaluation_stats: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only 3d/7d/30d/60d decision signal hit rates, excess returns, MFE/MAE, and sample sufficiency',
    inputSchema: SIGNAL_STATS_INPUT_SCHEMA
  },
  get_research_memory: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only structured prior research memory entries with 30d outcome verdicts',
    inputSchema: RESEARCH_MEMORY_INPUT_SCHEMA
  },
  get_market_regime_snapshot: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only cross-market index regime breadth and trend indicators',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  get_data_diagnostics: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only redacted market/FX data capability overview, independent market cache stats, unified Health Center summary, and unmatched transfer count',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  simulate_pretrade_impact: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only pre-trade portfolio impact simulation (concentration deltas, reserve redline, overlap, stress drawdown, and MA5 guardrail)',
    inputSchema: PRETRADE_IMPACT_INPUT_SCHEMA
  },
  get_quant_signals_snapshot: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only Zero-LLM multi-factor screener scores and ETF dual-momentum rotation regime snapshot',
    inputSchema: QUANT_SIGNALS_INPUT_SCHEMA
  },
  get_trading_behavior_summary: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only personal 5d/20d/60d post-buy and post-sell-regret outcomes, allowlisted emotion/strategy matrix, and discipline friction metrics',
    inputSchema: TRADING_BEHAVIOR_INPUT_SCHEMA
  },
  get_chip_distribution: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only deterministic CYQ chip distribution winner ratio, 90%/70% concentration, cost peaks, and chip state',
    inputSchema: CHIP_DISTRIBUTION_INPUT_SCHEMA
  },
  get_short_term_sentiment: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only cached A-share short-term emotion cycle, limit-up/broken/limit-down counts, top themes, and consecutive-board ladder summary',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  get_fundamentals_snapshot: {
    category: 'read',
    domain: 'ledgerRead',
    description: 'Read-only public valuation fundamentals snapshot (PE-TTM, PB, ROE, dividend yield, valuation band)',
    inputSchema: FUNDAMENTALS_SNAPSHOT_INPUT_SCHEMA
  },
  get_symbol_catalysts: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only public symbol announcements, regulatory filings, and catalyst news (status ok/empty_confirmed/source_failed/offline_cache, zero personal PII)',
    inputSchema: SYMBOL_CATALYSTS_INPUT_SCHEMA
  },
  get_annual_attribution: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only annual portfolio return attribution (price/FX/dividends/fees/residual), multi-currency FX breakdown, FIFO realized tax P&L by market, US 30-day wash sale flags, and rebalance execution progress (monetary amounts stripped under privacy_ratio_only)',
    inputSchema: ANNUAL_ATTRIBUTION_INPUT_SCHEMA
  },
  get_cross_asset_context: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only cross-asset macro transmission context (macroRegime, 6 factor signals: us10y/dxy/vix/gold/oil/equity_breadth, bilingual transmission summary, and optional fail-open public newsflash; zero personal PII)',
    inputSchema: CROSS_ASSET_CONTEXT_INPUT_SCHEMA
  },
  parse_nl_bookkeeping_drafts: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only deterministic parser converting natural-language Chinese/English finance notes into structured bookkeeping, alert, SIP, and goal action drafts (never mutates ledger)',
    inputSchema: PARSE_NL_BOOKKEEPING_INPUT_SCHEMA
  },
  get_portfolio_xray: {
    category: 'read',
    domain: 'wealthPlanning',
    description:
      'Read-only 8-check Portfolio X-Ray health score and diagnostic checklist (concentration, cash buffer, FX/quote hygiene, fee drag, wash-sale & obligation pressure)',
    inputSchema: MCP_SCOPE_GROUP_INPUT_SCHEMA
  },
  get_broker_live_status: {
    category: 'read',
    domain: 'brokerReadPreview',
    description:
      'Read-only sanitized connection status for IBKR Flex, IBKR Client Portal Gateway, and Charles Schwab API (zero tokens or secrets)',
    inputSchema: BROKER_LIVE_STATUS_INPUT_SCHEMA
  },
  get_broker_live_positions_and_analytics: {
    category: 'read',
    domain: 'brokerReadPreview',
    description:
      'Read-only combined IBKR + Schwab live positions, balances/margin/buying power, cross-broker overlap, options DTE buckets, and local ledger diff (monetary fields auto-redacted under privacy_ratio_only)',
    inputSchema: BROKER_LIVE_POSITIONS_ANALYTICS_INPUT_SCHEMA
  },
  get_broker_live_orders: {
    category: 'read',
    domain: 'brokerReadPreview',
    description:
      'Read-only list of active/working orders across IBKR and Charles Schwab (quantities/prices/accounts auto-redacted under privacy_ratio_only)',
    inputSchema: BROKER_LIVE_ORDERS_INPUT_SCHEMA
  },
  get_broker_live_quotes_or_options: {
    category: 'read',
    domain: 'brokerReadPreview',
    description:
      'Read-only live quote snapshot or option chain summary from Charles Schwab or IBKR (prices redacted under privacy_ratio_only)',
    inputSchema: BROKER_LIVE_QUOTES_OR_OPTIONS_INPUT_SCHEMA
  },
  preview_broker_order_whatif: {
    category: 'read',
    domain: 'brokerReadPreview',
    description:
      'Read-only official IBKR What-If / Schwab Preview Order returning commission, margin impact, and post-trade portfolio concentration (zero execution)',
    inputSchema: PREVIEW_BROKER_ORDER_WHATIF_INPUT_SCHEMA
  },
  trigger_broker_sync_preview: {
    category: 'read',
    domain: 'brokerReadPreview',
    description:
      'Read-only live broker snapshot refresh and local SQLite ledger diff summary preview (zero ledger mutations)',
    inputSchema: TRIGGER_BROKER_SYNC_PREVIEW_INPUT_SCHEMA
  },
  record_trade_event: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control write tool: record BUY/SELL/DIVIDEND/INTEREST ledger event (rejects future dates and secret fields)',
    inputSchema: RECORD_TRADE_EVENT_INPUT_SCHEMA
  },
  manage_watchlist: {
    category: 'write',
    domain: 'ledgerWrite',
    description: 'Full-control write tool: add, update, or remove watchlist items',
    inputSchema: MANAGE_WATCHLIST_INPUT_SCHEMA
  },
  manage_asset_or_account: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control write tool: non-destructive single or batch onboarding/update of accounts, assets, and optional opening holdings with dryRun preview support',
    inputSchema: MANAGE_ASSET_OR_ACCOUNT_INPUT_SCHEMA
  },
  trigger_market_sync: {
    category: 'write',
    domain: 'marketSync',
    description:
      'Full-control write tool: sync OHLCV bars, refresh watchlist/holdings quotes, or refresh A-share short-term sentiment',
    inputSchema: TRIGGER_MARKET_SYNC_INPUT_SCHEMA
  },
  manage_paper_execution: {
    category: 'write',
    domain: 'brokerReadPreview',
    description: 'Full-control write tool: manage isolated paper-trading rules and orders (live_bridge strictly forbidden)',
    inputSchema: MANAGE_PAPER_EXECUTION_INPUT_SCHEMA
  },
  update_signal_or_reassess: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control write tool: transition decision signal status or trigger 3d/7d/30d/60d outcome evaluation',
    inputSchema: UPDATE_SIGNAL_OR_REASSESS_INPUT_SCHEMA
  },
  save_research_session_note: {
    category: 'write',
    domain: 'ledgerWrite',
    description: 'Full-control write tool: append a structured note or turn to persistent multi-turn research sessions',
    inputSchema: SAVE_RESEARCH_SESSION_NOTE_INPUT_SCHEMA
  },
  create_verified_backup: {
    category: 'write',
    domain: 'ledgerWrite',
    description: 'Full-control write tool: trigger a verified SQLite hot backup snapshot',
    inputSchema: CREATE_VERIFIED_BACKUP_INPUT_SCHEMA
  },
  update_app_preferences: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control write tool: update non-secret display/behavior preferences (never touches PIN, passphrases, or credentials)',
    inputSchema: UPDATE_APP_PREFERENCES_INPUT_SCHEMA
  },
  manage_wealth_goals_or_sip: {
    category: 'write',
    domain: 'wealthPlanning',
    description:
      'Full-control write tool: create, update, or delete wealth goals and recurring SIP/DCA plans',
    inputSchema: MANAGE_WEALTH_GOALS_OR_SIP_INPUT_SCHEMA
  },
  destructive_delete_entity: {
    category: 'destructive',
    domain: 'ledgerWrite',
    description:
      'Destructive tool (requires Desktop approval modal): archive account/asset, delete research report/session, or reset paper account',
    inputSchema: DESTRUCTIVE_DELETE_ENTITY_INPUT_SCHEMA
  },
  destructive_restore_or_reset: {
    category: 'destructive',
    domain: 'ledgerWrite',
    description:
      'Critical destructive tool (requires Desktop approval modal): reset demo profile or restore verified SQLite backup',
    inputSchema: DESTRUCTIVE_RESTORE_OR_RESET_INPUT_SCHEMA
  },
  request_broker_live_order: {
    category: 'broker_trade',
    domain: 'liveTradeApproval',
    description:
      'Plan A human-gated live broker order intent (BUY/SELL/REPLACE): runs What-If preview and opens mandatory in-app 2-step confirmation modal; NEVER executes directly and NEVER returns approval nonce',
    inputSchema: REQUEST_BROKER_LIVE_ORDER_INPUT_SCHEMA
  },
  request_broker_cancel_order: {
    category: 'broker_trade',
    domain: 'liveTradeApproval',
    description:
      'Plan A human-gated live broker cancel order intent: runs preview and opens mandatory in-app 2-step confirmation modal; NEVER cancels directly and NEVER returns approval nonce',
    inputSchema: REQUEST_BROKER_CANCEL_ORDER_INPUT_SCHEMA
  },
  // MCP v2 Read / Audit / Coaching / Diagnostics (6 tools)
  list_ledger_events: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only ledger activity listing with date/account/asset/type filters (amounts, quantities, prices, account names and notes stripped under privacy_ratio_only)',
    inputSchema: LIST_LEDGER_EVENTS_INPUT_SCHEMA
  },
  audit_ledger_contradictions: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only 12-rule historical ledger contradiction auditor returning bilingual beginner explanations and structured repair suggestions (strictly redacted under privacy_ratio_only)',
    inputSchema: AUDIT_LEDGER_CONTRADICTIONS_INPUT_SCHEMA
  },
  get_beginner_portfolio_brief: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only beginner-friendly portfolio coaching pack (health score, plain-language top risks, movers, quote freshness warnings, 7-day held earnings, bills due soon, and prioritized next actions)',
    inputSchema: GET_BEGINNER_PORTFOLIO_BRIEF_INPUT_SCHEMA
  },
  get_runtime_health_feed: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only privacy-sanitized runtime telemetry ring buffer (IPC/renderer/quote/sync/broker health events, zero paths/secrets/amounts)',
    inputSchema: GET_RUNTIME_HEALTH_FEED_INPUT_SCHEMA
  },
  get_ui_runtime_state: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only sanitized desktop UI runtime snapshot (activeView, activeModal, selectedSymbol, viewScope, displayCurrency) and live agent takeover state',
    inputSchema: MCP_EMPTY_OBJECT_INPUT_SCHEMA
  },
  run_system_doctor: {
    category: 'read',
    domain: 'ledgerRead',
    description:
      'Read-only sanitized System Doctor diagnostics covering DB health, quote/FX freshness, proxy sanity, and local CLI capability (zero local paths or secrets)',
    inputSchema: RUN_SYSTEM_DOCTOR_INPUT_SCHEMA
  },
  // MCP v2 UI Control, Self-Healing, Snapshot-Backed Ledger Repair & Rollback (12 tools)
  navigate_desktop_ui: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control UI guidance tool: dispatch allowlisted desktop UI commands (navigate, open_modal, focus_symbol, highlight_events, refresh_data)',
    inputSchema: NAVIGATE_DESKTOP_UI_INPUT_SCHEMA
  },
  switch_quote_source: {
    category: 'write',
    domain: 'marketSync',
    description:
      'Full-control self-healing tool: switch preferred market data source (auto/tencent/yahoo/eastmoney) and optionally refresh quotes',
    inputSchema: SWITCH_QUOTE_SOURCE_INPUT_SCHEMA
  },
  edit_ledger_event: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: atomically edit an existing ledger event via reversal + replacement with automatic Undo Journal snapshot',
    inputSchema: EDIT_LEDGER_EVENT_INPUT_SCHEMA
  },
  reverse_ledger_event: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: append an immutable REVERSAL ledger event with automatic Undo Journal snapshot',
    inputSchema: REVERSE_LEDGER_EVENT_INPUT_SCHEMA
  },
  batch_repair_ledger: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed batch repair tool supporting dryRun preview and atomic pre-batch Undo Journal snapshot for up to 30 ledger repair operations',
    inputSchema: BATCH_REPAIR_LEDGER_INPUT_SCHEMA
  },
  link_transfer_pairs: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: pair matched WITHDRAW + DEPOSIT legs into internal transfers with automatic Undo Journal snapshot',
    inputSchema: LINK_TRANSFER_PAIRS_INPUT_SCHEMA
  },
  apply_stock_split: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: apply a corporate action stock split to an asset with automatic Undo Journal snapshot',
    inputSchema: APPLY_STOCK_SPLIT_INPUT_SCHEMA
  },
  confirm_pending_fund: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: confirm or cancel a pending OTC/QDII fund subscription with official NAV and automatic Undo Journal snapshot',
    inputSchema: CONFIRM_PENDING_FUND_INPUT_SCHEMA
  },
  set_manual_price_or_fx: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: set a manual quote price override or manual FX rate override with automatic Undo Journal snapshot',
    inputSchema: SET_MANUAL_PRICE_OR_FX_INPUT_SCHEMA
  },
  manage_rebalance_targets: {
    category: 'write',
    domain: 'wealthPlanning',
    description:
      'Full-control snapshot-backed write tool: save target allocation weights (sum to 10000 bps) and drift thresholds with automatic Undo Journal snapshot',
    inputSchema: MANAGE_REBALANCE_TARGETS_INPUT_SCHEMA
  },
  manage_credit_cards_or_bills: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control snapshot-backed write tool: upsert credit card/statement, record repayment, or record card charge/repayment activity with automatic Undo Journal snapshot',
    inputSchema: MANAGE_CREDIT_CARDS_OR_BILLS_INPUT_SCHEMA
  },
  undo_last_agent_action: {
    category: 'write',
    domain: 'ledgerWrite',
    description:
      'Full-control rollback tool: verify pre-mutation snapshot via verifyCandidateDatabase, drain WriteGate, and atomically restore SQLite state from Agent Undo Journal',
    inputSchema: UNDO_LAST_AGENT_ACTION_INPUT_SCHEMA
  }
}

export function getMcpToolDomain(toolName: string): McpDomainPermissionKey | null {
  if (!isMcpSupportedTool(toolName)) return null
  return MCP_TOOL_METADATA[toolName].domain
}

export interface McpToolDefinitionView extends McpToolMetadataEntry {
  readonly name: McpToolName
}

export function listMcpToolDefinitions(
  categories?: ReadonlyArray<McpToolCategory>
): McpToolDefinitionView[] {
  const allowed = categories ? new Set<McpToolCategory>(categories) : null
  const result: McpToolDefinitionView[] = []
  for (const name of MCP_SUPPORTED_TOOLS) {
    const meta = MCP_TOOL_METADATA[name]
    if (!allowed || allowed.has(meta.category)) {
      result.push({ name, ...meta })
    }
  }
  return result
}
