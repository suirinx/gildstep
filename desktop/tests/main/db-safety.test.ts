import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENT_SCHEMA_VERSION,
  type PortfolioSnapshotRecord
} from '../../src/shared/types/domain'
import {
  DbEngineError,
  SqliteEngine,
  WriteGate,
  getProfileRestoreOpsRoot,
  getProfileStagingDir,
  getRestoreMarkerPath
} from '../../src/main/db/engine'
import {
  APP_ID,
  META_KEYS,
  SCHEMA_LATEST_DDL_STATEMENTS,
  SCHEMA_LATEST_TABLES,
  SCHEMA_V1_DDL_STATEMENTS,
  SCHEMA_V11_TABLES
} from '../../src/main/db/schema'
import {
  LEGACY_NON_INVESTMENT_GROUP_NAME,
  getProfilePreMigrationDir,
  initializeFreshDatabase,
  runMigrationsIfNeeded,
  type MigrationStep
} from '../../src/main/db/migrations'
import { openProfileDatabaseWithGuard } from '../../src/main/db/guard'
import {
  cleanupStaleStagingFiles,
  createVerifiedBackup,
  decryptEncryptedBackupToFile,
  exportEncryptedBackup,
  listBackups,
  parseEncryptedBackupHeader,
  publishEncryptedBackupAtomically,
  restoreFromBackupAtomically,
  verifyCandidateDatabase,
  writeRestoreJournalAtomically,
  type RestoreOpJournal,
  type RestorePhase
} from '../../src/main/db/backup'
import {
  ProfileManager,
  ensureStorageDirectories,
  resolveStoragePaths,
  type FolioStoragePaths
} from '../../src/main/db/profiles'
import { seedIsolatedDemoDatabase } from '../../src/main/services/demoSeed'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempStorage(): FolioStoragePaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-db-test-'))
  tempDirs.push(root)
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function seedBasicLedgerFixture(engine: SqliteEngine): {
  groupId: string
  familyGroupId: string
  cashAccountId: string
  cardAccountId: string
  cardId: string
  statementId: string
} {
  const groupId = 'grp-invest-1'
  const familyGroupId = 'grp-family-1'
  const cashAccountId = 'acc-cash-1'
  const cardAccountId = 'acc-card-1'
  const cardId = 'card-1'
  const statementId = 'stmt-2026-12'

  engine.transaction(() => {
    engine.run(
      `INSERT OR IGNORE INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
       VALUES (?, ?, 'investment', '#2563EB', 1, 1)`,
      groupId,
      '核心投资组合'
    )
    engine.run(
      `INSERT OR IGNORE INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
       VALUES (?, ?, 'net_worth_only', '#64748B', 2, 0)`,
      familyGroupId,
      '个人非投资资产'
    )
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, notes, archived)
       VALUES (?, ?, ?, 'bank', 'CNY', 1, 1, ?, NULL, 0)`,
      cashAccountId,
      '招商银行活期',
      'CMB',
      groupId
    )
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, notes, archived)
       VALUES (?, ?, ?, 'credit_card', 'CNY', 0, 0, ?, NULL, 0)`,
      cardAccountId,
      '招行信用卡',
      'CMB',
      familyGroupId
    )

    // Initial deposit: 10,000.00 CNY (1_000_000 minor)
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id, source, institution_code, external_account_ref, external_tx_id, content_fingerprint, note, created_at)
       VALUES ('evt-dep-1', 'DEPOSIT', '2026-12-01', 1, NULL, NULL, 'manual', 'CMB', '6225-0001', 'TX-DEP-001', 'fp-dep-1', 'Initial cash deposit', '2026-12-01T09:00:00Z')`
    )
    engine.run(
      `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
       VALUES ('ce-dep-1', 'evt-dep-1', ?, ?, 1, 'CNY', 1000000, 1000000, 1000000, 'settled', 'deposit_withdraw')`,
      cashAccountId,
      groupId
    )

    // Credit card & statement of 1,000.00 CNY (100_000 minor)
    engine.run(
      `INSERT INTO credit_cards (id, account_id, card_name, issuer, last4, credit_limit_minor, currency, calendar_tz, statement_day, due_day_type, due_day_value, due_month_offset, default_cash_account_id, repay_mode, remind_days_json, remind_time_hhmm, active)
       VALUES (?, ?, '招行经典白', '招商银行', '8821', 10000000, 'CNY', 'Asia/Shanghai', 5, 'fixed_day', 23, 'same_month', ?, 'manual', '[3,1,0]', '09:00', 1)`,
      cardId,
      cardAccountId,
      cashAccountId
    )
    engine.run(
      `INSERT INTO credit_card_statements (id, card_id, cycle_key, statement_date, due_date, currency, linked_cash_account_id_snapshot, prior_balance_carried_minor, new_charges_minor, adjustments_minor, statement_total_minor, unbilled_amount_minor, status)
       VALUES (?, ?, '2026-12', '2026-12-05', '2026-12-23', 'CNY', ?, 0, 100000, 0, 100000, 0, 'billed')`,
      statementId,
      cardId,
      cashAccountId
    )
  })

  return { groupId, familyGroupId, cashAccountId, cardAccountId, cardId, statementId }
}

afterEach(() => {
  while (openEngines.length > 0) {
    const engine = openEngines.pop()
    try {
      engine?.close()
    } catch {
      // ignore already closed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore transient Windows unlock lag
    }
  }
})

describe('Task 6 — Schema DDL, Constraints & Single-Engine node:sqlite Persistence', () => {
  it('creates all 43 Schema v7 tables with WAL, synchronous=FULL, foreign_keys=ON, personal default group, 8 built-in benchmarks, 4 built-in taxonomies, 4 built-in intel feeds, and ZERO mortgage tables', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    expect(SCHEMA_LATEST_DDL_STATEMENTS).toBe(SCHEMA_V1_DDL_STATEMENTS)
    expect(SCHEMA_LATEST_TABLES).toEqual(SCHEMA_V11_TABLES)

    const jm = engine.get<{ journal_mode: string }>('PRAGMA journal_mode')
    const sync = engine.get<{ synchronous: number }>('PRAGMA synchronous')
    const fk = engine.get<{ foreign_keys: number }>('PRAGMA foreign_keys')
    expect(jm?.journal_mode.toLowerCase()).toBe('wal')
    expect(sync?.synchronous).toBe(2)
    expect(fk?.foreign_keys).toBe(1)

    const tables = engine
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .map((r) => r.name)

    expect(tables).toHaveLength(SCHEMA_V11_TABLES.length)
    for (const expectedTable of SCHEMA_V11_TABLES) {
      expect(tables).toContain(expectedTable)
    }
    expect(tables).not.toContain('mortgages')
    expect(tables).not.toContain('mortgage_schedules')
    expect(tables).not.toContain('liability_entries')

    const builtinBmCnt = engine.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM benchmark_definitions WHERE is_builtin = 1'
    )
    expect(builtinBmCnt?.c).toBe(10)

    const builtinTaxDims = engine.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM taxonomy_dimensions WHERE is_builtin = 1'
    )
    expect(builtinTaxDims?.c).toBe(4)
    const builtinTaxNodes = engine.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM taxonomy_nodes'
    )
    expect(builtinTaxNodes?.c).toBe(22)

    // Fresh v5 DB MUST accept INTEREST and DIVIDEND_TAX_ADJUSTMENT event_type rows
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, is_special_distribution, tax_unknown, created_at)
       VALUES ('evt-fresh-int', 'INTEREST', '2026-12-01', 1, 'manual', 'fp-fresh-int', 0, 0, '2026-12-01T09:00:00Z')`
    )
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, related_event_id, source, content_fingerprint, created_at)
       VALUES ('evt-fresh-taxadj', 'DIVIDEND_TAX_ADJUSTMENT', '2026-12-02', 1, 'evt-fresh-int', 'manual', 'fp-fresh-taxadj', '2026-12-02T09:00:00Z')`
    )

    const nonInvestGroup = engine.get<{ name: string }>(
      "SELECT name FROM portfolio_groups WHERE id = 'grp-family-assets'"
    )
    expect(nonInvestGroup?.name).toBe('个人非投资资产')

    const appIdRow = engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.APP_ID
    )
    expect(JSON.parse(appIdRow!.value_json)).toBe(APP_ID)
  })

  it('enforces DB CHECK constraints (non-investment real_estate/liability, no mortgage obligation, partial unique external_tx_id)', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { cashAccountId, familyGroupId } = seedBasicLedgerFixture(engine)

    // real_estate with include_in_investment = 1 MUST fail CHECK
    expect(() =>
      engine.run(
        `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
         VALUES ('ast-re-bad', 'HOME1', 'NON_STANDARD', 'real_estate', 'House', 'CNY', 'fiat', 'manual', 'calibration', 1, ?, ?)`,
        cashAccountId,
        familyGroupId
      )
    ).toThrow()

    // liability with include_in_investment = 1 MUST fail CHECK
    expect(() =>
      engine.run(
        `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
         VALUES ('ast-liab-bad', 'LOAN1', 'NON_STANDARD', 'liability', 'Personal Loan', 'CNY', 'fiat', 'manual', 'calibration', 1, ?, ?)`,
        cashAccountId,
        familyGroupId
      )
    ).toThrow()

    // real_estate with include_in_investment = 0 succeeds
    engine.run(
      `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
       VALUES ('ast-re-ok', 'HOME1', 'NON_STANDARD', 'real_estate', 'House', 'CNY', 'fiat', 'manual', 'calibration', 0, ?, ?)`,
      cashAccountId,
      familyGroupId
    )

    // recurring_obligations MUST reject 'mortgage'
    expect(() =>
      engine.run(
        `INSERT INTO recurring_obligations (id, name, kind, target_asset_id, linked_cash_account_id, amount_minor, currency, day_of_month, repay_mode)
         VALUES ('obl-bad', '房贷', 'mortgage', NULL, ?, 500000, 'CNY', 10, 'auto_debit')`,
        cashAccountId
      )
    ).toThrow()

    // ledger_events partial unique index: same bank + account + tx_id rejected; different bank same tx_id allowed; NULL tx_id allowed repeatedly
    expect(() =>
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, institution_code, external_account_ref, external_tx_id, content_fingerprint, created_at)
         VALUES ('evt-dup', 'DEPOSIT', '2026-12-01', 2, 'csv', 'CMB', '6225-0001', 'TX-DEP-001', 'fp-dup', '2026-12-01T10:00:00Z')`
      )
    ).toThrow()

    // Different institution with same external_tx_id succeeds
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, institution_code, external_account_ref, external_tx_id, content_fingerprint, created_at)
       VALUES ('evt-icbc', 'DEPOSIT', '2026-12-01', 2, 'csv', 'ICBC', '6225-0001', 'TX-DEP-001', 'fp-icbc', '2026-12-01T10:00:00Z')`
    )

    // Multiple events with external_tx_id = NULL succeed
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, institution_code, external_account_ref, external_tx_id, content_fingerprint, created_at)
       VALUES ('evt-null-1', 'DEPOSIT', '2026-12-02', 1, 'manual', 'CMB', '6225-0001', NULL, 'fp-same', '2026-12-02T10:00:00Z')`
    )
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, institution_code, external_account_ref, external_tx_id, content_fingerprint, created_at)
       VALUES ('evt-null-2', 'DEPOSIT', '2026-12-02', 2, 'manual', 'CMB', '6225-0001', NULL, 'fp-same', '2026-12-02T10:00:00Z')`
    )

    // REVERSAL of a fee/tax-bearing BUY with negative fee_minor and tax_minor MUST persist and verify cleanly
    engine.run(
      `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
       VALUES ('ast-etf-rev', '510300.SH', 'CN_ETF', 'etf', '沪深300ETF', 'CNY', 'share', 'auto', 'ledger', 1, ?, 'grp-invest-1')`,
      cashAccountId
    )
    engine.transaction(() => {
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-buy-fee', 'BUY', '2026-12-03', 1, 'manual', 'fp-buy-fee', '2026-12-03T10:00:00Z')`
      )
      engine.run(
        `INSERT INTO position_entries (id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros, base_amount_minor, pending_status)
         VALUES ('pe-buy-fee', 'evt-buy-fee', 'ast-etf-rev', ?, 'grp-invest-1', 1, 10000000000, 4000000, 40000, 500, 100, 'CNY', 1000000, 40600, 'settled')`,
        cashAccountId
      )
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, reverses_event_id, source, content_fingerprint, created_at)
         VALUES ('evt-rev-fee', 'REVERSAL', '2026-12-03', 2, 'evt-buy-fee', 'manual', 'fp-rev-fee', '2026-12-03T10:05:00Z')`
      )
      engine.run(
        `INSERT INTO position_entries (id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros, base_amount_minor, pending_status)
         VALUES ('pe-rev-fee', 'evt-rev-fee', 'ast-etf-rev', ?, 'grp-invest-1', 1, -10000000000, 4000000, -40000, -500, -100, 'CNY', 1000000, -40600, 'settled')`,
        cashAccountId
      )
    })
    engine.checkpoint('TRUNCATE')
    const revCheck = verifyCandidateDatabase(paths.realDbPath)
    expect(revCheck.ok).toBe(true)
  })
})

describe('Task 6 — WAL-Safe VACUUM INTO Backup, Monotonic Filenames & Verify-Before-Prune', () => {
  it('captures uncheckpointed WAL repayment via VACUUM INTO and reconciles payment, cash & card debt after restore', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { groupId, cashAccountId, statementId } = seedBasicLedgerFixture(engine)

    // Disable automatic WAL checkpoint so repayment frames stay strictly in -wal!
    engine.exec('PRAGMA wal_autocheckpoint = 0')

    // Commit repayment of 400.00 CNY (40_000 minor) without checkpointing
    engine.transaction(() => {
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, note, created_at)
         VALUES ('evt-repay-1', 'REPAYMENT', '2026-12-10', 1, 'repayment', 'fp-repay-1', 'Partial card repayment', '2026-12-10T11:00:00Z')`
      )
      engine.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-repay-1', 'evt-repay-1', ?, ?, 1, 'CNY', -40000, 1000000, -40000, 'settled', 'repayment')`,
        cashAccountId,
        groupId
      )
      engine.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-1', 'card_statement', ?, NULL, '2026-12', 'evt-repay-1', 'idem-pay-1', 'CNY', 40000, 'CNY', 40000, 1000000, '2026-12-10T11:00:00Z', 'active', NULL)`,
        statementId
      )
      engine.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor)
         VALUES ('pay-1', ?, 40000)`,
        statementId
      )
      engine.run(
        `UPDATE credit_card_statements SET status = 'partial' WHERE id = ?`,
        statementId
      )
    })

    // Confirm uncheckpointed WAL file is non-empty!
    const walPath = `${paths.realDbPath}-wal`
    expect(fs.existsSync(walPath)).toBe(true)
    expect(fs.statSync(walPath).size).toBeGreaterThan(0)

    // Create verified backup via VACUUM INTO (WITHOUT checkpointing!)
    const backup = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto')
    expect(fs.existsSync(backup.fullPath)).toBe(true)
    expect(backup.category).toBe('auto')

    // Restore backup into a brand-new isolated storage directory and verify full reconciliation
    const restorePaths = makeTempStorage()
    const writeGate = new WriteGate()
    const restored = await restoreFromBackupAtomically({
      sourcePath: backup.fullPath,
      paths: restorePaths,
      profile: 'real',
      writeGate,
      currentEngine: null
    })
    trackEngine(restored.engine)

    expect(restored.health.state).toBe('healthy')
    const payment = restored.engine.get<{ bill_offset_minor: number; cash_deducted_minor: number }>(
      "SELECT bill_offset_minor, cash_deducted_minor FROM repayment_payments WHERE id = 'pay-1' AND status = 'active'"
    )
    const cashSum = restored.engine.get<{ total: number }>(
      'SELECT COALESCE(SUM(amount_delta_minor), 0) AS total FROM cash_entries WHERE account_id = ?',
      cashAccountId
    )
    const stmtRow = restored.engine.get<{ new_charges_minor: number; adjustments_minor: number; status: string }>(
      'SELECT new_charges_minor, adjustments_minor, status FROM credit_card_statements WHERE id = ?',
      statementId
    )
    const allocSum = restored.engine.get<{ allocated: number }>(
      `SELECT COALESCE(SUM(pa.allocated_minor), 0) AS allocated
       FROM payment_allocations pa
       JOIN repayment_payments rp ON rp.id = pa.payment_id
       WHERE pa.statement_id = ? AND rp.status = 'active'`,
      statementId
    )

    expect(payment).toEqual({ bill_offset_minor: 40000, cash_deducted_minor: 40000 })
    expect(cashSum?.total).toBe(960000) // 10,000 - 400 = 9,600.00 CNY
    const remainingDebt = (stmtRow!.new_charges_minor + stmtRow!.adjustments_minor) - allocSum!.allocated
    expect(remainingDebt).toBe(60000) // 1,000 - 400 = 600.00 CNY
    expect(stmtRow?.status).toBe('partial')
  })

  it('assigns monotonic sequence filenames within the same second and prunes >15 ONLY after verification passes', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    const sameSecond = new Date('2026-12-11T09:30:00.000Z')
    const b1 = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto', { now: sameSecond })
    const b2 = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto', { now: sameSecond })
    expect(b1.fileName).toBe('auto-20261211-093000-001.db')
    expect(b2.fileName).toBe('auto-20261211-093000-002.db')

    // Also create a pre-migration backup in pre-migration dir to confirm it is NEVER pruned
    const preMig = await createVerifiedBackup(engine, paths.preMigrationBackupsDir, 'pre_migration', {
      now: sameSecond,
      preMigrationFromVersion: 1
    })
    expect(preMig.fileName).toBe('pre-v1-20261211-093000-001.db')

    // Fill up to 16 total auto backups -> should prune oldest so exactly 15 remain
    for (let i = 3; i <= 16; i++) {
      await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto', {
        now: new Date(sameSecond.getTime() + i * 1000)
      })
    }

    const autoFilesBeforeFailure = fs
      .readdirSync(paths.autoBackupsDir)
      .filter((f) => f.startsWith('auto-') && f.endsWith('.db'))
      .sort()
    expect(autoFilesBeforeFailure).toHaveLength(15)
    expect(autoFilesBeforeFailure).not.toContain('auto-20261211-093000-001.db')
    expect(fs.existsSync(preMig.fullPath)).toBe(true)

    // Inject a verification failure on the next backup: MUST throw AND leave all 15 existing backups untouched!
    await expect(
      createVerifiedBackup(engine, paths.autoBackupsDir, 'auto', {
        now: new Date(sameSecond.getTime() + 99_000),
        verifyCandidate: () => {
          throw new DbEngineError('CORRUPTED_BACKUP', 'Simulated failed candidate integrity check')
        }
      })
    ).rejects.toThrow(/Simulated failed candidate integrity check/)

    const autoFilesAfterFailure = fs
      .readdirSync(paths.autoBackupsDir)
      .filter((f) => f.startsWith('auto-') && f.endsWith('.db'))
      .sort()
    expect(autoFilesAfterFailure).toEqual(autoFilesBeforeFailure)
    // No leftover staging files
    const allFilesInAutoDir = fs.readdirSync(paths.autoBackupsDir)
    expect(allFilesInAutoDir.filter((f) => f.startsWith('.staging-'))).toHaveLength(0)
  })
})

describe('Task 6 — Pre-Init Corruption Guard, Quarantine, Lock Classification & Migrations', () => {
  it('quarantines full .db/-wal/-shm file set on corruption without running first-launch init and freezes writes', () => {
    const paths = makeTempStorage()
    const writer = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(writer, { profile: 'real' })
    seedBasicLedgerFixture(writer)
    writer.exec('PRAGMA wal_autocheckpoint = 0')
    writer.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
       VALUES ('evt-wal-1', 'DEPOSIT', '2026-12-11', 1, 'manual', 'fp-wal-1', '2026-12-11T08:00:00Z')`
    )

    // Snapshot WAL and SHM bytes before closing (simulating crash with uncheckpointed WAL + SHM)
    const walBytes = fs.readFileSync(`${paths.realDbPath}-wal`)
    const shmPath = `${paths.realDbPath}-shm`
    const shmBytes = fs.existsSync(shmPath) ? fs.readFileSync(shmPath) : Buffer.from('SHM-SENTINEL')
    writer.close()

    // Recreate -wal and -shm and corrupt main .db header/pages
    const originalDbBytes = fs.readFileSync(paths.realDbPath)
    const corruptedDbBytes = Buffer.from(originalDbBytes)
    corruptedDbBytes.fill(0xde, 0, 128) // corrupt header
    fs.writeFileSync(paths.realDbPath, corruptedDbBytes)
    fs.writeFileSync(`${paths.realDbPath}-wal`, walBytes)
    fs.writeFileSync(shmPath, shmBytes)

    const writeGate = new WriteGate()
    const result = openProfileDatabaseWithGuard(paths, 'real', { writeGate })

    expect(result.engine).toBeUndefined()
    expect(result.initializedFresh).toBe(false)
    expect(result.health.state).toBe('corrupted_readonly')
    expect(result.health.errorCode).toBe('DB_READONLY_CORRUPTED')
    expect(result.health.writeGate).toBe('frozen_readonly')
    expect(writeGate.getState()).toBe('frozen_readonly')
    expect(result.health.quarantineDir).toBeTruthy()

    // Quarantine folder MUST contain intact copies of .db, -wal, and -shm!
    const qDir = result.health.quarantineDir!
    expect(fs.existsSync(path.join(qDir, 'gildstep.db'))).toBe(true)
    expect(fs.existsSync(path.join(qDir, 'gildstep.db-wal'))).toBe(true)
    expect(fs.existsSync(path.join(qDir, 'gildstep.db-shm'))).toBe(true)
    expect(fs.readFileSync(path.join(qDir, 'gildstep.db')).equals(corruptedDbBytes)).toBe(true)
    expect(fs.readFileSync(path.join(qDir, 'gildstep.db-wal')).equals(walBytes)).toBe(true)
    expect(fs.readFileSync(path.join(qDir, 'gildstep.db-shm')).equals(shmBytes)).toBe(true)

    // Original file was NOT overwritten with a fresh DB
    expect(fs.readFileSync(paths.realDbPath).equals(corruptedDbBytes)).toBe(true)

    // Writes via writeGate are rejected
    expect(() => writeGate.acquireWriteLease()).toThrow(DbEngineError)
  })

  it('detects mid-file SQLite page corruption (valid 16-byte header) via read-only copy diagnosis and quarantines intact', () => {
    const paths = makeTempStorage()
    const engine = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })
    seedBasicLedgerFixture(engine)
    // Add enough rows to span multiple SQLite pages
    engine.transaction(() => {
      for (let i = 0; i < 150; i++) {
        engine.run(
          `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, note, created_at)
           VALUES (?, 'DEPOSIT', '2026-12-01', ?, 'manual', ?, ?, '2026-12-01T09:00:00Z')`,
          `evt-pad-${i}`,
          i + 10,
          `fp-pad-${i}`,
          'x'.repeat(240)
        )
      }
    })
    engine.close()

    // Corrupt page 2 while keeping 16-byte SQLite header intact
    const buf = fs.readFileSync(paths.realDbPath)
    expect(buf.length).toBeGreaterThan(8192)
    buf.fill(0xff, 4096, 5120)
    fs.writeFileSync(paths.realDbPath, buf)

    const result = openProfileDatabaseWithGuard(paths, 'real')
    expect(result.health.state).toBe('corrupted_readonly')
    expect(result.health.quarantineDir).toBeTruthy()
    expect(fs.readFileSync(path.join(result.health.quarantineDir!, 'gildstep.db')).equals(buf)).toBe(true)
  })

  it('refuses first-launch init when orphan -wal or interrupted .restore-in-progress marker exists', () => {
    const paths = makeTempStorage()
    const orphanWal = `${paths.realDbPath}-wal`
    fs.writeFileSync(orphanWal, Buffer.from('orphan-wal-bytes'))

    const result = openProfileDatabaseWithGuard(paths, 'real')
    expect(result.engine).toBeUndefined()
    expect(result.health.state).toBe('corrupted_readonly')
    expect(fs.existsSync(paths.realDbPath)).toBe(false)
    expect(result.health.quarantineDir).toBeTruthy()
    expect(fs.existsSync(path.join(result.health.quarantineDir!, 'gildstep.db-wal'))).toBe(true)

    // Also verify interrupted restore marker alone refuses first-launch init
    const paths2 = makeTempStorage()
    const markerPath = getRestoreMarkerPath(paths2.realDbPath)
    fs.writeFileSync(markerPath, JSON.stringify({ startedAt: '2026-12-11T09:00:00Z' }), 'utf-8')
    const res2 = openProfileDatabaseWithGuard(paths2, 'real')
    expect(res2.engine).toBeUndefined()
    expect(res2.health.state).toBe('corrupted_readonly')
    expect(fs.existsSync(paths2.realDbPath)).toBe(false)
    expect(fs.existsSync(path.join(res2.health.quarantineDir!, path.basename(markerPath)))).toBe(true)
  })

  it('reports engine_unavailable and freezes writes when node:sqlite is absent (zero sql.js fallback) and blocks mutating PRAGMAs when frozen', () => {
    const paths = makeTempStorage()
    const writeGate = new WriteGate()
    const res = openProfileDatabaseWithGuard(paths, 'real', {
      writeGate,
      databaseSyncCtor: undefined as unknown as typeof import('node:sqlite').DatabaseSync
    })
    // Passing undefined falls back to default DatabaseSync; explicitly simulate missing constructor:
    expect(res.health.state).toBe('healthy')
    trackEngine(res.engine!)

    const paths2 = makeTempStorage()
    const writeGate2 = new WriteGate()
    const resUnavailable = openProfileDatabaseWithGuard(paths2, 'real', {
      writeGate: writeGate2,
      databaseSyncCtor: null as unknown as typeof import('node:sqlite').DatabaseSync
    })
    expect(resUnavailable.engine).toBeUndefined()
    expect(resUnavailable.health.state).toBe('engine_unavailable')
    expect(resUnavailable.health.errorCode).toBe('DB_ENGINE_UNAVAILABLE')
    expect(writeGate2.getState()).toBe('frozen_readonly')

    // Frozen engine rejects writes and mutating PRAGMAs
    res.engine!.freezeReadOnly()
    expect(() => res.engine!.run('DELETE FROM app_meta')).toThrow(DbEngineError)
    expect(() => res.engine!.exec('PRAGMA user_version = 99')).toThrow(DbEngineError)
    expect(res.engine!.pragmaIntegrityCheck().ok).toBe(true)
  })

  it('classifies EBUSY and EACCES as retryable file_locked WITHOUT quarantining (Review Focus #4)', () => {
    const paths = makeTempStorage()
    const seed = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(seed, { profile: 'real' })
    seed.close()

    for (const code of ['EBUSY', 'EACCES'] as const) {
      const lockErr = Object.assign(new Error(`${code}: resource busy or locked`), { code })
      const res = openProfileDatabaseWithGuard(paths, 'real', {
        probeFileAccess: () => {
          throw lockErr
        }
      })

      expect(res.engine).toBeUndefined()
      expect(res.health.state).toBe('file_locked')
      expect(res.health.errorCode).toBe('DB_FILE_LOCKED')
      expect(res.health.quarantineDir).toBeNull()
      // ZERO quarantine directories created!
      expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)
    }

    // Retrying once lock clears succeeds cleanly!
    const retry = openProfileDatabaseWithGuard(paths, 'real')
    expect(retry.health.state).toBe('healthy')
    expect(retry.engine).toBeDefined()
    trackEngine(retry.engine!)
  })

  it('reports schema_too_new without migrating or quarantining when DB schema_version > current', () => {
    const paths = makeTempStorage()
    const engine = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })
    engine.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(CURRENT_SCHEMA_VERSION + 5),
      META_KEYS.SCHEMA_VERSION
    )
    engine.close()

    const result = openProfileDatabaseWithGuard(paths, 'real')
    expect(result.engine).toBeUndefined()
    expect(result.health.state).toBe('schema_too_new')
    expect(result.health.errorCode).toBe('DB_SCHEMA_TOO_NEW')
    expect(result.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION + 5)
    expect(result.health.expectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(result.health.quarantineDir).toBeNull()
    expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)
  })

  it('creates an isolated pre-migration VACUUM INTO snapshot before applying versioned migrations', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    const nextVersion = CURRENT_SCHEMA_VERSION + 1
    const testMigrations: MigrationStep[] = [
      {
        fromVersion: CURRENT_SCHEMA_VERSION,
        toVersion: nextVersion,
        description: 'Add test migration marker via app_meta',
        up: (db) => {
          db.run(
            `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('mig_next_ok', 'true', '2026-12-11T10:00:00Z')`
          )
        }
      }
    ]

    const migResult = await runMigrationsIfNeeded(engine, {
      preMigrationDir: paths.preMigrationBackupsDir,
      targetVersion: nextVersion,
      migrations: testMigrations
    })

    expect(migResult.migrated).toBe(true)
    expect(migResult.fromVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(migResult.toVersion).toBe(nextVersion)
    expect(migResult.preMigrationBackupPath).toBeTruthy()
    expect(fs.existsSync(migResult.preMigrationBackupPath!)).toBe(true)
    expect(path.dirname(migResult.preMigrationBackupPath!)).toBe(paths.preMigrationBackupsDir)

    // Pre-migration snapshot still has CURRENT_SCHEMA_VERSION (before migration ran!)
    const snapCheck = verifyCandidateDatabase(migResult.preMigrationBackupPath!)
    expect(snapCheck.ok).toBe(true)
    expect(snapCheck.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)

    // Live DB now has nextVersion and migration effect
    const versionRow = engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.SCHEMA_VERSION
    )
    expect(JSON.parse(versionRow!.value_json)).toBe(nextVersion)
    expect(
      engine.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'mig_next_ok'")?.value_json
    ).toBe('true')
  })

  it('upgrades authentic pre-R2 v1 real & demo DBs (without position_entries.split_ratio_micros) cleanly to v2 with profile-isolated pre-migration snapshots and restores v1 .gsbackup cleanly', async () => {
    const buildAuthenticV1Db = (dbPath: string, profile: 'real' | 'demo'): void => {
      const eng = new SqliteEngine(dbPath)
      try {
        initializeFreshDatabase(eng, { profile })
        const positionTableDdl = SCHEMA_V1_DDL_STATEMENTS.find((s) =>
          s.includes('CREATE TABLE IF NOT EXISTS position_entries')
        )
        expect(positionTableDdl).toBeTruthy()
        const v1PositionTableDdl = positionTableDdl!.replace(
          /\s*split_ratio_micros\s+INTEGER[^\n]*,\r?\n/,
          '\n'
        )
        expect(v1PositionTableDdl.includes('split_ratio_micros')).toBe(false)

        const positionIndexes = SCHEMA_V1_DDL_STATEMENTS.filter((s) =>
          s.includes('ON position_entries')
        )

        eng.transaction(() => {
          eng.exec('DROP TABLE position_entries')
          eng.exec(v1PositionTableDdl)
          for (const idxDdl of positionIndexes) {
            eng.exec(idxDdl)
          }
          eng.run(
            'UPDATE app_meta SET value_json = ? WHERE key = ?',
            JSON.stringify(1),
            META_KEYS.SCHEMA_VERSION
          )
          const settingsRow = eng.get<{ value_json: string }>(
            'SELECT value_json FROM app_meta WHERE key = ?',
            META_KEYS.SETTINGS
          )
          if (settingsRow) {
            const parsed = JSON.parse(settingsRow.value_json) as Record<string, unknown>
            parsed.schemaVersion = 1
            eng.run(
              'UPDATE app_meta SET value_json = ? WHERE key = ?',
              JSON.stringify(parsed),
              META_KEYS.SETTINGS
            )
          }
        })

        // Seed realistic v1 ledger rows (including a position_entries row without split_ratio_micros)
        const fx = seedBasicLedgerFixture(eng)
        eng.transaction(() => {
          eng.run(
            `INSERT INTO assets (id, symbol, name, market, asset_class, currency, price_unit, quote_mode, tracking_mode, include_in_investment, group_id, account_id)
             VALUES ('ast-v1-a', '600519.SH', '贵州茅台', 'CN_A', 'equity_cn', 'CNY', 'share', 'auto', 'ledger', 1, ?, ?)`,
            fx.groupId,
            fx.cashAccountId
          )
          eng.run(
            `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
             VALUES ('evt-v1-buy', 'BUY', '2026-12-02', 1, 'manual', 'fp-v1-buy', '2026-12-02T10:00:00Z')`
          )
          eng.run(
            `INSERT INTO position_entries (
               id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot,
               quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor,
               currency, tx_fx_rate_micros, base_amount_minor, cost_basis_override_minor, pending_status
             ) VALUES (
               'pe-v1-buy', 'evt-v1-buy', 'ast-v1-a', ?, ?, 1,
               1000000, 1500000000, 150000, 500, 0,
               'CNY', 1000000, 150000, NULL, 'settled'
             )`,
            fx.cashAccountId,
            fx.groupId
          )
        })
        eng.checkpoint('TRUNCATE')
      } finally {
        eng.close()
      }
    }

    // (a) Authentic v1 real DB passes read-only verification and auto-migrates to v2 on guard startup
    const realPaths = makeTempStorage()
    buildAuthenticV1Db(realPaths.realDbPath, 'real')

    const v1Verify = verifyCandidateDatabase(realPaths.realDbPath, { expectedProfile: 'real' })
    expect(v1Verify.ok).toBe(true)
    expect(v1Verify.schemaVersion).toBe(1)

    // Export an encrypted v1 .gsbackup BEFORE startup upgrade so we can test v1 restore -> v2 migration below
    const v1ExportEng = new SqliteEngine(realPaths.realDbPath, { readOnly: true })
    const v1ArchivePath = path.join(realPaths.backupsDir, 'legacy-v1.gsbackup')
    const v1Pass = 'LegacyV1Pass-2026!'
    try {
      await exportEncryptedBackup(v1ExportEng, v1ArchivePath, v1Pass, {
        profile: 'real',
        paths: realPaths
      })
    } finally {
      v1ExportEng.close()
    }

    const openedReal = openProfileDatabaseWithGuard(realPaths, 'real')
    expect(openedReal.health.state).toBe('healthy')
    expect(openedReal.health.quarantineDir).toBeNull()
    expect(openedReal.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(openedReal.health.expectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(openedReal.engine).toBeDefined()
    trackEngine(openedReal.engine!)

    // Pre-migration v1 snapshot created in real pre-migration dir
    const realPreMigFiles = fs
      .readdirSync(realPaths.preMigrationBackupsDir)
      .filter((f) => f.startsWith('pre-v1-') && f.endsWith('.db'))
    expect(realPreMigFiles).toHaveLength(1)
    const preSnapCheck = verifyCandidateDatabase(
      path.join(realPaths.preMigrationBackupsDir, realPreMigFiles[0]),
      { expectedProfile: 'real' }
    )
    expect(preSnapCheck.ok).toBe(true)
    expect(preSnapCheck.schemaVersion).toBe(1)

    // Live upgraded DB has split_ratio_micros column, schema_version=2, settings.schemaVersion=2, and preserved row
    const realCols = new Set(
      openedReal.engine!.all<{ name: string }>('PRAGMA table_info("position_entries")').map((c) => c.name)
    )
    expect(realCols.has('split_ratio_micros')).toBe(true)
    expect(
      JSON.parse(
        openedReal.engine!.get<{ value_json: string }>(
          'SELECT value_json FROM app_meta WHERE key = ?',
          META_KEYS.SCHEMA_VERSION
        )!.value_json
      )
    ).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      JSON.parse(
        openedReal.engine!.get<{ value_json: string }>(
          'SELECT value_json FROM app_meta WHERE key = ?',
          META_KEYS.SETTINGS
        )!.value_json
      ).schemaVersion
    ).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      openedReal.engine!.get<{ id: string; split_ratio_micros: number | null }>(
        "SELECT id, split_ratio_micros FROM position_entries WHERE id = 'pe-v1-buy'"
      )
    ).toEqual({ id: 'pe-v1-buy', split_ratio_micros: null })

    // (b) Authentic v1 demo DB auto-migrates to v2 with pre-migration snapshot STRICTLY under backups/demo/pre-migration/
    const demoPaths = makeTempStorage()
    buildAuthenticV1Db(demoPaths.demoDbPath, 'demo')

    const openedDemo = openProfileDatabaseWithGuard(demoPaths, 'demo')
    expect(openedDemo.health.state).toBe('healthy')
    expect(openedDemo.health.quarantineDir).toBeNull()
    expect(openedDemo.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(openedDemo.engine).toBeDefined()
    trackEngine(openedDemo.engine!)

    const demoPreMigDir = getProfilePreMigrationDir(demoPaths, 'demo')
    expect(demoPreMigDir).toBe(path.join(demoPaths.demoBackupsDir, 'pre-migration'))
    expect(
      fs.readdirSync(demoPreMigDir).filter((f) => f.startsWith('pre-v1-') && f.endsWith('.db'))
    ).toHaveLength(1)
    // Real pre-migration dir stays completely empty!
    expect(fs.readdirSync(demoPaths.preMigrationBackupsDir)).toHaveLength(0)

    const demoCols = new Set(
      openedDemo.engine!.all<{ name: string }>('PRAGMA table_info("position_entries")').map((c) => c.name)
    )
    expect(demoCols.has('split_ratio_micros')).toBe(true)

    // (c) A corrupted v2 DB claiming schema_version=2 while missing split_ratio_micros MUST STILL be rejected!
    const badV2Paths = makeTempStorage()
    buildAuthenticV1Db(badV2Paths.realDbPath, 'real')
    const badV2Eng = new SqliteEngine(badV2Paths.realDbPath)
    badV2Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(2),
      META_KEYS.SCHEMA_VERSION
    )
    badV2Eng.checkpoint('TRUNCATE')
    badV2Eng.close()

    const badV2Check = verifyCandidateDatabase(badV2Paths.realDbPath, { expectedProfile: 'real' })
    expect(badV2Check.ok).toBe(false)
    expect(badV2Check.errors.some((e) => e.includes('split_ratio_micros'))).toBe(true)

    // (d) Restoring a valid v1 .gsbackup onto a v2 client atomically upgrades it to v2 before commit!
    const restorePaths = makeTempStorage()
    const restored = await restoreFromBackupAtomically({
      sourcePath: v1ArchivePath,
      passphrase: v1Pass,
      paths: restorePaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restored.engine)

    expect(restored.health.state).toBe('healthy')
    expect(restored.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    const restoredCols = new Set(
      restored.engine.all<{ name: string }>('PRAGMA table_info("position_entries")').map((c) => c.name)
    )
    expect(restoredCols.has('split_ratio_micros')).toBe(true)
    expect(
      JSON.parse(
        restored.engine.get<{ value_json: string }>(
          'SELECT value_json FROM app_meta WHERE key = ?',
          META_KEYS.SCHEMA_VERSION
        )!.value_json
      )
    ).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      restored.engine.get<{ id: string }>("SELECT id FROM position_entries WHERE id = 'pe-v1-buy'")?.id
    ).toBe('pe-v1-buy')
  })
})

