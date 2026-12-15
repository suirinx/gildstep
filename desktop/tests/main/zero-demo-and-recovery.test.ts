import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GSBACKUP_MAGIC,
  SQLITE_HEADER_MAGIC,
  createTriggeredAutoBackup,
  listBackups,
  verifyCandidateDatabase,
  type AutoBackupTriggerReason
} from '../../src/main/db/backup'
import { SqliteEngine, WriteGate } from '../../src/main/db/engine'
import {
  detectStartupStorageTraces,
  openProfileDatabaseWithGuard
} from '../../src/main/db/guard'
import {
  ProfileManager,
  ensureStorageDirectories,
  resolveStoragePaths
} from '../../src/main/db/profiles'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import { createRepositories } from '../../src/main/db/repositories'
import {
  ALL_HEALTH_CHECK_KINDS,
  HealthCenterService
} from '../../src/main/services/diagnostics/healthCenterService'
import { OcrService } from '../../src/main/services/ocr/ocrService'
import {
  computeIncrementalRecalcStartDate,
  runAttributionWaterfallOffload,
  runTimeMachineReplayOffload
} from '../../src/main/workers/analyticsWorker'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix = 'gildstep-t17-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (openEngines.length > 0) {
    const eng = openEngines.pop()!
    if (eng.isOpen()) eng.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
})

