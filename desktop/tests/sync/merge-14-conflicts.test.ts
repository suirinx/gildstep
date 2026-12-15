import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { META_KEYS } from '../../src/main/db/schema'
import {
  buildImmutableOperation,
  type ImmutableLedgerOperation
} from '../../src/shared/engine/ledger'
import {
  createGildstepSyncEngine,
  generateDeviceIdentityKeys,
  computeActorIdFromEd25519Pub,
  signOperationHash,
  type GildstepSyncEngineBundle
} from '../../src/main/services/sync'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sync-merge-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

interface DeviceFixture {
  name: string
  engine: SqliteEngine
  bundle: GildstepSyncEngineBundle
  emitOp: (input: {
    opType: string
    entityType: string
    entityId: string
    businessDate: string
    payload: Record<string, unknown>
    batchId?: string | null
    batchSize?: number | null
    batchIndex?: number | null
    baseVersion?: string | null
    intradaySequence?: number | null
    extraDependencies?: Record<string, number>
  }) => ImmutableLedgerOperation
}

function createPairedDevicePair(sharedMasterKey = crypto.randomBytes(32)): {
  ledgerId: string
  devA: DeviceFixture
  devB: DeviceFixture
} {
  const ledgerId = crypto.randomBytes(32).toString('hex')
  const makeNode = (name: string, platform: 'windows' | 'android'): DeviceFixture => {
    const engine = new SqliteEngine(':memory:')
    initializeFreshDatabase(engine, { profile: 'real' })
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      META_KEYS.LEDGER_ID,
      JSON.stringify(ledgerId),
      new Date().toISOString()
    )
    const bundle = createGildstepSyncEngine({
      engine,
      displayName: name,
      platform,
      initialMasterKey: sharedMasterKey
    })
    return {
      name,
      engine,
      bundle,
      emitOp(input) {
        const op = bundle.operationStore.createSignedLocalOperation({
          ledgerId,
          actorId: bundle.identity.deviceId,
          actorEpoch: bundle.identity.actorEpoch,
          ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
          keyManager: bundle.keyManager,
          ...input
        })
        bundle.mergeEngine.rebuildStateAndPersist()
        return op
      }
    }
  }

  const devA = makeNode('Desktop-A', 'windows')
  const devB = makeNode('Android-B', 'android')

  // Cross-register permanent trusted device identities
  const recA = devA.bundle.deviceRegistry.getTrustedDevice(devA.bundle.identity.deviceId)!
  const recB = devB.bundle.deviceRegistry.getTrustedDevice(devB.bundle.identity.deviceId)!
  devA.bundle.deviceRegistry.registerTrustedDevice(recB)
  devB.bundle.deviceRegistry.registerTrustedDevice(recA)

  return { ledgerId, devA, devB }
}

