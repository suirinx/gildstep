import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CURRENT_SCHEMA_VERSION } from '../src/shared/types/domain'
import {
  computeAfterTaxIncomeForecast,
  computeGoalProgressAndProjections,
  computeNextSipDate,
  resolveDividendWithholdingBps
} from '../src/shared/engine/wealthPlanner'
import {
  computeCorrelationMatrix,
  computeFeesDragSummary,
  computePortfolioXray
} from '../src/shared/engine/portfolioXray'
import { SqliteEngine, WriteGate } from '../src/main/db/engine'
import {
  META_KEYS,
  SCHEMA_LATEST_TABLES,
  SCHEMA_V11_EXTRA_TABLES,
  SCHEMA_V11_TABLES,
  SCHEMA_V1_DDL_STATEMENTS
} from '../src/main/db/schema'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { openProfileDatabaseWithGuard } from '../src/main/db/guard'
import { exportEncryptedBackup, restoreFromBackupAtomically, verifyCandidateDatabase } from '../src/main/db/backup'
import { ensureStorageDirectories, resolveStoragePaths, type FolioStoragePaths } from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'
import { seedIsolatedDemoDatabase } from '../src/main/services/demoSeed'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempStorage(): FolioStoragePaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-v190-wealth-'))
  tempDirs.push(root)
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(() => {
  while (openEngines.length > 0) {
    const eng = openEngines.pop()
    try {
      eng?.close()
    } catch {
      // ignore already closed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore transient Windows cleanup lag
    }
  }
})

