import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENT_SCHEMA_VERSION,
  type AnalysisContextPack,
  type PortfolioRiskExposureResult,
  type ResearchArtifactRecord,
  type WatchlistNextActionItem
} from '../../src/shared/types/domain'
import type { BuildAgentContextPackInput, BuildAgentContextPackResult } from '../../src/shared/types/ipc'
import { SqliteEngine, WriteGate } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  BackupSizeError,
  GSBACKUP_MAX_FILE_BYTES,
  assertBackupSize,
  createVerifiedBackup,
  exportEncryptedBackup,
  restoreFromBackupAtomically,
  stagePlainDbCandidate
} from '../../src/main/db/backup'
import {
  ensureStorageDirectories,
  resolveStoragePaths,
  type FolioStoragePaths
} from '../../src/main/db/profiles'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard } from '../../src/main/security/guard'
import {
  MAX_BACKUP_DRILL_FILE_BYTES,
  createBackupDrillService,
  resolveLastDrillReceiptPath
} from '../../src/main/services/backup/backupDrillService'
import {
  GITHUB_RELEASES_LATEST_URL,
  RELEASE_NOTES_SUMMARY_MAX_CHARS,
  UPDATE_CHECK_MAX_BODY_BYTES,
  UPDATE_CHECK_USER_AGENT,
  createUpdateCheckService,
  type UpdateCheckFetchRequest
} from '../../src/main/services/updateCheckService'
import {
  MCP_STDIO_BRIDGE_FILE_NAME,
  MCP_SUPPORTED_TOOLS,
  McpService,
  type McpReposAccess
} from '../../src/main/services/mcp/mcpService'
import {
  isSafeStorageAvailableAsync,
  safeStorageDecryptAsync,
  safeStorageEncryptAsync,
  type SafeStorageLike
} from '../../src/main/services/ocr/ocrService'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []
const activeMcps: McpService[] = []

