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
      async preview(
        rows: string,
        provider: 'ibkr' | 'schwab' | 'firstrade' = 'ibkr',
        overrideAccountId?: string
      ) {
        const { db, repos, service } = state
        const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: ++revision }
        const fileName =
          provider === 'ibkr'
            ? 'trades.xml'
            : provider === 'schwab'
              ? 'activities.json'
              : 'drip.ofx'
        const preview = await service.fetchPreview(repos, db, {
          provider,
          targetAccountId: overrideAccountId ?? accountId,
          fileName,
          rawContent: provider === 'ibkr'
            ? `<FlexQueryResponse><FlexStatement accountId="U700">${rows}</FlexStatement></FlexQueryResponse>` : rows
        }, ctx)
        return (selection?: number[]) => {
          const result = service.commitPreview(repos, db, {
            previewToken: preview.previewToken, applyCashCalibration: false,
            selectedTxIndices: selection ?? preview.transactions.map((t) => t.index)
          }, ctx)
          return { count: result.importedTxCount, status: preview.transactions.map((t) => t.status) }
        }
      },
      async book(rows: string, selection?: number[]) {
        return (await this.preview(rows))(selection)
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
  return { a, b, send, converge, accountId }
}

describe('Durable broker identity', () => {
  it.each([commission, tax])('retains the template on reversal and accepts a correction with %s', async (charge) => {
    const { a, b, send, converge } = pair()
    expect((await a.book(buy(both))).count).toBe(1)
    a.reverse()
    a.reopen()
    expect(send(a, b).quarantinedConflictIds).toEqual([])
    b.reopen()
    await expect(b.book(buy(both, charge))).rejects.toMatchObject({ code: 'BROKER_IMPORT_OWNER_LOCKED' })
    await expect(a.book(buy(exec, charge))).rejects.toMatchObject({ code: 'BROKER_IMPORT_FORMAT_MISMATCH' })
    a.check(0, 0)
    b.check(0, 0)
    expect((await a.book(buy(trade, charge))).count).toBe(1)
    expect(await a.book(buy(both, charge))).toEqual({ count: 0, status: ['duplicate'] })
    converge()
    for (const p of [a, b]) {
      p.reopen()
      p.check(10, -100100)
    }
  })

  it('checks owner, channel and format again when committing an earlier preview', async () => {
    const { a, b, send } = pair()
    send(a, b)
    const otherDevice = await b.preview(buy(exec))
    const otherChannel = await a.preview('[]', 'schwab')
    const otherFormat = await a.preview(buy(trade))
    await a.book(buy(exec))
    send(a, b)
    expect(() => otherDevice()).toThrow('BROKER_IMPORT_OWNER_LOCKED')
    expect(() => otherChannel()).toThrow('BROKER_IMPORT_CHANNEL_LOCKED')
    expect(() => otherFormat()).toThrow('BROKER_IMPORT_FORMAT_MISMATCH')
    await expect(a.preview('[]', 'schwab')).rejects.toThrow('BROKER_IMPORT_CHANNEL_LOCKED')
    await expect(a.preview(buy(both))).rejects.toThrow('BROKER_IMPORT_FORMAT_MISMATCH')
    expect(await a.book(buy(exec))).toEqual({ count: 0, status: ['duplicate'] })
    for (const p of [a, b]) p.check(10, -100000)
  })

  it('does not bind on preview or an empty selection and rejects a CSV account override after binding', async () => {
    const { a, accountId } = pair()
    expect((await a.book(buy(trade), [])).count).toBe(0)
    expect((await a.book(buy(exec))).count).toBe(1)
    const [op] = a.bundle.operationStore.listAllOperations().filter((op) => op.opType === 'BUY')
    expect(op.actorId).toBe(a.bundle.identity.deviceId)
    expect(op.payload.brokerImportChannel).toBe('ibkr_flex')
    expect(() => a.portfolio.commitCsvImport({
      rows: [{
        rowIndex: 1, accountId: 'other', eventType: 'DEPOSIT', eventDate: '2026-12-11',
        currency: 'USD', symbol: '', grossAmountMinor: 100, quantityScaled: 0, unitPriceScaled: 0,
        feeMinor: 0, taxMinor: 0, contentFingerprint: 'statement', institutionCode: 'IBKR',
        externalTxId: 'T2', externalAccountRef: 'U700', externalKey: null, note: null
      }],
      rowOverrides: [{ rowIndex: 1, accountId }], linkCashAccount: true
    })).toThrow('BROKER_IMPORT_CHANNEL_LOCKED')
    a.check(10, -100000)
  })

  it('rejects a new mixed batch even when only the unrelated dividend is selected', async () => {
    const { a } = pair()
    const rows = buy(trade) + buy(trade, tax) + cash(dividend)
    await expect(a.book(rows, [2])).rejects.toMatchObject({ code: 'BROKER_BATCH_CONFLICT' })
    expect(a.db.all('SELECT id FROM ledger_events')).toHaveLength(0)
    expect(a.db.all('SELECT id FROM assets')).toHaveLength(0)
    a.check(0, 0)
  })

  it.each(['tax', 'fee', 'cash-only fee'])('charges a standalone withholding once after overlap, %s', async (form) => {
    const { a, b, send, converge } = pair()
    const legacy = withholding.replace('Withholding Tax', 'Fees')
    await a.book(cash(form === 'tax' ? withholding : form === 'fee' ? legacy : legacy.replace('symbol="AAPL"', '')))
    send(a, b)
    b.reopen()
    b.check(0, -500)
    await expect(b.book(cash(withholding))).rejects.toThrow('BROKER_IMPORT_OWNER_LOCKED')
    await expect(a.book(cash(withholding.replace('-5', '-6')))).rejects.toThrow('BROKER_BATCH_CONFLICT')
    expect((await a.book(cash(dividend + withholding))).count).toBe(1)
    expect(await a.book(cash(dividend + withholding))).toEqual({ count: 0, status: ['duplicate', 'duplicate'] })
    expect(await a.book(cash(legacy))).toEqual({ count: 0, status: ['duplicate'] })
    converge()
    for (const p of [a, b]) {
      p.reopen()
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

  it('compares execution price and date even when proceeds are unchanged', async () => {
    const { a } = pair()
    await a.book(buy(trade))
    await expect(a.book(buy(trade).replace('tradePrice="100"', 'tradePrice="101"'))).rejects.toThrow('BROKER_BATCH_CONFLICT')
    await expect(a.book(buy(trade).replace('2026-12-10', '2026-12-11'))).rejects.toThrow('BROKER_BATCH_CONFLICT')
    a.check(10, -100000)
  })

  it('rejects an unselected conflict without persisting aliases or unrelated rows', async () => {
    const { a, b, send } = pair()
    await a.book(buy(trade))
    const before = a.bundle.operationStore.listAllOperations()
    for (const selection of [[], [1], [0, 1]]) {
      await expect(a.book(buy(both, commission) + cash(dividend), selection)).rejects.toThrow('BROKER_BATCH_CONFLICT')
    }
    expect(a.bundle.operationStore.listAllOperations()).toEqual(before)
    expect(a.db.all('SELECT alias_key FROM broker_sync_id_aliases')).toEqual([{ alias_key: 'trade:T1' }])
    expect(a.db.all('SELECT * FROM broker_pending_aliases')).toEqual([])
    send(a, b)
    for (const p of [a, b]) p.check(10, -100000)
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
      await expect(p.book(cash(dividend))).rejects.toThrow('BROKER_ACCOUNT_CONFLICT_LOCKED')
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
      expect(p.db.all('SELECT alias_key FROM broker_sync_id_aliases ORDER BY alias_key')).toEqual([{ alias_key: 'exec:E1' }, { alias_key: 'trade:T1' }])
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
      expect(p.db.get("SELECT alias_key FROM broker_sync_id_aliases WHERE alias_key='tx:late'")).toBeTruthy()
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
    await expect(a.book(cash(dividend))).rejects.toThrow('BROKER_ACCOUNT_CONFLICT_LOCKED')
    a.bundle.conflictResolver.resolveConflict({ conflictId: conflict.conflictId, action: 'keep_remote' })
    converge()
    for (const p of [a, b]) p.check(10, -100100)
  })

  it('recovers missing aliases from both posting and alias update operations after restart', async () => {
    const { a } = pair()
    await a.book(buy(trade))
    await a.book(buy(both), [])
    a.db.run('DELETE FROM broker_sync_id_aliases')
    a.reopen()
    const second = buy('tradeID="T2" ibExecID="E1"')
    expect((await a.book(second)).count).toBe(0)
    a.db.run('DELETE FROM broker_sync_id_aliases')
    await expect(a.book(buy('tradeID="T2" ibExecID="E1"', commission))).rejects.toThrow('BROKER_BATCH_CONFLICT')
    a.check(10, -100000)
  })

  it.each(['ibkr', 'schwab'] as const)('blocks contradictory cash and folds both input orders for %s', async (provider) => {
    const { a, b, send } = pair()
    const statement = (amount: number, reverse = false) => {
      const taxRow = withholding.replace('-5', String(amount))
      const fee = withholding.replace('Withholding Tax', 'Fees')
      if (provider === 'ibkr') return cash(dividend + (reverse ? taxRow + fee : fee + taxRow))
      const activity = (type: string, activityId: string, netAmount: number) => ({
        type, activityId, netAmount, tradeDate: '2026-12-10', currency: 'USD',
        transferItems: [{ instrument: { symbol: 'AAPL', assetType: 'EQUITY' } }]
      })
      const charges = [activity('FEE', 'W', -5), activity('TAX', 'W', amount)]
      return JSON.stringify({ transactions: [activity('DIVIDEND_OR_INTEREST', 'D', 100),
        ...(reverse ? charges.reverse() : charges)] })
    }
    const contradictory = await a.preview(statement(-6), provider)
    expect(() => contradictory([0])).toThrow('BROKER_BATCH_CONFLICT')
    a.check(0, 0)
    expect(a.db.all('SELECT id FROM ledger_events')).toHaveLength(0)
    expect((await a.preview(statement(-5), provider))().count).toBe(2)
    expect((await a.preview(statement(-5, true), provider))().count).toBe(0)
    send(a, b)
    for (const p of [a, b]) {
      p.check(0, 9500)
      expect(p.db.all("SELECT event_type FROM ledger_events WHERE event_type != 'DIVIDEND'"))
        .toEqual([{ event_type: 'DIVIDEND_TAX_ADJUSTMENT' }])
    }
  })

  it('imports, deduplicates, and syncs Firstrade DRIP OFX (FT-DRIP-501) without DIVIDEND/BUY alias collision', async () => {
    const { a, b, send, converge } = pair()
    const dripOfx = `OFXHEADER:100
<OFX>
<INVSTMTMSGSRSV1>
<INVSTMTTRNRS>
<INVSTMTRS>
<CURDEF>USD
<INVTRANLIST>
<REINVEST>
<INVTRAN>
<FITID>FT-DRIP-501
<DTTRADE>20261205120000[-5:EST]
<MEMO>VTI Dividend Reinvestment
</INVTRAN>
<SECID><UNIQUEID>922908769<UNIQUEIDTYPE>CUSIP</SECID>
<UNITS>0.5
<UNITPRICE>280.00
<TOTAL>140.00
</REINVEST>
</INVTRANLIST>
</INVSTMTRS>
</INVSTMTTRNRS>
</INVSTMTMSGSRSV1>
<SECLISTMSGSRSV1>
<SECLIST>
<STOCKINFO>
<SECINFO>
<SECID><UNIQUEID>922908769<UNIQUEIDTYPE>CUSIP</SECID>
<SECNAME>VANGUARD TOTAL STOCK MARKET ETF
<TICKER>VTI
</SECINFO>
</STOCKINFO>
</SECLIST>
</SECLISTMSGSRSV1>
</OFX>`

    // First import books 0.5 VTI cleanly with net cash 0 (DIVIDEND +140, BUY -140)
    expect((await a.preview(dripOfx, 'firstrade'))()).toEqual({ count: 1, status: ['new'] })
    a.check(0.5, 0)

    // Re-importing the exact same OFX with real sync outbox skips cleanly as duplicate (0 conflicts, NO BROKER_BATCH_CONFLICT)
    expect((await a.preview(dripOfx, 'firstrade'))()).toEqual({ count: 0, status: ['duplicate'] })
    a.check(0.5, 0)

    // Contradictory FT-DRIP-501 replay still fails closed with BROKER_BATCH_CONFLICT
    const badDripOfx = dripOfx.replace('<UNITS>0.5', '<UNITS>0.6').replace('<TOTAL>140.00', '<TOTAL>168.00')
    const badCommit = await a.preview(badDripOfx, 'firstrade')
    expect(() => badCommit()).toThrow('BROKER_BATCH_CONFLICT')

    // Syncing to Peer B converges cleanly with 0.5 VTI, net cash 0, and 0 broker_order_mismatch conflicts
    const syncOutcome = send(a, b)
    expect(syncOutcome.quarantinedConflictIds).toEqual([])
    converge()
    for (const p of [a, b]) {
      p.reopen()
      p.check(0.5, 0)
      const positions = p.portfolio.listPositions()
      expect(positions).toHaveLength(1)
      expect(positions[0].asset.symbol).toBe('VTI')
      expect(positions[0].quantityScaled).toBe(50_000_000)
    }
  })

  it('enforces external broker account ownership across unbound local accounts after peer sync', async () => {
    const { a, b, send } = pair()
    expect((await a.book(buy(both))).count).toBe(1)
    send(a, b)
    b.reopen()

    // Peer B creates a SECOND unbound local account and attempts to import the same ibkr U700 statement
    const unboundAccount = b.portfolio.upsertAccount({
      name: 'Unbound Local Broker',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: b.portfolio.listGroups()[0].id
    })

    // Previewing U700 against the second unbound local account MUST fail with BROKER_IMPORT_OWNER_LOCKED
    await expect(b.preview(buy(both), 'ibkr', unboundAccount.id)).rejects.toMatchObject({
      code: 'BROKER_IMPORT_OWNER_LOCKED'
    })

    // Even if a preview was created BEFORE sync arrived, committing U700 on an unbound local account MUST also fail
    const { a: a2, b: b2, send: send2 } = pair()
    const unboundBeforeSync = b2.portfolio.upsertAccount({
      name: 'Pre-Sync Unbound Account',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: b2.portfolio.listGroups()[0].id
    })
    const stalePreviewCommit = await b2.preview(buy(both), 'ibkr', unboundBeforeSync.id)
    expect((await a2.book(buy(both))).count).toBe(1)
    send2(a2, b2)
    expect(() => stalePreviewCommit()).toThrow('BROKER_IMPORT_OWNER_LOCKED')
    b2.check(10, -100000)
  })
})
