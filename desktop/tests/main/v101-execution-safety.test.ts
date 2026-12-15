import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PaperTradingDb,
  resolvePaperTradingDbPath
} from '../../src/main/db/paperTradingDb'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import {
  AutoExecutionService,
  LIVE_BROKER_DISPATCH_DISABLED_REASON,
  LIVE_BROKER_DISPATCH_DISABLED_REASON_ZH
} from '../../src/main/services/execution/autoExecutionService'
import {
  simulatePaperFillPure,
  stripUrlQueryForAudit,
  validateLoopbackBridgeUrl
} from '../../src/shared/engine/autoExecution'
import { toScaledPrice } from '../../src/shared/engine/money'

const tempDirs: string[] = []
const openPaperDbs: PaperTradingDb[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackPaperDb(db: PaperTradingDb): PaperTradingDb {
  openPaperDbs.push(db)
  return db
}

afterEach(() => {
  while (openPaperDbs.length > 0) {
    try {
      openPaperDbs.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
})

describe('v1.0.1 P0-01 / P0-02 Scheme A: Live Broker Dispatch Gated to Read-Only Preview', () => {
  it('NEVER dispatches real HTTP POST orders in placeOrder or confirmOrder, exposes localized liveDispatchDisabledReason, and decouples paper resets from live readiness', async () => {
    const now = new Date('2026-12-14T02:00:00.000Z')
    const fetchSpy = vi.fn(async () => {
      throw new Error('LIVE_FETCH_MUST_NEVER_BE_CALLED')
    })

    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => now }))
    const service = new AutoExecutionService({
      db,
      profile: 'real',
      nowProvider: () => now,
      loopbackFetcher: fetchSpy as unknown as typeof fetch
    })

    // Verify canonical reason exported & surfaced in both locales
    expect(LIVE_BROKER_DISPATCH_DISABLED_REASON).toBe(
      'Live broker real-order dispatch is disabled in v1.0.1 (read-only preview mode until broker reconciliation & live risk snapshot land).'
    )
    expect(service.getState('en').riskStatus.liveDispatchDisabledReason).toBe(
      LIVE_BROKER_DISPATCH_DISABLED_REASON
    )
    expect(service.getState().riskStatus.liveDispatchDisabledReason).toBe(
      LIVE_BROKER_DISPATCH_DISABLED_REASON
    )
    expect(service.getState('zh-CN').riskStatus.liveDispatchDisabledReason).toBe(
      LIVE_BROKER_DISPATCH_DISABLED_REASON_ZH
    )

    // Enable live_bridge in real profile with requireHumanConfirmForLive=true
    service.updateConfig({
      liveBridgeEnabled: true,
      adapter: 'miniqmt_loopback',
      loopbackEndpointUrl: 'http://127.0.0.1:19850/v1/orders',
      requireHumanConfirmForLive: true
    })

    const pendingLive = await service.placeOrder({
      symbol: '600519',
      market: 'CN_A',
      name: 'Kweichow Moutai',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(150),
      executionMode: 'live_bridge'
    })
    expect(pendingLive.status).toBe('pending_confirm')
    expect(fetchSpy).not.toHaveBeenCalled()

    // Live preview row must NOT pollute paper dailyOrderCount (P0-02 separation)
    expect(service.getState().riskStatus.dailyOrderCount).toBe(0)
    expect(service.getState().riskStatus.pendingConfirmCount).toBe(1)

    // Resetting paper account MUST NOT cancel live preview rows or clear liveDispatchDisabledReason
    const afterReset = service.resetPaperAccount({ initialCashMinor: 50_000_000 }, 'en')
    expect(afterReset.riskStatus.liveDispatchDisabledReason).toBe(
      LIVE_BROKER_DISPATCH_DISABLED_REASON
    )
    expect(afterReset.pendingConfirmOrders.some((o) => o.id === pendingLive.id)).toBe(true)

    // Confirming live_bridge order MUST reject cleanly with Scheme A reason & audit log, NEVER fill/queue/POST
    const confirmedLive = await service.confirmOrder({
      orderId: pendingLive.id,
      approve: true,
      note: 'Attempting live confirm'
    })
    expect(confirmedLive.status).toBe('rejected')
    expect(confirmedLive.filledQtyShares).toBe(0)
    expect(confirmedLive.fillPriceScaled).toBeNull()
    expect(confirmedLive.riskDecisionReason).toBe(LIVE_BROKER_DISPATCH_DISABLED_REASON)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Even when requireHumanConfirmForLive=false, placeOrder MUST reject cleanly with ZERO HTTP POST
    service.updateConfig({ requireHumanConfirmForLive: false })
    const directLive = await service.placeOrder({
      symbol: '000858',
      market: 'CN_A',
      name: 'Wuliangye',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(120),
      executionMode: 'live_bridge'
    })
    expect(directLive.status).toBe('rejected')
    expect(directLive.filledQtyShares).toBe(0)
    expect(directLive.riskDecisionReason).toBe(LIVE_BROKER_DISPATCH_DISABLED_REASON)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Audit trail must capture live_preview_blocked events and zero bridge_dispatched events
    const state = service.getState()
    const previewBlocks = state.auditLogs.filter((l) => l.eventType === 'live_preview_blocked')
    expect(previewBlocks.length).toBeGreaterThanOrEqual(2)
    expect(state.auditLogs.some((l) => l.eventType === 'bridge_dispatched')).toBe(false)
  })
})

