import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import { META_KEYS } from '../../src/main/db/schema'
import { BrokerSyncService } from '../../src/main/services/broker/brokerSyncService'
import { createEphemeralSecretProtector, createGildstepSyncEngine } from '../../src/main/services/sync'

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const trade = 'tradeID="T1"'
const exec = 'ibExecID="E1"'
const both = `${trade} ${exec}`
const commission = 'ibCommission="-1"'
const tax = 'taxes="-1"'
const buy = (ids: string, charge = '', price = 100) => `<Trades>
  <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
   quantity="10" tradePrice="${price}" proceeds="-${10 * price}" buySell="BUY"
   tradeDate="2026-12-10" ${ids} ${charge} /></Trades>`
const dividend = '<CashTransaction symbol="AAPL" currency="USD" amount="100" type="Dividends" dateTime="2026-12-10" transactionID="D" actionID="A"/>'
const withholding = '<CashTransaction symbol="AAPL" currency="USD" amount="-5" type="Withholding Tax" dateTime="2026-12-10" transactionID="W" actionID="A"/>'
const cash = (rows: string) => `<CashTransactions>${rows}</CashTransactions>`

function pair() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-ledger-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ledgerId = crypto.randomBytes(32).toString('hex')
  const initialMasterKey = crypto.randomBytes(32)
  let accountId: string
  function peer(name: string) {
    const protector = createEphemeralSecretProtector()
    const file = path.join(dir, name + '.db')
    function open() {
      const fresh = !fs.existsSync(file)
      const db = new SqliteEngine(file)
      if (fresh) {
        const now = '2026-12-10T09:00:00.000Z'
        initializeFreshDatabase(db, { profile: 'real', baseCurrency: 'USD', nowIso: now })
        db.run('INSERT OR REPLACE INTO app_meta (key,value_json,updated_at) VALUES (?,?,?)',
          META_KEYS.LEDGER_ID, JSON.stringify(ledgerId), now)
      }
      const bundle = createGildstepSyncEngine({
        engine: db, displayName: name, platform: 'windows', initialMasterKey, protector
      })
      const repos = createRepositories(db)
      repos.portfolio.setSyncOutboxWriter(bundle.outboxWriter)
      const service = new BrokerSyncService({
        securityDir: dir, safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(s),
          decryptString: (b) => b.toString()
        }
      })
      return { db, bundle, repos, service }
    }
    let state = open()
    cleanup.push(() => state.db.close())
    let revision = 0
    return {
      get db() { return state.db },
      get bundle() { return state.bundle },
      get portfolio() { return state.repos.portfolio },
      reopen() {
        const id = this.bundle.identity.deviceId
        state.db.close()
        state = open()
        expect(this.bundle.identity.deviceId).toBe(id)
      },
      async book(rows: string, selection?: number[]) {
        const { db, repos, service } = state
        const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: ++revision }
        const preview = await service.fetchPreview(repos, db, {
          provider: 'ibkr', targetAccountId: accountId, fileName: 'trades.xml',
          rawContent: `<FlexQueryResponse><FlexStatement accountId="U700">${rows}</FlexStatement></FlexQueryResponse>`
        }, ctx)
        const result = service.commitPreview(repos, db, {
          previewToken: preview.previewToken, applyCashCalibration: false,
          selectedTxIndices: selection ?? preview.transactions.map((t) => t.index)
        }, ctx)
        return { count: result.importedTxCount, status: preview.transactions.map((t) => t.status) }
      },
      reverse() {
        const rows = this.db.all<{ id: string }>("SELECT id FROM ledger_events WHERE event_type = 'BUY'")
        expect(rows).toHaveLength(1)
        this.portfolio.reverseEvent(rows[0].id, 'Correct statement')
      },
      balance(shares: number, minor: number) {
        expect(this.portfolio.listPositions().reduce((sum, p) => sum + p.quantityScaled, 0)).toBe(shares * 1e8)
        expect(this.portfolio.listCashBalances().reduce((sum, c) => sum + c.totalMinor, 0)).toBe(minor)
      },
      check(shares: number, minor: number) {
        this.balance(shares, minor)
        expect(this.bundle.conflictResolver.listConflicts().filter((c) => c.status !== 'resolved')).toEqual([])
        expect(this.db.all('PRAGMA foreign_key_check')).toEqual([])
      }
    }
  }
  const a = peer('A')
  const b = peer('B')
  for (const [p, other] of [[a, b], [b, a]]) {
    p.bundle.deviceRegistry.registerTrustedDevice(
      other.bundle.deviceRegistry.getTrustedDevice(other.bundle.identity.deviceId)!)
  }
  accountId = a.portfolio.upsertAccount({
    name: 'Broker', institution: 'IBKR', accountType: 'broker', defaultCurrency: 'USD',
    isLiquidCash: true, includeInInvestment: true, groupId: a.portfolio.listGroups()[0].id
  }).id
  const send = (from: typeof a, to: typeof a) => {
    const ops = from.bundle.operationStore.listAllOperations()
    expect(ops.every((op) => op.actorSignatureB64.length > 0)).toBe(true)
    const outcome = to.bundle.mergeEngine.ingestOperations(ops, { transportId: 'lan' })
    expect(outcome.rejectedOperationIds).toEqual([])
    return outcome
  }
  const converge = () => {
    for (let i = 0; i < 2; i++) {
      send(b, a)
      send(a, b)
    }
  }
  return { a, b, send, converge }
}

