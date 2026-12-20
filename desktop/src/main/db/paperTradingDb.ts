import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_EXECUTION_CONFIG,
  DEFAULT_PAPER_INITIAL_CASH_MINOR,
  type AutoOrderRuleWithStopLoss
} from '../../shared/engine/autoExecution'
import type {
  AutoOrderRuleKind,
  AutoOrderRuleStatus,
  AutoOrderSide,
  CurrencyCode,
  ExecutionAuditLogRecord,
  ExecutionBridgeAdapterId,
  ExecutionBridgeConfig,
  ExecutionOrderRecord,
  ExecutionOrderStatus,
  ExecutionTargetMode,
  Market,
  PaperAccountRecord,
  PaperPositionRecord,
  ProfileId
} from '../../shared/types/domain'

export const PAPER_TRADING_SCHEMA_VERSION = 2 as const

export interface PaperTradingDbOptions {
  nowProvider?: () => Date
  initialCashMinor?: number
  profile?: ProfileId
}

export interface PaperAccountInternalRecord extends PaperAccountRecord {
  dailyStartDate: string
}

export interface PaperPositionInternalRecord extends PaperPositionRecord {
  lockedT0Shares: number
  costBasisMinor: number
}

export interface ExecutionOrderInternalRecord extends ExecutionOrderRecord {
  tradeDate: string
}

/**
 * Resolves a profile-scoped PaperTradingDb file path strictly under `<userData>/trading/`:
 * - `real` -> `<userData>/trading/paper-execution.db`
 * - `demo` -> `<userData>/trading/paper-execution-demo.db`
 */
export function resolvePaperTradingDbPath(
  userDataOrTradingDir: string,
  profile: ProfileId = 'real'
): string {
  const resolved = path.resolve(userDataOrTradingDir)
  const tradingDir =
    path.basename(resolved).toLowerCase() === 'trading'
      ? resolved
      : path.join(resolved, 'trading')
  const fileName = profile === 'demo' ? 'paper-execution-demo.db' : 'paper-execution.db'
  return path.join(tradingDir, fileName)
}

function assertIsolatedPaperTradingDbPath(resolvedPath: string): void {
  const baseName = path.basename(resolvedPath).toLowerCase()
  if (baseName === 'gildstep.db' || baseName === 'demo.db') {
    throw new Error(
      `Isolation redline violation: PaperTradingDb refuses to open personal ledger database "${baseName}"`
    )
  }

  const dirPath = path.dirname(resolvedPath)
  const dirSegments = dirPath
    .split(/[\\/]+/)
    .map((segment) => segment.toLowerCase())
    .filter(Boolean)

  if (dirSegments.includes('data') || dirSegments.includes('backups')) {
    throw new Error(
      `Isolation redline violation: PaperTradingDb refuses path inside personal ledger/backup directory "${resolvedPath}"`
    )
  }

  if (path.basename(dirPath).toLowerCase() !== 'trading') {
    throw new Error(
      `Isolation redline violation: PaperTradingDb must reside strictly inside a "trading" directory (received "${resolvedPath}")`
    )
  }
}