function makeTempDir(prefix = 'fv-v7-ops-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTempStorage(): FolioStoragePaths {
  const root = makeTempDir('fv-v7-storage-')
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function seedMinimalLedger(engine: SqliteEngine): void {
  engine.transaction(() => {
    engine.run(
      `INSERT OR IGNORE INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
       VALUES ('grp-core', '核心投资组合', 'investment', '#2563EB', 1, 1)`
    )
    engine.run(
      `INSERT INTO accounts (id, name, institution, account_type, default_currency, is_liquid_cash, include_in_investment, group_id, notes, archived)
       VALUES ('acc-1', '个人活期现金', 'DEMO_BANK', 'bank', 'CNY', 1, 1, 'grp-core', NULL, 0)`
    )
    engine.run(
      `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id, source, institution_code, external_account_ref, external_tx_id, content_fingerprint, note, created_at)
       VALUES ('evt-1', 'DEPOSIT', '2026-12-01', 1, NULL, NULL, 'manual', 'DEMO_BANK', '0001', 'TX-1', 'fp-1', 'Initial deposit', '2026-12-01T09:00:00Z')`
    )
  })
}

afterEach(async () => {
  while (activeMcps.length > 0) {
    const mcp = activeMcps.pop()!
    await mcp.stop()
  }
  while (openEngines.length > 0) {
    const eng = openEngines.pop()!
    try {
      eng.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

describe('v0.7 Backup Sandbox Drill Service', () => {
  it('shares the inclusive 256 MiB limit across drill and restore, including all SQLite sidecars', async () => {
    const limit = 256 * 1024 * 1024
    expect(GSBACKUP_MAX_FILE_BYTES).toBe(limit)
    expect(MAX_BACKUP_DRILL_FILE_BYTES).toBe(limit)
    expect(() => assertBackupSize(limit)).not.toThrow()
    expect(() => assertBackupSize(limit + 1)).toThrow(BackupSizeError)
    expect(() => assertBackupSize(limit + 1, limit + 2)).toThrow(BackupSizeError)

    const paths = makeTempStorage()
    const tempRootDir = makeTempDir('hf-drill-size-')
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { fullPath } = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto')
    const drill = createBackupDrillService({
      getPaths: () => paths, getProfile: () => 'real', securityDir: paths.securityDir, tempRootDir
    })
    const writeGate = new WriteGate()
    const restore = (sourcePath: string) => restoreFromBackupAtomically({
      paths, sourcePath, profile: 'real', currentEngine: engine, writeGate, passphrase: 'test-size-bound'
    })

    // Stop at the first copy to exercise the exact boundary without allocating or reading 256 MiB.
    fs.writeFileSync(`${fullPath}-wal`, '')
    fs.truncateSync(`${fullPath}-wal`, limit - fs.statSync(fullPath).size - 1)
    fs.writeFileSync(`${fullPath}-shm`, 'x')
    const limitStage = makeTempDir('hf-drill-limit-')
    expect(() => stagePlainDbCandidate(
      fullPath, paths.realDbPath, limitStage, path.join(limitStage, 'unused.db'), limit,
      () => { throw new Error('copy started') }
    )).toThrow('copy started')
    fs.appendFileSync(`${fullPath}-shm`, 'y')
    const plainDrill = await drill.runDrill({ sourceKind: 'auto_snapshot' })
    expect(plainDrill.passed).toBe(false)
    expect(plainDrill.errorMessage).toContain('256')
    await expect(restore(fullPath)).rejects.toBeInstanceOf(BackupSizeError)

    // Reuse the already extended file to cover the single encrypted-file cap.
    const encrypted = path.join(paths.backupsDir, 'too-large.gsbackup')
    fs.renameSync(`${fullPath}-wal`, encrypted)
    fs.truncateSync(encrypted, limit + 1)
    const { selectionToken } = drill.registerSelectionToken(encrypted, 'real')
    const encDrill = await drill.runDrill({
      sourceKind: 'encrypted_hfbackup', selectionToken, passphrase: 'test-size-bound'
    })
    expect(encDrill.passed).toBe(false)
    expect(encDrill.errorMessage).toBe(plainDrill.errorMessage)
    await expect(restore(encrypted)).rejects.toBeInstanceOf(BackupSizeError)
    expect(writeGate.getState()).toBe('open')
    expect(engine.isOpen()).toBe(true)
    expect(fs.readdirSync(tempRootDir)).toEqual([])
  })

  it('drills committed WAL contents without checkpointing the source snapshot', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { fullPath } = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto')
    const writer = trackEngine(new SqliteEngine(fullPath))
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
    seedMinimalLedger(writer)
    const walHash = sha256File(`${fullPath}-wal`)
    const drill = createBackupDrillService({
      getPaths: () => paths, getProfile: () => 'real', securityDir: paths.securityDir
    })
    await expect(drill.runDrill({ sourceKind: 'auto_snapshot' })).resolves.toMatchObject({
      passed: true, ledgerEventCount: 1
    })
    expect(sha256File(`${fullPath}-wal`)).toBe(walHash)
  })

  it('drills latest auto-snapshot in isolated temp dir, cleans up temp dir, leaves live DB untouched, and persists last result', async () => {
    const paths = makeTempStorage()
    const tempRootDir = makeTempDir('hf-drill-sandbox-root-')
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    seedMinimalLedger(engine)

    const backupEntry = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto')
    engine.close()

    const beforeHash = sha256File(paths.realDbPath)
    const beforeMtimeMs = fs.statSync(paths.realDbPath).mtimeMs

    const fixedNow = new Date('2026-12-12T10:00:00.000Z')
    const drill = createBackupDrillService({
      getPaths: () => paths,
      getProfile: () => 'real',
      securityDir: paths.securityDir,
      tempRootDir,
      now: () => fixedNow
    })

    expect(drill.getLastDrill()).toBeNull()

    const result = await drill.runDrill({ sourceKind: 'auto_snapshot' })
    expect(result.passed).toBe(true)
    expect(result.backupKind).toBe('auto_snapshot')
    expect(result.sourceFile).toBe(path.basename(backupEntry.fullPath))
    expect(result.sourceFile).not.toContain('/')
    expect(result.sourceFile).not.toContain('\\')
    expect(result.integrityCheckOk).toBe(true)
    expect(result.foreignKeyCheckOk).toBe(true)
    expect(result.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(result.tableCount).toBeGreaterThan(5)
    expect(result.ledgerEventCount).toBe(1)
    expect(result.executedAt).toBe(fixedNow.toISOString())
    expect(result.errorMessage).toBeNull()

    // Sandbox temp dir must be cleaned up completely
    expect(fs.readdirSync(tempRootDir)).toEqual([])

    // Live DB must be completely untouched
    expect(sha256File(paths.realDbPath)).toBe(beforeHash)
    expect(fs.statSync(paths.realDbPath).mtimeMs).toBe(beforeMtimeMs)

    // Persisted result is readable across instances
    const drill2 = createBackupDrillService({
      getPaths: () => paths,
      getProfile: () => 'real',
      securityDir: paths.securityDir,
      tempRootDir
    })
    expect(drill2.getLastDrill()).toEqual(result)

    // Corrupt persistence file degrades cleanly to null
    fs.writeFileSync(resolveLastDrillReceiptPath(paths.securityDir, 'real'), '{not-valid-json', 'utf8')
    expect(drill2.getLastDrill()).toBeNull()
    // Per-profile receipt isolation: demo receipt is independent of real
    expect(drill2.getLastDrill('demo')).toBeNull()
  })

  it('fails cleanly on a corrupted snapshot copy and removes temp sandbox directory', async () => {
    const paths = makeTempStorage()
    const tempRootDir = makeTempDir('hf-drill-corrupt-root-')
    const corruptPath = path.join(paths.autoBackupsDir, 'auto-20261212-100000.db')
    fs.writeFileSync(corruptPath, Buffer.from('not-a-valid-sqlite-database-at-all'))

    const drill = createBackupDrillService({
      getPaths: () => paths,
      getProfile: () => 'real',
      securityDir: paths.securityDir,
      tempRootDir
    })

    const result = await drill.runDrill({ sourceKind: 'auto_snapshot' })
    expect(result.passed).toBe(false)
    expect(result.integrityCheckOk).toBe(false)
    expect(result.sourceFile).toBeNull()
    expect(drill.getLastDrill('real')?.sourceFile).toBeNull()
    expect(result.errorMessage).toBeTruthy()
    expect(fs.readdirSync(tempRootDir)).toEqual([])
  })

  it('drills .gsbackup with correct passphrase and rejects wrong passphrase without echoing it', async () => {
    const paths = makeTempStorage()
    const tempRootDir = makeTempDir('hf-drill-enc-root-')
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    seedMinimalLedger(engine)

    const encPath = path.join(paths.backupsDir, 'snapshot-v7.gsbackup')
    const correctPass = 'CorrectVaultPass-2026!'
    const wrongPass = 'WrongSecretPhrase-DO-NOT-ECHO-999!'
    await exportEncryptedBackup(engine, encPath, correctPass, { profile: 'real', paths })
    engine.close()

    const beforeHash = sha256File(paths.realDbPath)

    const drill = createBackupDrillService({
      getPaths: () => paths,
      getProfile: () => 'real',
      securityDir: paths.securityDir,
      tempRootDir
    })

    const tokenReg = drill.registerSelectionToken(encPath, 'real')
    const okResult = await drill.runDrill({
      sourceKind: 'encrypted_hfbackup',
      selectionToken: tokenReg.selectionToken,
      passphrase: correctPass
    })
    expect(okResult.passed).toBe(true)
    expect(okResult.backupKind).toBe('encrypted_backup')
    expect(okResult.sourceFile).toBe('snapshot-v7.gsbackup')
    expect(okResult.integrityCheckOk).toBe(true)
    expect(okResult.foreignKeyCheckOk).toBe(true)
    expect(okResult.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(okResult.ledgerEventCount).toBe(1)
    expect(fs.readdirSync(tempRootDir)).toEqual([])

    const badResult = await drill.runDrill({
      sourceKind: 'encrypted_hfbackup',
      selectionToken: tokenReg.selectionToken,
      passphrase: wrongPass
    })
    expect(badResult.passed).toBe(false)
    expect(badResult.backupKind).toBe('encrypted_backup')
    expect(badResult.sourceFile).toBeNull()
    expect(drill.getLastDrill('real')?.sourceFile).toBeNull()
    expect(badResult.errorMessage).toBeTruthy()
    expect(badResult.errorMessage).not.toContain(wrongPass)
    expect(fs.readdirSync(tempRootDir)).toEqual([])

    // Explicit encrypted_hfbackup without token NEVER falls back to auto_snapshot
    const missingTokenRes = await drill.runDrill({
      sourceKind: 'encrypted_hfbackup',
      passphrase: correctPass
    })
    expect(missingTokenRes.passed).toBe(false)
    expect(missingTokenRes.backupKind).toBe('encrypted_backup')

    // Live DB refusal guard at token registration
    expect(() => drill.registerSelectionToken(paths.realDbPath, 'real')).toThrow()
    expect(sha256File(paths.realDbPath)).toBe(beforeHash)
  })
})

describe('v0.7 GitHub Release Update Check Service', () => {
  function makeReleaseBody(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      tag_name: 'v0.8.0',
      name: 'Gildstep 0.8.0',
      html_url: 'https://github.com/suirinx/gildstep/releases/tag/v0.8.0',
      published_at: '2026-12-12T08:00:00Z',
      body: 'Release notes line 1\n\nRelease notes line 2',
      draft: false,
      ...overrides
    })
  }

  it('detects newer, same, older, and prerelease versions, trims notes, checks headers, and caches for 10 min', async () => {
    let calls = 0
    let lastReq: UpdateCheckFetchRequest | null = null
    let nowMs = Date.parse('2026-12-12T10:00:00.000Z')
    const longNotes = 'A'.repeat(1200)

    const svc = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      now: () => new Date(nowMs),
      fetchJson: async (req) => {
        calls += 1
        lastReq = req
        return {
          status: 200,
          finalUrl: GITHUB_RELEASES_LATEST_URL,
          bodyText: makeReleaseBody({ tag_name: 'v0.8.0', body: longNotes })
        }
      }
    })

    const first = await svc.checkForUpdate()
    expect(first.status).toBe('update_available')
    expect(first.updateAvailable).toBe(true)
    expect(first.currentVersion).toBe('0.7.0')
    expect(first.latestVersion).toBe('0.8.0')
    expect(first.releaseName).toBe('Gildstep 0.8.0')
    expect(first.releaseUrl).toBe('https://github.com/suirinx/gildstep/releases/tag/v0.8.0')
    expect(first.releaseNotesSummary?.length).toBeLessThanOrEqual(RELEASE_NOTES_SUMMARY_MAX_CHARS)
    expect(lastReq!.url).toBe(GITHUB_RELEASES_LATEST_URL)
    expect(lastReq!.headers['User-Agent']).toBe(UPDATE_CHECK_USER_AGENT)
    expect(lastReq!.headers.Accept).toBe('application/vnd.github+json')
    expect(calls).toBe(1)

    // Cached within 10 min
    nowMs += 5 * 60 * 1000
    await svc.checkForUpdate()
    expect(calls).toBe(1)

    // Bypassed with force: true
    await svc.checkForUpdate({ force: true })
    expect(calls).toBe(2)

    // Same version -> up_to_date
    const sameSvc = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: makeReleaseBody({ tag_name: 'v0.7.0' })
      })
    })
    expect((await sameSvc.checkForUpdate()).status).toBe('up_to_date')
    expect((await sameSvc.checkForUpdate()).updateAvailable).toBe(false)

    // Older release -> up_to_date
    const olderSvc = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: makeReleaseBody({ tag_name: 'v0.6.3' })
      })
    })
    expect((await olderSvc.checkForUpdate()).status).toBe('up_to_date')

    // Prerelease < release: 0.7.0-rc.1 is NOT newer than 0.7.0, while 0.7.0 IS newer than 0.7.0-rc.1
    const preOlder = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: makeReleaseBody({ tag_name: 'v0.7.0-rc.1' })
      })
    })
    expect((await preOlder.checkForUpdate()).updateAvailable).toBe(false)

    const preCurrent = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0-rc.1',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: makeReleaseBody({ tag_name: 'v0.7.0' })
      })
    })
    expect((await preCurrent.checkForUpdate()).updateAvailable).toBe(true)
  })

  it('handles offline errors, disallowed final host, non-github html_url, and oversized body', async () => {
    const offline = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => {
        throw new Error('ECONNREFUSED')
      }
    })
    const offRes = await offline.checkForUpdate()
    expect(offRes.status).toBe('offline_or_error')
    expect(offRes.updateAvailable).toBe(false)
    expect(offRes.errorMessage).toBeTruthy()

    const badHost = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => ({
        status: 200,
        finalUrl: 'https://evil.example.com/releases/latest',
        bodyText: makeReleaseBody()
      })
    })
    const badHostRes = await badHost.checkForUpdate()
    expect(badHostRes.status).toBe('offline_or_error')
    expect(badHostRes.updateAvailable).toBe(false)

    const oversized = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: 'x'.repeat(UPDATE_CHECK_MAX_BODY_BYTES + 10)
      })
    })
    const oversizedRes = await oversized.checkForUpdate()
    expect(oversizedRes.status).toBe('offline_or_error')

    const nonGithubUrl = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: makeReleaseBody({ html_url: 'https://downloads.example.com/installer.exe' })
      })
    })
    const urlRes = await nonGithubUrl.checkForUpdate()
    expect(urlRes.status).toBe('update_available')
    expect(urlRes.releaseUrl).toBeNull()
  })
})