describe('v1.0.1 P0-03 Profile Isolation (real vs demo) & Storage Redlines', () => {
  it('enforces profile-scoped DB paths strictly under <userData>/trading/ and refuses gildstep.db, demo.db, data/, backups/, and non-trading dirs', async () => {
    const userDataDir = makeTempDir('gildstep-v101-profile-iso-')
    const paths = resolveStoragePaths(userDataDir)
    ensureStorageDirectories(paths)

    const realPath = resolvePaperTradingDbPath(userDataDir, 'real')
    const demoPath = resolvePaperTradingDbPath(userDataDir, 'demo')
    expect(realPath).toBe(path.join(paths.tradingDir!, 'paper-execution.db'))
    expect(demoPath).toBe(path.join(paths.tradingDir!, 'paper-execution-demo.db'))
    expect(realPath).not.toBe(demoPath)

    // Strict isolation redline rejections
    expect(() => new PaperTradingDb(paths.realDbPath)).toThrow(/Isolation redline violation/i)
    expect(() => new PaperTradingDb(paths.demoDbPath)).toThrow(/Isolation redline violation/i)
    expect(() => new PaperTradingDb(path.join(paths.dataDir, 'paper-execution.db'))).toThrow(
      /Isolation redline violation/i
    )
    expect(() => new PaperTradingDb(path.join(paths.backupsDir, 'paper-execution.db'))).toThrow(
      /Isolation redline violation/i
    )
    expect(() =>
      new PaperTradingDb(path.join(paths.backupsDir, 'trading', 'paper-execution.db'))
    ).toThrow(/Isolation redline violation/i)
    expect(() => new PaperTradingDb(path.join(userDataDir, 'rogue-paper.db'))).toThrow(
      /Isolation redline violation/i
    )
    expect(() => new PaperTradingDb(path.join(paths.tradingDir!, 'demo.db'))).toThrow(
      /Isolation redline violation/i
    )
    expect(() => new PaperTradingDb(path.join(paths.tradingDir!, 'gildstep.db'))).toThrow(
      /Isolation redline violation/i
    )

    // Passing default paper-execution.db with profile:'demo' automatically scopes to paper-execution-demo.db
    const realDb = trackPaperDb(new PaperTradingDb(realPath, { profile: 'real' }))
    const demoDb = trackPaperDb(new PaperTradingDb(realPath, { profile: 'demo' }))
    expect(realDb.getDbPath()).toBe(realPath)
    expect(demoDb.getDbPath()).toBe(demoPath)

    const realSvc = new AutoExecutionService({ db: realDb, profile: 'real' })
    const demoSvc = new AutoExecutionService({ db: demoDb, profile: 'demo' })

    // Trade in demo does not leak into real DB
    const demoFill = await demoSvc.placeOrder({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      quantityShares: 200,
      limitPriceScaled: toScaledPrice(10),
      executionMode: 'paper'
    })
    expect(demoFill.status).toBe('filled')
    expect(demoSvc.getState().paperPositions).toHaveLength(1)
    expect(realSvc.getState().paperPositions).toHaveLength(0)
  })

  it('hard-blocks liveBridgeEnabled, live_bridge rules, live_bridge placeOrder, and live_bridge confirmOrder in demo profile', async () => {
    const now = new Date('2026-12-14T02:00:00.000Z')
    const db = trackPaperDb(
      new PaperTradingDb(':memory:', { profile: 'demo', nowProvider: () => now })
    )
    const demoSvc = new AutoExecutionService({
      db,
      profile: 'demo',
      nowProvider: () => now
    })

    // 1. updateConfig rejects liveBridgeEnabled: true, while allowing paper parameter updates
    expect(() => demoSvc.updateConfig({ liveBridgeEnabled: true })).toThrow(/demo profile/i)
    expect(demoSvc.getState().config.liveBridgeEnabled).toBe(false)
    const paperUpdated = demoSvc.updateConfig({ paperSlippageBps: 5 })
    expect(paperUpdated.config.paperSlippageBps).toBe(5)
    expect(paperUpdated.config.liveBridgeEnabled).toBe(false)

    // 2. upsertRule rejects executionMode: 'live_bridge'
    expect(() =>
      demoSvc.upsertRule({
        symbol: '600519',
        market: 'CN_A',
        name: 'Kweichow Moutai',
        side: 'buy',
        ruleKind: 'manual_conditional',
        triggerPriceScaled: toScaledPrice(1500),
        quantityShares: 100,
        maxAmountMinor: 5_000_000,
        executionMode: 'live_bridge'
      })
    ).toThrow(/demo profile/i)

    // 3. placeOrder rejects executionMode: 'live_bridge'
    await expect(
      demoSvc.placeOrder({
        symbol: '600519',
        market: 'CN_A',
        name: 'Kweichow Moutai',
        side: 'buy',
        quantityShares: 100,
        limitPriceScaled: toScaledPrice(150),
        executionMode: 'live_bridge'
      })
    ).rejects.toThrow(/demo profile/i)

    // 4. confirmOrder rejects pre-existing live_bridge order in demo profile
    const injectedLiveOrder = db.insertOrder(
      {
        id: 'ord-rogue-live-in-demo',
        ruleId: null,
        idempotencyKey: 'rogue-live-demo',
        symbol: '600519',
        market: 'CN_A',
        name: 'Kweichow Moutai',
        side: 'buy',
        executionMode: 'live_bridge',
        adapter: 'miniqmt_loopback',
        requestedQtyShares: 100,
        filledQtyShares: 0,
        limitPriceScaled: toScaledPrice(150),
        fillPriceScaled: null,
        grossAmountMinor: 1_500_000,
        feeAndTaxMinor: 0,
        status: 'pending_confirm',
        riskDecisionReason: null,
        bridgeResponseSummary: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString()
      },
      '2026-12-14'
    )
    await expect(
      demoSvc.confirmOrder({ orderId: injectedLiveOrder.id, approve: true })
    ).rejects.toThrow(/demo profile/i)

    // Audit trail persisted demo profile blocks
    const demoBlocks = demoSvc
      .getState()
      .auditLogs.filter((l) => l.summary.includes('DEMO_PROFILE_LIVE_BLOCKED'))
    expect(demoBlocks.length).toBeGreaterThanOrEqual(4)
  })
})

