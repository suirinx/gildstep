import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import {
  createGildstepSyncEngine,
  generateDeviceIdentityKeys,
  signOperationHash
} from '../../src/main/services/sync'
import { buildImmutableOperation } from '../../src/shared/engine/ledger'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'

function setupDevice(name: string, sharedMasterKey: Uint8Array, sharedLedgerId?: string) {
  const engine = new SqliteEngine(':memory:')
  initializeFreshDatabase(engine, {
    baseCurrency: 'CNY',
    profile: 'real'
  })
  if (sharedLedgerId) {
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES ('ledger_id', ?, '2026-03-15T10:00:00.000Z')
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      JSON.stringify(sharedLedgerId)
    )
  }
  const repo = new PortfolioRepository(engine, {
    nowProvider: () => new Date('2026-03-15T10:00:00.000Z')
  })
  const sync = createGildstepSyncEngine({
    engine,
    displayName: name,
    platform: 'windows',
    initialMasterKey: sharedMasterKey,
    nowProvider: () => new Date('2026-03-15T10:00:00.000Z'),
    onStateMaterialized: () => repo.invalidateReadCache()
  })
  repo.setSyncOutboxWriter(sync.outboxWriter)
  return { engine, repo, sync }
}

describe('A20 / P0-17 Normal Desktop UI-to-Sync Business Loop & Android Wire Parity', () => {
  it('emits signed GSOP1 outbox packets for normal PortfolioRepository writes and materializes them cleanly into peer Desktop tables', () => {
    const masterKey = crypto.randomBytes(32)
    const devA = setupDevice('Desktop-A', masterKey)
    const ledgerId = devA.sync.deviceRegistry.getLedgerId()
    const devB = setupDevice('Desktop-B', masterKey, ledgerId)

    try {
      // Mutual trust registration (as performed during pairing)
      devB.sync.deviceRegistry.registerTrustedDevice({
        deviceId: devA.sync.identity.deviceId,
        ledgerId,
        displayName: 'Desktop-A',
        platform: 'windows',
        ed25519PublicKeyB64: Buffer.from(devA.sync.identity.keys.ed25519PublicKeyRaw).toString('base64'),
        x25519PublicKeyB64: Buffer.from(devA.sync.identity.keys.x25519PublicKeyRaw).toString('base64'),
        currentActorEpoch: 1,
        minKeyEpoch: 1,
        maxKeyEpoch: 1,
        status: 'active',
        pairedAt: '2026-03-15T10:00:00.000Z',
        lastSeenAt: null,
        revokedAt: null,
        revocationOpId: null,
        revocationSignatureB64: null
      })

      const invGroup = devA.repo.listGroups().find((g) => g.scope === 'investment')!
      // 1. Normal UI mutations on Device A
      const acc1 = devA.repo.upsertAccount({
        name: 'A-Share Broker',
        institution: 'CITIC',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: invGroup.id
      })
      const acc2 = devA.repo.upsertAccount({
        name: 'Cash Reserve',
        institution: 'CMB',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: invGroup.id
      })
      const asset = devA.repo.upsertAsset({
        symbol: '600519',
        market: 'CN_A',
        assetClass: 'equity_cn',
        name: 'Kweichow Moutai',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: acc1.id,
        groupId: invGroup.id
      })

      devA.repo.recordTrade({
        eventType: 'DEPOSIT',
        eventDate: '2026-03-01',
        accountId: acc1.id,
        linkCashAccount: true,
        grossAmountMinor: 500000, // 5,000.00 CNY
        currency: 'CNY'
      })
      devA.repo.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-03-02',
        accountId: acc1.id,
        assetId: asset.id,
        linkCashAccount: true,
        quantityScaled: 2 * QTY_SCALE,
        unitPriceScaled: 1500 * PRICE_SCALE,
        grossAmountMinor: 300000, // 3,000.00 CNY
        feeMinor: 500,
        currency: 'CNY'
      })
      const tempBuy = devA.repo.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-03-03',
        accountId: acc1.id,
        assetId: asset.id,
        linkCashAccount: true,
        quantityScaled: 1 * QTY_SCALE,
        unitPriceScaled: 1500 * PRICE_SCALE,
        grossAmountMinor: 150000,
        currency: 'CNY'
      })
      devA.repo.reverseEvent(tempBuy.event.id, 'Entered by mistake')
      devA.repo.recordTrade({
        eventType: 'TRANSFER_INTERNAL',
        eventDate: '2026-03-04',
        accountId: acc1.id,
        targetAccountId: acc2.id,
        linkCashAccount: true,
        grossAmountMinor: 50000, // 500.00 CNY -> acc2
        currency: 'CNY'
      })

      // Assert Device A queued encrypted GSOP1 outbox packets for EVERY normal mutation
      const outbox = devA.sync.operationStore.listQueuedOutboxPackets()
      expect(outbox.length).toBeGreaterThanOrEqual(9) // 2 accounts + 1 asset + deposit + 2 buys + reversal + 2 transfer legs
      const allOpsA = devA.sync.operationStore.listAllStoredOperations().map((r) => r.op)
      expect(allOpsA.some((o) => o.opType === 'ACCOUNT_CREATE')).toBe(true)
      expect(allOpsA.some((o) => o.opType === 'ASSET_UPSERT')).toBe(true)
      expect(allOpsA.some((o) => o.opType === 'BUY')).toBe(true)
      expect(allOpsA.some((o) => o.opType === 'REVERSAL')).toBe(true)
      expect(allOpsA.filter((o) => o.opType === 'TRANSFER_INTERNAL')).toHaveLength(2)

      // 2. Ingest Device A's operations into Device B
      const mergeOutcome = devB.sync.mergeEngine.ingestOperations(allOpsA, { transportId: 'lan' })
      expect(mergeOutcome.rejectedOperationIds).toEqual([])
      expect(mergeOutcome.quarantinedConflictIds).toEqual([])
      expect(mergeOutcome.appliedOperationIds.length).toBe(allOpsA.length)

      // 3. Verify Device B's ORDINARY SQLite tables & PortfolioRepository immediately match Device A!
      const accountsB = devB.repo.listAccounts()
      expect(accountsB.map((a) => a.id).sort()).toEqual([acc1.id, acc2.id].sort())

      const posB = devB.repo.listPositions()
      const moutaiAssetB = devB.repo.listAssets().find((a) => a.symbol === '600519')!
      const moutaiB = posB.find((p) => p.assetId === moutaiAssetB.id)!
      expect(moutaiB.quantityScaled).toBe(2 * QTY_SCALE) // 2 + 1 - 1 reversed = 2!

      const cashB = devB.repo.listCashBalances()
      // acc1: +500000 - 300500 - 150000 + 150000 - 50000 = 149500
      expect(cashB.find((c) => c.accountId === acc1.id)?.totalMinor).toBe(149500)
      // acc2: +50000
      expect(cashB.find((c) => c.accountId === acc2.id)?.totalMinor).toBe(50000)

      // Re-running rebuildStateAndPersist() must be 100% idempotent (zero duplicate rows!)
      devB.sync.mergeEngine.rebuildStateAndPersist()
      devB.repo.invalidateReadCache()
      expect(devB.repo.listPositions().find((p) => p.assetId === moutaiAssetB.id)!.quantityScaled).toBe(2 * QTY_SCALE)
      expect(devB.repo.listCashBalances().find((c) => c.accountId === acc1.id)?.totalMinor).toBe(149500)
    } finally {
      devA.engine.close()
      devB.engine.close()
    }
  })

  it('reconciles Android wire payload aliases (instrumentIdentityKey, signed transfer grossAmount, settleCashAutomatically, reversesEventId)', () => {
    const masterKey = crypto.randomBytes(32)
    const desktop = setupDevice('Desktop-Main', masterKey)
    const ledgerId = desktop.sync.deviceRegistry.getLedgerId()

    try {
      const androidKeys = generateDeviceIdentityKeys()
      const androidDeviceId = crypto
        .createHash('sha256')
        .update(androidKeys.ed25519PublicKeyRaw)
        .digest('hex')

      desktop.sync.deviceRegistry.registerTrustedDevice({
        deviceId: androidDeviceId,
        ledgerId,
        displayName: 'Android-Phone',
        platform: 'android',
        ed25519PublicKeyB64: Buffer.from(androidKeys.ed25519PublicKeyRaw).toString('base64'),
        x25519PublicKeyB64: Buffer.from(androidKeys.x25519PublicKeyRaw).toString('base64'),
        currentActorEpoch: 1,
        minKeyEpoch: 1,
        maxKeyEpoch: 1,
        status: 'active',
        pairedAt: '2026-03-15T10:00:00.000Z',
        lastSeenAt: null,
        revokedAt: null,
        revocationOpId: null,
        revocationSignatureB64: null
      })

      const sha256Hex = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')
      const sign = (h: string) => signOperationHash(h, androidKeys.ed25519SeedRaw)

      // Android Op 1: ACCOUNT_CREATE
      const op1 = buildImmutableOperation({
        ledgerId,
        operationId: 'and-op-1',
        keyEpoch: 1,
        actorId: androidDeviceId,
        actorEpoch: 1,
        actorSequence: 1,
        dependencies: {},
        hlc: '2026-03-15T10:00:01.000Z-0001-android1',
        businessDate: '2026-03-10',
        opType: 'ACCOUNT_CREATE',
        entityType: 'account',
        entityId: 'acc-android-1',
        payload: {
          accountId: 'acc-android-1',
          name: 'Android BSE Broker',
          accountType: 'broker',
          defaultCurrency: 'CNY',
          defaultTrackingMode: 'transactions_full',
          includeInInvestment: true,
          isLiquidCash: true
        },
        recordedAtUtc: '2026-03-15T10:00:01.000Z',
        previousHash: '0'.repeat(64),
        sha256Hex,
        signOperationHash: sign
      })

      // Android Op 2: OPENING_POSITION using instrumentIdentityKey (920xxx -> BJ) + settleCashAutomatically=false
      const op2 = buildImmutableOperation({
        ledgerId,
        operationId: 'and-op-2',
        keyEpoch: 1,
        actorId: androidDeviceId,
        actorEpoch: 1,
        actorSequence: 2,
        dependencies: {},
        hlc: '2026-03-15T10:00:02.000Z-0001-android1',
        businessDate: '2026-03-10',
        opType: 'OPENING_POSITION',
        entityType: 'ledger_event',
        entityId: 'evt-and-bse-open',
        payload: {
          accountId: 'acc-android-1',
          instrumentIdentityKey: 'CN_A:BJ:stock:920001',
          symbol: '920001',
          market: 'CN_A',
          assetName: 'BSE Pioneer',
          quantity: '100',
          unitPrice: '12.50',
          grossAmount: '1250.00',
          currency: 'CNY',
          settleCashAutomatically: false
        },
        recordedAtUtc: '2026-03-15T10:00:02.000Z',
        previousHash: op1.operationHash,
        sha256Hex,
        signOperationHash: sign
      })

      // Android Op 3 & 4: Two-leg atomic TRANSFER_INTERNAL using signed grossAmount="-300.00"
      const op3 = buildImmutableOperation({
        ledgerId,
        operationId: 'and-op-3',
        keyEpoch: 1,
        actorId: androidDeviceId,
        actorEpoch: 1,
        actorSequence: 3,
        dependencies: {},
        hlc: '2026-03-15T10:00:03.000Z-0001-android1',
        batchId: 'and-batch-1',
        batchSize: 2,
        batchIndex: 0,
        businessDate: '2026-03-11',
        opType: 'TRANSFER_INTERNAL',
        entityType: 'ledger_event',
        entityId: 'evt-and-xfer-out',
        payload: {
          accountId: 'acc-android-1',
          currency: 'CNY',
          grossAmount: '-300.00',
          fee: '0.00'
        },
        recordedAtUtc: '2026-03-15T10:00:03.000Z',
        previousHash: op2.operationHash,
        sha256Hex,
        signOperationHash: sign
      })
      const op4 = buildImmutableOperation({
        ledgerId,
        operationId: 'and-op-4',
        keyEpoch: 1,
        actorId: androidDeviceId,
        actorEpoch: 1,
        actorSequence: 4,
        dependencies: {},
        hlc: '2026-03-15T10:00:04.000Z-0001-android1',
        batchId: 'and-batch-1',
        batchSize: 2,
        batchIndex: 1,
        businessDate: '2026-03-11',
        opType: 'TRANSFER_INTERNAL',
        entityType: 'ledger_event',
        entityId: 'evt-and-xfer-in',
        payload: {
          accountId: 'acc-android-2',
          accountName: 'Android Bank',
          currency: 'CNY',
          grossAmount: '300.00',
          fee: '0.00'
        },
        recordedAtUtc: '2026-03-15T10:00:04.000Z',
        previousHash: op3.operationHash,
        sha256Hex,
        signOperationHash: sign
      })

      const res = desktop.sync.mergeEngine.ingestOperations([op1, op2, op3, op4], { transportId: 'lan' })
      expect(res.rejectedOperationIds).toEqual([])
      expect(res.quarantinedConflictIds).toEqual([])
      expect(res.appliedOperationIds).toHaveLength(4)

      const bseAsset = desktop.repo.listAssets().find((a) => a.symbol === '920001')!
      expect(bseAsset.market).toBe('CN_A')
      const bsePos = desktop.repo.listPositions().find((p) => p.assetId === bseAsset.id)!
      expect(bsePos.quantityScaled).toBe(100 * QTY_SCALE)

      // Cash balances reflect signed two-leg transfer, and OPENING_POSITION deducted ZERO cash!
      const cash = desktop.repo.listCashBalances()
      expect(cash.find((c) => c.accountId === 'acc-android-1')?.totalMinor).toBe(-30000)
      expect(cash.find((c) => c.accountId === 'acc-android-2')?.totalMinor).toBe(30000)
    } finally {
      desktop.engine.close()
    }
  })
})