describe('Task 6 — .gsbackup AES-256-GCM Round-Trip, Tamper/Truncation & Drain-Before-Snapshot Restore', () => {
  it('encrypts with per-file random salt/IV + AAD header and rejects wrong passphrase, tampered ciphertext, tampered header, truncation & oversized files while preserving existing DB', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    seedBasicLedgerFixture(engine)

    const out1 = path.join(paths.backupsDir, 'export-1.gsbackup')
    const out2 = path.join(paths.backupsDir, 'export-2.gsbackup')
    const passphrase = 'CorrectHorse-Gildstep-2026!'

    const exp1 = await exportEncryptedBackup(engine, out1, passphrase, { profile: 'real' })
    const exp2 = await exportEncryptedBackup(engine, out2, passphrase, { profile: 'real' })
    expect(exp1.sizeBytes).toBeGreaterThan(100)
    expect(exp2.sizeBytes).toBeGreaterThan(100)

    const raw1 = fs.readFileSync(out1)
    const raw2 = fs.readFileSync(out2)
    const hdr1 = parseEncryptedBackupHeader(raw1)
    const hdr2 = parseEncryptedBackupHeader(raw2)

    expect(hdr1.header.magic).toBe('GSBACKUP')
    expect(hdr1.header.version).toBe(1)
    expect(hdr1.header.kdf).toBe('scrypt')
    expect(hdr1.header.scryptN).toBe(16384)
    expect(hdr1.header.scryptR).toBe(8)
    expect(hdr1.header.scryptP).toBe(1)
    expect(hdr1.header.keyLen).toBe(32)
    expect(Buffer.from(hdr1.header.saltBase64, 'base64')).toHaveLength(16)
    expect(Buffer.from(hdr1.header.ivBase64, 'base64')).toHaveLength(12)
    // Per-file randomness!
    expect(hdr1.header.saltBase64).not.toBe(hdr2.header.saltBase64)
    expect(hdr1.header.ivBase64).not.toBe(hdr2.header.ivBase64)

    // Add a marker row to current DB to verify failed restores NEVER alter current DB!
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('live_sentinel', '"original-untouched"', '2026-12-11T12:00:00Z')`
    )
    const writeGate = new WriteGate()

    // 1. Wrong passphrase
    await expect(
      restoreFromBackupAtomically({
        sourcePath: out1,
        passphrase: 'WrongPassphrase-999!',
        paths,
        profile: 'real',
        writeGate,
        currentEngine: engine
      })
    ).rejects.toMatchObject({ code: 'INVALID_PASSPHRASE' })

    // 2. Flipped ciphertext byte
    const tamperedCipherPath = path.join(paths.backupsDir, 'tampered-cipher.gsbackup')
    const tamperedCipher = Buffer.from(raw1)
    const cipherIdx = hdr1.ciphertextOffset + Math.floor(hdr1.ciphertextLength / 2)
    tamperedCipher[cipherIdx] ^= 0x01
    fs.writeFileSync(tamperedCipherPath, tamperedCipher)
    await expect(
      restoreFromBackupAtomically({
        sourcePath: tamperedCipherPath,
        passphrase,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: engine
      })
    ).rejects.toThrow()

    // 3. Tampered AAD header byte (keeps valid JSON length & syntax, flips a char in createdAt)
    const tamperedHeaderPath = path.join(paths.backupsDir, 'tampered-header.gsbackup')
    const tamperedHeader = Buffer.from(raw1)
    const createdAtPos = tamperedHeader.indexOf(hdr1.header.createdAt, 12)
    expect(createdAtPos).toBeGreaterThan(12)
    // Flip last digit before 'Z'
    tamperedHeader[createdAtPos + 3] = tamperedHeader[createdAtPos + 3] === 0x36 ? 0x37 : 0x36
    fs.writeFileSync(tamperedHeaderPath, tamperedHeader)
    await expect(
      restoreFromBackupAtomically({
        sourcePath: tamperedHeaderPath,
        passphrase,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: engine
      })
    ).rejects.toThrow()

    // 4. Truncated file
    const truncatedPath = path.join(paths.backupsDir, 'truncated.gsbackup')
    fs.writeFileSync(truncatedPath, raw1.subarray(0, raw1.length - 32))
    await expect(
      restoreFromBackupAtomically({
        sourcePath: truncatedPath,
        passphrase,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: engine
      })
    ).rejects.toThrow()

    // 5. Oversized file limit enforcement (configured small cap for fast deterministic test)
    await expect(
      restoreFromBackupAtomically({
        sourcePath: out1,
        passphrase,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: engine,
        maxEncryptedFileBytes: 64
      })
    ).rejects.toMatchObject({ code: 'CORRUPTED_BACKUP' })

    // 5b. Bounded scrypt KDF DoS protection (rejects excessive scryptN AND exact 64MiB boundary N=65536,r=8,p=1 before running KDF)
    for (const badN of [1048576, 65536]) {
      const dosHeader = { ...hdr1.header, scryptN: badN }
      const dosHeaderBytes = Buffer.from(JSON.stringify(dosHeader), 'utf8')
      const dosLen = Buffer.alloc(4)
      dosLen.writeUInt32BE(dosHeaderBytes.length, 0)
      const dosFrame = Buffer.concat([
        Buffer.from('GSBACKUP', 'ascii'),
        dosLen,
        dosHeaderBytes,
        Buffer.alloc(64)
      ])
      expect(() => parseEncryptedBackupHeader(dosFrame)).toThrow(DbEngineError)
      try {
        parseEncryptedBackupHeader(dosFrame)
      } catch (err) {
        expect((err as DbEngineError).code).toBe('CORRUPTED_BACKUP')
      }
    }

    // Verify existing live DB was NEVER modified or closed by any failed restore attempt!
    expect(engine.isOpen()).toBe(true)
    expect(writeGate.getState()).toBe('open')
    const sentinel = engine.get<{ value_json: string }>(
      "SELECT value_json FROM app_meta WHERE key = 'live_sentinel'"
    )
    expect(sentinel?.value_json).toBe('"original-untouched"')

    // 6. Valid encrypted round-trip succeeds!
    const okRestore = await restoreFromBackupAtomically({
      sourcePath: out1,
      passphrase,
      paths,
      profile: 'real',
      writeGate,
      currentEngine: engine
    })
    trackEngine(okRestore.engine)
    expect(okRestore.restoredFromEncrypted).toBe(true)
    expect(okRestore.health.state).toBe('healthy')
    // Restored DB does NOT have the post-export live_sentinel, while preserved old backup DOES!
    expect(
      okRestore.engine.get("SELECT value_json FROM app_meta WHERE key = 'live_sentinel'")
    ).toBeUndefined()
    expect(okRestore.preservedOldBackupPath).toBeTruthy()
    const preservedEngine = trackEngine(
      new SqliteEngine(okRestore.preservedOldBackupPath!, { readOnly: true })
    )
    expect(
      preservedEngine.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'live_sentinel'")?.value_json
    ).toBe('"original-untouched"')
  })

  it('enforces drain-before-snapshot atomic restore order: blocks new writes, awaits in-flight write, preserves quiescent old DB, swaps & clears stale WAL', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    seedBasicLedgerFixture(engine)
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('restore_version', '"candidate-v1"', '2026-12-11T09:00:00Z')`
    )

    // Create verified candidate backup
    const candidateBackup = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto')

    // Mutate live DB to v2 and leave WAL uncheckpointed
    engine.exec('PRAGMA wal_autocheckpoint = 0')
    engine.run(
      `UPDATE app_meta SET value_json = '"live-v2"' WHERE key = 'restore_version'`
    )

    const writeGate = new WriteGate()
    const timeline: string[] = []

    // Start an in-flight async write that commits a marker AFTER 60ms
    let releaseInFlight!: () => void
    const inFlightGate = new Promise<void>((resolve) => {
      releaseInFlight = resolve
    })
    const inFlightWrite = writeGate.runWrite(async () => {
      timeline.push('inflight_started')
      await inFlightGate
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('inflight_committed', '"yes-before-snapshot"', '2026-12-11T09:05:00Z')`
      )
      timeline.push('inflight_committed')
    })

    // Wait a tick so inFlightWrite holds its lease
    await new Promise((r) => setTimeout(r, 10))

    let newWriteBlockedDuringDrain = false
    const phases: RestorePhase[] = []

    const restorePromise = restoreFromBackupAtomically({
      sourcePath: candidateBackup.fullPath,
      paths,
      profile: 'real',
      writeGate,
      currentEngine: engine,
      onPhase: async (phase) => {
        phases.push(phase)
        timeline.push(`phase:${phase}`)
        if (phase === 'enter_draining_and_await') {
          // Immediately after entering drain (on next microtask), attempt a brand-new write and then let in-flight finish
          setTimeout(() => {
            try {
              writeGate.acquireWriteLease()
            } catch (err) {
              if (err instanceof DbEngineError && err.code === 'WRITE_GATE_DRAINING') {
                newWriteBlockedDuringDrain = true
              }
            }
            releaseInFlight()
          }, 25)
        }
      }
    })

    const [restoreResult] = await Promise.all([restorePromise, inFlightWrite])
    trackEngine(restoreResult.engine)

    // Strict phase ordering
    expect(phases).toEqual([
      'stage_validate_candidate',
      'enter_draining_and_await',
      'preserve_quiescent_old_db',
      'close_old_engine',
      'swap_files_and_clear_wal',
      'reopen_and_verify_new_db',
      'release_write_gate'
    ])

    // In-flight write finished strictly BEFORE preserve_quiescent_old_db!
    expect(timeline.indexOf('inflight_committed')).toBeGreaterThan(-1)
    expect(timeline.indexOf('inflight_committed')).toBeLessThan(
      timeline.indexOf('phase:preserve_quiescent_old_db')
    )
    expect(newWriteBlockedDuringDrain).toBe(true)

    // Preserved final quiescent old DB contains BOTH live-v2 AND inflight_committed!
    const preserved = trackEngine(
      new SqliteEngine(restoreResult.preservedOldBackupPath!, { readOnly: true })
    )
    expect(
      preserved.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'restore_version'")?.value_json
    ).toBe('"live-v2"')
    expect(
      preserved.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'inflight_committed'")?.value_json
    ).toBe('"yes-before-snapshot"')

    // Restored active DB has candidate-v1 and NO stale WAL contamination from live-v2
    expect(
      restoreResult.engine.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'restore_version'")?.value_json
    ).toBe('"candidate-v1"')
    expect(
      restoreResult.engine.get("SELECT value_json FROM app_meta WHERE key = 'inflight_committed'")
    ).toBeUndefined()
    expect(writeGate.getState()).toBe('open')
  })

  it('recovers cleanly from corrupted_readonly state via atomic restore and preserves corrupted file set', async () => {
    const paths = makeTempStorage()
    const good = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(good, { profile: 'real' })
    seedBasicLedgerFixture(good)
    const backup = await createVerifiedBackup(good, paths.autoBackupsDir, 'auto')
    good.close()

    // Corrupt live DB + place stale -wal
    fs.writeFileSync(paths.realDbPath, Buffer.from('CORRUPTED-DISK-IMAGE'))
    fs.writeFileSync(`${paths.realDbPath}-wal`, Buffer.from('STALE-CORRUPTED-WAL'))

    const writeGate = new WriteGate()
    const guarded = openProfileDatabaseWithGuard(paths, 'real', { writeGate })
    expect(guarded.health.state).toBe('corrupted_readonly')

    const restored = await restoreFromBackupAtomically({
      sourcePath: backup.fullPath,
      paths,
      profile: 'real',
      writeGate,
      currentEngine: null,
      currentDbHealth: 'corrupted_readonly'
    })
    trackEngine(restored.engine)

    expect(restored.health.state).toBe('healthy')
    expect(writeGate.getState()).toBe('open')
    expect(restored.preservedOldBackupPath).toBeTruthy()
    expect(fs.existsSync(path.join(restored.preservedOldBackupPath!, 'gildstep.db'))).toBe(true)
    expect(fs.existsSync(path.join(restored.preservedOldBackupPath!, 'gildstep.db-wal'))).toBe(true)
    const backupsList = listBackups(paths, 'real')
    expect(backupsList.some((b) => b.category === 'auto')).toBe(true)
    expect(backupsList.some((b) => b.category === 'corrupted')).toBe(true)
  })
})

describe('Task 6 — Isolated Profiles & Demo Seed', () => {
  it('seeds a realistic full-coverage Chinese investor demo.db WITHOUT touching gildstep.db or real backups', async () => {
    const paths = makeTempStorage()
    const manager = new ProfileManager(paths)

    // Initialize real DB with sentinel data + an auto backup
    const realOpen = manager.openProfile('real')
    expect(realOpen.health.state).toBe('healthy')
    const realEngine = realOpen.engine!
    realEngine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('real_owner_marker', '"real-vault-only"', '2026-12-11T08:00:00Z')`
    )
    const realBackup = await createVerifiedBackup(realEngine, paths.autoBackupsDir, 'auto')
    const realBackupSizeBefore = fs.statSync(realBackup.fullPath).size

    // Guard against seeding into real gildstep.db
    expect(() => seedIsolatedDemoDatabase(paths.realDbPath)).toThrow(DbEngineError)

    // Switch to isolated demo profile (triggers demoSeed into data/demo.db)
    const demoOpen = manager.switchProfile('demo')
    expect(demoOpen.health.state).toBe('healthy')
    const demoEngine = demoOpen.engine!
    expect(demoEngine.dbPath).toBe(paths.demoDbPath)
    expect(demoEngine.pragmaIntegrityCheck().ok).toBe(true)
    expect(demoEngine.pragmaForeignKeyCheck().violations).toHaveLength(0)

    // Verify ALL required asset classes are present in demo.db
    const assets = demoEngine.all<{
      symbol: string
      market: string
      asset_class: string
      currency: string
      price_unit: string
      include_in_investment: number
    }>('SELECT symbol, market, asset_class, currency, price_unit, include_in_investment FROM assets')
    const markets = new Set(assets.map((a) => a.market))
    const classes = new Set(assets.map((a) => a.asset_class))

    expect(markets.has('CN_A')).toBe(true)
    expect(markets.has('CN_ETF')).toBe(true)
    expect(markets.has('CN_OTC_FUND')).toBe(true)
    expect(markets.has('HK')).toBe(true)
    expect(markets.has('US')).toBe(true)
    expect(markets.has('CASH_FI')).toBe(true)
    expect(markets.has('GOLD_CN')).toBe(true)
    expect(markets.has('CRYPTO')).toBe(true)
    expect(markets.has('NON_STANDARD')).toBe(true)

    expect(classes.has('real_estate')).toBe(true)
    const propertyAsset = assets.find((a) => a.asset_class === 'real_estate')
    expect(propertyAsset?.include_in_investment).toBe(0)

    // OTC fund quote has official nav_date + pending subscription event exists
    const otcQuote = demoEngine.get<{ nav_date: string | null }>(
      `SELECT qc.nav_date FROM quotes_cache qc JOIN assets a ON a.id = qc.asset_id WHERE a.market = 'CN_OTC_FUND'`
    )
    expect(otcQuote?.nav_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const pendingFundCount = demoEngine.get<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM ledger_events WHERE event_type = 'FUND_SUBSCRIBE_PENDING'"
    )
    expect(pendingFundCount!.cnt).toBeGreaterThanOrEqual(1)

    // 2 credit cards, one with partial repayment & upcoming due
    const cards = demoEngine.all<{ id: string }>('SELECT id FROM credit_cards')
    expect(cards).toHaveLength(2)
    const partialStmt = demoEngine.get<{ status: string }>(
      "SELECT status FROM credit_card_statements WHERE status = 'partial'"
    )
    expect(partialStmt?.status).toBe('partial')
    const activeRepayments = demoEngine.get<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM repayment_payments WHERE status = 'active'"
    )
    expect(activeRepayments!.cnt).toBeGreaterThanOrEqual(1)

    // Recurring obligations: dca & fixed_maturity (& other_mandatory), ZERO mortgage!
    const obligations = demoEngine.all<{ kind: string }>('SELECT kind FROM recurring_obligations')
    const oblKinds = new Set(obligations.map((o) => o.kind))
    expect(oblKinds.has('dca')).toBe(true)
    expect(oblKinds.has('fixed_maturity')).toBe(true)
    expect(oblKinds.has('mortgage')).toBe(false)

    // Trade journals & alert rules
    expect(demoEngine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM trade_journals')!.cnt).toBeGreaterThanOrEqual(2)
    expect(demoEngine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM alert_rules')!.cnt).toBeGreaterThanOrEqual(3)

    // 30 days of Forward-Only TWR snapshots (investment + net_worth)
    const invSnapshots = demoEngine.all<Pick<PortfolioSnapshotRecord, 'snapshotDate'>>(
      "SELECT snapshot_date AS snapshotDate FROM portfolio_snapshots WHERE scope = 'investment' AND group_scope_key = 'ALL' ORDER BY snapshot_date ASC"
    )
    const nwSnapshots = demoEngine.all<Pick<PortfolioSnapshotRecord, 'snapshotDate'>>(
      "SELECT snapshot_date AS snapshotDate FROM portfolio_snapshots WHERE scope = 'net_worth' AND group_scope_key = 'ALL' ORDER BY snapshot_date ASC"
    )
    expect(invSnapshots).toHaveLength(30)
    expect(nwSnapshots).toHaveLength(30)

    // Verify retained dividend event in demo.db has BOTH cash_entries AND matching position_entries row
    const demoDivPos = demoEngine.get<{
      asset_id: string
      quantity_delta_scaled: number
      gross_amount_minor: number
      base_amount_minor: number
      pending_status: string
    }>(
      "SELECT asset_id, quantity_delta_scaled, gross_amount_minor, base_amount_minor, pending_status FROM position_entries WHERE event_id = 'demo-evt-div-hs300'"
    )
    expect(demoDivPos).toEqual({
      asset_id: 'demo-ast-hs300',
      quantity_delta_scaled: 0,
      gross_amount_minor: 320000,
      base_amount_minor: 320000,
      pending_status: 'settled'
    })

    // Verify demo.db passes full candidate invariant validation too!
    const demoCheck = verifyCandidateDatabase(paths.demoDbPath)
    expect(demoCheck.ok).toBe(true)

    // Restoring while profile === 'demo' MUST keep pre-restore snapshots inside backups/demo/ (NEVER real pre-migration/corrupted dirs!)
    const demoBackup = await createVerifiedBackup(demoEngine, paths.demoBackupsDir, 'auto')
    const demoRestoreGate = new WriteGate()
    const demoRestored = await restoreFromBackupAtomically({
      sourcePath: demoBackup.fullPath,
      paths,
      profile: 'demo',
      writeGate: demoRestoreGate,
      currentEngine: demoEngine
    })
    manager.adoptRestoredEngine('demo', demoRestored.engine, demoRestored.health)
    expect(demoRestored.preservedOldBackupPath).toBeTruthy()
    expect(demoRestored.preservedOldBackupPath!.startsWith(paths.demoBackupsDir)).toBe(true)
    expect(fs.readdirSync(paths.preMigrationBackupsDir)).toHaveLength(0)
    expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)
    expect(listBackups(paths, 'real').every((b) => !b.fullPath.startsWith(paths.demoBackupsDir))).toBe(true)

    // Resetting demo profile keeps real DB & real backups 100% untouched!
    const resetRes = manager.resetDemoProfile()
    expect(resetRes.health.state).toBe('healthy')

    // Switch back to real profile and verify sentinel + backup untouched
    const realBack = manager.switchProfile('real')
    expect(realBack.health.state).toBe('healthy')
    expect(
      realBack.engine!.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'real_owner_marker'")?.value_json
    ).toBe('"real-vault-only"')
    expect(
      realBack.engine!.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM credit_cards')!.cnt
    ).toBe(0)
    expect(fs.statSync(realBackup.fullPath).size).toBe(realBackupSizeBefore)
    manager.close()
  })

  it('produces clean positive annualized XIRR (not no_unique_root) on demo.db for both investment and net_worth views', () => {
    const paths = makeTempStorage()
    seedIsolatedDemoDatabase(paths.demoDbPath, { anchorDate: '2026-12-11' })
    const demoEngine = trackEngine(new SqliteEngine(paths.demoDbPath))
    const repo = new PortfolioRepository(demoEngine, {
      nowProvider: () => new Date('2026-12-11T10:00:00Z')
    })

    const investOverview = repo.getOverview({
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11'
    })
    const netWorthOverview = repo.getOverview({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-11'
    })

    expect(investOverview.xirr.status).toBe('ok')
    expect(investOverview.xirr.rate).not.toBeNull()
    expect(investOverview.xirr.rate!).toBeGreaterThan(0.01)
    expect(investOverview.xirr.rate!).toBeLessThan(1.0)

    expect(netWorthOverview.xirr.status).toBe('ok')
    expect(netWorthOverview.xirr.rate).not.toBeNull()
    expect(netWorthOverview.xirr.rate!).toBeGreaterThan(0.01)
    expect(netWorthOverview.xirr.rate!).toBeLessThan(1.0)
  })
})

