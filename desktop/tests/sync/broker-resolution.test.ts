import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { META_KEYS } from '../../src/main/db/schema'
import { createEphemeralSecretProtector, createGildstepSyncEngine } from '../../src/main/services/sync'

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

// Model incoming historical operations directly, without permitting a second statement importer.
function peers() {
  const dir = fs.mkdtempSync(path.resolve('tests/sync/broker-replay-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ledgerId = crypto.randomBytes(32).toString('hex')
  const initialMasterKey = crypto.randomBytes(32)
  const peer = (name: string) => {
    const protector = createEphemeralSecretProtector()
    const file = path.join(dir, name + '.db')
    function open() {
      const fresh = !fs.existsSync(file)
      const db = new SqliteEngine(file)
      if (fresh) {
        initializeFreshDatabase(db, { profile: 'real', baseCurrency: 'USD' })
        db.run('INSERT OR REPLACE INTO app_meta (key,value_json,updated_at) VALUES (?,?,?)',
          META_KEYS.LEDGER_ID, JSON.stringify(ledgerId), new Date().toISOString())
      }
      const sync = createGildstepSyncEngine({
        engine: db, displayName: name, platform: 'windows', initialMasterKey, protector
      })
      return { db, sync }
    }
    let state = open()
    cleanup.push(() => state.db.close())
    return {
      get db() { return state.db },
      get sync() { return state.sync },
      restart() {
        state.db.close()
        state = open()
      },
      emit(opType: string, entityId: string, payload: Record<string, unknown>) {
        const op = state.sync.outboxWriter.emitOperation({
          opType, entityId, entityType: opType === 'CONFLICT_RESOLVE' ? 'conflict' : 'ledger_event',
          businessDate: '2026-12-10', payload
        })
        state.sync.mergeEngine.rebuildStateAndPersist()
        return op
      },
      cash() {
        return state.db.get<{ net: number }>('SELECT COALESCE(SUM(amount_delta_minor),0) AS net FROM cash_entries')!.net
      }
    }
  }
  const a = peer('a')
  const b = peer('b')
  for (const [local, remote] of [[a, b], [b, a]]) {
    local.sync.deviceRegistry.registerTrustedDevice(
      remote.sync.deviceRegistry.getTrustedDevice(remote.sync.identity.deviceId)!)
  }
  const exchange = () => {
    for (const [local, remote] of [[a, b], [b, a]]) {
      const result = local.sync.mergeEngine.ingestOperations(remote.sync.operationStore.listAllOperations())
      expect(result.rejectedOperationIds).toEqual([])
    }
  }
  return { a, b, exchange }
}

const broker = {
  accountId: 'account', institutionCode: 'ibkr', externalAccountRef: 'ref', currency: 'USD'
}
const buy = {
  ...broker, brokerAliases: ['trade:T1'], brokerOrderId: 'T1', quantity: '10',
  symbol: 'AAPL', unitPrice: '10', grossAmount: '100'
}

describe('Broker conflict replay', () => {
  it.each(['tx:W', 'act:W'])('compares the amount after grouping by %s', (alias) => {
    const { a, b, exchange } = peers()
    const p = { ...broker, institutionCode: alias.startsWith('act:') ? 'schwab' : 'ibkr', brokerAliases: [alias] }
    a.emit('DIVIDEND', 'dividend', { ...p, brokerAliases: [alias + '-div'], grossAmount: '100', symbol: 'AAPL' })
    a.emit('FEE', 'fee', { ...p, brokerOrderId: alias, brokerAliases: [], grossAmount: '5' })
    b.emit('DIVIDEND_TAX_ADJUSTMENT', 'tax', { ...p, tax: '5', symbol: 'AAPL' })
    exchange()
    for (const peer of [a, b]) {
      expect(peer.cash()).toBe(9500)
      expect(peer.db.all("SELECT id FROM ledger_events WHERE event_type IN ('DIVIDEND_TAX_ADJUSTMENT','FEE')"))
        .toEqual([{ id: 'tax' }])
    }
    b.emit('FEE', 'other', { ...p, fee: '6' })
    exchange()
    for (const peer of [a, b]) {
      expect(peer.cash()).toBe(10000)
      expect(peer.sync.conflictResolver.listConflicts({ status: 'open' })).toMatchObject([
        { conflictKind: 'broker_order_mismatch', accountId: 'account' }
      ])
    }
  })

  it('rejects keep_both and ignores legacy decisions, even those naming a winner', () => {
    const { a, b, exchange } = peers()
    const first = a.emit('BUY', 'one', buy)
    const second = a.emit('BUY', 'two', { ...buy, fee: '1' })
    exchange()
    const [conflict] = a.sync.conflictResolver.listConflicts({ status: 'open' })
    const { conflictId, conflictingOpIds } = conflict
    expect(() => a.sync.conflictResolver.resolveConflict({ conflictId, action: 'keep_both' }))
      .toThrow('BROKER_CONFLICT_KEEP_BOTH_FORBIDDEN')
    expect(() => a.sync.conflictResolver.resolveConflict({ conflictId, action: 'keep_local' })).toThrow()
    expect(a.sync.operationStore.listAllOperations()).toHaveLength(2)
    a.emit('CONFLICT_RESOLVE', conflictId, { conflictId, conflictingOpIds, choice: 'KEEP_BOTH' })
    b.emit('CONFLICT_RESOLVE', conflictId, {
      conflictId, conflictingOpIds, action: 'keep_both', winningOpIds: [first.operationId]
    })
    exchange()
    for (const peer of [a, b]) {
      expect(peer.cash()).toBe(0)
      expect(peer.sync.conflictResolver.listConflicts({ status: 'open' })).toHaveLength(1)
    }
    a.sync.conflictResolver.resolveConflict({
      conflictId, action: 'keep_specific_ops', winningOpIds: [second.operationId]
    })
    a.emit('CONFLICT_RESOLVE', conflictId, { conflictId, conflictingOpIds, choice: 'KEEP_BOTH' })
    exchange()
    for (const peer of [a, b]) {
      expect(peer.cash()).toBe(-10100)
      expect(peer.sync.conflictResolver.listConflicts({ status: 'resolved' })).toHaveLength(1)
    }
  })

  it.each([true, false])('rolls back remote decisions and replays journal and reversal migration, two journals = %s',
    (both) => {
      const { a, b, exchange } = peers()
      a.emit('BUY', 'loser', buy)
      a.emit('REVERSAL', 'reverse', { reversesEventId: 'loser' })
      a.db.run(`INSERT INTO trade_journals (id,event_id,thesis,review_notes,strategy_tag)
        VALUES ('old','loser','first','initial','old plan')`)
      a.db.run(`INSERT INTO cash_checkpoints (id,event_id,account_id,currency,observed_total_balance_minor,observed_date)
        VALUES ('checkpoint','loser','account','USD',0,'2026-12-10')`)
      b.emit('BUY', 'winner', { ...buy, quantity: '12', grossAmount: '120', fee: '1', tax: '2' })
      exchange()
      expect(a.cash()).toBe(0)
      const [conflict] = b.sync.conflictResolver.listConflicts({ status: 'open' })
      // Also exercise a decision parked in the inbox before its missing predecessor arrives.
      const predecessor = both ? b.emit('CONFLICT_RESOLVE', conflict.conflictId, {
        conflictId: conflict.conflictId, choice: 'KEEP_BOTH'
      }) : null
      const decision = b.sync.conflictResolver.resolveConflict({ conflictId: conflict.conflictId, action: 'keep_local' })
      if (predecessor) {
        expect(a.sync.mergeEngine.ingestOperations([decision]).pendingOperationIds).toEqual([decision.operationId])
      }
      a.db.run(`CREATE TEMP TRIGGER abort_prune BEFORE DELETE ON ledger_events
        WHEN OLD.id = 'loser' BEGIN SELECT RAISE(ABORT, 'abort migration'); END`)
      const receive = () => a.sync.mergeEngine.ingestOperations([predecessor ?? decision])
      const cursors = a.db.all('SELECT * FROM sync_cursors')
      expect(receive).toThrow('abort migration')
      expect(a.sync.operationStore.getOperationById(decision.operationId)).toBeFalsy()
      expect(a.db.all('SELECT * FROM sync_cursors')).toEqual(cursors)
      expect(a.db.all('SELECT processing_state FROM sync_inbox WHERE operation_id = ?', decision.operationId))
        .toEqual(predecessor ? [{ processing_state: 'pending' }] : [])
      expect(a.sync.conflictResolver.listConflicts({ status: 'open' })).toHaveLength(1)
      expect(a.sync.mergeEngine.getLastEvaluatedState().conflicts[0].status).toBe('open')
      expect(a.db.get('SELECT event_id FROM trade_journals')).toEqual({ event_id: 'loser' })
      a.restart()
      if (both) {
        a.db.run(`CREATE TEMP TRIGGER winner_journal AFTER INSERT ON ledger_events WHEN NEW.id = 'winner' BEGIN
          INSERT INTO trade_journals (id,event_id,thesis,review_notes,strategy_tag)
          VALUES ('new','winner','second','latest','new plan'); END`)
      }
      expect(receive().appliedOperationIds).toContain(decision.operationId)
      expect(a.sync.mergeEngine.ingestOperations([decision]).duplicateOperationIds).toEqual([decision.operationId])
      expect(a.db.get('SELECT processing_state FROM sync_inbox WHERE operation_id = ?', decision.operationId))
        .toEqual({ processing_state: 'applied' })
      expect(a.db.all('SELECT event_id FROM cash_checkpoints')).toEqual([{ event_id: 'winner' }])
      const [journal] = a.db.all<{ event_id: string; thesis: string; review_notes: string }>('SELECT * FROM trade_journals')
      expect(journal.event_id).toBe('winner')
      expect(journal.thesis).toContain('first')
      expect(journal.review_notes).toContain('initial')
      if (both) {
        expect(journal.thesis).toContain('second')
        expect(journal.review_notes).toContain('latest')
        expect(journal.review_notes).toContain('old plan')
      }
      for (const peer of [a, b]) {
        expect(peer.db.all('PRAGMA foreign_key_check')).toEqual([])
        expect(peer.db.all("SELECT reverses_event_id FROM ledger_events WHERE event_type='REVERSAL'"))
          .toEqual([{ reverses_event_id: 'winner' }])
        expect(peer.db.get(`SELECT SUM(quantity_delta_scaled) AS qty, SUM(gross_amount_minor) AS gross,
          SUM(fee_minor) AS fee, SUM(tax_minor) AS tax, SUM(base_amount_minor) AS base FROM position_entries`))
          .toEqual({ qty: 0, gross: 0, fee: 0, tax: 0, base: 0 })
        expect(peer.db.get("SELECT amount_delta_minor FROM cash_entries WHERE entry_role='reversal'"))
          .toEqual({ amount_delta_minor: 12300 })
        expect(peer.cash()).toBe(0)
      }
    })
})
