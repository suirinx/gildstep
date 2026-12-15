import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase, readDatabaseMetadata } from '../../src/main/db/migrations'
import { META_KEYS } from '../../src/main/db/schema'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import { CURRENT_SCHEMA_VERSION, RULES_VERSION, SYNC_PROTOCOL_VERSION } from '../../src/shared/types/domain'

const tempDirs: string[] = []

function createTempDb(): { engine: SqliteEngine; repo: PortfolioRepository; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-task4-'))
  tempDirs.push(dir)
  const dbPath = path.join(dir, 'gildstep.db')
  const engine = new SqliteEngine(dbPath)
  initializeFreshDatabase(engine, {
    profile: 'real',
    baseCurrency: 'CNY',
    nowIso: '2026-12-16T00:00:00.000Z'
  })
  const repo = new PortfolioRepository(engine, {
    nowProvider: () => new Date('2026-12-16T04:00:00.000Z')
  })
  return { engine, repo, dbPath }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Task 4: Canonical schemaVersion = 1 & Immutable Ledger Operations (P1-01 & P1-02)', () => {
  it('initializes fresh DB with schemaVersion=1, syncProtocolVersion=1, rulesVersion=1, ledgerId, and all v1 tables', () => {
    const { engine } = createTempDb()
    try {
      expect(CURRENT_SCHEMA_VERSION).toBe(1)
      expect(SYNC_PROTOCOL_VERSION).toBe(1)
      expect(RULES_VERSION).toBe(1)

      const meta = readDatabaseMetadata(engine)
      expect(meta.appId).toBe('io.github.suirinx.gildstep')
      expect(meta.schemaVersion).toBe(1)

      const ledgerIdRow = engine.get<{ value_json: string }>(
        'SELECT value_json FROM app_meta WHERE key = ?',
        META_KEYS.LEDGER_ID
      )
      expect(ledgerIdRow).toBeTruthy()
      const ledgerId = JSON.parse(ledgerIdRow!.value_json) as string
      expect(ledgerId).toMatch(/^[a-f0-9]{64}$/)

      const tables = engine
        .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map((r) => r.name)
      for (const required of [
        'accounts',
        'instruments',
        'ledger_operations',
        'ledger_events',
        'position_entries',
        'cash_entries',
        'corporate_actions',
        'holdings_snapshots',
        'cash_checkpoints',
        'reconciliation_locks',
        'fund_disclosures',
        'rebalance_targets',
        'csv_import_presets',
        'tags',
        'entity_tags',
        'sync_outbox',
        'sync_inbox',
        'sync_cursors',
        'sync_conflicts',
        'trusted_devices',
        'vault_key_ring'
      ]) {
        expect(tables, `Missing table ${required}`).toContain(required)
      }
    } finally {
      engine.close()
    }
  })

  it('persists and round-trips accounts.default_tracking_mode across all 3 modes (P1-02)', () => {
    const { engine, repo } = createTempDb()
    try {
      const a1 = repo.upsertAccount({
        name: '活期银行卡',
        institution: '招商银行',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'balance_only',
        isLiquidCash: true,
        includeInInvestment: false,
        groupId: 'grp-default-invest'
      })
      const a2 = repo.upsertAccount({
        name: '场外基金平台',
        institution: '天天基金',
        accountType: 'fund_platform',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'holdings_snapshot',
        isLiquidCash: false,
        includeInInvestment: true,
        groupId: 'grp-default-invest'
      })
      const a3 = repo.upsertAccount({
        name: '主证券户',
        institution: '华泰证券',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'transactions_full',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-default-invest'
      })

      expect(a1.defaultTrackingMode).toBe('balance_only')
      expect(a2.defaultTrackingMode).toBe('holdings_snapshot')
      expect(a3.defaultTrackingMode).toBe('transactions_full')

      // Update tracking mode and verify DB persistence
      const updated = repo.upsertAccount({
        ...a2,
        defaultTrackingMode: 'transactions_full'
      })
      expect(updated.defaultTrackingMode).toBe('transactions_full')
      expect(repo.getAccountById(a2.id)?.defaultTrackingMode).toBe('transactions_full')
      expect(repo.listAccounts().find((a) => a.id === a1.id)?.defaultTrackingMode).toBe(
        'balance_only'
      )
    } finally {
      engine.close()
    }
  })

  it('records atomic 2-leg batchId transfers, immutable corporate_actions splits without mutating historical rows, and CRDT entity tags (P1-01)', () => {
    const { engine, repo } = createTempDb()
    try {
      const accA = repo.upsertAccount({
        name: 'Broker A',
        institution: 'BrokerA',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'transactions_full',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-default-invest'
      })
      const accB = repo.upsertAccount({
        name: 'Broker B',
        institution: 'BrokerB',
        accountType: 'broker',
        defaultCurrency: 'USD',
        defaultTrackingMode: 'transactions_full',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'grp-default-invest'
      })

      // 1. Atomic 2-leg cross-currency transfer using shared batchId
      const transfer = repo.recordAtomicTransfer({
        businessDate: '2026-03-10',
        sourceAccountId: accA.id,
        targetAccountId: accB.id,
        sourceCurrency: 'CNY',
        sourceAmountMinor: 720_000, // 7200.00 CNY
        targetCurrency: 'USD',
        targetAmountMinor: 100_000, // 1000.00 USD
        txFxRateMicros: 7_200_000,
        note: 'FX transfer to USD broker'
      })
      expect(transfer.batchId).toBeTruthy()
      expect(transfer.operations).toHaveLength(2)
      expect(transfer.operations[0].batchSize).toBe(2)
      expect(transfer.operations[0].batchIndex).toBe(0)
      expect(transfer.operations[1].batchSize).toBe(2)
      expect(transfer.operations[1].batchIndex).toBe(1)
      expect(transfer.operations[0].batchId).toBe(transfer.batchId)
      expect(transfer.operations[1].batchId).toBe(transfer.batchId)
      expect(transfer.operations[1].previousHash).toBe(transfer.operations[0].operationHash)

      const persistedBatchOps = engine.all<{ batch_id: string; batch_size: number; batch_index: number }>(
        'SELECT batch_id, batch_size, batch_index FROM ledger_operations WHERE batch_id = ? ORDER BY batch_index ASC',
        transfer.batchId
      )
      expect(persistedBatchOps).toHaveLength(2)

      // 2. Same-day trades do NOT use local MAX+1 seq_in_day auto-increment
      const asset = repo.upsertAsset({
        symbol: '920001',
        market: 'CN_A',
        assetClass: 'equity_cn',
        name: '北交所测试股',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        accountId: accA.id,
        includeInInvestment: true
      })

      const buy1 = repo.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-03-11',
        accountId: accA.id,
        assetId: asset.id,
        linkCashAccount: true,
        quantityScaled: 10_000_000_000,
        unitPriceScaled: 12_340_000,
        grossAmountMinor: 123_400,
        feeMinor: 0,
        taxMinor: 0,
        currency: 'CNY'
      })
      const buy2 = repo.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-03-11',
        accountId: accA.id,
        assetId: asset.id,
        linkCashAccount: true,
        quantityScaled: 5_000_000_000,
        unitPriceScaled: 12_500_000,
        grossAmountMinor: 62_500,
        feeMinor: 0,
        taxMinor: 0,
        currency: 'CNY'
      })
      // Neither auto-assigned an incrementing local MAX+1 sequence
      expect(buy1.event.seqInDay).toBe(0)
      expect(buy2.event.seqInDay).toBe(0)

      // 3. Immutable corporate_actions split does NOT mutate historical position_entries
      const beforeRows = engine.all<{ id: string; quantity_delta_scaled: number }>(
        'SELECT id, quantity_delta_scaled FROM position_entries WHERE asset_id = ? ORDER BY id ASC',
        asset.id
      )
      const splitAction = repo.recordCorporateActionSplit({
        assetId: asset.id,
        exDate: '2026-03-20',
        ratioNumerator: 2,
        ratioDenominator: 1,
        note: '2-for-1 split'
      })
      expect(splitAction.corporateAction.actionType).toBe('SPLIT')
      expect(splitAction.corporateAction.splitRatioMicros).toBe(2_000_000)

      // Original BUY rows remain 100% untouched (no in-place mutation!)
      const afterBuyRows = engine.all<{ id: string; quantity_delta_scaled: number }>(
        `SELECT id, quantity_delta_scaled FROM position_entries WHERE id IN (${beforeRows.map(() => '?').join(',')}) ORDER BY id ASC`,
        ...beforeRows.map((r) => r.id)
      )
      expect(afterBuyRows).toEqual(beforeRows)

      // 4. CRDT OR-Set tags via immutable TAG_ADD / TAG_REMOVE operations
      repo.addEntityTag('ledger_event', buy1.event.id, '长线核心')
      repo.addEntityTag('ledger_event', buy1.event.id, '北交所')
      expect(repo.listEntityTags('ledger_event', buy1.event.id)).toEqual(['北交所', '长线核心'])
      repo.removeEntityTag('ledger_event', buy1.event.id, '北交所')
      expect(repo.listEntityTags('ledger_event', buy1.event.id)).toEqual(['长线核心'])

      // 5. Opening holdings snapshot + overlap calibration preview
      const snap = repo.recordOpeningHoldingsSnapshot({
        accountId: accA.id,
        assetId: asset.id,
        asOfDate: '2026-06-01',
        quantityScaled: 20_000_000_000,
        costBasisMinor: 30_000_000,
        currency: 'CNY'
      })
      expect(snap.asOfDate).toBe('2026-06-01')

      const overlap = repo.previewBackfillOverlap(accA.id, asset.id, {
        opType: 'BUY',
        businessDate: '2026-05-15',
        quantityScaled: 8_000_000_000,
        grossAmountMinor: 11_500_000,
        feeMinor: 5_000,
        taxMinor: 0,
        currency: 'CNY'
      })
      expect(overlap).not.toBeNull()
      expect(overlap!.overlapDetected).toBe(true)
      expect(overlap!.calibratedResidualOpeningQtyScaled).toBe(12_000_000_000)
      expect(overlap!.calibratedResidualOpeningCostMinor).toBe(18_495_000)
    } finally {
      engine.close()
    }
  })
})