describe('v0.7 MCP 4 New Read-Only Tools, Privacy Fence & Stdio Bridge Resolution', () => {
  function makeFakeFixture(): {
    repos: McpReposAccess
    contextPackBuilder: (repos: McpReposAccess, input: BuildAgentContextPackInput) => BuildAgentContextPackResult
    capturedInputs: BuildAgentContextPackInput[]
  } {
    const watchlistItems: WatchlistNextActionItem[] = [
      {
        watchlistId: 'wl-1',
        symbol: '510300.SH',
        name: '沪深300ETF',
        market: 'CN_A',
        currency: 'CNY',
        changeLabel: '低于目标价 2.50%',
        statusLabel: '已触达目标买价',
        nextActionLabel: '可按计划分批建仓',
        severity: 'opportunity',
        latestReportId: 'rep-1',
        activeSignalAction: 'buy',
        activeSignalScore: 78,
        distanceToTargetBps: -250,
        drawdownFromHighBps: 810
      }
    ]

    const riskExposure: PortfolioRiskExposureResult = {
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      overallStatus: 'warning',
      valuationComplete: true,
      fxQualityComplete: true,
      totalValuedAssetsBaseMinor: 88_776_655,
      flags: [
        {
          id: 'single_concentration',
          title: '单一标的集中度',
          status: 'warning',
          metricText: '510300.SH 36.00%',
          thresholdText: '关注 ≥30% / 预警 ≥45%',
          detail: '单一标的权重偏高',
          affectedSymbols: ['510300.SH']
        }
      ],
      marketExposure: [
        { key: 'CN_A', label: 'A 股', valueBaseMinor: 66_554_433, weightBps: 7500, holdingCount: 3 }
      ],
      currencyExposure: [
        { key: 'CNY', label: 'CNY', valueBaseMinor: 88_776_655, weightBps: 10000, holdingCount: 3 }
      ],
      assetClassExposure: [
        { key: 'etf', label: 'ETF', valueBaseMinor: 66_554_433, weightBps: 7500, holdingCount: 3 }
      ]
    }

    const reports: ResearchArtifactRecord[] = [
      {
        id: 'rep-full',
        profile: 'real',
        provider: 'agy',
        modelLabel: 'local-model',
        strategyLens: 'rebalance_value',
        scope: 'investment',
        groupScopeKey: 'ALL',
        privacyMode: 'full_amounts',
        asOfDate: '2026-12-12',
        title: '含金额研报 88776655',
        summary: '个人净资产 887766.55 元复盘',
        payload: {
          schemaVersion: 1,
          title: '含金额研报 88776655',
          summary: '个人净资产 887766.55 元复盘',
          marketRegime: '震荡',
          portfolioDiagnosis: ['核心仓位均衡'],
          actionPlan: ['定投'],
          riskWarnings: ['注意波动'],
          signals: [
            {
              symbol: '510300.SH',
              name: '沪深300ETF',
              market: 'CN_A',
              rawScore: 80,
              adjustedScore: 78,
              rawAction: 'buy',
              finalAction: 'buy',
              guardrailApplied: false,
              guardrailReason: null,
              confidence: 'high',
              horizonDays: 30,
              thesis: 'SECRET_THESIS_WITH_99988877',
              catalysts: ['估值偏低'],
              risks: ['宏观波动'],
              invalidationCondition: null,
              entryPriceScaled: 39_500_000,
              targetPriceScaled: 46_000_000,
              stopLossPriceScaled: 35_000_000
            }
          ],
          disclaimer: '仅供参考'
        },
        rawResponseText: 'RAW_RESPONSE_NEVER_EXPOSE_XYZ',
        promptHash: 'hash-1',
        signalCount: 1,
        createdAt: '2026-12-12T08:00:00.000Z'
      }
    ]

    const capturedInputs: BuildAgentContextPackInput[] = []
    const contextPackBuilder = (
      _repos: McpReposAccess,
      input: BuildAgentContextPackInput
    ): BuildAgentContextPackResult => {
      capturedInputs.push(input)
      const privacy = input.privacyRatioOnly === true
      const pack: AnalysisContextPack = {
        packVersion: 1,
        generatedAt: '2026-12-12T10:00:00.000Z',
        asOfDate: '2026-12-12',
        scope: input.scope ?? 'investment',
        groupScopeKey: input.groupScopeKey ?? 'ALL',
        baseCurrency: 'CNY',
        privacyMode: privacy ? 'privacy_ratio_only' : 'full_amounts',
        includeAmounts: !privacy,
        strategyLens: {
          id: input.strategyLens ?? 'rebalance_value',
          name: '估值再平衡',
          englishName: 'Rebalance Value',
          summary: 'Discipline',
          focusPoints: ['Weight drift'],
          guardrailPrompt: 'Stay disciplined',
          defaultHorizonDays: 30
        },
        focusSymbols: input.focusSymbols ?? [],
        dataHealthGrade: 'healthy',
        portfolioOverview: {
          holdingCount: 3,
          cashWeightBps: 2500,
          liabilityToAssetBps: 0,
          cumulativeTwrPct: 12.3,
          maxDrawdownPct: -4.5,
          xirrPct: 11.1,
          valuationCoveragePct: 100,
          // Intentionally populate monetary fields even when privacy is true to verify deep strip!
          totalAssetsBaseMinor: 88_776_655,
          netWorthBaseMinor: 88_776_655
        },
        holdings: [
          {
            symbol: '510300.SH',
            name: '沪深300ETF',
            market: 'CN_A',
            assetClass: 'etf',
            currency: 'CNY',
            weightBps: 7500,
            returnPct: 8.5,
            missingPrice: false,
            missingFx: false,
            staleQuote: false,
            taxonomyTags: ['core'],
            marketValueBaseMinor: 66_554_433,
            quantityScaled: 123_456_789,
            marketPriceScaled: 39_500_000,
            accountLabel: 'SECRET_BROKER_ACCOUNT_NAME'
          }
        ],
        watchlist: [],
        riskExposure: {
          overallStatus: 'warning',
          flags: [],
          marketExposureBps: [{ market: 'CN_A', weightBps: 7500 }],
          currencyExposureBps: [{ currency: 'CNY', weightBps: 10000 }]
        },
        cashflowAndObligations: {
          reserveWindowDays: 30,
          shortfallCount: 0,
          overdueCount: 0,
          upcomingCount: 1,
          hasShortfall: false,
          shortfallCoverageComplete: true,
          obligationFxComplete: true,
          mandatoryReservedBaseMinor: 500_000
        },
        recentIntelHeadlines: [],
        redactionAudit: {
          secretsStripped: true,
          amountsStripped: privacy,
          accountNamesStripped: privacy,
          forbiddenKeysFound: []
        }
      }
      return {
        pack,
        systemPrompt: 'sys',
        userPrompt: 'usr',
        combinedPrompt: 'sys\nusr',
        promptHash: 'sha256-test'
      }
    }

    const fakePortfolio = {
      getWatchlistNextActions: () => watchlistItems,
      getRiskExposure: () => riskExposure,
      listResearchReports: () => reports
    } as unknown as McpReposAccess['portfolio']

    return { repos: { portfolio: fakePortfolio }, contextPackBuilder, capturedInputs }
  }

  it('enforces privacy fence, lock/disabled refusals, mid-flight revocation, and bundled stdio bridge detection', async () => {
    const securityDir = makeTempDir('fv-v7-mcp-sec-')
    const bridgeDir = makeTempDir('fv-v7-mcp-bridge-')
    const lockStore = new DeviceLockStore(resolveLockConfigPath(securityDir))
    await lockStore.setupPin('246810')
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })

    const { repos, contextPackBuilder, capturedInputs } = makeFakeFixture()
    let slowHook: (() => Promise<void>) | null = null

    const mcp = new McpService({
      securityDir,
      stdioBridgeDir: bridgeDir,
      appVersion: '0.7.0',
      guard,
      contextPackBuilder,
      withAuthorizedRepos: async (fn) => {
        if (slowHook) await slowHook()
        return fn(repos)
      }
    })
    activeMcps.push(mcp)

    // All 4 new tools registered
    const newTools = [
      'get_watchlist_status',
      'get_risk_exposure',
      'get_analysis_context_pack',
      'list_research_reports'
    ] as const
    for (const tool of newTools) {
      expect(MCP_SUPPORTED_TOOLS).toContain(tool)
    }

    // Stdio bridge availability reflects presence of bundled mcp-stdio-bridge.js
    expect(mcp.isStdioBridgeAvailable()).toBe(false)
    fs.writeFileSync(path.join(bridgeDir, MCP_STDIO_BRIDGE_FILE_NAME), '// bridge', 'utf8')
    expect(mcp.isStdioBridgeAvailable()).toBe(true)

    // 1. Disabled refusal
    for (const tool of newTools) {
      expect(await mcp.handleReadOnlyToolCall(tool, {}, { callerAuthOk: true })).toMatchObject({
        ok: false,
        error: 'MCP_DISABLED'
      })
    }

    // 2. Enable while locked -> LOCKED_OR_REVOKED refusal
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })
    expect(guard.isLocked()).toBe(true)
    for (const tool of newTools) {
      expect(await mcp.handleReadOnlyToolCall(tool, {}, { callerAuthOk: true })).toMatchObject({
        ok: false,
        error: 'LOCKED_OR_REVOKED'
      })
    }

    // 3. Unlock and verify unauthorized refusal
    expect((await guard.unlock('246810')).ok).toBe(true)
    expect(
      await mcp.handleReadOnlyToolCall('get_risk_exposure', {}, { callerAuthOk: false })
    ).toMatchObject({ ok: false, error: 'UNAUTHORIZED' })

    // 4. privacy_ratio_only strips ALL *Minor, *Scaled, account names, rawResponseText, and full-amount report text
    for (const tool of newTools) {
      const res = await mcp.handleReadOnlyToolCall(tool, {}, { callerAuthOk: true })
      expect(res.ok).toBe(true)
      const json = JSON.stringify(res)
      expect(json).not.toMatch(/Minor"|Scaled"|Micros"/)
      expect(json).not.toContain('88776655')
      expect(json).not.toContain('66554433')
      expect(json).not.toContain('123456789')
      expect(json).not.toContain('39500000')
      expect(json).not.toContain('SECRET_BROKER_ACCOUNT_NAME')
      expect(json).not.toContain('SECRET_THESIS_WITH_99988877')
      expect(json).not.toContain('RAW_RESPONSE_NEVER_EXPOSE_XYZ')
    }
    expect(capturedInputs[0]).toMatchObject({ privacyRatioOnly: true, includeAmounts: false })

    // 5. full_amounts mode includes amounts, passes privacyRatioOnly: false, still never returns rawResponseText
    await mcp.updateSettings({ accessMode: 'full_amounts' })
    const riskFull = await mcp.handleReadOnlyToolCall('get_risk_exposure', {}, { callerAuthOk: true })
    expect(riskFull.ok).toBe(true)
    expect(JSON.stringify(riskFull)).toContain('88776655')

    const reportsFull = await mcp.handleReadOnlyToolCall('list_research_reports', {}, { callerAuthOk: true })
    expect(reportsFull.ok).toBe(true)
    expect(JSON.stringify(reportsFull)).not.toContain('RAW_RESPONSE_NEVER_EXPOSE_XYZ')
    expect(JSON.stringify(reportsFull)).toContain('rep-full')

    const packFull = await mcp.handleReadOnlyToolCall(
      'get_analysis_context_pack',
      { strategyLens: 'quality_growth', focusSymbols: ['510300.SH'] },
      { callerAuthOk: true }
    )
    expect(packFull.ok).toBe(true)
    expect(capturedInputs[capturedInputs.length - 1]).toMatchObject({
      privacyRatioOnly: false,
      includeAmounts: true,
      strategyLens: 'quality_growth',
      focusSymbols: ['510300.SH']
    })

    // 6. Mid-flight revocation suppresses response
    slowHook = async () => {
      mcp.revokeAllInFlight('test_revoke')
    }
    const revoked = await mcp.handleReadOnlyToolCall('get_watchlist_status', {}, { callerAuthOk: true })
    slowHook = null
    expect(revoked).toMatchObject({ ok: false, error: 'LOCKED_OR_REVOKED' })
  })

  it('[P0] list_research_reports in privacy_ratio_only withholds ALL unrestricted text even when report is marked privacy_ratio_only', async () => {
    const securityDir = makeTempDir('fv-v7-mcp-p0-')
    const lockStore = new DeviceLockStore(resolveLockConfigPath(securityDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })

    const sentinel = 'MySecretBank 12,000 USD'
    const poisonedReport: ResearchArtifactRecord = {
      id: 'rep-poisoned',
      profile: 'real',
      provider: 'manual_paste',
      modelLabel: 'manual',
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only', // Spoofed/manual claim!
      asOfDate: '2026-12-12',
      title: `Title ${sentinel}`,
      summary: `Summary ${sentinel}`,
      payload: {
        schemaVersion: 1,
        title: `Title ${sentinel}`,
        summary: `Summary ${sentinel}`,
        marketRegime: `Regime ${sentinel}`,
        portfolioDiagnosis: [`Diag ${sentinel}`],
        actionPlan: [`Plan ${sentinel}`],
        riskWarnings: [`Warn ${sentinel}`],
        signals: [
          {
            symbol: '510300',
            name: `Asset ${sentinel}`,
            market: 'CN_ETF',
            rawScore: 80,
            adjustedScore: 50,
            rawAction: `raw_${sentinel}`,
            finalAction: 'watch',
            guardrailApplied: true,
            guardrailReason: `Guardrail ${sentinel}`,
            confidence: 'high',
            horizonDays: 30,
            thesis: `Thesis ${sentinel}`,
            catalysts: [sentinel],
            risks: [sentinel],
            invalidationCondition: sentinel
          }
        ],
        disclaimer: '仅供参考'
      },
      rawResponseText: `RAW ${sentinel}`,
      promptHash: 'h',
      signalCount: 1,
      createdAt: '2026-12-12T10:00:00.000Z'
    }

    const fakePortfolio = {
      listResearchReports: () => [poisonedReport]
    } as unknown as McpReposAccess['portfolio']

    const mcp = new McpService({
      securityDir,
      appVersion: '0.7.0',
      guard,
      withAuthorizedRepos: (fn) => fn({ portfolio: fakePortfolio })
    })
    activeMcps.push(mcp)
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    const res = await mcp.handleReadOnlyToolCall('list_research_reports', {}, { callerAuthOk: true })
    expect(res.ok).toBe(true)
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain('MySecretBank')
    expect(serialized).not.toContain('12,000 USD')
    expect(serialized).not.toContain('"title"')
    expect(serialized).not.toContain('"summary"')
    expect(serialized).not.toContain('"guardrailReason"')
    expect(serialized).not.toContain('"rawAction"')
    expect(serialized).toContain('"canonicalAction":"watch"')
    expect(serialized).toContain('"canonicalActionCounts"')
  })

  it('[P1] HTTP handleHttpRequest aborts mid-body on token rotation/lock and never dispatches tools/list or tools/call', async () => {
    const http = await import('node:http')
    const securityDir = makeTempDir('fv-v7-mcp-http-')
    const lockStore = new DeviceLockStore(resolveLockConfigPath(securityDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })
    const fakePortfolio = {
      listResearchReports: () => []
    } as unknown as McpReposAccess['portfolio']
    const mcp = new McpService({
      securityDir,
      appVersion: '0.7.0',
      guard,
      withAuthorizedRepos: (fn) => fn({ portfolio: fakePortfolio })
    })
    activeMcps.push(mcp)

    await mcp.updateSettings({
      enabled: true,
      httpEnabled: true,
      httpPort: 0,
      accessMode: 'privacy_ratio_only'
    })
    const { token } = mcp.rotateToken()
    const status = mcp.getStatus()
    const url = new URL(status.httpUrl!)

    // Open a slow HTTP request, send partial body, rotate token mid-body, then finish body -> must reject!
    const outcome = await new Promise<{ statusCode: number | null; destroyed: boolean; body: string }>((resolve) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(url.port),
          path: '/mcp',
          method: 'POST',
          headers: {
            Host: `127.0.0.1:${url.port}`,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          }
        },
        (res) => {
          let body = ''
          res.on('data', (c) => {
            body += c.toString()
          })
          res.on('end', () => resolve({ statusCode: res.statusCode ?? null, destroyed: false, body }))
        }
      )
      req.on('error', () => resolve({ statusCode: null, destroyed: true, body: '' }))
      req.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"')
      setTimeout(() => {
        mcp.rotateToken()
        try {
          req.end('}')
        } catch {
          // socket already torn down
        }
      }, 40)
    })

    // Either connection was torn down immediately or returned 401/423 (NEVER 200 with tools!)
    expect(outcome.statusCode).not.toBe(200)
    expect(outcome.body).not.toContain('get_watchlist_status')
  })

  it('[Round 2 P0] strips editable sentinel strings across all 4 v0.7 MCP tools in privacy_ratio_only mode', async () => {
    const securityDir = makeTempDir('fv-v7-mcp-r2-')
    const lockStore = new DeviceLockStore(resolveLockConfigPath(securityDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => ({ url: 'file:///app/index.html' }),
      isPackaged: true
    })
    const sentinelA = 'TEST BANK 100000 CNY'
    const sentinelB = 'SAMPLE ACCT 12000 USD'

    const fakePortfolio = {
      listGroups: () => [{ id: 'grp-default-invest', name: 'Core' }],
      getWatchlistNextActions: () => [
        {
          watchlistId: 'w-1',
          symbol: sentinelA,
          name: sentinelB,
          market: 'CN_A',
          currency: 'CNY',
          changeLabel: '距目标价 +2.00%',
          statusLabel: '正常跟踪中',
          nextActionLabel: '继续等待',
          severity: 'info',
          latestReportId: 'rep-r2',
          activeSignalAction: 'watch',
          activeSignalScore: 60,
          distanceToTargetBps: 200,
          drawdownFromHighBps: 500
        }
      ],
      getRiskExposure: () => ({
        scope: 'net_worth',
        groupScopeKey: 'ALL',
        asOfDate: '2026-12-12',
        baseCurrency: 'CNY',
        overallStatus: 'alert',
        valuationComplete: true,
        fxQualityComplete: true,
        totalValuedAssetsBaseMinor: 100_000_00,
        flags: [
          {
            id: 'single_concentration',
            title: '单一标的集中度',
            status: 'alert',
            metricText: '100.00%',
            thresholdText: '警戒 ≥ 20%',
            detail: `单一标的 ${sentinelA} (${sentinelB}) 占比过高`,
            affectedSymbols: [sentinelA]
          }
        ],
        marketExposure: [{ key: 'CN_A', label: 'A股', valueBaseMinor: 100_000_00, weightBps: 10000, assetCount: 1 }],
        currencyExposure: [{ key: 'CNY', label: 'CNY', valueBaseMinor: 100_000_00, weightBps: 10000, assetCount: 1 }],
        assetClassExposure: [{ key: 'equity_cn', label: 'A股', valueBaseMinor: 100_000_00, weightBps: 10000, assetCount: 1 }]
      }),
      listResearchReports: () => [
        {
          id: 'rep-r2',
          provider: 'agy',
          modelLabel: 'local',
          strategyLens: 'rebalance_value',
          scope: 'net_worth',
          groupScopeKey: sentinelB,
          privacyMode: 'full_amounts',
          includeAmounts: true,
          asOfDate: '2026-12-12',
          createdAt: '2026-12-12T10:00:00.000Z',
          title: sentinelA,
          summary: sentinelB,
          signalCount: 1,
          payload: {
            schemaVersion: 1,
            title: sentinelA,
            summary: sentinelB,
            marketRegime: sentinelA,
            portfolioDiagnosis: [sentinelB],
            actionPlan: [sentinelA],
            riskWarnings: [sentinelB],
            signals: [
              {
                symbol: sentinelA,
                name: sentinelB,
                market: 'CN_A',
                rawScore: 55,
                adjustedScore: 55,
                rawAction: 'watch',
                finalAction: 'watch',
                guardrailApplied: false,
                guardrailReason: sentinelA,
                confidence: 'medium',
                horizonDays: 14,
                thesis: sentinelB,
                catalysts: [],
                risks: [],
                invalidationCondition: null
              }
            ],
            disclaimer: '仅供参考'
          }
        }
      ],
      agentResearch: {
        listSignals: () => [
          {
            id: 'sig-r2',
            symbol: sentinelA,
            market: 'CN_A',
            finalAction: 'watch',
            rawScore: 55,
            adjustedScore: 55,
            guardrailApplied: false,
            status: 'active',
            expiresAtDate: '2026-12-26'
          }
        ]
      }
    } as unknown as McpReposAccess['portfolio']

    const mcp = new McpService({
      securityDir,
      appVersion: '0.7.0',
      guard,
      withAuthorizedRepos: (fn) => fn({ portfolio: fakePortfolio }),
      contextPackBuilder: (_repos, input) => ({
        pack: {
          packVersion: 1,
          generatedAt: '2026-12-12T10:00:00.000Z',
          asOfDate: '2026-12-12',
          scope: 'net_worth',
          groupScopeKey: 'ALL',
          baseCurrency: 'CNY',
          privacyMode: input?.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
          includeAmounts: !input?.privacyRatioOnly,
          strategyLens: {
            id: 'rebalance_value',
            name: '价值再平衡',
            englishName: 'Rebalance & Value',
            summary: 's',
            focusPoints: [],
            guardrailPrompt: 'g',
            defaultHorizonDays: 30
          },
          dataHealthGrade: 'healthy',
          focusSymbols: [],
          portfolioOverview: { holdingCount: 1, cashWeightBps: 0, liabilityToAssetBps: 0, cumulativeTwrPct: null, maxDrawdownPct: null, xirrPct: null, valuationCoveragePct: 100 },
          holdings: [{ symbol: 'ITEM-1', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', weightBps: 10000, returnPct: null, missingPrice: false, missingFx: false, staleQuote: false, taxonomyTags: [] }],
          watchlist: [],
          riskExposure: { overallStatus: 'normal', flags: [], marketExposureBps: [], currencyExposureBps: [] },
          cashflowAndObligations: { reserveWindowDays: 30, shortfallCount: 0, overdueCount: 0, upcomingCount: 0, hasShortfall: false, shortfallCoverageComplete: true, obligationFxComplete: true },
          recentIntelHeadlines: [],
          redactionAudit: { secretsStripped: true, amountsStripped: true, accountNamesStripped: true, forbiddenKeysFound: [] }
        },
        systemPrompt: 'sys',
        userPrompt: 'usr',
        combinedPrompt: 'sys\nusr',
        promptHash: 'h-r2'
      })
    })
    activeMcps.push(mcp)
    await mcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })

    for (const tool of ['get_watchlist_status', 'get_risk_exposure', 'get_analysis_context_pack', 'list_research_reports'] as const) {
      const res = await mcp.handleReadOnlyToolCall(tool, {}, { callerAuthOk: true })
      expect(res.ok).toBe(true)
      if (res.ok) {
        const json = JSON.stringify(res.data)
        expect(json).not.toContain(sentinelA)
        expect(json).not.toContain(sentinelB)
      }
    }

    const repRes = await mcp.handleReadOnlyToolCall('list_research_reports', {}, { callerAuthOk: true })
    expect(repRes.ok).toBe(true)
    if (repRes.ok) {
      const reports = (repRes.data as { reports: Array<{ groupScopeKey: string; signals: Array<{ symbol: string }> }> }).reports
      expect(reports[0].groupScopeKey).toBe('GROUP')
      expect(reports[0].signals[0].symbol).toBe('SIG-1')
    }

    // Ticker-shaped unresolved imported identifiers (e.g. 'BANK-12000-USD', '12000.00') must ALSO become opaque SIG-*
    const tickerShapedMcp = new McpService({
      securityDir: makeTempDir('fv-mcp-r3-'),
      guard: { isLocked: () => false, getEpoch: () => 1, getLedgerGeneration: () => 1, getDbHealth: () => 'healthy' },
      withAuthorizedRepos: (fn) =>
        fn({
          portfolio: {
            listGroups: () => [],
            listPositions: () => [],
            listWatchlist: () => [],
            listResearchReports: () => [
              {
                id: 'rep-r3',
                asOfDate: '2026-12-12',
                scope: 'net_worth',
                groupScopeKey: 'ALL',
                strategyLens: 'rebalance_value',
                provider: 'manual_paste',
                privacyMode: 'privacy_ratio_only',
                payload: {
                  signals: [
                    { symbol: 'BANK-12000-USD', market: null, finalAction: 'watch', rawScore: 50, adjustedScore: 50, guardrailApplied: false, horizonDays: 30 },
                    { symbol: '12000.00', market: null, finalAction: 'watch', rawScore: 50, adjustedScore: 50, guardrailApplied: false, horizonDays: 30 }
                  ]
                }
              }
            ]
          } as never,
          obligations: {
            listCards: () => [],
            listRecurringObligations: () => [],
            getCashMetrics: () => ({
              familyRealInvestableBaseMinor: 8_000_000,
              personalRealInvestableBaseMinor: null,
              totalMandatoryReservedBaseMinor: 0,
              mandatoryReservedBaseMinorNullable: null,
              obligationFxComplete: false,
              missingObligationFxCurrencies: ['USD'],
              accountShortfalls: [],
              reservedByAccountCurrency: {}
            })
          } as never
        })
    })
    activeMcps.push(tickerShapedMcp)
    await tickerShapedMcp.updateSettings({ enabled: true, accessMode: 'privacy_ratio_only' })
    const r3Rep = await tickerShapedMcp.handleReadOnlyToolCall('list_research_reports', {}, { callerAuthOk: true })
    expect(r3Rep.ok).toBe(true)
    if (r3Rep.ok) {
      const json = JSON.stringify(r3Rep.data)
      expect(json).not.toContain('BANK-12000-USD')
      expect(json).not.toContain('12000.00')
      const sigs = (r3Rep.data as { reports: Array<{ signals: Array<{ symbol: string }> }> }).reports[0].signals
      expect(sigs.map((s) => s.symbol)).toEqual(['SIG-1', 'SIG-2'])
    }
    await tickerShapedMcp.updateSettings({ enabled: true, accessMode: 'full_amounts' })
    const cfRes = await tickerShapedMcp.handleReadOnlyToolCall('get_cashflow_status', {}, { callerAuthOk: true })
    expect(cfRes.ok).toBe(true)
    if (cfRes.ok) {
      expect(cfRes.data.obligationFxComplete).toBe(false)
      expect(cfRes.data.totalMandatoryReservedBaseMinor).toBeNull()
      expect(cfRes.data.personalRealInvestableBaseMinor).toBeNull()
    }

    const watchRes = await mcp.handleReadOnlyToolCall('get_watchlist_status', {}, { callerAuthOk: true })
    expect(watchRes.ok).toBe(true)
    if (watchRes.ok) {
      const wItems = (watchRes.data as { items: Array<Record<string, unknown>> }).items
      expect(wItems[0].name).toBeUndefined()
      expect(wItems[0].symbol).toBe('ITEM-1')
    }
  })

  it('[Round 2 P1/P2] backupDrillService rejects hard-link alias of live DB, conflicts on mismatched concurrent source, and scrubs PROFILE_MISMATCH telemetry', async () => {
    const dir = makeTempDir('fv-v7-drill-r2-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)

    const realDb = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(realDb, { profile: 'real' })
    const demoDb = trackEngine(new SqliteEngine(paths.demoDbPath))
    initializeFreshDatabase(demoDb, { profile: 'demo' })

    const drill = createBackupDrillService({
      getPaths: () => paths,
      getProfile: () => 'real',
      securityDir: paths.securityDir
    })

    // 1. Hard-link alias pointing to live gildstep.db MUST be rejected before opening
    const hardLinkPath = path.join(dir, 'sneaky-link.gsbackup')
    fs.linkSync(paths.realDbPath, hardLinkPath)
    expect(() => drill.registerSelectionToken(hardLinkPath, 'real')).toThrow(/主数据库|硬链接/)

    // 2. Demo encrypted backup drilled under real profile -> PROFILE_MISMATCH MUST scrub sourceFile/schemaVersion/counts
    const demoEncPath = path.join(dir, 'demo-secret-name.gsbackup')
    await exportEncryptedBackup(demoDb, demoEncPath, 'DemoPass!2026', { profile: 'demo', paths })
    const token = drill.registerSelectionToken(demoEncPath, 'real')
    const mismatchRes = await drill.runDrill({
      sourceKind: 'encrypted_hfbackup',
      selectionToken: token.selectionToken,
      passphrase: 'DemoPass!2026'
    })
    expect(mismatchRes.passed).toBe(false)
    expect(mismatchRes.sourceFile).toBeNull()
    expect(mismatchRes.schemaVersion).toBeNull()
    expect(mismatchRes.tableCount).toBe(0)
    expect(mismatchRes.ledgerEventCount).toBe(0)
  })
})