describe('Durable broker identity', () => {
  for (const [first, last] of [[exec, trade], [trade, exec]]) {
    it.each([commission, tax])(`inherits both identifiers after reversal, first ${first}, correction %s`, async (charge) => {
      const { a } = pair()
      expect((await a.book(buy(both))).count).toBe(1)
      a.reverse()
      a.reopen()
      expect((await a.book(buy(first, charge))).count).toBe(1)
      a.reopen()
      expect(await a.book(buy(last, charge))).toEqual({ count: 0, status: ['duplicate'] })
      a.check(10, -100100)
    })

    it.each(['', commission])(`retains the first batch reversal on a new peer, first ${first}, correction %s`, async (charge) => {
      const { a, b, send, converge } = pair()
      await a.book(buy(both))
      a.reverse()
      expect(send(a, b).quarantinedConflictIds).toEqual([])
      b.reopen()
      b.check(0, 0)
      expect((await b.book(buy(first, charge))).count).toBe(1)
      b.reopen()
      expect(await b.book(buy(last, charge))).toEqual({ count: 0, status: ['duplicate'] })
      converge()
      for (const p of [a, b]) {
        p.reopen()
        p.check(10, charge ? -100100 : -100000)
      }
    })
  }

  it.each(['tax', 'fee', 'cash-only fee'])('charges a standalone withholding once after overlap, %s', async (form) => {
    const { a, b, send, converge } = pair()
    const legacy = withholding.replace('Withholding Tax', 'Fees')
    await a.book(cash(form === 'tax' ? withholding : form === 'fee' ? legacy : legacy.replace('symbol="AAPL"', '')))
    send(a, b)
    b.reopen()
    b.check(0, -500)
    expect(await b.book(cash(withholding.replace('-5', '-6')))).toEqual({ count: 0, status: ['conflict'] })
    expect((await b.book(cash(dividend + withholding))).count).toBe(1)
    converge()
    for (const p of [a, b]) {
      p.reopen()
      expect(await p.book(cash(dividend + withholding))).toEqual({ count: 0, status: ['duplicate', 'duplicate'] })
      expect(await p.book(cash(legacy))).toEqual({ count: 0, status: ['duplicate'] })
      p.check(0, 9500)
      expect(p.db.all(`SELECT t.event_type FROM ledger_events t JOIN ledger_events d ON t.related_event_id = d.id
        WHERE d.event_type = 'DIVIDEND'`)).toEqual([{ event_type: 'DIVIDEND_TAX_ADJUSTMENT' }])
    }
  })

  it('coalesces an offline legacy fee with a linked withholding', async () => {
    const { a, b, send, converge } = pair()
    send(a, b)
    await a.book(cash(withholding.replace('Withholding Tax', 'Fees')))
    await b.book(cash(dividend + withholding))
    converge()
    for (const p of [a, b]) {
      p.reopen()
      p.check(0, 9500)
    }
  })

  it('persists an unselected conflict bridge and releases it only with its owner', async () => {
    const { a, b, send, converge } = pair()
    await a.book(buy(trade, '', 200))
    expect(await a.book(buy(both, commission, 200), [])).toEqual({ count: 0, status: ['conflict'] })
    send(a, b)
    for (const p of [a, b]) {
      p.reopen()
      expect(await p.book(buy(exec, commission, 200))).toEqual({ count: 0, status: ['conflict'] })
      expect(await p.book(buy(trade, '', 200))).toEqual({ count: 0, status: ['conflict'] })
      p.check(10, -200000)
    }
    a.reverse()
    expect(a.db.all('SELECT * FROM broker_pending_aliases')).toEqual([])
    expect((await a.book(buy(exec, commission, 200))).count).toBe(1)
    converge()
    for (const p of [a, b]) {
      p.reopen()
      expect(p.db.all('SELECT * FROM broker_pending_aliases')).toEqual([])
      expect(await p.book(buy(trade, commission, 200))).toEqual({ count: 0, status: ['duplicate'] })
      p.check(10, -200100)
    }
  })

  it.each(['keep_local', 'keep_remote'] as const)('restores one winner and every alias with %s', async (action) => {
    const { a, b, send, converge } = pair()
    send(a, b)
    await a.book(buy(trade))
    await b.book(buy(both, commission))
    send(a, b)
    send(b, a)
    const [conflict] = a.bundle.conflictResolver.listConflicts({ status: 'open' })
    expect(conflict.conflictKind).toBe('broker_order_mismatch')
    for (const p of [a, b]) {
      p.reopen()
      p.balance(0, 0)
      expect(await p.book(buy(exec, commission))).toEqual({ count: 0, status: ['conflict'] })
    }
    const winner = (action === 'keep_local' ? a : b).bundle.identity.deviceId
    const op = a.bundle.operationStore.listAllOperations().find((o) => o.actorId === winner && o.opType === 'BUY')!
    const decision = a.bundle.conflictResolver.resolveConflict({ action, conflictId: conflict.conflictId })
    expect(decision.payload.winningOpIds).toEqual([op.operationId])
    expect(decision.payload.suppressedOpId).toBe(conflict.conflictingOpIds.find((id) => id !== op.operationId))
    const charge = action === 'keep_local' ? '' : commission
    const expected = charge ? -100100 : -100000
    a.check(10, expected)
    a.reopen()
    a.check(10, expected)
    converge()
    for (const p of [a, b]) {
      p.reopen()
      p.check(10, expected)
      expect(await p.book(buy(exec, charge))).toEqual({ count: 0, status: ['duplicate'] })
      expect(p.db.all('SELECT DISTINCT event_id FROM broker_sync_id_aliases')).toEqual([{ event_id: op.entityId }])
    }
  })

  it('rolls a failed resolution back with its projection and retries after restart', async () => {
    const { a, b, send } = pair()
    send(a, b)
    await a.book(buy(trade))
    await b.book(buy(both, commission))
    send(b, a)
    const [conflict] = a.bundle.conflictResolver.listConflicts({ status: 'open' })
    const resolve = () => a.bundle.conflictResolver.resolveConflict({
      conflictId: conflict.conflictId, action: 'keep_local'
    })
    a.db.run(`CREATE TEMP TRIGGER fail_reactivation BEFORE UPDATE ON cash_entries
      WHEN NEW.amount_delta_minor < 0 BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
    expect(resolve).toThrow()
    a.reopen()
    expect(a.bundle.conflictResolver.listConflicts({ status: 'open' })).toHaveLength(1)
    expect(a.bundle.operationStore.listAllOperations().some((o) => o.opType === 'CONFLICT_RESOLVE')).toBe(false)
    a.balance(0, 0)
    resolve()
    a.check(10, -100000)
  })

  it('honors a peer decision across bucket formats and a late copy of the selected fill', async () => {
    const { a, b, send, converge } = pair()
    send(a, b)
    await a.book(buy(trade))
    await b.book(buy(both, commission))
    send(b, a)
    const [conflict] = a.bundle.conflictResolver.listConflicts({ status: 'open' })
    const winner = b.bundle.operationStore.listAllOperations().find((op) => op.opType === 'BUY')!
    b.bundle.outboxWriter.emitOperation({
      businessDate: winner.businessDate, entityType: 'conflict', entityId: 'other-bucket',
      opType: 'CONFLICT_RESOLVE', payload: {
        conflictId: 'other-bucket', choice: 'KEEP_LOCAL', winningOpIds: [winner.operationId],
        conflictingOpIds: conflict.conflictingOpIds
      }
    })
    b.bundle.outboxWriter.emitOperation({
      businessDate: winner.businessDate, entityType: 'ledger_event', entityId: 'late-fill',
      opType: 'BUY', payload: { ...winner.payload, brokerAliases: ['exec:E1', 'tx:late'] }
    })
    converge()
    for (const p of [a, b]) {
      p.reopen()
      p.check(10, -100100)
      expect((await p.book(buy('transactionID="late"', commission))).status).toEqual(['duplicate'])
    }
  })

  it('keeps divergent choices quarantined until both decisions have been reviewed', async () => {
    const { a, b, send, converge } = pair()
    send(a, b)
    await a.book(buy(trade))
    await b.book(buy(both, commission))
    send(a, b)
    send(b, a)
    for (const p of [a, b]) {
      const [conflict] = p.bundle.conflictResolver.listConflicts({ status: 'open' })
      p.bundle.conflictResolver.resolveConflict({ conflictId: conflict.conflictId, action: 'keep_local' })
    }
    converge()
    for (const p of [a, b]) {
      p.balance(0, 0)
      expect(p.bundle.conflictResolver.listConflicts({ status: 'escalated' })).toHaveLength(1)
    }
    const [conflict] = a.bundle.conflictResolver.listConflicts({ status: 'escalated' })
    a.bundle.conflictResolver.resolveConflict({ conflictId: conflict.conflictId, action: 'keep_remote' })
    converge()
    for (const p of [a, b]) p.check(10, -100100)
  })

  it('extends a pending bridge through another identifier on a pre-upgrade ledger', async () => {
    const { a, b, send } = pair()
    await a.book(buy(trade))
    a.db.run('DROP TRIGGER release_broker_claims')
    a.db.run('DROP TABLE broker_pending_aliases')
    a.reopen()
    const more = 'transactionID="X"'
    expect((await a.book(buy(both, commission))).status).toEqual(['conflict'])
    expect((await a.book(buy(`${exec} ${more}`, commission))).status).toEqual(['conflict'])
    send(a, b)
    for (const p of [a, b]) {
      p.reopen()
      expect((await p.book(buy(more))).status).toEqual(['conflict'])
      p.check(10, -100000)
    }
    a.reverse()
    expect((await a.book(buy(more, commission))).count).toBe(1)
    send(a, b)
    expect((await b.book(buy(trade, commission))).status).toEqual(['duplicate'])
    b.check(10, -100100)
  })

  it('retains the pending owner when its disputed alias was already booked offline', async () => {
    const { a, b, send, converge } = pair()
    send(a, b)
    await a.book(buy(trade, '', 200))
    await a.book(buy(both, commission, 200), [])
    await b.book(buy(exec, commission, 200))
    converge()
    for (const p of [a, b]) {
      p.check(10, -200000)
      expect((await p.book(buy(exec, commission, 200))).status).toEqual(['conflict'])
    }
    a.reverse()
    converge()
    b.check(0, 0)
    expect((await b.book(buy(exec, commission, 200))).count).toBe(1)
    converge()
    for (const p of [a, b]) p.check(10, -200100)
  })
})