describe('Gildstep v1.9.0 — Schema v11 Migration, Demo Seed & Integrity', () => {
  it('upgrades authentic Schema v10 DB cleanly to v11 (6 new tables + ledger_events.tags_json + ollama provider CHECK) and restores v10 .gsbackup', async () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(11)
    expect(SCHEMA_LATEST_TABLES).toEqual(SCHEMA_V11_TABLES)
    expect(SCHEMA_V11_EXTRA_TABLES).toEqual([
      'wealth_goals',
      'contribution_limits',
      'sip_plans',
      'dividend_tax_rules',
      'ai_copilot_threads',
      'ai_copilot_messages'
    ])

    const paths = makeTempStorage()
    const v10Eng = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(v10Eng, { profile: 'real' })

    // Reconstruct authentic Schema v10 DB (drop 6 v11 tables, strip tags_json, strip 'ollama' CHECK)
    v10Eng.exec('PRAGMA foreign_keys = OFF')
    for (const table of [...SCHEMA_V11_EXTRA_TABLES].reverse()) {
      v10Eng.exec(`DROP TABLE IF EXISTS "${table}"`)
    }

    const v11LedgerDdl = SCHEMA_V1_DDL_STATEMENTS.find((s) =>
      s.trimStart().startsWith('CREATE TABLE IF NOT EXISTS ledger_events (')
    )!
    const v10LedgerDdl = v11LedgerDdl.replace(/\s*tags_json\s+TEXT[^\n]*,\r?\n/, '\n')
    v10Eng.exec('DROP TABLE ledger_events')
    v10Eng.exec(v10LedgerDdl)
    v10Eng.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_events_external_idempotency
       ON ledger_events(institution_code, external_account_ref, external_tx_id)
       WHERE external_tx_id IS NOT NULL;`
    )

    const v11ReportDdl = SCHEMA_V1_DDL_STATEMENTS.find((s) =>
      s.trimStart().startsWith('CREATE TABLE IF NOT EXISTS agent_analysis_reports (')
    )!
    const v10ReportDdl = v11ReportDdl.replace(
      "CHECK (provider IN ('agy', 'codex', 'claude', 'ollama', 'custom_cli', 'manual_paste'))",
      "CHECK (provider IN ('agy', 'codex', 'claude', 'custom_cli', 'manual_paste'))"
    )
    v10Eng.exec('DROP TABLE agent_analysis_reports')
    v10Eng.exec(v10ReportDdl)

    v10Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(10),
      META_KEYS.SCHEMA_VERSION
    )
    v10Eng.exec('PRAGMA foreign_keys = ON')
    v10Eng.checkpoint('TRUNCATE')

    // v10 DB must reject 'ollama' before migration
    expect(() =>
      v10Eng.run(
        `INSERT INTO agent_analysis_reports (
          id, profile, target_type, strategy_lens, provider, scope, group_scope_key,
          privacy_mode, include_amounts, as_of_date, title, summary, artifact_json,
          prompt_hash, signal_count, created_at
        ) VALUES (
          'rep-v10-fail', 'real', 'portfolio', 'rebalance_value', 'ollama', 'investment', 'ALL',
          'privacy_ratio_only', 0, '2026-12-11', 'Test', 'Sum', '{}', 'h1', 0, '2026-12-11T00:00:00Z'
        )`
      )
    ).toThrow()

    const archivePath = path.join(paths.backupsDir, 'legacy-v10.gsbackup')
    await exportEncryptedBackup(v10Eng, archivePath, 'V10ToV11Pass!', {
      profile: 'real',
      paths
    })
    v10Eng.close()

    // Live v10 -> v11 upgrade
    const upgraded = openProfileDatabaseWithGuard(paths, 'real')
    expect(upgraded.health.state).toBe('healthy')
    expect(upgraded.health.detectedSchemaVersion).toBe(11)
    trackEngine(upgraded.engine!)

    // Now accepts provider = 'ollama' and has all 6 new tables + ledger_events.tags_json
    upgraded.engine!.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, target_type, strategy_lens, provider, scope, group_scope_key,
        privacy_mode, include_amounts, as_of_date, title, summary, artifact_json,
        prompt_hash, signal_count, created_at
      ) VALUES (
        'rep-v11-ollama', 'real', 'portfolio', 'rebalance_value', 'ollama', 'investment', 'ALL',
        'privacy_ratio_only', 0, '2026-12-11', 'Local Ollama', 'Sum', '{}', 'h2', 0, '2026-12-11T00:00:00Z'
      )`
    )
    const ledgerCols = upgraded.engine!
      .all<{ name: string }>('PRAGMA table_info("ledger_events")')
      .map((c) => c.name)
    expect(ledgerCols).toContain('tags_json')

    // Restoring v10 encrypted backup auto-migrates to v11 cleanly
    const restorePaths = makeTempStorage()
    const restored = await restoreFromBackupAtomically({
      sourcePath: archivePath,
      passphrase: 'V10ToV11Pass!',
      paths: restorePaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restored.engine)
    expect(restored.health.state).toBe('healthy')
    expect(restored.health.detectedSchemaVersion).toBe(11)
    expect(verifyCandidateDatabase(restorePaths.realDbPath, { expectedProfile: 'real' }).ok).toBe(true)
  })

  it('seeds realistic v11 Demo rows (3 goals, 2 limits, 2 SIPs, 4 tax rules, 1 starter Copilot thread)', () => {
    const paths = makeTempStorage()
    seedIsolatedDemoDatabase(paths.demoDbPath, { anchorDate: '2026-12-11', locale: 'zh-CN' })
    const eng = trackEngine(new SqliteEngine(paths.demoDbPath))
    const repos = createRepositories(eng, { nowProvider: () => new Date('2026-12-11T10:00:00Z') })

    const goals = repos.wealthPlanner.listGoals({ asOfDate: '2026-12-11' })
    expect(goals).toHaveLength(3)
    expect(goals.every((g) => g.trajectory.length >= 2)).toBe(true)

    const limits = repos.wealthPlanner.listContributionLimits()
    expect(limits).toHaveLength(2)
    expect(limits.find((l) => l.category === 'cn_pension')?.annualLimitMinor).toBe(1_200_000)
    expect(limits.find((l) => l.category === 'us_ira')?.annualLimitMinor).toBe(700_000)

    const sips = repos.wealthPlanner.listSipPlans({ activeOnly: true })
    expect(sips).toHaveLength(2)

    const taxRules = repos.wealthPlanner.listDividendTaxRules()
    expect(taxRules).toHaveLength(4)
    expect(taxRules.find((r) => r.scopeKey === 'US')?.withholdingBps).toBe(1000)
    expect(taxRules.find((r) => r.scopeKey === 'HK')?.withholdingBps).toBe(2000)

    const threads = repos.wealthPlanner.listCopilotThreads()
    expect(threads).toHaveLength(1)
    expect(threads[0].messageCount).toBe(2)
    const msgs = repos.wealthPlanner.getCopilotMessages(threads[0].id)
    expect(msgs).toHaveLength(2)
    expect(msgs[1].citedSymbols).toEqual(['510300.SH', 'AAPL', '00700.HK'])
  })
})