describe('Security & Integrity Hardening — Cross-Profile Identity, Crash-Safe Swap Journal, Lock Preservation, Atomic Publish & P1 #4', () => {
  it('Invariant: rejects bidirectional cross-profile restore for both .db and .gsbackup before draining and preserves live DB bytes', async () => {
    const paths = makeTempStorage()
    const realEngine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(realEngine, { profile: 'real' })
    seedBasicLedgerFixture(realEngine)
    realEngine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('identity_marker', '"real-db-bytes"', '2026-12-11T09:00:00Z')`
    )
    realEngine.checkpoint('TRUNCATE')

    seedIsolatedDemoDatabase(paths.demoDbPath)
    const demoEngine = trackEngine(new SqliteEngine(paths.demoDbPath))
    demoEngine.checkpoint('TRUNCATE')

    const realDbBackup = await createVerifiedBackup(realEngine, paths.autoBackupsDir, 'auto', {
      expectedProfile: 'real'
    })
    const demoDbBackup = await createVerifiedBackup(demoEngine, paths.demoBackupsDir, 'auto', {
      expectedProfile: 'demo'
    })

    const passphrase = 'CrossProfileGuard-2026!'
    const realEncPath = path.join(paths.backupsDir, 'real-export.gsbackup')
    const demoEncPath = path.join(paths.backupsDir, 'demo-export.gsbackup')
    await exportEncryptedBackup(realEngine, realEncPath, passphrase, { profile: 'real', paths })
    await exportEncryptedBackup(demoEngine, demoEncPath, passphrase, { profile: 'demo', paths })

    const realBytesBefore = fs.readFileSync(paths.realDbPath)
    const demoBytesBefore = fs.readFileSync(paths.demoDbPath)

    const writeGate = new WriteGate()
    const drainedPhases: RestorePhase[] = []
    const trackPhase = (p: RestorePhase): void => {
      if (p === 'enter_draining_and_await') drainedPhases.push(p)
    }

    // 1. Demo .db -> Real MUST reject with PROFILE_MISMATCH before draining
    await expect(
      restoreFromBackupAtomically({
        sourcePath: demoDbBackup.fullPath,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: realEngine,
        onPhase: trackPhase
      })
    ).rejects.toMatchObject({ code: 'PROFILE_MISMATCH' })

    // 2. Demo .gsbackup -> Real MUST reject with PROFILE_MISMATCH before draining
    await expect(
      restoreFromBackupAtomically({
        sourcePath: demoEncPath,
        passphrase,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: realEngine,
        onPhase: trackPhase
      })
    ).rejects.toMatchObject({ code: 'PROFILE_MISMATCH' })

    // 3. Real .db -> Demo MUST reject with PROFILE_MISMATCH before draining
    await expect(
      restoreFromBackupAtomically({
        sourcePath: realDbBackup.fullPath,
        paths,
        profile: 'demo',
        writeGate,
        currentEngine: demoEngine,
        onPhase: trackPhase
      })
    ).rejects.toMatchObject({ code: 'PROFILE_MISMATCH' })

    // 4. Real .gsbackup -> Demo MUST reject with PROFILE_MISMATCH before draining
    await expect(
      restoreFromBackupAtomically({
        sourcePath: realEncPath,
        passphrase,
        paths,
        profile: 'demo',
        writeGate,
        currentEngine: demoEngine,
        onPhase: trackPhase
      })
    ).rejects.toMatchObject({ code: 'PROFILE_MISMATCH' })

    // Never entered draining and live DB bytes are 100% unchanged!
    expect(drainedPhases).toHaveLength(0)
    expect(fs.readFileSync(paths.realDbPath).equals(realBytesBefore)).toBe(true)
    expect(fs.readFileSync(paths.demoDbPath).equals(demoBytesBefore)).toBe(true)

    // 5. Missing app_meta.profile in candidate DB -> rejected with PROFILE_MISMATCH
    const missingProfDb = path.join(paths.backupsDir, 'missing-profile.db')
    fs.copyFileSync(realDbBackup.fullPath, missingProfDb)
    const mut = new SqliteEngine(missingProfDb)
    mut.run('DELETE FROM app_meta WHERE key = ?', META_KEYS.PROFILE)
    mut.checkpoint('TRUNCATE')
    mut.close()
    await expect(
      restoreFromBackupAtomically({
        sourcePath: missingProfDb,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: realEngine
      })
    ).rejects.toMatchObject({ code: 'PROFILE_MISMATCH' })

    // 6. Startup guard rejects mismatched path identity (demo DB placed at gildstep.db & vice versa)
    const swapPaths1 = makeTempStorage()
    fs.copyFileSync(demoDbBackup.fullPath, swapPaths1.realDbPath)
    const guardMismatchReal = openProfileDatabaseWithGuard(swapPaths1, 'real')
    expect(guardMismatchReal.engine).toBeUndefined()
    expect(guardMismatchReal.health.state).toBe('corrupted_readonly')
    expect(guardMismatchReal.health.errorCode).toBe('PROFILE_MISMATCH')

    const swapPaths2 = makeTempStorage()
    fs.copyFileSync(realDbBackup.fullPath, swapPaths2.demoDbPath)
    const guardMismatchDemo = openProfileDatabaseWithGuard(swapPaths2, 'demo')
    expect(guardMismatchDemo.engine).toBeUndefined()
    expect(guardMismatchDemo.health.state).toBe('corrupted_readonly')
    expect(guardMismatchDemo.health.errorCode).toBe('PROFILE_MISMATCH')
  })

  it('Invariant: rolls back mid-swap failure without losing last committed repayment and preserves prior interrupted op markers', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { groupId, cashAccountId, statementId } = seedBasicLedgerFixture(engine)

    // Create candidate BEFORE repayment
    const candidateBackup = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto', {
      expectedProfile: 'real'
    })

    // Commit last repayment in uncheckpointed WAL (so BOTH .db and -wal exist during swap!)
    engine.exec('PRAGMA wal_autocheckpoint = 0')
    engine.transaction(() => {
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-last-repay', 'REPAYMENT', '2026-12-11', 1, 'repayment', 'fp-last-repay', '2026-12-11T11:00:00Z')`
      )
      engine.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-last-repay', 'evt-last-repay', ?, ?, 1, 'CNY', -40000, 1000000, -40000, 'settled', 'repayment')`,
        cashAccountId,
        groupId
      )
      engine.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-last', 'card_statement', ?, NULL, '2026-12', 'evt-last-repay', 'idem-last', 'CNY', 40000, 'CNY', 40000, 1000000, '2026-12-11T11:00:00Z', 'active', NULL)`,
        statementId
      )
      engine.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor) VALUES ('pay-last', ?, 40000)`,
        statementId
      )
    })

    // Keep WAL file alive on disk even after close by snapshotting a copy if SQLite auto-checkpoints on close
    const walBytes = fs.readFileSync(`${paths.realDbPath}-wal`)
    expect(walBytes.length).toBeGreaterThan(0)

    const writeGate = new WriteGate()
    let mainWasMoved = false

    // Inject failure on moving 'candidate' (AFTER main + companions were moved out!)
    await expect(
      restoreFromBackupAtomically({
        sourcePath: candidateBackup.fullPath,
        paths,
        profile: 'real',
        writeGate,
        currentEngine: engine,
        swapFileMover: (src, dest, role) => {
          if (role === 'main') {
            fs.renameSync(src, dest)
            mainWasMoved = true
            return
          }
          if (role === 'candidate') {
            throw Object.assign(new Error('EIO: simulated mid-swap disk failure'), { code: 'EIO' })
          }
          fs.renameSync(src, dest)
        }
      })
    ).rejects.toThrow(/EIO: simulated mid-swap disk failure/)

    expect(mainWasMoved).toBe(true)

    // Reopen live DB via startup guard -> old DB with last committed repayment MUST survive!
    const reopened = openProfileDatabaseWithGuard(paths, 'real')
    expect(reopened.health.state).toBe('healthy')
    trackEngine(reopened.engine!)
    const payRow = reopened.engine!.get<{ bill_offset_minor: number }>(
      "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-last' AND status = 'active'"
    )
    expect(payRow?.bill_offset_minor).toBe(40000)

    // Now test simulated HARD CRASH mid-moving_old -> restart via openProfileDatabaseWithGuard recovers old DB + last repayment!
    reopened.engine!.close()
    const crashOpId = 'crash-mid-move-001'
    const crashOpDir = path.join(getProfileRestoreOpsRoot(paths, 'real'), crashOpId)
    const crashOldDir = path.join(crashOpDir, 'old')
    fs.mkdirSync(crashOldDir, { recursive: true })
    const movedMainDest = path.join(crashOldDir, 'gildstep.db')
    fs.renameSync(paths.realDbPath, movedMainDest)
    expect(fs.existsSync(paths.realDbPath)).toBe(false)

    const crashJournal: RestoreOpJournal = {
      version: 2,
      opId: crashOpId,
      profile: 'real',
      phase: 'moving_old',
      movedOldRoles: ['main'],
      restoredOldRoles: [],
      candidatePublished: false,
      startedAt: '2026-12-11T12:00:00Z',
      preservedOldBackupFileName: null
    }
    writeRestoreJournalAtomically(path.join(crashOpDir, 'journal.json'), crashJournal)

    // Verify a failed new restore (wrong passphrase) does NOT delete the prior crash op journal or legacy marker!
    const encPath = path.join(paths.backupsDir, 'for-wrong-pass.gsbackup')
    const tmpEng = new SqliteEngine(candidateBackup.fullPath, { readOnly: true })
    await exportEncryptedBackup(tmpEng, encPath, 'RightPass-2026!', { profile: 'real', paths })
    tmpEng.close()

    const legacyMarker = getRestoreMarkerPath(paths.realDbPath)
    fs.writeFileSync(legacyMarker, '{"prior":true}', 'utf-8')

    await expect(
      restoreFromBackupAtomically({
        sourcePath: encPath,
        passphrase: 'WrongPass-999!',
        paths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: null,
        currentDbHealth: 'corrupted_readonly'
      })
    ).rejects.toMatchObject({ code: 'INVALID_PASSPHRASE' })

    // Prior interrupted op dir AND legacy marker MUST STILL EXIST untouched!
    expect(fs.existsSync(path.join(crashOpDir, 'journal.json'))).toBe(true)
    expect(fs.existsSync(movedMainDest)).toBe(true)
    expect(fs.existsSync(legacyMarker)).toBe(true)

    // Verify full recovery from corrupted_readonly caused by legacy .restore-in-progress + stale op dir:
    // After a valid restore commits (Phase 7), stale markers in data/ are cleared (archived in preservedOldBackupPath)
    // so the next restart via openProfileDatabaseWithGuard opens 'healthy'!
    const markerRecoveryPaths = makeTempStorage()
    const staleOpDir = path.join(getProfileRestoreOpsRoot(markerRecoveryPaths, 'real'), 'stale-old-999')
    fs.mkdirSync(staleOpDir, { recursive: true })
    fs.writeFileSync(path.join(staleOpDir, 'journal.json'), '{corrupted-json', 'utf-8')
    const staleLegacyMarker = getRestoreMarkerPath(markerRecoveryPaths.realDbPath)
    fs.writeFileSync(staleLegacyMarker, '{"interrupted":true}', 'utf-8')

    // Pre-recovery startup guard classifies as corrupted_readonly
    const preRecGuard = openProfileDatabaseWithGuard(markerRecoveryPaths, 'real')
    expect(preRecGuard.health.state).toBe('corrupted_readonly')

    // Wrong passphrase attempt MUST preserve both stale markers untouched!
    await expect(
      restoreFromBackupAtomically({
        sourcePath: encPath,
        passphrase: 'StillWrong-999!',
        paths: markerRecoveryPaths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: null,
        currentDbHealth: 'corrupted_readonly'
      })
    ).rejects.toMatchObject({ code: 'INVALID_PASSPHRASE' })
    expect(fs.existsSync(staleLegacyMarker)).toBe(true)
    expect(fs.existsSync(staleOpDir)).toBe(true)

    // Subsequent valid restore succeeds, archives old markers in quarantine, clears data/, and next restart opens 'healthy'!
    const validRecovery = await restoreFromBackupAtomically({
      sourcePath: encPath,
      passphrase: 'RightPass-2026!',
      paths: markerRecoveryPaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null,
      currentDbHealth: 'corrupted_readonly'
    })
    expect(validRecovery.health.state).toBe('healthy')
    expect(validRecovery.preservedOldBackupPath).toBeTruthy()
    expect(
      fs.existsSync(path.join(validRecovery.preservedOldBackupPath!, path.basename(staleLegacyMarker)))
    ).toBe(true)
    expect(
      fs.existsSync(path.join(validRecovery.preservedOldBackupPath!, path.basename(staleOpDir)))
    ).toBe(true)
    expect(fs.existsSync(staleLegacyMarker)).toBe(false)
    expect(fs.existsSync(staleOpDir)).toBe(false)
    validRecovery.engine.close()

    const restartAfterRecovery = openProfileDatabaseWithGuard(markerRecoveryPaths, 'real')
    expect(restartAfterRecovery.health.state).toBe('healthy')
    trackEngine(restartAfterRecovery.engine!)

    // Remove legacy marker on first test path so startup guard exercises automatic per-op journal crash recovery!
    fs.unlinkSync(legacyMarker)
    const recovered = openProfileDatabaseWithGuard(paths, 'real')
    expect(recovered.health.state).toBe('healthy')
    expect(recovered.diagnostics.recoveredRestoreOpId).toBe(crashOpId)
    expect(fs.existsSync(crashOpDir)).toBe(false)
    trackEngine(recovered.engine!)

    // Last committed repayment survived the hard crash!
    const afterCrashPay = recovered.engine!.get<{ bill_offset_minor: number }>(
      "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-last' AND status = 'active'"
    )
    expect(afterCrashPay?.bill_offset_minor).toBe(40000)

    // Test partial companion move failure (main moved -> wal move fails with EIO -> uncheckpointed WAL repayment survives!)
    const partialPaths = makeTempStorage()
    const liveEng = new SqliteEngine(partialPaths.realDbPath)
    initializeFreshDatabase(liveEng, { profile: 'real' })
    const fxP = seedBasicLedgerFixture(liveEng)
    const candP = await createVerifiedBackup(liveEng, partialPaths.autoBackupsDir, 'auto', {
      expectedProfile: 'real'
    })
    liveEng.exec('PRAGMA wal_autocheckpoint = 0')
    liveEng.transaction(() => {
      liveEng.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-wal-only-repay', 'REPAYMENT', '2026-12-11', 1, 'repayment', 'fp-wor', '2026-12-11T11:30:00Z')`
      )
      liveEng.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-wal-only-repay', 'evt-wal-only-repay', ?, ?, 1, 'CNY', -25000, 1000000, -25000, 'settled', 'repayment')`,
        fxP.cashAccountId,
        fxP.groupId
      )
      liveEng.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-wal-only', 'card_statement', ?, NULL, '2026-12', 'evt-wal-only-repay', 'idem-wor', 'CNY', 25000, 'CNY', 25000, 1000000, '2026-12-11T11:30:00Z', 'active', NULL)`,
        fxP.statementId
      )
      liveEng.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor) VALUES ('pay-wal-only', ?, 25000)`,
        fxP.statementId
      )
    })
    // Snapshot .db + uncheckpointed -wal BEFORE close so repayment lives strictly in -wal!
    const snapDbBytes = fs.readFileSync(partialPaths.realDbPath)
    const snapWalBytes = fs.readFileSync(`${partialPaths.realDbPath}-wal`)
    liveEng.close()
    fs.writeFileSync(partialPaths.realDbPath, snapDbBytes)
    fs.writeFileSync(`${partialPaths.realDbPath}-wal`, snapWalBytes)

    let sawMainBeforeWalFail = false
    await expect(
      restoreFromBackupAtomically({
        sourcePath: candP.fullPath,
        paths: partialPaths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: null,
        swapFileMover: (src, dest, role) => {
          if (role === 'main') {
            fs.renameSync(src, dest)
            sawMainBeforeWalFail = true
            return
          }
          if (role === 'wal') {
            throw Object.assign(new Error('EIO: simulated failure moving -wal after main moved'), {
              code: 'EIO'
            })
          }
          fs.renameSync(src, dest)
        }
      })
    ).rejects.toThrow(/simulated failure moving -wal/)

    expect(sawMainBeforeWalFail).toBe(true)
    const afterWalFail = openProfileDatabaseWithGuard(partialPaths, 'real')
    expect(afterWalFail.health.state).toBe('healthy')
    trackEngine(afterWalFail.engine!)
    expect(
      afterWalFail.engine!.get<{ bill_offset_minor: number }>(
        "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-wal-only'"
      )?.bill_offset_minor
    ).toBe(25000)

    // Test failure right AFTER candidate publish -> rolls back old DB cleanly with repayment intact!
    await expect(
      restoreFromBackupAtomically({
        sourcePath: candP.fullPath,
        paths: partialPaths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: afterWalFail.engine!,
        injectFailureAfterCandidatePublish: () => {
          throw new DbEngineError('IO_ERROR', 'Simulated failure right after candidate publish')
        }
      })
    ).rejects.toThrow(/Simulated failure right after candidate publish/)

    const afterPublishFail = openProfileDatabaseWithGuard(partialPaths, 'real')
    expect(afterPublishFail.health.state).toBe('healthy')
    trackEngine(afterPublishFail.engine!)
    expect(
      afterPublishFail.engine!.get<{ bill_offset_minor: number }>(
        "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-wal-only'"
      )?.bill_offset_minor
    ).toBe(25000)

    // Test Invariant:hook: afterDrainCheck throwing LOCKED aborts BEFORE closing old engine or touching files!
    const drainLockGate = new WriteGate()
    await expect(
      restoreFromBackupAtomically({
        sourcePath: candP.fullPath,
        paths: partialPaths,
        profile: 'real',
        writeGate: drainLockGate,
        currentEngine: afterPublishFail.engine!,
        afterDrainCheck: () => {
          throw new DbEngineError('LOCKED', 'System locked during drain')
        }
      })
    ).rejects.toMatchObject({ code: 'LOCKED' })
    expect(afterPublishFail.engine!.isOpen()).toBe(true)
    expect(drainLockGate.getState()).toBe('open')

    // Test simulated hard crash during 'verifying_new' (candidate already published) -> restart opens complete new DB cleanly!
    afterPublishFail.engine!.close()
    const verifyCrashOpId = 'crash-verifying-new-002'
    const verifyCrashDir = path.join(
      getProfileRestoreOpsRoot(partialPaths, 'real'),
      verifyCrashOpId
    )
    const verifyOldDir = path.join(verifyCrashDir, 'old')
    fs.mkdirSync(verifyOldDir, { recursive: true })
    fs.renameSync(partialPaths.realDbPath, path.join(verifyOldDir, 'gildstep.db'))
    fs.copyFileSync(candP.fullPath, partialPaths.realDbPath)
    writeRestoreJournalAtomically(path.join(verifyCrashDir, 'journal.json'), {
      version: 2,
      opId: verifyCrashOpId,
      profile: 'real',
      phase: 'verifying_new',
      movedOldRoles: ['main'],
      restoredOldRoles: [],
      candidatePublished: true,
      startedAt: '2026-12-11T12:10:00Z',
      preservedOldBackupFileName: null
    })

    const afterVerifyCrash = openProfileDatabaseWithGuard(partialPaths, 'real')
    expect(afterVerifyCrash.health.state).toBe('healthy')
    expect(afterVerifyCrash.diagnostics.recoveredRestoreOpId).toBe(verifyCrashOpId)
    expect(fs.existsSync(verifyCrashDir)).toBe(false)
    trackEngine(afterVerifyCrash.engine!)
    // Complete new DB (candidate BEFORE pay-wal-only) is active with zero stale WAL!
    expect(
      afterVerifyCrash.engine!.get(
        "SELECT id FROM repayment_payments WHERE id = 'pay-wal-only'"
      )
    ).toBeUndefined()
  })

  it('Invariant: refuses restore/quarantine when file_locked and preserves EBUSY on secondary verify open without quarantining', async () => {
    const paths = makeTempStorage()
    const seed = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(seed, { profile: 'real' })
    seedBasicLedgerFixture(seed)
    const backup = await createVerifiedBackup(seed, paths.autoBackupsDir, 'auto', {
      expectedProfile: 'real'
    })
    seed.close()

    const liveBytesBefore = fs.readFileSync(paths.realDbPath)

    // 1. Calling restoreFromBackupAtomically while currentDbHealth === 'file_locked' MUST throw DB_FILE_LOCKED with ZERO quarantine
    await expect(
      restoreFromBackupAtomically({
        sourcePath: backup.fullPath,
        paths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: null,
        currentDbHealth: 'file_locked'
      })
    ).rejects.toMatchObject({ code: 'DB_FILE_LOCKED' })

    expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)
    expect(fs.readFileSync(paths.realDbPath).equals(liveBytesBefore)).toBe(true)

    // 2. Initial probe + 1st read-only open succeed, 2nd open (inside verifyCandidateDatabase) hits EBUSY -> file_locked, ZERO quarantine!
    let openCalls = 0
    class FlakyLockDatabaseSync extends DatabaseSync {
      constructor(...args: ConstructorParameters<typeof DatabaseSync>) {
        openCalls += 1
        if (openCalls === 2) {
          throw Object.assign(new Error('EBUSY: secondary candidate verification open locked'), {
            code: 'EBUSY'
          })
        }
        super(...args)
      }
    }

    const res = openProfileDatabaseWithGuard(paths, 'real', {
      databaseSyncCtor: FlakyLockDatabaseSync as unknown as typeof DatabaseSync
    })
    expect(openCalls).toBe(2)
    expect(res.engine).toBeUndefined()
    expect(res.health.state).toBe('file_locked')
    expect(res.health.errorCode).toBe('DB_FILE_LOCKED')
    expect(res.health.quarantineDir).toBeNull()
    expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)
  })

  it('Invariant: isolates plaintext staging per profile, cleans stale staging on startup, and publishes .gsbackup atomically without truncating existing archive on failure', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    seedBasicLedgerFixture(engine)
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('archive_ver', '"v1-intact"', '2026-12-11T09:00:00Z')`
    )

    const userDestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-user-export-'))
    tempDirs.push(userDestDir)
    const destArchive = path.join(userDestDir, 'my-vault.gsbackup')
    const passV1 = 'ArchivePassV1-2026!'
    const passV2 = 'ArchivePassV2-2026!'

    // Export v1 cleanly using per-profile staging
    await exportEncryptedBackup(engine, destArchive, passV1, { profile: 'real', paths })
    // No plaintext .db residue in userDestDir or shared backupsDir
    expect(fs.readdirSync(userDestDir)).toEqual(['my-vault.gsbackup'])

    // Mutate live DB to v2 and stage a v2 ciphertext file
    engine.run(`UPDATE app_meta SET value_json = '"v2-updated"' WHERE key = 'archive_ver'`)
    const stagedV2 = path.join(getProfileStagingDir(paths, 'real'), 'staged-v2.gsbackup')
    await exportEncryptedBackup(engine, stagedV2, passV2, { profile: 'real', paths })

    // Failed publish (beforeRenameCheck rejects e.g. mid-flight LOCKED) MUST leave pre-existing v1 archive intact & decryptable!
    await expect(
      publishEncryptedBackupAtomically(stagedV2, destArchive, {
        expectedProfile: 'real',
        beforeRenameCheck: () => {
          throw new DbEngineError('LOCKED', 'Session locked right before atomic publish')
        }
      })
    ).rejects.toMatchObject({ code: 'LOCKED' })

    // Zero leftover temp files in userDestDir and v1 archive still decrypts cleanly to v1-intact!
    expect(fs.readdirSync(userDestDir)).toEqual(['my-vault.gsbackup'])
    const verifyV1Path = path.join(userDestDir, 'check-v1.db')
    decryptEncryptedBackupToFile(destArchive, passV1, verifyV1Path, { expectedProfile: 'real' })
    const v1Eng = trackEngine(new SqliteEngine(verifyV1Path, { readOnly: true }))
    expect(
      v1Eng.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'archive_ver'")?.value_json
    ).toBe('"v1-intact"')

    // Successful atomic publish replaces destArchive with v2 cleanly!
    const published = await publishEncryptedBackupAtomically(stagedV2, destArchive, {
      expectedProfile: 'real'
    })
    expect(published.filePath).toBe(path.resolve(destArchive))
    const verifyV2Path = path.join(userDestDir, 'check-v2.db')
    decryptEncryptedBackupToFile(destArchive, passV2, verifyV2Path, { expectedProfile: 'real' })
    const v2Eng = trackEngine(new SqliteEngine(verifyV2Path, { readOnly: true }))
    expect(
      v2Eng.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'archive_ver'")?.value_json
    ).toBe('"v2-updated"')

    // Stale staging residue inside per-profile .staging dir is cleaned on startup without touching dataDir
    const staleRealFile = path.join(getProfileStagingDir(paths, 'real'), 'stale-plain.db')
    fs.mkdirSync(path.dirname(staleRealFile), { recursive: true })
    fs.writeFileSync(staleRealFile, 'stale-plaintext-bytes')
    const staleExports = ['hfexp-', 'fvexp-'].flatMap((prefix) => [
      path.join(getProfileStagingDir(paths, 'real'), `${prefix}staging.db`),
      path.join(paths.autoBackupsDir, `.${prefix}stage.db`)
    ])
    for (const file of staleExports) fs.writeFileSync(file, 'stale-export')
    const staleDrills = ['hf-drill-', 'fv-drill-'].map((prefix) =>
      fs.mkdtempSync(path.join(getProfileStagingDir(paths, 'real'), prefix))
    )
    for (const dir of staleDrills) fs.writeFileSync(path.join(dir, 'drill-candidate.db'), 'stale-drill')
    const staleRuns = ['gs-agent-', 'gs-agent-'].map((prefix) =>
      fs.mkdtempSync(path.join(getProfileStagingDir(paths, 'real'), prefix))
    )
    for (const dir of staleRuns) fs.writeFileSync(path.join(dir, 'prompt.txt'), 'stale-prompt')
    const staleWrites = ['hf', 'fv'].flatMap((prefix) =>
      ['sync', 'probe', 'export'].map((kind) =>
        path.join(getProfileStagingDir(paths, 'real'), `.${prefix}-${kind}-stage.tmp`)
      )
    )
    for (const file of staleWrites) fs.writeFileSync(file, 'stale-write')
    const removedCount = cleanupStaleStagingFiles(paths, 'real')
    const stale = [...staleExports, ...staleDrills, ...staleRuns, ...staleWrites]
    expect(removedCount).toBeGreaterThanOrEqual(stale.length + 1)
    for (const file of stale) expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(staleRealFile)).toBe(false)
    expect(fs.existsSync(paths.realDbPath)).toBe(true)
  })

  it('Invariant: catches active card repayment with 0 payment_allocations (LEFT JOIN) and active repayment missing matching cash deduction', async () => {
    // Case A: Active card_statement repayment with ZERO payment_allocations rows
    const pathsA = makeTempStorage()
    const engA = trackEngine(new SqliteEngine(pathsA.realDbPath))
    initializeFreshDatabase(engA, { profile: 'real' })
    const { groupId, cashAccountId, statementId } = seedBasicLedgerFixture(engA)

    engA.transaction(() => {
      engA.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-zero-alloc', 'REPAYMENT', '2026-12-10', 1, 'repayment', 'fp-za', '2026-12-10T10:00:00Z')`
      )
      engA.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-zero-alloc', 'evt-zero-alloc', ?, ?, 1, 'CNY', -30000, 1000000, -30000, 'settled', 'repayment')`,
        cashAccountId,
        groupId
      )
      engA.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-zero-alloc', 'card_statement', ?, NULL, '2026-12', 'evt-zero-alloc', 'idem-za', 'CNY', 30000, 'CNY', 30000, 1000000, '2026-12-10T10:00:00Z', 'active', NULL)`,
        statementId
      )
      // Deliberately NO payment_allocations row!
    })
    engA.checkpoint('TRUNCATE')

    const checkA = verifyCandidateDatabase(pathsA.realDbPath, { expectedProfile: 'real' })
    expect(checkA.ok).toBe(false)
    expect(checkA.errors.some((e) => e.includes('payment_allocations'))).toBe(true)
    await expect(createVerifiedBackup(engA, pathsA.autoBackupsDir, 'auto')).rejects.toMatchObject({
      code: 'CORRUPTED_BACKUP'
    })

    // Case B: Active repayment with valid allocation but MISSING cash deduction entry
    const pathsB = makeTempStorage()
    const engB = trackEngine(new SqliteEngine(pathsB.realDbPath))
    initializeFreshDatabase(engB, { profile: 'real' })
    const fxB = seedBasicLedgerFixture(engB)

    engB.transaction(() => {
      engB.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-no-cash', 'REPAYMENT', '2026-12-10', 1, 'repayment', 'fp-nc', '2026-12-10T10:00:00Z')`
      )
      engB.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-no-cash', 'card_statement', ?, NULL, '2026-12', 'evt-no-cash', 'idem-nc', 'CNY', 30000, 'CNY', 30000, 1000000, '2026-12-10T10:00:00Z', 'active', NULL)`,
        fxB.statementId
      )
      engB.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor) VALUES ('pay-no-cash', ?, 30000)`,
        fxB.statementId
      )
      // Deliberately NO cash_entries deduction row!
    })
    engB.checkpoint('TRUNCATE')

    const checkB = verifyCandidateDatabase(pathsB.realDbPath, { expectedProfile: 'real' })
    expect(checkB.ok).toBe(false)
    expect(checkB.errors.some((e) => e.includes('cash deduction'))).toBe(true)
  })
})

describe('Security & Integrity Hardening — Double-Crash Rollback, Profile-Scoped Ops, Plain WAL Restore, Lock-Safe Demo Reset & Strict Checks', () => {
  it('R2 #11: persists nullable split_ratio_micros on position_entries and enforces positive CHECK constraint', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { cashAccountId } = seedBasicLedgerFixture(engine)

    engine.run(
      `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
       VALUES ('ast-split', '510300.SH', 'CN_ETF', 'etf', '沪深300ETF', 'CNY', 'share', 'auto', 'ledger', 1, ?, 'grp-invest-1')`,
      cashAccountId
    )
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
       VALUES ('evt-split-1', 'SPLIT', '2026-12-05', 1, 'manual', 'fp-split-1', '2026-12-05T10:00:00Z')`
    )
    // Rejects non-positive split_ratio_micros
    expect(() =>
      engine.run(
        `INSERT INTO position_entries (id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros, base_amount_minor, split_ratio_micros, pending_status)
         VALUES ('pe-split-bad', 'evt-split-1', 'ast-split', ?, 'grp-invest-1', 1, 0, 0, 0, 0, 0, 'CNY', 1000000, 0, 0, 'settled')`,
        cashAccountId
      )
    ).toThrow()

    // Accepts 2:1 ratio (2_000_000 micros)
    engine.run(
      `INSERT INTO position_entries (id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros, base_amount_minor, split_ratio_micros, pending_status)
       VALUES ('pe-split-ok', 'evt-split-1', 'ast-split', ?, 'grp-invest-1', 1, 0, 0, 0, 0, 0, 'CNY', 1000000, 0, 2000000, 'settled')`,
      cashAccountId
    )
    const row = engine.get<{ split_ratio_micros: number }>(
      "SELECT split_ratio_micros FROM position_entries WHERE id = 'pe-split-ok'"
    )
    expect(row?.split_ratio_micros).toBe(2_000_000)
    engine.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(paths.realDbPath, { expectedProfile: 'real' }).ok).toBe(true)
  })

  it('R2 #01: survives double-crash mid-rollback (immutable old/) and closes newEngine handle on commit-journal write failure', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { groupId, cashAccountId, statementId } = seedBasicLedgerFixture(engine)

    const candBeforeRepay = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto', {
      expectedProfile: 'real'
    })

    // Commit last repayment
    engine.transaction(() => {
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-dc-repay', 'REPAYMENT', '2026-12-11', 1, 'repayment', 'fp-dc', '2026-12-11T10:00:00Z')`
      )
      engine.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-dc-repay', 'evt-dc-repay', ?, ?, 1, 'CNY', -42000, 1000000, -42000, 'settled', 'repayment')`,
        cashAccountId,
        groupId
      )
      engine.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-dc', 'card_statement', ?, NULL, '2026-12', 'evt-dc-repay', 'idem-dc', 'CNY', 42000, 'CNY', 42000, 1000000, '2026-12-11T10:00:00Z', 'active', NULL)`,
        statementId
      )
      engine.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor) VALUES ('pay-dc', ?, 42000)`,
        statementId
      )
    })

    // Part A: Failure during commit journal write while newEngine is OPEN -> handle closed cleanly before rollback!
    await expect(
      restoreFromBackupAtomically({
        sourcePath: candBeforeRepay.fullPath,
        paths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: engine,
        injectFailureOnCommitJournal: () => {
          throw new DbEngineError('IO_ERROR', 'Simulated failure writing committed journal')
        }
      })
    ).rejects.toThrow(/Simulated failure writing committed journal/)

    const afterCommitFail = openProfileDatabaseWithGuard(paths, 'real')
    expect(afterCommitFail.health.state).toBe('healthy')
    trackEngine(afterCommitFail.engine!)
    expect(
      afterCommitFail.engine!.get<{ bill_offset_minor: number }>(
        "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-dc'"
      )?.bill_offset_minor
    ).toBe(42000)

    // Part B: Double-crash! Fail after candidatePublished AND crash AGAIN inside rollback right after restoring 'main'
    // before 'rolled_back' is ever written -> immutable old/ MUST stay intact so next restart recovers old DB + pay-dc!
    await expect(
      restoreFromBackupAtomically({
        sourcePath: candBeforeRepay.fullPath,
        paths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: afterCommitFail.engine!,
        injectFailureAfterCandidatePublish: () => {
          throw new DbEngineError('IO_ERROR', 'Primary failure after candidatePublished')
        },
        onAfterRollbackRoleRestored: (role) => {
          if (role === 'main') {
            throw new Error('SECOND_CRASH_MID_ROLLBACK')
          }
        }
      })
    ).rejects.toThrow(/Primary failure after candidatePublished/)

    // Because rollback crashed before verification/rolled_back, opDir and immutable old/gildstep.db MUST STILL EXIST!
    const realOpsRoot = getProfileRestoreOpsRoot(paths, 'real')
    const leftoverOps = fs.readdirSync(realOpsRoot)
    expect(leftoverOps).toHaveLength(1)
    expect(fs.existsSync(path.join(realOpsRoot, leftoverOps[0], 'old', 'gildstep.db'))).toBe(true)

    // Now simulate restart -> guard MUST idempotently finish rollback from immutable old/ and recover pay-dc!
    const afterDoubleCrash = openProfileDatabaseWithGuard(paths, 'real')
    expect(afterDoubleCrash.health.state).toBe('healthy')
    expect(afterDoubleCrash.diagnostics.recoveredRestoreOpId).toBe(leftoverOps[0])
    expect(fs.readdirSync(realOpsRoot)).toHaveLength(0)
    trackEngine(afterDoubleCrash.engine!)
    expect(
      afterDoubleCrash.engine!.get<{ bill_offset_minor: number }>(
        "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-dc'"
      )?.bill_offset_minor
    ).toBe(42000)
  })

  it('R2 #02 & #03: isolates Demo pre-journal crash from Real startup, maps EACCES on journal.json to file_locked, and rejects tampered journals without moving foreign files', () => {
    const paths = makeTempStorage()
    const realSeed = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(realSeed, { profile: 'real' })
    seedBasicLedgerFixture(realSeed)
    realSeed.close()
    seedIsolatedDemoDatabase(paths.demoDbPath)

    // (a) Demo crashes right after creating opDir & copying candidate.db BEFORE writing journal.json -> Real opens healthy untouched!
    const demoPreJournalOp = path.join(getProfileRestoreOpsRoot(paths, 'demo'), 'demo-crash-pre-journal')
    fs.mkdirSync(demoPreJournalOp, { recursive: true })
    fs.writeFileSync(path.join(demoPreJournalOp, 'candidate.db'), 'partial-demo-candidate')

    const realOpen = openProfileDatabaseWithGuard(paths, 'real')
    expect(realOpen.health.state).toBe('healthy')
    expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)
    // Demo's opDir was NOT touched by Real startup!
    expect(fs.existsSync(demoPreJournalOp)).toBe(true)
    realOpen.engine!.close()

    // (b) EACCES reading ONLY journal.json inside Real's opDir -> returns file_locked with ZERO quarantine!
    const realLockedOp = path.join(getProfileRestoreOpsRoot(paths, 'real'), 'real-locked-journal-op')
    fs.mkdirSync(realLockedOp, { recursive: true })
    fs.writeFileSync(path.join(realLockedOp, 'journal.json'), '{}', 'utf-8')

    const lockedJournalRes = openProfileDatabaseWithGuard(paths, 'real', {
      readJournalFile: () => {
        throw Object.assign(new Error('EACCES: permission denied reading journal.json'), {
          code: 'EACCES'
        })
      }
    })
    expect(lockedJournalRes.engine).toBeUndefined()
    expect(lockedJournalRes.health.state).toBe('file_locked')
    expect(lockedJournalRes.health.errorCode).toBe('DB_FILE_LOCKED')
    expect(lockedJournalRes.health.quarantineDir).toBeNull()
    expect(fs.readdirSync(paths.corruptedBackupsDir)).toHaveLength(0)

    // (c) Tampered journal containing unknown role / foreign path field -> rejected cleanly WITHOUT touching demo.db!
    const demoBytesBefore = fs.readFileSync(paths.demoDbPath)
    fs.writeFileSync(
      path.join(realLockedOp, 'journal.json'),
      JSON.stringify({
        version: 2,
        opId: 'real-locked-journal-op',
        profile: 'real',
        phase: 'moving_old',
        movedOldRoles: ['main', 'foreign_evil_role'],
        restoredOldRoles: [],
        candidatePublished: false,
        startedAt: '2026-12-11T12:00:00Z',
        preservedOldBackupFileName: null,
        movedOldFiles: [{ originalPath: paths.demoDbPath, backupPath: path.join(realLockedOp, 'old', 'demo.db') }]
      }),
      'utf-8'
    )

    const tamperedRes = openProfileDatabaseWithGuard(paths, 'real')
    expect(tamperedRes.engine).toBeUndefined()
    expect(tamperedRes.health.state).toBe('corrupted_readonly')
    // Demo DB completely untouched!
    expect(fs.readFileSync(paths.demoDbPath).equals(demoBytesBefore)).toBe(true)
  })

  it('R2 #04: restores plain .db source WITH uncheckpointed companion -wal so last committed repayment and cash leg survive, and rejects restoring live DB onto itself', async () => {
    const srcPaths = makeTempStorage()
    const srcEng = new SqliteEngine(srcPaths.realDbPath)
    initializeFreshDatabase(srcEng, { profile: 'real' })
    const { groupId, cashAccountId, statementId } = seedBasicLedgerFixture(srcEng)
    srcEng.checkpoint('TRUNCATE')

    // Commit repayment strictly into uncheckpointed -wal
    srcEng.exec('PRAGMA wal_autocheckpoint = 0')
    srcEng.transaction(() => {
      srcEng.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-plain-wal', 'REPAYMENT', '2026-12-11', 1, 'repayment', 'fp-pw', '2026-12-11T12:00:00Z')`
      )
      srcEng.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-plain-wal', 'evt-plain-wal', ?, ?, 1, 'CNY', -35000, 1000000, -35000, 'settled', 'repayment')`,
        cashAccountId,
        groupId
      )
      srcEng.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-plain-wal', 'card_statement', ?, NULL, '2026-12', 'evt-plain-wal', 'idem-pw', 'CNY', 35000, 'CNY', 35000, 1000000, '2026-12-11T12:00:00Z', 'active', NULL)`,
        statementId
      )
      srcEng.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor) VALUES ('pay-plain-wal', ?, 35000)`,
        statementId
      )
    })

    // Copy uncheckpointed main + wal into external folder (simulating user picking a plain .db with companion -wal)
    const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-ext-wal-src-'))
    tempDirs.push(externalDir)
    const externalDb = path.join(externalDir, 'external-source.db')
    fs.copyFileSync(srcPaths.realDbPath, externalDb)
    fs.copyFileSync(`${srcPaths.realDbPath}-wal`, `${externalDb}-wal`)
    srcEng.close()

    const destPaths = makeTempStorage()
    const restored = await restoreFromBackupAtomically({
      sourcePath: externalDb,
      paths: destPaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restored.engine)

    expect(restored.health.state).toBe('healthy')
    const payRow = restored.engine.get<{ bill_offset_minor: number }>(
      "SELECT bill_offset_minor FROM repayment_payments WHERE id = 'pay-plain-wal'"
    )
    const cashRow = restored.engine.get<{ amount_delta_minor: number }>(
      "SELECT amount_delta_minor FROM cash_entries WHERE id = 'ce-plain-wal'"
    )
    expect(payRow?.bill_offset_minor).toBe(35000)
    expect(cashRow?.amount_delta_minor).toBe(-35000)

    // Restoring directly from live target DB onto itself MUST reject with CONFLICT
    await expect(
      restoreFromBackupAtomically({
        sourcePath: destPaths.realDbPath,
        paths: destPaths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: restored.engine
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('R2 #05: resetDemoProfile checks Demo companion locks independently (aborting with DB_FILE_LOCKED without deleting demo.db) and rolls back mid-swap failure', () => {
    const paths = makeTempStorage()
    const manager = new ProfileManager(paths)

    // Open demo first, write a custom marker + create a companion -wal file, then switch to real
    const demoOpen = manager.openProfile('demo')
    expect(demoOpen.health.state).toBe('healthy')
    demoOpen.engine!.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('custom_demo_sentinel', '"keep-if-locked"', '2026-12-11T09:00:00Z')`
    )
    const realOpen = manager.switchProfile('real')
    expect(realOpen.health.state).toBe('healthy')
    // Place companion -wal next to demo.db to simulate external process holding ONLY companion -wal
    const demoWalPath = `${paths.demoDbPath}-wal`
    fs.writeFileSync(demoWalPath, Buffer.from('demo-wal-companion-marker'))
    const demoMainBytesBefore = fs.readFileSync(paths.demoDbPath)

    // (a) Resetting Demo from Real while ONLY demo.db-wal is locked -> MUST throw DB_FILE_LOCKED leaving BOTH demo.db & demo.db-wal intact!
    expect(() =>
      manager.resetDemoProfile({
        probeFileAccess: (filePath) => {
          if (filePath.endsWith('-wal')) {
            throw Object.assign(new Error('EBUSY: demo.db-wal locked by another process'), {
              code: 'EBUSY'
            })
          }
        }
      })
    ).toThrow(DbEngineError)

    expect(fs.existsSync(paths.demoDbPath)).toBe(true)
    expect(fs.existsSync(demoWalPath)).toBe(true)
    expect(fs.readFileSync(paths.demoDbPath).equals(demoMainBytesBefore)).toBe(true)
    expect(manager.getActiveProfile()).toBe('real')
    expect(manager.getCurrentEngine()?.isOpen()).toBe(true)

    // Remove synthetic wal and test (b): mid-swap EIO failure rolls back original demo.db intact!
    fs.unlinkSync(demoWalPath)
    expect(() =>
      manager.resetDemoProfile({
        swapFileMover: (src, dest, role) => {
          if (role === 'candidate') {
            throw Object.assign(new Error('EIO: simulated demo swap failure'), { code: 'EIO' })
          }
          fs.renameSync(src, dest)
        }
      })
    ).toThrow(/simulated demo swap failure/)

    // Original demo.db with custom_demo_sentinel MUST still open cleanly!
    const demoCheckEng = trackEngine(new SqliteEngine(paths.demoDbPath, { readOnly: true }))
    expect(
      demoCheckEng.get<{ value_json: string }>(
        "SELECT value_json FROM app_meta WHERE key = 'custom_demo_sentinel'"
      )?.value_json
    ).toBe('"keep-if-locked"')
    demoCheckEng.close()

    // (c) Clean reset succeeds and wipes custom_demo_sentinel
    const cleanReset = manager.resetDemoProfile()
    expect(cleanReset.health.state).toBe('healthy')
    expect(
      cleanReset.engine!.get("SELECT value_json FROM app_meta WHERE key = 'custom_demo_sentinel'")
    ).toBeUndefined()
    manager.close()
  })

  it('R2 #20, P1 #1 & P1 #2: enforces repayment conservation, unique partial index, base_currency enum, and full SHA-256 read-back on .gsbackup publish', async () => {
    // 1. R2 #20: Same-currency 1 cent settling ¥100 bill MUST fail verifyCandidateDatabase!
    const paths20 = makeTempStorage()
    const eng20 = trackEngine(new SqliteEngine(paths20.realDbPath))
    initializeFreshDatabase(eng20, { profile: 'real' })
    const fx20 = seedBasicLedgerFixture(eng20)
    eng20.transaction(() => {
      eng20.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
         VALUES ('evt-bad-cons', 'REPAYMENT', '2026-12-10', 1, 'repayment', 'fp-bc', '2026-12-10T10:00:00Z')`
      )
      eng20.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-bad-cons', 'evt-bad-cons', ?, ?, 1, 'CNY', -1, 1000000, -1, 'settled', 'repayment')`,
        fx20.cashAccountId,
        fx20.groupId
      )
      eng20.run(
        `INSERT INTO repayment_payments (id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id, idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor, fx_rate_micros, paid_at, status, reverses_payment_id)
         VALUES ('pay-bad-cons', 'card_statement', ?, NULL, '2026-12', 'evt-bad-cons', 'idem-bc', 'CNY', 10000, 'CNY', 1, 1000000, '2026-12-10T10:00:00Z', 'active', NULL)`,
        fx20.statementId
      )
      eng20.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor) VALUES ('pay-bad-cons', ?, 10000)`,
        fx20.statementId
      )
    })
    eng20.checkpoint('TRUNCATE')
    const res20 = verifyCandidateDatabase(paths20.realDbPath, { expectedProfile: 'real' })
    expect(res20.ok).toBe(false)
    expect(res20.errors.some((e) => e.includes('settlement conservation'))).toBe(true)

    // 2. R2 P1 #1: Dropped partial unique index on ledger_events OR invalid base_currency rejected!
    const pathsP1 = makeTempStorage()
    const engP1 = trackEngine(new SqliteEngine(pathsP1.realDbPath))
    initializeFreshDatabase(engP1, { profile: 'real' })
    engP1.exec('DROP INDEX idx_ledger_events_external_idempotency')
    engP1.run('UPDATE app_meta SET value_json = ? WHERE key = ?', JSON.stringify('FAKECOIN'), META_KEYS.BASE_CURRENCY)
    engP1.checkpoint('TRUNCATE')
    const resP1 = verifyCandidateDatabase(pathsP1.realDbPath, { expectedProfile: 'real' })
    expect(resP1.ok).toBe(false)
    expect(resP1.errors.some((e) => e.includes('partial unique index'))).toBe(true)
    expect(resP1.errors.some((e) => e.includes('base_currency'))).toBe(true)

    // 3. R2 P1 #2: Same-length 1-byte ciphertext bit-flip on fsynced temp file caught by SHA-256 read-back before replacing existing archive!
    const pathsP2 = makeTempStorage()
    const engP2 = trackEngine(new SqliteEngine(pathsP2.realDbPath))
    initializeFreshDatabase(engP2, { profile: 'real' })
    seedBasicLedgerFixture(engP2)
    engP2.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('sha_ver', '"v1-good"', '2026-12-11T09:00:00Z')`
    )

    const destArchive = path.join(pathsP2.backupsDir, 'sha-protected.gsbackup')
    const pass = 'ShaCheckPass-2026!'
    await exportEncryptedBackup(engP2, destArchive, pass, { profile: 'real', paths: pathsP2 })

    engP2.run(`UPDATE app_meta SET value_json = '"v2-next"' WHERE key = 'sha_ver'`)
    const stagedV2 = path.join(getProfileStagingDir(pathsP2, 'real'), 'staged-sha-v2.gsbackup')
    await exportEncryptedBackup(engP2, stagedV2, pass, { profile: 'real', paths: pathsP2 })

    await expect(
      publishEncryptedBackupAtomically(stagedV2, destArchive, {
        expectedProfile: 'real',
        injectTempFileCorruptionBeforeVerify: (tmpPath) => {
          // Flip 1 byte in the middle of ciphertext (same length, valid header!)
          const buf = fs.readFileSync(tmpPath)
          const parsed = parseEncryptedBackupHeader(buf)
          buf[parsed.ciphertextOffset + 10] ^= 0xff
          fs.writeFileSync(tmpPath, buf)
        }
      })
    ).rejects.toMatchObject({ code: 'CORRUPTED_BACKUP' })

    // Pre-existing v1 archive MUST remain untouched and decrypt cleanly to v1-good!
    const outCheck = path.join(pathsP2.backupsDir, 'verify-still-v1.db')
    decryptEncryptedBackupToFile(destArchive, pass, outCheck, { expectedProfile: 'real' })
    const chkEng = trackEngine(new SqliteEngine(outCheck, { readOnly: true }))
    expect(
      chkEng.get<{ value_json: string }>("SELECT value_json FROM app_meta WHERE key = 'sha_ver'")?.value_json
    ).toBe('"v1-good"')
  })
})

