import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { PaperTradingDb } from '../../src/main/db/paperTradingDb'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { AutoExecutionService } from '../../src/main/services/execution/autoExecutionService'
import {
  CN_A_MIN_COMMISSION_MINOR,
  DEFAULT_EXECUTION_CONFIG,
  DEFAULT_PAPER_INITIAL_CASH_MINOR,
  LIVE_BROKER_DISPATCH_DISABLED_REASON,
  checkExecutionRiskGuardrailsPure,
  evaluateRuleTriggerPure,
  simulatePaperFillPure,
  validateLoopbackBridgeUrl
} from '../../src/shared/engine/autoExecution'
import { toScaledPrice } from '../../src/shared/engine/money'
import type { AutoOrderRuleRecord } from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openPaperDbs: PaperTradingDb[] = []
const openEngines: SqliteEngine[] = []
const openServers: http.Server[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackPaperDb(db: PaperTradingDb): PaperTradingDb {
  openPaperDbs.push(db)
  return db
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function makeRuleFixture(overrides: Partial<AutoOrderRuleRecord> = {}): AutoOrderRuleRecord {
  return {
    id: 'rule-fixture-1',
    symbol: '600519',
    market: 'CN_A',
    name: 'Kweichow Moutai',
    side: 'buy',
    ruleKind: 'limit_up_breakout',
    triggerPriceScaled: toScaledPrice(1500),
    triggerPctBps: 950,
    limitPriceScaled: toScaledPrice(1510),
    quantityShares: 100,
    maxAmountMinor: 5_000_000,
    executionMode: 'paper',
    requireHumanConfirm: false,
    status: 'active',
    note: null,
    lastEvaluatedAt: null,
    triggeredAt: null,
    createdAt: '2026-12-13T01:30:00.000Z',
    updatedAt: '2026-12-13T01:30:00.000Z',
    ...overrides
  }
}

async function startLoopbackTestServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<{ server: http.Server; port: number; url: string }> {
  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      handler(req, raw, res)
    })
  })
  openServers.push(server)

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral 127.0.0.1 test server')
  }
  return {
    server,
    port: addr.port,
    url: `http://127.0.0.1:${addr.port}/v1/orders`
  }
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (openPaperDbs.length > 0) {
    try {
      openPaperDbs.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (openEngines.length > 0) {
    try {
      openEngines.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
})

describe('v0.13.0 Storage Isolation & Append-Only Audit Log Invariants', () => {
  it('stores PaperTradingDb strictly under <userData>/trading/paper-execution.db with WAL/FULL/FK and ZERO writes to gildstep.db or backups', async () => {
    const userDataDir = makeTempDir('gildstep-v13-isolation-')
    const paths = resolveStoragePaths(userDataDir)
    ensureStorageDirectories(paths)

    expect(paths.tradingDir).toBe(path.join(path.resolve(userDataDir), 'trading'))
    expect(paths.paperTradingDbPath).toBe(
      path.join(path.resolve(userDataDir), 'trading', 'paper-execution.db')
    )
    expect(paths.paperTradingDbPath!.startsWith(paths.dataDir)).toBe(false)
    expect(paths.paperTradingDbPath!.startsWith(paths.backupsDir)).toBe(false)

    // Initialize personal ledger DB & snapshot its exact checksum before any paper trading activity
    const ledgerEngine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(ledgerEngine, {
      profile: 'real',
      baseCurrency: 'CNY',
      nowIso: '2026-12-13T01:30:00.000Z'
    })
    ledgerEngine.close()
    const ledgerHashBefore = sha256File(paths.realDbPath)

    // Refuse direct opening of personal ledger database files
    expect(() => new PaperTradingDb(paths.realDbPath)).toThrow(/Isolation redline violation/i)
    expect(() => new PaperTradingDb(paths.demoDbPath)).toThrow(/Isolation redline violation/i)

    const paperDb = trackPaperDb(
      new PaperTradingDb(paths.paperTradingDbPath!, {
        nowProvider: () => new Date('2026-12-13T02:00:00.000Z')
      })
    )
    const service = new AutoExecutionService({
      db: paperDb,
      nowProvider: () => new Date('2026-12-13T02:00:00.000Z')
    })

    // Perform paper trade & config update
    const buyOrder = await service.placeOrder({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      quantityShares: 1000,
      limitPriceScaled: toScaledPrice(10),
      executionMode: 'paper'
    })
    expect(buyOrder.status).toBe('filled')
    expect(fs.existsSync(paths.paperTradingDbPath!)).toBe(true)

    // Verify SQLite pragmas and append-only immutability on execution_audit_log
    paperDb.close()
    const rawCheckDb = new DatabaseSync(paths.paperTradingDbPath!)
    try {
      const journalMode = rawCheckDb.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
      expect(journalMode.journal_mode.toLowerCase()).toBe('wal')

      const auditCount = rawCheckDb
        .prepare('SELECT COUNT(*) AS cnt FROM execution_audit_log')
        .get() as { cnt: number }
      expect(auditCount.cnt).toBeGreaterThan(0)

      expect(() =>
        rawCheckDb.exec("UPDATE execution_audit_log SET summary = 'tampered'")
      ).toThrow(/append-only/i)
      expect(() => rawCheckDb.exec('DELETE FROM execution_audit_log')).toThrow(/append-only/i)

      // Confirm zero credential/password columns in execution_config schema
      const configCols = rawCheckDb.prepare('PRAGMA table_info(execution_config)').all() as Array<{
        name: string
      }>
      const colNames = configCols.map((c) => c.name.toLowerCase())
      expect(colNames.some((n) => /password|secret|token|cookie|credential/.test(n))).toBe(false)
    } finally {
      rawCheckDb.close()
    }

    // Personal ledger DB must be bit-for-bit untouched and backups dir must stay empty
    expect(sha256File(paths.realDbPath)).toBe(ledgerHashBefore)
    expect(fs.readdirSync(paths.autoBackupsDir)).toHaveLength(0)
  })
})

describe('v0.13.0 Loopback-ONLY URL Firewall & Pure Engine Rules', () => {
  it('permits strictly http://127.0.0.1:<port>, http://localhost:<port>, and http://[::1]:<port> while blocking all external, LAN, metadata, credentialed, and malformed URLs', () => {
    const allowed = [
      ['http://127.0.0.1:19850/v1/orders', 'http://127.0.0.1:19850/v1/orders'],
      ['http://localhost:8080/api/order', 'http://localhost:8080/api/order'],
      ['http://LOCALHOST:9000/orders?dry=0', 'http://localhost:9000/orders?dry=0'],
      ['http://[::1]:19850/v1/orders', 'http://[::1]:19850/v1/orders'],
      ['http://127.0.0.1:80/v1/orders', 'http://127.0.0.1:80/v1/orders'],
      ['http://127.0.0.1:65535', 'http://127.0.0.1:65535/']
    ] as const

    for (const [input, expected] of allowed) {
      const res = validateLoopbackBridgeUrl(input)
      expect(res, `Expected allowed URL: ${input}`).toEqual({ ok: true, normalizedUrl: expected })
      // Normalized URL must pass idempotently
      expect(validateLoopbackBridgeUrl(expected)).toEqual({ ok: true, normalizedUrl: expected })
    }

    const blocked = [
      '',
      '   ',
      'not-a-url',
      'https://api.broker.example.com/v1/orders',
      'https://127.0.0.1:19850/v1/orders',
      'http://example.com:19850/v1/orders',
      'http://localhost.evil.com:19850/v1/orders',
      'http://192.168.1.100:19850/v1/orders',
      'http://10.0.0.5:19850/v1/orders',
      'http://172.16.0.10:19850/v1/orders',
      'http://169.254.169.254:80/latest/meta-data/',
      'http://0.0.0.0:19850/v1/orders',
      'http://127.0.0.2:19850/v1/orders',
      'http://2130706433:19850/v1/orders',
      'http://0x7f000001:19850/v1/orders',
      'http://user:pass@127.0.0.1:19850/v1/orders',
      'http://user@localhost:19850/v1/orders',
      'http://@127.0.0.1:19850/v1/orders',
      'http://127.0.0.1/v1/orders',
      'http://127.0.0.1:0/v1/orders',
      'http://127.0.0.1:65536/v1/orders',
      'http://127.0.0.1:080/v1/orders',
      'http://127.0.0.1\\@evil.com:80/v1',
      'http://127.0.0.1:19850/v1/orders#frag',
      'ws://127.0.0.1:19850/v1/orders',
      'file:///etc/passwd'
    ]

    for (const bad of blocked) {
      const res = validateLoopbackBridgeUrl(bad)
      expect(res.ok, `Expected blocked URL: ${bad}`).toBe(false)
    }

    // Service updateConfig must reject non-loopback URLs without persisting
    const db = trackPaperDb(new PaperTradingDb(':memory:'))
    const service = new AutoExecutionService({ db })
    expect(() =>
      service.updateConfig({ loopbackEndpointUrl: 'http://192.168.1.10:8080/orders' })
    ).toThrow()
    expect(() =>
      service.updateConfig({ loopbackEndpointUrl: 'https://broker.example.com/v1/orders' })
    ).toThrow()
    expect(service.getState().config.loopbackEndpointUrl).toBe(
      DEFAULT_EXECUTION_CONFIG.loopbackEndpointUrl
    )
  })

  it('evaluates all 4 rule kinds deterministically and computes exact BigInt paper fills with slippage, 5 CNY CN_A min commission, and sell-only stamp duty', () => {
    // 1. limit_up_breakout
    const luRule = makeRuleFixture({
      ruleKind: 'limit_up_breakout',
      triggerPriceScaled: toScaledPrice(20),
      triggerPctBps: 950
    })
    expect(evaluateRuleTriggerPure(luRule, { priceScaled: toScaledPrice(19), isLimitUp: true }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(luRule, { priceScaled: toScaledPrice(19), changePctBps: 960 }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(luRule, { priceScaled: toScaledPrice(20.5), changePctBps: 500 }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(luRule, { priceScaled: toScaledPrice(19.5), changePctBps: 500 }).triggered).toBe(false)

    // 2. pullback_buy
    const pbRule = makeRuleFixture({
      ruleKind: 'pullback_buy',
      triggerPriceScaled: toScaledPrice(10),
      triggerPctBps: -300
    })
    expect(evaluateRuleTriggerPure(pbRule, { priceScaled: toScaledPrice(9.9) }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(pbRule, { priceScaled: toScaledPrice(10.5), changePctBps: -350 }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(pbRule, { priceScaled: toScaledPrice(10.5), changePctBps: -100 }).triggered).toBe(false)

    // 3. stop_profit_loss (sell & buy)
    const splSell = makeRuleFixture({
      side: 'sell',
      ruleKind: 'stop_profit_loss',
      triggerPriceScaled: toScaledPrice(12),
      limitPriceScaled: toScaledPrice(9)
    })
    expect(evaluateRuleTriggerPure(splSell, { priceScaled: toScaledPrice(12.1) }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(splSell, { priceScaled: toScaledPrice(8.9) }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(splSell, { priceScaled: toScaledPrice(10.5) }).triggered).toBe(false)

    const splBuy = makeRuleFixture({
      side: 'buy',
      ruleKind: 'stop_profit_loss',
      triggerPriceScaled: toScaledPrice(9.5)
    })
    expect(evaluateRuleTriggerPure(splBuy, { priceScaled: toScaledPrice(9.4) }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(splBuy, { priceScaled: toScaledPrice(9.8) }).triggered).toBe(false)

    // 4. manual_conditional (buy & sell)
    const mcBuy = makeRuleFixture({
      side: 'buy',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(15)
    })
    expect(evaluateRuleTriggerPure(mcBuy, { priceScaled: toScaledPrice(15) }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(mcBuy, { priceScaled: toScaledPrice(15.01) }).triggered).toBe(false)

    const mcSell = makeRuleFixture({
      side: 'sell',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(18)
    })
    expect(evaluateRuleTriggerPure(mcSell, { priceScaled: toScaledPrice(18) }).triggered).toBe(true)
    expect(evaluateRuleTriggerPure(mcSell, { priceScaled: toScaledPrice(17.99) }).triggered).toBe(false)

    // Paused rule never triggers
    expect(
      evaluateRuleTriggerPure(makeRuleFixture({ status: 'paused' }), {
        priceScaled: toScaledPrice(9999),
        isLimitUp: true
      }).triggered
    ).toBe(false)

    // Exact BigInt paper fill: small CN_A BUY enforces limit-price upper bound (<= 10.00), 5 CNY min commission, 0 stamp duty
    const smallBuy = simulatePaperFillPure({
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10), // +10bps slippage clamped strictly to BUY limit 10.00 CNY
      commissionBps: 3,
      stampDutySellBps: 5,
      slippageBps: 10,
      market: 'CN_A'
    })
    expect(smallBuy.fillPriceScaled).toBe(10_000_000)
    expect(smallBuy.grossAmountMinor).toBe(100_000) // 1,000.00 CNY
    expect(smallBuy.commissionMinor).toBe(CN_A_MIN_COMMISSION_MINOR) // 5.00 CNY floor
    expect(smallBuy.stampDutyMinor).toBe(0)
    expect(smallBuy.feeAndTaxMinor).toBe(500)
    expect(smallBuy.netCashDeltaMinor).toBe(-100_500)

    // Exact BigInt paper fill: large CN_A SELL enforces limit-price lower bound (>= 10.00), proportional commission + 5 bps stamp duty
    const largeSell = simulatePaperFillPure({
      side: 'sell',
      quantityShares: 5000,
      limitPriceScaled: toScaledPrice(10), // -10bps slippage clamped strictly to SELL limit 10.00 CNY -> 50,000.00 CNY = 5,000,000 minor
      commissionBps: 3, // 5,000,000 * 3 / 10000 = 1500
      stampDutySellBps: 5, // 5,000,000 * 5 / 10000 = 2500
      slippageBps: 10,
      market: 'CN_A'
    })
    expect(largeSell.fillPriceScaled).toBe(10_000_000)
    expect(largeSell.grossAmountMinor).toBe(5_000_000)
    expect(largeSell.commissionMinor).toBe(1500)
    expect(largeSell.stampDutyMinor).toBe(2500)
    expect(largeSell.feeAndTaxMinor).toBe(4000)
    expect(largeSell.netCashDeltaMinor).toBe(5_000_000 - 4000)

    // Strict guardrail priority order verification
    const killFirst = checkExecutionRiskGuardrailsPure({
      config: { ...DEFAULT_EXECUTION_CONFIG, emergencyKillSwitch: true, liveBridgeEnabled: false },
      executionMode: 'live_bridge',
      side: 'buy',
      market: 'CN_A',
      requestedQtyShares: 100,
      orderAmountMinor: 99_999_999,
      dailyOrderCount: 99,
      dailyPnlBps: -900
    })
    expect(killFirst.allowed).toBe(false)
    expect(killFirst.code).toBe('KILL_SWITCH_ACTIVE')

    const liveDisabledSecond = checkExecutionRiskGuardrailsPure({
      config: { ...DEFAULT_EXECUTION_CONFIG, emergencyKillSwitch: false, liveBridgeEnabled: false },
      executionMode: 'live_bridge',
      side: 'buy',
      market: 'CN_A',
      requestedQtyShares: 100,
      orderAmountMinor: 99_999_999,
      dailyOrderCount: 99,
      dailyPnlBps: -900
    })
    expect(liveDisabledSecond.allowed).toBe(false)
    expect(liveDisabledSecond.code).toBe('LIVE_BRIDGE_DISABLED')
  })
})

describe('v0.13.0 Paper Account Lifecycle, T+1 Enforcement & Idempotency', () => {
  it('enforces safe paper-only defaults (rejects live orders out of the box), A-share T+1 same-day sell block, next-day sell with stamp duty & exact realized PnL', async () => {
    let currentNow = new Date('2026-12-14T02:00:00.000Z') // 10:00 Asia/Shanghai
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => currentNow }))
    const service = new AutoExecutionService({ db, nowProvider: () => currentNow })

    const initState = service.getState('en')
    expect(initState.config.liveBridgeEnabled).toBe(false)
    expect(initState.config.requireHumanConfirmForLive).toBe(true)
    expect(initState.config.enforceCnTPlus1).toBe(true)
    expect(initState.config.emergencyKillSwitch).toBe(false)
    expect(initState.paperAccount.initialCashMinor).toBe(DEFAULT_PAPER_INITIAL_CASH_MINOR)
    expect(initState.paperAccount.cashMinor).toBe(DEFAULT_PAPER_INITIAL_CASH_MINOR)

    // 1. Default liveBridgeEnabled === false MUST reject live_bridge orders
    const blockedLive = await service.placeOrder({
      symbol: '600519',
      market: 'CN_A',
      name: 'Moutai',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(100),
      executionMode: 'live_bridge'
    })
    expect(blockedLive.status).toBe('rejected')
    expect(blockedLive.riskDecisionReason).toMatch(/disabled/i)

    // 2. Day 1 Paper BUY: 1000 shares @ limit 20.00 CNY (limit boundary clamps fill to 20.00 CNY, gross 20,000 CNY = 2,000,000 minor)
    //    commission 3 bps = 600 minor (> 500 floor), total outlay = 2,000,600 minor
    const buyOrder = await service.placeOrder({
      symbol: '300750',
      market: 'CN_A',
      name: 'CATL',
      side: 'buy',
      quantityShares: 1000,
      limitPriceScaled: toScaledPrice(20),
      executionMode: 'paper',
      idempotencyKey: 'paper-buy-catl-day1'
    })
    expect(buyOrder.status).toBe('filled')
    expect(buyOrder.fillPriceScaled).toBe(20_000_000)
    expect(buyOrder.grossAmountMinor).toBe(2_000_000)
    expect(buyOrder.feeAndTaxMinor).toBe(600)

    // 3. Idempotency duplicate protection: exact same order returned, cash NOT double-deducted
    const dupOrder = await service.placeOrder({
      symbol: '300750',
      market: 'CN_A',
      name: 'CATL',
      side: 'buy',
      quantityShares: 1000,
      limitPriceScaled: toScaledPrice(20),
      executionMode: 'paper',
      idempotencyKey: 'paper-buy-catl-day1'
    })
    expect(dupOrder.id).toBe(buyOrder.id)

    const afterBuyState = service.getState()
    expect(afterBuyState.paperAccount.cashMinor).toBe(DEFAULT_PAPER_INITIAL_CASH_MINOR - 2_000_600)
    expect(afterBuyState.paperPositions).toHaveLength(1)
    expect(afterBuyState.paperPositions[0].quantityShares).toBe(1000)
    expect(afterBuyState.paperPositions[0].sellableShares).toBe(0) // T+1 locked today!
    expect(afterBuyState.paperPositions[0].lastBuyDate).toBe('2026-12-14')

    // 4. Same-day CN_A SELL MUST be blocked by T+1
    const sameDaySell = await service.placeOrder({
      symbol: '300750',
      market: 'CN_A',
      name: 'CATL',
      side: 'sell',
      quantityShares: 500,
      limitPriceScaled: toScaledPrice(22),
      executionMode: 'paper'
    })
    expect(sameDaySell.status).toBe('rejected')
    expect(sameDaySell.riskDecisionReason).toMatch(/T\+1/i)

    // 5. Advance clock to Day 2 (2026-12-15) -> all 1000 shares become sellable!
    currentNow = new Date('2026-12-15T02:00:00.000Z')
    const day2BeforeSell = service.getState()
    expect(day2BeforeSell.paperPositions[0].sellableShares).toBe(1000)

    // Sell all 1000 shares @ limit 25.00 CNY (limit boundary clamps fill to 25.00 CNY -> gross 2,500,000 minor)
    // commission 3 bps = 750; stamp duty 5 bps = 1250; feeAndTax = 2000
    const day2Sell = await service.placeOrder({
      symbol: '300750',
      market: 'CN_A',
      name: 'CATL',
      side: 'sell',
      quantityShares: 1000,
      limitPriceScaled: toScaledPrice(25),
      executionMode: 'paper'
    })
    expect(day2Sell.status).toBe('filled')
    expect(day2Sell.fillPriceScaled).toBe(25_000_000)
    expect(day2Sell.grossAmountMinor).toBe(2_500_000)
    expect(day2Sell.feeAndTaxMinor).toBe(2000)

    const afterSellState = service.getState()
    expect(afterSellState.paperPositions).toHaveLength(0)
    const expectedRealizedPnl = 2_500_000 - 2000 - 2_000_600
    expect(afterSellState.paperAccount.realizedPnlMinor).toBe(expectedRealizedPnl)
    expect(afterSellState.paperAccount.cashMinor).toBe(
      DEFAULT_PAPER_INITIAL_CASH_MINOR + expectedRealizedPnl
    )
    expect(afterSellState.paperAccount.totalEquityMinor).toBe(
      afterSellState.paperAccount.cashMinor
    )

    // 6. Reset paper account clears equity cleanly while keeping append-only audit log
    const auditBeforeReset = afterSellState.auditLogs.length
    const resetState = service.resetPaperAccount({ initialCashMinor: 50_000_000 })
    expect(resetState.paperAccount.initialCashMinor).toBe(50_000_000)
    expect(resetState.paperAccount.cashMinor).toBe(50_000_000)
    expect(resetState.paperAccount.realizedPnlMinor).toBe(0)
    expect(resetState.auditLogs.length).toBeGreaterThan(auditBeforeReset)
    expect(resetState.auditLogs[0].eventType).toBe('paper_reset')
  })

  it('prevents conditional rules from double-firing on the same tradeDate via deterministic rule:<ruleId>:<tradeDate> idempotencyKey', async () => {
    const now = new Date('2026-12-14T02:30:00.000Z')
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => now }))
    const service = new AutoExecutionService({ db, nowProvider: () => now })

    const rule = service.upsertRule({
      symbol: '002594',
      market: 'CN_A',
      name: 'BYD',
      side: 'buy',
      ruleKind: 'limit_up_breakout',
      triggerPctBps: 950,
      limitPriceScaled: toScaledPrice(250),
      quantityShares: 100,
      maxAmountMinor: 5_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })

    const eval1 = await service.evaluateRules({
      tradeDate: '2026-12-14',
      quotesBySymbol: { '002594': { priceScaled: toScaledPrice(250), isLimitUp: true } }
    })
    expect(eval1.evaluatedCount).toBe(1)
    expect(eval1.triggeredCount).toBe(1)
    expect(eval1.ordersCreated).toHaveLength(1)
    expect(eval1.ordersCreated[0].status).toBe('filled')
    expect(eval1.ordersCreated[0].idempotencyKey).toBe(`rule:${rule.id}:2026-12-14`)

    // Even if rule is manually re-activated on the same day, deterministic idempotency key blocks double-fire!
    service.upsertRule({
      id: rule.id,
      symbol: rule.symbol,
      market: rule.market,
      name: rule.name,
      side: rule.side,
      ruleKind: rule.ruleKind,
      triggerPctBps: rule.triggerPctBps,
      limitPriceScaled: rule.limitPriceScaled,
      quantityShares: rule.quantityShares,
      maxAmountMinor: rule.maxAmountMinor,
      executionMode: rule.executionMode,
      requireHumanConfirm: false,
      status: 'active'
    })

    const eval2 = await service.evaluateRules({
      tradeDate: '2026-12-14',
      quotesBySymbol: { '002594': { priceScaled: toScaledPrice(250), isLimitUp: true } }
    })
    expect(eval2.triggeredCount).toBe(0)
    expect(eval2.ordersCreated).toHaveLength(0)
    expect(service.getState().paperPositions[0].quantityShares).toBe(100)
  })
})

describe('v0.13.0 Risk Circuit-Breakers & Emergency Kill-Switch', () => {
  it('enforces single-order cap, daily order cap, daily loss breaker (-300 bps), and Emergency Kill-Switch halting rules & cancelling pending orders', async () => {
    const now = new Date('2026-12-14T03:00:00.000Z')
    const db = trackPaperDb(
      new PaperTradingDb(':memory:', {
        nowProvider: () => now,
        initialCashMinor: 10_000_000 // 100,000.00 CNY for easy daily loss % testing
      })
    )
    const service = new AutoExecutionService({ db, nowProvider: () => now })

    service.updateConfig({
      maxSingleOrderMinor: 5_000_000, // 50,000 CNY
      maxDailyOrderCount: 2,
      maxDailyLossBps: -300, // -3.00%
      paperSlippageBps: 0,
      paperCommissionBps: 0,
      paperStampDutySellBps: 0
    })

    // 1. Single-order cap: 60,000 CNY > 50,000 CNY -> rejected
    const overSingleCap = await service.placeOrder({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      quantityShares: 6000,
      limitPriceScaled: toScaledPrice(10), // 60,000 CNY = 6,000,000 minor
      executionMode: 'paper'
    })
    expect(overSingleCap.status).toBe('rejected')
    expect(overSingleCap.riskDecisionReason).toMatch(/single-order cap/i)

    // 2. Daily order cap (maxDailyOrderCount = 2): place 2 valid orders, 3rd rejected
    const ord1 = await service.placeOrder({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      quantityShares: 4000,
      limitPriceScaled: toScaledPrice(10), // 40,000 CNY
      executionMode: 'paper'
    })
    expect(ord1.status).toBe('filled')

    const ord2 = await service.placeOrder({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      quantityShares: 1000,
      limitPriceScaled: toScaledPrice(10), // 10,000 CNY -> total 50,000 CNY held (50% of equity)
      executionMode: 'paper'
    })
    expect(ord2.status).toBe('filled')

    const ord3OverDaily = await service.placeOrder({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(10),
      executionMode: 'paper'
    })
    expect(ord3OverDaily.status).toBe('rejected')
    expect(ord3OverDaily.riskDecisionReason).toMatch(/daily order cap/i)

    // 3. Daily loss breaker (-300 bps): raise daily order cap, drop price of held 5000 shares from 10.00 -> 9.20
    //    Unrealized loss = -4,000 CNY on 100,000 CNY equity = -400 bps <= -300 bps!
    service.updateConfig({ maxDailyOrderCount: 10 })
    service.upsertRule({
      symbol: '600036',
      market: 'CN_A',
      name: 'CMB',
      side: 'buy',
      ruleKind: 'pullback_buy',
      triggerPriceScaled: toScaledPrice(9.5),
      limitPriceScaled: toScaledPrice(9.2),
      quantityShares: 100,
      maxAmountMinor: 1_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })

    const lossEval = await service.evaluateRules({
      tradeDate: '2026-12-14',
      quotesBySymbol: { '600036': { priceScaled: toScaledPrice(9.2) } }
    })
    expect(lossEval.state.riskStatus.dailyLossBps).toBe(-400)
    expect(lossEval.state.riskStatus.dailyLossBreakerTripped).toBe(true)
    expect(lossEval.blockedCount).toBe(1)
    expect(lossEval.ordersCreated[0].status).toBe('rejected')
    expect(lossEval.ordersCreated[0].riskDecisionReason).toMatch(/circuit-breaker/i)

    // 4. Emergency Kill-Switch: reset paper account cleanly, queue a pending_confirm live order + active rule, then trip Kill-Switch!
    service.resetPaperAccount({ initialCashMinor: 10_000_000 })
    service.updateConfig({
      liveBridgeEnabled: true,
      adapter: 'custom_local_bridge',
      loopbackEndpointUrl: 'http://127.0.0.1:19850/v1/orders',
      requireHumanConfirmForLive: true
    })

    const pendingLive = await service.placeOrder({
      symbol: '601318',
      market: 'CN_A',
      name: 'Ping An',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(50),
      executionMode: 'live_bridge'
    })
    expect(pendingLive.status).toBe('pending_confirm')

    service.upsertRule({
      symbol: '601318',
      market: 'CN_A',
      name: 'Ping An',
      side: 'buy',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(55),
      limitPriceScaled: toScaledPrice(50),
      quantityShares: 100,
      maxAmountMinor: 1_000_000,
      executionMode: 'paper',
      requireHumanConfirm: false
    })

    const afterKill = service.toggleKillSwitch({ active: true, reason: 'Extreme market halt' })
    expect(afterKill.riskStatus.killSwitchActive).toBe(true)
    expect(afterKill.riskStatus.pendingConfirmCount).toBe(0)
    const cancelledLive = afterKill.orders.find((o) => o.id === pendingLive.id)
    expect(cancelledLive?.status).toBe('cancelled')

    // Rules MUST be halted while kill-switch is active
    const haltedEval = await service.evaluateRules({
      tradeDate: '2026-12-14',
      quotesBySymbol: { '601318': { priceScaled: toScaledPrice(49) } }
    })
    expect(haltedEval.ordersCreated).toHaveLength(0)
    expect(haltedEval.blockedCount).toBeGreaterThan(0)

    // Direct order placement MUST also be rejected while kill-switch is active
    const haltedOrder = await service.placeOrder({
      symbol: '601318',
      market: 'CN_A',
      name: 'Ping An',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(50),
      executionMode: 'paper'
    })
    expect(haltedOrder.status).toBe('rejected')
    expect(haltedOrder.riskDecisionReason).toMatch(/kill-switch/i)
  })
})

describe('v0.13.0 / v1.0.1 Scheme A Loopback Live Bridge Read-Only Preview & Confirmation Queue', () => {
  it('queues live_bridge orders in pending_confirm, supports manual reject/cancel, gates live confirmation under Scheme A with ZERO HTTP POST dispatch, and still confirms paper orders cleanly', async () => {
    const received: Array<{
      method: string | undefined
      url: string | undefined
      headers: http.IncomingHttpHeaders
      body: Record<string, unknown>
    }> = []

    const srv = await startLoopbackTestServer((req, rawBody, res) => {
      const parsed = JSON.parse(rawBody) as Record<string, unknown>
      received.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: parsed
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'filled' }))
    })

    const now = new Date('2026-12-14T04:00:00.000Z')
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => now }))
    const service = new AutoExecutionService({
      db,
      nowProvider: () => now,
      loopbackTimeoutMs: 120
    })

    service.updateConfig({
      liveBridgeEnabled: true,
      adapter: 'miniqmt_loopback',
      loopbackEndpointUrl: srv.url,
      requireHumanConfirmForLive: true
    })

    // 1. Place live order -> enters pending_confirm read-only preview, ZERO HTTP calls!
    const pending1 = await service.placeOrder({
      symbol: '600519',
      market: 'CN_A',
      name: 'Kweichow Moutai',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(150),
      executionMode: 'live_bridge',
      idempotencyKey: 'live-moutai-confirm-1'
    })
    expect(pending1.status).toBe('pending_confirm')
    expect(received).toHaveLength(0)

    // 2. Approve live order manually -> v1.0.1 Scheme A blocks real HTTP dispatch cleanly!
    const previewBlocked = await service.confirmOrder({
      orderId: pending1.id,
      approve: true,
      note: 'Human 1-click confirmed'
    })
    expect(previewBlocked.status).toBe('rejected')
    expect(previewBlocked.filledQtyShares).toBe(0)
    expect(previewBlocked.fillPriceScaled).toBeNull()
    expect(previewBlocked.riskDecisionReason).toBe(LIVE_BROKER_DISPATCH_DISABLED_REASON)
    expect(received).toHaveLength(0)

    // 3. Reject a second pending order -> no HTTP call sent
    const pending2 = await service.placeOrder({
      symbol: '000858',
      market: 'CN_A',
      name: 'Wuliangye',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(120),
      executionMode: 'live_bridge'
    })
    const rejected2 = await service.confirmOrder({
      orderId: pending2.id,
      approve: false,
      note: 'Changed mind'
    })
    expect(rejected2.status).toBe('rejected')
    expect(rejected2.riskDecisionReason).toBe('Changed mind')
    expect(received).toHaveLength(0)

    // 4. Cancel a third pending order -> no HTTP call sent
    const pending3 = await service.placeOrder({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(12),
      executionMode: 'live_bridge'
    })
    const cancelled3 = service.cancelOrder(pending3.id)
    expect(cancelled3.status).toBe('cancelled')
    expect(received).toHaveLength(0)

    // 5. Even with requireHumanConfirmForLive=false, Scheme A NEVER sends HTTP POST or queues/fills live orders
    service.updateConfig({ requireHumanConfirmForLive: false })
    const directLiveBlocked = await service.placeOrder({
      symbol: '601318',
      market: 'CN_A',
      name: 'Ping An',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(50),
      executionMode: 'live_bridge'
    })
    expect(directLiveBlocked.status).toBe('rejected')
    expect(directLiveBlocked.riskDecisionReason).toBe(LIVE_BROKER_DISPATCH_DISABLED_REASON)
    expect(received).toHaveLength(0)

    // 6. Paper confirmation queue still works end-to-end (pending_confirm -> order_confirmed -> paper_filled)
    service.upsertRule({
      symbol: '000001',
      market: 'CN_A',
      name: 'Ping An Bank',
      side: 'buy',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(15),
      limitPriceScaled: toScaledPrice(12),
      quantityShares: 100,
      maxAmountMinor: 500_000,
      executionMode: 'paper',
      requireHumanConfirm: true
    })
    const evalRes = await service.evaluateRules({
      quotesBySymbol: { '000001': { priceScaled: toScaledPrice(12) } }
    })
    expect(evalRes.ordersCreated).toHaveLength(1)
    expect(evalRes.ordersCreated[0].status).toBe('pending_confirm')

    const confirmedPaper = await service.confirmOrder({
      orderId: evalRes.ordersCreated[0].id,
      approve: true,
      note: 'Paper confirm approved'
    })
    expect(confirmedPaper.status).toBe('filled')
    expect(received).toHaveLength(0)

    // Verify full Scheme A audit log event chain & riskStatus metadata
    const finalState = service.getState('en')
    expect(finalState.riskStatus.liveDispatchDisabledReason).toBe(
      LIVE_BROKER_DISPATCH_DISABLED_REASON
    )
    const eventTypes = new Set(finalState.auditLogs.map((l) => l.eventType))
    expect(eventTypes.has('config_updated')).toBe(true)
    expect(eventTypes.has('order_pending_confirm')).toBe(true)
    expect(eventTypes.has('order_confirmed')).toBe(true)
    expect(eventTypes.has('paper_filled')).toBe(true)
    expect(eventTypes.has('order_rejected')).toBe(true)
    expect(eventTypes.has('order_cancelled')).toBe(true)
    expect(eventTypes.has('live_preview_blocked')).toBe(true)
    expect(eventTypes.has('bridge_dispatched')).toBe(false)
  })

  it('tracks partial multi-day T+1 sellable shares accurately for CN_A/CN_ETF while allowing same-day sell for US and supports deleteRule', async () => {
    let currentNow = new Date('2026-12-14T02:00:00.000Z')
    const db = trackPaperDb(new PaperTradingDb(':memory:', { nowProvider: () => currentNow }))
    const service = new AutoExecutionService({ db, nowProvider: () => currentNow })
    service.updateConfig({ paperSlippageBps: 0, paperCommissionBps: 0, paperStampDutySellBps: 0 })

    // Day 1: buy 200 CN_ETF shares
    const day1Buy = await service.placeOrder({
      symbol: '510300',
      market: 'CN_ETF',
      name: 'CSI 300 ETF',
      side: 'buy',
      quantityShares: 200,
      limitPriceScaled: toScaledPrice(4),
      executionMode: 'paper'
    })
    expect(day1Buy.status).toBe('filled')
    expect(service.getState().paperPositions[0].sellableShares).toBe(0)

    // Day 1: US equity can be sold same-day (not subject to CN T+1)
    const usBuy = await service.placeOrder({
      symbol: 'AAPL',
      market: 'US',
      name: 'Apple',
      side: 'buy',
      quantityShares: 10,
      limitPriceScaled: toScaledPrice(200),
      executionMode: 'paper'
    })
    expect(usBuy.status).toBe('filled')
    const usSell = await service.placeOrder({
      symbol: 'AAPL',
      market: 'US',
      name: 'Apple',
      side: 'sell',
      quantityShares: 10,
      limitPriceScaled: toScaledPrice(205),
      executionMode: 'paper'
    })
    expect(usSell.status).toBe('filled')

    // Day 2: 200 CN_ETF shares settle; buy 100 MORE today -> 300 held, ONLY 200 sellable!
    currentNow = new Date('2026-12-15T02:00:00.000Z')
    const day2Buy = await service.placeOrder({
      symbol: '510300',
      market: 'CN_ETF',
      name: 'CSI 300 ETF',
      side: 'buy',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(4.1),
      executionMode: 'paper'
    })
    expect(day2Buy.status).toBe('filled')
    const etfPosDay2 = service.getState().paperPositions.find((p) => p.symbol === '510300')!
    expect(etfPosDay2.quantityShares).toBe(300)
    expect(etfPosDay2.sellableShares).toBe(200)

    // Selling 250 on Day 2 blocked by T+1; selling 200 succeeds; then remaining 100 locked until Day 3
    const overSellDay2 = await service.placeOrder({
      symbol: '510300',
      market: 'CN_ETF',
      name: 'CSI 300 ETF',
      side: 'sell',
      quantityShares: 250,
      limitPriceScaled: toScaledPrice(4.2),
      executionMode: 'paper'
    })
    expect(overSellDay2.status).toBe('rejected')

    const validSellDay2 = await service.placeOrder({
      symbol: '510300',
      market: 'CN_ETF',
      name: 'CSI 300 ETF',
      side: 'sell',
      quantityShares: 200,
      limitPriceScaled: toScaledPrice(4.2),
      executionMode: 'paper'
    })
    expect(validSellDay2.status).toBe('filled')
    const afterPartialSell = service.getState().paperPositions.find((p) => p.symbol === '510300')!
    expect(afterPartialSell.quantityShares).toBe(100)
    expect(afterPartialSell.sellableShares).toBe(0)

    // Day 3: remaining 100 shares become sellable
    currentNow = new Date('2026-12-16T02:00:00.000Z')
    const finalSellDay3 = await service.placeOrder({
      symbol: '510300',
      market: 'CN_ETF',
      name: 'CSI 300 ETF',
      side: 'sell',
      quantityShares: 100,
      limitPriceScaled: toScaledPrice(4.3),
      executionMode: 'paper'
    })
    expect(finalSellDay3.status).toBe('filled')
    expect(service.getState().paperPositions).toHaveLength(0)

    // Verify rule deletion & audit trail
    const tmpRule = service.upsertRule({
      symbol: '510300',
      market: 'CN_ETF',
      name: 'CSI 300 ETF',
      side: 'buy',
      ruleKind: 'manual_conditional',
      triggerPriceScaled: toScaledPrice(3.9),
      quantityShares: 100,
      maxAmountMinor: 100_000,
      executionMode: 'paper'
    })
    expect(service.deleteRule(tmpRule.id)).toEqual({ deleted: true })
    expect(service.deleteRule(tmpRule.id)).toEqual({ deleted: false })
    expect(service.getState().auditLogs[0].eventType).toBe('rule_deleted')
  })
})
