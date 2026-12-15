import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CURRENT_SCHEMA_VERSION } from '../../src/shared/types/domain'
import { DbEngineError, SqliteEngine, WriteGate } from '../../src/main/db/engine'
import {
  META_KEYS,
  SCHEMA_LATEST_TABLES,
  SCHEMA_V10_EXTRA_TABLES,
  SCHEMA_V10_TABLES,
  SCHEMA_V11_TABLES,
  SCHEMA_V1_DDL_STATEMENTS
} from '../../src/main/db/schema'
import { initializeFreshDatabase, runMigrationsIfNeeded } from '../../src/main/db/migrations'
import { openProfileDatabaseWithGuard } from '../../src/main/db/guard'
import {
  exportEncryptedBackup,
  restoreFromBackupAtomically,
  verifyCandidateDatabase
} from '../../src/main/db/backup'
import {
  ensureStorageDirectories,
  resolveStoragePaths,
  type FolioStoragePaths
} from '../../src/main/db/profiles'
import {
  ResearchSessionsRepository,
  createRepositories
} from '../../src/main/db/repositories'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempStorage(): FolioStoragePaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-v120-sessions-'))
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

describe('Gildstep v1.2.0 — Schema v10 Migration & Constraints', () => {
  it('initializes fresh Schema v10 DB with research_sessions, research_messages, indexes, and claude provider support', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(10)
    expect(SCHEMA_LATEST_TABLES).toEqual(SCHEMA_V11_TABLES)
    expect(SCHEMA_V10_EXTRA_TABLES).toEqual(['research_sessions', 'research_messages'])

    const tables = engine
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .map((r) => r.name)
    expect(tables).toHaveLength(SCHEMA_V11_TABLES.length)
    expect(tables).toContain('research_sessions')
    expect(tables).toContain('research_messages')

    const indexes = engine
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('research_sessions', 'research_messages')"
      )
      .map((r) => r.name)
    expect(indexes).toContain('idx_research_sessions_identity_updated')
    expect(indexes).toContain('idx_research_messages_session_created')

    // Fresh v10 schema MUST accept provider = 'claude' in agent_analysis_reports
    engine.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, target_type, strategy_lens, provider, model_label,
        scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
        title, summary, artifact_json, prompt_hash, signal_count, created_at
      ) VALUES (
        'rep-claude-1', 'real', 'symbol', 'rebalance_value', 'claude', 'claude-code',
        'investment', 'ALL', 'privacy_ratio_only', 0, '2026-12-13',
        'Claude Report', 'Summary', '{}', 'hash-claude', 0, '2026-12-13T08:00:00Z'
      )`
    )
    const inserted = engine.get<{ provider: string }>(
      "SELECT provider FROM agent_analysis_reports WHERE id = 'rep-claude-1'"
    )
    expect(inserted?.provider).toBe('claude')

    // Invalid provider is still rejected
    expect(() =>
      engine.run(
        `INSERT INTO agent_analysis_reports (
          id, profile, target_type, strategy_lens, provider, model_label,
          scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
          title, summary, artifact_json, prompt_hash, signal_count, created_at
        ) VALUES (
          'rep-bad-prov', 'real', 'symbol', 'rebalance_value', 'unknown_cli', 'bad',
          'investment', 'ALL', 'privacy_ratio_only', 0, '2026-12-13',
          'Bad', 'Bad', '{}', 'hash-bad', 0, '2026-12-13T08:00:00Z'
        )`
      )
    ).toThrow()

    // CHECK constraints on research_sessions & research_messages
    expect(() =>
      engine.run(
        `INSERT INTO research_sessions (
          id, identity_key, symbol, market, title, strategy_lens, privacy_mode, created_at, updated_at
        ) VALUES (
          'sess-bad', 'US:US:stock:AAPL', 'AAPL', 'US', 'Bad Privacy', 'rebalance_value',
          'invalid_mode', '2026-12-13T08:00:00Z', '2026-12-13T08:00:00Z'
        )`
      )
    ).toThrow()

    engine.run(
      `INSERT INTO research_sessions (
        id, identity_key, symbol, market, title, strategy_lens, privacy_mode, created_at, updated_at
      ) VALUES (
        'sess-ok', 'US:US:stock:AAPL', 'AAPL', 'US', 'OK Session', 'rebalance_value',
        'privacy_ratio_only', '2026-12-13T08:00:00Z', '2026-12-13T08:00:00Z'
      )`
    )
    expect(() =>
      engine.run(
        `INSERT INTO research_messages (
          id, session_id, role, content, created_at
        ) VALUES ('msg-bad-role', 'sess-ok', 'tool', 'invalid', '2026-12-13T08:00:01Z')`
      )
    ).toThrow()

    expect(engine.pragmaIntegrityCheck().ok).toBe(true)
    expect(engine.pragmaForeignKeyCheck().ok).toBe(true)
  })

  it('migrates authentic Schema v9 DB (no sessions tables, legacy agent_analysis_reports CHECK without claude) cleanly to v10 and restores v9 .gsbackup', async () => {
    const v9Paths = makeTempStorage()
    const v9Eng = new SqliteEngine(v9Paths.realDbPath)
    initializeFreshDatabase(v9Eng, { profile: 'real' })

    // Reconstruct authentic Schema v9 state: drop v10 tables & revert agent_analysis_reports CHECK to v9
    v9Eng.exec('PRAGMA foreign_keys = OFF')
    v9Eng.exec('DROP TABLE IF EXISTS research_messages')
    v9Eng.exec('DROP TABLE IF EXISTS research_sessions')

    const v10ReportDdl = SCHEMA_V1_DDL_STATEMENTS.find((s) =>
      s.trimStart().startsWith('CREATE TABLE IF NOT EXISTS agent_analysis_reports (')
    )!
    const legacyV9ReportDdl = v10ReportDdl.replace(
      /CHECK \(provider IN \([^)]+\)\)/,
      "CHECK (provider IN ('agy', 'codex', 'custom_cli', 'manual_paste'))"
    )
    expect(legacyV9ReportDdl).not.toContain("'claude'")
    v9Eng.exec('DROP TABLE agent_analysis_reports')
    v9Eng.exec(legacyV9ReportDdl)
    v9Eng.exec('CREATE INDEX IF NOT EXISTS idx_agent_reports_created ON agent_analysis_reports(created_at DESC)')
    v9Eng.exec(
      'CREATE INDEX IF NOT EXISTS idx_agent_reports_lens_date ON agent_analysis_reports(strategy_lens, as_of_date DESC)'
    )

    // Seed parent report + child decision_signal + child research_memory_entry to verify FK preservation
    v9Eng.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, target_type, strategy_lens, provider, model_label,
        scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
        title, summary, artifact_json, prompt_hash, signal_count, created_at
      ) VALUES (
        'rep-v9-1', 'real', 'symbol', 'rebalance_value', 'codex', 'codex-cli',
        'investment', 'ALL', 'privacy_ratio_only', 0, '2026-12-10',
        'Legacy v9 Report', 'Summary v9', '{}', 'hash-v9', 1, '2026-12-10T08:00:00Z'
      )`
    )
    v9Eng.run(
      `INSERT INTO decision_signals (
        id, report_id, symbol, asset_name, market, currency, price_unit,
        strategy_lens, raw_score, adjusted_score, raw_action, final_action,
        guardrail_applied, confidence, thesis, invalidation_condition,
        status, entry_date, entry_price_scaled, expires_at, created_at, updated_at
      ) VALUES (
        'sig-v9-1', 'rep-v9-1', '7203.T', 'Toyota', 'JP', 'JPY', 'share',
        'rebalance_value', 75, 75, 'buy', 'buy',
        0, 'medium', 'Valued attractively', 'Break support',
        'active', '2026-12-10', 2800000000, '2027-01-10', '2026-12-10T08:00:00Z', '2026-12-10T08:00:00Z'
      )`
    )
    v9Eng.run(
      `INSERT INTO research_memory_entries (
        id, symbol, market, strategy_lens, report_id, signal_id,
        as_of_date, action, adjusted_score, thesis_summary, invalidation_condition,
        key_risks_json, key_catalysts_json, technical_regime,
        outcome_30d_verdict, outcome_30d_return_bps, created_at
      ) VALUES (
        'mem-v9-1', '7203.T', 'JP', 'rebalance_value', 'rep-v9-1', 'sig-v9-1',
        '2026-12-10', 'buy', 75, 'Thesis preserved', 'Break support',
        '[]', '[]', 'uptrend', 'pending', NULL, '2026-12-10T08:00:00Z'
      )`
    )

    v9Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(9),
      META_KEYS.SCHEMA_VERSION
    )
    const settingsRow = v9Eng.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.SETTINGS
    )
    if (settingsRow) {
      const parsed = JSON.parse(settingsRow.value_json) as Record<string, unknown>
      parsed.schemaVersion = 9
      v9Eng.run(
        'UPDATE app_meta SET value_json = ? WHERE key = ?',
        JSON.stringify(parsed),
        META_KEYS.SETTINGS
      )
    }
    v9Eng.exec('PRAGMA foreign_keys = ON')
    v9Eng.checkpoint('TRUNCATE')

    // Verify v9 DB fails 'claude' insert before migration
    expect(() =>
      v9Eng.run(
        `INSERT INTO agent_analysis_reports (
          id, profile, target_type, strategy_lens, provider, model_label,
          scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
          title, summary, artifact_json, prompt_hash, signal_count, created_at
        ) VALUES (
          'rep-v9-claude-fail', 'real', 'symbol', 'rebalance_value', 'claude', 'claude',
          'investment', 'ALL', 'privacy_ratio_only', 0, '2026-12-10',
          'Should fail on v9', 'Fail', '{}', 'hash-fail', 0, '2026-12-10T08:00:00Z'
        )`
      )
    ).toThrow()

    // Export v9 encrypted backup before live upgrade
    const v9ArchivePath = path.join(v9Paths.backupsDir, 'legacy-v9.gsbackup')
    await exportEncryptedBackup(v9Eng, v9ArchivePath, 'V9BackupPass-2026!', {
      profile: 'real',
      paths: v9Paths
    })
    v9Eng.close()

    // 1. Live v9 -> v10 migration via guard
    const upgraded = openProfileDatabaseWithGuard(v9Paths, 'real')
    expect(upgraded.health.state).toBe('healthy')
    expect(upgraded.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(upgraded.health.expectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(upgraded.engine!)

    // Pre-migration backup is preserved at schema v9
    const preFiles = fs.readdirSync(v9Paths.preMigrationBackupsDir).filter((f) => f.endsWith('.db'))
    expect(preFiles.length).toBeGreaterThanOrEqual(1)
    const preCheck = verifyCandidateDatabase(path.join(v9Paths.preMigrationBackupsDir, preFiles[0]))
    expect(preCheck.ok).toBe(true)
    expect(preCheck.schemaVersion).toBe(9)

    // Legacy rows preserved & FKs intact
    expect(
      upgraded.engine!.get<{ title: string }>(
        "SELECT title FROM agent_analysis_reports WHERE id = 'rep-v9-1'"
      )?.title
    ).toBe('Legacy v9 Report')
    expect(
      upgraded.engine!.get<{ id: string }>("SELECT id FROM decision_signals WHERE id = 'sig-v9-1'")?.id
    ).toBe('sig-v9-1')
    expect(
      upgraded.engine!.get<{ id: string }>(
        "SELECT id FROM research_memory_entries WHERE id = 'mem-v9-1'"
      )?.id
    ).toBe('mem-v9-1')

    // Upgraded v10 DB now accepts provider = 'claude'
    upgraded.engine!.run(
      `INSERT INTO agent_analysis_reports (
        id, profile, target_type, strategy_lens, provider, model_label,
        scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
        title, summary, artifact_json, prompt_hash, signal_count, created_at
      ) VALUES (
        'rep-v10-claude', 'real', 'symbol', 'rebalance_value', 'claude', 'claude-code',
        'investment', 'ALL', 'privacy_ratio_only', 0, '2026-12-13',
        'Upgraded Claude Report', 'Summary', '{}', 'hash-v10', 0, '2026-12-13T08:00:00Z'
      )`
    )

    // New research_sessions table is immediately usable
    const repos = createRepositories(upgraded.engine!)
    const created = repos.researchSessions.createSession({
      symbol: '7203.T',
      market: 'JP',
      privacyMode: 'privacy_ratio_only'
    })
    expect(created.identityKey).toBe('JP:TSE:stock:7203')
    expect(upgraded.engine!.pragmaIntegrityCheck().ok).toBe(true)
    expect(upgraded.engine!.pragmaForeignKeyCheck().ok).toBe(true)

    // Running migrations again is a clean no-op
    const noopMig = await runMigrationsIfNeeded(upgraded.engine!, {
      preMigrationDir: v9Paths.preMigrationBackupsDir
    })
    expect(noopMig.migrated).toBe(false)
    expect(noopMig.toVersion).toBe(CURRENT_SCHEMA_VERSION)

    // 2. Restoring encrypted v9 .gsbackup auto-migrates cleanly to Schema v10
    const restorePaths = makeTempStorage()
    const restored = await restoreFromBackupAtomically({
      sourcePath: v9ArchivePath,
      passphrase: 'V9BackupPass-2026!',
      paths: restorePaths,
      profile: 'real',
      writeGate: new WriteGate(),
      currentEngine: null
    })
    trackEngine(restored.engine)
    expect(restored.health.state).toBe('healthy')
    expect(restored.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(
      restored.engine.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'research_sessions'"
      )?.name
    ).toBe('research_sessions')
    expect(
      restored.engine.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'research_messages'"
      )?.name
    ).toBe('research_messages')
    expect(
      restored.engine.get<{ title: string }>(
        "SELECT title FROM agent_analysis_reports WHERE id = 'rep-v9-1'"
      )?.title
    ).toBe('Legacy v9 Report')
  })

  it('completes multi-hop v1 -> v10 migration with intact schema and writable sessions', () => {
    const paths = makeTempStorage()
    const v1Eng = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(v1Eng, { profile: 'real' })

    // Strip tables & columns down to an authentic Schema v1 layout
    const tablesToDrop = [
      'research_messages',
      'research_sessions',
      'research_memory_entries',
      'decision_signal_outcomes',
      'decision_signals',
      'agent_analysis_reports',
      'reconciliation_locks',
      'intel_items_cache',
      'intel_feeds',
      'kol_portfolios',
      'fund_disclosures',
      'watchlist_items',
      'asset_taxonomy_assignments',
      'taxonomy_nodes',
      'taxonomy_dimensions',
      'income_announcements',
      'benchmark_points',
      'benchmark_definitions',
      'price_observations',
      'instruments',
      'import_rules',
      'checkin_batches'
    ]

    v1Eng.exec('PRAGMA foreign_keys = OFF')
    for (const t of tablesToDrop) {
      v1Eng.exec(`DROP TABLE IF EXISTS ${t}`)
    }
    const posDdl = SCHEMA_V1_DDL_STATEMENTS.find((s) =>
      s.includes('CREATE TABLE IF NOT EXISTS position_entries')
    )!
    const v1PosDdl = posDdl.replace(/\s*split_ratio_micros\s+INTEGER[^\n]*,\r?\n/, '\n')
    v1Eng.exec('DROP TABLE position_entries')
    v1Eng.exec(v1PosDdl)
    v1Eng.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(1),
      META_KEYS.SCHEMA_VERSION
    )
    v1Eng.exec('PRAGMA foreign_keys = ON')
    v1Eng.checkpoint('TRUNCATE')
    v1Eng.close()

    const opened = openProfileDatabaseWithGuard(paths, 'real')
    expect(opened.health.state).toBe('healthy')
    expect(opened.health.detectedSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    trackEngine(opened.engine!)

    const tableNames = opened.engine!
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .map((r) => r.name)
    for (const expectedTable of SCHEMA_V10_TABLES) {
      expect(tableNames).toContain(expectedTable)
    }

    const repos = createRepositories(opened.engine!)
    const detail = repos.researchSessions.appendTurn({
      symbol: 'AAPL',
      market: 'US',
      privacyMode: 'privacy_ratio_only',
      question: 'What is the valuation posture?',
      answerText: 'Trading near fair multiple with solid free cash flow.',
      provider: 'claude'
    })
    expect(detail.messages).toHaveLength(2)
    expect(opened.engine!.pragmaIntegrityCheck().ok).toBe(true)
    expect(opened.engine!.pragmaForeignKeyCheck().ok).toBe(true)
  })
})