describe('Gildstep v1.9.0 — Pure Engines & Repository Vertical Flows', () => {
  it('computes exact SIP next run dates across weekly, biweekly, and month-end monthly schedules', () => {
    // 2026-12-11 is Friday (ISO day 5)
    expect(computeNextSipDate('weekly', 5, '2026-12-11')).toBe('2026-12-18')
    expect(computeNextSipDate('weekly', 1, '2026-12-11')).toBe('2026-12-14')
    expect(computeNextSipDate('biweekly', 5, '2026-12-11')).toBe('2026-12-25')
    expect(computeNextSipDate('monthly', 15, '2026-12-11')).toBe('2026-12-15')
    expect(computeNextSipDate('monthly', 11, '2026-12-11')).toBe('2027-01-11')
    // Month-end clamping (31 -> Feb 28 in non-leap year 2027)
    expect(computeNextSipDate('monthly', 31, '2027-01-31')).toBe('2027-02-28')
  })

  it('resolves dividend withholding precedence (symbol override > market default > 0) and computes 12M after-tax forecast', () => {
    const rules = [
      { id: 'r1', scopeKind: 'market' as const, scopeKey: 'US', withholdingBps: 1000, updatedAt: '2026-12-11T00:00:00Z' },
      { id: 'r2', scopeKind: 'symbol' as const, scopeKey: 'AAPL', withholdingBps: 1500, updatedAt: '2026-12-11T00:00:00Z' }
    ]
    expect(resolveDividendWithholdingBps('AAPL', 'US', rules)).toEqual({
      withholdingBps: 1500,
      source: 'symbol'
    })
    expect(resolveDividendWithholdingBps('VOO', 'US', rules)).toEqual({
      withholdingBps: 1000,
      source: 'market'
    })
    expect(resolveDividendWithholdingBps('600519.SH', 'CN_A', rules)).toEqual({
      withholdingBps: 0,
      source: 'default_zero'
    })

    const paths = makeTempStorage()
    seedIsolatedDemoDatabase(paths.demoDbPath, { anchorDate: '2026-12-11', locale: 'en' })
    const eng = trackEngine(new SqliteEngine(paths.demoDbPath))
    const repos = createRepositories(eng, { nowProvider: () => new Date('2026-12-11T10:00:00Z') })

    // Add symbol override for AAPL at 25% (2500 bps) over US market default 10%
    repos.wealthPlanner.upsertDividendTaxRule({
      scopeKind: 'symbol',
      scopeKey: 'AAPL',
      withholdingBps: 2500
    })

    const forecast = repos.wealthPlanner.getAfterTaxIncomeForecast({ asOfDate: '2026-12-11' })
    expect(forecast.monthly).toHaveLength(12)
    expect(forecast.totalGross12mBaseMinor).toBeGreaterThan(0)
    expect(forecast.totalNet12mBaseMinor).toBe(
      forecast.totalGross12mBaseMinor - forecast.totalTax12mBaseMinor
    )
    const aaplRow = forecast.holdings.find((h) => h.symbol === 'AAPL')
    expect(aaplRow?.withholdingBps).toBe(2500)
    expect(aaplRow?.taxRuleSource).toBe('symbol')
    expect(aaplRow?.netYieldOnCostPct).not.toBeNull()
  })

  it('executes SIP atomically (BUY ledger event + next_run_date advance), batch-tags & reverses activities, and enforces >=10-day correlation honesty', () => {
    const paths = makeTempStorage()
    seedIsolatedDemoDatabase(paths.demoDbPath, { anchorDate: '2026-12-11', locale: 'en' })
    const eng = trackEngine(new SqliteEngine(paths.demoDbPath))
    const repos = createRepositories(eng, { nowProvider: () => new Date('2026-12-11T10:00:00Z') })

    // 1. Atomic SIP execution
    const beforePlan = repos.wealthPlanner.listSipPlans()[0]
    const execRes = repos.wealthPlanner.executeSipPlanNow({
      planId: beforePlan.id,
      executionDate: '2026-12-11'
    })
    expect(execRes.event.event.eventType).toBe('BUY')
    expect(execRes.newNextRunDate > execRes.previousNextRunDate).toBe(true)
    expect(execRes.plan.lastExecutedAt).toBeTruthy()

    // 2. Activities Explorer search, batch tag, and safe atomic reversal
    const tagged = repos.wealthPlanner.batchTagActivities({
      eventIds: [execRes.event.event.id],
      tags: ['sip-auto', 'core'],
      mode: 'add'
    })
    expect(tagged.updatedCount).toBe(1)

    const filtered = repos.wealthPlanner.listLedgerActivities({
      tag: 'sip-auto',
      search: beforePlan.assetSymbol
    })
    expect(filtered.items).toHaveLength(1)
    expect(filtered.items[0].tags).toEqual(['sip-auto', 'core'])
    expect(filtered.items[0].canReverse).toBe(true)

    const reversal = repos.wealthPlanner.reverseLedgerActivity({
      eventId: execRes.event.event.id,
      reason: 'Revert test SIP'
    })
    expect(reversal.event.eventType).toBe('REVERSAL')

    const afterRev = repos.wealthPlanner.listLedgerActivities({ tag: 'sip-auto' })
    expect(afterRev.items[0].isReversed).toBe(true)
    expect(afterRev.items[0].canReverse).toBe(false)

    // 3. Portfolio X-Ray (8 checks + score 0..100), Correlation Matrix (top 8, >= 10 days), Fees Drag
    const xray = repos.wealthPlanner.getPortfolioXray({
      scope: 'investment',
      asOfDate: '2026-12-11'
    })
    expect(xray.checks).toHaveLength(8)
    expect(xray.passCount + xray.warnCount + xray.failCount).toBe(8)
    expect(xray.score).toBeGreaterThanOrEqual(0)
    expect(xray.score).toBeLessThanOrEqual(100)
    expect(xray.checks.every((c) => typeof c.actionView === 'string')).toBe(true)

    // v1.9.4: net_worth scope X-Ray MUST exclude self-occupied real_estate (HOME-DEMO-01) from single-holding concentration
    const nwXray = repos.wealthPlanner.getPortfolioXray({
      scope: 'net_worth',
      asOfDate: '2026-12-11'
    })
    const nwConc = nwXray.checks.find((c) => c.id === 'single_holding_concentration')!
    expect(nwConc.detailParams.topSymbol).not.toBe('HOME-DEMO-01')
    expect(nwConc.affectedSymbols).not.toContain('HOME-DEMO-01')
    expect(nwConc.status).not.toBe('fail')

    const corr = repos.wealthPlanner.getCorrelationMatrix({
      scope: 'investment',
      asOfDate: '2026-12-11'
    })
    expect(corr.minOverlapDays).toBe(10)
    expect(corr.holdings.length).toBeGreaterThanOrEqual(2)
    expect(corr.holdings.length).toBeLessThanOrEqual(8)
    // Demo seeds 35 days of real observations -> correlation values populated & bounded [-1, 1]
    const validOffDiag = corr.cells.filter(
      (c) => c.rowAssetId !== c.colAssetId && c.correlation !== null
    )
    expect(validOffDiag.length).toBeGreaterThan(0)
    for (const c of validOffDiag) {
      expect(c.overlapDays).toBeGreaterThanOrEqual(10)
      expect(c.correlation!).toBeGreaterThanOrEqual(-1)
      expect(c.correlation!).toBeLessThanOrEqual(1)
    }

    // Correlation honesty check: <10 overlapping days MUST yield null (never fabricated!)
    const sparseCorr = computeCorrelationMatrix({
      asOfDate: '2026-12-11',
      positions: repos.portfolio.listPositions({ scope: 'investment', asOfDate: '2026-12-11' }).slice(0, 2),
      observationsByInstrumentId: new Map()
    })
    expect(sparseCorr.cells.every((c) => c.correlation === null)).toBe(true)

    const feesDrag = repos.wealthPlanner.getFeesDragSummary({
      scope: 'investment',
      asOfDate: '2026-12-11'
    })
    expect(feesDrag.totalFeesBaseMinor).toBeGreaterThan(0)
    expect(feesDrag.byAccount.length).toBeGreaterThan(0)
    expect(feesDrag.byAsset.length).toBeGreaterThan(0)

    // 4. Copilot Thread CRUD + CASCADE delete
    const newThread = repos.wealthPlanner.createCopilotThread({
      title: 'Tax Check',
      contextScope: 'holdings:AAPL'
    })
    const m1 = repos.wealthPlanner.appendCopilotMessage({
      threadId: newThread.id,
      role: 'user',
      content: 'Check AAPL dividend tax'
    })
    expect(m1.threadId).toBe(newThread.id)
    expect(repos.wealthPlanner.getCopilotMessages(newThread.id)).toHaveLength(1)
    expect(repos.wealthPlanner.deleteCopilotThread(newThread.id)).toEqual({ deleted: true })
    expect(repos.wealthPlanner.getCopilotMessages(newThread.id)).toHaveLength(0)

    // Verify pure helpers exported cleanly
    expect(typeof computeGoalProgressAndProjections).toBe('function')
    expect(typeof computeAfterTaxIncomeForecast).toBe('function')
    expect(typeof computeFeesDragSummary).toBe('function')
    expect(typeof computePortfolioXray).toBe('function')
  })
})