describe('Task 11: MergeEngine — All 14 Conflict Rules, Bucket Quarantine, 5-State Cursors, Atomic batchId & Dual Vault', () => {
  it('Cases 1-4: independent trades auto-merge, multi-transport dupes dedup, identical brokerOrderId coalesces, mismatched brokerOrderId conflicts', () => {
    const { devA, devB } = createPairedDevicePair()

    // Case 1: Distinct trades on A and B auto-merge cleanly
    const buyA = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-1',
      businessDate: '2026-06-01',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519',
        quantity: '100',
        unitPrice: '1500.00',
        grossAmount: '150000.00',
        fee: '0.00',
        tax: '0.00',
        currency: 'CNY'
      }
    })
    const buyB = devB.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-2',
      businessDate: '2026-06-01',
      payload: {
        accountId: 'acc-1',
        instrumentId: '00700',
        quantity: '200',
        unitPrice: '350.00',
        grossAmount: '70000.00',
        fee: '0.00',
        tax: '0.00',
        currency: 'HKD'
      }
    })

    // Case 2: Multi-transport duplicate delivery (same op delivered twice)
    const first = devA.bundle.mergeEngine.ingestOperations([buyB], { transportId: 'lan' })
    const dup = devA.bundle.mergeEngine.ingestOperations([buyB], { transportId: 'google_drive' })
    expect(first.appliedOperationIds).toEqual([buyB.operationId])
    expect(dup.duplicateOperationIds).toEqual([buyB.operationId])

    devB.bundle.mergeEngine.ingestOperations([buyA], { transportId: 'tailscale' })
    const stateA = devA.bundle.mergeEngine.getLastEvaluatedState()
    const stateB = devB.bundle.mergeEngine.getLastEvaluatedState()
    expect(stateA.holdingsByBucket.get('position:acc-1:600519')?.quantityScaled).toBe(100_00000000n)
    expect(stateA.holdingsByBucket.get('position:acc-1:00700')?.quantityScaled).toBe(200_00000000n)
    expect(stateB.holdingsByBucket.get('position:acc-1:600519')?.quantityScaled).toBe(100_00000000n)
    expect(stateB.holdingsByBucket.get('position:acc-1:00700')?.quantityScaled).toBe(200_00000000n)

    // Case 3: Identical brokerOrderId + identical economic fact -> coalesced into ONE booking
    const brokerA = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-broker-a',
      businessDate: '2026-06-02',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'AAPL',
        institutionCode: 'IBKR',
        externalAccountRef: 'U12345',
        brokerOrderId: 'ORD-9001',
        quantity: '10',
        unitPrice: '200.00',
        grossAmount: '2000.00',
        fee: '1.00',
        tax: '0.00',
        currency: 'USD'
      }
    })
    const brokerB = devB.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-broker-b',
      businessDate: '2026-06-02',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'AAPL',
        institutionCode: 'IBKR',
        externalAccountRef: 'U12345',
        brokerOrderId: 'ORD-9001',
        quantity: '10',
        unitPrice: '200.00',
        grossAmount: '2000.00',
        fee: '1.00',
        tax: '0.00',
        currency: 'USD'
      }
    })
    devA.bundle.mergeEngine.ingestOperations([brokerB])
    devB.bundle.mergeEngine.ingestOperations([brokerA])
    // Must be 10 shares, NOT 20!
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().holdingsByBucket.get('position:acc-1:AAPL')?.quantityScaled
    ).toBe(10_00000000n)
    expect(
      devB.bundle.mergeEngine.getLastEvaluatedState().holdingsByBucket.get('position:acc-1:AAPL')?.quantityScaled
    ).toBe(10_00000000n)

    // Case 4: Same brokerOrderId with contradictory price -> broker_order_mismatch conflict
    const mismatchA = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-mm-a',
      businessDate: '2026-06-03',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'MSFT',
        institutionCode: 'IBKR',
        externalAccountRef: 'U12345',
        brokerOrderId: 'ORD-CONFLICT',
        quantity: '5',
        unitPrice: '400.00',
        grossAmount: '2000.00',
        currency: 'USD'
      }
    })
    const mismatchB = devB.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-mm-b',
      businessDate: '2026-06-03',
      payload: {
        accountId: 'acc-1',
        instrumentId: 'MSFT',
        institutionCode: 'IBKR',
        externalAccountRef: 'U12345',
        brokerOrderId: 'ORD-CONFLICT',
        quantity: '6',
        unitPrice: '405.00',
        grossAmount: '2430.00',
        currency: 'USD'
      }
    })
    devA.bundle.mergeEngine.ingestOperations([mismatchB])
    devB.bundle.mergeEngine.ingestOperations([mismatchA])
    const mmConflicts = devA.bundle.conflictResolver.listConflicts({ status: 'open' })
    expect(mmConflicts.some((c) => c.conflictKind === 'broker_order_mismatch')).toBe(true)

    devA.engine.close()
    devB.engine.close()
  })

  it('Cases 5-8: non-core auto-merge, concurrent economic edit baseline rollback, edit-vs-reversal quarantine, double reversal idempotency', () => {
    const { devA, devB } = createPairedDevicePair()

    // Base tx synced to both devices
    const baseTx = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-base',
      businessDate: '2026-06-01',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519',
        quantity: '10',
        unitPrice: '1500.00',
        grossAmount: '15000.00',
        currency: 'CNY',
        note: 'initial'
      }
    })
    devB.bundle.mergeEngine.ingestOperations([baseTx])

    // Case 5: Disjoint non-core edits (note on A, tag on B) auto-merge cleanly
    const noteEdit = devA.emitOp({
      opType: 'EDIT_NON_ECONOMIC',
      entityType: 'ledger_event',
      entityId: 'tx-base',
      businessDate: '2026-06-01',
      payload: { targetEntityId: 'tx-base', note: 'updated note from A' }
    })
    const tagAdd = devB.emitOp({
      opType: 'TAG_ADD',
      entityType: 'ledger_event',
      entityId: 'tx-base',
      businessDate: '2026-06-01',
      payload: { entityType: 'ledger_event', entityId: 'tx-base', tagId: 'core-holding' }
    })
    devA.bundle.mergeEngine.ingestOperations([tagAdd])
    devB.bundle.mergeEngine.ingestOperations([noteEdit])
    expect(devA.bundle.conflictResolver.listConflicts({ status: 'open' })).toHaveLength(0)
    expect(devA.bundle.mergeEngine.getLastEvaluatedState().transactionsByEntity.get('tx-base')?.payload.note).toBe(
      'updated note from A'
    )
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().tagsByEntity.get('ledger_event:tx-base')?.has('core-holding')
    ).toBe(true)

    // Case 6: Concurrent core economic edits -> quarantine & roll back to common baseline (10 shares)
    const editA = devA.emitOp({
      opType: 'EDIT_ECONOMIC',
      entityType: 'ledger_event',
      entityId: 'tx-base',
      businessDate: '2026-06-01',
      baseVersion: baseTx.operationHash,
      payload: { targetEntityId: 'tx-base', quantity: '12', grossAmount: '18000.00', currency: 'CNY' }
    })
    const editB = devB.emitOp({
      opType: 'EDIT_ECONOMIC',
      entityType: 'ledger_event',
      entityId: 'tx-base',
      businessDate: '2026-06-01',
      baseVersion: baseTx.operationHash,
      payload: { targetEntityId: 'tx-base', quantity: '15', grossAmount: '22500.00', currency: 'CNY' }
    })
    devA.bundle.mergeEngine.ingestOperations([editB])
    devB.bundle.mergeEngine.ingestOperations([editA])

    const c6A = devA.bundle.conflictResolver
      .listConflicts({ status: 'open' })
      .find((c) => c.conflictKind === 'concurrent_economic_edit')!
    expect(c6A).toBeDefined()
    expect(c6A.localCommittedImpacted).toBe(true)
    // Both devices converge to common baseline (10 shares) regardless of arrival order!
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().holdingsByBucket.get('position:acc-1:600519')?.quantityScaled
    ).toBe(10_00000000n)
    expect(
      devB.bundle.mergeEngine.getLastEvaluatedState().holdingsByBucket.get('position:acc-1:600519')?.quantityScaled
    ).toBe(10_00000000n)

    // Test CONFLICT_RESOLVE divergent resolution escalation!
    const resA = devA.bundle.conflictResolver.resolveConflict({
      conflictId: c6A.conflictId,
      action: 'keep_specific_ops',
      winningOpIds: [editA.operationId]
    })
    const resB = devB.bundle.conflictResolver.resolveConflict({
      conflictId: c6A.conflictId,
      action: 'keep_specific_ops',
      winningOpIds: [editB.operationId]
    })
    devA.bundle.mergeEngine.ingestOperations([resB])
    devB.bundle.mergeEngine.ingestOperations([resA])
    const escalated = devA.bundle.conflictResolver
      .listConflicts()
      .find((c) => c.conflictId === c6A.conflictId)
    expect(escalated?.status).toBe('escalated')
    expect(escalated?.conflictKind).toBe('divergent_conflict_resolution')

    // Case 7: Edit vs Reversal on a second tx
    const tx7 = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-7',
      businessDate: '2026-06-02',
      payload: {
        accountId: 'acc-1',
        instrumentId: '00700',
        quantity: '50',
        unitPrice: '300.00',
        grossAmount: '15000.00',
        currency: 'HKD'
      }
    })
    devB.bundle.mergeEngine.ingestOperations([tx7])
    const edit7 = devA.emitOp({
      opType: 'EDIT_ECONOMIC',
      entityType: 'ledger_event',
      entityId: 'tx-7',
      businessDate: '2026-06-02',
      payload: { targetEntityId: 'tx-7', quantity: '60', grossAmount: '18000.00', currency: 'HKD' }
    })
    const rev7 = devB.emitOp({
      opType: 'REVERSAL',
      entityType: 'ledger_event',
      entityId: 'tx-7',
      businessDate: '2026-06-02',
      payload: { reversesEntityId: 'tx-7' }
    })
    devA.bundle.mergeEngine.ingestOperations([rev7])
    devB.bundle.mergeEngine.ingestOperations([edit7])
    expect(
      devA.bundle.conflictResolver.listConflicts({ status: 'open' }).some((c) => c.conflictKind === 'edit_vs_reversal')
    ).toBe(true)

    // Case 8: Concurrent duplicate reversals take effect STRICTLY ONCE (Gate #10)
    const tx8 = devA.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'tx-8',
      businessDate: '2026-06-03',
      payload: { accountId: 'acc-cash', grossAmount: '5000.00', currency: 'CNY' }
    })
    devB.bundle.mergeEngine.ingestOperations([tx8])
    const rev8A = devA.emitOp({
      opType: 'REVERSAL',
      entityType: 'ledger_event',
      entityId: 'tx-8',
      businessDate: '2026-06-03',
      payload: { reversesEntityId: 'tx-8' }
    })
    const rev8B = devB.emitOp({
      opType: 'REVERSAL',
      entityType: 'ledger_event',
      entityId: 'tx-8',
      businessDate: '2026-06-03',
      payload: { reversesEntityId: 'tx-8' }
    })
    devA.bundle.mergeEngine.ingestOperations([rev8B])
    devB.bundle.mergeEngine.ingestOperations([rev8A])
    // Cash balance is 0 (reversed once), NOT -5000!
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-cash:CNY')?.balanceMinor ?? 0n
    ).toBe(0n)
    expect(
      devB.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-cash:CNY')?.balanceMinor ?? 0n
    ).toBe(0n)

    devA.engine.close()
    devB.engine.close()
  })

  it('Cases 9-14: concurrent oversell bucket-scoped quarantine, archived account write, CRDT OR-Set, lock violation, unknown opType & tampering', () => {
    const { ledgerId, devA, devB } = createPairedDevicePair()

    // Initial holdings in TWO independent buckets: 600519 (100 shares) and 00700 (200 shares)
    const initA = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-init-600519',
      businessDate: '2026-06-01',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519',
        quantity: '100',
        unitPrice: '1500.00',
        grossAmount: '150000.00',
        currency: 'CNY'
      }
    })
    const initB = devA.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-init-00700',
      businessDate: '2026-06-01',
      payload: {
        accountId: 'acc-1',
        instrumentId: '00700',
        quantity: '200',
        unitPrice: '300.00',
        grossAmount: '60000.00',
        currency: 'HKD'
      }
    })
    devB.bundle.mergeEngine.ingestOperations([initA, initB])

    // Case 9: Offline Device A sells 70 of 600519 AND Offline Device B sells 60 of 600519 (130 > 100!)
    // Also Device B buys +50 of unrelated 00700 to prove bucket-scoped quarantine isolation!
    const sellA = devA.emitOp({
      opType: 'SELL',
      entityType: 'ledger_event',
      entityId: 'tx-sell-a',
      businessDate: '2026-06-02',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519',
        quantity: '70',
        unitPrice: '1600.00',
        grossAmount: '112000.00',
        currency: 'CNY'
      }
    })
    const sellB = devB.emitOp({
      opType: 'SELL',
      entityType: 'ledger_event',
      entityId: 'tx-sell-b',
      businessDate: '2026-06-02',
      payload: {
        accountId: 'acc-1',
        instrumentId: '600519',
        quantity: '60',
        unitPrice: '1610.00',
        grossAmount: '96600.00',
        currency: 'CNY'
      }
    })
    const buyUnrelated = devB.emitOp({
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'tx-unrelated-00700',
      businessDate: '2026-06-02',
      payload: {
        accountId: 'acc-1',
        instrumentId: '00700',
        quantity: '50',
        unitPrice: '310.00',
        grossAmount: '15500.00',
        currency: 'HKD'
      }
    })

    devA.bundle.mergeEngine.ingestOperations([sellB, buyUnrelated])
    devB.bundle.mergeEngine.ingestOperations([sellA])

    const stA = devA.bundle.mergeEngine.getLastEvaluatedState()
    const stB = devB.bundle.mergeEngine.getLastEvaluatedState()
    // Bucket 600519 is quarantined at common baseline (100 shares, NEVER negative, NEVER clamped to 0!)
    expect(stA.holdingsByBucket.get('position:acc-1:600519')?.quarantined).toBe(true)
    expect(stA.holdingsByBucket.get('position:acc-1:600519')?.quantityScaled).toBe(100_00000000n)
    expect(stB.holdingsByBucket.get('position:acc-1:600519')?.quantityScaled).toBe(100_00000000n)
    // Both original sell ops are preserved in ledger_operations!
    expect(devA.bundle.operationStore.getOperationById(sellA.operationId)).not.toBeNull()
    expect(devA.bundle.operationStore.getOperationById(sellB.operationId)).not.toBeNull()
    // Unrelated bucket 00700 is NOT frozen and reflects 250 shares!
    expect(stA.holdingsByBucket.get('position:acc-1:00700')?.quarantined).toBe(false)
    expect(stA.holdingsByBucket.get('position:acc-1:00700')?.quantityScaled).toBe(250_00000000n)

    // Case 10: Archived account write -> preserves trade, raises archived_account_write
    const archA = devA.emitOp({
      opType: 'ACCOUNT_ARCHIVE',
      entityType: 'account',
      entityId: 'acc-old',
      businessDate: '2026-06-05',
      payload: { accountId: 'acc-old' }
    })
    const writeOldB = devB.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'tx-on-archived',
      businessDate: '2026-06-05',
      payload: { accountId: 'acc-old', grossAmount: '100.00', currency: 'CNY' }
    })
    devA.bundle.mergeEngine.ingestOperations([writeOldB])
    devB.bundle.mergeEngine.ingestOperations([archA])
    expect(
      devA.bundle.conflictResolver
        .listConflicts({ status: 'open' })
        .some((c) => c.conflictKind === 'archived_account_write')
    ).toBe(true)
    expect(devA.bundle.operationStore.getOperationById(writeOldB.operationId)).not.toBeNull()

    // Case 11: Watchlist CRDT OR-Set (concurrent add vs remove -> add wins!)
    const wlAdd1 = devA.emitOp({
      opType: 'WATCHLIST_ADD',
      entityType: 'watchlist_item',
      entityId: 'NVDA',
      businessDate: '2026-06-06',
      payload: { symbol: 'NVDA' }
    })
    devB.bundle.mergeEngine.ingestOperations([wlAdd1])
    const wlRemoveB = devB.emitOp({
      opType: 'WATCHLIST_REMOVE',
      entityType: 'watchlist_item',
      entityId: 'NVDA',
      businessDate: '2026-06-06',
      payload: { symbol: 'NVDA', observedAddOpIds: [wlAdd1.operationId] }
    })
    const wlConcurrentAddA = devA.emitOp({
      opType: 'WATCHLIST_ADD',
      entityType: 'watchlist_item',
      entityId: 'NVDA',
      businessDate: '2026-06-06',
      payload: { symbol: 'NVDA' }
    })
    devA.bundle.mergeEngine.ingestOperations([wlRemoveB])
    devB.bundle.mergeEngine.ingestOperations([wlConcurrentAddA])
    expect(devA.bundle.mergeEngine.getLastEvaluatedState().watchlistItems.has('NVDA')).toBe(true)
    expect(devB.bundle.mergeEngine.getLastEvaluatedState().watchlistItems.has('NVDA')).toBe(true)

    // Case 12: Reconciliation lock violation (backdated write <= locked_through_date)
    const lockOp = devA.emitOp({
      opType: 'RECONCILIATION_LOCK_SET',
      entityType: 'reconciliation_lock',
      entityId: 'acc-locked',
      businessDate: '2026-06-30',
      payload: { accountId: 'acc-locked', lockedThroughDate: '2026-05-31' }
    })
    const backdatedB = devB.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'tx-backdated',
      businessDate: '2026-05-15',
      payload: { accountId: 'acc-locked', grossAmount: '999.00', currency: 'CNY' }
    })
    devA.bundle.mergeEngine.ingestOperations([backdatedB])
    devB.bundle.mergeEngine.ingestOperations([lockOp])
    expect(
      devA.bundle.conflictResolver
        .listConflicts({ status: 'open' })
        .some((c) => c.conflictKind === 'reconciliation_lock_violation')
    ).toBe(true)

    // Case 13: Unknown future opType quarantined without polluting ledger
    const headB = devB.bundle.operationStore.getActorHead(
      devB.bundle.identity.deviceId,
      devB.bundle.identity.actorEpoch
    )
    const futureOp = buildImmutableOperation({
      ledgerId,
      operationId: crypto.randomUUID(),
      keyEpoch: 1,
      actorId: devB.bundle.identity.deviceId,
      actorEpoch: devB.bundle.identity.actorEpoch,
      actorSequence: headB.lastSeq + 1,
      dependencies: {},
      hlc: devB.bundle.operationStore.nextHlc(devB.bundle.identity.deviceId),
      businessDate: '2026-06-10',
      opType: 'FUTURE_OPTION_ASSIGNMENT_V2',
      entityType: 'ledger_event',
      entityId: 'tx-future',
      payload: { accountId: 'acc-1', grossAmount: '500.00', currency: 'USD' },
      recordedAtUtc: new Date().toISOString(),
      previousHash: headB.lastHash,
      sha256Hex: (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex'),
      signOperationHash: (h) => signOperationHash(h, devB.bundle.identity.keys.ed25519PrivateKeyRaw)
    })
    const res13 = devA.bundle.mergeEngine.ingestOperations([futureOp])
    expect(res13.quarantinedConflictIds.length).toBe(1)
    expect(
      devA.bundle.conflictResolver
        .listConflicts({ status: 'open' })
        .some((c) => c.conflictKind === 'unknown_op_type')
    ).toBe(true)

    // Case 14: Same operationId with tampered digest -> operation_hash_tampering
    const tampered: ImmutableLedgerOperation = {
      ...sellB,
      payload: { ...sellB.payload, quantity: '9999' },
      operationHash: 'f'.repeat(64)
    }
    const res14 = devA.bundle.mergeEngine.ingestOperations([tampered])
    expect(res14.quarantinedConflictIds.length).toBe(1)
    expect(
      devA.bundle.conflictResolver
        .listConflicts({ status: 'open' })
        .some((c) => c.conflictKind === 'operation_hash_tampering')
    ).toBe(true)

    devA.engine.close()
    devB.engine.close()
  })

  it('5-state independent cursor gap (seq 1+2+4 missing 3 keeps appliedSeq=2) & atomic batchId transfer staging (Gate #11)', () => {
    const { devA, devB } = createPairedDevicePair()

    // Device B emits 4 sequential ops: op1, op2, op3 (batch leg 0), op4 (batch leg 1)
    const batchId = crypto.randomUUID()
    const op1 = devB.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'dep-1',
      businessDate: '2026-06-01',
      payload: { accountId: 'acc-src', grossAmount: '1000.00', currency: 'CNY' }
    })
    const op2 = devB.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'dep-2',
      businessDate: '2026-06-01',
      payload: { accountId: 'acc-src', grossAmount: '500.00', currency: 'CNY' }
    })
    const op3Leg0 = devB.emitOp({
      opType: 'TRANSFER_INTERNAL',
      entityType: 'ledger_event',
      entityId: 'xfer-out',
      businessDate: '2026-06-02',
      batchId,
      batchSize: 2,
      batchIndex: 0,
      payload: { accountId: 'acc-src', direction: 'out', grossAmount: '400.00', currency: 'CNY' }
    })
    const op4Leg1 = devB.emitOp({
      opType: 'TRANSFER_INTERNAL',
      entityType: 'ledger_event',
      entityId: 'xfer-in',
      businessDate: '2026-06-02',
      batchId,
      batchSize: 2,
      batchIndex: 1,
      payload: { accountId: 'acc-dst', direction: 'in', grossAmount: '400.00', currency: 'CNY' }
    })

    // Deliver op1, op2, and op4 (MISSING op3!) -> gap rule must keep appliedSeq = 2, receivedSeq = 4, pendingCount = 1!
    devA.bundle.mergeEngine.ingestOperations([op1, op2, op4Leg1], { transportId: 'google_drive' })
    const cursorGap = devA.bundle.operationStore.getCursor(
      'google_drive',
      devB.bundle.identity.deviceId,
      devB.bundle.identity.actorEpoch
    )!
    expect(cursorGap.receivedSeq).toBe(4)
    expect(cursorGap.appliedSeq).toBe(2)
    expect(cursorGap.pendingCount).toBe(1)
    // ZERO half-legged transfer distortion on acc-dst!
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-src:CNY')?.balanceMinor
    ).toBe(150000n)
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-dst:CNY')?.balanceMinor ?? 0n
    ).toBe(0n)

    // Now test half-batch arrival in-order: fresh device C gets op1, op2, op3Leg0 ONLY (disconnected before leg 1!)
    const { devA: devC } = createPairedDevicePair()
    const recB = devB.bundle.deviceRegistry.getTrustedDevice(devB.bundle.identity.deviceId)!
    devC.engine.run(
      `UPDATE app_meta SET value_json = ? WHERE key = ?`,
      JSON.stringify(devB.bundle.identity.ledgerId),
      META_KEYS.LEDGER_ID
    )
    devC.bundle.deviceRegistry.registerTrustedDevice(recB)
    devC.bundle.mergeEngine.ingestOperations([op1, op2, op3Leg0], { transportId: 'lan' })
    // Leg 0 MUST remain pending (INCOMPLETE_ATOMIC_BATCH) with ZERO cash deduction!
    expect(
      devC.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-src:CNY')?.balanceMinor
    ).toBe(150000n)

    // Deliver missing op3Leg0 to A -> BOTH legs commit atomically!
    devA.bundle.mergeEngine.ingestOperations([op3Leg0], { transportId: 'google_drive' })
    const cursorClosed = devA.bundle.operationStore.getCursor(
      'google_drive',
      devB.bundle.identity.deviceId,
      devB.bundle.identity.actorEpoch
    )!
    expect(cursorClosed.receivedSeq).toBe(4)
    expect(cursorClosed.appliedSeq).toBe(4)
    expect(cursorClosed.pendingCount).toBe(0)
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-src:CNY')?.balanceMinor
    ).toBe(110000n)
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-dst:CNY')?.balanceMinor
    ).toBe(40000n)

    devA.engine.close()
    devB.engine.close()
    devC.engine.close()
  })

  it('Full-history checkpoint ACK-gated pruning & Dual-Non-Empty Vault Safe Adoption mandatory double-backup', () => {
    const { devA, devB } = createPairedDevicePair()
    devA.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'dep-cp',
      businessDate: '2026-06-01',
      payload: { accountId: 'acc-1', grossAmount: '2500.00', currency: 'CNY' }
    })

    // Build checkpoint on A covering 2 remote chunks
    const cp = devA.bundle.checkpointService.buildFullHistoryCheckpoint({
      coveredChunkRefs: ['operations/chunk-1.bin', 'operations/chunk-2.bin'],
      localDeviceId: devA.bundle.identity.deviceId
    })

    // Only A has ACKed -> B is still active and has NOT ACKed -> pruning MUST be blocked!
    const pruneBefore = devA.bundle.checkpointService.evaluatePrunableChunks(cp.checkpointId)
    expect(pruneBefore.eligible).toBe(false)
    expect(pruneBefore.missingDeviceIds).toEqual([devB.bundle.identity.deviceId])

    // Once B ACKs checkpoint -> pruning becomes eligible!
    devA.bundle.operationStore.recordCheckpointAck(cp.checkpointId, devB.bundle.identity.deviceId)
    const pruneAfter = devA.bundle.checkpointService.evaluatePrunableChunks(cp.checkpointId)
    expect(pruneAfter.eligible).toBe(true)
    expect(pruneAfter.prunableChunkRefs).toEqual(['operations/chunk-1.bin', 'operations/chunk-2.bin'])

    // Freeze DB read-only -> pruning MUST immediately halt!
    devA.engine.freezeReadOnly()
    const pruneFrozen = devA.bundle.checkpointService.evaluatePrunableChunks(cp.checkpointId)
    expect(pruneFrozen.eligible).toBe(false)
    expect(pruneFrozen.reason).toBe('DB_FROZEN_READONLY')

    // Dual-non-empty vault safe adoption test (two independent non-empty ledgers!)
    const dir = createTempDir()
    const secondaryDbPath = path.join(dir, 'secondary.db')
    const secondaryEngine = new SqliteEngine(secondaryDbPath)
    initializeFreshDatabase(secondaryEngine, { profile: 'real' })
    const secBundle = createGildstepSyncEngine({
      engine: secondaryEngine,
      displayName: 'Secondary-Android',
      platform: 'android'
    })
    secBundle.operationStore.createSignedLocalOperation({
      ledgerId: secBundle.identity.ledgerId,
      actorId: secBundle.identity.deviceId,
      actorEpoch: secBundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: secBundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: secBundle.keyManager,
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'sec-dep-1',
      businessDate: '2026-06-04',
      payload: { accountId: 'acc-sec', grossAmount: '888.00', currency: 'CNY' }
    })

    const primarySummary = devA.bundle.recoveryService.summarizeLocalVault(devA.engine)
    const secondarySummary = secBundle.recoveryService.summarizeLocalVault(secondaryEngine)
    expect(
      secBundle.recoveryService.classifyVaultAdoption(secondarySummary, primarySummary)
    ).toBe('dual_non_empty_requires_choice')

    // Refuses to switch without BOTH .gsbackup and .csv backups!
    expect(() =>
      secBundle.recoveryService.adoptPrimaryVaultAfterDoubleBackup({
        engine: secondaryEngine,
        choice: {
          primaryLedgerId: devA.bundle.identity.ledgerId,
          secondaryBackupGsbackupPath: path.join(dir, 'missing.gsbackup'),
          secondaryBackupCsvPath: path.join(dir, 'missing.csv')
        },
        primaryKeyRing: [
          {
            keyEpoch: 1,
            masterKey: devA.bundle.keyManager.requireMasterKey(1),
            isActive: true
          }
        ],
        deviceRegistry: secBundle.deviceRegistry,
        checkpointService: secBundle.checkpointService,
        mergeEngine: secBundle.mergeEngine,
        keyManager: secBundle.keyManager,
        localDeviceId: secBundle.identity.deviceId,
        transportId: 'lan'
      })
    ).toThrow(/missing/i)

    // Export mandatory verified double backup (.gsbackup + .csv) and switch cleanly!
    const backupDir = path.join(dir, 'double-backup')
    const doubleBackup = secBundle.recoveryService.exportSecondaryVaultDoubleBackup({
      engine: secondaryEngine,
      passphrase: 'Recovery-Passphrase-2026!',
      outputDir: backupDir
    })
    expect(doubleBackup.verifiedReadBack).toBe(true)
    expect(fs.existsSync(doubleBackup.gsbackupPath)).toBe(true)
    expect(fs.existsSync(doubleBackup.csvPath)).toBe(true)
    expect(fs.readFileSync(doubleBackup.csvPath, 'utf8')).toContain('sec-dep-1')

    // Register devA's trusted device on secondary so checkpoint operations validate cleanly
    const recA = devA.bundle.deviceRegistry.getTrustedDevice(devA.bundle.identity.deviceId)!
    const adopted = secBundle.recoveryService.adoptPrimaryVaultAfterDoubleBackup({
      engine: secondaryEngine,
      choice: {
        primaryLedgerId: devA.bundle.identity.ledgerId,
        secondaryBackupGsbackupPath: doubleBackup.gsbackupPath,
        secondaryBackupCsvPath: doubleBackup.csvPath
      },
      primaryKeyRing: [
        {
          keyEpoch: 1,
          masterKey: devA.bundle.keyManager.requireMasterKey(1),
          isActive: true
        }
      ],
      deviceRegistry: secBundle.deviceRegistry,
      checkpointService: secBundle.checkpointService,
      mergeEngine: secBundle.mergeEngine,
      keyManager: secBundle.keyManager,
      localDeviceId: secBundle.identity.deviceId,
      transportId: 'lan'
    })
    expect(adopted.adoptedLedgerId).toBe(devA.bundle.identity.ledgerId)
    expect(adopted.newActorEpoch).toBe(2)

    // Replay primary checkpoint after registering primary device identity
    secBundle.deviceRegistry.registerTrustedDevice(recA)
    secBundle.checkpointService.applyCheckpointPacket({
      packetBytes: cp.packetBytes,
      mergeEngine: secBundle.mergeEngine,
      transportId: 'lan',
      localDeviceId: secBundle.identity.deviceId
    })
    expect(
      secBundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-1:CNY')?.balanceMinor
    ).toBe(250000n)

    // Also verify unused key generation helper import stays clean
    const extraKeys = generateDeviceIdentityKeys()
    expect(computeActorIdFromEd25519Pub(extraKeys.ed25519PublicKeyRaw)).toHaveLength(64)

    secondaryEngine.close()
    devA.engine.close()
    devB.engine.close()
  })

  it('Wire-interop: MergeEngine.ingestOperations() cleanly applies Kotlin wire JSON with explicit batchSize: null & batchIndex: null', () => {
    const { devA, devB } = createPairedDevicePair()

    const depositOp = devB.emitOp({
      opType: 'DEPOSIT',
      entityType: 'ledger_event',
      entityId: 'android-push-dep-1',
      businessDate: '2026-06-15',
      payload: {
        accountId: 'acc-1',
        grossAmount: '5432.10',
        currency: 'CNY'
      }
    })

    // Simulate Kotlin kotlinx.serialization (encodeDefaults = true) emitting `"batchSize": null, "batchIndex": null`
    const kotlinWireJson = JSON.parse(
      JSON.stringify({ ...depositOp, batchSize: null, batchIndex: null })
    ) as ImmutableLedgerOperation

    const outcome = devA.bundle.mergeEngine.ingestOperations([kotlinWireJson], {
      transportId: 'lan'
    })
    expect(outcome.appliedOperationIds).toEqual([depositOp.operationId])
    expect(outcome.quarantinedConflictIds).toEqual([])
    expect(outcome.rejectedOperationIds).toEqual([])
    expect(
      devA.bundle.mergeEngine.getLastEvaluatedState().cashByBucket.get('cash:acc-1:CNY')?.balanceMinor
    ).toBe(543210n)

    devA.engine.close()
    devB.engine.close()
  })
})