describe('v1.0.1 P1-01 Authoritative Trade Date & Stale/Offline Quote Defense', () => {
  it('blocks caller-supplied historical tradeDate backdating from bypassing A-share T+1', async () => {
    const now = new Date('2026-12-14T02:00:00.000Z') // 2026-12-14 Asia/Shanghai
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => now }))
    const service = new AutoExecutionService({ db, nowProvider: () => now })

    const rule = service.upsertRule({
      symbol: '300750',
      market: 'CN_A',
      name: 'CATL',
      side: 'buy',
      ruleKind: 'pullback_buy',
      triggerPriceScaled: toScaledPrice(200),
      limitPriceScaled: toScaledPrice(200),
      quantityShares: 100,
      maxAmountMinor: 5_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })

    // Attacker tries to backdate simulated buy to 2026-12-10 to unlock same-day T+1 sell
    const evalRes = await service.evaluateRules({
      tradeDate: '2026-12-10',
      quotesBySymbol: {
        '300750': { priceScaled: toScaledPrice(198), quoteDate: '2026-12-14', isOffline: false }
      }
    })

    expect(evalRes.triggeredCount).toBe(1)
    expect(evalRes.ordersCreated).toHaveLength(1)
    // Authoritative tradeDate MUST be 2026-12-14, NOT backdated 2026-12-10!
    expect(evalRes.ordersCreated[0].idempotencyKey).toBe(`rule:${rule.id}:2026-12-14`)
    expect(evalRes.state.paperPositions[0].lastBuyDate).toBe('2026-12-14')
    expect(evalRes.state.paperPositions[0].sellableShares).toBe(0)

    // Attempting to sell same-day MUST still be blocked by A-share T+1
    const sameDaySell = await service.placeOrder({
      symbol: '300750',
      market: 'CN_A',
      name: 'CATL',
      side: 'sell',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(205),
      executionMode: 'paper'
    })
    expect(sameDaySell.status).toBe('rejected')
    expect(sameDaySell.riskDecisionReason).toMatch(/T\+1/i)
  })

  it('rejects/skips triggering rules on offline quotes (isOffline=true) and stale quotes (quoteDate < currentTradeDate)', async () => {
    const now = new Date('2026-12-14T02:00:00.000Z')
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => now }))
    const service = new AutoExecutionService({ db, nowProvider: () => now })

    service.upsertRule({
      symbol: '002594',
      market: 'CN_A',
      name: 'BYD',
      side: 'buy',
      ruleKind: 'limit_up_breakout',
      triggerPriceScaled: toScaledPrice(250),
      limitPriceScaled: toScaledPrice(255),
      quantityShares: 100,
      maxAmountMinor: 5_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })

    // 1. Offline quote MUST NOT trigger rule
    const offlineRes = await service.evaluateRules({
      quotesBySymbol: {
        '002594': {
          priceScaled: toScaledPrice(260),
          isLimitUp: true,
          isOffline: true,
          quoteDate: '2026-12-14'
        }
      }
    })
    expect(offlineRes.triggeredCount).toBe(0)
    expect(offlineRes.blockedCount).toBe(1)
    expect(offlineRes.ordersCreated).toHaveLength(0)
    expect(offlineRes.state.rules[0].status).toBe('active')

    // 2. Stale quote from previous trading day MUST NOT trigger rule
    const staleRes = await service.evaluateRules({
      quotesBySymbol: {
        '002594': {
          priceScaled: toScaledPrice(260),
          isLimitUp: true,
          isOffline: false,
          quoteDate: '2026-12-13'
        }
      }
    })
    expect(staleRes.triggeredCount).toBe(0)
    expect(staleRes.blockedCount).toBe(1)
    expect(staleRes.ordersCreated).toHaveLength(0)
    expect(staleRes.state.rules[0].status).toBe('active')

    // 3. Fresh online quote on authoritative tradeDate triggers cleanly
    const freshRes = await service.evaluateRules({
      quotesBySymbol: {
        '002594': {
          priceScaled: toScaledPrice(252),
          isLimitUp: true,
          isOffline: false,
          quoteDate: '2026-12-14'
        }
      }
    })
    expect(freshRes.triggeredCount).toBe(1)
    expect(freshRes.ordersCreated).toHaveLength(1)
    expect(freshRes.ordersCreated[0].status).toBe('filled')
  })
})