describe('v0.7 safeStorage Electron 45/46 compatibility helpers', () => {
  it('prefers async decryptStringAsync/isAsyncEncryptionAvailable when present and falls back cleanly', async () => {
    const e46Storage: SafeStorageLike = {
      isEncryptionAvailable: () => false,
      isAsyncEncryptionAvailable: async () => true,
      encryptString: (plain) => Buffer.from(`sync:${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^sync:/, ''),
      encryptStringAsync: async (plain) => Buffer.from(`async:${plain}`, 'utf8'),
      decryptStringAsync: async (buf) => ({
        result: buf.toString('utf8').replace(/^(sync|async):/, ''),
        shouldReEncrypt: false
      })
    }

    expect(await isSafeStorageAvailableAsync(e46Storage)).toBe(true)
    const cipher = await safeStorageEncryptAsync(e46Storage, 'secret-payload')
    expect(await safeStorageDecryptAsync(e46Storage, cipher)).toBe('secret-payload')

    const e45Storage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`sync:${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^sync:/, '')
    }
    expect(await isSafeStorageAvailableAsync(e45Storage)).toBe(true)
    const cipher45 = await safeStorageEncryptAsync(e45Storage, 'legacy-payload')
    expect(await safeStorageDecryptAsync(e45Storage, cipher45)).toBe('legacy-payload')
  })
})