export function formatTradeDateShanghai(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date)
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${year}-${month}-${day}`
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase()
}

const PAPER_TRADING_SCHEMA_V1_DDL = `
CREATE TABLE IF NOT EXISTS paper_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  live_bridge_enabled INTEGER NOT NULL DEFAULT 0 CHECK (live_bridge_enabled IN (0, 1)),
  adapter TEXT NOT NULL DEFAULT 'paper_sim',
  loopback_endpoint_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:19850/v1/orders',
  require_human_confirm_for_live INTEGER NOT NULL DEFAULT 1 CHECK (require_human_confirm_for_live IN (0, 1)),
  emergency_kill_switch INTEGER NOT NULL DEFAULT 0 CHECK (emergency_kill_switch IN (0, 1)),
  max_single_order_minor INTEGER NOT NULL DEFAULT 5000000 CHECK (max_single_order_minor > 0),
  max_daily_order_count INTEGER NOT NULL DEFAULT 10 CHECK (max_daily_order_count > 0),
  max_daily_loss_bps INTEGER NOT NULL DEFAULT -300 CHECK (max_daily_loss_bps < 0),
  enforce_cn_t_plus_1 INTEGER NOT NULL DEFAULT 1 CHECK (enforce_cn_t_plus_1 IN (0, 1)),
  paper_commission_bps INTEGER NOT NULL DEFAULT 3 CHECK (paper_commission_bps >= 0),
  paper_stamp_duty_sell_bps INTEGER NOT NULL DEFAULT 5 CHECK (paper_stamp_duty_sell_bps >= 0),
  paper_slippage_bps INTEGER NOT NULL DEFAULT 10 CHECK (paper_slippage_bps >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_account (
  id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'CNY',
  initial_cash_minor INTEGER NOT NULL CHECK (initial_cash_minor > 0),
  cash_minor INTEGER NOT NULL,
  frozen_cash_minor INTEGER NOT NULL DEFAULT 0,
  holdings_market_value_minor INTEGER NOT NULL DEFAULT 0,
  total_equity_minor INTEGER NOT NULL,
  realized_pnl_minor INTEGER NOT NULL DEFAULT 0,
  unrealized_pnl_minor INTEGER NOT NULL DEFAULT 0,
  total_return_bps INTEGER NOT NULL DEFAULT 0,
  daily_start_equity_minor INTEGER NOT NULL,
  daily_start_date TEXT NOT NULL,
  daily_pnl_bps INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  quantity_shares INTEGER NOT NULL CHECK (quantity_shares >= 0),
  sellable_shares INTEGER NOT NULL CHECK (sellable_shares >= 0),
  locked_t0_shares INTEGER NOT NULL DEFAULT 0 CHECK (locked_t0_shares >= 0),
  cost_basis_minor INTEGER NOT NULL DEFAULT 0 CHECK (cost_basis_minor >= 0),
  avg_cost_scaled INTEGER NOT NULL CHECK (avg_cost_scaled >= 0),
  last_price_scaled INTEGER NOT NULL CHECK (last_price_scaled >= 0),
  market_value_minor INTEGER NOT NULL DEFAULT 0,
  unrealized_pnl_minor INTEGER NOT NULL DEFAULT 0,
  unrealized_pnl_bps INTEGER NOT NULL DEFAULT 0,
  last_buy_date TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(market, symbol)
);

CREATE TABLE IF NOT EXISTS auto_order_rules (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  name TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  rule_kind TEXT NOT NULL CHECK (rule_kind IN ('limit_up_breakout', 'pullback_buy', 'stop_profit_loss', 'manual_conditional')),
  trigger_price_scaled INTEGER,
  trigger_pct_bps INTEGER,
  stop_loss_price_scaled INTEGER,
  limit_price_scaled INTEGER,
  quantity_shares INTEGER NOT NULL CHECK (quantity_shares > 0),
  max_amount_minor INTEGER NOT NULL CHECK (max_amount_minor > 0),
  execution_mode TEXT NOT NULL CHECK (execution_mode IN ('paper', 'live_bridge')),
  require_human_confirm INTEGER NOT NULL DEFAULT 1 CHECK (require_human_confirm IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'triggered', 'cancelled', 'expired')),
  note TEXT,
  last_evaluated_at TEXT,
  triggered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auto_order_rules_status
  ON auto_order_rules (status, symbol);

CREATE TABLE IF NOT EXISTS execution_orders (
  id TEXT PRIMARY KEY,
  rule_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  name TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  execution_mode TEXT NOT NULL CHECK (execution_mode IN ('paper', 'live_bridge')),
  adapter TEXT NOT NULL,
  requested_qty_shares INTEGER NOT NULL CHECK (requested_qty_shares > 0),
  filled_qty_shares INTEGER NOT NULL DEFAULT 0 CHECK (filled_qty_shares >= 0),
  limit_price_scaled INTEGER NOT NULL CHECK (limit_price_scaled > 0),
  fill_price_scaled INTEGER,
  gross_amount_minor INTEGER NOT NULL DEFAULT 0,
  fee_and_tax_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending_confirm', 'queued', 'filled', 'partial', 'rejected', 'cancelled', 'failed')),
  risk_decision_reason TEXT,
  bridge_response_summary TEXT,
  trade_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_orders_trade_date
  ON execution_orders (trade_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_execution_orders_status
  ON execution_orders (status);

CREATE TABLE IF NOT EXISTS execution_audit_log (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'config_updated',
    'kill_switch_toggled',
    'rule_created',
    'rule_deleted',
    'rule_triggered',
    'risk_blocked',
    'order_pending_confirm',
    'order_confirmed',
    'order_rejected',
    'paper_filled',
    'bridge_dispatched',
    'bridge_failed',
    'live_preview_blocked',
    'order_cancelled',
    'paper_reset'
  )),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'danger')),
  symbol TEXT,
  order_id TEXT,
  rule_id TEXT,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_execution_audit_log_created_at
  ON execution_audit_log (created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_execution_audit_log_no_update
BEFORE UPDATE ON execution_audit_log
BEGIN
  SELECT RAISE(ABORT, 'execution_audit_log is append-only and cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_execution_audit_log_no_delete
BEFORE DELETE ON execution_audit_log
BEGIN
  SELECT RAISE(ABORT, 'execution_audit_log is append-only and cannot be deleted');
END;
`

interface ConfigSqlRow {
  live_bridge_enabled: number
  adapter: ExecutionBridgeAdapterId
  loopback_endpoint_url: string
  require_human_confirm_for_live: number
  emergency_kill_switch: number
  max_single_order_minor: number
  max_daily_order_count: number
  max_daily_loss_bps: number
  enforce_cn_t_plus_1: number
  paper_commission_bps: number
  paper_stamp_duty_sell_bps: number
  paper_slippage_bps: number
  updated_at: string
}

interface PaperAccountSqlRow {
  id: string
  currency: CurrencyCode
  initial_cash_minor: number
  cash_minor: number
  frozen_cash_minor: number
  holdings_market_value_minor: number
  total_equity_minor: number
  realized_pnl_minor: number
  unrealized_pnl_minor: number
  total_return_bps: number
  daily_start_equity_minor: number
  daily_start_date: string
  daily_pnl_bps: number
  updated_at: string
}

interface PaperPositionSqlRow {
  symbol: string
  market: Market
  name: string
  currency: CurrencyCode
  quantity_shares: number
  sellable_shares: number
  locked_t0_shares: number
  cost_basis_minor: number
  avg_cost_scaled: number
  last_price_scaled: number
  market_value_minor: number
  unrealized_pnl_minor: number
  unrealized_pnl_bps: number
  last_buy_date: string | null
  updated_at: string
}

interface AutoOrderRuleSqlRow {
  id: string
  symbol: string
  market: Market
  name: string
  side: AutoOrderSide
  rule_kind: AutoOrderRuleKind
  trigger_price_scaled: number | null
  trigger_pct_bps: number | null
  stop_loss_price_scaled?: number | null
  limit_price_scaled: number | null
  quantity_shares: number
  max_amount_minor: number
  execution_mode: ExecutionTargetMode
  require_human_confirm: number
  status: AutoOrderRuleStatus
  note: string | null
  last_evaluated_at: string | null
  triggered_at: string | null
  created_at: string
  updated_at: string
}

interface ExecutionOrderSqlRow {
  id: string
  rule_id: string | null
  idempotency_key: string
  symbol: string
  market: Market
  name: string
  side: AutoOrderSide
  execution_mode: ExecutionTargetMode
  adapter: ExecutionBridgeAdapterId
  requested_qty_shares: number
  filled_qty_shares: number
  limit_price_scaled: number
  fill_price_scaled: number | null
  gross_amount_minor: number
  fee_and_tax_minor: number
  status: ExecutionOrderStatus
  risk_decision_reason: string | null
  bridge_response_summary: string | null
  trade_date: string
  created_at: string
  updated_at: string
}

interface ExecutionAuditLogSqlRow {
  id: string
  event_type: ExecutionAuditLogRecord['eventType']
  severity: ExecutionAuditLogRecord['severity']
  symbol: string | null
  order_id: string | null
  rule_id: string | null
  summary: string
  created_at: string
}

function mapConfigRow(row: ConfigSqlRow): ExecutionBridgeConfig {
  return {
    liveBridgeEnabled: row.live_bridge_enabled === 1,
    adapter: row.adapter,
    loopbackEndpointUrl: row.loopback_endpoint_url,
    requireHumanConfirmForLive: row.require_human_confirm_for_live === 1,
    emergencyKillSwitch: row.emergency_kill_switch === 1,
    maxSingleOrderMinor: row.max_single_order_minor,
    maxDailyOrderCount: row.max_daily_order_count,
    maxDailyLossBps: row.max_daily_loss_bps,
    enforceCnTPlus1: row.enforce_cn_t_plus_1 === 1,
    paperCommissionBps: row.paper_commission_bps,
    paperStampDutySellBps: row.paper_stamp_duty_sell_bps,
    paperSlippageBps: row.paper_slippage_bps,
    updatedAt: row.updated_at
  }
}

function mapPaperAccountRow(row: PaperAccountSqlRow): PaperAccountInternalRecord {
  return {
    id: row.id,
    currency: row.currency,
    initialCashMinor: row.initial_cash_minor,
    cashMinor: row.cash_minor,
    frozenCashMinor: row.frozen_cash_minor,
    holdingsMarketValueMinor: row.holdings_market_value_minor,
    totalEquityMinor: row.total_equity_minor,
    realizedPnlMinor: row.realized_pnl_minor,
    unrealizedPnlMinor: row.unrealized_pnl_minor,
    totalReturnBps: row.total_return_bps,
    dailyStartEquityMinor: row.daily_start_equity_minor,
    dailyStartDate: row.daily_start_date,
    dailyPnlBps: row.daily_pnl_bps,
    updatedAt: row.updated_at
  }
}

function mapPaperPositionRow(row: PaperPositionSqlRow): PaperPositionInternalRecord {
  return {
    symbol: row.symbol,
    market: row.market,
    name: row.name,
    currency: row.currency,
    quantityShares: row.quantity_shares,
    sellableShares: row.sellable_shares,
    lockedT0Shares: row.locked_t0_shares,
    costBasisMinor: row.cost_basis_minor,
    avgCostScaled: row.avg_cost_scaled,
    lastPriceScaled: row.last_price_scaled,
    marketValueMinor: row.market_value_minor,
    unrealizedPnlMinor: row.unrealized_pnl_minor,
    unrealizedPnlBps: row.unrealized_pnl_bps,
    lastBuyDate: row.last_buy_date,
    updatedAt: row.updated_at
  }
}

function mapRuleRow(row: AutoOrderRuleSqlRow): AutoOrderRuleWithStopLoss {
  return {
    id: row.id,
    symbol: row.symbol,
    market: row.market,
    name: row.name,
    side: row.side,
    ruleKind: row.rule_kind,
    triggerPriceScaled: row.trigger_price_scaled,
    triggerPctBps: row.trigger_pct_bps,
    stopLossPriceScaled: row.stop_loss_price_scaled ?? null,
    limitPriceScaled: row.limit_price_scaled,
    quantityShares: row.quantity_shares,
    maxAmountMinor: row.max_amount_minor,
    executionMode: row.execution_mode,
    requireHumanConfirm: row.require_human_confirm === 1,
    status: row.status,
    note: row.note,
    lastEvaluatedAt: row.last_evaluated_at,
    triggeredAt: row.triggered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapOrderRow(row: ExecutionOrderSqlRow): ExecutionOrderRecord {
  return {
    id: row.id,
    ruleId: row.rule_id,
    idempotencyKey: row.idempotency_key,
    symbol: row.symbol,
    market: row.market,
    name: row.name,
    side: row.side,
    executionMode: row.execution_mode,
    adapter: row.adapter,
    requestedQtyShares: row.requested_qty_shares,
    filledQtyShares: row.filled_qty_shares,
    limitPriceScaled: row.limit_price_scaled,
    fillPriceScaled: row.fill_price_scaled,
    grossAmountMinor: row.gross_amount_minor,
    feeAndTaxMinor: row.fee_and_tax_minor,
    status: row.status,
    riskDecisionReason: row.risk_decision_reason,
    bridgeResponseSummary: row.bridge_response_summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapAuditRow(row: ExecutionAuditLogSqlRow): ExecutionAuditLogRecord {
  return {
    id: row.id,
    eventType: row.event_type,
    severity: row.severity,
    symbol: row.symbol,
    orderId: row.order_id,
    ruleId: row.rule_id,
    summary: row.summary,
    createdAt: row.created_at
  }
}

/**
 * Strictly isolated SQLite database (`<userData>/trading/paper-execution.db`) for
 * paper auto-trading, conditional order rules, guarded loopback bridge config, and
 * append-only execution audit logs. Never touches `data/gildstep.db`, `data/demo.db`,
 * or `.gsbackup` archives, and stores zero broker credentials.
 */
export class PaperTradingDb {
  private readonly dbPath: string
  private readonly profile: ProfileId
  private readonly nowProvider: () => Date
  private readonly db: DatabaseSync
  private savepointSeq = 0

  constructor(dbPath: string, options?: PaperTradingDbOptions) {
    this.profile = options?.profile ?? 'real'

    if (dbPath !== ':memory:') {
      let resolvedPath = path.resolve(dbPath)
      if (
        this.profile === 'demo' &&
        path.basename(resolvedPath).toLowerCase() === 'paper-execution.db'
      ) {
        resolvedPath = path.join(path.dirname(resolvedPath), 'paper-execution-demo.db')
      }
      assertIsolatedPaperTradingDbPath(resolvedPath)
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true })
      this.dbPath = resolvedPath
    } else {
      this.dbPath = dbPath
    }

    this.nowProvider = options?.nowProvider ?? (() => new Date())
    const initialCashMinor = options?.initialCashMinor ?? DEFAULT_PAPER_INITIAL_CASH_MINOR

    this.db = new DatabaseSync(this.dbPath, {
      timeout: 5000,
      enableForeignKeyConstraints: true
    })

    try {
      this.db.exec('PRAGMA busy_timeout = 5000;')
      this.db.exec('PRAGMA foreign_keys = ON;')
      this.db.exec('PRAGMA cache_size = -4000;')
      this.db.exec('PRAGMA temp_store = MEMORY;')
      if (this.dbPath !== ':memory:') {
        this.db.exec('PRAGMA journal_mode = WAL;')
        this.db.exec('PRAGMA journal_size_limit = 4194304;')
      }
      this.db.exec('PRAGMA synchronous = FULL;')
      this.db.exec(PAPER_TRADING_SCHEMA_V1_DDL)
      this.ensureSchemaMigrations()
      this.seedDefaults(initialCashMinor)
    } catch (err) {
      if (this.db.isOpen) {
        try {
          this.db.close()
        } catch {
          // ignore close error on init failure
        }
      }
      throw err
    }
  }

  private ensureSchemaMigrations(): void {
    const ruleCols = this.db
      .prepare('PRAGMA table_info(auto_order_rules)')
      .all() as Array<{ name: string }>
    if (!ruleCols.some((col) => col.name === 'stop_loss_price_scaled')) {
      this.db.exec('ALTER TABLE auto_order_rules ADD COLUMN stop_loss_price_scaled INTEGER')
    }

    const auditTableMeta = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'execution_audit_log'"
      )
      .get() as { sql?: string } | undefined
    if (auditTableMeta?.sql && !auditTableMeta.sql.includes("'live_preview_blocked'")) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE TABLE execution_audit_log_v2 (
            id TEXT PRIMARY KEY,
            event_type TEXT NOT NULL CHECK (event_type IN (
              'config_updated',
              'kill_switch_toggled',
              'rule_created',
              'rule_deleted',
              'rule_triggered',
              'risk_blocked',
              'order_pending_confirm',
              'order_confirmed',
              'order_rejected',
              'paper_filled',
              'bridge_dispatched',
              'bridge_failed',
              'live_preview_blocked',
              'order_cancelled',
              'paper_reset'
            )),
            severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'danger')),
            symbol TEXT,
            order_id TEXT,
            rule_id TEXT,
            summary TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          INSERT INTO execution_audit_log_v2 (
            id, event_type, severity, symbol, order_id, rule_id, summary, created_at
          )
          SELECT id, event_type, severity, symbol, order_id, rule_id, summary, created_at
          FROM execution_audit_log
          ORDER BY rowid ASC;
          DROP TABLE execution_audit_log;
          ALTER TABLE execution_audit_log_v2 RENAME TO execution_audit_log;
          CREATE INDEX IF NOT EXISTS idx_execution_audit_log_created_at
            ON execution_audit_log (created_at DESC);
          CREATE TRIGGER IF NOT EXISTS trg_execution_audit_log_no_update
          BEFORE UPDATE ON execution_audit_log
          BEGIN
            SELECT RAISE(ABORT, 'execution_audit_log is append-only and cannot be updated');
          END;
          CREATE TRIGGER IF NOT EXISTS trg_execution_audit_log_no_delete
          BEFORE DELETE ON execution_audit_log
          BEGIN
            SELECT RAISE(ABORT, 'execution_audit_log is append-only and cannot be deleted');
          END;
        `)
      })
    }
  }

  private nowIso(): string {
    return this.nowProvider().toISOString()
  }

  private assertOpen(): void {
    if (!this.db.isOpen) {
      throw new Error('PaperTradingDb connection is closed')
    }
  }

  private seedDefaults(initialCashMinor: number): void {
    const now = this.nowIso()
    const tradeDate = formatTradeDateShanghai(this.nowProvider())

    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO paper_meta (key, value, updated_at)
           VALUES ('schema_version', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .run(String(PAPER_TRADING_SCHEMA_VERSION), now)

      this.db
        .prepare(
          `INSERT INTO paper_meta (key, value, updated_at)
           VALUES ('profile', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .run(this.profile, now)

      this.db
        .prepare(
          `INSERT OR IGNORE INTO execution_config (
             id, live_bridge_enabled, adapter, loopback_endpoint_url,
             require_human_confirm_for_live, emergency_kill_switch,
             max_single_order_minor, max_daily_order_count, max_daily_loss_bps,
             enforce_cn_t_plus_1, paper_commission_bps, paper_stamp_duty_sell_bps,
             paper_slippage_bps, updated_at
           ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          DEFAULT_EXECUTION_CONFIG.liveBridgeEnabled ? 1 : 0,
          DEFAULT_EXECUTION_CONFIG.adapter,
          DEFAULT_EXECUTION_CONFIG.loopbackEndpointUrl,
          DEFAULT_EXECUTION_CONFIG.requireHumanConfirmForLive ? 1 : 0,
          DEFAULT_EXECUTION_CONFIG.emergencyKillSwitch ? 1 : 0,
          DEFAULT_EXECUTION_CONFIG.maxSingleOrderMinor,
          DEFAULT_EXECUTION_CONFIG.maxDailyOrderCount,
          DEFAULT_EXECUTION_CONFIG.maxDailyLossBps,
          DEFAULT_EXECUTION_CONFIG.enforceCnTPlus1 ? 1 : 0,
          DEFAULT_EXECUTION_CONFIG.paperCommissionBps,
          DEFAULT_EXECUTION_CONFIG.paperStampDutySellBps,
          DEFAULT_EXECUTION_CONFIG.paperSlippageBps,
          now
        )

      this.db
        .prepare(
          `INSERT OR IGNORE INTO paper_account (
             id, currency, initial_cash_minor, cash_minor, frozen_cash_minor,
             holdings_market_value_minor, total_equity_minor, realized_pnl_minor,
             unrealized_pnl_minor, total_return_bps, daily_start_equity_minor,
             daily_start_date, daily_pnl_bps, updated_at
           ) VALUES ('default', 'CNY', ?, ?, 0, 0, ?, 0, 0, 0, ?, ?, 0, ?)`
        )
        .run(initialCashMinor, initialCashMinor, initialCashMinor, initialCashMinor, tradeDate, now)
    })
  }

  public getDbPath(): string {
    return this.dbPath
  }

  public getProfile(): ProfileId {
    return this.profile
  }

  public isOpen(): boolean {
    return this.db.isOpen
  }

  public withTransaction<T>(fn: () => T): T {
    this.assertOpen()
    if (this.db.isTransaction) {
      const sp = `sp_paper_${++this.savepointSeq}`
      this.db.exec(`SAVEPOINT ${sp}`)
      try {
        const result = fn()
        this.db.exec(`RELEASE SAVEPOINT ${sp}`)
        return result
      } catch (err) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`)
          this.db.exec(`RELEASE SAVEPOINT ${sp}`)
        } catch {
          // ignore rollback error
        }
        throw err
      }
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      if (this.db.isTransaction) {
        try {
          this.db.exec('ROLLBACK')
        } catch {
          // ignore rollback error
        }
      }
      throw err
    }
  }

  // -------------------------------------------------------------------------
  // Config CRUD
  // -------------------------------------------------------------------------

  public getConfig(): ExecutionBridgeConfig {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM execution_config WHERE id = 1')
      .get() as unknown as ConfigSqlRow | undefined
    if (!row) {
      return { ...DEFAULT_EXECUTION_CONFIG, updatedAt: this.nowIso() }
    }
    return mapConfigRow(row)
  }

  public saveConfig(config: ExecutionBridgeConfig): ExecutionBridgeConfig {
    this.assertOpen()
    this.db
      .prepare(
        `UPDATE execution_config SET
           live_bridge_enabled = ?,
           adapter = ?,
           loopback_endpoint_url = ?,
           require_human_confirm_for_live = ?,
           emergency_kill_switch = ?,
           max_single_order_minor = ?,
           max_daily_order_count = ?,
           max_daily_loss_bps = ?,
           enforce_cn_t_plus_1 = ?,
           paper_commission_bps = ?,
           paper_stamp_duty_sell_bps = ?,
           paper_slippage_bps = ?,
           updated_at = ?
         WHERE id = 1`
      )
      .run(
        config.liveBridgeEnabled ? 1 : 0,
        config.adapter,
        config.loopbackEndpointUrl,
        config.requireHumanConfirmForLive ? 1 : 0,
        config.emergencyKillSwitch ? 1 : 0,
        config.maxSingleOrderMinor,
        config.maxDailyOrderCount,
        config.maxDailyLossBps,
        config.enforceCnTPlus1 ? 1 : 0,
        config.paperCommissionBps,
        config.paperStampDutySellBps,
        config.paperSlippageBps,
        config.updatedAt
      )
    return this.getConfig()
  }

  // -------------------------------------------------------------------------
  // Paper Account & Positions CRUD
  // -------------------------------------------------------------------------

  public getPaperAccount(): PaperAccountInternalRecord {
    this.assertOpen()
    const row = this.db
      .prepare("SELECT * FROM paper_account WHERE id = 'default'")
      .get() as unknown as PaperAccountSqlRow | undefined
    if (!row) {
      throw new Error('Default paper account row missing')
    }
    return mapPaperAccountRow(row)
  }

  public savePaperAccount(account: PaperAccountInternalRecord): PaperAccountInternalRecord {
    this.assertOpen()
    this.db
      .prepare(
        `UPDATE paper_account SET
           currency = ?,
           initial_cash_minor = ?,
           cash_minor = ?,
           frozen_cash_minor = ?,
           holdings_market_value_minor = ?,
           total_equity_minor = ?,
           realized_pnl_minor = ?,
           unrealized_pnl_minor = ?,
           total_return_bps = ?,
           daily_start_equity_minor = ?,
           daily_start_date = ?,
           daily_pnl_bps = ?,
           updated_at = ?
         WHERE id = ?`
      )
      .run(
        account.currency,
        account.initialCashMinor,
        account.cashMinor,
        account.frozenCashMinor,
        account.holdingsMarketValueMinor,
        account.totalEquityMinor,
        account.realizedPnlMinor,
        account.unrealizedPnlMinor,
        account.totalReturnBps,
        account.dailyStartEquityMinor,
        account.dailyStartDate,
        account.dailyPnlBps,
        account.updatedAt,
        account.id
      )
    return this.getPaperAccount()
  }

  public listPaperPositions(): PaperPositionInternalRecord[] {
    this.assertOpen()
    const rows = this.db
      .prepare(
        `SELECT symbol, market, name, currency, quantity_shares, sellable_shares,
                locked_t0_shares, cost_basis_minor, avg_cost_scaled, last_price_scaled,
                market_value_minor, unrealized_pnl_minor, unrealized_pnl_bps,
                last_buy_date, updated_at
         FROM paper_positions
         WHERE quantity_shares > 0
         ORDER BY market ASC, symbol ASC`
      )
      .all() as unknown as PaperPositionSqlRow[]
    return rows.map(mapPaperPositionRow)
  }

  public getPaperPosition(market: Market, symbol: string): PaperPositionInternalRecord | null {
    this.assertOpen()
    const normalized = normalizeSymbol(symbol)
    const row = this.db
      .prepare(
        `SELECT symbol, market, name, currency, quantity_shares, sellable_shares,
                locked_t0_shares, cost_basis_minor, avg_cost_scaled, last_price_scaled,
                market_value_minor, unrealized_pnl_minor, unrealized_pnl_bps,
                last_buy_date, updated_at
         FROM paper_positions
         WHERE market = ? AND symbol = ?`
      )
      .get(market, normalized) as unknown as PaperPositionSqlRow | undefined
    return row ? mapPaperPositionRow(row) : null
  }

  public upsertPaperPosition(position: PaperPositionInternalRecord): PaperPositionInternalRecord {
    this.assertOpen()
    const normalized = normalizeSymbol(position.symbol)
    this.db
      .prepare(
        `INSERT INTO paper_positions (
           symbol, market, name, currency, quantity_shares, sellable_shares,
           locked_t0_shares, cost_basis_minor, avg_cost_scaled, last_price_scaled,
           market_value_minor, unrealized_pnl_minor, unrealized_pnl_bps,
           last_buy_date, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(market, symbol) DO UPDATE SET
           name = excluded.name,
           currency = excluded.currency,
           quantity_shares = excluded.quantity_shares,
           sellable_shares = excluded.sellable_shares,
           locked_t0_shares = excluded.locked_t0_shares,
           cost_basis_minor = excluded.cost_basis_minor,
           avg_cost_scaled = excluded.avg_cost_scaled,
           last_price_scaled = excluded.last_price_scaled,
           market_value_minor = excluded.market_value_minor,
           unrealized_pnl_minor = excluded.unrealized_pnl_minor,
           unrealized_pnl_bps = excluded.unrealized_pnl_bps,
           last_buy_date = excluded.last_buy_date,
           updated_at = excluded.updated_at`
      )
      .run(
        normalized,
        position.market,
        position.name,
        position.currency,
        position.quantityShares,
        position.sellableShares,
        position.lockedT0Shares,
        position.costBasisMinor,
        position.avgCostScaled,
        position.lastPriceScaled,
        position.marketValueMinor,
        position.unrealizedPnlMinor,
        position.unrealizedPnlBps,
        position.lastBuyDate,
        position.updatedAt
      )
    return this.getPaperPosition(position.market, normalized)!
  }

  public deletePaperPosition(market: Market, symbol: string): void {
    this.assertOpen()
    this.db
      .prepare('DELETE FROM paper_positions WHERE market = ? AND symbol = ?')
      .run(market, normalizeSymbol(symbol))
  }

  public resetPaperAccount(
    initialCashMinor: number = DEFAULT_PAPER_INITIAL_CASH_MINOR,
    tradeDate?: string
  ): PaperAccountRecord {
    this.assertOpen()
    if (!Number.isSafeInteger(initialCashMinor) || initialCashMinor <= 0) {
      throw new Error('initialCashMinor must be a positive safe integer')
    }
    const now = this.nowIso()
    const resolvedTradeDate = tradeDate ?? formatTradeDateShanghai(this.nowProvider())

    return this.withTransaction(() => {
      this.db.prepare('DELETE FROM paper_positions').run()
      this.db
        .prepare(
          `UPDATE execution_orders
           SET status = 'cancelled',
               risk_decision_reason = 'Cancelled due to paper account reset',
               updated_at = ?
           WHERE execution_mode = 'paper' AND status IN ('pending_confirm', 'queued')`
        )
        .run(now)

      this.db
        .prepare(
          `UPDATE paper_account SET
             currency = 'CNY',
             initial_cash_minor = ?,
             cash_minor = ?,
             frozen_cash_minor = 0,
             holdings_market_value_minor = 0,
             total_equity_minor = ?,
             realized_pnl_minor = 0,
             unrealized_pnl_minor = 0,
             total_return_bps = 0,
             daily_start_equity_minor = ?,
             daily_start_date = ?,
             daily_pnl_bps = 0,
             updated_at = ?
           WHERE id = 'default'`
        )
        .run(
          initialCashMinor,
          initialCashMinor,
          initialCashMinor,
          initialCashMinor,
          resolvedTradeDate,
          now
        )

      const internal = this.getPaperAccount()
      const { dailyStartDate: _ignored, ...pub } = internal
      return pub
    })
  }

  // -------------------------------------------------------------------------
  // Auto-Order Rules CRUD
  // -------------------------------------------------------------------------

  public listRules(): AutoOrderRuleWithStopLoss[] {
    this.assertOpen()
    const rows = this.db
      .prepare('SELECT * FROM auto_order_rules ORDER BY created_at DESC, rowid DESC')
      .all() as unknown as AutoOrderRuleSqlRow[]
    return rows.map(mapRuleRow)
  }

  public getRuleById(id: string): AutoOrderRuleWithStopLoss | null {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM auto_order_rules WHERE id = ?')
      .get(id) as unknown as AutoOrderRuleSqlRow | undefined
    return row ? mapRuleRow(row) : null
  }

  public upsertRule(rule: AutoOrderRuleWithStopLoss): AutoOrderRuleWithStopLoss {
    this.assertOpen()
    const normalized = normalizeSymbol(rule.symbol)
    this.db
      .prepare(
        `INSERT INTO auto_order_rules (
           id, symbol, market, name, side, rule_kind,
           trigger_price_scaled, trigger_pct_bps, stop_loss_price_scaled, limit_price_scaled,
           quantity_shares, max_amount_minor, execution_mode,
           require_human_confirm, status, note,
           last_evaluated_at, triggered_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           symbol = excluded.symbol,
           market = excluded.market,
           name = excluded.name,
           side = excluded.side,
           rule_kind = excluded.rule_kind,
           trigger_price_scaled = excluded.trigger_price_scaled,
           trigger_pct_bps = excluded.trigger_pct_bps,
           stop_loss_price_scaled = excluded.stop_loss_price_scaled,
           limit_price_scaled = excluded.limit_price_scaled,
           quantity_shares = excluded.quantity_shares,
           max_amount_minor = excluded.max_amount_minor,
           execution_mode = excluded.execution_mode,
           require_human_confirm = excluded.require_human_confirm,
           status = excluded.status,
           note = excluded.note,
           last_evaluated_at = excluded.last_evaluated_at,
           triggered_at = excluded.triggered_at,
           updated_at = excluded.updated_at`
      )
      .run(
        rule.id,
        normalized,
        rule.market,
        rule.name,
        rule.side,
        rule.ruleKind,
        rule.triggerPriceScaled,
        rule.triggerPctBps,
        rule.stopLossPriceScaled ?? null,
        rule.limitPriceScaled,
        rule.quantityShares,
        rule.maxAmountMinor,
        rule.executionMode,
        rule.requireHumanConfirm ? 1 : 0,
        rule.status,
        rule.note,
        rule.lastEvaluatedAt,
        rule.triggeredAt,
        rule.createdAt,
        rule.updatedAt
      )
    return this.getRuleById(rule.id)!
  }

  public deleteRule(id: string): boolean {
    this.assertOpen()
    const res = this.db.prepare('DELETE FROM auto_order_rules WHERE id = ?').run(id)
    return Number(res.changes) > 0
  }

  // -------------------------------------------------------------------------
  // Execution Orders CRUD & Queries
  // -------------------------------------------------------------------------

  public listOrders(limit = 200): ExecutionOrderRecord[] {
    this.assertOpen()
    const clamped = Math.max(1, Math.min(1000, Math.trunc(limit)))
    const rows = this.db
      .prepare('SELECT * FROM execution_orders ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(clamped) as unknown as ExecutionOrderSqlRow[]
    return rows.map(mapOrderRow)
  }

  /**
   * Unlimited query for all `pending_confirm` orders, completely independent of the
   * 200-row `listOrders` cap so pending confirmations can never disappear behind high order volume.
   */
  public listPendingConfirmOrders(): ExecutionOrderRecord[] {
    this.assertOpen()
    const rows = this.db
      .prepare(
        `SELECT * FROM execution_orders
         WHERE status = 'pending_confirm'
         ORDER BY created_at DESC, rowid DESC`
      )
      .all() as unknown as ExecutionOrderSqlRow[]
    return rows.map(mapOrderRow)
  }

  public getOrderById(id: string): ExecutionOrderRecord | null {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM execution_orders WHERE id = ?')
      .get(id) as unknown as ExecutionOrderSqlRow | undefined
    return row ? mapOrderRow(row) : null
  }

  public getOrderWithTradeDateById(id: string): ExecutionOrderInternalRecord | null {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM execution_orders WHERE id = ?')
      .get(id) as unknown as ExecutionOrderSqlRow | undefined
    return row ? { ...mapOrderRow(row), tradeDate: row.trade_date } : null
  }

  public getOrderByIdempotencyKey(idempotencyKey: string): ExecutionOrderRecord | null {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM execution_orders WHERE idempotency_key = ?')
      .get(idempotencyKey) as unknown as ExecutionOrderSqlRow | undefined
    return row ? mapOrderRow(row) : null
  }

  public insertOrder(order: ExecutionOrderRecord, tradeDate: string): ExecutionOrderRecord {
    this.assertOpen()
    const normalized = normalizeSymbol(order.symbol)
    this.db
      .prepare(
        `INSERT INTO execution_orders (
           id, rule_id, idempotency_key, symbol, market, name, side,
           execution_mode, adapter, requested_qty_shares, filled_qty_shares,
           limit_price_scaled, fill_price_scaled, gross_amount_minor, fee_and_tax_minor,
           status, risk_decision_reason, bridge_response_summary, trade_date,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        order.id,
        order.ruleId,
        order.idempotencyKey,
        normalized,
        order.market,
        order.name,
        order.side,
        order.executionMode,
        order.adapter,
        order.requestedQtyShares,
        order.filledQtyShares,
        order.limitPriceScaled,
        order.fillPriceScaled,
        order.grossAmountMinor,
        order.feeAndTaxMinor,
        order.status,
        order.riskDecisionReason,
        order.bridgeResponseSummary,
        tradeDate,
        order.createdAt,
        order.updatedAt
      )
    return this.getOrderById(order.id)!
  }

  public updateOrder(order: ExecutionOrderRecord): ExecutionOrderRecord {
    this.assertOpen()
    this.db
      .prepare(
        `UPDATE execution_orders SET
           filled_qty_shares = ?,
           fill_price_scaled = ?,
           gross_amount_minor = ?,
           fee_and_tax_minor = ?,
           status = ?,
           risk_decision_reason = ?,
           bridge_response_summary = ?,
           updated_at = ?
         WHERE id = ?`
      )
      .run(
        order.filledQtyShares,
        order.fillPriceScaled,
        order.grossAmountMinor,
        order.feeAndTaxMinor,
        order.status,
        order.riskDecisionReason,
        order.bridgeResponseSummary,
        order.updatedAt,
        order.id
      )
    return this.getOrderById(order.id)!
  }

  public cancelOpenOrders(reason: string, updatedAt: string): ExecutionOrderRecord[] {
    this.assertOpen()
    return this.withTransaction(() => {
      const openRows = this.db
        .prepare("SELECT * FROM execution_orders WHERE status IN ('pending_confirm', 'queued')")
        .all() as unknown as ExecutionOrderSqlRow[]
      if (openRows.length === 0) return []

      this.db
        .prepare(
          `UPDATE execution_orders
           SET status = 'cancelled',
               risk_decision_reason = ?,
               updated_at = ?
           WHERE status IN ('pending_confirm', 'queued')`
        )
        .run(reason, updatedAt)

      return openRows.map((row) => ({
        ...mapOrderRow(row),
        status: 'cancelled' as const,
        riskDecisionReason: reason,
        updatedAt
      }))
    })
  }

  public getDailyOrderCount(tradeDate: string, executionMode?: ExecutionTargetMode): number {
    this.assertOpen()
    if (executionMode) {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM execution_orders
           WHERE trade_date = ?
             AND execution_mode = ?
             AND status IN ('pending_confirm', 'queued', 'filled', 'partial')`
        )
        .get(tradeDate, executionMode) as { cnt?: number } | undefined
      return row?.cnt ?? 0
    }
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM execution_orders
         WHERE trade_date = ?
           AND status IN ('pending_confirm', 'queued', 'filled', 'partial')`
      )
      .get(tradeDate) as { cnt?: number } | undefined
    return row?.cnt ?? 0
  }

  public getPendingConfirmCount(): number {
    this.assertOpen()
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM execution_orders WHERE status = 'pending_confirm'")
      .get() as { cnt?: number } | undefined
    return row?.cnt ?? 0
  }

  // -------------------------------------------------------------------------
  // Append-Only Audit Log
  // -------------------------------------------------------------------------

  public appendAuditLog(
    entry: Omit<ExecutionAuditLogRecord, 'id'> & { id?: string }
  ): ExecutionAuditLogRecord {
    this.assertOpen()
    const id = entry.id?.trim() || `audit-${crypto.randomUUID()}`
    const symbol = entry.symbol ? normalizeSymbol(entry.symbol) : null
    this.db
      .prepare(
        `INSERT INTO execution_audit_log (
           id, event_type, severity, symbol, order_id, rule_id, summary, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        entry.eventType,
        entry.severity,
        symbol,
        entry.orderId,
        entry.ruleId,
        entry.summary,
        entry.createdAt
      )
    return {
      id,
      eventType: entry.eventType,
      severity: entry.severity,
      symbol,
      orderId: entry.orderId,
      ruleId: entry.ruleId,
      summary: entry.summary,
      createdAt: entry.createdAt
    }
  }

  public listAuditLogs(limit = 200): ExecutionAuditLogRecord[] {
    this.assertOpen()
    const clamped = Math.max(1, Math.min(1000, Math.trunc(limit)))
    const rows = this.db
      .prepare('SELECT * FROM execution_audit_log ORDER BY rowid DESC LIMIT ?')
      .all(clamped) as unknown as ExecutionAuditLogSqlRow[]
    return rows.map(mapAuditRow)
  }

  public close(): void {
    if (this.db && this.db.isOpen) {
      this.db.close()
    }
  }
}