describe('v1.0.1 P1-03 Cross-Day Pending Orders & Daily Cap Enforcement', () => {
  it('expires cross-day pending_confirm orders on confirmOrder instead of bypassing today dailyOrderCount cap, while correctly counting same-day pending orders', async () => {
    let currentNow = new Date('2026-12-14T02:00:00.000Z') // Day 1
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => currentNow }))
    const service = new AutoExecutionService({ db, nowProvider: () => currentNow })
    service.updateConfig({
      maxDailyOrderCount: 2,
      paperSlippageBps: 0,
      paperCommissionBps: 0,
      paperStampDutySellBps: 0
    })

    // Day 1: create 1 pending_confirm paper order via rule
    service.upsertRule({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(15),
      limitPriceScaled: toScaledPrice(10),
      quantityShares: 100,
      maxAmountMinor: 500_000,
      executionMode: 'paper',
      requireHumanConfirm: true
    })
    const day1Eval = await service.evaluateRules({
      quotesBySymbol: { '000001': { priceScaled: toScaledPrice(10) } }
    })
    const day1Pending = day1Eval.ordersCreated[0]
    expect(day1Pending.status).toBe('pending_confirm')

    // Advance to Day 2 and fill 1 order today with maxDailyOrderCount = 1 (at cap!)
    currentNow = new Date('2026-12-15T02:00:00.000Z')
    service.updateConfig({ maxDailyOrderCount: 1 })
    const day2Filled = await service.placeOrder({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(30),
      executionMode: 'paper'
    })
    expect(day2Filled.status).toBe('filled')

    // Confirming Day 1's stale pending order on Day 2 MUST expire/cancel it (NEVER bypass cap via dailyOrderCount - 1)
    const expired = await service.confirmOrder({
      orderId: day1Pending.id,
      approve: true
    })
    expect(expired.status).toBe('cancelled')
    expect(expired.riskDecisionReason).toBe('Expired across trading days — re-submit order')
    expect(
      service
        .getState()
        .auditLogs.some(
          (l) =>
            l.eventType === 'order_cancelled' &&
            l.orderId === day1Pending.id &&
            l.summary.includes('Expired across trading days')
        )
    ).toBe(true)

    // Same-day pending_confirm confirmation: raise cap to 2, queue 1 same-day pending order (total today = 2),
    // confirming it subtracts 1 (since it belongs to today!) -> effectiveDailyCount = 1 < 2 -> fills!
    service.updateConfig({ maxDailyOrderCount: 2 })
    service.upsertRule({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(35),
      limitPriceScaled: toScaledPrice(30),
      quantityShares: 100,
      maxAmountMinor: 500_000,
      executionMode: 'paper',
      requireHumanConfirm: true
    })
    const day2Eval = await service.evaluateRules({
      quotesBySymbol: { '600036': { priceScaled: toScaledPrice(30) } }
    })
    const day2Pending = day2Eval.ordersCreated[0]
    expect(day2Pending.status).toBe('pending_confirm')

    const day2Confirmed = await service.confirmOrder({
      orderId: day2Pending.id,
      approve: true
    })
    expect(day2Confirmed.status).toBe('filled')
  })
})