describe('Task 17: Zero-Demo Removal, Fail-Closed Recovery, 4 Auto Backups & Tracking Mode', () => {
  it('launches strictly zero-demo on fresh install (0 accounts/assets/events, no demo.db or backups/demo) and rejects demo profile', () => {
    const tmp = makeTempDir('gildstep-clean-')
    const paths = resolveStoragePaths(tmp)

    const tracesBefore = detectStartupStorageTraces(paths)
    expect(tracesBefore.hasAnyLedgerTraces).toBe(false)
    expect(tracesBefore.canEnterFirstRunOnboarding).toBe(true)
    expect(tracesBefore.requiresRecovery).toBe(false)

    const manager = new ProfileManager(paths, new WriteGate())
    try {
      // Demo profile MUST be disabled & never create demo.db or backups/demo
      expect(() => manager.openProfile('demo')).toThrow(/DEMO_DISABLED/)
      expect(() => manager.resetDemoProfile()).toThrow(/DEMO_DISABLED/)
      expect(fs.existsSync(paths.demoDbPath)).toBe(false)
      expect(fs.existsSync(paths.demoBackupsDir)).toBe(false)

      const res = manager.openProfile('real')
      expect(res.health.state).toBe('healthy')
      expect(res.initializedFresh).toBe(true)
      expect(res.engine).toBeDefined()
      expect(fs.existsSync(paths.realDbPath)).toBe(true)
      expect(fs.existsSync(paths.demoDbPath)).toBe(false)
      expect(fs.existsSync(paths.demoBackupsDir)).toBe(false)

      const repo = new PortfolioRepository(res.engine!, { writeGate: manager.writeGate })
      expect(repo.listAccounts({ includeArchived: true })).toHaveLength(0)
      expect(repo.listAssets({ includeArchived: true })).toHaveLength(0)
      const evtCount = res.engine!.get<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM ledger_events'
      )?.cnt
      expect(evtCount).toBe(0)
    } finally {
      manager.close()
    }
  })

  it('forbids first-run onboarding and forces isolated-copy Read-Only Recovery on orphan -wal, -shm, op-log, or unrecognized ledger file (Review Focus #1)', () => {
    // Case 1: Orphan gildstep.db-wal without main DB
    {
      const tmp = makeTempDir('gildstep-orphan-wal-')
      const paths = resolveStoragePaths(tmp)
      ensureStorageDirectories(paths)
      const walPath = `${paths.realDbPath}-wal`
      const walBytes = Buffer.from('ORPHAN-WAL-FRAME-DATA-DO-NOT-DELETE')
      fs.writeFileSync(walPath, walBytes)

      const traces = detectStartupStorageTraces(paths)
      expect(traces.hasAnyLedgerTraces).toBe(true)
      expect(traces.canEnterFirstRunOnboarding).toBe(false)
      expect(traces.requiresRecovery).toBe(true)

      const gate = new WriteGate()
      const res = openProfileDatabaseWithGuard(paths, 'real', { writeGate: gate })
      expect(res.initializedFresh).toBe(false)
      expect(res.health.state).toBe('corrupted_readonly')
      expect(res.health.writeGate).toBe('frozen_readonly')
      expect(gate.getState()).toBe('frozen_readonly')
      // Original orphan WAL MUST remain 100% intact on disk!
      expect(fs.readFileSync(walPath).equals(walBytes)).toBe(true)
      expect(fs.existsSync(paths.realDbPath)).toBe(false)
      expect(res.health.quarantineDir).toBeTruthy()
    }

    // Case 2: Orphan gildstep.db-shm without main DB
    {
      const tmp = makeTempDir('gildstep-orphan-shm-')
      const paths = resolveStoragePaths(tmp)
      ensureStorageDirectories(paths)
      const shmPath = `${paths.realDbPath}-shm`
      fs.writeFileSync(shmPath, Buffer.alloc(64, 0xaa))

      const traces = detectStartupStorageTraces(paths)
      expect(traces.canEnterFirstRunOnboarding).toBe(false)
      expect(traces.requiresRecovery).toBe(true)

      const res = openProfileDatabaseWithGuard(paths, 'real', { writeGate: new WriteGate() })
      expect(res.initializedFresh).toBe(false)
      expect(res.health.state).toBe('corrupted_readonly')
      expect(fs.existsSync(shmPath)).toBe(true)
    }

    // Case 3: Unrecognized ledger file inside data/ without gildstep.db
    {
      const tmp = makeTempDir('gildstep-unrecognized-')
      const paths = resolveStoragePaths(tmp)
      ensureStorageDirectories(paths)
      const strayPath = path.join(paths.dataDir, 'stray-ledger.db')
      const strayBytes = Buffer.from('UNRECOGNIZED-LEDGER-BYTES')
      fs.writeFileSync(strayPath, strayBytes)

      const traces = detectStartupStorageTraces(paths)
      expect(traces.hasAnyLedgerTraces).toBe(true)
      expect(traces.canEnterFirstRunOnboarding).toBe(false)
      expect(traces.requiresRecovery).toBe(true)

      const gate = new WriteGate()
      const res = openProfileDatabaseWithGuard(paths, 'real', { writeGate: gate })
      expect(res.initializedFresh).toBe(false)
      expect(res.health.state).toBe('corrupted_readonly')
      expect(gate.getState()).toBe('frozen_readonly')
      // Unrecognized file preserved byte-for-byte!
      expect(fs.readFileSync(strayPath).equals(strayBytes)).toBe(true)
      expect(fs.existsSync(paths.realDbPath)).toBe(false)
    }

    // Case 4: Corrupted gildstep.db + -wal + -shm preserved byte-for-byte
    {
      const tmp = makeTempDir('gildstep-corrupt-set-')
      const paths = resolveStoragePaths(tmp)
      ensureStorageDirectories(paths)
      const mainBytes = Buffer.concat([SQLITE_HEADER_MAGIC, Buffer.alloc(256, 0x55)])
      const walBytes = Buffer.from('WAL-BYTES-PRESERVED')
      const shmBytes = Buffer.from('SHM-BYTES-PRESERVED')
      fs.writeFileSync(paths.realDbPath, mainBytes)
      fs.writeFileSync(`${paths.realDbPath}-wal`, walBytes)
      fs.writeFileSync(`${paths.realDbPath}-shm`, shmBytes)

      const gate = new WriteGate()
      const res = openProfileDatabaseWithGuard(paths, 'real', { writeGate: gate })
      expect(res.health.state).toBe('corrupted_readonly')
      expect(gate.getState()).toBe('frozen_readonly')
      expect(fs.readFileSync(paths.realDbPath).equals(mainBytes)).toBe(true)
      expect(fs.readFileSync(`${paths.realDbPath}-wal`).equals(walBytes)).toBe(true)
      expect(fs.readFileSync(`${paths.realDbPath}-shm`).equals(shmBytes)).toBe(true)
    }
  })

  it('executes all 4 automatic local backup triggers as verified SQLite snapshots before passphrase and .gsbackup once passphrase is set', async () => {
    const tmp = makeTempDir('gildstep-auto-backups-')
    const paths = resolveStoragePaths(tmp)
    const manager = new ProfileManager(paths, new WriteGate())
    try {
      const openRes = manager.openProfile('real')
      expect(openRes.health.state).toBe('healthy')
      const engine = openRes.engine!

      const triggers: readonly AutoBackupTriggerReason[] = [
        'daily',
        'pre_db_upgrade',
        'pre_batch_import',
        'pre_large_historical_recalc'
      ]

      // 1. Before Recovery Passphrase configured -> private verified SQLite snapshots (.db)
      for (const trigger of triggers) {
        const entry = await createTriggeredAutoBackup(engine, paths, trigger, {
          recoveryPassphrase: null,
          now: new Date('2026-12-16T04:00:00.000Z')
        })
        expect(entry.format).toBe('sqlite')
        expect(entry.trigger).toBe(trigger)
        expect(entry.fullPath.endsWith('.db')).toBe(true)
        const head = fs.readFileSync(entry.fullPath).subarray(0, 16)
        expect(head.equals(SQLITE_HEADER_MAGIC)).toBe(true)
        const verify = verifyCandidateDatabase(entry.fullPath, { expectedProfile: 'real' })
        expect(verify.ok).toBe(true)
      }

      // 2. Once Recovery Passphrase configured -> encrypted .gsbackup archives (GSBACKUP magic)
      for (const trigger of triggers) {
        const entry = await createTriggeredAutoBackup(engine, paths, trigger, {
          recoveryPassphrase: 'Gildstep-Recovery-Pass-2026!',
          now: new Date('2026-12-16T05:00:00.000Z')
        })
        expect(entry.format).toBe('gsbackup')
        expect(entry.trigger).toBe(trigger)
        expect(entry.fullPath.endsWith('.gsbackup')).toBe(true)
        const raw = fs.readFileSync(entry.fullPath)
        expect(raw.subarray(0, 8).equals(GSBACKUP_MAGIC)).toBe(true)
        expect(raw.includes(SQLITE_HEADER_MAGIC)).toBe(false)
      }

      const listed = listBackups(paths, 'real')
      expect(listed.length).toBeGreaterThanOrEqual(8)
    } finally {
      manager.close()
    }
  })

  it('persists accounts.default_tracking_mode (balance_only / holdings_snapshot / transactions_full) across reopen', () => {
    const tmp = makeTempDir('gildstep-tracking-')
    const paths = resolveStoragePaths(tmp)
    const manager = new ProfileManager(paths, new WriteGate())
    try {
      const openRes = manager.openProfile('real')
      const repo = new PortfolioRepository(openRes.engine!, { writeGate: manager.writeGate })
      const group = repo.listGroups()[0]!

      const bankAcc = repo.upsertAccount({
        name: '招商银行储蓄卡',
        institution: '招商银行',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'balance_only',
        isLiquidCash: true,
        includeInInvestment: false,
        groupId: group.id
      })
      const fundAcc = repo.upsertAccount({
        name: '蚂蚁财富基金账户',
        institution: '蚂蚁财富',
        accountType: 'fund_platform',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'holdings_snapshot',
        isLiquidCash: false,
        includeInInvestment: true,
        groupId: group.id
      })
      const brokerAcc = repo.upsertAccount({
        name: '华泰证券主账户',
        institution: '华泰证券',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'transactions_full',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: group.id
      })

      expect(bankAcc.defaultTrackingMode).toBe('balance_only')
      expect(fundAcc.defaultTrackingMode).toBe('holdings_snapshot')
      expect(brokerAcc.defaultTrackingMode).toBe('transactions_full')
    } finally {
      manager.close()
    }

    // Reopen from disk to prove real SQLite persistence
    const reopened = new ProfileManager(paths, new WriteGate())
    try {
      const openRes2 = reopened.openProfile('real')
      const repo2 = new PortfolioRepository(openRes2.engine!, { writeGate: reopened.writeGate })
      const accounts = repo2.listAccounts()
      expect(accounts.find((a) => a.name === '招商银行储蓄卡')?.defaultTrackingMode).toBe(
        'balance_only'
      )
      expect(accounts.find((a) => a.name === '蚂蚁财富基金账户')?.defaultTrackingMode).toBe(
        'holdings_snapshot'
      )
      expect(accounts.find((a) => a.name === '华泰证券主账户')?.defaultTrackingMode).toBe(
        'transactions_full'
      )
    } finally {
      reopened.close()
    }
  })

  it('IMMEDIATELY aborts active OCR requests when device locks via OcrService.abortAllInFlight (Review Focus #5)', async () => {
    const tmp = makeTempDir('gildstep-ocr-abort-')
    const pngPath = path.join(tmp, 'sample.png')
    // Valid minimal 1x1 PNG header
    const pngBuf = Buffer.alloc(32, 0)
    pngBuf[0] = 0x89
    pngBuf[1] = 0x50
    pngBuf[2] = 0x4e
    pngBuf[3] = 0x47
    pngBuf.writeUInt32BE(120, 16)
    pngBuf.writeUInt32BE(80, 20)
    fs.writeFileSync(pngPath, pngBuf)

    let observedSignalAborted = false
    let resolveStarted!: () => void
    const started = new Promise<void>((r) => {
      resolveStarted = r
    })

    const ocr = new OcrService({
      securityDir: tmp,
      ollamaRequestImpl: (_url, _body, signal) =>
        new Promise((_resolve, reject) => {
          resolveStarted()
          if (signal?.aborted) {
            observedSignalAborted = true
            reject(new Error('ABORTED'))
            return
          }
          signal?.addEventListener('abort', () => {
            observedSignalAborted = true
            reject(new Error('OCR_ABORTED_ON_LOCK'))
          })
        })
    })

    const inFlight = ocr.parseImageFile({
      filePath: pngPath,
      engineModeOverride: 'ollama_local'
    })
    await started
    expect(ocr.getActiveInFlightCount()).toBe(1)

    const abortedCount = ocr.abortAllInFlight()
    expect(abortedCount).toBe(1)
    const res = await inFlight
    expect(observedSignalAborted).toBe(true)
    expect(res.status).toBe('unavailable')
    expect(ocr.getActiveInFlightCount()).toBe(0)
  })

  it('evaluates all 11 Health Center checks including sync conflicts, incomplete backup, and database anomaly', () => {
    expect(ALL_HEALTH_CHECK_KINDS).toHaveLength(11)

    const tmp = makeTempDir('gildstep-health11-')
    const paths = resolveStoragePaths(tmp)
    const manager = new ProfileManager(paths, new WriteGate())
    try {
      const openRes = manager.openProfile('real')
      const engine = openRes.engine!
      const repos = createRepositories(engine, { writeGate: manager.writeGate })
      // Seed 1 real deposit so ledger has activity and backup staleness check fires
      const grp = repos.portfolio.listGroups()[0]!
      const acc = repos.portfolio.upsertAccount({
        name: 'Cash Vault',
        institution: 'Bank',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        defaultTrackingMode: 'balance_only',
        isLiquidCash: true,
        includeInInvestment: false,
        groupId: grp.id
      })
      repos.portfolio.recordTrade({
        eventType: 'DEPOSIT',
        eventDate: '2026-12-01',
        accountId: acc.id,
        cashAccountId: acc.id,
        linkCashAccount: true,
        grossAmountMinor: 100_000,
        currency: 'CNY'
      })
      const service = new HealthCenterService({
        getEngine: () => engine,
        getRepos: () => repos,
        getDbHealth: () => ({
          ...openRes.health,
          state: 'corrupted_readonly',
          writeGate: 'frozen_readonly'
        }),
        getLatestBackupCreatedAt: () => null,
        getPendingSyncConflictCount: () => 2,
        nowProvider: () => new Date('2026-12-16T08:00:00.000Z')
      })

      const summary = service.getHealthCenter()
      const ids = summary.issues.map((i) => i.id)
      expect(ids).toContain('sync:conflicts:open')
      expect(ids).toContain('backup:stale_or_missing')
      expect(ids).toContain('db:anomaly:unhealthy')
    } finally {
      manager.close()
    }
  })

  it('offloads heavy Return Attribution & Time Machine replay onto worker_threads and computes incremental recalc start date', async () => {
    const startDate = computeIncrementalRecalcStartDate(
      ['2026-10-12', '2026-08-03', '2026-11-20'],
      '2026-09-01'
    )
    expect(startDate).toBe('2026-08-03')

    const attr = await runAttributionWaterfallOffload(
      [
        {
          symbol: 'AAPL',
          marketValueBaseMinor: 150_000,
          costBasisBaseMinor: 100_000,
          realizedPnlBaseMinor: 12_000,
          dividendBaseMinor: 2_500,
          feeAndTaxBaseMinor: 500,
          fxImpactBaseMinor: 3_000
        }
      ],
      { forceWorker: true }
    )
    expect(attr.computedVia).toBe('worker_thread')
    expect(attr.priceGainBaseMinor).toBe(47_000)
    expect(attr.netTotalGainBaseMinor).toBe(64_000)

    const replay = await runTimeMachineReplayOffload(
      [
        {
          businessDate: '2026-01-10',
          accountId: 'acc-1',
          assetId: 'asset-1',
          cashDeltaMinor: -100_000,
          qtyDeltaScaled: 10_000_000_00
        },
        {
          businessDate: '2026-05-01',
          accountId: 'acc-1',
          assetId: 'asset-1',
          cashDeltaMinor: -50_000,
          qtyDeltaScaled: 5_000_000_00
        }
      ],
      '2026-03-01',
      { forceWorker: true }
    )
    expect(replay.computedVia).toBe('worker_thread')
    expect(replay.includedEvents).toBe(1)
    expect(replay.cashByAccountMinor['acc-1']).toBe(-100_000)
    expect(replay.qtyByAssetScaled['asset-1']).toBe(10_000_000_00)
  })
})