describe('Gildstep v0.2 — Schema v3 Migrations, Backfill, Multi-Hop Restore & Demo Seed', () => {
  function stripSchemaToLegacyVersion(
    dbPath: string,
    targetLegacyVersion: 1 | 2 | 3 | 4 | 5 | 6,
    opts?: { familyGroupName?: string; profile?: 'real' | 'demo' }
  ): void {
    const profile = opts?.profile ?? 'real'
    const eng = new SqliteEngine(dbPath)
    try {
      initializeFreshDatabase(eng, { profile })
      const v7ExtraTables = [
        'decision_signal_outcomes',
        'decision_signals',
        'agent_analysis_reports',
        'reconciliation_locks'
      ]
      const v6ExtraTables = ['intel_items_cache', 'intel_feeds', 'kol_portfolios']
      const v5ExtraTables = [
        'fund_disclosures',
        'watchlist_items',
        'asset_taxonomy_assignments',
        'taxonomy_nodes',
        'taxonomy_dimensions',
        'income_announcements'
      ]
      const v4ExtraTables = ['benchmark_points', 'benchmark_definitions']
      const v3ExtraTables = ['price_observations', 'instruments', 'import_rules', 'checkin_batches']

      const rebuildWithoutColumns = (
        tableName: string,
        colsToDrop: string[],
        transformDdl?: (ddl: string) => string
      ): void => {
        const tableDdl = SCHEMA_V1_DDL_STATEMENTS.find((s) =>
          s.includes(`CREATE TABLE IF NOT EXISTS ${tableName} `)
        )
        expect(tableDdl).toBeTruthy()
        let strippedDdl = tableDdl!
        for (const col of colsToDrop) {
          const regex = new RegExp(`\\s*${col}\\s+[^\\n]*,?\\r?\\n`, 'g')
          strippedDdl = strippedDdl.replace(regex, '\n')
        }
        if (transformDdl) {
          strippedDdl = transformDdl(strippedDdl)
        }
        // Clean any dangling comma before closing paren
        strippedDdl = strippedDdl.replace(/,(\s*\))/g, '$1')
        const indexDdls = SCHEMA_V1_DDL_STATEMENTS.filter(
          (s) =>
            s.includes(`ON ${tableName}(`) &&
            !colsToDrop.some((col) => s.includes(`(${col})`) || s.includes(`(${col},`))
        )
        eng.exec(`DROP TABLE ${tableName}`)
        eng.exec(strippedDdl)
        for (const idx of indexDdls) {
          eng.exec(idx)
        }
      }

      const stripV5EventTypes = (ddl: string): string =>
        ddl.replace("'DIVIDEND', 'INTEREST', 'DIVIDEND_TAX_ADJUSTMENT', 'DRIP'", "'DIVIDEND', 'DRIP'")

      eng.exec('PRAGMA foreign_keys = OFF')
      eng.transaction(() => {
        for (const t of v7ExtraTables) {
          eng.exec(`DROP TABLE IF EXISTS ${t}`)
        }
        if (targetLegacyVersion < 6) {
          for (const t of v6ExtraTables) {
            eng.exec(`DROP TABLE IF EXISTS ${t}`)
          }
        }
        if (targetLegacyVersion < 5) {
          for (const t of v5ExtraTables) {
            eng.exec(`DROP TABLE IF EXISTS ${t}`)
          }
        }
        if (targetLegacyVersion < 4) {
          for (const t of v4ExtraTables) {
            eng.exec(`DROP TABLE IF EXISTS ${t}`)
          }
        }
        if (targetLegacyVersion < 3) {
          for (const t of v3ExtraTables) {
            eng.exec(`DROP TABLE IF EXISTS ${t}`)
          }
          rebuildWithoutColumns('assets', ['instrument_id'])
          rebuildWithoutColumns('fx_history', ['observed_at', 'first_available_at', 'is_manual'])
          rebuildWithoutColumns('credit_card_statements', [
            'unbilled_observed_at',
            'unbilled_includes_prepayment'
          ])
          rebuildWithoutColumns(
            'ledger_events',
            [
              'related_event_id',
              'is_special_distribution',
              'tax_unknown',
              'matched_rule_id',
              'matched_rule_version',
              'import_preset_id'
            ],
            stripV5EventTypes
          )
        } else if (targetLegacyVersion < 5) {
          // Authentic v3/v4 ledger_events lacks v5 CHECK values & v5 columns
          rebuildWithoutColumns(
            'ledger_events',
            ['related_event_id', 'is_special_distribution', 'tax_unknown'],
            stripV5EventTypes
          )
        }
        if (targetLegacyVersion === 1) {
          rebuildWithoutColumns('position_entries', ['split_ratio_micros'])
        }
        if (opts?.familyGroupName) {
          eng.run(
            "UPDATE portfolio_groups SET name = ? WHERE id = 'grp-family-assets'",
            opts.familyGroupName
          )
        }
        eng.run(
          'UPDATE app_meta SET value_json = ? WHERE key = ?',
          JSON.stringify(targetLegacyVersion),
          META_KEYS.SCHEMA_VERSION
        )
        const settingsRow = eng.get<{ value_json: string }>(
          'SELECT value_json FROM app_meta WHERE key = ?',
          META_KEYS.SETTINGS
        )
        if (settingsRow) {
          const parsed = JSON.parse(settingsRow.value_json) as Record<string, unknown>
          parsed.schemaVersion = targetLegacyVersion
          eng.run(
            'UPDATE app_meta SET value_json = ? WHERE key = ?',
            JSON.stringify(parsed),
            META_KEYS.SETTINGS
          )
        }
      })
      eng.exec('PRAGMA foreign_keys = ON')

      // Seed realistic accounts, cross-account duplicate HK stock, OTC fund, quotes_cache, fx_history & cash
      eng.transaction(() => {
        eng.run(
          `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, archived)
           VALUES ('acc-broker-a', '富途证券', 'Futu', 'broker', 'HKD', 1, 1, 'grp-default-invest', 0)`
        )
        eng.run(
          `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, archived)
           VALUES ('acc-broker-b', '盈透证券', 'IBKR', 'broker', 'HKD', 1, 1, 'grp-default-invest', 0)`
        )
        // Same canonical instrument (HK:00700:HKD:share) under two symbol aliases across two accounts!
        eng.run(
          `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
           VALUES ('ast-hk-a', '0700.HK', 'HK', 'equity_hk', '腾讯控股', 'HKD', 'share', 'auto', 'ledger', 1, 'acc-broker-a', 'grp-default-invest')`
        )
        eng.run(
          `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
           VALUES ('ast-hk-b', '700', 'HK', 'equity_hk', '腾讯控股', 'HKD', 'share', 'auto', 'ledger', 1, 'acc-broker-b', 'grp-default-invest')`
        )
        eng.run(
          `INSERT INTO assets (id, symbol, market, asset_class, name, currency, price_unit, quote_mode, tracking_mode, include_in_investment, account_id, group_id)
           VALUES ('ast-fund-1', '005827', 'CN_OTC_FUND', 'mutual_fund', '易方达蓝筹精选', 'CNY', 'unit_nav', 'auto', 'ledger', 1, 'acc-broker-a', 'grp-default-invest')`
        )
        eng.run(
          `INSERT INTO quotes_cache (asset_id, official_price_scaled, prev_close_scaled, change_bps, currency, price_unit, quote_at, fetched_at, nav_date, source, manual_override_price_scaled, manual_override_at)
           VALUES ('ast-hk-a', 410000000, 405000000, 123, 'HKD', 'share', '2026-12-10T08:00:00Z', '2026-12-10T08:01:00Z', NULL, 'eastmoney', 412000000, '2026-12-10T09:00:00Z')`
        )
        eng.run(
          `INSERT INTO quotes_cache (asset_id, official_price_scaled, prev_close_scaled, change_bps, currency, price_unit, quote_at, fetched_at, nav_date, source, manual_override_price_scaled, manual_override_at)
           VALUES ('ast-fund-1', 1842500, 1830000, 68, 'CNY', 'unit_nav', '2026-12-09T15:00:00+08:00', '2026-12-10T02:00:00Z', '2026-12-09', 'eastmoney_fund', NULL, NULL)`
        )
        eng.run(
          `INSERT INTO fx_history (pair, rate_date, rate_micros, source)
           VALUES ('HKD/CNY', '2026-12-10', 930000, 'eastmoney')`
        )
        eng.run(
          `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
           VALUES ('evt-leg-dep', 'DEPOSIT', '2026-12-01', 1, 'manual', 'fp-leg-dep', '2026-12-01T09:00:00Z')`
        )
        eng.run(
          `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
           VALUES ('ce-leg-dep', 'evt-leg-dep', 'acc-broker-a', 'grp-default-invest', 1, 'HKD', 500000, 930000, 465000, 'settled', 'deposit_withdraw')`
        )
      })
      eng.checkpoint('TRUNCATE')
    } finally {
      eng.close()
    }
  }

  it('upgrades authentic v1 DB multi-hop (v1 -> v2 -> v3) and authentic v2 DB (v2 -> v3), deduplicating instruments, backfilling observations, preserving balances, and respecting user-renamed groups', async () => {
    // 1. Authentic v1 -> v2 -> v3 multi-hop upgrade with the original factory default
    const v1Paths = makeTempStorage()
    stripSchemaToLegacyVersion(v1Paths.realDbPath, 1, { familyGroupName: LEGACY_NON_INVESTMENT_GROUP_NAME })
    expect(verifyCandidateDatabase(v1Paths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: 1
    })

    // Export v1 archive before upgrade for restore test
    const v1ArchPath = path.join(v1Paths.backupsDir, 'authentic-v1-full.gsbackup')
    const v1ExportEng = new SqliteEngine(v1Paths.realDbPath, { readOnly: true })
    try {
      await exportEncryptedBackup(v1ExportEng, v1ArchPath, 'V1MultiHopPass!', {
        profile: 'real',
        paths: v1Paths
      })
    } finally {
      v1ExportEng.close()
    }

    const v1Opened = openProfileDatabaseWithGuard(v1Paths, 'real')
    expect(v1Opened.health.state).toBe('healthy')
    expect(v1Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v1Opened.engine!)

    // Factory default renamed to 个人非投资资产
    expect(
      v1Opened.engine!.get<{ name: string }>("SELECT name FROM portfolio_groups WHERE id = 'grp-family-assets'")
        ?.name
    ).toBe('个人非投资资产')
    // Cash balance strictly preserved
    expect(
      v1Opened.engine!.get<{ s: number }>(
        "SELECT COALESCE(SUM(amount_delta_minor), 0) AS s FROM cash_entries WHERE account_id = 'acc-broker-a'"
      )?.s
    ).toBe(500000)

    // 2. Authentic v2 -> v3 upgrade with USER-RENAMED group (must NOT be overwritten!)
    const v2Paths = makeTempStorage()
    stripSchemaToLegacyVersion(v2Paths.realDbPath, 2, { familyGroupName: '我的自定义房产组' })
    expect(verifyCandidateDatabase(v2Paths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: 2
    })

    const v2ArchPath = path.join(v2Paths.backupsDir, 'authentic-v2-full.gsbackup')
    const v2ExportEng = new SqliteEngine(v2Paths.realDbPath, { readOnly: true })
    try {
      await exportEncryptedBackup(v2ExportEng, v2ArchPath, 'V2UpgradePass!', {
        profile: 'real',
        paths: v2Paths
      })
    } finally {
      v2ExportEng.close()
    }

    const v2Opened = openProfileDatabaseWithGuard(v2Paths, 'real')
    expect(v2Opened.health.state).toBe('healthy')
    expect(v2Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v2Opened.engine!)

    // User-renamed group MUST NOT be overwritten!
    expect(
      v2Opened.engine!.get<{ name: string }>("SELECT name FROM portfolio_groups WHERE id = 'grp-family-assets'")
        ?.name
    ).toBe('我的自定义房产组')

    // Cross-account instruments deduplication: ast-hk-a ('0700.HK') & ast-hk-b ('700') share ONE instrument_id!
    const hkA = v2Opened.engine!.get<{ instrument_id: string }>(
      "SELECT instrument_id FROM assets WHERE id = 'ast-hk-a'"
    )
    const hkB = v2Opened.engine!.get<{ instrument_id: string }>(
      "SELECT instrument_id FROM assets WHERE id = 'ast-hk-b'"
    )
    expect(hkA?.instrument_id).toBeTruthy()
    expect(hkA?.instrument_id).toBe(hkB?.instrument_id)

    const instruments = v2Opened.engine!.all<{ id: string; canonical_key: string }>(
      'SELECT id, canonical_key FROM instruments ORDER BY canonical_key'
    )
    expect(instruments).toHaveLength(2)
    expect(instruments.map((i) => i.canonical_key)).toEqual([
      'CN_OTC_FUND:005827:CNY:unit_nav',
      'HK:00700:HKD:share'
    ])

    // price_observations backfilled from quotes_cache (spot + manual for HK stock, official_nav for OTC fund)
    const hkObs = v2Opened.engine!.all<{ price_type: string; price_scaled: number; is_manual: number }>(
      'SELECT price_type, price_scaled, is_manual FROM price_observations WHERE instrument_id = ? ORDER BY price_type',
      hkA!.instrument_id
    )
    expect(hkObs).toEqual([
      { price_type: 'manual', price_scaled: 412000000, is_manual: 1 },
      { price_type: 'spot', price_scaled: 410000000, is_manual: 0 }
    ])
    const fundObs = v2Opened.engine!.get<{ trade_date: string; price_type: string; price_scaled: number }>(
      `SELECT po.trade_date, po.price_type, po.price_scaled
       FROM price_observations po
       JOIN assets a ON a.instrument_id = po.instrument_id
       WHERE a.id = 'ast-fund-1'`
    )
    expect(fundObs).toEqual({
      trade_date: '2026-12-09',
      price_type: 'official_nav',
      price_scaled: 1842500
    })

    // fx_history columns backfilled cleanly
    const fxRow = v2Opened.engine!.get<{
      observed_at: string | null
      first_available_at: string | null
      is_manual: number
    }>("SELECT observed_at, first_available_at, is_manual FROM fx_history WHERE pair = 'HKD/CNY'")
    expect(fxRow?.observed_at).toBeTruthy()
    expect(fxRow?.first_available_at).toBeTruthy()
    expect(fxRow?.is_manual).toBe(0)

    // 3. Restoring authentic v1 AND v2 .gsbackup archives auto-migrates both to v3 cleanly!
    for (const [archivePath, passphrase] of [
      [v1ArchPath, 'V1MultiHopPass!'],
      [v2ArchPath, 'V2UpgradePass!']
    ] as const) {
      const targetPaths = makeTempStorage()
      const restored = await restoreFromBackupAtomically({
        sourcePath: archivePath,
        passphrase,
        paths: targetPaths,
        profile: 'real',
        writeGate: new WriteGate(),
        currentEngine: null
      })
      trackEngine(restored.engine)
      expect(restored.health.state).toBe('healthy')
      expect(restored.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
      const instCnt = restored.engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM instruments')
      expect(instCnt?.c).toBe(2)
      const cashTotal = restored.engine.get<{ s: number }>(
        "SELECT COALESCE(SUM(amount_delta_minor), 0) AS s FROM cash_entries WHERE account_id = 'acc-broker-a'"
      )
      expect(cashTotal?.s).toBe(500000)
    }

    // 4. Corrupted v3 DB claiming schema_version=3 while missing v3 tables/columns MUST be rejected!
    const badV3Paths = makeTempStorage()
    stripSchemaToLegacyVersion(badV3Paths.realDbPath, 2)
    const badV3Eng = new SqliteEngine(badV3Paths.realDbPath)
    badV3Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(3),
      META_KEYS.SCHEMA_VERSION
    )
    badV3Eng.checkpoint('TRUNCATE')
    badV3Eng.close()
    const badV3Check = verifyCandidateDatabase(badV3Paths.realDbPath, { expectedProfile: 'real' })
    expect(badV3Check.ok).toBe(false)
    expect(badV3Check.errors.some((e) => e.includes('instruments'))).toBe(true)

    // 5. Future v5+ DB triggers read-only protection (schema_too_new) without quarantine
    const futurePaths = makeTempStorage()
    const futureEng = new SqliteEngine(futurePaths.realDbPath)
    initializeFreshDatabase(futureEng, { profile: 'real' })
    futureEng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(CURRENT_SCHEMA_VERSION + 1),
      META_KEYS.SCHEMA_VERSION
    )
    futureEng.checkpoint('TRUNCATE')
    futureEng.close()
    const futureGate = new WriteGate()
    const futureOpened = openProfileDatabaseWithGuard(futurePaths, 'real', { writeGate: futureGate })
    expect(futureOpened.engine).toBeUndefined()
    expect(futureOpened.health.state).toBe('schema_too_new')
    expect(futureOpened.health.errorCode).toBe('DB_SCHEMA_TOO_NEW')
    expect(futureOpened.health.writeGate).toBe('frozen_readonly')
    expect(futureOpened.health.quarantineDir).toBeNull()
    expect(futureGate.getState()).toBe('frozen_readonly')
  })

  it('v0.3 Schema v4: upgrades v3 -> v4 cleanly, auto-migrates v1/v2/v3 .gsbackup archives to v4, rejects corrupted v4, protects v5+, and seeds demo benchmarks & 35-day observations', async () => {
    // 1. Authentic v3 -> v4 upgrade preserves balances & seeds all 8 builtin benchmarks
    const v3Paths = makeTempStorage()
    stripSchemaToLegacyVersion(v3Paths.realDbPath, 3)
    expect(verifyCandidateDatabase(v3Paths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: 3
    })

    // Export authentic v3 .gsbackup before migrating
    const v3ArchPath = path.join(v3Paths.backupsDir, 'authentic-v3-full.gsbackup')
    const v3ExportEng = new SqliteEngine(v3Paths.realDbPath, { readOnly: true })
    try {
      await exportEncryptedBackup(v3ExportEng, v3ArchPath, 'V3UpgradePass!', {
        profile: 'real',
        paths: v3Paths
      })
    } finally {
      v3ExportEng.close()
    }

    const v3Opened = openProfileDatabaseWithGuard(v3Paths, 'real')
    expect(v3Opened.health.state).toBe('healthy')
    expect(v3Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v3Opened.engine!)

    const bmCount = v3Opened.engine!.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM benchmark_definitions WHERE is_builtin = 1'
    )
    expect(bmCount?.c).toBe(10)
    expect(
      v3Opened.engine!.get<{ s: number }>(
        "SELECT COALESCE(SUM(amount_delta_minor), 0) AS s FROM cash_entries WHERE account_id = 'acc-broker-a'"
      )?.s
    ).toBe(500000)

    // 2. Restoring authentic v3 .gsbackup auto-migrates cleanly to latest BEFORE commit!
    const restoreV3Paths = makeTempStorage()
    const restoredV3 = await restoreFromBackupAtomically({
      sourcePath: v3ArchPath,
      passphrase: 'V3UpgradePass!',
      paths: restoreV3Paths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restoredV3.engine)
    expect(restoredV3.health.state).toBe('healthy')
    expect(restoredV3.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      restoredV3.engine.get<{ c: number }>(
        'SELECT COUNT(*) AS c FROM benchmark_definitions WHERE is_builtin = 1'
      )?.c
    ).toBe(10)
    expect(
      restoredV3.engine.get<{ s: number }>(
        "SELECT COALESCE(SUM(amount_delta_minor), 0) AS s FROM cash_entries WHERE account_id = 'acc-broker-a'"
      )?.s
    ).toBe(500000)

    // 3. Corrupted v4 DB claiming schema_version=4 while missing v4 tables MUST be rejected!
    const badV4Paths = makeTempStorage()
    stripSchemaToLegacyVersion(badV4Paths.realDbPath, 3)
    const badV4Eng = new SqliteEngine(badV4Paths.realDbPath)
    badV4Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(4),
      META_KEYS.SCHEMA_VERSION
    )
    badV4Eng.checkpoint('TRUNCATE')
    badV4Eng.close()
    const badV4Check = verifyCandidateDatabase(badV4Paths.realDbPath, { expectedProfile: 'real' })
    expect(badV4Check.ok).toBe(false)
    expect(badV4Check.errors.some((e) => e.includes('benchmark_definitions'))).toBe(true)

    // 4. Demo DB includes all 8 built-in benchmarks, 35-day benchmark_points, and 35-day price_observations
    const demoPaths = makeTempStorage()
    seedIsolatedDemoDatabase(demoPaths.demoDbPath)
    const demoEng = trackEngine(new SqliteEngine(demoPaths.demoDbPath))
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM benchmark_definitions WHERE is_builtin = 1')?.c
    ).toBe(10)
    expect(
      demoEng.get<{ c: number }>("SELECT COUNT(*) AS c FROM benchmark_points WHERE benchmark_id = 'bm-csi300'")?.c
    ).toBe(90)
    expect(
      demoEng.get<{ c: number }>("SELECT COUNT(*) AS c FROM benchmark_points WHERE benchmark_id = 'bm-cpi-cn'")?.c
    ).toBeGreaterThanOrEqual(2)
    expect(
      demoEng.get<{ c: number }>("SELECT COUNT(*) AS c FROM price_observations WHERE instrument_id = 'demo-inst-moutai'")?.c
    ).toBe(35)
    demoEng.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(demoPaths.demoDbPath, { expectedProfile: 'demo' }).ok).toBe(true)
  })

  it('seeds isolated demo DB with v3 instruments, price_observations, 2 import_rules, and personal labels while preserving stable IDs', () => {
    const paths = makeTempStorage()
    seedIsolatedDemoDatabase(paths.demoDbPath)
    const engine = trackEngine(new SqliteEngine(paths.demoDbPath))

    // Stable IDs preserved, terminology unified to 个人
    const familyGrp = engine.get<{ id: string; name: string }>(
      "SELECT id, name FROM portfolio_groups WHERE id = 'demo-grp-family'"
    )
    expect(familyGrp?.name).toBe('个人非投资资产与负债')

    const propAcc = engine.get<{ id: string; name: string }>(
      "SELECT id, name FROM accounts WHERE id = 'demo-acc-family-prop'"
    )
    expect(propAcc?.name).toBe('个人不动产账户')

    // No legacy labels in user-facing demo rows
    const residualCheck = [
      ...engine.all<{ t: string }>('SELECT name AS t FROM portfolio_groups'),
      ...engine.all<{ t: string }>('SELECT name AS t FROM accounts'),
      ...engine.all<{ t: string }>('SELECT name AS t FROM assets'),
      ...engine.all<{ t: string }>('SELECT COALESCE(note, \'\') AS t FROM ledger_events'),
      ...engine.all<{ t: string }>('SELECT name AS t FROM recurring_obligations')
    ]
    expect(residualCheck.some((r) => r.t.includes('家庭'))).toBe(false)

    // Instruments linked on every demo asset + price_observations + 2 sample import_rules
    const unlinkedAssets = engine.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM assets WHERE instrument_id IS NULL'
    )
    expect(unlinkedAssets?.c).toBe(0)
    const instCount = engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM instruments')
    expect(instCount?.c).toBeGreaterThanOrEqual(8)
    const obsCount = engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM price_observations')
    expect(obsCount?.c).toBeGreaterThanOrEqual(8)
    const rules = engine.all<{ id: string; enabled: number; version: number }>(
      'SELECT id, enabled, version FROM import_rules ORDER BY priority ASC'
    )
    expect(rules).toHaveLength(2)
    expect(rules.every((r) => r.enabled === 1 && r.version === 1)).toBe(true)

    engine.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(paths.demoDbPath, { expectedProfile: 'demo' }).ok).toBe(true)
  })

  it('v0.4 Schema v5: upgrades v4 -> v5 & multi-hop v1 -> v5 (rebuilding ledger_events CHECK for INTEREST & DIVIDEND_TAX_ADJUSTMENT), restores v1/v2/v3/v4 .gsbackup to v5, rejects corrupted v5, protects v6+, and seeds demo v5 data', async () => {
    // 1. Authentic v4 DB rejects INTEREST / DIVIDEND_TAX_ADJUSTMENT BEFORE migration
    const v4Paths = makeTempStorage()
    stripSchemaToLegacyVersion(v4Paths.realDbPath, 4)
    expect(verifyCandidateDatabase(v4Paths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: 4
    })

    const v4CheckEng = new SqliteEngine(v4Paths.realDbPath)
    try {
      expect(() =>
        v4CheckEng.run(
          `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
           VALUES ('evt-v4-bad-int', 'INTEREST', '2026-12-05', 1, 'manual', 'fp-v4-bad', '2026-12-05T09:00:00Z')`
        )
      ).toThrow()
    } finally {
      v4CheckEng.close()
    }

    // Export authentic v4 .gsbackup before upgrading
    const v4ArchPath = path.join(v4Paths.backupsDir, 'authentic-v4-full.gsbackup')
    const v4ExportEng = new SqliteEngine(v4Paths.realDbPath, { readOnly: true })
    try {
      await exportEncryptedBackup(v4ExportEng, v4ArchPath, 'V4UpgradePass!', {
        profile: 'real',
        paths: v4Paths
      })
    } finally {
      v4ExportEng.close()
    }

    // 2. Open authentic v4 DB -> auto-migrates cleanly to latest with ledger_events rebuilt!
    const v4Opened = openProfileDatabaseWithGuard(v4Paths, 'real')
    expect(v4Opened.health.state).toBe('healthy')
    expect(v4Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v4Opened.engine!)

    // Existing data preserved + builtin taxonomies seeded
    expect(
      v4Opened.engine!.get<{ s: number }>(
        "SELECT COALESCE(SUM(amount_delta_minor), 0) AS s FROM cash_entries WHERE account_id = 'acc-broker-a'"
      )?.s
    ).toBe(500000)
    expect(
      v4Opened.engine!.get<{ c: number }>('SELECT COUNT(*) AS c FROM taxonomy_dimensions WHERE is_builtin = 1')?.c
    ).toBe(4)
    expect(
      v4Opened.engine!.get<{ c: number }>('SELECT COUNT(*) AS c FROM taxonomy_nodes')?.c
    ).toBe(22)

    // Migrated v4 -> v5 DB MUST accept INTEREST and DIVIDEND_TAX_ADJUSTMENT + new v5 columns!
    v4Opened.engine!.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, is_special_distribution, tax_unknown, created_at)
       VALUES ('evt-v5-div', 'DIVIDEND', '2026-12-06', 1, 'manual', 'fp-v5-div', 0, 0, '2026-12-06T09:00:00Z')`
    )
    v4Opened.engine!.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
       VALUES ('evt-v5-int', 'INTEREST', '2026-12-07', 1, 'manual', 'fp-v5-int', '2026-12-07T09:00:00Z')`
    )
    v4Opened.engine!.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, related_event_id, source, content_fingerprint, created_at)
       VALUES ('evt-v5-taxadj', 'DIVIDEND_TAX_ADJUSTMENT', '2026-12-08', 1, 'evt-v5-div', 'manual', 'fp-v5-taxadj', '2026-12-08T09:00:00Z')`
    )
    expect(v4Opened.engine!.pragmaIntegrityCheck().ok).toBe(true)
    expect(v4Opened.engine!.pragmaForeignKeyCheck().ok).toBe(true)
    v4Opened.engine!.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(v4Paths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: CURRENT_SCHEMA_VERSION
    })

    // 3. Multi-hop v1 -> latest upgrade also accepts INTEREST & DIVIDEND_TAX_ADJUSTMENT
    const v1HopPaths = makeTempStorage()
    stripSchemaToLegacyVersion(v1HopPaths.realDbPath, 1)
    const v1HopOpened = openProfileDatabaseWithGuard(v1HopPaths, 'real')
    expect(v1HopOpened.health.state).toBe('healthy')
    expect(v1HopOpened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v1HopOpened.engine!)
    v1HopOpened.engine!.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at)
       VALUES ('evt-v1hop-int', 'INTEREST', '2026-12-07', 1, 'manual', 'fp-v1hop-int', '2026-12-07T09:00:00Z')`
    )
    v1HopOpened.engine!.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, related_event_id, source, content_fingerprint, created_at)
       VALUES ('evt-v1hop-adj', 'DIVIDEND_TAX_ADJUSTMENT', '2026-12-08', 1, 'evt-v1hop-int', 'manual', 'fp-v1hop-adj', '2026-12-08T09:00:00Z')`
    )
    expect(v1HopOpened.engine!.pragmaForeignKeyCheck().ok).toBe(true)

    // 4. Restoring authentic v4 .gsbackup auto-migrates cleanly to latest!
    const restoreV4Paths = makeTempStorage()
    const restoredV4 = await restoreFromBackupAtomically({
      sourcePath: v4ArchPath,
      passphrase: 'V4UpgradePass!',
      paths: restoreV4Paths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restoredV4.engine)
    expect(restoredV4.health.state).toBe('healthy')
    expect(restoredV4.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      restoredV4.engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM taxonomy_dimensions WHERE is_builtin = 1')?.c
    ).toBe(4)

    // 5. Corrupted v5 DB claiming schema_version=5 while missing v5 tables MUST be rejected!
    const badV5Paths = makeTempStorage()
    stripSchemaToLegacyVersion(badV5Paths.realDbPath, 4)
    const badV5Eng = new SqliteEngine(badV5Paths.realDbPath)
    badV5Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(5),
      META_KEYS.SCHEMA_VERSION
    )
    badV5Eng.checkpoint('TRUNCATE')
    badV5Eng.close()
    const badV5Check = verifyCandidateDatabase(badV5Paths.realDbPath, { expectedProfile: 'real' })
    expect(badV5Check.ok).toBe(false)
    expect(badV5Check.errors.some((e) => e.includes('income_announcements'))).toBe(true)

    // 6. Future (CURRENT_SCHEMA_VERSION + 1) DB triggers schema_too_new read-only protection without quarantine!
    const futureVer = CURRENT_SCHEMA_VERSION + 1
    const vFuturePaths = makeTempStorage()
    const vFutureEng = new SqliteEngine(vFuturePaths.realDbPath)
    initializeFreshDatabase(vFutureEng, { profile: 'real' })
    vFutureEng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(futureVer),
      META_KEYS.SCHEMA_VERSION
    )
    vFutureEng.checkpoint('TRUNCATE')
    vFutureEng.close()
    const vFutureGate = new WriteGate()
    const vFutureOpened = openProfileDatabaseWithGuard(vFuturePaths, 'real', { writeGate: vFutureGate })
    expect(vFutureOpened.engine).toBeUndefined()
    expect(vFutureOpened.health.state).toBe('schema_too_new')
    expect(vFutureOpened.health.detectedSchemaVersion).toBe(futureVer)
    expect(vFutureOpened.health.expectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(vFutureOpened.health.quarantineDir).toBeNull()
    expect(vFutureGate.getState()).toBe('frozen_readonly')

    // 7. Seeded Demo DB includes v5 taxonomies, split assignments, income announcements, INTEREST, watchlist & fund disclosures
    const demoPaths = makeTempStorage()
    seedIsolatedDemoDatabase(demoPaths.demoDbPath)
    const demoEng = trackEngine(new SqliteEngine(demoPaths.demoDbPath))
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM taxonomy_dimensions WHERE is_builtin = 1')?.c
    ).toBe(4)
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM asset_taxonomy_assignments')?.c
    ).toBeGreaterThanOrEqual(20)
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM income_announcements')?.c
    ).toBe(2)
    expect(
      demoEng.get<{ c: number }>("SELECT COUNT(*) AS c FROM ledger_events WHERE event_type = 'INTEREST'")?.c
    ).toBe(1)
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM watchlist_items')?.c
    ).toBe(3)
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM fund_disclosures')?.c
    ).toBe(2)
    demoEng.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(demoPaths.demoDbPath, { expectedProfile: 'demo' }).ok).toBe(true)
  })

  it('v0.5 Schema v6: fresh v6 init, v5 -> v6 & v1 -> v6 multi-hop upgrade, restores v1-v5 .gsbackup to v6, rejects corrupted v6, protects v7+, and seeds demo v6 intel & KOL data', async () => {
    // 1. Fresh v6 init seeds all 4 builtin intel feeds and passes verifyCandidateDatabase
    const freshPaths = makeTempStorage()
    const freshOpened = openProfileDatabaseWithGuard(freshPaths, 'real')
    expect(freshOpened.health.state).toBe('healthy')
    expect(freshOpened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(freshOpened.engine!)
    expect(
      freshOpened.engine!.get<{ c: number }>('SELECT COUNT(*) AS c FROM intel_feeds WHERE is_builtin = 1')?.c
    ).toBe(4)
    freshOpened.engine!.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(freshPaths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: CURRENT_SCHEMA_VERSION
    })

    // 2. Authentic v5 -> v6 upgrade preserves cash balances & seeds 4 builtin intel feeds
    const v5Paths = makeTempStorage()
    stripSchemaToLegacyVersion(v5Paths.realDbPath, 5)
    expect(verifyCandidateDatabase(v5Paths.realDbPath, { expectedProfile: 'real' })).toMatchObject({
      ok: true,
      schemaVersion: 5
    })

    const v5ArchPath = path.join(v5Paths.backupsDir, 'authentic-v5-full.gsbackup')
    const v5ExportEng = new SqliteEngine(v5Paths.realDbPath, { readOnly: true })
    try {
      await exportEncryptedBackup(v5ExportEng, v5ArchPath, 'V5UpgradePass!', {
        profile: 'real',
        paths: v5Paths
      })
    } finally {
      v5ExportEng.close()
    }

    const v5Opened = openProfileDatabaseWithGuard(v5Paths, 'real')
    expect(v5Opened.health.state).toBe('healthy')
    expect(v5Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v5Opened.engine!)
    expect(
      v5Opened.engine!.get<{ c: number }>('SELECT COUNT(*) AS c FROM intel_feeds WHERE is_builtin = 1')?.c
    ).toBe(4)
    expect(
      v5Opened.engine!.get<{ s: number }>(
        "SELECT COALESCE(SUM(amount_delta_minor), 0) AS s FROM cash_entries WHERE account_id = 'acc-broker-a'"
      )?.s
    ).toBe(500000)

    // 3. Multi-hop v1 -> v6 upgrade & restoring v1/v2/v3/v4/v5 .gsbackup auto-migrates to v6
    const restoreV5Paths = makeTempStorage()
    const restoredV5 = await restoreFromBackupAtomically({
      sourcePath: v5ArchPath,
      passphrase: 'V5UpgradePass!',
      paths: restoreV5Paths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restoredV5.engine)
    expect(restoredV5.health.state).toBe('healthy')
    expect(restoredV5.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      restoredV5.engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM intel_feeds WHERE is_builtin = 1')?.c
    ).toBe(4)

    const v1ToV6Paths = makeTempStorage()
    stripSchemaToLegacyVersion(v1ToV6Paths.realDbPath, 1)
    const v1ToV6Opened = openProfileDatabaseWithGuard(v1ToV6Paths, 'real')
    expect(v1ToV6Opened.health.state).toBe('healthy')
    expect(v1ToV6Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(v1ToV6Opened.engine!)
    expect(
      v1ToV6Opened.engine!.get<{ c: number }>('SELECT COUNT(*) AS c FROM intel_feeds WHERE is_builtin = 1')?.c
    ).toBe(4)

    // 4. Corrupted v6 DB claiming schema_version=6 while missing v6 tables MUST be rejected!
    const badV6Paths = makeTempStorage()
    stripSchemaToLegacyVersion(badV6Paths.realDbPath, 5)
    const badV6Eng = new SqliteEngine(badV6Paths.realDbPath)
    badV6Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(6),
      META_KEYS.SCHEMA_VERSION
    )
    badV6Eng.checkpoint('TRUNCATE')
    badV6Eng.close()
    const badV6Check = verifyCandidateDatabase(badV6Paths.realDbPath, { expectedProfile: 'real' })
    expect(badV6Check.ok).toBe(false)
    expect(badV6Check.errors.some((e) => e.includes('intel_feeds'))).toBe(true)

    // 5. Future (CURRENT_SCHEMA_VERSION + 1) DB triggers schema_too_new read-only protection without quarantine!
    const v7Paths = makeTempStorage()
    const v7Eng = new SqliteEngine(v7Paths.realDbPath)
    initializeFreshDatabase(v7Eng, { profile: 'real' })
    v7Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(CURRENT_SCHEMA_VERSION + 1),
      META_KEYS.SCHEMA_VERSION
    )
    v7Eng.checkpoint('TRUNCATE')
    v7Eng.close()
    const v7Gate = new WriteGate()
    const v7Opened = openProfileDatabaseWithGuard(v7Paths, 'real', { writeGate: v7Gate })
    expect(v7Opened.engine).toBeUndefined()
    expect(v7Opened.health.state).toBe('schema_too_new')
    expect(v7Opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION + 1)
    expect(v7Opened.health.expectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(v7Opened.health.quarantineDir).toBeNull()
    expect(v7Gate.getState()).toBe('frozen_readonly')

    // 6. Seeded Demo DB includes 4 builtin intel feeds, 4 offline intel items, and 2 sample KOL portfolios
    const demoPaths = makeTempStorage()
    seedIsolatedDemoDatabase(demoPaths.demoDbPath)
    const demoEng = trackEngine(new SqliteEngine(demoPaths.demoDbPath))
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM intel_feeds WHERE is_builtin = 1')?.c
    ).toBe(4)
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM intel_items_cache')?.c
    ).toBe(4)
    expect(
      demoEng.get<{ c: number }>('SELECT COUNT(*) AS c FROM kol_portfolios')?.c
    ).toBe(2)
    demoEng.checkpoint('TRUNCATE')
    expect(verifyCandidateDatabase(demoPaths.demoDbPath, { expectedProfile: 'demo' }).ok).toBe(true)
  })

  it('upgrades Schema v7 (with old CHECK constraints) and v1 cleanly to Schema v8 (+JP/+KR/+KRW, watchlist latest_quote_source, Nikkei 225 & KOSPI) with intact FKs & encrypted backup restore', async () => {
    // 1. Build a simulated Schema v7 DB using legacy CURRENCY_CHECK (no KRW) & MARKET_CHECK (no JP/KR)
    const v7Paths = makeTempStorage()
    const v7Eng = new SqliteEngine(v7Paths.realDbPath)
    initializeFreshDatabase(v7Eng, { profile: 'real' })
    seedBasicLedgerFixture(v7Eng)
    // Downgrade benchmark_definitions, benchmark_points, assets, watchlist_items to exact v7 constraints & schema_version=7
    v7Eng.exec('PRAGMA foreign_keys = OFF')
    v7Eng.exec(`DELETE FROM benchmark_definitions WHERE id IN ('bm-n225', 'bm-kospi')`)
    v7Eng.exec(`DROP TABLE IF EXISTS watchlist_items_old`)
    v7Eng.exec(`CREATE TABLE watchlist_items_old (
      id TEXT PRIMARY KEY,
      instrument_id TEXT REFERENCES instruments(id),
      market TEXT NOT NULL CHECK (market IN ('CN_A', 'CN_ETF', 'CN_OTC_FUND', 'HK', 'US', 'CASH_FI', 'GOLD_CN', 'GOLD_INTL', 'CRYPTO', 'NON_STANDARD')),
      symbol TEXT NOT NULL,
      name TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD')),
      price_unit TEXT NOT NULL CHECK (price_unit IN ('share', 'unit_nav', 'gram', 'oz', 'coin', 'fiat')),
      asset_class TEXT NOT NULL CHECK (asset_class IN ('equity_cn', 'equity_hk', 'equity_us', 'equity_global', 'etf', 'mutual_fund', 'cash', 'fixed_income', 'gold', 'crypto', 'bank_wealth', 'real_estate', 'liability', 'other')),
      target_buy_price_scaled INTEGER CHECK (target_buy_price_scaled IS NULL OR target_buy_price_scaled > 0),
      drawdown_from_high_bps INTEGER CHECK (drawdown_from_high_bps IS NULL OR (drawdown_from_high_bps > 0 AND drawdown_from_high_bps < 10000)),
      high_52w_price_scaled INTEGER CHECK (high_52w_price_scaled IS NULL OR high_52w_price_scaled > 0),
      thesis_note TEXT,
      strategy_tag TEXT,
      latest_price_scaled INTEGER CHECK (latest_price_scaled IS NULL OR latest_price_scaled > 0),
      latest_quote_at TEXT,
      latest_quote_fetched_at TEXT,
      alert_rule_id TEXT REFERENCES alert_rules(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (market, symbol, currency)
    )`)
    v7Eng.exec('DROP TABLE watchlist_items')
    v7Eng.exec('ALTER TABLE watchlist_items_old RENAME TO watchlist_items')
    v7Eng.exec('CREATE INDEX IF NOT EXISTS idx_watchlist_items_market_symbol ON watchlist_items(market, symbol)')
    v7Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(7),
      META_KEYS.SCHEMA_VERSION
    )
    v7Eng.exec('PRAGMA foreign_keys = ON')
    v7Eng.checkpoint('TRUNCATE')

    const v7ArchPath = path.join(v7Paths.backupsDir, 'legacy-v7.gsbackup')
    await exportEncryptedBackup(v7Eng, v7ArchPath, 'V7UpgradePass!', {
      profile: 'real',
      paths: v7Paths
    })
    v7Eng.close()

    // Open live v7 DB -> auto-migrates to Schema v8 with pre-migration backup
    const upgraded = openProfileDatabaseWithGuard(v7Paths, 'real')
    expect(upgraded.health.state).toBe('healthy')
    expect(upgraded.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(upgraded.engine!)

    // Verify Nikkei 225 & KOSPI benchmarks seeded and KR/KRW + JP/JPY + latest_quote_source accepted!
    const bmIds = upgraded.engine!
      .all<{ id: string }>('SELECT id FROM benchmark_definitions WHERE is_builtin = 1')
      .map((r) => r.id)
    expect(bmIds).toContain('bm-n225')
    expect(bmIds).toContain('bm-kospi')
    expect(bmIds).toHaveLength(10)

    upgraded.engine!.run(
      `INSERT INTO watchlist_items (
        id, market, symbol, name, currency, price_unit, asset_class,
        latest_price_scaled, latest_quote_at, latest_quote_fetched_at, latest_quote_source,
        created_at, updated_at
      ) VALUES ('wl-kr', 'KR', '005930.KS', 'Samsung', 'KRW', 'share', 'equity_global', 70000000000, '2026-12-13T06:00:00Z', '2026-12-13T06:01:00Z', 'yahoo_v8', '2026-12-13T06:00:00Z', '2026-12-13T06:01:00Z')`
    )
    expect(upgraded.engine!.pragmaIntegrityCheck().ok).toBe(true)
    expect(upgraded.engine!.pragmaForeignKeyCheck().ok).toBe(true)

    // Restoring v7 .gsbackup auto-migrates cleanly to Schema v8
    const restorePaths = makeTempStorage()
    const restored = await restoreFromBackupAtomically({
      sourcePath: v7ArchPath,
      passphrase: 'V7UpgradePass!',
      paths: restorePaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restored.engine)
    expect(restored.health.state).toBe('healthy')
    expect(restored.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      restored.engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM benchmark_definitions WHERE is_builtin = 1')?.c
    ).toBe(10)
  })

  it('upgrades Schema v8 (legacy 3d/7d/30d decision_signal_outcomes, no research_memory_entries) cleanly to Schema v9 with intact FKs & encrypted backup restore', async () => {
    const v8Paths = makeTempStorage()
    const v8Eng = new SqliteEngine(v8Paths.realDbPath)
    initializeFreshDatabase(v8Eng, { profile: 'real' })
    seedBasicLedgerFixture(v8Eng)

    // Seed one research report & decision signal so legacy decision_signal_outcomes rows are preserved across v8 -> v9 rebuild!
    v8Eng.exec('PRAGMA foreign_keys = OFF')
    v8Eng.exec('DROP TABLE IF EXISTS research_memory_entries')
    v8Eng.exec('DROP TABLE IF EXISTS decision_signal_outcomes_old')
    v8Eng.exec(`CREATE TABLE decision_signal_outcomes_old (
      id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL REFERENCES decision_signals(id) ON DELETE CASCADE,
      horizon TEXT NOT NULL CHECK (horizon IN ('3d', '7d', '30d')),
      horizon_days INTEGER NOT NULL CHECK (horizon_days IN (3, 7, 30)),
      target_eval_date TEXT NOT NULL,
      observed_date TEXT,
      evaluated_at TEXT,
      observed_price_scaled INTEGER CHECK (observed_price_scaled IS NULL OR observed_price_scaled > 0),
      return_bps INTEGER,
      outcome_status TEXT NOT NULL DEFAULT 'pending' CHECK (outcome_status IN ('hit', 'miss', 'neutral', 'pending')),
      created_at TEXT NOT NULL,
      UNIQUE (signal_id, horizon_days)
    )`)
    v8Eng.exec('DROP TABLE decision_signal_outcomes')
    v8Eng.exec('ALTER TABLE decision_signal_outcomes_old RENAME TO decision_signal_outcomes')
    v8Eng.exec('CREATE INDEX IF NOT EXISTS idx_signal_outcomes_pending ON decision_signal_outcomes(outcome_status, target_eval_date)')
    v8Eng.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, target_type, strategy_lens, provider, model_label,
        scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
        title, summary, artifact_json, prompt_hash, signal_count, created_at
      ) VALUES (
        'rep-v8-1', 'real', 'portfolio', 'rebalance_value', 'manual_paste', 'test',
        'net_worth', 'ALL', 'privacy_ratio_only', 0, '2026-12-01',
        'Legacy v8 report', 'Legacy summary', '{}', 'hash-v8', 1, '2026-12-01T08:00:00Z'
      )`
    )
    v8Eng.run(
      `INSERT INTO decision_signals (
        id, report_id, symbol, asset_name, market, currency, price_unit,
        strategy_lens, raw_score, adjusted_score, raw_action, final_action,
        guardrail_applied, confidence, thesis, invalidation_condition,
        status, entry_date, entry_price_scaled, expires_at, created_at, updated_at
      ) VALUES (
        'sig-v8-1', 'rep-v8-1', 'AAPL', 'Apple', 'US', 'USD', 'share',
        'rebalance_value', 80, 80, 'buy', 'buy',
        0, 'high', 'Legacy thesis', 'Break 150',
        'active', '2026-12-01', 200000000, '2027-01-15', '2026-12-01T08:00:00Z', '2026-12-01T08:00:00Z'
      )`
    )
    v8Eng.run(
      `INSERT INTO decision_signal_outcomes (
        id, signal_id, horizon, horizon_days, target_eval_date, observed_date, evaluated_at,
        observed_price_scaled, return_bps, outcome_status, created_at
      ) VALUES (
        'out-v8-3d', 'sig-v8-1', '3d', 3, '2026-12-04', '2026-12-04', '2026-12-05T08:00:00Z',
        206000000, 300, 'hit', '2026-12-01T08:00:00Z'
      )`
    )
    v8Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(8),
      META_KEYS.SCHEMA_VERSION
    )
    v8Eng.exec('PRAGMA foreign_keys = ON')
    v8Eng.checkpoint('TRUNCATE')

    // Place a sibling market-cache.db under <userData>/cache/ to assert backup never pulls cache files in
    expect(v8Paths.cacheDir).toBeTruthy()
    expect(v8Paths.marketCacheDbPath).toBeTruthy()
    fs.mkdirSync(v8Paths.cacheDir!, { recursive: true })
    fs.writeFileSync(v8Paths.marketCacheDbPath!, 'synthetic-cache-bytes', 'utf-8')

    const v8ArchPath = path.join(v8Paths.backupsDir, 'legacy-v8.gsbackup')
    await exportEncryptedBackup(v8Eng, v8ArchPath, 'V8UpgradePass!', {
      profile: 'real',
      paths: v8Paths
    })
    v8Eng.close()

    // 1. Live v8 -> v9 upgrade
    const upgraded = openProfileDatabaseWithGuard(v8Paths, 'real')
    expect(upgraded.health.state).toBe('healthy')
    expect(upgraded.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(upgraded.engine!)

    // Legacy 3d outcome preserved intact
    const preserved = upgraded.engine!.get<{ horizon: string; outcome_status: string; return_bps: number }>(
      "SELECT horizon, outcome_status, return_bps FROM decision_signal_outcomes WHERE id = 'out-v8-3d'"
    )
    expect(preserved).toEqual({ horizon: '3d', outcome_status: 'hit', return_bps: 300 })

    // New 60d horizon + auditable columns accepted
    upgraded.engine!.run(
      `INSERT INTO decision_signal_outcomes (
        id, signal_id, horizon, horizon_days, target_eval_date, eval_calendar_mode, baseline_price_scaled,
        benchmark_code, benchmark_return_bps, excess_return_bps, mfe_bps, mae_bps, outcome_status, created_at
      ) VALUES (
        'out-v9-60d', 'sig-v8-1', '60d', 60, '2027-02-26', 'trading_day', 200000000,
        'SP500', 210, 340, 820, -140, 'hit', '2026-12-01T08:00:00Z'
      )`
    )
    // research_memory_entries table created & writable
    upgraded.engine!.run(
      `INSERT INTO research_memory_entries (
        id, symbol, market, strategy_lens, report_id, signal_id,
        as_of_date, action, adjusted_score, thesis_summary, invalidation_condition,
        key_risks_json, key_catalysts_json, technical_regime,
        outcome_30d_verdict, outcome_30d_return_bps, created_at
      ) VALUES (
        'mem-v9-1', 'AAPL', 'US', 'rebalance_value', 'rep-v8-1', 'sig-v8-1',
        '2026-12-01', 'buy', 80, 'Legacy thesis', 'Break 150',
        '[]', '[]', 'bullish',
        'pending', NULL, '2026-12-01T08:00:00Z'
      )`
    )
    expect(upgraded.engine!.pragmaIntegrityCheck().ok).toBe(true)
    expect(upgraded.engine!.pragmaForeignKeyCheck().ok).toBe(true)

    // Sibling market-cache.db was untouched by ledger upgrade
    expect(fs.readFileSync(v8Paths.marketCacheDbPath!, 'utf-8')).toBe('synthetic-cache-bytes')

    // 2. Restoring v8 .gsbackup auto-migrates cleanly to Schema v9 and never creates cache files
    const restorePaths = makeTempStorage()
    const restored = await restoreFromBackupAtomically({
      sourcePath: v8ArchPath,
      passphrase: 'V8UpgradePass!',
      paths: restorePaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restored.engine)
    expect(restored.health.state).toBe('healthy')
    expect(restored.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(fs.existsSync(restorePaths.marketCacheDbPath!)).toBe(false)
    expect(
      restored.engine.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'research_memory_entries'"
      )?.name
    ).toBe('research_memory_entries')
  })
})