describe('Gildstep v1.2.0 — ResearchSessionsRepository & Privacy Redaction', () => {
  it('supports multi-turn appendTurn, listSessions sorting & messageCount, getSession, deleteSession CASCADE, and WriteGate protection', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    const writeGate = new WriteGate()
    let currentMs = Date.parse('2026-12-13T09:00:00.000Z')
    const nowProvider = (): Date => new Date(currentMs)
    const repos = createRepositories(engine, { writeGate, nowProvider })
    const sessionsRepo = repos.researchSessions

    // Also verify positional constructor (engine, writeGate, nowProvider) works identically
    const directRepo = new ResearchSessionsRepository(engine, writeGate, nowProvider)

    // Turn 1 on AAPL (missing sessionId -> auto-creates session)
    const turn1 = sessionsRepo.appendTurn({
      symbol: 'AAPL',
      market: 'US',
      strategyLens: 'quality_growth',
      privacyMode: 'privacy_ratio_only',
      question: 'Should I trim AAPL after rally?',
      answerText: 'Consider gradual rebalancing if single-name weight exceeds 15%.',
      promptHash: 'hash-turn-1',
      provider: 'claude',
      warnings: ['quote_stale_warning']
    })

    expect(turn1.session.symbol).toBe('AAPL')
    expect(turn1.session.identityKey).toBe('US:US:stock:AAPL')
    expect(turn1.session.strategyLens).toBe('quality_growth')
    expect(turn1.session.messageCount).toBe(2)
    expect(turn1.messages).toHaveLength(2)
    expect(turn1.messages[0].role).toBe('user')
    expect(turn1.messages[0].content).toBe('Should I trim AAPL after rally?')
    expect(turn1.messages[1].role).toBe('assistant')
    expect(turn1.messages[1].warnings).toEqual(['quote_stale_warning'])
    expect(turn1.messages[1].provider).toBe('claude')

    // Create another session later so it sorts above AAPL initially
    currentMs += 60_000
    const msftSession = directRepo.createSession({
      symbol: 'MSFT',
      market: 'US',
      title: 'MSFT Cloud Margin Deep Dive',
      privacyMode: 'full_amounts'
    })
    expect(msftSession.messageCount).toBe(0)

    const listBeforeTurn2 = sessionsRepo.listSessions()
    expect(listBeforeTurn2.map((s) => s.id)).toEqual([msftSession.id, turn1.session.id])
    expect(listBeforeTurn2[0].messageCount).toBe(0)
    expect(listBeforeTurn2[1].messageCount).toBe(2)

    // Turn 2 on AAPL updates updated_at so AAPL rises to top
    currentMs += 60_000
    const turn2 = sessionsRepo.appendTurn({
      sessionId: turn1.session.id,
      symbol: 'AAPL',
      market: 'US',
      privacyMode: 'privacy_ratio_only',
      question: 'What invalidation condition should I watch?',
      answerText: 'Watch services revenue deceleration below 8% YoY.',
      promptHash: 'hash-turn-2',
      provider: 'agy'
    })

    expect(turn2.session.id).toBe(turn1.session.id)
    expect(turn2.session.messageCount).toBe(4)
    expect(turn2.messages).toHaveLength(4)
    expect(turn2.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(turn2.session.updatedAt).toBe('2026-12-13T09:02:00.000Z')

    const listAfterTurn2 = sessionsRepo.listSessions()
    expect(listAfterTurn2.map((s) => s.id)).toEqual([turn1.session.id, msftSession.id])
    expect(listAfterTurn2[0].messageCount).toBe(4)

    // copy_only turn (answerText = null) appends only user message & preserves warnings
    currentMs += 60_000
    const turn3CopyOnly = sessionsRepo.appendTurn({
      sessionId: turn1.session.id,
      symbol: 'AAPL',
      market: 'US',
      privacyMode: 'privacy_ratio_only',
      question: 'Draft a quarterly earnings checklist',
      answerText: null,
      promptHash: 'hash-turn-3',
      provider: 'copy_only',
      warnings: ['copied_to_clipboard']
    })
    expect(turn3CopyOnly.session.messageCount).toBe(5)
    expect(turn3CopyOnly.messages[4].role).toBe('user')
    expect(turn3CopyOnly.messages[4].provider).toBe('copy_only')
    expect(turn3CopyOnly.messages[4].warnings).toEqual(['copied_to_clipboard'])

    // Unknown sessionId auto-creates a fresh session
    currentMs += 60_000
    const unknownFallback = sessionsRepo.appendTurn({
      sessionId: 'non-existent-session-id',
      symbol: 'NVDA',
      market: 'US',
      privacyMode: 'privacy_ratio_only',
      question: 'Check gross margin trend',
      answerText: 'Gross margin remains elevated above 70%.',
      provider: 'codex'
    })
    expect(unknownFallback.session.id).not.toBe('non-existent-session-id')
    expect(unknownFallback.messages).toHaveLength(2)

    // getSession returns full detail and null for missing id
    const fetched = sessionsRepo.getSession(turn1.session.id)
    expect(fetched?.session.messageCount).toBe(5)
    expect(fetched?.messages).toHaveLength(5)
    expect(sessionsRepo.getSession('missing-id')).toBeNull()

    // deleteSession CASCADE-deletes all child messages
    const delResult = sessionsRepo.deleteSession(turn1.session.id)
    expect(delResult).toEqual({ deleted: true })
    expect(sessionsRepo.getSession(turn1.session.id)).toBeNull()
    const orphanCount = engine.get<{ c: number }>(
      'SELECT COUNT(*) AS c FROM research_messages WHERE session_id = ?',
      turn1.session.id
    )
    expect(orphanCount?.c).toBe(0)
    expect(sessionsRepo.deleteSession(turn1.session.id)).toEqual({ deleted: false })

    // Frozen WriteGate rejects writes cleanly
    writeGate.enterFrozenReadOnly()
    expect(() =>
      sessionsRepo.createSession({
        symbol: 'AAPL',
        market: 'US',
        privacyMode: 'privacy_ratio_only'
      })
    ).toThrow(DbEngineError)
  })

  it('matches equivalent instrument identities seamlessly (7203.T === 7203, 700 === 00700.HK)', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    const { researchSessions } = createRepositories(engine, {
      nowProvider: () => new Date('2026-12-13T10:00:00.000Z')
    })

    // Turn 1 recorded with "7203.T" on JP
    const t1 = researchSessions.appendTurn({
      symbol: '7203.T',
      market: 'JP',
      privacyMode: 'privacy_ratio_only',
      question: 'How does Toyota hybrid demand look?',
      answerText: 'Hybrid mix continues lifting operating margin.',
      provider: 'claude'
    })
    expect(t1.session.identityKey).toBe('JP:TSE:stock:7203')
    expect(t1.session.symbol).toBe('7203.T')

    // Turn 2 appended using bare "7203" on JP MUST continue the same session
    const t2 = researchSessions.appendTurn({
      sessionId: t1.session.id,
      symbol: '7203',
      market: 'JP',
      privacyMode: 'privacy_ratio_only',
      question: 'What about JPY sensitivity?',
      answerText: 'Every 1 JPY shift impacts operating income materially.',
      provider: 'claude'
    })
    expect(t2.session.id).toBe(t1.session.id)
    expect(t2.session.messageCount).toBe(4)

    // Add unrelated HK session using "700"
    const hk = researchSessions.appendTurn({
      symbol: '700',
      market: 'HK',
      privacyMode: 'privacy_ratio_only',
      question: 'Tencent buyback cadence?',
      answerText: 'Consistent daily buyback supporting EPS growth.',
      provider: 'agy'
    })
    expect(hk.session.identityKey).toBe('HK:HKEX:stock:00700')

    // Querying with bare "7203" matches session created with "7203.T"
    const jpMatchesBare = researchSessions.listSessions({ symbol: '7203', market: 'JP' })
    expect(jpMatchesBare).toHaveLength(1)
    expect(jpMatchesBare[0].id).toBe(t1.session.id)
    expect(jpMatchesBare[0].messageCount).toBe(4)

    // Querying with "7203.T" also matches identically
    const jpMatchesSuffixed = researchSessions.listSessions({ symbol: '7203.T', market: 'JP' })
    expect(jpMatchesSuffixed).toHaveLength(1)
    expect(jpMatchesSuffixed[0].id).toBe(t1.session.id)

    // Querying with "00700.HK" matches HK session created with "700"
    const hkMatches = researchSessions.listSessions({ symbol: '00700.HK', market: 'HK' })
    expect(hkMatches).toHaveLength(1)
    expect(hkMatches[0].id).toBe(hk.session.id)
  })

  it('buildRedactedHistoryDigest enforces maxTurns window and redacts canary 8362517 & currency amounts in privacyRatioOnly mode', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    let tick = Date.parse('2026-12-13T08:00:00.000Z')
    const { researchSessions } = createRepositories(engine, {
      nowProvider: () => {
        tick += 1000
        return new Date(tick)
      }
    })

    // Seed 5 turns with explicit sensitive monetary amounts & canary 8362517
    let sessionId: string | null = null
    const turns = [
      {
        q: 'Turn 1: Legacy check for 7203.T',
        a: 'Turn 1 answer: baseline valuation PE 9.8x.'
      },
      {
        q: 'Turn 2: My account balance is ¥8,362,517 and 8362517 JPY.',
        a: 'Turn 2 answer: Do not chase above 14.5% weight.'
      },
      {
        q: 'Turn 3: Position cost CNY 8362517 and $12,345.67 across 1200股.',
        a: 'Turn 3 answer: Keep allocation near 12.5% with PE 10.4x on 2026-12-13.'
      },
      {
        q: 'Turn 4: What if I add 50000元 or HK$450,000 or €900 / £250?',
        a: 'Turn 4 answer: Stage entries by 2.5% weight tranches; ignore raw 8362517 figure.'
      },
      {
        q: 'Turn 5: Final check on 7203.T margin trend and 8362517.89 target.',
        a: 'Turn 5 answer: Operating margin 11.2% remains resilient.'
      }
    ]

    for (const turn of turns) {
      const detail = researchSessions.appendTurn({
        sessionId,
        symbol: '7203.T',
        market: 'JP',
        privacyMode: 'privacy_ratio_only',
        question: turn.q,
        answerText: turn.a,
        provider: 'claude'
      })
      sessionId = detail.session.id
    }

    // Default privacyRatioOnly = true, maxTurns = 4 -> omits Turn 1, includes Turns 2..5 redacted
    const redactedDigest = researchSessions.buildRedactedHistoryDigest(sessionId!, 4, true)
    expect(redactedDigest).not.toContain('Turn 1:')
    expect(redactedDigest).toContain('Turn 2:')
    expect(redactedDigest).toContain('Turn 5:')

    // Zero monetary / canary leakage!
    expect(redactedDigest).not.toContain('8362517')
    expect(redactedDigest).not.toContain('8,362,517')
    expect(redactedDigest).not.toContain('12,345')
    expect(redactedDigest).not.toContain('50000')
    expect(redactedDigest).not.toContain('450,000')
    expect(redactedDigest).not.toContain('1200股')
    expect(redactedDigest).not.toMatch(/[¥￥$€£₩]/)

    // Non-monetary percentages, valuation multiples, ticker, and ISO dates remain readable
    expect(redactedDigest).toContain('7203.T')
    expect(redactedDigest).toContain('12.5%')
    expect(redactedDigest).toContain('10.4x')
    expect(redactedDigest).toContain('2026-12-13')
    expect(redactedDigest).toContain('11.2%')

    // Session auto-derived title under privacy_ratio_only also stays clean
    const titleSession = researchSessions.appendTurn({
      symbol: '600519.SH',
      market: 'CN_A',
      privacyMode: 'privacy_ratio_only',
      question: 'Should I keep 600519.SH worth ¥8,362,517 (8362517元)?',
      answerText: '600519 dividend yield 3.5%, avoid concentrating above 15%.',
      provider: 'claude'
    })
    expect(titleSession.session.title).not.toContain('8362517')
    expect(titleSession.session.title).not.toContain('8,362,517')
    expect(titleSession.session.title).toContain('600519')

    const cnDigest = researchSessions.buildRedactedHistoryDigest(titleSession.session.id, 4, true)
    expect(cnDigest).toContain('600519')
    expect(cnDigest).not.toContain('8362517')
    expect(cnDigest).not.toContain('8,362,517')

    // With privacyRatioOnly = false, last 2 turns retain raw amounts
    const fullDigest = researchSessions.buildRedactedHistoryDigest(sessionId!, 2, false)
    expect(fullDigest).not.toContain('Turn 3:')
    expect(fullDigest).toContain('Turn 4:')
    expect(fullDigest).toContain('Turn 5:')
    expect(fullDigest).toContain('8362517')
    expect(fullDigest).toContain('50000元')

    // Missing session returns empty string
    expect(researchSessions.buildRedactedHistoryDigest('no-such-session')).toBe('')
  })
})