describe('v1.0.1 P1-04 Take-Profit vs Stop-Loss Decoupling, Schema Migration & Limit-Order Price Boundary', () => {
  it('migrates legacy auto_order_rules without stop_loss_price_scaled and NEVER generates a ¥9.00 limit sell when triggered at ¥12.50 take-profit', async () => {
    const userDataDir = makeTempDir('gildstep-v101-migrate-')
    const tradingDir = path.join(userDataDir, 'trading')
    fs.mkdirSync(tradingDir, { recursive: true })
    const dbPath = path.join(tradingDir, 'paper-execution.db')

    // Create a legacy v0.13 DB missing stop_loss_price_scaled column
    const raw = new DatabaseSync(dbPath)
    raw.exec(`
      CREATE TABLE auto_order_rules (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        market TEXT NOT NULL,
        name TEXT NOT NULL,
        side TEXT NOT NULL,
        rule_kind TEXT NOT NULL,
        trigger_price_scaled INTEGER,
        trigger_pct_bps INTEGER,
        limit_price_scaled INTEGER,
        quantity_shares INTEGER NOT NULL,
        max_amount_minor INTEGER NOT NULL,
        execution_mode TEXT NOT NULL,
        require_human_confirm INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        note TEXT,
        last_evaluated_at TEXT,
        triggered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO auto_order_rules (
        id, symbol, market, name, side, rule_kind,
        trigger_price_scaled, trigger_pct_bps, limit_price_scaled,
        quantity_shares, max_amount_minor, execution_mode,
        require_human_confirm, status, note,
        last_evaluated_at, triggered_at, created_at, updated_at
      ) VALUES (
        'legacy-spl-1', '000001', 'CN_A', 'Ping An Bank', 'sell', 'stop_profit_loss',
        12000000, NULL, 9000000,
        500, 5000000, 'paper',
        0, 'active', 'legacy overloaded stop-loss in limitPriceScaled',
        NULL, NULL, '2026-12-13T02:00:00.000Z', '2026-12-13T02:00:00.000Z'
      );
      CREATE TABLE execution_audit_log (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL CHECK (event_type IN (
          'config_updated', 'kill_switch_toggled', 'rule_created', 'rule_deleted',
          'rule_triggered', 'risk_blocked', 'order_pending_confirm', 'order_confirmed',
          'order_rejected', 'paper_filled', 'bridge_dispatched', 'bridge_failed',
          'order_cancelled', 'paper_reset'
        )),
        severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'danger')),
        symbol TEXT,
        order_id TEXT,
        rule_id TEXT,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO execution_audit_log (
        id, event_type, severity, symbol, order_id, rule_id, summary, created_at
      ) VALUES (
        'legacy-audit-1', 'config_updated', 'info', NULL, NULL, NULL,
        'Legacy v0.13 audit row preserved', '2026-12-13T02:00:00.000Z'
      );
      CREATE TRIGGER trg_execution_audit_log_no_update
      BEFORE UPDATE ON execution_audit_log
      BEGIN
        SELECT RAISE(ABORT, 'execution_audit_log is append-only and cannot be updated');
      END;
      CREATE TRIGGER trg_execution_audit_log_no_delete
      BEFORE DELETE ON execution_audit_log
      BEGIN
        SELECT RAISE(ABORT, 'execution_audit_log is append-only and cannot be deleted');
      END;
    `)
    raw.close()

    // Open migrated PaperTradingDb on Day 1 to establish holding, then Day 2 to trigger take-profit
    let currentNow = new Date('2026-12-14T02:00:00.000Z')
    const db = trackPaperDb(new PaperTradingDb(dbPath, { nowProvider: () => currentNow }))
    const service = new AutoExecutionService({ db, nowProvider: () => currentNow })
    // Verify legacy audit row survived migration AND live_preview_blocked eventType works!
    expect(service.getState().auditLogs.some((l) => l.id === 'legacy-audit-1')).toBe(true)
    service.updateConfig({
      liveBridgeEnabled: true,
      requireHumanConfirmForLive: false,
      paperSlippageBps: 10,
      paperCommissionBps: 0,
      paperStampDutySellBps: 0
    })
    const migratedLivePreview = await service.placeOrder({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      executionMode: 'live_bridge'
    })
    expect(migratedLivePreview.status).toBe('rejected')
    expect(
      service.getState().auditLogs.some((l) => l.eventType === 'live_preview_blocked')
    ).toBe(true)

    // Buy 1000 shares on Day 1
    await service.placeOrder({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      quantityShares: 1000,
      limitPriceScaled: toScaledPrice(10),
      executionMode: 'paper'
    })

    // Advance to Day 2 (T+1 settled) and trigger legacy rule at ¥12.50 take-profit
    currentNow = new Date('2026-12-15T02:00:00.000Z')
    const legacyEval = await service.evaluateRules({
      quotesBySymbol: { '000001': { priceScaled: toScaledPrice(12.5) } }
    })
    expect(legacyEval.triggeredCount).toBe(1)
    expect(legacyEval.ordersCreated).toHaveLength(1)
    // MUST use ¥12.50 market price — NEVER the legacy ¥9.00 stop-loss threshold!
    expect(legacyEval.ordersCreated[0].limitPriceScaled).toBe(toScaledPrice(12.5))
    expect(legacyEval.ordersCreated[0].fillPriceScaled).toBe(toScaledPrice(12.5))

    // Now test explicit decoupled rule with stopLossPriceScaled=¥9.00, triggerPriceScaled=¥12.00, limitPriceScaled=¥12.20
    expect(() =>
      service.upsertRule({
        symbol: '000001',
        market: 'CN_A',
        name: 'Ping An Bank',
        side: 'sell',
        ruleKind: 'stop_profit_loss',
        triggerPriceScaled: toScaledPrice(12),
        stopLossPriceScaled: toScaledPrice(12.5), // invalid: stopLoss >= takeProfit
        quantityShares: 100,
        maxAmountMinor: 5_000_000,
        executionMode: 'paper'
      })
    ).toThrow(/stopLossPriceScaled/i)

    const decoupledTpRule = service.upsertRule({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'sell',
      ruleKind: 'stop_profit_loss',
      triggerPriceScaled: toScaledPrice(12),
      stopLossPriceScaled: toScaledPrice(9),
      limitPriceScaled: toScaledPrice(12.2),
      quantityShares: 200,
      maxAmountMinor: 5_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })
    expect(decoupledTpRule.stopLossPriceScaled).toBe(toScaledPrice(9))

    // Quote at ¥11.50 MUST NOT falsely trigger stop-loss (explicit stopLoss is ¥9.00, NOT limit ¥12.20)
    const midEval = await service.evaluateRules({
      quotesBySymbol: { '000001': { priceScaled: toScaledPrice(11.5) } }
    })
    expect(midEval.triggeredCount).toBe(0)

    // Quote at ¥12.50 triggers take-profit using explicit order limit ¥12.20 (fill >= ¥12.20!)
    const tpEval = await service.evaluateRules({
      quotesBySymbol: { '000001': { priceScaled: toScaledPrice(12.5) } }
    })
    expect(tpEval.triggeredCount).toBe(1)
    expect(tpEval.ordersCreated[0].limitPriceScaled).toBe(toScaledPrice(12.2))
    expect(tpEval.ordersCreated[0].fillPriceScaled!).toBeGreaterThanOrEqual(toScaledPrice(12.2))

    // Quote at ¥8.80 triggers stop-loss using market price ¥8.80 (NOT take-profit limit ¥12.20)
    service.upsertRule({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'sell',
      ruleKind: 'stop_profit_loss',
      triggerPriceScaled: toScaledPrice(12),
      stopLossPriceScaled: toScaledPrice(9),
      limitPriceScaled: toScaledPrice(12.2),
      quantityShares: 200,
      maxAmountMinor: 5_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })
    const slEval = await service.evaluateRules({
      quotesBySymbol: { '000001': { priceScaled: toScaledPrice(8.8) } }
    })
    expect(slEval.triggeredCount).toBe(1)
    expect(slEval.ordersCreated[0].limitPriceScaled).toBe(toScaledPrice(8.8))
    expect(slEval.ordersCreated[0].fillPriceScaled).toBe(toScaledPrice(8.8))

    // Append-only triggers MUST remain enforced on execution_audit_log after migration
    db.close()
    const verifyRaw = new DatabaseSync(dbPath)
    try {
      expect(() =>
        verifyRaw.exec("UPDATE execution_audit_log SET summary = 'tampered'")
      ).toThrow(/append-only/i)
      expect(() => verifyRaw.exec('DELETE FROM execution_audit_log')).toThrow(/append-only/i)
    } finally {
      verifyRaw.close()
    }
  })

  it('strictly enforces BUY upper bound and SELL lower bound in simulatePaperFillPure', () => {
    // BUY: fillPriceScaled MUST NEVER exceed limitPriceScaled
    const buyClamped = simulatePaperFillPure({
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 50,
      market: 'CN_A'
    })
    expect(buyClamped.fillPriceScaled).toBe(toScaledPrice(10))

    // BUY with market price inside limit: slippage applies up to limit boundary
    const buyInsideLimit = simulatePaperFillPure({
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      marketPriceScaled: toScaledPrice(9.9),
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 50, // 9.90 * 1.005 = 9.9495 <= 10.00
      market: 'CN_A'
    })
    expect(buyInsideLimit.fillPriceScaled).toBe(9_949_500)
    expect(buyInsideLimit.fillPriceScaled).toBeLessThanOrEqual(toScaledPrice(10))

    // BUY with market price close to limit: slipped 9.98 * 1.005 = 10.0299 clamped to 10.00
    const buyMarketClamped = simulatePaperFillPure({
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      marketPriceScaled: toScaledPrice(9.98),
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 50,
      market: 'CN_A'
    })
    expect(buyMarketClamped.fillPriceScaled).toBe(toScaledPrice(10))

    // SELL: fillPriceScaled MUST NEVER fall below limitPriceScaled
    const sellClamped = simulatePaperFillPure({
      side: 'sell',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 50,
      market: 'CN_A'
    })
    expect(sellClamped.fillPriceScaled).toBe(toScaledPrice(10))

    // SELL with market price above limit: slippage applies down to limit boundary
    const sellInsideLimit = simulatePaperFillPure({
      side: 'sell',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      marketPriceScaled: toScaledPrice(10.1),
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 50, // 10.10 * 0.995 = 10.0495 >= 10.00
      market: 'CN_A'
    })
    expect(sellInsideLimit.fillPriceScaled).toBe(10_049_500)
    expect(sellInsideLimit.fillPriceScaled).toBeGreaterThanOrEqual(toScaledPrice(10))

    // SELL with market price close to limit: slipped 10.02 * 0.995 = 9.9699 clamped to 10.00
    const sellMarketClamped = simulatePaperFillPure({
      side: 'sell',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      marketPriceScaled: toScaledPrice(10.02),
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 50,
      market: 'CN_A'
    })
    expect(sellMarketClamped.fillPriceScaled).toBe(toScaledPrice(10))
  })
})

describe('v1.0.1 P1-05 URL Query Credential Guard & P1-06 Pending Confirm Preservation Beyond 200 Orders', () => {
  it('rejects loopback URLs with credential query parameters and strips query strings from audit logs', () => {
    const credentialUrls = [
      'http://127.0.0.1:19850/v1/orders?token=supersecret',
      'http://127.0.0.1:19850/v1/orders?TOKEN=upper',
      'http://127.0.0.1:19850/v1/orders?key=my-key',
      'http://127.0.0.1:19850/v1/orders?api_key=abc123',
      'http://127.0.0.1:19850/v1/orders?secret=topsecret',
      'http://127.0.0.1:19850/v1/orders?password=hunter2',
      'http://127.0.0.1:19850/v1/orders?auth=bearer123',
      'http://localhost:19850/v1/orders?dry=0&access_token=leaked',
      'http://127.0.0.1:19850/v1/orders?%74oken=encoded'
    ]
    for (const url of credentialUrls) {
      const check = validateLoopbackBridgeUrl(url)
      expect(check.ok, `Expected credential query URL rejected: ${url}`).toBe(false)
    }

    expect(stripUrlQueryForAudit('http://127.0.0.1:19850/v1/orders?dry=0&v=1')).toBe(
      'http://127.0.0.1:19850/v1/orders'
    )

    const db = trackPaperDb(new PaperTradingDb(':memory:'))
    const service = new AutoExecutionService({ db })
    for (const bad of credentialUrls) {
      expect(() => service.updateConfig({ loopbackEndpointUrl: bad })).toThrow(/credential/i)
    }

    // Benign query string is permitted, and audit log strips the query portion cleanly
    const updated = service.updateConfig({
      loopbackEndpointUrl: 'http://127.0.0.1:19850/v1/orders?dry=0'
    })
    expect(updated.auditLogs[0].summary).toContain('http://127.0.0.1:19850/v1/orders')
    expect(updated.auditLogs[0].summary).not.toContain('dry=0')
  })

  it('preserves ALL pending_confirm orders in pendingConfirmOrders even when >200 newer orders push them past the listOrders cap', async () => {
    const baseMs = Date.parse('2026-12-14T02:00:00.000Z')
    let tick = 0
    const db = trackPaperDb(
      new PaperTradingDb(':memory:', {
        nowProvider: () => new Date(baseMs + tick * 1000)
      })
    )
    const service = new AutoExecutionService({
      db,
      nowProvider: () => new Date(baseMs + tick * 1000)
    })

    // Create 2 early pending_confirm orders
    const earlyPendingIds: string[] = []
    for (let i = 0; i < 2; i += 1) {
      tick += 1
      const iso = new Date(baseMs + tick * 1000).toISOString()
      const rec = db.insertOrder(
        {
          id: `ord-early-pending-${i + 1}`,
          ruleId: null,
          idempotencyKey: `early-pending-${i + 1}`,
          symbol: '600519',
          market: 'CN_A',
          name: 'Kweichow Moutai',
          side: 'buy',
          executionMode: 'paper',
          adapter: 'paper_sim',
          requestedQtyShares: 100,
          filledQtyShares: 0,
          limitPriceScaled: toScaledPrice(150),
          fillPriceScaled: null,
          grossAmountMinor: 1_500_000,
          feeAndTaxMinor: 500,
          status: 'pending_confirm',
          riskDecisionReason: null,
          bridgeResponseSummary: null,
          createdAt: iso,
          updatedAt: iso
        },
        '2026-12-14'
      )
      earlyPendingIds.push(rec.id)
    }

    // Insert 220 newer filled orders so the 2 early pending_confirm orders fall out of listOrders(200)
    for (let i = 0; i < 220; i += 1) {
      tick += 1
      const iso = new Date(baseMs + tick * 1000).toISOString()
      db.insertOrder(
        {
          id: `ord-newer-filled-${i + 1}`,
          ruleId: null,
          idempotencyKey: `newer-filled-${i + 1}`,
          symbol: '000001',
          market: 'CN_A',
          name: 'Ping An Bank',
          side: 'buy',
          executionMode: 'paper',
          adapter: 'paper_sim',
          requestedQtyShares: 100,
          filledQtyShares: 100,
          limitPriceScaled: toScaledPrice(10),
          fillPriceScaled: toScaledPrice(10),
          grossAmountMinor: 100_000,
          feeAndTaxMinor: 500,
          status: 'filled',
          riskDecisionReason: null,
          bridgeResponseSummary: null,
          createdAt: iso,
          updatedAt: iso
        },
        '2026-12-14'
      )
    }

    const state = service.getState()
    expect(state.orders).toHaveLength(200)
    // Early pending orders fell outside the 200-row orders cap
    expect(state.orders.filter((o) => o.status === 'pending_confirm')).toHaveLength(0)

    // Dedicated listPendingConfirmOrders() & state.pendingConfirmOrders MUST preserve both!
    expect(db.listPendingConfirmOrders().map((o) => o.id).sort()).toEqual(earlyPendingIds.sort())
    expect(state.pendingConfirmOrders.map((o) => o.id).sort()).toEqual(earlyPendingIds.sort())
    expect(state.riskStatus.pendingConfirmCount).toBe(2)
  })
})
